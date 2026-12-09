/**
 * Verbatim check for the style-sample library.
 *
 * 样本库的全部价值在于「这段是作者原话」。一旦被改写，它就不再是那位作者
 * 怎么写的证据，而是我们自己的仿写顶着作者的名字。子代理改写摘录已经发生过，
 * 所以这条检查是常设的。
 *
 * 断言分两层：
 *   1. 校验器本身判得准（改写会被抓到、原文不会被误报）。
 *   2. 它真的读得懂样本库的实际形状（blockquote、全角缩进、空行）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { verifyFile } from '../../../plugins/novel-workbench/runtime/cli/lib/verify-samples.mjs'

// 一个极小的原创合成语料，避免测试依赖任何外部作品。
const CORPUS = [
  { title: '示例甲', text: '她把信收进袖中。她轻轻把信取出，纸角微卷，映着窗外的光。' },
  { title: '示例乙', text: '他站在门口没有动，过了很久才开口说了一句话。' },
]

const sampleFile = (passages) =>
  [
    '**测试文件头，不外分发。**',
    '',
    '# 测试轴 · 合成样本',
    '',
    ...passages.flatMap((p, i) => [
      '## 样本 ' + (i + 1) + ' ·《' + p.book + '》（作者：某人）',
      ...p.lines.map((line) => '> ' + line),
      '',
    ]),
  ].join('\n')

test('逐字摘录判为 verbatim，并指出出自哪本书', () => {
  const rows = verifyFile(
    sampleFile([{ book: '示例甲', lines: ['　　她把信收进袖中。', '　　她轻轻把信取出，纸角微卷，映着窗外的光。'] }]),
    CORPUS,
  )
  assert.equal(rows.length, 1)
  assert.equal(rows[0].status, 'verbatim')
  assert.equal(rows[0].book, '示例甲')
})

test('被改写的段落会被抓到，不会因为是「差不多」就放过', () => {
  // 只动了一个词：原文「映着窗外的光」，改成「映着窗外的光线」。
  // 这正是子代理改写摘录时的典型形态——看起来几乎一样，但已经不是原话了。
  const rows = verifyFile(
    sampleFile([{ book: '示例甲', lines: ['　　她把信收进袖中。', '　　她轻轻把信取出，纸角微卷，映着窗外的光线。'] }]),
    CORPUS,
  )
  assert.equal(rows[0].status, 'NOT FOUND')
  assert.equal(rows[0].book, null)
})

test('缩进差异不算改写（语料与样本文件的全角缩进本就不一致）', () => {
  // 有的源文件带全角缩进、有的不带，blockquote 标记也会影响复制结果。
  // 若把缩进算进比对，整库都会误报，这条检查就废了。
  const rows = verifyFile(
    sampleFile([{ book: '示例甲', lines: ['她把信收进袖中。', '她轻轻把信取出，纸角微卷，映着窗外的光。'] }]),
    CORPUS,
  )
  assert.equal(rows[0].status, 'verbatim')
})

test('用最长的一行当探针，避免短句在语料里到处都命中', () => {
  // 「她把信收进袖中。」是唯一的，但若拿更短的片段去比，任何书都可能命中，
  // 检查就形同虚设。断言它确实挑了最长那行。
  const rows = verifyFile(
    sampleFile([{ book: '示例甲', lines: ['她把信收进袖中。', '她轻轻把信取出，纸角微卷，映着窗外的光。'] }]),
    CORPUS,
  )
  assert.ok(rows[0].probe.length > 12, '探针应取自足够长的一行')
  assert.ok('她轻轻把信取出，纸角微卷，映着窗外的光。'.startsWith(rows[0].probe.slice(0, 10)))
})

test('没有可做探针的短行时报 empty，而不是假装通过', () => {
  const rows = verifyFile(sampleFile([{ book: '示例甲', lines: ['短。'] }]), CORPUS)
  assert.equal(rows[0].status, 'empty')
})
