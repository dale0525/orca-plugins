import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { LEGACY_CHAT_HTTP_ROUTES, legacyChatHttpPath } from '../src/protocol.ts'

// v0.10.0 mobile (#40) WP5: cleanup progress / archived gentle notice / legacy windows.
// The mobile app is a browser ES module, so pure helpers stay in the marked block and are evaluated
// here without a DOM; static assertions cover the render + CSS contracts.
const mobileDir = new URL('../src/mobile/', import.meta.url)
const read = (relative: string): string => readFileSync(new URL(relative, mobileDir), 'utf8')

type ProgressRow = {
  botName: string
  title: string
  state: string
  stateLabel: string
  reasonText: string
  retryable: boolean
}

type LegacyRow = {
  chatId: string
  title: string
  botName: string
  reasonText: string
  source: string
}

type PureApi = {
  CLEANUP_GENERIC_ERROR: string
  LEGACY_CHAT_HTTP_ROUTES: typeof LEGACY_CHAT_HTTP_ROUTES
  sanitizeCleanupLabel: (text: unknown, chatId?: string) => string
  sanitizeCleanupReasonText: (text: unknown, chatId?: string) => string
  safeCleanupMessage: (message: unknown, chatId?: string) => string
  cleanupProgressSummary: (progress: unknown) => string
  cleanupProgressRows: (progress: unknown) => ProgressRow[]
  hasRetryableCleanup: (card: unknown) => boolean
  isCleanupLooking: (card: unknown) => boolean
  isArchivedGentle: (card: unknown) => boolean
  archivedGentleNotice: (card: unknown) => string
  legacyWindowRow: (item: unknown) => LegacyRow
  legacyWindowRows: (windows: unknown, ignoredChatIds?: unknown) => { active: { chatId: string }[]; ignored: { chatId: string }[] }
  hasUnignoredLegacyWindows: (snapshot: unknown) => boolean
  legacyChatHttpPath: (action: string, chatId: string) => string
  watchdogPillModel: (snapshot: unknown) => {
    strongTotal: number
    infoCount: number
    legacyCount: number
    legacyOnly: boolean
  }
}

function pureApi(): PureApi {
  const source = read('app.js')
  const start = source.indexOf('pure helpers (unit-test seam)')
  const end = source.indexOf('end pure helpers')
  assert.ok(start >= 0 && end > start, 'the pure-helper block markers exist')
  const block = source.slice(source.indexOf('\n', start) + 1, source.lastIndexOf('\n', end))
  const factory = new Function(
    `${block}; return { CLEANUP_GENERIC_ERROR, LEGACY_CHAT_HTTP_ROUTES, sanitizeCleanupLabel, sanitizeCleanupReasonText, safeCleanupMessage, cleanupProgressSummary, cleanupProgressRows, hasRetryableCleanup, isCleanupLooking, isArchivedGentle, archivedGentleNotice, legacyWindowRow, legacyWindowRows, hasUnignoredLegacyWindows, legacyChatHttpPath, watchdogPillModel }`,
  )
  return factory() as PureApi
}

test('cleanupProgressSummary renders 已关 N/M and clamps invalid counts', () => {
  const api = pureApi()
  assert.equal(api.cleanupProgressSummary({ total: 4, closed: 3, pending: 1 }), '已关 3/4')
  assert.equal(api.cleanupProgressSummary({ total: 2, closed: 9, pending: 0 }), '已关 2/2')
  assert.equal(
    api.cleanupProgressSummary({ total: 0, closed: 0, pending: 0, items: [{ chatId: 'chat-a' }] }),
    '已关 0/1',
  )
  assert.equal(api.cleanupProgressSummary(null), '')
  assert.equal(api.cleanupProgressSummary({ total: 0, closed: 0, pending: 0 }), '')
})

