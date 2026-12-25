// The shared health-watchdog drawer both surfaces open from their compact「巡检 N」pill. It groups
// the four probe families into the same carbon-grey 1px cards the settings drawer uses, and it is
// the only place a person sees a red-line alert — the pill itself stays silent when nothing is wrong.
import {
  LEGACY_CHAT_RPC_METHODS,
  type LegacyChatActionResult,
  type LegacyWindowItem,
  type Snapshot,
  type WatchdogAlert,
  type WatchdogKind,
  type WatchdogSeverity,
  type WatchdogView,
} from '../protocol.ts'
import {
  legacyWindowRow,
  legacyWindowRows,
  sanitizeCleanupReasonText,
} from './board-logic.ts'
import { escapeHtml, relativeTime } from './format.ts'
import { icon } from './icons.ts'

export type WatchdogDrawerHost = {
  snapshot(): Snapshot | null
  /** Called when the drawer opens or closes so the owner can recompute the board lock. */
  onLockChange?(): void
  /** Called with the fresh view after every action, so the top bar's pill stays in step. */
  onWatchdog(view: WatchdogView): void
  /** Reveal the chat or the worktree an alert is about. A legacy window passes its owning `botId` so
   *  the jump targets the exact Bot instead of falling back to the orchestrator. */
  onJump(target: { chatId?: string; botId?: string; worktreePath?: string }): void
  /**
   * Bottom-floating status line, optionally with one action button (the 5s「撤销」toast). The host
   * wires this to the board's existing toast so the drawer never grows a second toast of its own.
   */
  onToast?(
    message: string,
    action?: { label: string; onClick: () => void },
    ms?: number,
  ): void
}

