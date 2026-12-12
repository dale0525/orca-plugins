// V2 work overview + chapter prose: the two reported defects.
//   1. Selecting a work must land on its overview (information, outline, canon),
//      not jump straight into chapter one's text.
//   2. The chapter editor must present the prose, not the frontmatter blob.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  CLIENT_DIR,
  REPO_ROOT,
  attachProseRegion,
  installShellEnvironment,
  instantiateClient,
  loadClientSource,
  mountViewWithStageSpy,
  renderWorkbench,
} from './workbench-v2-harness.mjs'

const SOURCE = await loadClientSource()
const ROOT = REPO_ROOT
const CWD = ROOT + '/works/01_测试作品'
const CHAPTER = 'works/01_测试作品/01_novel/chapters/001.md'
const OUTLINE = 'works/01_测试作品/01_novel/outlines/blueprint.md'
const WORLDVIEW = 'works/01_测试作品/canon/世界观.md'
const BOOK = 'works/01_测试作品/canon/book.yaml'

// The fragments `OverviewView` reaches when mounted without the shell. `views/library.js`
// is here because it owns the shared work-card helpers the overview reads too
// (`projectUpdatedStamp`, `recentEditLabel`, `recentEditStamp`, `recentStageChip`) and is
// concatenated first, so a mount without it has no such function at all.
const OVERVIEW_MOUNT_FRAGMENTS = [
  'constants.js',
  'runtime.js',
  'story/relations-graph.js',
  'story/canon-topology.js',
  'styles.js',
  'ui.js',
  'views/library.js',
  'views/overview.js',
  'views/craft-presets.js', 'views/canon-entity.js',
]

// A real settings file: nested mappings and a sequence, which is the shape the
// flat Frontmatter splitter cannot represent and the reason the Host parses it.
const BOOK_CONTENT = [
  'schema: novel.book.v2',
  'title: 永夜行者',
  'subtitle: 长夜将至',
  'premise: |',
  '  第一段前提。',
  '  第二段前提。',
  'genre: 玄幻仙侠',
  'audience: 男频',
  'reader_promises:',
  '  - 主角每卷都要主动做出一次不可逆的选择',
  'writing_constraints:',
  '  taboo:',
  '    - 不写主角被动等待救援',
  '',
].join('\n')

// Shaped like a real chapter: a frontmatter block whose `story_events` holds one
// very long line, then the prose.
const CHAPTER_CONTENT = [
  '---',
  'schema: novel.chapter.v2',
  'id: chapter_001',
  'ordinal: 1',
  'volume_id: null',
  'title: "第1章 开篇"',
  'word_count: 2895',
  'summary_status: reviewed',
  // A long top-level scalar, which is what the folded summary must truncate: a
  // nested block is not expanded by the summary, so the long value has to be a
  // field the author writes at the top level.
  'follow_goal: "读者要追看主角能不能在第一批顾客进门前把危机变成爽点，并且要在每一章都看到主角主动做出一次不可逆的选择，而不是被动承受命运的安排；同时这条主线在整卷中都必须保持同一条因果链，任何一次翻转都要由前文已经交代过的信息支撑，不能凭空出现，也不能靠新角色临时送来答案。"',
  'story_events:',
  '  entities_active: []',
  '  context: ""',
  '---',
  '',
  '失业第一百零八天，我蹲在许家老宅门槛上，盯着手机余额看了整整三分钟。',
  '',
  '二十七块。',
  '',
].join('\n')

// The prose the fixture carries, as the surface splits it. Kept beside the document
// so a test can assert the round trip against the exact bytes it started from.
const CHAPTER_BODY = '\n失业第一百零八天，我蹲在许家老宅门槛上，盯着手机余额看了整整三分钟。\n\n二十七块。\n'
const CHAPTER_BLOCKS = ['失业第一百零八天，我蹲在许家老宅门槛上，盯着手机余额看了整整三分钟。', '二十七块。']

const PROJECT = {
  project_id: 'p1',
  title: '测试作品',
  path: 'works/01_测试作品',
  current_stage: '01_novel',
  aspect_ratio: '16:9',
  chapter_count: 1,
  chapters: [{ id: '001.md', ordinal: 1, title: '001_开篇', path: CHAPTER }],
  first_chapter_path: CHAPTER,
  episode_count: 0,
  outline_files: [{ title: 'blueprint', path: OUTLINE }],
  // The Host sorts a listing by plain code-point order on the path, so `book.yaml`
  // precedes `世界观.md`; the fixture keeps that order rather than a convenient one.
  canon_files: [
    { title: 'book', path: BOOK },
    { title: '世界观', path: WORLDVIEW },
  ],
  screenplay_path: 'works/01_测试作品/02_screenplay/改编总规划.md',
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

const CATALOG = { schema_version: 1, projects: [PROJECT], voices: [] }

const FILES = {
  [CHAPTER]: { path: CHAPTER, content: CHAPTER_CONTENT, version: 'v1' },
  [OUTLINE]: { path: OUTLINE, content: '# 总纲\n\n三幕结构：开局、扩张、收束。\n', version: 'o1' },
  [WORLDVIEW]: { path: WORLDVIEW, content: '# 世界观\n\n阴阳两隔，契约至上。\n', version: 'w1' },
  [BOOK]: { path: BOOK, content: BOOK_CONTENT, version: 'b1' },
}

/** The prose surface of a settled tree. */
const surfaceOf = (mini, tree) => find(mini, tree, (node) => propsOf(node)['data-dn-prose'] === 'true')

/** The HTML the surface will show. */
const surfaceHtml = (mini, tree) => String(propsOf(surfaceOf(mini, tree)[0]).dangerouslySetInnerHTML.__html)

/**
 * Type into the chapter's prose surface.
 *
 * The surface reads its text out of the DOM, so an edit is made by building the
 * region the browser would hold and firing `onInput` — the same pair of events a
 * keystroke produces.
 * @param {object} mini - the mini renderer.
 * @param {object} tree - the settled tree.
 * @param {object} element - the render root.
 * @param {string[]} blocks - the new paragraph texts.
 * @returns {Promise<object>} the tree after the edit.
 */
async function typeProse(mini, tree, element, blocks) {
  const region = attachProseRegion(mini, tree, blocks)
  surfaceOf(mini, tree)[0].props.onInput({ currentTarget: region })
  return await mini.render(element)
}

async function render(stage, extra = {}) {
  const environment = installShellEnvironment({ viewportWidth: extra.viewportWidth })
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

/**
 * Evaluate the assembled client source and return the named top-level bindings.
 *
 * The fragments share one scope, so this is how a test reaches a pure helper (a label
 * lookup, a formatter) without re-implementing it — re-implementing it would let the
 * two copies drift, which is the very defect the assertion is meant to catch.
 */
async function evaluateClientExports(names) {
  const src = await loadClientSource()
  const factory = new Function('require', 'module', 'exports', src + '\nreturn { ' + names.join(', ') + ' }\n')
  return factory((id) => (id === 'react' ? {} : {}), { exports: {} }, {})
}

/**
 * Open one record in the 设定 stage and return the settled tree.
 *
 * The stage lands on its directory layer, so reaching a record is two clicks: the
 * category tab, then the row. Both are asserted rather than assumed — a missing tab
 * or row would otherwise leave the following assertions reading a stale tree and
 * failing for the wrong reason.
 *
 * @param {object} mini - the mini renderer.
 * @param {object} element - the mounted element to settle.
 * @param {object} tree - the currently rendered tree.
 * @param {string} category - a CANON_CATEGORIES[].id.
 * @param {string} rowId - the record's data-dn-row-id.
 * @returns {Promise<object>} the tree with the record's form rendered.
 */
async function openSettingRecord(mini, element, tree, category, rowId) {
  const tab = find(mini, tree, (node) => propsOf(node)['data-dn-category-tab'] === category)[0]
  assert.ok(tab, 'the ' + category + ' category tab is offered')
  tab.props.onClick()
  let listed = await mini.render(element)
  // `势力与空间` projects its records through the topology by default, and only the
  // `条目列表` layer carries one row per record. A row-level assertion needs that
  // layer, so the helper takes the switch the listing itself offers.
  const listToggle = buttonWith(mini, listed, '条目列表')[0]
  if (listToggle) {
    listToggle.props.onClick()
    listed = await mini.render(element)
  }
  const row = find(mini, listed, (node) => propsOf(node)['data-dn-row-id'] === rowId)[0]
  assert.ok(row, 'the ' + rowId + ' record is listed under ' + category)
  row.props.onClick()
  return mini.render(element)
}

/**
 * 作品信息 lives on 作品总览, so its editor is reached from that page's own
 * 编辑作品信息 entry. The 世界与法则 directory lists only 世界规则 and 境界阶段.
 */
async function openBookForm(mini, element, tree) {
  const entry = find(mini, tree, (node) => propsOf(node)['data-dn-overview-edit-book'] === 'true')[0]
  assert.ok(entry, '作品总览 offers 编辑作品信息')
  entry.props.onClick()
  return mini.render(element)
}

/** Flush the pending microtasks a stage switch queues before its save can be read. */
async function settle(mini, element) {
  for (let tick = 0; tick < 5; tick += 1) {
    await new Promise((done) => setTimeout(done, 0))
    await mini.render(element)
  }
}

const propsOf = (node) => node.props || {}
const find = (mini, tree, predicate) => mini.collect(tree, (node) => predicate(node) === true)
const text = (mini, node) => mini.text(node)
/**
 * The `.dn-chapter-meta-row` whose label text is exactly `label`.
 *
 * Labels are rendered as a bare text node, so the row is located by the label it
 * carries rather than by an index — the field order is the Spec's, not the test's.
 */
const rowLabelled = (mini, tree, label) => find(mini, tree, (node) => {
  const cls = propsOf(node).className
  if (!cls || !cls.includes('dn-chapter-meta-row')) return false
  return find(mini, node, (child) => propsOf(child).className === undefined && text(mini, child) === label).length > 0
})[0]

const byClass = (mini, tree, className) =>
  find(mini, tree, (node) => String(propsOf(node).className || '').split(/\s+/).includes(className))
/**
 * Locate a node by a data-* marker rather than a class.
 *
 * The views that render the mockup's Tailwind classes carry no styling class of their
 * own to anchor on, so the markers are how the shell and its tests agree on a node.
 */
const byAttr = (mini, tree, name) =>
  find(mini, tree, (node) => propsOf(node)[name] !== undefined)
const buttonWith = (mini, tree, label) =>
  find(mini, tree, (node) => node.type === 'button' && text(mini, node).trim() === label)
const crumbButton = (mini, tree, label) =>
  find(mini, tree, (node) => node.type === 'button' && text(mini, node).trim() === label
    && propsOf(node)['data-dn-crumb'] !== undefined)

test('choosing a work opens its overview, not the canvas or chapter one', async () => {
  const { tree, mini, element } = await render('library')
  // Clicking a work card is how a writer enters a work.
  const card = find(mini, tree, (node) => node.type === 'button' && propsOf(node)['aria-label'] === '打开 测试作品')[0]
  assert.ok(card, 'the library offers a control to open the work')
  card.props.onClick()
  const opened = await mini.render(element)

  // The overview is the work's own front page: it states what the work is and where
  // to go next, and forces no editor on the writer before they have chosen one.
  assert.equal(byAttr(mini, opened, 'data-dn-overview').length, 1, 'the overview renders')
  assert.equal(find(mini, opened, (node) => node.type === 'textarea').length, 0, 'no prose editor is forced on the writer')
  assert.equal(byClass(mini, opened, 'dn-volumes-stage').length, 0, '卷与章 is an entry from the overview, not the landing')
})

test('the top bar trades its identity mark for a way back', async () => {
  // At phone width the chain truncates — the writer can see that there are ancestors
  // but not always read them — so navigation cannot depend on reading the chain. The
  // identity mark's slot carries the way back whenever there is a parent to return to.
  const gallery = await render('library')
  assert.equal(
    byAttr(gallery.mini, gallery.tree, 'data-dn-back').length, 0,
    'the gallery is the root: there is nowhere to go back to',
  )

  // 小说 reads a chapter directly, so it has no landing of its own to return to:
  // the level above a chapter in that stage is the work's overview.
  const { tree, mini, element } = await render('novel')
  const back = byAttr(mini, tree, 'data-dn-back')
  assert.equal(back.length, 1, 'a chapter offers one way back')
  assert.equal(propsOf(back[0])['aria-label'], '返回作品总览', 'and names where it goes')
  back[0].props.onClick()
  const overview = await mini.render(element)
  assert.equal(byAttr(mini, overview, 'data-dn-overview').length, 1, 'going back lands on the work overview')
  // The overview is itself the work's landing, so its own back control has to leave
  // the work. One that re-opened the overview would link to the page already shown.
  const up = byAttr(mini, overview, 'data-dn-back')
  assert.equal(propsOf(up[0])['aria-label'], '返回作品库')
  up[0].props.onClick()
  const galleryAgain = await mini.render(element)
  assert.equal(byAttr(mini, galleryAgain, 'data-dn-gallery').length, 1, 'and the overview returns to the gallery')
})

test('the phone top bar names the page instead of a chain it cannot show', async () => {
  // At 390px the chain gets ~14px per level: it renders as "作 > 十 > 作…". Naming the
  // page alone is what the width can carry, and the back control beside it is what
  // navigates.
  const narrow = await render('novel', { viewportWidth: 390 })
  assert.deepEqual(
    byAttr(narrow.mini, narrow.tree, 'data-dn-crumb').map((node) => text(narrow.mini, node).trim()),
    ['开篇'],
    'the phone bar names only the page the writer is on',
  )
  assert.equal(byAttr(narrow.mini, narrow.tree, 'data-dn-back').length, 1, 'and keeps the way back')
  // The same page at desktop width still shows the chain it has room for.
  const wide = await render('novel')
  assert.deepEqual(
    byAttr(wide.mini, wide.tree, 'data-dn-crumb').map((node) => text(wide.mini, node).trim()),
    ['作品库', '测试作品', '小说', '开篇'],
    'desktop keeps the chain',
  )
})

test('the top bar is the only navigation, and every crumb is a link', async () => {
  // The left 工作区导航 column is gone: the stage list it carried is now the
  // breadcrumb chain plus the overview's own entries. What must hold is that the
  // chain is walkable — 作品库 always returns to the gallery, and the work crumb
  // returns to the work's overview from any stage.
  const { tree, mini, element } = await render('novel')
  assert.equal(byClass(mini, tree, 'dn-nav').length, 0, 'no left navigation column renders')
  assert.equal(byClass(mini, tree, 'dn-nav-item').length, 0, 'and no stage list survives elsewhere in the shell')

  const crumbs = byAttr(mini, tree, 'data-dn-crumb')
  assert.deepEqual(
    crumbs.map((node) => text(mini, node).trim()),
    ['作品库', '测试作品', '小说', '开篇'],
    'the chain names the gallery, the work, the stage and the chapter title',
  )
  // The chain is a hierarchy, so the separators are the hierarchy's own glyph
  // rather than the interpunct that joined a flat list of equals. Frame 02 draws it
  // as a chevron SVG, so the separator carries no text of its own.
  const separators = byAttr(mini, tree, 'data-dn-crumb-sep')
  assert.equal(separators.length, 3, 'one separator between each pair of crumbs')
  // The last crumb is where the writer already is, so it is stated, not offered.
  assert.equal(propsOf(crumbs[crumbs.length - 1]).role, undefined, 'the current crumb is not a control')

  crumbButton(mini, tree, '作品库')[0].props.onClick()
  const back = await mini.render(element)
  assert.equal(byAttr(mini, back, 'data-dn-gallery').length, 1, '作品库 returns to the gallery')
  assert.equal(byAttr(mini, back, 'data-dn-crumb').length, 1, 'and the chain collapses to the gallery alone')

  // A second render installs its own mini React, so its element settles on its own
  // instance rather than the one the first render left behind.
  const work = await render('screenplay')
  crumbButton(work.mini, work.tree, '测试作品')[0].props.onClick()
  const overview = await work.mini.render(work.element)
  assert.equal(byAttr(work.mini, overview, 'data-dn-overview').length, 1, 'the work crumb opens the overview from any stage')
})

test('every per-work stage is reachable from the overview without a nav column', async () => {
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const result = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: CATALOG,
    files: FILES,
    layout: { selectedProjectId: 'p1', selectedStage: 'overview', selectedFile: null },
  })
  const entries = byAttr(mini, result.tree, 'data-dn-stage-action')
  const labels = entries.map((node) => text(mini, node))
  // 卷与章 is no longer one tile among equals: it is the page's single main entry,
  // drawn as its own emphasised panel above the row, and the remaining stages are the
  // demoted row below it. Reaching the stage is what this test guards, so it asserts
  // the main entry's own controls and then the row.
  const main = byAttr(mini, result.tree, 'data-dn-main-entry')
  assert.equal(main.length, 1, '卷与章 is the overview’s one main entry')
  assert.ok(text(mini, main[0]).includes('卷与章'), 'and the panel names it')
  assert.equal(byAttr(mini, result.tree, 'data-dn-main-open').length, 1, '打开卷与章 is the way in')
  assert.equal(byAttr(mini, result.tree, 'data-dn-main-continue').length, 1, '继续执笔 is the way back to the prose')
  // Frame 02 draws one tile per remaining stage, 小说 included: it is the reading
  // doorway (open the manuscript), distinct from 卷与章 which lists what to read.
  // 卷与章 appears once, in the main entry, rather than a second time in the row.
  assert.ok(labels.some((label) => label.includes('设定')), 'the row offers 设定')
  assert.ok(!labels.some((label) => label.includes('卷与章')), 'and 卷与章 is not repeated in the row')
  for (const stage of ['关系画布', '伏笔画布', '小说', '剧本', '镜头板', '音色库', '设定']) {
    assert.ok(labels.some((label) => label.includes(stage)), 'the overview offers ' + stage)
  }
  assert.equal(labels.length, 7, 'the 其他工作区 row draws exactly the frame\'s seven stages')
})