test('cleanupProgressRows sanitizes names/reasons and never leaks paths, English raw errors or chatIds', () => {
  const api = pureApi()
  const rows = api.cleanupProgressRows({
    total: 4,
    closed: 3,
    pending: 1,
    items: [
      { chatId: 'chat-pm', botName: '项目经理', title: '梳理收尾链路', state: 'closed' },
      {
        chatId: 'chat-ux',
        botName: 'UX Bot /Users/alice/orca',
        title: '标签页 chat-ux',
        state: 'looking',
        reasonText: 'Command failed: /Users/alice/orca/bin/orca',
        retryable: true,
      },
      { chatId: 'chat-qa', botName: '测试工程师', state: 'blocked', reasonText: '仍有未关闭 Item' },
    ],
  })
  assert.equal(rows.length, 3)
  assert.equal(rows[0]?.stateLabel, '已关闭')
  assert.equal(rows[0]?.title, '梳理收尾链路')
  assert.equal(rows[1]?.stateLabel, '正被查看')
  assert.equal(rows[1]?.reasonText, '标签页正被查看，切离后自动完成', 'unsafe reason falls back to structured Chinese')
  assert.equal(rows[1]?.retryable, true)
  assert.equal(rows[1]?.title, '标签页')
  assert.ok(!rows[1]?.botName.includes('/Users/'))
  assert.equal(rows[2]?.stateLabel, '待处理')
  assert.equal(rows[2]?.reasonText, '仍有未关闭 Item')
  const serialized = JSON.stringify(rows)
  assert.ok(!serialized.includes('/Users/'))
  assert.ok(!serialized.includes('Command failed'))
  assert.ok(!/chat-pm|chat-ux|chat-qa/.test(serialized), 'no chatId leaks into rendered rows')
})

test('legacy cleanupMessage fallback degrades paths / Command failed / bare chatId to safe Chinese', () => {
  const api = pureApi()
  assert.equal(api.CLEANUP_GENERIC_ERROR, '清理异常')
  assert.equal(api.safeCleanupMessage('/Users/alice/orca/bin/orca'), '清理异常')
  assert.equal(api.safeCleanupMessage('/Applications/Orca.app/Contents/MacOS/orca'), '清理异常')
  assert.equal(api.safeCleanupMessage('Command failed: bot chats close'), '清理异常')
  assert.equal(api.safeCleanupMessage('Command failed: /Users/alice/orca/bin/orca'), '清理异常')
  assert.equal(api.safeCleanupMessage('全部下游会话已回收'), '全部下游会话已回收')
  const stripped = api.safeCleanupMessage('无法关闭 chat-partial-ux 的会话')
  assert.ok(!stripped.includes('chat-partial-ux'), 'bare chatId is stripped')
  assert.match(stripped, /无法关闭/)
})

test('archived gentle notice prefers structured fields and falls back to a count template', () => {
  const api = pureApi()
  const notice = '任务已归档；有 2 个底层窗口被系统锁死，已自动隔离至底层遗留清单'
  assert.equal(api.isArchivedGentle({ archived: true, cleanupIsolatedCount: 2 }), true)
  assert.equal(api.archivedGentleNotice({ archived: true, cleanupArchivedNotice: notice }), notice)
  assert.equal(
    api.archivedGentleNotice({ archived: true, cleanupIsolatedCount: 2 }),
    '任务已归档；有 2 个底层窗口被系统锁死，已自动隔离至底层遗留清单',
  )
  assert.equal(api.archivedGentleNotice({ archived: false, cleanupIsolatedCount: 2 }), '')
  assert.equal(
    api.archivedGentleNotice({ archived: true, cleanupArchivedNotice: 'Command failed: /Users/alice/orca' }),
    '任务已归档；底层遗留窗口已自动隔离至底层遗留清单',
  )
  assert.equal(
    api.isArchivedGentle({ archived: true, cleanupArchivedNotice: notice }),
    true,
    'a notice without an explicit count still renders gently',
  )
})

test('cleanup retry/looking predicates understand structured progress and legacy issues', () => {
  const api = pureApi()
  assert.equal(api.hasRetryableCleanup({ cleanupProgress: { items: [{ state: 'looking' }] } }), true)
  assert.equal(api.hasRetryableCleanup({ cleanupProgress: { items: [{ state: 'blocked', retryable: true }] } }), true)
  assert.equal(api.hasRetryableCleanup({ cleanupProgress: { items: [{ state: 'closed' }] } }), false)
  assert.equal(api.hasRetryableCleanup({ cleanupIssues: [{ kind: 'looking' }] }), true)
  assert.equal(api.isCleanupLooking({ cleanupProgress: { items: [{ state: 'looking' }] } }), true)
  assert.equal(api.isCleanupLooking({ cleanupIssues: [{ kind: 'looking' }] }), true)
  assert.equal(api.isCleanupLooking({ cleanupProgress: { items: [{ state: 'closed' }] } }), false)
})

