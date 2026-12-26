// Pure view functions: state in, HTML out. Every interpolated value goes through `escapeHtml`, so a
// Bot name or a file path taken from the repository can never inject markup.
import type { AvatarDescriptor, BotListItem, BotSyncStatus, DuplicateCopySummary, DuplicateFileDiff, FileDiffItem, McpWarning, PendingOp, SoulDiffLine, SoulHunk, SyncDirection } from '../shared/types.ts'
import { renderRoutesCard } from './routes-view.ts'
import type { RouteSyncState } from '../core/worker-routes-sync.ts'
let routesState: RouteSyncState = { enabled: false, confirmed: false, status: 'disabled', conflicts: [], local: null, remote: null, lastSyncAt: null }
export function setRoutesViewState(state: RouteSyncState): void { routesState = state }
import type {
  BotFilter,
  CleanupItemState,
  DiffState,
  DiffTab,
  DirectionScope,
  DuplicateActionSummary,
  DuplicateState,
  FileCategory,
  FilePreview,
  HeaderRow,
  HeaderRowError,
  PanelState,
  PreviewEntry,
  ScopeState,
  Tone,
  UnsyncedDetailState,
} from './state.ts'
import {
  DIFF_TABS,
  FILE_CATEGORIES,
  BOT_FILTERS,
  hasFormErrors,
  listAvatarKey,
  selectActiveHeaderServer,
  selectDiffTabCounts,
  selectDuplicateActionSummary,
  selectDuplicateBusy,
  selectDuplicateCopy,
  selectDuplicateSubmitGate,
  selectFilterCounts,
  selectHeadersDirty,
  selectSelectionSummary,
  selectSubmitGate,
  selectVisibleBots,
  selectVisibleResult,
  validateHeaderRows,
} from './state.ts'

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const esc = escapeHtml

