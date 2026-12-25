import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// v0.11.0 §U: 双端极简三态进度 + 移除多档位收尾弹窗 + 归档文案干净。These read the two render
// entry points directly (editor.ts / app.js) since the strip is inline template HTML, mirroring the
// repo's existing source-assertion tests (backdrop-guard / mobile-v090).
const editor = readFileSync(new URL('../src/editor/editor.ts', import.meta.url), 'utf8')
const mobile = readFileSync(new URL('../src/mobile/app.js', import.meta.url), 'utf8')
const boardLogic = readFileSync(new URL('../src/ui/board-logic.ts', import.meta.url), 'utf8')

const CLOSING_OUT = '正在清理文件与分支…'
const CLEANING_PREFIX = '正在关闭对话（已关 '
const CLEANING_FALLBACK = '正在关闭对话…'
const RECLAIMED = '已收尾'
const BLOCK_GENERIC = '当前无法收尾，请稍后重试'

test('U2 desktop strip renders the three minimal states with an items-based x/y', () => {
  assert.ok(editor.includes(CLOSING_OUT), 'closing_out shows「正在清理文件与分支…」')
  assert.ok(editor.includes(CLEANING_PREFIX), 'cleaning shows「正在关闭对话（已关 x/y）…」')
  assert.ok(editor.includes(CLEANING_FALLBACK), 'cleaning without items falls back to「正在关闭对话…」')
  assert.ok(editor.includes(RECLAIMED), 'reclaimed shows「已收尾」')
  assert.match(editor, /item\?\.state === 'closed'/, 'x counts closed items')
  assert.match(editor, /\$\{closed\}\/\$\{total\}/, 'x/y comes from the closed / total item counts')
})

test('U2 mobile strip renders the same three states with an items-based x/y', () => {
  assert.ok(mobile.includes(CLOSING_OUT), 'closing_out shows「正在清理文件与分支…」')
  assert.ok(mobile.includes(CLEANING_PREFIX), 'cleaning shows「正在关闭对话（已关 x/y）…」')
  assert.ok(mobile.includes(CLEANING_FALLBACK), 'cleaning without items falls back to「正在关闭对话…」')
  assert.ok(mobile.includes(RECLAIMED), 'reclaimed shows「已收尾」')
  assert.match(mobile, /item\.state === 'closed'/, 'x counts closed items')
  assert.match(mobile, /\$\{closed\}\/\$\{total\}/, 'x/y comes from the closed / total item counts')
})

test('U1 a safety-redline refusal is a plain Chinese toast, never a dialog', () => {
  for (const [name, src] of [['editor', editor], ['mobile', mobile]] as const) {
    assert.match(src, /requiresInspection/, `${name} still inspects the refusal flag`)
    assert.ok(src.includes('sanitizeCleanupReasonText'), `${name} sanitizes the reason (strips paths/raw errors)`)
    assert.ok(src.includes(BLOCK_GENERIC), `${name} falls back to「当前无法收尾，请稍后重试」`)
  }
})

test('U1/U4 the multi-tier closeout modal and runCleanup are gone from both entries', () => {
  for (const [name, src] of [['editor', editor], ['mobile', mobile]] as const) {
    for (const dead of [
      'modal-delegate',
      'modal-clean-delegate',
      'modal-stop-workers',
      'cleanupModalHtml',
      'classifyCloseoutModal',
      'runCleanup',
    ]) {
      assert.ok(!src.includes(dead), `${name} must not reference removed symbol「${dead}」`)
    }
  }
})

test('U3 archived cards present clean copy only — no legacy isolation / leftover wording', () => {
  for (const [name, src] of [['editor', editor], ['mobile', mobile], ['board-logic', boardLogic]] as const) {
    for (const legacy of [
      'archivedGentleNotice',
      'ARCHIVED_NOTICE_TEMPLATE',
      'isArchivedGentle',
      '已自动隔离',
      '底层窗口',
      '底层遗留',
      '遗留清单',
      '查看遗留清单',
    ]) {
      assert.ok(!src.includes(legacy), `${name} must not contain「${legacy}」`)
    }
  }
  assert.ok(mobile.includes('已归档'), 'mobile still shows the clean「已归档」status chip')
})
