// Tests for Foreshadowing Subway Tracks client fragment.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')

async function loadTracksScope() {
  const code = await readFile(resolve(REPO_ROOT, 'client/story/tracks.js'), 'utf8')
  return new Function(code + '\nreturn { buildTrackBands, soloHighlight, TRACK_BAND_GAP, TRACK_ROW_HEIGHT }')()
}

const { buildTrackBands, soloHighlight, TRACK_BAND_GAP, TRACK_ROW_HEIGHT } = await loadTracksScope()

function makeLayout() {
  // Three columns (volumes):
  // Col 0: x=100..300 (center 200), chapters 1, 2, 3
  // Col 1: x=400..600 (center 500), chapters 4, 5
  // Col 2: x=700..900 (center 800), chapters 6, 7
  return {
    nodes: [
      // Col 0
      { kind: 'chapter', ordinal: 1, meta: { ordinal: 1 }, x: 100, y: 0, width: 200, height: 80 },
      { kind: 'chapter', ordinal: 2, meta: { ordinal: 2 }, x: 100, y: 100, width: 200, height: 80 },
      { kind: 'chapter', ordinal: 3, meta: { ordinal: 3 }, x: 100, y: 200, width: 200, height: 80 }, // bottom: 280
      // Col 1
      { kind: 'chapter', ordinal: 4, meta: { ordinal: 4 }, x: 400, y: 0, width: 200, height: 80 },
      { kind: 'chapter', ordinal: 5, meta: { ordinal: 5 }, x: 400, y: 100, width: 200, height: 80 },
      // Col 2
      { kind: 'chapter', ordinal: 6, meta: { ordinal: 6 }, x: 700, y: 0, width: 200, height: 80 },
      { kind: 'chapter', ordinal: 7, meta: { ordinal: 7 }, x: 700, y: 100, width: 200, height: 80 },
    ],
    bounds: { maxX: 900, maxY: 280 },
  }
}

test('TRACK_BAND_GAP is 48 and bandTop is max chapter bottom + 48', () => {
  assert.equal(TRACK_BAND_GAP, 48)
  const layout = makeLayout()
  const index = { chapter_count: 7, chapters: [], threads: [] }
  const result = buildTrackBands(index, layout)

  // Max bottom in layout is 200 + 80 = 280
  assert.equal(result.bandTop, 280 + 48)
  assert.equal(result.unavailable, null)
})

test('markers land on real chapter-node centre x and skip unmounted ordinals', () => {
  const layout = makeLayout()
  const index = {
    chapter_count: 7,
    threads: [
      {
        id: 'thread_1',
        text: '主线伏笔',
        state: 'open',
        registered: true,
        events: [
          { ordinal: 1, action: 'add', text: '埋下' },
          { ordinal: 5, action: 'advance', text: '推进' },
          { ordinal: 999, action: 'advance', text: '未挂载章节' }, // Should be skipped!
        ],
      },
    ],
  }

  const result = buildTrackBands(index, layout)
  assert.equal(result.bands.length, 1)
  const band = result.bands[0]

  // Only ordinals 1 and 5 should have markers (999 skipped)
  assert.equal(band.markers.length, 2)
  assert.equal(band.markers[0].ordinal, 1)
  assert.equal(band.markers[0].x, 200) // 100 + 200/2
  assert.equal(band.markers[0].kind, 'add')

  assert.equal(band.markers[1].ordinal, 5)
  assert.equal(band.markers[1].x, 500) // 400 + 200/2
  assert.equal(band.markers[1].kind, 'advance')
})

test('no segment crosses two columns (all segments belong to single column band)', () => {
  const layout = makeLayout()
  const columnBands = [
    { left: 100, right: 300 },
    { left: 400, right: 600 },
    { left: 700, right: 900 },
  ]

  const index = {
    chapter_count: 7,
    threads: [
      {
        id: 'cross_col_thread',
        text: '跨列长线伏笔',
        state: 'open',
        registered: true,
        events: [
          { ordinal: 1, action: 'add' },      // Col 0 (center 200)
          { ordinal: 7, action: 'resolve' },  // Col 2 (center 800)
        ],
      },
    ],
  }

  const result = buildTrackBands(index, layout)
  const band = result.bands[0]
  assert.ok(band.segments.length > 0, 'must have intra-column segments')

  for (const seg of band.segments) {
    // Each segment must strictly lie inside exactly one column band
    const matchedCol = columnBands.find(
      (col) => col.left <= seg.x1 && seg.x1 <= col.right && col.left <= seg.x2 && seg.x2 <= col.right,
    )
    assert.ok(
      matchedCol,
      `Segment [${seg.x1}, ${seg.x2}] must belong to a single column band and never cross columns!`,
    )
    assert.ok(seg.x2 >= seg.x1, 'segment x2 must be >= x1')

    // Confirm that segment does not touch the inter-column gutters (300..400) or (600..700)
    assert.ok(!(seg.x1 > 300 && seg.x1 < 400), 'must not start in gutter 1')
    assert.ok(!(seg.x2 > 300 && seg.x2 < 400), 'must not end in gutter 1')
    assert.ok(!(seg.x1 < 300 && seg.x2 > 400), 'must not bridge gutter 1')
    assert.ok(!(seg.x1 < 600 && seg.x2 > 700), 'must not bridge gutter 2')
  }
})