export function formatBytes(value: number | undefined | null): string {
  if (value === undefined || value === null) return '—'
  if (value < 1024) return `${value} B`
  const units = ['KiB', 'MiB', 'GiB']
  let size = value / 1024
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size >= 100 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`
}

export function formatDateTime(ts: number | null): string {
  if (!ts) return '从未'
  const date = new Date(ts)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function shortSha(sha: string | undefined): string {
  if (!sha) return '—'
  return sha.slice(0, 8)
}

function clampPercent(value: number | undefined): number | null {
  if (value === undefined || !Number.isFinite(value)) return null
  return Math.max(0, Math.min(100, Math.round(value)))
}

const STATUS_LABELS: Record<BotSyncStatus, { text: string; tone: Tone }> = {
  synced: { text: '已同步', tone: 'success' },
  modified: { text: '有差异', tone: 'warning' },
  'local-only': { text: '仅本机', tone: 'info' },
  'remote-only': { text: '仅远端', tone: 'info' },
  'pending-create': { text: '待创建', tone: 'warning' },
  'pending-update': { text: '待更新', tone: 'warning' },
  'pending-delete': { text: '待删除', tone: 'warning' },
  conflict: { text: '冲突', tone: 'danger' },
  duplicate: { text: '重名冲突', tone: 'danger' },
}

const DIRECTION_LABELS: Record<SyncDirection, string> = {
  'remote-to-local': '远端→本机',
  'local-to-remote': '本机→远端',
  skip: '跳过',
}

const CHANGE_LABELS: Record<FileDiffItem['change'], string> = {
  'added-remote': '远端新增',
  'added-local': '本机新增',
  modified: '双端修改',
  'deleted-remote': '远端删除',
  'deleted-local': '本机删除',
}

/** A direction is a colour too: a local-only file is not the same event as a remote-only one. */
const CHANGE_TONES: Record<FileDiffItem['change'], BadgeTone> = {
  'added-remote': 'success',
  'added-local': 'info',
  modified: 'warning',
  'deleted-remote': 'muted',
  'deleted-local': 'muted',
}

const PENDING_KIND_LABELS: Record<PendingOp['kind'], string> = {
  'create-bot': '创建',
  'update-bot': '更新',
  'delete-bot': '删除',
}

const PHASE_LABELS: Record<string, string> = {
  cloning: '正在克隆仓库',
  fetching: '正在拉取远端',
  scanning: '正在扫描本机',
  committing: '正在提交',
  pushing: '正在推送远端',
}

const FILTER_LABELS: Record<BotFilter, string> = {
  all: '全部',
  diff: '有差异',
  'remote-only': '仅远端',
  'local-only': '仅本机',
  pending: '待应用',
}

const TAB_LABELS: Record<DiffTab, string> = {
  soul: 'SOUL.md',
  files: '文件',
  meta: '元数据与头像',
  mcp: 'MCP 工具',
}

const CATEGORY_LABELS: Record<FileCategory, string> = {
  all: '全部',
  skill: 'skills/',
  corpus: 'corpus/',
  other: '其他',
}

type BadgeTone = Tone | 'muted'

function badge(tone: BadgeTone, text: string): string {
  return `<span class="bs-badge bs-badge-${tone}">${esc(text)}</span>`
}

function callout(tone: Tone, title: string, body: string, id?: string): string {
  const idAttr = id ? ` id="${esc(id)}"` : ''
  return `<div class="bs-callout bs-callout-${tone}"${idAttr}><p class="bs-callout-title">${esc(title)}</p><div class="bs-callout-body">${body}</div></div>`
}

function renderSegment(action: string, scope: DirectionScope | 'meta' | 'avatar', id: string, current: SyncDirection): string {
  const options: SyncDirection[] = ['remote-to-local', 'local-to-remote', 'skip']
  const buttons = options
    .map((direction) => {
      const on = direction === current
      return `<button type="button" class="bs-seg-btn${on ? ' bs-seg-btn-on' : ''}" data-action="${action}" data-scope="${scope}" data-id="${esc(id)}" data-direction="${direction}" aria-pressed="${on ? 'true' : 'false'}">${esc(DIRECTION_LABELS[direction])}</button>`
    })
    .join('')
  return `<div class="bs-seg" role="group" aria-label="同步方向">${buttons}</div>`
}

function safeColor(value: string | null): string | null {
  return value && /^#[0-9a-f]{3,8}$/i.test(value) ? value : null
}

function hexToRgb(hex: string): [number, number, number] | null {
  const raw = hex.replace('#', '')
  const full = raw.length === 3 ? raw.split('').map((channel) => channel + channel).join('') : raw.slice(0, 6)
  if (!/^[0-9a-f]{6}$/i.test(full)) return null
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)]
}

function relativeLuminance(rgb: [number, number, number]): number {
  const channel = (value: number): number => {
    const srgb = value / 255
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
}

/** The Mascot colour is Bot data, not a theme token, so its label needs its own ink: a pale
 *  palette keeps dark text and a deep one keeps light text, in both themes. */
function avatarInk(color: string | null): string | null {
  const rgb = color ? hexToRgb(color) : null
  if (!rgb) return null
  return relativeLuminance(rgb) > 0.45 ? '#18181b' : '#fafafa'
}

function mascotLabel(avatar: AvatarDescriptor): string {
  if (avatar.kind === 'mascot') {
    const raw = avatar.value ?? ''
    const id = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : raw
    return id || 'M'
  }
  if (avatar.kind === 'emoji') return avatar.value ?? '🙂'
  return '?'
}

function renderAvatarBadge(avatar: AvatarDescriptor, size: 'sm' | 'lg', url?: string | null): string {
  // An avatar is always an `<img>` fed by an object URL: neither a Bot's uploaded PNG nor Orca's SVG
  // is ever pasted into the markup.
  if (url) {
    return `<img class="bs-avatar bs-avatar-${size} bs-avatar-photo" src="${esc(url)}" alt="">`
  }
  const color = safeColor(avatar.color)
  const ink = avatarInk(color)
  const style = color ? ` style="--bs-avatar-color:${color}${ink ? `;--bs-avatar-ink:${ink}` : ''}"` : ''
  if (avatar.kind === 'mascot' || avatar.kind === 'emoji') {
    return `<span class="bs-avatar bs-avatar-${size} bs-avatar-mascot"${style} aria-hidden="true">${esc(mascotLabel(avatar))}</span>`
  }
  if (avatar.kind === 'upload') {
    return `<span class="bs-avatar bs-avatar-${size} bs-avatar-upload"${style} aria-hidden="true">PNG</span>`
  }
  return `<span class="bs-avatar bs-avatar-${size} bs-avatar-none" aria-hidden="true">—</span>`
}

function avatarUrlForBot(state: PanelState, bot: BotListItem): string | null {
  const key = listAvatarKey(bot.identityKey, bot.presence, bot.avatar)
  return key ? (state.listAvatarUrls[key] ?? null) : null
}

function renderAvatarMeta(avatar: AvatarDescriptor): string {
  const parts: string[] = [avatar.kind === 'upload' ? '上传图片' : avatar.kind === 'mascot' ? 'Mascot' : avatar.kind]
  if (avatar.outfit) parts.push(`服装 ${avatar.outfit}`)
  if (avatar.byteLength !== undefined) parts.push(formatBytes(avatar.byteLength))
  if (avatar.sha256) parts.push(`sha ${shortSha(avatar.sha256)}`)
  parts.push(`rev ${avatar.revision}`)
  return parts.join(' · ')
}

function jsonText(value: unknown): string {
  if (value === undefined || value === null) return '—'
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    return String(value)
  }
}

/** In a metadata card a `null` is a real answer: nothing is set, so Orca follows the default. */
function metaValueText(value: unknown): string {
  if (value === undefined || value === null) return '未设置（跟随默认）'
  return jsonText(value)
}

type SideState = 'adopted' | 'overwritten' | null

/** Which side of a two-sided card a direction keeps, and which one it replaces. */
function sideStateOf(direction: SyncDirection, side: 'local' | 'remote'): SideState {
  if (direction === 'remote-to-local') return side === 'remote' ? 'adopted' : 'overwritten'
  if (direction === 'local-to-remote') return side === 'local' ? 'adopted' : 'overwritten'
  return null
}

function renderMetaSide(input: {
  side: 'local' | 'remote'
  title: string
  body: string
  state: SideState
  flags?: readonly string[]
}): string {
  const classes = ['bs-meta-side', input.side === 'local' ? 'bs-side-local' : 'bs-side-remote']
  if (input.state === 'adopted') classes.push('bs-side-adopted')
  else if (input.state === 'overwritten') classes.push('bs-side-overwritten')
  const stateFlag =
    input.state === 'adopted'
      ? badge('success', '将采纳')
      : input.state === 'overwritten'
        ? badge('muted', '将被覆盖')
        : ''
  return `<div class="${classes.join(' ')}"><p class="bs-meta-side-title">${esc(input.title)}${stateFlag}${(input.flags ?? []).join('')}</p>${input.body}</div>`
}

function renderDiffLine(line: SoulDiffLine): string {
  const tone = line.kind === 'add' ? 'add' : line.kind === 'remove' ? 'del' : 'ctx'
  const mark = line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '
  const text = line.text.length > 0 ? esc(line.text) : ' '
  return `<div class="bs-line bs-line-${tone}"><span class="bs-ln">${line.oldLine ?? ''}</span><span class="bs-ln">${line.newLine ?? ''}</span><span class="bs-mark">${mark}</span><code class="bs-code">${text}</code></div>`
}

/**
 * One legend for every text diff: `diffSoul(local, remote)` paints the local lines red (`-`) and the
 * remote lines green (`+`), which is the opposite of what a developer expects from Git, so the two
 * sides are named once, above the hunks, and again in the column header of every hunk.
 */
function renderDiffLegend(): string {
  return `<div class="bs-diff-legend">
  <span class="bs-legend-item bs-legend-local"><span class="bs-legend-mark" aria-hidden="true">−</span>本机</span>
  <span class="bs-legend-item bs-legend-remote"><span class="bs-legend-mark" aria-hidden="true">+</span>远端</span>
  <span class="bs-legend-hint">远端→本机 = 采纳绿(+)行 · 本机→远端 = 采纳红(−)行</span>
</div>`
}

const DIFF_COLUMN_HEADER = `<div class="bs-line bs-line-cols" aria-hidden="true"><span class="bs-ln">本机</span><span class="bs-ln">远端</span><span class="bs-mark">±</span><code class="bs-code">内容</code></div>`

const HUNK_PICK_LABELS: Record<'remote-to-local' | 'local-to-remote', string> = {
  'remote-to-local': '将保留远端(+)',
  'local-to-remote': '将保留本机(−)',
}

/** `本机 L12–16 ↔ 远端 L12–18`, so the Git range syntax never has to be decoded. */
function renderHunkRange(hunk: SoulHunk, side: 'both' | 'local' | 'remote' = 'both'): string {
  const span = (start: number, count: number): string =>
    count > 1 ? `L${start}–${start + count - 1}` : `L${start}`
  if (side === 'local') return `本机 ${span(hunk.oldStart, hunk.oldCount)}`
  if (side === 'remote') return `远端 ${span(hunk.newStart, hunk.newCount)}`
  return `本机 ${span(hunk.oldStart, hunk.oldCount)} ↔ 远端 ${span(hunk.newStart, hunk.newCount)}`
}

function renderHunks(
  hunks: readonly SoulHunk[],
  choices: Record<string, SyncDirection>,
  withSegments = true,
  rangeSide: 'both' | 'local' | 'remote' = 'both',
): string {
  return hunks
    .map((hunk) => {
      const direction: SyncDirection = withSegments ? (choices[hunk.id] ?? 'skip') : 'skip'
      const pick =
        direction === 'remote-to-local'
          ? { className: ' bs-hunk-pick-remote', tone: 'remote' as const }
          : direction === 'local-to-remote'
            ? { className: ' bs-hunk-pick-local', tone: 'local' as const }
            : null
      const result = pick
        ? `<span class="bs-hunk-result bs-hunk-result-${pick.tone}">${esc(HUNK_PICK_LABELS[direction as 'remote-to-local' | 'local-to-remote'])}</span>`
        : ''
      const lines = hunk.lines.map(renderDiffLine).join('')
      const segment = withSegments ? renderSegment('direction', 'soul', hunk.id, direction) : ''
      return `<section class="bs-hunk${pick ? pick.className : ''}">
  <div class="bs-hunk-head">
    <code class="bs-hunk-header">${esc(hunk.header)}</code>
    <span class="bs-hunk-range">${esc(renderHunkRange(hunk, rangeSide))}</span>
    ${result}
    ${segment}
  </div>
  <div class="bs-diff-lines">${DIFF_COLUMN_HEADER}${lines}</div>
</section>`
    })
    .join('')
}

function renderProgressBar(state: PanelState): string {
  const job = state.job
  if (!job || job.status !== 'running') return ''
  const percent = clampPercent(job.percent)
  const phase = job.phase ? (PHASE_LABELS[job.phase] ?? job.phase) : '正在同步'
  const label = percent === null ? phase : `${phase} ${percent}%`
  const message = (job.message ?? '').trim()
  // The worker may repeat the phase wording as its message; showing it twice reads as a stutter.
  const redundantMessage =
    message === '' ||
    message === phase ||
    message === (job.phase ?? '') ||
    phase.includes(message) ||
    message.includes(phase)
  const text = `${label}${redundantMessage ? '' : ` · ${message}`}`
  const bar =
    percent === null
      ? '<div class="bs-progress-bar bs-progress-indeterminate"></div>'
      : `<div class="bs-progress-bar" style="width:${percent}%"></div>`
  return `<div class="bs-progress-block">
  <div class="bs-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent ?? 0}" aria-label="${esc(label)}">${bar}</div>
  <p class="bs-progress-text" aria-live="polite">${esc(text)}</p>
</div>`
}

function renderError(state: PanelState): string {
  const error = state.error
  if (!error) return ''
  const retry = error.retry
    ? `<button type="button" class="bs-btn bs-btn-sm" data-action="error-retry" data-retry="${error.retry}">重试</button>`
    : ''
  const body = `<p class="bs-error-message">${esc(error.message)}</p>${error.hint ? `<p class="bs-hint">${esc(error.hint)}</p>` : ''}${retry ? `<div class="bs-form-actions">${retry}</div>` : ''}`
  return callout('danger', error.code ? `同步失败（${error.code}）` : '同步失败', body)
}

function renderResultBanner(state: PanelState): string {
  const result = selectVisibleResult(state)
  if (!result) return ''
  const tone: Tone =
    result.status === 'succeeded' ? 'success' : result.status === 'cas_conflict' ? 'warning' : 'danger'
  const titles: Record<string, string> = {
    succeeded: `上次安全重启应用成功 · ${result.appliedCount} 项`,
    cas_conflict: '上次安全重启未应用：Orca 数据在排队后被改动',
    aborted_orca_still_running: '上次安全重启已中止：Orca 未在超时内退出',
    failed: '上次安全重启应用失败',
  }
  const lines: string[] = []
  if (result.status === 'cas_conflict') {
    lines.push('<p>本机注册表在排队后被其他操作改动，队列已保留。请重新审查差异后再触发一次安全重启。</p>')
  }
  if (result.appliedSummaries.length > 0) {
    const items = result.appliedSummaries
      .slice(0, 6)
      .map((summary) => `<li>${esc(summary)}</li>`)
      .join('')
    const more = result.appliedSummaries.length > 6 ? `<li>…共 ${result.appliedSummaries.length} 项</li>` : ''
    lines.push(`<ul class="bs-list">${items}${more}</ul>`)
  }
  if (result.backupPath) {
    lines.push(
      `<p class="bs-hint">备份：<code class="bs-mono bs-truncate" title="${esc(result.backupPath)}">${esc(result.backupPath)}</code></p>`,
    )
  }
  if (result.errorMessage) lines.push(`<p class="bs-hint">${esc(result.errorMessage)}</p>`)
  lines.push(`<p class="bs-hint">完成时间：${esc(formatDateTime(result.finishedAt))}</p>`)
  return `<div class="bs-banner bs-banner-${tone}" role="status">
  <div class="bs-banner-main">
    <p class="bs-banner-title">${esc(titles[result.status] ?? '上次安全重启结果')}</p>
    <div class="bs-banner-body">${lines.join('')}</div>
  </div>
  <button type="button" class="bs-icon-btn" data-action="dismiss-result" aria-label="关闭结果横幅">✕</button>
</div>`
}

function renderConflictBanner(state: PanelState): string {
  if (!state.conflict.active) return ''
  const body = `<p>${esc(state.conflict.message ?? '远端分支与本地缓存分叉，需要重新拉取远端最新状态后再审查差异。')}</p>
  <div class="bs-form-actions">
    <button type="button" class="bs-btn bs-btn-sm bs-btn-primary" data-action="resolve-conflict">重新拉取远端最新状态</button>
    <button type="button" class="bs-btn bs-btn-sm" data-action="dismiss-conflict">取消</button>
  </div>
  <p class="bs-hint">重新拉取会保留本机 Bot 文件，并基于远端最新提交重算差异。</p>`
  return callout('warning', '检测到 Git 冲突', body)
}

function renderPendingBar(state: PanelState): string {
  const count = state.pendingOps.length
  if (count === 0) return ''
  return `<button type="button" class="bs-pending-bar" data-action="restart-open" data-focus-key="restart-open">
  <span class="bs-pending-main"><span class="bs-pending-dot" aria-hidden="true">●</span>${count} 项变更待安全重启生效</span>
  <span class="bs-pending-cta">安全重启并应用 →</span>
</button>`
}

function renderJobButtonState(state: PanelState): string {
  return state.job?.status === 'running' ? ' disabled' : ''
}

function renderToolbar(state: PanelState): string {
  const repo = state.configured ? `${state.config.owner}/${state.config.repo}@${state.config.branch}` : '未配置仓库'
  const folder = state.config.folder ? ` · ${state.config.folder}/` : ''
  const pendingBadge = state.pendingOps.length > 0 ? badge('warning', `${state.pendingOps.length} 待重启`) : ''
  return `<header class="bs-topbar">
  <div class="bs-topbar-main">
    <p class="bs-topbar-title"><span class="bs-repo bs-truncate" title="${esc(repo)}">${esc(repo)}</span>${pendingBadge}</p>
    <p class="bs-topbar-sub">上次同步：${esc(formatDateTime(state.lastSyncAt))}${esc(folder)}</p>
  </div>
  <div class="bs-topbar-actions">
    <button type="button" class="bs-icon-btn" data-action="refresh" aria-label="刷新远端与本机差异" title="刷新远端与本机差异"${renderJobButtonState(state)}>⟳</button>
    <button type="button" class="bs-icon-btn" data-action="settings" aria-label="同步设置" title="同步设置">⚙</button>
  </div>
</header>`
}

function renderFilters(state: PanelState): string {
  const counts = selectFilterCounts(state)
  const chips = BOT_FILTERS.map((filter) => {
    const on = state.filter === filter
    return `<button type="button" class="bs-chip${on ? ' bs-chip-on' : ''}" data-action="filter" data-filter="${filter}" aria-pressed="${on ? 'true' : 'false'}">${esc(FILTER_LABELS[filter])} <span class="bs-chip-count">${counts[filter]}</span></button>`
  }).join('')
  return `<div class="bs-filters">
  <input class="bs-input bs-search" type="search" placeholder="搜索 Bot 名称、描述或目录" aria-label="搜索 Bot" value="${esc(state.query)}" data-action="search" data-focus-key="search" autocomplete="off" spellcheck="false">
  <div class="bs-chips" role="group" aria-label="状态筛选">${chips}</div>
</div>`
}

function renderBotConfirm(state: PanelState, bot: BotListItem): string {
  if (state.deleteConfirm === bot.identityKey) {
    return `<div class="bs-confirm bs-confirm-danger" role="group" aria-label="确认删除本机 Bot">
  <p class="bs-confirm-title">确认从本机删除「${esc(bot.name)}」？</p>
  <p class="bs-hint">只会移除本机目录 <code class="bs-mono">${esc(bot.localFolder ?? '—')}</code> 与注册项，<strong>不会</strong>删除远端仓库中的该 Bot。该操作进入待应用队列，需安全重启后执行。</p>
  <div class="bs-form-actions">
    <button type="button" class="bs-btn bs-btn-sm bs-btn-danger" data-action="delete-confirm" data-id="${esc(bot.identityKey)}">确认加入删除队列</button>
    <button type="button" class="bs-btn bs-btn-sm" data-action="delete-cancel">取消</button>
  </div>
</div>`
  }
  if (state.remoteDeleteConfirm === bot.identityKey) {
    return `<div class="bs-confirm bs-confirm-danger" role="group" aria-label="确认移除远端 Bot">
  <p class="bs-confirm-title">确认从远端仓库移除「${esc(bot.name)}」？</p>
  <p class="bs-hint">这会向同步仓库提交一次删除（远端目录 <code class="bs-mono">${esc(bot.remoteSlug ?? '—')}</code>），本机文件不受影响。此操作独立于「取消勾选」，不可与删除本机混用。</p>
  <div class="bs-form-actions">
    <button type="button" class="bs-btn bs-btn-sm bs-btn-danger" data-action="remote-delete-confirm" data-id="${esc(bot.identityKey)}">确认从远端移除</button>
    <button type="button" class="bs-btn bs-btn-sm" data-action="remote-delete-cancel">取消</button>
  </div>
</div>`
  }
  return ''
}

function renderBotCard(state: PanelState, bot: BotListItem): string {
  const counts = bot.diffCounts
  const duplicate = bot.duplicate
  const summaryParts = [
    counts.soulHunks > 0 ? `SOUL ${counts.soulHunks} 块` : '',
    counts.filesChanged > 0 ? `文件 ${counts.filesChanged}` : '',
    counts.metaFields > 0 ? `元数据 ${counts.metaFields}` : '',
    counts.avatarChanged ? '头像' : '',
    counts.mcpServers > 0 ? `MCP ${counts.mcpServers}` : '',
  ].filter(Boolean)
  const summary = duplicate
    ? `重名冲突：本机 ${duplicate.localFolders.length} 个 / 远端 ${duplicate.remoteDirs.length} 个目录`
    : summaryParts.length > 0
      ? summaryParts.join(' · ')
      : '双端一致'
  const status = STATUS_LABELS[bot.status] ?? { text: bot.status, tone: 'muted' as BadgeTone }
  const description = bot.specialty ?? bot.description ?? '没有一句话定位'
  const duplicatePaths = duplicate
    ? [
        ...duplicate.localFolders.map((folder) => `本机 ${folder}`),
        ...duplicate.remoteDirs.map((dir) => `远端 ${dir}`),
      ]
    : []
  const actions: string[] = []
  if (!duplicate) {
    if (bot.presence === 'both') {
      actions.push(
        `<button type="button" class="bs-btn bs-btn-sm bs-btn-primary" data-action="view-diff" data-id="${esc(bot.identityKey)}"${renderJobButtonState(state)}>查看差异</button>`,
      )
    }
    if (bot.presence === 'local-only') {
      actions.push(
        `<button type="button" class="bs-btn bs-btn-sm" data-action="publish" data-id="${esc(bot.identityKey)}"${renderJobButtonState(state)}>发布到远端</button>`,
      )
      if ((bot.localHttpMcpCount ?? 0) > 0) {
        actions.push(
          `<button type="button" class="bs-btn bs-btn-sm bs-btn-ghost" data-action="headers-open-bot" data-id="${esc(bot.identityKey)}" data-focus-key="headers-open:list:${esc(bot.identityKey)}"${renderJobButtonState(state)}>同步请求头</button>`,
        )
      }
    }
    if (bot.presence === 'remote-only') {
      actions.push(
        `<button type="button" class="bs-btn bs-btn-sm bs-btn-primary" data-action="enable-pull" data-id="${esc(bot.identityKey)}"${renderJobButtonState(state)}>启用并拉取</button>`,
      )
    }
    if (bot.presence === 'both' || bot.presence === 'remote-only') {
      actions.push(
        `<button type="button" class="bs-btn bs-btn-sm bs-btn-ghost" data-action="remote-delete-open" data-id="${esc(bot.identityKey)}"${renderJobButtonState(state)}>从远端移除</button>`,
      )
    }
  }
  if (duplicate) {
    // The one primary action a duplicated Bot offers: open the resolution view. No rename, no
    // overwrite-local shortcut — cleanup is the only path out of the conflict.
    actions.push(
      `<button type="button" class="bs-btn bs-btn-sm bs-btn-primary" data-action="resolve-duplicate" data-id="${esc(bot.identityKey)}"${renderJobButtonState(state)}>处理重名</button>`,
    )
  }
  const checked = (bot.enabledLocally && bot.pendingOpKind !== 'delete-bot') || bot.pendingOpKind === 'create-bot'
  const checkedAttr = checked ? ' checked' : ''
  const checkLabel = duplicate ? '重名冲突，无法同步' : checked ? '本机已启用' : '勾选即在本机启用并拉取'
  const folderHint = duplicate ? '' : bot.localFolder ?? bot.remoteSlug ?? ''
  const scopeBadges: string[] = []
  if ((bot.residueCount ?? 0) > 0) {
    scopeBadges.push(badge('muted', `云端含 ${bot.residueCount} 项未同步历史文件`))
  }
  if ((bot.unsyncedCount ?? 0) > 0) {
    scopeBadges.push(badge('muted', `本机含 ${bot.unsyncedCount} 项未同步文件`))
  }
  if ((bot.localOldCopyCount ?? 0) > 0) {
    scopeBadges.push(badge('muted', `本机含 ${bot.localOldCopyCount} 项云端已清理旧副本`))
  }
  return `<article class="bs-bot">
  <div class="bs-bot-head">
    <label class="bs-check" title="${esc(checkLabel)}">
      <input type="checkbox" data-action="toggle-bot" data-id="${esc(bot.identityKey)}"${checkedAttr}${duplicate ? ' disabled' : ''} aria-label="启用「${esc(bot.name)}」">
    </label>
    ${renderAvatarBadge(bot.avatar, 'sm', avatarUrlForBot(state, bot))}
    <div class="bs-bot-main">
      <p class="bs-bot-name" title="${esc(bot.name)}">${esc(bot.name)}</p>
      <p class="bs-bot-specialty" title="${esc(description)}">${esc(description)}</p>
      <p class="bs-bot-counts">${esc(summary)}${folderHint ? ` · <code class="bs-mono" title="${esc(folderHint)}">${esc(folderHint)}</code>` : ''}</p>
      ${scopeBadges.length > 0 ? `<p class="bs-bot-scope-badges">${scopeBadges.join('')}</p>` : ''}
    </div>
    <div class="bs-bot-side">${badge(status.tone, status.text)}</div>
  </div>
  ${duplicate ? callout('warning', '重名冲突', `<p>检测到 ${duplicatePaths.length} 个同名副本（${esc(duplicatePaths.join('、'))}），请先清理多余副本后再同步。</p>`) : ''}
  <div class="bs-bot-actions">${actions.join('')}</div>
  ${duplicate ? '' : renderBotConfirm(state, bot)}
</article>`
}

function renderListView(state: PanelState): string {
  const bots = selectVisibleBots(state)
  const total = state.bots.length
  const empty =
    bots.length === 0
      ? `<div class="bs-empty">
  <p class="bs-empty-title">${total === 0 ? '还没有任何 Bot' : '没有匹配的 Bot'}</p>
  <p class="bs-muted">${total === 0 ? '在 Orca 里创建 Bot 后点击刷新，或从远端仓库拉取已发布的 Bot。' : '调整搜索关键词或状态筛选，或点击刷新重新拉取差异。'}</p>
  <button type="button" class="bs-btn bs-btn-sm" data-action="refresh"${renderJobButtonState(state)}>刷新</button>
</div>`
      : ''
  const cards = bots.map((bot) => renderBotCard(state, bot)).join('')
  return `<main class="bs-app">
${renderToolbar(state)}
<div class="bs-body bs-stack">
${renderProgressBar(state)}
${renderError(state)}
${renderResultBanner(state)}
${renderConflictBanner(state)}
${renderRoutesCard(routesState, state.config)}
${renderPendingBar(state)}
${renderFilters(state)}
<section class="bs-bot-list" aria-label="Bot 列表">${cards}</section>
${empty}
<p class="bs-hint">差异摘要：${bots.length} / ${total} 个 Bot 显示中。</p>
</div>
</main>`
}

function renderHealthBadges(state: PanelState): string {
  const gitTone: Tone = state.git.available ? 'success' : 'danger'
  const gitText = state.git.available ? `Git ${state.git.version ?? '可用'}` : 'Git 未安装'
  const keychainTone: Tone = state.secretProtection === 'os-keyring' ? 'success' : 'warning'
  const keychainText = state.secretProtection === 'os-keyring' ? '系统钥匙串可用' : '钥匙串不可用'
  const magpieTone: Tone = state.magpie.found ? 'success' : 'warning'
  const magpieText = state.magpie.found ? `Magpie ${state.magpie.baseUrl ?? ''}` : 'Magpie 未探测到'
  return `<div class="bs-badges">${badge(gitTone, gitText)}${badge(keychainTone, keychainText)}${badge(magpieTone, magpieText)}</div>`
}

function renderOnboarding(state: PanelState): string {
  const form = state.form
  const errors = state.formErrors
  const inputClass = (field: keyof typeof errors): string =>
    `bs-input bs-input-mono${errors[field] ? ' bs-input-invalid' : ''}`
  const fieldError = (field: keyof typeof errors): string =>
    errors[field] ? `<p class="bs-field-error" role="alert">${esc(errors[field])}</p>` : ''
  const invalid = (field: keyof typeof errors): string => (errors[field] ? ' aria-invalid="true"' : '')
  const formErrorsBlock = hasFormErrors(errors)
    ? callout(
        'danger',
        '请修正表单',
        '<p>仓库所有者与仓库名必填；分支与子目录必须符合 Git 与跨平台路径规则。修正后才能测试连接或保存。</p>',
      )
    : ''
  const tokenBlock = state.tokenConfigured
    ? `<div class="bs-token-state">
  <p class="bs-token-ok">${badge('success', '已安全存入系统钥匙串')}</p>
  <p class="bs-hint">令牌仅由 Orca 的 secrets 通道保存，不会写入 <code class="bs-mono">.git/config</code> 或设置文件。</p>
  <button type="button" class="bs-btn bs-btn-sm bs-btn-danger" data-action="clear-token"${state.formSaving ? ' disabled' : ''}>清除令牌</button>
</div>`
    : `<input class="bs-input bs-input-mono" type="password" value="${esc(form.token)}" data-action="field" data-field="token" data-focus-key="form.token" placeholder="github_pat_… 或 ghp_…" aria-label="GitHub 访问令牌（PAT）" autocomplete="off" spellcheck="false">
<p class="bs-hint">需要该私有仓库的 contents 读写权限；保存后只显示「已安全存入系统钥匙串」。</p>`

  const testResult = state.testResult
  const testBlock = testResult
    ? callout(
        testResult.ok ? 'success' : 'danger',
        testResult.ok ? '连接成功' : `连接失败${testResult.errorCode ? `（${testResult.errorCode}）` : ''}`,
        `<p>${esc(testResult.message)}</p>${
          testResult.remoteHeadSha
            ? `<p class="bs-hint">远端 HEAD：<code class="bs-mono">${esc(shortSha(testResult.remoteHeadSha))}</code></p>`
            : ''
        }`,
      )
    : ''

  const keychainBlock =
    state.secretProtection === 'unavailable'
      ? callout(
          'warning',
          '系统钥匙串不可用',
          '<p>当前环境无法把令牌安全存入系统钥匙串。请先在 Orca 设置中确认钥匙串权限，再回来保存令牌；否则同步会因缺少凭据而失败。</p>',
        )
      : ''

  const back = state.configured
    ? '<div class="bs-topbar-actions"><button type="button" class="bs-btn bs-btn-sm" data-action="back-to-list">← 返回列表</button></div>'
    : ''
  return `<main class="bs-app">
<header class="bs-topbar">
  <div class="bs-topbar-main">
    <h1 class="bs-topbar-title bs-title">Bot 同步管理</h1>
    <p class="bs-topbar-sub">通过私有 GitHub 仓库，在多台设备之间按块、按文件同步 Orca Bot。</p>
  </div>
  ${back}
</header>
<div class="bs-body bs-stack">
${renderHealthBadges(state)}
${keychainBlock}
<section class="bs-card" aria-labelledby="bs-repo-title">
  <h2 class="bs-section-title" id="bs-repo-title">同步仓库</h2>
  <div class="bs-form-grid">
    <label class="bs-field">
      <span class="bs-label">仓库所有者 Owner</span>
      <input class="${inputClass('owner')}" type="text" value="${esc(form.owner)}" maxlength="100" data-action="field" data-field="owner" data-focus-key="form.owner" placeholder="your-github-username" autocomplete="off" spellcheck="false"${invalid('owner')}>
      ${fieldError('owner')}
    </label>
    <label class="bs-field">
      <span class="bs-label">仓库名 Repo</span>
      <input class="${inputClass('repo')}" type="text" value="${esc(form.repo)}" maxlength="100" data-action="field" data-field="repo" data-focus-key="form.repo" placeholder="my-orca-bots" autocomplete="off" spellcheck="false"${invalid('repo')}>
      ${fieldError('repo')}
    </label>
    <label class="bs-field">
      <span class="bs-label">分支 Branch</span>
      <input class="${inputClass('branch')}" type="text" value="${esc(form.branch)}" maxlength="128" data-action="field" data-field="branch" data-focus-key="form.branch" placeholder="main" autocomplete="off" spellcheck="false"${invalid('branch')}>
      ${fieldError('branch')}
    </label>
    <label class="bs-field">
      <span class="bs-label">子目录 Folder</span>
      <input class="${inputClass('folder')}" type="text" value="${esc(form.folder)}" maxlength="256" data-action="field" data-field="folder" data-focus-key="form.folder" placeholder="留空使用仓库根目录" autocomplete="off" spellcheck="false"${invalid('folder')}>
      ${fieldError('folder')}
    </label>
  </div>
</section>
<section class="bs-card" aria-labelledby="bs-token-title">
  <h2 class="bs-section-title" id="bs-token-title">GitHub 访问令牌（PAT）</h2>
  ${tokenBlock}
</section>
${testBlock}
${formErrorsBlock}
${state.formNotice ? callout(state.formNotice.tone, state.formNotice.title ?? (state.formNotice.tone === 'danger' ? '保存失败' : '已保存'), `<p>${esc(state.formNotice.text)}</p>`) : ''}
<div class="bs-form-actions">
  <button type="button" class="bs-btn" data-action="test-connection"${state.testing ? ' disabled' : ''}>${state.testing ? '正在测试…' : '测试连接'}</button>
  <button type="button" class="bs-btn bs-btn-primary" data-action="save-config"${state.formSaving ? ' disabled' : ''}>${state.formSaving ? '正在保存…' : '保存并同步'}</button>
</div>
${callout(
  'info',
  '安全提示',
  '<p>强烈建议使用 GitHub <strong>私有仓库</strong>：Bot 的 SOUL、skills 与 corpus，以及 MCP 的 <code class="bs-mono">headers</code> 与 <code class="bs-mono">env</code> 都会以明文进入该仓库。访问令牌只在同步子进程的环境变量里出现，绝不写入 <code class="bs-mono">.git/config</code>、日志或设置文件。</p>',
)}
</div>
</main>`
}

function renderSoulTab(diff: DiffState): string {
  if (diff.loading) return renderSkeleton(3)
  if (diff.error) return callout('danger', 'SOUL.md 差异加载失败', `<p>${esc(diff.error)}</p>`)
  const notices: string[] = []
  if (diff.soul.eolOnlyDifference) {
    notices.push(
      callout(
        'info',
        '仅换行符不同',
        '<p>双端文本逐行一致，只有行尾换行符（CRLF / LF）或文件末尾换行符不同，无需同步。</p>',
      ),
    )
  }
  if (diff.soul.hasBareCrWarning) {
    notices.push(
      callout(
        'warning',
        '检测到孤立回车符',
        '<p>SOUL.md 中存在单独的 <code class="bs-mono">\\r</code>，Orca 读取一句话定位时不会把它归一为换行，请谨慎处理包含该段落的文本改动。</p>',
      ),
    )
  }
  if (diff.soul.identical) {
    return `${notices.join('')}<div class="bs-empty"><p class="bs-empty-title">SOUL.md 双端完全一致</p><p class="bs-muted">没有需要合并的内容。</p></div>`
  }
  if (diff.soul.hunks.length === 0) {
    // Only reachable for a pure line-ending / trailing-newline difference: an empty state, never a
    // skeleton that would spin forever.
    if (diff.soul.eolOnlyDifference) {
      return `${notices.join('')}<div class="bs-empty"><p class="bs-empty-title">没有需要合并的文本差异</p><p class="bs-muted">双端逐行一致，只有行尾换行符（CRLF / LF）或文件末尾换行符不同，无需同步。</p></div>`
    }
    return `${notices.join('')}${renderSkeleton(2)}`
  }
  if (diff.soul.truncatedByByteBudget) {
    notices.push(callout('warning', '差异已截断', '<p>差异超过单次应答体积预算，只展示已截断的差异块。</p>'))
  }
  const more =
    diff.soul.hunks.length < diff.soul.totalHunks
      ? `<button type="button" class="bs-btn bs-btn-sm" data-action="soul-more"${diff.soul.loadingMore ? ' disabled' : ''}>${diff.soul.loadingMore ? '正在加载…' : `加载更多差异块（${diff.soul.hunks.length}/${diff.soul.totalHunks}）`}</button>`
      : ''
  return `${renderDiffLegend()}${notices.join('')}<p class="bs-hint">共 ${diff.soul.totalHunks} 个差异块，已加载 ${diff.soul.hunks.length} 个。</p>
${renderHunks(diff.soul.hunks, diff.soul.choices)}
${more}`
}

/** Why a text preview has no hunks: the panel must name the exact line-ending detail it was given. */
function describeNoHunks(preview: Extract<FilePreview, { kind: 'text-diff' }>): string {
  const parts: string[] = []
  if (preview.localEol && preview.remoteEol && preview.localEol !== preview.remoteEol) {
    parts.push(`行尾换行符不同（本机 ${preview.localEol} ↔ 远端 ${preview.remoteEol}）`)
  }
  if (
    preview.localTrailingNewline !== undefined &&
    preview.remoteTrailingNewline !== undefined &&
    preview.localTrailingNewline !== preview.remoteTrailingNewline
  ) {
    parts.push(
      `文件末尾换行符不同（本机${preview.localTrailingNewline ? '有' : '无'}末尾换行 ↔ 远端${preview.remoteTrailingNewline ? '有' : '无'}末尾换行）`,
    )
  }
  if (
    preview.localHasBom !== undefined &&
    preview.remoteHasBom !== undefined &&
    preview.localHasBom !== preview.remoteHasBom
  ) {
    parts.push(
      `UTF-8 BOM 不同（本机${preview.localHasBom ? '有' : '无'} BOM ↔ 远端${preview.remoteHasBom ? '有' : '无'} BOM）`,
    )
  }
  if (parts.length === 0) return '双端文本逐行一致，没有可展示的差异块。'
  return `文本内容逐行一致，仅${parts.join('；')}。`
}

function renderFilePreview(entry: PreviewEntry | undefined, item?: FileDiffItem): string {
  if (!entry) return ''
  if (entry.status === 'loading') return `<div class="bs-file-preview">${renderSkeleton(2)}</div>`
  if (entry.status === 'error') {
    return `<div class="bs-file-preview">${callout('danger', '预览加载失败', `<p>${esc(entry.message ?? '未知错误')}</p>`)}</div>`
  }
  const preview = entry.preview
  if (!preview) return ''
  // A file that only one side has is rendered as a one-sided diff, so every line is red (`added-local`)
  // or green (`added-remote`). Say that out loud, or the red lines read as "about to be deleted".
  const singleSide =
    item?.change === 'added-local'
      ? callout('info', '仅本机存在', '<p>以下为本机内容，远端还没有这个文件。</p>')
      : item?.change === 'added-remote'
        ? callout('info', '仅远端存在', '<p>以下为远端内容，本机还没有这个文件。</p>')
        : ''
  const rangeSide =
    item?.change === 'added-local' ? 'local' : item?.change === 'added-remote' ? 'remote' : 'both'
  if (preview.kind === 'text-diff') {
    if (preview.totalHunks === 0) {
      return `<div class="bs-file-preview">${singleSide}${callout('info', '没有文本内容差异', `<p>${esc(describeNoHunks(preview))}</p>`)}</div>`
    }
    const truncated = preview.truncatedByByteBudget
      ? '<p class="bs-hint">差异过大，已按应答体积预算截断。</p>'
      : ''
    return `<div class="bs-file-preview">
  ${singleSide}${renderDiffLegend()}
  <p class="bs-hint">共 ${preview.totalHunks} 个差异块</p>
  ${renderHunks(preview.hunks, {}, false, rangeSide)}
  ${truncated}
</div>`
  }
  return `<div class="bs-file-preview">
  ${singleSide}
  <p class="bs-hint">${esc(preview.note)}</p>
  <p class="bs-hint">本机 ${esc(formatBytes(preview.localSize))} · 远端 ${esc(formatBytes(preview.remoteSize))} · 本机 sha <code class="bs-mono">${esc(shortSha(preview.localSha256))}</code> · 远端 sha <code class="bs-mono">${esc(shortSha(preview.remoteSha256))}</code></p>
</div>`
}

function renderFileSizes(item: FileDiffItem): string {
  const parts: string[] = []
  if (item.localSize !== undefined) parts.push(`本机 ${formatBytes(item.localSize)}`)
  if (item.remoteSize !== undefined) parts.push(`远端 ${formatBytes(item.remoteSize)}`)
  return parts.join(' · ')
}

function renderFileShas(item: FileDiffItem): string {
  const parts: string[] = []
  if (item.localSha256) parts.push(`本机 ${shortSha(item.localSha256)}`)
  if (item.remoteSha256) parts.push(`远端 ${shortSha(item.remoteSha256)}`)
  return parts.join(' · ')
}

function renderFileRow(diff: DiffState, item: FileDiffItem): string {
  const flags: string[] = []
  if (item.isBinary) flags.push(badge('muted', '二进制'))
  if (item.isLargeText) flags.push(badge('warning', '大文件'))
  const expanded = diff.files.expanded[item.relPath] === true
  const previewable = !item.isBinary && !item.isLargeText
  const toggle = previewable
    ? `<button type="button" class="bs-btn bs-btn-sm bs-btn-ghost" data-action="preview-toggle" data-path="${esc(item.relPath)}" aria-expanded="${expanded ? 'true' : 'false'}">${expanded ? '收起 Diff' : '展开 Diff'}</button>`
    : ''
  return `<article class="bs-file">
  <div class="bs-file-head">
    <code class="bs-file-path" title="${esc(item.relPath)}">${esc(item.relPath)}</code>
    <div class="bs-file-meta">
      ${badge(CHANGE_TONES[item.change] ?? 'muted', CHANGE_LABELS[item.change] ?? item.change)}
      ${flags.join('')}
      <span class="bs-file-sizes">${esc(renderFileSizes(item))}</span>
      <span class="bs-file-sep" aria-hidden="true">·</span>
      <span class="bs-file-sha bs-mono">${esc(renderFileShas(item))}</span>
    </div>
    ${toggle}
    ${renderSegment('direction', 'file', item.relPath, diff.fileChoices[item.relPath] ?? 'skip')}
  </div>
  ${expanded ? renderFilePreview(diff.files.previews[item.relPath], item) : ''}
</article>`
}

// ---------------------------------------------------------------- sync scope, unsynced, residue, 2A cleanup

/** Default paths are directories and read better with a trailing slash; custom rules stay literal. */
function scopeDisplayPath(path: string, isDefault: boolean): string {
  return isDefault ? `${path}/` : path
}

function renderScopeDirection(direction: SyncDirection): string {
  const options: SyncDirection[] = ['remote-to-local', 'local-to-remote', 'skip']
  const buttons = options
    .map((value) => {
      const on = value === direction
      return `<button type="button" class="bs-seg-btn${on ? ' bs-seg-btn-on' : ''}" data-action="scope-direction" data-direction="${value}" aria-pressed="${on ? 'true' : 'false'}">${esc(DIRECTION_LABELS[value])}</button>`
    })
    .join('')
  return `<div class="bs-seg" role="group" aria-label="同步范围差异方向">${buttons}</div>`
}

function renderScopeRule(input: {
  path: string
  kind: 'default' | 'include' | 'exclude'
  excluded: boolean
  saving: boolean
}): string {
  const label = scopeDisplayPath(input.path, input.kind === 'default')
  let statusBadge: string
  let action: string
  let actionLabel: string
  if (input.kind === 'default' && input.excluded) {
    statusBadge = badge('warning', '已移出')
    action = 'scope-reset'
    actionLabel = '恢复默认'
  } else if (input.kind === 'default') {
    statusBadge = badge('muted', '默认纳入')
    action = 'scope-exclude'
    actionLabel = '移出同步'
  } else if (input.kind === 'include') {
    statusBadge = badge('info', '额外纳入')
    action = 'scope-reset'
    actionLabel = '撤销规则'
  } else {
    statusBadge = badge('warning', '已排除')
    action = 'scope-reset'
    actionLabel = '撤销规则'
  }
  return `<li class="bs-scope-rule">
  <div class="bs-scope-rule-main">
    <code class="bs-mono bs-truncate" title="${esc(input.path)}">${esc(label)}</code>
    ${statusBadge}
  </div>
  <button type="button" class="bs-btn bs-btn-sm bs-btn-ghost" data-action="${action}" data-path="${esc(input.path)}"${input.saving ? ' disabled' : ''}>${esc(actionLabel)}</button>
</li>`
}

function renderScopeManager(scope: ScopeState): string {
  const rules: string[] = []
  for (const path of scope.defaultInclude) {
    rules.push(
      renderScopeRule({
        path,
        kind: 'default',
        excluded: scope.exclude.includes(path),
        saving: scope.saving,
      }),
    )
  }
  for (const path of scope.include) {
    if (scope.defaultInclude.includes(path) || scope.exclude.includes(path)) continue
    rules.push(renderScopeRule({ path, kind: 'include', excluded: false, saving: scope.saving }))
  }
  for (const path of scope.exclude) {
    if (scope.defaultInclude.includes(path)) continue
    rules.push(renderScopeRule({ path, kind: 'exclude', excluded: true, saving: scope.saving }))
  }
  // Revision clause 3: removing skills/ stays allowed, but the consequence is spelled out inline.
  const skillsHint = scope.exclude.includes('skills')
    ? `<p class="bs-scope-hint" role="note">移出 <code class="bs-mono">skills/</code> 后，该 Bot 的技能包将不再跨设备同步</p>`
    : ''
  const draftError = scope.draftError
    ? `<p class="bs-field-error" role="alert">${esc(scope.draftError)}</p>`
    : ''
  return `<div class="bs-scope-manager">
  <p class="bs-hint">同步范围随 Bot 一起同步到其他设备；默认纳入 skills/、corpus/，可额外纳入或移出顶层目录与文件。</p>
  <ul class="bs-scope-rules">${rules.join('')}</ul>
  ${skillsHint}
  <div class="bs-scope-add">
    <input class="bs-input bs-input-mono${scope.draftError ? ' bs-input-invalid' : ''}" type="text" value="${esc(scope.draft)}" placeholder="如 references、templates、reports" aria-label="要纳入同步的目录或文件" data-action="scope-draft" data-focus-key="scope-draft" autocomplete="off" spellcheck="false">
    <button type="button" class="bs-btn bs-btn-sm" data-action="scope-include"${scope.saving ? ' disabled' : ''}>加入同步</button>
  </div>
  ${draftError}
</div>`
}

function renderScopeSection(diff: DiffState): string {
  const scope = diff.scope
  if (!scope.available) return ''
  const defaults = scope.defaultInclude.map((path) => scopeDisplayPath(path, true)).join('、') || '—'
  const changedBadge = scope.changed
    ? badge('warning', scope.conflict ? '同步范围双端冲突' : '同步范围有差异')
    : ''
  const errorBlock = scope.error
    ? `<p class="bs-field-error bs-scope-error" role="alert">${esc(scope.error)}</p>`
    : ''
  return `<section class="bs-scope" aria-label="同步范围">
  <div class="bs-scope-summary">
    <div class="bs-scope-main">
      <span class="bs-scope-title">同步范围</span>
      <span class="bs-scope-meta">默认同步 <code class="bs-mono">${esc(defaults)}</code></span>
      <span class="bs-scope-meta">额外纳入 ${scope.include.length} 项</span>
      <span class="bs-scope-meta">已排除 ${scope.exclude.length} 项</span>
      ${changedBadge}
    </div>
    <div class="bs-scope-actions">
      ${scope.changed ? renderScopeDirection(scope.direction) : ''}
      <button type="button" class="bs-btn bs-btn-sm" data-action="scope-toggle" aria-expanded="${scope.expanded ? 'true' : 'false'}">管理同步范围 ${scope.expanded ? '▴' : '▾'}</button>
    </div>
  </div>
  ${errorBlock}
  ${scope.expanded ? renderScopeManager(scope) : ''}
</section>`
}

function renderUnsyncedDetail(detail: UnsyncedDetailState): string {
  if (detail.error) {
    return `<div class="bs-unsynced-detail">${callout('danger', '明细加载失败', `<p>${esc(detail.error)}</p>`)}</div>`
  }
  if (detail.loading) return `<div class="bs-unsynced-detail">${renderSkeleton(2)}</div>`
  const items = detail.items
    .map(
      (item) =>
        `<li class="bs-unsynced-item"><code class="bs-mono bs-truncate" title="${esc(item.relPath)}">${esc(item.relPath)}</code><span class="bs-hint">${esc(formatBytes(item.size))}</span></li>`,
    )
    .join('')
  const from = detail.total === 0 ? 0 : detail.offset + 1
  const to = detail.offset + detail.items.length
  const hasPrev = detail.offset > 0
  const hasNext = to < detail.total
  const pager =
    detail.total > detail.limit
      ? `<div class="bs-pager">
  <button type="button" class="bs-btn bs-btn-sm" data-action="unsynced-detail-page" data-path="${esc(detail.path)}" data-offset="${Math.max(0, detail.offset - detail.limit)}"${hasPrev ? '' : ' disabled'}>上一页</button>
  <span class="bs-hint">共 ${detail.total} 项，当前显示 ${from}–${to} 项</span>
  <button type="button" class="bs-btn bs-btn-sm" data-action="unsynced-detail-page" data-path="${esc(detail.path)}" data-offset="${detail.offset + detail.limit}"${hasNext ? '' : ' disabled'}>下一页</button>
</div>`
      : `<p class="bs-hint">共 ${detail.total} 项</p>`
  return `<div class="bs-unsynced-detail">
  ${items ? `<ul class="bs-unsynced-items">${items}</ul>` : ''}
  ${pager}
</div>`
}

function renderUnsyncedSection(diff: DiffState): string {
  const unsynced = diff.unsynced
  if (!unsynced.available || unsynced.groups.length === 0) return ''
  const rows = unsynced.groups
    .map((group) => {
      const open = unsynced.detail?.path === group.path
      return `<li class="bs-unsynced-row">
  <div class="bs-unsynced-main">
    <code class="bs-mono bs-truncate" title="${esc(group.path)}">${esc(group.path)}</code>
    ${badge(group.kind === 'dir' ? 'muted' : 'info', group.kind === 'dir' ? '目录' : '文件')}
    <span class="bs-hint">${group.fileCount} 个文件 · ${esc(formatBytes(group.totalBytes))}</span>
  </div>
  <div class="bs-unsynced-actions">
    <button type="button" class="bs-btn bs-btn-sm bs-btn-ghost" data-action="unsynced-detail" data-path="${esc(group.path)}" aria-expanded="${open ? 'true' : 'false'}">${open ? '收起明细' : '查看明细'}</button>
    <button type="button" class="bs-btn bs-btn-sm" data-action="unsynced-include" data-path="${esc(group.path)}"${diff.scope.saving ? ' disabled' : ''}>加入同步</button>
  </div>
  ${open && unsynced.detail ? renderUnsyncedDetail(unsynced.detail) : ''}
</li>`
    })
    .join('')
  return `<section class="bs-unsynced" aria-label="本机未同步的目录与文件">
  <button type="button" class="bs-unsynced-toggle" data-action="unsynced-toggle" aria-expanded="${unsynced.expanded ? 'true' : 'false'}">
    <span class="bs-unsynced-title">本机未同步的目录与文件（${unsynced.total} 项）</span>
    <span class="bs-unsynced-cta">${unsynced.expanded ? '收起 ▴' : '展开 ▾'}</span>
  </button>
  ${unsynced.expanded ? `<ul class="bs-unsynced-list">${rows}</ul>` : ''}
</section>`
}

function renderResidueError(diff: DiffState): string {
  const error = diff.residue.error
  if (!error) return ''
  const retry =
    error.retryPaths.length > 0 && !diff.residue.submitting
      ? `<div class="bs-form-actions"><button type="button" class="bs-btn bs-btn-sm" data-action="residue-retry">重试清理</button></div>`
      : ''
  const rollback = error.rolledBack
    ? '已自动撤回本次本地提交，远端仓库未受影响，可重试。'
    : '未能确认本地提交已撤回，请先刷新确认远端与本地缓存状态，再决定是否重试。'
  return callout(
    'danger',
    '清理云端旧副本失败',
    `<p class="bs-error-message">${esc(error.message)}</p><p class="bs-hint">${esc(rollback)}</p>${retry}`,
  )
}

function renderResidueConfirm(diff: DiffState): string {
  const residue = diff.residue
  const paths = residue.confirmPaths
  if (!paths || paths.length === 0) return ''
  const wanted = new Set(paths)
  const groups = residue.groups.filter((group) => wanted.has(group.path))
  if (groups.length === 0) return ''
  const totalFiles = groups.reduce((sum, group) => sum + group.fileCount, 0)
  const totalBytes = groups.reduce((sum, group) => sum + group.totalBytes, 0)
  const canConfirm = residue.confirmed && !residue.submitting
  const list = groups
    .map(
      (group) =>
        `<li><code class="bs-mono bs-truncate" title="${esc(group.path)}">${esc(group.path)}</code> <span class="bs-hint">${group.fileCount} 个文件 · ${esc(formatBytes(group.totalBytes))}</span></li>`,
    )
    .join('')
  return `<div class="bs-confirm bs-confirm-danger bs-residue-confirm" role="region" aria-label="确认清理云端旧副本">
  <p class="bs-confirm-title">确认清理 ${groups.length} 个云端旧副本（共 ${totalFiles} 个文件）？</p>
  <p class="bs-hint">仅删除云端私有仓库中的旧副本，绝不修改或删除本机文件。删除可在仓库提交历史中找回；若推送失败会自动撤回。</p>
  <ul class="bs-residue-paths">${list}</ul>
  <p class="bs-residue-totals">将删除 <strong>${groups.length}</strong> 个目录或文件、共 <strong>${totalFiles}</strong> 个文件（${esc(formatBytes(totalBytes))}）。</p>
  <label class="bs-check bs-check-inline"><input type="checkbox" data-action="residue-confirmed" data-focus-key="residue-confirmed"${residue.confirmed ? ' checked' : ''}${residue.submitting ? ' disabled' : ''}> 我已确认清理上述云端旧副本</label>
  <div class="bs-form-actions">
    <button type="button" class="bs-btn bs-btn-sm bs-btn-danger" data-action="residue-confirm"${canConfirm ? '' : ' disabled'}>${residue.submitting ? '正在清理…' : `确认清理 ${groups.length} 个云端旧副本`}</button>
    <button type="button" class="bs-btn bs-btn-sm" data-action="residue-cancel"${residue.submitting ? ' disabled' : ''}>取消</button>
  </div>
</div>`
}

function renderResidueSection(diff: DiffState): string {
  const residue = diff.residue
  if (!residue.available || residue.groups.length === 0) return ''
  const totalBytes = residue.groups.reduce((sum, group) => sum + group.totalBytes, 0)
  const rows = residue.groups
    .map(
      (group) => `<li class="bs-residue-row">
  <div class="bs-residue-main">
    <code class="bs-mono bs-truncate" title="${esc(group.path)}">${esc(group.path)}</code>
    ${badge(group.kind === 'dir' ? 'muted' : 'info', group.kind === 'dir' ? '目录' : '文件')}
    <span class="bs-hint">${group.fileCount} 个文件 · ${esc(formatBytes(group.totalBytes))}</span>
  </div>
  <div class="bs-residue-actions">
    <button type="button" class="bs-btn bs-btn-sm" data-action="residue-include" data-path="${esc(group.path)}"${residue.including[group.path] ? ' disabled' : ''}>保留并纳入同步</button>
    <button type="button" class="bs-btn bs-btn-sm bs-btn-danger" data-action="residue-clean" data-path="${esc(group.path)}"${residue.submitting ? ' disabled' : ''}>清理云端旧副本</button>
  </div>
</li>`,
    )
    .join('')
  const includeError = residue.includeError
    ? `<p class="bs-field-error" role="alert">${esc(residue.includeError)}</p>`
    : ''
  return `<section class="bs-residue" aria-label="云端残留旧副本">
  <div class="bs-residue-head">
    <div class="bs-residue-main">
      <span class="bs-meta-label">云端残留旧副本</span>
      ${badge('warning', `云端含 ${residue.total} 项未同步历史文件`)}
      <span class="bs-hint">${residue.groups.length} 个目录或文件 · 共 ${esc(formatBytes(totalBytes))}</span>
    </div>
    <button type="button" class="bs-btn bs-btn-sm bs-btn-danger" data-action="residue-clean-all"${residue.submitting ? ' disabled' : ''}>清理全部未同步云端旧文件</button>
  </div>
  <p class="bs-hint">这些文件位于云端私有仓库中、已不在同步范围内。可保留并纳入同步，或仅清理云端旧副本；清理不会修改或删除本机文件。</p>
  <ul class="bs-residue-list">${rows}</ul>
  ${includeError}
  ${renderResidueError(diff)}
  ${renderResidueConfirm(diff)}
</section>`
}

function renderCleanupConfirm(item: CleanupItemState): string {
  const prompt = item.prompt
  // `safe === false` covers both a coarse cleanup record (no file digests to compare, X may be 0)
  // and a verified mismatch: both need the second warning before a local deletion.
  const secondWarning = prompt.newOrModifiedCount > 0 || !prompt.safe
    ? prompt.coarse
      ? `<p class="bs-cleanup-second-warn" role="alert">含 ${prompt.localFileCount} 个本机文件（该清理记录为粗略记录，无法逐文件比对），删除后无法通过 bot-sync 恢复</p>`
      : `<p class="bs-cleanup-second-warn" role="alert">含 ${prompt.newOrModifiedCount} 个本机新增/修改文件，删除后无法通过 bot-sync 恢复</p>`
    : ''
  return `<div class="bs-confirm bs-confirm-danger bs-cleanup-confirm" role="region" aria-label="确认清理本机旧副本">
  <p class="bs-confirm-title">确认清理本机旧副本 <code class="bs-mono">${esc(prompt.path)}</code>（${prompt.localFileCount} 个文件）？</p>
  <p class="bs-hint">仅删除本机文件；云端仓库不会受影响。</p>
  ${secondWarning}
  <label class="bs-check bs-check-inline"><input type="checkbox" data-action="cleanup-confirmed" data-path="${esc(prompt.path)}" data-focus-key="cleanup-confirmed:${esc(prompt.path)}"${item.confirmed ? ' checked' : ''}${item.submitting ? ' disabled' : ''}> 我已确认清理本机旧副本</label>
  <div class="bs-form-actions">
    <button type="button" class="bs-btn bs-btn-sm bs-btn-danger" data-action="cleanup-confirm" data-path="${esc(prompt.path)}"${item.confirmed && !item.submitting ? '' : ' disabled'}>${item.submitting ? '正在清理…' : '确认清理本机旧副本'}</button>
    <button type="button" class="bs-btn bs-btn-sm" data-action="cleanup-cancel" data-path="${esc(prompt.path)}"${item.submitting ? ' disabled' : ''}>取消</button>
  </div>
</div>`
}

function renderCleanupCard(item: CleanupItemState): string {
  const prompt = item.prompt
  const X = prompt.newOrModifiedCount
  const Y = prompt.localFileCount
  const title = prompt.safe
    ? '云端已清理该路径，本机副本与清理时一致'
    : prompt.coarse
      ? '云端已清理该路径，本机旧副本无法逐文件比对'
      : '云端已清理该路径，本机包含新增或修改过的文件'
  const meta = `<p class="bs-hint">路径 <code class="bs-mono">${esc(prompt.path)}</code> · 清理时间 ${esc(formatIsoDateTime(prompt.cleanedAt))}</p>`
  const body = prompt.safe
    ? `<p>云端仓库已清理 <code class="bs-mono">${esc(prompt.path)}</code> 的旧副本；本机还剩 <strong>${Y}</strong> 个文件，与清理时完全一致，可清理本机旧副本，或保留本机文件（不再提示）。</p>`
    : prompt.coarse
      ? `<p class="bs-cleanup-warn-text">本机共 ${Y} 个文件（该清理记录为粗略记录，无法逐文件比对，请谨慎处理）</p><p>清理本机旧副本会删除这 ${Y} 个文件，且无法通过 bot-sync 恢复。</p>`
      : `<p class="bs-cleanup-warn-text">包含 ${X} 个本机新增或修改过的文件（共 ${Y} 个文件）</p><p>清理本机旧副本会删除这 ${Y} 个文件，且无法通过 bot-sync 恢复。</p>`
  const confirm = item.confirming ? renderCleanupConfirm(item) : ''
  const error = item.error ? `<p class="bs-field-error" role="alert">${esc(item.error)}</p>` : ''
  return `<article class="bs-cleanup-card bs-cleanup-card-${prompt.safe ? 'safe' : 'warn'}">
  ${callout(prompt.safe ? 'success' : 'warning', title, `${meta}${body}`)}
  <div class="bs-cleanup-actions">
    <button type="button" class="bs-btn bs-btn-sm bs-btn-danger" data-action="cleanup-clean-open" data-path="${esc(prompt.path)}"${item.submitting ? ' disabled' : ''}>清理本机旧副本</button>
    <button type="button" class="bs-btn bs-btn-sm" data-action="cleanup-keep" data-path="${esc(prompt.path)}"${item.submitting ? ' disabled' : ''}>保留本机文件（不再提示）</button>
  </div>
  ${confirm}
  ${error}
</article>`
}

function renderCleanupSection(diff: DiffState): string {
  const cleanup = diff.cleanup
  if (!cleanup.available || cleanup.items.length === 0) return ''
  const cards = cleanup.items.map((item) => renderCleanupCard(item)).join('')
  return `<section class="bs-cleanup" aria-label="本机旧副本清理提示">
  <div class="bs-cleanup-head">
    <span class="bs-meta-label">云端已清理的本机旧副本</span>
    <span class="bs-hint">${cleanup.items.length} 项待决定</span>
  </div>
  ${cards}
</section>`
}

function renderFilesTab(diff: DiffState): string {
  const chips = FILE_CATEGORIES.map((category) => {
    const on = diff.files.category === category
    return `<button type="button" class="bs-chip${on ? ' bs-chip-on' : ''}" data-action="file-category" data-category="${category}" aria-pressed="${on ? 'true' : 'false'}">${esc(CATEGORY_LABELS[category])}</button>`
  }).join('')
  const rows = diff.files.items.map((item) => renderFileRow(diff, item)).join('')
  const from = diff.files.total === 0 ? 0 : diff.files.offset + 1
  const to = diff.files.offset + diff.files.items.length
  const hasPrev = diff.files.offset > 0
  const hasNext = to < diff.files.total
  const pager =
    diff.files.total > diff.files.limit
      ? `<div class="bs-pager">
  <button type="button" class="bs-btn bs-btn-sm" data-action="file-page" data-offset="${Math.max(0, diff.files.offset - diff.files.limit)}"${hasPrev && !diff.files.loading ? '' : ' disabled'}>上一页</button>
  <span class="bs-hint">共 ${diff.files.total} 项，当前显示 ${from}–${to} 项</span>
  <button type="button" class="bs-btn bs-btn-sm" data-action="file-page" data-offset="${diff.files.offset + diff.files.limit}"${hasNext && !diff.files.loading ? '' : ' disabled'}>下一页</button>
</div>`
      : `<p class="bs-hint">共 ${diff.files.total} 项，当前显示 ${from}–${to} 项</p>`
  const empty =
    diff.files.items.length === 0 && !diff.files.loading
      ? `<div class="bs-empty"><p class="bs-empty-title">没有匹配的文件差异</p><p class="bs-muted">调整分类或路径搜索关键词。</p></div>`
      : ''
  return `${renderScopeSection(diff)}
${renderResidueSection(diff)}
${renderCleanupSection(diff)}
<div class="bs-file-filters">
  <div class="bs-chips" role="group" aria-label="文件分类">${chips}</div>
  <input class="bs-input bs-search" type="search" placeholder="按路径搜索" aria-label="按路径搜索" value="${esc(diff.files.query)}" data-action="file-search" data-focus-key="file-search" autocomplete="off" spellcheck="false">
</div>
${pager}
${diff.files.loading ? renderSkeleton(3) : ''}
<section class="bs-file-list" aria-label="文件差异">${rows}</section>
${empty}
${diff.files.total > diff.files.limit ? pager : ''}
${renderUnsyncedSection(diff)}`
}

function renderMetaTab(diff: DiffState): string {
  const rows =
    diff.meta.items.length === 0
      ? `<div class="bs-empty"><p class="bs-empty-title">元数据双端一致</p><p class="bs-muted">agent、模型、itemsStale 与 lookAround 均无差异。</p></div>`
      : diff.meta.items
          .map((item) => {
            const localText = metaValueText(item.localValue)
            const remoteText = metaValueText(item.remoteValue)
            const direction = diff.meta.choices[item.field] ?? 'skip'
            const localFlags: string[] = []
            if (item.localSource === 'agent-default') {
              localFlags.push(badge('info', `跟随 ${item.localAgent || 'Agent'} 默认`))
            }
            return `<article class="bs-meta-row">
  <div class="bs-meta-head">
    <span class="bs-meta-label">${esc(item.label)}</span>
    ${badge('warning', '需重启')}
    ${renderSegment('meta-direction', 'meta', item.field, direction)}
  </div>
  <div class="bs-meta-cols">
    ${renderMetaSide({
      side: 'local',
      title: '本机',
      body: `<pre class="bs-value" title="${esc(localText)}">${esc(localText)}</pre>`,
      state: sideStateOf(direction, 'local'),
      flags: localFlags,
    })}
    ${renderMetaSide({
      side: 'remote',
      title: '远端',
      body: `<pre class="bs-value" title="${esc(remoteText)}">${esc(remoteText)}</pre>`,
      state: sideStateOf(direction, 'remote'),
    })}
  </div>
</article>`
          })
          .join('')
  return `${rows}${renderAvatarSection(diff)}`
}

function renderAvatarPane(diff: DiffState, side: 'local' | 'remote', avatar: AvatarDescriptor): string {
  const url = diff.avatar.urls[side]
  const loading = diff.avatar.loading[side]
  const error = diff.avatar.errors[side]
  let media: string
  if (url) {
    media = `<img class="bs-avatar bs-avatar-lg bs-avatar-photo" src="${esc(url)}" alt="${side === 'local' ? '本机' : '远端'}头像预览">`
  } else if (avatar.kind === 'upload' || avatar.kind === 'mascot') {
    // Nothing loaded yet: keep the round badge, with the reason when the picture cannot come.
    media = loading
      ? `<div class="bs-avatar-img bs-avatar-placeholder">加载中…</div>`
      : error
        ? `<div class="bs-avatar-img bs-avatar-placeholder">预览不可用</div>`
        : renderAvatarBadge(avatar, 'lg')
  } else {
    media = renderAvatarBadge(avatar, 'lg')
  }
  return `<div class="bs-avatar-pane">
  <p class="bs-meta-side-title">${side === 'local' ? '本机' : '远端'}</p>
  <div class="bs-avatar-frame">${media}</div>
  <p class="bs-hint bs-truncate" title="${esc(renderAvatarMeta(avatar))}">${esc(renderAvatarMeta(avatar))}</p>
</div>`
}

function renderAvatarSection(diff: DiffState): string {
  const changed = diff.avatar.changed
  return `<section class="bs-avatar-section">
  <div class="bs-meta-head">
    <span class="bs-meta-label">头像</span>
    ${changed ? badge('warning', '有差异') : badge('success', '一致')}
    ${renderSegment('avatar-direction', 'avatar', 'avatar', diff.avatar.choice)}
  </div>
  <div class="bs-avatar-compare">
    ${renderAvatarPane(diff, 'local', diff.avatar.local)}
    ${renderAvatarPane(diff, 'remote', diff.avatar.remote)}
  </div>
  <p class="bs-hint">头像改动属于冷生效：进入待重启队列，重启后由 Orca 递增 avatarRevision 生效。</p>
</section>`
}

const WARNING_LABELS: Record<McpWarning['kind'], string> = {
  'platform-abs-path': '跨平台绝对路径',
  'magpie-unresolved': 'Magpie 端口未解析',
}

/**
 * The HTTP MCP servers this machine can carry request headers for. It lists every one of them, not
 * only the ones with a diff, so a header can be added, changed or cleared at any time.
 */
function renderSyncHeadersSection(diff: DiffState): string {
  if (diff.mcp.localHttpServers.length === 0) return ''
  const items = diff.mcp.localHttpServers
    .map((server) => {
      const count = Object.keys(server.headers).length
      const tone: BadgeTone = count > 0 ? 'success' : server.hasLocalCredential ? 'info' : 'muted'
      const text = count > 0 ? `已同步 ${count} 项` : server.hasLocalCredential ? '本机已有凭据' : '未配置'
      return `<li class="bs-sync-header">
  <div class="bs-sync-header-main">
    <code class="bs-mono bs-truncate" title="${esc(server.serverName)}">${esc(server.serverName)}</code>
    <span class="bs-hint bs-truncate" title="${esc(server.url)}">${esc(server.url)}</span>
  </div>
  ${badge(tone, text)}
  <button type="button" class="bs-btn bs-btn-sm" data-action="headers-open" data-id="${esc(server.serverName)}" data-focus-key="headers-open:diff:${esc(server.serverName)}">管理请求头</button>
</li>`
    })
    .join('')
  return `<section class="bs-sync-headers" aria-label="HTTP MCP 同步请求头">
  <div class="bs-sync-headers-head">
    <span class="bs-meta-label">HTTP MCP 同步请求头</span>
    <span class="bs-hint">本机 ${diff.mcp.localHttpServers.length} 个 HTTP MCP</span>
  </div>
  <ul class="bs-sync-header-list">${items}</ul>
</section>`
}

function renderMcpTab(diff: DiffState): string {
  const magpie = diff.mcp.magpie
  const magpieBlock = magpie.found
    ? callout(
        'success',
        'Magpie 端口已就绪',
        `<p>本机还原地址：<code class="bs-mono">${esc(magpie.baseUrl ?? '—')}</code>（探测来源 ${esc(magpie.source)}）</p>`,
      )
    : callout(
        'warning',
        '未探测到本机 Magpie 端口',
        `<p>${esc(magpie.warning ?? '同步时无法把 magpie:// 逻辑地址还原成本机端口。')}</p>
  <label class="bs-field">
    <span class="bs-label">手动指定 Magpie 端口</span>
    <input class="bs-input bs-input-mono" type="number" min="1" max="65535" inputmode="numeric" value="${esc(diff.mcp.manualPort)}" data-action="manual-port" data-focus-key="manual-port" placeholder="输入端口，如 43123">
  </label>
  <p class="bs-hint">留空则跳过 MCP 的远端→本机还原，不会写入裸 magpie:// 地址。</p>`,
      )
  if (diff.mcp.items.length === 0) {
    return `${magpieBlock}${renderSyncHeadersSection(diff)}<div class="bs-empty"><p class="bs-empty-title">MCP 工具双端一致</p><p class="bs-muted">没有需要同步的 MCP Server。</p></div>`
  }
  const cards = diff.mcp.items
    .map((item) => {
      const warnings = item.warnings
        .map(
          (warning) =>
            `<li class="bs-warning bs-warning-warning"><strong>${esc(WARNING_LABELS[warning.kind] ?? warning.kind)}</strong>${warning.field ? `（${esc(warning.field)}）` : ''}：${esc(warning.detail)}</li>`,
        )
        .join('')
      const direction = diff.mcp.choices[item.serverName] ?? 'skip'
      return `<article class="bs-mcp">
  <div class="bs-mcp-head">
    <code class="bs-mono bs-truncate" title="${esc(item.serverName)}">${esc(item.serverName)}</code>
    ${badge(CHANGE_TONES[item.change] ?? 'muted', CHANGE_LABELS[item.change] ?? item.change)}
    ${renderSegment('direction', 'mcp', item.serverName, direction)}
  </div>
  <div class="bs-meta-cols">
    ${renderMetaSide({
      side: 'local',
      title: '本机逻辑配置',
      body: `<pre class="bs-value">${esc(jsonText(item.localLogical))}</pre>`,
      state: sideStateOf(direction, 'local'),
    })}
    ${renderMetaSide({
      side: 'remote',
      title: '远端逻辑配置',
      body: `<pre class="bs-value">${esc(jsonText(item.remoteLogical))}</pre>`,
      state: sideStateOf(direction, 'remote'),
    })}
  </div>
  <div class="bs-meta-side"><p class="bs-meta-side-title">目标机还原预览</p><pre class="bs-value">${esc(jsonText(item.resolvedRemotePreview))}</pre></div>
  ${warnings ? `<ul class="bs-warnings">${warnings}</ul>` : ''}
</article>`
    })
    .join('')
  return `${magpieBlock}${renderSyncHeadersSection(diff)}${cards}`
}

