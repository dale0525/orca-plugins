/**
 * Chapter lifecycle tests ("章节 CRUD").
 *
 * The load-bearing assertions are that `id` never moves when `ordinal` does, and
 * that a deleted id is never handed out again.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DELETE_STATUS,
  allocateChapterId,
  buildChapterFrontmatter,
  chapterPathFor,
  orderByVolumes,
  orderChapters,
  parseAllocationHistory,
  planCompactOrdinals,
  planCreateChapter,
  planDeleteChapter,
  planMoveChapters,
  planReorderChapters,
  serializeAllocationRecord,
} from '../../../plugins/novel-workbench/runtime/core/src/story-chapters.mjs'
import { validateRecord } from '../../../plugins/novel-workbench/runtime/core/src/story-validate.mjs'

/** Build a chapter record the way the index will hand it to the planner. */
function chapter(id, ordinal, extra = {}) {
  return {
    id,
    ordinal,
    volume_id: extra.volume_id ?? null,
    title: extra.title ?? id,
    path: `01_novel/chapters/${id}_${extra.title ?? id}.md`,
    frontmatter: { schema: 'novel.chapter.v2', id, ordinal, title: extra.title ?? id, summary_status: 'reviewed' },
    body: extra.body ?? `\n# ${id}\n\n正文。\n`,
    ...extra,
  }
}

test('allocation follows max+1 for a fresh work', () => {
  const allocation = allocateChapterId({ aliveIds: [] })
  assert.equal(allocation.id, 'chapter_001')
  assert.equal(allocation.ordinal, 1)

  const second = allocateChapterId({ aliveIds: ['chapter_001', 'chapter_002'] })
  assert.equal(second.id, 'chapter_003')
})

test('a deleted chapter id is never reissued, even when it was the highest', () => {
  // Alive ids after deleting chapter_003: max survivor is 002, but 003 was
  // already handed out, so the next id must be 004.
  const history = [
    { id: 'chapter_001', event: 'created' },
    { id: 'chapter_002', event: 'created' },
    { id: 'chapter_003', event: 'created' },
    { id: 'chapter_003', event: 'deleted' },
  ]
  const allocation = allocateChapterId({ aliveIds: ['chapter_001', 'chapter_002'], allocationHistory: history })
  assert.equal(allocation.id, 'chapter_004')
  assert.equal(allocation.watermark, 3)
})

test('allocation history survives a cache wipe because it is a versioned audit file', () => {
  const text = [
    serializeAllocationRecord({ id: 'chapter_001', event: 'created' }).trim(),
    'not json at all',
    serializeAllocationRecord({ id: 'chapter_005', event: 'deleted' }).trim(),
  ].join('\n')
  const parsed = parseAllocationHistory(text)
  assert.deepEqual(parsed.map((r) => r.id), ['chapter_001', 'chapter_005'], 'a damaged line is skipped, not fatal')
  assert.equal(allocateChapterId({ aliveIds: [], allocationHistory: parsed }).id, 'chapter_006')
})

test('an empty or missing allocation history is not an error', () => {
  assert.deepEqual(parseAllocationHistory(''), [])
  assert.deepEqual(parseAllocationHistory(undefined), [])
})

test('a created chapter is valid V2 with summary_status empty and ordinal = max + 1', () => {
  const existing = [chapter('chapter_001', 1), chapter('chapter_002', 2)]
  const plan = planCreateChapter({ chapters: existing, volumeId: 'vol_part_1', title: '高楼新令' })

  assert.equal(plan.allocation.id, 'chapter_003')
  assert.equal(plan.write.frontmatterData.ordinal, 3)
  assert.equal(plan.write.frontmatterData.volume_id, 'vol_part_1')
  assert.equal(plan.write.frontmatterData.summary_status, 'empty')
  assert.equal(plan.write.frontmatterData.summary, '')
  assert.deepEqual(Object.keys(plan.write.frontmatterData.story_events).sort(), [
    'character_state_changes', 'context', 'continuity_updates', 'domain_state',
    'entities_active', 'foreshadowing', 'locations_active', 'open_threads',
    'plot_notes', 'relationship_changes', 'resources_changed', 'state_changes',
  ].sort(), 'the new-chapter template keeps every story_events key with its empty type')
  assert.equal(plan.write.isNew, true)
  assert.equal(plan.write.path, '01_novel/chapters/chapter_003_高楼新令.md')

  const issues = validateRecord('chapter', plan.write.frontmatterData)
  assert.deepEqual(issues.filter((i) => i.severity === 'error'), [])
})

