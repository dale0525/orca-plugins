/**
 * Prose anchors — the inline tags that locate a story fact inside the prose.
 *
 * The design question this module answers: a chapter's `story_events` block says
 * *what* happened, but never *where in the manuscript*. A foreshadowing record
 * reads "本事件推进了 fs_early_coin_stake", and the writer who wants to see the
 * sentence that did it has to search. The frame that settled this draws the tag
 * inline, between two sentences, as a chip — so the locator has to live in the
 * body.
 *
 * ## Why the marker is inline and not a frontmatter offset
 *
 * The alternative — a list in Frontmatter holding a paragraph index and a
 * character offset — was rejected because this repository treats out-of-app
 * edits as normal. An offset is invalidated by any edit before it, and nothing
 * in the file records that it went stale. An inline marker moves with the text
 * it sits in: reflow the paragraph and it still points at the same place,
 * because it *is* the place.
 *
 * ## The marker is a pointer, never a copy of the fact
 *
 * The repo has already paid for the other choice once: the same plot beat was
 * registered both on a relation edge and in a character profile, drifted, and
 * had to be collapsed back to a single source. So a marker carries only an
 * address — `kind:id`, plus the lifecycle step for a foreshadowing — and never
 * a title, a description or an entity name. Those stay in `canon/` and in
 * `story_events`; the marker says "this id, here", nothing else. That is also
 * why deleting a marker is recoverable: the fact still exists in Frontmatter.
 *
 * ## Grammar
 *
 * ```
 * 〖kind:id〗          an entity, relation, thread or state change is present here
 * 〖fs:id·action〗     the lifecycle step, for a foreshadowing thread
 * ```
 *
 * The delimiters are U+3016 / U+3017 (lenticular brackets). They were chosen
 * after checking the whole corpus: `〖 〗`, `[[ ]]`, `{{ }}` and `<fs` all occur
 * zero times across every Markdown and YAML file under `works/`, so no existing
 * prose is reinterpreted by turning the syntax on. They also read as Chinese
 * typography rather than as markup leaking into a manuscript.
 *
 * A marker that does not parse is left alone as literal text. Prose is the
 * author's; an unterminated bracket is a typo, not a document that must be
 * rejected.
 */

/**
 * The marker expression, as a global regex.
 *
 * Spliced into the client bundle by `build.mjs` the same way the word-count
 * rule is, because a client fragment cannot `require` a Host module and a
 * second hand-written copy of this grammar would drift from this one.
 */
export const PROSE_ANCHOR_PATTERN = /〖([a-z]+):([A-Za-z0-9_]+)(?:·([a-z]+))?〗/g

/** Every anchor kind, mapped to the `canon/` prefix its id carries. */
export const PROSE_ANCHOR_KINDS = {
  fs: { prefix: 'fs', label: '伏笔' },
  rel: { prefix: 'rel', label: '关系' },
  char: { prefix: 'char', label: '人物' },
  loc: { prefix: 'loc', label: '地点' },
  faction: { prefix: 'faction', label: '势力' },
  item: { prefix: 'item', label: '道具' },
  // The one kind whose ids are declared by the document itself rather than by
  // `canon/`. It has no lifecycle ladder, so a state marker never carries `·action`.
  state: { prefix: 'state', label: '状态' },
}

/**
 * Replace every marker with nothing.
 *
 * Used by the word-count rule: a marker is navigation, not prose, so it must not
 * count toward `word_count`. Measured before this existed: one marker turned an
 * eight-word sentence into eleven (`fs_early_coin_stake` reads as three words,
 * `plant` as one).
 *
 * @param {string} text - body text.
 * @returns {string} the same text with markers removed.
 */
export function stripProseAnchors(text) {
  if (typeof text !== 'string' || text.length === 0) return text
  return text.replace(new RegExp(PROSE_ANCHOR_PATTERN.source, 'g'), '')
}

/**
 * Parse every well-formed marker out of a body.
 *
 * `offset` is the marker's own start index in the body, kept so the editor can
 * round-trip a marker it has not touched and so a report can point at the exact
 * place. It is *not* a durable address — the body itself is.
 *
 * @param {string} body - the document body.
 * @returns {Array<{kind: string, id: string, action: ?string, raw: string, offset: number}>}
 *   markers in document order; malformed brackets are not returned.
 */
export function parseProseAnchors(body) {
  if (typeof body !== 'string' || body.length === 0) return []
  const found = []
  const pattern = new RegExp(PROSE_ANCHOR_PATTERN.source, 'g')
  let match
  while ((match = pattern.exec(body)) !== null) {
    found.push({
      kind: match[1],
      id: match[2],
      action: match[3] === undefined ? null : match[3],
      raw: match[0],
      offset: match.index,
    })
  }
  return found
}

