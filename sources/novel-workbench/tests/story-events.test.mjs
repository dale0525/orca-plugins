/**
 * Outline-event projection tests.
 *
 * The outline declares events as plain sentences and each one's prose lives in its
 * own file. Nothing on disk links the two, so this module is the only place that
 * decides which file belongs to which sentence — and the whole point of the
 * contract is that it must never decide *silently*. A file whose stored sentence
 * no longer appears in its unit is reported as 待重新挂接; a directory that names no
 * declared unit is reported as an orphan. Both are surfaced, never repaired.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SCHEMA_IDS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import {
  EVENT_STATUS,
  buildUnitProse,
  eventFilePath,
  nextEventOrdinal,
  projectOutlineEvents,
} from '../../../plugins/novel-workbench/runtime/core/src/story-events.mjs'

const UNITS = [
  {
    id: 'unit_v01_u01',
    volume_id: 'vol_01',
    order: 1,
    title: '交接日',
    summary: '他决定抽身。',
    events: ['他拒绝继续背锅。', '他保留了证据。'],
  },
  {
    id: 'unit_v01_u02',
    volume_id: 'vol_01',
    order: 2,
    title: '雨夜',
    summary: '雨里的一场谈话。',
    events: ['他在雨里站了很久。'],
  },
]

/** One event file record as `loadWork` would produce it. */
function eventFile(unitId, ordinal, outlineText, body = '正文。') {
  return {
    path: eventFilePath(unitId, ordinal),
    unit_id: unitId,
    ordinal,
    outline_text: outlineText,
    word_count: 0,
    body,
  }
}

test('the event file path is derived from the unit id and a padded ordinal', () => {
  assert.equal(eventFilePath('unit_v01_u01', 1), '01_novel/events/unit_v01_u01/001.md')
  assert.equal(eventFilePath('unit_v01_u01', 220), '01_novel/events/unit_v01_u01/220.md')
  // The padding is a sort aid, not a limit: a unit past 999 keeps its own number.
  assert.equal(eventFilePath('unit_v01_u01', 1000), '01_novel/events/unit_v01_u01/1000.md')
})

test('an event carries the consequences its writer declared', () => {
  // The reference panel must not depend on the author remembering to type an inline
  // marker: the writing seat is handed one event and asked what it moved, and that
  // declaration is what the panel reads. It rides the same twelve-key type a chapter
  // carries, so the panel has one shape to render whichever document supplied it.
  const declared = {
    foreshadowing: [{ thread_id: 'fs_x', action: 'plant' }],
    relationship_changes: [{ from: 'char_a', to: 'char_b', change: '决裂', type: 'opposes' }],
    entities_active: ['char_a'],
  }
  const withDeclaration = projectOutlineEvents({
    units: UNITS,
    files: [{ ...eventFile('unit_v01_u01', 1, '他拒绝继续背锅。', '雨没有停。'), story_events: declared }],
  })
  const row = withDeclaration.units.find((entry) => entry.id === 'unit_v01_u01').events[0]
  assert.deepEqual(row.story_events, declared, 'the declaration reaches the projection intact')

  // An event written before the field existed declares nothing and must still project:
  // its prose's markers are the only record of what it touched.
  const withoutDeclaration = projectOutlineEvents({
    units: UNITS,
    files: [eventFile('unit_v01_u01', 1, '他拒绝继续背锅。', '雨没有停。')],
  })
  const bare = withoutDeclaration.units.find((entry) => entry.id === 'unit_v01_u01').events[0]
  assert.equal(bare.story_events, undefined, 'an undeclared event carries no empty block')
  assert.equal(bare.status, EVENT_STATUS.written, 'and is still a written event')
})

test('every declared event is listed, written or not, in outline order', () => {
  const projection = projectOutlineEvents({
    units: UNITS,
    files: [eventFile('unit_v01_u01', 1, '他拒绝继续背锅。', '雨没有停。')],
  })

  const unit = projection.units.find((entry) => entry.id === 'unit_v01_u01')
  assert.equal(unit.events.length, 2)
  assert.equal(unit.events[0].outline_text, '他拒绝继续背锅。')
  assert.equal(unit.events[0].status, EVENT_STATUS.written)
  assert.equal(unit.events[0].path, '01_novel/events/unit_v01_u01/001.md')
  assert.equal(unit.events[0].word_count, 0)
  // An event with no file yet is the normal starting state, not an error. It still
  // carries the address its prose will be created at — otherwise clicking it could
  // not start anything — allocated above every ordinal the unit already uses.
  assert.equal(unit.events[1].status, EVENT_STATUS.missing)
  assert.equal(unit.events[1].path, '01_novel/events/unit_v01_u01/002.md')
  assert.equal(unit.events[1].ordinal, 2)
  assert.equal(unit.events[1].outline_text, '他保留了证据。')
})

test('two unwritten events in one unit are planned onto distinct files', () => {
  const projection = projectOutlineEvents({
    units: [{ ...UNITS[0], events: ['甲。', '乙。', '丙。'] }],
    files: [eventFile('unit_v01_u01', 1, '甲。')],
  })
  const unit = projection.units[0]
  const planned = unit.events.filter((event) => event.status === EVENT_STATUS.missing)
  assert.deepEqual(planned.map((event) => event.ordinal), [2, 3])
  assert.equal(new Set(planned.map((event) => event.path)).size, 2, 'each planned file is its own')
})

