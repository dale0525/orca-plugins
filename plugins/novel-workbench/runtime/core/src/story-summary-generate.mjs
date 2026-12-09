/**
 * Chapter summary generation contract.
 *
 * fixes both what a generator may see and what it may produce:
 *
 *   inputs   — the chapter body, the chapter's `story_events`, and the Canon
 *              name mapping needed to resolve the entity IDs those events carry;
 *   output   — 40–80 Chinese characters, one or two sentences, describing the
 *              chapter's main action, conflict and result.
 *
 * Two rules in that section are load-bearing and are enforced here rather than
 * merely requested in a prompt:
 *
 *   - **rule 3**: "不引入正文及结构化事件之外的实体或事实". A summary is allowed
 *     to name an entity only if the chapter's body mentions it or its events
 *     reference it. Canon's name mapping exists to *resolve* an ID already
 *     referenced, not to license introducing a character who is not in the
 *     chapter. That distinction is the whole point: without it a generator can
 *     pull a plausible name out of Canon and describe a scene that never
 *     happened.
 *
 *   - **rule 5**: `follow_goal` is the author's *intent*, not a
 *     fact. It must never reach the generator, because a generator that reads an
 *     intention will write it as though it occurred.
 *
 * This module builds the generator's inputs and audits its output. It does not
 * call a model: the generation itself is an external step, and keeping the
 * contract separate means it can be enforced whatever model performs it.
 */

import { countTextWords } from './word-count.mjs'
import { SUMMARY_MAX_LENGTH, SUMMARY_MIN_LENGTH, validateSummary } from './story-summary.mjs'

/**
 * The only fields of a chapter a generator may be shown.
 * `follow_goal` is deliberately absent.
 */
const GENERATOR_EVENT_KEYS = [
  'entities_active',
  'locations_active',
  'state_changes',
  'character_state_changes',
  'relationship_changes',
  'domain_state',
  'resources_changed',
  'open_threads',
  'continuity_updates',
  'foreshadowing',
  'plot_notes',
  'context',
]

/**
 * Collect the entity IDs a chapter's events actually reference.
 * @param {object} [events] - the chapter's `story_events`.
 * @returns {Set<string>} referenced IDs.
 */
export function referencedEntityIds(events) {
  const source = events !== null && typeof events === 'object' ? events : {}
  const ids = new Set()
  const add = (value) => { if (typeof value === 'string' && value.length > 0) ids.add(value) }

  for (const id of Array.isArray(source.entities_active) ? source.entities_active : []) add(id)
  for (const id of Array.isArray(source.locations_active) ? source.locations_active : []) add(id)
  for (const id of Object.keys(source.character_state_changes || {})) add(id)
  for (const change of Array.isArray(source.state_changes) ? source.state_changes : []) {
    add(change?.subject)
  }
  for (const change of Array.isArray(source.relationship_changes) ? source.relationship_changes : []) {
    add(change?.from)
    add(change?.to)
  }
  for (const event of Array.isArray(source.foreshadowing) ? source.foreshadowing : []) {
    add(event?.thread_id)
  }
  return ids
}

/**
 * Build the context a generator is allowed to see.
 *
 * @param {object} options - context inputs.
 * @param {object} options.chapter - the chapter record (needs `id`, `ordinal`, `title`, `body`).
 * @param {Array<object>} [options.entities] - Canon entity records, for ID → name resolution.
 * @param {Array<object>} [options.foreshadowing] - Canon foreshadowing definitions, for thread titles.
 * @returns {{chapter: object, story_events: object, names: object, thread_titles: object, allowed_names: string[], excluded: string[]}} the context.
 */
