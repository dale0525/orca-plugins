// GitHub Issues drawer (view E): a right full-height drawer over the board. Issue fetching is strictly
// on-demand (`taskflow.listIssues` on open / refresh / filter change), never part of the 15s poll.
// Repo switching, keyword search and tag pills filter locally; dispatching reuses the orchestrator
// handoff chain and turns the row into「处理中 · 前往对话」.
import type { GhError, GhIssueRow, ListIssuesResult, Snapshot } from '../protocol.ts'
import { escapeHtml } from './format.ts'
import { icon } from './icons.ts'

export type IssuesDrawerHost = {
  snapshot(): Snapshot | null
  onLockChange?(): void
  onJump(input: { chatId: string }): void
  onOpenSettings?(): void
  onToast(message: string, action?: { label: string; onClick: () => void }, ms?: number): void
}

export type IssuesDrawer = {
  open(): void
  close(): void
  isOpen(): boolean
  /** Re-render only the bot/orchestrator-dependent parts after a snapshot (never refetches issues). */
  refresh(): void
}

type IssuesState = {
  open: boolean
  loading: boolean
  loaded: boolean
  repos: string[]
  discovered: string[]
  issues: GhIssueRow[]
  error: GhError | null
  errors: { repo: string; error: GhError }[]
  selectedRepo: string
  query: string
  selectedLabel: string
  fromCache: boolean
  fetchedAt: number
  busyIssueKey: string | null
  targetBotByIssue: Record<string, string>
  notice: string | null
  lastContextSignature: string
  lastFocused: HTMLElement | null
  /** Monotonic request id so a slow response from an earlier filter never overwrites a newer one. */
  loadSeq: number
}

const FOCUSABLE = 'button:not(:disabled), select, input, [tabindex]:not([tabindex="-1"])'

/** The labels shown as filter pills, in stable first-seen order (top 8). */
export function collectIssueLabels(rows: readonly GhIssueRow[]): string[] {
  const seen = new Set<string>()
  const labels: string[] = []
  for (const row of rows) {
    for (const label of row.labels) {
      const value = label.trim()
      if (!value || seen.has(value)) continue
      seen.add(value)
      labels.push(value)
      if (labels.length >= 8) return labels
    }
  }
  return labels
}

/** The drawer's local filter: repo (server-side), tag pill and keyword search. */
export function filterIssueRows(
  rows: readonly GhIssueRow[],
  filter: { repo: string; query: string; label: string },
): GhIssueRow[] {
  const needle = filter.query.trim().toLowerCase()
  const label = filter.label.trim()
  return rows.filter((row) => {
    if (filter.repo && filter.repo !== 'all' && row.repo.toLowerCase() !== filter.repo.toLowerCase()) {
      return false
    }
    if (label && !row.labels.some((entry) => entry === label)) return false
    if (needle.length > 0) {
      const haystack = `${row.repo}#${row.number} ${row.title} ${row.author} ${row.labels.join(' ')}`.toLowerCase()
      if (!haystack.includes(needle)) return false
    }
    return true
  })
}

/** `刚刚` / `18 分钟前` / `2 小时前` / `昨天` / `3 天前` for an ISO timestamp. */
export function formatIssueTime(updatedAt: string, nowMs: number): string {
  const stamp = Date.parse(updatedAt)
  if (!Number.isFinite(stamp) || stamp <= 0) return '—'
  const diff = Math.max(0, nowMs - stamp)
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  if (hours < 48) return '昨天'
  return `${Math.floor(hours / 24)} 天前`
}

export function issueLabelTone(label: string): 'accent' | 'danger' | 'neutral' {
  const value = label.trim().toLowerCase()
  if (value === 'bug' || value === 'critical' || value === 'security') return 'danger'
  if (value === 'ready-for-agent' || value === 'ready' || value.startsWith('priority')) return 'accent'
  return 'neutral'
}

function contextSignature(snapshot: Snapshot | null): string {
  const bots = snapshot?.bots ?? []
  return `${snapshot?.settings.orchestratorBot ?? ''}\u0000${bots.map((bot) => `${bot.id}:${bot.name}`).join(',')}`
}

