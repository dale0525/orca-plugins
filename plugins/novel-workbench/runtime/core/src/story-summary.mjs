/**
 * Chapter summary state machine.
 *
 * Three states, and the middle one is what makes the whole thing work:
 *
 *   empty      -> created, no summary yet. A new chapter starts here, which is
 *                 the R12 fix for a create flow that had no legal state to be in.
 *   generated  -> an AI wrote a draft; a human has not confirmed it.
 *   reviewed   -> a human accepted it.
 *
 * The one rule this module exists to enforce is **AI and scripts may never
 * mark a summary `reviewed`**. A generated summary is a proposal, and a pipeline
 * that can quietly promote its own output to "human-approved" makes the review
 * step decorative. `nextSummaryState` therefore consults the actor, not just the
 * requested target.
 *
 * The generation budget is 40–80 Chinese characters, single or two
 * sentences, describing what happens in the chapter. It is validated here rather
 * than trusted, because a summary is read on every card and in AI context.
 */

import { ENUMS } from './story-schema.mjs'

/** Who is asking for a state change. */
export const SUMMARY_ACTOR = { ai: 'ai', script: 'script', human: 'human' }

/** `summary_status` legal values, from the frozen schema. */
export const SUMMARY_STATES = ENUMS.summary_status

/** generation budget, in characters. */
export const SUMMARY_MIN_LENGTH = 40
export const SUMMARY_MAX_LENGTH = 80

/** How a review queue is batched. */
export const REVIEW_BATCH = { byVolume: 'by_volume', wholeBook: 'whole_book' }

/**
 * Decide the next summary state, honouring who is asking.
 *
 * @param {object} options - transition inputs.
 * @param {string} options.from - current state.
 * @param {string} options.to - requested state.
 * @param {string} options.actor - one of SUMMARY_ACTOR.
 * @returns {{ok: boolean, state: string, code?: string, message?: string}} the verdict.
 */
export function nextSummaryState({ from, to, actor }) {
  if (!SUMMARY_STATES.includes(from)) {
    return { ok: false, state: from, code: 'unknown_state', message: `未登记的 summary_status：${from}` }
  }
  if (!SUMMARY_STATES.includes(to)) {
    return { ok: false, state: from, code: 'unknown_state', message: `未登记的 summary_status：${to}` }
  }
  const trusted = actor === SUMMARY_ACTOR.human
  if (to === 'reviewed' && !trusted) {
    // a machine may propose, never approve.
    return {
      ok: false,
      state: from,
      code: 'review_requires_human',
      message: 'AI 与脚本不得自行标记 reviewed，必须由作者或责任编辑确认',
    }
  }
  if (to === 'generated' && !trusted && from === 'reviewed') {
    // No machine may reopen an approved summary on its own — not a script and not
    // an AI. An approval that any automated re-run can overwrite is not an
    // approval, and a regeneration pass that silently demoted a reviewed chapter
    // would be indistinguishable from the author never having reviewed it. A
    // human may reopen it deliberately.
    return {
      ok: false,
      state: from,
      code: 'review_downgrade_denied',
      message: 'AI 与脚本不得把已 reviewed 的摘要降级为 generated，需作者显式重开',
    }
  }
  return { ok: true, state: to }
}

/**
 * Validate a summary body against the budget.
 *
 * Only applies when there is text to validate: an `empty` state legitimately
 * carries `""`, and flagging that would make the new-chapter state unusable.
 *
 * @param {object} options - validation inputs.
 * @param {string} options.text - the summary.
 * @param {string} options.status - the intended status.
 * @returns {Array<{severity: string, code: string, message: string}>} issues.
 */
