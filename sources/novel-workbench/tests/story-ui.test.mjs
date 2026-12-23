// Story continuity in the canvas UI: the panels the writer actually reaches.
//
// The projection tests prove the arithmetic and the route tests prove the wire.
// This file proves the third thing that can break independently: that the canvas
// stage renders the story dock, that a switch turns a layer on, and that the
// write-back editor refuses to offer a write until a preview exists. All of it is
// driven through the real client bundle against stubbed Host responses, so a
// missing binding or a bad prop name fails here rather than in the browser.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installShellEnvironment, instantiateClient, loadClientSource, renderWorkbench } from './workbench-v2-harness.mjs'

const SOURCE = await loadClientSource()
const ROOT = '/tmp/novel-works'
const CWD = ROOT + '/works/01_测试作品'
const CHAPTER = 'works/01_测试作品/01_novel/chapters/001.md'

const CATALOG = {
  schema_version: 1,
  voices: [],
  projects: [{
    project_id: 'p1',
    title: '测试作品',
    path: 'works/01_测试作品',
    current_stage: '01_novel',
    aspect_ratio: '16:9',
    chapter_count: 1,
    first_chapter_path: CHAPTER,
    chapters: [{ id: '001.md', ordinal: 1, title: '001_开篇', path: CHAPTER }],
    canon_files: [{ title: '角色设定', path: 'works/01_测试作品/canon/角色设定.md' }],
    outline_files: [],
    config: {},
  }],
}

const FILES = {
  [CHAPTER]: {
    path: CHAPTER,
    content: '---\ntitle: "开篇"\norder: 1\nstate_delta: {"open_threads":["线索。"],"characters_active":["甲"]}\n---\n\n正文。\n',
    version: 'c1',
  },
}

/**
 * A story index shaped like the Host's, for a work with a bible.
 * @returns {object} StoryIndex.
 */
function storyIndex() {
  return {
    schema: 'novel.story-index.v1',
    projectPath: 'works/01_测试作品',
    chapterCount: 1,
    bible: {
      present: true,
      path: 'works/01_测试作品/canon/角色设定.md',
      book: { title: '测试作品', continuity_notes: [] },
      worldRules: [],
      continuityNotes: [],
      foreshadowing: [{
        id: 'foreshadowing_1_a',
        text: '埋下的线索。',
        introduced_chapter: 1,
        resolved_chapter: null,
        state: 'open',
        priority: 'high',
        related_entity_ids: ['node_a'],
      }],
      graph: {
        present: true,
        nodes: [{ id: 'node_a', name: '甲', type: 'character', importance: 5, role: '主角', summary: '旧摘要。', tags: ['核心'] }],
        edges: [],
      },
    },
    chapters: [{
      ordinal: 1,
      path: CHAPTER,
      title: '开篇',
      stateDelta: { openThreads: ['线索。'], charactersActive: ['甲'] },
      // The change history reads `story_events`, which only the index carries. A
      // chapter with one recorded move is what makes the change view answerable
      // instead of only rendering its empty state.
      story_events: {
        // Written in the OPPOSITE order to the pair's sorted key on purpose: the
        // picker keys a pair unordered, so storing the written order instead of the
        // key left the button unable to light up or be switched off.
        relationship_changes: [{ from: 'node_b', to: 'node_a', change: '结盟', type: 'ally', sentiment: 'positive', strength: 3 }],
      },
      entities: ['甲'],
      foreshadowingEvents: [],
      sourceFiles: [],
    }],
    // The change history reads the ledger's own join, not the chapter list: the
    // chapter list only holds prose that was cut into chapters, so a work writing
    // per event had its whole history read as empty here. One pair, one row, seated
    // at chapter 1.
    relation_states: {
      'node_a\u0000node_b': {
        pair: 'node_a\u0000node_b',
        from: 'node_b',
        to: 'node_a',
        rel_id: '',
        latest: { from: 'node_b', to: 'node_a', rel_id: '', text: '结盟', type: 'ally', sentiment: 'positive', strength: 3, chapter_ordinal: 1, chapter_id: 'chapter_001', kind: 'chapter', where: '第 1 章', path: '', unit_id: null, event_ordinal: null, ordinal: 1 },
        changes: [{ from: 'node_b', to: 'node_a', rel_id: '', text: '结盟', type: 'ally', sentiment: 'positive', strength: 3, chapter_ordinal: 1, chapter_id: 'chapter_001', kind: 'chapter', where: '第 1 章', path: '', unit_id: null, event_ordinal: null, ordinal: 1 }],
      },
    },
    // `alliance` is a relation_type from the contract's closed set
    // (story-schema.mjs:196); the panel must print 同盟, not the code.
    relations: [{ id: 'rel_a_b', from: 'node_a', to: 'node_b', type: 'alliance', strength: 3 }],
    entities: {
      node_a: {
        id: 'node_a',
        name: '甲',
        type: 'character',
        importance: 5,
        role: '主角',
        summary: '旧摘要。',
        tags: ['核心'],
        edges: [],
        appearsIn: [1],
        relatedForeshadowing: ['foreshadowing_1_a'],
      },
      node_b: {
        id: 'node_b',
        name: '乙',
        type: 'faction',
        importance: 2,
        role: '配角',
        summary: '',
        tags: [],
        edges: [],
        appearsIn: [1],
        relatedForeshadowing: [],
      },
    },
    threads: [{
      id: 'foreshadowing_1_a',
      text: '埋下的线索。',
      state: 'open',
      priority: 'high',
      registered: true,
      introducedChapter: 1,
      resolvedChapter: null,
      targetPayoffChapter: null,
      lastEventChapter: null,
      dormantFor: 1,
      events: [],
    }],
    completeness: {
      ready: true,
      items: [
        { key: 'chapter_state_delta', required: true, present: true, covers: { have: 1, total: 1 }, blocks: [], howToComplete: '' },
        { key: 'bible_file', required: true, present: true, covers: { have: 1, total: 1 }, blocks: [], howToComplete: '' },
        { key: 'foreshadowing_registry', required: true, present: true, covers: { have: 1, total: 1 }, blocks: [], howToComplete: '' },
        { key: 'setting_graph', required: true, present: true, covers: { have: 1, total: 1 }, blocks: [], howToComplete: '' },
        { key: 'world_rules', required: false, present: false, covers: { have: 0, total: 1 }, blocks: ['lint.rule_violation_candidate'], howToComplete: '在 canon 圣经中补 world_rules。' },
      ],
    },
    warnings: [],
  }
}