test('an event-only thread yields registered:false and registry-only yields no invented midpoints', () => {
  const layout = makeLayout()
  const index = {
    chapter_count: 7,
    threads: [
      // Event-only (unregistered) thread
      {
        id: 'unregistered_event_thread',
        text: '未登记事件线索',
        state: 'open',
        registered: false,
        events: [
          { ordinal: 2, action: 'add' },
          { ordinal: 4, action: 'advance' },
        ],
      },
      // Registry-only thread with resolve
      {
        id: 'registry_only_two_points',
        text: '登记表两点伏笔',
        state: 'resolved',
        registered: true,
        introducedChapter: 1,
        resolvedChapter: 6,
        events: [], // NO events!
      },
      // Registry-only thread without resolve
      {
        id: 'registry_only_one_point',
        text: '登记表单点伏笔',
        state: 'open',
        registered: true,
        introducedChapter: 3,
        resolvedChapter: null,
        events: [], // NO events!
      },
    ],
  }

  const result = buildTrackBands(index, layout)
  assert.equal(result.bands.length, 3)

  // 1. Unregistered thread
  const b0 = result.bands[0]
  assert.equal(b0.registered, false)
  assert.equal(b0.markers.length, 2)
  assert.equal(b0.markers[0].kind, 'add')
  assert.equal(b0.markers[1].kind, 'advance')

  // 2. Registry-only with resolve: exactly two markers (introduce / resolve), no midpoints
  const b1 = result.bands[1]
  assert.equal(b1.registered, true)
  assert.equal(b1.markers.length, 2)
  assert.equal(b1.markers[0].ordinal, 1)
  assert.equal(b1.markers[0].kind, 'add')
  assert.equal(b1.markers[1].ordinal, 6)
  assert.equal(b1.markers[1].kind, 'resolve')

  // 3. Registry-only without resolve: exactly one marker
  const b2 = result.bands[2]
  assert.equal(b2.registered, true)
  assert.equal(b2.markers.length, 1)
  assert.equal(b2.markers[0].ordinal, 3)
  assert.equal(b2.markers[0].kind, 'add')
})

test('soloHighlight returns exactly one active and the rest dimmed; falsy returns all active', () => {
  const bands = [
    { threadId: 't1' },
    { threadId: 't2' },
    { threadId: 't3' },
  ]

  // Solo t2
  const soloT2 = soloHighlight(bands, 't2')
  assert.equal(soloT2.soloThreadId, 't2')
  assert.deepEqual(soloT2.activeKeys, ['t2'])
  assert.deepEqual(soloT2.dimmedKeys.sort(), ['t1', 't3'])

  // Solo null
  const reset = soloHighlight(bands, null)
  assert.equal(reset.soloThreadId, null)
  assert.deepEqual(reset.activeKeys, ['t1', 't2', 't3'])
  assert.deepEqual(reset.dimmedKeys, [])

  // Solo undefined / empty string
  const emptyStr = soloHighlight(bands, '')
  assert.equal(emptyStr.soloThreadId, null)
  assert.deepEqual(emptyStr.activeKeys, ['t1', 't2', 't3'])
  assert.deepEqual(emptyStr.dimmedKeys, [])
})

test('buildTrackBands consumes V2 thread fields and plant/advance/escalate/resolve actions', () => {
  const layout = makeLayout()
  const index = {
    chapter_count: 7,
    threads: [
      {
        id: 'fs_v2_thread',
        title: 'V2主线伏笔',
        state: 'advancing',
        known: true,
        priority: 'high',
        expected_before_chapter: 6,
        events: [
          { ordinal: 1, action: 'plant', description: '植入伏笔' },
          { ordinal: 4, action: 'escalate', description: '升级冲突' },
          { ordinal: 7, action: 'resolve', description: '终局回收' },
        ],
      },
    ],
  }

  const result = buildTrackBands(index, layout)
  assert.equal(result.bands.length, 1)
  const b = result.bands[0]
  assert.equal(b.label, 'V2主线伏笔')
  assert.equal(b.state, 'advancing')
  assert.equal(b.registered, true)
  assert.equal(b.markers.length, 3)
  assert.equal(b.markers[0].kind, 'add')
  assert.equal(b.markers[1].kind, 'advance')
  assert.equal(b.markers[2].kind, 'resolve')
})

