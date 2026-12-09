/**
 * Story Ledger tests.
 *
 * The critical properties are determinism (delete the cache, rebuild, get the
 * same projection) and the two-level fingerprint contract.
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { STORY_EVENT_KEYS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import {
  LEDGER_BUILDER_VERSION,
  LEDGER_SCHEMA_VERSION,
  buildLedger,
  computeFastSignature,
  computeSignature,
  ledgerFreshness,
  needsCompletionFor,
  projectionsEqual,
  projectStoryEvents,
  projectAdaptations,
  projectRelationStates,
  projectThreads,
  readLedgerCache,
  serializeBuild,
  statFiles,
  writeJsonAtomic,
} from '../../../plugins/novel-workbench/runtime/core/src/story-ledger.mjs'

function chapter(id, ordinal, extra = {}) {
  return {
    id,
    ordinal,
    volume_id: extra.volume_id ?? null,
    title: extra.title ?? id,
    word_count: extra.word_count ?? 100,
    summary: extra.summary ?? '',
    summary_status: extra.summary_status ?? 'empty',
    follow_goal: '',
    story_events: extra.story_events ?? {},
  }
}

function baseSnapshot(extra = {}) {
  return {
    projectPath: 'works/demo',
    book: { schema: 'novel.book.v2', title: '演示', premise: '', genre: '', audience: '' },
    world: { schema: 'novel.world.v2', rules: [{ id: 'rule_a', statement: '法则', category: 'physics_and_magic' }] },
    entities: [
      { id: 'char_a', type: 'character', name: '甲', aliases: ['阿甲'], profile: {} },
      { id: 'loc_a', type: 'location', name: '甲地', world_scope: 'modern', description: '' },
    ],
    relations: { schema: 'novel.relations.v2', relations: [{ id: 'rel_a', from: 'char_a', to: 'loc_a', type: 'base_at' }] },
    foreshadowing: [{ id: 'fs_a', title: '线索甲', description: '描述' }],
    blueprint: { schema: 'novel.blueprint.v2', volumes: [{ id: 'vol_a', order: 1, status: 'active', title: '卷一' }] },
    chapters: [chapter('chapter_001', 1, { volume_id: 'vol_a', summary: '摘要', summary_status: 'reviewed' })],
    scenes: [],
    sourceFingerprint: 'fp-1',
    fastSignature: 'fast-1',
    builtAt: '2024-01-01T00:00:00.000Z',
    ...extra,
  }
}

test('the ledger carries the envelope', () => {
  const ledger = buildLedger(baseSnapshot())
  assert.equal(ledger.schema_version, LEDGER_SCHEMA_VERSION)
  assert.equal(ledger.builder_version, LEDGER_BUILDER_VERSION)
  assert.equal(ledger.source_fingerprint, 'fp-1')
  assert.equal(ledger.built_at, '2024-01-01T00:00:00.000Z')
  for (const key of ['entities', 'threads', 'chapter_projection', 'reverse_adaptation_index', 'statistics']) {
    assert.ok(Object.prototype.hasOwnProperty.call(ledger, key), `ledger must expose ${key}`)
  }
})

test('rebuilding after deleting the cache reproduces the same projection', () => {
  const snapshot = baseSnapshot()
  const first = buildLedger(snapshot)
  const rebuilt = buildLedger({ ...snapshot, builtAt: '2030-12-31T23:59:59.000Z' })
  assert.equal(projectionsEqual(first, rebuilt), true, 'only the timestamp may differ')
  assert.notEqual(first.built_at, rebuilt.built_at)
})

test('buildLedger output is stable across key-insertion order of its inputs', () => {
  const entities = [
    { id: 'char_b', type: 'character', name: '乙' },
    { id: 'char_a', type: 'character', name: '甲' },
  ]
  const left = buildLedger(baseSnapshot({ entities }))
  const right = buildLedger(baseSnapshot({ entities: [...entities].reverse() }))
  assert.deepEqual(Object.keys(left.entities), ['char_a', 'char_b'], 'projection keys are sorted')
  assert.equal(projectionsEqual(left, right), true)
})

test('the five-step lifecycle projects forward, and a jump resolves without complaint', () => {
  const definitions = new Map([['fs_a', { id: 'fs_a', title: '线索甲' }]])
  const chapters = [
    chapter('chapter_001', 1, { story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'plant' }] } }),
    chapter('chapter_002', 2, { story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'advance' }] } }),
    chapter('chapter_003', 3, { story_events: {} }),
    chapter('chapter_004', 4, { story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'resolve' }] } }),
  ]
  const threads = projectThreads(chapters, definitions)
  const thread = threads.get('fs_a')
  assert.equal(thread.state, 'resolved')
  assert.equal(thread.first_planted_chapter, 'chapter_001')
  assert.equal(thread.last_advanced_chapter, 'chapter_004')
  assert.equal(thread.dormant_chapters, 0, 'the last event is on the final chapter')
  assert.equal(thread.event_count, 3)

  // Immediate local sub-thread: plant -> resolve is legal and silent.
  const jump = projectThreads(
    [chapter('chapter_001', 1, { story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'plant' }] } }),
     chapter('chapter_002', 2, { story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'resolve' }] } })],
    definitions,
  )
  assert.equal(jump.get('fs_a').state, 'resolved')
})

test('an event carries the thread movement, not only a chapter', () => {
  // Prose is stored one file per event and a chapter is cut from it afterwards, so
  // the record that a thread moved is written on the event. Reading only chapters
  // reported every migrated thread as never planted, and the difference between
  // "not written yet" and "written but invisible" was indistinguishable.
  const definitions = new Map([['fs_a', { id: 'fs_a', title: '线索甲' }]])
  const ledger = buildLedger(baseSnapshot({
    chapters: [],
    units: [{ id: 'unit_a', volume_id: 'vol_a', order: 1, title: '单元一' }],
    events: [
      { unit_id: 'unit_a', ordinal: 1, path: '01_novel/events/unit_a/001.md', story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'plant', description: '埋下' }] } },
      { unit_id: 'unit_a', ordinal: 2, path: '01_novel/events/unit_a/002.md', story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'advance' }] } },
    ],
  }))
  const thread = ledger.threads.fs_a
  assert.equal(thread.state, 'advancing')
  assert.equal(thread.first_planted_chapter, '01_novel/events/unit_a/001.md')
  assert.equal(thread.last_advanced_chapter, '01_novel/events/unit_a/002.md')
  assert.equal(thread.event_count, 2)
  assert.equal(ledger.diagnostics.unplanted_undeclared.includes('fs_a'), false)
})

test('events sort by volume, then unit, then their own ordinal', () => {
  // The event carries no chapter number, so the reading position is the triple
  // (volume order, unit order, event ordinal). Flattening it keeps a single
  // comparable number without pretending the event is a chapter.
  const definitions = new Map([['fs_a', { id: 'fs_a', title: '线索甲' }]])
  const ledger = buildLedger(baseSnapshot({
    chapters: [],
    blueprint: { schema: 'novel.blueprint.v2', volumes: [
      { id: 'vol_a', order: 1, status: 'active', title: '卷一' },
      { id: 'vol_b', order: 2, status: 'planned', title: '卷二' },
    ] },
    units: [
      { id: 'unit_b', volume_id: 'vol_b', order: 1, title: '卷二单元一' },
      { id: 'unit_a', volume_id: 'vol_a', order: 2, title: '卷一单元二' },
    ],
    events: [
      { unit_id: 'unit_b', ordinal: 1, path: '01_novel/events/unit_b/001.md', story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'plant' }] } },
      { unit_id: 'unit_a', ordinal: 1, path: '01_novel/events/unit_a/001.md', story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'escalate' }] } },
    ],
  }))
  const thread = ledger.threads.fs_a
  // The files are listed volume two first, so a projection that trusted the array
  // order would report the volume-one escalation as happening before the
  // volume-two plant. Reading order puts volume one first regardless.
  assert.equal(thread.events[0].chapter_id, '01_novel/events/unit_a/001.md', 'volume one sorts first')
  assert.equal(thread.events[1].chapter_id, '01_novel/events/unit_b/001.md')
  assert.equal(thread.first_planted_chapter, '01_novel/events/unit_b/001.md')
  assert.equal(thread.last_advanced_chapter, '01_novel/events/unit_b/001.md', 'the plant is the later event')
})

test('a state change names its subject, so one thing has a history', () => {
  // Before `subject`, a state change was a statement with no owner: the prose could
  // say a sword broke, and nothing could answer "what happened to this sword".
  const ledger = buildLedger(baseSnapshot({
    entities: [
      { id: 'char_a', type: 'character', name: '甲' },
      { id: 'item_sword', type: 'item', name: '断剑', status: 'active' },
    ],
    chapters: [
      chapter('chapter_001', 1, {
        story_events: { state_changes: [
          { id: 'state_sword_found', text: '剑冢拾得', subject: 'item_sword' },
          { id: 'state_unowned', text: '没有指明对象' },
        ] },
      }),
      chapter('chapter_002', 2, {
        story_events: { state_changes: [{ id: 'state_sword_broken', text: '剑身折断', subject: 'item_sword' }] },
      }),
    ],
  }))

  const state = ledger.entity_states.item_sword
  assert.ok(state, 'the named entity has a state history')
  assert.equal(state.changes.length, 2, 'both changes are recorded, in reading order')
  assert.deepEqual(state.changes.map((change) => change.id), ['state_sword_found', 'state_sword_broken'])
  assert.equal(state.latest.id, 'state_sword_broken', 'the latest change is the current state')
  assert.equal(state.latest.where, '第 2 章', 'each change says where it happened')
  // A change that names no entity cannot be attributed to one, and is not guessed at.
  assert.equal(Object.prototype.hasOwnProperty.call(ledger.entity_states, ''), false)
  assert.equal(Object.keys(ledger.entity_states).length, 1)
})

test('the older character channel lands in the same history as the newer one', () => {
  // `character_state_changes` predates `subject`: it is a `{character id: sentence}`
  // map, so it names its character in the KEY rather than in a field. Two channels
  // that both say what happened to a person would otherwise give one person two
  // histories, and the record page could only ever show one of them.
  const ledger = buildLedger(baseSnapshot({
    entities: [{ id: 'char_a', type: 'character', name: '甲' }],
    chapters: [
      chapter('chapter_001', 1, {
        story_events: {
          state_changes: [{ id: 'state_resolved', text: '决意清算', subject: 'char_a' }],
          character_state_changes: { char_a: '辞去职务' },
        },
      }),
      chapter('chapter_002', 2, {
        story_events: { character_state_changes: { char_a: '与旧友决裂' } },
      }),
    ],
  }))

  const state = ledger.entity_states.char_a
  assert.ok(state, 'the character has one history, not two')
  assert.deepEqual(state.changes.map((change) => change.text), ['决意清算', '辞去职务', '与旧友决裂'])
  assert.equal(state.latest.text, '与旧友决裂')
  // A row written through the map channel has no id of its own, so the row still
  // needs one: the seat it happened at is unique, and a reader keys on that.
  assert.equal(state.changes[1].id, 'chapter_001:character_state_changes:char_a')
  assert.equal(state.changes[1].source, 'character_state_changes')
  assert.equal(state.changes[0].source, 'state_changes')
  // Reading order decides "latest", not the order the two channels were declared in.
  assert.deepEqual(state.changes.map((change) => change.where), ['第 1 章', '第 1 章', '第 2 章'])
})

test('an event writes the state history too, and an undeclared subject is reported', () => {
  // New works write prose per event and have no chapters. A projection that walked
  // chapters alone would report every such work as having no state history at all.
  const ledger = buildLedger(baseSnapshot({
    entities: [{ id: 'item_sword', type: 'item', name: '断剑' }],
    chapters: [],
    units: [{ id: 'unit_a', volume_id: 'vol_a', order: 1, title: '示例章节' }],
    events: [
      { unit_id: 'unit_a', ordinal: 1, path: '01_novel/events/unit_a/001.md', story_events: { state_changes: [{ id: 'state_a', text: '拾得', subject: 'item_sword' }] } },
      { unit_id: 'unit_a', ordinal: 2, path: '01_novel/events/unit_a/002.md', story_events: { state_changes: [{ id: 'state_b', text: '折断', subject: 'item_ghost' }] } },
    ],
  }))

  assert.equal(ledger.entity_states.item_sword.changes.length, 1)
  assert.equal(ledger.entity_states.item_sword.changes[0].where, '示例章节 · 事件 1')
  // An undeclared subject is still projected, and reported rather than dropped.
  assert.equal(ledger.entity_states.item_ghost.changes.length, 1)
  const reported = ledger.diagnostics.unregistered_references.find((entry) => entry.id === 'item_ghost')
  assert.ok(reported, 'a subject Canon never declared is reported')
  assert.equal(reported.kind, 'entity')
})

test('dormant_chapters counts chapters since the last advance', () => {
  const definitions = new Map([['fs_a', { id: 'fs_a', title: '甲' }]])
  const chapters = [
    chapter('chapter_001', 1, { story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'plant' }] } }),
    chapter('chapter_002', 2),
    chapter('chapter_003', 3),
    chapter('chapter_004', 4),
  ]
  assert.equal(projectThreads(chapters, definitions).get('fs_a').dormant_chapters, 3)
})

test('a declared-but-unplanted thread is legal; an undeclared one is a blocker', () => {
  const legal = buildLedger(baseSnapshot({
    foreshadowing: [{ id: 'fs_a', title: '甲', declared_not_planted: true }],
  }))
  assert.deepEqual(legal.diagnostics.unplanted_undeclared, [])
  assert.equal(legal.statistics.foreshadowing_unplanted_declared, 1)

  const illegal = buildLedger(baseSnapshot({
    foreshadowing: [
      { id: 'fs_a', title: '甲', declared_not_planted: true },
      { id: 'fs_b', title: '乙' },
    ],
  }))
  assert.deepEqual(illegal.diagnostics.unplanted_undeclared, ['fs_b'], 'no event and no declaration blocks')
})

test('closure rate is resolved over active Canon threads', () => {
  const ledger = buildLedger(baseSnapshot({
    foreshadowing: [
      { id: 'fs_a', title: '甲' },
      { id: 'fs_b', title: '乙' },
      { id: 'fs_c', title: '丙' },
      { id: 'fs_d', title: '丁' },
    ],
    chapters: [
      chapter('chapter_001', 1, {
        story_events: {
          foreshadowing: [
            { thread_id: 'fs_a', action: 'plant' },
            { thread_id: 'fs_a', action: 'resolve' },
            { thread_id: 'fs_b', action: 'plant' },
          ],
        },
      }),
    ],
  }))
  assert.equal(ledger.statistics.foreshadowing_total, 4)
  assert.equal(ledger.statistics.foreshadowing_resolved, 1)
  assert.equal(ledger.statistics.foreshadowing_closure_rate, 0.25)
})

test('the 12-key story_events set and the ledger projection correspond one-to-one', () => {
  // makes this an explicit contract: the closed event key set and the
  // ledger's per-chapter projection must have equal key counts. They are equal
  // because the projection is generated from the same table, so this test fails
  // the moment either side gains or loses a key independently.
  const declared = Object.keys(STORY_EVENT_KEYS)
  assert.equal(declared.length, 12)

  const projection = projectStoryEvents({})
  assert.equal(Object.keys(projection).length, declared.length)
  assert.deepEqual(Object.keys(projection), declared, 'the projection preserves declaration order')

  // Every key carries its declared empty type, so a consumer can iterate blindly.
  assert.deepEqual(projection.entities_active, [])
  assert.deepEqual(projection.locations_active, [])
  assert.deepEqual(projection.state_changes, [])
  assert.deepEqual(projection.character_state_changes, {})
  assert.deepEqual(projection.relationship_changes, [])
  assert.deepEqual(projection.domain_state, {})
  assert.deepEqual(projection.resources_changed, [])
  assert.deepEqual(projection.open_threads, [])
  assert.deepEqual(projection.continuity_updates, [])
  assert.deepEqual(projection.foreshadowing, [])
  assert.deepEqual(projection.plot_notes, [])
  assert.equal(projection.context, '')
})

test('a chapter projection carries all 12 event keys, populated or empty', () => {
  const ledger = buildLedger(baseSnapshot({
    chapters: [
      chapter('chapter_001', 1, {
        story_events: {
          entities_active: ['char_a'],
          locations_active: ['loc_a'],
          state_changes: [{ id: 'state_a', text: '甲变化' }],
          character_state_changes: { char_a: '决定抽身' },
          relationship_changes: [{ rel_id: 'rel_a_loc', from: 'char_a', to: 'loc_a', change: '结盟' }],
          domain_state: { risk: '高' },
          resources_changed: ['资源+1'],
          open_threads: ['线索甲'],
          continuity_updates: ['备忘'],
          foreshadowing: [{ thread_id: 'fs_a', action: 'plant' }],
          plot_notes: ['情节点'],
          context: '离职交接日',
        },
      }),
    ],
  }))

  const projection = ledger.chapter_projection.chapter_001.story_events
  assert.equal(Object.keys(projection).length, 12)
  // Nothing is dropped: each authored value survives into the projection.
  assert.deepEqual(projection.entities_active, ['char_a'])
  assert.deepEqual(projection.locations_active, ['loc_a'])
  assert.deepEqual(projection.state_changes, [{ id: 'state_a', text: '甲变化' }])
  assert.deepEqual(projection.character_state_changes, { char_a: '决定抽身' })
  assert.deepEqual(projection.relationship_changes, [{ rel_id: 'rel_a_loc', from: 'char_a', to: 'loc_a', change: '结盟' }])
  assert.deepEqual(projection.domain_state, { risk: '高' })
  assert.deepEqual(projection.resources_changed, ['资源+1'])
  assert.deepEqual(projection.open_threads, ['线索甲'])
  assert.deepEqual(projection.continuity_updates, ['备忘'])
  assert.deepEqual(projection.foreshadowing, [{ thread_id: 'fs_a', action: 'plant' }])
  assert.deepEqual(projection.plot_notes, ['情节点'])
  assert.equal(projection.context, '离职交接日')
})

test('an unnumbered chapter sorts last in every projection', () => {
  // The index sorts a chapter with no usable ordinal last. The ledger used to sort
  // it first, treating the missing value as zero — so the same work had two
  // reading orders, and the unnumbered chapter's events were replayed before the
  // story began.
  const chapters = [
    chapter('chapter_002', null, { title: '无序号' }),
    chapter('chapter_001', 1, {
      story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'plant' }] },
    }),
  ]
  const ledger = buildLedger(baseSnapshot({ chapters, foreshadowing: [{ id: 'fs_a', title: '线索甲' }] }))

  // The projection is key-sorted, so the reading order is read off the thread:
  // the thread was planted in chapter_001, not in the unnumbered chapter.
  assert.equal(ledger.threads.fs_a.first_planted_chapter, 'chapter_001')
  assert.equal(ledger.threads.fs_a.last_advanced_chapter, 'chapter_001')
  assert.equal(ledger.chapter_projection.chapter_002.ordinal, null)
})

test('an unnumbered chapter does not become the last advanced position', () => {
  // If an unnumbered chapter sorted first it would also not be "last", but a
  // chapter numbered *after* it must still beat it, which is the property that
  // makes dormancy correct.
  const chapters = [
    chapter('chapter_009', null, { story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'resolve' }] } }),
    chapter('chapter_001', 1, { story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'plant' }] } }),
  ]
  const ledger = buildLedger(baseSnapshot({ chapters, foreshadowing: [{ id: 'fs_a', title: '线索甲' }] }))
  // Events are replayed in reading order: the plant (ordinal 1) precedes the
  // resolve (unnumbered, sorted last), so the thread ends resolved rather than
  // being merely planted after a resolve.
  assert.equal(ledger.threads.fs_a.state, 'resolved')
  assert.deepEqual(ledger.threads.fs_a.events.map((e) => e.action), ['plant', 'resolve'])
})

test('the projection is a copy, so a consumer cannot mutate the ledger inputs', () => {
  const source = { entities_active: ['char_a'], domain_state: { risk: '高' }, foreshadowing: [{ thread_id: 'fs_a', action: 'plant' }] }
  const projection = projectStoryEvents(source)
  projection.entities_active.push('char_mutated')
  projection.domain_state.risk = '低'
  projection.foreshadowing[0].action = 'resolve'
  assert.deepEqual(source.entities_active, ['char_a'])
  assert.equal(source.domain_state.risk, '高')
  assert.equal(source.foreshadowing[0].action, 'plant')
})

test('the reverse adaptation index and dangling detection preserve the scene value', () => {
  const scenes = [
    { id: 'scene_ep01_001', episode_id: 'episode_001', adapted_from: [{ chapter_id: 'chapter_001', role: 'primary', coverage: 'partial' }] },
    { id: 'scene_ep01_002', episode_id: 'episode_001', adapted_from: [{ chapter_id: 'chapter_999', role: 'supporting', coverage: 'inspired' }] },
  ]
  const ledger = buildLedger(baseSnapshot({ scenes, chapters: [chapter('chapter_001', 1)] }))

  assert.deepEqual(Object.keys(ledger.reverse_adaptation_index), ['chapter_001', 'chapter_999'])
  assert.equal(ledger.reverse_adaptation_index.chapter_001[0].scene_id, 'scene_ep01_001')
  assert.deepEqual(ledger.diagnostics.dangling_adaptation_source, [
    { chapter_id: 'chapter_999', scene_id: 'scene_ep01_002', episode_id: 'episode_001' },
  ])
  assert.equal(ledger.statistics.dangling_adaptation_source_count, 1)

  // The scene keeps its original value: nothing was dropped or rewritten.
  assert.equal(scenes[1].adapted_from[0].chapter_id, 'chapter_999')
})

test('needs_completion is derived from empty fields', () => {
  assert.deepEqual(needsCompletionFor('chapter', { summary: '' }), ['summary'])
  assert.deepEqual(needsCompletionFor('chapter', { summary: '有摘要' }), [])

  const ledger = buildLedger(baseSnapshot({
    entities: [{ id: 'char_a', type: 'character', name: '甲', profile: {} }],
    chapters: [chapter('chapter_001', 1, { summary: '' })],
  }))
  assert.ok(ledger.entities.char_a.needs_completion.includes('profile.appearance'))
  assert.deepEqual(ledger.chapter_projection.chapter_001.needs_completion, ['summary'])
  assert.ok(ledger.statistics.needs_completion_count > 0)
})

test('unregistered entity references are reported as warnings, not dropped', () => {
  const ledger = buildLedger(baseSnapshot({
    chapters: [chapter('chapter_001', 1, {
      story_events: { entities_active: ['char_a', 'char_ghost'], relationship_changes: [{ rel_id: '', from: 'char_a', to: 'char_ghost', change: '结盟' }] },
    })],
  }))
  const ids = ledger.diagnostics.unregistered_references.map((entry) => entry.id)
  assert.deepEqual(ids, ['char_ghost', 'char_ghost'], 'both the active list and the relation are flagged')
  assert.equal(ledger.statistics.unregistered_reference_count, 2)

  // The known id is not reported.
  assert.equal(ids.includes('char_a'), false)
})

test('a chapter referencing an unknown volume is reported, not silently regrouped', () => {
  const ledger = buildLedger(baseSnapshot({
    chapters: [chapter('chapter_001', 1, { volume_id: 'vol_missing' })],
  }))
  assert.deepEqual(ledger.diagnostics.unknown_volume_chapters, ['chapter_001'])
  assert.equal(ledger.statistics.unknown_volume_chapter_count, 1)
})

test('summary statistics count the three states', () => {
  const ledger = buildLedger(baseSnapshot({
    chapters: [
      chapter('chapter_001', 1, { summary_status: 'empty' }),
      chapter('chapter_002', 2, { summary_status: 'generated' }),
      chapter('chapter_003', 3, { summary_status: 'reviewed' }),
    ],
  }))
  assert.equal(ledger.statistics.summary_empty_count, 1)
  assert.equal(ledger.statistics.summary_generated_count, 1)
  assert.equal(ledger.statistics.summary_reviewed_count, 1)
  assert.equal(ledger.statistics.chapter_count, 3)
})

test('content fingerprint is a sha256 over sorted path+content', () => {
  const files = [
    { path: 'b.yaml', content: 'two' },
    { path: 'a.yaml', content: 'one' },
  ]
  const first = computeSignature(files)
  assert.match(first.fingerprint, /^[0-9a-f]{64}$/)
  assert.equal(first.fileCount, 2)
  // Order of the input array must not matter.
  assert.equal(computeSignature([...files].reverse()).fingerprint, first.fingerprint)
  // A content change changes the fingerprint.
  assert.notEqual(computeSignature([{ path: 'a.yaml', content: 'ONE' }, files[1]]).fingerprint, first.fingerprint)
})

test('the fast signature uses stat data only, so no content is read', () => {
  const stats = [
    { path: 'a.yaml', size: 10, mtimeMs: 1000 },
    { path: 'b.yaml', size: 20, mtimeMs: 2000 },
  ]
  const fast = computeFastSignature(stats)
  assert.equal(computeFastSignature([...stats].reverse()), fast)
  // Same paths and sizes but a new mtime is a different fast signature.
  assert.notEqual(computeFastSignature([{ ...stats[0], mtimeMs: 1001 }, stats[1]]), fast)
})

test('freshness reuses a matching fast path and rebuilds on a content change', () => {
  const cached = {
    schema_version: LEDGER_SCHEMA_VERSION,
    builder_version: LEDGER_BUILDER_VERSION,
    source_fingerprint: 'fp-1',
    fast_signature: 'fast-1',
  }
  assert.deepEqual(ledgerFreshness(cached, { fast: 'fast-1' }), { reuse: true, reason: 'fast_path' })
  assert.deepEqual(ledgerFreshness(cached, { fingerprint: 'fp-1', fast: 'fast-2' }), { reuse: true, reason: 'fingerprint' })
  assert.equal(ledgerFreshness(cached, { fingerprint: 'fp-2' }).reuse, false)
  assert.equal(ledgerFreshness(cached, { fingerprint: 'fp-2' }).reason, 'fingerprint')
})

test('freshness forces a rebuild when the cache is absent, damaged or stale', () => {
  assert.deepEqual(ledgerFreshness(null, { fingerprint: 'x' }), { reuse: false, reason: 'missing' })
  assert.equal(ledgerFreshness({ schema_version: 1, builder_version: LEDGER_BUILDER_VERSION }, { fingerprint: 'x' }).reason, 'schema_version')
  assert.equal(ledgerFreshness({ schema_version: LEDGER_SCHEMA_VERSION, builder_version: 'old' }, { fingerprint: 'x' }).reason, 'builder_version')
})

test('readLedgerCache turns damage into "absent" instead of throwing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ledger-'))
  try {
    const path = join(dir, 'story-ledger.v2.json')
    assert.equal(readLedgerCache(path), null, 'a missing file rebuilds')
    writeFileSync(path, '{ not json', 'utf8')
    assert.equal(readLedgerCache(path), null, 'a damaged file rebuilds')
    writeFileSync(path, JSON.stringify({ schema_version: 2 }), 'utf8')
    assert.deepEqual(readLedgerCache(path), { schema_version: 2 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('writeJsonAtomic leaves no partial file behind', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ledger-atomic-'))
  try {
    const path = join(dir, 'nested', 'story-ledger.v2.json')
    writeJsonAtomic(path, { schema_version: 2, value: [1, 2, 3] })
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { schema_version: 2, value: [1, 2, 3] })
    // A rewrite replaces the file wholesale.
    writeJsonAtomic(path, { schema_version: 2, value: [] })
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).value, [])
    // No temp files survive anywhere under the cache directory.
    const leftovers = readdirSync(join(dir, 'nested'))
    assert.deepEqual(leftovers.filter((name) => name.includes('.tmp-')), [])
    assert.deepEqual(leftovers, ['story-ledger.v2.json'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('concurrent builds of one work are serialised and cannot overwrite each other', async () => {
  const order = []
  const make = (label, delay) => () =>
    new Promise((resolve) => {
      setTimeout(() => {
        order.push(label)
        resolve(label)
      }, delay)
    })

  const first = serializeBuild('works/demo', make('first', 20))
  const second = serializeBuild('works/demo', make('second', 1))
  const results = await Promise.all([first, second])
  assert.deepEqual(results, ['first', 'second'])
  assert.deepEqual(order, ['first', 'second'], 'the slower first build still finishes first')
})

test('a failed build does not poison the queue for the next request', async () => {
  const failing = serializeBuild('works/poison', () => {
    throw new Error('boom')
  })
  await assert.rejects(failing, /boom/)
  const recovered = await serializeBuild('works/poison', () => 'ok')
  assert.equal(recovered, 'ok')
})

test('statFiles reports size and mtime and tolerates missing files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ledger-stat-'))
  try {
    const present = join(dir, 'a.yaml')
    writeFileSync(present, 'abc', 'utf8')
    const rows = statFiles([present, join(dir, 'missing.yaml')])
    assert.equal(rows.length, 1, 'a vanished file just leaves the scope')
    assert.equal(rows[0].size, 3)
    assert.equal(typeof rows[0].mtimeMs, 'number')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an empty work still produces a well-formed ledger', () => {
  const ledger = buildLedger({ projectPath: 'works/empty' })
  assert.equal(ledger.statistics.chapter_count, 0)
  assert.equal(ledger.statistics.foreshadowing_closure_rate, 0)
  assert.deepEqual(ledger.entities, {})
  assert.deepEqual(ledger.threads, {})
  assert.deepEqual(ledger.diagnostics.dangling_adaptation_source, [])
  assert.equal(existsSync('/nonexistent-path-for-ledger-test'), false)
})

test('projectAdaptations sorts scenes within a chapter deterministically', () => {
  const { index } = projectAdaptations(
    [
      { id: 'scene_b', adapted_from: [{ chapter_id: 'chapter_001' }] },
      { id: 'scene_a', adapted_from: [{ chapter_id: 'chapter_001' }] },
    ],
    new Set(['chapter_001']),
  )
  assert.deepEqual(index.get('chapter_001').map((entry) => entry.scene_id), ['scene_a', 'scene_b'])
})

test('a relationship has a history of its own, keyed by the pair rather than the edge id', () => {
  // `rel_id` is required but may be empty — that is how a chapter records an edge
  // `canon/relations.yaml` has not registered. Keying on it would split one
  // relationship into two histories the moment a chapter left it blank.
  const ledger = buildLedger(baseSnapshot({
    entities: [
      { id: 'char_xia', type: 'character', name: '示例主角' },
      { id: 'char_gu', type: 'character', name: '示例乙' },
    ],
    chapters: [
      chapter('chapter_001', 1, {
        story_events: { relationship_changes: [
          { rel_id: 'rel_xia_gu', from: 'char_xia', to: 'char_gu', change: '结为合伙人', type: 'ally', strength: 4 },
        ] },
      }),
      chapter('chapter_002', 2, {
        story_events: { relationship_changes: [
          // Written the other way round, and with no registered edge: same pair.
          { rel_id: '', from: 'char_gu', to: 'char_xia', change: '彻底切割', type: 'enemy' },
        ] },
      }),
    ],
  }))

  const states = Object.values(ledger.relation_states)
  assert.equal(states.length, 1, 'one pair is one history, whichever end was written first')
  const state = states[0]
  assert.equal(state.from, 'char_xia', 'the pair keeps the order the first row used')
  assert.equal(state.to, 'char_gu')
  assert.deepEqual(state.changes.map((change) => change.text), ['结为合伙人', '彻底切割'])
  assert.equal(state.latest.text, '彻底切割', 'the latest row is what stands between them now')
  assert.equal(state.latest.where, '第 2 章')
  // The registered id survives even though the newest row left it blank.
  assert.equal(state.rel_id, 'rel_xia_gu')
  assert.deepEqual(state.changes.map((change) => change.rel_id), ['rel_xia_gu', ''])
})

test('a relationship change with only one end is not an edge, and is not guessed at', () => {
  const ledger = buildLedger(baseSnapshot({
    entities: [{ id: 'char_a', type: 'character', name: '甲' }],
    chapters: [
      chapter('chapter_001', 1, {
        story_events: { relationship_changes: [
          { rel_id: 'rel_half', from: 'char_a', to: '', change: '说不清对谁' },
        ] },
      }),
    ],
  }))
  assert.deepEqual(ledger.relation_states, {})
})

test('an event writes the relationship history too', () => {
  // Same reason as the entity history: a work with no chapters writes its prose per
  // event, and a chapter-only walk would report it as having no relationship at all.
  const ledger = buildLedger(baseSnapshot({
    entities: [
      { id: 'char_a', type: 'character', name: '甲' },
      { id: 'char_b', type: 'character', name: '乙' },
    ],
    chapters: [],
    units: [{ id: 'unit_a', volume_id: 'vol_a', order: 1, title: '示例章节' }],
    events: [
      { unit_id: 'unit_a', ordinal: 1, path: '01_novel/events/unit_a/001.md', story_events: { relationship_changes: [{ rel_id: 'rel_ab', from: 'char_a', to: 'char_b', change: '结盟' }] } },
      { unit_id: 'unit_a', ordinal: 2, path: '01_novel/events/unit_a/002.md', story_events: { relationship_changes: [{ rel_id: 'rel_ab', from: 'char_a', to: 'char_b', change: '反目' }] } },
    ],
  }))

  const state = Object.values(ledger.relation_states)[0]
  assert.ok(state, 'the edge has a history')
  assert.deepEqual(state.changes.map((change) => change.text), ['结盟', '反目'])
  assert.equal(state.latest.where, '示例章节 · 事件 2')
})

test('projectRelationStates reads units directly, in reading order', () => {
  const states = projectRelationStates([
    { id: 'b', ordinal: 2, kind: 'chapter', chapter_ordinal: 2, story_events: { relationship_changes: [{ rel_id: '', from: 'x', to: 'y', change: 'later' }] } },
    { id: 'a', ordinal: 1, kind: 'chapter', chapter_ordinal: 1, story_events: { relationship_changes: [{ rel_id: '', from: 'y', to: 'x', change: 'earlier' }] } },
  ])
  const state = states.get([...states.keys()][0])
  assert.deepEqual(state.changes.map((change) => change.text), ['earlier', 'later'],
    'reading order decides the sequence, not the order the units arrived in')
  assert.equal(state.changes[0].where, '第 1 章')
})
