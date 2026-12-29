import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  CLEANUP_GENERIC_ERROR,
  DONE_PAGE_SIZE,
  cleanupProgressRows,
  cleanupProgressSummary,
  finishButtonState,
  hasRetryableCleanup,
  isCleanupLooking,
  loadMoreLabel,
  paginateDoneCards,
  safeCleanupMessage,
  sanitizeCleanupReasonText,
  shouldLoadMoreOnScroll,
  showsCleanupStrip,
  watchdogPillModel,
} from '../src/ui/board-logic.ts'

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

test('the finish/submit button state shows a busy label only while in flight', () => {
  assert.deepEqual(finishButtonState(new Set<string>(), 'card-1'), { busy: false, label: '完成收尾' })
  assert.deepEqual(finishButtonState(new Set(['card-1']), 'card-1'), { busy: true, label: '收尾中…' })
})

test('a blocked cleanup still shows its cleanup strip, so its reason and「重试」are reachable', () => {
  assert.equal(showsCleanupStrip('done', 'reclaimed'), true, '「已完成」cards keep their strip')
  assert.equal(
    showsCleanupStrip('blocked', 'blocked'),
    true,
    'a blocked cleanup lands in「异常阻塞」: hiding the strip would hide its reason and「重试」',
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


test('#70 board-note renders filter, persistence warning and degradation hints together and clears on recovery', () => {
  const editor = readFileSync(new URL('../src/editor/editor.ts', import.meta.url), 'utf8')
  const match = /function renderNote\(\): void \{[\s\S]*?\n\}/.exec(editor)
  assert.ok(match, 'renderNote exists in editor.ts')
  const body = match[0]
    .replace('function renderNote(): void', 'function renderNote()')
    .replace('const parts: string[] = []', 'const parts = []')
  assert.equal(/tf-truncate/.test(body), false, 'single banner renders without legacy truncation')
  const render = (snapshot: unknown, anyFilterActive: boolean, matches: (card: unknown) => boolean) => {
    let hidden = false
    let warningTone = false
    let html = ''
    const noteBar = {
      classList: {
        add(name: string) {
          if (name === 'tf-hidden') hidden = true
        },
        remove(name: string) {
          if (name === 'tf-hidden') hidden = false
        },
        toggle(name: string, value?: boolean) {
          if (name === 'tf-board-note--warning') warningTone = Boolean(value)
        },
      },
      get innerHTML() {
        return html
      },
      set innerHTML(value: string) {
        html = value
      },
    }
    const esc = (value: unknown): string =>
      String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    new Function('snapshot', 'anyFilterActive', 'matches', 'noteBar', 'esc', `${body}\nrenderNote()`)(
      snapshot,
      () => anyFilterActive,
      matches,
      noteBar,
      esc,
    )
    return { hidden, warningTone, html }
  }
  const persist = '部分状态暂未写入本地存储（已保留内存状态，正在自动重试）：decisions 分片保存未完成（quota）'
  const degrade = '当前 Orca 版本不支持自动关闭会话，已回退为手动收尾提示'
  const cards = [{ id: 'a' }]
  const noneMatch = () => false
  const allHints = render({ cards, warnings: [persist, degrade] }, true, noneMatch)
  assert.equal(allHints.hidden, false)
  assert.equal(allHints.warningTone, true)
  assert.match(allHints.html, /当前筛选无命中/)
  assert.match(allHints.html, /清空筛选/)
  assert.match(allHints.html, /本地存储/)
  assert.match(allHints.html, /不支持自动关闭会话/)
  assert.ok(
    allHints.html.indexOf('本地存储') < allHints.html.indexOf('不支持自动关闭会话'),
    'concurrent hints are all present, never masking each other',
  )

  const recovered = render({ cards, warnings: [degrade] }, true, noneMatch)
  assert.equal(recovered.hidden, false)
  assert.equal(recovered.warningTone, false)
  assert.match(recovered.html, /不支持自动关闭会话/)
  assert.match(recovered.html, /清空筛选/)
  assert.equal(recovered.html.includes('本地存储'), false)

  const filterRecovered = render({ cards, warnings: [] }, true, () => true)
  assert.equal(filterRecovered.hidden, true)
  assert.equal(filterRecovered.html, '')
  assert.equal(filterRecovered.warningTone, false)
})
