// V3 pipeline auto-layout: nodes must land in production columns, blueprint
// volumes group chapters, and a collapsed volume stands in for its chapters.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')

async function loadCanvasScope() {
  const names = ['constants.js', 'canvas/geometry.js', 'canvas/layout.js']
  const sources = await Promise.all(
    names.map((name) => readFile(resolve(REPO_ROOT, 'client', name), 'utf8')),
  )
  return new Function(sources.join('\n') + `
    return { layoutPipeline,
      canvasNodeId, PIPELINE_COLUMNS, NODE_WIDTH, NODE_MIN_HEIGHT,
      cardStackHeight, nodeHasGoalBand,
      CARD_GOAL_HEIGHT, CARD_BAND_GAP, VOLUME_HEAD_BAR, VOLUME_HEAD_BAND }
  `)()
}

const L = await loadCanvasScope()

function flatChapters(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: 'chapter_' + String(index + 1).padStart(3, '0'),
    ordinal: index + 1,
    title: '章节' + (index + 1),
    path: '01_novel/chapters/' + String(index + 1).padStart(3, '0') + '_x.md',
    volume_id: null,
  }))
}

function volumesList(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: 'vol_' + String(i + 1).padStart(2, '0'),
    order: i + 1,
    title: '第 ' + (i + 1) + ' 卷',
    narrative_goal: '卷目标 ' + (i + 1),
  }))
}

function multiVolumeChapters(volCount, perVol) {
  const list = []
  for (let v = 0; v < volCount; v += 1) {
    const volId = 'vol_' + String(v + 1).padStart(2, '0')
    for (let c = 0; c < perVol; c += 1) {
      const ord = v * perVol + c + 1
      list.push({
        id: 'chapter_' + String(ord).padStart(3, '0'),
        ordinal: ord,
        volume_id: volId,
        title: '章节' + ord,
        path: '01_novel/chapters/chapter_' + String(ord).padStart(3, '0') + '.md',
      })
    }
  }
  return list
}

test('V3 layout places each asset kind in its production column', () => {
  const layout = L.layoutPipeline({
    chapters: flatChapters(3),
    screenplay: [{ id: 'ep01-sc01', title: '第1集·第1场' }],
    shots: [{ id: 'ep01_shot01', title: 'ep01_shot01' }],
    video: [{ id: 'ep01_shot01.mp4', title: '成片' }],
  })
  const byKind = (kind) => layout.nodes.filter((node) => node.kind === kind && !node.meta?.isAddSlot)
  // The pipeline must read left to right in production order. Stage x-origins are
  // computed because the novel stage widens with each volume, so only the order
  // and the relative placement are guaranteed. The settings are not a column on
  // this board any more — they are their own stage — so the novel is the first.
  const chapterX = byKind('chapter')[0].x
  const screenplayX = byKind('screenplay')[0].x
  const shotX = byKind('shot')[0].x
  const videoX = byKind('video')[0].x
  assert.ok(chapterX < screenplayX, 'the novel stage precedes the screenplay')
  assert.ok(screenplayX < shotX, 'the screenplay precedes production')
  assert.ok(shotX < videoX, 'production precedes the finished video')
})

test('V3 layout starts each stage clear of the one before it', () => {
  // A later stage must never overlap the previous stage's cards, however wide the
  // novel stage grows.
  const layout = L.layoutPipeline({
    volumes: volumesList(6),
    chapters: multiVolumeChapters(6, 25),
    screenplay: [{ id: 'ep01-sc01', title: '第1集·第1场' }],
    shots: [{ id: 'ep01_shot01', title: 'ep01_shot01' }],
  })
  const maxRight = (kind) => Math.max.apply(null, layout.nodes
    .filter((node) => node.kind === kind)
    .map((node) => node.x + node.width))
  const minLeft = (kind) => Math.min.apply(null, layout.nodes
    .filter((node) => node.kind === kind)
    .map((node) => node.x))
  assert.ok(minLeft('screenplay') >= maxRight('chapter'), 'the screenplay must clear every volume column')
  assert.ok(minLeft('shot') >= maxRight('screenplay'), 'production must clear the screenplay')
})