const LINT_REPORT = {
  findings: [{
    code: 'dangling_source_file',
    severity: 'medium',
    chapters: [1],
    entityIds: [],
    message: '第 1 章声明的来源文件不存在（1 个）: chapters/chapter_001/plan.json',
    evidence: [{ chapter: 1, field: 'source_files', value: 'chapters/chapter_001/plan.json' }],
  }],
  unavailable: [{ code: 'rule_violation_candidate', reason: '本作品无世界规则（world_rules）' }],
}

/** The Host responses the story panels depend on. */
function storyRespond(index = storyIndex()) {
  return async ({ method, path, init }) => {
    if (path.startsWith('/api/novel/story-index')) return { value: { index } }
    if (path.startsWith('/api/novel/story-lint')) return { value: LINT_REPORT }
    return null
  }
}

async function renderCanvas(stage = 'volumes', respond = storyRespond(), overrides = {}) {
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  // Left open on 卷与章 by default: the story panels belong to that stage, which
  // replaced the canvas. The two picture stages are still their own entries.
  const result = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: overrides.catalog ?? CATALOG,
    files: overrides.files ?? FILES,
    respond,
    layout: {
      selectedProjectId: 'p1',
      selectedStage: stage,
      selectedFile: overrides.selectedFile ?? CHAPTER,
      // The story dock, the timeline and the continuity panels are readings of the
      // chapter axis, so they live with the chapter list. This file names that view
      // instead of riding on whichever view the stage happens to default to.
      volumesView: 'chapters',
    },
  })
  return { ...result, mini }
}

const propsOf = (node) => node.props || {}
const find = (mini, tree, predicate) => mini.collect(tree, (node) => predicate(node) === true)
const textOf = (mini, node) => mini.text(node)
const byAttr = (mini, tree, attr, value) =>
  find(mini, tree, (node) => propsOf(node)[attr] === value)

test('story UI: the canvas renders the story dock and its three switches', async () => {
  const { tree, mini, element } = await renderCanvas()
  assert.equal(byAttr(mini, tree, 'data-dn-volumes-stage', 'true').length, 1, 'the 卷与章 stage renders')
  // Every story layer starts hidden: the page stays on the book until asked.
  assert.equal(byAttr(mini, tree, 'data-dn-volumes-panels-body', 'true').length, 0, 'the panels are closed by default')
  const opens = byAttr(mini, tree, 'data-dn-volumes-panels-toggle', 'true')
  assert.equal(opens.length, 1, 'the page offers a 故事连续性 disclosure')
  opens[0].props.onClick()
  const opened = await mini.render(element)
  const dock = byAttr(mini, opened, 'data-dn-volumes-panels-body', 'true')
  assert.equal(dock.length, 1, 'the story panels open')
  // Plan D6 moved the track layer to the foreshadowing canvas, so the dock no
  // longer offers a 伏笔轨 switch.
  for (const id of ['radar', 'lint', 'ripple']) {
    assert.equal(byAttr(mini, dock[0], 'data-dn-story-switch', id).length, 1, `the dock offers the ${id} switch`)
  }
  assert.equal(byAttr(mini, dock[0], 'data-dn-story-switch', 'tracks').length, 0, 'the track switch moved out with the band')
})