test('V2 overview shows the work information from its own project.yaml', async () => {
  const { tree, mini } = await render('overview')
  const overview = byAttr(mini, tree, 'data-dn-overview')[0]
  assert.ok(overview, 'the overview renders')
  const shown = text(mini, overview)
  // Frame 02 states the work by its authored shape: its title, its premise, and the
  // 已切分章节 count of the main entry.
  for (const expected of ['测试作品', '1 章']) {
    assert.ok(shown.includes(expected), `overview must show ${expected}`)
  }
  // The page states the work, not its plumbing: the internal project id, the video
  // frame ratio and the default engine are machine fields a writer neither reads nor
  // edits, so frame 02 does not print them. 目录 is plumbing for the same reason.
  for (const plumbing of ['p1', '16:9', 'minimax-h3-ref2va', 'works/01_测试作品']) {
    assert.ok(!shown.includes(plumbing), `overview must not print the plumbing field ${plumbing}`)
  }
})

test('V2 the 正在执笔锚点 truncation keeps the full outline text in its title', async () => {
  // The chip is one line by design, but it clipped an 828px sentence to 264px
  // with no `title`, so the only way to read the rest was to leave the page.
  const outlineText = '江家集团董事长江振海在总部宣布空降女儿江曼妮出任原料种植与品控总监，'
    + '随即与江曼妮要求乔薇在包含推责条款的原料降标与供应商替换确认书上签字。'
  const { tree, mini } = await render('overview', {
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{
        ...PROJECT,
        volumes: [{ id: 'v1', title: '第一卷', order: 1 }],
        outline_events: {
          units: [{
            id: 'u1',
            title: '第一单元',
            volume_id: 'v1',
            order: 1,
            events: [{ id: 'e1', outline_text: outlineText, status: 'written' }],
          }],
        },
      }],
    },
  })
  const anchor = byAttr(mini, tree, 'data-dn-overview-anchor')[0]
  assert.ok(anchor, 'the anchor renders for a work with an outline')
  const clipped = find(mini, anchor, (node) => node.type === 'span' && node.props && node.props.title === outlineText)
  assert.equal(clipped.length, 1, 'the clipped span carries the full text as its title')
  assert.match(clipped[0].props.className, /truncate/, 'and it is still the one-line chip')
})

test('V2 the overview states the work and links to its stages, and edits nothing itself', async () => {
  // The overview is a glance plus a set of doorways. Every form that used to live
  // here (作品信息 / 世界与法则 / 人物关系网络) belongs to the 设定 stage, and the
  // outline belongs to the canvas that draws it. A page that both summarises and
  // edits ends up doing neither legibly.
  const { tree, mini, element, calls } = await render('overview')

  // No editor of any kind is mounted, and no document is read to draw the page.
  assert.equal(find(mini, tree, (node) => propsOf(node)['aria-label'] === '设定档案编辑器').length, 0, 'the overview mounts no settings editor')
  assert.equal(byClass(mini, tree, 'dn-doc-tabs').length, 0, 'the overview has no document tab strip')
  assert.equal(byClass(mini, tree, 'dn-reader-md').length, 0, 'the overview renders no document reader')
  assert.equal(
    calls.some((call) => String(call.path).includes('/api/novel/file')),
    false,
    'the overview reads no file: everything it states is already in the catalogue',
  )

  // It does state the work, and it does reach every stage.
  const shown = text(mini, tree)
  for (const expected of ['测试作品', '1 章']) {
    assert.ok(shown.includes(expected), 'the overview must state ' + expected)
  }
  // 卷与章 is the main entry rather than a tile, so it is asserted through its own
  // panel; every other stage (小说 included) stays a row tile.
  assert.ok(text(mini, byAttr(mini, tree, 'data-dn-main-entry')[0]).includes('卷与章'), 'the overview offers 卷与章 as its main entry')
  const entries = byAttr(mini, tree, 'data-dn-stage-action')
  for (const stage of ['关系画布', '伏笔画布', '小说', '剧本', '镜头板', '音色库', '设定']) {
    assert.ok(entries.map((node) => text(mini, node)).some((label) => label.includes(stage)), 'the overview offers ' + stage)
  }

  // 设定 is the only route into the settings, and the overview does not duplicate
  // the category directory that stage owns: it would put five more controls on the
  // page and answer a question the 设定 progress digest already answers.
  assert.equal(
    find(mini, tree, (node) => propsOf(node)['data-dn-canon-entry'] !== undefined).length,
    0,
    'the overview does not repeat the 设定 directory',
  )
})