/**
 * Render one anchor back to its source form.
 *
 * The editor serialises a chip with this rather than remembering the text it
 * replaced, so a marker that came from the file and a marker inserted from the
 * menu are written by the same function and cannot diverge.
 *
 * @param {{kind: string, id: string, action: ?string}} anchor - the anchor.
 * @returns {string} the marker text.
 */
export function formatProseAnchor(anchor) {
  const action = anchor && typeof anchor.action === 'string' && anchor.action.length > 0
    ? '·' + anchor.action
    : ''
  return '〖' + anchor.kind + ':' + anchor.id + action + '〗'
}

/**
 * Collect every id `canon/` declares, from a story index projection.
 *
 * Two callers need this set — the save route, which must refuse a marker pointing
 * at nothing, and the continuity lint, which reports the same disagreement — and
 * both already hold an index. Reading the projection rather than re-listing
 * `canon/` keeps one definition of "what ids exist".
 *
 * State-change ids are deliberately absent: they are declared by the document that
 * records them, so putting them here would make a `state` marker resolve against the
 * wrong layer.
 *
 * @param {object} index - a `buildStoryIndex` projection.
 * @returns {Set<string>} every entity, relation and thread id.
 */
export function anchorIdsFromIndex(index) {
  const ids = new Set()
  const entities = index && index.entities
  if (entities && typeof entities === 'object') {
    for (const id of Object.keys(entities)) ids.add(id)
  }
  for (const row of Array.isArray(index && index.relations) ? index.relations : []) {
    if (row && typeof row.id === 'string' && row.id.length > 0) ids.add(row.id)
  }
  const threads = index && index.bible_summary && index.bible_summary.foreshadowing
  for (const row of Array.isArray(threads) ? threads : []) {
    if (row && typeof row.id === 'string' && row.id.length > 0) ids.add(row.id)
  }
  return ids
}

/**
 * Reconcile the markers in a body against the document's records and the canon.
 *
 * This is the "post-processing" half of the decision to allow free editing of
 * anchored prose. Nothing here rewrites the manuscript or the records — it only
 * reports how the two layers disagree, so the writer can fix whichever one is
 * wrong.
 *
 * Two kinds are reconciled against `story_events`, because they are the two whose
 * records carry the id a marker names: `fs` addresses `foreshadowing[].thread_id`,
 * `state` addresses `state_changes[].id`. A `relationship_changes` record names the
 * edge it moved in `rel_id` as well as its two endpoints, but a `rel` marker is a
 * locator like every presence marker — it says "this edge is in this scene", not
 * "this edge moved here" — so existence in `canon/` remains its whole check. A
 * presence marker for the other four kinds asserts nothing beyond presence, and
 * their ids live only in `canon/`.
 *
 * @param {object} options - reconciliation inputs.
 * @param {string} options.body - the document body.
 * @param {object} [options.storyEvents] - the document's `story_events`.
 * @param {Set<string>} [options.knownIds] - every id `canon/` declares.
 * @returns {{anchors: Array<object>, findings: Array<{code: string, severity: string, message: string, anchor: ?object}>}} result.
 */
