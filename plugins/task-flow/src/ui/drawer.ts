// The one settings drawer both surfaces open from their gear button: orchestrator/closeout bot,
// the prompt-protocol hook, the poll interval and the archive fold window. It reads the current
// values from the latest snapshot and saves through `taskflow.saveSettings`.
import type {
  ListIssuesResult,
  MobileWebAddress,
  MobileWebView,
  SettingsView,
  Snapshot,
  WatchdogView,
} from '../protocol.ts'
import { botOptionsHtml, escapeHtml } from './format.ts'
import { icon } from './icons.ts'
import { parseRepoListSetting } from '../github-issues.ts'
import { mountAgentCliPanel, type AgentCliPanel } from './agent-cli-panel.ts'
import { renderQrSvg } from '../mobile-qr.ts'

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

export const DEFAULT_MOBILE_WEB_PORT = 41744
export const MOBILE_WEB_PORT_MIN = 1024
export const MOBILE_WEB_PORT_MAX = 65535

export type MobilePortCheck = { ok: true; port: number } | { ok: false; message: string }

/** The drawer validates the port before sending anything, so an illegal value is never saved. */
export function validateMobileWebPort(raw: string | number | null | undefined): MobilePortCheck {
  const text = typeof raw === 'number' ? (Number.isFinite(raw) ? String(raw) : '') : (raw ?? '').trim()
  if (text === '') return { ok: false, message: '请输入 1024–65535 之间的端口号' }
  if (!/^\d+$/.test(text)) return { ok: false, message: '端口号需为 1024–65535 之间的整数' }
  const port = Number(text)
  if (!Number.isInteger(port) || port < MOBILE_WEB_PORT_MIN || port > MOBILE_WEB_PORT_MAX) {
    return { ok: false, message: '端口号需在 1024–65535 之间' }
  }
  return { ok: true, port }
}

