// Tests for Chapter Timeline data projection.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')

async function loadTimelineScope() {
  const code = await readFile(resolve(REPO_ROOT, 'client/story/timeline.js'), 'utf8')
  return new Function(code + '\nreturn { buildChapterTimeline, timelineActionMark, timelineActionLabel }')()
}

test('Rule 1: chapters are sorted by ordinal ascending and only positive integer ordinals are retained', async () => {
  const { buildChapterTimeline } = await loadTimelineScope()
  const index = {
    chapters: [
      { ordinal: 3, title: '第三章 变局', path: '01_novel/chap03.md' },
      { ordinal: 1, title: '第一章 启程', path: '01_novel/chap01.md' },
      { ordinal: 0, title: '序章 前尘', path: '01_novel/chap00.md' },
      { ordinal: -2, title: '负数无效章', path: 'invalid.md' },
      { ordinal: 1.5, title: '浮点无效章' },
      { ordinal: '2', title: '字符串序号无效' },
      { ordinal: null, title: '空序号' },
      { ordinal: 2, title: '第二章 暗涌', path: null },
    ],
  }

  const result = buildChapterTimeline(index)
  assert.equal(result.unavailable, null)
  assert.equal(result.chapters.length, 3)
  assert.deepEqual(result.chapters, [
    { ordinal: 1, title: '第一章 启程', path: '01_novel/chap01.md' },
    { ordinal: 2, title: '第二章 暗涌', path: null },
    { ordinal: 3, title: '第三章 变局', path: '01_novel/chap03.md' },
  ])
})

test('Rule 2: relations sort by ordinal, maintain intra-chapter order, and entity ID fallbacks work (dedicated test)', async () => {
  const { buildChapterTimeline } = await loadTimelineScope()
  const index = {
    entities: {
      char_x: { id: 'char_x', name: '示例主角' },
      // char_unknown_1 and char_unknown_2 are omitted to test fallback
    },
    chapters: [
      {
        ordinal: 2,
        title: '第2章',
        story_events: {
          relationship_changes: [
            { from: 'char_x', to: 'char_unknown_1', change: '初次相遇', type: 'encounter', sentiment: 'neutral', strength: 30 },
          ],
        },
      },
      {
        ordinal: 1,
        title: '第1章',
        story_events: {
          relationship_changes: [
            { from: 'char_unknown_1', to: 'char_unknown_2', change: '旧怨' },
            { from: 'char_unknown_2', to: 'char_x', change: '警惕', type: 'rival', sentiment: 'negative', strength: 70 },
          ],
        },
      },
    ],
  }

  const result = buildChapterTimeline(index)
  assert.equal(result.relations.length, 3)

  // Chapter 1 relations must come before Chapter 2; intra-chapter order must be preserved
  const [rel1, rel2, rel3] = result.relations

  assert.equal(rel1.ordinal, 1)
  assert.equal(rel1.from, 'char_unknown_1')
  assert.equal(rel1.to, 'char_unknown_2')
  assert.equal(rel1.fromLabel, 'char_unknown_1')
  assert.equal(rel1.toLabel, 'char_unknown_2')
  assert.equal(rel1.change, '旧怨')
  assert.equal(rel1.type, null)
  assert.equal(rel1.sentiment, null)
  assert.equal(rel1.strength, null)

  assert.equal(rel2.ordinal, 1)
  assert.equal(rel2.from, 'char_unknown_2')
  assert.equal(rel2.to, 'char_x')
  assert.equal(rel2.fromLabel, 'char_unknown_2')
  assert.equal(rel2.toLabel, '示例主角')
  assert.equal(rel2.change, '警惕')
  assert.equal(rel2.type, 'rival')
  assert.equal(rel2.sentiment, 'negative')
  assert.equal(rel2.strength, 70)

  assert.equal(rel3.ordinal, 2)
  assert.equal(rel3.from, 'char_x')
  assert.equal(rel3.to, 'char_unknown_1')
  assert.equal(rel3.fromLabel, '示例主角')
  assert.equal(rel3.toLabel, 'char_unknown_1')
  assert.equal(rel3.change, '初次相遇')
})

test('Rule 3: relation label is formatted strictly as fromLabel + " · " + toLabel', async () => {
  const { buildChapterTimeline } = await loadTimelineScope()
  const index = {
    entities: {
      e1: { id: 'e1', name: '示例主角' },
      e2: { id: 'e2', name: '示例乙' },
    },
    chapters: [
      {
        ordinal: 1,
        story_events: {
          relationship_changes: [
            { from: 'e1', to: 'e2', change: '结盟' },
          ],
        },
      },
    ],
  }

  const result = buildChapterTimeline(index)
  assert.equal(result.relations.length, 1)
  assert.equal(result.relations[0].label, '示例主角 · 示例乙')
})

