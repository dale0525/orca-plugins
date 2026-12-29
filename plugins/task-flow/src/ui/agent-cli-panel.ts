// Settings drawer「Agent CLI 工具」tab (view F): detection of installed/missing Agent CLIs, an inline
// command confirmation before any install/update, a streaming output tail with cancel, and a failure
// state with copy-command + retry. The front end never composes a command: it only displays and
// confirms the immutable whitelist plan the worker returned.
import type {
  AgentCliActiveRunView,
  AgentCliItemView,
  AgentCliManagerView,
  AgentCliProgress,
  AgentCliRunResult,
  ListAgentClisResult,
} from '../protocol.ts'
import { escapeHtml } from './format.ts'
import { icon } from './icons.ts'

type FailureState = {
  exitCode: number | null
  tail: string[]
  commandDisplay: string
  message: string
}

export type AgentCliRunningState = {
  cliId: string
  runId: string
  tail: string[]
  commandDisplay: string
  /** True while this panel owns the in-flight RPC; false when restored from `activeRun`. */
  local?: boolean
}

type PanelState = {
  loading: boolean
  loaded: boolean
  error: string | null
  items: AgentCliItemView[]
  managers: AgentCliManagerView[]
  confirmCliId: string | null
  running: AgentCliRunningState | null
  failures: Record<string, FailureState>
  notice: string | null
}

/** Restores the live running row after a tab switch / drawer reopen. */
export function runningFromActiveRun(
  activeRun: AgentCliActiveRunView | null | undefined,
): AgentCliRunningState | null {
  if (!activeRun || !activeRun.cliId) return null
  return {
    cliId: activeRun.cliId,
    runId: activeRun.runId ?? '',
    tail: Array.isArray(activeRun.tail) ? [...activeRun.tail] : [],
    commandDisplay: activeRun.commandDisplay ?? '',
    local: false,
  }
}

/** The compact status label + tone for one CLI row (pure, unit-testable). */
export function agentCliStatus(item: AgentCliItemView): { label: string; tone: 'success' | 'idle' | 'danger' } {
  if (item.installed) return { label: item.version ? `v${item.version}` : '已安装', tone: 'success' }
  return { label: '未安装', tone: 'idle' }
}

/** Orca-managed CLIs are updated by Orca itself; the panel must not double-write via a package manager. */
export function isOrcaManagedAgentCli(item: AgentCliItemView): boolean {
  return item.source === 'orca'
}

/** Whether a row can offer an install/update action (external CLI with a static manager plan). */
export function canRunAgentCli(item: AgentCliItemView): boolean {
  return !isOrcaManagedAgentCli(item) && item.commandPlan !== null
}