test('legacyWindowRows splits active vs ignored and legacyWindowRow sanitizes display fields', () => {
  const api = pureApi()
  const windows = [
    { chatId: 'chat-dead', botName: '接口工程师', sessionTitle: '收尾死请求会话', reasonKind: 'platform_locked', reasonText: '', source: 'cleanup' },
    { chatId: 'chat-manual', botName: 'Coordinator Bot', sessionTitle: 'Home 对话残留窗口', reasonKind: 'manual', reasonText: '', source: 'watchdog' },
    { chatId: 'chat-ignored', botName: 'UX Bot', sessionTitle: '已忽略的残留窗口', reasonKind: 'blocked', reasonText: '', source: 'watchdog', ignored: true },
    { chatId: 'chat-flagged', botName: '测试工程师', sessionTitle: '被忽略集合隐藏', reasonKind: 'unknown', reasonText: '', source: 'cleanup' },
  ]
  const split = api.legacyWindowRows(windows, ['chat-flagged'])
  assert.deepEqual(split.active.map((item) => item.chatId), ['chat-dead', 'chat-manual'])
  assert.deepEqual(split.ignored.map((item) => item.chatId), ['chat-ignored', 'chat-flagged'])

  const row = api.legacyWindowRow({
    chatId: 'chat-dead',
    botName: '接口工程师 /Users/alice/orca',
    sessionTitle: '收尾死请求会话 chat-dead',
    reasonKind: 'platform_locked',
    reasonText: 'Command failed: /Users/alice/orca/bin/orca chat-dead',
    source: 'cleanup',
  })
  assert.equal(row.botName, '接口工程师')
  assert.equal(row.title, '收尾死请求会话')
  assert.equal(row.reasonText, '该窗口被宿主系统锁死（自动化任务、系统保护或已结束的死请求）')
  assert.equal(row.source, 'cleanup')
  const text = `${row.title} ${row.botName} ${row.reasonText}`
  assert.ok(!text.includes('/Users/'))
  assert.ok(!text.includes('Command failed'))
  assert.ok(!text.includes('chat-dead'))
})

test('legacyChatHttpPath mirrors the frozen protocol routes', () => {
  const api = pureApi()
  assert.deepEqual(api.LEGACY_CHAT_HTTP_ROUTES, LEGACY_CHAT_HTTP_ROUTES)
  for (const action of ['retry', 'ignore', 'restore'] as const) {
    assert.equal(api.legacyChatHttpPath(action, 'chat/1'), legacyChatHttpPath(action, 'chat/1'))
    assert.equal(api.legacyChatHttpPath(action, 'chat/1'), `/api/legacy/chat%2F1/${action}`)
  }
  assert.equal(api.legacyChatHttpPath('bogus', 'chat-1'), '')
})

test('watchdog pill model keeps legacyWindows out of counts but exposes a neutral legacy-only entry', () => {
  const api = pureApi()
  const legacyWindows = [
    { chatId: 'chat-dead', reasonKind: 'platform_locked' },
    { chatId: 'chat-manual', reasonKind: 'manual' },
    { chatId: 'chat-ignored', reasonKind: 'blocked', ignored: true },
  ]
  assert.deepEqual(
    api.watchdogPillModel({
      watchdog: { counts: { total: 2, critical: 1, warning: 1, info: 3 } },
      legacyWindows,
      legacyIgnoredChatIds: ['chat-ignored'],
    }),
    { strongTotal: 2, infoCount: 3, legacyCount: 2, legacyOnly: false },
  )
  assert.deepEqual(
    api.watchdogPillModel({
      watchdog: { counts: { total: 0, critical: 0, warning: 0, info: 0 } },
      legacyWindows,
    }),
    { strongTotal: 0, infoCount: 0, legacyCount: 2, legacyOnly: true },
  )
  assert.deepEqual(api.watchdogPillModel({ legacyWindows }), {
    strongTotal: 0,
    infoCount: 0,
    legacyCount: 2,
    legacyOnly: true,
  })
  assert.equal(api.hasUnignoredLegacyWindows({ legacyWindows }), true)
  assert.equal(
    api.hasUnignoredLegacyWindows({
      legacyWindows,
      legacyIgnoredChatIds: ['chat-dead', 'chat-manual', 'chat-ignored'],
    }),
    false,
  )
})

