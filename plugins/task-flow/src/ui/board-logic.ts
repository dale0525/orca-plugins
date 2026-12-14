// Pure, DOM-free helpers the board and its closeout modal rely on: done-lane pagination, closeout
// modal classification, the tier-B guard and the loading-state labels. Keeping them here (not inline
// in the editor) makes every decision unit-testable without a browser.
import { isConfirmedNonGit, type CleanupState, type CloseoutInspection, type LaneId, type WorktreeNode } from '../protocol.ts'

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
export function showsCleanupStrip(lane: LaneId, cleanupState: CleanupState): boolean {
  return lane === 'done' || cleanupState === 'blocked'
}
