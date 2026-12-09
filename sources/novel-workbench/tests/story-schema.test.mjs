/**
 * Story Data V2 schema contract tests (items 5-7).
 *
 * These pin the frozen contracts: schema constants, the 12-key `story_events`
 * closed set, every closed vocabulary, and the ID namespace. They also assert
 * the R12 deletions so a retired concept cannot creep back in.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ENUMS,
  ID_PREFIXES,
  ISSUE_CODES,
  LIFECYCLE_STATE_BY_ACTION,
  NEEDS_COMPLETION_FIELDS,
  PATHS,
  PRESENCE_VERDICT,
  SCHEMA_IDS,
  SPECS,
  STORY_EVENT_KEYS,
  inspectId,
} from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import {
  findVolumeStatusIssues,
  judgePresence,
  specKeyCount,
  specWhitelist,
  validateId,
  validateRecord,
} from '../../../plugins/novel-workbench/runtime/core/src/story-validate.mjs'

test('schema constants are the plan\'s literal string constants', () => {
  assert.deepEqual(SCHEMA_IDS, {
    project: 'novel.project.v2',
    book: 'novel.book.v2',
    world: 'novel.world.v2',
    character: 'novel.entity.character.v2',
    faction: 'novel.entity.faction.v2',
    location: 'novel.entity.location.v2',
    item: 'novel.entity.item.v2',
    technique: 'novel.entity.technique.v2',
    relations: 'novel.relations.v2',
    foreshadowing: 'novel.foreshadowing.v2',
    blueprint: 'novel.blueprint.v2',
    outline: 'novel.outline.v2',
    chapter: 'novel.chapter.v2',
    scene: 'novel.screenplay-scene.v2',
    event: 'novel.outline-event.v2',
  })
})

test('story_events is a closed 12-key set matching exactly', () => {
  const keys = Object.keys(STORY_EVENT_KEYS).sort()
  assert.deepEqual(keys, [
    'character_state_changes',
    'context',
    'continuity_updates',
    'domain_state',
    'entities_active',
    'foreshadowing',
    'locations_active',
    'open_threads',
    'plot_notes',
    'relationship_changes',
    'resources_changed',
    'state_changes',
  ])
  assert.equal(keys.length, 12)
  // The Spec consumes the same object, so the key sets cannot diverge.
  assert.deepEqual(Object.keys(SPECS.chapter.fields.story_events.fields).sort(), keys)
})

test('story_events rejects business_state and every unregistered key (R12 rename)', () => {
  const base = {
    schema: SCHEMA_IDS.chapter,
    id: 'chapter_001',
    ordinal: 1,
    title: '序章',
    word_count: 0,
    summary: '',
    summary_status: 'empty',
    story_events: { business_state: { store_status: '正常' } },
  }
  const issues = validateRecord('chapter', base)
  assert.equal(issues.some((i) => i.code === 'schema_unknown_field'), true)
  assert.equal(issues.some((i) => i.severity === 'error'), true)
})

test('every closed vocabulary matches the plan', () => {
  assert.deepEqual(ENUMS.summary_status, ['empty', 'generated', 'reviewed'], 'R12 added `empty`')
  assert.deepEqual(ENUMS.current_stage, ['01_novel', '02_screenplay', '03_production'])
  assert.deepEqual(ENUMS.video_orientation, ['landscape', 'portrait'])
  assert.deepEqual(ENUMS.faction_tier, ['major', 'minor', 'background'])
  assert.deepEqual(ENUMS.world_scope, ['modern', 'ancient', 'special'])
  assert.deepEqual(ENUMS.rule_category, ['physics_and_magic', 'economy_and_rules', 'social_and_order'])
  assert.deepEqual(ENUMS.foreshadowing_priority, ['low', 'medium', 'high'])
  assert.deepEqual(ENUMS.volume_status, ['active', 'planned'])
  assert.deepEqual(ENUMS.foreshadowing_action, ['plant', 'advance', 'escalate', 'trigger', 'resolve'])
  assert.deepEqual(ENUMS.scene_role, ['primary', 'supporting'])
  // Prominence is the only character axis the schema stores. Where a character stands
  // relative to the protagonist (盟友 / 中立 / 对立) is derived from the relation register
  // at render time, so there is no `stance` vocabulary here that could drift from the
  // edges: an antagonist can be a 重要配角 (示例乙) and an ally a 次要角色 (示例父亲), and
  // neither fact can be read off this ladder.
  assert.deepEqual(ENUMS.role, ['protagonist', 'supporting', 'minor'])
  assert.equal(Object.prototype.hasOwnProperty.call(ENUMS, 'stance'), false, '立场 is derived, not a stored vocabulary')
  assert.deepEqual(ENUMS.scene_coverage, ['full', 'partial', 'inspired'])
  assert.deepEqual(ENUMS.relation_direction, ['source_to_target', 'target_to_source', 'mutual'])
  assert.deepEqual(ENUMS.relation_sentiment, ['positive', 'neutral', 'conflict', 'mixed', 'unstable'])
  assert.deepEqual(ENUMS.relation_type, [
    'leads', 'member_of', 'controls', 'alliance', 'opposes', 'contests', 'rivalry',
    'family', 'relationship', 'tension', 'secret_at', 'base_at', 'event_at', 'active_at',
  ])
  assert.deepEqual(ENUMS.item_tier, ['mortal', 'spiritual', 'magic_treasure', 'artifact', 'divine'])
  assert.deepEqual(ENUMS.item_category, ['weapon', 'armor', 'tool', 'consumable', 'legacy'])
  assert.deepEqual(ENUMS.item_status, ['active', 'dormant', 'damaged', 'destroyed'])
  assert.deepEqual(ENUMS.technique_tier, ['yellow', 'mystery', 'earth', 'heaven', 'immortal'])
  assert.deepEqual(ENUMS.climax_payoff_status, ['active', 'fulfilled', 'transformed'])
  assert.deepEqual(ENUMS.foreshadowing_category, ['mystery', 'promise', 'cost'])
})

test('ID namespace is exactly the closed prefixes plus chapter/scene', () => {
  assert.deepEqual(Object.keys(ID_PREFIXES).sort(), ['art', 'char', 'faction', 'fs', 'item', 'loc', 'rel', 'rule', 'state', 'unit', 'vol'])
  assert.equal(ID_PREFIXES.char.type, 'character')
  assert.equal(ID_PREFIXES.faction.type, 'faction')
  assert.equal(ID_PREFIXES.loc.type, 'location')
  assert.equal(ID_PREFIXES.item.type, 'item')
  assert.equal(ID_PREFIXES.art.type, 'technique')
  assert.equal(ID_PREFIXES.fs.type, null)
  // A state change is a per-document fact, not a `canon/` object: it has an id so a
  // marker can address it, and no type because no `canon/` file declares one.
  assert.equal(ID_PREFIXES.state.kind, 'state_change')
  assert.equal(ID_PREFIXES.state.type, null)
})

test('inspectId enforces the namespace, forbids colons and second prefixes', () => {
  assert.equal(inspectId('char_demo_lead').ok, true)
  assert.equal(inspectId('fs_arch_crash').ok, true)
  assert.equal(inspectId('chapter_001').ok, true)
  assert.equal(inspectId('scene_ep01_003').ok, true)

  assert.equal(inspectId('char:lu').code, 'id_colon_forbidden')
  assert.equal(inspectId('derived:abc123').code, 'id_colon_forbidden')
  assert.equal(inspectId('entity_char_lu').code, 'id_prefix_invalid')
  assert.equal(inspectId('char_示例甲').code, 'id_body_invalid')
  assert.equal(inspectId('char_lu-xiyan').code, 'id_body_invalid', 'hyphens are not allowed')
  assert.equal(inspectId('char_lu xiyan').code, 'id_body_invalid')
  assert.equal(inspectId('').code, 'id_prefix_invalid')
})

test('entity file names must equal the id and must not carry a second prefix', () => {
  const record = { id: 'char_demo_lead', type: 'character', name: '示例甲' }
  assert.deepEqual(validateId('character', record, { fileBasename: 'char_demo_lead' }), [])
  const doubled = validateId('character', record, { fileBasename: 'char_char_demo_lead' })
  assert.equal(doubled.some((i) => i.code === 'schema_id_mismatch'), true)

  const wrongType = validateId('character', { ...record, type: 'location' }, { fileBasename: 'char_demo_lead' })
  assert.equal(wrongType.some((i) => i.code === 'id_type_mismatch'), true)
})

test('a foreshadowing must name the entity it points at', () => {
  // 「指向谁」is one of the three questions a hook has to answer, so the key is
  // required. The test also pins what `required` does NOT do: an explicit empty list
  // supplies the key and passes, which is why `story-lint.mjs` carries the other half
  // (`foreshadowing_entities_missing`). Without this note a later reader would take
  // the empty-list case for a validator gap rather than a deliberate division.
  assert.ok(SPECS.foreshadowing.required.includes('related_entity_ids'))

  const base = { schema: SCHEMA_IDS.foreshadowing, id: 'fs_a', title: '布片' }
  assert.deepEqual(
    validateRecord('foreshadowing', base)
      .filter((i) => i.code === 'schema_missing_field').map((i) => i.path),
    ['related_entity_ids'],
  )
  assert.deepEqual(validateRecord('foreshadowing', { ...base, related_entity_ids: [] }), [],
    'an empty list is a lint matter, not a schema error')
  assert.deepEqual(validateRecord('foreshadowing', { ...base, related_entity_ids: ['char_a'] }), [])
})

test('relations keep 4 required and 7 optional descriptive fields (R12)', () => {
  const relationFields = SPECS.relations.fields.relations.items.fields
  const required = SPECS.relations.fields.relations.items.required
  assert.deepEqual([...required].sort(), ['from', 'id', 'to', 'type'])
  assert.deepEqual(
    Object.keys(relationFields).sort(),
    ['direction', 'from', 'id', 'label', 'plot_function', 'rationale', 'sentiment', 'strength', 'summary', 'to', 'type'],
  )
  assert.equal(Object.keys(relationFields).length - required.length, 7)

  // Optional means absent is fine, present is still value-checked.
  const minimal = { schema: SCHEMA_IDS.relations, relations: [{ id: 'rel_a_b', from: 'char_a', to: 'char_b', type: 'family' }] }
  assert.deepEqual(validateRecord('relations', minimal), [])
  assert.deepEqual(validateRecord('relations', { schema: SCHEMA_IDS.relations, relations: [{ id: 'rel_a_b', from: 'char_a', to: 'char_b' }] })
    .filter((i) => i.code === 'schema_missing_field').map((i) => i.path), ['relations[0].type'])
  const badStrength = validateRecord('relations', {
    schema: SCHEMA_IDS.relations,
    relations: [{ id: 'rel_a_b', from: 'char_a', to: 'char_b', type: 'family', strength: 9 }],
  })
  assert.equal(badStrength.some((i) => i.code === 'schema_type_mismatch'), true)
  const badType = validateRecord('relations', {
    schema: SCHEMA_IDS.relations,
    relations: [{ id: 'rel_a_b', from: 'char_a', to: 'char_b', type: 'siblings' }],
  })
  assert.equal(badType.some((i) => i.code === 'schema_enum_invalid'), true, 'table-external relation type is an error')
})

test('Project Spec V2 has no title and no accepted legacy_slug (R12 G3)', () => {
  const accepted = specWhitelist('project').accepted
  assert.deepEqual([...accepted].sort(), [
    'aspect_ratio', 'current_stage', 'default_engine', 'project_id', 'schema', 'video_orientation',
  ])
  assert.equal(accepted.includes('title'), false)
  assert.equal(accepted.includes('legacy_slug'), false)
  assert.deepEqual(specWhitelist('project').warnOnly, ['legacy_slug'])

  const withTitle = validateRecord('project', {
    schema: SCHEMA_IDS.project, project_id: 'project_ab12', current_stage: '01_novel', title: '书名',
  })
  assert.equal(withTitle.some((i) => i.code === 'project_title_forbidden'), true)

  const withSlug = validateRecord('project', {
    schema: SCHEMA_IDS.project, project_id: 'project_ab12', current_stage: '01_novel', legacy_slug: 'old',
  })
  const slugIssues = withSlug.filter((i) => i.code === 'project_legacy_slug')
  assert.equal(slugIssues.length, 1)
  assert.equal(slugIssues[0].severity, 'warning', 'legacy_slug is a warning with a removal suggestion, not a blocker')
})

test('R12 deletions stay deleted: no origin, no voice_id, no entity_aliases, no needs_review', () => {
  // `origin` and `needs_review` are gone entirely.
  for (const [name, spec] of Object.entries(SPECS)) {
    const keys = Object.keys(spec.fields)
    assert.equal(keys.includes('origin'), false, `${name} must not declare origin`)
    assert.equal(keys.includes('needs_review'), false, `${name} must not declare needs_review`)
    assert.equal(keys.includes('needs_completion'), false, `${name}: needs_completion is derived by the Ledger, not stored`)
  }
  const originIssue = validateRecord('character', {
    schema: SCHEMA_IDS.character, id: 'char_a', type: 'character', name: '甲', origin: 'authored',
  })
  assert.equal(originIssue.some((i) => i.code === 'schema_unknown_field' && i.path === 'origin'), true)

  // voice_id has its own dedicated error.
  const voiceIssue = validateRecord('character', {
    schema: SCHEMA_IDS.character, id: 'char_a', type: 'character', name: '甲', voice_id: 'v1',
  })
  assert.equal(voiceIssue.some((i) => i.code === 'voice_id_forbidden'), true)

  // The centralised alias file is gone: aliases live on the entity.
  assert.equal(Object.prototype.hasOwnProperty.call(SCHEMA_IDS, 'entityAliases'), false)
  assert.equal(SPECS.character.fields.aliases.kind, 'array')
})

test('state_delta is a hard error and order is a tolerated warning', () => {
  const issues = validateRecord('chapter', {
    schema: SCHEMA_IDS.chapter, id: 'chapter_001', ordinal: 1, title: '序', word_count: 0,
    summary: '', summary_status: 'empty', story_events: {}, order: 1, state_delta: {},
  })
  assert.equal(issues.find((i) => i.code === 'chapter_state_delta_forbidden').severity, 'error')
  assert.equal(issues.find((i) => i.code === 'chapter_order_deprecated').severity, 'warning')
})

test('relationship_changes names the edge it moves, and keeps its endpoints', () => {
  // A change record has to be addressable twice over. `rel_id` is what a marker in
  // the prose points at — without it there is nothing for `〖rel:…〗` to resolve
  // against, and the relations canvas could only re-derive the edge from the pair.
  // `from`/`to` stay because six consumers read them as bare ids (the ledger's
  // reference notes, the canvas' pair filter, the summary generator's referenced
  // entity set) and none of them should have to load `canon/relations.yaml`.
  const chapter = (changes) => ({
    schema: SCHEMA_IDS.chapter, id: 'chapter_001', ordinal: 1, title: '序', word_count: 0,
    summary: '', summary_status: 'empty', story_events: { relationship_changes: changes },
  })

  const minimal = validateRecord('chapter', chapter([{ rel_id: 'rel_a_b', from: 'char_a', to: 'char_b', change: '结盟' }]))
  assert.deepEqual(minimal, [], 'the edge id, the pair and the change are the whole required set')

  // The three channels stay optional: a change recorded before they existed still
  // validates.
  const full = validateRecord('chapter', chapter([
    { rel_id: 'rel_a_b', from: 'char_a', to: 'char_b', change: '结盟', type: 'alliance', sentiment: 'positive', strength: 4 },
  ]))
  assert.deepEqual(full, [], 'all three channels are accepted together')

  // An empty `rel_id` is the deliberate "no registered edge" value — a change between
  // two parties the work never drew an edge for. `required` in this validator means
  // "present", so the empty string satisfies it. The endpoints are still required:
  // a relation change happens between two parties, and the canvas drops a record
  // without them.
  assert.deepEqual(validateRecord('chapter', chapter([{ rel_id: '', from: 'char_a', to: 'char_b', change: '结盟' }])), [])

  assert.equal(
    validateRecord('chapter', chapter([{ from: 'char_a', to: 'char_b', change: '结盟' }]))
      .some((i) => i.code === 'schema_missing_field'),
    true,
    'a change without an edge id is no longer a valid record',
  )
  assert.equal(
    validateRecord('chapter', chapter([{ rel_id: 'rel_a_b', change: '结盟' }]))
      .some((i) => i.code === 'schema_missing_field'),
    true,
    'the endpoints are as required as the edge id',
  )
  assert.equal(
    validateRecord('chapter', chapter([{ rel_id: 'rel_a_b', change: '结盟', type: 'betrayal' }]))
      .some((i) => i.code === 'schema_enum_invalid'),
    true,
    'type is the closed relation vocabulary, not free text',
  )
  assert.equal(
    validateRecord('chapter', chapter([{ rel_id: 'rel_a_b', change: '结盟', strength: 6 }]))
      .some((i) => i.code === 'schema_type_mismatch'),
    true,
    'strength is the same 1..5 tier the relation instance uses',
  )
})

test('state_changes carries an id so the prose can point at it', () => {
  // The shape was a bare string list, which made the key the one part of
  // `story_events` the marker grammar could not address: there was no id to write
  // between the brackets, so 状态变化 was the only declaration that could never be
  // located in the manuscript. `id` + `text` gives it the same two halves every other
  // declaration has — an address and a statement.
  const chapter = (changes) => ({
    schema: SCHEMA_IDS.chapter, id: 'chapter_001', ordinal: 1, title: '序', word_count: 0,
    summary: '', summary_status: 'empty', story_events: { state_changes: changes },
  })

  assert.deepEqual(
    validateRecord('chapter', chapter([{ id: 'state_broke_with_gu', text: '示例主角当面退伙，与示例乙切割' }])),
    [],
  )
  assert.equal(
    validateRecord('chapter', chapter(['示例主角当面退伙']))
      .some((i) => i.code === 'schema_type_mismatch'),
    true,
    'the old bare-string shape is gone, not tolerated',
  )
  assert.equal(
    validateRecord('chapter', chapter([{ id: 'state_a' }]))
      .some((i) => i.code === 'schema_missing_field'),
    true,
    'the statement is as required as the address',
  )
})

test('a state change can name the entity whose state it moved', () => {
  // A state change is the only `story_events` member with an id but no `canon/`
  // file, so nothing tied one to the thing it happened to. `subject` is that tie:
  // a generic entity id, so a 道具's own history can be replayed from the prose.
  const chapter = (changes) => ({
    schema: SCHEMA_IDS.chapter, id: 'chapter_001', ordinal: 1, title: '序', word_count: 0,
    summary: '', summary_status: 'empty', story_events: { state_changes: changes },
  })

  // Optional: every document written before this round omits it.
  assert.deepEqual(
    validateRecord('chapter', chapter([{ id: 'state_a', text: '甲变化' }])),
    [],
  )
  assert.deepEqual(
    validateRecord('chapter', chapter([{ id: 'state_a', text: '甲变化', subject: 'item_sword' }])),
    [],
  )
  // An empty string is the "no entity named" spelling, not a missing field.
  assert.deepEqual(
    validateRecord('chapter', chapter([{ id: 'state_a', text: '甲变化', subject: '' }])),
    [],
  )
  assert.equal(
    validateRecord('chapter', chapter([{ id: 'state_a', text: '甲变化', subject: 42 }]))
      .some((i) => i.code === 'schema_type_mismatch'),
    true,
    'the subject is an id, not a number',
  )
  // Still a closed set: the subject does not open the record to arbitrary keys.
  assert.equal(
    validateRecord('chapter', chapter([{ id: 'state_a', text: '甲变化', item_id: 'item_sword' }]))
      .some((i) => i.code === 'schema_unknown_field'),
    true,
    'the field is generic `subject`, not a per-kind `item_id`',
  )
})

test('item carries faction_id so a thing can belong to a party', () => {
  const item = (extra) => ({ schema: SCHEMA_IDS.item, id: 'item_a', type: 'item', name: '黑本子', ...extra })

  // Optional: every item written before this round omits it.
  assert.deepEqual(validateRecord('item', item({})), [])
  assert.deepEqual(validateRecord('item', item({ faction_id: null })), [])
  assert.deepEqual(validateRecord('item', item({ faction_id: 'faction_tian' })), [])
})

test('story_events validates types: domain_state is an open keyed map, never nested objects', () => {
  const chapter = (storyEvents) => ({
    schema: SCHEMA_IDS.chapter, id: 'chapter_001', ordinal: 1, title: '序', word_count: 0,
    summary: '', summary_status: 'empty', story_events: storyEvents,
  })
  const ok = validateRecord('chapter', chapter({ domain_state: { store_status: '正常', risk: ['高', '中'] } }))
  assert.deepEqual(ok, [])

  const nested = validateRecord('chapter', chapter({ domain_state: { store: { status: '正常' } } }))
  assert.equal(nested.some((i) => i.code === 'schema_type_mismatch'), true)

  const badForeshadowing = validateRecord('chapter', chapter({ foreshadowing: [{ thread_id: 'fs_a', action: 'jump' }] }))
  assert.equal(badForeshadowing.some((i) => i.code === 'schema_enum_invalid'), true)
})

test('the validator whitelist and the Spec field set cannot drift', () => {
  // the declared own-key count equals the validator's
  // accepted list length. Both read one table, so this is a real guard against
  // a future hand-maintained second list.
  const pinnedCounts = {
    // book gained `mentor_book`: the "一书一师" benchmark had no field to live in and
    // was being buried in `continuity_notes`, which no script reads.
    project: 6, book: 13, world: 3, character: 8, faction: 10, location: 10,
    relations: 2, foreshadowing: 9, blueprint: 2, outline: 2, chapter: 10, scene: 6,
    // event gained `story_events`: an event is the unit writing is dispatched in, so
    // its consequences have to be declarable rather than inferred from inline markers.
    // It also gained `short_title`: `outline_text` is a whole sentence (111 characters
    // in the first event of 示例作品) and cannot serve as the page heading.
    item: 13, technique: 11, event: 7,
  }
  for (const [name, expected] of Object.entries(pinnedCounts)) {
    assert.equal(specKeyCount(name), expected, `${name} own-key count changed`)
    assert.equal(specWhitelist(name).accepted.length, specKeyCount(name), `${name} whitelist drifted from the field set`)
  }
})

test('every issue code carries one of the three severities', () => {
  for (const [code, entry] of Object.entries(ISSUE_CODES)) {
    assert.ok(['error', 'warning', 'info'].includes(entry.severity), `${code} has severity ${entry.severity}`)
    assert.ok(typeof entry.message === 'string' && entry.message.length > 0, `${code} needs a message`)
  }
  // R12: an ordinal gap must never block a save.
  assert.equal(ISSUE_CODES.ordinal_gap.severity, 'warning')
  assert.equal(ISSUE_CODES.ordinal_duplicate.severity, 'error')
})

test('lifecycle projection maps the five actions one-to-one', () => {
  assert.deepEqual(LIFECYCLE_STATE_BY_ACTION, {
    plant: 'planted', advance: 'advancing', escalate: 'escalating', trigger: 'triggered', resolve: 'resolved',
  })
})

test('canonical paths replace the retired Bible fence probe', () => {
  assert.equal(PATHS.book, 'canon/book.yaml')
  assert.equal(PATHS.world, 'canon/world.yaml')
  assert.equal(PATHS.entitiesDir, 'canon/entities')
  assert.equal(PATHS.relations, 'canon/relations.yaml')
  assert.equal(PATHS.foreshadowingDir, 'canon/foreshadowing')
  assert.equal(PATHS.blueprint, '01_novel/outlines/blueprint.yaml')
  assert.equal(PATHS.chaptersDir, '01_novel/chapters')
  assert.equal(PATHS.eventsDir, '01_novel/events')
  assert.equal(PATHS.ledgerCacheFile, '.novel-workbench/cache/story-ledger.v2.json')
  assert.equal(PATHS.historyDir, '.novel-workbench/history')
})

test('the event Spec binds prose to an outline sentence, not to a position', () => {
  // The ordinal is a stable handle for the file; `outline_text` is the binding.
  // Index-binding would let an insert in the outline silently re-point every
  // later file with no validator able to see it.
  assert.deepEqual(SPECS.event.required, ['schema', 'unit_id', 'ordinal', 'outline_text', 'word_count'])
  const ok = validateRecord('event', {
    schema: SCHEMA_IDS.event,
    unit_id: 'unit_v01_u01',
    ordinal: 3,
    outline_text: '他在雨里站了很久。',
    word_count: 42,
  })
  assert.deepEqual(ok, [])

  const missing = validateRecord('event', { schema: SCHEMA_IDS.event, unit_id: 'unit_v01_u01', ordinal: 1 })
  assert.deepEqual(
    missing.filter((issue) => issue.code === 'schema_missing_field').map((issue) => issue.path).sort(),
    ['outline_text', 'word_count'],
  )

  // A position is not an identity: an event file carries no `id`.
  const withId = validateRecord('event', {
    schema: SCHEMA_IDS.event, id: 'event_1', unit_id: 'unit_v01_u01', ordinal: 1, outline_text: 'x', word_count: 0,
  })
  assert.equal(withId.some((issue) => issue.code === 'schema_unknown_field' && issue.path === 'id'), true)
})

test('needs_completion is declared for the fields an author must still fill', () => {
  assert.deepEqual(NEEDS_COMPLETION_FIELDS.chapter, ['summary'])
  assert.ok(NEEDS_COMPLETION_FIELDS.character.includes('profile.appearance'))
  assert.ok(NEEDS_COMPLETION_FIELDS.foreshadowing.includes('description'))
  for (const name of Object.keys(NEEDS_COMPLETION_FIELDS)) {
    assert.ok(Object.prototype.hasOwnProperty.call(SPECS, name), `${name} is not a Spec`)
  }
})

test('a planned volume that acquired chapters is flagged, not hidden', () => {
  // The canvas deliberately still renders such a volume's chapters rather than
  // hiding real work behind a status label, so the inconsistency has to be
  // reported where the author will act on it.
  const volumes = [
    { id: 'vol_a', status: 'active', title: '活跃卷' },
    { id: 'vol_b', status: 'planned', title: '预规划卷' },
    { id: 'vol_c', status: 'planned', title: '空的预规划卷' },
  ]
  const chapters = [{ id: 'chapter_001', volume_id: 'vol_a' }, { id: 'chapter_002', volume_id: 'vol_b' }]

  const issues = findVolumeStatusIssues(volumes, chapters)
  assert.equal(issues.length, 1, 'only the planned volume holding a chapter is reported')
  assert.equal(issues[0].code, 'volume_status_mismatch')
  // A warning, not an error: the work is still readable and savable, and the
  // author simply has to promote the volume.
  assert.equal(issues[0].severity, 'warning')
  assert.match(issues[0].message, /vol_b/)
  assert.match(issues[0].message, /1 章/)

  // A planned volume with no chapters is the legal outline-only case.
  assert.deepEqual(findVolumeStatusIssues(volumes, [{ id: 'chapter_001', volume_id: 'vol_a' }]), [])
  // An active volume with chapters is correct, and one with none is not this rule's job.
  assert.deepEqual(findVolumeStatusIssues([{ id: 'vol_a', status: 'active', title: 'A' }], []), [])
  // Chapters with no volume (Flat mode) cannot contradict any volume's status.
  assert.deepEqual(findVolumeStatusIssues(volumes, [{ id: 'chapter_001', volume_id: null }]), [])
})

test('a presence judgement has three verdicts and never folds unknown into warning', () => {
  assert.deepEqual(PRESENCE_VERDICT, { error: 'error', warning: 'warning', unknown: 'unknown' })

  // A chapter that asserts presence is consistent with itself: no finding at all.
  assert.equal(judgePresence({
    entityId: 'char_a',
    chapterProjection: { story_events: { entities_active: ['char_a'] } },
    entity: { id: 'char_a' },
  }), null)

  // Canon does not declare the entity, so nothing is checkable.
  const undeclared = judgePresence({
    entityId: 'char_ghost',
    chapterProjection: { story_events: { locations_active: ['loc_a'] } },
    entity: null,
  })
  assert.equal(undeclared.verdict, 'unknown')

  // Canon declares the entity but the chapter offers no context either way.
  // This is the case the plan insists must stay `unknown`.
  const noContext = judgePresence({
    entityId: 'char_a',
    chapterProjection: { story_events: {} },
    entity: { id: 'char_a' },
  })
  assert.equal(noContext.verdict, 'unknown')
  assert.notEqual(noContext.verdict, 'warning', 'a data gap is not a suspected conflict')

  // A chapter that names places while omitting a Canon-declared entity is the
  // one contrastable case, and it asks for human confirmation rather than blocking.
  const conflict = judgePresence({
    entityId: 'char_a',
    chapterProjection: { story_events: { locations_active: ['loc_a'] } },
    entity: { id: 'char_a' },
  })
  assert.equal(conflict.verdict, 'warning')

  // A missing id cannot be judged at all.
  assert.equal(judgePresence({ entityId: '', chapterProjection: {} }).verdict, 'unknown')
})

test('a fully valid chapter record produces no issues', () => {
  const issues = validateRecord('chapter', {
    schema: SCHEMA_IDS.chapter,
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
  assert.deepEqual(issues, [])
})

test('foreshadowing target accepts a volume ordinal beside the chapter ordinal', () => {
  const base = {
    schema: SCHEMA_IDS.foreshadowing,
    id: 'fs_volume_target',
    title: '预期回收卷',
    description: '以卷为口径的兑现目标。',
    priority: 'high',
    category: 'promise',
    related_entity_ids: ['char_demo_lead'],
    declared_not_planted: false,
  }
  // The volume ordinal is a peer of the chapter ordinal, and either may stand alone:
  // a work that plans by volume is not forced to invent chapter numbers.
  assert.deepEqual(validateRecord('foreshadowing', { ...base, target: { expected_before_volume: 5 } }), [])
  assert.deepEqual(
    validateRecord('foreshadowing', { ...base, target: { expected_before_chapter: 485, expected_before_volume: 5 } }),
    [],
  )
  // The group stays closed: an unregistered sibling is still rejected.
  const issues = validateRecord('foreshadowing', { ...base, target: { expected_before_volume: 5, expected_before_act: 2 } })
  assert.equal(issues.some((i) => i.code === 'schema_unknown_field'), true)
})
