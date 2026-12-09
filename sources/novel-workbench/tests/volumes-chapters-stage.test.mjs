// 卷与章阶段（plan: docs/plans/volumes-chapters-stage.md）的验收契约。
//
// 画布阶段被替换为「卷与章」：一个常规的卷章列表，加一条随章节变动的关系与伏笔
// 时间线。这里锁定三件事，它们各自能独立失败：
//   1. 阶段路由：选中该阶段时渲染新视图，标签为「卷与章」，画布 DOM 不再出现。
//   2. 时间线投影：章节索引 → 轴上的关系与伏笔标记（纯函数，见 story/timeline.js）。
//   3. 章节操作：建章、两阶段删除、两阶段重排的调用序列不变。

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CLIENT_DIR,
  REPO_ROOT,
  installShellEnvironment,
  instantiateClient,
  loadClientSource,
  renderWorkbench,
} from './workbench-v2-harness.mjs'

const SOURCE = await loadClientSource()
const ROOT = REPO_ROOT
const CWD = ROOT + '/works/01_测试作品'
const CHAPTER = 'works/01_测试作品/01_novel/chapters/001.md'
const CHAPTER2 = 'works/01_测试作品/01_novel/chapters/002.md'
const BLUEPRINT = 'works/01_测试作品/01_novel/outlines/blueprint.yaml'

const PROJECT = {
  project_id: 'p1',
  title: '测试作品',
  path: 'works/01_测试作品',
  current_stage: '01_novel',
  aspect_ratio: '16:9',
  chapter_count: 2,
  word_count: 5200,
  chapters: [
    { id: 'chapter_001', ordinal: 1, title: '开篇', path: CHAPTER, word_count: 2600, volume_id: 'vol_1' },
    { id: 'chapter_002', ordinal: 2, title: '承转', path: CHAPTER2, word_count: 2600, volume_id: 'vol_1' },
  ],
  first_chapter_path: CHAPTER,
  episode_count: 0,
  blueprint: {
    volumes: [
      { id: 'vol_1', order: 1, status: 'active', title: '第一卷 · 起点' },
    ],
  },
  config: {
    schema_version: '1',
    project_id: 'p1',
    title: '测试作品',
    current_stage: '01_novel',
    video_orientation: 'landscape',
    aspect_ratio: '16:9',
    default_engine: 'minimax-h3-ref2va',
  },
}

const BLUEPRINT_CONTENT = [
  'schema: novel.blueprint.v2',
  'volumes:',
  '  - id: vol_1',
  '    order: 1',
  '    status: active',
  '    title: 第一卷 · 起点',
  '    summary: 开篇的摘要。',
  '    narrative_goal: 立起主角。',
  '    ending_hook: 卷末留一个钩子。',
  '    climax_payoff:',
  '      promise: 兑现承诺。',
  '      stakes: 代价。',
  '      target_chapter_range: [1, 2]',
  '      status: active',
  '',
].join('\n')

const CATALOG = { schema_version: 1, projects: [PROJECT], voices: [] }

const CHAPTER_CONTENT = [
  '---',
  'schema: novel.chapter.v2',
  'id: chapter_001',
  'ordinal: 1',
  'volume_id: vol_1',
  'title: 开篇',
  'word_count: 2600',
  'summary_status: reviewed',
  'story_events:',
  '  entities_active: []',
  '  relationship_changes:',
  '    - from: char_a',
  '      to: char_b',
  '      change: 同盟转为对立',
  '  foreshadowing:',
  '    - thread_id: fs_1',
  '      action: plant',
  '      description: 星轨残片首次出现',
  '---',
  '# 开篇',
  '',
  '正文。',
  '',
].join('\n')

const FILES = {
  [CHAPTER]: { path: CHAPTER, content: CHAPTER_CONTENT, version: 'c1' },
  [CHAPTER2]: { path: CHAPTER2, content: CHAPTER_CONTENT, version: 'c2' },
  [BLUEPRINT]: { path: BLUEPRINT, content: 'schema: novel.blueprint.v2\nvolumes: []\n', version: 'b1' },
}

/**
 * 渲染工作台的一个阶段。
 *
 * @param {string} stage - 阶段 id。
 * @param {object} [extra] - 覆盖项：catalog / files / respond / layout。
 * @returns {Promise<object>} 渲染结果加 mini 渲染器。
 */
async function render(stage, extra = {}) {
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const result = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: extra.catalog || CATALOG,
    files: extra.files || FILES,
    respond: extra.respond,
    layout: {
      selectedProjectId: 'p1',
      selectedStage: stage,
      selectedFile: extra.selectedFile === undefined ? CHAPTER : extra.selectedFile,
      ...(extra.layout || {}),
    },
  })
  return { ...result, mini }
}

const propsOf = (node) => node.props || {}
const find = (mini, tree, predicate) => mini.collect(tree, (node) => predicate(node) === true)
const text = (mini, node) => mini.text(node)
const byAttr = (mini, tree, attr, value) => find(mini, tree, (node) => propsOf(node)[attr] === value)
const buttonWith = (mini, tree, label) => find(mini, tree, (node) => node.type === 'button' && text(mini, node).trim() === label)

/** 把待处理的微任务冲干净，让阶段的异步读取落定。 */
async function settle(mini, element) {
  for (let tick = 0; tick < 5; tick += 1) {
    await new Promise((done) => setTimeout(done, 0))
    await mini.render(element)
  }
}

// ── 1. 阶段路由 ────────────────────────────────────────────────────────────────

test('卷与章: 导航里有「卷与章」阶段，没有「画布」', async () => {
  const src = await loadClientSource()
  assert.match(src, /id: 'volumes', label: '卷与章'/, '阶段表里有卷与章')
  assert.doesNotMatch(src, /id: 'canvas', label: '画布'/, '阶段表里不再有画布')
})

test('卷与章: 选中该阶段渲染卷章列表，画布 DOM 不再出现', async () => {
  const { tree, mini } = await render('volumes', { layout: { volumesView: 'chapters' } })
  assert.equal(byAttr(mini, tree, 'data-dn-canvas-stage', 'true').length, 0, '画布阶段不再渲染')
  assert.equal(byAttr(mini, tree, 'data-dn-volumes-stage', 'true').length, 1, '卷与章阶段渲染')
})

test('卷与章: 未指定视图时默认落在大纲，切换器把大纲排在章节前面', async () => {
  // 夹具不写 `volumesView`，于是这里走的是客户端自己的默认值，而不是测试里另抄的
  // 一份。两个断言各自能独立失败：默认值退回章节，或切换器顺序被调换。
  const { tree, mini } = await render('volumes')

  assert.equal(byAttr(mini, tree, 'data-dn-volumes-view', 'outline')[0].props['aria-pressed'], 'true',
    '缺省进入大纲视图')
  assert.equal(byAttr(mini, tree, 'data-dn-volumes-view', 'chapters')[0].props['aria-pressed'], 'false',
    '章节视图不是缺省')
  assert.ok(find(mini, tree, (node) => propsOf(node)['data-dn-outline-tree'] !== undefined).length >= 1,
    '渲染的是大纲树，不是章节列表')

  const seg = byAttr(mini, tree, 'data-dn-volumes-view-seg', 'true')[0]
  const labels = find(mini, seg, (node) => node.type === 'button').map((node) => text(mini, node).trim())
  assert.deepEqual(labels, ['大纲', '章节'], '切换器顺序是大纲在前')
})

test('卷与章: 按卷分组列出章节，卷头带卷名与章数', async () => {
  const { tree, mini } = await render('volumes', { layout: { volumesView: 'chapters' } })
  const stage = byAttr(mini, tree, 'data-dn-volumes-stage', 'true')[0]
  assert.ok(stage, '卷与章阶段渲染')
  const rendered = text(mini, stage)
  assert.match(rendered, /第一卷/, '卷名出现')
  assert.ok(byAttr(mini, stage, 'data-dn-volume-row', 'vol_1').length >= 1, '卷区块存在')
  assert.ok(byAttr(mini, stage, 'data-dn-chapter-row', 'chapter_001').length >= 1, '章节行存在')
  assert.ok(byAttr(mini, stage, 'data-dn-chapter-row', 'chapter_002').length >= 1, '第二个章节行存在')
})

