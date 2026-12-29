// The one settings drawer both surfaces open from their gear button: orchestrator/closeout bot,
// the prompt-protocol hook, the poll interval and the archive fold window. It reads the current
// values from the latest snapshot and saves through `taskflow.saveSettings`.
import type {
  MobileWebAddress,
  MobileWebView,
  NeedsYouBatchConflict,
  NeedsYouBatchEntry,
  NeedsYouContextResponse,
  NeedsYouExplanationEntry,
  NeedsYouSourceHop,
  OrchestratorBrief,
  SettingsView,
  Snapshot,
  WatchdogView,
} from '../protocol.ts'
import { DECISION_TEXT_MAX_LENGTH } from '../protocol.ts'
import { botOptionsHtml, escapeHtml } from './format.ts'
import { icon } from './icons.ts'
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
      renderMobileDynamic()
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
    root.classList.add('tf-hidden')
    root.innerHTML = ''
    host.onLockChange?.()
    lastFocused?.focus()
    lastFocused = null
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

/* ---------------------------------------------------------------- needs-you review drawer (v0.14.0) */

/** One pending needs-you question (desktop item form or standalone stored decision). */
export type NeedsYouQuestion = {
  question: string
  options: { label: string; detail?: string; recommended?: boolean }[]
  multi?: boolean
  decisionId?: string
  context?: string
}

/** One card in the flattened list (Orca Item or unmatched open stored Decision). */
export type NeedsYouCard = {
  key: string
  kind: 'item' | 'decision'
  itemNumber?: number
  itemVersion?: number
  decisionId?: string
  decisionIds?: string[]
  title: string
  ask: string
  coreQuestion: string
  summary: string
  questions: NeedsYouQuestion[]
  sourceChain?: NeedsYouSourceHop[]
  downstreamChatId?: string
  downstreamBotName?: string
  rootBotName?: string
  status?: string
}

/** One per-question draft answer: options are optional, free text is optional (at least one). */
export type NeedsYouAnswerDraft = {
  optionIndexes: number[]
  text: string
  /** True after a refresh changed the question/options and dropped an old answer: must be re-confirmed. */
  reconfirm?: boolean
}

export type NeedsYouCardConflict = { code: string; message: string }

export type NeedsYouSourceWords = {
  open: boolean
  loading: boolean
  loaded: boolean
  entries: NeedsYouExplanationEntry[]
  hasMore: boolean
  sourceBotName?: string
  error?: string
  stale?: boolean
}

export type NeedsYouCardState = {
  card: NeedsYouCard
  draft: NeedsYouAnswerDraft[]
  conflict?: NeedsYouCardConflict
  refreshing?: boolean
  sourceWords?: NeedsYouSourceWords
  summaryExpanded: boolean
  /** Card-level Chinese notice shown when a refresh requires re-confirming or two drafts merged. */
  reconfirmNotice?: string
}

export type NeedsYouCardStatusKind = 'recommended' | 'selected' | 'custom' | 'pending' | 'reconfirm'

export type NeedsYouCardStatusInfo = {
  kind: NeedsYouCardStatusKind
  label: '已选推荐' | '已选选项' | '自定义回复已就绪' | '待作答' | '待重新确认'
  answered: number
  total: number
  unanswered: number
  ready: boolean
  halfFilledHint: string | null
}

export type NeedsYouBatchSummary = {
  total: number
  filled: number
  readyStates: NeedsYouCardState[]
  label: string
  disabled: boolean
}

function needsYouNormalize(value: string | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim()
}

/** Normalize an explicit Item status the same way mobile-chat's isNeedsYouStatus does. */
export function normalizeNeedsYouItemStatus(status: unknown): string {
  return String(status ?? '')
    .trim()
    .toLowerCase()
    .replace(/-/g, '_')
}

/**
 * Only open needs-you Items may enter the review list and batch. A missing status stays compatible
 * with older fixtures; every explicit non-open status (in_progress/done/cancelled/...) is excluded.
 */
export function isOpenNeedsYouItemStatus(status: unknown): boolean {
  const normalized = normalizeNeedsYouItemStatus(status)
  return normalized.length === 0 || normalized === 'needs_you'
}

/** Conservative no-layout fallback for the 3-line summary clamp; real DOM measures scrollHeight. */
export function needsYouSummaryLikelyLong(summary: string): boolean {
  const normalized = summary.replace(/\r\n?/g, '\n').trim()
  if (!normalized) return false
  const lines = normalized.split('\n')
  if (lines.length > 3) return true
  let columns = 0
  for (const ch of normalized) {
    if (ch === '\n') {
      columns = Math.ceil(columns / 38) * 38
      continue
    }
    columns += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch)
      ? 1
      : 0.55
  }
  return columns > 38 * 3
}

type NeedsYouRawQuestion = {
  question: string
  options?: ReadonlyArray<{ label: string; detail?: string; recommended?: boolean }>
  multi?: boolean
  decisionId?: string
  context?: string
}

type NeedsYouDecisionIdentitySource = {
  decisionId?: string
  decisionIds?: readonly string[]
  questions?: ReadonlyArray<{ decisionId?: string }>
  question?: { decisions?: ReadonlyArray<{ decisionId?: string }> } | null
}

/** All non-empty decision ids bound to an Item/card, deduped in stable sub-question order. */
export function cardDecisionIdsOf(itemOrCard: NeedsYouDecisionIdentitySource | null | undefined): string[] {
  if (!itemOrCard) return []
  const ids: string[] = []
  const push = (value: unknown): void => {
    if (typeof value !== 'string') return
    const trimmed = value.trim()
    if (trimmed.length === 0 || ids.includes(trimmed)) return
    ids.push(trimmed)
  }
  const explicitIds = Array.isArray(itemOrCard.decisionIds) ? itemOrCard.decisionIds : []
  if (explicitIds.length > 0) {
    for (const id of explicitIds) push(id)
  } else {
    push(itemOrCard.decisionId)
  }
  const rawQuestions = Array.isArray(itemOrCard.questions)
    ? itemOrCard.questions
    : Array.isArray(itemOrCard.question?.decisions)
      ? itemOrCard.question.decisions
      : []
  for (const entry of rawQuestions) {
    if (entry && typeof entry === 'object') push((entry as { decisionId?: unknown }).decisionId)
  }
  return ids
}

function needsYouCardQuestionsFromRaw(
  raw: ReadonlyArray<NeedsYouRawQuestion> | undefined,
): NeedsYouQuestion[] {
  return (raw ?? [])
    .filter((entry) => entry && typeof entry.question === 'string')
    .map((entry) => {
      const decisionId =
        typeof entry.decisionId === 'string' && entry.decisionId.trim().length > 0 ? entry.decisionId.trim() : undefined
      const context = typeof entry.context === 'string' && entry.context.trim().length > 0 ? entry.context.trim() : undefined
      return {
        question: entry.question.trim(),
        options: (entry.options ?? []).map((option) => ({
          label: String(option.label ?? ''),
          ...(option.detail ? { detail: option.detail } : {}),
          ...(option.recommended === true ? { recommended: true } : {}),
        })),
        multi: entry.multi === true,
        ...(decisionId ? { decisionId } : {}),
        ...(context ? { context } : {}),
      }
    })
}

function pickNeedsYouSummary(
  candidates: Array<string | undefined>,
  excluded: Array<string | undefined>,
): string {
  const excludedSet = new Set(excluded.map((value) => needsYouNormalize(value)).filter((value) => value.length > 0))
  for (const candidate of candidates) {
    const value = (candidate ?? '').trim()
    if (value.length === 0) continue
    if (excludedSet.has(needsYouNormalize(value))) continue
    return value
  }
  return ''
}

function buildNeedsYouItemCard(
  item: NonNullable<NeedsYouContextResponse['items']>[number],
  rootBotName: string | undefined,
): NeedsYouCard | null {
  const itemNumber =
    typeof item.itemNumber === 'number' && Number.isFinite(item.itemNumber)
      ? Math.trunc(item.itemNumber)
      : undefined
  const ids = cardDecisionIdsOf(item)
  const singleDecisionId = ids.length === 1 ? ids[0] : undefined
  const question = item.question
  const questions = needsYouCardQuestionsFromRaw(question?.decisions)
  const questionText = typeof question?.text === 'string' ? question.text.trim() : ''
  const ask = typeof item.ask === 'string' ? item.ask.trim() : ''
  const title = typeof item.title === 'string' ? item.title.trim() : ''
  const oneDecision = questions.length === 1 ? questions[0]?.question : ''
  const coreQuestion = oneDecision || questionText || ask || questions[0]?.question || title || '待确认'
  const rawCoreSummary = typeof item.coreSummary === 'string' ? item.coreSummary.trim() : ''
  const summary = pickNeedsYouSummary(
    [rawCoreSummary, question?.gist],
    [
      coreQuestion,
      questionText,
      ask,
      title,
      ...questions.flatMap((entry) => [
        entry.question,
        entry.context,
        ...entry.options.map((option) => option.label),
      ]),
    ],
  )
  return {
    key:
      itemNumber != null
        ? `item:${itemNumber}`
        : singleDecisionId
          ? `item:${singleDecisionId}`
          : ids[0]
            ? `item:${ids[0]}`
            : 'item:synthetic',
    kind: 'item',
    ...(itemNumber != null ? { itemNumber } : {}),
    ...(typeof item.itemVersion === 'number' && Number.isFinite(item.itemVersion)
      ? { itemVersion: Math.trunc(item.itemVersion) }
      : {}),
    ...(ids.length >= 2
      ? { decisionIds: ids }
      : singleDecisionId
        ? { decisionId: singleDecisionId, decisionIds: [singleDecisionId] }
        : {}),
    title: title || coreQuestion,
    ask,
    coreQuestion,
    summary,
    questions,
    ...(Array.isArray(item.sourceChain) && item.sourceChain.length > 0 ? { sourceChain: item.sourceChain } : {}),
    ...(item.downstreamChatId ? { downstreamChatId: item.downstreamChatId } : {}),
    ...(item.downstreamBotName ? { downstreamBotName: item.downstreamBotName } : {}),
    ...(rootBotName ? { rootBotName } : {}),
    ...(item.status ? { status: normalizeNeedsYouItemStatus(item.status) } : {}),
  }
}

function buildNeedsYouDecisionCard(
  decision: NonNullable<NeedsYouContextResponse['storedDecisions']>[number],
  rootBotName: string | undefined,
): NeedsYouCard | null {
  const decisionId = typeof decision.decisionId === 'string' ? decision.decisionId.trim() : ''
  if (decisionId.length === 0) return null
  const normalizedStatus = normalizeNeedsYouItemStatus(decision.status)
  if (normalizedStatus.length > 0 && normalizedStatus !== 'open') return null
  const ask = typeof decision.ask === 'string' ? decision.ask.trim() : ''
  if (ask.length === 0) return null
  const summary = pickNeedsYouSummary([decision.context], [ask])
  const options = (decision.options ?? []).map((option) => ({
    label: String(option.label ?? ''),
    ...(option.detail ? { detail: option.detail } : {}),
    ...(option.recommended === true ? { recommended: true } : {}),
  }))
  return {
    key: `dec:${decisionId}`,
    kind: 'decision',
    decisionId,
    title: ask,
    ask,
    coreQuestion: ask,
    summary,
    questions: [
      {
        question: ask,
        options,
        multi: decision.multi === true,
      },
    ],
    ...(rootBotName ? { rootBotName } : {}),
    status: 'open',
  }
}

/**
 * Flatten the complete v0.14.0 context into one card per answerable Item plus one per unmatched open
 * stored decision. Matching is one-to-one by contract; the seen-id guards make a duplicated payload
 * impossible to render twice.
 */
export function buildNeedsYouCards(context: NeedsYouContextResponse | null): NeedsYouCard[] {
  if (!context) return []
  const rootBotName = context.explanation?.sourceBotName?.trim() || undefined
  const cards: NeedsYouCard[] = []
  const seenKeys = new Set<string>()
  const seenItemNumbers = new Set<number>()
  const seenDecisionIds = new Set<string>()

  for (const item of context.items ?? []) {
    if (!isOpenNeedsYouItemStatus(item.status)) continue
    const card = buildNeedsYouItemCard(item, rootBotName)
    if (!card) continue
    if (card.itemNumber != null) {
      if (seenItemNumbers.has(card.itemNumber)) continue
      seenItemNumbers.add(card.itemNumber)
    }
    const cardIds = cardDecisionIdsOf(card)
    if (cardIds.some((id) => seenDecisionIds.has(id))) continue
    for (const id of cardIds) seenDecisionIds.add(id)
    if (seenKeys.has(card.key)) continue
    seenKeys.add(card.key)
    cards.push(card)
  }

  for (const decision of context.storedDecisions ?? []) {
    const card = buildNeedsYouDecisionCard(decision, rootBotName)
    if (!card) continue
    const cardIds = cardDecisionIdsOf(card)
    if (cardIds.some((id) => seenDecisionIds.has(id))) continue
    for (const id of cardIds) seenDecisionIds.add(id)
    if (seenKeys.has(card.key)) continue
    seenKeys.add(card.key)
    cards.push(card)
  }

  // Legacy/minimal payloads may only carry the top-level question (no items[]/storedDecisions[]);
  // keep a single synthetic card so older preview fixtures still render. Never resurrect a card
  // from the top-level fallback when items[] was present but every Item was filtered as non-open.
  if (cards.length === 0 && context.items === undefined && (context.storedDecisions?.length ?? 0) === 0) {
    const question = context.question
    const questions = needsYouCardQuestionsFromRaw(question?.decisions)
    const questionText = typeof question?.text === 'string' ? question.text.trim() : ''
    const hasIdentity = context.itemNumber != null || Boolean(context.decisionId)
    if (questionText.length > 0 || questions.length > 0 || hasIdentity) {
      const itemNumber =
        typeof context.itemNumber === 'number' && Number.isFinite(context.itemNumber)
          ? Math.trunc(context.itemNumber)
          : undefined
      const decisionId =
        typeof context.decisionId === 'string' && context.decisionId.trim().length > 0
          ? context.decisionId.trim()
          : undefined
      const oneDecision = questions.length === 1 ? questions[0]?.question : ''
      const coreQuestion = oneDecision || questionText || decisionsFallback(questions) || '待确认'
      cards.push({
        key: itemNumber != null ? `item:${itemNumber}` : decisionId ? `dec:${decisionId}` : 'item:synthetic',
        kind: itemNumber != null || !decisionId ? 'item' : 'decision',
        ...(itemNumber != null ? { itemNumber } : {}),
        ...(typeof context.itemVersion === 'number' && Number.isFinite(context.itemVersion)
          ? { itemVersion: Math.trunc(context.itemVersion) }
          : {}),
        ...(decisionId ? { decisionId } : {}),
        title: coreQuestion,
        ask: questionText || coreQuestion,
        coreQuestion,
        summary: pickNeedsYouSummary([question?.gist], [coreQuestion, questionText]),
        questions,
        ...(Array.isArray(context.explanation?.sourceChain) && context.explanation.sourceChain.length > 0
          ? { sourceChain: context.explanation.sourceChain }
          : {}),
        ...(context.downstreamChatId ? { downstreamChatId: context.downstreamChatId } : {}),
        ...(context.downstreamBotName ? { downstreamBotName: context.downstreamBotName } : {}),
        ...(rootBotName ? { rootBotName } : {}),
      })
    }
  }
  return cards
}

function decisionsFallback(questions: readonly NeedsYouQuestion[]): string {
  return questions[0]?.question ?? ''
}

/** The answerable slots of one card: always at least one free-text slot, even with no options. */
export function needsYouCardQuestions(card: NeedsYouCard): NeedsYouQuestion[] {
  if (card.questions.length > 0) return card.questions
  return [{ question: card.coreQuestion, options: [], multi: false }]
}

export function emptyNeedsYouDraft(card: NeedsYouCard): NeedsYouAnswerDraft[] {
  return needsYouCardQuestions(card).map(() => ({ optionIndexes: [], text: '' }))
}

function needsYouOptionSemanticKey(option: { label: string; detail?: string }): string {
  return `${needsYouNormalize(option.label)}\u0000${needsYouNormalize(option.detail)}`
}

function needsYouDraftEntryAnswered(entry: NeedsYouAnswerDraft | undefined): boolean {
  return Boolean(entry && (entry.optionIndexes.length > 0 || entry.text.trim().length > 0))
}

function needsYouDraftEntriesEqual(a: NeedsYouAnswerDraft | undefined, b: NeedsYouAnswerDraft | undefined): boolean {
  const aIndexes = a?.optionIndexes ?? []
  const bIndexes = b?.optionIndexes ?? []
  if (aIndexes.length !== bIndexes.length) return false
  for (let index = 0; index < aIndexes.length; index += 1) {
    if (aIndexes[index] !== bIndexes[index]) return false
  }
  return (a?.text ?? '') === (b?.text ?? '')
}

function needsYouDraftNeedsReconfirm(draft: readonly NeedsYouAnswerDraft[]): boolean {
  return draft.some((entry) => entry?.reconfirm === true)
}

function needsYouDraftEntrySummary(slot: NeedsYouQuestion, entry: NeedsYouAnswerDraft | undefined): string {
  if (!entry || (!needsYouDraftEntryAnswered(entry) && entry.reconfirm !== true)) return '空'
  const parts: string[] = []
  const labels = entry.optionIndexes
    .map((index) => slot.options[index]?.label?.trim())
    .filter((label): label is string => Boolean(label))
  if (labels.length > 0) parts.push(`选项「${labels.join('、')}」`)
  const text = typeof entry.text === 'string' ? entry.text : ''
  if (text.length > 0) parts.push(`文本「${text}」`)
  if (entry.reconfirm === true) parts.push('待重新确认')
  return parts.join(' + ') || '空'
}

export type NeedsYouReconcileResult = {
  draft: NeedsYouAnswerDraft[]
  reconfirmNotice?: string
  changedQuestion: boolean
  changedOptions: boolean
  clearedSelection: boolean
}

/**
 * Carry drafts across a refreshed card. Only an unchanged question + option list (or an exact
 * unique reorder of the same options) may keep/remap a selected index; a rewritten question,
 * added/removed/rewritten/duplicated option, or changed multi flag clears the selection and marks
 * the question for explicit re-confirmation while preserving any custom free text. A per-question
 * `reconfirm` flag survives every later refresh until the user edits that question's text or
 * selects/unselects one of its options.
 */