test('Rule 4: threads are ordered by first appearance ordinal then threadId, and markers sorted by ordinal', async () => {
  const { buildChapterTimeline } = await loadTimelineScope()
  const index = {
    threads: [
      { id: 'th_b', title: '线索B', priority: 'high', state: 'active' },
      { id: 'th_a', title: '线索A', priority: 'medium', state: 'active' },
      { id: 'th_c', title: '线索C', priority: 'low', state: 'resolved' },
    ],
    chapters: [
      {
        ordinal: 1,
        title: '第1章',
        story_events: {
          foreshadowing: [
            // th_b appears first in array in chapter 1, but th_a also first appears in chapter 1
            { thread_id: 'th_b', action: 'plant', description: '埋设B' },
            { thread_id: 'th_a', action: 'plant', description: '埋设A' },
          ],
        },
      },
      {
        ordinal: 2,
        title: '第2章',
        story_events: {
          foreshadowing: [
            // th_c first appears in chapter 2
            { thread_id: 'th_c', action: 'plant', description: '埋设C' },
          ],
        },
      },
      {
        ordinal: 3,
        title: '第3章',
        story_events: {
          foreshadowing: [
            { thread_id: 'th_a', action: 'advance', description: '推进A' },
            { thread_id: 'th_b', action: 'resolve', description: '回收B' },
          ],
        },
      },
    ],
  }

  const result = buildChapterTimeline(index)
  assert.equal(result.threads.length, 3)

  // Chapter 1 first appearances are th_a and th_b; sorted by threadId: th_a before th_b
  // Chapter 2 first appearance is th_c
  assert.equal(result.threads[0].threadId, 'th_a')
  assert.equal(result.threads[0].label, '线索A')
  assert.deepEqual(result.threads[0].markers, [
    { ordinal: 1, action: 'plant', description: '埋设A' },
    { ordinal: 3, action: 'advance', description: '推进A' },
  ])

  assert.equal(result.threads[1].threadId, 'th_b')
  assert.equal(result.threads[1].label, '线索B')
  assert.deepEqual(result.threads[1].markers, [
    { ordinal: 1, action: 'plant', description: '埋设B' },
    { ordinal: 3, action: 'resolve', description: '回收B' },
  ])

  assert.equal(result.threads[2].threadId, 'th_c')
  assert.equal(result.threads[2].label, '线索C')
  assert.deepEqual(result.threads[2].markers, [
    { ordinal: 2, action: 'plant', description: '埋设C' },
  ])
})

test('Rule 5: multiple actions for same thread in same chapter retain single marker with latest description', async () => {
  const { buildChapterTimeline } = await loadTimelineScope()
  const index = {
    threads: [
      { id: 'th_duel', title: '决战伏线' },
    ],
    chapters: [
      {
        ordinal: 5,
        title: '第5章',
        story_events: {
          foreshadowing: [
            { thread_id: 'th_duel', action: 'plant', description: '最初埋伏' },
            { thread_id: 'th_duel', action: 'escalate', description: '同章末尾升级' },
          ],
        },
      },
    ],
  }

  const result = buildChapterTimeline(index)
  assert.equal(result.threads.length, 1)
  const duelThread = result.threads[0]
  assert.equal(duelThread.markers.length, 1)
  assert.deepEqual(duelThread.markers[0], {
    ordinal: 5,
    action: 'escalate',
    description: '同章末尾升级',
  })
})

test('Rule 6: unregistered threadId outputs fallback label and null priority/state', async () => {
  const { buildChapterTimeline } = await loadTimelineScope()
  const index = {
    threads: [], // No registered threads
    chapters: [
      {
        ordinal: 1,
        title: '第1章',
        story_events: {
          foreshadowing: [
            { thread_id: 'th_ghost', action: 'plant', description: '未登记神秘线索' },
          ],
        },
      },
    ],
  }

  const result = buildChapterTimeline(index)
  assert.equal(result.threads.length, 1)
  const th = result.threads[0]
  assert.equal(th.threadId, 'th_ghost')
  assert.equal(th.label, 'th_ghost')
  assert.equal(th.priority, null)
  assert.equal(th.state, null)
  assert.deepEqual(th.markers, [
    { ordinal: 1, action: 'plant', description: '未登记神秘线索' },
  ])
})