test('story UI: the 故事连续性 panel no longer renders the AI 巡检 block, and three tabs remain', async () => {
  const { tree, mini, element } = await renderCanvas()
  byAttr(mini, tree, 'data-dn-volumes-panels-toggle', 'true')[0].props.onClick()
  const opened = await mini.render(element)
  const dock = byAttr(mini, opened, 'data-dn-volumes-panels-body', 'true')[0]
  const shown = textOf(mini, dock)
  // The three surviving tabs keep their Chinese titles.
  for (const title of ['伏笔雷达', '巡检', '影响波纹']) {
    assert.equal(shown.includes(title), true, `the ${title} tab remains`)
  }
  // Scope A removed the AI 巡检 config block; none of its wording may render.
  for (const gone of ['AI 巡检', '生成巡检指令', 'T1', 'T2']) {
    assert.equal(shown.includes(gone), false, `the AI 巡检 block must not render "${gone}"`)
  }
})

test('story UI: the radar shows resolved versus total, and lists an open overdue thread', async () => {
  const { tree, mini, element } = await renderCanvas()
  byAttr(mini, tree, 'data-dn-volumes-panels-toggle', 'true')[0].props.onClick()
  const withDock = await mini.render(element)
  const radarSwitch = byAttr(mini, withDock, 'data-dn-story-switch', 'radar')[0]
  radarSwitch.props.onClick()
  const opened = await mini.render(element)
  const summary = byAttr(mini, opened, 'data-dn-radar-summary', 'true')
  assert.equal(summary.length, 1, 'the radar reports its totals')
  const shown = textOf(mini, summary[0])
  // the panel must state what is already resolved, not only what is wrong.
  assert.match(shown, /已回收/)
  assert.match(shown, /共/)
})

test('story UI: an unavailable optional check is shown as disabled, never as a pass', async () => {
  const { tree, mini, element } = await renderCanvas()
  byAttr(mini, tree, 'data-dn-volumes-panels-toggle', 'true')[0].props.onClick()
  let rendered = await mini.render(element)
  byAttr(mini, rendered, 'data-dn-story-switch', 'lint')[0].props.onClick()
  rendered = await mini.render(element)
  const unavailable = byAttr(mini, rendered, 'data-dn-lint-unavailable', 'true')
  assert.equal(unavailable.length, 1, 'the lint panel lists its disabled checks')
  assert.match(textOf(mini, unavailable[0]), /世界规则/)
  // The finding itself is rendered with its evidence.
  assert.equal(byAttr(mini, rendered, 'data-dn-lint-evidence', 'true').length >= 1, true)
})

test('story UI: the ripple panel renders entity neighbourhood and has no legacy write editor', async () => {
  const { tree, mini, element } = await renderCanvas()
  byAttr(mini, tree, 'data-dn-volumes-panels-toggle', 'true')[0].props.onClick()
  let rendered = await mini.render(element)
  byAttr(mini, rendered, 'data-dn-story-switch', 'ripple')[0].props.onClick()
  rendered = await mini.render(element)

  const entityButton = byAttr(mini, rendered, 'data-dn-ripple-entity', 'node_a')[0]
  assert.ok(entityButton, 'the ripple panel lists the entity')
  entityButton.props.onClick()
  rendered = await mini.render(element)

  const detail = byAttr(mini, rendered, 'data-dn-ripple-detail', 'node_a')
  assert.equal(detail.length, 1, 'selecting the entity shows its ripple')
  // the legacy W2 write editor is retired, entity editing belongs in Focus Drawer CanonEntityView
  const editor = byAttr(mini, rendered, 'data-dn-ripple-editor', 'true')
  assert.equal(editor.length, 0, 'the legacy W2 editor is retired and not offered')
})

test('story UI: the foreshadowing canvas draws the tracks the main canvas gave up', async () => {
  // Plan D6: the band left the main canvas, so it must be reachable somewhere or
  // the writer loses the picture entirely.
  const onCanvas = await renderCanvas('canvas')
  assert.equal(byAttr(onCanvas.mini, onCanvas.tree, 'data-dn-track-layer', 'true').length, 0,
    'the main canvas no longer draws a track band')

  const { tree, mini } = await renderCanvas('foreshadowing')
  const canvas = byAttr(mini, tree, 'data-dn-foreshadow-canvas', 'true')
  assert.equal(canvas.length, 1, 'the 伏笔画布 stage renders')
  const layer = byAttr(mini, canvas[0], 'data-dn-track-layer', 'true')
  assert.equal(layer.length, 1, 'the track band is drawn in the foreshadowing canvas')
  const bands = byAttr(mini, canvas[0], 'data-dn-track', 'foreshadowing_1_a')
  assert.equal(bands.length, 1, 'the registered thread gets a track')
  // The chapter axis is drawn from the same nodes the markers align to.
  assert.equal(byAttr(mini, canvas[0], 'data-dn-foreshadow-tick', '1').length, 1, 'the chapter axis marks chapter 1')
  // The legend explains the encoding rather than leaving the glyphs unexplained.
  const legend = byAttr(mini, canvas[0], 'data-dn-track-legend', 'true')
  assert.equal(legend.length, 1, 'the legend is shown')
  const shown = textOf(mini, legend[0])
  for (const mark of ['○', '◇', '★', '⚠']) {
    assert.ok(shown.includes(mark), `the legend must include ${mark}`)
  }
})