function renderDiffBody(diff: DiffState): string {
  switch (diff.tab) {
    case 'soul':
      return renderSoulTab(diff)
    case 'files':
      return renderFilesTab(diff)
    case 'meta':
      return renderMetaTab(diff)
    default:
      return renderMcpTab(diff)
  }
}

function renderDiffView(state: PanelState): string {
  const diff = state.diff
  if (!diff) return renderListView(state)
  const counts = selectDiffTabCounts(diff)
  const tabs = DIFF_TABS.map((tab) => {
    const on = diff.tab === tab
    return `<button type="button" class="bs-tab${on ? ' bs-tab-on' : ''}" role="tab" id="bs-tab-${tab}" aria-selected="${on ? 'true' : 'false'}" aria-controls="bs-tabpanel" data-action="tab" data-tab="${tab}">${esc(TAB_LABELS[tab])} <span class="bs-tab-count">${counts[tab]}</span></button>`
  }).join('')
  const gate = selectSubmitGate(state)
  const summary = selectSelectionSummary(diff)
  const disabledReason = gate.ok ? '' : gate.reason
  return `<main class="bs-app">
<header class="bs-topbar bs-diff-top">
  <button type="button" class="bs-btn bs-btn-sm bs-btn-ghost" data-action="back">← 返回</button>
  <div class="bs-topbar-main">
    <p class="bs-topbar-title"><span class="bs-bot-name bs-truncate" title="${esc(diff.name)}">${esc(diff.name)}</span></p>
    <p class="bs-topbar-sub bs-truncate" title="${esc(diff.specialty ?? '')}">${esc(diff.specialty ?? '没有一句话定位')}</p>
  </div>
</header>
<div class="bs-body bs-stack">
${renderProgressBar(state)}
${renderError(state)}
<div class="bs-presets" role="group" aria-label="批量预设">
  <button type="button" class="bs-btn bs-btn-sm" data-action="preset" data-preset="remote-to-local">全选远端→本机</button>
  <button type="button" class="bs-btn bs-btn-sm" data-action="preset" data-preset="local-to-remote">全选本机→远端</button>
  <button type="button" class="bs-btn bs-btn-sm" data-action="preset" data-preset="skip">全部跳过</button>
</div>
<p class="bs-hint">预设只作用于当前已加载的差异项。</p>
<div class="bs-tabs" role="tablist" aria-label="差异分类">${tabs}</div>
<section class="bs-tabpanel" id="bs-tabpanel" role="tabpanel" aria-labelledby="bs-tab-${diff.tab}" data-scroll-key="tabpanel">
${renderDiffBody(diff)}
</section>
</div>
<footer class="bs-commit">
  <div class="bs-stats">
    <span class="bs-stat">热生效 <strong>${summary.hot}</strong> 项</span>
    <span class="bs-stat">推送远端 <strong>${summary.push}</strong> 项</span>
    <span class="bs-stat">待重启队列 <strong>${summary.cold}</strong> 项</span>
  </div>
  <button type="button" class="bs-btn bs-btn-primary bs-btn-block" data-action="submit"${gate.ok ? '' : ' disabled'}>${diff.submitting ? '正在应用…' : '应用所选变更'}</button>
  ${disabledReason ? `<p class="bs-hint">${esc(disabledReason)}</p>` : ''}
</footer>
</main>`
}

