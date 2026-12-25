import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CLEANUP_GENERIC_ERROR,
  DONE_PAGE_SIZE,
  archivedGentleNotice,
  classifyCloseoutModal,
  cleanupProgressRows,
  cleanupProgressSummary,
  finishButtonState,
  gitWorktrees,
  hasRetryableCleanup,
  hasUnignoredLegacyWindows,
  isArchivedGentle,
  isCleanupLooking,
  legacyWindowRow,
  legacyWindowRows,
  loadMoreLabel,
  mainWorktreeNote,
  paginateDoneCards,
  safeCleanupMessage,
  sanitizeCleanupReasonText,
  shouldLoadMoreOnScroll,
  showsCleanupStrip,
  submitButtonState,
  tierBAllowed,
  watchdogPillModel,
  worktreeRoleLabel,
} from '../src/ui/board-logic.ts'
import type { CloseoutInspection, LegacyWindowItem, Snapshot, WatchdogView, WorktreeNode } from '../src/protocol.ts'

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


/* ------------------------------------------------------------------ v0.10.0 desktop cleanup / legacy */

test('cleanup progress summary renders「已关 N/M」and clamps invalid counts', () => {
  assert.equal(cleanupProgressSummary({ total: 4, closed: 3, pending: 1 }), '已关 3/4')
  assert.equal(cleanupProgressSummary({ total: 4, closed: 9, pending: 0 }), '已关 4/4')
  assert.equal(cleanupProgressSummary({ total: 0, closed: 0, pending: 0 }), '')
  assert.equal(cleanupProgressSummary(undefined), '')
})

test('cleanup progress rows show bot/title + sanitized Chinese reason without paths, raw errors or chatId', () => {
  const rows = cleanupProgressRows({
    total: 4,
    closed: 1,
    pending: 3,
    items: [
      { chatId: 'chat-secret-1', botName: '项目经理', title: '梳理收尾链路', state: 'closed' },
      {
        chatId: 'chat-secret-2',
        botName: '前端工程师',
        title: '进度条组件',
        state: 'blocked',
        reasonText: 'Command failed: /Users/alice/orca/bin/orca bot chats close',
      },
      {
        chatId: 'chat-secret-3',
        botName: 'UX Bot',
        title: '标签页',
        state: 'looking',
        reasonText: 'chat-secret-3 标签页正被查看，切离后自动完成',
        retryable: true,
      },
    ],
  })
  assert.equal(rows.length, 3)
  assert.equal(rows[0]?.stateLabel, '已关闭')
  assert.equal(rows[0]?.reasonText, '')
  assert.equal(rows[1]?.reasonText, CLEANUP_GENERIC_ERROR)
  assert.equal(rows[2]?.reasonText, '标签页正被查看，切离后自动完成')
  assert.equal(rows[2]?.retryable, true)
  for (const row of rows) {
    const text = `${row.botName} ${row.title} ${row.reasonText}`
    assert.doesNotMatch(text, /\/Users\/|\/Applications\/|Command failed|chat-secret-/)
  }
})

test('legacy snapshot cleanupMessage is sanitized or downgraded to generic Chinese', () => {
  assert.equal(safeCleanupMessage('Command failed: /Users/alice/orca/bin/orca bot chats close'), CLEANUP_GENERIC_ERROR)
  assert.equal(safeCleanupMessage('spawn /Applications/Orca.app/Contents/MacOS/Orca ENOENT'), CLEANUP_GENERIC_ERROR)
  assert.equal(safeCleanupMessage('orca_session_id:abc 关闭失败', 'abc'), '关闭失败')
  assert.equal(safeCleanupMessage('chat-looking-down 无法关闭'), '无法关闭')
  assert.equal(safeCleanupMessage('仍有 2 个未关闭 Item'), '仍有 2 个未关闭 Item')
  assert.equal(sanitizeCleanupReasonText('/Users/alice/tmp/x'), '')
  assert.equal(sanitizeCleanupReasonText('Command failed'), '')
})

test('retryable and looking helpers understand both legacy issues and structured progress', () => {
  assert.equal(hasRetryableCleanup({ cleanupIssues: [{ chatId: 'c', kind: 'looking', reason: '', message: '', retryable: true }] }), true)
  assert.equal(hasRetryableCleanup({ cleanupProgress: { total: 1, closed: 0, pending: 1, items: [{ chatId: 'c', state: 'looking', retryable: true }] } }), true)
  assert.equal(hasRetryableCleanup({ cleanupProgress: { total: 1, closed: 0, pending: 1, items: [{ chatId: 'c', state: 'blocked' }] } }), false)
  assert.equal(isCleanupLooking({ cleanupProgress: { total: 1, closed: 0, pending: 1, items: [{ chatId: 'c', state: 'looking' }] } }), true)
})

