/**
 * Tests for the frame-by-frame mockup gap closure (docs/design).
 *
 * Each test here closes one divergence that a frame's prompt names explicitly and
 * the client did not render. The frames are the spec (`docs/design/README.md`
 * ): a divergence is only in scope when the frame states it, and the README's
 * own rule — that differing from the current implementation is not itself a defect —
 * is why every assertion below quotes the frame rather than defending the old shape.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { createMiniReact } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')

/**
 * Build a scope from source fragments, exactly like `build.mjs` concatenates them.
 * @param {string[]} files - fragment paths relative to the client directory.
 * @param {string} exports - the `return { … }` tail naming what the test needs.
 * @param {object} mini - the mini-React instance.
 * @returns {object} the exported symbols plus the mini instance.
 */
function loadScope(files, exports, mini = createMiniReact()) {
  const React = mini.react
  const h = React.createElement
  const src = files.map((file) => readFileSync(resolve(CLIENT_DIR, file), 'utf8')).join('\n')
  const factory = new Function('React', 'h', src + '\nreturn { ' + exports + ' }\n')
  return { ...factory(React, h), mini, React, h }
}

const CANON_FILES = [
  'constants.js',
  'runtime.js',
  'styles.js',
  'ui.js',
  'story/canon-topology.js',
  'views/craft-presets.js', 'views/canon-entity.js',
]

const TEST_PROJECT = {
  path: 'works/test_project',
  bible_summary: {
    counts: { characters: 1, factions: 1, locations: 0, items: 0, techniques: 0, worldRules: 1, foreshadowing: 0 },
    entities: [
      { id: 'char_demo_lead', name: '沈砚', type: 'character', role: 'protagonist' },
      { id: 'faction_tian', name: '天机阁', type: 'faction' },
    ],
    foreshadowing: [],
    worldRules: [{ id: 'rule_1', name: '灵气守恒' }],
  },
}

// ---------------------------------------------------------------------------
// Frame 13 — the directory and the record are two layers of ONE drawer.
// ---------------------------------------------------------------------------

test('frame 13 keeps the drawer navigation out of the record layer’s own body', async () => {
  // The record is one layer of ONE drawer, so it is not itself a navigation layer:
  // the breadcrumb hierarchy saying where it sits is drawn by the DRAWER head, and
  // the category tab row belongs to the directory layer alone. Re-drawing either in
  // the body stacked two more bands into a ~360px drawer to say what the head and
  // the back control already say.
  const mini = createMiniReact()
  const { CanonEntityView } = loadScope(CANON_FILES, 'CanonEntityView', mini)

  const tree = await mini.render(mini.react.createElement(CanonEntityView, {
    project: TEST_PROJECT,
    filePath: 'works/test_project/canon/entities/char_demo_lead.yaml',
  }))

  assert.equal(mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-category-tab'])).length, 0,
    'the record layer must not re-render the directory’s category tabs')
  assert.equal(mini.collect(tree, (n) => Boolean(
    n.props && (n.props['data-dn-crumb'] !== undefined || n.props['aria-label'] === '当前位置')
  )).length, 0, 'the record layer must not draw a second breadcrumb')

  // The file name and the `novel.*` schema are plumbing: the author reads
  // neither and can edit neither. The record is named by its KIND in the drawer
  // head, so the panel prints neither the path nor a title of its own.
  const byClass = (n, cls) => Boolean(
    n.props && typeof n.props.className === 'string' && n.props.className.includes(cls)
  )
  assert.equal(mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-record-path'])).length, 0,
    'the record’s work-relative path is plumbing and is not printed')
  assert.equal(mini.collect(tree, (n) => byClass(n, 'dn-editor-title')).length, 0,
    'the editor must not title itself with the file name')
  assert.ok(!mini.text(tree).includes('novel.'),
    'the machine schema id must not reach the panel')
  assert.ok(!/模式 \(schema\)/.test(mini.text(tree)),
    'the schema is not a field the author can fill')
})

