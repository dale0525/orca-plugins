// The one settings drawer both surfaces open from their gear button: orchestrator/closeout bot,
// the prompt-protocol hook, the poll interval and the archive fold window. It reads the current
// values from the latest snapshot and saves through `taskflow.saveSettings`.
import type { ListIssuesResult, SettingsView, Snapshot, WatchdogView } from '../protocol.ts'
import { botOptionsHtml, escapeHtml } from './format.ts'
import { icon } from './icons.ts'
import { parseRepoListSetting } from '../github-issues.ts'
import { mountAgentCliPanel, type AgentCliPanel } from './agent-cli-panel.ts'

export type DrawerHost = {
  snapshot(): Snapshot | null
  onSaved(settings: SettingsView): void
  /** The fresh view after「立即巡检」, so the surface's pill stays in step. */
  onScanned?(watchdog: WatchdogView): void
  /** Called when the drawer opens or closes so the owner can recompute the board lock. */
  onLockChange?(): void
}

/** The bot list fields the two `<select>`s render, so an unchanged poll skips rewriting them. */
export function botListSignature(bots: readonly { id: string; name: string }[] | undefined): string {
  return (bots ?? []).map((bot) => `${bot.id}\u0000${bot.name}`).join('\u0001')
}

type FormValues = Pick<
  SettingsView,
  | 'orchestratorBot'
  | 'closeoutBot'
  | 'orcaCli'
  | 'enablePromptProtocolHook'
  | 'showHomeChat'
  | 'showBoardProjectInSidebar'
  | 'closeOrchestratorOnReclaim'
  | 'githubIssueExtraRepos'
  | 'githubIssueExcludedRepos'
  | 'refreshSeconds'
  | 'autoCollapseArchivedHours'
  | 'watchdogEnabled'
  | 'watchdogIntervalMinutes'
  | 'watchdogAutoDispatch'
  | 'watchdogAutoDelegate'
  | 'watchdogStaleHours'
>

const FOCUSABLE = 'button:not(:disabled), select, input, [tabindex]:not([tabindex="-1"])'

export type SettingsTab = 'board' | 'cli'

export type SettingsDrawer = {
  open(tab?: SettingsTab): void
  close(): void
  isOpen(): boolean
  /** Re-render the bot lists after a fresh snapshot, without touching what the person typed. */
  refresh(): void
}