test('binding is by the stored sentence, not by the ordinal', () => {
  // The file sits at ordinal 2 while its sentence is now the unit's first event:
  // an insert above it shifted every later position. Position-binding would
  // re-point this prose at 「他保留了证据。」 with nothing to show for it.
  const projection = projectOutlineEvents({
    units: [
      { ...UNITS[0], events: ['新插进来的一件事。', '他拒绝继续背锅。', '他保留了证据。'] },
    ],
    files: [eventFile('unit_v01_u01', 2, '他拒绝继续背锅。')],
  })

  const unit = projection.units[0]
  assert.equal(unit.events[1].outline_text, '他拒绝继续背锅。')
  assert.equal(unit.events[1].status, EVENT_STATUS.written)
  assert.equal(unit.events[1].ordinal, 2, 'the file keeps the ordinal it was allocated')
  // The inserted sentence has no prose, and that is visible rather than covered.
  assert.equal(unit.events[0].status, EVENT_STATUS.missing)
})

test('a file whose sentence left the outline is reported as 待重新挂接, never rebound', () => {
  const projection = projectOutlineEvents({
    units: [{ ...UNITS[0], events: ['改写后的一句话。', '他保留了证据。'] }],
    files: [eventFile('unit_v01_u01', 1, '他拒绝继续背锅。')],
  })

  const unit = projection.units[0]
  // The rewritten sentence is unwritten: the file must NOT be claimed for it.
  assert.equal(unit.events[0].outline_text, '改写后的一句话。')
  assert.equal(unit.events[0].status, EVENT_STATUS.missing)

  assert.equal(unit.unbound.length, 1)
  assert.equal(unit.unbound[0].outline_text, '他拒绝继续背锅。')
  assert.equal(unit.unbound[0].path, '01_novel/events/unit_v01_u01/001.md')
})

test('a directory that names no declared unit is reported as an orphan', () => {
  const projection = projectOutlineEvents({
    units: UNITS,
    files: [eventFile('unit_v99_u01', 1, '某个事件的正文。')],
  })

  assert.equal(projection.orphan_units.length, 1)
  assert.equal(projection.orphan_units[0].unit_id, 'unit_v99_u01')
  assert.equal(projection.orphan_units[0].files.length, 1)
  // An orphan is reported, never attached to a unit that happens to exist.
  assert.equal(projection.units.every((unit) => unit.unbound.length === 0), true)
})

test('next_ordinal is max+1 within the unit and never reuses a freed number', () => {
  const files = [
    eventFile('unit_v01_u01', 1, 'a'),
    eventFile('unit_v01_u01', 3, 'c'),
  ]
  // 2 is free, but reusing it would make an old link or note point at new prose.
  assert.equal(nextEventOrdinal(files, 'unit_v01_u01'), 4)
  assert.equal(nextEventOrdinal([], 'unit_v01_u01'), 1)
  // Another unit's files do not affect this unit's allocation.
  assert.equal(nextEventOrdinal([eventFile('unit_v01_u02', 7, 'x')], 'unit_v01_u01'), 1)
})

test('unit prose concatenates its events in outline order, labelled and clickable', () => {
  const files = [
    eventFile('unit_v01_u01', 1, '他拒绝继续背锅。', '雨没有停。'),
    eventFile('unit_v01_u01', 2, '他保留了证据。', '他把回执折好。'),
  ]
  const projection = projectOutlineEvents({ units: UNITS, files })

  const blocks = buildUnitProse(projection.units[0], files)
  assert.deepEqual(blocks.map((block) => block.ordinal), [1, 2])
  assert.deepEqual(blocks.map((block) => block.outline_text), ['他拒绝继续背锅。', '他保留了证据。'])
  assert.deepEqual(blocks.map((block) => block.body), ['雨没有停。', '他把回执折好。'])
  assert.equal(blocks[0].path, '01_novel/events/unit_v01_u01/001.md')
  // An unwritten event still occupies its place: the unit's shape comes from the
  // outline, not from which parts happen to be written.
  const partialFiles = [eventFile('unit_v01_u01', 1, '他拒绝继续背锅。', '雨没有停。')]
  const partial = buildUnitProse(
    projectOutlineEvents({ units: UNITS, files: partialFiles }).units[0],
    partialFiles,
  )
  assert.equal(partial.length, 2)
  assert.equal(partial[1].body, '')
  assert.equal(partial[1].status, EVENT_STATUS.missing)
})

test('the projection counts what is written without inventing a unit file', () => {
  const projection = projectOutlineEvents({
    units: UNITS,
    files: [
      eventFile('unit_v01_u01', 1, '他拒绝继续背锅。', '一二三'),
      eventFile('unit_v01_u01', 2, '他保留了证据。', '四五六'),
    ],
  })
  assert.equal(projection.event_count, 3)
  assert.equal(projection.written_count, 2)
  // A unit's prose is derived, so it is never a file of its own.
  assert.equal(Object.prototype.hasOwnProperty.call(projection.units[0], 'path'), false)
})

test('the schema id travels with the projection so the client never hardcodes it', () => {
  const projection = projectOutlineEvents({ units: UNITS, files: [] })
  assert.equal(projection.schema_id, SCHEMA_IDS.event)
})