test('frame 13 maps each entity prefix to its own category, so the active tab follows the record', () => {
  const { canonCategoryForPath } = loadScope(CANON_FILES, 'canonCategoryForPath')
  assert.equal(canonCategoryForPath('/w/canon/entities/char_lu_chen.yaml'), 'characters')
  assert.equal(canonCategoryForPath('/w/canon/entities/faction_tian.yaml'), 'factions_locations')
  assert.equal(canonCategoryForPath('/w/canon/entities/loc_capital.yaml'), 'factions_locations')
  assert.equal(canonCategoryForPath('/w/canon/entities/item_sword.yaml'), 'items_arts')
  assert.equal(canonCategoryForPath('/w/canon/entities/art_breathing.yaml'), 'items_arts')
  assert.equal(canonCategoryForPath('/w/canon/entities/fs_secret.yaml'), 'foreshadowing')
  assert.equal(canonCategoryForPath('/w/canon/book.yaml'), 'world_rules')
  // `relations.yaml` is the character-side relation register: it is what 角色谱系's
  // 关系画布 reads and what a character's 关系探针 opens. It was listed under
  // 世界与法则, and the tab followed that listing; the listing moved, so the tab
  // must move with it or the same contradiction returns in the other direction.
  assert.equal(canonCategoryForPath('/w/canon/relations.yaml'), 'characters')
  // A file that belongs to no Canon category must answer null rather than guessing.
  assert.equal(canonCategoryForPath('/w/01_novel/chapters/chapter_001.md'), null)
})

// ---------------------------------------------------------------------------
// Frame 13 — the drawer title is a name, never a routing token.
// ---------------------------------------------------------------------------


test('frame 13 titles a settings record by its kind, never by its file name', () => {
  // A record is titled by what it IS. Two kinds do not match their directory's
  // label (角色谱系 lists 角色档案, 伏笔资产 opens 伏笔档案), so the title is read
  // from the file rather than from the category.
  const { canonRecordTitle } = loadScope([
    'constants.js', 'runtime.js', 'views/craft-presets.js', 'views/canon-entity.js',
  ], 'canonRecordTitle')

  assert.equal(canonRecordTitle('works/w/canon/book.yaml'), '作品信息',
    'a record is named by what it IS, not by the file it lives in')
  assert.equal(canonRecordTitle('works/w/canon/entities/char_lu_chen.yaml'), '角色档案')
  assert.ok(!canonRecordTitle('works/w/canon/entities/char_lu_chen.yaml').includes('char_lu_chen'),
    'no file name may reach the title')
  // A file the table does not know still gets a readable title rather than a blank
  // one — the category it sits in is the honest fallback.
  assert.equal(canonRecordTitle('works/w/canon/world.yaml'), '世界与法则')
})

/**
 * Render the directory layer for one category.
 * @param {string} category - a `CANON_CATEGORIES[].id`.
 * @returns {Promise<{tree: object, mini: object}>} the settled tree and its mini-React.
 */
async function renderDirectory(category) {
  const mini = createMiniReact()
  const { CanonDirectoryView } = loadScope(CANON_FILES, 'CanonDirectoryView', mini)
  const tree = await mini.render(mini.react.createElement(CanonDirectoryView, {
    project: TEST_PROJECT,
    category,
  }))
  return { tree, mini }
}

test('frame 13 keeps the tab badge and the rows in one count', async () => {
  // Frame 13: "the tab badge count must not contradict the rows actually listed".
  // 世界与法则 lists reference DOCUMENTS, and counting the world rules inside them
  // made the badge read a different number from the rows.
  const { tree, mini } = await renderDirectory('world_rules')

  const badge = mini.collect(tree, (n) => Boolean(
    n.props && n.props['data-dn-category-tab'] === 'world_rules'
  ))[0]
  assert.ok(badge, 'the world_rules tab must render')
  assert.match(mini.text(badge), /\(2\)$/,
    'the badge is the document count in ASCII parentheses, as the mockup prints it')

  const rows = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-row-id']))
  assert.equal(rows.length, 2, 'the category lists two rows')

  // The count is derived from the constant, so a fourth document cannot desync it.
  const { canonCategoryCount, CANON_WORLD_RULE_FILES } = loadScope(CANON_FILES, 'canonCategoryCount, CANON_WORLD_RULE_FILES')
  assert.equal(canonCategoryCount('world_rules', TEST_PROJECT.bible_summary), CANON_WORLD_RULE_FILES.length,
    'the badge count is the document count, not the world-rule tally')
})