test('creating into a Flat work keeps volume_id null', () => {
  const plan = planCreateChapter({ chapters: [], title: '序章' })
  assert.equal(plan.write.frontmatterData.volume_id, null)
  assert.deepEqual(validateRecord('chapter', plan.write.frontmatterData), [])
})

test('reorder changes only ordinal; id, path and body are untouched', () => {
  const chapters = [chapter('chapter_001', 1), chapter('chapter_002', 2), chapter('chapter_003', 3)]
  const plan = planReorderChapters({
    chapters,
    chapterIds: ['chapter_003', 'chapter_001', 'chapter_002'],
  })

  assert.equal(plan.error, null)
  const byId = new Map(plan.writes.map((write) => [write.id, write]))
  assert.equal(byId.get('chapter_003').frontmatterData.ordinal, 1)
  assert.equal(byId.get('chapter_001').frontmatterData.ordinal, 2)
  assert.equal(byId.get('chapter_002').frontmatterData.ordinal, 3)

  for (const write of plan.writes) {
    assert.equal(write.frontmatterData.id, write.id, 'id is immutable across a reorder')
    assert.match(write.path, new RegExp(`${write.id}_`), 'the file name keeps the id prefix')
    assert.equal(write.body, chapters.find((c) => c.id === write.id).body, 'prose is carried through verbatim')
  }
  // A chapter whose ordinal did not move produces no write at all.
  assert.equal(plan.unchanged.length, 0)
})

test('reorder rejects an incomplete or unknown id list instead of guessing', () => {
  const chapters = [chapter('chapter_001', 1), chapter('chapter_002', 2)]

  const missing = planReorderChapters({ chapters, chapterIds: ['chapter_001'] })
  assert.match(missing.error, /必须恰好包含/)
  assert.deepEqual(missing.writes, [])

  const unknown = planReorderChapters({ chapters, chapterIds: ['chapter_001', 'chapter_999'] })
  assert.match(unknown.error, /未知章节/)

  const duplicated = planReorderChapters({ chapters, chapterIds: ['chapter_001', 'chapter_001'] })
  assert.match(duplicated.error, /必须恰好包含/)
})

test('reorder reports chapters it did not need to touch', () => {
  const chapters = [chapter('chapter_001', 1), chapter('chapter_002', 2), chapter('chapter_003', 3)]
  const plan = planReorderChapters({ chapters, chapterIds: ['chapter_002', 'chapter_001', 'chapter_003'] })
  assert.equal(plan.unchanged.includes('chapter_003'), true, 'the chapter that stays last is unchanged')
  assert.equal(plan.writes.some((write) => write.id === 'chapter_003'), false)
})

test('move renumbers the whole work so ordinals stay contiguous', () => {
  const chapters = [
    chapter('chapter_001', 1, { volume_id: 'vol_part_1' }),
    chapter('chapter_002', 2, { volume_id: 'vol_part_1' }),
    chapter('chapter_003', 3, { volume_id: 'vol_part_2' }),
  ]
  const volumes = [
    { id: 'vol_part_1', order: 1 },
    { id: 'vol_part_2', order: 2 },
  ]

  const plan = planMoveChapters({
    chapters,
    chapterIds: ['chapter_003'],
    volumeId: 'vol_part_1',
    volumes,
  })

  assert.equal(plan.error, null)
  const byId = new Map(plan.writes.map((write) => [write.id, write]))
  assert.equal(byId.get('chapter_003').frontmatterData.volume_id, 'vol_part_1')
  // vol_part_1 now holds 001, 002, 003 -> ordinals 1,2,3; part 2 is empty.
  assert.equal(byId.get('chapter_003').frontmatterData.ordinal, 3)
  assert.equal(byId.has('chapter_001'), false, 'unmoved chapters keep their ordinal and produce no write')

  const finalOrdinals = plan.order.map((id) => id)
  assert.deepEqual(finalOrdinals, ['chapter_001', 'chapter_002', 'chapter_003'])
})