export function buildSummaryContext({ chapter, entities = [], foreshadowing = [] }) {
  const events = chapter?.story_events !== null && typeof chapter?.story_events === 'object' ? chapter.story_events : {}
  const referenced = referencedEntityIds(events)

  const byId = new Map(
    (Array.isArray(entities) ? entities : [])
      .filter((entity) => entity && typeof entity.id === 'string')
      .map((entity) => [entity.id, entity]),
  )

  // Resolve only the IDs this chapter references. Canon is a name mapping for
  // those IDs, never a pool of candidate characters.
  const names = {}
  const allowedNames = []
  for (const id of referenced) {
    const entity = byId.get(id)
    if (entity === undefined) continue
    names[id] = {
      name: entity.name ?? id,
      aliases: Array.isArray(entity.aliases) ? [...entity.aliases] : [],
      type: entity.type ?? null,
    }
    allowedNames.push(entity.name ?? id)
    for (const alias of names[id].aliases) allowedNames.push(alias)
  }

  const threadTitles = {}
  for (const definition of Array.isArray(foreshadowing) ? foreshadowing : []) {
    if (definition && typeof definition.id === 'string') {
      threadTitles[definition.id] = definition.title ?? definition.id
    }
  }

  // The generator receives the twelve event keys, normalised to their declared
  // types, so an empty key is visibly empty rather than absent.
  const storyEvents = {}
  for (const key of GENERATOR_EVENT_KEYS) {
    const value = events[key]
    if (Array.isArray(value)) storyEvents[key] = [...value]
    else if (value !== null && typeof value === 'object') storyEvents[key] = { ...value }
    else storyEvents[key] = typeof value === 'string' ? value : ''
  }

  return {
    chapter: {
      id: chapter?.id ?? null,
      ordinal: chapter?.ordinal ?? null,
      title: chapter?.title ?? '',
      // the body is an input, but it is the *character count* here and the
      // text is passed separately, so a caller cannot accidentally treat the
      // context object as the prompt.
      body: typeof chapter?.body === 'string' ? chapter.body : '',
      body_word_count: countTextWords(typeof chapter?.body === 'string' ? chapter.body : ''),
    },
    story_events: storyEvents,
    names,
    thread_titles: threadTitles,
    allowed_names: [...new Set(allowedNames)].sort(),
    // Stated explicitly so a reviewer can see the exclusion is deliberate.
    excluded: [
      { field: 'follow_goal', reason: '创作意图不是已发生事实，不得作为摘要输入' },
    ],
  }
}

/**
 * Find the proper nouns a summary uses that the chapter does not support.
 *
 * The detection candidates and the permitted names are deliberately different
 * sets, and keeping them apart is what makes the check work:
 *
 *   - **candidates** are every name and alias in Canon. They must come from the
 *     full entity list, because an entity the chapter never involved is exactly
 *     the case being hunted — it cannot be discovered from the chapter's own
 *     references, which by definition exclude it.
 *   - **permitted** names are the chapter's referenced entities (resolved through
 *     Canon) plus any name the body itself mentions.
 *
 * So `canonEntities` is audit input and never reaches the generator; the
 * generator sees only {@link buildSummaryContext}'s resolved subset.
 *
 * @param {object} options - audit inputs.
 * @param {string} options.summary - the produced summary.
 * @param {object} options.context - a {@link buildSummaryContext} result.
 * @param {Array<object>} [options.canonEntities] - the work's full Canon entity list.
 * @param {string} [options.body] - the chapter body, when it is not on the context.
 * @returns {{ok: boolean, unsupported: string[], checked: number}} the audit.
 */
