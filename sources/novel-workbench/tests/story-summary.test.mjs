/**
 * Chapter summary state machine tests.
 *
 * The load-bearing assertion is a machine may propose a summary, never
 * approve one. If that can be bypassed, the review step is decorative.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  REVIEW_BATCH,
  SUMMARY_ACTOR,
  SUMMARY_MAX_LENGTH,
  SUMMARY_MIN_LENGTH,
  SUMMARY_STATES,
  applyReviewDecisions,
  buildReviewQueue,
  nextSummaryState,
  recordGeneratedSummary,
  validateSummary,
} from '../../../plugins/novel-workbench/runtime/core/src/story-summary.mjs'

/** A 40–80 character Chinese summary that satisfies the budget. */
const GOOD_SUMMARY = '示例甲完成系统交接后拒绝继续背锅，决定从示例科技抽身，并保留全部证据链以备后用。'

function chapter(id, ordinal, extra = {}) {
  return { id, ordinal, volume_id: extra.volume_id ?? null, summary: '', summary_status: 'empty', ...extra }
}

test('the three summary states are the frozen schema values', () => {
  assert.deepEqual(SUMMARY_STATES, ['empty', 'generated', 'reviewed'])
  assert.equal(SUMMARY_MIN_LENGTH, 40)
  assert.equal(SUMMARY_MAX_LENGTH, 80)
})

test('AI and scripts may never mark a summary reviewed', () => {
  for (const actor of [SUMMARY_ACTOR.ai, SUMMARY_ACTOR.script]) {
    const verdict = nextSummaryState({ from: 'generated', to: 'reviewed', actor })
    assert.equal(verdict.ok, false, `${actor} must not be able to approve`)
    assert.equal(verdict.code, 'review_requires_human')
    assert.equal(verdict.state, 'generated', 'the state must not move')
  }
  assert.equal(nextSummaryState({ from: 'generated', to: 'reviewed', actor: SUMMARY_ACTOR.human }).ok, true)
})

test('no machine may downgrade a reviewed summary; a human may reopen it', () => {
  // A regeneration pass must not be able to silently demote an approved chapter:
  // an approval any automated re-run can overwrite is not an approval.
  for (const actor of [SUMMARY_ACTOR.script, SUMMARY_ACTOR.ai]) {
    const denied = nextSummaryState({ from: 'reviewed', to: 'generated', actor })
    assert.equal(denied.ok, false, `${actor} must not downgrade an approved summary`)
    assert.equal(denied.code, 'review_downgrade_denied')
    assert.equal(denied.state, 'reviewed', 'the state does not move')
  }
  // A human reopens it deliberately.
  assert.equal(nextSummaryState({ from: 'reviewed', to: 'generated', actor: SUMMARY_ACTOR.human }).ok, true)
})

test('the AI may move a chapter into generated', () => {
  assert.equal(nextSummaryState({ from: 'empty', to: 'generated', actor: SUMMARY_ACTOR.ai }).ok, true)
  assert.equal(nextSummaryState({ from: 'empty', to: 'empty', actor: SUMMARY_ACTOR.ai }).ok, true)
})

test('an out-of-vocabulary state is rejected rather than coerced', () => {
  assert.equal(nextSummaryState({ from: 'empty', to: 'approved', actor: SUMMARY_ACTOR.human }).code, 'unknown_state')
  assert.equal(nextSummaryState({ from: 'draft', to: 'reviewed', actor: SUMMARY_ACTOR.human }).code, 'unknown_state')
})

test('an empty summary is informational, never blocking', () => {
  const issues = validateSummary({ text: '', status: 'empty' })
  assert.deepEqual(issues, [{ severity: 'info', code: 'chapter_summary_empty', message: '本章尚无摘要' }])
  assert.equal(issues.every((issue) => issue.severity !== 'error'), true, 'creation must not be blocked')
})

test('a generated or reviewed summary must carry text', () => {
  for (const status of ['generated', 'reviewed']) {
    const issues = validateSummary({ text: '', status })
    assert.equal(issues.some((issue) => issue.severity === 'error'), true, `${status} with no text is an error`)
  }
})

test('the 40–80 character budget is enforced as a warning, not a hard failure', () => {
  const good = validateSummary({ text: GOOD_SUMMARY, status: 'reviewed' })
  assert.deepEqual(good, [], `the fixture summary must be within budget: ${[...GOOD_SUMMARY].length} chars`)

  const short = validateSummary({ text: '太短了。', status: 'generated' })
  assert.equal(short.some((issue) => issue.code === 'summary_length_out_of_budget'), true)
  assert.equal(short.every((issue) => issue.severity === 'warning'), true)

  const long = validateSummary({ text: '陆'.repeat(120), status: 'generated' })
  assert.equal(long.some((issue) => issue.code === 'summary_length_out_of_budget'), true)
})