test('V3 layout stacks chapters vertically without overlap', () => {
  const layout = L.layoutPipeline({ chapters: flatChapters(5) })
  const placed = layout.nodes.filter((node) => node.kind === 'chapter' && !node.meta?.isAddSlot)
  assert.equal(placed.length, 5)
  for (let index = 1; index < placed.length; index += 1) {
    const previous = placed[index - 1]
    assert.ok(placed[index].y >= previous.y + previous.height, 'chapters must not overlap')
  }
})

test('V3 the card band budget includes the goal band (R3/R6)', () => {
  // Every band the card renders is a number here; the stylesheet pins the same
  // numbers, so the reserved slot stays an upper bound on the drawn card.
  assert.equal(typeof L.CARD_GOAL_HEIGHT, 'number')
  const withGoal = L.cardStackHeight({ kind: 'chapter', subtitle: '两行摘要', meta: { follow_goal: '目标', ordinal: 1 } })
  const withoutGoal = L.cardStackHeight({ kind: 'chapter', subtitle: '两行摘要', meta: { ordinal: 1 } })
  assert.equal(withGoal - withoutGoal, L.CARD_GOAL_HEIGHT + L.CARD_BAND_GAP)

  // A volume that is collapsed into a summary card carries narrative_goal, and the
  // goal band must appear on that card too — the v1 miss this test exists for.
  const collapsed = L.layoutPipeline({
    volumes: volumesList(2),
    chapters: multiVolumeChapters(2, 3),
    groups: { vol_01: { collapsed: true } },
  })
  const summary = collapsed.nodes.find((node) => node.id === 'vol_01')
  assert.ok(summary, 'a collapsed volume produces a summary card')
  assert.equal(L.nodeHasGoalBand(summary), true)
  const plain = L.cardStackHeight({ kind: 'volume', subtitle: '第 1 – 3 章 · 3 章', meta: { volume_id: 'v', chapterCount: 3 } })
  assert.equal(summary.height, plain + L.CARD_GOAL_HEIGHT + L.CARD_BAND_GAP)

  // A taller slot for one card must not break the no-overlap invariant.
  const placed = collapsed.nodes.filter((node) => node.kind === 'volume' && !node.meta?.isAddSlot)
  for (let index = 1; index < placed.length; index += 1) {
    assert.ok(placed[index].y >= placed[index - 1].y + placed[index - 1].height, 'volume summary cards must not overlap')
  }
})

test('V3 layout groups chapters into legible volumes based on blueprint', () => {
  const layout = L.layoutPipeline({ volumes: volumesList(6), chapters: multiVolumeChapters(6, 25) })
  const volumes = layout.groups.filter((group) => group.kind === 'volume')
  assert.equal(volumes.length, 6, '6 volumes in blueprint must yield 6 volume groups')
  assert.equal(layout.nodes.filter((node) => node.kind === 'chapter' && !node.meta?.isAddSlot).length, 150)
  assert.equal(volumes[0].chapterCount, 25)
  assert.equal(volumes[5].chapterCount, 25)
  // Group boxes must actually enclose their chapters.
  const firstVolumeChapters = layout.nodes.filter((node) => node.kind === 'chapter' && node.meta?.volume_id === 'vol_01')
  const box = volumes[0]
  for (const node of firstVolumeChapters) {
    assert.ok(node.x >= box.x && node.x + node.width <= box.x + box.width, 'chapter must sit inside its volume box')
    assert.ok(node.y >= box.y && node.y + node.height <= box.y + box.height, 'chapter must sit inside its volume box')
  }
})