test('frame 13 lets 势力与空间 switch from 拓扑视界 to the row listing', async () => {
  // 势力与空间 opens in 拓扑视界, so the toggle is the only way to reach its rows.
  const mini = createMiniReact()
  const { CanonDirectoryView } = loadScope(CANON_FILES, 'CanonDirectoryView', mini)
  const element = mini.react.createElement(CanonDirectoryView, {
    project: TEST_PROJECT,
    category: 'factions_locations',
  })
  let tree = await mini.render(element)
  assert.equal(mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-row-id'])).length, 0,
    '拓扑视界 is the default view and renders no rows')

  const listToggle = mini.collect(tree, (n) => Boolean(
    n.props && typeof n.props.onClick === 'function' && n.props.children === '条目列表'
  ))[0]
  assert.ok(listToggle, 'the 势力与空间 layer offers a 条目列表 toggle')
  listToggle.props.onClick()
  tree = await mini.render(element)

  const rows = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-row-id']))
  assert.equal(rows.length, 1, 'the list view renders the category’s rows')
})

test('frame 13 rows carry their id as data without printing it to the writer', async () => {
  // The writer asked for the raw contract id (`char_demo_lead`) to stop appearing in
  // the listing: it is a machine key, not a name. The identity still has to be
  // readable by the surface, so it moved onto the row element itself and no row
  // renders it as text.
  const { tree, mini } = await renderDirectory('characters')
  const rows = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-row-id']))
  assert.ok(rows.length > 0, 'rows must carry an identifier')
  for (const node of rows) {
    const id = node.props['data-dn-row-id']
    assert.equal(mini.text(node).includes(id), false,
      'the raw id must not be printed: ' + id)
  }
})

test('frame 13 gives the directory search field the frame’s own placeholder', async () => {
  // Frame 13: "A small search field sits at the right end of that row" and its
  // placeholder reads 搜索条目... . The field's visible text said 搜索名称、别名或标签…
  // instead, so the one word the frame prints for this control never appeared.
  // `TextField` surfaces its label as `aria-label` (ui.js:83-93); that is the same
  // stable hook `canon-directory-nav.test.mjs` already uses to find this field.
  const { tree, mini } = await renderDirectory('characters')
  const fields = mini.collect(tree, (n) => Boolean(n.props && n.props['aria-label'] === '筛选条目'))
  assert.equal(fields.length, 1, 'the directory renders exactly one search field')
  assert.match(String(fields[0].props.placeholder), /^搜索条目/,
    'the placeholder must open with the frame’s 搜索条目')
})

// ---------------------------------------------------------------------------
// Frame 08 — the sticky footer's two batch actions.
// ---------------------------------------------------------------------------

test('frame 08 renders the sticky footer with 批量接受 and 导出清单', async () => {
  // Frame 08: "BOTTOM: a sticky footer row with a muted selected-count line at the
  // left and two buttons at the right labelled 批量接受 and 导出清单."
  const mini = createMiniReact()
  const { SummaryReviewView } = loadScope([
    'constants.js', 'runtime.js', 'styles.js', 'ui.js', 'views/review.js',
  ], 'SummaryReviewView', mini)

  const tree = await mini.render(mini.react.createElement(SummaryReviewView, {
    project: { path: 'works/test_project', project_id: 'test_project' },
  }))

  const footer = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-review-footer']))
  assert.equal(footer.length, 1, 'the sticky footer must render')
  const text = mini.text(footer[0])
  assert.match(text, /批量接受/, 'the footer offers 批量接受')
  assert.match(text, /导出清单/, 'the footer offers 导出清单')
  assert.match(text, /已选/, 'the footer carries the selected-count line')
})