export function mountIssuesDrawer(root: HTMLElement, host: IssuesDrawerHost): IssuesDrawer {
  const state: IssuesState = {
    open: false,
    loading: false,
    loaded: false,
    repos: [],
    discovered: [],
    issues: [],
    error: null,
    errors: [],
    selectedRepo: 'all',
    query: '',
    selectedLabel: '',
    fromCache: false,
    fetchedAt: 0,
    busyIssueKey: null,
    targetBotByIssue: {},
    notice: null,
    lastContextSignature: '',
    lastFocused: null,
    loadSeq: 0,
  }

  const orchestratorName = (): string => (host.snapshot()?.settings.orchestratorBot ?? '').trim()

  const botSelectHtml = (issueKey: string): string => {
    const selected = state.targetBotByIssue[issueKey] ?? ''
    const orchestrator = orchestratorName()
    const bots = (host.snapshot()?.bots ?? []).filter(
      (bot) => bot.name !== orchestrator && bot.id !== orchestrator,
    )
    const options = bots
      .map(
        (bot) =>
          `<option value="${escapeHtml(bot.name)}"${bot.name === selected ? ' selected' : ''}>${escapeHtml(bot.name)}</option>`,
      )
      .join('')
    return `<option value=""${selected === '' ? ' selected' : ''}>指定首轮 Bot（自动路由）</option>${options}`
  }

  const visibleRows = (): GhIssueRow[] =>
    filterIssueRows(state.issues, {
      repo: state.selectedRepo,
      query: state.query,
      label: state.selectedLabel,
    })

  const renderRepoSelect = (): void => {
    const select = root.querySelector<HTMLSelectElement>('[data-role="issues-repo"]')
    if (!select) return
    const options = [
      `<option value="all"${state.selectedRepo === 'all' ? ' selected' : ''}>全部仓库</option>`,
      ...state.repos.map(
        (repo) =>
          `<option value="${escapeHtml(repo)}"${state.selectedRepo.toLowerCase() === repo.toLowerCase() ? ' selected' : ''}>${escapeHtml(repo)}</option>`,
      ),
    ].join('')
    select.innerHTML = options
    select.value =
      state.selectedRepo === 'all'
        ? 'all'
        : (state.repos.find((repo) => repo.toLowerCase() === state.selectedRepo.toLowerCase()) ?? 'all')
  }

  const renderTagBar = (): void => {
    const bar = root.querySelector<HTMLElement>('[data-role="issues-tags"]')
    if (!bar) return
    const labels = collectIssueLabels(state.issues)
    if (state.selectedLabel && !labels.includes(state.selectedLabel)) state.selectedLabel = ''
    const pill = (value: string, text: string): string => {
      const active = value === state.selectedLabel
      return `<button class="tf-issue-tag${active ? ' is-active' : ''}" type="button" data-role="issues-tag" data-label="${escapeHtml(value)}" aria-pressed="${active ? 'true' : 'false'}">${escapeHtml(text)}</button>`
    }
    bar.innerHTML = [pill('', '全部'), ...labels.map((label) => pill(label, label))].join('')
  }

  const renderCount = (): void => {
    const badge = root.querySelector<HTMLElement>('[data-role="issues-count"]')
    if (!badge) return
    badge.textContent = String(visibleRows().length)
  }

  const renderBanner = (): void => {
    const slot = root.querySelector<HTMLElement>('[data-role="issues-banner"]')
    if (!slot) return
    const error = state.error
    if (!error) {
      if (state.notice) {
        slot.innerHTML = `<div class="tf-issues-banner tf-issues-banner--info" role="status"><div class="tf-issues-banner__text"><span>${escapeHtml(state.notice)}</span></div></div>`
      } else {
        slot.innerHTML = ''
      }
      return
    }
    // When every repo failed there are no rows: the empty state below already shows the message
    // and its retry button, so the banner must not repeat the same error a second time.
    if (state.issues.length === 0 && state.repos.length > 0) {
      slot.innerHTML = ''
      return
    }
    const retry = error.retryable
      ? `<button class="tf-issues-banner__retry" type="button" data-role="issues-retry">重试</button>`
      : ''
    slot.innerHTML = `<div class="tf-issues-banner tf-issues-banner--error" role="alert">
      <div class="tf-issues-banner__text">${icon('warning', 15)}<span>${escapeHtml(error.message)}</span></div>
      ${retry}
    </div>`
  }

  const renderList = (): void => {
    const list = root.querySelector<HTMLElement>('[data-role="issues-list"]')
    if (!list) return
    renderCount()
    renderBanner()
    const orchestrator = orchestratorName()
    if (state.loading && !state.loaded) {
      list.innerHTML = `<div class="tf-issues-state" role="status">${icon('refresh', 16, 'tf-spin')}<span>正在拉取开放 Issue…</span></div>`
      return
    }
    if (state.repos.length === 0) {
      const discovered = state.discovered.length > 0
      list.innerHTML = `<div class="tf-issues-state">
        <span class="tf-issues-state__title">${discovered ? '已排除全部 GitHub 仓库' : '未发现已注册的 GitHub 仓库'}</span>
        <span class="tf-issues-state__hint">${discovered ? '请在设置中勾选至少一个仓库，或手动追加 owner/repo。' : '在设置里手动追加 owner/repo，或先在 Orca 中注册 GitHub 仓库。'}</span>
        <button class="tf-secondary-btn" type="button" data-role="issues-open-settings">前往设置添加仓库</button>
      </div>`
      return
    }
    const rows = visibleRows()
    if (rows.length === 0) {
      if (state.error) {
        list.innerHTML = `<div class="tf-issues-state">
          <span class="tf-issues-state__title">无法拉取 Issue</span>
          <span class="tf-issues-state__hint">${escapeHtml(state.error.message)}</span>
          <button class="tf-secondary-btn" type="button" data-role="issues-retry">重试</button>
        </div>`
        return
      }
      const filtered = state.query.trim().length > 0 || state.selectedLabel.length > 0
      list.innerHTML = `<div class="tf-issues-state">
        <span class="tf-issues-state__title">${filtered ? '没有符合条件的开放 Issue' : '当前没有开放 Issue'}</span>
        <span class="tf-issues-state__hint">${filtered ? '试试清空搜索词或切回「全部」标签。' : '可点击右上角刷新重新拉取。'}</span>
        ${filtered ? '' : '<button class="tf-secondary-btn" type="button" data-role="issues-refresh">刷新</button>'}
      </div>`
      return
    }
    list.innerHTML = rows
      .map((row) => {
        const busy = state.busyIssueKey === row.issueKey
        const labels = row.labels
          .map(
            (label) =>
              `<span class="tf-issue-label tf-issue-label--${issueLabelTone(label)}">${escapeHtml(label)}</span>`,
          )
          .join('')
        const external =
          row.authorRelation === 'external'
            ? '<span class="tf-issue-external">外部提出</span>'
            : ''
        const meta = `@${row.author || 'unknown'} · ${formatIssueTime(row.updatedAt, Date.now())}`
        const linked = row.linked
        const footer = linked
          ? `<button class="tf-issue-linked" type="button" data-role="open-issue-chat" data-chat-id="${escapeHtml(linked.chatId)}" title="前往处理中的编排会话">
              <span class="tf-dot tf-dot--7 tf-dot--working"></span><span>处理中 · 前往对话</span>
            </button>`
          : `<div class="tf-issue-actions">
              <div class="tf-select-wrap tf-issue-bot-wrap">
                <select class="tf-select tf-issue-bot" data-issue-bot="${escapeHtml(row.issueKey)}" aria-label="指定首轮 Bot">
                  ${botSelectHtml(row.issueKey)}
                </select>
                <span class="tf-select-wrap__chevron">${icon('chevron-down', 13)}</span>
              </div>
              <button class="tf-primary-btn tf-issue-dispatch" type="button" data-role="dispatch-issue" data-repo="${escapeHtml(row.repo)}" data-number="${row.number}" data-issue-key="${escapeHtml(row.issueKey)}"${orchestrator ? '' : ' disabled'} title="${orchestrator ? '创建编排会话并派单' : '请先在设置中配置编排 Bot'}"${busy ? ' disabled' : ''}>${busy ? '派单中…' : `交给 ${escapeHtml(orchestrator || '编排 Bot')} 处理`}</button>
            </div>`
        return `<article class="tf-issue-card" data-issue-key="${escapeHtml(row.issueKey)}">
          <div class="tf-issue-card__top">
            <div class="tf-issue-card__ident">
              <span class="tf-issue-number">#${row.number}</span>
              <span class="tf-issue-repo">${escapeHtml(row.repo)}</span>
              ${external}
            </div>
          </div>
          <h3 class="tf-issue-card__title">${escapeHtml(row.title)}</h3>
          ${labels ? `<div class="tf-issue-card__labels">${labels}</div>` : ''}
          <div class="tf-issue-card__foot">
            <span class="tf-issue-meta">${escapeHtml(meta)}</span>
            ${footer}
          </div>
        </article>`
      })
      .join('')
    if (!orchestrator) {
      list.insertAdjacentHTML(
        'afterbegin',
        '<div class="tf-issues-banner tf-issues-banner--warning" role="status"><div class="tf-issues-banner__text"><span>尚未配置编排 Bot，派单按钮已禁用；请先在设置中选择编排 Bot。</span></div></div>',
      )
    }
  }

  const renderShell = (): void => {
    root.innerHTML = `
      <div class="tf-drawer-backdrop" data-role="issues-backdrop">
        <section class="tf-drawer tf-issues-drawer" role="dialog" aria-modal="true" aria-labelledby="tf-issues-title" tabindex="-1">
          <header class="tf-drawer__head tf-issues-head">
            <div class="tf-issues-head__row">
              <div class="tf-issues-head__title">
                <h2 class="tf-headline-sm tf-drawer__title" id="tf-issues-title">GitHub Issues</h2>
                <span class="tf-issues-count" data-role="issues-count">0</span>
              </div>
              <div class="tf-issues-head__actions">
                <button class="tf-icon-btn" type="button" data-role="issues-refresh" title="刷新 Issues" aria-label="刷新 Issues">${icon('refresh', 16)}</button>
                <button class="tf-icon-btn" type="button" data-role="issues-close" title="关闭抽屉" aria-label="关闭抽屉">${icon('close', 16)}</button>
              </div>
            </div>
          </header>
          <div class="tf-issues-filters">
            <div class="tf-issues-filters__row">
              <div class="tf-select-wrap tf-issues-repo-wrap">
                <select class="tf-select tf-issues-repo" data-role="issues-repo" aria-label="按仓库筛选"></select>
                <span class="tf-select-wrap__chevron">${icon('chevron-down', 13)}</span>
              </div>
              <div class="tf-issues-search">
                <span class="tf-issues-search__icon">${icon('search', 15)}</span>
                <input class="tf-issues-search__input" data-role="issues-search" type="search" autocomplete="off" placeholder="搜索 Issue 标题或编号…" aria-label="搜索 Issue 标题或编号" value="${escapeHtml(state.query)}" />
              </div>
            </div>
            <div class="tf-issues-tags" data-role="issues-tags"></div>
          </div>
          <div class="tf-drawer__body tf-scroll tf-issues-body">
            <div data-role="issues-banner"></div>
            <div class="tf-issues-list" data-role="issues-list"></div>
          </div>
        </section>
      </div>
    `
    renderRepoSelect()
    renderTagBar()
    renderList()
  }

  const loadIssues = async (refresh = false): Promise<void> => {
    if (!state.open) return
    const seq = ++state.loadSeq
    state.loading = true
    state.notice = null
    renderList()
    try {
      const answer = await orca.plugin.request(
        'taskflow.listIssues',
        {
          ...(state.selectedRepo !== 'all' ? { repo: state.selectedRepo } : {}),
          ...(refresh ? { refresh: true } : {}),
        },
        { timeoutMs: 30_000 },
      ) as ListIssuesResult
      if (!state.open || seq !== state.loadSeq) return
      state.loading = false
      state.loaded = true
      state.repos = Array.isArray(answer.repos) ? answer.repos : []
      state.discovered = Array.isArray(answer.discovered) ? answer.discovered : []
      state.issues = Array.isArray(answer.issues) ? answer.issues : []
      state.error = answer.error ?? null
      state.errors = Array.isArray(answer.errors) ? answer.errors : []
      state.fromCache = answer.fromCache === true
      state.fetchedAt = answer.fetchedAt ?? Date.now()
      if (
        state.selectedRepo !== 'all' &&
        !state.repos.some((repo) => repo.toLowerCase() === state.selectedRepo.toLowerCase())
      ) {
        state.selectedRepo = 'all'
      }
      renderRepoSelect()
      renderTagBar()
      renderList()
    } catch (failure) {
      if (!state.open || seq !== state.loadSeq) return
      state.loading = false
      state.loaded = true
      state.error = {
        kind: 'unknown',
        message: `拉取 GitHub Issue 失败：${failure instanceof Error ? failure.message : String(failure)}`,
        retryable: true,
      }
      renderList()
    }
  }

  const dispatch = async (issueKey: string): Promise<void> => {
    if (state.busyIssueKey) return
    const row = state.issues.find((entry) => entry.issueKey === issueKey)
    if (!row) return
    const orchestrator = orchestratorName()
    if (!orchestrator) {
      host.onToast('请先在设置中配置编排 Bot', undefined, 3000)
      return
    }
    const targetBot = state.targetBotByIssue[issueKey] ?? ''
    state.busyIssueKey = issueKey
    state.notice = null
    renderList()
    try {
      const answer = await orca.plugin.request(
        'taskflow.dispatchIssue',
        {
          repo: row.repo,
          number: row.number,
          ...(targetBot ? { targetBot } : {}),
        },
        { timeoutMs: 60_000 },
      )
      state.busyIssueKey = null
      if (answer.ok) {
        const chatId = answer.newChatId ?? ''
        if (chatId) {
          const index = state.issues.findIndex((entry) => entry.issueKey === issueKey)
          if (index >= 0) {
            state.issues = state.issues.slice()
            state.issues[index] = {
              ...state.issues[index]!,
              linked: { chatId, bot: orchestrator },
            }
          }
        }
        renderList()
        host.onToast(
          answer.alreadyLinked ? '该 Issue 已有处理中的编排会话' : '已创建编排会话',
          chatId ? { label: '立即前往对话', onClick: () => host.onJump({ chatId }) } : undefined,
          8000,
        )
      } else {
        state.notice = answer.message
        renderList()
        host.onToast(answer.message, undefined, 5000)
      }
    } catch (failure) {
      state.busyIssueKey = null
      const message = `派单失败：${failure instanceof Error ? failure.message : String(failure)}`
      state.notice = message
      renderList()
      host.onToast(message, undefined, 5000)
    }
  }

  const close = (): void => {
    if (!state.open) return
    state.open = false
    state.loadSeq += 1
    root.classList.add('tf-hidden')
    root.innerHTML = ''
    host.onLockChange?.()
    state.lastFocused?.focus()
    state.lastFocused = null
  }

  root.addEventListener('click', (event) => {
    if (!state.open) return
    const target = event.target as HTMLElement | null
    const roleElement = target?.closest<HTMLElement>('[data-role]')
    const role = roleElement?.dataset.role
    if (role === 'issues-close') close()
    else if (role === 'issues-backdrop' && event.target === roleElement) close()
    else if (role === 'issues-refresh' || role === 'issues-retry') void loadIssues(true)
    else if (role === 'issues-open-settings') {
      close()
      host.onOpenSettings?.()
    } else if (role === 'issues-tag') {
      state.selectedLabel = roleElement?.dataset.label ?? ''
      renderTagBar()
      renderList()
    } else if (role === 'open-issue-chat') {
      const chatId = roleElement?.dataset.chatId
      if (chatId) host.onJump({ chatId })
    } else if (role === 'dispatch-issue') {
      const issueKey = roleElement?.dataset.issueKey
      if (issueKey) void dispatch(issueKey)
    }
  })

  root.addEventListener('change', (event) => {
    if (!state.open) return
    const target = event.target as HTMLElement | null
    if (!(target instanceof HTMLSelectElement)) return
    if (target.dataset.role === 'issues-repo') {
      state.selectedRepo = target.value || 'all'
      state.selectedLabel = ''
      void loadIssues(false)
      return
    }
    if (target.dataset.issueBot) {
      state.targetBotByIssue = { ...state.targetBotByIssue, [target.dataset.issueBot]: target.value }
    }
  })

  root.addEventListener('input', (event) => {
    if (!state.open) return
    const target = event.target as HTMLElement | null
    if (!(target instanceof HTMLInputElement)) return
    if (target.dataset.role === 'issues-search') {
      state.query = target.value
      renderList()
    }
  })

  document.addEventListener('keydown', (event) => {
    if (!state.open) return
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
    open() {
      if (state.open) return
      state.open = true
      state.loadSeq += 1
      state.loading = false
      state.loaded = false
      state.issues = []
      state.error = null
      state.errors = []
      state.selectedRepo = 'all'
      state.selectedLabel = ''
      state.query = ''
      state.notice = null
      state.busyIssueKey = null
      state.lastFocused = document.activeElement as HTMLElement | null
      state.lastContextSignature = contextSignature(host.snapshot())
      root.classList.remove('tf-hidden')
      host.onLockChange?.()
      renderShell()
      const panel = root.querySelector<HTMLElement>('.tf-drawer')
      panel?.focus()
      void loadIssues(false)
    },
    close,
    isOpen: () => state.open,
    refresh() {
      if (!state.open) return
      const signature = contextSignature(host.snapshot())
      if (signature === state.lastContextSignature) return
      state.lastContextSignature = signature
      renderList()
    },
  }
}