// ---------------------------------------------------------------- duplicate resolution

/** An ISO timestamp from the worker, shown in the same local format as every other time. */
function formatIsoDateTime(value: string | null | undefined): string {
  if (!value) return '时间未知'
  const ts = Date.parse(value)
  return Number.isFinite(ts) ? formatDateTime(ts) : value
}

function duplicateSideLabel(copy: DuplicateCopySummary): string {
  return copy.side === 'local' ? '本机' : '云端'
}

function renderDuplicateCopyCard(
  state: DuplicateState,
  copy: DuplicateCopySummary,
  summary: DuplicateActionSummary,
  busy: boolean,
  index: number,
): string {
  const keep = copy.copyId === state.selectedKeepId
  const willRemove = copy.side === 'remote' && summary.removeRemoteDirs.includes(copy.path)
  const localKeptNeutral = !keep && copy.side === 'local' && summary.keepSide === 'remote'
  const classes = ['bs-duplicate-card']
  if (keep) classes.push('bs-duplicate-card-keep')
  if (willRemove) classes.push('bs-duplicate-card-remove')
  const disabled = busy ? ' disabled' : ''
  const description = copy.specialty ?? copy.description ?? '没有一句话定位'
  const expanded = state.expandedCopyIds[copy.copyId] === true
  const expandable = description.length > 48 || description.includes('\n')
  const badges: string[] = []
  if (keep) badges.push(badge('success', '选定保留'))
  else if (willRemove) badges.push(badge('danger', '将被清理'))
  else if (localKeptNeutral) badges.push(badge('muted', '本机（保留，稍后对比）'))
  else if (copy.side === 'local') badges.push(badge('muted', '本机同名副本'))
  if (copy.metadataMissing) badges.push(badge('warning', '元数据缺失'))
  const timeTitle = copy.commitSubject ? ` title="最近提交：${esc(copy.commitSubject)}"` : ''
  // The radio's `<label>` covers only the head and description. A `<button>` may not live inside a
  // label, so the expand control and meta text stay siblings while the clickable area keeps its
  // original feel.
  const radioId = `bs-duplicate-radio-${index}`
  return `<div class="${classes.join(' ')}">
  <input id="${radioId}" type="radio" name="duplicate-keep" data-action="duplicate-keep" data-id="${esc(copy.copyId)}"${keep ? ' checked' : ''}${disabled} aria-label="保留${esc(duplicateSideLabel(copy))}副本 ${esc(copy.path)}">
  <div class="bs-duplicate-main">
    <label class="bs-duplicate-hit" for="${radioId}">
      <span class="bs-duplicate-head">
        <span class="bs-duplicate-id">
          <span class="bs-duplicate-side">${esc(duplicateSideLabel(copy))}</span>
          <code class="bs-mono bs-truncate" title="${esc(copy.path)}">${esc(copy.path)}</code>
        </span>
        <span class="bs-duplicate-badges">${badges.join('')}</span>
      </span>
      <span class="bs-duplicate-desc${expanded ? ' bs-duplicate-desc-open' : ''}">${esc(description)}</span>
    </label>
    ${expandable ? `<button type="button" class="bs-btn bs-btn-sm bs-btn-ghost bs-duplicate-expand" data-action="duplicate-expand" data-id="${esc(copy.copyId)}" aria-expanded="${expanded ? 'true' : 'false'}"${disabled}>${expanded ? '收起' : '展开'}</button>` : ''}
    <p class="bs-duplicate-meta">${esc(`${copy.fileCount} 个文件 · ${formatBytes(copy.totalBytes)} · ${copy.mcpSummary}`)} · <span${timeTitle}>参考更新 ${esc(formatIsoDateTime(copy.updatedAt))}</span></p>
    ${copy.metadataMissing ? '<p class="bs-warning bs-warning-warning">元数据缺失，无法自动删除，需手动处理</p>' : ''}
  </div>
</div>`
}