export type WatchdogDrawer = {
  /**
   * `trigger` is the control that opened it, so focus can go back there on close.
   * `expandLegacy` auto-expands the collapsed legacy-window group when the drawer opens.
   */
  open(trigger?: HTMLElement, options?: { expandLegacy?: boolean }): void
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

/**
 * A light content key for the open drawer: the fields `render()` actually shows, including the
 * formatted relative-time labels (`1m ago`) but minus raw volatile clocks that jitter within a
 * minute. An unchanged key means a 15s poll must not rebuild `root.innerHTML` and steal focus; a
 * minute rollover changes the label and therefore repaints normally.
 */
export function watchdogDrawerSignature(input: {
  watchdog: WatchdogView | null
  delegateTo: string
  busy: boolean
  notice: string | null
  noticeChatId: string | null
  error: string | null
  now?: number
  legacyWindows?: readonly LegacyWindowItem[] | null
  legacyIgnoredChatIds?: readonly string[] | null
  legacyExpanded?: boolean
  legacyBusyChatIds?: readonly string[] | null
  legacyReasonOverrides?: Record<string, string> | null
  legacyHiddenChatIds?: readonly string[] | null
}): string {
  const alerts = input.watchdog?.alerts ?? []
  const at = input.now ?? Date.now()
  return JSON.stringify({
    alerts: alerts.map((alert) => [
      alert.id,
      alert.kind,
      alert.severity,
      alert.title,
      alert.detail,
      alert.humanHint ?? '',
      alert.remediationMode,
      alert.status,
      alert.attempts,
      alert.maxAttempts,
      alert.targetChatId ?? '',
      alert.remediationMode === 'escalate_only' ? '' : relativeTime(alert.detectedAt, at),
    ]),
    scanned: input.watchdog?.lastScanAt ? relativeTime(input.watchdog.lastScanAt, at) : '尚未巡检',
    critical: input.watchdog?.counts.critical ?? 0,
    delegateTo: input.delegateTo,
    busy: input.busy,
    notice: input.notice,
    noticeChatId: input.noticeChatId,
    error: input.error,
    legacy: {
      windows: (input.legacyWindows ?? []).map((item) => [
        item.chatId,
        item.botName,
        item.botId ?? '',
        item.sessionTitle ?? '',
        item.reasonKind,
        item.reasonText,
        item.source ?? '',
        item.ignored === true ? 1 : 0,
        item.rootCardId ?? '',
      ]),
      ignoredChatIds: [...(input.legacyIgnoredChatIds ?? [])].sort(),
      expanded: input.legacyExpanded === true,
      busyChatIds: [...(input.legacyBusyChatIds ?? [])].sort(),
      reasonOverrides: Object.entries(input.legacyReasonOverrides ?? {}).sort(([left], [right]) =>
        left.localeCompare(right),
      ),
      hiddenChatIds: [...(input.legacyHiddenChatIds ?? [])].sort(),
    },
  })
}

/** One quarantined legacy window card: low-noise info styling, title + bot + Chinese reason. */
function legacyCardHtml(
  item: LegacyWindowItem,
  busyIds: ReadonlySet<string>,
  reasonOverrides: ReadonlyMap<string, string>,
): string {
  const row = legacyWindowRow(item)
  const override = sanitizeCleanupReasonText(reasonOverrides.get(row.chatId), row.chatId)
  const reasonText = override || row.reasonText
  const busy = busyIds.has(row.chatId)
  const botLine = row.botName && row.botName !== row.title ? `Bot：${row.botName}` : '底层遗留会话'
  const jumpBotAttr = item.botId ? ` data-bot-id="${escapeHtml(item.botId)}"` : ''
  return `<article class="tf-wd-card tf-wd-card--info tf-legacy-card" data-chat-id="${escapeHtml(row.chatId)}">
    <div class="tf-wd-card__head">
      <span class="tf-dot tf-dot--8 tf-dot--idle"></span>
      <h3 class="tf-title-sm tf-wd-card__title" title="${escapeHtml(row.title)}">${escapeHtml(row.title)}</h3>
      <span class="tf-chip tf-chip--md tf-wd-badge--info tf-label-sm">已隔离 · 暂停重试</span>
    </div>
    <p class="tf-wd-card__detail tf-legacy-card__meta">${escapeHtml(botLine)}</p>
    <p class="tf-wd-card__hint">${escapeHtml(reasonText)}</p>
    <div class="tf-wd-card__foot">
      <span class="tf-label-sm tf-muted">${item.source === 'watchdog' ? '来源：巡检止损' : '来源：收尾隔离'}</span>
      <div class="tf-wd-card__actions">
        <button class="tf-ghost-btn tf-wd-card__btn" type="button" data-action="legacy-jump" data-chat-id="${escapeHtml(row.chatId)}"${jumpBotAttr}>跳转定位</button>
        <button class="tf-secondary-btn tf-wd-card__btn" type="button" data-action="legacy-retry" data-chat-id="${escapeHtml(row.chatId)}"${busy ? ' disabled' : ''}>${busy ? '重测中…' : '重测关闭'}</button>
        <button class="tf-ghost-btn tf-wd-card__btn" type="button" data-action="legacy-ignore" data-chat-id="${escapeHtml(row.chatId)}"${busy ? ' disabled' : ''}>忽略</button>
      </div>
    </div>
  </article>`
}

/** Card order inside every group and across groups: red line → warning → low-noise hint. */
const SEVERITY_RANK: Record<WatchdogSeverity, number> = { critical: 0, warning: 1, info: 2 }
const severityRank = (alert: WatchdogAlert): number => SEVERITY_RANK[alert.severity] ?? 1

/** The configured orchestrator bot's display name, or '' when none is set. */
function orchestratorNameOf(snapshot: Snapshot | null): string {
  const needle = (snapshot?.settings.orchestratorBot ?? '').trim()
  if (needle.length === 0) return ''
  const bot = snapshot?.bots.find((candidate) => candidate.id === needle || candidate.name === needle)
  return bot?.name ?? needle
}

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
      if (alert.severity === 'info') {
        return `<span class="tf-chip tf-chip--md tf-wd-badge--info tf-label-sm">低噪提示</span>`
      }
      return `<span class="tf-chip tf-chip--md tf-chip--warning tf-label-sm">待处理</span>`
  }
}