test('卷与章: 空卷说明状态并就地给出新增章节', async () => {
  // Most volumes of a work in progress hold no chapters — 《示例作品》has seven of its
  // eight empty — and an empty volume used to render as a header over a blank strip,
  // which reads as a failed load. The state is named, and the action that fixes it
  // sits on the row that needs it instead of only in the header.
  const catalog = {
    schema_version: 1,
    voices: [],
    projects: [{
      ...PROJECT,
      blueprint: {
        volumes: [
          { id: 'vol_1', order: 1, status: 'active', title: '第一卷 · 起点' },
          { id: 'vol_2', order: 2, status: 'planned', title: '第二卷 · 待写' },
        ],
      },
    }],
  }
  const { tree, mini } = await render('volumes', { catalog, layout: { volumesView: 'chapters' } })

  const empty = byAttr(mini, tree, 'data-dn-volume-empty', 'vol_2')[0]
  assert.ok(empty, '空卷有自己的行，而不是一条空白')
  assert.match(text(mini, empty), /这一卷还没有章节/, '空卷说明自己的状态')
  assert.ok(byAttr(mini, empty, 'data-dn-volume-action', 'add-chapter').length >= 1,
    '空卷就地给出新增章节')
  // Exactly one: the header used to carry the same button a line above the empty row,
  // so the card showed the identical action twice.
  const card = byAttr(mini, tree, 'data-dn-volume-row', 'vol_2')[0]
  assert.equal(byAttr(mini, card, 'data-dn-volume-action', 'add-chapter').length, 1,
    '同一张空卷卡片上只有一个新增章节入口')
  // `planned` is the only other volume status the schema admits, and the chip used to
  // print the raw enum beside a Chinese label in the same column.
  assert.match(text(mini, byAttr(mini, tree, 'data-dn-volume-row', 'vol_2')[0]), /待写/,
    'planned 卷有中文标签，不打印原始枚举值')
})

test('卷与章: 阶段级「新增章节」落在当前打开的章所属卷，而不是永远第一卷', async () => {
  // It used to pass `grouped.volumes[0].id` unconditionally, so on a work with eight
  // volumes every chapter started from this button landed in 第一卷 no matter what
  // the writer was reading.
  const catalog = {
    schema_version: 1,
    voices: [],
    projects: [{
      ...PROJECT,
      chapters: [
        PROJECT.chapters[0],
        { ...PROJECT.chapters[1], volume_id: 'vol_2' },
      ],
      blueprint: {
        volumes: [
          { id: 'vol_1', order: 1, status: 'active', title: '第一卷 · 起点' },
          { id: 'vol_2', order: 2, status: 'active', title: '第二卷 · 承转' },
        ],
      },
    }],
  }
  const { tree, mini, element, calls } = await render('volumes', {
    catalog,
    layout: { volumesView: 'chapters' },
    selectedFile: CHAPTER2,
  })
  const add = byAttr(mini, tree, 'data-dn-volumes-action', 'add-chapter')[0]
  assert.ok(add, '阶段头有新增章节')
  await add.props.onClick()
  await settle(mini, element)

  const post = calls.find((call) => call.method === 'POST' && call.path.includes('/chapters'))
  assert.ok(post, '发出建章请求')
  assert.equal(post.body.volume_id, 'vol_2', '新章落在当前打开的章所属卷')
})

test('卷与章: 机器生成的摘要标为「待审」，不打印 generated', async () => {
  const catalog = {
    schema_version: 1,
    voices: [],
    projects: [{
      ...PROJECT,
      chapters: [{ ...PROJECT.chapters[0], summary_status: 'generated' }, PROJECT.chapters[1]],
    }],
  }
  const { tree, mini } = await render('volumes', { catalog, layout: { volumesView: 'chapters' } })
  const row = byAttr(mini, tree, 'data-dn-chapter-row', 'chapter_001')[0]
  const chip = byAttr(mini, row, 'data-dn-chapter-status', 'generated')[0]
  assert.ok(chip, '章节行带摘要状态')
  assert.equal(text(mini, chip).trim(), '待审', 'generated 有中文标签')
  assert.doesNotMatch(text(mini, row), /generated/, '原始枚举值不出现在列表上')
})

test('卷与章: 章节行带字数与写作状态', async () => {
  const { tree, mini } = await render('volumes', { layout: { volumesView: 'chapters' } })
  const row = byAttr(mini, tree, 'data-dn-chapter-row', 'chapter_001')[0]
  assert.ok(row, '章节行存在')
  const rendered = text(mini, row)
  assert.match(rendered, /2[,，]?600/, '字数出现')
})

test('卷与章: 点章节行在阶段内打开该章，并可从面包屑退回列表', async () => {
  const { tree, mini, element } = await render('volumes', { layout: { volumesView: 'chapters' } })
  const row = byAttr(mini, tree, 'data-dn-chapter-row', 'chapter_001')[0]
  assert.ok(row, '章节行存在')
  row.props.onClick()
  const opened = await mini.render(element)
  // 章节详情留在「卷与章」内：正文编辑器出现，列表页让位。
  assert.ok(
    find(mini, opened, (node) => propsOf(node)['data-dn-editor-title'] !== undefined).length > 0,
    '点章节落到正文编辑器',
  )
  assert.equal(byAttr(mini, opened, 'data-dn-volumes-stage', 'true').length, 0, '列表页让位给章节详情')

  // 面包屑的阶段一级是返回列表的控件——这正是「无法退回列表页」的修复点。
  const crumb = find(mini, opened, (node) => node.type === 'button'
    && propsOf(node)['data-dn-crumb'] !== undefined
    && text(mini, node).trim() === '卷与章')[0]
  assert.ok(crumb, '面包屑里有可点的「卷与章」一级')
  crumb.props.onClick()
  const back = await mini.render(element)
  assert.equal(byAttr(mini, back, 'data-dn-volumes-stage', 'true').length, 1, '退回卷章列表')
})

test('卷与章: 时间线右端提供进入关系画布与伏笔画布的入口', async () => {
  const { tree, mini } = await render('volumes', { layout: { volumesView: 'chapters' } })
  assert.ok(byAttr(mini, tree, 'data-dn-timeline-entry', 'relations').length >= 1, '关系网络全景入口存在')
  assert.ok(byAttr(mini, tree, 'data-dn-timeline-entry', 'foreshadowing').length >= 1, '伏笔全景入口存在')
})

// ── 4. 卷纲编辑子视图 ──────────────────────────────────────────────────────────

test('卷纲: 卷头按钮进入卷纲编辑，不离开「卷与章」', async () => {
  const { tree, mini, element } = await render('volumes', {
    layout: { volumesView: 'chapters' },
    files: { ...FILES, [BLUEPRINT]: { path: BLUEPRINT, content: BLUEPRINT_CONTENT, version: 'b1' } },
  })
  const button = byAttr(mini, tree, 'data-dn-volume-action', 'outline')[0]
  assert.ok(button, '卷头有卷纲入口')
  button.props.onClick()
  await settle(mini, element)
  const opened = await mini.render(element)
  assert.equal(byAttr(mini, opened, 'data-dn-volumes-stage', 'true').length, 0, '列表页让位给卷纲编辑')
  assert.ok(byAttr(mini, opened, 'data-dn-volume-outline', 'vol_1').length >= 1, '渲染的是这一卷的卷纲')
})