test('volume membership outranks the previous reading order, so a move reorders', () => {
  // vol_a is declared before vol_b, but chapter_001 currently sits in vol_b
  // while chapter_002 sits in vol_a. Reading order must follow the blueprint's
  // volume order, so moving 002 into vol_a is what settles it.
  const chapters = [
    chapter('chapter_001', 1, { volume_id: 'vol_b' }),
    chapter('chapter_002', 2, { volume_id: 'vol_a' }),
  ]
  const volumes = [{ id: 'vol_a', order: 1 }, { id: 'vol_b', order: 2 }]
  const plan = planMoveChapters({ chapters, chapterIds: ['chapter_002'], volumeId: 'vol_a', volumes })

  assert.equal(plan.error, null)
  assert.deepEqual(plan.order, ['chapter_002', 'chapter_001'], 'vol_a precedes vol_b')
  const byId = new Map(plan.writes.map((write) => [write.id, write]))
  assert.equal(byId.get('chapter_002').frontmatterData.ordinal, 1)
  assert.equal(byId.get('chapter_001').frontmatterData.ordinal, 2)
  assert.equal(byId.get('chapter_002').frontmatterData.volume_id, 'vol_a')
})

test('moving a chapter to null puts it in the Draft Overflow area, last', () => {
  const chapters = [
    chapter('chapter_001', 1, { volume_id: 'vol_part_1' }),
    chapter('chapter_002', 2, { volume_id: 'vol_part_1' }),
  ]
  const volumes = [{ id: 'vol_part_1', order: 1 }]
  const plan = planMoveChapters({ chapters, chapterIds: ['chapter_001'], volumeId: null, volumes })
  assert.deepEqual(plan.order, ['chapter_002', 'chapter_001'])
  const byId = new Map(plan.writes.map((write) => [write.id, write]))
  assert.equal(byId.get('chapter_001').frontmatterData.volume_id, null)
})

test('compact repair closes an ordinal gap created by an external delete', () => {
  // A file was removed in Finder, leaving 1 and 3.
  const chapters = [chapter('chapter_001', 1), chapter('chapter_003', 3)]
  const plan = planCompactOrdinals({ chapters })

  assert.equal(plan.writes.length, 1)
  assert.equal(plan.writes[0].id, 'chapter_003')
  assert.equal(plan.writes[0].frontmatterData.ordinal, 2, 'the survivor is renumbered, not re-identified')
  assert.equal(plan.writes[0].frontmatterData.id, 'chapter_003')
  assert.deepEqual(plan.unchanged, ['chapter_001'])
})

test('compact is a no-op on an already contiguous work', () => {
  const chapters = [chapter('chapter_001', 1), chapter('chapter_002', 2)]
  const plan = planCompactOrdinals({ chapters })
  assert.deepEqual(plan.writes, [])
  assert.deepEqual(plan.unchanged, ['chapter_001', 'chapter_002'])
})

test('compact orders by existing ordinal, not by id', () => {
  const chapters = [chapter('chapter_010', 1), chapter('chapter_002', 2), chapter('chapter_007', 4)]
  const plan = planCompactOrdinals({ chapters })
  const assigned = plan.writes.map((write) => [write.id, write.frontmatterData.ordinal])
  assert.deepEqual(assigned, [['chapter_007', 3]])
})

test('delete of an unreferenced chapter compacts the survivors in the same batch', () => {
  const chapters = [chapter('chapter_001', 1), chapter('chapter_002', 2), chapter('chapter_003', 3)]
  const plan = planDeleteChapter({ chapters, chapterId: 'chapter_002' })

  assert.equal(plan.status, DELETE_STATUS.ok)
  assert.equal(plan.deleted.id, 'chapter_002')
  assert.equal(plan.deleted.path, '01_novel/chapters/chapter_002_chapter_002.md')
  // Same batch: the compact for chapter_003 ships with the delete.
  assert.equal(plan.writes.length, 1)
  assert.equal(plan.writes[0].id, 'chapter_003')
  assert.equal(plan.writes[0].frontmatterData.ordinal, 2)
})