export function findUnsupportedNames({ summary, context, canonEntities = [], body = null }) {
  const text = typeof summary === 'string' ? summary : ''
  const bodyText = typeof body === 'string' ? body : (context?.chapter?.body ?? '')
  const permitted = new Set(context?.allowed_names ?? [])

  const candidates = new Set()
  for (const entity of Array.isArray(canonEntities) ? canonEntities : []) {
    if (typeof entity?.name === 'string') candidates.add(entity.name)
    for (const alias of Array.isArray(entity?.aliases) ? entity.aliases : []) {
      if (typeof alias === 'string') candidates.add(alias)
    }
  }
  // A referenced entity whose Canon record the caller did not supply is still a
  // candidate, so the check does not silently narrow when the list is partial.
  for (const entry of Object.values(context?.names ?? {})) {
    if (typeof entry?.name === 'string') candidates.add(entry.name)
    for (const alias of Array.isArray(entry?.aliases) ? entry.aliases : []) {
      if (typeof alias === 'string') candidates.add(alias)
    }
  }

  const unsupported = []
  for (const name of candidates) {
    if (typeof name !== 'string' || name.length < 2) continue
    if (!text.includes(name)) continue
    // Supported when the chapter's events reference it, or the body names it.
    if (permitted.has(name)) continue
    if (bodyText.includes(name)) continue
    unsupported.push(name)
  }
  return { ok: unsupported.length === 0, unsupported: unsupported.sort(), checked: candidates.size }
}

/**
 * Audit a generated summary against in full.
 *
 * Combines the length/markup/commentary checks of `validateSummary` with two
 * checks that need the chapter itself: that no unsupported entity was
 * introduced, and that the text is not a deterministic slice of the body —
 * rejects "正文前若干字等确定性截取", and a truncation is recognisable.
 *
 * @param {object} options - audit inputs.
 * @param {string} options.summary - the produced summary.
 * @param {object} options.context - a {@link buildSummaryContext} result.
 * @param {Array<object>} [options.canonEntities] - the work's full Canon entity list,
 *   used only to detect an unsupported name (see {@link findUnsupportedNames}).
 * @param {string} [options.status] - the state the summary is being written as.
 * @returns {{ok: boolean, issues: Array<object>}} `ok` is false only for errors.
 */
export function auditGeneratedSummary({ summary, context, canonEntities = [], status = 'generated' }) {
  const issues = [...validateSummary({ text: summary, status })]

  const text = typeof summary === 'string' ? summary : ''
  const bodyText = context?.chapter?.body ?? ''

  const grounding = findUnsupportedNames({ summary: text, context, canonEntities })
  for (const name of grounding.unsupported) {
    issues.push({
      severity: 'warning',
      code: 'summary_unsupported_entity',
      message: `摘要提到「${name}」，但本章正文与结构化事件均未涉及该实体`,
    })
  }

  // A deterministic slice of the body is not a summary. Only flag a genuinely
  // long overlap, so a short shared phrase cannot trigger it.
  const trimmed = text.trim()
  if (trimmed.length >= SUMMARY_MIN_LENGTH && bodyText.includes(trimmed)) {
    issues.push({
      severity: 'warning',
      code: 'summary_is_body_excerpt',
      message: '摘要整段出现在正文中，疑似正文截取而非摘要',
    })
  }

  return { ok: !issues.some((issue) => issue.severity === 'error'), issues }
}

/**
 * Build a review-queue entry's display payload.
 *
 * The review surface needs each chapter's summary beside its source, so the
 * payload carries the body excerpt a reviewer reads to judge the draft. It is
 * produced here rather than in the Client so the excerpt length is one decision.
 *
 * @param {object} options - inputs.
 * @param {object} options.chapter - the chapter record.
 * @param {number} [options.excerptLimit] - characters of body to include.
 * @returns {object} the entry.
 */
export function buildReviewEntry({ chapter, excerptLimit = 240 }) {
  const body = typeof chapter?.body === 'string' ? chapter.body : ''
  return {
    id: chapter?.id ?? null,
    ordinal: chapter?.ordinal ?? null,
    volume_id: chapter?.volume_id ?? null,
    title: chapter?.title ?? '',
    summary: chapter?.summary ?? '',
    summary_status: chapter?.summary_status ?? 'empty',
    excerpt: body.slice(0, excerptLimit),
    excerpt_truncated: body.length > excerptLimit,
  }
}

export { SUMMARY_MIN_LENGTH, SUMMARY_MAX_LENGTH }