export function validateSummary({ text, status }) {
  const value = typeof text === 'string' ? text : ''
  const issues = []

  if (status === 'empty') {
    if (value.trim().length > 0) {
      return [{ severity: 'warning', code: 'summary_status_mismatch', message: 'summary_status 为 empty 但摘要非空' }]
    }
    // `empty` is informational, never blocking.
    return [{ severity: 'info', code: 'chapter_summary_empty', message: '本章尚无摘要' }]
  }

  if (value.trim().length === 0) {
    return [{ severity: 'error', code: 'summary_missing_text', message: `${status} 状态的章节必须有摘要文本` }]
  }
  // Chinese characters, so counting code points is the honest measure.
  const length = [...value].length
  if (length < SUMMARY_MIN_LENGTH || length > SUMMARY_MAX_LENGTH) {
    issues.push({
      severity: 'warning',
      code: 'summary_length_out_of_budget',
      message: `摘要长度 ${length} 字，超出 ${SUMMARY_MIN_LENGTH}–${SUMMARY_MAX_LENGTH} 字预算`,
    })
  }
  // no Markdown, no evaluative marketing, no next-chapter guesses.
  if (/[*_`#>[\]()]/.test(value)) {
    issues.push({ severity: 'warning', code: 'summary_contains_markdown', message: '摘要不得包含 Markdown 标记' })
  }
  if (/(值得期待|精彩纷呈|令人|敬请期待|下一章|下章将|将会)/.test(value)) {
    issues.push({
      severity: 'warning',
      code: 'summary_contains_commentary',
      message: '摘要不得包含评价性宣传语或下一章推测',
    })
  }
  return issues
}

/**
 * Batch a review queue the way requires.
 *
 * The plan is explicit that a review batch follows the work's **actual**
 * blueprint volumes, never a fixed chapter count: a fixed size would cut across
 * volume boundaries and ask the author to judge a batch that does not correspond
 * to any unit of the book. A Flat work is a single batch.
 *
 * @param {object} options - batching inputs.
 * @param {Array<{id: string, ordinal: number, volume_id?: string|null, summary?: string, summary_status?: string}>} options.chapters - chapter records.
 * @param {Array<{id: string, order?: number, status?: string, title?: string}>} [options.volumes] - blueprint volumes.
 * @param {string} [options.filterStatus] - only include chapters in this state.
 * @returns {{mode: string, batches: Array<object>, total: number, counts: object}} the queue.
 */
export function buildReviewQueue({ chapters = [], volumes = [], filterStatus = null }) {
  const selected = [...chapters]
    .filter((chapter) => chapter && typeof chapter.id === 'string')
    .filter((chapter) => filterStatus === null || (chapter.summary_status ?? 'empty') === filterStatus)
    .sort(
      (a, b) => (a.ordinal ?? Number.MAX_SAFE_INTEGER) - (b.ordinal ?? Number.MAX_SAFE_INTEGER)
        || String(a.id).localeCompare(String(b.id)),
    )

  const counts = { empty: 0, generated: 0, reviewed: 0 }
  for (const chapter of chapters) {
    const status = chapter?.summary_status ?? 'empty'
    if (Object.prototype.hasOwnProperty.call(counts, status)) counts[status] += 1
  }

  const mode = Array.isArray(volumes) && volumes.length > 0 ? REVIEW_BATCH.byVolume : REVIEW_BATCH.wholeBook

  const entryOf = (chapter) => ({
    id: chapter.id,
    ordinal: chapter.ordinal ?? null,
    volume_id: chapter.volume_id ?? null,
    summary: chapter.summary ?? '',
    summary_status: chapter.summary_status ?? 'empty',
    issues: validateSummary({ text: chapter.summary ?? '', status: chapter.summary_status ?? 'empty' }),
  })

  if (mode === REVIEW_BATCH.wholeBook) {
    return {
      mode,
      total: selected.length,
      counts,
      batches: [{ key: 'whole_book', title: '全书', chapters: selected.map(entryOf) }],
    }
  }

  const ordered = [...volumes].sort((a, b) => (a?.order ?? 0) - (b?.order ?? 0))
  const buckets = new Map(ordered.map((volume) => [volume?.id, []]))
  const unassignedKey = '\u0000unassigned'
  buckets.set(unassignedKey, [])

  for (const chapter of selected) {
    const volumeId = chapter.volume_id ?? null
    const key = volumeId !== null && buckets.has(volumeId) ? volumeId : unassignedKey
    buckets.get(key).push(entryOf(chapter))
  }

  const batches = []
  for (const volume of ordered) {
    const entries = buckets.get(volume?.id) ?? []
    // An empty planned volume is still a real review unit: it is where the
    // author will look for the chapters that have not been written yet.
    if (entries.length === 0 && volume?.status !== 'planned') continue
    batches.push({
      key: volume?.id ?? String(volume?.order ?? ''),
      title: volume?.title ?? volume?.id ?? '未命名卷',
      volume_status: volume?.status ?? null,
      chapters: entries,
    })
  }
  // A chapter that references a volume the blueprint does not declare belongs in
  // the Draft Overflow unit rather than silently vanishing from the queue.
  const overflow = buckets.get(unassignedKey)
  if (overflow.length > 0) {
    batches.push({ key: unassignedKey, title: '未定卷（暂存区）', volume_status: null, chapters: overflow })
  }

  return { mode, total: selected.length, counts, batches }
}

/**
 * Apply a list of review decisions to chapters.
 *
 * Pure: it returns the changes to make rather than mutating anything, so the
 * route layer can preview them and write them through the standard batch path.
 *
 * @param {object} options - decision inputs.
 * @param {Array<object>} options.chapters - chapter records.
 * @param {Array<{id: string, action: string, summary?: string}>} options.decisions - one per chapter.
 * @param {string} [options.actor] - defaults to `human`, because this is the review surface.
 * @returns {{updates: Array<object>, rejected: Array<object>}} the result.
 */
export function applyReviewDecisions({ chapters = [], decisions = [], actor = SUMMARY_ACTOR.human }) {
  const byId = new Map(chapters.filter((c) => c && typeof c.id === 'string').map((c) => [c.id, c]))
  const updates = []
  const rejected = []

  for (const decision of decisions) {
    const chapter = byId.get(decision?.id)
    if (chapter === undefined) {
      rejected.push({ id: decision?.id ?? null, code: 'chapter_not_found', message: '章节不存在' })
      continue
    }
    const from = chapter.summary_status ?? 'empty'

    if (decision.action === 'accept') {
      // Accepting a generated draft is the review act itself; confines it to
      // a human, and the UI only offers it on the review surface.
      const transition = nextSummaryState({ from, to: 'reviewed', actor })
      if (!transition.ok) {
        rejected.push({ id: chapter.id, code: transition.code, message: transition.message })
        continue
      }
      const issues = validateSummary({ text: chapter.summary ?? '', status: 'reviewed' })
      const blocking = issues.filter((issue) => issue.severity === 'error')
      if (blocking.length > 0) {
        rejected.push({ id: chapter.id, code: blocking[0].code, message: blocking[0].message })
        continue
      }
      updates.push({ id: chapter.id, from, to: 'reviewed', summary: chapter.summary ?? '', issues })
      continue
    }

    if (decision.action === 'edit_and_accept') {
      if (typeof decision.summary !== 'string') {
        rejected.push({ id: chapter.id, code: 'summary_required', message: '修改并接受时必须提供摘要文本' })
        continue
      }
      const issues = validateSummary({ text: decision.summary, status: 'reviewed' })
      const blocking = issues.filter((issue) => issue.severity === 'error')
      if (blocking.length > 0) {
        rejected.push({ id: chapter.id, code: blocking[0].code, message: blocking[0].message })
        continue
      }
      const transition = nextSummaryState({ from, to: 'reviewed', actor })
      if (!transition.ok) {
        rejected.push({ id: chapter.id, code: transition.code, message: transition.message })
        continue
      }
      updates.push({ id: chapter.id, from, to: 'reviewed', summary: decision.summary, issues })
      continue
    }

    if (decision.action === 'send_back') {
      // 退回重生成: the summary goes back to `empty` so the generator can run
      // again, and any stale text is cleared rather than left to look approved.
      const transition = nextSummaryState({ from, to: 'empty', actor })
      if (!transition.ok) {
        rejected.push({ id: chapter.id, code: transition.code, message: transition.message })
        continue
      }
      updates.push({ id: chapter.id, from, to: 'empty', summary: '', issues: validateSummary({ text: '', status: 'empty' }) })
      continue
    }

    rejected.push({ id: chapter.id, code: 'unknown_action', message: `未知审阅动作：${decision.action}` })
  }

  return { updates, rejected }
}

/**
 * Record an AI-generated draft: the text arrives and the state
 * becomes `generated`, never `reviewed`.
 *
 * @param {object} options - generation inputs.
 * @param {object} options.chapter - the chapter record.
 * @param {string} options.summary - the generated draft.
 * @param {string} [options.actor] - defaults to `ai`.
 * @returns {{ok: boolean, update?: object, code?: string, message?: string, issues?: Array<object>}} the result.
 */
export function recordGeneratedSummary({ chapter, summary, actor = SUMMARY_ACTOR.ai }) {
  const from = chapter?.summary_status ?? 'empty'
  const transition = nextSummaryState({ from, to: 'generated', actor })
  if (!transition.ok) {
    return { ok: false, code: transition.code, message: transition.message }
  }
  const issues = validateSummary({ text: summary, status: 'generated' })
  const blocking = issues.filter((issue) => issue.severity === 'error')
  if (blocking.length > 0) {
    return { ok: false, code: blocking[0].code, message: blocking[0].message, issues }
  }
  return {
    ok: true,
    update: { id: chapter.id, from, to: 'generated', summary, issues },
    issues,
  }
}
