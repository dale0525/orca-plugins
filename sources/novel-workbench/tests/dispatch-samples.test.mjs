/**
 * Dispatch excerpt contract (novel-event-dispatch §6).
 *
 * Root摘录参考材料贴进派单，执笔席位不再自己翻文件——所以这个脚本是派单里
 * few-shot 的唯一来源。它坏了不会报错，只会让成稿跑偏，因此把两件已经发生过的
 * 事故固化成断言：
 *
 *   1. `.notes.md` 被派出去过。那是「为什么留这段」的内部技法分析，执笔席位会
 *      把分析当成写作要求照做，成稿读起来像故弄玄虚的文艺片。
 *   2. 摘录被改写/润色过。派单里的段落必须与样本文件逐字一致，否则它就不再是
 *      「这类作品读起来是什么样」的证据，而是我们自己的仿写。
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  AXES,
  listSamples,
  splitSamples,
  cleanExcerpt,
  pickExcerpts,
  renderBlock,
  auditRequest,
  renderAudit,
  sampleBook,
} from '../../../plugins/novel-workbench/runtime/cli/lib/dispatch-samples.mjs'

const ROOT = resolve(import.meta.dirname, 'fixtures/synthetic-samples')

test('splitSamples 按 `## 样本 N ·《书名》` 切分，且只切标题行', () => {
  const text = [
    '**测试文件头，不外分发。**',
    '',
    '# 玄幻仙侠 · 合成样本',
    '',
    '## 样本 1 ·《示例长歌》（作者：合成甲）',
    '> 一道剑光乍亮。',
    '>',
    '> “剑出无我……”',
    '',
    '## 样本 2 ·《示例行记》（作者：合成乙）',
    '> 那根线在春风里慢慢地飘荡。',
  ].join('\n')
  const samples = splitSamples(text)
  assert.equal(samples.length, 2, '两个标题行切成两段')
  assert.equal(samples[0].heading, '1 ·《示例长歌》（作者：合成甲）')
  assert.equal(samples[1].heading, '2 ·《示例行记》（作者：合成乙）')
  // 文件头（声明行与 `#` 标题）不属于任何样本，不能被当成正文带出去。
  assert.ok(!samples[0].body.includes('测试文件头'), '文件头不进入正文')
  assert.ok(!samples[0].body.includes('合成样本'), '轴标题不进入正文')
})

test('cleanExcerpt 只去掉引用符号，一个字的正文都不动', () => {
  // 这是逐字契约的核心：如果它顺手 trim 了行内空格、合并了空行或换了标点，
  // 派单里的段落就不再等于样本文件里的段落。
  const body = '> 一道剑光乍亮，宛如天外青冥。\n>\n> “剑出无我……”少年略有些恍惚。'
  const cleaned = cleanExcerpt(body)
  assert.equal(cleaned, '一道剑光乍亮，宛如天外青冥。\n\n“剑出无我……”少年略有些恍惚。')
  // 逐行核验：去掉引用符号后必须与原文同形。
  for (const line of cleaned.split('\n')) {
    if (line === '') continue
    assert.ok(body.includes(line), '清掉引用符号后的每一行都必须原样出现在原文里：' + line)
  }
})

test('listSamples 绝不把 .notes.md 当成可选样本', { skip: !ROOT && '样本库未安装在本机' }, () => {
  // 这条守的是已发生事故：`.notes.md` 是内部技法笔记，一旦进了派单，执笔席位会
  // 把「信息延后揭示」这类分析当成写作要求。
  const axes = listSamples(ROOT)
  assert.ok(axes.genre.length > 0, '题材轴至少有一个样本')
  assert.ok(axes.element.length > 0, '元素轴至少有一个样本')
  for (const axis of ['genre', 'element']) {
    for (const name of axes[axis]) {
      assert.ok(!name.endsWith('.notes'), axis + '/' + name + ' 是内部笔记，不得作为样本')
    }
  }
})

test('pickExcerpts 摘出的每一行都逐字出现在样本文件里', { skip: !ROOT && '样本库未安装在本机' }, () => {
  const axes = listSamples(ROOT)
  let checked = 0
  for (const name of axes.genre.slice(0, 3)) {
    const excerpts = pickExcerpts(ROOT, 'genre', name, 1, 1200)
    const source = readFileSync(resolve(ROOT, 'genre', name + '.md'), 'utf8')
    for (const excerpt of excerpts) {
      for (const line of excerpt.text.split('\n')) {
        if (line === '') continue
        checked += 1
        assert.ok(source.includes(line), name + ' 的摘录被改写过：' + line.slice(0, 40))
      }
      assert.ok(!excerpt.source.endsWith('.notes.md'), '来源不得是内部笔记')
    }
  }
  assert.ok(checked > 0, '至少核验了一行，否则这条测试什么也没测')
})

test('renderBlock 保留出处标题行，且不夹带任何点评', () => {
  // 派单里必须写明「这是别人的正文节选」，否则执笔席位会以为是本章要求。
  // 同时不得出现「注意节奏」这类旁注——点评就是写作指令。
  const block = renderBlock([
    { source: 'genre/xianxia.md', heading: '1 ·《示例长歌》（作者：合成甲）', text: '一道剑光乍亮。' },
  ])
  assert.match(block, /^#### 1 ·《示例长歌》（作者：合成甲）/, '保留出处标题行')
  assert.match(block, /（genre\/xianxia\.md）/, '保留样本文件路径备查')
  assert.ok(block.includes('一道剑光乍亮。'), '正文原样输出')
  assert.ok(!/注意|建议|节奏|应该|可以学/.test(block), '摘录旁不得出现 Root 的点评')
})

test('同一份派单两次运行摘出完全相同的段落', { skip: !ROOT && '样本库未安装在本机' }, () => {
  // 派单要能对着成稿复核。若每次运行摘出的段落不同，就没有可复核的基准。
  const axes = listSamples(ROOT)
  const name = axes.genre[0]
  const first = pickExcerpts(ROOT, 'genre', name, 2, 1200)
  const second = pickExcerpts(ROOT, 'genre', name, 2, 1200)
  assert.deepEqual(second, first, '同样的参数必须摘出同样的段落')
})

test('auditRequest 报出每个请求轴的取用实况，不静默丢段', { skip: !ROOT && '样本库未安装在本机' }, () => {
  // 这条守的是一类静默失败：轴名拼错、或某轴的段落全被 --max-chars 筛掉时，
  // 原脚本仍以 0 退出并输出一个空块，派单里就少了一节 few-shot 而没人知道。
  const axes = listSamples(ROOT)
  const audit = auditRequest(ROOT, { genres: [axes.genre[0]], elements: axes.element.slice(0, 2), perFile: 1, maxChars: 1200 })
  assert.equal(audit.rows.length, 3, '题材轴 + 两个元素轴各一行')
  for (const row of audit.rows) {
    assert.equal(row.status, 'ok', row.axis + '/' + row.name + ' 应当可取')
    assert.ok(row.picked >= 1, '每个请求的轴都至少取到一段')
    assert.ok(row.chars > 0, '取到的段落有字数')
    assert.ok(row.books.length >= 1, '报出来源书名')
  }
  assert.deepEqual(audit.gaps, [], '没有缺口')
})

test('auditRequest 把不存在的轴报成 GAP，而不是抛错或静默通过', { skip: !ROOT && '样本库未安装在本机' }, () => {
  const audit = auditRequest(ROOT, { genres: [], elements: ['zz-no-such-axis'], perFile: 1, maxChars: 1200 })
  assert.equal(audit.rows[0].status, 'missing')
  assert.deepEqual(audit.gaps, ['element/zz-no-such-axis'])
})

test('auditRequest 区分「轴不存在」与「段落被窗口筛掉」', { skip: !ROOT && '样本库未安装在本机' }, () => {
  // 两者的补救动作相反：前者要去 corpus 补样本，后者只需调大 --max-chars。
  // 报成同一种会让人去补一份本来就有的样本。
  const axes = listSamples(ROOT)
  const audit = auditRequest(ROOT, { genres: [], elements: [axes.element[0]], perFile: 1, maxChars: 1 })
  assert.equal(audit.rows[0].status, 'blocked', '轴在、但窗口过窄')
  assert.ok(audit.rows[0].total > 0, '轴里确实有样本')
  assert.equal(audit.rows[0].usable, 0, '窗口内没有可用段')
})

test('renderAudit 对 blocked 给出调窗口的建议，不误导去补样本', { skip: !ROOT && '样本库未安装在本机' }, () => {
  const axes = listSamples(ROOT)
  const request = { genres: [], elements: [axes.element[0]], perFile: 1, maxChars: 1 }
  const text = renderAudit(auditRequest(ROOT, request), request)
  assert.match(text, /调大窗口即可，不是缺样本/)
  assert.ok(!/去 corpus\/ 现抽/.test(text), 'blocked 不该叫人去补样本')
})

test('sampleBook 从标题行取书名，无书名号时也不回显编号', () => {
  assert.equal(sampleBook('1 ·《示例秘录》（作者：合成丙）'), '示例秘录')
  assert.equal(sampleBook('2 ·【补番】示例节目 作者：合成丁'), '【补番】示例节目')
  assert.equal(sampleBook('9 ·【补番】示例短剧（作者：合成戊）· 吐槽腔的语域：双簧与反杀'), '【补番】示例短剧')
})

test('五条轴都在 listSamples 的结果里，即使某条轴还没有样本', { skip: !ROOT && '样本库未安装在本机' }, () => {
  // 场合/行业/器物三轴是按需从语料补的，起步时是空目录。空轴必须仍然出现在
  // 结果里——否则 --list 看不见它，Root 就会以为「这条轴不存在」而不是「还没补」。
  const axes = listSamples(ROOT)
  assert.deepEqual(Object.keys(axes).sort(), [...AXES].sort())
  for (const axis of AXES) assert.ok(Array.isArray(axes[axis]), axis + ' 应是数组（可以是空数组）')
})

test('场合/行业/器物轴缺样本时报 missing 而不是抛错', { skip: !ROOT && '样本库未安装在本机' }, () => {
  // 缺口必须能被 --audit 报出来，让 Root 在写派单前补上；抛错会让整条命令失败，
  // 反而看不到「哪几条轴是好的」。
  const audit = auditRequest(ROOT, { scenes: ['这个分类肯定不存在'], perFile: 1, maxChars: 1200 })
  const row = audit.rows.find((r) => r.axis === 'scene')
  assert.ok(row, '审计结果里应有 scene 轴这一行')
  assert.equal(row.status, 'missing')
  assert.ok(audit.gaps.includes('scene/这个分类肯定不存在'))
})

test('新三轴走的是与元素轴相同的取用与渲染路径', { skip: !ROOT && '样本库未安装在本机' }, () => {
  // 三轴不该有第二套取用逻辑：一旦分叉，.notes.md 过滤、逐字校验、长度窗口
  // 这些已经踩过坑的规则就会在一条轴上悄悄失效。
  const axes = listSamples(ROOT)
  const scene = axes.scene[0]
  if (!scene) return // 该轴上还没有样本时无事可测
  const picked = pickExcerpts(ROOT, 'scene', scene, 1, 1200)
  assert.ok(picked.length >= 1, '能取出至少一段')
  assert.match(picked[0].source, /^scene\//)
  const block = renderBlock(picked)
  assert.ok(block.includes('（scene/' + scene + '.md）'), '出处行应标注轴与文件名')
})

test('审计头部列出所有被请求的轴，空轴不静默消失', { skip: !ROOT && '样本库未安装在本机' }, () => {
  const axes = listSamples(ROOT)
  const request = {
    genres: [axes.genre[0]],
    elements: [axes.element[0]],
    scenes: ['不存在的场合'],
    objects: ['不存在的器物'],
    perFile: 1,
    maxChars: 1200,
  }
  const text = renderAudit(auditRequest(ROOT, request), request)
  assert.match(text, /scenes=不存在的场合/)
  assert.match(text, /objects=不存在的器物/)
  assert.match(text, /缺口：/)
})

test('pickExcerpts rejects traversal names and symlinks that escape the axis directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-samples-escape-'))
  try {
    mkdirSync(join(root, 'genre'), { recursive: true })
    writeFileSync(join(root, 'genre', 'ok.md'), '## 样本 1 ·《样例》\n> ' + '正文'.repeat(70) + '\n')
    assert.throws(
      () => pickExcerpts(root, 'genre', '../../outside', 1, 1200),
      /invalid sample name/,
    )
    const outside = join(root, 'outside.md')
    writeFileSync(outside, '## 样本 1 ·《外部》\n> ' + '外部'.repeat(70) + '\n')
    symlinkSync(outside, join(root, 'genre', 'evil.md'))
    assert.throws(
      () => pickExcerpts(root, 'genre', 'evil', 1, 1200),
      /escapes its axis/,
    )
    const audit = auditRequest(root, { genres: ['../../outside'], perFile: 1, maxChars: 1200 })
    assert.equal(audit.rows[0].status, 'missing', 'a traversal name must never be read')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