function tailHtml(tail: readonly string[], role = 'cli-log'): string {
  const lines = tail.length > 0 ? tail : ['（暂无输出）']
  return `<div class="tf-cli-log tf-scroll" data-role="${role}">${lines
    .map((line) => `<div class="tf-cli-log__line">${escapeHtml(line)}</div>`)
    .join('')}</div>`
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

export type AgentCliPanel = { dispose(): void }

export function mountAgentCliPanel(container: HTMLElement): AgentCliPanel {
  const state: PanelState = {
    loading: true,
    loaded: false,
    error: null,
    items: [],
    managers: [],
    confirmCliId: null,
    running: null,
    failures: {},
    notice: null,
  }
  let disposed = false

  const renderRow = (item: AgentCliItemView): string => {
    const status = agentCliStatus(item)
    const failure = state.failures[item.id]
    const running = state.running?.cliId === item.id ? state.running : null
    const confirming = state.confirmCliId === item.id
    const sourceBadge =
      item.source === 'orca'
        ? `<span class="tf-cli-source tf-cli-source--orca">Orca 托管，自动更新</span>`
        : `<span class="tf-cli-source tf-cli-source--external">外部工具链</span>`
    const dotClass = running
      ? 'tf-dot--working'
      : failure
        ? 'tf-dot--danger'
        : status.tone === 'success'
          ? 'tf-dot--success'
          : 'tf-dot--idle'
    const actionLabel = item.action === 'update' ? '检查更新' : '安装'
    const managed = isOrcaManagedAgentCli(item)
    const canRun = canRunAgentCli(item)
    const busy = state.running !== null
    const rawManual = item.commandPlan?.display ?? item.manualCommand
    const manualCommandText =
      !item.commandPlan && item.installed && /^(npm|pnpm|yarn|brew|mise|winget)\b/i.test(rawManual)
        ? `请通过 ${item.name} 官方安装指引或原安装渠道更新（${item.command}）`
        : rawManual
    const unavailableTitle = item.installed
      ? '由原安装渠道 / 官方方式维护，请使用手动指引'
      : '未检测到可用包管理器，请手动安装'
    const actionButton = managed
      ? ''
      : `<button class="tf-cli-action" type="button" data-role="cli-action" data-cli-id="${escapeHtml(item.id)}"${!canRun || busy || running ? ' disabled' : ''} title="${canRun ? (item.action === 'update' ? '检查并更新到最新版本' : '安装该 Agent CLI') : unavailableTitle}">${escapeHtml(actionLabel)}</button>`
    let body = ''
    if (running) {
      body = `<div class="tf-cli-expand">
        <div class="tf-cli-expand__head"><span class="tf-spin">${icon('refresh', 14)}</span><span>正在执行：<code class="tf-cli-command-inline">${escapeHtml(running.commandDisplay)}</code></span></div>
        ${tailHtml(running.tail)}
        <div class="tf-cli-expand__foot">
          <button class="tf-ghost-btn" type="button" data-role="cli-cancel" data-run-id="${escapeHtml(running.runId)}" data-cli-id="${escapeHtml(item.id)}">取消</button>
        </div>
      </div>`
    } else if (failure) {
      const failLabel = item.action === 'update' ? '更新失败' : '安装失败'
      body = `<div class="tf-cli-expand tf-cli-expand--error">
        <div class="tf-cli-expand__head tf-cli-failure-title">${escapeHtml(failLabel)}（退出码 ${escapeHtml(String(failure.exitCode ?? '未知'))}）</div>
        ${tailHtml(failure.tail)}
        <div class="tf-cli-expand__foot">
          <button class="tf-secondary-btn tf-cli-copy" type="button" data-role="cli-copy" data-cli-id="${escapeHtml(item.id)}">${icon('copy', 14)}<span>复制命令</span></button>
          <button class="tf-secondary-btn tf-cli-retry" type="button" data-role="cli-retry" data-cli-id="${escapeHtml(item.id)}"${busy ? ' disabled' : ''}>${icon('refresh', 14)}<span>重试</span></button>
        </div>
      </div>`
    } else if (confirming && item.commandPlan) {
      body = `<div class="tf-cli-expand">
        <div class="tf-cli-expand__label">将使用当前用户的包管理器执行以下命令（不提权）：</div>
        <div class="tf-cli-command"><code>${escapeHtml(item.commandPlan.display)}</code></div>
        <div class="tf-cli-expand__foot">
          <button class="tf-ghost-btn" type="button" data-role="cli-confirm-cancel">取消</button>
          <button class="tf-primary-btn" type="button" data-role="cli-confirm-run" data-cli-id="${escapeHtml(item.id)}">确认执行</button>
        </div>
      </div>`
    }
    const manual =
      running || failure
        ? ''
        : managed
          ? `<details class="tf-cli-manual tf-cli-manual--secondary" data-role="cli-manual"><summary style="cursor:pointer;color:var(--tf-text-secondary)">手动安装 / 更新（备用）</summary><div style="margin-top:4px">请手动执行：<code>${escapeHtml(manualCommandText)}</code></div></details>`
          : !canRun
            ? `<div class="tf-cli-manual">请手动执行：<code>${escapeHtml(manualCommandText)}</code></div>`
            : ''
    return `<div class="tf-cli-row${confirming || running || failure ? ' is-open' : ''}" data-cli-id="${escapeHtml(item.id)}">
      <div class="tf-cli-row__main">
        <div class="tf-cli-row__text">
          <div class="tf-cli-row__title-line">
            <span class="tf-dot tf-dot--8 ${dotClass}"></span>
            <span class="tf-cli-row__name tf-truncate" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
            <span class="tf-cli-version${status.tone === 'idle' ? ' tf-cli-version--missing' : ''}">${escapeHtml(status.label)}</span>
          </div>
          <div class="tf-cli-row__meta">${sourceBadge}</div>
        </div>
        ${running || failure || managed ? '' : actionButton}
      </div>
      ${manual}
      ${body}
    </div>`
  }

  const render = (): void => {
    if (disposed) return
    const unavailable =
      state.loaded && !state.loading && state.managers.length > 0 && state.managers.every((manager) => !manager.available)
    const notice = state.notice
      ? `<div class="tf-cli-notice" role="status">${escapeHtml(state.notice)}</div>`
      : ''
    const error = state.error
      ? `<div class="tf-drawer__error" role="alert">${icon('warning', 14)}<span>${escapeHtml(state.error)}</span></div>`
      : ''
    const managerHint = unavailable
      ? `<div class="tf-cli-banner" role="status"><span>未检测到可用包管理器（npm / pnpm / yarn / brew / mise / winget），请手动执行对应命令。</span></div>`
      : ''
    const body = state.loading && !state.loaded
      ? `<div class="tf-issues-state" role="status">${icon('refresh', 16, 'tf-spin')}<span>正在检测本机 Agent CLI…</span></div>`
      : `<div class="tf-cli-group">${state.items.map(renderRow).join('')}</div>`
    container.innerHTML = `
      <div class="tf-cli-info">
        <p class="tf-cli-info__text">检测本机已装与缺失的 Agent CLI；仅调用已有包管理器，不提权，安装前明示命令</p>
        <button class="tf-secondary-btn tf-cli-recheck" type="button" data-role="cli-recheck"${state.loading ? ' disabled' : ''}>${icon('refresh', 14)}<span>重新检测</span></button>
      </div>
      ${error}
      ${notice}
      ${managerHint}
      ${body}
    `
  }

  let loadSeq = 0
  const loadList = async (input: { fast?: boolean; refresh?: boolean } = {}): Promise<boolean> => {
    if (disposed) return false
    const seq = ++loadSeq
    state.loading = true
    state.error = null
    render()
    try {
      const answer = (await orca.plugin.request('taskflow.listAgentClis', input, {
        timeoutMs: input.fast === true ? 15_000 : 60_000,
      })) as ListAgentClisResult
      if (disposed || seq !== loadSeq) return false
      state.loading = false
      state.loaded = true
      state.items = Array.isArray(answer.items) ? answer.items : []
      state.managers = Array.isArray(answer.managers) ? answer.managers : []
      const restored = runningFromActiveRun(answer.activeRun)
      if (restored) {
        // A local run already owns its own terminal handling; otherwise restore the live row.
        if (!state.running?.local) state.running = restored
      } else if (state.running && !state.running.local) {
        state.running = null
      }
      if (!answer.ok && answer.message) state.error = answer.message
      render()
      return answer.partial === true
    } catch (failure) {
      if (disposed || seq !== loadSeq) return false
      state.loading = false
      state.loaded = true
      state.error = `检测 Agent CLI 失败：${failure instanceof Error ? failure.message : String(failure)}`
      render()
      // A failed fast probe still gets one full attempt; a failed full probe does not loop.
      return input.fast === true
    }
  }

  const loadInitial = async (): Promise<void> => {
    const partial = await loadList({ fast: true })
    if (disposed || !partial) return
    await loadList({})
  }

  const runAction = async (item: AgentCliItemView): Promise<void> => {
    if (state.running || isOrcaManagedAgentCli(item)) return
    const command = item.commandPlan
    if (!command) {
      state.notice = `未检测到可用的包管理器，请手动执行：${item.manualCommand}`
      render()
      return
    }
    state.confirmCliId = null
    state.notice = null
    delete state.failures[item.id]
    state.running = { cliId: item.id, runId: '', tail: [], commandDisplay: command.display, local: true }
    render()
    try {
      const result = (await orca.plugin.request(
        'taskflow.runAgentCliAction',
        { cliId: item.id, action: item.action },
        { timeoutMs: 660_000 },
      )) as AgentCliRunResult
      if (disposed) return
      state.running = null
      if (result.cancelled) {
        state.notice = '已取消执行'
      } else if (!result.ok) {
        state.failures[item.id] = {
          exitCode: result.exitCode,
          tail: result.tail ?? [],
          commandDisplay: command.display,
          message: result.message,
        }
        state.notice = result.message
      } else {
        state.notice = result.message
      }
      await loadList({})
      if (disposed) return
      // Preserve the run's own notice across the list reload.
      if (result.cancelled) state.notice = '已取消执行'
      else state.notice = result.message
      render()
    } catch (failure) {
      if (disposed) return
      state.running = null
      const message = `执行失败：${failure instanceof Error ? failure.message : String(failure)}`
      state.failures[item.id] = {
        exitCode: null,
        tail: [],
        commandDisplay: command.display,
        message,
      }
      state.notice = message
      render()
    }
  }

  const findItem = (cliId: string): AgentCliItemView | undefined =>
    state.items.find((item) => item.id === cliId)

  const onProgress = (progress: AgentCliProgress): void => {
    if (disposed) return
    const running = state.running
    const matches = Boolean(running && running.cliId === progress.cliId)
    if (running && matches) {
      if (!running.runId && progress.runId) running.runId = progress.runId
      running.tail = Array.isArray(progress.tail) ? progress.tail : running.tail
      // Patch just the log box so streaming lines never rebuild the whole tab.
      const log = container.querySelector<HTMLElement>(`[data-cli-id="${progress.cliId}"] [data-role="cli-log"]`)
      if (log) {
        const lines = running.tail.length > 0 ? running.tail : ['（暂无输出）']
        log.innerHTML = lines.map((line) => `<div class="tf-cli-log__line">${escapeHtml(line)}</div>`).join('')
        log.scrollTop = log.scrollHeight
      }
      const cancel = container.querySelector<HTMLElement>(`[data-role="cli-cancel"][data-cli-id="${progress.cliId}"]`)
      if (cancel && running.runId) cancel.dataset.runId = running.runId
      // A local runAction awaits the RPC result and owns its own terminal transition.
      if (running.local) return
    }
    if (progress.phase !== 'done' && progress.phase !== 'error' && progress.phase !== 'cancelled') return
    const current = state.running && state.running.cliId === progress.cliId ? state.running : null
    if (current) state.running = null
    if (progress.phase === 'error') {
      const item = findItem(progress.cliId)
      state.failures[progress.cliId] = {
        exitCode: progress.exitCode ?? null,
        tail: Array.isArray(progress.tail) ? [...progress.tail] : [],
        commandDisplay: current?.commandDisplay || item?.commandPlan?.display || '',
        message: progress.message ?? '执行失败',
      }
    }
    if (progress.phase === 'cancelled') state.notice = '已取消执行'
    else if (progress.message) state.notice = progress.message
    void loadList({})
  }

  container.addEventListener('click', (event) => {
    if (disposed) return
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-role]')
    const role = target?.dataset.role
    if (role === 'cli-recheck') {
      void loadList({ refresh: true })
      return
    }
    if (role === 'cli-action') {
      const item = findItem(target?.dataset.cliId ?? '')
      if (!item) return
      if (!canRunAgentCli(item)) {
        state.notice = `未检测到可用的包管理器，请手动执行：${item.manualCommand}`
        render()
        return
      }
      state.confirmCliId = item.id
      state.notice = null
      render()
      return
    }
    if (role === 'cli-confirm-cancel') {
      state.confirmCliId = null
      render()
      return
    }
    if (role === 'cli-confirm-run' || role === 'cli-retry') {
      const item = findItem(target?.dataset.cliId ?? '')
      if (item) void runAction(item)
      return
    }
    if (role === 'cli-cancel') {
      const runId = target?.dataset.runId ?? ''
      const cliId = target?.dataset.cliId ?? ''
      void orca.plugin
        .request(
          'taskflow.cancelAgentCliAction',
          { ...(runId ? { runId } : {}), ...(cliId ? { cliId } : {}) },
          { timeoutMs: 15_000 },
        )
        .catch(() => null)
      return
    }
    if (role === 'cli-copy') {
      const item = findItem(target?.dataset.cliId ?? '')
      if (!item) return
      const failure = state.failures[item.id]
      const text = failure?.commandDisplay || item.commandPlan?.display || item.manualCommand
      void copyText(text).then((ok) => {
        if (disposed) return
        state.notice = ok ? `已复制命令：${text}` : `复制失败，请手动复制：${text}`
        render()
      })
    }
  })

  const disposable = orca.plugin.on('taskflow.agentCliProgress', (progress: AgentCliProgress) => onProgress(progress))
  void loadInitial()

  return {
    dispose() {
      disposed = true
      disposable?.dispose?.()
    },
  }
}
