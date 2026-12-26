// The one settings drawer both surfaces open from their gear button: orchestrator/closeout bot,
// the prompt-protocol hook, the poll interval and the archive fold window. It reads the current
// values from the latest snapshot and saves through `taskflow.saveSettings`.
import type {
  AnswerNeedsYouResponse,
  ListIssuesResult,
  MobileWebAddress,
  MobileWebView,
  NeedsYouContextResponse,
  NeedsYouExplanationEntry,
  NeedsYouSourceHop,
  NeedsYouSpeakerKind,
  SettingsView,
  Snapshot,
  WatchdogView,
} from '../protocol.ts'
import { botOptionsHtml, escapeHtml } from './format.ts'
import { icon } from './icons.ts'
import { avatarHtml } from './avatar.ts'
import { hydrateBotAvatars } from './bot-avatars.ts'
import { parseRepoListSetting } from '../github-issues.ts'
import { mountAgentCliPanel, type AgentCliPanel } from './agent-cli-panel.ts'
import { mountWorkerRoutesPanel, type WorkerRoutesPanel } from './worker-routes-panel.ts'
import { renderQrSvg } from '../mobile-qr.ts'
// The safe, dependency-free Markdown renderer is frozen and shared by both surfaces; the desktop
// review drawer imports it read-only instead of growing a second, divergent renderer.
// @ts-ignore -- frozen plain-JS module ships without a declaration file
import { renderMarkdown } from '../mobile/markdown.js'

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