test('frame 08 批量接受 stages only rows that can legally be accepted, and never overwrites a staged decision', () => {
  const { stageBatchAccept } = loadScope([
    'constants.js', 'runtime.js', 'styles.js', 'ui.js', 'views/review.js',
  ], 'stageBatchAccept')

  const entries = [
    { id: 'chapter_001', summary: '有摘要' },
    { id: 'chapter_002', summary: '' },
    { id: 'chapter_003', summary: '也有摘要' },
  ]
  const next = stageBatchAccept(entries, {})
  assert.equal(next.chapter_001.action, 'accept')
  assert.equal(next.chapter_003.action, 'accept')
  // A row with no summary text is exactly what makes the Host refuse the whole
  // batch with 422, so it must not be staged.
  assert.equal(next.chapter_002, undefined, 'a row without summary text is never batch-accepted')

  // An already-staged decision is the author's explicit work, not a default.
  const preserved = stageBatchAccept(entries, { chapter_001: { id: 'chapter_001', action: 'send_back' } })
  assert.equal(preserved.chapter_001.action, 'send_back', 'batch accept must not overwrite a staged decision')
  assert.equal(preserved.chapter_003.action, 'accept', 'and still stages the untouched rows')
})

test('frame 08 keeps the footer counts inside one scope so the numerator cannot exceed its denominator', async () => {
  // Blind review: `decisions` counts every staged decision (it survives a filter
  // change) while the denominator counted only the visible rows, so staging five
  // rows under 待审 and switching to a one-row 已审阅 filter printed 已选 5 / 1 章.
  const source = readFileSync(resolve(CLIENT_DIR, 'views/review.js'), 'utf8')
  assert.match(source, /const visibleSelectedCount = visibleEntries\.filter/,
    'the numerator must be counted over the visible rows')
  assert.match(source, /'已选 ' \+ String\(visibleSelectedCount\) \+ ' \/ ' \+ String\(visibleEntries\.length\)/,
    'both numbers must describe the same set of rows')
  assert.match(source, /data-dn-review-offscreen/,
    'staged decisions outside the filter are reported separately rather than folded into the count')
})

test('frame 08 导出清单 renders the queue as readable text, one line per chapter', () => {
  const { reviewQueueChecklist } = loadScope([
    'constants.js', 'runtime.js', 'styles.js', 'ui.js', 'views/review.js',
  ], 'reviewQueueChecklist')

  const text = reviewQueueChecklist({
    batches: [{
      title: '卷一',
      chapters: [
        { id: 'chapter_001', summary_status: 'generated', summary: '一句摘要' },
        { id: 'chapter_002', summary_status: 'reviewed', summary: '另一句' },
      ],
    }],
  })
  assert.match(text, /卷一/, 'the batch title is carried into the export')
  assert.match(text, /chapter_001/, 'each chapter id appears')
  assert.match(text, /待审/, 'the status is written as the author sees it')
  assert.match(text, /已审阅/)
  assert.equal(text.split('\n').filter((line) => line.startsWith('- ')).length, 2, 'one line per chapter')
})

// ---------------------------------------------------------------------------
// Frame 10 — the shot board's three media slots.
// ---------------------------------------------------------------------------

test('frame 10 renders all three media slots, including Video 1', async () => {
  // Frame 10: "three labelled media slots whose labels are exactly the English
  // strings Picture 1, Video 1, Audio 1". `Video 1` is a real slot on the route —
  // `.agents/skills/modal-minimax-h3-video/SKILL.md` accepts up to 3 ordered
  // reference videos — so its absence was a gap, not an intentional simplification.
  //
  // Asserted against the rendered tree rather than the source: every slot label is
  // followed by a full-width colon in `production.js`, so a source-string match on
  // the bare label silently proves nothing.
  const mini = createMiniReact()
  const { ShotCard } = loadScope([
    'constants.js', 'runtime.js', 'styles.js', 'ui.js', 'views/production.js',
  ], 'ShotCard', mini)

  const tree = await mini.render(mini.react.createElement(ShotCard, {
    job: { shot_id: 'shot-01', status: 'prepared' },
    selected: false,
    onSelect: () => {},
    onPrepare: () => {},
    busy: false,
  }))
  const text = mini.text(tree)
  for (const slot of ['Picture 1', 'Video 1', 'Audio 1']) {
    assert.ok(text.includes(slot), 'the shot card must label the ' + slot + ' slot')
  }
})