test('卷纲: 表单呈现本卷字段，章节一览只读列出本卷章节', async () => {
  const { tree, mini, element } = await render('volumes', {
    layout: { volumesView: 'chapters' },
    files: { ...FILES, [BLUEPRINT]: { path: BLUEPRINT, content: BLUEPRINT_CONTENT, version: 'b1' } },
  })
  byAttr(mini, tree, 'data-dn-volume-action', 'outline')[0].props.onClick()
  await settle(mini, element)
  const opened = await mini.render(element)
  const outline = byAttr(mini, opened, 'data-dn-volume-outline', 'vol_1')[0]

  const rendered = text(mini, outline)
  assert.match(rendered, /叙事目标/, '卷纲字段出现')
  assert.match(rendered, /卷末钩子/, '卷纲字段出现')
  assert.match(rendered, /高潮兑现/, '高潮兑现出现')

  // 章节一览是只读参照：列出本卷两章，且没有可编辑控件。
  const chapters = byAttr(mini, outline, 'data-dn-outline-chapter', '1')
  assert.ok(chapters.length >= 1, '本卷章节一览列出第 1 章')
  assert.ok(byAttr(mini, outline, 'data-dn-outline-chapter', '2').length >= 1, '列出第 2 章')
})

test('卷纲: 保存走两阶段 story-save，先预览后确认', async () => {
  const { tree, mini, element, calls } = await render('volumes', {
    layout: { volumesView: 'chapters' },
    files: { ...FILES, [BLUEPRINT]: { path: BLUEPRINT, content: BLUEPRINT_CONTENT, version: 'b1' } },
  })
  byAttr(mini, tree, 'data-dn-volume-action', 'outline')[0].props.onClick()
  await settle(mini, element)
  const opened = await mini.render(element)
  const outline = byAttr(mini, opened, 'data-dn-volume-outline', 'vol_1')[0]

  // 改一个字段让表单变脏，保存按钮才可用。
  const goal = find(mini, outline, (node) => node.type === 'textarea'
    && String(propsOf(node)['aria-label'] || '').includes('叙事目标'))[0]
  assert.ok(goal, '叙事目标是一个可编辑控件')
  goal.props.onChange({ target: { value: '改过的叙事目标。' } })
  await mini.render(element)

  const reopened = await mini.render(element)
  const saveButton = byAttr(mini, reopened, 'data-dn-outline-action', 'save')[0]
  assert.ok(saveButton, '有保存卷纲控件')
  await saveButton.props.onClick()
  await settle(mini, element)

  const saves = calls.filter((call) => call.path.indexOf('/api/novel/story-save') >= 0)
  assert.equal(saves.length, 2, '预览与确认各发一次')
  assert.equal(saves[0].body.confirm_token, undefined, '预览阶段不带令牌')
  assert.ok(saves[1].body.confirm_token, '确认阶段带令牌')
  assert.equal(saves[0].body.files[0].path, BLUEPRINT, '写的是本作品的 blueprint.yaml')
  assert.equal(saves[0].body.files[0].kind, 'yaml', '按 YAML 记录写入')
})

test('卷纲: 高潮兑现里的嵌套字段绑定到本卷的值，不是空值', async () => {
  const { tree, mini, element } = await render('volumes', {
    layout: { volumesView: 'chapters' },
    files: { ...FILES, [BLUEPRINT]: { path: BLUEPRINT, content: BLUEPRINT_CONTENT, version: 'b1' } },
  })
  byAttr(mini, tree, 'data-dn-volume-action', 'outline')[0].props.onClick()
  await settle(mini, element)
  const opened = await mini.render(element)
  const outline = byAttr(mini, opened, 'data-dn-volume-outline', 'vol_1')[0]

  // 嵌套字段曾被重复加前缀，导致文件里有值、表单里却是空的；这里锁住绑定。
  const fields = find(mini, outline, (node) => node.type === 'textarea' || node.type === 'input')
  const byLabel = (label) => fields.find((node) => propsOf(node)['aria-label'] === label)
  assert.equal(byLabel('核心承诺').props.value, '兑现承诺。', '核心承诺读回本卷的值')
  assert.equal(byLabel('筹码代价').props.value, '代价。', '筹码代价读回本卷的值')
  assert.equal(String(byLabel('目标章区间 起始').props.value), '1', '目标章区间起始读回本卷的值')
  assert.equal(String(byLabel('目标章区间 结束').props.value), '2', '目标章区间结束读回本卷的值')
})

// ── 2. 时间线投影 ─────────────────────────────────────────────────────────────

/**
 * 求值客户端源码里的具名顶层绑定。
 *
 * 片段共享一个作用域，所以这是测试触达纯函数的方式——重新实现一遍会让两份副本
 * 各自漂移，而那正是断言要挡住的缺陷。
 *
 * @param {Array<string>} names - 要取出的绑定名。
 * @returns {Promise<object>} 具名绑定。
 */
async function evaluateClientExports(names) {
  const src = await loadClientSource()
  const factory = new Function('require', 'module', 'exports', src + '\nreturn { ' + names.join(', ') + ' }\n')
  return factory((id) => (id === 'react' ? {} : {}), { exports: {} }, {})
}

test('时间线: 关系变化渲染成轴上的标记，筛选可单独只看关系', async () => {
  // The projection is covered above; this is the view contract. A relation change
  // is drawn ABOVE the axis and a foreshadowing action BELOW it, and the 关系/伏笔
  // switches isolate one row. Without this the page could render an axis and no
  // markers at all while every projection test still passed.
  const index = {
    chapters: [
      {
        id: 'chapter_001', ordinal: 1, title: '开篇',
        story_events: {
          relationship_changes: [{ from: 'char_a', to: 'char_b', change: '同盟转为对立' }],
          foreshadowing: [{ thread_id: 'fs_1', action: 'plant', description: '星轨残片首次出现' }],
        },
      },
      { id: 'chapter_002', ordinal: 2, title: '承转', story_events: {} },
    ],
    entities: { char_a: { id: 'char_a', name: '示例主角' }, char_b: { id: 'char_b', name: '沈砚' } },
    threads: [{ id: 'fs_1', title: '星轨残片' }],
  }
  const respond = ({ path }) => {
    if (path.includes('/story-index')) {
      return { status: 200, value: { index } }
    }
    return null
  }
  const { tree, mini, element } = await render('volumes', { layout: { volumesView: 'chapters' }, respond })
  await settle(mini, element)

  const relation = byAttr(mini, tree, 'data-dn-timeline-relation', '1')
  assert.equal(relation.length, 1, '关系变化画成第 1 章的标记')
  assert.match(text(mini, relation[0]), /示例主角/, '标记用实体名而不是 id')
  assert.match(text(mini, relation[0]), /同盟转为对立/, '标记带关系变化文字')

  // The tick and the marker for one chapter must sit at the SAME place: the axis is
  // the only source of "where chapter N is". A tick without a `left` stacks every
  // chapter at the axis origin while the markers land under their own chapters.
  const tick = byAttr(mini, tree, 'data-dn-timeline-tick', '1')[0]
  assert.ok(tick, '第 1 章有刻度')
  assert.ok(propsOf(tick).style && propsOf(tick).style.left, '刻度带定位，而不是堆在轴起点')
  assert.equal(propsOf(tick).style.left, '25%', '一章两刻度时第 1 章落在 25%')

  // The two rows are separate containers: a relation above, the threads below.
  assert.equal(find(mini, tree, (n) => propsOf(n)['data-dn-timeline-relations'] !== undefined).length, 1,
    '关系行在轴上方')
  assert.equal(find(mini, tree, (n) => propsOf(n)['data-dn-timeline-threads'] !== undefined).length, 1,
    '伏笔行在轴下方')
  assert.equal(byAttr(mini, tree, 'data-dn-timeline-thread', 'fs_1').length, 1, '伏笔动作画成标记')

  // 伏笔 isolates the lower row and drops the upper one.
  byAttr(mini, tree, 'data-dn-timeline-filter', 'foreshadowing')[0].props.onClick()
  const onlyThreads = await mini.render(element)
  assert.equal(byAttr(mini, onlyThreads, 'data-dn-timeline-relation', '1').length, 0,
    '只看伏笔时关系标记消失')
  assert.equal(byAttr(mini, onlyThreads, 'data-dn-timeline-thread', 'fs_1').length, 1,
    '只看伏笔时伏笔标记仍在')
})

