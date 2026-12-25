// Pure, DOM-free helpers the board and its closeout modal rely on: done-lane pagination, closeout
// modal classification, the tier-B guard and the loading-state labels. Keeping them here (not inline
// in the editor) makes every decision unit-testable without a browser.
import {
  isConfirmedNonGit,
  type BoardCard,
  type CleanupProgress,
  type CleanupProgressItem,
  type CleanupState,
  type CloseoutInspection,
  type LaneId,
  type LegacyChatReasonKind,
  type LegacyWindowItem,
  type Snapshot,
  type WatchdogView,
  type WorktreeNode,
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

/** The worktrees that are real Git projects (a confirmed non-Git folder cannot be committed or
 * cleaned). A worktree with a real `probeError` (EACCES / timeout) is NOT confirmed non-Git, so it
 * stays in this set and is never hidden from the modal. */
export function gitWorktrees(inspection: CloseoutInspection): WorktreeNode[] {
  return inspection.worktrees.filter((worktree) => !isConfirmedNonGit(worktree))
}

/** True when at least one worktree to close out is the main worktree. */
export function hasMainWorktree(inspection: CloseoutInspection): boolean {
  return gitWorktrees(inspection).some((worktree) => worktree.isMainWorktree)
}

/** True when every Git worktree to close out is the main worktree (so tier B must be withheld). */
export function allMainWorktrees(inspection: CloseoutInspection): boolean {
  const worktrees = gitWorktrees(inspection)
  return worktrees.length > 0 && worktrees.every((worktree) => worktree.isMainWorktree)
}

/**
 * Tier B (merge PR + delete merged branch/worktree) is only meaningful when there is a non-main
 * worktree to clean. With only main worktrees it is not offered at all.
 */
export function tierBAllowed(inspection: CloseoutInspection): boolean {
  return gitWorktrees(inspection).some((worktree) => !worktree.isMainWorktree)
}

export type CloseoutModalMode = 'stop_workers_only' | 'clean_children' | 'dirty'

/**
 * Which closeout dialog a card needs:
 *  - `stop_workers_only`: not clean purely because active workers exist and there is no Git worktree
 *    to close out (0 worktree / only non-Git folders) — only offer「停止 Worker 并关闭会话」.
 *  - `clean_children`: clean, but clean non-main child worktrees exist — offer keep vs 顺带清理.
 *  - `dirty`: dirty worktrees / probe errors (the classic protection dialog).
 */
export function classifyCloseoutModal(inspection: CloseoutInspection): CloseoutModalMode {
  if (!inspection.isClean) {
    if (gitWorktrees(inspection).length === 0 && inspection.activeWorkers.length > 0) {
      return 'stop_workers_only'
    }
    return 'dirty'
  }
  if ((inspection.cleanChildWorktrees ?? []).length > 0) return 'clean_children'
  return 'dirty'
}

/** The one-line note shown next to the tier toggle when a main worktree is in play. */
export function mainWorktreeNote(inspection: CloseoutInspection): string | null {
  if (!hasMainWorktree(inspection)) return null
  return allMainWorktrees(inspection)
    ? '待收尾的全部是主工作区：只能精准提交推送，不删除任何分支或 worktree。'
    : '主工作区仅提交推送，不删除；合并与清理只针对非主子 worktree。'
}

/** The per-worktree role line so a person can tell a main worktree apart in the list. */
export function worktreeRoleLabel(worktree: WorktreeNode): string {
  if (worktree.isMainWorktree) return '主工作区（仅提交推送，不删除）'
  if (isConfirmedNonGit(worktree)) return '非 Git 目录（无需收尾）'
  return '子 worktree'
}

/** The「✓ 完成收尾」button state: busy disables it and shows「收尾中…」. */
export function finishButtonState(
  moving: ReadonlySet<string>,
  cardId: string,
): { busy: boolean; label: string } {
  const busy = moving.has(cardId)
  return { busy, label: busy ? '收尾中…' : '完成收尾' }
}

/** A submit button's state while a request is in flight. */
export function submitButtonState(busy: boolean, idleLabel: string): { busy: boolean; label: string } {
  return { busy, label: busy ? '处理中…' : idleLabel }
}

/**
 * Whether a card shows its cleanup strip.「已完成」cards always did, but a `blocked` cleanup lands in
 * 「异常阻塞」, where the strip — and its「查看」link to the closeout details — used to be unreachable.
 */
export function showsCleanupStrip(
  lane: LaneId,
  cleanupState: CleanupState,
  hasArchivedNotice = false,
): boolean {
  return lane === 'done' || cleanupState === 'blocked' || hasArchivedNotice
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

const ARCHIVED_NOTICE_TEMPLATE = '任务已归档；有 {count} 个底层窗口被系统锁死，已自动隔离至底层遗留清单'

export type ArchivedNoticeCard = Pick<
  BoardCard,
  'archived' | 'cleanupArchivedNotice' | 'cleanupIsolatedCount'
>

/** 安全解耦归档卡片是否应展示温和提示（不是 blocked / 红字）。 */
export function isArchivedGentle(card: ArchivedNoticeCard | null | undefined): boolean {
  if (!card?.archived) return false
  const count = Math.max(0, Math.floor(Number(card.cleanupIsolatedCount) || 0))
  if (count > 0) return true
  return String(card.cleanupArchivedNotice ?? '').trim().length > 0
}

/** 安全解耦归档的温和中文提示；非归档或没有隔离信息时返回空串。 */
export function archivedGentleNotice(card: ArchivedNoticeCard | null | undefined): string {
  if (!isArchivedGentle(card)) return ''
  const notice = sanitizeCleanupReasonText(card?.cleanupArchivedNotice)
  if (notice) return notice
  const count = Math.max(0, Math.floor(Number(card?.cleanupIsolatedCount) || 0))
  if (count > 0) return ARCHIVED_NOTICE_TEMPLATE.replace('{count}', String(count))
  return '任务已归档；底层遗留窗口已自动隔离至底层遗留清单'
}

const LEGACY_REASON_FALLBACK: Record<LegacyChatReasonKind, string> = {
  platform_locked: '该窗口被宿主系统锁死（自动化任务、系统保护或已结束的死请求）',
  blocked: '仍有未关闭 Item',
  manual: '该会话需人工处理（Home 对话、群聊、外部应用或他人会话）',
  unknown: CLEANUP_GENERIC_ERROR,
}

export type LegacyWindowRow = {
  chatId: string
  title: string
  botName: string
  reasonText: string
  source: 'cleanup' | 'watchdog' | ''
}

/** 一条遗留窗口的安全展示数据：标题/Bot 名/中文原因都脱敏，绝不把 chatId 当文案。 */
export function legacyWindowRow(item: LegacyWindowItem): LegacyWindowRow {
  const botName = sanitizeCleanupLabel(item?.botName, item?.chatId) || '未知 Bot'
  const sessionTitle = sanitizeCleanupLabel(item?.sessionTitle, item?.chatId)
  const reasonText =
    sanitizeCleanupReasonText(item?.reasonText, item?.chatId) ||
    LEGACY_REASON_FALLBACK[item?.reasonKind] ||
    CLEANUP_GENERIC_ERROR
  return {
    chatId: String(item?.chatId ?? ''),
    title: sessionTitle || botName,
    botName,
    reasonText,
    source: item?.source === 'watchdog' || item?.source === 'cleanup' ? item.source : '',
  }
}

/** 过滤遗留窗口：被忽略（item.ignored 或 ignoredChatIds）的隐藏到 ignored，恢复后回到 active。 */
export function legacyWindowRows(
  windows: readonly LegacyWindowItem[] | null | undefined,
  ignoredChatIds?: readonly string[] | null,
): { active: LegacyWindowItem[]; ignored: LegacyWindowItem[] } {
  const ignoredSet = new Set(
    (ignoredChatIds ?? []).map((id) => String(id ?? '').trim()).filter((id) => id.length > 0),
  )
  const active: LegacyWindowItem[] = []
  const ignored: LegacyWindowItem[] = []
  for (const item of windows ?? []) {
    if (!item || !item.chatId) continue
    if (item.ignored === true || ignoredSet.has(item.chatId)) ignored.push(item)
    else active.push(item)
  }
  return { active, ignored }
}

export type WatchdogPillModel = {
  visible: boolean
  strongTotal: number
  critical: number
  infoCount: number
  legacyCount: number
  legacyOnly: boolean
}

/** 是否存在未忽略的底层遗留窗口（仅决定低噪入口可见性，绝不进入巡检计数/红点）。 */
export function hasUnignoredLegacyWindows(
  snapshot:
    | {
        legacyWindows?: Snapshot['legacyWindows']
        legacyIgnoredChatIds?: Snapshot['legacyIgnoredChatIds']
      }
    | null
    | undefined,
): boolean {
  const split = legacyWindowRows(snapshot?.legacyWindows, snapshot?.legacyIgnoredChatIds)
  return split.active.length > 0
}

/**
 * 顶栏「巡检 N」pill 的计数模型：红点/提示数字严格只读 `snapshot.watchdog`，`legacyWindows`
 *（含 source 为 watchdog 的遗留项）绝不重新计入 counts.total；只在没有任何普通告警时给出
 * 一个不计数的中性「巡检 · 遗留」入口（legacyOnly）。
 */
export function watchdogPillModel(
  snapshot:
    | {
        watchdog?: Snapshot['watchdog']
        legacyWindows?: Snapshot['legacyWindows']
        legacyIgnoredChatIds?: Snapshot['legacyIgnoredChatIds']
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
  const legacyCount = legacyWindowRows(
    snapshot?.legacyWindows,
    snapshot?.legacyIgnoredChatIds,
  ).active.length
  return {
    visible: strongTotal > 0 || infoCount > 0 || legacyCount > 0,
    strongTotal,
    critical,
    infoCount,
    legacyCount,
    legacyOnly: strongTotal === 0 && infoCount === 0 && legacyCount > 0,
  }
}
