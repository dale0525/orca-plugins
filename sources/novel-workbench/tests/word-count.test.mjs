/**
 * `word_count` shared-rule tests.
 *
 * The plan fixes one measurement rule and requires the JS writer/linter to
 * reuse it instead of writing a second counting implementation.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  WORD_COUNT_PATTERN,
  countDocumentWords,
  countTextWords,
  stripFrontmatter,
} from '../../../plugins/novel-workbench/runtime/core/src/word-count.mjs'

test('word count: every CJK ideograph counts as one', () => {
  assert.equal(countTextWords('我是牛马'), 4)
  assert.equal(countTextWords(''), 0)
  assert.equal(countTextWords('，。！？'), 0, 'punctuation is not counted')
})

test('word count: contiguous latin and number runs count as one each', () => {
  assert.equal(countTextWords('hello world'), 2)
  assert.equal(countTextWords('HTTP/2 and TLS1.3'), 5, 'a slash and a dot each break the run: HTTP, 2, and, TLS1, 3')
  assert.equal(countTextWords('state_delta'), 1, 'internal underscore keeps one term')
  assert.equal(countTextWords("don't"), 1, "internal apostrophe keeps one term")
  assert.equal(countTextWords('well-known'), 1, 'internal hyphen keeps one term')
})

test('word count: mixed CJK and latin text counts both sides', () => {
  // 4 ideographs + 2 latin terms
  assert.equal(countTextWords('我是牛马 hello world'), 6)
})

test('stripFrontmatter removes the leading block and keeps the body verbatim', () => {
  const doc = ['---', 'title: 甲', 'ordinal: 1', '---', '# 标题', '', '正文一。'].join('\n')
  assert.equal(stripFrontmatter(doc), '# 标题\n\n正文一。')

  // `...` is also a legal YAML document terminator.
  const dotted = ['---', 'title: 甲', '...', '正文'].join('\n')
  assert.equal(stripFrontmatter(dotted), '正文')
})

test('stripFrontmatter leaves a document without a frontmatter block untouched', () => {
  assert.equal(stripFrontmatter('# 只有正文'), '# 只有正文')
  // An unterminated block is not frontmatter; nothing is dropped silently.
  const unterminated = ['---', 'title: 甲', '正文'].join('\n')
  assert.equal(stripFrontmatter(unterminated), unterminated)
})

test('countDocumentWords excludes frontmatter but counts markdown headings', () => {
  const doc = [
    '---',
    'title: 高楼新令',
    'summary: 示例甲完成系统交接后拒绝继续背锅决定从示例科技抽身',
    '---',
    '# 高楼新令',
    '',
    '示例甲 走进 office。',
  ].join('\n')

  // Frontmatter contains many characters that must NOT be measured.
  assert.ok(countTextWords(doc) > countDocumentWords(doc))
  // Body: "# 高楼新令" -> 4 ideographs; "示例甲 走进 office。" -> 3 + 2 + 1 = 6
  assert.equal(countDocumentWords(doc), 10)
})

test('WORD_COUNT_PATTERN is the single canonical expression the plan fixed', () => {
  assert.equal(WORD_COUNT_PATTERN.source, "[\\u4e00-\\u9fff]|[A-Za-z0-9]+(?:[_'-][A-Za-z0-9]+)*")
})