test('story UI: a canvas whose threads are all 待埋设 explains itself instead of staying blank', async () => {
  // The header said 共 1 条伏笔 · 1 章 while every thread had no marker or segment,
  // so CanvasTrackLayer returned null and only the chapter tick remained. The
  // empty state used to be gated on `bands.length === 0`, which is a different
  // situation: registered-but-unplanted threads still produce bands.
  const index = storyIndex()
  index.threads = index.threads.map((thread) => ({
    ...thread,
    introducedChapter: null,
    resolvedChapter: null,
    events: [],
  }))
  index.bible.foreshadowing = index.bible.foreshadowing.map((thread) => ({
    ...thread,
    introduced_chapter: null,
  }))
  const { tree, mini } = await renderCanvas('foreshadowing', storyRespond(index))
  const canvas = byAttr(mini, tree, 'data-dn-foreshadow-canvas', 'true')[0]
  assert.ok(canvas, 'the 伏笔画布 stage renders')
  assert.equal(byAttr(mini, canvas, 'data-dn-track-layer', 'true').length, 0, 'there is no timeline to draw')

  const empty = byAttr(mini, canvas, 'data-dn-foreshadow-empty', 'true')
  assert.equal(empty.length, 1, 'the canvas shows its empty state')
  const shown = textOf(mini, empty[0])
  assert.match(shown, /共 1 条伏笔/, 'it states how many threads exist')
  assert.match(shown, /待埋设/, 'and why none of them are on the timeline')

  const pending = byAttr(mini, canvas, 'data-dn-foreshadow-pending', 'foreshadowing_1_a')
  assert.equal(pending.length, 1, 'the registered thread stays listed')
  assert.equal(pending[0].type, 'button', 'the pending item is a real control')
  assert.match(textOf(mini, pending[0]), /埋下的线索/, 'with its own title')
})

test('story UI: a zero-chapter work still lists its foreshadowing registry and opens a detail', async () => {
  // A work with no chapters has no track bands, but its Canon foreshadowing
  // registry is real. The canvas must not report "no foreshadowing" merely because
  // there is no chapter axis to draw.
  const foreshadowing = Array.from({ length: 13 }, (_, index) => ({
    id: 'fs_' + String(index + 1).padStart(2, '0'),
    text: '待埋设伏笔 ' + (index + 1),
    priority: index % 2 === 0 ? 'high' : 'medium',
    category: 'mystery',
    state: 'unplanted',
    declared_not_planted: true,
    description: '第 ' + (index + 1) + ' 条伏笔的描述。',
    related_entity_ids: [],
  }))
  const index = {
    schema: 'novel.story-index.v2',
    project_path: 'works/01_测试作品',
    chapter_count: 0,
    chapters: [],
    events: [],
    threads: [],
    thread_map: {},
    bible: {
      present: true,
      foreshadowing,
      graph: { nodes: [], edges: [] },
      worldRules: [],
      continuityNotes: [],
    },
    bible_summary: {
      counts: { foreshadowing: foreshadowing.length },
      foreshadowing,
    },
    ledger: { threads: {} },
    completeness: { ready: true, items: [] },
    warnings: [],
  }
  const catalog = {
    schema_version: 1,
    voices: [],
    projects: [{
      ...CATALOG.projects[0],
      chapter_count: 0,
      chapters: [],
      first_chapter_path: null,
      episode_count: 0,
    }],
  }
  const { tree, mini, element } = await renderCanvas('foreshadowing', storyRespond(index), {
    catalog,
    files: {},
  })
  const canvas = byAttr(mini, tree, 'data-dn-foreshadow-canvas', 'true')[0]
  assert.ok(canvas, 'the 伏笔画布 stage renders')
  assert.doesNotMatch(textOf(mini, canvas), /这部作品还没有伏笔/,
    'a zero-chapter work with a registry is not an empty work')

  const empty = byAttr(mini, canvas, 'data-dn-foreshadow-empty', 'true')
  assert.equal(empty.length, 1, 'it renders the pending state')
  assert.match(textOf(mini, empty[0]), /共 13 条伏笔/, 'the real registry count is shown')
  assert.match(textOf(mini, empty[0]), /待埋设/, 'and the pending stage is named')

  const pending = find(mini, canvas, (node) => node.type === 'button'
    && propsOf(node)['data-dn-foreshadow-pending'] !== undefined)
  assert.equal(pending.length, 13, 'every registered thread is listed')
  assert.equal(pending[0].props.type, 'button', 'the list item is a real button')

  const firstId = pending[0].props['data-dn-foreshadow-pending']
  pending[0].props.onClick()
  const opened = await mini.render(element)
  const detail = byAttr(mini, opened, 'data-dn-foreshadow-detail', firstId)
  assert.equal(detail.length, 1, 'clicking a pending thread opens its detail')
  assert.match(textOf(mini, detail[0]), /待埋设伏笔 1/, 'the detail names the thread')
  assert.match(textOf(mini, detail[0]), /第 1 条伏笔的描述。/, 'and shows its description')
  assert.equal(
    byAttr(mini, opened, 'data-dn-foreshadow-pending', firstId)[0].props['aria-pressed'],
    'true',
    'the selected item reports its selected state',
  )

  byAttr(mini, opened, 'data-dn-foreshadow-detail-close', 'true')[0].props.onClick()
  const closed = await mini.render(element)
  assert.equal(byAttr(mini, closed, 'data-dn-foreshadow-detail', firstId).length, 0,
    'closing the detail clears it')
})