/** The hunk range in the two copies' own language: left copy and right copy, never local/remote. */
function renderCopyHunkRange(hunk: SoulHunk): string {
  const span = (start: number, count: number): string =>
    count > 1 ? `L${start}–${start + count - 1}` : `L${start}`
  return `左侧 ${span(hunk.oldStart, hunk.oldCount)} ↔ 右侧 ${span(hunk.newStart, hunk.newCount)}`
}

function renderCopyLegend(): string {
  return `<div class="bs-diff-legend">
  <span class="bs-legend-item bs-legend-local"><span class="bs-legend-mark" aria-hidden="true">−</span>左侧副本</span>
  <span class="bs-legend-item bs-legend-remote"><span class="bs-legend-mark" aria-hidden="true">+</span>右侧副本</span>
</div>`
}

function renderDuplicateHunks(hunks: readonly SoulHunk[]): string {
  const header = `<div class="bs-line bs-line-cols" aria-hidden="true"><span class="bs-ln">左</span><span class="bs-ln">右</span><span class="bs-mark">±</span><code class="bs-code">内容</code></div>`
  return hunks
    .map(
      (hunk) => `<section class="bs-hunk">
  <div class="bs-hunk-head">
    <code class="bs-hunk-header">${esc(hunk.header)}</code>
    <span class="bs-hunk-range">${esc(renderCopyHunkRange(hunk))}</span>
  </div>
  <div class="bs-diff-lines">${header}${hunk.lines.map(renderDiffLine).join('')}</div>
</section>`,
    )
    .join('')
}