/** The QR code and copy affordance carry the bare address only — never a query string or token. */
export function pureMobileUrl(url: string): string {
  const stripped = url.trim().replace(/[?#].*$/, '')
  if (stripped === '') return ''
  return stripped.endsWith('/') ? stripped : `${stripped}/`
}

export function mobileAddressKindLabel(kind: string): '局域网' | 'Tailscale' {
  return kind === 'tailscale' ? 'Tailscale' : '局域网'
}

/** Drop wildcard bind addresses and duplicates; never show `0.0.0.0` in the settings drawer. */
export function normalizeMobileAddresses(
  addresses: readonly Partial<MobileWebAddress>[] | null | undefined,
): MobileWebAddress[] {
  const result: MobileWebAddress[] = []
  const seen = new Set<string>()
  for (const entry of addresses ?? []) {
    const url = typeof entry?.url === 'string' ? entry.url.trim() : ''
    if (url === '' || url.includes('0.0.0.0') || seen.has(url)) continue
    seen.add(url)
    const kind = entry?.kind === 'tailscale' ? 'tailscale' : 'lan'
    const label =
      typeof entry?.label === 'string' && entry.label.trim() !== ''
        ? entry.label.trim()
        : mobileAddressKindLabel(kind)
    result.push({ url, kind, label })
  }
  return result
}

export type MobileStatus = { tone: 'ok' | 'error' | 'pending' | 'info'; text: string }

export const MOBILE_WEB_POLL_TIMEOUT_TEXT = '配置已保存，服务正在生效，请稍后刷新查看'
export const MOBILE_WEB_STOP_PENDING_TEXT = '关闭开关并保存后停止手机网页版看板服务'

/** Shown under the switch when the listener is still up but the person just toggled it off. */
export function mobileOffNotice(view: MobileWebView | null | undefined, enabled: boolean): string | null {
  if (enabled) return null
  return view?.listening ? MOBILE_WEB_STOP_PENDING_TEXT : null
}

export function mobileStatusView(
  view: MobileWebView | null | undefined,
  options: {
    enabled: boolean
    port?: number | null
    applying?: boolean
    timedOut?: boolean
    pollError?: string | null
  },
): MobileStatus {
  if (options.applying) return { tone: 'pending', text: '正在应用配置…' }
  if (options.pollError) return { tone: 'error', text: options.pollError }
  if (view?.error && (view.enabled || options.enabled)) return { tone: 'error', text: view.error }
  if (view?.listening) {
    const actualPort = view.port ?? view.configuredPort
    let text = `已开启，实际端口 ${actualPort}`
    if (view.configuredPort && view.port && view.port !== view.configuredPort) {
      text += `（配置端口 ${view.configuredPort} 被占用，已自动顺延）`
    }
    if (options.port != null && options.port !== view.configuredPort) {
      text += `；端口修改为 ${options.port} 后保存生效`
    }
    if (!options.enabled) text += '；关闭开关并保存后停止服务'
    return { tone: 'ok', text }
  }
  if (options.timedOut) return { tone: 'info', text: MOBILE_WEB_POLL_TIMEOUT_TEXT }
  if (!view) {
    return options.enabled
      ? { tone: 'pending', text: '保存配置后生效' }
      : { tone: 'info', text: '已关闭' }
  }
  if (view.enabled) return { tone: 'pending', text: '正在启动手机网页版看板…' }
  if (options.enabled) return { tone: 'pending', text: '已开启开关，保存配置后生效' }
  return { tone: 'info', text: '已关闭' }
}

export function mobileStateSettled(
  view: MobileWebView | null | undefined,
  desiredEnabled: boolean,
  desiredPort: number,
): boolean {
  if (!view) return false
  if (typeof view.configuredPort === 'number' && view.configuredPort !== desiredPort) return false
  if (desiredEnabled) return view.enabled && (view.listening || Boolean(view.error))
  return !view.enabled && !view.listening
}

export type CopyTextDeps = {
  clipboard?: { writeText(text: string): Promise<void> } | null
  legacyCopy?: (text: string) => boolean
}

/** HTTP non-secure contexts have no async clipboard, so fall back to a temporary textarea. */
export function legacyCopyText(text: string): boolean {
  if (
    typeof document === 'undefined' ||
    typeof document.createElement !== 'function' ||
    typeof document.execCommand !== 'function'
  ) {
    return false
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.top = '-1000px'
  area.style.left = '-1000px'
  area.style.opacity = '0'
  const body = document.body
  if (!body) return false
  body.appendChild(area)
  try {
    area.focus()
    area.select()
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    area.remove()
  }
}

export async function copyText(text: string, deps?: CopyTextDeps): Promise<boolean> {
  const clipboard =
    deps && 'clipboard' in deps
      ? deps.clipboard
      : typeof navigator !== 'undefined'
        ? navigator.clipboard
        : undefined
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(text)
      return true
    } catch {
      // Permission denial / insecure context: try the legacy path below.
    }
  }
  const legacy = deps?.legacyCopy ?? legacyCopyText
  try {
    return legacy(text)
  } catch {
    return false
  }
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
  | 'enableMobileWeb'
  | 'mobileWebPort'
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
  let portError: string | null = null
  let selectedMobileUrl: string | null = null
  let mobileOverride: MobileWebView | null = null
  let settingsOverride: SettingsView | null = null
  let mobileApplying = false
  let mobilePollTimedOut = false
  let mobilePollError: string | null = null
  let mobilePollTimer: ReturnType<typeof setTimeout> | null = null
  let mobilePollToken = 0
  let mobileCopyNotice: { text: string; tone: 'ok' | 'error' } | null = null
  let lastHostMobileSignature: string | null = null
  let lastMobileStatusHtml: string | null = null
  let lastMobileAddressesHtml: string | null = null

  const botOptions = (selected: string): string => botOptionsHtml(host.snapshot()?.bots ?? [], selected, '（未配置）')

  /** Prefer the just-saved settings until the host snapshot catches up after `saveSettings`. */
  const liveSettings = (): SettingsView | undefined => {
    const hostSettings = host.snapshot()?.settings
    if (!settingsOverride) return hostSettings
    const matchesHost =
      hostSettings &&
      (hostSettings.enableMobileWeb ?? false) === (settingsOverride.enableMobileWeb ?? false) &&
      (hostSettings.mobileWebPort ?? DEFAULT_MOBILE_WEB_PORT) ===
        (settingsOverride.mobileWebPort ?? DEFAULT_MOBILE_WEB_PORT)
    return matchesHost ? hostSettings : settingsOverride
  }

  const mobileWebView = (): MobileWebView | null =>
    mobileOverride ?? host.snapshot()?.mobileWeb ?? null

  const mobileHostSignature = (snapshot: Snapshot | null): string =>
    JSON.stringify({
      mobileWeb: snapshot?.mobileWeb ?? null,
      enabled: snapshot?.settings?.enableMobileWeb ?? false,
      port: snapshot?.settings?.mobileWebPort ?? DEFAULT_MOBILE_WEB_PORT,
    })

  const stopMobilePoll = (): void => {
    mobilePollToken += 1
    if (mobilePollTimer !== null) {
      clearTimeout(mobilePollTimer)
      mobilePollTimer = null
    }
  }

  const values = (): FormValues => {
    const settings = liveSettings()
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
      enableMobileWeb: settings?.enableMobileWeb ?? false,
      mobileWebPort: settings?.mobileWebPort ?? DEFAULT_MOBILE_WEB_PORT,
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

  const showPortError = (message: string | null): void => {
    portError = message
    const input = root.querySelector<HTMLInputElement>('[data-field="mobileWebPort"]')
    if (input) {
      if (message) input.setAttribute('aria-invalid', 'true')
      else input.removeAttribute('aria-invalid')
    }
    const errorEl = root.querySelector<HTMLElement>('[data-role="mobile-port-error"]')
    if (errorEl) {
      errorEl.textContent = message ?? ''
      errorEl.classList.toggle('tf-hidden', !message)
    }
  }

  const updateCopyNoticeDom = (): void => {
    const notice = root.querySelector<HTMLElement>('[data-role="mobile-copy-notice"]')
    if (!notice) return
    if (!mobileCopyNotice) {
      notice.textContent = ''
      notice.className = 'tf-field__notice tf-hidden'
      return
    }
    notice.textContent = mobileCopyNotice.text
    notice.className = `tf-field__notice tf-field__notice--${mobileCopyNotice.tone}`
  }

  const renderMobileAddressesHtml = (view: MobileWebView | null, enabled: boolean): string => {
    if (!enabled) return ''
    const addresses = normalizeMobileAddresses(view?.addresses)
    if (view?.listening && addresses.length > 0) {
      const selected = addresses.find((address) => address.url === selectedMobileUrl) ?? addresses[0]!
      selectedMobileUrl = selected.url
      const pureUrl = pureMobileUrl(selected.url)
      let qrHtml = ''
      try {
        qrHtml = `<figure class="tf-mobile-qr" role="img" aria-label="手机网页版看板地址二维码：${escapeHtml(pureUrl)}">
          <div class="tf-mobile-qr__svg" aria-hidden="true">${renderQrSvg(pureUrl)}</div>
          <figcaption class="tf-mobile-qr__caption">扫码打开 ${escapeHtml(pureUrl)}</figcaption>
        </figure>`
      } catch {
        qrHtml = `<p class="tf-field__hint tf-danger">二维码生成失败，请复制上方地址访问。</p>`
      }
      const list = addresses
        .map((address) => {
          const isSelected = address.url === selected.url
          const kindLabel = mobileAddressKindLabel(address.kind)
          const kindClass = address.kind === 'tailscale' ? 'tailscale' : 'lan'
          return `<div class="tf-mobile-address${isSelected ? ' is-selected' : ''}">
            <button class="tf-mobile-address__select" type="button" data-role="mobile-select-address" data-url="${escapeHtml(address.url)}" aria-pressed="${isSelected ? 'true' : 'false'}" title="点击选择该地址的二维码">
              <span class="tf-mobile-address__kind tf-mobile-address__kind--${kindClass}">${kindLabel}</span>
              <span class="tf-mobile-address__url">${escapeHtml(address.url)}</span>
            </button>
            <button class="tf-mobile-copy-btn" type="button" data-role="mobile-copy" data-url="${escapeHtml(address.url)}" aria-label="复制地址 ${escapeHtml(address.url)}" title="复制地址">
              ${icon('copy', 14)}<span>复制</span>
            </button>
          </div>`
        })
        .join('')
      return `<div class="tf-mobile-address-list" role="group" aria-label="可用访问地址">${list}</div>${qrHtml}`
    }
    if (view?.listening && addresses.length === 0) {
      return `<p class="tf-field__hint tf-mobile-web__empty">未检测到可用局域网或 Tailscale 地址，请检查网络</p>`
    }
    if (view?.enabled && view.error) return ''
    return `<p class="tf-field__hint">保存配置并启动服务后，将在这里显示局域网 / Tailscale 访问地址与二维码。</p>`
  }

  const renderMobileDynamic = (): void => {
    const statusSlot = root.querySelector<HTMLElement>('[data-role="mobile-status"]')
    const addressSlot = root.querySelector<HTMLElement>('[data-role="mobile-addresses"]')
    const offNotice = root.querySelector<HTMLElement>('[data-role="mobile-off-notice"]')
    if (!statusSlot && !addressSlot && !offNotice) return
    const enabledBox = root.querySelector<HTMLInputElement>('[data-field="enableMobileWeb"]')
    const portInput = root.querySelector<HTMLInputElement>('[data-field="mobileWebPort"]')
    const fallback = values()
    const enabled = enabledBox ? enabledBox.checked : fallback.enableMobileWeb
    const portCheck = validateMobileWebPort(portInput?.value ?? String(fallback.mobileWebPort))
    const desiredPort = portCheck.ok ? portCheck.port : null
    const view = mobileWebView()
    if (offNotice) {
      let offText = mobileOffNotice(view, enabled)
      if (!enabled) {
        if (mobileApplying) offText = '正在应用配置…'
        else if (mobilePollError) offText = mobilePollError
        else if (mobilePollTimedOut) offText = MOBILE_WEB_POLL_TIMEOUT_TEXT
      }
      offNotice.textContent = offText ?? ''
      offNotice.classList.toggle('tf-hidden', !offText)
    }
    if (statusSlot) {
      const status = mobileStatusView(view, {
        enabled,
        port: desiredPort,
        applying: mobileApplying,
        timedOut: mobilePollTimedOut,
        pollError: mobilePollError,
      })
      const statusHtml = `${status.tone === 'error' ? icon('warning', 14) : ''}<span>${escapeHtml(status.text)}</span>`
      const statusKey = `${status.tone}\u0000${statusHtml}`
      if (statusKey !== lastMobileStatusHtml) {
        lastMobileStatusHtml = statusKey
        statusSlot.className = `tf-mobile-web__status tf-mobile-web__status--${status.tone}`
        statusSlot.innerHTML = statusHtml
      }
    }
    if (addressSlot) {
      const addressesHtml = renderMobileAddressesHtml(view, enabled)
      if (addressesHtml !== lastMobileAddressesHtml) {
        lastMobileAddressesHtml = addressesHtml
        addressSlot.innerHTML = addressesHtml
      }
    }
  }

  const startMobilePoll = (desiredEnabled: boolean, desiredPort: number): void => {
    stopMobilePoll()
    mobilePollTimedOut = false
    if (typeof orca === 'undefined' || typeof orca.plugin?.request !== 'function') {
      mobileApplying = false
      renderMobileDynamic()
      return
    }
    const token = mobilePollToken
    let attempts = 0
    let lastError: string | null = null
    const poll = async (): Promise<void> => {
      if (!open || token !== mobilePollToken) return
      attempts += 1
      try {
        const next = (await orca.plugin.request('taskflow.getSnapshot', {})) as Snapshot
        if (!open || token !== mobilePollToken) return
        lastError = null
        if (next?.mobileWeb) mobileOverride = next.mobileWeb
        if (next?.settings) settingsOverride = next.settings
        const view = mobileWebView()
        if (view && mobileStateSettled(view, desiredEnabled, desiredPort)) {
          mobileApplying = false
          mobilePollError = null
          mobilePollTimedOut = false
          renderMobileDynamic()
          return
        }
        renderMobileDynamic()
      } catch (failure) {
        if (!open || token !== mobilePollToken) return
        lastError = failure instanceof Error ? failure.message : String(failure)
      }
      if (attempts >= 20) {
        mobileApplying = false
        if (lastError && !mobileOverride) mobilePollError = `读取手机网页版看板状态失败：${lastError}`
        else mobilePollTimedOut = true
        renderMobileDynamic()
        return
      }
      mobilePollTimer = setTimeout(() => {
        void poll()
      }, 200)
    }
    mobilePollTimer = setTimeout(() => {
      void poll()
    }, 80)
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
            <section class="tf-field-group tf-mobile-web" data-role="mobile-settings">
              <div class="tf-mobile-web__head">
                <h3 class="tf-mobile-web__title">手机网页版看板</h3>
              </div>
              <label class="tf-field tf-field--inline tf-field--switch">
                <span class="tf-field__text">
                  <span class="tf-field__label">启用手机网页版看板</span>
                  <span class="tf-field__hint">仅限可信局域网/Tailscale 设备免密直连；修改开关或端口后需点击「保存配置」生效，无需重启 Orca。</span>
                </span>
                <span class="tf-switch">
                  <input class="tf-switch__input" type="checkbox" data-field="enableMobileWeb" aria-controls="tf-mobile-details" aria-expanded="${current.enableMobileWeb ? 'true' : 'false'}"${current.enableMobileWeb ? ' checked' : ''} />
                  <span class="tf-switch__track"></span>
                  <span class="tf-switch__knob"></span>
                  <span class="tf-sr-only">启用手机网页版看板</span>
                </span>
              </label>
              <p class="tf-field__hint tf-mobile-web__off-notice tf-hidden" data-role="mobile-off-notice" role="status" aria-live="polite"></p>
              <div class="tf-mobile-web__details${current.enableMobileWeb ? '' : ' tf-hidden'}" id="tf-mobile-details" data-role="mobile-details">
                <div class="tf-field">
                  <label class="tf-field__label" for="tf-mobile-port">监听端口</label>
                  <input class="tf-input" id="tf-mobile-port" type="number" min="${MOBILE_WEB_PORT_MIN}" max="${MOBILE_WEB_PORT_MAX}" step="1" inputmode="numeric" autocomplete="off" data-field="mobileWebPort" value="${escapeHtml(String(current.mobileWebPort))}" aria-describedby="tf-mobile-port-hint tf-mobile-port-error" />
                  <p class="tf-field__hint" id="tf-mobile-port-hint">1024–65535，默认 ${DEFAULT_MOBILE_WEB_PORT}；被占用时自动顺延并展示实际端口，修改后需点击「保存配置」生效。</p>
                  <p class="tf-field__error tf-danger tf-hidden" id="tf-mobile-port-error" data-role="mobile-port-error" role="alert"></p>
                </div>
                <div class="tf-field">
                  <span class="tf-field__label">当前状态</span>
                  <div class="tf-mobile-web__status" data-role="mobile-status" aria-live="polite"></div>
                </div>
                <div class="tf-field">
                  <span class="tf-field__label">访问地址与二维码</span>
                  <div data-role="mobile-addresses"></div>
                  <p class="tf-field__hint">二维码只编码纯访问地址，不含任何参数或口令。</p>
                  <p class="tf-field__notice${mobileCopyNotice ? ` tf-field__notice--${mobileCopyNotice.tone}` : ' tf-hidden'}" data-role="mobile-copy-notice" role="status" aria-live="polite">${mobileCopyNotice ? escapeHtml(mobileCopyNotice.text) : ''}</p>
                </div>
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
    portError = null
    lastBotSignature = botListSignature(host.snapshot()?.bots)
    lastHostMobileSignature = mobileHostSignature(host.snapshot())
    lastMobileStatusHtml = null
    lastMobileAddressesHtml = null
    if (activeTab === 'board') {
      renderGithubRepoList(current.githubIssueExcludedRepos)
      renderMobileDynamic()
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
    stopMobilePoll()
    mobileApplying = false
    mobilePollTimedOut = false
    mobilePollError = null
    portError = null
    selectedMobileUrl = null
    mobileOverride = null
    settingsOverride = null
    mobileCopyNotice = null
    lastHostMobileSignature = null
    lastMobileStatusHtml = null
    lastMobileAddressesHtml = null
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
    const mobileEnabled = pick<HTMLInputElement>('enableMobileWeb')
    const mobilePort = pick<HTMLInputElement>('mobileWebPort')
    const parsedPort = validateMobileWebPort(mobilePort?.value ?? '')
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
      enableMobileWeb: mobileEnabled?.checked ?? false,
      mobileWebPort: parsedPort.ok ? parsedPort.port : (liveSettings()?.mobileWebPort ?? DEFAULT_MOBILE_WEB_PORT),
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
    const portInput = root.querySelector<HTMLInputElement>('[data-field="mobileWebPort"]')
    const portCheck = validateMobileWebPort(
      portInput?.value ?? String(liveSettings()?.mobileWebPort ?? DEFAULT_MOBILE_WEB_PORT),
    )
    if (!portCheck.ok) {
      showPortError(portCheck.message)
      portInput?.focus?.()
      portInput?.scrollIntoView?.({ block: 'nearest' })
      return
    }
    showPortError(null)
    saving = true
    error = null
    mobileCopyNotice = null
    updateCopyNoticeDom()
    const beforeSettings = host.snapshot()?.settings
    const beforeEnabled = beforeSettings?.enableMobileWeb ?? false
    const beforePort = beforeSettings?.mobileWebPort ?? DEFAULT_MOBILE_WEB_PORT
    const saveButton = root.querySelector<HTMLButtonElement>('[data-role="drawer-save"]')
    if (saveButton) {
      saveButton.disabled = true
      saveButton.textContent = '保存中…'
    }
    try {
      const form = readForm()
      const answer = await orca.plugin.request('taskflow.saveSettings', form)
      saving = false
      const saved = answer.settings
      const savedEnabled = saved?.enableMobileWeb ?? form.enableMobileWeb
      const savedPort = saved?.mobileWebPort ?? form.mobileWebPort
      const mobileChanged = savedEnabled !== beforeEnabled || savedPort !== beforePort
      host.onSaved(saved)
      if (mobileChanged) {
        // Mobile start/stop rebinds asynchronously: keep the drawer open and poll until the
        // snapshot reflects the new listening state, so the effective port and QR appear in place.
        settingsOverride = saved
        mobileOverride = null
        mobilePollError = null
        mobilePollTimedOut = false
        mobileApplying = true
        draft = null
        render()
        startMobilePoll(savedEnabled, savedPort)
      } else {
        close()
      }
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
    else if (role === 'mobile-copy') {
      const url = pureMobileUrl(target?.dataset.url ?? '')
      if (url) {
        void copyText(url).then((ok) => {
          mobileCopyNotice = ok
            ? { text: `已复制地址：${url}`, tone: 'ok' }
            : { text: '复制失败，请手动选中地址复制', tone: 'error' }
          updateCopyNoticeDom()
        })
      }
    } else if (role === 'mobile-select-address') {
      const url = target?.dataset.url ?? ''
      if (url) {
        selectedMobileUrl = url
        renderMobileDynamic()
        const buttons = root.querySelectorAll<HTMLButtonElement>('[data-role="mobile-select-address"]')
        if (buttons && typeof buttons.length === 'number') {
          for (const button of buttons) {
            if (button?.dataset?.url === url) {
              button.focus()
              break
            }
          }
        }
      }
    } else if (role === 'tab-board' || role === 'tab-cli') {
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

  root.addEventListener('change', (event) => {
    const target = event.target as HTMLInputElement | null
    if (target?.dataset?.field !== 'enableMobileWeb') return
    mobilePollTimedOut = false
    mobilePollError = null
    const details = root.querySelector<HTMLElement>('[data-role="mobile-details"]')
    if (details) details.classList.toggle('tf-hidden', !target.checked)
    target.setAttribute('aria-expanded', target.checked ? 'true' : 'false')
    if (!target.checked) {
      const portInput = root.querySelector<HTMLInputElement>('[data-field="mobileWebPort"]')
      if (portInput && !validateMobileWebPort(portInput.value).ok) {
        portInput.value = String(liveSettings()?.mobileWebPort ?? DEFAULT_MOBILE_WEB_PORT)
      }
      showPortError(null)
    }
    mobileCopyNotice = null
    updateCopyNoticeDom()
    renderMobileDynamic()
  })

  root.addEventListener('focusout', (event) => {
    const target = event.target as HTMLInputElement | null
    if (target?.dataset?.field !== 'mobileWebPort') return
    const check = validateMobileWebPort(target.value)
    if (!check.ok) {
      showPortError(check.message)
      return
    }
    showPortError(null)
    renderMobileDynamic()
  })

  root.addEventListener('input', (event) => {
    const target = event.target as HTMLInputElement | null
    if (target?.dataset?.field !== 'mobileWebPort' || !portError) return
    if (validateMobileWebPort(target.value).ok) showPortError(null)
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
      stopMobilePoll()
      mobileApplying = false
      mobilePollTimedOut = false
      mobilePollError = null
      portError = null
      selectedMobileUrl = null
      mobileOverride = null
      settingsOverride = null
      mobileCopyNotice = null
      lastHostMobileSignature = null
      lastMobileStatusHtml = null
      lastMobileAddressesHtml = null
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
      if (signature !== lastBotSignature) {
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
      }
      // The mobile service reconciles asynchronously; repaint only its status/address slots.
      const mobileSignature = mobileHostSignature(snapshot)
      if (mobileSignature !== lastHostMobileSignature) {
        lastHostMobileSignature = mobileSignature
        if (!mobileApplying && snapshot.mobileWeb) mobileOverride = snapshot.mobileWeb
        if (!mobileApplying) renderMobileDynamic()
      }
    },
  }
}