test('mobile app wires structured cleanup, archived gentle notice and legacy-window actions', () => {
  const js = read('app.js')
  assert.match(js, /function cleanupStripHtml[\s\S]*?archivedGentleNotice\(card\)/)
  assert.match(js, /function cleanupStripHtml[\s\S]*?cleanupProgressSummary\(card\.cleanupProgress\)/)
  assert.match(js, /function cleanupStripHtml[\s\S]*?cleanupProgressRows\(card\.cleanupProgress\)/)
  assert.match(js, /function cleanupStripHtml[\s\S]*?safeCleanupMessage\(card\.cleanupMessage/)
  assert.doesNotMatch(js, /esc\(card\.cleanupMessage/)
  assert.doesNotMatch(js, /cleanupMessage \|\|/)
  assert.match(js, /data-cleanup-kind="archived"/)
  assert.match(js, /data-cleanup-kind="progress"/)
  assert.match(js, /data-cleanup-kind="blocked"/)
  assert.match(js, /data-action="retry-close"/)
  // Safety-redline blocked cards always keep the manual retry button, even with non-retryable items.
  const blockedStart = js.indexOf("if (cleanupState === 'blocked')")
  const blockedEnd = js.indexOf('  if (summary || rows.length > 0) {\n    return `<div class="cleanup-strip is-structured"', blockedStart)
  assert.ok(blockedStart > 0 && blockedEnd > blockedStart)
  const blockedBranch = js.slice(blockedStart, blockedEnd)
  assert.match(blockedBranch, /const actions = retryBtn/)
  assert.doesNotMatch(blockedBranch, /showRetry/)
  assert.match(blockedBranch, /data-cleanup-kind="blocked"/)
  assert.match(blockedBranch, /\$\{itemsHtml\}/, 'blocked + cleanupProgress.items still renders retry-close')

  // Archived gentle strip exposes a direct「查看遗留清单」button (auto-expanding the legacy group).
  const archivedStart = js.indexOf('if (archivedNotice) {')
  const archivedEnd = js.indexOf('const retrying', archivedStart)
  assert.ok(archivedStart > 0 && archivedEnd > archivedStart)
  const archivedBranch = js.slice(archivedStart, archivedEnd)
  assert.match(archivedBranch, /data-action="open-legacy-windows"/)
  assert.match(archivedBranch, /查看遗留清单/)
  assert.match(js, /case 'open-legacy-windows':\s*openWatchdog\(\{ expandLegacy: true \}\)/)

  assert.match(js, /data-action="toggle-legacy"[\s\S]*?aria-expanded="\$\{expanded \? 'true' : 'false'\}"[\s\S]*?aria-controls="legacy-group-body"/)
  assert.match(js, /底层遗留窗口（已隔离 · 暂停重试）/)
  assert.match(js, /data-action="legacy-retry" data-write="1"/)
  assert.match(js, /data-action="legacy-ignore" data-write="1"/)
  assert.match(js, /data-action="restore-legacy-ignored" data-write="1"/)
  assert.match(js, /已忽略 \$\{ignored\.length\} 条 · 恢复查看/)
  assert.match(js, /action === 'legacy-retry'/)
  assert.match(js, /action === 'legacy-ignore'/)
  assert.match(js, /action === 'restore-legacy-ignored'/)
  assert.match(js, /legacyChatHttpPath\('retry', chatId\)/)
  assert.match(js, /legacyChatHttpPath\('ignore', chatId\)/)
  assert.match(js, /legacyChatHttpPath\('restore', chatId\)/)

  // Fold / optimistic ignore / retry state lives in `state` so a snapshot repaint cannot bounce it.
  assert.match(js, /legacyExpanded: false/)
  assert.match(js, /legacyBusyChatIds: new Set\(\)/)
  assert.match(js, /legacyIgnoredOptimistic: new Set\(\)/)
  assert.match(js, /legacyRemovedOptimistic: new Set\(\)/)
  assert.match(js, /legacyReasonOverrides: new Map\(\)/)
  assert.match(js, /state\.watchdog\.legacyExpanded = !state\.watchdog\.legacyExpanded/)
  assert.match(js, /wd\.legacyIgnoredOptimistic\.add\(chatId\)/)

  // Top-bar pill keeps reading only watchdog counts.
  const headerStart = js.indexOf('function renderHeader()')
  const headerEnd = js.indexOf('/* ------------------------------------------------------------------ rendering: board */', headerStart)
  assert.ok(headerStart >= 0 && headerEnd > headerStart)
  const header = js.slice(headerStart, headerEnd)
  assert.match(header, /watchdogPillModel\(state\.snapshot\)/)
  assert.match(header, /巡检 · 遗留/)
  assert.match(header, /pill\.legacyOnly/)
  assert.doesNotMatch(header, /legacyWindows|legacyIgnoredChatIds/)
})

test('mobile CSS uses --tf tokens, wraps long reasons, keeps >=40px touch targets and reduced motion', () => {
  const css = read('app.css')
  assert.match(css, /\.cleanup-retry\s*\{[^}]*min-height:\s*4[0-4]px/)
  assert.match(css, /\.cleanup-legacy-link\s*\{[^}]*min-height:\s*4[0-4]px/)
  assert.match(css, /\.legacy-group__toggle\s*\{[^}]*min-height:\s*4[0-4]px/)
  assert.match(css, /\.legacy-card__actions \.btn,\s*\.legacy-card__btn\s*\{[^}]*min-height:\s*4[0-4]px/)
  assert.match(css, /\.legacy-group__restore\s*\{[^}]*min-height:\s*4[0-4]px/)
  assert.match(css, /\.legacy-card__reason\s*\{[^}]*color:\s*var\(--tf-text\)[^}]*overflow-wrap:\s*anywhere/)
  assert.match(css, /\.cleanup-strip\.is-structured \.cleanup-strip__text[\s\S]*?overflow-wrap:\s*anywhere/)
  assert.match(css, /\.cleanup-progress\s*\{[^}]*color:\s*var\(--tf-text\)/)
  // v0.10.0 #40 UX-Fix-A: the scrolling watchdog drawer never compresses the legacy group; its
  // expanded cards and restore footer stay reachable above the safe-area bottom padding.
  assert.match(css, /\.drawer-body\s*\{[^}]*overflow-y:\s*auto[^}]*padding:\s*12px 12px calc\(32px \+ env\(safe-area-inset-bottom\)\)/)
  assert.match(css, /\.drawer-body > \*\s*\{[^}]*flex-shrink:\s*0/)
  assert.match(css, /\.wd-group\s*\{[^}]*flex-shrink:\s*0/)
  assert.match(css, /\.legacy-group\s*\{[^}]*flex-shrink:\s*0/)
  assert.match(css, /\.legacy-group\s*\{[^}]*overflow:\s*clip/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.legacy-group__toggle,\s*\.cleanup-strip \*\s*\{\s*transition:\s*none/)

  const newCssStart = css.indexOf('/* v0.10.0 structured cleanup strip')
  assert.ok(newCssStart > 0)
  const newCss = css.slice(newCssStart)
  assert.doesNotMatch(newCss, /#[0-9a-fA-F]{3,8}\b/, 'new mobile styles reuse --tf-* tokens, no hardcoded hex')

  const hexToRgb = (h: string): [number, number, number] => {
    const s = h.replace('#', '')
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)]
  }
  const lin = (v: number): number => {
    const x = v / 255
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)
  }
  const lum = ([r, g, b]: [number, number, number]): number => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  const contrast = (fg: string, bg: string): number => {
    const a = lum(hexToRgb(fg))
    const b = lum(hexToRgb(bg))
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  }
  const pairs: [string, string, string][] = [
    ['light text on card', '#1f2328', '#ffffff'],
    ['dark text on card', '#e6edf3', '#181d27'],
    ['light muted on card', '#57606a', '#ffffff'],
    ['dark muted on card', '#8b949e', '#181d27'],
    ['light success on card', '#166534', '#ffffff'],
    ['dark success on card', '#4ade80', '#181d27'],
    ['light danger on card', '#b91c1c', '#ffffff'],
    ['dark danger on card', '#f87171', '#181d27'],
  ]
  for (const [name, fg, bg] of pairs) {
    assert.ok(contrast(fg, bg) >= 4.5, `${name} contrast ${contrast(fg, bg).toFixed(2)} must be >= 4.5`)
  }
})

test('mobile preview mock ships cleanup-partial, legacy-isolated and archived-gentle fixtures + legacy routes', () => {
  const mock = readFileSync(new URL('../../../sources/task-flow/preview/mobile-mock.js', import.meta.url), 'utf8')
  assert.match(mock, /scenario === 'cleanup-partial'/)
  assert.match(mock, /scenario === 'legacy-isolated'/)
  assert.match(mock, /scenario === 'archived-gentle'/)
  assert.match(mock, /cleanupProgress:/)
  assert.match(mock, /cleanupArchivedNotice:/)
  assert.match(mock, /legacyWindows:/)
  assert.match(mock, /legacyIgnoredChatIds:/)
  assert.match(mock, /segments\[1\] === 'legacy'/)
  assert.match(mock, /function retryLegacyChatMock/)
  assert.match(mock, /function ignoreLegacyChatMock/)
  assert.match(mock, /function restoreLegacyChatMock/)
  assert.doesNotMatch(mock, /\/Users\/|\/Volumes\//)
})