export function mountSettingsDrawer(root: HTMLElement, host: DrawerHost): SettingsDrawer {
  let open = false
  let saving = false
  let error: string | null = null
  let lastFocused: HTMLElement | null = null
  let lastBotSignature: string | null = null
  let activeTab: SettingsTab = 'board'
  let draft: FormValues | null = null
  let cliPanel: AgentCliPanel | null = null
  let discoveredRepos: string[] = []
  let repoDiscoveryError: string | null = null
  let repoDiscoveryState: 'idle' | 'loading' | 'loaded' | 'error' = 'idle'

  const botOptions = (selected: string): string => botOptionsHtml(host.snapshot()?.bots ?? [], selected, '（未配置）')

  const values = (): FormValues => {
    const settings = host.snapshot()?.settings
    return {
      orchestratorBot: settings?.orchestratorBot ?? '',
      closeoutBot: settings?.closeoutBot ?? '',
      orcaCli: settings?.orcaCli ?? '',
      enablePromptProtocolHook: settings?.enablePromptProtocolHook ?? true,
      showHomeChat: settings?.showHomeChat ?? false,
      showBoardProjectInSidebar: settings?.showBoardProjectInSidebar ?? false,
      closeOrchestratorOnReclaim: settings?.closeOrchestratorOnReclaim ?? true,
      githubIssueExtraRepos: settings?.githubIssueExtraRepos ?? '',
      githubIssueExcludedRepos: settings?.githubIssueExcludedRepos ?? '',
      refreshSeconds: settings?.refreshSeconds ?? 15,
      autoCollapseArchivedHours: settings?.autoCollapseArchivedHours ?? 24,
      watchdogEnabled: settings?.watchdogEnabled ?? true,
      watchdogIntervalMinutes: settings?.watchdogIntervalMinutes ?? 5,
      watchdogAutoDispatch: settings?.watchdogAutoDispatch ?? true,
      watchdogAutoDelegate: settings?.watchdogAutoDelegate ?? true,
      watchdogStaleHours: settings?.watchdogStaleHours ?? 24,
    }
  }

  const renderGithubRepoList = (excludedRaw?: string): void => {
    const slot = root.querySelector<HTMLElement>('[data-role="github-repos"]')
    if (!slot) return
    if (repoDiscoveryState === 'loading' || repoDiscoveryState === 'idle') {
      slot.innerHTML = `<span class="tf-field__hint">正在发现已注册的 GitHub 仓库…</span>`
      return
    }
    if (repoDiscoveryState === 'error') {
      slot.innerHTML = `<span class="tf-field__hint tf-danger">${escapeHtml(repoDiscoveryError ?? '发现仓库失败')}</span>`
      return
    }
    if (discoveredRepos.length === 0) {
      slot.innerHTML = `<span class="tf-field__hint">未发现 GitHub 仓库，可在下方手动追加 owner/repo。</span>`
      return
    }
    const excluded = new Set(parseRepoListSetting(excludedRaw ?? '').map((repo) => repo.toLowerCase()))
    slot.innerHTML = discoveredRepos
      .map(
        (repo) => `<label class="tf-github-repo"><input type="checkbox" data-github-repo="${escapeHtml(repo)}"${excluded.has(repo.toLowerCase()) ? '' : ' checked'} /><span>${escapeHtml(repo)}</span></label>`,
      )
      .join('')
  }

  const loadDiscoveredRepos = async (): Promise<void> => {
    if (repoDiscoveryState === 'loading') return
    repoDiscoveryState = 'loading'
    renderGithubRepoList()
    if (typeof orca === 'undefined' || typeof orca.plugin?.request !== 'function') {
      repoDiscoveryState = 'loaded'
      renderGithubRepoList()
      return
    }
    try {
      const answer = (await orca.plugin.request('taskflow.listIssues', {
        discoveryOnly: true,
      })) as ListIssuesResult
      discoveredRepos = Array.isArray(answer.discovered)
        ? answer.discovered
        : Array.isArray(answer.repos)
          ? answer.repos
          : []
      repoDiscoveryError = null
      repoDiscoveryState = 'loaded'
    } catch (failure) {
      repoDiscoveryError = `发现 GitHub 仓库失败：${failure instanceof Error ? failure.message : String(failure)}`
      repoDiscoveryState = 'error'
    }
    if (!open || activeTab !== 'board') return
    renderGithubRepoList((draft ?? values()).githubIssueExcludedRepos)
  }

  const render = (): void => {
    const current = draft ?? values()
    cliPanel?.dispose()
    cliPanel = null
    root.innerHTML = `
      <div class="tf-drawer-backdrop" data-role="drawer-backdrop">
        <section class="tf-drawer" role="dialog" aria-modal="true" aria-labelledby="tf-drawer-title" tabindex="-1">
          <header class="tf-drawer__head tf-settings-head">
            <div class="tf-settings-head__row">
              <h2 class="tf-headline-sm tf-drawer__title" id="tf-drawer-title">Task Flow 设置</h2>
              <button class="tf-icon-btn" type="button" data-role="drawer-close" aria-label="关闭设置" title="关闭">
                ${icon('close', 16)}
              </button>
            </div>
            <div class="tf-settings-tabs" role="tablist" aria-label="Task Flow 设置分组">
              <button class="tf-settings-tab${activeTab === 'board' ? ' is-active' : ''}" type="button" role="tab" aria-selected="${activeTab === 'board' ? 'true' : 'false'}" data-role="tab-board">看板设置</button>
              <button class="tf-settings-tab${activeTab === 'cli' ? ' is-active' : ''}" type="button" role="tab" aria-selected="${activeTab === 'cli' ? 'true' : 'false'}" data-role="tab-cli">Agent CLI 工具</button>
            </div>
          </header>
          <div class="tf-drawer__body tf-scroll">
            <div class="tf-settings-pane${activeTab === 'board' ? '' : ' tf-hidden'}" data-role="pane-board">
            ${error ? `<div class="tf-drawer__error" role="alert">${icon('warning', 14)}<span>${escapeHtml(error)}</span></div>` : ''}
            <section class="tf-field-group">
              <div class="tf-field">
                <label class="tf-field__label" for="tf-orchestrator-bot">编排 Bot</label>
                <div class="tf-select-wrap">
                  <select class="tf-select" id="tf-orchestrator-bot" data-field="orchestratorBot">
                    ${botOptions(current.orchestratorBot)}
                  </select>
                  <span class="tf-select-wrap__chevron">${icon('chevron-down', 14)}</span>
                </div>
                <p class="tf-field__hint">留空时不锁定任何编排会话。</p>
              </div>
              <div class="tf-field">
                <label class="tf-field__label" for="tf-closeout-bot">收尾 Bot</label>
                <div class="tf-select-wrap">
                  <select class="tf-select" id="tf-closeout-bot" data-field="closeoutBot">
                    ${botOptions(current.closeoutBot)}
                  </select>
                  <span class="tf-select-wrap__chevron">${icon('chevron-down', 14)}</span>
                </div>
                <p class="tf-field__hint">留空时收尾请求降级发给该任务的一级执行 Bot。</p>
              </div>
              <div class="tf-field">
                <label class="tf-field__label" for="tf-orca-cli">orca 命令路径（高级，留空自动探测）</label>
                <input class="tf-input" id="tf-orca-cli" type="text" autocomplete="off" spellcheck="false" data-field="orcaCli" placeholder="留空自动探测本机 Orca 安装位置" value="${escapeHtml(current.orcaCli)}" />
                <p class="tf-field__hint">Bot 列表拉不到时在这里直接填绝对路径，无需切去 Orca 设置页。</p>
              </div>
              <label class="tf-field tf-field--inline tf-field--switch">
                <span class="tf-field__text">
                  <span class="tf-field__label">显示编排 Bot 主聊天（Home）</span>
                  <span class="tf-field__hint">开启后 Home 主聊天也作为一条泳道会话显示。</span>
                </span>
                <span class="tf-switch">
                  <input class="tf-switch__input" type="checkbox" data-field="showHomeChat"${current.showHomeChat ? ' checked' : ''} />
                  <span class="tf-switch__track"></span>
                  <span class="tf-switch__knob"></span>
                  <span class="tf-sr-only">显示编排 Bot 主聊天（Home）</span>
                </span>
              </label>
              <label class="tf-field tf-field--inline tf-field--switch">
                <span class="tf-field__text">
                  <span class="tf-field__label">在侧栏显示 Task Flow 项目</span>
                  <span class="tf-field__hint">关闭时自动隐藏 Orca 左侧栏中的 Task Flow 项目，但保留全宽看板；开启时在左侧栏显示。</span>
                </span>
                <span class="tf-switch">
                  <input class="tf-switch__input" type="checkbox" data-field="showBoardProjectInSidebar"${current.showBoardProjectInSidebar ? ' checked' : ''} />
                  <span class="tf-switch__track"></span>
                  <span class="tf-switch__knob"></span>
                  <span class="tf-sr-only">在侧栏显示 Task Flow 项目</span>
                </span>
              </label>
              <label class="tf-field tf-field--inline tf-field--switch">
                <span class="tf-field__text">
                  <span class="tf-field__label">收尾完成后自动关闭编排会话</span>
                  <span class="tf-field__hint">默认开启。收尾完成并解绑后自动关闭非 Home、无未关闭 Item / 活跃 Worker 的编排会话；被拒绝时只给温和提示，不阻塞卡片完成。</span>
                </span>
                <span class="tf-switch">
                  <input class="tf-switch__input" type="checkbox" data-field="closeOrchestratorOnReclaim"${current.closeOrchestratorOnReclaim ? ' checked' : ''} />
                  <span class="tf-switch__track"></span>
                  <span class="tf-switch__knob"></span>
                  <span class="tf-sr-only">收尾完成后自动关闭编排会话</span>
                </span>
              </label>
            </section>
            <section class="tf-field-group" data-role="github-settings">
              <div class="tf-field">
                <span class="tf-field__label">GitHub Issues 仓库</span>
                <div class="tf-github-repos" data-role="github-repos"></div>
                <p class="tf-field__hint">从 orca repo list 自动发现 GitHub 仓库（非 GitHub 仓库自动忽略）；勾选要拉取开放 Issue 的仓库。</p>
              </div>
              <div class="tf-field">
                <label class="tf-field__label" for="tf-github-extra-repos">手动追加 owner/repo（逗号或换行分隔）</label>
                <input class="tf-input" id="tf-github-extra-repos" type="text" autocomplete="off" spellcheck="false" data-field="githubIssueExtraRepos" placeholder="owner/repo" value="${escapeHtml(current.githubIssueExtraRepos)}" />
                <p class="tf-field__hint">与自动发现的仓库合并去重，用于 GitHub Issues 抽屉。</p>
              </div>
            </section>
            <section class="tf-field-group">
              <label class="tf-field tf-field--inline tf-field--switch">
                <span class="tf-field__text">
                  <span class="tf-field__label">启用 Prompt 状态协议 Hook</span>
                  <span class="tf-field__hint">给编排链路的下游派发注入状态保活协议。</span>
                </span>
                <span class="tf-switch">
                  <input class="tf-switch__input" type="checkbox" data-field="enablePromptProtocolHook"${current.enablePromptProtocolHook ? ' checked' : ''} />
                  <span class="tf-switch__track"></span>
                  <span class="tf-switch__knob"></span>
                  <span class="tf-sr-only">启用 Prompt 状态协议 Hook</span>
                </span>
              </label>
              <div class="tf-field">
                <label class="tf-field__label" for="tf-refresh-seconds">刷新间隔（秒）</label>
                <input class="tf-input" id="tf-refresh-seconds" type="number" min="5" max="300" step="1" data-field="refreshSeconds" value="${escapeHtml(String(current.refreshSeconds))}" />
                <p class="tf-field__hint">5–300 秒；面板关闭后自动降频到 60 秒。</p>
              </div>
              <div class="tf-field">
                <label class="tf-field__label" for="tf-collapse-hours">自动折叠已回收（小时）</label>
                <input class="tf-input" id="tf-collapse-hours" type="number" min="1" max="720" step="1" data-field="autoCollapseArchivedHours" value="${escapeHtml(String(current.autoCollapseArchivedHours))}" />
                <p class="tf-field__hint">「已完成」列里超过该时长且已回收的卡片自动折叠。</p>
              </div>
            </section>
            <section class="tf-field-group">
              <label class="tf-field tf-field--inline tf-field--switch">
                <span class="tf-field__text">
                  <span class="tf-field__label">健康巡检（Watchdog）</span>
                  <span class="tf-field__hint">后台定期核查额度未续跑、僵死 Worker、残留会话与孤儿 Worktree。</span>
                </span>
                <span class="tf-switch">
                  <input class="tf-switch__input" type="checkbox" data-field="watchdogEnabled"${current.watchdogEnabled ? ' checked' : ''} />
                  <span class="tf-switch__track"></span>
                  <span class="tf-switch__knob"></span>
                  <span class="tf-sr-only">启用健康巡检</span>
                </span>
              </label>
              <div class="tf-field">
                <label class="tf-field__label" for="tf-watchdog-interval">巡检间隔（分钟）</label>
                <input class="tf-input" id="tf-watchdog-interval" type="number" min="1" max="60" step="1" data-field="watchdogIntervalMinutes" value="${escapeHtml(String(current.watchdogIntervalMinutes))}" />
                <p class="tf-field__hint">1–60 分钟；面板刷新时复用已采集数据，不额外增加 CLI 调用。</p>
              </div>
              <label class="tf-field tf-field--inline tf-field--switch">
                <span class="tf-field__text">
                  <span class="tf-field__label">自动分派编排 Bot 自治</span>
                  <span class="tf-field__hint">安全释放终态 Worker；其余异常发结构化处置指令，同一告警 15 分钟冷却、2 次未恢复即熔断升级。</span>
                </span>
                <span class="tf-switch">
                  <input class="tf-switch__input" type="checkbox" data-field="watchdogAutoDispatch"${current.watchdogAutoDispatch ? ' checked' : ''} />
                  <span class="tf-switch__track"></span>
                  <span class="tf-switch__knob"></span>
                  <span class="tf-sr-only">自动分派编排 Bot 自治</span>
                </span>
              </label>
              <label class="tf-field tf-field--inline tf-field--switch">
                <span class="tf-field__text">
                  <span class="tf-field__label">自动委派异常给编排 Bot</span>
                  <span class="tf-field__hint">对连续 2 个巡检周期未消的存活未知 Worker 与已熔断项自动新建编排 Bot 会话排查（单轮最多 1 条、同一异常只自动派 1 次）；残留 Worktree 仍需手动处理。</span>
                </span>
                <span class="tf-switch">
                  <input class="tf-switch__input" type="checkbox" data-field="watchdogAutoDelegate"${current.watchdogAutoDelegate ? ' checked' : ''} />
                  <span class="tf-switch__track"></span>
                  <span class="tf-switch__knob"></span>
                  <span class="tf-sr-only">自动委派异常给编排 Bot</span>
                </span>
              </label>
              <div class="tf-field">
                <label class="tf-field__label" for="tf-watchdog-stale">残留下游静默阈值（小时）</label>
                <input class="tf-input" id="tf-watchdog-stale" type="number" min="1" max="168" step="1" data-field="watchdogStaleHours" value="${escapeHtml(String(current.watchdogStaleHours))}" />
                <p class="tf-field__hint">上游已完结、或没有任何活跃绑定指向时，下游 planned 保活会话静默超过该时长才判定为残留。</p>
              </div>
              <div class="tf-field tf-field--inline">
                <div class="tf-field__text">
                  <span class="tf-field__label">立即巡检</span>
                  <span class="tf-field__hint" data-role="watchdog-notice">按当前数据重扫一次，不修改任何设置。</span>
                </div>
                <button class="tf-secondary-btn" type="button" data-role="watchdog-now">立即巡检</button>
              </div>
            </section>
            </div>
            <div class="tf-settings-pane${activeTab === 'cli' ? '' : ' tf-hidden'}" data-role="pane-cli">
              <div class="tf-cli-panel-root" data-role="cli-panel"></div>
            </div>
          </div>
          ${
            activeTab === 'board'
              ? `<footer class="tf-drawer__foot">
            <button class="tf-ghost-btn" type="button" data-role="drawer-cancel">取消</button>
            <button class="tf-primary-btn" type="button" data-role="drawer-save"${saving ? ' disabled' : ''}>
              ${saving ? '保存中…' : '保存配置'}
            </button>
          </footer>`
              : ''
          }
        </section>
      </div>
    `
    root.classList.remove('tf-hidden')
    lastBotSignature = botListSignature(host.snapshot()?.bots)
    if (activeTab === 'board') {
      renderGithubRepoList(current.githubIssueExcludedRepos)
      void loadDiscoveredRepos()
    } else {
      const panelRoot = root.querySelector<HTMLElement>('[data-role="cli-panel"]')
      if (panelRoot) cliPanel = mountAgentCliPanel(panelRoot)
    }
  }

  const close = (): void => {
    open = false
    saving = false
    error = null
    lastBotSignature = null
    activeTab = 'board'
    draft = null
    cliPanel?.dispose()
    cliPanel = null
    discoveredRepos = []
    repoDiscoveryError = null
    repoDiscoveryState = 'idle'
    root.classList.add('tf-hidden')
    root.innerHTML = ''
    host.onLockChange?.()
    lastFocused?.focus()
    lastFocused = null
  }

  const readExcludedRepos = (): string => {
    const baseline = parseRepoListSetting((draft ?? values()).githubIssueExcludedRepos)
    const excluded = new Map<string, string>()
    for (const repo of baseline) excluded.set(repo.toLowerCase(), repo)
    const boxes = root.querySelectorAll<HTMLInputElement>('[data-github-repo]')
    if (boxes && typeof boxes.length === 'number') {
      for (const box of boxes) {
        const repo = box?.dataset?.githubRepo ?? ''
        if (!repo) continue
        const key = repo.toLowerCase()
        if (box.checked) excluded.delete(key)
        else excluded.set(key, repo)
      }
    }
    return [...excluded.values()].join(', ')
  }

  const readForm = (): FormValues => {
    const pick = <T extends HTMLElement>(field: string): T | null =>
      root.querySelector<T>(`[data-field="${field}"]`)
    const orchestrator = pick<HTMLSelectElement>('orchestratorBot')
    const closeout = pick<HTMLSelectElement>('closeoutBot')
    const cli = pick<HTMLInputElement>('orcaCli')
    const hook = pick<HTMLInputElement>('enablePromptProtocolHook')
    const showHome = pick<HTMLInputElement>('showHomeChat')
    const showBoardProject = pick<HTMLInputElement>('showBoardProjectInSidebar')
    const closeOnReclaim = pick<HTMLInputElement>('closeOrchestratorOnReclaim')
    const githubExtra = pick<HTMLInputElement>('githubIssueExtraRepos')
    const refresh = pick<HTMLInputElement>('refreshSeconds')
    const hours = pick<HTMLInputElement>('autoCollapseArchivedHours')
    const watchdogOn = pick<HTMLInputElement>('watchdogEnabled')
    const watchdogInterval = pick<HTMLInputElement>('watchdogIntervalMinutes')
    const watchdogAuto = pick<HTMLInputElement>('watchdogAutoDispatch')
    const watchdogAutoDelegate = pick<HTMLInputElement>('watchdogAutoDelegate')
    const watchdogStale = pick<HTMLInputElement>('watchdogStaleHours')
    return {
      orchestratorBot: orchestrator?.value ?? '',
      closeoutBot: closeout?.value ?? '',
      orcaCli: cli?.value.trim() ?? '',
      enablePromptProtocolHook: hook?.checked ?? true,
      showHomeChat: showHome?.checked ?? false,
      showBoardProjectInSidebar: showBoardProject?.checked ?? false,
      closeOrchestratorOnReclaim: closeOnReclaim?.checked ?? true,
      githubIssueExtraRepos: githubExtra?.value.trim() ?? '',
      githubIssueExcludedRepos: readExcludedRepos(),
      refreshSeconds: Number(refresh?.value ?? 15),
      autoCollapseArchivedHours: Number(hours?.value ?? 24),
      watchdogEnabled: watchdogOn?.checked ?? true,
      watchdogIntervalMinutes: Number(watchdogInterval?.value ?? 5),
      watchdogAutoDispatch: watchdogAuto?.checked ?? true,
      watchdogAutoDelegate: watchdogAutoDelegate?.checked ?? true,
      watchdogStaleHours: Number(watchdogStale?.value ?? 24),
    }
  }

  /**「立即巡检」: scan now without touching the form or saving anything. */
  const rescan = async (): Promise<void> => {
    const notice = root.querySelector<HTMLElement>('[data-role="watchdog-notice"]')
    if (notice) notice.textContent = '巡检中…'
    try {
      const answer = await orca.plugin.request('taskflow.runWatchdogNow', {}, { timeoutMs: 60_000 })
      if (notice) notice.textContent = answer.message
      host.onScanned?.(answer.watchdog)
    } catch (failure) {
      if (notice) {
        notice.textContent = `巡检失败：${failure instanceof Error ? failure.message : String(failure)}`
      }
    }
  }

  const save = async (): Promise<void> => {
    if (saving) return
    saving = true
    error = null
    const saveButton = root.querySelector<HTMLButtonElement>('[data-role="drawer-save"]')
    if (saveButton) {
      saveButton.disabled = true
      saveButton.textContent = '保存中…'
    }
    try {
      const answer = await orca.plugin.request('taskflow.saveSettings', readForm())
      saving = false
      host.onSaved(answer.settings)
      close()
    } catch (failure) {
      saving = false
      error = `保存失败：${failure instanceof Error ? failure.message : String(failure)}`
      render()
    }
  }

  root.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-role]')
    const role = target?.dataset.role
    if (role === 'drawer-close' || role === 'drawer-cancel') close()
    else if (role === 'drawer-backdrop' && event.target === target) close()
    else if (role === 'drawer-save') void save()
    else if (role === 'watchdog-now') void rescan()
    else if (role === 'tab-board' || role === 'tab-cli') {
      const next: SettingsTab = role === 'tab-cli' ? 'cli' : 'board'
      if (next === activeTab) return
      if (activeTab === 'board') draft = readForm()
      activeTab = next
      render()
      root.querySelector<HTMLElement>(`[data-role="tab-${next}"]`)?.focus()
    }
  })

  // The listener lives on `document`, so a click on any blank area of the drawer (which moves focus
  // out of the form) still leaves `Esc` working. It only acts while the drawer is open.
  document.addEventListener('keydown', (event) => {
    if (!open) return
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
      return
    }
    if (event.key !== 'Tab') return
    const focusable = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (element) => element.offsetParent !== null,
    )
    if (focusable.length === 0) return
    const first = focusable[0]!
    const last = focusable[focusable.length - 1]!
    const active = document.activeElement as HTMLElement | null
    const panel = root.querySelector<HTMLElement>('.tf-drawer')
    if (event.shiftKey && (active === first || active === panel || !root.contains(active))) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  })

  root.addEventListener('submit', (event) => {
    event.preventDefault()
    void save()
  })

  return {
    open(tab?: SettingsTab) {
      if (open) {
        if (tab && tab !== activeTab) {
          if (activeTab === 'board') draft = readForm()
          activeTab = tab
          render()
        }
        return
      }
      open = true
      saving = false
      error = null
      activeTab = tab ?? 'board'
      draft = null
      discoveredRepos = []
      repoDiscoveryError = null
      repoDiscoveryState = 'idle'
      lastFocused = document.activeElement as HTMLElement | null
      host.onLockChange?.()
      render()
      // The panel itself takes focus: whatever the person clicks next, `Esc` still closes it.
      const panel = root.querySelector<HTMLElement>('.tf-drawer')
      const first = panel ?? root.querySelector<HTMLElement>(FOCUSABLE)
      first?.focus()
    },
    close,
    isOpen: () => open,
    refresh() {
      if (!open) return
      const snapshot = host.snapshot()
      if (!snapshot) return
      const signature = botListSignature(snapshot.bots)
      if (signature === lastBotSignature) return
      lastBotSignature = signature
      const active = document.activeElement
      const field = active instanceof HTMLElement ? active.dataset.field : undefined
      // Only the bot lists can change under an open drawer; keep the rest of the form as typed.
      const orchestrator = root.querySelector<HTMLSelectElement>('[data-field="orchestratorBot"]')
      const closeout = root.querySelector<HTMLSelectElement>('[data-field="closeoutBot"]')
      if (orchestrator) {
        const value = orchestrator.value
        orchestrator.innerHTML = botOptions(value)
      }
      if (closeout) {
        const value = closeout.value
        closeout.innerHTML = botOptions(value)
      }
      if (field) root.querySelector<HTMLElement>(`[data-field="${field}"]`)?.focus()
    },
  }
}