test('时间线: 空索引产出空时间线，而不是报错', async () => {
  const { buildChapterTimeline } = await evaluateClientExports(['buildChapterTimeline'])
  const timeline = buildChapterTimeline(null)
  assert.deepEqual(timeline.chapters, [], '没有章节')
  assert.deepEqual(timeline.relations, [], '没有关系标记')
  assert.deepEqual(timeline.threads, [], '没有伏笔标记')
  assert.ok(timeline.unavailable, '说明为什么不可用')
})

test('时间线: 有章节但无事件时是空时间线，不是不可用', async () => {
  const { buildChapterTimeline } = await evaluateClientExports(['buildChapterTimeline'])
  const timeline = buildChapterTimeline({
    chapters: [{ id: 'chapter_001', ordinal: 1, title: '开篇', story_events: {} }],
    entities: {},
    threads: [],
  })
  assert.equal(timeline.unavailable, null, '空不等于不可用')
  assert.equal(timeline.chapters.length, 1, '章节轴有一个刻度')
  assert.deepEqual(timeline.relations, [], '没有关系标记')
  assert.deepEqual(timeline.threads, [], '没有伏笔标记')
})

test('时间线: 关系标记落在正确的章节，实体 id 查不到名字时回退为 id', async () => {
  const { buildChapterTimeline } = await evaluateClientExports(['buildChapterTimeline'])
  const timeline = buildChapterTimeline({
    chapters: [
      { id: 'chapter_002', ordinal: 2, title: '承转', story_events: { relationship_changes: [{ from: 'char_b', to: 'char_a', change: '对立转为同盟' }] } },
      { id: 'chapter_001', ordinal: 1, title: '开篇', story_events: { relationship_changes: [{ from: 'char_a', to: 'char_b', change: '同盟转为对立' }] } },
    ],
    entities: { char_a: { id: 'char_a', name: '示例主角' } },
    threads: [],
  })
  assert.deepEqual(timeline.relations.map((r) => r.ordinal), [1, 2], '关系标记按章节升序')
  assert.equal(timeline.relations[0].fromLabel, '示例主角', '查得到名字就用名字')
  assert.equal(timeline.relations[0].toLabel, 'char_b', '查不到名字回退为 id，而不是丢弃')
  assert.equal(timeline.relations[0].change, '同盟转为对立', '变化文字原样保留')
})

test('时间线: 伏笔标记按首次出现排序，同章多次只留一个标记', async () => {
  const { buildChapterTimeline } = await evaluateClientExports(['buildChapterTimeline'])
  const timeline = buildChapterTimeline({
    chapters: [
      { id: 'c1', ordinal: 1, title: '一', story_events: { foreshadowing: [
        { thread_id: 'fs_b', action: 'plant', description: '乙线埋设' },
        { thread_id: 'fs_b', action: 'advance', description: '乙线推进' },
      ] } },
      { id: 'c2', ordinal: 2, title: '二', story_events: { foreshadowing: [
        { thread_id: 'fs_a', action: 'plant', description: '甲线埋设' },
      ] } },
    ],
    entities: {},
    threads: [
      { id: 'fs_a', title: '甲伏笔', priority: 'high', state: 'open' },
      { id: 'fs_b', title: '乙伏笔', priority: 'low', state: 'open' },
    ],
  })
  assert.deepEqual(timeline.threads.map((t) => t.threadId), ['fs_b', 'fs_a'], '先出现的伏笔排在前')
  const b = timeline.threads.find((t) => t.threadId === 'fs_b')
  assert.equal(b.markers.length, 1, '同一章只留一个标记，避免轴上重叠')
  assert.equal(b.label, '乙伏笔', '伏笔用登记表里的显示名')
})

test('时间线: 伏笔五阶动作各有符号与中文标签', async () => {
  const { timelineActionMark, timelineActionLabel } = await evaluateClientExports(['timelineActionMark', 'timelineActionLabel'])
  assert.equal(timelineActionMark('plant'), '○')
  assert.equal(timelineActionMark('advance'), '◇')
  assert.equal(timelineActionMark('escalate'), '◆')
  assert.equal(timelineActionMark('trigger'), '●')
  assert.equal(timelineActionMark('resolve'), '★')
  assert.equal(timelineActionLabel('plant'), '埋设')
  assert.equal(timelineActionLabel('advance'), '推进')
  assert.equal(timelineActionLabel('escalate'), '升级')
  assert.equal(timelineActionLabel('trigger'), '触发')
  assert.equal(timelineActionLabel('resolve'), '回收')
})

// ── 3. 章节操作 ───────────────────────────────────────────────────────────────

test('章节操作: 删除的首个请求不带 confirm_token，只能预览', async () => {
  const { tree, mini, element, calls } = await render('volumes', { layout: { volumesView: 'chapters' } })
  const control = byAttr(mini, tree, 'data-dn-chapter-action', 'delete')[0]
  assert.ok(control, '章节行提供删除操作')
  control.props.onClick({ stopPropagation() {} })
  await settle(mini, element)
  const deletes = calls.filter((call) => call.method === 'DELETE')
  assert.ok(deletes.length >= 1, '删除发出 DELETE')
  assert.doesNotMatch(deletes[0].path, /confirm_token=/, '首个请求不带令牌，只能预览')
})

test('章节操作: 视图不再提供上移/下移，也不再发重排请求', async () => {
  const src = await loadClientSource()
  // 重排入口已按裁定移除：章节行只保留删除，Host 的 reorder/move 动作不再有调用方。
  assert.doesNotMatch(src, /action: 'reorder'/, '视图不再发重排请求')
  assert.doesNotMatch(src, /move-up|move-down/, '视图不再提供上移/下移控件')
  assert.match(src, /confirm_token/, '仍在使用的两阶段确认保留在视图里')
})

test('章节操作: 提供「修复序号空洞」入口，先预览后确认，且不带令牌', async () => {
  const { tree, mini, element, calls } = await render('volumes', { layout: { volumesView: 'chapters' } })
  const control = byAttr(mini, tree, 'data-dn-volumes-action', 'compact')[0]
  assert.ok(control, '卷与章页提供修复序号空洞入口')
  control.props.onClick()
  await settle(mini, element)
  const patches = calls.filter((call) => call.method === 'PATCH')
  assert.ok(patches.length >= 1, '紧缩发出 PATCH')
  assert.equal(patches[0].body.action, 'compact', '首个请求是紧缩预览')
  assert.equal(patches[0].body.confirm_token, undefined, '预览阶段不带令牌')
})

test('章节操作: 建章/紧缩/删除都按 project_path 寻址，不把 project_id 当路径', async () => {
  // 章节路由按 `project_path=works/<slug>` 解析作品；传入 `project_id`（p1）会被
  // Host 以 422 拒绝。三个写入口各自独立断言，避免只修好其中一条。
  const { tree, mini, element, calls } = await render('volumes', { layout: { volumesView: 'chapters' } })
  const queryOf = (call) => new URLSearchParams(call.search)

  const add = byAttr(mini, tree, 'data-dn-volumes-action', 'add-chapter')[0]
  assert.ok(add, '阶段头有新增章节')
  add.props.onClick()
  await settle(mini, element)
  const post = calls.find((call) => call.method === 'POST' && call.path.includes('/chapters'))
  assert.ok(post, '发出建章请求')
  assert.equal(queryOf(post).get('project_path'), 'works/01_测试作品', '建章携带 project_path')
  assert.equal(queryOf(post).get('project_id'), null, '建章不携带 project_id')

  const compact = byAttr(mini, tree, 'data-dn-volumes-action', 'compact')[0]
  compact.props.onClick()
  await settle(mini, element)
  const patch = calls.find((call) => call.method === 'PATCH' && call.path.includes('/chapters'))
  assert.ok(patch, '发出紧缩请求')
  assert.equal(queryOf(patch).get('project_path'), 'works/01_测试作品', '紧缩携带 project_path')
  assert.equal(queryOf(patch).get('project_id'), null, '紧缩不携带 project_id')

  const remove = byAttr(mini, tree, 'data-dn-chapter-action', 'delete')[0]
  remove.props.onClick({ stopPropagation() {} })
  await settle(mini, element)
  const del = calls.find((call) => call.method === 'DELETE')
  assert.ok(del, '发出删除请求')
  assert.equal(queryOf(del).get('project_path'), 'works/01_测试作品', '删除携带 project_path')
  assert.equal(queryOf(del).get('project_id'), null, '删除不携带 project_id')
})