export function reconcileNeedsYouDraft(
  previousCard: NeedsYouCard | null | undefined,
  nextCard: NeedsYouCard,
  previousDraft: readonly NeedsYouAnswerDraft[] | undefined,
): NeedsYouReconcileResult {
  const previousSlots = previousCard ? needsYouCardQuestions(previousCard) : []
  const nextSlots = needsYouCardQuestions(nextCard)
  let changedQuestion = false
  let changedOptions = false
  let clearedSelection = false
  const clearedLabels: string[] = []
  let needsReconfirmAny = false
  let inheritedReconfirmAny = false
  const draft = nextSlots.map((nextSlot, questionIndex): NeedsYouAnswerDraft => {
    const prior = previousDraft?.[questionIndex]
    const text = typeof prior?.text === 'string' ? prior.text : ''
    const inheritedReconfirm = prior?.reconfirm === true
    if (inheritedReconfirm) {
      needsReconfirmAny = true
      inheritedReconfirmAny = true
    }
    const priorSlot = previousSlots[questionIndex]
    if (!priorSlot) {
      return { optionIndexes: [], text, ...(inheritedReconfirm ? { reconfirm: true } : {}) }
    }
    const priorIndexes = prior?.optionIndexes ?? []
    const rawValid: number[] = []
    const seenRaw = new Set<number>()
    for (const raw of priorIndexes) {
      if (!Number.isInteger(raw) || raw < 0 || raw >= priorSlot.options.length || seenRaw.has(raw)) continue
      seenRaw.add(raw)
      rawValid.push(raw)
    }
    rawValid.sort((left, right) => left - right)
    const oldQuestionText = needsYouNormalize(priorSlot.question)
    const newQuestionText = needsYouNormalize(nextSlot.question)
    const questionTextChanged = oldQuestionText !== newQuestionText
    const multiChanged = (priorSlot.multi === true) !== (nextSlot.multi === true)
    const oldKeys = priorSlot.options.map(needsYouOptionSemanticKey)
    const nextKeys = nextSlot.options.map(needsYouOptionSemanticKey)
    const sameOrder =
      oldKeys.length === nextKeys.length && oldKeys.every((key, index) => key === nextKeys[index])
    const oldUnique = new Set(oldKeys).size === oldKeys.length
    const nextUnique = new Set(nextKeys).size === nextKeys.length
    const sameUniqueSet =
      oldUnique &&
      nextUnique &&
      oldKeys.length === nextKeys.length &&
      oldKeys.every((key) => nextKeys.includes(key))
    let optionsChanged = false
    let mappedIndexes: number[] = rawValid
    if (!sameOrder) {
      if (!questionTextChanged && !multiChanged && sameUniqueSet) {
        mappedIndexes = rawValid
          .map((index) => nextKeys.indexOf(oldKeys[index]!))
          .filter((index) => index >= 0)
      } else {
        optionsChanged = true
        mappedIndexes = []
      }
    }
    const questionChanged = questionTextChanged || multiChanged
    const priorAnswered = rawValid.length > 0 || text.trim().length > 0
    const needsReview = (questionChanged || optionsChanged) && priorAnswered
    if (questionChanged) changedQuestion = true
    if (optionsChanged) changedOptions = true
    let optionIndexes = mappedIndexes
    if (needsReview) {
      if (rawValid.length > 0) {
        clearedSelection = true
        for (const raw of rawValid) {
          const label = priorSlot.options[raw]?.label?.trim()
          if (label && !clearedLabels.includes(label)) clearedLabels.push(label)
        }
      }
      optionIndexes = []
    }
    const reconfirm = inheritedReconfirm || needsReview
    if (reconfirm) needsReconfirmAny = true
    optionIndexes = [...new Set(optionIndexes)].sort((left, right) => left - right)
    if (nextSlot.multi !== true) optionIndexes = optionIndexes.slice(0, 1)
    return {
      optionIndexes,
      text,
      ...(reconfirm ? { reconfirm: true } : {}),
    }
  })
  const parts: string[] = []
  if (changedQuestion && changedOptions) parts.push('题目与选项已更新')
  else if (changedQuestion) parts.push('题目已更新')
  else if (changedOptions) parts.push('选项已更新')
  let reconfirmNotice: string | undefined
  if (needsReconfirmAny) {
    if (parts.length > 0) {
      const clearedSuffix =
        clearedLabels.length > 0 ? `（先前所选项：${clearedLabels.join('、')}）` : ''
      reconfirmNotice = `${parts.join('，')}${clearedSelection ? '，原选择已清空' : ''}，请核对并重新确认作答；如需沿用原自定义回复，请编辑确认或重新选择该题。${clearedSuffix}`
    } else if (inheritedReconfirmAny) {
      reconfirmNotice = '该题仍待重新确认：请核对更新后的题目与选项；如需沿用原自定义回复，请编辑确认或重新选择该题。'
    }
  }
  return {
    draft,
    ...(reconfirmNotice ? { reconfirmNotice } : {}),
    changedQuestion,
    changedOptions,
    clearedSelection,
  }
}

type NeedsYouDraftMergeSide = {
  result: NeedsYouReconcileResult
  notice?: string
}

/**
 * Merge a refreshed card's re-keyed/overlapping states into one surviving card without dropping
 * either side's submittable draft or pending re-confirmation. Disjoint answered questions merge
 * cleanly; conflicting answers keep the surviving card's draft, record the complete other draft
 * (not a prefix) in the notice, and mark the question for explicit re-confirmation.
 */
function mergeNeedsYouDrafts(
  card: NeedsYouCard,
  primary: NeedsYouDraftMergeSide,
  secondaries: readonly NeedsYouDraftMergeSide[],
): { draft: NeedsYouAnswerDraft[]; reconfirmNotice?: string } {
  const slots = needsYouCardQuestions(card)
  const draft: NeedsYouAnswerDraft[] = []
  const conflictSummaries: string[] = []
  for (let questionIndex = 0; questionIndex < slots.length; questionIndex += 1) {
    const primaryEntry = primary.result.draft[questionIndex]
    let entry: NeedsYouAnswerDraft = {
      optionIndexes: [...(primaryEntry?.optionIndexes ?? [])],
      text: typeof primaryEntry?.text === 'string' ? primaryEntry.text : '',
      ...(primaryEntry?.reconfirm === true ? { reconfirm: true } : {}),
    }
    let pending = entry.reconfirm === true
    for (const side of secondaries) {
      const secondaryEntry = side.result.draft[questionIndex]
      const secondaryHasValues = needsYouDraftEntryAnswered(secondaryEntry)
      const secondaryPending = secondaryEntry?.reconfirm === true
      const entryHasValues = needsYouDraftEntryAnswered(entry)
      if (!entryHasValues && !pending && !secondaryHasValues && !secondaryPending) continue
      if (!entryHasValues && !pending && (secondaryHasValues || secondaryPending)) {
        entry = {
          optionIndexes: [...(secondaryEntry?.optionIndexes ?? [])],
          text: typeof secondaryEntry?.text === 'string' ? secondaryEntry.text : '',
          ...(secondaryPending ? { reconfirm: true } : {}),
        }
        pending = secondaryPending
        continue
      }
      if ((entryHasValues || pending) && !secondaryHasValues && !secondaryPending) {
        if (pending) entry.reconfirm = true
        continue
      }
      if (needsYouDraftEntriesEqual(entry, secondaryEntry)) {
        pending = pending || secondaryPending
        if (pending) entry.reconfirm = true
        else delete entry.reconfirm
        continue
      }
      if (!entryHasValues && secondaryHasValues) {
        entry = {
          optionIndexes: [...(secondaryEntry?.optionIndexes ?? [])],
          text: typeof secondaryEntry?.text === 'string' ? secondaryEntry.text : '',
          reconfirm: true,
        }
        pending = true
        conflictSummaries.push(
          `第 ${questionIndex + 1} 题草稿待核对：当前无有效作答，另有「${needsYouDraftEntrySummary(slots[questionIndex]!, secondaryEntry)}」`,
        )
        continue
      }
      pending = true
      entry.reconfirm = true
      if (!secondaryHasValues) {
        conflictSummaries.push(
          `第 ${questionIndex + 1} 题草稿待核对：保留「${needsYouDraftEntrySummary(slots[questionIndex]!, entry)}」，另有「${needsYouDraftEntrySummary(slots[questionIndex]!, secondaryEntry)}」`,
        )
      } else {
        conflictSummaries.push(
          `第 ${questionIndex + 1} 题草稿不一致：保留「${needsYouDraftEntrySummary(slots[questionIndex]!, entry)}」，另有「${needsYouDraftEntrySummary(slots[questionIndex]!, secondaryEntry)}」`,
        )
      }
    }
    if (pending) entry.reconfirm = true
    else delete entry.reconfirm
    draft.push(entry)
  }
  const notices: string[] = []
  for (const side of [primary, ...secondaries]) {
    if (side.notice && !notices.includes(side.notice)) notices.push(side.notice)
  }
  if (conflictSummaries.length > 0) {
    notices.push(
      `合并冲突：${conflictSummaries.join('；')}；已保留现有卡片草稿与完整备选内容并标记待确认，请核对后重新确认作答。`,
    )
  }
  if (needsYouDraftNeedsReconfirm(draft) && notices.length === 0) {
    notices.push('合并后仍有待重新确认的题目，请核对后重新确认作答；如需沿用原自定义回复，请编辑确认或重新选择该题。')
  }
  return {
    draft,
    ...(notices.length > 0 ? { reconfirmNotice: notices.join(' ') } : {}),
  }
}

/** Single-choice supports toggling the selected option OFF again; multi-choice toggles one option. */
export function toggleNeedsYouOption(current: readonly number[], optionIndex: number, multi: boolean): number[] {
  if (!multi) return current.includes(optionIndex) ? [] : [optionIndex]
  const set = new Set(current)
  if (set.has(optionIndex)) set.delete(optionIndex)
  else set.add(optionIndex)
  return [...set].sort((left, right) => left - right)
}

export function needsYouQuestionAnswered(
  card: NeedsYouCard,
  draft: readonly NeedsYouAnswerDraft[],
  questionIndex: number,
): boolean {
  const slot = needsYouCardQuestions(card)[questionIndex]
  if (!slot) return false
  const entry = draft[questionIndex]
  if (entry?.reconfirm === true) return false
  return (entry?.optionIndexes.length ?? 0) > 0 || (entry?.text ?? '').trim().length > 0
}

export function needsYouFreeTextReady(
  card: NeedsYouCard,
  draft: readonly NeedsYouAnswerDraft[],
  questionIndex: number,
): boolean {
  const slot = needsYouCardQuestions(card)[questionIndex]
  if (!slot) return false
  const entry = draft[questionIndex]
  if (entry?.reconfirm === true) return false
  return (entry?.optionIndexes.length ?? 0) === 0 && (entry?.text ?? '').trim().length > 0
}

/** Derive the card's top-right capsule plus the multi-question half-filled hint. */
export function needsYouCardStatusInfo(
  card: NeedsYouCard,
  draft: readonly NeedsYouAnswerDraft[],
): NeedsYouCardStatusInfo {
  const slots = needsYouCardQuestions(card)
  const total = slots.length
  let answered = 0
  let anySelection = false
  let allSelectedRecommended = true
  let hasReconfirm = false
  for (let questionIndex = 0; questionIndex < total; questionIndex += 1) {
    const slot = slots[questionIndex]!
    const entry = draft[questionIndex]
    const indexes = entry?.optionIndexes ?? []
    const hasText = (entry?.text ?? '').trim().length > 0
    if (entry?.reconfirm === true) {
      hasReconfirm = true
      continue
    }
    if (indexes.length > 0 || hasText) answered += 1
    if (indexes.length > 0) {
      anySelection = true
      if (!indexes.every((index) => slot.options[index]?.recommended === true)) {
        allSelectedRecommended = false
      }
    }
  }
  const unanswered = total - answered
  const ready = total > 0 && unanswered === 0 && !hasReconfirm
  let kind: NeedsYouCardStatusKind = 'pending'
  if (hasReconfirm) kind = 'reconfirm'
  else if (ready) {
    if (!anySelection) kind = 'custom'
    else if (allSelectedRecommended) kind = 'recommended'
    else kind = 'selected'
  }
  const label =
    kind === 'recommended'
      ? '已选推荐'
      : kind === 'selected'
        ? '已选选项'
        : kind === 'custom'
          ? '自定义回复已就绪'
          : kind === 'reconfirm'
            ? '待重新确认'
            : '待作答'
  const halfFilledHint = total > 1 && answered > 0 && unanswered > 0 ? `还有 ${unanswered} 题未填写` : null
  return { kind, label, answered, total, unanswered, ready, halfFilledHint }
}

/** Every slot of a card must be answered (an option or non-empty free text) before it is submittable. */
export function needsYouCanSubmit(
  card: NeedsYouCard,
  draft: readonly NeedsYouAnswerDraft[],
  submitting: boolean,
): boolean {
  if (submitting) return false
  const slots = needsYouCardQuestions(card)
  if (slots.length === 0) return false
  return slots.every((_, questionIndex) => needsYouQuestionAnswered(card, draft, questionIndex))
}

export type NeedsYouAnswerPayload = {
  questionIndex: number
  optionIndexes: number[]
  text?: string
  decisionId?: string
}

/** Build per-question answers; `optionIndexes: []` + non-empty `text` is a valid free-text answer. */
export function buildNeedsYouAnswers(
  card: NeedsYouCard,
  draft: readonly NeedsYouAnswerDraft[],
): NeedsYouAnswerPayload[] {
  const slots = needsYouCardQuestions(card)
  const multiDecision = cardDecisionIdsOf(card).length >= 2
  const answers: NeedsYouAnswerPayload[] = []
  for (let questionIndex = 0; questionIndex < slots.length; questionIndex += 1) {
    const entry = draft[questionIndex]
    const optionIndexes = [...(entry?.optionIndexes ?? [])]
    const text = (entry?.text ?? '').trim()
    if (entry?.reconfirm === true) continue
    if (optionIndexes.length === 0 && text.length === 0) continue
    const decisionId = multiDecision ? slots[questionIndex]?.decisionId : undefined
    answers.push({
      questionIndex,
      optionIndexes,
      ...(text.length > 0 ? { text } : {}),
      ...(decisionId ? { decisionId } : {}),
    })
  }
  return answers
}

/** Package every ready card into the atomic batch request entries; item+decision cards keep both ids. */
export function buildNeedsYouBatchEntries(states: readonly NeedsYouCardState[]): NeedsYouBatchEntry[] {
  const entries: NeedsYouBatchEntry[] = []
  const seenKeys = new Set<string>()
  const seenItemNumbers = new Set<number>()
  const seenDecisionIds = new Set<string>()
  for (const state of states) {
    if (!needsYouCanSubmit(state.card, state.draft, false)) continue
    const answers = buildNeedsYouAnswers(state.card, state.draft)
    if (answers.length === 0) continue
    if (seenKeys.has(state.card.key)) continue
    if (state.card.itemNumber != null && seenItemNumbers.has(state.card.itemNumber)) continue
    const cardIds = cardDecisionIdsOf(state.card)
    if (cardIds.some((id) => seenDecisionIds.has(id))) continue
    seenKeys.add(state.card.key)
    if (state.card.itemNumber != null) seenItemNumbers.add(state.card.itemNumber)
    for (const id of cardIds) seenDecisionIds.add(id)
    const entry: NeedsYouBatchEntry = { answers }
    if (state.card.itemNumber != null) {
      entry.itemNumber = state.card.itemNumber
      entry.itemVersion = state.card.itemVersion ?? 0
    }
    if (cardIds.length >= 2) entry.decisionIds = cardIds
    else if (cardIds.length === 1) entry.decisionId = cardIds[0]
    entries.push(entry)
  }
  return entries
}

/**
 * Build the exact submit plan: every ready target must produce one entry and every identity must
 * be unique. Returning null refuses the whole batch instead of silently skipping a target while
 * the UI still deletes its draft or maps conflict indexes onto a different card.
 */
export function buildStrictNeedsYouBatch(
  targets: readonly NeedsYouCardState[],
): { targets: NeedsYouCardState[]; entries: NeedsYouBatchEntry[] } | null {
  const entries: NeedsYouBatchEntry[] = []
  const seenKeys = new Set<string>()
  const seenItemNumbers = new Set<number>()
  const seenDecisionIds = new Set<string>()
  for (const state of targets) {
    if (!needsYouCanSubmit(state.card, state.draft, false)) return null
    const cardIds = cardDecisionIdsOf(state.card)
    if (state.card.itemNumber == null && state.card.kind === 'decision' && !(state.card.decisionId ?? '').trim()) {
      return null
    }
    if (state.card.itemNumber == null && cardIds.length === 0) return null
    const answers = buildNeedsYouAnswers(state.card, state.draft)
    if (answers.length === 0) return null
    if (seenKeys.has(state.card.key)) return null
    if (state.card.itemNumber != null && seenItemNumbers.has(state.card.itemNumber)) return null
    if (cardIds.some((id) => seenDecisionIds.has(id))) return null
    seenKeys.add(state.card.key)
    if (state.card.itemNumber != null) seenItemNumbers.add(state.card.itemNumber)
    for (const id of cardIds) seenDecisionIds.add(id)
    const entry: NeedsYouBatchEntry = { answers }
    if (state.card.itemNumber != null) {
      entry.itemNumber = state.card.itemNumber
      entry.itemVersion = state.card.itemVersion ?? 0
    }
    if (cardIds.length >= 2) entry.decisionIds = cardIds
    else if (cardIds.length === 1) entry.decisionId = cardIds[0]
    entries.push(entry)
  }
  return { targets: [...targets], entries }
}

/** Footer primary button label + disabled state for the current flattened batch. */
export function needsYouBatchSummary(
  states: readonly NeedsYouCardState[],
  submitting: boolean,
  closed = false,
  refreshingOverride?: boolean,
): NeedsYouBatchSummary {
  const total = states.length
  const readyStates = states.filter((state) => needsYouCardStatusInfo(state.card, state.draft).ready)
  const filled = readyStates.length
  const refreshing =
    refreshingOverride === true || (refreshingOverride === undefined && states.some((state) => state.refreshing === true))
  let label: string
  if (closed) label = '会话已关闭'
  else if (submitting) label = '提交中…'
  else if (filled === 0) label = '请至少填写 1 项'
  else if (total === 1 && filled === 1) label = '确认提交'
  else if (filled === total) label = `提交全部 ${total} 项`
  else label = `提交已填写的 ${filled} 项（共 ${total} 项）`
  const disabled = closed || submitting || refreshing || filled === 0
  return { total, filled, readyStates, label, disabled }
}

export function needsYouSubmitLabel(submitting: boolean): string {
  return submitting ? '提交中…' : '确认提交'
}

