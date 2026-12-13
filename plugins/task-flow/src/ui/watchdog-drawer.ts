// The shared health-watchdog drawer both surfaces open from their compact「巡检 N」pill. It groups
// the four probe families into the same carbon-grey 1px cards the settings drawer uses, and it is
// the only place a person sees a red-line alert — the pill itself stays silent when nothing is wrong.
import type { Snapshot, WatchdogAlert, WatchdogKind, WatchdogView } from '../protocol.ts'
import { escapeHtml, relativeTime } from './format.ts'
import { icon } from './icons.ts'

export type WatchdogDrawerHost = {
  snapshot(): Snapshot | null
  /** The surface the drawer covers: hidden from assistive tech and made inert while it is open. */
  background?: HTMLElement
  /** Called with the fresh view after every action, so the top bar's pill stays in step. */
  onWatchdog(view: WatchdogView): void
  /** Reveal the chat or the worktree an alert is about. */
  onJump(target: { chatId?: string; worktreePath?: string }): void
}

export type WatchdogDrawer = {
  /** `trigger` is the control that opened it, so focus can go back there on close. */
  open(trigger?: HTMLElement): void
  close(): void
  isOpen(): boolean
  /** Re-read the latest snapshot; a closed drawer does nothing. */
  refresh(): void
}

const GROUPS: { kind: WatchdogKind; title: string; hint: string }[] = [
  { kind: 'quota_resume_overdue', title: '额度恢复未续跑', hint: '额度限流中断后没有续跑' },
  { kind: 'worker_stalled_or_orphan', title: '僵死 / 残留 Worker', hint: '可安全释放的终态 Worker 与红线项' },
  { kind: 'orphan_chat_or_item', title: '孤儿会话与噪声 Item', hint: '残留下游会话、失效绑定与假忙 Item' },
  { kind: 'orphan_worktree', title: '残留 Worktree', hint: '只报告，绝不自动删除' },
]

const FOCUSABLE =
  'button:not(:disabled), [tabindex]:not([tabindex="-1"])'

function statusBadge(alert: WatchdogAlert): string {
  switch (alert.status) {
    case 'auto_dispatched':
      return `<span class="tf-chip tf-chip--md tf-chip--planned tf-label-sm">已自动处理 ${alert.attempts}/${alert.maxAttempts}</span>`
    case 'circuit_broken':
      return `<span class="tf-chip tf-chip--md tf-chip--danger tf-label-sm">已熔断需确认</span>`
    case 'escalated':
      return `<span class="tf-chip tf-chip--md tf-chip--danger tf-label-sm">红线待人工</span>`
    case 'ignored':
      return `<span class="tf-chip tf-chip--md tf-label-sm">已忽略 24h</span>`
    default:
      return `<span class="tf-chip tf-chip--md tf-chip--warning tf-label-sm">待处理</span>`
  }
}

function cardHtml(alert: WatchdogAlert): string {
  const redLine = alert.remediationMode === 'escalate_only'
  const jumpable = Boolean(alert.targetChatId)
  const canAct = !redLine && alert.status !== 'ignored'
  // A broken circuit is no longer「立即处置」: pressing it is an explicit manual retry.
  const actLabel = alert.status === 'circuit_broken' ? '手动重试' : '立即处置'
  return `<article class="tf-wd-card tf-wd-card--${alert.severity}" data-alert-id="${escapeHtml(alert.id)}">
    <div class="tf-wd-card__head">
      <span class="tf-dot tf-dot--8 ${alert.severity === 'critical' ? 'tf-dot--danger' : 'tf-dot--warning'}"></span>
      <h3 class="tf-title-sm tf-wd-card__title" title="${escapeHtml(alert.title)}">${escapeHtml(alert.title)}</h3>
      ${statusBadge(alert)}
    </div>
    <p class="tf-wd-card__detail">${escapeHtml(alert.detail)}</p>
    <div class="tf-wd-card__foot">
      <span class="tf-label-sm tf-muted">${redLine ? '红线：不会自动处置' : `检测于 ${escapeHtml(relativeTime(alert.detectedAt, Date.now()))}`}</span>
      <div class="tf-wd-card__actions">
        ${canAct ? `<button class="tf-secondary-btn tf-wd-card__btn" type="button" data-action="act" data-alert-id="${escapeHtml(alert.id)}">${actLabel}</button>` : ''}
        ${jumpable ? `<button class="tf-ghost-btn tf-wd-card__btn" type="button" data-action="jump" data-alert-id="${escapeHtml(alert.id)}">跳转定位</button>` : ''}
        <button class="tf-ghost-btn tf-wd-card__btn" type="button" data-action="ignore" data-alert-id="${escapeHtml(alert.id)}">忽略 24h</button>
      </div>
    </div>
  </article>`
}