test('markdown and evaluative commentary are flagged', () => {
  const markdown = validateSummary({ text: `**${GOOD_SUMMARY}**`, status: 'generated' })
  assert.equal(markdown.some((issue) => issue.code === 'summary_contains_markdown'), true)

  const marketing = validateSummary({ text: `${GOOD_SUMMARY}，下一章将会更精彩，值得期待。`, status: 'generated' })
  assert.equal(marketing.some((issue) => issue.code === 'summary_contains_commentary'), true)
})

test('a summary marked empty but carrying text is a mismatch', () => {
  const issues = validateSummary({ text: GOOD_SUMMARY, status: 'empty' })
  assert.equal(issues[0].code, 'summary_status_mismatch')
  assert.equal(issues[0].severity, 'warning')
})

test('recordGeneratedSummary writes a draft as generated, never reviewed', () => {
  const result = recordGeneratedSummary({ chapter: chapter('chapter_001', 1), summary: GOOD_SUMMARY })
  assert.equal(result.ok, true)
  assert.equal(result.update.to, 'generated')
  assert.equal(result.update.summary, GOOD_SUMMARY)

  // An out-of-budget draft is still recorded, with the warning attached.
  const short = recordGeneratedSummary({ chapter: chapter('chapter_002', 2), summary: '太短。' })
  assert.equal(short.ok, true)
  assert.equal(short.update.to, 'generated')
  assert.ok(short.issues.some((issue) => issue.code === 'summary_length_out_of_budget'))
})