export function needsYouConflictText(code: string | undefined, message?: string): string {
  if (code === 'item_changed') {
    return '提交冲突：该决策状态已更新，你的自定义草稿已保留，刷新后可直接重试'
  }
  if (code === 'decision_closed') {
    return '提交冲突：该待确认项已关闭或已处理，你的草稿已保留，刷新后将移除此项'
  }
  if (code === 'not_found') {
    return '提交冲突：未找到该待确认项，可能已关闭或已被处理，你的草稿已保留，刷新后将移除此项'
  }
  if (code === 'invalid_entry') {
    const detail = (message ?? '').trim()
    return `提交冲突：${detail || '提交内容未通过校验'}，你的草稿已保留，请调整后重试`
  }
  const detail = (message ?? '').trim()
  return detail
    ? `提交冲突：${detail}，你的草稿已保留，刷新后可直接重试`
    : '提交没有成功，你的草稿已保留，请刷新后重试。'
}

export type NeedsYouErrorInfo = { status?: number; code?: string; message: string }

export function needsYouErrorInfo(failure: unknown): NeedsYouErrorInfo {
  const record = failure && typeof failure === 'object' ? (failure as Record<string, unknown>) : {}
  const body =
    record.body && typeof record.body === 'object' ? (record.body as Record<string, unknown>) : {}
  const status =
    typeof record.status === 'number'
      ? record.status
      : typeof body.status === 'number'
        ? body.status
        : undefined
  const code =
    typeof record.code === 'string'
      ? record.code
      : typeof body.code === 'string'
        ? body.code
        : undefined
  const message =
    typeof record.message === 'string' && record.message.trim().length > 0
      ? record.message
      : String(failure ?? '未知错误')
  return {
    ...(status != null ? { status } : {}),
    ...(code ? { code } : {}),
    message,
  }
}

export function isStaleNeedsYouContextError(failure: unknown): boolean {
  const info = needsYouErrorInfo(failure)
  if (info.status === 404 || info.status === 409) return true
  if (
    info.code &&
    [
      'item_not_found',
      'decision_not_found',
      'decision_closed',
      'decision_mismatch',
      'chat_not_found',
      'chat_closed',
    ].includes(info.code)
  ) {
    return true
  }
  return /找不到该拍板项|找不到该待确认记录|该待确认记录已处理|decisionId 与该拍板项不匹配|找不到该会话|该会话已关闭|item_not_found|decision_not_found|decision_closed|decision_mismatch|\b404\b|\b409\b/.test(
    info.message,
  )
}

/** Whether a card has a downstream asking bot (single-party items hide the source-words entry). */
export function needsYouHasDownstreamSource(
  source: Pick<NeedsYouCard, 'downstreamChatId'> | NeedsYouContextResponse | null | undefined,
): boolean {
  if (!source) return false
  return Boolean((source as { downstreamChatId?: string }).downstreamChatId)
}

export function needsYouCardHasDownstreamSource(card: NeedsYouCard | null | undefined): boolean {
  return Boolean(card?.downstreamChatId)
}

export function needsYouSourceLabel(card: NeedsYouCard): string {
  const hops = card.sourceChain ?? []
  const origin = hops.find((hop) => hop.role === 'originator') ?? hops[0]
  const relay = hops.find((hop) => hop.role === 'relay') ?? (hops.length > 1 ? hops[1] : undefined)
  if (origin) {
    const originName =
      origin.botName?.trim() ||
      (origin.kind === 'owner' ? '你' : card.downstreamBotName?.trim() || card.rootBotName?.trim() || '编排助手')
    const relayName = relay?.botName?.trim() || ''
    if (relay && relayName && relayName !== originName) return `${originName} 发起 · ${relayName}转呈`
    return origin.role === 'originator' ? `${originName} 发起` : originName
  }
  if (card.downstreamBotName?.trim()) return `${card.downstreamBotName.trim()} 发起`
  return card.rootBotName?.trim() || '编排助手'
}

export type NeedsYouDrawerHost = {
  /** The latest snapshot, used for on-demand permission-approval lookup of this chat's Workers. */
  snapshot?(): Snapshot | null
  /** Opens the shared desktop second-confirm deny dialog owned by the editor. */
  onDenyApproval?(input: { dispatchId: string; approvalId: string; title: string; onDenied?: () => void }): void
  /** The bot that owns a chat, so「去原对话」opens the right `--bot`. */
  botIdForChat?(chatId: string): string | undefined
  onJump?(chatId: string, botId?: string): void
  onLockChange?(): void
  onToast?(message: string): void
  /** A successful submission should refresh the board (the card advanced). */
  onSubmitted?(): void
  /** Scene B「完成收尾」: reuses the board's moveToDone; a refusal keeps the drawer open. */
  onFinishCard?(cardId: string): Promise<NeedsYouFinishResult> | NeedsYouFinishResult
  /** A successful follow-up message should silently refresh the board snapshot. */
  onSentFollowUp?(): void
  /** Called after close so the owner can re-find (and focus) the card; false means it could not. */
  onClosed?(chatId: string): boolean | void
}

export type NeedsYouFinishResult = {
  ok: boolean
  requiresInspection?: boolean
  reasons?: string[]
  error?: string
}

export type NeedsYouDrawerOpenInput = {
  chatId: string
  cardId?: string
  title?: string
  summary?: string
  subStatus?: string
  isDeliveredPendingClose?: boolean
}

export type NeedsYouDrawer = {
  open(card: NeedsYouDrawerOpenInput): void
  close(): void
  isOpen(): boolean
  refresh(): void
}

const NEEDS_YOU_INITIAL_LIMIT = 8
const BRIEF_EARLIER_PAGE_SIZE = 10

/** Count user-visible characters the way the backend cap does: one code point per emoji. */
export function needsYouTextLength(value: string): number {
  return Array.from(value ?? '').length
}

function createClientRequestId(): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `needs-you-${random}`
}

function createReplyRequestId(): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `needs-you-reply-${random}`
}

type NeedsYouBriefState = {
  brief: OrchestratorBrief | null
  loading: boolean
  error: string | null
  expanded: boolean
  overflowing: boolean
  earlierOpen: boolean
  earlierLoading: boolean
  earlierLoaded: boolean
  earlierEntries: NeedsYouExplanationEntry[]
  earlierHasMore: boolean
  earlierError: string | null
  earlierCursor: string | undefined
  earlierWindowLimited: boolean
}

function emptyBriefState(): NeedsYouBriefState {
  return {
    brief: null,
    loading: false,
    error: null,
    expanded: false,
    overflowing: false,
    earlierOpen: false,
    earlierLoading: false,
    earlierLoaded: false,
    earlierEntries: [],
    earlierHasMore: false,
    earlierError: null,
    earlierCursor: undefined,
    earlierWindowLimited: false,
  }
}