// ---------------------------------------------------------------------------
// Frame 04 — the library's 最近编辑 panel.
// ---------------------------------------------------------------------------

test('frame 04 renders 最近编辑 as a four-row table of real files', async () => {
  const mini = createMiniReact()
  const { RecentEditsPanel } = loadScope([
    'constants.js', 'runtime.js', 'styles.js', 'ui.js', 'views/library.js',
  ], 'RecentEditsPanel', mini)

  const project = {
    project_id: 'p',
    recent_edits: [
      { path: '01_novel/chapters/chapter_007.md', name: 'chapter_007', stage: '01_novel', mtime_ms: 1 },
      { path: 'canon/book.yaml', name: 'book', stage: 'canon', mtime_ms: 2 },
    ],
  }
  const tree = await mini.render(mini.react.createElement(RecentEditsPanel, { project }))
  const rows = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-recent-row']))
  assert.equal(rows.length, 2, 'one row per Host-reported file')
  const text = mini.text(tree)
  assert.match(text, /最近编辑/)
  assert.match(text, /chapter_007/, 'the file name is shown')
  // Frame 01 draws the file NAME and its stage chip, not the raw project-relative
  // path: the path is a machine address the writer neither types nor navigates.
  assert.match(text, /book/, 'a canon file is named by its title')
  assert.doesNotMatch(text, /canon\/book\.yaml/, 'the raw project-relative path is not printed')

  // An empty scan must render nothing: an empty panel would assert "you have
  // edited nothing", which this view cannot know.
  const empty = await mini.render(mini.react.createElement(RecentEditsPanel, { project: { project_id: 'p' } }))
  assert.equal(empty, null, 'no rows means no panel')
})

test('frame 04 labels a canon row as 设定, not as prose', async () => {
  // Caught in the live GUI: every `canon/*.yaml` row in 最近编辑 carried the
  // prose stage chip, because `stageLabel` fell through to its default for a
  // stage it had never been taught. A settings file is not prose.
  //
  // Frame 02 words the panel's chips with the stage's own name (小说 / 剧本 /
  // 镜头板), so a chapter row now reads 小说 rather than the reading-context
  // 小说正文 that `stageLabel` returns for the breadcrumb.
  const mini = createMiniReact()
  const { RecentEditsPanel } = loadScope([
    'constants.js', 'runtime.js', 'styles.js', 'ui.js', 'views/library.js',
  ], 'RecentEditsPanel', mini)

  const tree = await mini.render(mini.react.createElement(RecentEditsPanel, {
    project: {
      project_id: 'p',
      recent_edits: [
        { path: 'canon/relations.yaml', name: 'relations', stage: 'canon', mtime_ms: 1 },
        { path: '01_novel/chapters/chapter_001.md', name: 'chapter_001', stage: '01_novel', mtime_ms: 2 },
      ],
    },
  }))
  const text = mini.text(tree)
  assert.match(text, /设定/, 'a canon row is labelled 设定')
  assert.match(text, /小说/, 'a chapter row is labelled 小说')
})