function cardHtml(alert: WatchdogAlert, delegateTo: string, busy: boolean, now = Date.now()): string {
  const redLine = alert.remediationMode === 'escalate_only'
  const drawerOnly = alert.remediationMode === 'drawer_only'
  // An execution-layer finding with no routable owner chat cannot be auto-nudged; pressing「立即处置」
  // would only spin and return 0 actions, so the real path is the one-click handoff to the orchestrator.
  const routingBlocked = Boolean(alert.routingFallbackReason)
  // `run:` targets are internal markers, not chats a person can be sent to.
  const jumpable = Boolean(alert.targetChatId) && !(alert.targetChatId ?? '').startsWith('run:')
  // A low-noise hint never offers「立即处置 / 手动重试」: it is shown in the drawer and nowhere else.
  const canAct = !redLine && !drawerOnly && !routingBlocked && alert.status !== 'ignored'
  // A broken circuit is no longer「立即处置」: pressing it is an explicit manual retry.
  const actLabel = alert.status === 'circuit_broken' ? '手动重试' : '立即处置'
  // Red lines and breakers cannot be handled by the plugin at all, so the one action a person gets is
  // handing the finding to the orchestrator bot — which routes it to the right specialist and reports
  // back. A drawer-only hint keeps that handoff too, just as a calm secondary button.
  const handOff = redLine || alert.status === 'circuit_broken' || drawerOnly || routingBlocked
  // Every breaker / red line must say why in plain language: a probe that ships no hint still gets a
  // calm one-liner instead of a bare technical detail.
  const hint =
    alert.humanHint ??
    (redLine || alert.status === 'circuit_broken'
      ? '这项插件不会自动处置；可一键交给编排 Bot 核查现状并在安全前提下结案。'
      : '')
  // Surface the last action / retained reason as a quiet status line, unless it merely repeats the hint.
  const lastAction = (alert.lastActionMessage ?? '').trim()
  const showLastAction = lastAction.length > 0 && lastAction !== (alert.humanHint ?? '').trim()
  const target = delegateTo.length > 0 ? delegateTo : '编排 Bot'
  const delegateTitle = delegateTo.length > 0 ? `交给 ${delegateTo} 处理` : '请先在配置中选择编排 Bot'
  const dotClass =
    alert.severity === 'critical'
      ? 'tf-dot--danger'
      : alert.severity === 'warning'
        ? 'tf-dot--warning'
        : 'tf-dot--idle'
  // Low-noise hints keep the handoff as a quiet secondary action instead of a loud primary CTA.
  const delegateClass =
    alert.severity === 'info'
      ? 'tf-secondary-btn tf-wd-card__btn'
      : 'tf-primary-btn tf-wd-card__btn tf-wd-card__btn--primary'
  return `<article class="tf-wd-card tf-wd-card--${alert.severity}" data-alert-id="${escapeHtml(alert.id)}">
    <div class="tf-wd-card__head">
      <span class="tf-dot tf-dot--8 ${dotClass}"></span>
      <h3 class="tf-title-sm tf-wd-card__title" title="${escapeHtml(alert.title)}">${escapeHtml(alert.title)}</h3>
      ${statusBadge(alert)}
    </div>
    <p class="tf-wd-card__detail">${escapeHtml(alert.detail)}</p>
    ${hint ? `<p class="tf-wd-card__hint">${escapeHtml(hint)}</p>` : ''}
    ${showLastAction ? `<p class="tf-wd-card__status">${escapeHtml(lastAction)}</p>` : ''}
    <div class="tf-wd-card__foot">
      <span class="tf-label-sm tf-muted">${redLine ? '红线：不会自动处置' : `检测于 ${escapeHtml(relativeTime(alert.detectedAt, now))}`}</span>
      <div class="tf-wd-card__actions">
        ${
          handOff
            ? `<button class="${delegateClass}" type="button" data-action="delegate" data-alert-id="${escapeHtml(alert.id)}"${
                delegateTo.length === 0 || busy ? ' disabled' : ''
              } title="${escapeHtml(delegateTitle)}">交给 ${escapeHtml(target)} 处理</button>`
            : ''
        }
        ${canAct ? `<button class="tf-secondary-btn tf-wd-card__btn" type="button" data-action="act" data-alert-id="${escapeHtml(alert.id)}">${actLabel}</button>` : ''}
        ${jumpable ? `<button class="tf-ghost-btn tf-wd-card__btn" type="button" data-action="jump" data-alert-id="${escapeHtml(alert.id)}">跳转定位</button>` : ''}
        <span class="tf-wd-card__secondary">
          <button class="tf-ghost-btn tf-wd-card__btn" type="button" data-action="ignore" data-alert-id="${escapeHtml(alert.id)}">忽略 24h</button>
          <button class="tf-ghost-btn tf-wd-card__btn tf-wd-card__btn--muted" type="button" data-action="ignore-permanent" data-alert-id="${escapeHtml(alert.id)}" title="当前状态不变时不再提醒；状态变化时自动恢复">不再提醒</button>
        </span>
      </div>
    </div>
  </article>`
}