export function mountWatchdogDrawer(root: HTMLElement, host: WatchdogDrawerHost): WatchdogDrawer {
  let open = false
  let busy = false
  let notice: string | null = null
  let error: string | null = null
  let lastFocused: HTMLElement | null = null
  let view: WatchdogView | null = null

  const currentView = (): WatchdogView | null => view ?? host.snapshot()?.watchdog ?? null

  const render = (): void => {
    const watchdog = currentView()
    const alerts = watchdog?.alerts ?? []
    const critical = watchdog?.counts.critical ?? 0
    const groups = GROUPS.map((group) => {
      const rows = alerts.filter((alert) => alert.kind === group.kind)
      if (rows.length === 0) return ''
      return `<section class="tf-field-group tf-wd-group">
        <header class="tf-wd-group__head">
          <span class="tf-label-md tf-wd-group__title">${escapeHtml(group.title)}</span>
          <span class="tf-label-sm tf-muted">${rows.length}</span>
        </header>
        <div class="tf-wd-group__body">${rows.map(cardHtml).join('')}</div>
      </section>`
    }).join('')
    const scanned = watchdog?.lastScanAt ? relativeTime(watchdog.lastScanAt, Date.now()) : '尚未巡检'
    root.innerHTML = `
      <div class="tf-drawer-backdrop" data-role="watchdog-backdrop">
        <section class="tf-drawer" role="dialog" aria-modal="true" aria-labelledby="tf-watchdog-title" tabindex="-1">
          <header class="tf-drawer__head">
            <div class="tf-truncate">
              <h2 class="tf-headline-sm tf-drawer__title" id="tf-watchdog-title">健康巡检</h2>
              <p class="tf-label-sm tf-muted tf-drawer__sub">最近扫描：${escapeHtml(scanned)}${
                alerts.length > 0
                  ? ` · ${critical} 项红线 · ${alerts.length - critical} 项待处置`
                  : ' · 暂无异常'
              }</p>
            </div>
            <button class="tf-icon-btn" type="button" data-role="watchdog-close" aria-label="关闭健康巡检" title="关闭">
              ${icon('close', 16)}
            </button>
          </header>
          <div class="tf-drawer__body tf-scroll">
            ${
              error
                ? `<div class="tf-drawer__error" role="alert">${icon('warning', 14)}<span>${escapeHtml(error)}</span></div>`
                : ''
            }
            ${
              notice
                ? `<p class="tf-wd-notice" role="status" data-role="watchdog-notice">${escapeHtml(notice)}</p>`
                : `<p class="tf-wd-notice tf-hidden" role="status" data-role="watchdog-notice"></p>`
            }
            <div class="tf-wd-toolbar">
              <button class="tf-secondary-btn tf-wd-toolbar__btn" type="button" data-action="rescan"${
                busy ? ' disabled' : ''
              }>${icon('refresh', 14, busy ? 'tf-spin' : '')}<span>${busy ? '巡检中…' : '立即重扫'}</span></button>
              <span class="tf-label-sm tf-muted">自治处置成功会静默闭环，不打扰你</span>
            </div>
            ${
              alerts.length === 0
                ? `<div class="tf-wd-empty">
                    <span class="tf-success">${icon('check-circle', 18)}</span>
                    <p class="tf-title-sm tf-wd-empty__title">当前没有需要处理的巡检异常</p>
                    <p class="tf-label-sm tf-muted">自动化静默处置成功的项目会立即隐藏，不再打扰你。</p>
                  </div>`
                : groups
            }
          </div>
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
    busy = false
    notice = null
    error = null
    root.classList.add('tf-hidden')
    root.innerHTML = ''
    lockBackground(false)
    lastFocused?.focus()
    lastFocused = null
  }

  const applyAnswer = (answer: { ok: boolean; message: string; watchdog: WatchdogView }): void => {
    view = answer.watchdog
    host.onWatchdog(answer.watchdog)
    if (answer.ok) {
      notice = answer.message
      error = null
    } else {
      error = answer.message
      notice = null
    }
  }

  const run = async (role: 'rescan' | 'act' | 'ignore', alertId: string): Promise<void> => {
    if (busy) return
    busy = true
    notice = null
    error = null
    render()
    try {
      if (role === 'rescan') {
        applyAnswer(await orca.plugin.request('taskflow.runWatchdogNow', {}, { timeoutMs: 60_000 }))
      } else if (role === 'act') {
        const acted = currentView()?.alerts.find((alert) => alert.id === alertId)
        const answer = await orca.plugin.request(
          'taskflow.triggerWatchdogAction',
          { alertId },
          { timeoutMs: 60_000 },
        )
        applyAnswer(answer)
        // An auto-handled item is hidden from the fresh view: say so plainly instead of leaving the
        // person wondering where the card went. A breaker / red line stays visible, so it keeps the
        // runtime's own notice.
        if (answer.ok && acted && !answer.watchdog.alerts.some((alert) => alert.id === alertId)) {
          notice = `已自动处置并隐藏：${acted.title}`
        }
      } else {
        applyAnswer(
          await orca.plugin.request('taskflow.ignoreWatchdogAlert', { alertId }, { timeoutMs: 60_000 }),
        )
      }
    } catch (failure) {
      error = `巡检操作失败：${failure instanceof Error ? failure.message : String(failure)}`
    } finally {
      busy = false
      // The person may have closed the drawer while the request was in flight: re-rendering then
      // would relock the background and put the overlay back over the surface they returned to.
      if (open) render()
    }
  }

  root.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-role], [data-action]')
    if (!target) return
    const role = target.dataset.role
    if (role === 'watchdog-close') {
      close()
      return
    }
    if (role === 'watchdog-backdrop' && event.target === target) {
      close()
      return
    }
    const action = target.dataset.action
    if (!action) return
    const alertId = target.dataset.alertId ?? ''
    if (action === 'rescan') {
      void run('rescan', '')
      return
    }
    if (action === 'jump') {
      const alert = currentView()?.alerts.find((candidate) => candidate.id === alertId)
      if (!alert?.targetChatId) return
      host.onJump({ chatId: alert.targetChatId })
      return
    }
    if (action === 'act' || action === 'ignore') {
      void run(action, alertId)
    }
  })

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

  return {
    open(trigger?: HTMLElement) {
      if (open) return
      open = true
      busy = false
      notice = null
      error = null
      view = host.snapshot()?.watchdog ?? null
      lastFocused = trigger ?? (document.activeElement as HTMLElement | null)
      lockBackground(true)
      render()
      root.querySelector<HTMLElement>('.tf-drawer')?.focus()
    },
    close,
    isOpen: () => open,
    refresh() {
      if (!open) return
      view = host.snapshot()?.watchdog ?? view
      render()
    },
  }
}