test('frame 04 stamps a modification time in words for the recent past and as a date once it ages', () => {
  const { recentEditStamp } = loadScope([
    'constants.js', 'runtime.js', 'styles.js', 'ui.js', 'views/library.js',
  ], 'recentEditStamp')

  const now = new Date('2026-09-14T12:00:00Z')
  const minutesAgo = (n) => now.getTime() - n * 60000
  assert.equal(recentEditStamp(minutesAgo(0), now), '刚刚')
  assert.equal(recentEditStamp(minutesAgo(5), now), '5 分钟前')
  assert.equal(recentEditStamp(minutesAgo(3 * 60), now), '3 小时前')
  assert.equal(recentEditStamp(minutesAgo(2 * 24 * 60), now), '2 天前')
  // Beyond a month the relative wording stops informing, so a date takes over.
  assert.match(recentEditStamp(minutesAgo(60 * 24 * 90), now), /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(recentEditStamp(undefined, now), '', 'an unusable stamp renders nothing rather than NaN')
})

// ---------------------------------------------------------------------------
// Frame 01 — the chapter card's global reading order.
// ---------------------------------------------------------------------------

test('frame 14 names every edge encoding the graph actually draws', async () => {
  // Frame 14 encodes three things per edge: the dash pattern (family), the colour
  // (sentiment) and the width (strength). The legend named only the family, so a
  // reader could not decode the other two from the picture.
  const mini = createMiniReact()
  const { RelationsGraphView, relationStrokeWidth, SENTIMENT_COLORS, SENTIMENT_LEGEND } = loadScope([
    // canvas/model.js is fragment 11 and story/relations-graph.js is fragment 21 in the
    // real bundle, so the two fragments share one scope. The loader mirrors that
    // order rather than relying on a defensive fallback.
    'constants.js', 'runtime.js', 'styles.js', 'ui.js', 'canvas/model.js', 'story/relations-graph.js',
  ], 'RelationsGraphView, relationStrokeWidth, SENTIMENT_COLORS, SENTIMENT_LEGEND', mini)

  // Every legend row must correspond to a real contract value with a real colour,
  // so the legend cannot describe a palette the edges no longer use.
  assert.equal(SENTIMENT_LEGEND.length, 5, 'the five contract sentiment values are all named')
  for (const entry of SENTIMENT_LEGEND) {
    assert.ok(SENTIMENT_COLORS[entry.value], entry.value + ' must have a mapped colour')
  }

  // The strength swatch and the edge must share one width function.
  assert.equal(relationStrokeWidth(1), 1.5)
  assert.equal(relationStrokeWidth(5), 6)

  const tree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: [
      { id: 'r1', from: 'char_demo_lead', to: 'char_lin', type: 'alliance', sentiment: 'positive', strength: 5 },
      { id: 'r2', from: 'char_demo_lead', to: 'faction_tian', type: 'member_of', sentiment: 'neutral', strength: 1 },
    ],
    allEntities: [
      { id: 'char_demo_lead', name: '沈砚', type: 'character' },
      { id: 'char_lin', name: '林小满', type: 'character' },
      { id: 'faction_tian', name: '天机阁', type: 'faction' },
    ],
  }))

  assert.equal(mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-sentiment-legend'])).length, 1,
    'the sentiment legend must render')
  assert.equal(mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-strength-legend'])).length, 1,
    'the strength legend must render')

  // Every contract sentiment value gets its own swatch, not just the ones in use.
  const swatches = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-sentiment-swatch']))
  assert.equal(swatches.length, 5, 'one swatch per sentiment value')
  assert.deepEqual(
    swatches.map((n) => n.props['data-dn-sentiment-swatch']).sort(),
    ['conflict', 'mixed', 'neutral', 'positive', 'unstable'],
    'the swatches cover the closed sentiment set',
  )

  // The legend must also NAME each tone. Asserting the swatch attribute alone
  // proved nothing about readability — a mutation that uppercased every label
  // still passed, which is exactly the class of empty assertion this check exists
  // to catch.
  const sentimentText = mini.text(
    mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-sentiment-legend']))[0]
  )
  for (const label of ['正面', '中性', '冲突', '混合', '不稳定']) {
    assert.ok(sentimentText.includes(label), 'the sentiment legend must name ' + label)
  }
  assert.match(sentimentText, /情感/, 'the legend states which encoding it explains')

  const strengthText = mini.text(
    mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-strength-legend']))[0]
  )
  assert.match(strengthText, /强度/, 'the strength legend states which encoding it explains')
  assert.match(strengthText, /3 级/, 'the tiers are labelled by their strength value')

  const strengthSwatches = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-strength-swatch']))
  assert.equal(strengthSwatches.length, 3, 'the strength legend shows three tiers')
})

