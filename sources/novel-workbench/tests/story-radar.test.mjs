// Tests for Foreshadowing Radar client fragment.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')

async function loadRadarScope() {
  const code = await readFile(resolve(REPO_ROOT, 'client/story/radar.js'), 'utf8')
  return new Function(code + '\nreturn { buildForeshadowingRadar, RADAR_DEFAULT_DORMANT_THRESHOLD }')()
}

const { buildForeshadowingRadar, RADAR_DEFAULT_DORMANT_THRESHOLD } = await loadRadarScope()

function makeWorkAFixture() {
  const threads = []

  // 32 resolved threads (even with targetPayoff < 150 or dormantFor > 100, must NOT fire overdue/dormant)
  for (let i = 1; i <= 32; i += 1) {
    threads.push({
      id: `thread_resolved_${i}`,
      text: `已回收伏笔 ${i}`,
      state: 'resolved',
      priority: i % 2 === 0 ? 'high' : 'medium',
      registered: true,
      introducedChapter: 5,
      resolvedChapter: 30,
      targetPayoffChapter: 25, // < 150, but resolved so not overdue!
      lastEventChapter: 30,    // 150 - 30 = 120 >= 100, but resolved so not dormant!
      dormantFor: 120,
      events: [
        { ordinal: 5, action: 'add', text: '埋设' },
        { ordinal: 30, action: 'resolve', text: '回收' },
      ],
    })
  }

  // 10 in_progress threads
  // 5 with dormantFor = 120 (dormant), 3 with overdue (targetPayoff 80 < 150)
  for (let i = 1; i <= 10; i += 1) {
    const isDormant = i <= 5
    const isOverdue = i >= 4 && i <= 7
    const hasAdvance = i % 2 === 0
    const priority = i === 1 ? 'high' : 'medium'
    threads.push({
      id: `thread_in_progress_${i}`,
      text: `推进中伏笔 ${i}`,
      state: 'in_progress',
      priority,
      registered: true,
      introducedChapter: 10,
      resolvedChapter: null,
      targetPayoffChapter: isOverdue ? 80 : 180,
      lastEventChapter: isDormant ? 25 : (i <= 8 ? 100 : 140),
      dormantFor: isDormant ? 125 : (i <= 8 ? 50 : 10),
      events: hasAdvance
        ? [{ ordinal: 10, action: 'add' }, { ordinal: 25, action: 'advance' }]
        : [{ ordinal: 10, action: 'add' }],
    })
  }

  // 10 open threads
  for (let i = 1; i <= 10; i += 1) {
    const isDormant = i <= 3
    const isOverdue = i >= 3 && i <= 5
    threads.push({
      id: `thread_open_${i}`,
      text: `未展开伏笔 ${i}`,
      state: 'open',
      priority: 'medium',
      registered: true,
      introducedChapter: 20,
      resolvedChapter: null,
      targetPayoffChapter: isOverdue ? 90 : null,
      lastEventChapter: isDormant ? 15 : 145,
      dormantFor: isDormant ? 135 : 5,
      events: [{ ordinal: 20, action: 'add' }],
    })
  }

  return {
    chapter_count: 150,
    chapters: Array.from({ length: 150 }, (_, idx) => ({ ordinal: idx + 1 })),
    completeness: {
      ready: true,
      items: [
        { key: 'chapter_state_delta', required: true, present: true },
        { key: 'bible_file', required: true, present: true },
        { key: 'foreshadowing_registry', required: true, present: true },
      ],
    },
    threads,
  }
}

test('radar default dormant threshold is 100', () => {
  assert.equal(RADAR_DEFAULT_DORMANT_THRESHOLD, 100)
  const radar = buildForeshadowingRadar(makeWorkAFixture())
  assert.equal(radar.dormantThreshold, 100)
})

test('radar mirrors Work A distribution: overdue and dormant fire, 32 resolved never listed', () => {
  const fixture = makeWorkAFixture()
  const radar = buildForeshadowingRadar(fixture)

  assert.equal(radar.unavailable, null)
  assert.equal(radar.total, 52)
  assert.equal(radar.resolvedCount, 32)
  assert.equal(radar.openCount, 20)
  assert.equal(radar.resolvedCount + radar.openCount, radar.total)

  // Assert overdue and dormant fire
  assert.ok(radar.byCode.overdue > 0, 'overdue must fire')
  assert.ok(radar.byCode.dormant > 0, 'dormant must fire')

  // None of the 32 resolved threads are listed in entries
  for (const entry of radar.entries) {
    assert.notEqual(entry.status, 'resolved', `resolved thread ${entry.threadId} must not be in entries`)
    assert.ok(!entry.threadId.startsWith('thread_resolved_'), 'must not contain resolved thread')
  }

  // byCode counts are consistent with entries
  for (const code of ['overdue', 'dormant', 'unregistered', 'never_advanced', 'resolve_without_add']) {
    const actualCount = radar.entries.filter((e) => e.codes.includes(code)).length
    assert.equal(radar.byCode[code], actualCount, `byCode.${code} must match entries count`)
  }
})