const COPY_DIFF_LABELS: Record<DuplicateFileDiff['status'], { text: string; tone: BadgeTone }> = {
  'only-left': { text: '仅左侧存在', tone: 'info' },
  'only-right': { text: '仅右侧存在', tone: 'success' },
  modified: { text: '双侧差异', tone: 'warning' },
}

function renderDuplicateFileRow(item: DuplicateFileDiff): string {
  const label = COPY_DIFF_LABELS[item.status]
  const sizes: string[] = []
  if (item.leftSize !== undefined) sizes.push(`左侧 ${formatBytes(item.leftSize)}`)
  if (item.rightSize !== undefined) sizes.push(`右侧 ${formatBytes(item.rightSize)}`)
  return `<article class="bs-file">
  <div class="bs-file-head">
    <code class="bs-file-path" title="${esc(item.relPath)}">${esc(item.relPath)}</code>
    <div class="bs-file-meta">
      ${badge(label.tone, label.text)}
      ${item.isBinary ? badge('muted', '二进制') : ''}
      <span class="bs-file-sizes">${esc(sizes.join(' · '))}</span>
    </div>
  </div>
</article>`
}

function renderDuplicateCompare(duplicate: DuplicateState, busy: boolean): string {
  const disabled = busy ? ' disabled' : ''
  const options = (selected: string): string =>
    duplicate.copies
      .map(
        (copy) =>
          `<option value="${esc(copy.copyId)}"${copy.copyId === selected ? ' selected' : ''}>${esc(`${duplicateSideLabel(copy)} · ${copy.path}`)}</option>`,
      )
      .join('')
  const sameCopy = duplicate.leftCopyId === duplicate.rightCopyId
  const compare = duplicate.compare
  const fileCount = compare?.fileDiffs.length ?? 0
  const filesLabel =
    compare && !sameCopy ? `文件清单对比（${fileCount} 项差异）` : '文件清单对比'
  const tabs = `
  <div class="bs-tabs" role="tablist" aria-label="副本对比分类">
    <button type="button" class="bs-tab${duplicate.activeTab === 'soul' ? ' bs-tab-on' : ''}" role="tab" aria-selected="${duplicate.activeTab === 'soul' ? 'true' : 'false'}" data-action="duplicate-tab" data-tab="soul">SOUL.md 逐行差异</button>
    <button type="button" class="bs-tab${duplicate.activeTab === 'files' ? ' bs-tab-on' : ''}" role="tab" aria-selected="${duplicate.activeTab === 'files' ? 'true' : 'false'}" data-action="duplicate-tab" data-tab="files">${esc(filesLabel)}</button>
  </div>`
  let body: string
  if (sameCopy) {
    body = callout(
      'info',
      '请选择两份不同副本进行对比',
      '<p>左右两侧选择了同一份副本，换一份副本即可查看逐行差异与文件清单。</p>',
    )
  } else if (duplicate.compareLoading) {
    body = renderSkeleton(3)
  } else if (duplicate.compareError) {
    body = callout('danger', '副本对比失败', `<p>${esc(duplicate.compareError)}</p>`)
  } else if (!compare) {
    body = renderSkeleton(2)
  } else if (duplicate.activeTab === 'soul') {
    if (compare.soulHunks.length === 0) {
      body = `<div class="bs-empty"><p class="bs-empty-title">SOUL.md 完全一致</p><p class="bs-muted">两份副本的 SOUL.md 逐行一致，没有需要对比的内容。</p></div>`
    } else {
      const truncated =
        compare.soulHunks.length < compare.soulTotalHunks
          ? `，仅展示前 ${compare.soulHunks.length} 个`
          : ''
      body = `${renderCopyLegend()}<p class="bs-hint">共 ${compare.soulTotalHunks} 个差异块${truncated}</p>${renderDuplicateHunks(compare.soulHunks)}`
    }
  } else {
    const avatarLine = `<p class="bs-hint">头像：${compare.avatarDiff.changed ? '有差异（头像、颜色或服装不同）' : '一致'}</p>`
    body =
      compare.fileDiffs.length === 0
        ? `${avatarLine}<div class="bs-empty"><p class="bs-empty-title">文件清单一致</p><p class="bs-muted">两份副本的普通文件清单与内容均一致。</p></div>`
        : `${avatarLine}<p class="bs-hint">共 ${compare.fileDiffs.length} 项差异</p>${compare.fileDiffs.map(renderDuplicateFileRow).join('')}`
  }
  return `<section class="bs-duplicate-compare" aria-labelledby="bs-duplicate-compare-title">
  <div class="bs-duplicate-compare-head">
    <h2 class="bs-section-title" id="bs-duplicate-compare-title">任意两副本对比</h2>
    <div class="bs-duplicate-selects">
      <select class="bs-duplicate-select" data-action="duplicate-select" data-side="left" aria-label="左侧对比副本"${disabled}>${options(duplicate.leftCopyId)}</select>
      <span class="bs-hint">对比</span>
      <select class="bs-duplicate-select" data-action="duplicate-select" data-side="right" aria-label="右侧对比副本"${disabled}>${options(duplicate.rightCopyId)}</select>
    </div>
  </div>
  ${tabs}
  <div class="bs-duplicate-tabpanel" role="tabpanel">${body}</div>
</section>`
}