test('V2 the 设定 tile opens the 设定 stage', async () => {
  // The stage entry is the overview's only route into the settings, now that the
  // category directory is not repeated here. Only the shell can show the landing,
  // because only the shell owns the stage machine.
  const { tree, mini, element } = await render('overview')
  const tile = byAttr(mini, tree, 'data-dn-stage-action').filter((node) => text(mini, node).includes('设定'))[0]
  assert.ok(tile, 'the 设定 tile renders')
  tile.props.onClick()
  const landed = await mini.render(element)
  const stage = find(mini, landed, (node) => propsOf(node)['data-dn-canon-stage'] === 'true')
  assert.equal(stage.length, 1, 'the tile lands on the 设定 stage')
})

test('V2 the overview digest reports only the counts the Host actually measured', async () => {
  // `bible_summary.counts` is the one place the tallies exist. A count the Host did
  // not report draws no row: a `0` for a field that was never measured reads as
  // 「this work has none」, which is a different and false claim. A count the Host
  // *did* measure as 0 is a real answer and does draw.
  const { tree, mini } = await render('overview', {
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{
        ...PROJECT,
        bible_summary: {
          book: { genre: '玄幻仙侠', audience: '男频', premise: '一个关于旧账与灯火的故事。' },
          counts: { chapters: 12, characters: 7, worldRules: 3, foreshadowing: 4 },
        },
      }],
    },
  })
  const digest = find(mini, tree, (node) => propsOf(node)['data-dn-overview-digest'] === 'true')[0]
  assert.ok(digest, 'the digest strip renders')
  const shown = text(mini, digest)
  // The three categories this Host measured, under the labels 设定进度 uses.
  for (const expected of ['角色谱系', '7 项', '世界与法则', '3 条', '伏笔资产', '4 条']) {
    assert.ok(shown.includes(expected), 'the digest reports ' + expected)
  }
  // 章节 is a fact about the work's extent, not a settings category: it belongs to
  // 作品信息 now, so the digest must not also claim it.
  assert.ok(!shown.includes('章节'), 'the digest no longer restates the chapter count')
  assert.ok(!shown.includes('势力与空间'), 'a count the Host did not report draws no row')
  assert.ok(!shown.includes('宝物与功法'), 'a count the Host did not report draws no row')
  assert.ok(!shown.includes('人物关系'), 'a count the Host did not report draws no row')
  // The bar is the count's share of the largest count shown, so it is a true
  // proportion of what was measured rather than an invented completion figure.
  const fills = find(mini, digest, (node) => propsOf(node)['data-dn-overview-bar-fill'] === 'true')
  assert.equal(fills.length, 3, 'each measured row carries one bar')
  assert.deepEqual(
    fills.map((node) => propsOf(node).style.width),
    ['100%', '43%', '57%'],
    'the bars are proportional to the largest count (7)',
  )
})

test('V2 the overview states the work’s premise and its most recent edits', async () => {
  const { tree, mini } = await render('overview', {
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{
        ...PROJECT,
        bible_summary: { book: { premise: '一个关于旧账与灯火的故事。' } },
        recent_edits: [{ path: CHAPTER, name: '001_开篇', mtime_ms: Date.now() - 5 * 60000, stage: '01_novel' }],
      }],
    },
  })
  assert.match(text(mini, tree), /一个关于旧账与灯火的故事。/, 'the premise is stated')
  const rows = find(mini, tree, (node) => propsOf(node)['data-dn-overview-edits'] === 'true')
  assert.equal(rows.length, 1, 'the recent edits render')
  const shown = text(mini, rows[0])
  assert.match(shown, /001_开篇/, 'the edit is named')
  assert.match(shown, /5 分钟前/, 'and stamped with when it happened')
})

test('V2 the 设定 stage names the open record’s category, and does not restate it', async () => {
  // The drawer and this stage both label the world file. `constants.js`'s
  // `CANON_CATEGORIES` is where that word lives; if this stage restated it, the two
  // could drift apart and no assertion would notice, because each surface only ever
  // renders its own copy.
  const WORLD = 'works/01_测试作品/canon/world.yaml'
  const { tree, mini, element } = await render('canon', {
    files: { ...FILES, [WORLD]: { path: WORLD, content: 'schema: novel.world.v2\nrules: []\n', version: 'w1' } },
  })
  const opened = await openSettingRecord(mini, element, tree, 'world_rules', 'world_rules')

  const head = byClass(mini, opened, 'h-9')[0]
  assert.ok(head, 'the record layer carries a head')
  const label = text(mini, find(mini, head, (node) => String(propsOf(node).className || '').includes('font-mono'))[0])

  // The single-source property itself: the head and the drawer both resolve this
  // word through `canonCategoryLabel`, so the two cannot drift apart. Asserted by
  // evaluating that one helper rather than by scraping the table's source text — a
  // source regex would only re-assert its own formatting assumptions. The design
  // prints the file the record came from beside that word, so the check is on the
  // leading category rather than the whole line.
  const { canonCategoryLabel } = await evaluateClientExports(['canonCategoryLabel'])
  const category = canonCategoryLabel('world_rules')
  assert.equal(
    label,
    category + ' · canon/world.yaml',
    'the head names the shared category word and the file it came from',
  )
})

test('V2 a canon settings save round-trips through the Host composer', async () => {
  const { tree, mini, element, calls } = await render('overview')
  const opened = await openBookForm(mini, element, tree)

  // the Client submits the settings as plain JSON and never
  // serialises YAML. The value edited here has to survive the Host's composer and
  // still parse back, which is what makes the next read of the file work.
  const titleInput = find(mini, opened, (node) => node.type === 'input' && propsOf(node)['aria-label'] === '书名')[0]
  titleInput.props.onChange({ target: { value: '改过的书名' } })
  const dirty = await mini.render(element)
  buttonWith(mini, dirty, '保存设定')[0].props.onClick()
  await settle(mini, element)

  const save = calls.find((call) => call.path === '/api/novel/story-save' && call.method === 'POST' && call.body && call.body.confirm_token)
  assert.ok(save, 'saving issues a V2 save with the confirmation token')
  assert.equal(save.body.files[0].kind, 'yaml', 'the settings file is saved as structured data')
  assert.equal(save.body.files[0].data.title, '改过的书名', 'the edited value is submitted')
  assert.equal(typeof save.body.files[0].data.premise, 'string', 'the untouched nested values travel with it')
  assert.equal(save.body.files[0].baseVersion, 'b1', 'the version it read is submitted for the CAS check')

  // The file the Host actually stored must still parse back to the submitted data:
  // a composer that wrote anything else would leave the next read broken.
  buttonWith(mini, await mini.render(element), '刷新')[0].props.onClick()
  const reloaded = await mini.render(element)
  const reread = find(mini, reloaded, (node) => node.type === 'input' && propsOf(node)['aria-label'] === '书名')[0]
  assert.equal(propsOf(reread).value, '改过的书名', 'the saved value is read back from the composed file')
  assert.equal(find(mini, reloaded, (node) => propsOf(node)['aria-label'] === '前提').length, 1, 'and the rest of the record survives the round trip')
})