test('custom dormantThreshold changes the dormant set', () => {
  const fixture = makeWorkAFixture()
  const normalRadar = buildForeshadowingRadar(fixture, { dormantThreshold: 100 })
  const strictRadar = buildForeshadowingRadar(fixture, { dormantThreshold: 20 })

  assert.equal(normalRadar.dormantThreshold, 100)
  assert.equal(strictRadar.dormantThreshold, 20)
  assert.ok(strictRadar.byCode.dormant > normalRadar.byCode.dormant)
})

test('radar returns unavailable with empty entries when foreshadowing_registry is not present', () => {
  const fixture = makeWorkAFixture()
  fixture.completeness.items.find((i) => i.key === 'foreshadowing_registry').present = false
  fixture.completeness.items.find((i) => i.key === 'foreshadowing_registry').howToComplete = '请在 canon/角色设定.md 中配置伏笔表'

  const radar = buildForeshadowingRadar(fixture)
  assert.notEqual(radar.unavailable, null)
  assert.equal(radar.entries.length, 0)
  assert.ok(radar.unavailable.howToComplete.includes('canon/角色设定.md'))
  assert.equal(radar.total, 0)
})

test('radar detects unregistered, never_advanced, and resolve_without_add codes', () => {
  const fixture = {
    chapter_count: 50,
    chapters: Array.from({ length: 50 }, (_, i) => ({ ordinal: i + 1 })),
    completeness: {
      items: [{ key: 'foreshadowing_registry', present: true }],
    },
    threads: [
      // Unregistered thread
      {
        id: 'unreg_1',
        text: '未登记线索',
        state: 'open',
        registered: false,
        events: [{ ordinal: 5, action: 'advance' }, { ordinal: 12, action: 'advance' }],
      },
      // Never advanced
      {
        id: 'never_adv_1',
        text: '从未推进',
        state: 'in_progress',
        registered: true,
        events: [{ ordinal: 2, action: 'add' }],
      },
      // Resolve without add (and unregistered)
      {
        id: 'resolve_no_add_1',
        text: '突兀回收',
        state: 'open',
        registered: false,
        events: [{ ordinal: 40, action: 'resolve' }],
      },
    ],
  }

  const radar = buildForeshadowingRadar(fixture)
  assert.equal(radar.byCode.unregistered, 2)
  assert.equal(radar.byCode.never_advanced, 1)
  assert.equal(radar.byCode.resolve_without_add, 1)

  assert.equal(radar.unregistered.length, 2)
  const unregEntry = radar.unregistered.find((u) => u.id === 'unreg_1')
  assert.deepEqual(unregEntry.chapters, [5, 12])
})

test('radar sorts entries by severity high->low, then dormantFor desc, then threadId asc', () => {
  const fixture = {
    chapter_count: 150,
    chapters: Array.from({ length: 150 }, (_, i) => ({ ordinal: i + 1 })),
    completeness: { items: [{ key: 'foreshadowing_registry', present: true }] },
    threads: [
      {
        id: 'thread_low',
        state: 'in_progress',
        priority: 'low',
        registered: true,
        events: [{ ordinal: 1, action: 'add' }], // never_advanced -> low
      },
      {
        id: 'thread_high_overdue',
        state: 'in_progress',
        priority: 'medium',
        registered: true,
        targetPayoffChapter: 20, // overdue -> high
        dormantFor: 50,
      },
      {
        id: 'thread_high_dormant',
        state: 'in_progress',
        priority: 'high', // dormant with high priority -> escalates to high
        registered: true,
        lastEventChapter: 10,
        dormantFor: 140,
        events: [{ ordinal: 10, action: 'advance' }],
      },
      {
        id: 'thread_med_dormant',
        state: 'in_progress',
        priority: 'medium', // dormant with medium priority -> medium
        registered: true,
        lastEventChapter: 20,
        dormantFor: 130,
        events: [{ ordinal: 20, action: 'advance' }],
      },
    ],
  }

  const radar = buildForeshadowingRadar(fixture)
  const severities = radar.entries.map((e) => e.severity)
  assert.equal(severities[0], 'high')
  assert.equal(severities[1], 'high')
  assert.equal(severities[2], 'medium')
  assert.equal(severities[3], 'low')

  // Between the two high severity entries, dormantFor 140 should precede 50
  assert.equal(radar.entries[0].threadId, 'thread_high_dormant')
  assert.equal(radar.entries[1].threadId, 'thread_high_overdue')
})