function renderDuplicateActionText(summary: DuplicateActionSummary): string {
  const code = (value: string): string =>
    `<code class="bs-mono" title="${esc(value)}">${esc(value)}</code>`
  if (summary.kind === 'no-keep') return '请选择要保留的副本'
  const keep = code(summary.keepPath ?? '—')
  if (summary.kind === 'no-remotes') {
    return summary.keepSide === 'local'
      ? `已选择保留本机 ${keep}，但当前没有多余云端副本可清理。`
      : `已选择保留云端 ${keep}，但当前没有其他云端副本可清理。`
  }
  const dirs = summary.removeRemoteDirs.map(code).join('、')
  if (summary.kind === 'keep-remote') {
    return `保留云端 ${keep}，清理其余 ${summary.removableCount} 个云端副本（${dirs}），随后自动进入同步对比页决定是否覆盖本机`
  }
  if (summary.kind === 'keep-remote-cloud-only') {
    return `保留云端 ${keep}，清理其余 ${summary.removableCount} 个云端副本（${dirs}），随后返回列表页`
  }
  if (summary.kind === 'keep-remote-multi-local') {
    return `保留云端 ${keep}，清理其余 ${summary.removableCount} 个云端副本（${dirs}），随后返回列表页；本机尚存 ${summary.localCount} 个同名副本，仍需手动清理`
  }
  const localNote =
    summary.localCount > 1
      ? `随后返回列表页；本机尚存 ${summary.localCount} 个同名副本，仍需手动清理`
      : '随后返回列表页可重新发布同步'
  return `保留本机 ${keep}，清理云端 ${summary.removableCount} 个多余副本（${dirs}），${localNote}`
}

function renderDuplicateCommitBar(state: PanelState, duplicate: DuplicateState): string {
  const busy = selectDuplicateBusy(state)
  const gate = selectDuplicateSubmitGate(state)
  const summary = selectDuplicateActionSummary(state)
  const errorBlock = duplicate.error
    ? callout(
        'danger',
        '清理失败',
        `<p class="bs-error-message">${esc(duplicate.error)}</p><p class="bs-hint">${
          duplicate.errorRolledBack
            ? '已自动撤回本次本地提交，远端仓库未受影响，可稍后重试。'
            : '未能确认本地提交已撤回，请先刷新确认远端与本地缓存状态，再决定是否重试。'
        }</p>`,
      )
    : ''
  const label = duplicate.submitting
    ? '正在清理多余云端副本并推送…'
    : `确认清理 ${summary.removableCount} 个云端副本`
  const reason = !busy && gate.reason ? `<p class="bs-hint">${esc(gate.reason)}</p>` : ''
  return `<footer class="bs-commit bs-duplicate-commit">
${errorBlock}
${renderProgressBar(state)}
<p class="bs-action-summary" id="bs-duplicate-summary">${renderDuplicateActionText(summary)}</p>
<div class="bs-duplicate-safety"><span class="bs-duplicate-safety-icon" aria-hidden="true">i</span><span>云端删除可在仓库提交历史中找回；若推送失败将自动撤回，不会弄乱仓库。</span></div>
<div class="bs-duplicate-confirm">
  <label class="bs-check bs-check-inline"><input type="checkbox" data-action="duplicate-confirmed" data-focus-key="duplicate-confirmed"${duplicate.confirmed ? ' checked' : ''}${busy ? ' disabled' : ''}> 我已确认保留项与待清理云端副本</label>
  <button type="button" class="bs-btn bs-btn-danger" data-action="duplicate-confirm"${gate.ok ? '' : ' disabled'}>${esc(label)}</button>
</div>
${reason}
</footer>`
}