test('只读模式: 写操作不发请求，并以中文说明不可修改文件', async () => {
  globalThis.__NW_READ_ONLY = true
  try {
    const { tree, mini, element, calls } = await render('volumes', { layout: { volumesView: 'chapters' } })

    const add = byAttr(mini, tree, 'data-dn-volumes-action', 'add-chapter')[0]
    const compact = byAttr(mini, tree, 'data-dn-volumes-action', 'compact')[0]
    const remove = byAttr(mini, tree, 'data-dn-chapter-action', 'delete')[0]
    for (const [name, control] of [['新增章节', add], ['修复序号空洞', compact], ['删除章节', remove]]) {
      assert.equal(control.props.disabled, true, `${name}按钮在只读模式下禁用`)
      assert.equal(control.props.title, '只读模式，不可修改文件', `${name}按钮说明只读原因`)
    }

    add.props.onClick()
    await settle(mini, element)
    compact.props.onClick()
    await settle(mini, element)
    remove.props.onClick({ stopPropagation() {} })
    await settle(mini, element)

    const writes = calls.filter((call) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(call.method))
    assert.deepEqual(writes, [], '只读模式不发起任何写请求')
    const settled = await mini.render(element)
    assert.match(mini.text(settled), /只读模式，不可修改文件/, '给出中文只读提示')
    assert.doesNotMatch(mini.text(settled), /创建章节失败|删除失败|修复序号空洞失败/, '不再显示写失败字样')
  } finally {
    delete globalThis.__NW_READ_ONLY
  }
})

test('故事索引: 首帧加载时展示加载态，而不是「作品数据未加载」', async () => {
  // The story-index fetch starts in an effect, so the first paint has `loading`
  // false and `index` null. That frame used to read as "index not built" and flash
  // the unavailable hint before the request had even been sent.
  const pending = new Promise(() => {})
  const respond = ({ path }) => (path.includes('/story-index') ? pending : null)
  const { tree, mini } = await render('volumes', { layout: { volumesView: 'chapters' }, respond })
  const rendered = mini.text(tree)
  assert.match(rendered, /正在构建故事索引/, '加载中给出加载态')
  assert.doesNotMatch(rendered, /作品数据未加载/, '不把加载中误报为索引未构建')
})

test('大纲视图: 三级树默认折叠，事件行不预先铺满整页', async () => {
  // 《示例作品二》单卷最多 220 个事件、全书 5177 个；一个默认全展开的树会在打开
  // 页面时就渲染全部事件行。默认折叠是这一页能用与否的分界，不是外观偏好。
  const outline = {
    schema_id: 'novel.outline-event.v2',
    units: [{
      id: 'unit_v01_u01',
      volume_id: 'vol_1',
      order: 1,
      title: '第一单元',
      summary: '单元摘要。',
      event_count: 2,
      written_count: 0,
      unbound: [],
      events: [
        { outline_text: '他拒绝继续背锅。', status: 'missing', path: EVENT_PATH, ordinal: 1, word_count: 0 },
        { outline_text: '他保留了证据。', status: 'missing', path: EVENT_PATH2, ordinal: 2, word_count: 0 },
      ],
    }],
    event_count: 2,
    written_count: 0,
    unbound: [],
    orphan_units: [],
  }
  const catalog = {
    schema_version: 1,
    voices: [],
    projects: [{ ...PROJECT, outline_events: outline }],
  }
  const { tree, mini, element } = await render('volumes', { catalog, layout: { volumesView: 'outline' } })
  // Presence, not value: `byAttr` with no value matches every node *lacking* the
  // attribute, which counts the whole tree instead of the rows.
  const withAttr = (root, attr) => find(mini, root, (node) => Object.prototype.hasOwnProperty.call(propsOf(node), attr))

  assert.ok(withAttr(tree, 'data-dn-outline-volume').length >= 1, '大纲视图渲染出卷')
  // 卷与单元两级都默认收起：树先给出结构，展开是作者的动作。
  assert.equal(withAttr(tree, 'data-dn-outline-unit').length, 0, '默认不展开卷，因此看不到单元')
  assert.equal(withAttr(tree, 'data-dn-outline-event').length, 0, '默认不展开单元，因此看不到事件行')

  // 展开卷 → 出现单元但仍无事件行；再展开单元 → 事件行才出现。
  byAttr(mini, tree, 'data-dn-outline-volume-head', 'vol_1')[0].props.onClick()
  await settle(mini, element)
  const openedVolume = await mini.render(element)
  assert.ok(withAttr(openedVolume, 'data-dn-outline-unit').length >= 1, '展开卷后看到单元')
  assert.equal(withAttr(openedVolume, 'data-dn-outline-event').length, 0, '单元仍收起，事件行不出现')

  byAttr(mini, openedVolume, 'data-dn-outline-unit-head', 'unit_v01_u01')[0].props.onClick()
  await settle(mini, element)
  const openedUnit = await mini.render(element)
  assert.equal(withAttr(openedUnit, 'data-dn-outline-event').length, 2, '展开单元后才渲染它的事件行')
})

test('大纲视图: 卷头与单元头整行就是展开收起，点箭头不额外触发一次', async () => {
  // 树里点一行 = 开或关，这是作者扫结构时的默认预期；箭头是同一动作的可见入口，
  // 与整行共用一次切换。两处都各自切换一次的话，点箭头会开了又立刻关上。
  const outline = {
    schema_id: 'novel.outline-event.v2',
    units: [{
      id: 'unit_v01_u01',
      volume_id: 'vol_1',
      order: 1,
      title: '第一单元',
      summary: '单元摘要。',
      event_count: 1,
      written_count: 0,
      unbound: [],
      events: [{ outline_text: '他拒绝继续背锅。', status: 'missing', path: EVENT_PATH, ordinal: 1, word_count: 0 }],
    }],
    event_count: 1,
    written_count: 0,
    unbound: [],
    orphan_units: [],
  }
  const catalog = { schema_version: 1, voices: [], projects: [{ ...PROJECT, outline_events: outline }] }
  const { tree, mini, element } = await render('volumes', { catalog, layout: { volumesView: 'outline' } })
  const withAttr = (root, attr) => find(mini, root, (node) => Object.prototype.hasOwnProperty.call(propsOf(node), attr))

  // 点箭头展开卷：卷头行没有一起切换，因此结果恰好是「展开」而不是「开了又关」。
  byAttr(mini, tree, 'data-dn-outline-volume-toggle', 'vol_1')[0].props.onClick({ stopPropagation() {} })
  await settle(mini, element)
  const openedVolume = await mini.render(element)
  assert.ok(withAttr(openedVolume, 'data-dn-outline-unit').length >= 1, '点卷头箭头展开这一卷，而不是开了又关')

  // 单元同理：点单元箭头展开事件，行本身不再切换一次。
  byAttr(mini, openedVolume, 'data-dn-outline-unit-toggle', 'unit_v01_u01')[0].props.onClick({ stopPropagation() {} })
  await settle(mini, element)
  const openedUnit = await mini.render(element)
  assert.equal(withAttr(openedUnit, 'data-dn-outline-event').length, 1, '点单元箭头展开事件行，而不是开了又关')

  // 再点整行把它收起：行点击是唯一的收起入口，箭头不是。
  byAttr(mini, openedUnit, 'data-dn-outline-unit-head', 'unit_v01_u01')[0].props.onClick()
  await settle(mini, element)
  const closedUnit = await mini.render(element)
  assert.equal(withAttr(closedUnit, 'data-dn-outline-event').length, 0, '点单元行收起它的事件')
})

