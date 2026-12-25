import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  archivedGentleNotice,
  cleanupProgressRows,
  cleanupProgressSummary,
  legacyWindowRow,
  legacyWindowRows,
  safeCleanupMessage,
  watchdogPillModel,
} from '../src/ui/board-logic.ts'
import { mountWatchdogDrawer } from '../src/ui/watchdog-drawer.ts'
import type { LegacyWindowItem, Snapshot, WatchdogView } from '../src/protocol.ts'

const read = (relative: string): string => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')
const editorSource = read('../src/editor/editor.ts')
const drawerSource = read('../src/ui/watchdog-drawer.ts')
const editorCss = read('../src/editor/styles.css')
const baseCss = read('../src/ui/base.css')
const drawerCss = read('../src/ui/drawer.css')
const mockSource = read('../../../sources/task-flow/preview/mock.js')
const serverSource = read('../../../sources/task-flow/preview/server.mjs')

test('desktop cleanup strip consumes structured progress and keeps retry-close/legacy entry points', () => {
  assert.match(editorSource, /cleanupProgressSummary\(card\.cleanupProgress\)/)
  assert.match(editorSource, /cleanupProgressRows\(card\.cleanupProgress\)/)
  assert.match(editorSource, /archivedGentleNotice\(card\)/)
  assert.match(editorSource, /safeCleanupMessage\(card\.cleanupMessage\)/)
  assert.match(editorSource, /data-action="retry-close"/)
  assert.match(editorSource, /data-cleanup-kind="archived"/)
  assert.match(editorSource, /data-action="open-legacy-windows"/)
  assert.match(editorSource, /syncArchivedNoticeToasts/)
  assert.match(editorSource, /showActionToast\(fresh, '查看遗留窗口'/)
  assert.match(editorSource, /watchdogPillModel\(snapshot\)/)
  assert.match(editorSource, /巡检 · 遗留/)
  assert.equal(
    editorSource.match(/watchdogDrawer\.open\(watchdogPill, \{ expandLegacy: true \}\)/g)?.length,
    2,
    'both the archived toast and open-legacy-windows action auto-expand the legacy group',
  )
  // Safety-redline blocked cards always keep the manual retry button, even with non-retryable items.
  const blockedStart = editorSource.indexOf("case 'blocked':", editorSource.indexOf('function cleanupStrip'))
  const blockedEnd = editorSource.indexOf('default:', blockedStart)
  assert.ok(blockedStart > 0 && blockedEnd > blockedStart)
  const blockedBranch = editorSource.slice(blockedStart, blockedEnd)
  assert.match(blockedBranch, /const actions = `\$\{retryButton\}\$\{inspectButton\}`/)
  assert.match(blockedBranch, /data-cleanup-kind="blocked"/)
  // Old snapshot messages must never be interpolated raw into the strip.
  assert.doesNotMatch(editorSource, /清理异常：\$\{escapeHtml\(card\.cleanupMessage\)\}/)
  assert.doesNotMatch(editorSource, /escapeHtml\(card\.cleanupMessage\)/)
})

test('desktop structured cleanup view data covers progress, per-item reason and archived gentle notice', () => {
  assert.equal(cleanupProgressSummary({ total: 4, closed: 3, pending: 1 }), '已关 3/4')
  const rows = cleanupProgressRows({
    total: 4,
    closed: 3,
    pending: 1,
    items: [
      { chatId: 'chat-partial-pm', botName: '项目经理', title: '梳理收尾链路', state: 'closed' },
      {
        chatId: 'chat-partial-ux',
        botName: 'UX Bot',
        title: '标签页正被查看',
        state: 'looking',
        reasonText: 'Command failed: /Applications/Orca.app/Contents/MacOS/orca chat-partial-ux',
        retryable: true,
      },
    ],
  })
  assert.equal(rows[1]?.botName, 'UX Bot')
  assert.equal(rows[1]?.title, '标签页正被查看')
  assert.equal(rows[1]?.reasonText, '标签页正被查看，切离后自动完成')
  assert.equal(rows[1]?.retryable, true)
  assert.doesNotMatch(rows.map((row) => `${row.botName} ${row.title} ${row.reasonText}`).join(' '), /Command failed|\/Applications\/|chat-partial-/)

  assert.equal(
    archivedGentleNotice({
      archived: true,
      cleanupIsolatedCount: 2,
      cleanupArchivedNotice: '任务已归档；有 2 个底层窗口被系统锁死，已自动隔离至底层遗留清单',
    }),
    '任务已归档；有 2 个底层窗口被系统锁死，已自动隔离至底层遗留清单',
  )
  assert.equal(safeCleanupMessage('Command failed: /Users/alice/orca/bin/orca'), '清理异常')
})

test('watchdog drawer renders the collapsed legacy group with Chinese reason and action buttons', () => {
  const previousDocument = globalThis.document
  const previousHTMLElement = globalThis.HTMLElement
  let html = ''
  const classes = new Set<string>()
  const panel = { focus: () => undefined }
  const root = {
    get innerHTML() {
      return html
    },
    set innerHTML(value: string) {
      html = value
    },
    classList: {
      add: (name: string) => classes.add(name),
      remove: (name: string) => classes.delete(name),
      toggle: (name: string, on?: boolean) =>
        on === undefined
          ? classes.has(name)
            ? classes.delete(name)
            : classes.add(name)
          : on
            ? classes.add(name)
            : classes.delete(name),
      contains: (name: string) => classes.has(name),
    },
    addEventListener: () => undefined,
    querySelector: (selector: string) => (selector === '.tf-drawer' ? panel : null),
    querySelectorAll: () => [],
  }
  ;(globalThis as { document?: unknown }).document = {
    addEventListener: () => undefined,
    activeElement: null,
  }
  ;(globalThis as { HTMLElement?: unknown }).HTMLElement = class {}
  try {
    const watchdog: WatchdogView = {
      enabled: true,
      lastScanAt: 1_000_000,
      alerts: [],
      counts: { total: 0, critical: 0, warning: 0, info: 0 },
    }
    const legacyWindows: LegacyWindowItem[] = [
      {
        chatId: 'chat-legacy-dead',
        botName: '接口工程师',
        sessionTitle: '收尾死请求会话',
        reasonKind: 'platform_locked',
        reasonText: '该窗口被宿主系统锁死（自动化任务、系统保护或已结束的死请求）',
        source: 'cleanup',
        detectedAt: 1_000_000,
      },
      {
        chatId: 'chat-legacy-ignored',
        botName: 'UX Bot',
        sessionTitle: '已忽略的残留窗口',
        reasonKind: 'blocked',
        reasonText: '仍有未关闭 Item',
        source: 'watchdog',
        detectedAt: 1_000_000,
        ignored: true,
      },
    ]
    const snapshot = {
      settings: { orchestratorBot: '' },
      bots: [],
      watchdog,
      legacyWindows,
      legacyIgnoredChatIds: ['chat-legacy-ignored'],
    } as unknown as Snapshot
    const drawer = mountWatchdogDrawer(root as unknown as HTMLElement, {
      snapshot: () => snapshot,
      onWatchdog: () => undefined,
      onJump: () => undefined,
    })
    drawer.open()
    assert.match(html, /底层遗留窗口（已隔离 · 暂停重试）/)
    assert.match(html, /aria-expanded="false"/)
    assert.match(html, /aria-controls="tf-legacy-group-body"/)
    assert.match(html, /id="tf-legacy-group-body" hidden/)
    assert.match(html, /收尾死请求会话/)
    assert.match(html, /接口工程师/)
    assert.match(html, /该窗口被宿主系统锁死（自动化任务、系统保护或已结束的死请求）/)
    assert.match(html, /data-action="legacy-retry"/)
    assert.match(html, /data-action="legacy-ignore"/)
    assert.match(html, /重测关闭/)
    assert.match(html, /忽略/)
    assert.match(html, /已忽略 1 条 · 恢复查看/)
    assert.match(html, /data-action="restore-legacy-ignored"/)
    const visibleText = html.replace(/<[^>]*>/g, ' ')
    assert.doesNotMatch(visibleText, /chat-legacy-dead|chat-legacy-ignored/, 'chat ids must not be visible text')
    assert.doesNotMatch(visibleText, /\/Users\/|\/Applications\/|Command failed/)
    drawer.close()

    // Explicit expandLegacy (「查看遗留清单」/ archived toast) opens the group expanded right away.
    drawer.open(undefined, { expandLegacy: true })
    assert.match(html, /aria-expanded="true"/)
    assert.doesNotMatch(html, /id="tf-legacy-group-body" hidden/)
    assert.match(html, /收尾死请求会话/)
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = previousDocument
    ;(globalThis as { HTMLElement?: unknown }).HTMLElement = previousHTMLElement
  }
})

test('legacy card offers a「跳转定位」button that jumps to the window with its owning bot', () => {
  const previousDocument = globalThis.document
  const previousHTMLElement = globalThis.HTMLElement
  let html = ''
  const classes = new Set<string>()
  const panel = { focus: () => undefined }
  let clickHandler: ((event: unknown) => void) | null = null
  const jumps: { chatId?: string; botId?: string; worktreePath?: string }[] = []
  const root = {
    get innerHTML() {
      return html
    },
    set innerHTML(value: string) {
      html = value
    },
    classList: {
      add: (name: string) => classes.add(name),
      remove: (name: string) => classes.delete(name),
      toggle: (name: string, on?: boolean) =>
        on === undefined
          ? classes.has(name)
            ? classes.delete(name)
            : classes.add(name)
          : on
            ? classes.add(name)
            : classes.delete(name),
      contains: (name: string) => classes.has(name),
    },
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      if (type === 'click') clickHandler = handler
    },
    querySelector: (selector: string) => (selector === '.tf-drawer' ? panel : null),
    querySelectorAll: () => [],
  }
  ;(globalThis as { document?: unknown }).document = { addEventListener: () => undefined, activeElement: null }
  ;(globalThis as { HTMLElement?: unknown }).HTMLElement = class {}
  try {
    const watchdog: WatchdogView = {
      enabled: true,
      lastScanAt: 1_000_000,
      alerts: [],
      counts: { total: 0, critical: 0, warning: 0, info: 0 },
    }
    const snapshot = {
      settings: { orchestratorBot: '' },
      bots: [],
      watchdog,
      legacyWindows: [
        {
          chatId: 'chat-legacy-dead',
          botName: '接口工程师',
          botId: 'bot-api',
          sessionTitle: '收尾死请求会话',
          reasonKind: 'platform_locked',
          reasonText: '该窗口被宿主系统锁死',
          source: 'cleanup',
          detectedAt: 1_000_000,
        },
      ],
      legacyIgnoredChatIds: [],
    } as unknown as Snapshot
    const drawer = mountWatchdogDrawer(root as unknown as HTMLElement, {
      snapshot: () => snapshot,
      onWatchdog: () => undefined,
      onJump: (target) => jumps.push(target),
    })
    drawer.open(undefined, { expandLegacy: true })
    assert.match(html, /data-action="legacy-jump"/)
    assert.match(html, /data-bot-id="bot-api"/, 'the button carries the owning bot id from the item')
    assert.match(html, /class="tf-ghost-btn tf-wd-card__btn" type="button" data-action="legacy-jump"/, 'reuses the alert card jump button style')
    assert.match(html, /跳转定位/)
    assert.match(html, /跳转后可在桌面右键该对话选择「删除对话」彻底清理/)
    assert.ok(clickHandler, 'the drawer registers a click handler')
    clickHandler!({
      target: {
        closest: () => ({ dataset: { action: 'legacy-jump', chatId: 'chat-legacy-dead', botId: 'bot-api' } }),
      },
    })
    assert.deepEqual(jumps, [{ chatId: 'chat-legacy-dead', botId: 'bot-api' }])
    drawer.close()
  } finally {
    ;(globalThis as { document?: unknown }).document = previousDocument
    ;(globalThis as { HTMLElement?: unknown }).HTMLElement = previousHTMLElement
  }
})