test('V3 layout collapses a volume to one summary card', () => {
  const vols = volumesList(3)
  const chaps = multiVolumeChapters(3, 20)
  const expanded = L.layoutPipeline({ volumes: vols, chapters: chaps })
  const collapsed = L.layoutPipeline({ volumes: vols, chapters: chaps, groups: { vol_02: { collapsed: true } } })

  assert.equal(expanded.nodes.filter((n) => n.kind === 'chapter' && n.meta?.volume_id === 'vol_02').length, 20)
  const survivors = collapsed.nodes.filter((n) => n.kind === 'chapter' && n.meta?.volume_id === 'vol_02')
  assert.equal(survivors.length, 0, 'a collapsed volume must not place its chapters')
  const summary = collapsed.nodes.filter((n) => n.kind === 'volume')
  assert.equal(summary.length, 1)
  assert.equal(summary[0].meta.volume_id, 'vol_02')
  assert.equal(summary[0].meta.chapterCount, 20)

  // With one column per volume the canvas height is set by the tallest column, so
  // collapsing a single volume shortens that column without shrinking the box.
  const expandedColumn = Math.max.apply(null, expanded.nodes
    .filter((n) => n.kind === 'chapter' && n.meta?.volume_id === 'vol_02')
    .map((n) => n.y + n.height))
  assert.ok(summary[0].height < expandedColumn, 'the summary card must be far shorter than the column it replaces')

  // Collapsing every volume is what actually shrinks the canvas.
  const allCollapsed = L.layoutPipeline({
    volumes: vols,
    chapters: chaps,
    groups: { vol_01: { collapsed: true }, vol_02: { collapsed: true }, vol_03: { collapsed: true } },
  })
  assert.ok(allCollapsed.bounds.height < expanded.bounds.height, 'collapsing every volume must shrink the canvas')
})

test('V3 layout keeps node ids stable across a re-layout', () => {
  const first = L.layoutPipeline({ chapters: flatChapters(30) })
  const second = L.layoutPipeline({ chapters: flatChapters(30) })
  assert.deepEqual(
    first.nodes.map((node) => node.id),
    second.nodes.map((node) => node.id),
  )
  const ids = first.nodes.map((node) => node.id)
  assert.ok(ids.includes('chapter_001'))
  assert.ok(!ids.some((id) => id.includes('undefined')))
})

test('V3 layout reports no bounds for an empty work', () => {
  const layout = L.layoutPipeline({})
  assert.equal(layout.nodes.length, 0)
  assert.equal(layout.bounds, null)
  assert.equal(L.layoutPipeline(null).nodes.length, 0)
})

test('V3 layout flat mode: skips volume groups and stacks single vertical stream in Column 1', () => {
  const layout = L.layoutPipeline({
    volumes: [],
    chapters: [
      { id: 'chapter_002', ordinal: 2, volume_id: null, title: '二' },
      { id: 'chapter_001', ordinal: 1, volume_id: null, title: '一' },
      { id: 'chapter_003', ordinal: 3, volume_id: null, title: '三' },
    ],
  })
  // No volume container groups
  const volumeGroups = layout.groups.filter((g) => g.kind === 'volume')
  assert.equal(volumeGroups.length, 0, 'flat mode must have no volume group boxes')
  // Chapters strictly sorted by ordinal
  const chapters = layout.nodes.filter((n) => n.kind === 'chapter' && !n.meta?.isAddSlot)
  assert.deepEqual(chapters.map((n) => n.meta.ordinal), [1, 2, 3])
  // All in Column 1 (novel column)
  assert.ok(chapters.every((n) => n.x === L.PIPELINE_COLUMNS.novel))
  // Bottom has '+ 新增章节' slot
  const addSlot = layout.nodes.find((n) => n.meta?.isAddSlot)
  assert.ok(addSlot, 'flat mode must provide add chapter slot at column bottom')
  assert.equal(addSlot.title, '+ 新增章节')
  assert.ok(addSlot.y > chapters[2].y)
})