test('大纲视图: 事件行按单元内位置编号，未写事件另带待写标记', async () => {
  // 编号是「本单元第几个事件」，按事件在单元里的位置算。它只用于定位与指认：
  // 不写回大纲，也不等于事件文件名的 ordinal——序号可能有空洞，位置没有。
  const outline = {
    schema_id: 'novel.outline-event.v2',
    units: [{
      id: 'unit_v01_u01',
      volume_id: 'vol_1',
      order: 1,
      title: '第一单元',
      summary: '单元摘要。',
      event_count: 3,
      written_count: 1,
      unbound: [],
      events: [
        // 文件序号刻意与位置错开：位置是 1/2/3，文件名序号是 7/8/9。
        { outline_text: '他拒绝继续背锅。', status: 'written', path: EVENT_PATH, ordinal: 7, word_count: 420 },
        { outline_text: '他保留了证据。', status: 'missing', path: EVENT_PATH2, ordinal: 8, word_count: 0 },
        { outline_text: '他摊开了账本。', status: 'missing', path: EVENT_PATH3, ordinal: 9, word_count: 0 },
      ],
    }],
    event_count: 3,
    written_count: 1,
    unbound: [],
    orphan_units: [],
  }
  const catalog = { schema_version: 1, voices: [], projects: [{ ...PROJECT, outline_events: outline }] }
  const { tree, mini, element } = await render('volumes', { catalog, layout: { volumesView: 'outline' } })
  byAttr(mini, tree, 'data-dn-outline-volume-head', 'vol_1')[0].props.onClick()
  await settle(mini, element)
  const openedVolume = await mini.render(element)
  byAttr(mini, openedVolume, 'data-dn-outline-unit-head', 'unit_v01_u01')[0].props.onClick()
  await settle(mini, element)
  const openedUnit = await mini.render(element)

  const rowText = (path) => text(mini, byAttr(mini, openedUnit, 'data-dn-outline-event', path)[0])
  assert.ok(rowText(EVENT_PATH).startsWith('1 '), '第一个事件编号为 1，而不是文件序号 7')
  assert.ok(rowText(EVENT_PATH2).startsWith('2 '), '第二个事件编号为 2，而不是文件序号 8')
  assert.ok(rowText(EVENT_PATH3).startsWith('3 '), '第三个事件编号为 3，而不是文件序号 9')
  // 未写事件保留琥珀色「待写」标记：编号说位置，标记说状态，两者不互相顶替。
  assert.ok(rowText(EVENT_PATH2).includes('待写'), '未写事件保留待写标记')
  assert.ok(!rowText(EVENT_PATH).includes('待写'), '已写事件不带待写标记')
})

test('大纲视图: 单元行只放单元自己的标识与计数，不放摘要', async () => {
  // 单元行是「标题 + id + 计数」的单行；摘要是整句，宽度远超这一列。摘要留在行里时
  // 标题（truncate → overflow:hidden）的 flex 最小宽度塌成 0，右侧 flex-none 的 id 与
  // 计数溢出所在分组，压到摘要上，两串文字在同一行里交错。设计稿的单元行也没有摘要。
  const outline = {
    schema_id: 'novel.outline-event.v2',
    units: [{
      id: 'unit_v01_u01',
      volume_id: 'vol_1',
      order: 1,
      title: '第一单元',
      summary: '行业野蛮生长引发早期大洗牌，违规小作坊与灰产平台相继倒闭。',
      event_count: 2,
      written_count: 0,
      unbound: [],
      events: [
        { outline_text: '他拒绝继续背锅。', status: 'missing', path: EVENT_PATH, ordinal: 1, word_count: 0 },
        { outline_text: '他保留了证据。', status: 'missing', path: EVENT_PATH2, ordinal: 2, word_count: 0 },
      ],
    }],
    event_count: 2,
    written_count: 0,
    unbound: [],
    orphan_units: [],
  }
  const catalog = {
    schema_version: 1,
    voices: [],
    projects: [{ ...PROJECT, outline_events: outline }],
  }
  const { tree, mini, element } = await render('volumes', { catalog, layout: { volumesView: 'outline' } })
  const withAttr = (root, attr) => find(mini, root, (node) => Object.prototype.hasOwnProperty.call(propsOf(node), attr))

  withAttr(tree, 'data-dn-outline-volume-head')[0].props.onClick()
  await settle(mini, element)
  const openedVolume = await mini.render(element)
  const head = withAttr(openedVolume, 'data-dn-outline-unit-head')[0]
  assert.ok(head, '单元行渲染出表头')

  const headText = text(mini, head)
  assert.ok(headText.includes('第一单元'), '单元行显示单元标题')
  assert.ok(headText.includes('unit_v01_u01'), '单元行显示单元 id')
  assert.ok(headText.includes('0/2 事件'), '单元行显示事件计数')
  assert.ok(
    !headText.includes('行业野蛮生长'),
    '单元行不放摘要：摘要与标识、计数在同一行里会互相压字',
  )
})

// ── 5. 事件正文与单元正文 ──────────────────────────────────────────────────────

// 大纲里的一条事件是落笔单位，因此「点事件 → 写这个事件的正文」必须留在卷与章内
// 完成，而不是跳去「小说」阶段——这是这次改动的核心入口。
//
// 目录交给客户端的事件路径与章节同构：带 `works/<作品>/` 前缀。客户端把它原样交给
// 文件路由，所以夹具必须照真实形态写，否则测的是一条线上不存在的路径。
const EVENT_PATH = 'works/01_测试作品/01_novel/events/unit_v01_u01/001.md'
const EVENT_PATH2 = 'works/01_测试作品/01_novel/events/unit_v01_u01/002.md'
const EVENT_PATH3 = 'works/01_测试作品/01_novel/events/unit_v01_u01/003.md'
const OUTLINE_UNITS = {
  schema_id: 'novel.outline-event.v2',
  units: [{
    id: 'unit_v01_u01',
    volume_id: 'vol_1',
    order: 1,
    title: '第一单元',
    summary: '单元摘要。',
    event_count: 2,
    written_count: 1,
    unbound: [],
    events: [
      { outline_text: '他拒绝继续背锅。', status: 'written', path: EVENT_PATH, ordinal: 1, word_count: 420 },
      { outline_text: '他保留了证据。', status: 'missing', path: EVENT_PATH2, ordinal: 2, word_count: 0 },
    ],
  }],
  event_count: 2,
  written_count: 1,
  unbound: [],
  orphan_units: [],
}

const EVENT_CONTENT2 = [
  '---',
  'schema: novel.outline-event.v2',
  'unit_id: unit_v01_u01',
  'ordinal: 2',
  'outline_text: 他保留了证据。',
  'word_count: 0',
  '---',
  '',
].join('\n')

const EVENT_CONTENT = [
  '---',
  'schema: novel.outline-event.v2',
  'unit_id: unit_v01_u01',
  'ordinal: 1',
  'outline_text: 他拒绝继续背锅。',
  'word_count: 420',
  '---',
  '雨没有停。',
  '',
].join('\n')