test('buildForeshadowingRadar consumes V2 thread fields (title, state, dormant_chapters, etc.)', () => {
  const v2Index = {
    chapter_count: 50,
    chapters: Array.from({ length: 50 }, (_, i) => ({ ordinal: i + 1 })),
    threads: [
      {
        id: 'fs_v2_resolved',
        title: '已解决伏笔',
        state: 'resolved',
        priority: 'high',
        known: true,
        dormant_chapters: 200,
        expected_before_chapter: 10,
      },
      {
        id: 'fs_v2_overdue',
        title: '超期伏笔',
        state: 'advancing',
        priority: 'high',
        known: true,
        expected_before_chapter: 30,
        dormant_chapters: 10,
        events: [{ ordinal: 5, action: 'plant' }, { ordinal: 15, action: 'advance' }],
      },
      {
        id: 'fs_v2_dormant',
        title: '沉寂伏笔',
        state: 'advancing',
        priority: 'medium',
        known: true,
        dormant_chapters: 120,
        events: [{ ordinal: 2, action: 'plant' }, { ordinal: 10, action: 'advance' }],
      },
    ],
  }

  const radar = buildForeshadowingRadar(v2Index)
  assert.equal(radar.total, 3)
  assert.equal(radar.resolvedCount, 1)
  assert.equal(radar.openCount, 2)
  assert.equal(radar.entries.length, 2)
  assert.equal(radar.byCode.overdue, 1)
  assert.equal(radar.byCode.dormant, 1)

  const overdueEntry = radar.entries.find((e) => e.threadId === 'fs_v2_overdue')
  assert.equal(overdueEntry.title, '超期伏笔')
  assert.equal(overdueEntry.state, 'advancing')
  assert.equal(overdueEntry.expected_before_chapter, 30)
})


test('a volume-stated payoff target is judged in volumes, never against the chapter count', () => {
  // A work whose blueprint fixes no chapter numbers plans its payoffs in volumes.
  // Reading the volume ordinal as a chapter count would flag every such promise
  // the moment chapter 9 existed, so the two units must stay separate.
  const index = {
    chapter_count: 9,
    current_volume_ordinal: 5,
    chapters: Array.from({ length: 9 }, (_, i) => ({ ordinal: i + 1 })),
    threads: [
      {
        id: 'fs_volume_future',
        title: '底仓兑现',
        state: 'planted',
        priority: 'high',
        known: true,
        expected_before_volume: 8,
        dormant_chapters: 1,
        events: [{ ordinal: 1, action: 'plant' }],
      },
      {
        id: 'fs_volume_past',
        title: '已经过去的卷',
        state: 'planted',
        priority: 'high',
        known: true,
        expected_before_volume: 3,
        dormant_chapters: 1,
        events: [{ ordinal: 1, action: 'plant' }],
      },
    ],
  }

  const radar = buildForeshadowingRadar(index)
  assert.equal(radar.byCode.overdue, 1, 'only the volume already behind the cursor is overdue')

  const future = radar.entries.find((e) => e.threadId === 'fs_volume_future')
  assert.equal(future, undefined, 'a payoff still ahead is not an entry')
  const past = radar.entries.find((e) => e.threadId === 'fs_volume_past')
  assert.equal(past.expected_before_volume, 3)
  assert.match(past.message, /预定回收卷/)
})

test('a chapter-stated target still wins over a volume-stated one on the same thread', () => {
  // The finer unit decides; the volume ordinal is a fallback, not a second alarm.
  const index = {
    chapter_count: 50,
    current_volume_ordinal: 2,
    chapters: Array.from({ length: 50 }, (_, i) => ({ ordinal: i + 1 })),
    threads: [
      {
        id: 'fs_both',
        title: '两种口径',
        state: 'planted',
        priority: 'high',
        known: true,
        expected_before_chapter: 30,
        expected_before_volume: 8,
        dormant_chapters: 1,
        events: [{ ordinal: 1, action: 'plant' }],
      },
    ],
  }

  const radar = buildForeshadowingRadar(index)
  assert.equal(radar.byCode.overdue, 1)
  const entry = radar.entries.find((e) => e.threadId === 'fs_both')
  assert.equal(entry.expected_before_chapter, 30)
  assert.match(entry.message, /预定回收章/, 'the chapter rule fires, not the volume rule')
})