export type SettingsTab = 'board' | 'cli' | 'worker-routes'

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
  let workerRoutesPanel: WorkerRoutesPanel | null = null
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
    workerRoutesPanel?.dispose()
    workerRoutesPanel = null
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
              <button class="tf-settings-tab${activeTab === 'board' ? ' is-active' : ''}" type="button" role="tab" aria-selected="${activeTab === 'board' ? 'true' : 'false'}" data-role="tab-board">看板</button>
              <button class="tf-settings-tab${activeTab === 'cli' ? ' is-active' : ''}" type="button" role="tab" aria-selected="${activeTab === 'cli' ? 'true' : 'false'}" data-role="tab-cli">CLI</button>
              <button class="tf-settings-tab${activeTab === 'worker-routes' ? ' is-active' : ''}" type="button" role="tab" aria-selected="${activeTab === 'worker-routes' ? 'true' : 'false'}" data-role="tab-worker-routes">Worker 路由</button>
            </div>
          </header>
          <div class="tf-drawer__body tf-scroll${activeTab === 'worker-routes' ? ' tf-drawer__body--flush' : ''}">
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
            <div class="tf-settings-pane tf-settings-pane--fill${activeTab === 'worker-routes' ? '' : ' tf-hidden'}" data-role="pane-worker-routes">
              <div class="tf-wr-root" data-role="worker-routes-panel"></div>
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
    } else if (activeTab === 'cli') {
      const panelRoot = root.querySelector<HTMLElement>('[data-role="cli-panel"]')
      if (panelRoot) cliPanel = mountAgentCliPanel(panelRoot)
    } else {
      const panelRoot = root.querySelector<HTMLElement>('[data-role="worker-routes-panel"]')
      if (panelRoot) {
        workerRoutesPanel = mountWorkerRoutesPanel(panelRoot, {
          request: (name, input) => orca.plugin.request(name, input),
        })
      }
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
    workerRoutesPanel?.dispose()
    workerRoutesPanel = null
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
    } else if (role === 'tab-board' || role === 'tab-cli' || role === 'tab-worker-routes') {
      const next: SettingsTab = role === 'tab-worker-routes' ? 'worker-routes' : role === 'tab-cli' ? 'cli' : 'board'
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

/* ---------------------------------------------------------------- needs-you review drawer (v0.9.0) */

/** One pending `needs-you` item the wide review drawer can page through. */
export type NeedsYouItem = NonNullable<NeedsYouContextResponse['items']>[number]

/** One answered sub-question, mirroring `AnswerNeedsYouRequest.answers`. */
export type NeedsYouSelection = { questionIndex: number; optionIndexes: number[] }

/**
 * The pending items a drawer pages through. Older payloads may not carry `items[]`; synthesise a
 * single item from the top-level question so the drawer always has a stable title and switch list.
 */
export function needsYouItems(context: NeedsYouContextResponse | null): NeedsYouItem[] {
  if (!context) return []
  const items = context.items ?? []
  if (items.length > 0) return items
  return [
    {
      itemNumber: context.itemNumber,
      itemVersion: context.itemVersion,
      decisionId: context.decisionId,
      // The top-bar title must always be the card/task title supplied by the caller; the question
      // belongs only to the lower decision area, so never promote it to the header here.
      title: '',
      ask: context.question.gist ?? '',
    },
  ]
}

/**
 * Keep the pager's item list stable across fetches. A full `items[]` replaces it; a backend that only
 * returns the current item is merged by `decisionId`/`itemNumber` instead of collapsing the pager to
 * one entry. The first payload always seeds the list.
 */
export function mergeNeedsYouItemList(
  previous: readonly NeedsYouItem[],
  context: NeedsYouContextResponse | null,
): NeedsYouItem[] {
  if (!context) return [...previous]
  const fresh = context.items ?? []
  // A multi-item payload is the authoritative pending list: drop items that are no longer pending
  // (e.g. already answered) instead of keeping stale pager entries around.
  if (fresh.length > 1) return [...fresh]
  if (fresh.length === 0) return previous.length > 0 ? [...previous] : needsYouItems(context)
  // A single echoed item may be just "the current one": merge it by identity. A single item whose
  // identity is not in the previous list is authoritative too — it is the only remaining pending
  // decision, so replace the list instead of keeping an already-closed entry clickable.
  if (previous.length === 0) return [...fresh]
  const item = fresh[0]!
  const index = previous.findIndex((entry) => needsYouItemsOverlap(entry, item))
  if (index < 0) return [...fresh]
  const merged = [...previous]
  merged[index] = { ...merged[index], ...item }
  return merged
}

/** Two pager items are the same when either identity field they both carry matches. */
function needsYouItemsOverlap(left: NeedsYouItem, right: NeedsYouItem): boolean {
  const decisionMatch = Boolean(left.decisionId && right.decisionId && left.decisionId === right.decisionId)
  const numberMatch =
    left.itemNumber != null && right.itemNumber != null && left.itemNumber === right.itemNumber
  return decisionMatch || numberMatch
}

/** A stable identity string for one pager item (`decisionId|itemNumber`, title only when neither exists). */
export function needsYouItemIdentity(item: NeedsYouItem | undefined): string {
  if (!item) return ''
  if (item.decisionId || item.itemNumber != null) {
    return `${item.decisionId ?? ''}|${item.itemNumber != null ? String(item.itemNumber) : ''}`
  }
  return item.title
}

/** Whether a fetch moved to a different item or replaced the same index with another identity. */
export function contextItemChanged(
  previousItem: NeedsYouItem | undefined,
  previousIndex: number,
  nextItem: NeedsYouItem | undefined,
  nextIndex: number,
): boolean {
  return previousIndex !== nextIndex || needsYouItemIdentity(previousItem) !== needsYouItemIdentity(nextItem)
}

/** Re-locate the pager index matching the freshly fetched context; fallback clamps to bounds. */
export function resolveContextItemIndex(
  items: readonly NeedsYouItem[],
  context: NeedsYouContextResponse | null,
  fallbackIndex: number,
): number {
  const index = items.findIndex((entry) => contextMatchesItem(context, entry))
  if (index >= 0) return index
  return Math.min(Math.max(0, fallbackIndex), Math.max(0, items.length - 1))
}

/** Whether a fetched context really belongs to the pager item currently being shown. */
export function contextMatchesItem(
  context: NeedsYouContextResponse | null,
  item: NeedsYouItem | undefined,
): boolean {
  if (!context || !item) return false
  const itemHasIdentity = Boolean(item.decisionId) || item.itemNumber != null
  if (!itemHasIdentity) return true
  // Every identity field present on BOTH sides must agree; at least one field must be comparable,
  // otherwise a payload that omits decisionId/itemNumber could display or submit another item.
  let compared = 0
  if (item.decisionId && context.decisionId) {
    if (item.decisionId !== context.decisionId) return false
    compared += 1
  }
  if (item.itemNumber != null && context.itemNumber != null) {
    if (item.itemNumber !== context.itemNumber) return false
    compared += 1
  }
  return compared > 0
}

/** Wrap the `‹ 1 / 2 ›` pager index; an empty list always resolves to 0. */
export function cycleNeedsYouIndex(index: number, total: number, delta: number): number {
  if (!Number.isInteger(total) || total <= 0) return 0
  const current = Number.isInteger(index) ? index : 0
  return ((current + delta) % total + total) % total
}

/** Single-choice replaces the selection; multi-choice toggles one option. */
export function toggleNeedsYouOption(current: readonly number[], optionIndex: number, multi: boolean): number[] {
  if (!multi) return [optionIndex]
  const set = new Set(current)
  if (set.has(optionIndex)) set.delete(optionIndex)
  else set.add(optionIndex)
  return [...set].sort((left, right) => left - right)
}

/** Every sub-question needs at least one chosen option before「确认提交」turns on. */
export function needsYouCanSubmit(
  decisions: readonly { question: string }[] | undefined,
  selections: readonly NeedsYouSelection[],
  submitting: boolean,
): boolean {
  if (submitting) return false
  const list = decisions ?? []
  if (list.length === 0) return false
  return list.every((_, questionIndex) => (selections[questionIndex]?.optionIndexes.length ?? 0) > 0)
}

/** Assemble the RPC answers array. The optional free-text reply rides on the first answer. */
export function buildNeedsYouAnswers(
  decisions: readonly { question: string }[] | undefined,
  selections: readonly NeedsYouSelection[],
  note?: string,
): NeedsYouSelection[] {
  const text = (note ?? '').trim()
  return (decisions ?? [])
    .map((_, questionIndex) => ({
      questionIndex,
      optionIndexes: [...(selections[questionIndex]?.optionIndexes ?? [])],
      ...(questionIndex === 0 && text.length > 0 ? { text } : {}),
    }))
    .filter((answer) => answer.optionIndexes.length > 0)
}

/** The exact Chinese notice for a CAS conflict / already-closed decision. */
export function needsYouConflictText(conflict: 'item_changed' | 'decision_closed' | undefined): string {
  if (conflict === 'decision_closed') return '这条待拍板已经处理过了，无需重复提交。'
  if (conflict === 'item_changed') return '这张卡片的状态已更新，请刷新后重新拍板。'
  return '提交没有成功，请刷新后重试。'
}

/** The primary button label while a submission is in flight (double-clicks are ignored). */
export function needsYouSubmitLabel(submitting: boolean): string {
  return submitting ? '提交中…' : '确认提交'
}

/** Whether the drawer shows the「主对话说明 / 来源 Bot 原话」segmented switch. */
export function needsYouHasDownstreamSource(context: NeedsYouContextResponse | null): boolean {
  if (!context) return false
  return Boolean(context.downstreamChatId || context.downstreamBotName || context.explanation.sourceBotName)
}

/** The second tab's label, naming the downstream bot that asked when known. */
export function needsYouDownstreamLabel(context: NeedsYouContextResponse | null): string {
  const name = context?.downstreamBotName || context?.explanation.sourceBotName || ''
  return name ? `来源 Bot 原话（${name}）` : '来源 Bot 原话'
}

/* --- v0.9.1 §5 four-layer needs-you reading --- */

/** Map a speaker kind to the small role chip label; `unknown`/absent renders no chip. */
export function needsYouSpeakerLabel(kind: NeedsYouSpeakerKind | undefined): string {
  switch (kind) {
    case 'owner':
      return '你'
    case 'bot':
      return 'Bot'
    case 'plugin':
      return '插件'
    case 'worker':
      return 'Worker'
    case 'run':
      return '运行'
    default:
      return ''
  }
}

/** Collapse whitespace and strip Markdown noise, so a repeated summary and body compare equal. */
export function needsYouNormalizeText(value: string | undefined): string {
  return (value ?? '').replace(/[#>*_`~-]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/** The main-card「置顶」entry: the flagged core, else the latest, else the final one. */
export function needsYouCoreEntry(
  entries: readonly NeedsYouExplanationEntry[],
): NeedsYouExplanationEntry | undefined {
  if (entries.length === 0) return undefined
  return entries.find((entry) => entry.isCore === true) ?? entries.find((entry) => entry.isLatest === true) ?? entries[entries.length - 1]
}

/** Whether a payload carries any v0.9.1 structured field; otherwise the drawer keeps the v0.9.0 flat read. */
export function needsYouHasStructuredExplanation(context: NeedsYouContextResponse | null): boolean {
  if (!context) return false
  const explanation = context.explanation
  if (explanation.coreSummary) return true
  if ((explanation.sourceChain?.length ?? 0) > 0) return true
  return (explanation.entries ?? []).some(
    (entry) =>
      entry.index != null ||
      Boolean(entry.speakerKind) ||
      Boolean(entry.speakerName) ||
      Boolean(entry.speakerBotId) ||
      entry.isCore != null ||
      entry.isLatest != null,
  )
}

function needsYouInitial(name: string): string {
  return (name || '').trim().slice(0, 1) || '?'
}

/** A speaker's real face: the bot's resolved avatar when a botId is known, else an initials chip. */
export function needsYouSpeakerAvatar(
  speaker: { speakerKind?: NeedsYouSpeakerKind; speakerName?: string; speakerBotId?: string } | undefined,
): string {
  const name = speaker?.speakerName || (speaker?.speakerKind === 'owner' ? '你' : '')
  const initials = needsYouInitial(name)
  if (speaker?.speakerBotId) {
    return avatarHtml(
      { kind: 'botAvatar', botId: speaker.speakerBotId, fingerprint: '', fallbackInitials: initials, fallbackTone: name || speaker.speakerBotId },
      'sm',
    )
  }
  return avatarHtml({ kind: 'initials', value: initials, tone: name }, 'sm')
}

function needsYouRoleChip(kind: NeedsYouSpeakerKind | undefined): string {
  const label = needsYouSpeakerLabel(kind)
  return label ? `<span class="tf-ny-role">${escapeHtml(label)}</span>` : ''
}

/** Layer 1 · the source chain bar (`发起方 → 转呈方`); hidden for a single hop or none. */
export function needsYouSourceChainHtml(hops: readonly NeedsYouSourceHop[] | undefined): string {
  if (!hops || hops.length < 2) return ''
  const parts = hops.map((hop) => {
    const name = hop.botName || (hop.kind === 'owner' ? '你' : '')
    const avatar = hop.botId
      ? avatarHtml(
          { kind: 'botAvatar', botId: hop.botId, fingerprint: '', fallbackInitials: needsYouInitial(name), fallbackTone: name || hop.botId },
          'sm',
        )
      : avatarHtml({ kind: 'initials', value: needsYouInitial(name), tone: name }, 'sm')
    const verb = hop.role === 'originator' ? '提出方案' : '整理待拍板'
    return `<span class="tf-ny-chain__hop"><span class="tf-ny-chain__avatar">${avatar}</span><span class="tf-ny-chain__name">${escapeHtml(name)}</span><span class="tf-ny-chain__verb">${escapeHtml(verb)}</span></span>`
  })
  return `<div class="tf-ny-chain" aria-label="来源脉络">${parts.join('<span class="tf-ny-chain__arrow" aria-hidden="true">→</span>')}</div>`
}

/**
 * Layer 2 · the pinned「最新待拍板重点」card. The body and the `coreSummary` are de-duplicated by a
 * whitespace-stripped comparison, so the same text is never printed twice; when they differ, the
 * summary shows as a weaker background note above the body. A missing timestamp renders no time.
 */
export function needsYouCoreCardHtml(
  core: NeedsYouExplanationEntry | undefined,
  coreSummary: string | undefined,
): string {
  if (!core && !coreSummary) return ''
  const name = core?.speakerName || (core?.speakerKind === 'owner' ? '你' : '编排助手')
  let bodyMarkdown = core?.markdown ?? ''
  let summaryBlock = ''
  if (coreSummary && coreSummary.trim() !== '') {
    const bodyNorm = needsYouNormalizeText(bodyMarkdown)
    const summaryNorm = needsYouNormalizeText(coreSummary)
    if (bodyNorm === '') bodyMarkdown = coreSummary
    else if (bodyNorm === summaryNorm) {
      // Identical text: keep the body only.
    } else if (summaryNorm.includes(bodyNorm)) {
      // The summary is the more complete one: promote it to the body and drop the shorter copy.
      bodyMarkdown = coreSummary
    } else if (bodyNorm.includes(summaryNorm)) {
      // The body already contains the summary: skip the weaker duplicate block.
    } else {
      summaryBlock = `<div class="tf-ny-core__summary tf-ny-md">${renderMarkdown(coreSummary)}</div>`
    }
  }
  const head = core
    ? `<div class="tf-ny-core__head">
        <div class="tf-ny-core__who">
          <span class="tf-ny-core__avatar">${needsYouSpeakerAvatar(core)}</span>
          <span class="tf-ny-core__name">${escapeHtml(name)}</span>
          ${needsYouRoleChip(core.speakerKind)}
        </div>
        <div class="tf-ny-core__meta">
          <span class="tf-ny-core__badge">最新 · 对应下方选项</span>
          ${core.timestamp ? `<span class="tf-ny-core__time">${escapeHtml(core.timestamp)}</span>` : ''}
        </div>
      </div>`
    : ''
  return `<article class="tf-ny-core">${head}<div class="tf-ny-core__body tf-ny-md">${renderMarkdown(bodyMarkdown)}</div>${summaryBlock}</article>`
}

/** Layer 3 · the default-collapsed「前序对话脉络（N 条）」timeline of earlier entries. */
export function needsYouPriorHtml(
  priorEntries: readonly NeedsYouExplanationEntry[],
  hasMore: boolean,
): string {
  const more = hasMore
    ? `<div class="tf-ny-more"><button class="tf-ny-more__btn" type="button" data-ny="more">展开更早对话 ▾</button></div>`
    : ''
  if (priorEntries.length === 0) return more
  const cards = priorEntries
    .map((entry, index) => {
      const number = (entry.index ?? index) + 1
      const name =
        entry.speakerName ||
        (entry.speakerKind === 'owner' ? '你' : entry.role === 'user' ? '你' : '')
      return `<div class="tf-ny-tl">
        <div class="tf-ny-tl__head">
          <div class="tf-ny-tl__who">
            <span class="tf-ny-tl__num">#${number}</span>
            <span class="tf-ny-tl__avatar">${needsYouSpeakerAvatar(entry)}</span>
            <span class="tf-ny-tl__name">${escapeHtml(name)}</span>
            ${needsYouRoleChip(entry.speakerKind)}
          </div>
          ${entry.timestamp ? `<span class="tf-ny-tl__time">${escapeHtml(entry.timestamp)}</span>` : ''}
        </div>
        <div class="tf-ny-tl__body tf-ny-md">${renderMarkdown(entry.markdown)}</div>
      </div>`
    })
    .join('')
  return `<details class="tf-ny-prior">
    <summary class="tf-ny-prior__summary">前序对话脉络（${priorEntries.length} 条）<span class="tf-ny-prior__caret" aria-hidden="true">▾</span></summary>
    <div class="tf-ny-timeline">${cards}${more}</div>
  </details>`
}

export type NeedsYouDrawerHost = {
  /** The bot that owns a chat, so「去原对话」opens the right `--bot`. */
  botIdForChat?(chatId: string): string | undefined
  onJump?(chatId: string, botId?: string): void
  onLockChange?(): void
  onToast?(message: string): void
  /** A successful submission should refresh the board (the card advanced). */
  onSubmitted?(): void
  /** Called after close so the owner can re-find (and focus) the card; false means it could not. */
  onClosed?(chatId: string): boolean | void
}

export type NeedsYouDrawerOpenInput = {
  chatId: string
  title?: string
  summary?: string
}

export type NeedsYouDrawer = {
  open(card: NeedsYouDrawerOpenInput): void
  close(): void
  isOpen(): boolean
  refresh(): void
}

const NEEDS_YOU_INITIAL_LIMIT = 8
const NEEDS_YOU_EXPAND_STEP = 8

/**
 * The wide (600px) right slide-out that reads a `needs-you` explanation and takes the decision on the
 * same screen. It owns one on-demand `getNeedsYouContext` fetch per item/source/limit and submits via
 * the CAS/idempotent `answerNeedsYou` RPC; a `409`-style conflict is shown with a refresh affordance
 * instead of silently closing.
 */
export function mountNeedsYouDrawer(root: HTMLElement, host: NeedsYouDrawerHost): NeedsYouDrawer {
  let open = false
  let chatId = ''
  let fallbackTitle = ''
  let fallbackSummary = ''
  let context: NeedsYouContextResponse | null = null
  let itemList: NeedsYouItem[] = []
  let itemIndex = 0
  let source: 'orchestrator' | 'downstream' | null = null
  let limit = NEEDS_YOU_INITIAL_LIMIT
  let selections: NeedsYouSelection[] = []
  let note = ''
  let loading = false
  let submitting = false
  let fetchError: string | null = null
  let submitError: string | null = null
  let conflict: 'item_changed' | 'decision_closed' | null = null
  let lastFocused: HTMLElement | null = null
  let fetchToken = 0
  let clientRequestId = ''
  let pendingFocus = false

  const currentItem = (): NeedsYouItem | undefined => itemList[itemIndex]

  /** Every item switch starts from a clean request identity and initial read window. */
  function resetForItem(): void {
    selections = []
    note = ''
    conflict = null
    submitError = null
    clientRequestId = ''
    source = null
    limit = NEEDS_YOU_INITIAL_LIMIT
  }

  async function fetchContext(options: {
    sourceOverride?: 'orchestrator' | 'downstream'
    restoreSourceOnFailure?: 'orchestrator' | 'downstream' | null
  } = {}): Promise<void> {
    const token = ++fetchToken
    const requestSource = options.sourceOverride ?? source
    const sourceBefore = source
    loading = true
    fetchError = null
    render()
    const item = currentItem()
    const request: {
      chatId: string
      decisionId?: string
      itemNumber?: number
      source?: 'orchestrator' | 'downstream'
      limit?: number
    } = { chatId, limit }
    if (item?.decisionId) request.decisionId = item.decisionId
    if (item?.itemNumber != null) request.itemNumber = item.itemNumber
    if (requestSource) request.source = requestSource
    try {
      const answer = await orca.plugin.request('taskflow.getNeedsYouContext', request)
      if (token !== fetchToken) return
      context = answer
      // Capture the old item identity before the list is replaced/merged: an authoritative single-item
      // response may replace the SAME index with a different item, which must still reset all
      // item-scoped state (answers, note, conflict, idempotency key).
      const previousItem = itemList[itemIndex]
      const previousIndex = itemIndex
      // Keep the first item list so a backend that only echoes the current item cannot shrink the pager.
      itemList = mergeNeedsYouItemList(itemList, answer)
      if (!source || options.sourceOverride) source = answer.explanation.source
      loading = false
      fetchError = null
      // An authoritative list may be reordered (a previously-first item was answered). Re-locate the
      // index by the fetched context identity instead of trusting the old numeric index.
      const nextIndex = resolveContextItemIndex(itemList, answer, itemIndex)
      const nextItem = itemList[nextIndex]
      if (contextItemChanged(previousItem, previousIndex, nextItem, nextIndex)) {
        selections = []
        note = ''
        conflict = null
        submitError = null
        clientRequestId = ''
      }
      itemIndex = nextIndex
      // Match the design's default: preselect each question's recommended option the first time a
      // payload arrives, so the person can confirm (or change) rather than start from nothing.
      if (selections.length === 0) {
        selections = (answer.question.decisions ?? []).map((decision, questionIndex) => {
          const recommendedIndex = decision.options.findIndex((option) => option.recommended === true)
          return { questionIndex, optionIndexes: recommendedIndex >= 0 ? [recommendedIndex] : [] }
        })
      }
      render()
    } catch (failure) {
      if (token !== fetchToken) return
      loading = false
      fetchError = `拉取解释失败：${failure instanceof Error ? failure.message : String(failure)}`
      // A source switch that fails must not leave the new tab highlighted over the old explanation.
      if (options.sourceOverride) source = options.restoreSourceOnFailure ?? sourceBefore
      // A failed refresh keeps the last good explanation on screen; only an initial failure falls
      // back to the card summary (handled in render).
      render()
    }
  }

  function selectItem(nextIndex: number): void {
    itemIndex = cycleNeedsYouIndex(nextIndex, itemList.length, 0)
    resetForItem()
    // Never let the previous item's options/explanation drive this item while its own fetch is in
    // flight or fails: clearing the context disables submit and shows the loading/fallback state.
    context = null
    fetchError = null
    void fetchContext()
  }

  function setSource(next: 'orchestrator' | 'downstream'): void {
    if (source === next) return
    submitError = null
    conflict = null
    // Commit the new source only after a successful fetch; on failure stay on the old source.
    void fetchContext({ sourceOverride: next, restoreSourceOnFailure: source })
  }

  function isSelected(questionIndex: number, optionIndex: number): boolean {
    return selections[questionIndex]?.optionIndexes.includes(optionIndex) === true
  }

  function onOptionToggle(questionIndex: number, optionIndex: number, multi: boolean): void {
    const current = selections[questionIndex]?.optionIndexes ?? []
    const next: NeedsYouSelection[] = selections.map((entry) => ({ ...entry, optionIndexes: [...entry.optionIndexes] }))
    while (next.length <= questionIndex) next.push({ questionIndex: next.length, optionIndexes: [] })
    next[questionIndex] = { questionIndex, optionIndexes: toggleNeedsYouOption(current, optionIndex, multi) }
    selections = next
    render()
  }

  async function submit(): Promise<void> {
    if (submitting) return
    const item = currentItem()
    // Identity guard: never pair an old item's answers with the current pager item's CAS fields.
    if (!context || !contextMatchesItem(context, item)) {
      submitError = '当前条目已变化，请刷新后重试'
      render()
      return
    }
    const decisions = context.question.decisions
    if (!needsYouCanSubmit(decisions, selections, submitting)) return
    submitting = true
    conflict = null
    submitError = null
    if (!clientRequestId) {
      const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : String(Date.now())
      clientRequestId = `needs-you-${random}`
    }
    render()
    try {
      const payload = {
        chatId,
        ...(item?.itemNumber != null ? { itemNumber: item.itemNumber } : {}),
        ...(item?.itemVersion != null ? { itemVersion: item.itemVersion } : {}),
        ...(item?.decisionId ? { decisionId: item.decisionId } : {}),
        clientRequestId,
        answers: buildNeedsYouAnswers(decisions, selections, note),
      }
      const answer: AnswerNeedsYouResponse = await orca.plugin.request('taskflow.answerNeedsYou', payload)
      submitting = false
      if (answer.ok) {
        clientRequestId = ''
        const successMessage = '已提交拍板'
        close()
        host.onToast?.(successMessage)
        host.onSubmitted?.()
        return
      }
      if (answer.conflict) conflict = answer.conflict
      else submitError = answer.error ?? '提交失败，请重试'
      render()
    } catch (failure) {
      submitting = false
      submitError = `提交失败：${failure instanceof Error ? failure.message : String(failure)}`
      render()
    }
  }

  function render(): void {
    if (!open) return
    const items = itemList.length > 0 ? itemList : needsYouItems(context)
    const item = items[itemIndex]
    // Card/task title first; a question is never allowed to become the drawer header.
    const title = fallbackTitle || item?.title || '待你确认'
    const active = document.activeElement as HTMLElement | null
    const focusedOption = active?.dataset?.nyOption ?? null
    const focusedAction = active?.dataset?.ny ?? null
    const noteFocused = active?.dataset?.nyNote !== undefined
    const hasDownstream = needsYouHasDownstreamSource(context)
    const consistent = contextMatchesItem(context, item)
    const decisions = consistent && context ? context.question.decisions : []
    const pager =
      items.length > 1
        ? `<div class="tf-ny-pager" role="group" aria-label="多条待拍板切换">
            <button class="tf-ny-pager__btn" type="button" data-ny="prev" aria-label="上一条">‹</button>
            <span class="tf-ny-pager__count">${itemIndex + 1} / ${items.length}</span>
            <button class="tf-ny-pager__btn" type="button" data-ny="next" aria-label="下一条">›</button>
          </div>`
        : ''
    const sourceTabs = hasDownstream
      ? `<div class="tf-ny-source" role="tablist" aria-label="解释来源">
          <button class="tf-ny-source__tab${source !== 'downstream' ? ' is-active' : ''}" type="button" role="tab" aria-selected="${source !== 'downstream'}" data-ny="source" data-source="orchestrator">主对话说明</button>
          <button class="tf-ny-source__tab${source === 'downstream' ? ' is-active' : ''}" type="button" role="tab" aria-selected="${source === 'downstream'}" data-ny="source" data-source="downstream">${escapeHtml(needsYouDownstreamLabel(context))}</button>
        </div>`
      : ''
    let reading = ''
    if (loading) {
      reading = `<div class="tf-ny-loading"><span class="tf-dot tf-dot--accent tf-pulse"></span>正在加载选项前解释…</div>`
    } else if (fetchError && !context) {
      reading = `<div class="tf-ny-fallback" role="alert">
          <div class="tf-ny-fallback__head">${icon('warning', 14)}<span>${escapeHtml(fetchError)}</span></div>
          <p class="tf-ny-fallback__summary">${escapeHtml(fallbackSummary || '暂时无法读取完整解释，先展示决策摘要。')}</p>
          <button class="tf-ny-retry" type="button" data-ny="retry">${icon('refresh', 13)}重试拉取</button>
        </div>`
    } else if (context && consistent) {
      const entries = context.explanation.entries ?? []
      const structured = needsYouHasStructuredExplanation(context)
      let body: string
      let expand = ''
      if (structured) {
        // v0.9.1 §5 four layers: source chain → pinned core card → collapsed prior timeline. The
        // lower decision area is drawn separately below; its「展开更早对话」lives inside the timeline.
        const core = needsYouCoreEntry(entries)
        const coreIndex = core ? entries.indexOf(core) : -1
        const priorEntries = core ? entries.filter((_, index) => index !== coreIndex) : entries.slice()
        const chain = needsYouSourceChainHtml(context.explanation.sourceChain)
        const coreCard = needsYouCoreCardHtml(core, context.explanation.coreSummary)
        const prior = needsYouPriorHtml(priorEntries, context.explanation.hasMore)
        body = `${chain}${coreCard}${prior}`
        if (body.trim() === '') {
          body = context.explanation.fallbackContext
            ? `<div class="tf-ny-md">${renderMarkdown(context.explanation.fallbackContext)}</div>`
            : '<div class="tf-ny-empty">暂无解释内容</div>'
        }
      } else {
        // v0.9.0 flat fallback: no structured fields, concatenate the entries exactly as before.
        body =
          entries.length > 0
            ? `<div class="tf-ny-md">${entries.map((entry) => renderMarkdown(entry.markdown)).join('')}</div>`
            : context.explanation.fallbackContext
              ? `<div class="tf-ny-md">${renderMarkdown(context.explanation.fallbackContext)}</div>`
              : '<div class="tf-ny-empty">暂无解释内容</div>'
        expand = context.explanation.hasMore
          ? `<div class="tf-ny-more"><button class="tf-ny-more__btn" type="button" data-ny="more">展开更早对话 ▾</button></div>`
          : ''
      }
      const fallback = fetchError && context.explanation.fallbackContext
        ? `<p class="tf-ny-fallback__summary">${escapeHtml(context.explanation.fallbackContext)}</p>`
        : ''
      // A non-blocking error bar keeps the already-loaded explanation visible and offers a retry.
      const readError = fetchError
        ? `<div class="tf-ny-read-error" role="alert">${icon('warning', 14)}<span>${escapeHtml(fetchError)}</span><button class="tf-ny-retry" type="button" data-ny="retry">重试</button></div>`
        : ''
      reading = `${sourceTabs}${readError}${body}${fallback}${expand}`
    } else if (context) {
      // A context that belongs to another item must never be shown as this item's explanation.
      reading = `<div class="tf-ny-fallback" role="alert">
          <div class="tf-ny-fallback__head">${icon('warning', 14)}<span>当前条目已变化，请刷新后重试</span></div>
          <button class="tf-ny-retry" type="button" data-ny="retry">刷新重试</button>
        </div>`
    }
    const conflictBanner = conflict
      ? `<div class="tf-ny-conflict" role="alert">${icon('warning', 14)}<span>${escapeHtml(needsYouConflictText(conflict))}</span><button class="tf-ny-retry" type="button" data-ny="retry">刷新重试</button></div>`
      : ''
    const errorBanner = submitError
      ? `<div class="tf-ny-error" role="alert">${icon('warning', 14)}<span>${escapeHtml(submitError)}</span><button class="tf-ny-retry" type="button" data-ny="retry-submit">重试提交</button></div>`
      : ''
    const decisionsHtml = decisions.length > 0
      ? decisions
          .map((decision, questionIndex) => {
            const options = decision.options
              .map((option, optionIndex) => {
                const selected = isSelected(questionIndex, optionIndex)
                const inputType = decision.multi ? 'checkbox' : 'radio'
                const recommended = option.recommended
                  ? '<span class="tf-ny-option__badge">推荐</span>'
                  : ''
                return `<label class="tf-ny-option${selected ? ' is-selected' : ''}">
                  <input class="tf-ny-option__input" type="${inputType}" name="tf-ny-q-${questionIndex}" data-ny-option="${questionIndex}:${optionIndex}" ${selected ? 'checked' : ''} />
                  <span class="tf-ny-option__body">
                    <span class="tf-ny-option__label">${escapeHtml(option.label)}${recommended}</span>
                    ${option.detail ? `<span class="tf-ny-option__detail">${escapeHtml(option.detail)}</span>` : ''}
                  </span>
                </label>`
              })
              .join('')
            return `<div class="tf-ny-decision">
              <p class="tf-ny-decision__question">${escapeHtml(decision.question)}${decision.multi ? '<span class="tf-ny-decision__hint">可多选</span>' : ''}</p>
              <div class="tf-ny-options" role="group" aria-label="${escapeHtml(decision.question)}">${options}</div>
            </div>`
          })
          .join('')
      : '<div class="tf-ny-empty">没有需要拍板的选项</div>'
    const canSubmit = needsYouCanSubmit(decisions, selections, submitting)
    const decisionArea =
      loading
        ? `<div class="tf-ny-decide tf-ny-decide--empty"><p class="tf-ny-empty">正在加载拍板选项…</p></div>`
        : context && decisions.length > 0
        ? `<div class="tf-ny-decide">
            ${conflictBanner}
            ${errorBanner}
            <div class="tf-ny-decide__scroll">
              <p class="tf-ny-decide__anchor">基于以上说明，请拍板：</p>
              <h3 class="tf-ny-question__title">${escapeHtml(context.question.text)}</h3>
              ${context.question.gist && !context.explanation.coreSummary ? `<p class="tf-ny-question__gist">${escapeHtml(context.question.gist)}</p>` : ''}
              ${decisionsHtml}
              <label class="tf-ny-note">
                <span class="tf-ny-note__label">补充说明 / 自定义回复（可选）</span>
                <textarea class="tf-ny-note__input" data-ny-note rows="2" placeholder="补充说明或自定义回复（可选）…">${escapeHtml(note)}</textarea>
              </label>
            </div>
            <div class="tf-ny-foot">
              <span class="tf-ny-foot__hint">提交后将唤醒相关 Bot 继续推进</span>
              <button class="tf-ny-submit" type="button" data-ny="submit"${canSubmit ? '' : ' disabled'}>${escapeHtml(needsYouSubmitLabel(submitting))}</button>
            </div>
          </div>`
        : `<div class="tf-ny-decide tf-ny-decide--empty">
            ${conflictBanner}
            ${errorBanner}
            <p class="tf-ny-empty">暂时没有可提交的拍板选项。</p>
          </div>`
    const focusWasPending = pendingFocus
    pendingFocus = false
    root.innerHTML = `<div class="tf-ny-backdrop" data-ny="backdrop"></div>
      <aside class="tf-ny-drawer" role="dialog" aria-modal="true" aria-labelledby="tf-ny-title" tabindex="-1">
        <header class="tf-ny-head">
          <div class="tf-ny-head__main">
            <h2 class="tf-ny-title tf-truncate" id="tf-ny-title" title="${escapeHtml(title)}">${escapeHtml(title)}</h2>
            ${pager}
          </div>
          <div class="tf-ny-head__actions">
            <button class="tf-ny-jump" type="button" data-ny="jump">去原对话 ↗</button>
            <button class="tf-ny-close" type="button" data-ny="close" aria-label="关闭抽屉" title="关闭">${icon('close', 18)}</button>
          </div>
        </header>
        <div class="tf-ny-read">${reading}</div>
        ${decisionArea}
      </aside>`
    // Upgrade any bot-avatar placeholders to real faces on demand (real DOM only; a unit-test fake
    // root has no querySelectorAll, and a hydrate failure must never break the drawer).
    if (
      typeof orca !== 'undefined' &&
      orca.plugin?.request &&
      typeof (root as unknown as { querySelectorAll?: unknown }).querySelectorAll === 'function'
    ) {
      try {
        hydrateBotAvatars(root, (botId) =>
          orca.plugin.request('taskflow.getAvatar', { botId }) as Promise<{
            dataUrl: string | null
            fingerprint: string | null
          }>,
        )
      } catch {
        // Progressive enhancement only.
      }
    }
    // Restore focus AFTER the innerHTML swap: the loading re-render used to drop it to BODY. A
    // focused option wins, then a focused action button, then the note box, then the drawer shell
    // itself so Tab can never escape into the aria-hidden board.
    if (focusedOption) {
      root.querySelector<HTMLElement>(`[data-ny-option="${focusedOption}"]`)?.focus()
    } else if (noteFocused) {
      root.querySelector<HTMLElement>('[data-ny-note]')?.focus()
    } else if (focusedAction) {
      root.querySelector<HTMLElement>(`[data-ny="${focusedAction}"]`)?.focus()
    }
    if (!root.contains(document.activeElement as Node | null) || focusWasPending) {
      root.querySelector<HTMLElement>('.tf-ny-drawer')?.focus()
    }
  }

  function close(): void {
    if (!open) return
    const closingChatId = chatId
    open = false
    fetchToken += 1
    context = null
    itemList = []
    selections = []
    note = ''
    loading = false
    submitting = false
    fetchError = null
    submitError = null
    conflict = null
    source = null
    itemIndex = 0
    limit = NEEDS_YOU_INITIAL_LIMIT
    clientRequestId = ''
    pendingFocus = false
    root.classList.add('tf-hidden')
    root.innerHTML = ''
    // Refresh the board lock / flush a deferred repaint before focusing the card again: the card may
    // have been replaced by that repaint, so re-find it by chat id instead of using a detached node.
    host.onLockChange?.()
    const restored = host.onClosed ? host.onClosed(closingChatId) : false
    // A deferred board repaint may have detached lastFocused; never focus a dead node.
    if (!restored && lastFocused && lastFocused.isConnected !== false) lastFocused.focus()
    lastFocused = null
  }

  root.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null
    const actionElement = target?.closest<HTMLElement>('[data-ny]')
    const action = actionElement?.dataset.ny
    if (!action) return
    if (action === 'backdrop') {
      if (target?.closest('[data-ny="backdrop"]') === target) close()
      return
    }
    if (action === 'close') {
      close()
      return
    }
    if (action === 'jump') {
      const botId = host.botIdForChat?.(chatId)
      close()
      host.onJump?.(chatId, botId)
      return
    }
    if (action === 'prev') {
      selectItem(cycleNeedsYouIndex(itemIndex, itemList.length, -1))
      return
    }
    if (action === 'next') {
      selectItem(cycleNeedsYouIndex(itemIndex, itemList.length, 1))
      return
    }
    if (action === 'source') {
      setSource(actionElement?.dataset.source === 'downstream' ? 'downstream' : 'orchestrator')
      return
    }
    if (action === 'more') {
      limit += NEEDS_YOU_EXPAND_STEP
      void fetchContext()
      return
    }
    if (action === 'retry') {
      conflict = null
      fetchError = null
      submitError = null
      void fetchContext()
      return
    }
    if (action === 'retry-submit') {
      submitError = null
      void submit()
      return
    }
    if (action === 'submit') {
      void submit()
    }
  })

  root.addEventListener('change', (event) => {
    const target = event.target as HTMLElement | null
    const key = target?.dataset?.nyOption
    if (!key) return
    const [questionIndex, optionIndex] = key.split(':').map((part) => Number(part))
    const decision = context?.question.decisions[questionIndex]
    if (!decision || !Number.isInteger(optionIndex)) return
    onOptionToggle(questionIndex, optionIndex, decision.multi === true)
  })

  root.addEventListener('input', (event) => {
    const target = event.target as HTMLElement | null
    if (target?.dataset?.nyNote !== undefined) note = (target as HTMLTextAreaElement).value
  })

  return {
    open(card) {
      chatId = card.chatId
      fallbackTitle = card.title ?? ''
      fallbackSummary = card.summary ?? ''
      itemIndex = 0
      itemList = []
      source = null
      limit = NEEDS_YOU_INITIAL_LIMIT
      context = null
      selections = []
      note = ''
      loading = false
      submitting = false
      fetchError = null
      submitError = null
      conflict = null
      clientRequestId = ''
      open = true
      pendingFocus = true
      lastFocused = document.activeElement as HTMLElement | null
      root.classList.remove('tf-hidden')
      host.onLockChange?.()
      render()
      void fetchContext()
    },
    close,
    isOpen: () => open,
    refresh() {
      // The drawer owns its own fetch lifecycle; a board poll never rewrites what the person typed.
      if (!open) return
    },
  }
}