test('desktop drawer source uses the frozen legacy RPC contract and semantic styles', () => {
  assert.match(drawerSource, /LEGACY_CHAT_RPC_METHODS\.retry/)
  assert.match(drawerSource, /LEGACY_CHAT_RPC_METHODS\.ignore/)
  assert.match(drawerSource, /LEGACY_CHAT_RPC_METHODS\.restore/)
  assert.match(drawerSource, /aria-expanded=/)
  assert.match(drawerSource, /aria-controls="tf-legacy-group-body"/)
  assert.match(drawerSource, /底层遗留窗口（已隔离 · 暂停重试）/)
  assert.match(drawerSource, /data-action="legacy-retry"/)
  assert.match(drawerSource, /data-action="legacy-ignore"/)
  assert.match(drawerSource, /data-action="legacy-jump"/)
  assert.match(drawerSource, /data-action="restore-legacy-ignored"/)
  // The jump answer is awaited and a failed open surfaces a Chinese toast (no silent discard).
  assert.match(editorSource, /const answer = await orca\.plugin\.request\('taskflow\.openNode'/)
  assert.match(editorSource, /if \(!answer\.ok\) showToast\(answer\.message/)
  assert.match(drawerCss, /overflow-wrap:\s*anywhere/)
  assert.match(editorCss, /overflow-wrap:\s*anywhere/)
  assert.doesNotMatch(drawerCss, /backdrop-filter\s*:/)
  assert.doesNotMatch(editorCss, /backdrop-filter\s*:/)
})

test('desktop cleanup-partial chips and reasons clear WCAG AA (>=4.5) in both themes after token retune', () => {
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
  // Neutral state chip sits on surface-raised; the reason text sits on the nested accent-soft item.
  const pairs: [string, string, string][] = [
    ['dark neutral tf-chip secondary on raised', '#a8b3c2', '#282e37'],
    ['dark cleanup-item reason on nested accent-soft', '#a8b3c2', '#243658'],
    ['light neutral tf-chip secondary on raised', '#4b5563', '#ededee'],
    ['light cleanup-item reason on nested accent-soft', '#4b5563', '#cedcfa'],
    ['dark legacy jump ghost on info lane (preview tokens)', '#8b949e', '#13171f'],
    ['light legacy jump ghost on info lane (preview tokens)', '#57606a', '#f4f6f9'],
  ]
  for (const [name, fg, bg] of pairs) {
    assert.ok(contrast(fg, bg) >= 4.5, `${name} contrast ${contrast(fg, bg).toFixed(2)} must be >= 4.5`)
  }
  assert.match(baseCss, /\.tf-chip\s*\{[^}]*color:\s*var\(--tf-text-secondary\)/)
  assert.match(editorCss, /\.tf-card__cleanup-item-reason\s*\{[^}]*color:\s*var\(--tf-text-secondary\)/)
})

test('preview mock and landing page expose the new desktop scenarios and legacy RPCs', () => {
  for (const scenario of ['cleanup-partial', 'legacy-isolated', 'archived-gentle']) {
    assert.match(mockSource, new RegExp(`scenario === '${scenario}'`))
    assert.match(serverSource, new RegExp(`scenario=${scenario}`))
  }
  assert.match(mockSource, /case 'taskflow\.retryLegacyChat'/)
  assert.match(mockSource, /case 'taskflow\.ignoreLegacyChat'/)
  assert.match(mockSource, /case 'taskflow\.restoreLegacyChat'/)
  assert.match(mockSource, /cleanupProgress:/)
  assert.match(mockSource, /cleanupIsolatedCount: 2/)
  assert.match(mockSource, /cleanupArchivedNotice:/)
  assert.match(mockSource, /legacyWindows\.push/)
  assert.match(serverSource, /theme=light&scenario=cleanup-partial/)
  assert.match(serverSource, /theme=light&scenario=legacy-isolated/)
  assert.match(serverSource, /theme=light&scenario=archived-gentle/)
})

test('legacy grouping and pill model keep quarantined watchdog-sourced windows out of the pill', () => {
  const windows: LegacyWindowItem[] = [
    {
      chatId: 'chat-a',
      botName: '接口工程师',
      sessionTitle: '死请求会话',
      reasonKind: 'platform_locked',
      reasonText: '该窗口被宿主系统锁死',
      source: 'watchdog',
      detectedAt: 1,
    },
  ]
  const row = legacyWindowRow(windows[0]!)
  assert.equal(row.title, '死请求会话')
  assert.equal(row.botName, '接口工程师')
  assert.equal(legacyWindowRows(windows, []).active.length, 1)
  assert.equal(legacyWindowRows(windows, ['chat-a']).active.length, 0)
  assert.equal(legacyWindowRows(windows, ['chat-a']).ignored.length, 1)
  const pill = watchdogPillModel({
    watchdog: {
      enabled: true,
      lastScanAt: 1,
      alerts: [],
      counts: { total: 0, critical: 0, warning: 0, info: 0 },
    },
    legacyWindows: windows,
  })
  assert.equal(pill.strongTotal, 0, 'legacy windows stay out of counts.total')
  assert.equal(pill.infoCount, 0)
  assert.equal(pill.legacyCount, 1)
  assert.equal(pill.legacyOnly, true, 'legacy-only snapshots expose a neutral entry')
  assert.equal(pill.visible, true)
})