test('frame 14 mockup: the panel header and its three controls render', async () => {
  const mini = createMiniReact()
  const { RelationsGraphView } = loadScope([
    'constants.js', 'runtime.js', 'styles.js', 'ui.js', 'canvas/model.js', 'story/relations-graph.js',
  ], 'RelationsGraphView', mini)

  const tree = await mini.render(mini.react.createElement(RelationsGraphView, {
    relations: [
      { id: 'r1', from: 'char_su_mo', to: 'faction_tianqiong', type: 'leads', direction: 'source_to_target', sentiment: 'positive', strength: 5 },
      { id: 'r2', from: 'char_su_mo', to: 'loc_kunlun', type: 'base_at', direction: 'source_to_target', sentiment: 'neutral', strength: 4 },
    ],
    allEntities: [
      { id: 'char_su_mo', name: '苏墨', type: 'character' },
      { id: 'faction_tianqiong', name: '天穹教', type: 'faction' },
      { id: 'loc_kunlun', name: '昆仑山', type: 'location' },
    ],
  }))

  // The mockup heads the page with its title, not just a legend.
  const head = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-head']))
  assert.equal(head.length, 1, 'the graph owns a frame-14 header')
  assert.match(mini.text(head[0]), /人物关系网络/, 'the header names the page')

  // Every control, each labelled with the mockup's own wording.
  const controls = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-control']))
  assert.deepEqual(
    controls.map((c) => c.props['data-dn-graph-control']).sort(),
    ['export', 'fit', 'zoom-in', 'zoom-out'],
    '适应全图 / 导出 are all present',
  )

  // Plan D3 removes the four-lens row: it shared a name with 全息关系透视 but meant
  // something else, so the picture offers no lens buttons.
  const lensRow = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-lens-row']))
  assert.equal(lensRow.length, 0, 'the removed lens row does not render')
  const toggles = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-graph-lens']))
  assert.equal(toggles.length, 0, 'no lens buttons are offered')
})

// ---------------------------------------------------------------------------
// Frame 20 — Three-column screenplay workbench (Column 1 navigation tree)
// ---------------------------------------------------------------------------

const SCREENPLAY_FILES = [
  'constants.js',
  'runtime.js',
  'markdown.js',
  'styles.js',
  'ui.js',
  'views/screenplay-scene.js',
  'views/screenplay.js',
]

