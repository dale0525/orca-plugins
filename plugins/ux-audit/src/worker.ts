/**
 * The Orca worker entry: the MCP endpoint's lifecycle, the status bar, the settings and the three
 * commands. Everything that touches a browser lives behind `createUxAuditTools`.
 *
 * Two Orca facts shape this file:
 *
 *  - **A plugin with `contributes.statusBarItems` is started when it is enabled and kept warm.**
 *    That is why the manifest declares one: it is what makes `activate()` bind
 *    `127.0.0.1:41741` at Orca startup instead of on the first tool call, and what keeps the
 *    worker from being reaped while it stays enabled.
 *  - **The port cannot be configurable.** `contributes.mcpServers[].url` is static, so a port
 *    the person changed in Settings would desynchronise from the address Orca injected into every
 *    Bot. A port already in use is therefore a visible, recoverable state — `danger` status bar,
 *    a notification, and a `uxAudit.restartMcp` command — not a crash and not a silent fallback.
 *
 * `deactivate()` releases the browser, the profile lock and the port; Orca allows it two seconds,
 * so both halves are started together and raced against a shorter budget.
 *
 * @module ux-audit/worker
 */
import { readFileSync } from 'node:fs'

import type { OrcaWorkerApi } from 'orca/worker'

import { resolveBrowser, defaultResolveEnv } from './core/browser-resolve.ts'
import { normalizeSettings, type UxAuditConfig } from './core/config.ts'
import { resolveAuditHome } from './core/home.ts'
import { DEFAULT_MCP_PORT, startMcpHttpServer, type McpHttpServer } from './mcp/http-server.ts'
import { handleRpcMessage, type RpcContext } from './mcp/rpc.ts'
import { createUxAuditTools, type SessionState, type UxAuditTools } from './mcp/tools.ts'

const STATUS_BAR_ID = 'ux-audit-status'
const DEACTIVATE_BUDGET_MS = 1_500
const FALLBACK_VERSION = '0.2.2'

/** The status bar reflects one of three states; a run in progress is the middle one. */
export type Phase = 'idle' | 'active' | 'error'

/**
 * The status bar text for one state.
 *
 * Pure and exported so the multi-run wording can be asserted without starting a browser: the
 * worker test cannot open real runs, and this text is the only thing a person sees.
 *
 * @param state - the current phase, how many runs are live, and their platform when there is one.
 * @returns the short label for the status bar item.
 */
export function statusBarText(state: { phase: Phase; count: number; kind: string | null }): string {
  if (state.phase === 'error') return 'UX 端口冲突'
  if (state.phase !== 'active') return 'UX 审计'
  const subject = state.count > 1 ? `${state.count} 个会话` : state.kind ?? ''
  return `UX 审计中 (${subject})`
}

let orca: OrcaWorkerApi | undefined
let config: UxAuditConfig = normalizeSettings({})
let tools: UxAuditTools | undefined
let httpServer: McpHttpServer | undefined
let mcpError: string | undefined
let mcpErrorCode: string | undefined
let phase: Phase = 'idle'
let activeKind: string | null = null
let activeCount = 0
let settingsListener: { dispose(): void } | undefined
let commandDisposables: { dispose(): void }[] = []

/**
 * The port to bind.
 *
 * `UX_AUDIT_MCP_PORT` is a test/CLI fallback only: Orca's worker environment whitelist strips
 * every `UX_AUDIT_*` variable, so a real Orca run always gets the advertised port.
 */
function resolveMcpPort(): number {
  const raw = process.env.UX_AUDIT_MCP_PORT
  if (raw === undefined || raw.trim() === '') return DEFAULT_MCP_PORT
  const port = Number(raw)
  return Number.isInteger(port) && port >= 0 ? port : DEFAULT_MCP_PORT
}

function pluginVersion(): string {
  try {
    const manifest = JSON.parse(
      readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'),
    ) as { version?: unknown }
    return typeof manifest.version === 'string' && manifest.version !== '' ? manifest.version : FALLBACK_VERSION
  } catch {
    return FALLBACK_VERSION
  }
}

function log(message: string): void {
  orca?.log(message)
}

/** Whether a bind failure is "someone else already owns the port". */
function isAddressInUse(): boolean {
  return mcpErrorCode === 'EADDRINUSE'
}