function renderDuplicateView(state: PanelState): string {
  const duplicate = state.duplicate
  if (!duplicate) return renderListView(state)
  const summary = selectDuplicateActionSummary(state)
  const busy = selectDuplicateBusy(state)
  const stats = duplicate.loading
    ? '正在读取同名副本…'
    : `检测到 ${duplicate.copies.length} 个同名副本：本机 ${duplicate.localCount} 个 · 云端 ${duplicate.remoteCount} 个`
  const localWarning =
    !duplicate.loading && duplicate.localCount > 1
      ? callout(
          'warning',
          '本机存在多个同名副本',
          `<p>检测到本机存在 ${duplicate.localCount} 个同名副本。云端多余副本可立即清理；若需清理本机多余副本，删除后需安全重启 Orca 生效。</p>`,
        )
      : ''
  const content = duplicate.loading
    ? renderSkeleton(4)
    : duplicate.loadError
      ? `<div class="bs-stack">${callout('danger', '无法读取重名冲突', `<p>${esc(duplicate.loadError)}</p>`)}<div class="bs-form-actions"><button type="button" class="bs-btn bs-btn-sm" data-action="duplicate-reload">重试</button></div></div>`
      : `${localWarning}<section class="bs-duplicate-section" aria-labelledby="bs-duplicate-select-title">
  <div class="bs-duplicate-section-head">
    <h2 class="bs-section-title" id="bs-duplicate-select-title">选择要保留的副本</h2>
    <span class="bs-hint">时间仅供参考，建议结合下方差异对比确认</span>
  </div>
  <div class="bs-duplicate-list${duplicate.copies.length >= 4 ? ' bs-duplicate-list-scroll' : ''}" role="radiogroup" aria-label="选择要保留的副本">${duplicate.copies.map((copy, index) => renderDuplicateCopyCard(duplicate, copy, summary, busy, index)).join('')}</div>
</section>
${renderDuplicateCompare(duplicate, busy)}`
  return `<main class="bs-app bs-duplicate-app">
<header class="bs-topbar bs-duplicate-top">
  <button type="button" class="bs-btn bs-btn-sm bs-btn-ghost" data-action="duplicate-back"${busy ? ' disabled' : ''}>← 返回列表</button>
  <span class="bs-topbar-divider" aria-hidden="true"></span>
  <div class="bs-topbar-main">
    <p class="bs-topbar-title"><span class="bs-bot-name bs-truncate" title="${esc(duplicate.name)}">${esc(duplicate.name)}</span>${badge('danger', '重名冲突')}</p>
  </div>
  <p class="bs-duplicate-stats">${esc(stats)}</p>
</header>
<div class="bs-body bs-stack">
${content}
</div>
${renderDuplicateCommitBar(state, duplicate)}
</main>`
}

function renderRestartModal(state: PanelState): string {
  if (!state.restart.open) return ''
  const ops = state.pendingOps
    .map(
      (op) => `<li class="bs-op">
  <div class="bs-op-main">
    <p class="bs-op-title">${badge(op.kind === 'delete-bot' ? 'danger' : 'warning', PENDING_KIND_LABELS[op.kind] ?? op.kind)}<span class="bs-bot-name">${esc(op.botName)}</span></p>
    <p class="bs-op-folder"><code class="bs-mono bs-truncate" title="${esc(op.targetFolder)}">${esc(op.targetFolder)}</code></p>
    <p class="bs-hint">${esc(op.summary)}</p>
  </div>
  <button type="button" class="bs-btn bs-btn-sm" data-action="cancel-op" data-op="${esc(op.id)}"${state.restart.launching ? ' disabled' : ''}>撤销</button>
</li>`,
    )
    .join('')
  const message = state.restart.message
    ? callout('danger', '安全重启未能启动', `<p>${esc(state.restart.message)}</p>`)
    : ''
  return `<div class="bs-modal" role="dialog" aria-modal="true" aria-labelledby="bs-restart-title" tabindex="-1">
  <div class="bs-modal-card">
    <header class="bs-modal-head">
      <h2 class="bs-modal-title" id="bs-restart-title">待应用变更 · ${state.pendingOps.length} 项</h2>
      <button type="button" class="bs-icon-btn" data-action="restart-close" data-autofocus="true" aria-label="关闭">✕</button>
    </header>
    <div class="bs-modal-body">
      <ul class="bs-ops">${ops}</ul>
      ${callout(
        'danger',
        '安全重启的影响',
        '<p>安全重启会优雅关闭 Orca（正在运行的 Agent 与终端会被中断），自动备份 <code class="bs-mono">profile-state.db</code> 并原子应用以上变更，然后重新打开 Orca。</p><p class="bs-hint">若 Orca 未在超时内退出，helper 会中止且不修改任何数据。</p>',
      )}
      ${message}
    </div>
    <footer class="bs-modal-actions">
      <label class="bs-check bs-check-inline"><input type="checkbox" data-action="restart-confirmed" data-focus-key="restart-confirmed"${state.restart.confirmed ? ' checked' : ''}${state.restart.launching ? ' disabled' : ''}> 我已知晓上述影响</label>
      <div class="bs-form-actions">
        <button type="button" class="bs-btn" data-action="restart-close"${state.restart.launching ? ' disabled' : ''}>取消</button>
        <button type="button" class="bs-btn bs-btn-danger" data-action="restart-confirm"${state.restart.confirmed && !state.restart.launching ? '' : ' disabled'}>${state.restart.launching ? '正在启动…' : '我已知晓，立即安全重启并应用'}</button>
      </div>
    </footer>
  </div>
</div>`
}

function renderHeaderRow(row: HeaderRow, error: HeaderRowError, index: number): string {
  const nameError = error.key ? `<p class="bs-field-error" role="alert">${esc(error.key)}</p>` : ''
  const valueError = error.value ? `<p class="bs-field-error" role="alert">${esc(error.value)}</p>` : ''
  return `<li class="bs-header-row">
  <div class="bs-header-fields">
    <label class="bs-field">
      <span class="bs-label">名称</span>
      <input class="bs-input bs-input-mono${error.key ? ' bs-input-invalid' : ''}" type="text" value="${esc(row.key)}" placeholder="Authorization" data-action="header-key" data-index="${index}" data-focus-key="header-key-${index}" autocomplete="off" spellcheck="false" aria-label="请求头名称">
      ${nameError}
    </label>
    <label class="bs-field">
      <span class="bs-label">值</span>
      <div class="bs-header-value">
        <input class="bs-input bs-input-mono${error.value ? ' bs-input-invalid' : ''}" type="${row.reveal ? 'text' : 'password'}" value="${esc(row.value)}" placeholder="Bearer …" data-action="header-value" data-index="${index}" data-focus-key="header-value-${index}" autocomplete="off" spellcheck="false" aria-label="请求头值">
        <button type="button" class="bs-btn bs-btn-sm bs-btn-ghost" data-action="header-reveal" data-index="${index}" data-focus-key="header-reveal-${index}" aria-pressed="${row.reveal ? 'true' : 'false'}">${row.reveal ? '隐藏' : '显示'}</button>
      </div>
      ${valueError}
    </label>
  </div>
  <button type="button" class="bs-icon-btn" data-action="header-remove" data-index="${index}" aria-label="删除第 ${index + 1} 条请求头">✕</button>
</li>`
}

/**
 * The request-header editor. It is the only place a header can be added, changed or cleared, because
 * Orca itself only shows the imported result and this plugin has to know what to publish.
 */
function renderHeadersModal(state: PanelState): string {
  const sync = state.syncHeaders
  if (!sync.open) return ''
  const validation = validateHeaderRows(sync.rows)
  const active = selectActiveHeaderServer(state)
  const title = active ? `同步请求头 · ${active.serverName}` : '同步请求头'
  const switcher =
    sync.servers.length > 1
      ? `<div class="bs-chips" role="group" aria-label="选择 MCP Server">${sync.servers
          .map((server) => {
            const on = server.serverName === sync.activeServer
            return `<button type="button" class="bs-chip${on ? ' bs-chip-on' : ''}" data-action="headers-select" data-id="${esc(server.serverName)}" aria-pressed="${on ? 'true' : 'false'}">${esc(server.serverName)} <span class="bs-chip-count">${Object.keys(server.headers).length}</span></button>`
          })
          .join('')}</div>${
          selectHeadersDirty(state) ? '<p class="bs-hint">切换 MCP Server 会丢弃当前未保存的修改。</p>' : ''
        }`
      : ''
  const rows = sync.rows
    .map((row, index) =>
      renderHeaderRow(row, validation.errors[index] ?? { key: null, value: null }, index),
    )
    .join('')
  const body = sync.loading
    ? renderSkeleton(3)
    : sync.servers.length === 0
      ? `<div class="bs-empty"><p class="bs-empty-title">这个 Bot 还没有 HTTP MCP</p><p class="bs-muted">只有基于 URL 的 MCP Server 支持同步请求头；命令行 Server 的凭据放在 <code class="bs-mono">env</code> 里。</p></div>`
      : `${rows.length === 0 ? '<p class="bs-hint">这个 Server 还没有请求头。添加后会随 Bot 一起同步到其他设备。</p>' : ''}<ul class="bs-header-rows">${rows}</ul>
<div class="bs-form-actions"><button type="button" class="bs-btn bs-btn-sm" data-action="headers-add"${sync.saving ? ' disabled' : ''}>+ 添加请求头</button></div>
${validation.formError ? `<p class="bs-field-error" role="alert">${esc(validation.formError)}</p>` : ''}`
  const message = sync.message ? callout('danger', '无法保存请求头', `<p>${esc(sync.message)}</p>`) : ''
  const saveDisabled = sync.saving || sync.servers.length === 0 || !validation.valid
  return `<div class="bs-modal" role="dialog" aria-modal="true" aria-labelledby="bs-headers-title" aria-describedby="bs-headers-safety" tabindex="-1">
  <div class="bs-modal-card bs-modal-card-wide">
    <header class="bs-modal-head">
      <h2 class="bs-modal-title" id="bs-headers-title">${esc(title)}</h2>
      <button type="button" class="bs-icon-btn" data-action="headers-close" data-autofocus="true" aria-label="关闭"${sync.saving ? ' disabled' : ''}>✕</button>
    </header>
    <div class="bs-modal-body">
      <p class="bs-hint">Bot：${esc(sync.botName || '—')}</p>
      ${switcher}
      ${callout(
        'warning',
        '明文同步提示',
        '<p>此请求头将明文同步至私有仓库，并在保存及拉取到其他设备时自动写入 Orca 导入本机凭据库；请确保同步仓库为私有仓库。</p>',
        'bs-headers-safety',
      )}
      ${message}
      ${body}
    </div>
    <footer class="bs-modal-actions">
      <div class="bs-form-actions">
        <button type="button" class="bs-btn" data-action="headers-close"${sync.saving ? ' disabled' : ''}>取消</button>
        <button type="button" class="bs-btn bs-btn-primary" data-action="headers-save"${saveDisabled ? ' disabled' : ''}>${sync.saving ? '正在保存…' : '保存'}</button>
      </div>
    </footer>
  </div>
</div>`
}

function renderToast(state: PanelState): string {
  const notice = state.notice
  if (!notice) return ''
  return `<div class="bs-toast bs-toast-${notice.tone}" role="status">
  <span class="bs-toast-text">${esc(notice.text)}</span>
  <button type="button" class="bs-icon-btn" data-action="notice-close" aria-label="关闭提示">✕</button>
</div>`
}

function renderSkeleton(rows: number): string {
  let out = '<div class="bs-skeleton" aria-hidden="true">'
  for (let index = 0; index < rows; index += 1) out += '<div class="bs-skeleton-row"></div>'
  return `${out}</div>`
}

function renderLoading(): string {
  return `<main class="bs-app"><div class="bs-body bs-stack">
  <p class="bs-title">Bot 同步管理</p>
  <p class="bs-muted" aria-live="polite">正在读取同步状态…</p>
  ${renderSkeleton(4)}
</div></main>`
}

function renderFatal(state: PanelState): string {
  return `<main class="bs-app"><div class="bs-body bs-stack">
  <p class="bs-title">Bot 同步管理</p>
  ${callout('danger', '无法读取同步状态', `<p>${esc(state.fatal ?? '未知错误')}</p>`)}
  <div class="bs-form-actions"><button type="button" class="bs-btn bs-btn-primary" data-action="reload">重新加载</button></div>
</div></main>`
}

export function renderPanel(state: PanelState): string {
  if (state.phase === 'loading') return `${renderLoading()}${renderToast(state)}`
  if (state.phase === 'failed') return `${renderFatal(state)}${renderToast(state)}`
  const body =
    !state.configured || state.view === 'onboarding'
      ? renderOnboarding(state)
      : state.view === 'diff'
        ? renderDiffView(state)
        : state.view === 'duplicate'
          ? renderDuplicateView(state)
          : renderListView(state)
  return `${body}${renderRestartModal(state)}${renderHeadersModal(state)}${renderToast(state)}`
}