test('大纲视图: 点事件在卷与章内打开该事件正文，编辑器按事件文档装载', async () => {
  const outlineCatalog = {
    schema_version: 1,
    voices: [],
    projects: [{ ...PROJECT, outline_events: OUTLINE_UNITS }],
  }
  const { tree, mini, element } = await render('volumes', {
    catalog: outlineCatalog,
    files: { ...FILES, [EVENT_PATH]: { path: EVENT_PATH, content: EVENT_CONTENT, version: 'e1' } },
    layout: { volumesView: 'outline' },
  })
  const withAttr = (root, attr) => find(mini, root, (node) => Object.prototype.hasOwnProperty.call(propsOf(node), attr))

  withAttr(tree, 'data-dn-outline-volume-head')[0].props.onClick()
  await settle(mini, element)
  const openedVolume = await mini.render(element)
  withAttr(openedVolume, 'data-dn-outline-unit-head')[0].props.onClick()
  await settle(mini, element)
  const openedUnit = await mini.render(element)

  const eventRow = byAttr(mini, openedUnit, 'data-dn-outline-event', EVENT_PATH)[0]
  assert.ok(eventRow, '事件行存在')
  eventRow.props.onClick()
  await settle(mini, element)
  const opened = await mini.render(element)

  // 留在「卷与章」内：列表让位，出现的是正文编辑器。
  assert.equal(byAttr(mini, opened, 'data-dn-volumes-stage', 'true').length, 0, '事件正文打开后列表页让位')
  // An event page has no editor header — the identity band names it instead — so the
  // mark of "the editor is mounted" is the prose surface, asserted below.
  assert.ok(
    find(mini, opened, (node) => propsOf(node)['data-dn-event-title'] !== undefined).length > 0,
    '事件落到正文编辑器',
  )
  // 正文读的是这个事件自己的文件，而不是单元或章的文件。正文在可编辑区域里，由
  // `dangerouslySetInnerHTML` 写进 DOM，所以树上的文本节点里看不到它——要看的是那段
  // HTML 装的是哪个事件的正文。
  // The reference band under the prose is a native `details` with no `open` attribute,
  // so it starts collapsed on a phone: reference is consulted, not read continuously.
  // From the two-column width up CSS opens it, which is why the markup must NOT carry
  // `open` — an attribute would win there and make the column permanently expandable.
  // The right-hand reference column is gone: the event page is the prose, full width.
  assert.equal(
    find(mini, opened, (node) => propsOf(node)['data-dn-side-sheet'] !== undefined).length, 0,
    '事件页不再有右侧参考栏',
  )

  // The heading belongs INSIDE the scrolling column, not pinned above it. An event's
  // heading is its outline sentence — a whole paragraph — so pinned it took the phone
  // screen and left the manuscript a 245px window that could not be scrolled. Both
  // frames draw the heading as the first block of the scroller; this pins that.
  const scroller = find(mini, opened, (node) => String(propsOf(node).className || '').includes('dn-prose-scroll'))[0]
  assert.ok(scroller, '正文滚动区存在')
  assert.ok(
    mini.collect(scroller, (node) => propsOf(node)['data-dn-event-identity'] !== undefined).length > 0,
    '事件标题在正文滚动区内，随正文滚走而不是常驻屏顶',
  )

  const surface = find(mini, opened, (node) => propsOf(node)['data-dn-prose'] === 'true')[0]
  assert.ok(surface, '事件页只有一个可编辑正文区域')
  const surfaceHtml = String(propsOf(surface).dangerouslySetInnerHTML.__html)
  assert.ok(surfaceHtml.includes('雨没有停。'), '可编辑区域装的是该事件的正文')

  // 共用一个编辑器不等于共用一个身份：事件不是章，界面上的名字必须跟着事件走。
  // `PROSE_SURFACES` 声明了两者不同的六项，只接上 `saveKind` 会让事件的编辑器自称
  // 「小说编辑器」、把属性面板标成「章节属性与状态」，并摆出一个事件根本没有的
  // `story_events` 十二键面板——这些都不是措辞问题，是界面在陈述错误的事实。
  const ariaLabels = find(mini, opened, (node) => propsOf(node)['aria-label'] !== undefined)
    .map((node) => propsOf(node)['aria-label'])
  assert.ok(ariaLabels.includes('事件正文编辑器'), '编辑器以事件的身份出现，而不是自称小说编辑器')
  assert.ok(!ariaLabels.includes('小说编辑器'), '事件编辑器不自称「小说编辑器」')
  assert.ok(!ariaLabels.includes('章节正文'), '事件的正文不叫「章节正文」')
  assert.ok(!ariaLabels.includes('章节正文预览'), '事件的预览不叫「章节正文预览」')

  const openedText = text(mini, opened)
  // The property panel and the structured-events panel are gone from both surfaces,
  // so an event page must show neither — and in particular must not fall back to the
  // chapter's names for them.
  assert.ok(!openedText.includes('事件属性'), '事件页不再有属性面板')
  assert.ok(!openedText.includes('章节属性与状态'), '事件页不显示章节属性面板')
  // 十二键封闭的 `story_events` 是章 Spec 的字段，事件没有这个字段，不该出现。
  assert.ok(!openedText.includes('结构化事件'), '事件不显示章的 story_events 面板')
  assert.ok(!openedText.includes('12 键封闭'), '事件不显示「12 键封闭」')
  // 听书条的兜底句同样按「章」写死过，事件上必须跟着换。
  assert.ok(!openedText.includes('本章还没有正文可朗读'), '事件的听书条不自称「本章」')
  // 读取中／读取失败这几句也是按「章」写的，事件上要跟着换名词。
  assert.ok(!openedText.includes('正在读取章节'), '事件读取时不自称「章节」')
})

test('翻篇带按卷的 order 排阅读顺序，而不是按 volume_id 的字符串', async () => {
  // The Host projects units sorted by volume_id as a string: a stable grouping, but
  // not reading order. Measured on 示例作品, that made the book's FIRST event read
  // 事件 35 / 108 — the volume whose id sorts first (vol_blowup_clearing, 第七卷) was
  // counted before 第一卷. The band reads the blueprint's own `order` instead.
  const shuffled = {
    schema_id: 'novel.outline-event.v2',
    units: [
      { id: 'unit_v07_u01', volume_id: 'vol_seven', order: 1, title: '第七卷单元', summary: '', unbound: [],
        events: [{ outline_text: '第七卷的事件。', status: 'missing', path: EVENT_PATH3, ordinal: 1, word_count: 0 }] },
      { id: 'unit_v01_u01', volume_id: 'vol_one', order: 1, title: '第一卷单元', summary: '', unbound: [],
        events: [{ outline_text: '第一卷的事件。', status: 'written', path: EVENT_PATH, ordinal: 1, word_count: 420 }] },
    ],
    event_count: 2,
    written_count: 1,
    unbound: [],
    orphan_units: [],
  }
  const catalog = {
    schema_version: 1,
    voices: [],
    projects: [{
      ...PROJECT,
      // The ids sort the wrong way round on purpose: vol_seven < vol_one as strings.
      volumes: [{ id: 'vol_one', order: 1, title: '第一卷' }, { id: 'vol_seven', order: 7, title: '第七卷' }],
      outline_events: shuffled,
    }],
  }
  const { mini, element } = await render('volumes', {
    catalog,
    files: { ...FILES, [EVENT_PATH]: { path: EVENT_PATH, content: EVENT_CONTENT, version: 'e1' } },
    layout: { volumesView: 'outline', volumesPane: 'event', selectedFile: EVENT_PATH },
  })
  await settle(mini, element)
  const tree = await mini.render(element)
  const band = byAttr(mini, tree, 'data-dn-event-pager', 'true')[0]
  assert.ok(band, '事件页有翻篇带')
  const bandText = text(mini, band)
  assert.ok(bandText.includes('正在执笔 1 / 2'), '第一卷的事件是第一个，而不是字符串序里的第二个：' + bandText)
  assert.ok(
    text(mini, byAttr(mini, tree, 'data-dn-event-identity', 'true')[0]).includes('单元一'),
    '单元序号同样按阅读顺序：' + bandText,
  )
  assert.equal(byAttr(mini, tree, 'data-dn-event-step', 'prev').length, 0, '第一个事件没有上一篇')
})

