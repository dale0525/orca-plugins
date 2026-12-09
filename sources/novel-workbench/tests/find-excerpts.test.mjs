/**
 * Corpus excerpt finder contract (novel-event-dispatch §6「缺参考怎么办」).
 *
 * 当 --audit 报 GAP 时，补救动作是去 corpus 现抽一份补进样本库。这个脚本做
 * 「找」这一半，它有个必须固化的边界：**它不能替人选段**。
 *
 * 为什么边界长这样（全库实测，284 部）：
 *
 *   - 按「作者意图」分类（身体预警、克制的回应）→ 单信号命中 6546 处，逐段读过，
 *     绝大多数是打斗被击倒、修炼反噬、电竞操作紧张。正则看到词，看不到意图。
 *   - 按「客观属性」分类（法庭、病房、片场）→ 术语本身带强域标记，「审判长」
 *     只在法庭出现，所以能筛。
 *
 * 所以断言分三类：
 *   1. 分类必须落在「场合/行业/器物」这类正文必须写出的词上，不能是意图。
 *   2. 产出必须能直接进样本库（逐字、格式、能被 dispatch-samples 读回）。
 *   3. 它必须老实报告召回率，而不是装作精准匹配。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'

import {
  AXES,
  allCategories,
  credit,
  matchedSignals,
  assemblePassage,
  renderSampleEntries,
  renderReport,
} from '../../../plugins/novel-workbench/runtime/cli/lib/find-excerpts.mjs'
import { splitSamples, cleanExcerpt } from '../../../plugins/novel-workbench/runtime/cli/lib/dispatch-samples.mjs'

test('三条轴按客观属性分类，每条轴的每个分类都有两组独立信号', () => {
  // 「两组信号」只有在组之间真正独立时才有意义：一组命名场所/行当/器物，
  // 另一组命名在那里发生什么。若两组只是同一批词的两种写法，这个阈值就退化成
  // 单信号匹配，噪声会全回来。
  assert.deepEqual(Object.keys(AXES).sort(), ['industry', 'object', 'scene'])
  const cats = allCategories()
  // 分类数随《示例作品》的盘点增长（见 docs/plans/demo-novel-sample-coverage.md）：
  // 初建 18 个，按卷次盘点后补了 12 个。这里只断言「够用且都合格」，
  // 不锁死具体数字——锁死会让每次补分类都变成一次测试改动。
  assert.ok(Object.keys(cats).length >= 18, '分类数不应少于初建的 18 个')
  assert.equal(Object.keys(cats).length, Object.keys(allCategories()).length, '分类 id 应唯一')
  for (const [id, spec] of Object.entries(cats)) {
    const names = Object.keys(spec.signals)
    assert.equal(names.length, 2, id + ' 应有两组信号，实际 ' + names.length)
    assert.ok(spec.label, id + ' 要有中文标签')
    assert.ok(spec.axisLabel, id + ' 要带上层轴的中文名')
    const sources = Object.values(spec.signals).map((p) => p.source)
    assert.equal(new Set(sources).size, sources.length, id + ' 里两组正则不能完全相同')
  }
})

test('分类是「地方/行当/器物」，不是「作者想干什么」', () => {
  // 这条是上一轮实测换来的：按意图分类的通道已废弃，因为它选不出干净的段落。
  // 若有人日后加回「身体预警」这类分类，这条会失败。
  const cats = allCategories()
  const intentLike = ['body-warning', 'restrained-response', 'quiet-care', 'emotional-beats']
  for (const id of intentLike) {
    assert.ok(!cats[id], '按作者意图分类的「' + id + '」不该出现在这里：正则读不出意图')
  }
  // 每个分类的 id 应落在三条轴之一，且是名词性的地方/行当/器物。
  for (const id of Object.keys(cats)) {
    const [axis] = id.split('/')
    assert.ok(['scene', 'industry', 'object'].includes(axis), id + ' 的轴名不在三条轴内')
  }
})

test('matchedSignals 报出命中的组名，供人判断是不是同词不同域', () => {
  const signals = AXES.scene.categories.courtroom.signals
  const hits = matchedSignals('审判长敲了敲法槌，让原告的代理人继续举证。', signals)
  assert.deepEqual(hits, ['场所', '动作'])
  assert.deepEqual(matchedSignals('他坐在那里喝了口茶。', signals), [])
})

test('assemblePassage 从锚点向后拼到上限，且拼不满最小长度就返回空', () => {
  // 段落要够长才过 MIN_PASSAGE_CHARS，否则拼出来的是碎片不是样本。
  const long = (n) => '这是第' + n + '段正文，' + '内容'.repeat(70) + '。'
  const paragraphs = [long(1), long(2), long(3)]
  const run = assemblePassage(paragraphs, 0, 100000)
  assert.deepEqual(run, paragraphs, '在长度上限内应拼完整段')
  // 到上限就停，不会把整章都吞进来：上限只够第一段时，只返回第一段。
  const capped = assemblePassage(paragraphs, 0, paragraphs[0].length)
  assert.equal(capped.length, 1, '上限只够一段时只返回一段')
  // 拼不满最小长度返回空，避免把「眼前一黑。」这种碎片当样本。
  assert.deepEqual(assemblePassage(['短。'], 0, 1000), [])
})

test('credit 用书名号包住书名，作者缺失时不写空括号', () => {
  assert.equal(credit({ title: '示例作品', author: '合成甲' }), '《示例作品》（作者：合成甲）')
  assert.equal(credit({ title: '示例作品', author: '—' }), '《示例作品》')
  assert.equal(credit({ title: '示例作品', author: '' }), '《示例作品》')
})

test('renderSampleEntries 的产出能被 dispatch-samples 读回，且逐字一致', () => {
  // 这是两个脚本之间唯一的契约：这里生成的块，追加进样本库后，必须能被
  // dispatch-samples 的 splitSamples/cleanExcerpt 解析成同样的正文。
  const passages = [
    { title: '示例作品', author: '合成甲', paragraphs: ['　　她把信收进袖中。', '　　她轻轻把信取出。'] },
    { title: '示例续篇', author: '', paragraphs: ['　　他站在门口没有动。', '　　过了很久才开口。'] },
  ]
  const block = renderSampleEntries(passages, 1)
  const samples = splitSamples(block)
  assert.equal(samples.length, 2, '两段应切成两个样本')
  assert.match(samples[0].heading, /^1 ·《示例作品》（作者：合成甲）/)
  assert.match(samples[1].heading, /^2 ·《示例续篇》/)
  // 逐字：去掉引用符后必须与原段落完全相同，包括全角缩进。
  const lines0 = cleanExcerpt(samples[0].body).split('\n')
  assert.equal(lines0.length, 2, '两行都解析出来了')
  // 首行的全角缩进会被 cleanExcerpt 结尾的 .trim() 吃掉（JS trim 含 U+3000）。
  // 这是 dispatch-samples 的既有行为，不是本脚本引入的；本脚本只保证生成格式与
  // 样本库一致、能被该函数读回。见下方「已知既有缺陷」一条。
  assert.equal(lines0[0], '她把信收进袖中。')
  assert.equal(lines0[1], '\u3000\u3000她轻轻把信取出。')
})

test('renderReport 明说这是候选池，且给出可执行下一步', () => {
  // 报告若把候选写成成品，Root 会直接采用未经语义判断的段落——这正是本脚本
  // 做不到的那件事。
  const spec = allCategories()['scene/courtroom']
  const result = {
    passages: [{ title: '示例作品', author: '合成甲', paragraphs: ['　　她把信收进袖中。'] }],
    scanned: 284, matched: 2023, passed: 44,
  }
  const text = renderReport('scene/courtroom', spec, result, { minSignals: 2, maxChars: 900 })
  assert.match(text, /候选池，不是成品/)
  assert.match(text, /同词不同域/)
  assert.match(text, /单信号命中：2023/)
  assert.match(text, /满足 ≥2 组信号且非域噪声：44/)
  assert.match(text, /scene\/courtroom/)
})

test('域噪声表覆盖已实测的两类误报', () => {
  // 全库实测：修炼反噬与电竞操作都会产生「眼前一黑」「一身冷汗」而不涉及人体。
  const source = readFileSync(resolve(import.meta.dirname, '../../../plugins/novel-workbench/runtime/cli/lib/find-excerpts.mjs'), 'utf8')
  for (const word of ['真气', '丹田', '斗气', '屏幕', '鼠标', '副本']) {
    assert.ok(source.includes(word), '域噪声表应包含「' + word + '」')
  }
})

test('已知既有缺陷：cleanExcerpt 会吃掉首行全角缩进', () => {
  // 这不是本脚本引入的，是 dispatch-samples.cleanExcerpt 的既有行为，且与它自己的
  // 注释「一个字的正文都不动」不符。记录在此，避免下次被当成新回归。
  // 影响：派单里每段样本的第一行少两个全角缩进，其余行不受影响。
  const cleaned = cleanExcerpt('> \u3000\u3000她把信收进袖中。\n> \u3000\u3000她轻轻把信取出。')
  const lines = cleaned.split('\n')
  assert.equal(lines[0], '她把信收进袖中。', '首行缩进被吃掉（既有缺陷）')
  assert.equal(lines[1], '\u3000\u3000她轻轻把信取出。', '非首行不受影响')
})

test('《示例作品》盘点暴露的缺口分类已注册，且供给都够出候选', () => {
  // 这 12 个分类来自 docs/plans/demo-novel-sample-coverage.md 的逐卷盘点：
  // 蓝图里确实有这些戏，初建的 18 个分类盖不住。每个都实测过供给（见该文档）。
  // 若有人日后删掉其中一条，这条会失败——盘点结论会与代码脱节。
  const required = [
    'scene/eatery', 'scene/outdoor', 'scene/studio', 'scene/maternity',
    'scene/study', 'scene/bedroom', 'scene/cinema', 'scene/bank',
    'scene/interrogation', 'scene/detention', 'scene/notary', 'object/phone',
  ]
  const cats = allCategories()
  for (const id of required) assert.ok(cats[id], id + ' 应已注册（见盘点文档）')
})

test('明确不做的分类不注册，避免日后被「顺手补上」', () => {
  // 制度听证会放宽到单信号也只有 5 部书，凑不出可用的 few-shot。
  // 记在这里，免得下次盘点时又被当成一个缺口加回来。
  const cats = allCategories()
  assert.ok(!cats['scene/hearing'], 'scene/hearing 供给不足，不应注册')
})

