import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DONE_PAGE_SIZE,
  classifyCloseoutModal,
  finishButtonState,
  gitWorktrees,
  loadMoreLabel,
  mainWorktreeNote,
  paginateDoneCards,
  shouldLoadMoreOnScroll,
  showsCleanupStrip,
  submitButtonState,
  tierBAllowed,
  worktreeRoleLabel,
} from '../src/ui/board-logic.ts'
import type { CloseoutInspection, WorktreeNode } from '../src/protocol.ts'

function worktree(path: string, patch: Partial<WorktreeNode> = {}): WorktreeNode {
  return {
    path,
    repo: 'repo',
    branch: 'feat/x',
    pr: null,
    isMainWorktree: false,
    isDirty: false,
    changedFiles: [],
    aheadCount: 0,
    hasUpstream: true,
    isRepo: true,
    ...patch,
  }
}

function inspection(patch: Partial<CloseoutInspection> = {}): CloseoutInspection {
  return {
    cardId: 'card-1',
    isClean: true,
    downstreamSessions: [],
    activeWorkers: [],
    settledWorkers: [],
    worktrees: [],
    cleanChildWorktrees: [],
    reasons: [],
    ...patch,
  }
}

test('done cards are sorted newest-updated first and sliced to the limit', () => {
  const cards = [
    { id: 'a', updatedAt: 100 },
    { id: 'b', updatedAt: 300 },
    { id: 'c', updatedAt: 200 },
  ]
  const page = paginateDoneCards(cards, 2)
  assert.deepEqual(page.visible.map((card) => card.id), ['b', 'c'], 'newest first, capped at the limit')
  assert.equal(page.total, 3)
  assert.equal(page.loaded, 2)
  assert.equal(page.remaining, 1)
  assert.equal(page.hasMore, true)
  assert.equal(page.nextLimit, 2 + DONE_PAGE_SIZE)
})

test('a done page smaller than the limit has no more to load', () => {
  const page = paginateDoneCards([{ updatedAt: 1 }], 10)
  assert.equal(page.hasMore, false)
  assert.equal(page.remaining, 0)
  assert.equal(DONE_PAGE_SIZE, 10, 'the first page and each step default to ten')
})

test('the load-more label names the remaining count and the loaded/total', () => {
  assert.equal(loadMoreLabel(10, 25), '加载更多（剩余 15 条）· 10/25')
  assert.equal(loadMoreLabel(25, 25), '加载更多（剩余 0 条）· 25/25')
})

test('near-bottom detection only fires on an overflowing column close to the end', () => {
  assert.equal(shouldLoadMoreOnScroll(0, 500, 1200), false, 'far from the bottom')
  assert.equal(shouldLoadMoreOnScroll(650, 500, 1200), true, 'within the threshold of the bottom (1200-1150=50)')
  assert.equal(shouldLoadMoreOnScroll(0, 500, 500), false, 'a column with no overflow never auto-loads')
})

test('the stop-workers-only modal is chosen when only active workers block a 0-worktree card', () => {
  const mode = classifyCloseoutModal(
    inspection({
      isClean: false,
      worktrees: [],
      activeWorkers: [{ dispatchId: 'ctx-1', agent: 'pi', state: 'working', active: true, elapsedMs: 1000 }],
    }),
  )
  assert.equal(mode, 'stop_workers_only')
})

test('the clean-children modal is chosen for a clean card with clean child worktrees', () => {
  const mode = classifyCloseoutModal(
    inspection({ isClean: true, cleanChildWorktrees: [worktree('/repo/child')] }),
  )
  assert.equal(mode, 'clean_children')
})

test('a dirty card uses the classic dirty modal even when a non-Git folder is present', () => {
  const mode = classifyCloseoutModal(
    inspection({ isClean: false, worktrees: [worktree('/repo/wt', { isDirty: true })] }),
  )
  assert.equal(mode, 'dirty')
})

test('tier B is withheld when every Git worktree is the main worktree', () => {
  const onlyMain = inspection({ worktrees: [worktree('/repo/main', { isMainWorktree: true })] })
  assert.equal(tierBAllowed(onlyMain), false)
  assert.equal(mainWorktreeNote(onlyMain), '待收尾的全部是主工作区：只能精准提交推送，不删除任何分支或 worktree。')

  const mixed = inspection({
    worktrees: [worktree('/repo/main', { isMainWorktree: true }), worktree('/repo/child')],
  })
  assert.equal(tierBAllowed(mixed), true)
  assert.match(mainWorktreeNote(mixed) ?? '', /主工作区仅提交推送，不删除/)
})

test('non-Git folders never count as Git worktrees for the tier decision', () => {
  const onlyNonGit = inspection({ worktrees: [worktree('/repo/plain', { isRepo: false })] })
  assert.deepEqual(gitWorktrees(onlyNonGit), [])
  assert.equal(tierBAllowed(onlyNonGit), false)
  assert.equal(mainWorktreeNote(onlyNonGit), null)
})

test('a worktree role label distinguishes a main workspace, a non-Git folder and a child', () => {
  assert.equal(worktreeRoleLabel(worktree('/repo/main', { isMainWorktree: true })), '主工作区（仅提交推送，不删除）')
  assert.equal(worktreeRoleLabel(worktree('/repo/plain', { isRepo: false })), '非 Git 目录（无需收尾）')
  assert.equal(worktreeRoleLabel(worktree('/repo/child')), '子 worktree')
})

test('the finish/submit button state shows a busy label only while in flight', () => {
  assert.deepEqual(finishButtonState(new Set<string>(), 'card-1'), { busy: false, label: '完成收尾' })
  assert.deepEqual(finishButtonState(new Set(['card-1']), 'card-1'), { busy: true, label: '收尾中…' })
  assert.deepEqual(submitButtonState(false, '委派收尾 Bot'), { busy: false, label: '委派收尾 Bot' })
  assert.deepEqual(submitButtonState(true, '委派收尾 Bot'), { busy: true, label: '处理中…' })
})

test('an EACCES worktree keeps the classic dirty modal, never the 0-worktree「stop workers」one', () => {
  const locked = worktree('/repo/locked', { isRepo: false, probeError: 'EACCES: permission denied' })
  const view = inspection({
    isClean: false,
    activeWorkers: [{ dispatchId: 'ctx-1', agent: 'pi', state: 'working', active: true, elapsedMs: 1000 }],
    worktrees: [locked],
  })
  assert.equal(classifyCloseoutModal(view), 'dirty', 'an unprobeable worktree must not be hidden as a 0-worktree stop-workers case')
  assert.deepEqual(gitWorktrees(view).map((entry) => entry.path), ['/repo/locked'], 'EACCES stays in the protected Git set')
  assert.equal(worktreeRoleLabel(locked), '子 worktree', 'an EACCES worktree is never labeled「非 Git 目录」')
})

test('a blocked cleanup still shows its cleanup strip, so its「查看」link is reachable', () => {
  assert.equal(showsCleanupStrip('done', 'reclaimed'), true, '「已完成」cards keep their strip')
  assert.equal(
    showsCleanupStrip('blocked', 'blocked'),
    true,
    'a blocked cleanup lands in「异常阻塞」: hiding the strip made its「查看」button unreachable',
  )
  assert.equal(showsCleanupStrip('needs_confirm', 'idle'), false, 'an ordinary card has no cleanup strip')
  assert.equal(showsCleanupStrip('done', 'idle'), true, 'the done strip itself decides what to render')
})