test('archived gentle notice prefers structured notice and never leaks raw paths', () => {
  assert.equal(isArchivedGentle({ archived: false, cleanupIsolatedCount: 2 }), false)
  assert.equal(
    archivedGentleNotice({ archived: true, cleanupIsolatedCount: 2 }),
    '任务已归档；有 2 个底层窗口被系统锁死，已自动隔离至底层遗留清单',
  )
  assert.equal(
    archivedGentleNotice({
      archived: true,
      cleanupIsolatedCount: 1,
      cleanupArchivedNotice: '任务已归档；有 1 个底层窗口被系统锁死，已自动隔离至底层遗留清单',
    }),
    '任务已归档；有 1 个底层窗口被系统锁死，已自动隔离至底层遗留清单',
  )
  assert.equal(
    archivedGentleNotice({
      archived: true,
      cleanupIsolatedCount: 0,
      cleanupArchivedNotice: 'Command failed: /Users/alice/x',
    }),
    '任务已归档；底层遗留窗口已自动隔离至底层遗留清单',
  )
  assert.equal(archivedGentleNotice({ archived: true, cleanupIsolatedCount: 0 }), '')
})

test('legacy windows filter ignored items and restore them when ignored ids clear', () => {
  const windows: LegacyWindowItem[] = [
    {
      chatId: 'chat-a',
      botName: '接口工程师',
      sessionTitle: '死请求会话',
      reasonKind: 'platform_locked',
      reasonText: '该窗口被宿主系统锁死',
      source: 'cleanup',
      detectedAt: 1,
    },
    {
      chatId: 'chat-b',
      botName: 'UX Bot',
      reasonKind: 'manual',
      reasonText: '该会话需人工处理',
      source: 'watchdog',
      detectedAt: 2,
      ignored: true,
    },
  ]
  const hidden = legacyWindowRows(windows, ['chat-b'])
  assert.deepEqual(hidden.active.map((item) => item.chatId), ['chat-a'])
  assert.deepEqual(hidden.ignored.map((item) => item.chatId), ['chat-b'])
  const restored = legacyWindowRows(windows, [])
  assert.equal(restored.active.length, 1, 'the item.ignored flag still hides until restored')
  const cleared = legacyWindowRows(windows.map((item) => ({ ...item, ignored: false })), [])
  assert.deepEqual(cleared.active.map((item) => item.chatId), ['chat-a', 'chat-b'])
  assert.equal(cleared.ignored.length, 0)
  const row = legacyWindowRow(windows[0]!)
  assert.equal(row.title, '死请求会话')
  assert.equal(row.botName, '接口工程师')
  assert.doesNotMatch(row.reasonText, /chat-a|\/Users\//)
})

test('legacy windows never count into the top-bar watchdog pill counts but keep a neutral entry', () => {
  const watchdog: WatchdogView = {
    enabled: true,
    lastScanAt: 1000,
    alerts: [],
    counts: { total: 1, critical: 0, warning: 1, info: 2 },
  }
  const legacyWindows: LegacyWindowItem[] = Array.from({ length: 5 }, (_, index) => ({
    chatId: `chat-legacy-${index}`,
    botName: 'Bot',
    reasonKind: 'platform_locked' as const,
    reasonText: '该窗口被宿主系统锁死',
    source: 'watchdog' as const,
    detectedAt: 1,
  }))
  const model = watchdogPillModel({ watchdog, legacyWindows } as Pick<Snapshot, 'watchdog' | 'legacyWindows'>)
  assert.equal(model.strongTotal, 1, 'only watchdog.counts.total counts')
  assert.equal(model.critical, 0)
  assert.equal(model.infoCount, 2)
  assert.equal(model.legacyCount, 5)
  assert.equal(model.legacyOnly, false)

  const quiet = watchdogPillModel({
    watchdog: { ...watchdog, counts: { total: 0, critical: 0, warning: 0, info: 0 } },
    legacyWindows,
  })
  assert.equal(quiet.strongTotal, 0, 'legacy windows never inflate counts.total')
  assert.equal(quiet.infoCount, 0, 'legacy windows never inflate counts.info')
  assert.equal(quiet.legacyCount, 5)
  assert.equal(quiet.legacyOnly, true, 'legacy-only snapshots surface a neutral entry')
  assert.equal(quiet.visible, true)

  const ignored = watchdogPillModel({
    watchdog: { ...watchdog, counts: { total: 0, critical: 0, warning: 0, info: 0 } },
    legacyWindows,
    legacyIgnoredChatIds: legacyWindows.map((item) => item.chatId),
  })
  assert.equal(ignored.legacyCount, 0)
  assert.equal(ignored.legacyOnly, false)
  assert.equal(ignored.visible, false)

  assert.equal(hasUnignoredLegacyWindows({ legacyWindows, legacyIgnoredChatIds: [] }), true)
  assert.equal(
    hasUnignoredLegacyWindows({
      legacyWindows,
      legacyIgnoredChatIds: legacyWindows.map((item) => item.chatId),
    }),
    false,
  )
  assert.equal(hasUnignoredLegacyWindows({ legacyWindows: [], legacyIgnoredChatIds: [] }), false)
})