/**
 * Push the current state into the status bar item.
 *
 * Failures are swallowed: the status bar is a convenience, and a tool call must never fail
 * because the host refused a cosmetic update.
 */
async function updateStatusBar(): Promise<void> {
  if (orca === undefined) return
  const subject = activeCount > 1 ? `${activeCount} 个会话` : activeKind ?? ''
  const text = statusBarText({ phase, count: activeCount, kind: activeKind })
  const tone = phase === 'error' ? 'danger' : phase === 'active' ? 'accent' : 'neutral'
  // The listener's own URL, not the requested port: with `UX_AUDIT_MCP_PORT=0` the configured
  // number is 0 and the real one is only known once bound.
  const endpoint = httpServer?.url ?? `http://127.0.0.1:${resolveMcpPort()}/mcp`
  const tooltip = phase === 'error'
    ? `${mcpError ?? `127.0.0.1:${resolveMcpPort()} 已被占用`}，点击查看或执行 uxAudit.restartMcp`
    : phase === 'active'
    ? `正在审计 ${subject}；点击查看状态`
    : `UX Audit MCP 服务（${endpoint}），点击查看状态`
  try {
    await orca.host.call('statusBar.update', { id: STATUS_BAR_ID, text, tone, tooltip })
  } catch {
    // cosmetic only
  }
}

/** Apply a session change reported by the toolset. */
function onSessionChange(state: SessionState): void {
  activeKind = state.kind
  activeCount = state.count
  if (phase !== 'error') phase = state.active ? 'active' : 'idle'
  void updateStatusBar()
}

async function refreshSettings(): Promise<void> {
  if (orca === undefined) return
  try {
    config = normalizeSettings(await orca.settings.get())
  } catch (error) {
    log(`ux-audit: reading settings failed, keeping the previous values: ${String(error)}`)
  }
}

/**
 * Bind the MCP endpoint, or record why it could not be bound.
 *
 * @returns whether the endpoint is listening.
 */
async function startServer(): Promise<boolean> {
  const context: RpcContext = {
    serverInfo: { name: 'ux-audit', version: pluginVersion() },
    instructions: tools?.instructions ?? '',
    tools: tools?.tools ?? [],
    callTool: (name, args, options) => {
      if (tools === undefined) throw new Error('ux_audit: the toolset is not ready yet.')
      return tools.callTool(name, args, options)
    },
  }
  try {
    httpServer = (await startMcpHttpServer({
      port: resolveMcpPort(),
      handleMessage: (message, options) => handleRpcMessage(message, context, options),
      log,
    })) ?? undefined
    mcpError = undefined
    mcpErrorCode = undefined
    return true
  } catch (error) {
    httpServer = undefined
    mcpError = error instanceof Error ? error.message : String(error)
    mcpErrorCode = (error as { code?: unknown } | undefined)?.code as string | undefined
    log(`ux-audit: MCP endpoint unavailable: ${mcpError}`)
    return false
  }
}

/** Close the endpoint if it is open. */
async function stopServer(): Promise<void> {
  const server = httpServer
  httpServer = undefined
  if (server === undefined) return
  await server.close().catch((error: unknown) => log(`ux-audit: closing the MCP endpoint failed: ${String(error)}`))
}

/** One status line per fact the person can act on. */
async function statusLines(): Promise<string> {
  const home = resolveAuditHome(config)
  const lines: string[] = []
  lines.push(
    httpServer === undefined
      ? `MCP：未监听${mcpError === undefined ? '' : `（${mcpError}）`}`
      : `MCP：${httpServer.url}`,
  )
  try {
    const resolution = resolveBrowser(
      { browserChannel: config.browserChannel, browserPath: config.browserPath },
      defaultResolveEnv(),
    )
    lines.push(
      resolution.kind === 'executable'
        ? `浏览器：${resolution.label} · ${resolution.executablePath}`
        : `浏览器：${resolution.label}（未探测到已知安装路径）`,
    )
  } catch (error) {
    lines.push(`浏览器：${error instanceof Error ? error.message : String(error)}`)
  }
  const runs = tools?.session.list() ?? []
  lines.push(
    runs.length === 0
      ? '会话：空闲'
      : runs.length === 1
      ? `会话：${runs[0]?.driver.kind ?? ''} · ${runs[0]?.runId ?? ''}`
      : `会话：${runs.length} 个并行会话\n${
        runs.map((run) => `  · ${run.driver.kind} · ${run.runId}`).join('\n')
      }`,
  )
  lines.push(`数据目录：${home.root}（${home.source}）`)
  return lines.join('\n')
}