export function reconcileProseAnchors({ body, storyEvents, knownIds } = {}) {
  const anchors = parseProseAnchors(body)
  const findings = []
  // The distinction is "did the caller tell us what exists", not "is the set
  // non-empty": a work whose canon declares nothing exists too, and a marker in it
  // addresses nothing. A caller that omits the set is saying it cannot check.
  const checkIds = knownIds instanceof Set
  const known = checkIds ? knownIds : new Set()
  const events = storyEvents && typeof storyEvents === 'object' ? storyEvents : {}

  // Both reconciled kinds read the same way: a set of ids the document declares, the
  // field they are declared in, and the label the report calls them by.
  const declared = {
    fs: { ids: collectDeclaredIds(events.foreshadowing, 'thread_id'), field: 'story_events.foreshadowing' },
    state: { ids: collectDeclaredIds(events.state_changes, 'id'), field: 'story_events.state_changes' },
  }

  for (const anchor of anchors) {
    const meta = PROSE_ANCHOR_KINDS[anchor.kind]
    if (meta === undefined) {
      findings.push({
        code: 'prose_anchor_unknown_kind',
        severity: 'error',
        message: `正文标记「${anchor.raw}」的类型 ${anchor.kind} 不在登记范围内`,
        anchor,
      })
      continue
    }
    // A state id is declared by this very document, so `canon/` can never hold it.
    if (checkIds && anchor.kind !== 'state' && !known.has(anchor.id)) {
      findings.push({
        code: 'prose_anchor_unknown_id',
        severity: 'error',
        message: `正文标记「${anchor.raw}」指向的 ${anchor.id} 在设定库中不存在`,
        anchor,
      })
    }
  }

  for (const [kind, record] of Object.entries(declared)) {
    // A marker whose record is gone from this document: the pointer outlived the
    // fact, and the fact is what the ledger consumes. A warning, not an error — a
    // finished chapter edited by its author must still save.
    const marked = new Set()
    for (const anchor of anchors) {
      if (anchor.kind !== kind) continue
      marked.add(anchor.id)
      if (record.ids.has(anchor.id)) continue
      findings.push({
        code: 'prose_anchor_unrecorded',
        severity: 'warning',
        message: `正文里的「${anchor.id}」标记在结构化事件里没有对应记录`,
        anchor,
      })
    }
    // The other direction: a record with no marker. Every chapter written before
    // markers existed is in exactly this state, which is why it is a warning and why
    // it says nothing about the chapter being wrong.
    for (const id of record.ids) {
      if (marked.has(id)) continue
      findings.push({
        code: 'prose_anchor_unlocated',
        severity: 'warning',
        message: `${PROSE_ANCHOR_KINDS[kind].label}记录 ${id} 没有在正文里标出位置`,
        anchor: null,
        field: record.field,
      })
    }
  }

  return { anchors, findings }
}

/**
 * The ids one `story_events` array declares, under the key that carries them.
 * @param {unknown} records - the array, of unknown shape.
 * @param {string} key - the field holding the id.
 * @returns {Set<string>} the declared ids.
 */
function collectDeclaredIds(records, key) {
  const ids = new Set()
  for (const record of Array.isArray(records) ? records : []) {
    const id = record && record[key]
    if (typeof id === 'string' && id.length > 0) ids.add(id)
  }
  return ids
}

/**
 * Reconcile every document's markers in a story index, as continuity findings.
 *
 * The same reconciliation the save route runs, reported instead of enforced: a
 * marker that outlived its record is a warning the writer should see in 连续性巡检,
 * not a reason to refuse a save. Severity follows the existing lint vocabulary —
 * `error` for a broken address, `medium` for a disagreement — so the panel's
 * badges keep meaning what they already mean.
 *
 * Both prose shapes are walked. A work written one file per outline event has no
 * chapters at all, so reading `chapters` alone checked nothing in exactly the works
 * that use the current shape — and still returned an empty list, which reads as a
 * clean bill of health. `chapters` stays first because a chapter is what the report
 * can address by number; an event is addressed by its path.
 *
 * @param {object} index - a `buildStoryIndex` projection.
 * @returns {Array<object>} findings in `lintStory`'s shape.
 */
export function lintProseAnchors(index) {
  const chapters = Array.isArray(index && index.chapters) ? index.chapters : []
  const events = Array.isArray(index && index.events) ? index.events : []
  const knownIds = anchorIdsFromIndex(index)
  const findings = []
  // A chapter is reported by ordinal — the panel turns it into a 第 N 章 button that
  // resolves against `chapters`. An event has an ordinal too, but it counts inside
  // its unit, so the same number names an unrelated chapter; the event's own path is
  // the only address that leads back to the prose.
  const documents = [
    ...chapters.map((chapter) => ({ doc: chapter, ordinal: chapter.ordinal ?? chapter.id ?? 0, label: `第 ${chapter.ordinal ?? chapter.id ?? 0} 章` })),
    ...events.map((event) => ({ doc: event, ordinal: null, label: `${String(event.path || '事件正文')} · ` })),
  ]
  for (const { doc, ordinal, label } of documents) {
    const reconciled = reconcileProseAnchors({
      body: doc.body,
      storyEvents: doc.story_events,
      knownIds,
    })
    for (const finding of reconciled.findings) {
      findings.push({
        code: finding.code,
        severity: finding.severity === 'error' ? 'error' : 'medium',
        chapters: ordinal === null ? [] : [ordinal],
        entityIds: finding.anchor ? [finding.anchor.id] : [],
        message: `${label}${finding.message}`,
        evidence: finding.anchor
          ? [{ chapter: ordinal, field: 'body', value: finding.anchor.raw }]
          : [{ chapter: ordinal, field: finding.field, value: '' }],
      })
    }
  }
  return findings
}