test('V3 layout renders planned volume with chapterCount=0 and planned badge flag', () => {
  const layout = L.layoutPipeline({
    volumes: [
      { id: 'vol_01', order: 1, title: '第一卷', status: 'completed' },
      { id: 'vol_02', order: 2, title: '第二卷·预规划', status: 'planned', narrative_goal: '攻入核心' },
    ],
    chapters: [
      { id: 'c1', ordinal: 1, volume_id: 'vol_01', title: '章1' },
    ],
  })
  const vol2 = layout.nodes.find((n) => n.id === 'volume:vol_02' || n.key === 'vol_02')
  assert.ok(vol2, 'planned volume must render as summary node')
  assert.equal(vol2.meta.planned, true)
  assert.equal(vol2.meta.chapterCount, 0)
  assert.equal(vol2.subtitle, '攻入核心')
})

test('V3 layout places the novel stage at the board origin, with no settings column before it', () => {
  // The settings used to occupy column 0 as five aggregate cards. They are their
  // own stage now, so the board starts at the novel — a leftover 320px offset would
  // leave an empty band the writer has to pan across to reach their chapters.
  const layout = L.layoutPipeline({ chapters: flatChapters(2) })
  assert.equal(L.PIPELINE_COLUMNS.novel, 0, 'the novel stage owns the origin')
  assert.equal(layout.groups.filter((group) => group.kind === 'canon').length, 0, 'no settings column is laid out')
  const chapter = layout.nodes.find((node) => node.kind === 'chapter')
  assert.ok(chapter.x < 320, 'and no empty band precedes the first chapter')
})

test('V3 layout empty-stage collapse: empty screenplay collapses without dead column when production is active', () => {
  // names this scenario explicitly and requires it to be tested on its own:
  // `screenplay` empty while `production` is non-empty. Testing only "both empty"
  // would miss the dead full-width column that appears between them.
  const layout = L.layoutPipeline({
    chapters: flatChapters(2),
    screenplay: [],
    shots: [{ id: 'shot_01', title: '镜头1' }],
  })
  const placeholder = layout.nodes.find((n) => n.id === 'placeholder:screenplay')
  assert.ok(placeholder, 'empty screenplay should render compact placeholder')
  assert.equal(placeholder.width, 48, 'the collapsed stage is a guide rail, not a full card')
  assert.equal(placeholder.title, '+ 发起剧本改编')

  const shot = layout.nodes.find((n) => n.kind === 'shot')
  assert.ok(shot)

  // The contract is that an empty stage contributes no column width, so the next
  // stage begins within one stage gap of where the empty stage begins. Were the
  // width still reserved, production would start a full NODE_WIDTH further right
  // and leave exactly the dead column the plan forbids.
  assert.ok(
    shot.x <= placeholder.x + 160,
    `production must begin within one stage gap of the collapsed stage (got ${shot.x - placeholder.x})`,
  )
  // ...and the guide rail must not be overlapped by the stage that follows it.
  assert.ok(
    shot.x >= placeholder.x + placeholder.width,
    'the collapsed placeholder must not overlap the next stage',
  )

  // The contrast case: a non-empty screenplay does reserve a full column, so the
  // assertion above is testing the collapse rather than a constant.
  const withScreenplay = L.layoutPipeline({
    chapters: flatChapters(2),
    screenplay: [{ id: 'scene_ep01_001', title: '工牌落桌' }],
    shots: [{ id: 'shot_01', title: '镜头1' }],
  })
  const scene = withScreenplay.nodes.find((n) => n.kind === 'screenplay')
  const shotAfter = withScreenplay.nodes.find((n) => n.kind === 'shot')
  assert.equal(scene.width, L.NODE_WIDTH, 'a populated stage keeps a full column')
  assert.ok(
    shotAfter.x > placeholder.x + 160,
    'a populated screenplay must push production beyond the collapsed-stage distance',
  )
})