export default async function activate(api: OrcaWorkerApi): Promise<void> {
  orca = api
  await refreshSettings()

  tools = createUxAuditTools({
    getConfig: () => config,
    logger: { info: log, warn: log },
    onSessionChange,
  })

  settingsListener = api.settings.onDidChange(() => {
    void refreshSettings()
  })

  const listening = await startServer()
  phase = listening ? 'idle' : 'error'
  await updateStatusBar()
  if (!listening) {
    try {
      await api.host.call('notifications.show', {
        title: 'UX 审计 MCP 服务未能启动',
        body: `127.0.0.1:${resolveMcpPort()} ${isAddressInUse() ? '已被占用' : '无法监听'}。`
          + '释放该端口后执行命令「UX 审计：重启本地 MCP HTTP 服务」即可恢复，无需重启 Orca。',
      })
    } catch {
      // a notification that cannot be delivered must not stop activation
    }
  }

  commandDisposables = [
    api.commands.register('uxAudit.showStatus', () => statusLines()),
    api.commands.register('uxAudit.closeSession', async () => {
      if (tools === undefined) return 'UX 审计：工具尚未就绪'
      const result = await tools.closeSession()
      if (!result.closed) return '当前没有打开的审计会话'
      const closed = result.closedRunIds.length > 1
        ? `已关闭 ${result.closedRunIds.length} 个审计会话：${result.closedRunIds.join(', ')}`
        : `已关闭审计会话 ${result.runId}`
      // A run that was asked to record and lost its capture closed fine but is not a success.
      return result.harError === undefined ? closed : `${closed}；但 HAR 写入失败：${result.harError}`
    }),
    api.commands.register('uxAudit.restartMcp', () => restartMcp(api)),
  ]
}

/**
 * Serialise MCP restarts.
 *
 * Two quick invocations would otherwise both stop the server and both try to bind the port; the
 * loser then reports a conflict that the winner already resolved. The queue makes the second
 * restart start after the first one finished.
 */
let restartQueue: Promise<unknown> = Promise.resolve()

function restartMcp(api: OrcaWorkerApi): Promise<string> {
  const run = restartQueue.then(() => restartMcpNow(api), () => restartMcpNow(api))
  restartQueue = run.catch(() => undefined)
  return run
}

/** One restart, already serialised by {@link restartMcp}. */
async function restartMcpNow(api: OrcaWorkerApi): Promise<string> {
  await stopServer()
  const restarted = await startServer()
  phase = restarted ? (tools === undefined || tools.session.size() === 0 ? 'idle' : 'active') : 'error'
  await updateStatusBar()
  if (!restarted) {
    try {
      await api.host.call('notifications.show', {
        title: 'UX 审计 MCP 服务重启失败',
        body: mcpError ?? '未知错误',
      })
    } catch {
      // ignore
    }
    return `重启失败：${mcpError ?? '未知错误'}`
  }
  return `MCP 服务已重新监听：${httpServer?.url ?? ''}`
}

export async function deactivate(): Promise<void> {
  settingsListener?.dispose()
  settingsListener = undefined
  for (const disposable of commandDisposables) disposable.dispose()
  commandDisposables = []
  restartQueue = Promise.resolve()

  let timer: ReturnType<typeof setTimeout> | undefined

  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, DEACTIVATE_BUDGET_MS)
    timer.unref?.()
  })
  await Promise.race([
    Promise.allSettled([
      stopServer(),
      tools === undefined
        ? Promise.resolve()
        : tools.dispose().catch((error: unknown) => log(`ux-audit: disposing the session failed: ${String(error)}`)),
    ]),
    timeout,
  ])
  clearTimeout(timer)
  tools = undefined
  httpServer = undefined
  mcpError = undefined
  mcpErrorCode = undefined
  phase = 'idle'
  activeKind = null
  activeCount = 0
  orca = undefined
}