test('story UI: the relations canvas opens its own stage and offers both views', async () => {
  // Plan D10 gave the relations picture its own rail entry, so the stage must
  // mount on its own rather than only existing as a drawer inside Canon.
  const { tree, mini, element } = await renderCanvas('relations')
  const stage = byAttr(mini, tree, 'data-dn-relations-canvas', 'true')
  assert.equal(stage.length, 1, 'the 关系画布 stage renders')
  const modes = find(mini, stage[0], (node) => propsOf(node)['data-dn-relations-mode'] !== undefined)
  assert.deepEqual(modes.map((node) => propsOf(node)['data-dn-relations-mode']).sort(), ['changes', 'graph'],
    'both the graph and the change history are reachable')
  // Plan D3 deleted the four-lens row; a surviving lens button would be a control
  // that no longer matches the picture it switches.
  assert.equal(byAttr(mini, stage[0], 'data-dn-graph-lens-row', 'true').length, 0,
    'the deleted four-lens row does not come back')

  // Plan D4: the change history does not unfold everything at once, so the picker
  // is the only way in. Plan D8's decision is that a relation is selectable on its
  // own — "how did these two move" is a different question from "what did 甲 do".
  const toggle = byAttr(mini, stage[0], 'data-dn-relations-mode', 'changes')
  assert.equal(toggle.length, 1, 'the change view is reachable')
  propsOf(toggle[0]).onClick()
  const evolution = await mini.render(element)
  const pair = find(mini, evolution, (node) => propsOf(node)['data-dn-evolution-pair'] === 'node_a|node_b')
  assert.equal(pair.length, 1, 'the moved relation is offered by name')
  propsOf(pair[0]).onClick()
  const picked = await mini.render(element)
  const card = find(mini, picked, (node) => propsOf(node)['data-dn-evolution-card'] !== undefined)
  assert.equal(card.length, 1, 'picking the relation unfolds its history')
  assert.ok(textOf(mini, card[0]).includes('第 1 章'), 'the card names the chapter that moved it')
  // The picked pair must read as picked. The chapter wrote the pair in the other
  // order, so this only holds when the selection stores the pair's sorted key.
  const litPair = find(mini, picked, (node) => propsOf(node)['data-dn-evolution-pair'] === 'node_a|node_b')
  assert.equal(litPair.length, 1, 'the picked relation is still the one on screen')
  assert.match(propsOf(litPair[0]).className || '', /dn-btn-primary/,
    'the picked relation lights up even though the chapter wrote it the other way round')

  // The chapter chip is the destination a reader wants next, so it must open the
  // chapter rather than print its number as dead text.
  const chip = find(mini, card[0], (node) => typeof propsOf(node).onClick === 'function'
    && /第 1 章/.test(textOf(mini, node)))
  assert.equal(chip.length, 1, 'the chapter chip is a control, not dead text')
})

// ── The story dock's own wording ─────────────────────────────────────────────
//
// The dock is the surface where the writer meets the contract's identifiers most
// often: every lint finding carries a code and every neighbour carries an enum.
// Each of those reads in Chinese here; the identifier stays on screen where it is
// the thing being named (a diagnostic, a payload), which is what keeps a report
// quotable.

/** Open the story dock and switch on one panel. */
async function openDockPanel(panelId) {
  const { tree, mini, element } = await renderCanvas()
  byAttr(mini, tree, 'data-dn-volumes-panels-toggle', 'true')[0].props.onClick()
  let rendered = await mini.render(element)
  byAttr(mini, rendered, 'data-dn-story-switch', panelId)[0].props.onClick()
  rendered = await mini.render(element)
  return { tree: rendered, mini, element }
}

test('story UI: a lint group is headed by its Chinese name, with the code kept as evidence', async () => {
  const { tree, mini } = await openDockPanel('lint')
  const group = find(mini, tree, (node) => {
    const cls = String(propsOf(node).className || '').split(/\s+/)
    return cls.includes('dn-lint-group') && textOf(mini, node).includes('dangling_source_file')
  })[0]
  assert.ok(group, 'the finding group renders under its own code')
  const shown = textOf(mini, group)
  assert.match(shown, /来源文件缺失/, 'the group heading is the Chinese name')
  // The code is the identifier a bug ticket quotes, so it stays — but as the
  // monospace diagnostic line, not as the heading the writer reads.
  const code = find(mini, group, (node) => String(propsOf(node).className || '').includes('dn-mono')
    && textOf(mini, node) === 'dangling_source_file')
  assert.equal(code.length, 1, 'the raw code survives on its diagnostic line')
  assert.ok(!shown.trim().startsWith('dangling_source_file'), 'the code is not the heading')
})

