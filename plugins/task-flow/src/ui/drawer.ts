// The one settings drawer both surfaces open from their gear button: orchestrator/closeout bot,
// the prompt-protocol hook, the poll interval and the archive fold window. It reads the current
// values from the latest snapshot and saves through `taskflow.saveSettings`.
import type { SettingsView, Snapshot } from '../protocol.ts'
import { escapeHtml } from './format.ts'
import { icon } from './icons.ts'

export type DrawerHost = {
  snapshot(): Snapshot | null
  onSaved(settings: SettingsView): void
  /** The surface the drawer covers: hidden from assistive tech and made inert while it is open. */
  background?: HTMLElement
}

type FormValues = Pick<
  SettingsView,
  'orchestratorBot' | 'closeoutBot' | 'enablePromptProtocolHook' | 'refreshSeconds' | 'autoCollapseArchivedHours'
>

const FOCUSABLE = 'button:not(:disabled), select, input, [tabindex]:not([tabindex="-1"])'

export type SettingsDrawer = {
  open(): void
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

  const botOptions = (selected: string): string => {
    const bots = host.snapshot()?.bots ?? []
    const options = [`<option value="">（未配置）</option>`]
    for (const bot of bots) {
      const value = bot.name || bot.id
      const isSelected = value === selected || bot.id === selected
      options.push(
        `<option value="${escapeHtml(value)}"${isSelected ? ' selected' : ''}>${escapeHtml(bot.name || bot.id)}</option>`,
      )
    }
    return options.join('')
  }

  const values = (): FormValues => {
    const settings = host.snapshot()?.settings
    return {
      orchestratorBot: settings?.orchestratorBot ?? '',
      closeoutBot: settings?.closeoutBot ?? '',
      enablePromptProtocolHook: settings?.enablePromptProtocolHook ?? true,
      refreshSeconds: settings?.refreshSeconds ?? 15,
      autoCollapseArchivedHours: settings?.autoCollapseArchivedHours ?? 24,
    }
  }

  const render = (): void => {
    const current = values()
    root.innerHTML = `
      <div class="tf-drawer-backdrop" data-role="drawer-backdrop">
        <section class="tf-drawer" role="dialog" aria-modal="true" aria-labelledby="tf-drawer-title" tabindex="-1">
          <header class="tf-drawer__head">
            <div class="tf-truncate">
              <h2 class="tf-headline-sm tf-drawer__title" id="tf-drawer-title">Task Flow 配置</h2>
              <p class="tf-label-sm tf-muted tf-drawer__sub">编排与收尾 Bot、状态协议与刷新策略</p>
            </div>
            <button class="tf-icon-btn" type="button" data-role="drawer-close" aria-label="关闭配置" title="关闭">
              ${icon('close', 16)}
            </button>
          </header>
          <div class="tf-drawer__body tf-scroll">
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
            </section>
            <section class="tf-field-group">
              <div class="tf-field tf-field--inline">
                <div class="tf-field__text">
                  <span class="tf-field__label">启用 Prompt 状态协议 Hook</span>
                  <span class="tf-field__hint">给编排链路的下游派发注入状态保活协议。</span>
                </div>
                <label class="tf-switch">
                  <input class="tf-switch__input" type="checkbox" data-field="enablePromptProtocolHook"${current.enablePromptProtocolHook ? ' checked' : ''} />
                  <span class="tf-switch__track"></span>
                  <span class="tf-switch__knob"></span>
                  <span class="tf-sr-only">启用 Prompt 状态协议 Hook</span>
                </label>
              </div>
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
          </div>
          <footer class="tf-drawer__foot">
            <button class="tf-ghost-btn" type="button" data-role="drawer-cancel">取消</button>
            <button class="tf-primary-btn" type="button" data-role="drawer-save"${saving ? ' disabled' : ''}>
              ${saving ? '保存中…' : '保存配置'}
            </button>
          </footer>
        </section>
      </div>
    `
    root.classList.remove('tf-hidden')
  }

  const lockBackground = (locked: boolean): void => {
    const background = host.background
    if (!background) return
    if (locked) background.setAttribute('aria-hidden', 'true')
    else background.removeAttribute('aria-hidden')
    background.classList.toggle('tf-locked', locked)
  }

  const close = (): void => {
    open = false
    saving = false
    error = null
    root.classList.add('tf-hidden')
    root.innerHTML = ''
    lockBackground(false)
    lastFocused?.focus()
    lastFocused = null
  }

  const readForm = (): FormValues => {
    const pick = <T extends HTMLElement>(field: string): T | null =>
      root.querySelector<T>(`[data-field="${field}"]`)
    const orchestrator = pick<HTMLSelectElement>('orchestratorBot')
    const closeout = pick<HTMLSelectElement>('closeoutBot')
    const hook = pick<HTMLInputElement>('enablePromptProtocolHook')
    const refresh = pick<HTMLInputElement>('refreshSeconds')
    const hours = pick<HTMLInputElement>('autoCollapseArchivedHours')
    return {
      orchestratorBot: orchestrator?.value ?? '',
      closeoutBot: closeout?.value ?? '',
      enablePromptProtocolHook: hook?.checked ?? true,
      refreshSeconds: Number(refresh?.value ?? 15),
      autoCollapseArchivedHours: Number(hours?.value ?? 24),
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
    open() {
      if (open) return
      open = true
      saving = false
      error = null
      lastFocused = document.activeElement as HTMLElement | null
      lockBackground(true)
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