export function mountWatchdogDrawer(root: HTMLElement, host: WatchdogDrawerHost): WatchdogDrawer {
  let open = false
  /**
   * Requests still in flight, not a plain flag: closing and reopening the drawer must not re-enable the
   * buttons while a delegation is on its way to the orchestrator, or a second click would open a
   * second chat for the same finding.
   */
  let inFlight = 0
  const busy = (): boolean => inFlight > 0
  let notice: string | null = null
  /** The orchestrator chat a delegation just opened, so the notice can offer a direct jump. */
  let noticeChatId: string | null = null
  let error: string | null = null
  let lastFocused: HTMLElement | null = null
  let view: WatchdogView | null = null
  let lastRenderedSignature: string | null = null
  /** Alerts hidden optimistically while their permanent-ignore request is on the wire. */
  const optimisticHidden = new Set<string>()
  /** Legacy window section: collapsed by default; optimistic ignore/remove survive polling. */
  let legacyExpanded = false
  const optimisticIgnoredLegacy = new Set<string>()
  const optimisticRemovedLegacy = new Set<string>()
  const legacyBusyIds = new Set<string>()
  const legacyReasonOverrides = new Map<string, string>()

  const currentView = (): WatchdogView | null => view ?? host.snapshot()?.watchdog ?? null

  const signatureNow = (at = Date.now()): string => {
    const snap = host.snapshot()
    return watchdogDrawerSignature({
      watchdog: currentView(),
      delegateTo: orchestratorNameOf(snap),
      busy: busy(),
      notice,
      noticeChatId,
      error,
      now: at,
      legacyWindows: snap?.legacyWindows ?? null,
      legacyIgnoredChatIds: [...(snap?.legacyIgnoredChatIds ?? []), ...optimisticIgnoredLegacy],
      legacyExpanded,
      legacyBusyChatIds: [...legacyBusyIds],
      legacyReasonOverrides: Object.fromEntries(legacyReasonOverrides),
      legacyHiddenChatIds: [...optimisticRemovedLegacy],
    })
  }

  /** The view with optimistic hides applied, so the header and the top-bar pill count agree at once. */
  const optimisticView = (watchdog: WatchdogView): WatchdogView => {
    const alerts = watchdog.alerts.filter((alert) => !optimisticHidden.has(alert.id))
    const critical = alerts.filter((alert) => alert.severity === 'critical').length
    const warning = alerts.filter((alert) => alert.severity === 'warning').length
    const info = alerts.filter((alert) => alert.severity === 'info').length
    const hiddenCount = watchdog.alerts.length - alerts.length
    return {
      ...watchdog,
      alerts,
      counts: { total: critical + warning, critical, warning, info },
      ...(hiddenCount > 0
        ? { permanentlyIgnoredCount: (watchdog.permanentlyIgnoredCount ?? 0) + hiddenCount }
        : {}),
    }
  }

  const render = (): void => {
    const renderedAt = Date.now()
    const watchdog = currentView()
    const snap = host.snapshot()
    const legacyAll = snap?.legacyWindows ?? []
    for (const chatId of [...optimisticRemovedLegacy]) {
      if (!legacyAll.some((item) => item.chatId === chatId)) optimisticRemovedLegacy.delete(chatId)
    }
    const legacyVisible = legacyAll.filter((item) => !optimisticRemovedLegacy.has(item.chatId))
    const legacySplit = legacyWindowRows(legacyVisible, [
      ...(snap?.legacyIgnoredChatIds ?? []),
      ...optimisticIgnoredLegacy,
    ])
    const legacyActive = legacySplit.active
    const legacyIgnored = legacySplit.ignored
    const legacyTotal = legacyActive.length + legacyIgnored.length
    const legacySection =
      legacyTotal > 0
        ? `<section class="tf-field-group tf-wd-group tf-legacy-group" data-role="legacy-group">
            <button class="tf-legacy-group__toggle" type="button" data-action="toggle-legacy" aria-expanded="${legacyExpanded ? 'true' : 'false'}" aria-controls="tf-legacy-group-body">
              <span class="tf-legacy-group__headtext">
                <span class="tf-label-md tf-wd-group__title">底层遗留窗口（已隔离 · 暂停重试）</span>
                <span class="tf-label-sm tf-muted">不计入巡检告警 · 未忽略 ${legacyActive.length} 条${
                  legacyIgnored.length > 0 ? ` · 已忽略 ${legacyIgnored.length} 条` : ''
                }</span>
              </span>
              <span class="tf-legacy-group__caret" aria-hidden="true">${icon(legacyExpanded ? 'chevron-down' : 'chevron-right', 14)}</span>
            </button>
            <div class="tf-wd-group__body" id="tf-legacy-group-body"${legacyExpanded ? '' : ' hidden'}>
              <p class="tf-legacy-group__hint">跳转后可在桌面右键该对话选择「删除对话」彻底清理</p>
              ${
                legacyActive.length > 0
                  ? legacyActive
                      .map((item) => legacyCardHtml(item, legacyBusyIds, legacyReasonOverrides))
                      .join('')
                  : `<p class="tf-legacy-group__empty">当前没有未忽略的底层遗留窗口</p>`
              }
            </div>
            ${
              legacyIgnored.length > 0
                ? `<footer class="tf-legacy-group__footer">
                    <button class="tf-wd-restore__action" type="button" data-action="restore-legacy-ignored"${legacyBusyIds.size > 0 ? ' disabled' : ''}>已忽略 ${legacyIgnored.length} 条 · 恢复查看</button>
                  </footer>`
                : ''
            }
          </section>`
        : ''
    const alerts = (watchdog?.alerts ?? []).filter((alert) => !optimisticHidden.has(alert.id))
    const critical = alerts.filter((alert) => alert.severity === 'critical').length
    const warning = alerts.filter((alert) => alert.severity === 'warning').length
    const info = alerts.filter((alert) => alert.severity === 'info').length
    const permanentlyIgnored = watchdog?.permanentlyIgnoredCount ?? 0
    const delegateTo = orchestratorNameOf(host.snapshot())
    // Critical groups lead and a group holding only low-noise hints trails every strong finding; the
    // cards inside a group keep the same critical > warning > info order.
    const groups = GROUPS.map((group, index) => {
      const rows = alerts
        .filter((alert) => alert.kind === group.kind)
        .slice()
        .sort((a, b) => severityRank(a) - severityRank(b))
      return { group, rows, index }
    })
      .filter((entry) => entry.rows.length > 0)
      .sort((a, b) => severityRank(a.rows[0]!) - severityRank(b.rows[0]!) || a.index - b.index)
      .map(({ group, rows }) => `<section class="tf-field-group tf-wd-group">
        <header class="tf-wd-group__head">
          <span class="tf-label-md tf-wd-group__title">${escapeHtml(group.title)}</span>
          <span class="tf-label-sm tf-muted">${rows.length}</span>
        </header>
        <div class="tf-wd-group__body">${rows.map((alert) => cardHtml(alert, delegateTo, busy(), renderedAt)).join('')}</div>
      </section>`)
      .join('')
    const scanned = watchdog?.lastScanAt ? relativeTime(watchdog.lastScanAt, renderedAt) : '尚未巡检'
    // Compact count segments keep the subtitle on one line at 340px; the full readable sentence
    // lives in `title` so nothing is lost when a count grows long or a tier is empty.
    const subParts = [`最近扫描 ${scanned}`]
    if (critical > 0) subParts.push(`红线 ${critical}`)
    if (warning > 0) subParts.push(`待处置 ${warning}`)
    if (info > 0) subParts.push(`低噪 ${info}`)
    if (subParts.length === 1) subParts.push('暂无异常')
    const subText = subParts.join(' · ')
    const subTitle = `最近扫描：${scanned} · ${critical} 项红线 · ${warning} 项待处置 · ${info} 条低噪提示`
    root.innerHTML = `
      <div class="tf-drawer-backdrop" data-role="watchdog-backdrop">
        <section class="tf-drawer" role="dialog" aria-modal="true" aria-labelledby="tf-watchdog-title" tabindex="-1">
          <header class="tf-drawer__head">
            <div class="tf-wd-drawer__headtext">
              <h2 class="tf-headline-sm tf-drawer__title" id="tf-watchdog-title">健康巡检</h2>
              <p class="tf-label-sm tf-muted tf-drawer__sub" title="${escapeHtml(subTitle)}">${escapeHtml(subText)}</p>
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
                ? `<div class="tf-wd-notice" role="status" data-role="watchdog-notice"><span>${escapeHtml(notice)}</span>${
                    noticeChatId
                      ? `<button class="tf-wd-notice__action" type="button" data-action="jump-new-chat">立即前往对话</button>`
                      : ''
                  }</div>`
                : `<p class="tf-wd-notice tf-hidden" role="status" data-role="watchdog-notice"></p>`
            }
            <div class="tf-wd-toolbar">
              <button class="tf-secondary-btn tf-wd-toolbar__btn" type="button" data-action="rescan"${
                busy() ? ' disabled' : ''
              }>${icon('refresh', 14, busy() ? 'tf-spin' : '')}<span>${busy() ? '巡检中…' : '立即重扫'}</span></button>
              <span class="tf-label-sm tf-muted">自治处置成功会静默闭环，不打扰你</span>
            </div>
            ${
              alerts.length === 0 && legacyTotal === 0
                ? `<div class="tf-wd-empty">
                    <span class="tf-success">${icon('check-circle', 18)}</span>
                    <p class="tf-title-sm tf-wd-empty__title">当前没有需要处理的巡检异常</p>
                    <p class="tf-label-sm tf-muted">自动化静默处置成功的项目会立即隐藏，不再打扰你。</p>
                  </div>`
                : groups
            }
            ${legacySection}
          </div>
          ${
            permanentlyIgnored > 0
              ? `<footer class="tf-wd-restore">
                  <span>已设不再提醒 ${permanentlyIgnored} 条 · </span>
                  <button class="tf-wd-restore__action" type="button" data-action="restore-all-ignored"${
                    busy() ? ' disabled' : ''
                  }>全部恢复</button>
                </footer>`
              : ''
          }
        </section>
      </div>
    `
    root.classList.remove('tf-hidden')
    lastRenderedSignature = signatureNow(renderedAt)
  }

  const close = (): void => {
    open = false
    // `inFlight` deliberately survives the close: the request is still out there.
    notice = null
    noticeChatId = null
    error = null
    lastRenderedSignature = null
    optimisticHidden.clear()
    legacyExpanded = false
    optimisticIgnoredLegacy.clear()
    optimisticRemovedLegacy.clear()
    legacyBusyIds.clear()
    legacyReasonOverrides.clear()
    root.classList.add('tf-hidden')
    root.innerHTML = ''
    host.onLockChange?.()
    lastFocused?.focus()
    lastFocused = null
  }

  const applyAnswer = (answer: {
    ok: boolean
    message: string
    newChatId?: string | null
    watchdog: WatchdogView
  }): void => {
    view = answer.watchdog
    host.onWatchdog(answer.watchdog)
    if (answer.ok) {
      notice = answer.message
      noticeChatId = null
      error = null
    } else {
      error = answer.message
      notice = null
      noticeChatId = null
    }
  }

  const run = async (
    role: 'rescan' | 'act' | 'ignore' | 'delegate',
    alertId: string,
  ): Promise<void> => {
    if (busy()) return
    inFlight += 1
    notice = null
    noticeChatId = null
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
      } else if (role === 'delegate') {
        const delegated = currentView()?.alerts.find((alert) => alert.id === alertId)
        const answer = await orca.plugin.request(
          'taskflow.delegateWatchdogToOrchestrator',
          { alertId },
          { timeoutMs: 60_000 },
        )
        applyAnswer(answer)
        // The finding is hidden the moment it is handed over: say who got it and offer the jump into
        // the chat the delegation opened, so the person can watch it being handled. An idempotent
        // answer (already delegated) keeps the runtime's own wording but still offers the jump.
        if (answer.ok) {
          noticeChatId = answer.newChatId ?? null
          if (delegated) {
            const name = orchestratorNameOf(host.snapshot())
            notice = `已交给 ${name || '编排 Bot'} 处理：${delegated.title}`
          }
        }
      } else {
        applyAnswer(
          await orca.plugin.request('taskflow.ignoreWatchdogAlert', { alertId }, { timeoutMs: 60_000 }),
        )
      }
    } catch (failure) {
      error = `巡检操作失败：${failure instanceof Error ? failure.message : String(failure)}`
    } finally {
      inFlight -= 1
      // The person may have closed the drawer while the request was in flight: re-rendering then
      // would relock the background and put the overlay back over the surface they returned to.
      if (open) render()
    }
  }

  /**「不再提醒」: hide the card at once, then confirm with the runtime and offer a 5s undo toast. */
  const ignorePermanent = async (alertId: string): Promise<void> => {
    if (busy()) return
    const before = currentView()
    if (!before || !before.alerts.some((alert) => alert.id === alertId)) return
    optimisticHidden.add(alertId)
    notice = null
    noticeChatId = null
    error = null
    const optimistic = optimisticView(before)
    view = optimistic
    host.onWatchdog(optimistic)
    inFlight += 1
    render()
    try {
      const answer = await orca.plugin.request(
        'taskflow.ignoreWatchdogAlert',
        { alertId, permanent: true },
        { timeoutMs: 60_000 },
      )
      optimisticHidden.delete(alertId)
      view = answer.watchdog
      host.onWatchdog(answer.watchdog)
      if (answer.ok) {
        host.onToast?.(
          '已设为不再提醒（状态变化时自动恢复）',
          {
            label: '撤销',
            onClick: () => {
              void undoPermanentIgnore(alertId)
            },
          },
          5000,
        )
      } else {
        error = answer.message || '设为不再提醒失败'
      }
    } catch (failure) {
      optimisticHidden.delete(alertId)
      view = before
      host.onWatchdog(before)
      error = `巡检操作失败：${failure instanceof Error ? failure.message : String(failure)}`
    } finally {
      inFlight -= 1
      if (open) render()
    }
  }

  /** The toast's「撤销」: restore the one alert that was just set to「不再提醒」. */
  const undoPermanentIgnore = async (alertId: string): Promise<void> => {
    if (busy()) return
    inFlight += 1
    error = null
    // The toast can be clicked after the drawer was closed: only re-render when it is still open,
    // otherwise the stale overlay would be put back over the surface the person returned to.
    if (open) render()
    try {
      const answer = await orca.plugin.request(
        'taskflow.restoreWatchdogIgnored',
        { alertId },
        { timeoutMs: 60_000 },
      )
      optimisticHidden.delete(alertId)
      view = answer.watchdog
      host.onWatchdog(answer.watchdog)
      if (answer.ok) {
        notice = null
        noticeChatId = null
        host.onToast?.('已撤销不再提醒', undefined, 2500)
      } else {
        error = answer.message || '撤销不再提醒失败'
      }
    } catch (failure) {
      error = `巡检操作失败：${failure instanceof Error ? failure.message : String(failure)}`
    } finally {
      inFlight -= 1
      if (open) render()
    }
  }

  /** The drawer footer's「全部恢复」: bring back every permanently ignored alert at once. */
  const restoreAllIgnored = async (): Promise<void> => {
    if (busy()) return
    inFlight += 1
    notice = null
    noticeChatId = null
    error = null
    render()
    try {
      const answer = await orca.plugin.request(
        'taskflow.restoreWatchdogIgnored',
        {},
        { timeoutMs: 60_000 },
      )
      optimisticHidden.clear()
      view = answer.watchdog
      host.onWatchdog(answer.watchdog)
      if (answer.ok) {
        host.onToast?.(`已恢复 ${answer.restoredCount} 条不再提醒的巡检项`, undefined, 3000)
      } else {
        error = answer.message || '恢复不再提醒失败'
      }
    } catch (failure) {
      error = `巡检操作失败：${failure instanceof Error ? failure.message : String(failure)}`
    } finally {
      inFlight -= 1
      if (open) render()
    }
  }

  /** Manually retry one quarantined legacy window: success removes it, failure updates the reason. */
  const retryLegacy = async (chatId: string): Promise<void> => {
    if (!chatId || legacyBusyIds.has(chatId)) return
    legacyBusyIds.add(chatId)
    notice = null
    noticeChatId = null
    error = null
    render()
    try {
      const answer = (await orca.plugin.request(LEGACY_CHAT_RPC_METHODS.retry, {
        chatId,
      })) as LegacyChatActionResult | null
      if (answer?.ok) {
        optimisticRemovedLegacy.add(chatId)
        optimisticIgnoredLegacy.delete(chatId)
        legacyReasonOverrides.delete(chatId)
        const message = sanitizeCleanupReasonText(answer.message, chatId) || '已关闭该底层遗留窗口并移出清单'
        notice = message
        host.onToast?.(message, undefined, 3000)
      } else {
        const reason =
          sanitizeCleanupReasonText(answer?.reasonText, chatId) ||
          sanitizeCleanupReasonText(answer?.message, chatId) ||
          '重测关闭仍被拒绝，已保持暂停自动重试'
        legacyReasonOverrides.set(chatId, reason)
        const toast = `重测关闭失败：${reason}`
        notice = toast
        host.onToast?.(toast, undefined, 3600)
      }
    } catch (failure) {
      const reason =
        sanitizeCleanupReasonText(failure instanceof Error ? failure.message : String(failure), chatId) ||
        '请稍后重试'
      legacyReasonOverrides.set(chatId, reason)
      const toast = `重测关闭失败：${reason}`
      error = toast
      host.onToast?.(toast, undefined, 3600)
    } finally {
      legacyBusyIds.delete(chatId)
      if (open) render()
    }
  }

  /** Ignore one legacy window: hide optimistically, then persist through the frozen RPC. */
  const ignoreLegacy = async (chatId: string): Promise<void> => {
    if (!chatId || legacyBusyIds.has(chatId)) return
    const wasOptimistic = optimisticIgnoredLegacy.has(chatId)
    optimisticIgnoredLegacy.add(chatId)
    legacyBusyIds.add(chatId)
    notice = null
    noticeChatId = null
    error = null
    render()
    try {
      const answer = (await orca.plugin.request(LEGACY_CHAT_RPC_METHODS.ignore, {
        chatId,
      })) as LegacyChatActionResult | null
      if (answer?.ok) {
        const message = sanitizeCleanupReasonText(answer.message, chatId) || '已忽略该底层遗留窗口'
        notice = message
        host.onToast?.(message, undefined, 2500)
      } else {
        if (!wasOptimistic) optimisticIgnoredLegacy.delete(chatId)
        error = sanitizeCleanupReasonText(answer?.message, chatId) || '忽略失败，请稍后重试'
        host.onToast?.(error, undefined, 3000)
      }
    } catch (failure) {
      if (!wasOptimistic) optimisticIgnoredLegacy.delete(chatId)
      error =
        sanitizeCleanupReasonText(failure instanceof Error ? failure.message : String(failure), chatId) ||
        '忽略失败，请稍后重试'
      host.onToast?.(error, undefined, 3000)
    } finally {
      legacyBusyIds.delete(chatId)
      if (open) render()
    }
  }

  /** Restore every ignored legacy window one by one through the frozen `restoreLegacyChat` RPC. */
  const restoreIgnoredLegacy = async (): Promise<void> => {
    if (legacyBusyIds.size > 0) return
    const snap = host.snapshot()
    const combinedIgnored = [...(snap?.legacyIgnoredChatIds ?? []), ...optimisticIgnoredLegacy]
    const split = legacyWindowRows(snap?.legacyWindows ?? [], combinedIgnored)
    const ids = [...new Set([...split.ignored.map((item) => item.chatId), ...optimisticIgnoredLegacy])]
    if (ids.length === 0) return
    for (const id of ids) legacyBusyIds.add(id)
    notice = null
    noticeChatId = null
    error = null
    render()
    let restored = 0
    let lastError = ''
    try {
      for (const chatId of ids) {
        const answer = (await orca.plugin.request(LEGACY_CHAT_RPC_METHODS.restore, {
          chatId,
        })) as LegacyChatActionResult | null
        if (answer?.ok) {
          optimisticIgnoredLegacy.delete(chatId)
          restored += 1
        } else {
          lastError = sanitizeCleanupReasonText(answer?.message, chatId) || '恢复显示失败'
        }
      }
      if (restored > 0) {
        const message = `已恢复 ${restored} 条底层遗留窗口`
        notice = message
        host.onToast?.(message, undefined, 3000)
      }
      if (lastError) {
        error = lastError
        host.onToast?.(lastError, undefined, 3000)
      }
    } catch (failure) {
      error =
        sanitizeCleanupReasonText(failure instanceof Error ? failure.message : String(failure)) ||
        '恢复显示失败，请稍后重试'
      host.onToast?.(error, undefined, 3000)
    } finally {
      for (const id of ids) legacyBusyIds.delete(id)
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
    const chatId = target.dataset.chatId ?? ''
    if (action === 'toggle-legacy') {
      legacyExpanded = !legacyExpanded
      render()
      return
    }
    if (action === 'legacy-retry') {
      void retryLegacy(chatId)
      return
    }
    if (action === 'legacy-jump') {
      const botId = target.dataset.botId ?? ''
      host.onJump({ chatId, ...(botId ? { botId } : {}) })
      return
    }
    if (action === 'legacy-ignore') {
      void ignoreLegacy(chatId)
      return
    }
    if (action === 'restore-legacy-ignored') {
      void restoreIgnoredLegacy()
      return
    }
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
    if (action === 'jump-new-chat') {
      const chatId = noticeChatId
      if (!chatId) return
      // Closing first keeps the overlay off the surface the person is being sent to.
      close()
      host.onJump({ chatId })
      return
    }
    if (action === 'ignore-permanent') {
      void ignorePermanent(alertId)
      return
    }
    if (action === 'restore-all-ignored') {
      void restoreAllIgnored()
      return
    }
    if (action === 'act' || action === 'ignore' || action === 'delegate') {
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
    open(trigger?: HTMLElement, options?: { expandLegacy?: boolean }) {
      const expandLegacy = options?.expandLegacy === true
      if (open) {
        if (expandLegacy && !legacyExpanded) {
          legacyExpanded = true
          render()
        }
        return
      }
      open = true
      notice = null
      noticeChatId = null
      error = null
      legacyExpanded = expandLegacy
      view = host.snapshot()?.watchdog ?? null
      lastFocused = trigger ?? (document.activeElement as HTMLElement | null)
      host.onLockChange?.()
      render()
      root.querySelector<HTMLElement>('.tf-drawer')?.focus()
    },
    close,
    isOpen: () => open,
    refresh() {
      if (!open) return
      view = host.snapshot()?.watchdog ?? view
      if (signatureNow(Date.now()) === lastRenderedSignature) return
      render()
    },
  }
}