/** Deterministic FNV-1a fingerprint of `role + \0 + markdown`; mirrors runtime.ts. */
function briefAnchorHash(role: string, markdown: string): string {
  const input = `${String(role ?? '')}\0${String(markdown ?? '')}`
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function briefEntryAnchor(entry: { role?: string; markdown?: string; index?: number }): string {
  const rawIndex = typeof entry.index === 'number' && Number.isFinite(entry.index) ? Math.trunc(entry.index) : 0
  return `${Math.max(0, rawIndex)}:${briefAnchorHash(String(entry.role ?? ''), String(entry.markdown ?? ''))}`
}

function mergeEarlierEntries(
  existing: readonly NeedsYouExplanationEntry[],
  page: readonly NeedsYouExplanationEntry[],
  prepend: boolean,
): NeedsYouExplanationEntry[] {
  // Never dedupe by role+markdown: repeated short messages are distinct turns. The server's
  // context anchor already guarantees each earlier page ends strictly before the boundary.
  return prepend ? [...page, ...existing] : [...page]
}

function needsYouCallerLabel(code?: string, message?: string): string {
  if (code === 'item_changed') return '该决策状态已更新'
  if (code === 'decision_closed') return '该待确认项已关闭或已处理'
  if (code === 'not_found') return '未找到该待确认项'
  if (code === 'invalid_entry') return (message ?? '').trim() || '提交内容未通过校验'
  return (message ?? '').trim() || '提交状态已变化'
}

/**
 * The 600px right slide-out: renders every open pending card in one scrollable list and submits the
 * ready subset atomically via `taskflow.answerNeedsYouBatch`. Per-card drafts, conflicts and source
 * words live in one key-indexed Map (`item:<n>` / `dec:<id>`).
 */
export function mountNeedsYouDrawer(root: HTMLElement, host: NeedsYouDrawerHost): NeedsYouDrawer {
  let open = false
  let chatId = ''
  let cardId = ''
  let cardTitle = ''
  let cardSubStatus = ''
  let isDeliveredPendingClose = false
  let viewMode: 'review' | 'delivery' = 'review'
  let fallbackSummary = ''
  let lastFocused: HTMLElement | null = null
  let loading = false
  let fetchError: string | null = null
  let submitError: string | null = null
  let notice: string | null = null
  let closed = false
  let submitting = false
  let submitNow = false
  let batchRequestId = ''
  let pendingFocus = false
  let fetchToken = 0
  let sessionToken = 0
  let briefState = emptyBriefState()
  let briefRequestSeq = 0
  let earlierRequestSeq = 0
  let replyDraft = ''
  let replyNow = false
  let replySending = false
  let replyError: string | null = null
  let replySuccess: string | null = null
  let replyClientRequestId = ''
  let finishing = false
  let finishError: string | null = null
  let finishReasons: string[] = []
  let cardStates = new Map<string, NeedsYouCardState>()
  let cardOrder: string[] = []
  let sourceRequestSeq = 0
  const sourceRequests = new Map<string, number>()
  const approvalByDispatch = new Map<
    string,
    { approvalId: string | null; loading: boolean; title: string; waiting: boolean }
  >()
  const approvalRequested = new Set<string>()
  let activeRefreshCount = 0
  let refreshRequestSeq = 0
  const refreshRequests = new Map<NeedsYouCardState, number>()
  let briefResizeObserver: ResizeObserver | null = null
  let briefResizeTarget: Element | null = null
  let briefResizeWindowHandler: (() => void) | null = null
  let briefResizeTimer: ReturnType<typeof setTimeout> | null = null

  function briefResizeDebounced(): void {
    if (briefResizeTimer !== null) clearTimeout(briefResizeTimer)
    briefResizeTimer = setTimeout(() => {
      briefResizeTimer = null
      if (!open) return
      if (measureBriefOverflow()) renderBriefSection()
    }, 80)
  }

  function disconnectBriefResizeObserver(): void {
    if (briefResizeObserver) {
      try {
        briefResizeObserver.disconnect()
      } catch {
        // Ignore observer teardown errors from partially torn-down DOM.
      }
      briefResizeObserver = null
    }
    if (briefResizeWindowHandler) {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', briefResizeWindowHandler)
      }
      briefResizeWindowHandler = null
    }
    if (briefResizeTimer !== null) {
      clearTimeout(briefResizeTimer)
      briefResizeTimer = null
    }
    briefResizeTarget = null
  }

  function syncBriefResizeObserver(): void {
    const shouldObserve =
      open &&
      viewMode === 'review' &&
      !briefState.expanded &&
      Boolean(briefState.brief) &&
      (briefState.brief?.latestBurst.length ?? 0) > 0
    if (!shouldObserve) {
      disconnectBriefResizeObserver()
      return
    }
    const target = domNode<HTMLElement>('[data-ny-brief-body]')
    if (!target) {
      disconnectBriefResizeObserver()
      return
    }
    if (briefResizeTarget === target && (briefResizeObserver || briefResizeWindowHandler)) return
    disconnectBriefResizeObserver()
    briefResizeTarget = target
    const ObserverCtor = typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined
    if (ObserverCtor) {
      try {
        briefResizeObserver = new ObserverCtor(() => briefResizeDebounced())
        briefResizeObserver.observe(target)
        return
      } catch {
        briefResizeObserver = null
      }
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      briefResizeWindowHandler = () => briefResizeDebounced()
      window.addEventListener('resize', briefResizeWindowHandler)
    }
  }

  const orderedStates = (): NeedsYouCardState[] => {
    const states: NeedsYouCardState[] = []
    const seen = new Set<string>()
    for (const key of cardOrder) {
      if (seen.has(key)) continue
      seen.add(key)
      const state = cardStates.get(key)
      if (state) states.push(state)
    }
    return states
  }

  function anyRefreshActive(): boolean {
    return activeRefreshCount > 0 || orderedStates().some((state) => state.refreshing === true)
  }

  function finishRefresh(baseState: NeedsYouCardState, token: number, session: number): void {
    if (session !== sessionToken) return
    activeRefreshCount = Math.max(0, activeRefreshCount - 1)
    if (refreshRequests.get(baseState) === token) refreshRequests.delete(baseState)
    if (!refreshRequests.has(baseState)) baseState.refreshing = false
  }

  function invalidateRefresh(stateToInvalidate: NeedsYouCardState): void {
    if (refreshRequests.has(stateToInvalidate)) refreshRequests.delete(stateToInvalidate)
  }

  function invalidateEarlierSiblingRefresh(state: NeedsYouCardState, currentToken: number): void {
    const inFlightToken = refreshRequests.get(state)
    if (inFlightToken !== undefined && inFlightToken < currentToken) invalidateRefresh(state)
  }

  function syncSubmitGateDom(): void {
    if (!open) return
    const summary = needsYouBatchSummary(orderedStates(), submitting, closed, anyRefreshActive())
    if (hasLiveDom()) {
      const submitButton = domNode<HTMLButtonElement>('[data-ny="submit"]')
      if (submitButton) {
        submitButton.disabled = summary.disabled
        submitButton.textContent = summary.label
      }
      return
    }
    const currentHtml = (root as unknown as { innerHTML?: unknown }).innerHTML
    if (typeof currentHtml !== 'string' || !currentHtml.includes('tf-ny-submit')) return
    const buttonHtml = `<button class="tf-ny-submit" type="button" data-ny="submit"${summary.disabled ? ' disabled' : ''}${submitting ? ' aria-busy="true"' : ''}>${summary.label}</button>`
    const nextHtml = currentHtml.replace(
      /<button class="tf-ny-submit"[^>]*>[\s\S]*?<\/button>/,
      buttonHtml,
    )
    if (nextHtml !== currentHtml) (root as unknown as { innerHTML: string }).innerHTML = nextHtml
  }

  function settleInvalidRefresh(baseState: NeedsYouCardState, token: number, session: number): void {
    if (session !== sessionToken) return
    finishRefresh(baseState, token, session)
    syncSubmitGateDom()
  }

  function escapeSelectorValue(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  }

  function domNode<T extends HTMLElement>(selector: string, scope?: ParentNode | null): T | null {
    const target = scope ?? (root as unknown as ParentNode)
    const query = (target as unknown as { querySelector?: (selector: string) => T | null }).querySelector
    if (typeof query !== 'function') return null
    try {
      return query.call(target, selector)
    } catch {
      return null
    }
  }

  function domNodes<T extends HTMLElement>(selector: string, scope?: ParentNode | null): T[] {
    const target = scope ?? (root as unknown as ParentNode)
    const query = (target as unknown as { querySelectorAll?: (selector: string) => ArrayLike<T> }).querySelectorAll
    if (typeof query !== 'function') return []
    try {
      return Array.from(query.call(target, selector))
    } catch {
      return []
    }
  }

  const hasLiveDom = (): boolean => {
    const query = (root as unknown as { querySelectorAll?: unknown }).querySelectorAll
    return typeof query === 'function'
  }

  function findCardNode(key: string): HTMLElement | null {
    for (const node of domNodes<HTMLElement>('[data-card-key]')) {
      if ((node as unknown as { dataset?: Record<string, string | undefined> }).dataset?.cardKey === key) {
        return node
      }
    }
    return null
  }

  function captureFocusSelector(): string | null {
    if (typeof document === 'undefined') return null
    const active = document.activeElement as (HTMLElement & { closest?: (selector: string) => HTMLElement | null }) | null
    if (!active || typeof active.closest !== 'function') return null
    if (typeof root.contains === 'function' && !root.contains(active)) return null
    const dataset = (active as unknown as { dataset?: Record<string, string | undefined> }).dataset ?? {}
    const card = active.closest('[data-card-key]')
    const cardKey = (card as unknown as { dataset?: Record<string, string | undefined> } | null)?.dataset?.cardKey
    if (dataset.nyOption != null && cardKey) {
      return `[data-card-key="${escapeSelectorValue(cardKey)}"] [data-ny-option="${escapeSelectorValue(dataset.nyOption)}"]`
    }
    if (dataset.nyAnswer != null && cardKey) {
      return `[data-card-key="${escapeSelectorValue(cardKey)}"] [data-ny-answer="${escapeSelectorValue(dataset.nyAnswer)}"]`
    }
    if (dataset.nySource != null) return `[data-ny-source="${escapeSelectorValue(dataset.nySource)}"]`
    if (dataset.nySummary != null) return `[data-ny-summary="${escapeSelectorValue(dataset.nySummary)}"]`
    if (dataset.nyRefreshCard != null) {
      return `[data-ny-refresh-card="${escapeSelectorValue(dataset.nyRefreshCard)}"]`
    }
    if (dataset.nyReply !== undefined) return '[data-ny-reply]'
    if (dataset.nyReplyNow !== undefined) return '[data-ny-reply-now]'
    if (dataset.ny != null) return `[data-ny="${escapeSelectorValue(dataset.ny)}"]`
    return null
  }

  function renderSourceWords(card: NeedsYouCard, state: NeedsYouCardState): string {
    const source = state.sourceWords
    if (!source?.open) return ''
    const label = source.sourceBotName || card.downstreamBotName || '来源 Bot'
    const status = source.loading
      ? `<div class="tf-ny-source-words__status"><span class="tf-dot tf-dot--accent tf-pulse"></span>正在读取来源原话…</div>`
      : source.error
        ? `<div class="tf-ny-source-words__error" role="alert">
            <span>${escapeHtml(source.error)}</span>
            <button class="tf-ny-source-words__refresh" type="button" data-ny-refresh-card="${escapeHtml(card.key)}"${state.refreshing ? ' disabled' : ''}>${source.stale ? '刷新此项' : '重试'}</button>
          </div>`
        : ''
    const entries = source.loaded
      ? source.entries
          .map((entry) => {
            const name =
              entry.speakerName ||
              (entry.speakerKind === 'owner' ? '你' : entry.role === 'user' ? '你' : label)
            const time = entry.timestamp ? `<span class="tf-ny-source-words__time">${escapeHtml(entry.timestamp)}</span>` : ''
            return `<div class="tf-ny-source-words__entry">
              <div class="tf-ny-source-words__meta"><span class="tf-ny-source-words__speaker">${escapeHtml(name)}</span>${time}</div>
              <div class="tf-ny-md">${renderMarkdown(entry.markdown)}</div>
            </div>`
          })
          .join('')
      : ''
    const empty =
      source.loaded && !source.loading && !source.error && source.entries.length === 0
        ? `<div class="tf-ny-source-words__status">暂无来源原话</div>`
        : ''
    const heading =
      source.loading || !source.loaded
        ? ''
        : `<div class="tf-ny-source-words__title">${escapeHtml(source.sourceBotName || card.downstreamBotName ? `来源 Bot 原话（${source.sourceBotName || card.downstreamBotName}）` : '来源 Bot 原话')}</div>`
    return `<div class="tf-ny-source-words" data-ny-source-panel="${escapeHtml(card.key)}">${heading}${status}${entries}${empty}</div>`
  }

  function needsYouSummaryText(card: NeedsYouCard): string {
    return card.summary || (card.key === cardOrder[0] && fallbackSummary.trim().length > 0 ? fallbackSummary.trim() : '')
  }

  function currentBotName(): string {
    return briefState.brief?.botName?.trim() || '编排助手'
  }

  function briefAvatarChar(botName: string): string {
    const first = Array.from(botName.trim())[0]
    return first || '编'
  }

  function renderBriefEmpty(botName: string): string {
    return `<div class="tf-ny-brief__empty" role="status">
      <span>暂未读取到 ${escapeHtmlAttr(botName)} 的可展示发言，可去原对话查看 ↗</span>
      <div class="tf-ny-brief__empty-actions">
        <button class="tf-ny-brief__link" type="button" data-ny="brief-refresh"${briefState.loading ? ' disabled' : ''}>${briefState.loading ? '刷新中…' : '刷新'}</button>
        <button class="tf-ny-brief__link" type="button" data-ny="jump">去原对话 ↗</button>
      </div>
    </div>`
  }

  function renderEarlierPanel(): string {
    if (!briefState.earlierOpen) return ''
    const botName = currentBotName()
    const rows = briefState.earlierEntries
      .map((entry) => {
        const name =
          entry.speakerName ||
          (entry.role === 'user' ? '你' : entry.role === 'assistant' ? botName : '')
        const time = entry.timestamp ? `<span>${escapeHtmlAttr(entry.timestamp)}</span>` : ''
        return `<div class="tf-ny-earlier__entry">
          <div class="tf-ny-earlier__meta"><span class="tf-ny-earlier__speaker">${escapeHtmlAttr(name)}</span>${time}</div>
          <div class="tf-ny-md">${renderMarkdown(entry.markdown)}</div>
        </div>`
      })
      .join('')
    const parts: string[] = []
    if (briefState.earlierError) {
      parts.push(`<div class="tf-ny-earlier__error" role="alert">
        <span>${escapeHtmlAttr(briefState.earlierError)}</span>
        <button class="tf-ny-brief__link" type="button" data-ny="brief-earlier-retry"${briefState.earlierLoading ? ' disabled' : ''}>重试</button>
      </div>`)
    }
    if (rows) parts.push(rows)
    else if (!briefState.earlierError) {
      parts.push(
        briefState.earlierLoading
          ? '<div class="tf-ny-earlier__loading" role="status">正在读取更早对话…</div>'
          : '<div class="tf-ny-earlier__empty">暂无更早对话</div>',
      )
    }
    if (briefState.earlierLoading && rows) {
      parts.push('<div class="tf-ny-earlier__loading" role="status">正在加载更早对话…</div>')
    } else if (!briefState.earlierError && briefState.earlierHasMore) {
      parts.push(`<div class="tf-ny-earlier__more-row"><button class="tf-ny-brief__link" type="button" data-ny="brief-earlier-more"${briefState.earlierLoading ? ' disabled' : ''}>加载更早</button></div>`)
    }
    if (briefState.earlierWindowLimited) {
      parts.push('<div class="tf-ny-earlier__more-row"><button class="tf-ny-brief__link" type="button" data-ny="jump">更早记录请去原对话查看 ↗</button></div>')
    }
    return `<div class="tf-ny-earlier" data-ny-earlier-panel>${parts.join('')}</div>`
  }

  function renderBriefCore(mode: 'review' | 'delivery'): string {
    const botName = currentBotName()
    const brief = briefState.brief
    const loadError = brief?.loadError?.trim() ?? ''
    const parts: string[] = []
    if (briefState.error) {
      parts.push(`<div class="tf-ny-alert tf-ny-alert--error" role="alert">${icon('warning', 14)}<span>${escapeHtmlAttr(briefState.error)}</span><button class="tf-ny-alert__action" type="button" data-ny="brief-retry"${briefState.loading ? ' disabled' : ''}>重试</button></div>`)
    }
    if (loadError) {
      parts.push(`<div class="tf-ny-alert tf-ny-alert--error tf-ny-brief__load-error" role="alert">${icon('warning', 14)}<span>读取最新说明失败：${escapeHtmlAttr(loadError)}</span><button class="tf-ny-alert__action" type="button" data-ny="brief-retry"${briefState.loading ? ' disabled' : ''}>重试</button></div>`)
    }
    if (briefState.loading) {
      parts.push(`<div class="tf-ny-brief__loading" role="status"><span class="tf-dot tf-dot--accent tf-pulse"></span>正在读取${escapeHtmlAttr(botName)}的最新说明…</div>`)
    }
    if (brief?.waitingForReply) {
      parts.push(`<div class="tf-ny-brief__status" role="status">
        <span class="tf-ny-brief__status-text"><span class="tf-dot tf-dot--accent tf-pulse"></span>已发送最新消息，等待 ${escapeHtmlAttr(botName)} 回复…</span>
        <button class="tf-ny-brief__link" type="button" data-ny="brief-refresh"${briefState.loading ? ' disabled' : ''}>${briefState.loading ? '刷新中…' : '刷新'}</button>
      </div>`)
      if (brief.latestUserMarkdown && brief.latestUserMarkdown.trim().length > 0) {
        parts.push(`<div class="tf-ny-brief__owner" data-ny-brief-owner>
          <div class="tf-ny-brief__owner-label">你发送的最新消息</div>
          <div class="tf-ny-md">${renderMarkdown(brief.latestUserMarkdown)}</div>
        </div>`)
      }
    }
    if (briefState.earlierOpen) parts.push(renderEarlierPanel())
    const entries = brief?.latestBurst ?? []
    const noReadable = !brief || brief.emptyReason === 'no_readable_messages' || entries.length === 0
    if (brief && noReadable) {
      if (!loadError) parts.push(renderBriefEmpty(botName))
    } else if (entries.length > 0) {
      const bodyHtml = entries
        .map(
          (entry) =>
            `<div class="tf-ny-brief__entry"><div class="tf-ny-md">${renderMarkdown(entry.markdown)}</div></div>`,
        )
        .join('')
      if (mode === 'delivery') {
        parts.push(`<div class="tf-ny-brief__body-wrap"><div class="tf-ny-brief__body is-expanded" data-ny-brief-body>${bodyHtml}</div></div>`)
      } else {
        parts.push(`<div class="tf-ny-brief__body-wrap">
          <div class="tf-ny-brief__body${briefState.expanded ? ' is-expanded' : ''}" data-ny-brief-body>${bodyHtml}</div>
          ${briefState.overflowing && !briefState.expanded ? '<div class="tf-ny-brief__fade" data-ny-brief-fade></div>' : ''}
        </div>`)
        if (briefState.overflowing) {
          parts.push(`<div class="tf-ny-brief__toggle-row">
            <button class="tf-ny-brief__link" type="button" data-ny="brief-expand" aria-expanded="${briefState.expanded ? 'true' : 'false'}">${briefState.expanded ? '收起 ▴' : '展开全文 ▾'}</button>
          </div>`)
        }
      }
    } else if (!brief && !briefState.loading && !briefState.error) {
      parts.push(renderBriefEmpty(botName))
    }
    return parts.join('')
  }

  function renderSceneABriefCard(): string {
    const botName = currentBotName()
    const brief = briefState.brief
    const count = brief?.latestBurst.length ?? 0
    const earlierButton = brief && !brief.loadError
      ? `<button class="tf-ny-brief__link" type="button" data-ny="brief-earlier" aria-expanded="${briefState.earlierOpen ? 'true' : 'false'}">${briefState.earlierOpen ? '收起更早对话' : '查看更早对话'}</button>`
      : ''
    return `<section class="tf-ny-brief" data-ny-brief-card>
      <div class="tf-ny-brief__head">
        <div class="tf-ny-brief__id">
          <span class="tf-ny-brief__avatar" aria-hidden="true">${escapeHtmlAttr(briefAvatarChar(botName))}</span>
          <h2 class="tf-ny-brief__title">${escapeHtmlAttr(botName)}最新说明</h2>
          ${count > 0 ? `<span class="tf-ny-brief__pill">${count} 条消息</span>` : ''}
        </div>
        <div class="tf-ny-brief__actions">${earlierButton}</div>
      </div>
      ${renderBriefCore('review')}
    </section>`
  }

  function renderDeliveryCard(): string {
    const botName = currentBotName()
    const brief = briefState.brief
    const earlierButton = brief && !brief.loadError
      ? `<button class="tf-ny-brief__link" type="button" data-ny="brief-earlier" aria-expanded="${briefState.earlierOpen ? 'true' : 'false'}">${briefState.earlierOpen ? '收起更早对话' : '查看更早对话'}</button>`
      : ''
    return `<article class="tf-ny-delivery-card" data-ny-brief-card>
      <header class="tf-ny-delivery-card__head">
        <div class="tf-ny-brief__id">
          <span class="tf-ny-brief__avatar" aria-hidden="true">${escapeHtmlAttr(briefAvatarChar(botName))}</span>
          <h2 class="tf-ny-brief__title">${escapeHtmlAttr(botName)}交付总结</h2>
          ${brief ? '<span class="tf-ny-brief__pill">已完成交付</span>' : ''}
        </div>
        <div class="tf-ny-brief__actions">${earlierButton}</div>
      </header>
      ${renderBriefCore('delivery')}
    </article>`
  }

  function deliveryAlertsHtml(): string {
    const parts: string[] = []
    if (finishError) {
      parts.push(`<div class="tf-ny-alert tf-ny-alert--error tf-ny-finish-error" role="alert">${icon('warning', 14)}<span>${escapeHtmlAttr(finishError)}</span></div>`)
    }
    if (replyError) {
      parts.push(`<div class="tf-ny-alert tf-ny-alert--error tf-ny-reply-error" role="alert">${icon('warning', 14)}<span>${escapeHtmlAttr(replyError)}</span><button class="tf-ny-alert__action" type="button" data-ny="reply-retry">重试</button></div>`)
    }
    if (notice) {
      parts.push(`<div class="tf-ny-alert tf-ny-alert--success" role="status"><span>${escapeHtmlAttr(notice)}</span></div>`)
    }
    if (replySuccess) {
      parts.push(`<div class="tf-ny-alert tf-ny-alert--success tf-ny-reply-success" role="status"><span>${escapeHtmlAttr(replySuccess)}</span></div>`)
    }
    return parts.join('')
  }

  function measureBriefOverflow(): boolean {
    if (viewMode !== 'review' || briefState.expanded) return false
    const brief = briefState.brief
    if (!brief || brief.latestBurst.length === 0) {
      if (briefState.overflowing) {
        briefState.overflowing = false
        return true
      }
      return false
    }
    const body = domNode<HTMLElement>('[data-ny-brief-body]')
    if (!body) return false
    const rawScroll = (body as unknown as { scrollHeight?: unknown }).scrollHeight
    const rawClient = (body as unknown as { clientHeight?: unknown }).clientHeight
    if (typeof rawScroll !== 'number' || typeof rawClient !== 'number') return false
    if (!Number.isFinite(rawScroll) || !Number.isFinite(rawClient)) return false
    if (rawScroll <= 0 || rawClient <= 0) return false
    const next = rawScroll > rawClient + 8
    if (next !== briefState.overflowing) {
      briefState.overflowing = next
      return true
    }
    return false
  }

  function briefRegionContentHtml(): string {
    if (viewMode === 'delivery') return renderDeliveryCard()
    if (orderedStates().length === 0) return renderSceneABriefCard()
    return briefState.brief || briefState.loading || briefState.error ? renderSceneABriefCard() : ''
  }

  function renderBriefSection(): void {
    if (!open) return
    if (!hasLiveDom()) {
      render()
      return
    }
    const region = domNode<HTMLElement>('[data-ny-brief-region]')
    if (!region) {
      render()
      return
    }
    region.innerHTML = briefRegionContentHtml()
    syncBriefResizeObserver()
    if (measureBriefOverflow()) {
      region.innerHTML = briefRegionContentHtml()
      syncBriefResizeObserver()
    }
  }

  function toggleBriefExpand(): void {
    briefState.expanded = !briefState.expanded
    renderBriefSection()
  }

  function renderCard(card: NeedsYouCard, state: NeedsYouCardState): string {
    const status = needsYouCardStatusInfo(card, state.draft)
    const slots = needsYouCardQuestions(card)
    const hasDownstream =
      needsYouCardHasDownstreamSource(card) && (slots.length <= 1 || Boolean(card.downstreamChatId?.trim()))
    const sourceOpen = state.sourceWords?.open === true
    const sourceLink = hasDownstream
      ? `<button class="tf-ny-source-link" type="button" data-ny-source="${escapeHtml(card.key)}" aria-expanded="${sourceOpen}">${sourceOpen ? '收起来源原话' : '查看来源原话'}</button>`
      : ''
    const summary = needsYouSummaryText(card)
    const summaryOverflowHint = needsYouSummaryLikelyLong(summary)
    const summaryHtml = summary
      ? `<div class="tf-ny-summary${summaryOverflowHint && !state.summaryExpanded ? ' is-clamped' : ''}">
          <div class="tf-ny-summary__body">${renderMarkdown(summary)}</div>
          ${
            summaryOverflowHint
              ? `<button class="tf-ny-summary__toggle" type="button" data-ny-summary="${escapeHtml(card.key)}" aria-expanded="${state.summaryExpanded}">${state.summaryExpanded ? '收起 ▴' : '展开全文 ▾'}</button>`
              : ''
          }
        </div>`
      : ''
    const questionBlocks = slots
      .map((slot, questionIndex) => {
        const draft = state.draft[questionIndex] ?? { optionIndexes: [], text: '' }
        const isMulti = slot.multi === true
        const selectedAny = draft.optionIndexes.length > 0
        const textReady = needsYouFreeTextReady(card, state.draft, questionIndex)
        const optionsHtml = slot.options.length
          ? `<div class="tf-ny-options" role="group" aria-label="${escapeHtml(slot.question)}">
              ${slot.options
                .map((option, optionIndex) => {
                  const selected = draft.optionIndexes.includes(optionIndex)
                  const optionKey = `${card.key}|${questionIndex}:${optionIndex}`
                  return `<button class="tf-ny-option${selected ? ' is-selected' : ''}" type="button" role="${isMulti ? 'checkbox' : 'radio'}" aria-checked="${selected}" data-ny-option="${escapeHtml(optionKey)}"${closed || submitting ? ' disabled' : ''}>
                    <span class="tf-ny-option__main">
                      <span class="${isMulti ? 'tf-ny-option__checkbox' : 'tf-ny-option__radio'}" aria-hidden="true"></span>
                      <span class="tf-ny-option__text">
                        <span class="tf-ny-option__label">${escapeHtml(option.label)}</span>
                        ${option.detail ? `<span class="tf-ny-option__detail">${escapeHtml(option.detail)}</span>` : ''}
                      </span>
                    </span>
                    ${option.recommended ? '<span class="tf-ny-option__badge">推荐</span>' : ''}
                  </button>`
                })
                .join('')}
            </div>
            ${
              !isMulti && slot.options.length > 0
                ? `<div class="tf-ny-cancel-hint${selectedAny ? '' : ' tf-hidden'}" data-ny-cancel-hint="${questionIndex}">再次点击已选项可取消选择</div>`
                : ''
            }`
          : ''
        const textarea = `<textarea class="tf-ny-answer${textReady ? ' is-ready' : ''}" data-ny-answer="${questionIndex}" rows="2" maxlength="2000" aria-label="${escapeHtml(slot.question)} 自定义回复" placeholder="不选预设选项时，可直接在这里输入自定义决定或补充说明…"${closed || submitting ? ' disabled' : ''}>${escapeHtml(draft.text)}</textarea>`
        const subLabel =
          slots.length > 1
            ? `<p class="tf-ny-decision__question">${escapeHtml(slot.question)}${isMulti ? '<span class="tf-ny-decision__hint">可多选</span>' : ''}</p>`
            : ''
        const contextText =
          slots.length > 1 && typeof slot.context === 'string' ? slot.context.trim() : ''
        const contextHtml = contextText
          ? `<div class="tf-ny-question-context">${renderMarkdown(contextText)}</div>`
          : ''
        return `<div class="tf-ny-question-block" data-question-index="${questionIndex}">
          ${subLabel}
          ${contextHtml}
          ${optionsHtml}
          ${textarea}
        </div>`
      })
      .join('')
    const singleMultiHint =
      slots.length === 1 && slots[0]?.multi === true
        ? '<span class="tf-ny-decision__hint" data-ny-multi-hint="single">可多选</span>'
        : ''
    const coreHeading = `<div class="tf-ny-question-head">
        <h3 class="tf-ny-question">${escapeHtml(card.coreQuestion)}${singleMultiHint}</h3>
        <div class="tf-ny-half-hint${status.halfFilledHint ? '' : ' tf-hidden'}" data-ny-half="${escapeHtml(card.key)}" role="status">${escapeHtml(status.halfFilledHint ?? '')}</div>
      </div>`
    const hasReconfirm = needsYouDraftNeedsReconfirm(state.draft)
    const reconfirmText =
      state.reconfirmNotice || (hasReconfirm ? '题目或选项已更新，请核对后重新确认作答；如需沿用原自定义回复，请编辑确认或重新选择该题。' : '')
    const reconfirmHtml = `<div class="tf-ny-reconfirm-hint${reconfirmText ? '' : ' tf-hidden'}" data-ny-reconfirm="${escapeHtml(card.key)}" role="status">${escapeHtml(reconfirmText)}</div>`
    const conflictHtml = state.conflict
      ? `<div class="tf-ny-card-conflict tf-ny-conflict" role="alert">
          <span class="tf-ny-card-conflict__text">${escapeHtml(needsYouConflictText(state.conflict.code, state.conflict.message))}</span>
          <button class="tf-ny-card-conflict__refresh" type="button" data-ny-refresh-card="${escapeHtml(card.key)}"${state.refreshing ? ' disabled' : ''}>${state.refreshing ? '刷新中…' : '刷新此项'}</button>
        </div>`
      : ''
    return `<section class="tf-ny-card" data-card-key="${escapeHtml(card.key)}" data-has-source="${hasDownstream}" role="listitem">
      <div class="tf-ny-card__top">
        <div class="tf-ny-card__source">
          <span class="tf-ny-source-label">${escapeHtml(needsYouSourceLabel(card))}</span>
          ${sourceLink}
        </div>
        <span class="tf-ny-pill tf-ny-pill--${status.kind}">${status.label}</span>
      </div>
      ${renderSourceWords(card, state)}
      ${summaryHtml}
      <div class="tf-ny-card__qa">
        ${coreHeading}
        ${reconfirmHtml}
        ${questionBlocks}
      </div>
      ${conflictHtml}
    </section>`
  }

  function syncSummaryOverflowDom(): void {
    if (!hasLiveDom()) return
    for (const state of orderedStates()) {
      const cardNode = findCardNode(state.card.key)
      if (!cardNode) continue
      const wrap = cardNode.querySelector<HTMLElement>('.tf-ny-summary')
      const body = cardNode.querySelector<HTMLElement>('.tf-ny-summary__body')
      if (!wrap || !body) continue
      let button = cardNode.querySelector<HTMLElement>('[data-ny-summary]')
      const summary = needsYouSummaryText(state.card)
      let overflowing = needsYouSummaryLikelyLong(summary)
      if (
        typeof getComputedStyle === 'function' &&
        typeof body.scrollHeight === 'number' &&
        typeof body.clientHeight === 'number' &&
        body.scrollHeight > 0
      ) {
        const computed = getComputedStyle(body)
        const lineHeight = Number.parseFloat(computed?.lineHeight ?? '') || 18
        overflowing = body.scrollHeight > lineHeight * 3 + 1
      }
      if (overflowing && !button && typeof document !== 'undefined' && typeof document.createElement === 'function') {
        const created = document.createElement('button')
        created.className = 'tf-ny-summary__toggle'
        created.setAttribute('type', 'button')
        created.setAttribute('data-ny-summary', state.card.key)
        wrap.appendChild(created)
        button = created
      }
      if (!button) {
        wrap.classList.toggle('is-clamped', false)
        continue
      }
      wrap.classList.toggle('is-clamped', overflowing && !state.summaryExpanded)
      button.classList.toggle('tf-hidden', !overflowing)
      button.textContent = state.summaryExpanded ? '收起 ▴' : '展开全文 ▾'
      button.setAttribute('aria-expanded', state.summaryExpanded ? 'true' : 'false')
    }
  }

  function alertsHtml(): string {
    const items: string[] = []
    if (submitError) {
      items.push(`<div class="tf-ny-alert tf-ny-alert--error tf-ny-error" role="alert">${icon('warning', 14)}<span>${escapeHtml(submitError)}</span></div>`)
    }
    if (notice) {
      items.push(`<div class="tf-ny-alert tf-ny-alert--info" role="status"><span>${escapeHtml(notice)}</span></div>`)
    }
    return items.join('')
  }

  function render(): void {
    if (!open) return
    const states = orderedStates()
    const effectiveClosed = closed || briefState.brief?.closed === true
    const summary = needsYouBatchSummary(states, submitting, effectiveClosed, anyRefreshActive())
    const focusSelector = captureFocusSelector()
    const previousList = domNode<HTMLElement>('.tf-ny-list')
    const scrollTop = previousList?.scrollTop ?? 0
    const focusWasPending = pendingFocus
    pendingFocus = false
    const isDelivery = viewMode === 'delivery'
    let listContent = ''
    const closedBanner = effectiveClosed && !isDelivery
      ? `<div class="tf-ny-closed-banner" role="status">${icon('warning', 14)}<span>该会话已关闭，仅支持查看历史，无法继续提交待确认项。</span></div>`
      : ''
    if (loading && states.length === 0) {
      listContent = `<div class="tf-ny-loading" role="status"><span class="tf-dot tf-dot--accent tf-pulse"></span>正在加载待确认项…</div>`
    } else if (fetchError && states.length === 0) {
      listContent = `<div class="tf-ny-fallback" role="alert">
        <div class="tf-ny-fallback__head">${icon('warning', 14)}<span>${escapeHtml(fetchError)}</span></div>
        <p class="tf-ny-fallback__summary">${escapeHtml(fallbackSummary || '暂时无法读取待确认项，先展示摘要，稍后重试。')}</p>
        <button class="tf-ny-retry" type="button" data-ny="retry">${icon('refresh', 13)}重试拉取</button>
      </div>`
    } else if (isDelivery) {
      listContent = `<div data-ny-brief-region>${renderDeliveryCard()}</div>`
    } else if (states.length === 0) {
      listContent = `<div data-ny-brief-region>${renderSceneABriefCard()}</div>`
    } else {
      const briefHtml =
        briefState.brief || briefState.loading || briefState.error ? renderSceneABriefCard() : ''
      const fetchErrorHtml = fetchError
        ? `<div class="tf-ny-alert tf-ny-alert--error" role="alert">${icon('warning', 14)}<span>${escapeHtmlAttr(fetchError)}</span><button class="tf-ny-alert__action" type="button" data-ny="retry">重试</button></div>`
        : ''
      listContent =
        `<div data-ny-brief-region>${briefHtml}</div>` +
        fetchErrorHtml +
        states.map((state) => renderCard(state.card, state)).join('')
    }
    const approvalsHtml = renderApprovalsHtml()
    const headerHtml = isDelivery
      ? `<header class="tf-ny-head tf-ny-head--delivery">
          <div class="tf-ny-head__title-wrap">
            <h2 class="tf-ny-head__card-title" id="tf-ny-title">${escapeHtmlAttr(cardTitle || fallbackSummary || '交付总结')}</h2>
            ${cardSubStatus || isDeliveredPendingClose ? `<span class="tf-ny-substatus">${escapeHtmlAttr(cardSubStatus || '已交付·待收尾')}</span>` : ''}
          </div>
          <div class="tf-ny-head__actions">
            <button class="tf-ny-jump" type="button" data-ny="jump" title="去原对话">去原对话 <span class="tf-ny-jump__icon" aria-hidden="true">↗</span></button>
            <button class="tf-ny-close" type="button" data-ny="close" aria-label="关闭抽屉" title="关闭">×</button>
          </div>
        </header>`
      : `<header class="tf-ny-head">
          <div class="tf-ny-head__main">
            <h2 class="tf-ny-title" id="tf-ny-title">待确认</h2>
            <span class="tf-ny-count">${summary.total} 项</span>
            <span class="tf-ny-progress">已填 <span class="tf-ny-progress__num" data-ny-progress>${summary.filled} / ${summary.total}</span></span>
          </div>
          <div class="tf-ny-head__actions">
            <button class="tf-ny-jump" type="button" data-ny="jump" title="去原对话">去原对话 <span class="tf-ny-jump__icon" aria-hidden="true">↗</span></button>
            <button class="tf-ny-close" type="button" data-ny="close" aria-label="关闭抽屉" title="关闭">×</button>
          </div>
        </header>`
    let bottomHtml = ''
    if (isDelivery) {
      const deliveryClosed = effectiveClosed
      const botName = currentBotName()
      const replyLen = needsYouTextLength(replyDraft)
      const replyOver = replyLen > DECISION_TEXT_MAX_LENGTH
      const sendDisabled =
        deliveryClosed || replySending || replyOver || replyDraft.trim().length === 0
      const alerts = deliveryAlertsHtml()
      const showActions = !(
        (loading && !briefState.brief && states.length === 0) ||
        (fetchError && !briefState.brief && states.length === 0)
      )
      bottomHtml = showActions
        ? `<div class="tf-ny-bottom tf-ny-bottom--delivery">
            <div class="tf-ny-alerts${alerts ? '' : ' tf-hidden'}">${alerts}</div>
            <div class="tf-ny-reply-box">
              ${deliveryClosed ? '<div class="tf-ny-reply-readonly" role="status">该会话已关闭，仅支持查看历史</div>' : ''}
              <textarea class="tf-ny-reply-input" data-ny-reply="1" rows="2" placeholder="向 ${escapeHtmlAttr(botName)} 发送追问…" aria-label="向 ${escapeHtmlAttr(botName)} 发送追问"${deliveryClosed || replySending ? ' disabled' : ''}>${escapeHtmlAttr(replyDraft)}</textarea>
              <div class="tf-ny-reply-meta">
                <label class="tf-ny-reply-now${deliveryClosed ? ' is-disabled' : ''}"><input type="checkbox" data-ny-reply-now="1"${replyNow ? ' checked' : ''}${deliveryClosed || replySending ? ' disabled' : ''}><span>立即插队</span></label>
                <span class="tf-ny-reply-count${replyOver ? ' is-over' : ''}" data-ny-reply-count>${replyLen} / ${DECISION_TEXT_MAX_LENGTH}</span>
              </div>
            </div>
            <div class="tf-ny-reply-actions">
              <button class="tf-ny-reply-send" type="button" data-ny="reply-send"${sendDisabled ? ' disabled' : ''}${replySending ? ' aria-busy="true"' : ''}>${replySending ? '发送中…' : '发送追问'}</button>
              <button class="tf-ny-finish" type="button" data-ny="finish"${finishing ? ' disabled' : ''}${finishing ? ' aria-busy="true"' : ''}>${finishing ? '收尾中…' : '✓ 完成收尾'}</button>
            </div>
          </div>`
        : ''
    } else {
      const alerts = alertsHtml()
      bottomHtml = `<div class="tf-ny-bottom">
          <div class="tf-ny-alerts${alerts ? '' : ' tf-hidden'}">${alerts}</div>
          <footer class="tf-ny-foot">
            <span class="tf-ny-foot__hint">可仅提交已填项，其余保留待确认</span>
            <label class="tf-ny-now"><input type="checkbox" data-ny-now="1"${submitNow ? ' checked' : ''}${effectiveClosed ? ' disabled' : ''}><span>立即插队<span class="tf-ny-now__hint">不等待当前回合结束，立刻插入发送</span></span></label>
            <div class="tf-ny-foot__actions">
              <button class="tf-ny-later" type="button" data-ny="later">稍后处理</button>
              <button class="tf-ny-submit" type="button" data-ny="submit"${summary.disabled ? ' disabled' : ''}${submitting ? ' aria-busy="true"' : ''}>${summary.label}</button>
            </div>
          </footer>
        </div>`
    }
    const html = `<div class="tf-ny-backdrop" data-ny="backdrop"></div>
      <aside class="tf-ny-drawer${effectiveClosed ? ' is-closed' : ''}${submitting ? ' is-submitting' : ''}" role="dialog" aria-modal="true" aria-labelledby="tf-ny-title" tabindex="-1">
        ${headerHtml}
        <div class="tf-ny-list" role="list">
          ${closedBanner}
          ${approvalsHtml}
          ${listContent}
        </div>
        ${bottomHtml}
      </aside>`
    root.innerHTML = html
    syncBriefResizeObserver()
    syncSummaryOverflowDom()
    if (measureBriefOverflow()) {
      if (focusWasPending) pendingFocus = true
      render()
      return
    }
    if (scrollTop > 0) {
      const nextList = domNode<HTMLElement>('.tf-ny-list')
      if (nextList) nextList.scrollTop = scrollTop
    }
    if (focusSelector) {
      const target = domNode<HTMLElement>(focusSelector)
      if (target && typeof target.focus === 'function') target.focus()
    }
    const activeNow = typeof document !== 'undefined' ? (document.activeElement as Node | null) : null
    if (focusWasPending || (typeof root.contains === 'function' && !root.contains(activeNow))) {
      const drawer = domNode<HTMLElement>('.tf-ny-drawer')
      if (drawer && typeof drawer.focus === 'function') drawer.focus()
    }
  }

  function syncDerivedDom(): void {
    if (!hasLiveDom()) {
      render()
      return
    }
    const states = orderedStates()
    const summary = needsYouBatchSummary(states, submitting, closed, anyRefreshActive())
    const progress = domNode<HTMLElement>('[data-ny-progress]')
    if (progress) progress.textContent = `${summary.filled} / ${summary.total}`
    const submitButton = domNode<HTMLButtonElement>('[data-ny="submit"]')
    if (submitButton) {
      submitButton.disabled = summary.disabled
      submitButton.textContent = summary.label
    }
    const alerts = domNode<HTMLElement>('.tf-ny-alerts')
    if (alerts) {
      const html = alertsHtml()
      alerts.innerHTML = html
      alerts.classList.toggle('tf-hidden', html.length === 0)
    }
    for (const state of states) {
      const cardNode = findCardNode(state.card.key)
      if (!cardNode) continue
      const status = needsYouCardStatusInfo(state.card, state.draft)
      const pill = cardNode.querySelector<HTMLElement>('.tf-ny-pill')
      if (pill) {
        pill.className = `tf-ny-pill tf-ny-pill--${status.kind}`
        pill.textContent = status.label
      }
      const halfHint = cardNode.querySelector<HTMLElement>('[data-ny-half]')
      if (halfHint) {
        halfHint.textContent = status.halfFilledHint ?? ''
        halfHint.classList.toggle('tf-hidden', !status.halfFilledHint)
      }
      const reconfirmHint = cardNode.querySelector<HTMLElement>('[data-ny-reconfirm]')
      if (reconfirmHint) {
        const hasReconfirm = needsYouDraftNeedsReconfirm(state.draft)
        const reconfirmText =
          state.reconfirmNotice ||
          (hasReconfirm ? '题目或选项已更新，请核对后重新确认作答；如需沿用原自定义回复，请编辑确认或重新选择该题。' : '')
        reconfirmHint.textContent = reconfirmText
        reconfirmHint.classList.toggle('tf-hidden', reconfirmText.length === 0)
      }
      const slots = needsYouCardQuestions(state.card)
      for (const optionButton of Array.from(cardNode.querySelectorAll<HTMLElement>('[data-ny-option]'))) {
        const optionKey = optionButton.dataset.nyOption ?? ''
        const separator = optionKey.lastIndexOf('|')
        const suffix = separator >= 0 ? optionKey.slice(separator + 1) : optionKey
        const [qRaw, oRaw] = suffix.split(':')
        const questionIndex = Number(qRaw)
        const optionIndex = Number(oRaw)
        const slot = slots[questionIndex]
        if (!slot || !Number.isInteger(optionIndex)) continue
        const selected = state.draft[questionIndex]?.optionIndexes.includes(optionIndex) === true
        optionButton.classList.toggle('is-selected', selected)
        optionButton.setAttribute('aria-checked', selected ? 'true' : 'false')
      }
      for (const hint of Array.from(cardNode.querySelectorAll<HTMLElement>('[data-ny-cancel-hint]'))) {
        const questionIndex = Number(hint.dataset.nyCancelHint)
        const slot = slots[questionIndex]
        const selectedAny = (state.draft[questionIndex]?.optionIndexes.length ?? 0) > 0
        hint.classList.toggle('tf-hidden', !slot || slot.multi === true || !selectedAny)
      }
      for (const textarea of Array.from(cardNode.querySelectorAll<HTMLElement>('[data-ny-answer]'))) {
        const questionIndex = Number(textarea.dataset.nyAnswer)
        const ready = needsYouFreeTextReady(state.card, state.draft, questionIndex)
        textarea.classList.toggle('is-ready', ready)
      }
    }
  }

  function adoptCards(cards: readonly NeedsYouCard[]): void {
    cardStates = new Map()
    cardOrder = []
    sourceRequests.clear()
    for (const card of cards) {
      const state: NeedsYouCardState = {
        card,
        draft: emptyNeedsYouDraft(card),
        summaryExpanded: false,
      }
      cardStates.set(card.key, state)
      cardOrder.push(card.key)
    }
  }

  function applyBriefPayload(answer: NeedsYouContextResponse, resetEarlier: boolean): void {
    const brief = answer.orchestratorBrief
    if (brief) {
      briefState.brief = brief
      briefState.loading = false
      briefState.error = null
      if (resetEarlier) {
        briefState.expanded = false
        briefState.overflowing = false
        briefState.earlierOpen = false
        briefState.earlierLoading = false
        briefState.earlierLoaded = false
        briefState.earlierEntries = []
        briefState.earlierHasMore = brief.hasMoreEarlier
        briefState.earlierError = null
        briefState.earlierCursor = undefined
        briefState.earlierWindowLimited = brief.windowLimited === true
      } else if (!briefState.earlierLoaded) {
        briefState.earlierHasMore = brief.hasMoreEarlier
        briefState.earlierWindowLimited = brief.windowLimited === true
      }
    }
    closed = Boolean(answer.closed || brief?.closed === true)
  }

  /** Any main-brief refresh invalidates in-flight earlier pages and resets their cursor/page state. */
  function invalidateEarlierPaging(): void {
    earlierRequestSeq += 1
    briefState.earlierOpen = false
    briefState.earlierLoading = false
    briefState.earlierLoaded = false
    briefState.earlierEntries = []
    briefState.earlierHasMore = false
    briefState.earlierError = null
    briefState.earlierCursor = undefined
    briefState.earlierWindowLimited = false
  }

  function applyModeFromContext(answer: NeedsYouContextResponse, cards: readonly NeedsYouCard[]): void {
    const nextMode: 'review' | 'delivery' = cards.length > 0 ? 'review' : 'delivery'
    if (nextMode !== viewMode) {
      if (nextMode === 'review') adoptCards(cards)
      else {
        cardStates = new Map()
        cardOrder = []
        sourceRequests.clear()
      }
      viewMode = nextMode
      batchRequestId = ''
      submitError = null
      notice = null
      submitting = false
      activeRefreshCount = 0
      refreshRequests.clear()
    }
    if (answer.closed !== undefined || answer.orchestratorBrief?.closed !== undefined) {
      closed = Boolean(answer.closed || answer.orchestratorBrief?.closed === true)
    }
  }

  async function refreshBrief(): Promise<void> {
    if (!open) return
    const token = ++briefRequestSeq
    const session = sessionToken
    const requestChatId = chatId
    briefState.loading = true
    briefState.error = null
    invalidateEarlierPaging()
    renderBriefSection()
    try {
      const answer = await orca.plugin.request('taskflow.getNeedsYouContext', {
        chatId: requestChatId,
        source: 'orchestrator',
        includeOrchestratorBrief: true,
      })
      if (!open || token !== briefRequestSeq || session !== sessionToken || requestChatId !== chatId) return
      const prevClosed = closed || briefState.brief?.closed === true
      briefState.loading = false
      briefState.error = null
      applyBriefPayload(answer, false)
      const cards = buildNeedsYouCards(answer)
      const modeBefore = viewMode
      applyModeFromContext(answer, cards)
      const nextClosed = closed || briefState.brief?.closed === true
      if (viewMode !== modeBefore || prevClosed !== nextClosed) render()
      else renderBriefSection()
    } catch (failure) {
      if (!open || token !== briefRequestSeq || session !== sessionToken || requestChatId !== chatId) return
      const info = needsYouErrorInfo(failure)
      briefState.loading = false
      briefState.error = `刷新说明失败：${info.message || '请稍后重试'}`
      renderBriefSection()
    }
  }

  function earlierAnchorOf(entries: readonly NeedsYouExplanationEntry[]): string | undefined {
    const first = entries.find((entry) => typeof entry.markdown === 'string' && entry.markdown.trim().length > 0)
    return first ? briefEntryAnchor(first) : undefined
  }

  function earlierIndexOf(entries: readonly NeedsYouExplanationEntry[]): number | undefined {
    let cursor: number | undefined
    for (const entry of entries) {
      if (typeof entry.index !== 'number' || !Number.isFinite(entry.index)) continue
      const value = Math.trunc(entry.index)
      if (cursor === undefined || value < cursor) cursor = value
    }
    return cursor
  }

  async function loadEarlier(more: boolean): Promise<void> {
    if (!open || briefState.earlierLoading) return
    const token = ++earlierRequestSeq
    const session = sessionToken
    const requestChatId = chatId
    const anchor = more ? briefState.earlierCursor : undefined
    const indexCursor = more ? earlierIndexOf(briefState.earlierEntries) : undefined
    briefState.earlierLoading = true
    briefState.earlierError = null
    renderBriefSection()
    try {
      const answer = await orca.plugin.request('taskflow.getNeedsYouContext', {
        chatId: requestChatId,
        source: 'orchestrator',
        includeOrchestratorBrief: true,
        includeEarlier: true,
        ...(anchor !== undefined ? { earlierBeforeAnchor: anchor } : {}),
        ...(indexCursor !== undefined ? { earlierBeforeIndex: indexCursor } : {}),
        earlierLimit: BRIEF_EARLIER_PAGE_SIZE,
      })
      if (!open || token !== earlierRequestSeq || session !== sessionToken || requestChatId !== chatId) return
      const brief = answer.orchestratorBrief
      briefState.earlierLoading = false
      briefState.earlierError = null
      if (brief) {
        const earlierLoadError = typeof brief.loadError === 'string' ? brief.loadError.trim() : ''
        if (earlierLoadError.length > 0) {
          // A pagination request that degraded to loadError must never overwrite existing history,
          // its cursor or hasMoreEarlier; keep them and surface the error with a retry CTA.
          briefState.earlierError = earlierLoadError
          renderBriefSection()
          return
        }
        if (brief.windowShifted === true) {
          briefState.earlierLoaded = false
          briefState.earlierEntries = []
          briefState.earlierHasMore = false
          briefState.earlierCursor = undefined
          briefState.earlierError = '历史窗口已变化，请刷新后重试'
          renderBriefSection()
          return
        }
        briefState.earlierLoaded = true
        // Earlier pages may ONLY update history fields; never roll back the main brief or `closed`.
        const merged = mergeEarlierEntries(
          briefState.earlierEntries,
          brief.earlierEntries ?? [],
          more,
        )
        briefState.earlierEntries = merged
        briefState.earlierHasMore = brief.hasMoreEarlier === true
        briefState.earlierCursor =
          typeof brief.earlierCursor === 'string' && brief.earlierCursor.trim().length > 0
            ? brief.earlierCursor.trim()
            : (earlierAnchorOf(merged) ?? anchor)
        briefState.earlierWindowLimited = brief.windowLimited === true
        renderBriefSection()
        return
      }
      // A missing brief payload means there is no readable earlier history to show.
      briefState.earlierLoaded = true
      briefState.earlierEntries = []
      briefState.earlierHasMore = false
      briefState.earlierCursor = undefined
      renderBriefSection()
    } catch (failure) {
      if (!open || token !== earlierRequestSeq || session !== sessionToken || requestChatId !== chatId) return
      const info = needsYouErrorInfo(failure)
      briefState.earlierLoading = false
      briefState.earlierError = `读取更早对话失败：${info.message || '请稍后重试'}`
      renderBriefSection()
    }
  }

  function toggleEarlier(): void {
    if (briefState.earlierOpen) {
      briefState.earlierOpen = false
      briefState.earlierError = null
      earlierRequestSeq += 1
      briefState.earlierLoading = false
      renderBriefSection()
      return
    }
    briefState.earlierOpen = true
    if (!briefState.earlierLoaded) {
      void loadEarlier(false)
      return
    }
    renderBriefSection()
  }

  async function sendFollowUp(): Promise<void> {
    if (replySending) return
    if (closed || briefState.brief?.closed === true) return
    const trimmed = replyDraft.trim()
    if (trimmed.length === 0) return
    if (needsYouTextLength(replyDraft) > DECISION_TEXT_MAX_LENGTH) return
    const requestId = replyClientRequestId || createReplyRequestId()
    replyClientRequestId = requestId
    const session = sessionToken
    const requestChatId = chatId
    const requestNow = replyNow
    replySending = true
    replyError = null
    replySuccess = null
    render()
    try {
      const answer = await orca.plugin.request('taskflow.sendChatMessage', {
        chatId: requestChatId,
        text: trimmed,
        clientRequestId: requestId,
        ...(requestNow ? { now: true } : {}),
      })
      if (!open || session !== sessionToken || requestChatId !== chatId) return
      if (answer && answer.ok === false) {
        const message =
          typeof answer.message === 'string' && answer.message.trim().length > 0
            ? answer.message
            : typeof answer.error === 'string' && answer.error.trim().length > 0
              ? answer.error
              : '发送失败，请稍后重试'
        throw Object.assign(new Error(message), { code: answer.code, status: answer.status })
      }
      replySending = false
      replyDraft = ''
      replyNow = false
      replyClientRequestId = ''
      replyError = null
      replySuccess = `已发送给 ${currentBotName()}，任务将回到推进中`
      render()
      host.onSentFollowUp?.()
      void refreshBrief()
    } catch (failure) {
      if (!open || session !== sessionToken || requestChatId !== chatId) return
      const info = needsYouErrorInfo(failure)
      replySending = false
      if (info.code === 'chat_closed' || /已关闭|chat_closed/i.test(info.message)) {
        // Keep the draft, lock the composer into the read-only closed state, and drop any retry CTA.
        closed = true
        replyError = null
        replySuccess = null
        render()
        return
      }
      // Keep replyDraft and the exact clientRequestId so retrying is idempotent.
      const replyMessage = (info.message || '').trim()
      replyError =
        replyMessage.startsWith('发送失败')
          ? replyMessage
          : `发送失败：${replyMessage || '请稍后重试'}`
      render()
    }
  }

  async function finishDelivery(): Promise<void> {
    if (finishing) return
    if (!cardId || !host.onFinishCard) {
      finishing = false
      finishReasons = []
      finishError = '找不到要收尾的卡片，请返回看板后重试'
      render()
      return
    }
    const session = sessionToken
    const requestChatId = chatId
    finishing = true
    finishError = null
    finishReasons = []
    render()
    try {
      const result = await host.onFinishCard(cardId)
      if (!open || session !== sessionToken || requestChatId !== chatId) return
      if (result && result.ok) {
        finishing = false
        close()
        return
      }
      finishing = false
      if (result?.requiresInspection) {
        finishReasons = Array.isArray(result.reasons)
          ? result.reasons.map((reason) => String(reason ?? '').trim()).filter((reason) => reason.length > 0)
          : []
        finishError =
          finishReasons.length > 0
            ? `当前无法收尾：${finishReasons.join('；')}`
            : result.error || '当前无法收尾，请稍后重试'
      } else {
        finishReasons = []
        finishError = result?.error || '当前无法收尾，请稍后重试'
      }
      render()
    } catch (failure) {
      if (!open || session !== sessionToken || requestChatId !== chatId) return
      const info = needsYouErrorInfo(failure)
      finishing = false
      finishReasons = []
      finishError = `收尾失败：${info.message || '请稍后重试'}`
      render()
    }
  }

  function syncReplyDom(): void {
    if (!hasLiveDom()) {
      render()
      return
    }
    const count = needsYouTextLength(replyDraft)
    const over = count > DECISION_TEXT_MAX_LENGTH
    const countEl = domNode<HTMLElement>('[data-ny-reply-count]')
    if (countEl) {
      countEl.textContent = `${count} / ${DECISION_TEXT_MAX_LENGTH}`
      countEl.classList.toggle('is-over', over)
    }
    const sendButton = domNode<HTMLButtonElement>('[data-ny="reply-send"]')
    if (sendButton) {
      const deliveryClosed = closed || briefState.brief?.closed === true
      sendButton.disabled = deliveryClosed || replySending || over || replyDraft.trim().length === 0
    }
    const alerts = domNode<HTMLElement>('.tf-ny-alerts')
    if (alerts) {
      const html = deliveryAlertsHtml()
      alerts.innerHTML = html
      alerts.classList.toggle('tf-hidden', html.length === 0)
    }
  }

  function resetState(): void {
    chatId = ''
    cardId = ''
    cardTitle = ''
    cardSubStatus = ''
    isDeliveredPendingClose = false
    viewMode = 'review'
    fallbackSummary = ''
    loading = false
    fetchError = null
    submitError = null
    notice = null
    closed = false
    submitting = false
    batchRequestId = ''
    pendingFocus = false
    disconnectBriefResizeObserver()
    briefState = emptyBriefState()
    briefRequestSeq += 1
    earlierRequestSeq += 1
    replyDraft = ''
    replyNow = false
    replySending = false
    replyError = null
    replySuccess = null
    replyClientRequestId = ''
    finishing = false
    finishError = null
    finishReasons = []
    cardStates = new Map()
    cardOrder = []
    sourceRequests.clear()
    approvalByDispatch.clear()
    approvalRequested.clear()
    submitNow = false
    activeRefreshCount = 0
    refreshRequests.clear()
  }

  function requestChatApprovals(): void {
    if (!host.onDenyApproval) return
    const snapshot = host.snapshot?.() ?? null
    if (!snapshot || !Array.isArray(snapshot.cards)) return
    const session = sessionToken
    const requestChatId = chatId
    const seen = new Set<string>()
    for (const card of snapshot.cards) {
      for (const participant of card.participants ?? []) {
        if (participant.chatId !== chatId && card.orchestratorChatId !== chatId) continue
        const direct = Array.isArray(participant.directActiveWorkers) ? participant.directActiveWorkers : []
        const all = Array.isArray(participant.activeWorkers) ? participant.activeWorkers : []
        const mergedWorkers = new Map<string, { dispatchId: string; state: string; title: string }>()
        const addWorker = (rawDispatchId: unknown, rawState: unknown, rawTitle: unknown): void => {
          const dispatchId = String(rawDispatchId ?? '').trim().replace(/^worker:/, '')
          if (!dispatchId) return
          const state = String(rawState ?? '').trim().toLowerCase()
          const title = String(rawTitle ?? '')
          const existing = mergedWorkers.get(dispatchId)
          if (!existing) {
            mergedWorkers.set(dispatchId, { dispatchId, state, title })
            return
          }
          const existingWaiting = existing.state === 'waiting' || existing.state === 'blocked'
          const nextWaiting = state === 'waiting' || state === 'blocked'
          if (!existingWaiting && nextWaiting) {
            mergedWorkers.set(dispatchId, { dispatchId, state, title: title || existing.title })
          } else if (state === 'blocked' && existing.state !== 'blocked') {
            mergedWorkers.set(dispatchId, { dispatchId, state, title: title || existing.title })
          }
        }
        for (const worker of [...direct, ...all]) {
          addWorker(worker?.dispatchId, worker?.state, worker?.title)
        }
        for (const entry of card.embeddedNodes ?? []) {
          if (
            entry.kind !== 'worker' ||
            entry.parentNodeId !== `session:${participant.chatId}` ||
            (entry.status !== 'working' && entry.status !== 'waiting' && entry.status !== 'blocked')
          ) {
            continue
          }
          addWorker(entry.nodeId, entry.status, entry.title)
        }
        for (const worker of mergedWorkers.values()) {
          const dispatchId = worker.dispatchId
          if (!dispatchId || seen.has(dispatchId)) continue
          const waitState = String(worker.state).trim().toLowerCase()
          const waiting = waitState === 'waiting' || waitState === 'blocked'
          if (!waiting) continue
          seen.add(dispatchId)
          if (approvalRequested.has(dispatchId)) continue
          approvalRequested.add(dispatchId)
          const title = worker.title || dispatchId
          approvalByDispatch.set(dispatchId, {
            approvalId: null,
            loading: true,
            title,
            waiting,
          })
          void orca.plugin
            .request('taskflow.getWorkerApproval', { dispatchId })
            .then((answer) => {
              if (!open || session !== sessionToken || requestChatId !== chatId) return
              const approvalId =
                answer && answer.ok && typeof answer.approvalId === 'string' ? answer.approvalId.trim() : ''
              approvalByDispatch.set(dispatchId, {
                approvalId: approvalId || null,
                loading: false,
                title,
                waiting,
              })
            })
            .catch(() => {
              if (!open || session !== sessionToken || requestChatId !== chatId) return
              approvalByDispatch.set(dispatchId, {
                approvalId: null,
                loading: false,
                title,
                waiting,
              })
            })
            .finally(() => {
              if (open && session === sessionToken && requestChatId === chatId) render()
            })
        }
      }
    }
  }

  function renderApprovalsHtml(): string {
    const rows: string[] = []
    for (const [dispatchId, entry] of approvalByDispatch) {
      if (entry.loading) continue
      if (entry.approvalId) {
        rows.push(`<div class="tf-ny-approval-row" data-dispatch-id="${escapeHtmlAttr(dispatchId)}" tabindex="-1">
          <span>${escapeHtmlAttr(entry.title)}：权限请求待处理</span>
          <button class="tf-deny-btn" type="button" data-ny-deny="${escapeHtmlAttr(dispatchId)}" data-approval-id="${escapeHtmlAttr(entry.approvalId)}" title="仅本次拒绝并带原因续跑，不会停止 Worker">拒绝并说明原因</button>
        </div>`)
      } else if (entry.waiting) {
        rows.push(`<div class="tf-ny-approval-row" data-dispatch-id="${escapeHtmlAttr(dispatchId)}" tabindex="-1"><span>${escapeHtmlAttr(entry.title)}：前往 Orca 窗口处理</span></div>`)
      }
    }
    return rows.length > 0 ? `<section class="tf-ny-approvals" role="status">${rows.join('')}</section>` : ''
  }

  function escapeHtmlAttr(value: string): string {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  async function fetchContext(): Promise<void> {
    const token = ++fetchToken
    const session = sessionToken
    const requestChatId = chatId
    loading = true
    fetchError = null
    invalidateEarlierPaging()
    render()
    try {
      const answer = await orca.plugin.request('taskflow.getNeedsYouContext', {
        chatId: requestChatId,
        limit: NEEDS_YOU_INITIAL_LIMIT,
        includeOrchestratorBrief: true,
      })
      if (!open || token !== fetchToken || session !== sessionToken || requestChatId !== chatId) return
      loading = false
      fetchError = null
      applyBriefPayload(answer, true)
      const cards = buildNeedsYouCards(answer)
      adoptCards(cards)
      viewMode = cards.length > 0 ? 'review' : 'delivery'
      if (cards.length === 0) {
        submitting = false
        batchRequestId = ''
        submitError = null
        notice = null
      }
      render()
    } catch (failure) {
      if (!open || token !== fetchToken || session !== sessionToken || requestChatId !== chatId) return
      loading = false
      fetchError = `加载待确认项失败：${needsYouErrorInfo(failure).message}`
      render()
    }
  }

  function applyDraftChange(): void {
    batchRequestId = ''
    submitError = null
    notice = null
    syncDerivedDom()
  }

  function toggleOption(cardKey: string, questionIndex: number, optionIndex: number): void {
    if (submitting || closed) return
    const state = cardStates.get(cardKey)
    if (!state) return
    const slot = needsYouCardQuestions(state.card)[questionIndex]
    if (!slot || optionIndex < 0 || optionIndex >= slot.options.length) return
    const current = state.draft[questionIndex]?.optionIndexes ?? []
    const next = toggleNeedsYouOption(current, optionIndex, slot.multi === true)
    while (state.draft.length <= questionIndex) state.draft.push({ optionIndexes: [], text: '' })
    state.draft[questionIndex] = { optionIndexes: next, text: state.draft[questionIndex]?.text ?? '' }
    if (!needsYouDraftNeedsReconfirm(state.draft)) state.reconfirmNotice = undefined
    applyDraftChange()
  }

  function setFreeText(cardKey: string, questionIndex: number, value: string): void {
    if (submitting || closed) return
    const state = cardStates.get(cardKey)
    if (!state) return
    const slots = needsYouCardQuestions(state.card)
    if (!slots[questionIndex]) return
    while (state.draft.length <= questionIndex) state.draft.push({ optionIndexes: [], text: '' })
    state.draft[questionIndex] = {
      optionIndexes: [...(state.draft[questionIndex]?.optionIndexes ?? [])],
      text: value,
    }
    if (!needsYouDraftNeedsReconfirm(state.draft)) state.reconfirmNotice = undefined
    applyDraftChange()
  }

  function toggleSummary(cardKey: string): void {
    const state = cardStates.get(cardKey)
    if (!state) return
    state.summaryExpanded = !state.summaryExpanded
    if (!hasLiveDom()) {
      render()
      return
    }
    const cardNode = findCardNode(cardKey)
    if (!cardNode) {
      render()
      return
    }
    const wrap = cardNode.querySelector<HTMLElement>('.tf-ny-summary')
    wrap?.classList.toggle('is-clamped', !state.summaryExpanded)
    const button = cardNode.querySelector<HTMLElement>('[data-ny-summary]')
    if (button) {
      button.textContent = state.summaryExpanded ? '收起 ▴' : '展开全文 ▾'
      button.setAttribute('aria-expanded', state.summaryExpanded ? 'true' : 'false')
    }
  }

  async function loadSourceWords(cardKey: string): Promise<void> {
    const state = cardStates.get(cardKey)
    if (!state || !needsYouCardHasDownstreamSource(state.card)) return
    const source: NeedsYouSourceWords =
      state.sourceWords ?? {
        open: true,
        loading: false,
        loaded: false,
        entries: [],
        hasMore: false,
      }
    source.open = true
    source.loading = true
    source.error = undefined
    source.stale = false
    state.sourceWords = source
    const requestId = ++sourceRequestSeq
    sourceRequests.set(cardKey, requestId)
    const session = sessionToken
    const requestChatId = chatId
    const cardSnapshot = state.card
    const request: {
      chatId: string
      decisionId?: string
      itemNumber?: number
      source: 'downstream'
      limit: number
    } = { chatId: requestChatId, source: 'downstream', limit: NEEDS_YOU_INITIAL_LIMIT }
    if (cardSnapshot.itemNumber != null) request.itemNumber = cardSnapshot.itemNumber
    const sourceDecisionIds = cardDecisionIdsOf(cardSnapshot)
    if (sourceDecisionIds.length === 1) request.decisionId = sourceDecisionIds[0]
    render()
    try {
      const answer = await orca.plugin.request('taskflow.getNeedsYouContext', request)
      if (
        !open ||
        session !== sessionToken ||
        requestChatId !== chatId ||
        cardStates.get(cardKey) !== state ||
        sourceRequests.get(cardKey) !== requestId ||
        state.sourceWords !== source
      ) {
        return
      }
      source.loading = false
      const expectedChatId = cardSnapshot.downstreamChatId?.trim() ?? ''
      const actualChatId =
        typeof answer.explanation?.sourceChatId === 'string' ? answer.explanation.sourceChatId.trim() : ''
      const matchesDownstreamSource =
        expectedChatId.length > 0 &&
        answer.explanation?.source === 'downstream' &&
        actualChatId.length > 0 &&
        actualChatId.toLowerCase() === expectedChatId.toLowerCase()
      if (!matchesDownstreamSource) {
        source.loaded = false
        source.entries = []
        source.hasMore = false
        source.error = '来源原话暂不可用：来源会话已更新，请刷新此项后重试。'
        source.stale = true
        render()
        return
      }
      source.loaded = true
      source.entries = answer.explanation?.entries ?? []
      source.hasMore = Boolean(answer.explanation?.hasMore)
      source.sourceBotName =
        answer.explanation?.sourceBotName || cardSnapshot.downstreamBotName || undefined
      source.error = undefined
      source.stale = false
      render()
    } catch (failure) {
      if (
        !open ||
        session !== sessionToken ||
        requestChatId !== chatId ||
        cardStates.get(cardKey) !== state ||
        sourceRequests.get(cardKey) !== requestId ||
        state.sourceWords !== source
      ) {
        return
      }
      const info = needsYouErrorInfo(failure)
      source.loading = false
      source.loaded = false
      source.stale = isStaleNeedsYouContextError(failure)
      source.error = source.stale
        ? '来源原话暂不可用：该待确认项可能已更新或已关闭，请刷新此项后重试。'
        : `拉取来源原话失败：${info.message || '请稍后重试'}`
      render()
    }
  }

  function toggleSourceWords(cardKey: string): void {
    const state = cardStates.get(cardKey)
    if (!state || !needsYouCardHasDownstreamSource(state.card)) return
    if (state.sourceWords?.open) {
      state.sourceWords.open = false
      render()
      return
    }
    if (state.sourceWords?.loaded && !state.sourceWords.error) {
      state.sourceWords.open = true
      render()
      return
    }
    void loadSourceWords(cardKey)
  }

  function sameDecisionIdSet(left: readonly string[], right: readonly string[]): boolean {
    if (left.length !== right.length) return false
    return left.every((id) => right.includes(id))
  }

  function decisionIdBindingLabel(ids: readonly string[]): string {
    return ids.join('、')
  }

  function stripDecisionIdsFromCard(card: NeedsYouCard, removedIds: readonly string[]): NeedsYouCard {
    const remove = new Set(removedIds)
    const remaining = cardDecisionIdsOf(card).filter((id) => !remove.has(id))
    const nextQuestions = card.questions.map((question) => {
      if (!question.decisionId || !remove.has(question.decisionId.trim())) return question
      const { decisionId: _removedDecisionId, ...rest } = question
      return rest
    })
    const { decisionId: _oldDecisionId, decisionIds: _oldDecisionIds, ...restCard } = card
    const nextCard: NeedsYouCard = { ...restCard, questions: nextQuestions }
    if (remaining.length >= 2) nextCard.decisionIds = remaining
    else if (remaining.length === 1) {
      nextCard.decisionId = remaining[0]
      nextCard.decisionIds = [remaining[0]]
    }
    return nextCard
  }

  function freshCardForExistingState(
    card: NeedsYouCard,
    freshCards: readonly NeedsYouCard[],
  ): NeedsYouCard | undefined {
    if (card.itemNumber != null) {
      const byNumber = freshCards.find((candidate) => candidate.itemNumber === card.itemNumber)
      if (byNumber) return byNumber
    }
    const byKey = freshCards.find((candidate) => candidate.key === card.key)
    if (byKey) return byKey
    if (card.kind === 'decision' && card.decisionId) {
      return freshCards.find(
        (candidate) => candidate.kind === 'decision' && candidate.decisionId === card.decisionId,
      )
    }
    if (card.kind !== 'decision') {
      const cardIds = cardDecisionIdsOf(card)
      if (cardIds.length > 0) {
        const byIds = freshCards.find((candidate) => {
          const candidateIds = cardDecisionIdsOf(candidate)
          return cardIds.some((id) => candidateIds.includes(id))
        })
        if (byIds) return byIds
      }
    }
    return undefined
  }

  function isSameFreshEntity(candidateFresh: NeedsYouCard, fresh: NeedsYouCard): boolean {
    if (candidateFresh.key === fresh.key) return true
    if (fresh.itemNumber != null) return candidateFresh.itemNumber === fresh.itemNumber
    const freshIds = cardDecisionIdsOf(fresh)
    if (freshIds.length === 0) return false
    if (fresh.kind === 'decision' && candidateFresh.kind !== 'decision') return false
    const candidateIds = cardDecisionIdsOf(candidateFresh)
    return freshIds.some((id) => candidateIds.includes(id))
  }

  function refreshMergeStates(
    current: NeedsYouCardState,
    fresh: NeedsYouCard,
    freshCards: readonly NeedsYouCard[],
  ): NeedsYouCardState[] {
    const keys = new Set<string>([current.card.key, fresh.key])
    const itemNumbers = new Set<number>()
    const decisionIds = new Set<string>()
    for (const card of [current.card, fresh]) {
      if (card.itemNumber != null) itemNumbers.add(card.itemNumber)
      for (const id of cardDecisionIdsOf(card)) decisionIds.add(id)
    }
    for (const itemNumber of itemNumbers) keys.add(`item:${itemNumber}`)
    for (const decisionId of decisionIds) keys.add(`dec:${decisionId}`)
    const freshIds = cardDecisionIdsOf(fresh)
    const candidates = orderedStates().filter(
      (state) =>
        state === current ||
        keys.has(state.card.key) ||
        (state.card.itemNumber != null && itemNumbers.has(state.card.itemNumber)) ||
        cardDecisionIdsOf(state.card).some((id) => decisionIds.has(id)),
    )
    const mergeStates: NeedsYouCardState[] = []
    for (const candidate of candidates) {
      if (candidate === current) {
        mergeStates.push(candidate)
        continue
      }
      const candidateFresh = freshCardForExistingState(candidate.card, freshCards)
      if (candidateFresh) {
        // A card that still exists as its own open entity must never be deleted just because an
        // older snapshot shared a decisionId with the freshly loaded card. Only aliases representing
        // the exact same fresh entity collapse into it.
        if (isSameFreshEntity(candidateFresh, fresh)) mergeStates.push(candidate)
        continue
      }
      const candidateIds = cardDecisionIdsOf(candidate.card)
      const sharesFreshIdentity =
        candidate.card.key === fresh.key ||
        (fresh.itemNumber != null && candidate.card.itemNumber === fresh.itemNumber) ||
        candidateIds.some((id) => freshIds.includes(id))
      if (sharesFreshIdentity) mergeStates.push(candidate)
    }
    if (!mergeStates.includes(current)) mergeStates.unshift(current)
    return mergeStates
  }

  function bindingChangeNotice(oldDecisionId: string | undefined, newDecisionId: string | undefined): string {
    const oldId = (oldDecisionId ?? '').trim()
    const newId = (newDecisionId ?? '').trim()
    if (oldId && newId) {
      return `绑定决定已切换：由「${oldId}」变为「${newId}」，请核对当前内容后重新确认作答。`
    }
    if (newId) {
      return `绑定决定已切换：该卡片现绑定「${newId}」，请核对当前内容后重新确认作答。`
    }
    if (oldId) {
      return `绑定决定已移除：该卡片不再绑定原决定「${oldId}」，请核对当前内容后重新确认作答。`
    }
    return '绑定决定已变更，请核对当前内容后重新确认作答。'
  }

  function applyBindingChangeToDraft(
    draft: NeedsYouAnswerDraft[],
    oldDecisionId: string | undefined,
    newDecisionId: string | undefined,
    existingNotice: string | undefined,
  ): { draft: NeedsYouAnswerDraft[]; reconfirmNotice?: string } {
    const hasFilledOrPending = draft.some(
      (entry) =>
        entry &&
        (entry.reconfirm === true ||
          entry.optionIndexes.length > 0 ||
          entry.text.trim().length > 0),
    )
    if (!hasFilledOrPending) {
      return {
        draft,
        ...(existingNotice && needsYouDraftNeedsReconfirm(draft) ? { reconfirmNotice: existingNotice } : {}),
      }
    }
    const marked = draft.map((entry) => {
      if (!entry) return entry
      const hasValues = entry.optionIndexes.length > 0 || entry.text.trim().length > 0
      if (!hasValues && entry.reconfirm !== true) return entry
      return {
        ...entry,
        optionIndexes: [...entry.optionIndexes],
        reconfirm: true,
      }
    })
    const bindingNotice = bindingChangeNotice(oldDecisionId, newDecisionId)
    const notices: string[] = []
    if (existingNotice) notices.push(existingNotice)
    if (bindingNotice && !notices.includes(bindingNotice)) notices.push(bindingNotice)
    return {
      draft: marked,
      ...(notices.length > 0 ? { reconfirmNotice: notices.join(' ') } : {}),
    }
  }

  function findStateMapKey(target: NeedsYouCardState): string | undefined {
    for (const [key, value] of cardStates) {
      if (value === target) return key
    }
    return undefined
  }

  function rekeyState(state: NeedsYouCardState, oldKey: string, newKey: string): void {
    if (oldKey === newKey) return
    cardStates.delete(oldKey)
    cardStates.set(newKey, state)
    const orderIndex = cardOrder.indexOf(oldKey)
    if (orderIndex >= 0) cardOrder[orderIndex] = newKey
    else if (!cardOrder.includes(newKey)) cardOrder.push(newKey)
  }

  function noticeForReconciledState(
    state: NeedsYouCardState,
    result: NeedsYouReconcileResult,
  ): string | undefined {
    const inherited = needsYouDraftNeedsReconfirm(result.draft) ? state.reconfirmNotice : undefined
    const hasNewChanges = result.changedQuestion || result.changedOptions
    if (hasNewChanges && result.reconfirmNotice) {
      return inherited && inherited !== result.reconfirmNotice
        ? `${inherited} ${result.reconfirmNotice}`
        : result.reconfirmNotice
    }
    return inherited || result.reconfirmNotice
  }

  function syncIndependentlyPresentSibling(
    sibling: NeedsYouCardState,
    freshSnapshot: NeedsYouCard,
    oldDecisionId: string | undefined,
  ): void {
    const reconciled = reconcileNeedsYouDraft(sibling.card, freshSnapshot, sibling.draft)
    const applied = applyBindingChangeToDraft(
      reconciled.draft,
      oldDecisionId,
      decisionIdBindingLabel(cardDecisionIdsOf(freshSnapshot)),
      noticeForReconciledState(sibling, reconciled),
    )
    const oldKey = findStateMapKey(sibling) ?? sibling.card.key
    sibling.card = freshSnapshot
    sibling.draft = applied.draft
    sibling.reconfirmNotice = applied.reconfirmNotice
    rekeyState(sibling, oldKey, freshSnapshot.key)
  }

  function draftEntryNeedsAttention(entry: NeedsYouAnswerDraft | undefined): boolean {
    return Boolean(
      entry &&
        (entry.reconfirm === true ||
          entry.optionIndexes.length > 0 ||
          entry.text.trim().length > 0),
    )
  }

  function applyCrossItemNumberMergeGuard(
    mergeStates: readonly NeedsYouCardState[],
    sides: Map<NeedsYouCardState, NeedsYouDraftMergeSide>,
    fresh: NeedsYouCard,
    merged: { draft: NeedsYouAnswerDraft[]; reconfirmNotice?: string },
  ): { draft: NeedsYouAnswerDraft[]; reconfirmNotice?: string } {
    const draft = merged.draft.map((entry) => ({
      ...entry,
      optionIndexes: [...entry.optionIndexes],
    }))
    const notices: string[] = []
    if (merged.reconfirmNotice) notices.push(merged.reconfirmNotice)
    for (const source of mergeStates) {
      if (source.card.itemNumber == null || source.card.itemNumber === fresh.itemNumber) continue
      const sourceDraft = sides.get(source)?.result.draft ?? source.draft
      if (!sourceDraft.some((entry) => draftEntryNeedsAttention(entry))) continue
      sourceDraft.forEach((entry, questionIndex) => {
        if (!draftEntryNeedsAttention(entry)) return
        const targetEntry = draft[questionIndex]
        if (targetEntry) targetEntry.reconfirm = true
      })
      const sourceNotice = `合并自原第 ${source.card.itemNumber} 项，请核对`
      if (!notices.some((notice) => notice.includes(sourceNotice))) notices.push(sourceNotice)
    }
    return {
      draft,
      ...(notices.length > 0 ? { reconfirmNotice: notices.join(' ') } : {}),
    }
  }

  function mergeDuplicateDecisionIntoOwner(
    duplicate: NeedsYouCardState,
    owner: NeedsYouCardState,
  ): void {
    const ownerSide = mergeSideFor(owner, owner.card)
    const duplicateSide = mergeSideFor(duplicate, owner.card)
    const merged = mergeNeedsYouDrafts(owner.card, ownerSide, [duplicateSide])
    owner.draft = merged.draft
    owner.reconfirmNotice = merged.reconfirmNotice
    if (!owner.conflict && duplicate.conflict) owner.conflict = duplicate.conflict
    if (!owner.sourceWords && duplicate.sourceWords) owner.sourceWords = duplicate.sourceWords
  }

  function removeStateFromMaps(state: NeedsYouCardState): void {
    for (const [key, value] of [...cardStates.entries()]) {
      if (value === state) cardStates.delete(key)
    }
  }

  function mergeSideFor(
    state: NeedsYouCardState,
    fresh: NeedsYouCard,
  ): NeedsYouDraftMergeSide {
    const result = reconcileNeedsYouDraft(state.card, fresh, state.draft)
    const inherited = needsYouDraftNeedsReconfirm(result.draft) ? state.reconfirmNotice : undefined
    const hasNewChanges = result.changedQuestion || result.changedOptions
    let notice: string | undefined
    if (hasNewChanges && result.reconfirmNotice) {
      notice =
        inherited && inherited !== result.reconfirmNotice
          ? `${inherited} ${result.reconfirmNotice}`
          : result.reconfirmNotice
    } else {
      notice = inherited || result.reconfirmNotice
    }
    return { result, ...(notice ? { notice } : {}) }
  }

  async function refreshCard(cardKey: string): Promise<void> {
    const state = cardStates.get(cardKey)
    if (!state || state.refreshing || submitting) return
    const session = sessionToken
    const requestChatId = chatId
    const token = ++refreshRequestSeq
    refreshRequests.set(state, token)
    activeRefreshCount += 1
    state.refreshing = true
    batchRequestId = ''
    sourceRequests.set(cardKey, ++sourceRequestSeq)
    render()
    try {
      const answer = await orca.plugin.request('taskflow.getNeedsYouContext', {
        chatId: requestChatId,
        limit: NEEDS_YOU_INITIAL_LIMIT,
      })
      if (!open || session !== sessionToken || requestChatId !== chatId) return
      if (refreshRequests.get(state) !== token) {
        settleInvalidRefresh(state, token, session)
        return
      }
      const current = cardStates.get(cardKey)
      if (!current || current !== state) {
        finishRefresh(state, token, session)
        render()
        return
      }
      if (answer.closed) closed = true
      const freshCards = buildNeedsYouCards(answer)
      const currentDecisionIds = cardDecisionIdsOf(current.card)
      let fresh = freshCards.find((card) => card.key === cardKey)
      if (!fresh && currentDecisionIds.length > 0) {
        fresh = freshCards.find((card) => {
          const cardIds = cardDecisionIdsOf(card)
          return currentDecisionIds.some((id) => cardIds.includes(id))
        })
      }
      if (!fresh && current.card.itemNumber != null) {
        fresh = freshCards.find((card) => card.itemNumber === current.card.itemNumber)
      }
      if (!fresh) {
        cardStates.delete(cardKey)
        cardOrder = cardOrder.filter((key) => key !== cardKey)
        finishRefresh(current, token, session)
        notice = closed
          ? '该会话已关闭，仅支持查看历史。'
          : '该待确认项已关闭或已被处理，已从列表移除。'
        submitError = null
        batchRequestId = ''
        if (cardStates.size === 0) viewMode = 'delivery'
        render()
        host.onSubmitted?.()
        if (!closed) host.onToast?.('该待确认项已关闭或已被处理，已从列表移除')
        return
      }
      const mergeStates = refreshMergeStates(current, fresh, freshCards)
      const activeState = mergeStates.find((candidate) => candidate.card.key === fresh.key) ?? current
      const mergeStateSet = new Set(mergeStates)
      const bindingChanges = new Map<NeedsYouCardState, NeedsYouCard>()
      for (const state of orderedStates()) {
        if (mergeStateSet.has(state) && state !== activeState) continue
        const stateFresh = state === activeState ? fresh : freshCardForExistingState(state.card, freshCards)
        if (!stateFresh) continue
        const oldIds = cardDecisionIdsOf(state.card)
        const newIds = cardDecisionIdsOf(stateFresh)
        if (!sameDecisionIdSet(oldIds, newIds)) bindingChanges.set(state, stateFresh)
      }
      const changedItemNumbers = new Set<number>()
      for (const [state, stateFresh] of bindingChanges) {
        if (state.card.itemNumber != null && stateFresh.itemNumber === state.card.itemNumber) {
          changedItemNumbers.add(state.card.itemNumber)
        }
      }
      const crossOpenItemMigration = changedItemNumbers.size >= 2
      const sides = new Map<NeedsYouCardState, NeedsYouDraftMergeSide>()
      for (const candidate of mergeStates) sides.set(candidate, mergeSideFor(candidate, fresh))
      const primarySide = sides.get(activeState)!
      const secondarySides = mergeStates
        .filter((candidate) => candidate !== activeState)
        .map((candidate) => sides.get(candidate)!)
      const merged = mergeNeedsYouDrafts(fresh, primarySide, secondarySides)
      const crossGuarded = applyCrossItemNumberMergeGuard(mergeStates, sides, fresh, merged)
      const activeOldDecisionId = decisionIdBindingLabel(cardDecisionIdsOf(activeState.card))
      let activeDraft = crossGuarded.draft
      let activeNotice = crossGuarded.reconfirmNotice
      if (crossOpenItemMigration && bindingChanges.has(activeState)) {
        const applied = applyBindingChangeToDraft(
          activeDraft,
          activeOldDecisionId,
          decisionIdBindingLabel(cardDecisionIdsOf(fresh)),
          activeNotice,
        )
        activeDraft = applied.draft
        activeNotice = applied.reconfirmNotice
      }
      const sourceDonor = mergeStates.find((candidate) => candidate !== activeState && candidate.sourceWords)
      const openedDonor = mergeStates.find(
        (candidate) => candidate !== activeState && candidate.sourceWords?.open === true,
      )
      // Invalidate every other in-flight refresh, and any refresh already running on the surviving
      // target card, before overwriting its state. Their late responses only clear their own lock.
      for (const candidate of mergeStates) {
        if (candidate !== current) invalidateRefresh(candidate)
      }
      for (const candidate of mergeStates) {
        if (candidate === activeState) continue
        for (const [key, value] of [...cardStates.entries()]) {
          if (value === candidate) cardStates.delete(key)
        }
      }
      const oldActiveKey = activeState.card.key
      const freshKey = fresh.key
      if (oldActiveKey !== freshKey) {
        cardStates.delete(oldActiveKey)
        cardStates.set(freshKey, activeState)
        const orderIndex = cardOrder.indexOf(oldActiveKey)
        if (orderIndex >= 0) cardOrder[orderIndex] = freshKey
        else if (!cardOrder.includes(freshKey)) cardOrder.push(freshKey)
      } else if (!cardStates.has(freshKey)) {
        cardStates.set(freshKey, activeState)
        if (!cardOrder.includes(freshKey)) cardOrder.push(freshKey)
      }
      activeState.card = fresh
      activeState.draft = activeDraft
      activeState.reconfirmNotice = activeNotice
      activeState.conflict = undefined
      for (const [state, freshSnapshot] of bindingChanges) {
        if (state === activeState || mergeStateSet.has(state)) continue
        if (![...cardStates.values()].includes(state)) continue
        const oldDecisionId = decisionIdBindingLabel(cardDecisionIdsOf(state.card))
        syncIndependentlyPresentSibling(state, freshSnapshot, oldDecisionId)
        invalidateEarlierSiblingRefresh(state, token)
      }
      const freshOwnerByDecisionId = new Map<string, NeedsYouCardState>()
      for (const freshCard of freshCards) {
        const freshCardIds = cardDecisionIdsOf(freshCard)
        if (freshCardIds.length === 0) continue
        const ordered = orderedStates()
        const owner =
          ordered.find((state) => state.card.key === freshCard.key) ??
          (freshCard.itemNumber != null
            ? ordered.find((state) => state.card.itemNumber === freshCard.itemNumber)
            : undefined) ??
          ordered.find((state) => {
            const stateIds = cardDecisionIdsOf(state.card)
            return freshCardIds.some((id) => stateIds.includes(id))
          })
        if (!owner) continue
        for (const decisionId of freshCardIds) freshOwnerByDecisionId.set(decisionId, owner)
      }
      for (const state of orderedStates()) {
        const stateIds = cardDecisionIdsOf(state.card)
        if (stateIds.length === 0) continue
        const ownedByOther = stateIds.some((id) => {
          const owner = freshOwnerByDecisionId.get(id)
          return Boolean(owner && owner !== state)
        })
        if (!ownedByOther) continue
        if (state.card.itemNumber == null && state.card.kind === 'decision') {
          // A pure decision card must never lose its only identity; fold it into the new owner
          // through the normal merge path so drafts, reconfirm flags, and conflict text survive.
          const owner = stateIds
            .map((id) => freshOwnerByDecisionId.get(id))
            .find((candidate): candidate is NeedsYouCardState => Boolean(candidate && candidate !== state))!
          invalidateRefresh(state)
          mergeDuplicateDecisionIntoOwner(state, owner)
          invalidateEarlierSiblingRefresh(owner, token)
          removeStateFromMaps(state)
          continue
        }
        const removedIds = stateIds.filter((id) => {
          const owner = freshOwnerByDecisionId.get(id)
          return Boolean(owner && owner !== state)
        })
        if (removedIds.length === 0) continue
        invalidateEarlierSiblingRefresh(state, token)
        const oldDecisionId = decisionIdBindingLabel(stateIds)
        state.card = stripDecisionIdsFromCard(state.card, removedIds)
        const applied = applyBindingChangeToDraft(
          state.draft,
          oldDecisionId,
          decisionIdBindingLabel(cardDecisionIdsOf(state.card)),
          state.reconfirmNotice,
        )
        state.draft = applied.draft
        state.reconfirmNotice = applied.reconfirmNotice
      }
      if (!activeState.sourceWords?.open) {
        const donor = openedDonor ?? sourceDonor
        if (donor?.sourceWords) activeState.sourceWords = donor.sourceWords
      }
      cardOrder = cardOrder.filter((key, index, arr) => cardStates.has(key) && arr.indexOf(key) === index)
      activeState.summaryExpanded = false
      batchRequestId = ''
      notice = null
      submitError = null
      const sourceWasOpen = activeState.sourceWords?.open === true
      if (!needsYouCardHasDownstreamSource(fresh)) activeState.sourceWords = undefined
      else if (activeState.sourceWords) {
        activeState.sourceWords = {
          open: sourceWasOpen,
          loading: false,
          loaded: false,
          entries: [],
          hasMore: false,
          sourceBotName: fresh.downstreamBotName || activeState.sourceWords.sourceBotName,
        }
      }
      finishRefresh(current, token, session)
      render()
      if (sourceWasOpen && needsYouCardHasDownstreamSource(fresh)) void loadSourceWords(activeState.card.key)
    } catch (failure) {
      if (!open || session !== sessionToken || requestChatId !== chatId) return
      if (refreshRequests.get(state) !== token) {
        settleInvalidRefresh(state, token, session)
        return
      }
      const current = cardStates.get(cardKey)
      if (!current || current !== state) {
        finishRefresh(state, token, session)
        render()
        return
      }
      finishRefresh(current, token, session)
      const info = needsYouErrorInfo(failure)
      notice = isStaleNeedsYouContextError(failure)
        ? `刷新失败：${info.message || '该待确认项可能已变化'}，请稍后重试。`
        : `刷新失败：${info.message || '请稍后重试'}`
      render()
    }
  }

  function applyBatchConflicts(targets: NeedsYouCardState[], conflicts: NeedsYouBatchConflict[]): boolean {
    if (conflicts.length === 0) return false
    for (const target of targets) target.conflict = undefined
    const used = new Set<number>()
    let applied = false
    for (const conflict of conflicts) {
      let target: NeedsYouCardState | undefined
      if (
        typeof conflict.index === 'number' &&
        conflict.index >= 0 &&
        conflict.index < targets.length &&
        !used.has(conflict.index)
      ) {
        target = targets[conflict.index]
      }
      if (!target && conflict.decisionId) {
        const conflictDecisionId = String(conflict.decisionId).trim()
        if (conflictDecisionId.length > 0) {
          target = targets.find((state) => cardDecisionIdsOf(state.card).includes(conflictDecisionId))
        }
      }
      if (!target && conflict.itemNumber != null) {
        target = targets.find((state) => state.card.itemNumber === conflict.itemNumber)
      }
      if (!target) continue
      const index = targets.indexOf(target)
      if (index >= 0) used.add(index)
      target.conflict = {
        code: conflict.code,
        message: conflict.message || needsYouCallerLabel(conflict.code),
      }
      applied = true
    }
    return applied
  }

  async function submit(): Promise<void> {
    if (submitting) return
    if (anyRefreshActive()) return
    if (closed) {
      submitError = '该会话已关闭，仅支持查看历史，无法继续提交。'
      render()
      return
    }
    const states = orderedStates()
    const summary = needsYouBatchSummary(states, submitting, closed, anyRefreshActive())
    if (summary.disabled || summary.readyStates.length === 0) return
    const plan = buildStrictNeedsYouBatch(summary.readyStates)
    if (!plan) {
      submitError = '待确认项状态不一致，请刷新列表后重试。'
      batchRequestId = ''
      render()
      return
    }
    const targets = plan.targets
    const entries = plan.entries
    if (entries.length !== targets.length || entries.length === 0) return
    const requestId = batchRequestId || createClientRequestId()
    batchRequestId = requestId
    submitting = true
    submitError = null
    notice = null
    for (const target of targets) target.conflict = undefined
    render()
    const session = sessionToken
    const requestChatId = chatId
    try {
      const answer = await orca.plugin.request('taskflow.answerNeedsYouBatch', {
        chatId: requestChatId,
        entries,
        clientRequestId: requestId,
        ...(submitNow ? { now: true } : {}),
      })
      if (!open || session !== sessionToken || requestChatId !== chatId) return
      submitting = false
      if (answer.ok) {
        for (const target of targets) {
          cardStates.delete(target.card.key)
          cardOrder = cardOrder.filter((key) => key !== target.card.key)
        }
        batchRequestId = ''
        submitNow = false
        submitError = null
        notice = null
        host.onSubmitted?.()
        if (cardStates.size === 0) {
          close()
          host.onToast?.('已提交全部待确认项')
          return
        }
        render()
        return
      }
      if (answer.conflict === 'batch_conflict' && Array.isArray(answer.conflicts)) {
        const applied = applyBatchConflicts(targets, answer.conflicts)
        if (!applied) submitError = answer.error || '提交冲突，请刷新后重试。'
      } else if (answer.conflict && answer.conflict !== 'batch_conflict') {
        for (const target of targets) {
          target.conflict = { code: answer.conflict, message: answer.error ?? '' }
        }
      } else {
        const message = answer.error || '提交失败，请稍后重试'
        if (/已关闭|chat_closed/i.test(message)) {
          closed = true
          submitError = '该会话已关闭，仅支持查看历史，你的草稿已保留。'
        } else {
          submitError = `提交失败：${message}。你的草稿已保留，请稍后重试。`
        }
      }
      render()
    } catch (failure) {
      if (!open || session !== sessionToken || requestChatId !== chatId) return
      submitting = false
      const record = failure && typeof failure === 'object' ? (failure as Record<string, unknown>) : {}
      const body =
        record.body && typeof record.body === 'object' ? (record.body as Record<string, unknown>) : {}
      const conflicts = Array.isArray(record.conflicts)
        ? (record.conflicts as NeedsYouBatchConflict[])
        : Array.isArray(body.conflicts)
          ? (body.conflicts as NeedsYouBatchConflict[])
          : null
      if ((record.conflict === 'batch_conflict' || body.conflict === 'batch_conflict') && conflicts) {
        const applied = applyBatchConflicts(targets, conflicts)
        if (!applied) submitError = '提交冲突，请刷新后重试。你的草稿已保留。'
      } else {
        const info = needsYouErrorInfo(failure)
        if (/已关闭|chat_closed/i.test(info.message) || info.code === 'chat_closed') {
          closed = true
          submitError = '该会话已关闭，仅支持查看历史，你的草稿已保留。'
        } else {
          submitError = `提交失败：${info.message || '请稍后重试'}。你的草稿已保留，请重试。`
        }
      }
      render()
    }
  }

  function close(): void {
    if (!open) return
    const closingChatId = chatId
    open = false
    sessionToken += 1
    fetchToken += 1
    resetState()
    if (lastFocused?.isConnected === false) lastFocused = null
    root.classList.add('tf-hidden')
    root.innerHTML = ''
    host.onLockChange?.()
    const restored = host.onClosed ? host.onClosed(closingChatId) : false
    if (!restored && lastFocused && lastFocused.isConnected !== false) lastFocused.focus()
    lastFocused = null
  }

  root.addEventListener('click', (event) => {
    const target = event.target as (HTMLElement & { closest?: (selector: string) => HTMLElement | null }) | null
    if (!target) return
    const denyButton = (target.closest?.('[data-ny-deny]') ?? null) as HTMLElement | null
    if (denyButton) {
      const dispatchId = denyButton.dataset?.nyDeny ?? ''
      const approvalId = denyButton.dataset?.approvalId ?? ''
      const entry = approvalByDispatch.get(dispatchId)
      if (dispatchId && approvalId) {
        const session = sessionToken
        const requestChatId = chatId
        host.onDenyApproval?.({
          dispatchId,
          approvalId,
          title: entry?.title ?? '',
          onDenied: () => {
            if (!open || session !== sessionToken || requestChatId !== chatId) return
            approvalByDispatch.delete(dispatchId)
            approvalRequested.delete(dispatchId)
            render()
          },
        })
      }
      return
    }
    const optionButton = (target.closest?.('[data-ny-option]') ?? null) as HTMLElement | null
    if (optionButton) {
      if ((optionButton as HTMLButtonElement).disabled) return
      const cardNode = optionButton.closest('[data-card-key]') as HTMLElement | null
      const cardKey = cardNode?.dataset?.cardKey ?? ''
      const optionKey = optionButton.dataset?.nyOption ?? ''
      const separator = optionKey.lastIndexOf('|')
      const suffix = separator >= 0 ? optionKey.slice(separator + 1) : optionKey
      const [qRaw, oRaw] = suffix.split(':')
      const questionIndex = Number(qRaw)
      const optionIndex = Number(oRaw)
      if (cardKey && Number.isInteger(questionIndex) && Number.isInteger(optionIndex)) {
        toggleOption(cardKey, questionIndex, optionIndex)
      }
      return
    }
    const sourceButton = (target.closest?.('[data-ny-source]') ?? null) as HTMLElement | null
    if (sourceButton) {
      toggleSourceWords(sourceButton.dataset?.nySource ?? '')
      return
    }
    const summaryButton = (target.closest?.('[data-ny-summary]') ?? null) as HTMLElement | null
    if (summaryButton) {
      toggleSummary(summaryButton.dataset?.nySummary ?? '')
      return
    }
    const refreshButton = (target.closest?.('[data-ny-refresh-card]') ?? null) as HTMLElement | null
    if (refreshButton) {
      if ((refreshButton as HTMLButtonElement).disabled) return
      void refreshCard(refreshButton.dataset?.nyRefreshCard ?? '')
      return
    }
    const actionElement = (target.closest?.('[data-ny]') ?? null) as HTMLElement | null
    const action = actionElement?.dataset?.ny
    if (!action) return
    if (action === 'backdrop') {
      if (target.closest('[data-ny="backdrop"]') === target) close()
      return
    }
    if (action === 'close' || action === 'later') {
      close()
      return
    }
    if (action === 'jump') {
      const targetChatId = chatId
      const botId = host.botIdForChat?.(targetChatId)
      close()
      host.onJump?.(targetChatId, botId)
      return
    }
    if (action === 'retry') {
      fetchError = null
      void fetchContext()
      return
    }
    if (action === 'brief-expand') {
      toggleBriefExpand()
      return
    }
    if (action === 'brief-earlier') {
      toggleEarlier()
      return
    }
    if (action === 'brief-earlier-more') {
      if ((actionElement as HTMLButtonElement).disabled) return
      void loadEarlier(true)
      return
    }
    if (action === 'brief-earlier-retry') {
      if ((actionElement as HTMLButtonElement).disabled) return
      void loadEarlier(briefState.earlierLoaded && briefState.earlierEntries.length > 0)
      return
    }
    if (action === 'brief-refresh' || action === 'brief-retry') {
      if ((actionElement as HTMLButtonElement).disabled) return
      void refreshBrief()
      return
    }
    if (action === 'reply-send' || action === 'reply-retry') {
      if ((actionElement as HTMLButtonElement).disabled) return
      void sendFollowUp()
      return
    }
    if (action === 'finish') {
      if ((actionElement as HTMLButtonElement).disabled) return
      void finishDelivery()
      return
    }
    if (action === 'submit') {
      void submit()
    }
  })

  root.addEventListener('input', (event) => {
    const target = event.target as (HTMLElement & { value?: string }) | null
    if (!target) return
    const dataset = (target as unknown as { dataset?: Record<string, string | undefined> }).dataset ?? {}
    if (dataset.nyReply !== undefined) {
      if (closed || briefState.brief?.closed === true || replySending) return
      replyDraft = target.value ?? ''
      replyClientRequestId = createReplyRequestId()
      replyError = null
      replySuccess = null
      syncReplyDom()
      return
    }
    if (dataset.nyAnswer === undefined) return
    const cardNode = (target as unknown as { closest?: (selector: string) => HTMLElement | null }).closest?.(
      '[data-card-key]',
    )
    const cardKey =
      (cardNode as unknown as { dataset?: Record<string, string | undefined> } | null)?.dataset?.cardKey ?? ''
    const questionIndex = Number(dataset.nyAnswer)
    if (cardKey && Number.isInteger(questionIndex)) {
      setFreeText(cardKey, questionIndex, target.value ?? '')
    }
  })

  root.addEventListener('change', (event) => {
    const target = event.target as (HTMLElement & { checked?: boolean }) | null
    const dataset = (target as unknown as { dataset?: Record<string, string | undefined> } | null)?.dataset ?? {}
    if (dataset.nyReplyNow !== undefined) {
      if (closed || briefState.brief?.closed === true || replySending) return
      replyNow = target?.checked === true
      render()
      return
    }
    if (dataset.nyNow === undefined) return
    submitNow = target?.checked === true
  })

  root.addEventListener('keydown', (event) => {
    const keyboard = event as KeyboardEvent & {
      target?: (HTMLElement & { dataset?: Record<string, string | undefined> }) | null
    }
    // IME composition (Chinese/Japanese input) commits text with Enter — never send then.
    if (keyboard.isComposing || keyboard.keyCode === 229) return
    if (!(keyboard.metaKey || keyboard.ctrlKey) || keyboard.key !== 'Enter') return
    const dataset = keyboard.target?.dataset ?? {}
    if (dataset.nyReply === undefined) return
    keyboard.preventDefault?.()
    void sendFollowUp()
  })

  return {
    open(card) {
      open = true
      sessionToken += 1
      fetchToken += 1
      resetState()
      chatId = card.chatId
      cardId = card.cardId ?? ''
      cardTitle = card.title ?? ''
      cardSubStatus = card.subStatus ?? ''
      isDeliveredPendingClose = card.isDeliveredPendingClose === true
      viewMode = isDeliveredPendingClose || cardSubStatus === '已交付·待收尾' ? 'delivery' : 'review'
      fallbackSummary = card.summary ?? ''
      pendingFocus = true
      lastFocused = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null
      root.classList.remove('tf-hidden')
      host.onLockChange?.()
      render()
      requestChatApprovals()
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