test('frame 20 renders Column 1 分集与场景 navigation with header, subtitle, footer, and collapsible groups', async () => {
  const mini = createMiniReact()
  const { ScreenplayView } = loadScope(SCREENPLAY_FILES, 'ScreenplayView', mini)

  const mockProject = {
    project_id: 'test_p1',
    title: '永夜行者',
    path: 'works/test_project',
    episode_count: 3,
    scenes: [
      { id: 'scene_001', episode_id: 'ep01', ordinal: 1, title: '钟楼暮色', path: 'works/test_project/02_screenplay/episodes/ep01/scenes/scene_001.md' },
      { id: 'scene_002', episode_id: 'ep01', ordinal: 2, title: '迷雾追踪', path: 'works/test_project/02_screenplay/episodes/ep01/scenes/scene_002.md' },
      { id: 'scene_003', episode_id: 'ep02', ordinal: 1, title: '暴雨将至', path: 'works/test_project/02_screenplay/episodes/ep02/scenes/scene_003.md' },
      { id: 'scene_004', episode_id: 'ep02', ordinal: 2, title: '雨夜的对话', path: 'works/test_project/02_screenplay/episodes/ep02/scenes/scene_004.md' },
      { id: 'scene_005', episode_id: 'ep03', ordinal: 1, title: '无人之境', path: 'works/test_project/02_screenplay/episodes/ep03/scenes/scene_005.md' },
    ],
  }

  const element = mini.react.createElement(ScreenplayView, {
    project: mockProject,
  })
  const tree = await mini.render(element)

  // 1. Column 1 existence and Information Architecture (R1)
  const col1 = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-screenplay-column'] === '1'))
  assert.equal(col1.length, 1, 'Column 1 (分集与场景) must exist')

  // Header and title
  const col1Text = mini.text(col1[0])
  assert.match(col1Text, /分集与场景/, 'Column 1 header title must read 分集与场景')
  assert.match(col1Text, /永夜行者 · 已有分集：3 · 非 1:1 章节重构/, 'Column 1 header subtitle must match frame')

  // Add episode button
  const addBtn = mini.collect(col1[0], (n) => Boolean(n.props && (n.props['aria-label'] === '添加分集' || n.props.title === '添加分集')))
  assert.equal(addBtn.length, 1, '添加分集 button must exist in Column 1')

  // Footer
  assert.match(col1Text, /分集管理已就绪/, 'Column 1 footer must read 分集管理已就绪')

  // 2. Groups and scene rows
  const groups = mini.collect(col1[0], (n) => Boolean(n.props && n.props['data-dn-episode-group']))
  assert.equal(groups.length, 3, 'there must be 3 episode groups')

  // Ordinal chips (e.g. 1-1, 1-2, 2-1, 2-2, 3-1)
  const chips = mini.collect(col1[0], (n) => Boolean(n.props && n.props['data-dn-scene-chip']))
  assert.equal(chips.length, 5, 'all 5 scenes must render ordinal chips')
  assert.deepEqual(
    chips.map((c) => c.props['data-dn-scene-chip']),
    ['1-1', '1-2', '2-1', '2-2', '3-1'],
    'ordinal chips must follow episode-scene format (e.g. 1-1, 2-2)',
  )

  // 3. Active scene indicator
  const activeSceneRow = mini.collect(col1[0], (n) => Boolean(
    n.props && typeof n.props.className === 'string' && n.props.className.includes('is-active')
  ))
  assert.ok(activeSceneRow.length >= 1, 'initial active scene row must carry is-active')
  assert.match(mini.text(activeSceneRow[0]), /进行中/, 'active scene row must display 进行中 status')

  // 4. Interaction (R2): selecting a different scene switches Column 2
  const scene2_2 = mini.collect(col1[0], (n) => Boolean(n.props && n.props['data-dn-scene-chip'] === '2-2'))[0]
  assert.ok(scene2_2, 'scene 2-2 must exist')
  scene2_2.props.onClick()
  const updated = await mini.render(element)

  const updatedActive = mini.collect(updated, (n) => Boolean(
    n.props && typeof n.props.className === 'string' && n.props.className.includes('is-active') && n.props['data-dn-scene-chip'] === '2-2'
  ))
  assert.equal(updatedActive.length, 1, 'selecting scene 2-2 activates it in Column 1')

  // 5. Interaction (R2): collapsible episode toggle
  const ep1Header = mini.collect(col1[0], (n) => Boolean(
    n.props && typeof n.props.className === 'string' && n.props.className.includes('dn-screenplay-group-head')
  ))[0]
  assert.ok(ep1Header, 'group header must be clickable')
  ep1Header.props.onClick()
  const collapsedTree = await mini.render(element)
  const col1AfterCollapse = mini.collect(collapsedTree, (n) => Boolean(n.props && n.props['data-dn-screenplay-column'] === '1'))[0]
  const ep1Group = mini.collect(col1AfterCollapse, (n) => Boolean(n.props && n.props['data-dn-episode-group'] === 'ep01'))[0]
  const ep1Scenes = mini.collect(ep1Group, (n) => Boolean(n.props && typeof n.props.className === 'string' && n.props.className.includes('dn-screenplay-scenes')))
  assert.equal(ep1Scenes.length, 0, 'toggling group header collapses its scenes list')
})


test('㉙ the category table carries no English name', async () => {
  // `CANON_CATEGORIES` used to carry an `en` field ('Characters', 'Items & Arts', …).
  // Nothing ever read it: the tab draws `label`, and the pane's accessible name is
  // built from `label` plus a tally. A display string with no reader is the same class
  // of leak as a printed id — it is a word the UI is not written in, kept on the
  // chance some surface might want it. Removed rather than left unused.
  const source = readFileSync(resolve(CLIENT_DIR, 'constants.js'), 'utf8')
  const table = source.slice(source.indexOf('const CANON_CATEGORIES = ['))
  const end = table.indexOf('\n]')
  const block = table.slice(0, end)
  assert.ok(block.includes("'角色谱系'"), 'the table still carries the Chinese labels')
  assert.ok(!/\ben:/.test(block), 'no category carries an English name')
  for (const name of ['Characters', 'Factions & Locations', 'Items & Arts', 'World & Rules', 'Foreshadowing']) {
    assert.ok(!block.includes(name), `the table no longer holds ${name}`)
  }
})