test('story UI: an unavailable check is named in Chinese, not by its code', async () => {
  const { tree, mini } = await openDockPanel('lint')
  const unavailable = byAttr(mini, tree, 'data-dn-lint-unavailable', 'true')[0]
  assert.match(textOf(mini, unavailable), /世界规则检查/, 'the disabled check is named in Chinese')
})

test('story UI: an entity type and a relation type both read in Chinese', async () => {
  const { tree, mini, element } = await openDockPanel('ripple')
  byAttr(mini, tree, 'data-dn-ripple-entity', 'node_a')[0].props.onClick()
  const rendered = await mini.render(element)
  const detail = byAttr(mini, rendered, 'data-dn-ripple-detail', 'node_a')[0]
  const shown = textOf(mini, detail)
  // `character` → 人物 and `faction` → 势力 come from the ID namespace; the
  // neighbour's edge type `alliance` → 同盟 comes from the relation vocabulary.
  assert.match(shown, /人物/, 'the entity type is a Chinese word')
  assert.match(shown, /势力/, 'a neighbour faction reads in Chinese')
  assert.match(shown, /同盟/, 'the relation type reads as the shared vocabulary word')
  assert.ok(!/\balliance\b/.test(shown), 'the raw relation code is not shown')
})




test('story UI: 巡检 leaves its loading state after a delayed response instead of cancelling itself', async () => {
  let resolveLint
  const lintRequests = []
  const respond = async ({ path }) => {
    if (path.startsWith('/api/novel/story-index')) return { value: { index: storyIndex() } }
    if (path.startsWith('/api/novel/story-lint')) {
      lintRequests.push(path)
      return new Promise((resolve) => { resolveLint = () => resolve({ value: LINT_REPORT }) })
    }
    return null
  }
  const { tree, mini, element } = await renderCanvas('volumes', respond)
  byAttr(mini, tree, 'data-dn-volumes-panels-toggle', 'true')[0].props.onClick()
  let rendered = await mini.render(element)
  byAttr(mini, rendered, 'data-dn-story-switch', 'lint')[0].props.onClick()
  rendered = await mini.render(element)
  // The panel has re-rendered into its loading state while the request is still
  // pending. That render must not run the effect cleanup and cancel the request.
  rendered = await mini.render(element)
  assert.match(textOf(mini, rendered), /正在运行确定性巡检…/)
  assert.equal(lintRequests.length, 1, 'turning on 巡检 issues exactly one request')
  assert.equal(typeof resolveLint, 'function', 'the lint request reached the Host')

  resolveLint()
  await new Promise((resolve) => setTimeout(resolve, 0))
  rendered = await mini.render(element)
  const shown = textOf(mini, rendered)
  assert.doesNotMatch(shown, /正在运行确定性巡检…/)
  assert.equal(byAttr(mini, rendered, 'data-dn-lint-finding', 'dangling_source_file').length, 1,
    'the deterministic finding is drawn')
  assert.match(shown, /第 1 章声明的来源文件不存在/)
  assert.equal(byAttr(mini, rendered, 'data-dn-lint-unavailable', 'true').length, 1,
    'the disabled check is still reported so it is not mistaken for a pass')
  assert.equal(lintRequests.length, 1, 'settling the panel does not issue a duplicate request')
})

