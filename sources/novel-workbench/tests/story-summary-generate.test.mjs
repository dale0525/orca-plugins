/**
 * Summary generation contract tests.
 *
 * The two rules worth guarding hardest are the ones that fail silently in
 * practice: a generator must not be shown the author's intent, and it must not
 * name an entity the chapter never involved.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  auditGeneratedSummary,
  buildReviewEntry,
  buildSummaryContext,
  findUnsupportedNames,
  referencedEntityIds,
} from '../../../plugins/novel-workbench/runtime/core/src/story-summary-generate.mjs'

const GOOD = '示例甲完成系统交接后拒绝继续背锅，决定从示例科技抽身，并保留全部证据链以备日后维权之用。'

function chapter(extra = {}) {
  return {
    id: 'chapter_001',
    ordinal: 1,
    volume_id: null,
    title: '高楼新令',
    body: '示例甲走进示例科技总部，把工牌放在桌上。示例丙宣布自己出任技术总监。',
    summary_status: 'empty',
    follow_goal: '读者要追看主角会不会继续当顶级牛马。',
    story_events: {
      entities_active: ['char_demo_lead'],
      locations_active: ['loc_demo_hq'],
      state_changes: ['示例丙被宣布为新任技术总监'],
      character_state_changes: { char_demo_lead: '决定抽身离职' },
      relationship_changes: [],
      domain_state: {},
      resources_changed: [],
      open_threads: [],
      continuity_updates: [],
      foreshadowing: [{ thread_id: 'fs_arch_crash', action: 'plant', description: '埋下隐患' }],
      plot_notes: [],
      context: '离职交接日',
    },
    ...extra,
  }
}

const ENTITIES = [
  { id: 'char_demo_lead', type: 'character', name: '示例甲', aliases: ['示例经理'] },
  { id: 'char_demo_support', type: 'character', name: '示例丙', aliases: [] },
  { id: 'char_uninvolved', type: 'character', name: '示例乙', aliases: ['示例师兄'] },
  { id: 'loc_demo_hq', type: 'location', name: '示例科技总部', aliases: ['示例园区'] },
]

const THREADS = [{ id: 'fs_arch_crash', title: '错误配置导致系统崩溃' }]

test('referencedEntityIds collects every ID the events actually name', () => {
  const ids = referencedEntityIds(chapter().story_events)
  assert.deepEqual([...ids].sort(), ['char_demo_lead', 'fs_arch_crash', 'loc_demo_hq'])
})

test('referencedEntityIds tolerates missing and malformed events', () => {
  assert.equal(referencedEntityIds(undefined).size, 0)
  assert.equal(referencedEntityIds(null).size, 0)
  assert.equal(referencedEntityIds({ entities_active: 'not-an-array' }).size, 0)
  assert.equal(referencedEntityIds({ relationship_changes: [{ from: 'a', change: 'x' }] }).has('a'), true)
})

test('follow_goal never reaches the generator', () => {
  const context = buildSummaryContext({ chapter: chapter(), entities: ENTITIES, foreshadowing: THREADS })

  // The intent must not be anywhere in what a generator is shown.
  const serialized = JSON.stringify(context)
  assert.equal(serialized.includes('顶级牛马'), false, 'the author intent must not be an input')
  assert.equal('follow_goal' in context.chapter, false)
  assert.equal('follow_goal' in context.story_events, false)
  // ...and the exclusion is stated, so a reviewer can see it is deliberate.
  assert.deepEqual(context.excluded, [
    { field: 'follow_goal', reason: '创作意图不是已发生事实，不得作为摘要输入' },
  ])
})

test('the context carries all twelve event keys with their declared empty types', () => {
  const context = buildSummaryContext({ chapter: chapter(), entities: ENTITIES })
  assert.equal(Object.keys(context.story_events).length, 12)
  assert.deepEqual(context.story_events.entities_active, ['char_demo_lead'])
  assert.deepEqual(context.story_events.domain_state, {})
  assert.deepEqual(context.story_events.plot_notes, [])
  assert.equal(context.story_events.context, '离职交接日')
})

test('only the IDs this chapter references are resolved to names', () => {
  const context = buildSummaryContext({ chapter: chapter(), entities: ENTITIES, foreshadowing: THREADS })

  assert.deepEqual(Object.keys(context.names).sort(), ['char_demo_lead', 'loc_demo_hq'])
  // An entity Canon knows but this chapter never involves is not offered as a
  // candidate name, which is what stops a generator inventing a scene with it.
  assert.equal('char_uninvolved' in context.names, false)
  assert.equal(context.allowed_names.includes('示例乙'), false)
  assert.equal(context.allowed_names.includes('示例经理'), true, 'the alias of a referenced entity is allowed')
  assert.equal(context.thread_titles.fs_arch_crash, '错误配置导致系统崩溃')
})

test('an entity referenced but absent from Canon is simply unnamed, not invented', () => {
  const context = buildSummaryContext({
    chapter: chapter({ story_events: { entities_active: ['char_unknown'] } }),
    entities: ENTITIES,
  })
  assert.deepEqual(context.names, {})
  assert.deepEqual(context.allowed_names, [])
})

test('a grounded summary produces no issues', () => {
  const context = buildSummaryContext({ chapter: chapter(), entities: ENTITIES, foreshadowing: THREADS })
  const audit = auditGeneratedSummary({ summary: GOOD, context, canonEntities: ENTITIES })
  assert.deepEqual(audit.issues, [])
  assert.equal(audit.ok, true)
})

test('naming an entity the chapter never involved is flagged', () => {
  const context = buildSummaryContext({ chapter: chapter(), entities: ENTITIES, foreshadowing: THREADS })
  const summary = '示例甲与示例乙在后山结盟，决定共同离开示例科技，并保留全部证据链以备日后维权之用。'

  const grounding = findUnsupportedNames({ summary, context, canonEntities: ENTITIES })
  assert.equal(grounding.ok, false)
  assert.deepEqual(grounding.unsupported, ['示例乙'], 'the uninvolved character is the offending name')
  assert.ok(grounding.checked >= ENTITIES.length, 'every Canon name is a detection candidate')

  const audit = auditGeneratedSummary({ summary, context, canonEntities: ENTITIES })
  assert.equal(audit.issues.some((issue) => issue.code === 'summary_unsupported_entity'), true)
})

test('a name the chapter body mentions is supported even without events', () => {
  // The body is the other permitted source ("正文及结构化事件").
  const bodyChapter = chapter({
    body: '示例甲在电梯里遇到示例乙，两人没有说话。',
    story_events: { entities_active: ['char_demo_lead'] },
  })
  const context = buildSummaryContext({ chapter: bodyChapter, entities: ENTITIES })
  const summary = '示例甲在电梯里遇到示例乙，两人没有说话，她随后独自离开并整理证据以备日后维权之用。'
  assert.equal(findUnsupportedNames({ summary, context, canonEntities: ENTITIES }).ok, true)
})

test('a recognized alias is supported, and an unrecognized name is not', () => {
  const context = buildSummaryContext({ chapter: chapter(), entities: ENTITIES, foreshadowing: THREADS })
  const alias = '示例经理完成系统交接后拒绝继续背锅，决定从示例科技抽身，并保留全部证据链以备日后维权之用。'
  assert.equal(findUnsupportedNames({ summary: alias, context, canonEntities: ENTITIES }).ok, true)
  // A Canon name nobody involved does appear in Canon, so it is a candidate and
  // would be flagged; the alias above is permitted because its entity is involved.
  const stranger = '示例甲与示例乙一同离开示例科技，并保留全部证据链以备日后维权之用，随后各自返乡。'
  assert.equal(findUnsupportedNames({ summary: stranger, context, canonEntities: ENTITIES }).ok, false)
})

test('a summary that is a slice of the body is flagged as an excerpt', () => {
  const longBody = '示例甲走进示例科技总部，把工牌放在桌上。示例丙宣布自己出任技术总监，会议室里没有人反对这个安排。'
  const context = buildSummaryContext({
    chapter: chapter({ body: longBody }),
    entities: ENTITIES,
  })
  // The whole long body, verbatim: a truncation, not a summary.
  const audit = auditGeneratedSummary({ summary: longBody, context, canonEntities: ENTITIES })
  assert.equal(audit.issues.some((issue) => issue.code === 'summary_is_body_excerpt'), true)
})

test('the length and markup rules from the state machine still apply here', () => {
  const context = buildSummaryContext({ chapter: chapter(), entities: ENTITIES })
  const tooShort = auditGeneratedSummary({ summary: '太短。', context, canonEntities: ENTITIES })
  assert.equal(tooShort.issues.some((issue) => issue.code === 'summary_length_out_of_budget'), true)

  const markdown = auditGeneratedSummary({ summary: `**${GOOD}**`, context, canonEntities: ENTITIES })
  assert.equal(markdown.issues.some((issue) => issue.code === 'summary_contains_markdown'), true)

  const marketing = auditGeneratedSummary({ summary: `${GOOD}，下一章将会更精彩。`, context, canonEntities: ENTITIES })
  assert.equal(marketing.issues.some((issue) => issue.code === 'summary_contains_commentary'), true)
})

test('warnings do not block, errors do', () => {
  const context = buildSummaryContext({ chapter: chapter(), entities: ENTITIES })
  // A length warning leaves the draft writable.
  assert.equal(auditGeneratedSummary({ summary: '太短。', context, canonEntities: ENTITIES }).ok, true)
  // An empty summary for a non-empty state is an error.
  assert.equal(auditGeneratedSummary({ summary: '', context, status: 'generated' }).ok, false)
})

test('a review entry carries the summary beside a bounded excerpt of its source', () => {
  const longBody = '甲'.repeat(500)
  const entry = buildReviewEntry({ chapter: { ...chapter(), body: longBody, summary: GOOD, summary_status: 'generated' } })
  assert.equal(entry.id, 'chapter_001')
  assert.equal(entry.summary, GOOD)
  assert.equal(entry.summary_status, 'generated')
  assert.equal([...entry.excerpt].length, 240)
  assert.equal(entry.excerpt_truncated, true)

  const short = buildReviewEntry({ chapter: { ...chapter(), body: '短正文' } })
  assert.equal(short.excerpt, '短正文')
  assert.equal(short.excerpt_truncated, false)
})

test('a review entry for a chapter with no body does not throw', () => {
  const entry = buildReviewEntry({ chapter: { id: 'chapter_001', ordinal: 1, title: 'x' } })
  assert.equal(entry.excerpt, '')
  assert.equal(entry.summary_status, 'empty')
})

test('building a context for an empty chapter is safe', () => {
  const context = buildSummaryContext({ chapter: {} })
  assert.equal(context.chapter.id, null)
  assert.equal(Object.keys(context.story_events).length, 12)
  assert.deepEqual(context.allowed_names, [])
})