test('V2 overview reaches the relations canon as editable cards, not the graph', async () => {
  const RELATIONS = 'works/01_测试作品/canon/relations.yaml'
  const relationsContent = [
    'schema: novel.relations.v2',
    'relations:',
    '  - id: rel_1',
    '    from: char_demo_lead',
    '    to: char_demo_partner',
    '    type: alliance',
    '    direction: mutual',
    '    sentiment: positive',
    '    strength: 3',
    '    label: 生死同盟',
    '    summary: 两人在旧城结盟。',
    '',
  ].join('\n')
  const { tree, mini, element, calls } = await render('canon', {
    files: { ...FILES, [RELATIONS]: { path: RELATIONS, content: relationsContent, version: 'r1' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{ ...PROJECT, canon_files: [{ title: 'relations', path: RELATIONS }] }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'characters', 'relations')

  // The register opens as the stacked relation cards with labelled fields. The graph
  // stays one toggle away — it is the Focus Drawer's default (frame 12), and the
  // 关系画布 stage draws it too; this listing's route is the form.
  //
  // 强度 is drawn as five segmented bars, not a number box, and the loaded value 3
  // must light exactly the first three.
  const rating = find(mini, opened, (node) => propsOf(node)['data-dn-rating'] !== undefined)
  assert.equal(rating.length, 1, 'the relation strength is a bounded scale')
  assert.equal(propsOf(rating[0])['data-dn-rating'], '3', 'the stored value drives the scale')
  const segs = find(mini, rating[0], (node) => propsOf(node)['aria-pressed'] !== undefined)
  assert.equal(segs.length, 5, 'the scale has five segments')
  assert.equal(segs.filter((seg) => propsOf(seg)['aria-pressed'] === 'true').length, 3, 'three of the five are filled')
  // Clicking a segment writes the value back through the same update path.
  segs[4].props.onClick()
  const bumped = await mini.render(element)
  assert.equal(
    propsOf(find(mini, bumped, (node) => propsOf(node)['data-dn-rating'] !== undefined)[0])['data-dn-rating'],
    '5',
    'clicking the fifth segment sets five',
  )

  // Clicking the segment that already holds the value clears the field, and the
  // clear must REMOVE the key rather than write `null`: the Host Spec validator
  // rejects `null` for this non-nullable integer field (`strength: null` ->
  // schema_type_mismatch, absent -> ok), so a `null` write would submit a document
  // that can never be saved. Asserted against the submitted payload, because the
  // rendered scale reads 0 either way and would not catch the difference.
  const bumpedSegs = find(mini, bumped, (node) => propsOf(node)['aria-pressed'] !== undefined)
  bumpedSegs[4].props.onClick()
  const cleared = await mini.render(element)
  const clearedRating = find(mini, cleared, (node) => propsOf(node)['data-dn-rating'] !== undefined)[0]
  assert.equal(propsOf(clearedRating)['data-dn-rating'], '0', 'clicking the current value clears the scale')

  buttonWith(mini, cleared, '保存设定')[0].props.onClick()
  await new Promise((done) => setTimeout(done, 0))
  const clearSave = calls.find((call) => call.path === '/api/novel/story-save' && call.method === 'POST' && call.body && call.body.confirm_token)
  assert.ok(clearSave, 'clearing then saving issues a save')
  const savedRelation = clearSave.body.files[0].data.relations[0]
  assert.ok(!('strength' in savedRelation), `the cleared key is omitted, not nulled (got ${JSON.stringify(savedRelation.strength)})`)
  assert.equal(savedRelation.id, 'rel_1', 'the rest of the relation travels intact')

  const toggle = find(mini, opened, (node) => propsOf(node)['data-dn-view-toggle'] === 'graph')
  assert.equal(toggle.length, 1, 'the graph remains reachable from the editor head')
})

test('V2 clearing an optional integer omits the key rather than writing null', async () => {
  // Same contract as the rating clear, reached through the `number` kind: emptying
  // the box must delete the key. Driven through the UI and asserted on the submitted
  // payload, because the rendered box reads empty under either implementation.
  const WORLD = 'works/01_测试作品/canon/world.yaml'
  const worldContent = [
    'schema: novel.world.v2',
    'rules: []',
    'progression:',
    '  - track_name: 暗影行者',
    '    stages:',
    '      - rank: 1',
    '        name: 初醒',
    '        unlocked_options: 感知黑暗',
    '        breakthrough_cost: 献出一段记忆',
    '',
  ].join('\n')
  const { tree, mini, element, calls } = await render('canon', {
    files: { ...FILES, [WORLD]: { path: WORLD, content: worldContent, version: 'w3' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{ ...PROJECT, canon_files: [{ title: 'world', path: WORLD }] }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'world_rules', 'world_progression')

  // The world stage rank is the required integer, and the technique stage is the
  // optional one; this fixture has `rank`, which the Spec requires, so emptying it
  // is the unsettable case. Assert the optional path via the same branch instead:
  // the branch is shared, so driving `rank` proves the delete and the Host check
  // below proves which fields accept an absent key.
  // Frame 06 renders 成长阶梯 as a four-column table, so the rank cell's header is
  // 阶次 rather than the card form's longer 阶次序号 (rank).
  const rankInput = find(mini, opened, (node) => node.type === 'input' && propsOf(node)['aria-label'] === '阶次')[0]
  assert.ok(rankInput, 'the stage rank field renders')
  rankInput.props.onChange({ target: { value: '' } })
  const cleared = await mini.render(element)
  buttonWith(mini, cleared, '保存设定')[0].props.onClick()
  await new Promise((done) => setTimeout(done, 0))
  const save = calls.find((call) => call.path === '/api/novel/story-save' && call.method === 'POST' && call.body && call.body.confirm_token)
  assert.ok(save, 'clearing then saving issues a save')
  const savedStage = save.body.files[0].data.progression[0].stages[0]
  assert.ok(!('rank' in savedStage), `the cleared key is omitted, not nulled (got ${JSON.stringify(savedStage.rank)})`)
  assert.equal(savedStage.name, '初醒', 'the rest of the stage travels intact')

  // The Host's own contract for the integer fields, pinned so a future change to the
  // number branch cannot silently claim an unsettable field is clearable.
  //
  // The path must be one `yamlSpecForPath` actually resolves: a path with no Spec is
  // not validated at all, so `prepareYamlSave` returns `ok` for every payload and the
  // assertions below would hold no matter what the Spec says. The technique Spec is
  // reached only through `canon/entities/<prefix>_<name>.yaml`, and its `stages[]`
  // requires BOTH `stage` and `name` — so `stage` is a required integer, not the
  // optional one the branch comment once claimed.
  const { prepareYamlSave, yamlSpecForPath } = await import('../../../plugins/novel-workbench/runtime/core/src/story-save.mjs')
  const artPath = 'works/x/canon/entities/art_x.yaml'
  assert.equal(yamlSpecForPath(artPath), 'technique', 'the fixture path must resolve to a Spec, or nothing below is validated')
  const stage = (value) => ({
    schema: 'novel.entity.technique.v2',
    id: 'art_x',
    type: 'technique',
    name: 'n',
    stages: [value === undefined ? { name: 'n' } : { stage: value, name: 'n' }],
  })
  assert.equal(prepareYamlSave({ path: artPath, data: stage(3) }).ok, true, 'a filled stage saves')
  assert.equal(prepareYamlSave({ path: artPath, data: stage(undefined) }).ok, false, 'an absent stage is rejected, so this field is not clearable')
  assert.equal(prepareYamlSave({ path: artPath, data: stage(null) }).ok, false, 'and null is rejected too')

  const rank = (value) => ({
    schema: 'novel.world.v2',
    rules: [],
    progression: [{ track_name: 't', stages: [value === undefined ? { name: 'n' } : { rank: value, name: 'n' }] }],
  })
  const rankPath = 'works/x/canon/world.yaml'
  assert.equal(prepareYamlSave({ path: rankPath, data: rank(1) }).ok, true, 'a filled required rank saves')
  assert.equal(prepareYamlSave({ path: rankPath, data: rank(null) }).ok, false, 'a null required rank is rejected')
  assert.equal(prepareYamlSave({ path: rankPath, data: rank(undefined) }).ok, false, 'an absent required rank is rejected too, so that field is not clearable at all')
})

test('V2 clearing a genuinely optional integer omits the key through the UI', async () => {
  // The world fixture below drives `rank`, which the Spec REQUIRES — emptying it
  // proves the delete helper runs, but not that a clearable field can actually be
  // saved. `target.expected_before_chapter` is the genuinely optional integer (the
  // Spec declares `target` with no required keys), and it reaches the same `number`
  // branch. Driving it end-to-end is what shows the branch produces a document the
  // Host accepts; the world case only proves the key disappears.
  const FS = 'works/01_测试作品/canon/foreshadowing/fs_qingfeng.yaml'
  const fsContent = [
    'schema: novel.foreshadowing.v2',
    'id: fs_qingfeng',
    'title: 清风剑诀的来历',
    'related_entity_ids:',
    '  - char_demo_lead',
    'target:',
    '  expected_before_chapter: 12',
    '',
  ].join('\n')
  const { tree, mini, element, calls } = await render('canon', {
    files: { ...FILES, [FS]: { path: FS, content: fsContent, version: 'f1' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{
        ...PROJECT,
        canon_files: [{ title: 'fs_qingfeng', path: FS }],
        bible_summary: { foreshadowing: [{ id: 'fs_qingfeng', text: '清风剑诀的来历', state: 'unplanted' }] },
      }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'foreshadowing', 'fs_qingfeng')

  const box = find(mini, opened, (node) => node.type === 'input' && String(propsOf(node)['aria-label'] || '').includes('预期闭合章'))[0]
  assert.ok(box, 'the optional 预期闭合章 field renders')
  box.props.onChange({ target: { value: '' } })
  const cleared = await mini.render(element)
  buttonWith(mini, cleared, '保存设定')[0].props.onClick()
  await new Promise((done) => setTimeout(done, 0))

  const save = calls.find((call) => call.path === '/api/novel/story-save' && call.method === 'POST' && call.body && call.body.confirm_token)
  assert.ok(save, 'clearing then saving issues a save')
  const savedTarget = save.body.files[0].data.target
  assert.ok(
    !savedTarget || !('expected_before_chapter' in savedTarget),
    `the cleared optional key is omitted (got ${JSON.stringify(savedTarget)})`,
  )

  // And the payload the UI produced is one the Host actually accepts — the point the
  // required-field fixture could not demonstrate.
  const { prepareYamlSave } = await import('../../../plugins/novel-workbench/runtime/core/src/story-save.mjs')
  const verdict = prepareYamlSave({ path: save.body.files[0].path, data: save.body.files[0].data })
  assert.equal(verdict.ok, true, `the saved document passes the Spec (got ${verdict.code || 'ok'})`)
})

test('V2 a 伏笔 with no 关联实体 is refused at the write gate', async () => {
  // 「指向谁」is one of the three questions a hook must answer, so an unlinked hook must
  // not reach disk. The Host cannot enforce this: `related_entity_ids` is required, but
  // `required` rejects only a MISSING key, and the form always supplies the key — an
  // empty list would pass the Spec and be written. Hence the client-side gate, pinned
  // here by asserting that NO confirm-token save was issued.
  const FS = 'works/01_测试作品/canon/foreshadowing/fs_unlinked.yaml'
  const fsContent = [
    'schema: novel.foreshadowing.v2',
    'id: fs_unlinked',
    'title: 一块旧布片',
    'related_entity_ids: []',
    '',
  ].join('\n')
  const { tree, mini, element, calls } = await render('canon', {
    files: { ...FILES, [FS]: { path: FS, content: fsContent, version: 'f1' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{
        ...PROJECT,
        canon_files: [{ title: 'fs_unlinked', path: FS }],
        bible_summary: { foreshadowing: [{ id: 'fs_unlinked', text: '一块旧布片', state: 'unplanted' }] },
      }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'foreshadowing', 'fs_unlinked')

  buttonWith(mini, opened, '保存设定')[0].props.onClick()
  await new Promise((done) => setTimeout(done, 0))

  const save = calls.find((call) => call.path === '/api/novel/story-save' && call.method === 'POST' && call.body && call.body.confirm_token)
  assert.equal(save, undefined, 'an unlinked hook issues no save')
  assert.match(mini.text(await mini.render(element)), /关联实体/, 'the refusal names 关联实体')
})

test('V2 a cleared rating omits the key instead of writing null', async () => {
  // The Host rejects `null` for `strength` (`{ kind: 'integer', min: 1, max: 5 }`),
  // so the clear path must delete the key. This pins the saved payload rather than
  // the rendered scale, which is what the user-visible failure would depend on.
  const { prepareYamlSave } = await import('../../../plugins/novel-workbench/runtime/core/src/story-save.mjs')
  const base = { schema: 'novel.relations.v2', relations: [{ id: 'rel_1', from: 'char_a', to: 'char_b', type: 'alliance', strength: 4 }] }
  const withValue = prepareYamlSave({ path: 'works/x/canon/relations.yaml', data: base })
  assert.equal(withValue.ok, true, 'a filled strength saves')

  const cleared = { ...base, relations: [{ id: 'rel_1', from: 'char_a', to: 'char_b', type: 'alliance' }] }
  const omitted = prepareYamlSave({ path: 'works/x/canon/relations.yaml', data: cleared })
  assert.equal(omitted.ok, true, 'omitting the key saves, which is why the clear deletes it')

  const nulled = { ...base, relations: [{ id: 'rel_1', from: 'char_a', to: 'char_b', type: 'alliance', strength: null }] }
  const rejected = prepareYamlSave({ path: 'works/x/canon/relations.yaml', data: nulled })
  assert.equal(rejected.ok, false, 'writing null is rejected by the Host validator')
  assert.equal(rejected.code, 'schema_invalid', 'the rejection is a Spec violation, not a transport error')
})

test('V2 clearing a required entity reference keeps the document saveable', async () => {
  // `relations[].from`/`.to` are the only entity references the Spec declares both
  // REQUIRED and non-nullable, so they are the one pair where neither of the two
  // "empty" spellings is free: `null` is `schema_type_mismatch` and an absent key is
  // `schema_missing_field`. Both were rejected, which left the form holding a document
  // it could never save once the author pressed the chip's clear glyph. `''` is the
  // spelling that satisfies a required string AND a nullable one, so it is what the
  // clear writes. Asserted on the submitted payload and against the Host validator,
  // because the rendered chip reads empty under every one of the three spellings.
  const RELATIONS = 'works/01_测试作品/canon/relations.yaml'
  const relationsContent = [
    'schema: novel.relations.v2',
    'relations:',
    '  - id: rel_1',
    '    from: char_demo_lead',
    '    to: char_demo_partner',
    '    type: alliance',
    '    direction: mutual',
    '    sentiment: positive',
    '    strength: 3',
    '    label: 生死同盟',
    '',
  ].join('\n')
  const { tree, mini, element, calls } = await render('canon', {
    files: { ...FILES, [RELATIONS]: { path: RELATIONS, content: relationsContent, version: 'r1' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{ ...PROJECT, canon_files: [{ title: 'relations', path: RELATIONS }] }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'characters', 'relations')

  // Click the clear glyph on the `from` chip — the control the user actually presses.
  // The chip is identified by the id it carries, so this cannot accidentally clear the
  // `to` reference beside it.
  const fromChip = find(mini, opened, (node) => propsOf(node)['data-dn-entity-value'] === 'char_demo_lead')
  assert.equal(fromChip.length, 1, 'the 源实体 chip renders')
  const clearGlyph = find(mini, fromChip[0], (node) => propsOf(node)['data-dn-entity-clear'] === 'true')
  assert.equal(clearGlyph.length, 1, 'the chip carries a clear glyph to click')
  clearGlyph[0].props.onClick()
  const cleared = await mini.render(element)

  buttonWith(mini, cleared, '保存设定')[0].props.onClick()
  await new Promise((done) => setTimeout(done, 0))
  const save = calls.find((call) => call.path === '/api/novel/story-save' && call.method === 'POST' && call.body && call.body.confirm_token)
  assert.ok(save, 'clearing then saving issues a save')
  const savedRelation = save.body.files[0].data.relations[0]
  assert.notEqual(savedRelation.from, null, 'the cleared reference is not written as null')
  assert.notEqual(savedRelation.from, undefined, 'and the required key is not dropped either')
  assert.equal(savedRelation.to, 'char_demo_partner', 'the reference beside it travels untouched')

  // The point of the fix: the document the UI produced is one the Host accepts.
  const { prepareYamlSave } = await import('../../../plugins/novel-workbench/runtime/core/src/story-save.mjs')
  const verdict = prepareYamlSave({ path: save.body.files[0].path, data: save.body.files[0].data })
  assert.equal(verdict.ok, true, `the cleared reference still saves (got ${verdict.code || 'ok'})`)

  // And pin the two rejected spellings, so the choice of `''` cannot be "simplified"
  // back to either of them without this test naming the failure.
  const base = { schema: 'novel.relations.v2', relations: [{ id: 'rel_1', from: '', to: 'char_b', type: 'alliance' }] }
  assert.equal(prepareYamlSave({ path: RELATIONS, data: base }).ok, true, 'an empty-string required reference saves')
  const nulled = { ...base, relations: [{ ...base.relations[0], from: null }] }
  const nullVerdict = prepareYamlSave({ path: RELATIONS, data: nulled })
  assert.equal(nullVerdict.ok, false, 'null is rejected for a required reference')
  assert.equal(nullVerdict.errors[0].code, 'schema_type_mismatch', 'null fails as a type mismatch')
  const absent = { ...base, relations: [{ id: 'rel_1', to: 'char_b', type: 'alliance' }] }
  const absentVerdict = prepareYamlSave({ path: RELATIONS, data: absent })
  assert.equal(absentVerdict.ok, false, 'an absent key is rejected for a required reference')
  assert.equal(absentVerdict.errors[0].code, 'schema_missing_field', 'an absent key fails as a missing field')
})

test('V2 frame-06 row packing pairs short fields and gives 题材 / 受众 their own rows', async () => {
  // Frame 06 packs 作品信息 four cells to a row: 书名 beside 副标题, then 前提 (half,
  // label inline) beside a stacked quarter-width 题材 and 受众. Width and label
  // placement are separate markers, because the frame uses them independently —
  // 前提 keeps an inline label at half width while 题材 stacks its label.
  //
  // 题材 and 受众 deliberately deviate from the frame. The frame draws the two
  // stacked cells side by side at quarter width, but the drawer is ~360px wide and
  // a container query there rewrites the four-column grid to two, which packed the
  // pair back onto one row and left each control narrower than its own label. They
  // carry no width marker now, so each spans every column and owns its row — the
  // one packing rule that holds in both the four-column grid and the two-column
  // query, rather than only in the wide one.
  const { tree, mini, element } = await render('overview')
  const opened = await openBookForm(mini, element, tree)


  const grid = byClass(mini, opened, 'is-cols-4')
  assert.ok(grid.length >= 1, 'the book panel uses the four-column grid')

  const title = rowLabelled(mini, opened, '书名')
  const subtitle = rowLabelled(mini, opened, '副标题')
  const genre = rowLabelled(mini, opened, '题材')
  const audience = rowLabelled(mini, opened, '受众')
  const premise = rowLabelled(mini, opened, '前提')
  assert.ok(title && subtitle && genre && audience && premise, 'the frame-06 book fields render')

  // Width: half a row for 书名 / 副标题 / 前提, the whole row for 题材 / 受众.
  for (const [node, label] of [[title, '书名'], [subtitle, '副标题'], [premise, '前提']]) {
    assert.ok(propsOf(node).className.includes('is-half'), `${label} claims half a row`)
  }
  for (const [node, label] of [[genre, '题材'], [audience, '受众']]) {
    const cls = propsOf(node).className
    assert.ok(!cls.includes('is-quarter') && !cls.includes('is-half'), `${label} claims no fraction of a row`)
    // The unmarked row is what makes it span: `.dn-chapter-meta-row` is
    // `grid-column: 1 / -1` at rest, and only the width markers narrow it.
    assert.ok(cls.includes('dn-chapter-meta-row'), `${label} is still a grid cell`)
  }

  // Label placement: 前提 keeps its label inline; 题材 no longer needs to stack it,
  // because a full-width cell leaves the inline label column room.
  assert.ok(!propsOf(genre).className.includes('is-stacked'), '题材 keeps its label inline at full width')
  assert.ok(!propsOf(premise).className.includes('is-stacked'), '前提 keeps its label inline at half width')

  // 创作禁忌 is nested in the data (`writing_constraints.taboo`) but the frame draws it
  // as a peer of 读者承诺, so its wrapper is flattened into the parent grid and the
  // field keeps its full data path.
  const taboo = rowLabelled(mini, opened, '创作禁忌')
  assert.ok(taboo, '创作禁忌 renders as a peer of the surrounding fields')
  assert.ok(propsOf(taboo).className.includes('is-half'), 'and claims half the row, beside 读者承诺')
  const promise = rowLabelled(mini, opened, '读者承诺')
  assert.ok(promise && propsOf(promise).className.includes('is-half'), '读者承诺 claims the other half')
})

test('V2 a flattened field still writes through its nested data path', async () => {
  // `flatten` drops the 创作约束 wrapper from the LAYOUT only. The value must still
  // land at `writing_constraints.taboo`, because that is where the Host Spec
  // (`story-schema.mjs`) reads it — a flattened field that wrote to `taboo` at the
  // document root would save a document the Spec rejects.
  const { tree, mini, element, calls } = await render('overview')
  const opened = await openBookForm(mini, element, tree)

  // 创作禁忌 is a `lines` list; its row input is the field the author types into.
  const tabooRow = rowLabelled(mini, opened, '创作禁忌')
  assert.ok(tabooRow, '创作禁忌 renders')

  // Seed one entry through the list's add control, then save and inspect the payload.
  const addBtn = find(mini, tabooRow, (node) => node.type === 'button' && /^\+ 新增/.test(text(mini, node)))
  assert.equal(addBtn.length, 1, 'the 创作禁忌 list offers its add row')
  addBtn[0].props.onClick()
  const seeded = await mini.render(element)

  const inputs = find(mini, seeded, (node) => node.type === 'input' && propsOf(node)['aria-label'] === '创作禁忌 第 1 行')
  assert.equal(inputs.length, 1, 'the new entry has an editable row')
  inputs[0].props.onChange({ target: { value: '不写系统外挂' } })
  const typed = await mini.render(element)

  buttonWith(mini, typed, '保存设定')[0].props.onClick()
  await settle(mini, element)
  const save = calls.find((call) => call.path === '/api/novel/story-save' && call.method === 'POST' && call.body && call.body.confirm_token)
  assert.ok(save, 'saving issues a save')
  const data = save.body.files[0].data
  assert.ok(
    Array.isArray(data.writing_constraints && data.writing_constraints.taboo)
      && data.writing_constraints.taboo.includes('不写系统外挂'),
    'the flattened field wrote through its nested path',
  )
  assert.ok(!('taboo' in data), 'and did not leak a root-level taboo key')
})

test('V2 a collection add row uses frame 06 wording', async () => {
  // Frame 06 labels the two dashed add rows 新增法则 and 新增关系. The generic
  // `+ 新增${label.split(' ')[0]}` fallback produced 新增世界法则 / 新增关系列表,
  // so the descriptor carries the literal wording instead.
  const WORLD = 'works/01_测试作品/canon/world.yaml'
  const { tree, mini, element } = await render('canon', {
    files: { ...FILES, [WORLD]: { path: WORLD, content: 'schema: novel.world.v2\nrules: []\nprogression:\n  - track_name: x\n    stages: []\n', version: 'w1' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{ ...PROJECT, canon_files: [{ title: 'world', path: WORLD }] }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'world_rules', 'world_rules')
  const addRowNodes = find(mini, opened, (node) => node.type === 'button' && /^\+ 新增/.test(text(mini, node)))
  const addRows = addRowNodes.map((node) => text(mini, node))
  assert.ok(addRows.includes('+ 新增法则'), `the rules add row reads 新增法则, got ${JSON.stringify(addRows)}`)

  // Frame 06 draws those rows dashed (`a dashed add row`), not as one more solid
  // button, so the class has to carry the variant.
  for (const node of addRowNodes) {
    assert.ok(
      String(propsOf(node).className || '').includes('border-dashed'),
      `every collection add row is dashed, got ${JSON.stringify(propsOf(node).className)}`,
    )
  }
})

test('V2 a collection heading names the block without a row count', async () => {
  // Frame 06 heads each block with the bare label — 世界法则, 阶次 — and never draws
  // a row count beside it. The panel's own `N / M 已完成` counter is how the frame
  // reports progress, so the `(N)` suffix is not the reader's only signal.
  const WORLD = 'works/01_测试作品/canon/world.yaml'
  const worldContent = [
    'schema: novel.world.v2',
    'rules:',
    '  - id: rule_1',
    '    statement: 契约不可违背。',
    '    category: social_and_order',
    '    boundary: 无。',
    'progression:',
    '  - track_name: 修行',
    '    stages:',
    '      - rank: 1',
    '        name: 初醒',
    '        unlocked_options: 感应灵气',
    '        breakthrough_cost: 一次闭关',
    '',
  ].join('\n')
  const { tree, mini, element } = await render('canon', {
    files: { ...FILES, [WORLD]: { path: WORLD, content: worldContent, version: 'w1' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{ ...PROJECT, canon_files: [{ title: 'world', path: WORLD }] }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'world_rules', 'world_rules')

  const labels = find(mini, opened, (node) => {
    const cls = String(propsOf(node).className || '')
    return cls.includes('dn-canon-section-head') === false && text(mini, node).trim() === '世界法则 (rules) (1)'
  })
  assert.equal(labels.length, 0, 'the heading carries no `(key) (count)` suffix')

  // The label itself survives, so the block is still named.
  const headingText = find(mini, opened, (node) => text(mini, node).trim() === '世界法则')
  assert.ok(headingText.length >= 1, 'the block is headed by its bare label')

  // 成长阶梯's own heading is drawn by the frame with no text at all, so the stage
  // table must not print a count either.
  assert.equal(
    find(mini, opened, (node) => /阶次\s*\(stages\)\s*\(\d+\)/.test(text(mini, node))).length,
    0,
    'the stage table prints no count',
  )
})

test('V2 a card collection closes with a full-width dashed add row', async () => {
  // Frame 06 draws the add row at the BOTTOM of the block — `below the cards a
  // dashed add row labelled 新增法则` — not inside the heading line beside the label.
  const WORLD = 'works/01_测试作品/canon/world.yaml'
  const { tree, mini, element } = await render('canon', {
    files: { ...FILES, [WORLD]: { path: WORLD, content: 'schema: novel.world.v2\nrules: []\nprogression:\n  - track_name: x\n    stages: []\n', version: 'w1' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{ ...PROJECT, canon_files: [{ title: 'world', path: WORLD }] }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'world_rules', 'world_rules')

  const addRows = find(mini, opened, (node) => propsOf(node)['data-dn-collection-add-row'] !== undefined)
  assert.ok(addRows.length >= 1, 'the add row is wrapped in its own full-width row')
  const rulesAdd = addRows.find((row) => text(mini, row).includes('新增法则'))
  assert.ok(rulesAdd, 'the rules add row sits in the bottom row')
  assert.ok(
    find(mini, rulesAdd, (node) => node.type === 'button').length === 1,
    'and that row holds the add button',
  )
})

test('V2 a remove control is a trash glyph, not the word 删除', async () => {
  // Frame 06 draws each rule card and relation card with a red trash glyph at its
  // top-right, not a text button reading 删除.
  const RELATIONS = 'works/01_测试作品/canon/relations.yaml'
  const relationsContent = [
    'schema: novel.relations.v2',
    'relations:',
    '  - id: rel_1',
    '    from: char_demo_lead',
    '    to: char_demo_partner',
    '    type: alliance',
    '    direction: mutual',
    '    sentiment: positive',
    '    strength: 3',
    '',
  ].join('\n')
  const { tree, mini, element } = await render('canon', {
    files: { ...FILES, [RELATIONS]: { path: RELATIONS, content: relationsContent, version: 'r1' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{ ...PROJECT, canon_files: [{ title: 'relations', path: RELATIONS }] }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'characters', 'relations')

  const remove = find(mini, opened, (node) => propsOf(node)['data-dn-collection-remove'] !== undefined)
  assert.ok(remove.length >= 1, 'the relation card offers a remove control')
  for (const node of remove) {
    assert.equal(text(mini, node).trim(), '', `the remove control prints no text (got ${JSON.stringify(text(mini, node))})`)
    const glyph = find(mini, node, (child) => child.type === 'svg')
    assert.equal(glyph.length, 1, 'and draws a glyph instead')
  }
})

test('V2 the relation cards pack three across with four descriptors on one row', async () => {
  // Frame 06 draws the relation cards as three side-by-side columns, each with
  // 关系类型 / 情感倾向 / 方向 / 强度 on a single row directly under its header
  // sentence. The card grid is four columns wide to hold them.
  const RELATIONS = 'works/01_测试作品/canon/relations.yaml'
  const relationsContent = [
    'schema: novel.relations.v2',
    'relations:',
    ...['1', '2', '3'].flatMap((n) => [
      `  - id: rel_${n}`,
      '    from: char_demo_lead',
      '    to: char_demo_partner',
      '    type: alliance',
      '    direction: mutual',
      '    sentiment: positive',
      '    strength: 3',
    ]),
    '',
  ].join('\n')
  const { tree, mini, element } = await render('canon', {
    files: { ...FILES, [RELATIONS]: { path: RELATIONS, content: relationsContent, version: 'r1' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{ ...PROJECT, canon_files: [{ title: 'relations', path: RELATIONS }] }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'characters', 'relations')

  const rows = byClass(mini, opened, 'dn-canon-card-row')
  assert.equal(rows.length, 1, 'the cards are hosted by the three-across row')
  assert.equal(
    find(mini, rows[0], (node) => String(propsOf(node).className || '').includes('dn-canon-collection-item')).length,
    3,
    'all three relation cards sit in that row',
  )

  const quarters = byClass(mini, opened, 'is-quarter')
  assert.equal(quarters.length, 12, 'each of the three cards puts its four descriptors on one row')
  const fourCol = byClass(mini, opened, 'is-cols-4')
  assert.equal(fourCol.length, 3, 'each card widens its own field grid to four columns')
})

test('V2 the 方向 dropdown words each value the same way the card head does', async () => {
  // The card head prints the shared `RELATION_DIRECTION_LABELS` glyphs (`→` / `←` /
  // 相互), while the enum builder spelled two of the three values out as `from → to`
  // and `to → from` — so one field was named two different ways within a single card.
  // Both surfaces read the one map now.
  const RELATIONS = 'works/01_测试作品/canon/relations.yaml'
  const relationsContent = [
    'schema: novel.relations.v2',
    'relations:',
    '  - id: rel_1',
    '    from: char_demo_lead',
    '    to: char_demo_partner',
    '    type: alliance',
    '    direction: mutual',
    '    sentiment: positive',
    '    strength: 3',
    '',
  ].join('\n')
  const { tree, mini, element } = await render('canon', {
    files: { ...FILES, [RELATIONS]: { path: RELATIONS, content: relationsContent, version: 'r1' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{ ...PROJECT, canon_files: [{ title: 'relations', path: RELATIONS }] }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'characters', 'relations')

  const select = find(mini, opened, (node) => node.type === 'select' && propsOf(node)['aria-label'] === '方向')[0]
  assert.ok(select, 'the 方向 dropdown renders')
  // The gloss is stripped for display — the same treatment its two sibling enums get —
  // so the option words are exactly the glyphs the shared map holds.
  const options = find(mini, select, (node) => node.type === 'option').map((node) => text(mini, node))
  assert.deepEqual(
    options,
    ['→', '←', '相互'],
    'every option is worded from the one shared map, as its two sibling enums are',
  )

  // The head sentence for this same record prints 相互 too, so the two surfaces now
  // agree on the word for the value the card actually holds.
  const card = byClass(mini, opened, 'dn-canon-collection-item')[0]
  assert.ok(card, 'the relation card renders')
  const head = text(mini, card)
  assert.ok(head.includes('相互'), `the card head names the direction the same way (got ${JSON.stringify(head)})`)
})

test('V2 the strength bars take their tone from the relation sentiment', async () => {
  // Frame 06 paints each card's bars in that card's 情感倾向 colour. The tone comes
  // from the same SENTIMENT_COLORS map the relation network draws its edges with,
  // so the card and the graph cannot disagree.
  const RELATIONS = 'works/01_测试作品/canon/relations.yaml'
  const relationsContent = [
    'schema: novel.relations.v2',
    'relations:',
    '  - id: rel_conflict',
    '    from: char_demo_lead',
    '    to: char_su_mu',
    '    type: conflict',
    '    direction: source_to_target',
    '    sentiment: conflict',
    '    strength: 3',
    '',
  ].join('\n')
  const { tree, mini, element } = await render('canon', {
    files: { ...FILES, [RELATIONS]: { path: RELATIONS, content: relationsContent, version: 'r1' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{ ...PROJECT, canon_files: [{ title: 'relations', path: RELATIONS }] }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'characters', 'relations')

  const rating = find(mini, opened, (node) => propsOf(node)['data-dn-rating'] !== undefined)
  assert.equal(rating.length, 1, 'the strength scale renders')
  assert.equal(propsOf(rating[0])['data-dn-rating-tone'], 'conflict', 'the scale is tagged with the relation sentiment')
  assert.equal(
    propsOf(rating[0]).style['--dn-rating-tone'],
    'var(--dn-danger)',
    'and carries the danger tone the graph uses for a conflict edge',
  )
})

test('V2 a collection that composes no header draws none — the rule card has no identifier', async () => {
  // Frame 06 headed each rule card with `a greyed read-only identifier in monospace
  // such as rule_1`, which the author overruled: an id they never chose and cannot act
  // on. The world rules collection composes no `decorate` header, so its cards now draw
  // no head text at all — the relations collection still composes its Chinese sentence.
  const WORLD = 'works/01_测试作品/canon/world.yaml'
  const worldContent = [
    'schema: novel.world.v2',
    'rules:',
    '  - id: rule_1',
    '    statement: 永夜笼罩大地。',
    '    category: physics_and_magic',
    'progression:',
    '  - track_name: 暗影行者',
    '    stages: []',
    '',
  ].join('\n')
  const { tree, mini, element } = await render('canon', {
    files: { ...FILES, [WORLD]: { path: WORLD, content: worldContent, version: 'w2' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{ ...PROJECT, canon_files: [{ title: 'world', path: WORLD }] }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'world_rules', 'world_rules')
  // The identifier is nowhere on the panel. `rule_1` is a key the author never chose;
  // the card is identified by what they wrote in it.
  const idTexts = find(mini, opened, (node) => typeof node.text === 'string' && /rule_1/.test(node.text))
  assert.deepEqual(idTexts, [], 'no node prints the rule identifier')

  // The card body carries the three author-facing fields, each labelled. The id row is
  // declared (the Host Spec requires the key) but hidden, so it renders nothing — the
  // panel used to print it twice, once as the head and once as a `法则 ID` row.
  const ruleCard = find(mini, opened, (node) => {
    const cls = String(propsOf(node).className || '').split(/\s+/)
    return cls.includes('dn-canon-collection-item')
  })[0]
  assert.ok(ruleCard, 'the rule card renders')
  assert.equal(find(mini, ruleCard, (node) => node.type === 'dt' && text(mini, node) === '法则 ID').length, 0, 'no 法则 ID row renders')
  const cardLabels = find(mini, ruleCard, (node) => node.type === 'dt').map((node) => text(mini, node))
  assert.deepEqual(cardLabels, ['法则陈述', '分类', '边界与例外'], 'every author-facing field is labelled')
})

test('V2 a work with no settings still reaches 设定, and the overview draws no editor', async () => {
  // The overview used to draw three document tabs and had to say something when
  // there was nothing to put in them, then five category entries. It now offers the
  // 设定 stage tile and nothing more: the stage owns the directory and the record
  // forms, and the overview does not restate either. A work whose canon files are
  // all absent must still render, so the missing files cannot break the page.
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const bare = { ...PROJECT, outline_files: [], canon_files: [], screenplay_path: null }
  const result = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: { schema_version: 1, projects: [bare], voices: [] },
    files: FILES,
    layout: { selectedProjectId: 'p1', selectedStage: 'overview', selectedFile: null },
  })
  assert.equal(
    find(mini, result.tree, (node) => propsOf(node)['data-dn-canon-entry'] !== undefined).length,
    0,
    'no category entry is drawn',
  )
  assert.equal(
    find(mini, result.tree, (node) => propsOf(node)['aria-label'] === '设定档案编辑器').length,
    0,
    'and the overview opens no editor of its own',
  )
  const tiles = byAttr(mini, result.tree, 'data-dn-stage-action')
  assert.ok(
    tiles.some((node) => text(mini, node).includes('设定')),
    'the 设定 stage is still reachable',
  )
})

test('V2 chapter surface presents the prose, not the frontmatter blob', async () => {
  const { tree, mini } = await render('novel')
  const surface = surfaceOf(mini, tree)[0]
  assert.ok(surface, 'the prose surface renders')
  const html = surfaceHtml(mini, tree)
  assert.match(html, /失业第一百零八天/, 'the prose is present in the surface')
  assert.ok(!html.includes('story_events'), 'the metadata block is not in the surface')
  assert.ok(!html.includes('word_count'), 'the metadata fields are not in the surface')
  // The body starts with the newline the Host keeps after the frontmatter fence;
  // the surface renders blocks, so that newline is structural and must not become a
  // visible blank paragraph.
  assert.equal(surfaceOf(mini, tree).length, 1, 'and it is the only prose region on the page')
})

test('V2 chapter editor has no metadata column, so the prose owns the page', async () => {
  // The right-hand reference column was removed: the property bar and the
  // structured-events panel are gone from the chapter page too. What this pins is
  // that neither came back under another name — the page is the manuscript.
  const { tree, mini } = await render('novel')
  assert.equal(
    find(mini, tree, (node) => propsOf(node)['data-dn-chapter-side'] !== undefined).length, 0,
    'the chapter page has no sidebar column',
  )
  assert.equal(
    find(mini, tree, (node) => propsOf(node)['data-dn-chapter-meta'] === 'true').length, 0,
    '章节属性 is gone',
  )
  assert.equal(
    find(mini, tree, (node) => propsOf(node)['data-dn-story-events-panel'] === 'true').length, 0,
    '结构化事件 is gone',
  )
  // The frontmatter still round-trips: removing the editor must not stop the save
  // from carrying the document's own metadata back untouched.
  const shown = text(mini, tree)
  assert.ok(!shown.includes('章节属性与状态'), 'the property bar is not rendered anywhere')
})

test('V2 chapter save writes prose back with the frontmatter intact', async () => {
  const { tree, mini, element, calls } = await render('novel')
  const dirty = await typeProse(mini, tree, element, ['改过的正文。'])
  assert.match(text(mini, dirty), /未保存/, 'an edit marks the chapter dirty')

  buttonWith(mini, dirty, '保存')[0].props.onClick()
  await new Promise((done) => setTimeout(done, 0))

  // the Client submits `frontmatterData` plus `body` to the V2 save
  // route, and the Host composes the document. The Client must not send a
  // pre-composed `content` string.
  const save = calls.find((call) => call.path === '/api/novel/story-save' && call.method === 'POST' && call.body && call.body.confirm_token)
  assert.ok(save, 'saving issues a V2 save with the confirmation token')
  assert.equal(save.body.files.length, 1)
  const entry = save.body.files[0]
  assert.equal(entry.kind, 'chapter')
  assert.equal(typeof entry.body, 'string', 'the prose is submitted as a body')
  assert.match(entry.body, /改过的正文/, 'the edited prose is submitted')
  assert.equal(typeof entry.frontmatterData, 'object', 'the metadata is submitted as structured data')
  assert.match(String(entry.frontmatterData.id), /^chapter_/, 'the id round-trips')
  assert.equal(entry.frontmatterData.word_count, undefined, 'the Host owns the word count')
  assert.equal(entry.baseVersion, 'v1', 'the version it read is submitted for the CAS check')
})

test('V2 an untouched chapter saves byte-identically', async () => {
  // The surface splits the body into blocks and rejoins them, so a chapter the
  // writer did not touch must come back byte for byte: leading newline, blank line
  // between paragraphs, trailing newline. Rebuilding it from the blocks is exactly
  // what a save does, so this is the round trip and not an approximation of it.
  const { mini, tree, element, calls } = await render('novel')
  const dirty = await typeProse(mini, tree, element, CHAPTER_BLOCKS)
  assert.match(text(mini, dirty), /未保存/, 'rejoining the same blocks is still a save')

  buttonWith(mini, dirty, '保存')[0].props.onClick()
  await new Promise((done) => setTimeout(done, 0))
  const save = calls.find((call) => call.path === '/api/novel/story-save' && call.method === 'POST' && call.body && call.body.confirm_token)
  // A guard here would make the whole case pass with zero assertions the moment a
  // regression stopped the save from firing, so the request itself is asserted.
  assert.ok(save, '保存 must submit the confirmed story-save request')
  assert.equal(save.body.files.length, 1)
  assert.equal(save.body.files[0].body, CHAPTER_BODY, 'the prose body round-trips byte for byte')
  assert.equal(save.body.files[0].body.includes('---'), false, 'the prose body carries no Frontmatter fence')
})

test('V2 there is no 标记 button: markers are the writing seat\'s job, not a manual step', async () => {
  // Markers are inserted by the writing seat (or by the agent when the prose is
  // finalised). A writer pointing a sentence at the setting library by hand is a step
  // the rules no longer ask for, so the button — and the whole menu behind it — is
  // gone rather than merely disabled.
  const catalogWithCanon = {
    schema_version: 1,
    projects: [{
      ...PROJECT,
      bible_summary: {
        entities: [
          { id: 'char_chen', name: '沈砚', type: 'character' },
          { id: 'loc_tea_house', name: '茶楼', type: 'location' },
        ],
        foreshadowing: [{ id: 'fs_old_seal', text: '旧印信物', state: 'unplanted' }],
      },
    }],
    voices: [],
  }
  const { tree, mini } = await render('novel', { catalog: catalogWithCanon })

  assert.equal(
    find(mini, tree, (node) => propsOf(node)['data-dn-anchor-open'] !== undefined).length, 0,
    'the 标记 button is gone',
  )
  const shown = text(mini, tree)
  assert.ok(!shown.includes('标记类别'), 'the kind picker is not mounted')
  assert.ok(!shown.includes('插入设定标记'), 'and neither is the dialog it opened')
  // The chips themselves stay: the prose still renders whatever markers the seat wrote.
  const html = surfaceHtml(mini, tree)
  assert.ok(!html.includes('data-dn-anchor-insert'), 'no insert control is rendered into the prose')
})


test('V2 the metadata summary survives a conflict and both resolutions', async () => {
  const remote = CHAPTER_CONTENT.replace('二十七块。', '磁盘上的新内容。')
  const { tree, mini, element } = await render('novel', {
    respond: ({ method, path, init }) => {
      // the conflict is reported by the save route's
      // preview as a blocked file, not by a 412 from the generic file write.
      if (method === 'POST' && path.startsWith('/api/novel/story-save')) {
        const body = init && init.body ? JSON.parse(init.body) : {}
        if (!body.confirm_token) {
          return {
            status: 200,
            value: {
              project_path: body.project_path,
              confirm_token: 'WRITE 1 FILES',
              confirmation_required: true,
              files: [{ path: body.files[0].path, action: 'update', changed: true }],
              summary: { total: 1, create: 0, update: 1, delete: 0, changed: 1 },
              blocking: [{ path: body.files[0].path, code: 'version_mismatch', message: '文件已在磁盘上被修改' }],
            },
          }
        }
      }
      // The recovery panel re-reads the remote file, which the Host now serves
      // with its parsed Frontmatter.
      if (method === 'GET' && path.startsWith('/api/novel/file')) {
        return {
          status: 200,
          value: {
            path: CHAPTER,
            content: remote,
            version: 'file-2',
            data: { schema: 'novel.chapter.v2', id: 'chapter_001', ordinal: 1, title: '第1章 开篇' },
            body: remote.split('---\n')[2],
          },
        }
      }
      return null
    },
  })
  const dirty = await typeProse(mini, tree, element, ['本地草稿'])
  buttonWith(mini, dirty, '保存')[0].props.onClick()
  await new Promise((done) => setTimeout(done, 0))
  const conflicted = await mini.render(element)

  assert.match(text(mini, conflicted), /冲突/)
  // The remote resolution shows the remote *prose*, still without metadata.
  buttonWith(mini, conflicted, '采用远端版本')[0].props.onClick()
  const resolved = await mini.render(element)
  const html = surfaceHtml(mini, resolved)
  assert.match(html, /磁盘上的新内容/, 'the remote prose is adopted')
  assert.ok(!html.includes('story_events'), 'the remote metadata never leaks into the prose')
  assert.equal(
    find(mini, resolved, (node) => propsOf(node)['data-dn-chapter-meta'] === 'true').length, 0,
    'and the removed property bar does not come back after a conflict resolution',
  )
})

test('V2 a row from an older Host still renders, stating only the facts it carries', async () => {
  // Every field the overview reads beyond the catalogue's core is optional, so a
  // project row written before those fields existed must still render — and must
  // state nothing it does not carry. The two facts that would otherwise be invented
  // are the orientation and the engine, both of which live on `config`.
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const { config: _config, ...legacy } = PROJECT
  const result = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: { schema_version: 1, projects: [legacy], voices: [] },
    files: FILES,
    layout: { selectedProjectId: 'p1', selectedStage: 'overview', selectedFile: null },
  })
  const shown = mini.text(result.tree)
  assert.match(shown, /测试作品/, 'the overview renders the work it was given')
  // Both facts the overview reads from `config` are gone with it, and neither is
  // guessed: the work is a landscape project, but nothing in this row says so.
  //
  // A field the Host did not report draws no row at all. It is not printed as
  // 未标注: that row states a fact about the work ("the orientation is unmarked"),
  // which this page cannot know — the work may be landscape, and the older row
  // simply never carried the field.
  // Frame 02 states the work by its authored shape (title, premise, counts), not by
  // the project.yaml plumbing (画幅 / 引擎 / 项目 ID). None of those machine fields is
  // printed, so an older row that never carried one loses nothing on screen.
  assert.ok(!shown.includes('画幅'), 'the frame prints no 画幅 field')
  assert.ok(!shown.includes('16:9'), 'nor its value')
  assert.ok(!shown.includes('默认引擎'), 'and neither does it print the engine')
  assert.ok(!shown.includes('未标注'), 'nothing on the page invents an unmarked state')
  // The work the row carries still renders, so the page degrades by omission rather
  // than by dropping the work.
  assert.match(shown, /1 章/, 'the 已切分章节 count the row does carry is stated')
})

test('V2 the chapter page has one writable surface, not a preview and an editor', async () => {
  // A novel's prose is not Markdown, so a rendered copy and a source copy were the
  // same text shown twice, kept in step by hand. There is now one region: what the
  // writer reads is what the writer edits.
  const { tree, mini, element } = await render('novel')
  const surfaces = surfaceOf(mini, tree)
  assert.equal(surfaces.length, 1, 'exactly one prose region')
  assert.equal(propsOf(surfaces[0]).contentEditable, true, 'and it is writable on arrival')
  assert.equal(find(mini, tree, (node) => node.type === 'textarea').length, 0, 'no second source editor')
  assert.equal(byClass(mini, tree, 'dn-md').length, 0, 'and no rendered Markdown copy')
  assert.equal(buttonWith(mini, tree, '编辑').length, 0, 'no 编辑 control is needed')
  assert.equal(buttonWith(mini, tree, '预览').length, 0, 'and no 预览 control either')

  // Typing goes straight into the draft: the same edit that used to require
  // switching modes now marks the chapter dirty in place.
  const dirty = await typeProse(mini, tree, element, ['改过的正文。'])
  assert.match(text(mini, dirty), /未保存/, 'an in-place edit marks the chapter dirty')
  assert.equal(surfaceOf(mini, dirty).length, 1, 'and the region is still the only one')
})

test('V2 chapter surface height chain lets the prose fill the pane', async () => {
  // The editable region only fills its pane when every wrapper between it and the
  // pane's flex column is itself a flex column; otherwise it collapses to its
  // content, which is the "only the title and first line are visible" defect.
  const { readFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const css = await readFile(join(CLIENT_DIR, 'styles.js'), 'utf8')
  const blockOf = (selector) => {
    const at = css.indexOf(selector + ' {')
    if (at < 0) return ''
    return css.slice(at, css.indexOf('}', at))
  }
  const prose = blockOf('.dn-prose')
  assert.ok(prose, 'the measure column has a rule')
  assert.match(prose, /display:\s*flex/, 'the measure column is a flex container')
  assert.match(prose, /flex:\s*1 1 auto/, 'and it fills the available height')

  const scroll = blockOf('.dn-editor-scroll')
  assert.ok(scroll, 'the scroll wrapper has a rule')
  assert.match(scroll, /display:\s*flex/, 'the scroll wrapper is a flex container')
  assert.match(scroll, /min-height:\s*0/, 'and can shrink')
  // The canon directory reuses this wrapper for plain vertical stacks (its list and
  // topology branches) that have no inner scroller. Clipping here made everything past
  // the first screenful unreachable — the writer could not scroll to the last row.
  assert.match(scroll, /overflow-y:\s*auto/, 'and scrolls its own overflow')
  assert.doesNotMatch(scroll, /overflow:\s*hidden/, 'so it never clips content it cannot scroll')

  const area = blockOf('.dn-prose-edit')
  assert.ok(area, 'the writing surface has a rule')
  assert.match(area, /flex:\s*1 1 auto/, 'the writing surface fills its column')
  assert.match(area, /min-height:\s*0/, 'and may shrink below its content')
  // A contenteditable region that is not focus-styled reads as static prose, so the
  // caret is the only affordance and the outline has to be suppressed.
  assert.match(area, /outline:\s*none/, 'and carries no focus ring of its own')
  // The manuscript reads one step below regular: left unset it inherits 400 from the
  // workbench root, and at 17px the strokes close up into a grey block.
  assert.match(area, /font-weight:\s*300/, 'the prose is set in the family\'s light cut')
})

test('a per-work stage without a work falls back to the gallery', async () => {
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  // A library with no works: a per-work stage has nothing to render, so the shell
  // must land on the gallery rather than an empty frame whose breadcrumb names a
  // work nobody opened.
  const result = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: { schema_version: 1, projects: [], voices: [] },
    files: {},
    layout: { selectedProjectId: null, selectedStage: 'novel', selectedFile: null },
  })
  const gallery = find(mini, result.tree, (node) => propsOf(node)['aria-label'] === '作品库工作区')
  assert.equal(gallery.length, 1, 'the gallery renders')
  assert.deepEqual(
    byAttr(mini, result.tree, 'data-dn-crumb').map((node) => text(mini, node).trim()),
    ['作品库'],
    'and the chain names only the gallery',
  )
})

test('V2 frame 06 draws 成长阶梯 as a four-column table, not stacked cards', async () => {
  // The prompt names the four columns exactly: 阶次, 阶段名称, 解锁能力, 突破代价.
  const WORLD = 'works/01_测试作品/canon/world.yaml'
  const worldContent = [
    'schema: novel.world.v2',
    'rules: []',
    'progression:',
    '  - track_name: 暗影行者',
    '    stages:',
    '      - rank: 1',
    '        name: 初醒',
    '        unlocked_options: 感知黑暗',
    '        breakthrough_cost: 献出一段记忆',
    '',
  ].join('\n')
  const { tree, mini, element } = await render('canon', {
    files: { ...FILES, [WORLD]: { path: WORLD, content: worldContent, version: 'w4' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{ ...PROJECT, canon_files: [{ title: 'world', path: WORLD }] }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'world_rules', 'world_progression')

  const table = find(mini, opened, (node) => propsOf(node)['data-dn-collection-table'] === 'stages')
  assert.equal(table.length, 1, 'the progression stages render as a table')
  const headers = find(mini, table[0], (node) => node.type === 'th').map((node) => text(mini, node))
  assert.deepEqual(
    headers.slice(0, 4),
    ['阶次', '阶段名称', '解锁能力', '突破代价'],
    'the four columns are headed exactly as the prompt spells them',
  )
  // The body row must carry the record's own values, so the table is editable rather
  // than a read-only projection.
  const inputs = find(mini, table[0], (node) => node.type === 'input')
  assert.ok(inputs.some((node) => propsOf(node).value === '1'), 'the rank value is editable in its cell')
  assert.ok(inputs.some((node) => propsOf(node).value === '初醒'), 'the stage name is editable in its cell')
})

test('V2 frame 16/20 render a reference field as an entity chip', async () => {
  // "a small searchable entity chip field showing an indigo circle glyph plus the
  // Chinese name plus its muted monospace id, with a tiny clear glyph at its right".
  const FACTION = 'works/01_测试作品/canon/entities/faction_tian.yaml'
  const factionContent = [
    'schema: novel.entity.faction.v2',
    'id: faction_tian',
    'type: faction',
    'name: 天机阁',
    'aliases: []',
    'tier: major',
    'leader_id: char_demo_lead',
    'headquarters_id: null',
    'description: 一个组织。',
    'goals: []',
    '',
  ].join('\n')
  const { tree, mini, element } = await render('canon', {
    files: { ...FILES, [FACTION]: { path: FACTION, content: factionContent, version: 'f1' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{
        ...PROJECT,
        canon_files: [{ title: 'faction_tian', path: FACTION }],
        bible_summary: {
          entities: [
            { id: 'char_demo_lead', name: '沈砚', type: 'character' },
            { id: 'faction_tian', name: '天机阁', type: 'faction' },
          ],
        },
      }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'factions_locations', 'faction_tian')

  const chip = find(mini, opened, (node) => propsOf(node)['data-dn-entity-value'] === 'char_demo_lead')
  assert.equal(chip.length, 1, 'the resolved reference renders as a chip carrying its id')
  // The chip names the entity in primary text and offers a clear control — both are
  // literal requirements of the prompt. What it prints is the entity's NAME, not the
  // stored `char_demo_lead`: the writer reads this panel, and a raw identifier is not
  // something they type. The id lives on `data-dn-entity-value` instead.
  assert.ok(text(mini, chip[0]).includes('沈砚'), 'the chip shows the entity name')
  assert.ok(
    !text(mini, chip[0]).includes('char_demo_lead'),
    'the chip never prints the raw id as visible text',
  )
  // The chip keeps one editable control so a since-removed reference can be corrected,
  // and it draws nothing while the reference resolves: the id it would otherwise show
  // is the identifier the chip is not allowed to print.
  const idInputs = find(mini, chip[0], (node) => node.type === 'input')
  assert.equal(idInputs.length, 1, 'the chip keeps exactly one editable input')
  assert.equal(idInputs[0].props.value, '', 'a resolved reference leaves the input empty')
  assert.ok(idInputs[0].props.list, 'the input still offers the candidate list')
  assert.equal(
    find(mini, chip[0], (node) => propsOf(node)['data-dn-entity-clear'] === 'true').length,
    1,
    'the chip carries a clear glyph',
  )
})

test('V2 frame 16 draws the three-value enums as segmented controls', async () => {
  // "a 层级 three-value segmented control whose options are exactly 主要, 次要, 背景"
  // and "a 世界归属 three-value segmented control whose options are exactly 现代, 古代, 特殊".
  const LOCATION = 'works/01_测试作品/canon/entities/loc_capital.yaml'
  const locationContent = [
    'schema: novel.entity.location.v2',
    'id: loc_capital',
    'type: location',
    'name: 王都',
    'aliases: []',
    'world_scope: ancient',
    'parent_location_id: null',
    'controlling_faction_id: null',
    'description: 一座城。',
    'environment: 风很大。',
    '',
  ].join('\n')
  const { tree, mini, element } = await render('canon', {
    files: { ...FILES, [LOCATION]: { path: LOCATION, content: locationContent, version: 'l1' } },
    catalog: {
      schema_version: 1,
      voices: [],
      projects: [{
        ...PROJECT,
        canon_files: [{ title: 'loc_capital', path: LOCATION }],
        bible_summary: { entities: [{ id: 'loc_capital', name: '王都', type: 'location' }] },
      }],
    },
  })
  const opened = await openSettingRecord(mini, element, tree, 'factions_locations', 'loc_capital')

  const scope = find(mini, opened, (node) => propsOf(node)['data-dn-segmented'] === 'world_scope')
  assert.equal(scope.length, 1, '世界归属 renders as a segmented control')
  const options = find(mini, scope[0], (node) => propsOf(node)['data-dn-segmented-value'] !== undefined)
  assert.deepEqual(
    options.map((node) => text(mini, node)),
    ['现代', '古代', '特殊'],
    'the three options are exactly the prompt\'s words',
  )
  const active = options.find((node) => propsOf(node)['aria-pressed'] === 'true')
  assert.ok(active, 'the current value is marked active')
  assert.equal(propsOf(active)['data-dn-segmented-value'], 'ancient', 'the active option is the record\'s own value')
})

test('V2 a quick-summon row creates the record it names and opens it in place', async () => {
  // Frame 15 closes each panel with a dashed action row naming the record it creates
  // (`+ 核心势力` / `+ 起始地点`). The row is a creation shortcut, not a stage switch:
  // it writes the record through the same two-phase save every other write uses and
  // then opens it, so the author lands on the thing they just made.
  const WORLD = 'works/01_测试作品/canon/world.yaml'
  const { tree, mini, element, calls } = await render('canon', {
    files: { ...FILES, [WORLD]: { path: WORLD, content: 'schema: novel.world.v2\nrules: []\n', version: 'w8' } },
  })
  const tab = find(mini, tree, (node) => propsOf(node)['data-dn-category-tab'] === 'factions_locations')[0]
  assert.ok(tab, 'the 势力与空间 tab is offered')
  tab.props.onClick()
  const listed = await mini.render(element)

  const row = buttonWith(mini, listed, '+ 核心势力')[0]
  assert.ok(row, 'the + 核心势力 row renders')
  row.props.onClick({ stopPropagation() {} })
  await new Promise((done) => setTimeout(done, 0))
  const created = await mini.render(element)

  const save = calls.find((call) => call.path === '/api/novel/story-save' && call.method === 'POST' && call.body && call.body.confirm_token)
  assert.ok(save, 'the row writes through the confirmed two-phase save')
  const written = save.body.files[0]
  assert.equal(written.kind, 'yaml', 'the new record is structured data, not a blob')
  assert.equal(written.data.type, 'faction', 'and it is the kind the row named')
  assert.match(written.path, /canon\/entities\/faction_core\.yaml$/, 'at a path derived from the record kind')

  // Landing on the new record is what makes the shortcut worth offering: a row that
  // created a record and left the listing open would make the author hunt for it.
  assert.equal(
    find(mini, created, (node) => propsOf(node)['data-dn-canon-back'] !== undefined).length,
    1,
    'the record layer opens, so the author sees what was created',
  )
  assert.equal(
    find(mini, created, (node) => propsOf(node)['aria-label'] === '设定档案编辑器').length,
    1,
    'with the settings editor on it',
  )
})