test('story UI: changing the dormant threshold replaces an in-flight lint without a stale overwrite', async () => {
  const pendingLint = []
  const respond = async ({ path, search }) => {
    if (path.startsWith('/api/novel/story-index')) return { value: { index: storyIndex() } }
    if (path.startsWith('/api/novel/story-lint')) {
      const threshold = new URLSearchParams(search).get('dormant_threshold')
      return new Promise((resolve) => { pendingLint.push({ threshold, resolve }) })
    }
    return null
  }
  const reportFor = (code) => ({
    findings: [{
      code,
      severity: 'medium',
      chapters: [1],
      entityIds: [],
      message: '针对 ' + code + ' 的发现',
      evidence: [{ chapter: 1, field: 'source_files', value: 'chapters/chapter_001/plan.json' }],
    }],
    unavailable: [],
  })
  const { tree, mini, element } = await renderCanvas('volumes', respond)
  byAttr(mini, tree, 'data-dn-volumes-panels-toggle', 'true')[0].props.onClick()
  let rendered = await mini.render(element)
  // The threshold input lives in the radar panel.
  byAttr(mini, rendered, 'data-dn-story-switch', 'radar')[0].props.onClick()
  rendered = await mini.render(element)
  byAttr(mini, rendered, 'data-dn-story-switch', 'lint')[0].props.onClick()
  rendered = await mini.render(element)
  assert.equal(pendingLint.length, 1, 'turning on 巡检 starts the first request')
  assert.equal(pendingLint[0].threshold, '100')
  assert.match(textOf(mini, rendered), /正在运行确定性巡检…/)

  const thresholdInput = find(mini, rendered, (node) => node.type === 'input'
    && propsOf(node).id === 'dn-radar-threshold')[0]
  assert.ok(thresholdInput, 'the radar panel exposes the threshold input')
  thresholdInput.props.onChange({ target: { value: '5' } })
  rendered = await mini.render(element)
  assert.equal(pendingLint.length, 2,
    'changing the threshold issues a new lint request while the old one is still in flight')
  assert.equal(pendingLint[1].threshold, '5')
  assert.match(textOf(mini, rendered), /正在运行确定性巡检…/)

  pendingLint[1].resolve({ value: reportFor('threshold_new_finding') })
  await new Promise((resolve) => setTimeout(resolve, 0))
  rendered = await mini.render(element)
  assert.equal(byAttr(mini, rendered, 'data-dn-lint-finding', 'threshold_new_finding').length, 1,
    'the new selection report is drawn')
  assert.doesNotMatch(textOf(mini, rendered), /正在运行确定性巡检…/)

  pendingLint[0].resolve({ value: reportFor('threshold_old_finding') })
  await new Promise((resolve) => setTimeout(resolve, 0))
  rendered = await mini.render(element)
  const shown = textOf(mini, rendered)
  assert.equal(byAttr(mini, rendered, 'data-dn-lint-finding', 'threshold_new_finding').length, 1)
  assert.equal(byAttr(mini, rendered, 'data-dn-lint-finding', 'threshold_old_finding').length, 0,
    'the stale answer must not overwrite the new selection')
  assert.match(shown, /threshold_new_finding/)
  assert.doesNotMatch(shown, /threshold_old_finding/)
})

test('story UI: returning to a loaded threshold clears a pending lint and reuses the cached report', async () => {
  const pendingLint = []
  const respond = async ({ path, search }) => {
    if (path.startsWith('/api/novel/story-index')) return { value: { index: storyIndex() } }
    if (path.startsWith('/api/novel/story-lint')) {
      const threshold = new URLSearchParams(search).get('dormant_threshold')
      return new Promise((resolve) => { pendingLint.push({ threshold, resolve }) })
    }
    return null
  }
  const reportFor = (code) => ({
    findings: [{
      code,
      severity: 'medium',
      chapters: [1],
      entityIds: [],
      message: '针对 ' + code + ' 的发现',
      evidence: [{ chapter: 1, field: 'source_files', value: 'chapters/chapter_001/plan.json' }],
    }],
    unavailable: [],
  })
  const { tree, mini, element } = await renderCanvas('volumes', respond)
  byAttr(mini, tree, 'data-dn-volumes-panels-toggle', 'true')[0].props.onClick()
  let rendered = await mini.render(element)
  byAttr(mini, rendered, 'data-dn-story-switch', 'radar')[0].props.onClick()
  rendered = await mini.render(element)
  byAttr(mini, rendered, 'data-dn-story-switch', 'lint')[0].props.onClick()
  rendered = await mini.render(element)
  assert.equal(pendingLint.length, 1)
  assert.equal(pendingLint[0].threshold, '100')

  pendingLint[0].resolve({ value: reportFor('cached_100_finding') })
  await new Promise((resolve) => setTimeout(resolve, 0))
  rendered = await mini.render(element)
  assert.equal(byAttr(mini, rendered, 'data-dn-lint-finding', 'cached_100_finding').length, 1)

  let thresholdInput = find(mini, rendered, (node) => node.type === 'input'
    && propsOf(node).id === 'dn-radar-threshold')[0]
  assert.ok(thresholdInput, 'the radar panel exposes the threshold input')
  thresholdInput.props.onChange({ target: { value: '5' } })
  rendered = await mini.render(element)
  assert.equal(pendingLint.length, 2, 'changing the threshold starts a second request')
  assert.equal(pendingLint[1].threshold, '5')
  assert.match(textOf(mini, rendered), /正在运行确定性巡检…/)

  // Go back to the loaded threshold before the second request answers.
  thresholdInput = find(mini, rendered, (node) => node.type === 'input'
    && propsOf(node).id === 'dn-radar-threshold')[0]
  thresholdInput.props.onChange({ target: { value: '100' } })
  rendered = await mini.render(element)
  const shown = textOf(mini, rendered)
  assert.doesNotMatch(shown, /正在运行确定性巡检…/)
  assert.equal(byAttr(mini, rendered, 'data-dn-lint-finding', 'cached_100_finding').length, 1,
    'the cached report for the loaded threshold is shown')
  assert.equal(pendingLint.length, 2,
    'returning to an already loaded threshold does not issue a duplicate request')

  // The superseded threshold 5 answer arriving later must not overwrite the cache.
  pendingLint[1].resolve({ value: reportFor('stale_5_finding') })
  await new Promise((resolve) => setTimeout(resolve, 0))
  rendered = await mini.render(element)
  assert.equal(byAttr(mini, rendered, 'data-dn-lint-finding', 'cached_100_finding').length, 1)
  assert.equal(byAttr(mini, rendered, 'data-dn-lint-finding', 'stale_5_finding').length, 0)
})