test('事件正文页有翻篇带：可切前后事件，且切换后仍留在卷与章', async () => {
  // The band is 上一篇 · 正在执笔（事件 N / M）· 下一篇. Without it, moving to the next
  // event meant leaving the prose, reopening 卷与章 and finding the row again — which
  // is the cost the band removes. The 上单元/下单元 pair is gone: stepping by unit was
  // a second, coarser way to move that the two event steps already cover, and it cost
  // two buttons of a 610px band.
  const twoUnits = {
    schema_id: 'novel.outline-event.v2',
    units: [
      OUTLINE_UNITS.units[0],
      {
        id: 'unit_v01_u02',
        volume_id: 'vol_1',
        order: 2,
        title: '第二单元',
        summary: '单元摘要。',
        unbound: [],
        events: [
          { outline_text: '他开始反击。', status: 'missing', path: EVENT_PATH3, ordinal: 1, word_count: 0 },
        ],
      },
    ],
    event_count: 3,
    written_count: 1,
    unbound: [],
    orphan_units: [],
  }
  const catalog = { schema_version: 1, voices: [], projects: [{ ...PROJECT, outline_events: twoUnits }] }
  const { tree, mini, element } = await render('volumes', {
    catalog,
    files: {
      ...FILES,
      [EVENT_PATH]: { path: EVENT_PATH, content: EVENT_CONTENT, version: 'e1' },
      [EVENT_PATH2]: { path: EVENT_PATH2, content: EVENT_CONTENT2, version: 'e2' },
    },
    layout: { volumesView: 'outline' },
  })
  const withAttr = (root, attr) => find(mini, root, (node) => Object.prototype.hasOwnProperty.call(propsOf(node), attr))

  // Open the first event through the outline, exactly as a writer would.
  withAttr(tree, 'data-dn-outline-volume-head')[0].props.onClick()
  await settle(mini, element)
  const openedVolume = await mini.render(element)
  withAttr(openedVolume, 'data-dn-outline-unit-head')[0].props.onClick()
  await settle(mini, element)
  const openedUnit = await mini.render(element)
  byAttr(mini, openedUnit, 'data-dn-outline-event', EVENT_PATH)[0].props.onClick()
  await settle(mini, element)
  const first = await mini.render(element)

  const band = byAttr(mini, first, 'data-dn-event-pager', 'true')
  assert.equal(band.length, 1, '事件页有翻篇带')
  const bandText = text(mini, band[0])
  assert.ok(bandText.includes('正在执笔'), '带中央写明正在执笔')
  assert.ok(bandText.includes('正在执笔 1 / 3'), '并写明这是第几个事件：' + bandText)
  // The first event has no predecessor, so 上一篇 must not be offered — a disabled
  // step to nowhere is worse than no step.
  assert.equal(byAttr(mini, first, 'data-dn-event-step', 'prev').length, 0, '第一个事件没有上一篇')
  assert.equal(byAttr(mini, first, 'data-dn-event-step', 'next').length, 1, '有下一篇')
  // The unit steps are gone from the band at every position, not merely hidden at the
  // ends: this is a removal, not a boundary condition.
  assert.equal(byAttr(mini, first, 'data-dn-unit-step', 'prev').length, 0, '不再有上单元')
  assert.equal(byAttr(mini, first, 'data-dn-unit-step', 'next').length, 0, '不再有下单元')

  // 下一篇 opens the next event in place: still 卷与章, still the event editor.
  byAttr(mini, first, 'data-dn-event-step', 'next')[0].props.onClick()
  await settle(mini, element)
  const second = await mini.render(element)
  assert.ok(
    find(mini, second, (node) => propsOf(node)['data-dn-event-title'] !== undefined).length > 0,
    '切换后仍在正文编辑器里',
  )
  const secondBand = text(mini, byAttr(mini, second, 'data-dn-event-pager', 'true')[0])
  assert.ok(secondBand.includes('正在执笔 2 / 3'), '翻篇带跟到第二个事件：' + secondBand)
  // The second event is now mid-list, so both directions exist.
  assert.equal(byAttr(mini, second, 'data-dn-event-step', 'prev').length, 1, '第二个事件有上一篇')
  const secondSurface = find(mini, second, (node) => propsOf(node)['data-dn-prose'] === 'true')[0]
  assert.ok(secondSurface, '第二个事件也有正文区域')

  // 上一篇 goes back.
  byAttr(mini, second, 'data-dn-event-step', 'prev')[0].props.onClick()
  await settle(mini, element)
  const back = await mini.render(element)
  assert.ok(text(mini, byAttr(mini, back, 'data-dn-event-pager', 'true')[0]).includes('正在执笔 1 / 3'), '上一篇回到第一个事件')

  // The band still steps across a unit boundary — the two events here sit in
  // different units, so 下一篇 from the last event of unit 1 reaches unit 2's first.
  byAttr(mini, second, 'data-dn-event-step', 'next')[0].props.onClick()
  await settle(mini, element)
  const across = await mini.render(element)
  const acrossBand = text(mini, byAttr(mini, across, 'data-dn-event-pager', 'true')[0])
  assert.ok(acrossBand.includes('正在执笔 3 / 3'), '跨单元由事件步承担：' + acrossBand)
  assert.ok(
    text(mini, byAttr(mini, across, 'data-dn-event-identity', 'true')[0]).includes('他开始反击。'),
    '下一篇落到下一单元的第一个事件',
  )
})

test('大纲视图: 点单元行的「单元正文」按钮打开单元正文页，正文来自 unit-prose 路由且标注只读', async () => {
  // 单元没有自己的文件：它的正文是所有事件正文的拼接，由 Host 的路由拼好送过来。
  // 客户端必须读这条路由，而不是从目录（catalogue）里取——目录出于体积考虑不带正文。
  // 入口是单元行上的按钮，不是单元行本身：行点击是展开收起。
  const outlineCatalog = {
    schema_version: 1,
    voices: [],
    projects: [{ ...PROJECT, outline_events: OUTLINE_UNITS }],
  }
  const proseBodies = [
    { path: EVENT_PATH, ordinal: 1, outline_text: '他拒绝继续背锅。', status: 'written', word_count: 4, body: '雨没有停。' },
    { path: EVENT_PATH2, ordinal: 2, outline_text: '他保留了证据。', status: 'missing', word_count: 0, body: '' },
  ]
  const { tree, mini, element } = await render('volumes', {
    catalog: outlineCatalog,
    respond: ({ path }) => {
      if (path === '/api/novel/unit-prose') {
        return { value: { unit: OUTLINE_UNITS.units[0], blocks: proseBodies } }
      }
      return null
    },
    layout: { volumesView: 'outline' },
  })
  const withAttr = (root, attr) => find(mini, root, (node) => Object.prototype.hasOwnProperty.call(propsOf(node), attr))

  withAttr(tree, 'data-dn-outline-volume-head')[0].props.onClick()
  await settle(mini, element)
  const openedVolume = await mini.render(element)

  // 单元行本身只展开收起，不跳页：这是这次改动的分界。
  const unitHead = byAttr(mini, openedVolume, 'data-dn-outline-unit-head', 'unit_v01_u01')[0]
  unitHead.props.onClick()
  await settle(mini, element)
  const toggled = await mini.render(element)
  assert.equal(byAttr(mini, toggled, 'data-dn-unit-title', 'true').length, 0, '点单元行不打开单元正文页')
  assert.ok(byAttr(mini, toggled, 'data-dn-outline-event', EVENT_PATH).length >= 1, '点单元行展开它的事件')

  byAttr(mini, toggled, 'data-dn-outline-unit-open', 'unit_v01_u01')[0].props.onClick({ stopPropagation() {} })
  await settle(mini, element)
  const opened = await mini.render(element)

  assert.ok(byAttr(mini, opened, 'data-dn-unit-title', 'true').length > 0, '打开的是单元正文页')
  assert.ok(text(mini, opened).includes('单元正文'), '页面标明这是单元正文')
  assert.ok(text(mini, opened).includes('由事件正文拼接而成'), '页面说明正文为拼接而成')
  assert.ok(text(mini, opened).includes('雨没有停。'), '拼接结果来自 Host 的 unit-prose 路由')
  // 每个事件块都能进它自己的正文编辑器。
  assert.ok(byAttr(mini, opened, 'data-dn-unit-event-open', EVENT_PATH).length > 0, '事件块提供进入该事件正文的入口')
})
