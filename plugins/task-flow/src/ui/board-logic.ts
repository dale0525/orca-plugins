// Pure, DOM-free helpers the board relies on: done-lane pagination, the「完成收尾」button label,
// cleanup-progress formatting / sanitising and the loading-state labels. Keeping them here (not
// inline in the editor) makes every decision unit-testable without a browser.
import { escapeHtml } from './format.ts'
import {
  type BoardCard,
  type CleanupProgress,
  type CleanupProgressItem,
  type CleanupState,
  type LaneId,
  type Snapshot,
  type WatchdogView,
} from '../protocol.ts'

/** First screen of「已完成」and each「加载更多」step. */
export const DONE_PAGE_SIZE = 10

export type DonePage<T> = {
  visible: T[]
  total: number
  loaded: number
  remaining: number
  hasMore: boolean
  nextLimit: number
}

/**
 * The「已完成」cards for the current filter, newest-updated first, sliced to `limit`. The badge count
 * is `total` (the full filtered set), never the visible slice, so it stays accurate while only a page
 * is rendered.
 */
export function paginateDoneCards<T extends { updatedAt: number }>(
  cards: readonly T[],
  limit: number,
  pageSize: number = DONE_PAGE_SIZE,
): DonePage<T> {
  const sorted = [...cards].sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
  const safeLimit = Math.max(0, limit)
  const visible = sorted.slice(0, safeLimit)
  const total = sorted.length
  const loaded = visible.length
  const remaining = Math.max(0, total - loaded)
  return {
    visible,
    total,
    loaded,
    remaining,
    hasMore: remaining > 0,
    nextLimit: safeLimit + pageSize,
  }
}

/**「加载更多（剩余 X 条）· 已加载/总数」— always names both the rest and the loaded/total. */
export function loadMoreLabel(loaded: number, total: number): string {
  const remaining = Math.max(0, total - loaded)
  return `加载更多（剩余 ${remaining} 条）· ${loaded}/${total}`
}

/**
 * Whether a scroll position is close enough to the bottom to preload the next page. A column with no
 * overflow (scrollHeight <= clientHeight) never triggers, so a short list cannot loop.
 */
export function shouldLoadMoreOnScroll(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  threshold = 120,
): boolean {
  if (scrollHeight <= clientHeight) return false
  return scrollHeight - (scrollTop + clientHeight) <= threshold
}

/** The「✓ 完成收尾」button state: busy disables it and shows「收尾中…」. */
export function finishButtonState(
  moving: ReadonlySet<string>,
  cardId: string,
): { busy: boolean; label: string } {
  const busy = moving.has(cardId)
  return { busy, label: busy ? '收尾中…' : '完成收尾' }
}

/**
 * Whether a card shows its cleanup strip.「已完成」cards always do, and a `blocked` cleanup lands in
 * 「异常阻塞」where the strip must stay visible so its reason and「重试」button are reachable.
 */
export function showsCleanupStrip(lane: LaneId, cleanupState: CleanupState): boolean {
  return lane === 'done' || cleanupState === 'blocked'
}


/* ------------------------------------------------------------------ v0.10.0 cleanup / legacy UI */

/** 通用中文兜底：旧快照的 cleanupMessage 一旦含路径 / 英文裸错 / 裸 chatId 就降级成这句。 */
export const CLEANUP_GENERIC_ERROR = '清理异常'

const LOCAL_PATH_PATTERN =
  /(?:\/(?:Users|Applications|Volumes|private|home|tmp|var|opt|usr|etc)\/[^\s，。；;：:、）)]*)|(?:[A-Za-z]:\\[^\s，。；;：:、）)]*)|(?:\/[\w.@-]+(?:\/[\w.@-]+)+)/g
const CHAT_HANDLE_PATTERN = /(?:orca_session_id:|session:|chat:)[A-Za-z0-9_-]*/gi
const BARE_CHAT_ID_PATTERN = /\b(?:chat|session|ctx)[-_][A-Za-z0-9_-]+\b/gi
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const RAW_COMMAND_ERROR_PATTERN = /Command failed|ENOENT|EACCES|spawn\s|execFile/i
const CJK_PATTERN = /[\u4e00-\u9fff]/