test('delete of a referenced chapter demands confirmation and lists the scenes', () => {
  const chapters = [chapter('chapter_001', 1), chapter('chapter_002', 2)]
  const references = [{ scene_id: 'scene_ep01_003', role: 'primary', coverage: 'partial' }]

  const blocked = planDeleteChapter({ chapters, chapterId: 'chapter_002', references })
  assert.equal(blocked.status, DELETE_STATUS.needsConfirmation)
  assert.deepEqual(blocked.references, references)
  assert.equal(blocked.deleted, null, 'nothing is removed before confirmation')
  assert.deepEqual(blocked.writes, [])

  const confirmed = planDeleteChapter({ chapters, chapterId: 'chapter_002', references, confirmed: true })
  assert.equal(confirmed.status, DELETE_STATUS.ok)
  assert.equal(confirmed.deleted.id, 'chapter_002')
  // the scene keeps its value; the Ledger reports
  // dangling_adaptation_source. No scene file is ever rewritten here.
  assert.equal(confirmed.writes.every((write) => !String(write.path).includes('02_screenplay')), true)
})

test('delete of an unknown chapter is reported, not guessed at', () => {
  const plan = planDeleteChapter({ chapters: [chapter('chapter_001', 1)], chapterId: 'chapter_404' })
  assert.equal(plan.status, DELETE_STATUS.notFound)
  assert.equal(plan.deleted, null)
  assert.deepEqual(plan.writes, [])
})

test('deleting the highest chapter still yields a contiguous surviving set', () => {
  const chapters = [chapter('chapter_001', 1), chapter('chapter_002', 2), chapter('chapter_003', 3)]
  const plan = planDeleteChapter({ chapters, chapterId: 'chapter_003' })
  assert.equal(plan.deleted.id, 'chapter_003')
  assert.deepEqual(plan.writes, [], 'the survivors 1 and 2 are already contiguous')
})

test('chapter file names sanitize the title and keep the id as prefix', () => {
  assert.equal(chapterPathFor('chapter_001', '序章'), '01_novel/chapters/chapter_001_序章.md')
  assert.equal(chapterPathFor('chapter_009', 'a/b:c'), '01_novel/chapters/chapter_009_a_b_c.md')
})

test('orderChapters is deterministic even with duplicate ordinals', () => {
  const chapters = [chapter('chapter_002', 1), chapter('chapter_001', 1)]
  assert.deepEqual(orderChapters(chapters).map((c) => c.id), ['chapter_001', 'chapter_002'])
})

test('orderByVolumes puts the unassigned Draft Overflow bucket last', () => {
  const chapters = [
    chapter('chapter_001', 1, { volume_id: null }),
    chapter('chapter_002', 2, { volume_id: 'vol_b' }),
    chapter('chapter_003', 3, { volume_id: 'vol_a' }),
  ]
  const volumes = [{ id: 'vol_a', order: 1 }, { id: 'vol_b', order: 2 }]
  assert.deepEqual(
    orderByVolumes({ chapters, volumes }).map((c) => c.id),
    ['chapter_003', 'chapter_002', 'chapter_001'],
  )
})

test('built frontmatter is the canonical V2 template', () => {
  const frontmatter = buildChapterFrontmatter({ id: 'chapter_001', ordinal: 1, volumeId: null, title: '序章' })
  assert.deepEqual(frontmatter, {
    schema: 'novel.chapter.v2',
    id: 'chapter_001',
    ordinal: 1,
    volume_id: null,
    title: '序章',
    word_count: 0,
    summary: '',
    summary_status: 'empty',
    follow_goal: '',
    story_events: {
      entities_active: [], locations_active: [], state_changes: [],
      character_state_changes: {}, relationship_changes: [], domain_state: {},
      resources_changed: [], open_threads: [], continuity_updates: [],
      foreshadowing: [], plot_notes: [], context: '',
    },
  })
})