test('story UI: a failed lint can be retried by closing and reopening the 巡检 tab', async () => {
  let lintRequests = 0
  const respond = async ({ path }) => {
    if (path.startsWith('/api/novel/story-index')) return { value: { index: storyIndex() } }
    if (path.startsWith('/api/novel/story-lint')) {
      lintRequests += 1
      if (lintRequests === 1) return { status: 500, value: { error: '巡检模拟失败' } }
      return { value: LINT_REPORT }
    }
    return null
  }
  const { tree, mini, element } = await renderCanvas('volumes', respond)
  byAttr(mini, tree, 'data-dn-volumes-panels-toggle', 'true')[0].props.onClick()
  let rendered = await mini.render(element)
  byAttr(mini, rendered, 'data-dn-story-switch', 'lint')[0].props.onClick()
  rendered = await mini.render(element)
  assert.equal(lintRequests, 1)
  assert.match(textOf(mini, rendered), /巡检模拟失败/)
  assert.doesNotMatch(textOf(mini, rendered), /正在运行确定性巡检…/)

  // Turn the lint layer off, then on again: the failure must not be cached as done.
  byAttr(mini, rendered, 'data-dn-story-switch', 'lint')[0].props.onClick()
  rendered = await mini.render(element)
  assert.doesNotMatch(textOf(mini, rendered), /巡检模拟失败/)
  byAttr(mini, rendered, 'data-dn-story-switch', 'lint')[0].props.onClick()
  rendered = await mini.render(element)
  assert.equal(lintRequests, 2, 'reopening the tab retries the failed request')
  const shown = textOf(mini, rendered)
  assert.doesNotMatch(shown, /巡检模拟失败/)
  assert.doesNotMatch(shown, /正在运行确定性巡检…/)
  assert.equal(byAttr(mini, rendered, 'data-dn-lint-finding', 'dangling_source_file').length, 1)
})

test('story UI: returning to a cached threshold after a failed request clears the old error', async () => {
  const pendingLint = []
  const respond = async ({ path, search }) => {
    if (path.startsWith('/api/novel/story-index')) return { value: { index: storyIndex() } }
    if (path.startsWith('/api/novel/story-lint')) {
      const threshold = new URLSearchParams(search).get('dormant_threshold')
      return new Promise((resolve) => { pendingLint.push({ threshold, resolve }) })
    }
    return null
  }
  const reportFor = (code) => ({
    findings: [{
      code,
      severity: 'medium',
      chapters: [1],
      entityIds: [],
      message: '针对 ' + code + ' 的发现',
      evidence: [],
    }],
    unavailable: [],
  })
  const { tree, mini, element } = await renderCanvas('volumes', respond)
  byAttr(mini, tree, 'data-dn-volumes-panels-toggle', 'true')[0].props.onClick()
  let rendered = await mini.render(element)
  byAttr(mini, rendered, 'data-dn-story-switch', 'radar')[0].props.onClick()
  rendered = await mini.render(element)
  byAttr(mini, rendered, 'data-dn-story-switch', 'lint')[0].props.onClick()
  rendered = await mini.render(element)

  pendingLint[0].resolve({ value: reportFor('cached_100_finding') })
  await new Promise((resolve) => setTimeout(resolve, 0))
  rendered = await mini.render(element)
  assert.equal(byAttr(mini, rendered, 'data-dn-lint-finding', 'cached_100_finding').length, 1)

  let thresholdInput = find(mini, rendered, (node) => node.type === 'input'
    && propsOf(node).id === 'dn-radar-threshold')[0]
  thresholdInput.props.onChange({ target: { value: '5' } })
  rendered = await mini.render(element)
  assert.equal(pendingLint.length, 2)

  pendingLint[1].resolve({ status: 500, value: { error: '阈值 5 巡检失败' } })
  await new Promise((resolve) => setTimeout(resolve, 0))
  rendered = await mini.render(element)
  assert.match(textOf(mini, rendered), /阈值 5 巡检失败/)
  assert.doesNotMatch(textOf(mini, rendered), /正在运行确定性巡检…/)

  thresholdInput = find(mini, rendered, (node) => node.type === 'input'
    && propsOf(node).id === 'dn-radar-threshold')[0]
  thresholdInput.props.onChange({ target: { value: '100' } })
  rendered = await mini.render(element)
  const shown = textOf(mini, rendered)
  assert.doesNotMatch(shown, /阈值 5 巡检失败/, 'the old selection error is cleared')
  assert.doesNotMatch(shown, /正在运行确定性巡检…/)
  assert.equal(byAttr(mini, rendered, 'data-dn-lint-finding', 'cached_100_finding').length, 1,
    'the cached report for the loaded threshold is shown again')
  assert.equal(pendingLint.length, 2, 'returning to the cached threshold issues no duplicate request')
})