test('recordGeneratedSummary refuses an empty draft for a non-empty state', () => {
  const result = recordGeneratedSummary({ chapter: chapter('chapter_001', 1), summary: '' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'summary_missing_text')
})

test('accepting a draft is a human act and produces a reviewed update', () => {
  const chapters = [chapter('chapter_001', 1, { summary: GOOD_SUMMARY, summary_status: 'generated' })]
  const { updates, rejected } = applyReviewDecisions({
    chapters,
    decisions: [{ id: 'chapter_001', action: 'accept' }],
  })
  assert.deepEqual(rejected, [])
  assert.equal(updates.length, 1)
  assert.equal(updates[0].from, 'generated')
  assert.equal(updates[0].to, 'reviewed')
})

test('the review surface refuses to approve a machine-written draft on behalf of a machine', () => {
  const chapters = [chapter('chapter_001', 1, { summary: GOOD_SUMMARY, summary_status: 'generated' })]
  const { updates, rejected } = applyReviewDecisions({
    chapters,
    decisions: [{ id: 'chapter_001', action: 'accept' }],
    actor: SUMMARY_ACTOR.ai,
  })
  assert.deepEqual(updates, [])
  assert.equal(rejected[0].code, 'review_requires_human')
})

test('edit_and_accept replaces the text and requires it to be present', () => {
  const chapters = [chapter('chapter_001', 1, { summary: '旧草稿', summary_status: 'generated' })]

  const edited = applyReviewDecisions({
    chapters,
    decisions: [{ id: 'chapter_001', action: 'edit_and_accept', summary: GOOD_SUMMARY }],
  })
  assert.equal(edited.rejected.length, 0)
  assert.equal(edited.updates[0].summary, GOOD_SUMMARY)
  assert.equal(edited.updates[0].to, 'reviewed')

  const missing = applyReviewDecisions({
    chapters,
    decisions: [{ id: 'chapter_001', action: 'edit_and_accept' }],
  })
  assert.equal(missing.updates.length, 0)
  assert.equal(missing.rejected[0].code, 'summary_required')
})

test('send_back clears the text and returns the chapter to empty', () => {
  const chapters = [chapter('chapter_001', 1, { summary: GOOD_SUMMARY, summary_status: 'generated' })]
  const { updates, rejected } = applyReviewDecisions({
    chapters,
    decisions: [{ id: 'chapter_001', action: 'send_back' }],
  })
  assert.deepEqual(rejected, [])
  assert.equal(updates[0].to, 'empty')
  assert.equal(updates[0].summary, '', 'stale text must not survive a send-back')
})

test('review decisions reject unknown chapters and unknown actions without widening scope', () => {
  const chapters = [chapter('chapter_001', 1, { summary: GOOD_SUMMARY, summary_status: 'generated' })]
  const { updates, rejected } = applyReviewDecisions({
    chapters,
    decisions: [
      { id: 'chapter_999', action: 'accept' },
      { id: 'chapter_001', action: 'publish' },
    ],
  })
  assert.deepEqual(updates, [])
  assert.equal(rejected.length, 2)
  assert.equal(rejected[0].code, 'chapter_not_found')
  assert.equal(rejected[1].code, 'unknown_action')
})

test('a multi-volume work batches the queue by its blueprint volumes', () => {
  const volumes = [
    { id: 'vol_a', order: 1, status: 'active', title: '卷一' },
    { id: 'vol_b', order: 2, status: 'active', title: '卷二' },
    { id: 'vol_c', order: 3, status: 'planned', title: '卷三（预规划）' },
  ]
  const chapters = [
    chapter('chapter_001', 1, { volume_id: 'vol_a' }),
    chapter('chapter_002', 2, { volume_id: 'vol_a' }),
    chapter('chapter_003', 3, { volume_id: 'vol_b' }),
    chapter('chapter_004', 4, { volume_id: null }),
  ]

  const queue = buildReviewQueue({ chapters, volumes })
  assert.equal(queue.mode, REVIEW_BATCH.byVolume)
  assert.equal(queue.total, 4)
  assert.deepEqual(queue.batches.map((batch) => batch.key), ['vol_a', 'vol_b', 'vol_c', '\u0000unassigned'])
  assert.equal(queue.batches[0].chapters.length, 2)
  // A planned volume is still a review unit even with no chapters yet.
  assert.equal(queue.batches[2].chapters.length, 0)
  assert.equal(queue.batches[2].volume_status, 'planned')
  // A chapter whose volume the blueprint does not declare lands in the overflow
  // unit rather than disappearing from the queue.
  assert.equal(queue.batches[3].title, '未定卷（暂存区）')
})

test('a Flat work is reviewed as one whole-book batch, never by fixed count', () => {
  const chapters = Array.from({ length: 37 }, (_, index) => chapter(`chapter_${String(index + 1).padStart(3, '0')}`, index + 1))
  const queue = buildReviewQueue({ chapters, volumes: [] })
  assert.equal(queue.mode, REVIEW_BATCH.wholeBook)
  assert.equal(queue.batches.length, 1)
  assert.equal(queue.batches[0].key, 'whole_book')
  assert.equal(queue.batches[0].chapters.length, 37, 'a fixed batch size would have split this')
  assert.equal(queue.total, 37)
})

test('the queue orders chapters by ordinal and counts each state', () => {
  const chapters = [
    chapter('chapter_003', 3, { summary_status: 'reviewed', summary: GOOD_SUMMARY }),
    chapter('chapter_001', 1, { summary_status: 'empty' }),
    chapter('chapter_002', 2, { summary_status: 'generated', summary: GOOD_SUMMARY }),
  ]
  const queue = buildReviewQueue({ chapters })
  assert.deepEqual(queue.batches[0].chapters.map((entry) => entry.id), ['chapter_001', 'chapter_002', 'chapter_003'])
  assert.deepEqual(queue.counts, { empty: 1, generated: 1, reviewed: 1 })
})

test('the queue can filter to one state for a focused review pass', () => {
  const chapters = [
    chapter('chapter_001', 1, { summary_status: 'generated', summary: GOOD_SUMMARY }),
    chapter('chapter_002', 2, { summary_status: 'reviewed', summary: GOOD_SUMMARY }),
    chapter('chapter_003', 3, { summary_status: 'empty' }),
  ]
  const queue = buildReviewQueue({ chapters, filterStatus: 'generated' })
  assert.equal(queue.total, 1)
  assert.deepEqual(queue.batches[0].chapters.map((entry) => entry.id), ['chapter_001'])
  // The counts still describe the whole work, so the reviewer sees the backlog.
  assert.deepEqual(queue.counts, { empty: 1, generated: 1, reviewed: 1 })
})

test('each queue entry carries its own validation issues', () => {
  const chapters = [chapter('chapter_001', 1, { summary_status: 'generated', summary: '太短。' })]
  const queue = buildReviewQueue({ chapters })
  const entry = queue.batches[0].chapters[0]
  assert.ok(entry.issues.some((issue) => issue.code === 'summary_length_out_of_budget'))
})

test('a chapter created by the scaffold starts in the empty state and is reviewable', () => {
  // `empty` is the new-chapter state, and acceptance is that
  // such a chapter has a *legal* summary state — not that content is invented
  // for it, which non-goal 10 forbids.
  const created = { id: 'chapter_001', ordinal: 1, volume_id: null, summary: '', summary_status: 'empty' }
  assert.deepEqual(validateSummary({ text: created.summary, status: created.summary_status }), [
    { severity: 'info', code: 'chapter_summary_empty', message: '本章尚无摘要' },
  ])
  const queue = buildReviewQueue({ chapters: [created] })
  assert.equal(queue.counts.empty, 1)
  assert.equal(queue.batches[0].chapters.length, 1)

  // And it can be driven through the full lifecycle.
  const generated = recordGeneratedSummary({ chapter: created, summary: GOOD_SUMMARY })
  assert.equal(generated.ok, true)
  const reviewed = applyReviewDecisions({
    chapters: [{ ...created, summary: GOOD_SUMMARY, summary_status: 'generated' }],
    decisions: [{ id: 'chapter_001', action: 'accept' }],
  })
  assert.equal(reviewed.updates[0].to, 'reviewed')
})