test('Rule 7: null index or missing chapters returns empty arrays and unavailable reason', async () => {
  const { buildChapterTimeline } = await loadTimelineScope()

  const checkEmptyAndUnavailable = (res) => {
    assert.deepEqual(res.chapters, [])
    assert.deepEqual(res.relations, [])
    assert.deepEqual(res.threads, [])
    assert.ok(res.unavailable && typeof res.unavailable.reason === 'string' && res.unavailable.reason.length > 0)
    assert.ok(res.unavailable && typeof res.unavailable.howToComplete === 'string' && res.unavailable.howToComplete.length > 0)
  }

  checkEmptyAndUnavailable(buildChapterTimeline(null))
  checkEmptyAndUnavailable(buildChapterTimeline(undefined))
  checkEmptyAndUnavailable(buildChapterTimeline({}))
  checkEmptyAndUnavailable(buildChapterTimeline({ chapters: null }))
  checkEmptyAndUnavailable(buildChapterTimeline({ chapters: 'not an array' }))
})

test('Rule 8: completeness blocking item sets unavailable while data is still computed', async () => {
  const { buildChapterTimeline } = await loadTimelineScope()
  const index = {
    completeness: {
      items: [
        {
          present: false,
          blocks: ['timeline'],
          reason: '章节事件索引未就绪。',
          howToComplete: '请先运行章节事件提取。',
        },
      ],
    },
    chapters: [
      {
        ordinal: 1,
        title: '第1章',
        story_events: {
          relationship_changes: [{ from: 'c1', to: 'c2', change: '碰撞' }],
          foreshadowing: [{ thread_id: 't1', action: 'plant', description: '埋设' }],
        },
      },
    ],
  }

  const result = buildChapterTimeline(index)
  assert.deepEqual(result.unavailable, {
    reason: '章节事件索引未就绪。',
    howToComplete: '请先运行章节事件提取。',
  })
  // Data projection still computes as normal
  assert.equal(result.chapters.length, 1)
  assert.equal(result.relations.length, 1)
  assert.equal(result.threads.length, 1)

  // Also test default fallback when reason/howToComplete are missing on blocked item
  const indexFallback = {
    completeness: {
      items: [
        { present: false, blocks: ['timeline'] },
      ],
    },
    chapters: [{ ordinal: 1, title: '第1章' }],
  }
  const resultFallback = buildChapterTimeline(indexFallback)
  assert.ok(resultFallback.unavailable && typeof resultFallback.unavailable.reason === 'string')
  assert.ok(resultFallback.unavailable && typeof resultFallback.unavailable.howToComplete === 'string')
})

test('Rule 9: chapters present with no relations and no foreshadowing yields empty arrays and null unavailable (dedicated test)', async () => {
  const { buildChapterTimeline } = await loadTimelineScope()
  const index = {
    chapters: [
      { ordinal: 1, title: '第一章 宁静', path: '01.md', story_events: { relationship_changes: [], foreshadowing: [] } },
      { ordinal: 2, title: '第二章 平淡', path: '02.md' },
    ],
  }

  const result = buildChapterTimeline(index)
  assert.equal(result.unavailable, null, 'empty data is not unavailable')
  assert.equal(result.chapters.length, 2)
  assert.deepEqual(result.relations, [])
  assert.deepEqual(result.threads, [])
})

test('timelineActionMark maps 5 action stages and falls back to circle', async () => {
  const { timelineActionMark } = await loadTimelineScope()
  assert.equal(timelineActionMark('plant'), '○')
  assert.equal(timelineActionMark('advance'), '◇')
  assert.equal(timelineActionMark('escalate'), '◆')
  assert.equal(timelineActionMark('trigger'), '●')
  assert.equal(timelineActionMark('resolve'), '★')

  // Unknown values fallback to circle
  assert.equal(timelineActionMark('unknown'), '○')
  assert.equal(timelineActionMark(''), '○')
  assert.equal(timelineActionMark(null), '○')
  assert.equal(timelineActionMark(undefined), '○')
})

test('timelineActionLabel maps 5 action stages to Chinese and falls back to original string', async () => {
  const { timelineActionLabel } = await loadTimelineScope()
  assert.equal(timelineActionLabel('plant'), '埋设')
  assert.equal(timelineActionLabel('advance'), '推进')
  assert.equal(timelineActionLabel('escalate'), '升级')
  assert.equal(timelineActionLabel('trigger'), '触发')
  assert.equal(timelineActionLabel('resolve'), '回收')

  // Unknown values fallback to original string
  assert.equal(timelineActionLabel('custom_action'), 'custom_action')
  assert.equal(timelineActionLabel('something_else'), 'something_else')
})