/** 剥掉本机路径、chat handle / 裸 chatId、UUID 与多余空白；不判断是否中文。 */
function stripSensitiveTokens(text: string | null | undefined, chatId?: string): string {
  let cleaned = String(text ?? '').trim()
  if (cleaned === '') return ''
  if (chatId && chatId.trim() !== '') cleaned = cleaned.split(chatId.trim()).join('')
  return cleaned
    .replace(LOCAL_PATH_PATTERN, '')
    .replace(CHAT_HANDLE_PATTERN, '')
    .replace(BARE_CHAT_ID_PATTERN, '')
    .replace(UUID_PATTERN, '')
    .replace(/\s+/g, ' ')
    .replace(/^[：:，,;；\-\s]+/, '')
    .trim()
}

/** 面向用户的展示名（Bot 名 / 会话标题）：去掉敏感 token，但允许英文名字。 */
export function sanitizeCleanupLabel(text: string | null | undefined, chatId?: string): string {
  return stripSensitiveTokens(text, chatId).slice(0, 120)
}

/**
 * 清理原因/提示的纯函数脱敏：去掉本机路径、chat handle / 裸 chatId、UUID 与英文裸错；
 * 若结果为空或没有中文，返回空串（调用方再按场景降级到结构化中文兜底）。
 */
export function sanitizeCleanupReasonText(text: string | null | undefined, chatId?: string): string {
  const cleaned = stripSensitiveTokens(text, chatId)
  if (cleaned === '') return ''
  if (RAW_COMMAND_ERROR_PATTERN.test(cleaned)) return ''
  if (!CJK_PATTERN.test(cleaned)) return ''
  return cleaned.length > 160 ? `${cleaned.slice(0, 159)}…` : cleaned
}

/** 旧快照 `cleanupMessage` 的安全兜底：安全中文保留，否则一律降级为通用中文「清理异常」。 */
export function safeCleanupMessage(message: string | null | undefined, chatId?: string): string {
  return sanitizeCleanupReasonText(message, chatId) || CLEANUP_GENERIC_ERROR
}

/** 卡片收尾进度摘要：「已关 N/M」；没有有效进度时返回空串。 */
export function cleanupProgressSummary(progress?: CleanupProgress | null): string {
  if (!progress) return ''
  const rawTotal = Number(progress.total)
  const itemsTotal = Array.isArray(progress.items) ? progress.items.length : 0
  const total = Number.isFinite(rawTotal) && rawTotal > 0 ? Math.floor(rawTotal) : itemsTotal
  if (total <= 0) return ''
  const rawClosed = Number(progress.closed)
  const closed = Number.isFinite(rawClosed)
    ? Math.max(0, Math.min(total, Math.floor(rawClosed)))
    : 0
  return `已关 ${closed}/${total}`
}

const PROGRESS_STATE_LABEL: Record<CleanupProgressItem['state'], string> = {
  closed: '已关闭',
  pending: '等待关闭',
  looking: '正被查看',
  blocked: '待处理',
  manual: '需人工处理',
  quarantined: '已隔离',
}

const PROGRESS_STATE_REASON: Record<CleanupProgressItem['state'], string> = {
  closed: '',
  pending: '等待关闭',
  looking: '标签页正被查看，切离后自动完成',
  blocked: CLEANUP_GENERIC_ERROR,
  manual: '该会话需人工处理',
  quarantined: '已隔离，暂停自动重试',
}

export type CleanupProgressRow = {
  botName: string
  title: string
  state: CleanupProgressItem['state']
  stateLabel: string
  reasonText: string
  retryable: boolean
}

/** 把 `cleanupProgress.items` 归一成可渲染的行：名字脱敏、原因脱敏、无 chatId 泄漏。 */
export function cleanupProgressRows(progress?: CleanupProgress | null): CleanupProgressRow[] {
  const items = Array.isArray(progress?.items) ? progress.items : []
  return items.slice(0, 20).map((item) => {
    const state = (item?.state ?? 'pending') as CleanupProgressItem['state']
    const botName = sanitizeCleanupLabel(item?.botName, item?.chatId) || '下游会话'
    const rawTitle = sanitizeCleanupLabel(item?.title, item?.chatId)
    const title = rawTitle && rawTitle !== botName ? rawTitle : ''
    const fallbackReason = PROGRESS_STATE_REASON[state] ?? CLEANUP_GENERIC_ERROR
    const reason = sanitizeCleanupReasonText(item?.reasonText, item?.chatId) || fallbackReason
    return {
      botName,
      title,
      state,
      stateLabel: PROGRESS_STATE_LABEL[state] ?? '待处理',
      reasonText: reason,
      retryable: item?.retryable === true,
    }
  })
}

/** 卡片上是否应展示「一键重试」：结构化逐项 retryable / looking，或旧 cleanupIssues 可重试。 */
export function hasRetryableCleanup(
  card: Pick<BoardCard, 'cleanupIssues' | 'cleanupProgress'>,
): boolean {
  const rows = cleanupProgressRows(card.cleanupProgress)
  if (rows.some((row) => row.retryable || row.state === 'looking')) return true
  return (card.cleanupIssues ?? []).some((issue) => issue.retryable === true || issue.kind === 'looking')
}

/** 是否处于友好的「正被查看」提示态（旧 cleanupIssues 与结构化 cleanupProgress 都认）。 */
export function isCleanupLooking(card: Pick<BoardCard, 'cleanupIssues' | 'cleanupProgress'>): boolean {
  if ((card.cleanupIssues ?? []).some((issue) => issue.kind === 'looking')) return true
  return (card.cleanupProgress?.items ?? []).some((item) => item.state === 'looking')
}

export type WatchdogPillModel = {
  visible: boolean
  strongTotal: number
  critical: number
  infoCount: number
}

/**
 * 顶栏「巡检 N」pill 的计数模型：红点/提示数字严格只读 `snapshot.watchdog`。
 */
export function watchdogPillModel(
  snapshot:
    | {
        watchdog?: Snapshot['watchdog']
      }
    | null
    | undefined,
): WatchdogPillModel {
  const watchdog: WatchdogView | undefined = snapshot?.watchdog
  const enabled = Boolean(watchdog?.enabled)
  const strongTotal = enabled ? Math.max(0, Math.floor(Number(watchdog?.counts?.total) || 0)) : 0
  const critical = enabled
    ? Math.max(0, Math.min(strongTotal, Math.floor(Number(watchdog?.counts?.critical) || 0)))
    : 0
  const infoCount = enabled ? Math.max(0, Math.floor(Number(watchdog?.counts?.info) || 0)) : 0
  return {
    visible: strongTotal > 0 || infoCount > 0,
    strongTotal,
    critical,
    infoCount,
  }
}


export type BoardNoteView = {
  hidden: boolean
  warningTone: boolean
  html: string
}

/**
 * The single board banner model: filter-empty hint + clear action, persistence warning and
 * auto-close degradation hint are independent items and never mask one another. Pure and DOM-free
 * so the real escaping + template code is executed directly in tests.
 */
export function renderBoardNote(
  cards: readonly { id?: string }[],
  warnings: readonly string[],
  anyFilterActive: boolean,
  matches: (card: never) => boolean,
): BoardNoteView {
  const empty = anyFilterActive && cards.length > 0 && cards.filter((card) => matches(card as never)).length === 0
  const persistWarning = warnings.find((warning) => warning.includes('本地存储'))
  const degradation = warnings.find((warning) => warning.includes('不支持自动关闭会话'))
  const parts: string[] = []
  if (persistWarning) {
    parts.push(
      `<span class="tf-board-note__item tf-board-note__item--warning" title="${escapeHtml(persistWarning)}">${escapeHtml(persistWarning)}</span>`,
    )
  }
  if (degradation) {
    parts.push(`<span class="tf-board-note__item" title="${escapeHtml(degradation)}">${escapeHtml(degradation)}</span>`)
  }
  if (empty) {
    parts.push(
      `<span class="tf-board-note__item">当前筛选无命中</span><button class="tf-board-note__action" type="button" data-action="clear-filters">清空筛选</button>`,
    )
  }
  if (parts.length === 0) return { hidden: true, warningTone: false, html: '' }
  return {
    hidden: false,
    warningTone: Boolean(persistWarning),
    html: parts.join(''),
  }
}
