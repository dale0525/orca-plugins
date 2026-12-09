/**
 * Story Ledger.
 *
 * The ledger is a **deletable, rebuildable materialised cache**, never a source
 * of truth and never hand-edited. Its inputs are Canon, Blueprint, chapters and
 * screenplay scenes; its outputs are the projections the UI and the AI context
 * consume.
 *
 * Design points the plan fixes and this module implements:
 *
 * - a missing, damaged, version-mismatched or
 *     fingerprint-mismatched ledger rebuilds in full.
 * - writes go through a temp file plus an atomic `rename`, so a
 *     reader never observes half-written JSON.
 * - builds for one work are serialised, so concurrent requests
 *     cannot overwrite each other.
 * - deleting the cache and rebuilding reproduces the same
 *     business projection, timestamps excluded. `buildLedger` is therefore
 *     deterministic — every collection is key-sorted and no iteration order
 *     leaks in.
 * - a cheap `path + size + mtimeMs` fast path decides "probably
 *     unchanged", while the value exposed as `source_fingerprint` is always the
 *     content hash.
 * - `needs_completion` is *derived* — an author who
 *     fills the field makes the marker disappear with no bookkeeping.
 */

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { LIFECYCLE_ORDER, NEEDS_COMPLETION_FIELDS, SCHEMA_IDS, STORY_EVENT_KEYS } from './story-schema.mjs'
import { isLegallyUnplanted } from './story-validate.mjs'

/** Cache format version; a mismatch forces a rebuild. */
export const LEDGER_SCHEMA_VERSION = 2

/** Bumped whenever the projection logic changes; a mismatch forces a rebuild. */
export const LEDGER_BUILDER_VERSION = '3.3.0'

/** Glob-like scope of the recursive fingerprint. */
export const FINGERPRINT_SCOPE = ['canon/**/*.{yaml,yml,md}', '01_novel/**/*.{yaml,md}', '02_screenplay/**/*.md']

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * Resolve a dotted field path on a record.
 * @param {object} record - source record.
 * @param {string} path - e.g. `profile.appearance`.
 * @returns {unknown} the value, or undefined.
 */
function readPath(record, path) {
  return path.split('.').reduce((value, key) => (value === null || value === undefined ? undefined : value[key]), record)
}

function isEmptyValue(value) {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim().length === 0
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'object') return Object.keys(value).length === 0
  return false
}

/**
 * The fields of one record that still need authoring.
 * @param {string} specName - key of SPECS.
 * @param {object} record - the record.
 * @returns {string[]} empty field paths, in declaration order.
 */
export function needsCompletionFor(specName, record) {
  const fields = NEEDS_COMPLETION_FIELDS[specName] || []
  return fields.filter((path) => isEmptyValue(readPath(record, path)))
}

function sortedEntries(map) {
  return Object.fromEntries([...map.entries()].sort(([a], [b]) => a.localeCompare(b)))
}

/** Deterministic string compare for ids. */
function byId(a, b) {
  return String(a?.id ?? '').localeCompare(String(b?.id ?? ''))
}

/**
 * Reading-order comparator, shared so every projection agrees.
 *
 * A chapter with no usable `ordinal` sorts **last**, not first. It is an invalid
 * V2 chapter (the Spec requires an integer ≥ 1), and treating the missing value as
 * zero would place it before chapter 1 — inverting causality, so its foreshadowing
 * events and character state would be replayed as though they happened before the
 * story started. The index already sorts it last; the ledger used to sort it first,
 * which meant the same work had two different reading orders depending on which
 * projection you asked.
 *
 * @param {object} a - first chapter.
 * @param {object} b - second chapter.
 * @returns {number} comparison result.
 */
function byReadingOrder(a, b) {
  const left = Number.isInteger(a?.ordinal) ? a.ordinal : Number.MAX_SAFE_INTEGER
  const right = Number.isInteger(b?.ordinal) ? b.ordinal : Number.MAX_SAFE_INTEGER
  return left - right || byId(a, b)
}

/**
 * Normalise one chapter's `story_events` into its declared 12-key projection.
 *
 * Each key keeps the type declares for it — arrays stay arrays, keyed
 * maps stay maps, the scalar stays a scalar — so a consumer can rely on the
 * shape without re-checking it. An absent key projects to that same empty type
 * rather than `undefined`, which is what makes the key set stable across
 * chapters and lets a consumer iterate it blindly.
 *
 * @param {object} [events] - the chapter's raw `story_events`.
 * @returns {object} all 12 keys, in declaration order.
 */
export function projectStoryEvents(events) {
  const source = events !== null && typeof events === 'object' ? events : {}
  const projection = {}
  for (const key of Object.keys(STORY_EVENT_KEYS)) {
    const declared = STORY_EVENT_KEYS[key]
    const value = source[key]
    if (declared.kind === 'array') {
      projection[key] = Array.isArray(value) ? value.map((item) => (item === null || typeof item !== 'object' ? item : { ...item })) : []
    } else if (declared.kind === 'open_map') {
      // Sorted, so the projection is canonical: the same content always produces
      // the same object whatever order the author's file happened to use.
      projection[key] = value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
        : {}
    } else {
      projection[key] = typeof value === 'string' ? value : ''
    }
  }
  return projection
}

/**
 * Replay the five-step foreshadowing lifecycle across the prose in reading order.
 *
 * Prose is stored one file per event, and a chapter is cut from it afterwards, so
 * the record that a thread moved is written on the EVENT. Reading only chapters
 * therefore missed every planting in a migrated work: the marker existed on disk,
 * the index reported the thread as never planted, and no reader could tell the
 * difference between "not written yet" and "written but invisible". Both shapes
 * are replayed here, ordered by the same rule.
 *
 * Only forward motion is meaningful; a jump such as `plant -> resolve` is a
 * first-class legal path and raises nothing.
 *
 * @param {Array<object>} units - prose units in reading order. Each carries
 *   `{id, ordinal, title, story_events}`; a chapter and an event are both units.
 * @param {Map<string, object>} definitions - foreshadowing definitions by id.
 * @returns {Map<string, object>} thread projections by thread id.
 */
export function projectThreads(units, definitions) {
  const threads = new Map()

  const ensure = (threadId) => {
    if (!threads.has(threadId)) {
      const definition = definitions.get(threadId) ?? null
      threads.set(threadId, {
        id: threadId,
        title: definition?.title ?? threadId,
        known: definition !== null,
        state: 'unplanted',
        first_planted_chapter: null,
        last_advanced_chapter: null,
        last_advanced_ordinal: null,
        dormant_chapters: 0,
        declared_not_planted: definition?.declared_not_planted === true,
        events: [],
      })
    }
    return threads.get(threadId)
  }

  // Definitions that never appear in any chapter still need a projection, so a
  // "declared but not planted" thread is visible.
  for (const id of definitions.keys()) ensure(id)

  const orderedChapters = [...units].sort(byReadingOrder)
  const lastOrdinal = orderedChapters.length > 0
    ? (Number.isInteger(orderedChapters[orderedChapters.length - 1].ordinal) ? orderedChapters[orderedChapters.length - 1].ordinal : 0)
    : 0

  for (const chapter of orderedChapters) {
    for (const event of chapter.story_events?.foreshadowing || []) {
      const threadId = event?.thread_id
      if (typeof threadId !== 'string' || threadId.length === 0) continue
      const thread = ensure(threadId)
      const action = event.action
      thread.events.push({
        chapter_id: chapter.id,
        chapter_ordinal: chapter.ordinal,
        action,
        description: typeof event.description === 'string' ? event.description : '',
      })
      const rank = LIFECYCLE_ORDER.indexOf({ plant: 'planted', advance: 'advancing', escalate: 'escalating', trigger: 'triggered', resolve: 'resolved' }[action])
      if (rank >= 0) {
        thread.state = LIFECYCLE_ORDER[rank]
        thread.last_advanced_chapter = chapter.id
        thread.last_advanced_ordinal = chapter.ordinal ?? null
        if (action === 'plant' && thread.first_planted_chapter === null) {
          thread.first_planted_chapter = chapter.id
        }
      }
    }
  }

  for (const thread of threads.values()) {
    thread.dormant_chapters =
      thread.last_advanced_ordinal === null ? 0 : Math.max(0, lastOrdinal - thread.last_advanced_ordinal)
    thread.event_count = thread.events.length
    thread.events.sort(
      (a, b) => (Number.isInteger(a.chapter_ordinal) ? a.chapter_ordinal : Number.MAX_SAFE_INTEGER)
        - (Number.isInteger(b.chapter_ordinal) ? b.chapter_ordinal : Number.MAX_SAFE_INTEGER)
        || a.chapter_id.localeCompare(b.chapter_id),
    )
  }

  return threads
}

/**
 * Where in the manuscript one prose unit sits, as a phrase the writer reads.
 * @param {object} unit - a prose unit from {@link proseInReadingOrder}.
 * @returns {string} e.g. `第 3 章` or `示例章节 · 事件 2`.
 */
function proseSeatLabel(unit) {
  if (unit.kind === 'chapter') {
    return Number.isInteger(unit.chapter_ordinal) ? `第 ${unit.chapter_ordinal} 章` : '章节'
  }
  const unitTitle = typeof unit.title === 'string' && unit.title.length > 0 ? unit.title : String(unit.unit_id ?? '')
  const eventOrdinal = Number.isInteger(unit.event_ordinal) ? unit.event_ordinal : 0
  return `${unitTitle} · 事件 ${eventOrdinal}`
}

/**
 * The seat fields every history row carries, whichever channel produced it.
 *
 * A row has to say where in the manuscript it happened, and an event has no chapter
 * number: "which unit, which event" is the only address it has. Both the entity and
 * the relation history need exactly this, so it lives here rather than inside one of
 * them.
 *
 * @param {object} unit - a prose unit from {@link buildLedger}'s reading order.
 * @returns {object} the seat fields plus the reader-facing `where` phrase.
 */
function seatOf(unit) {
  return {
    ordinal: unit.ordinal,
    path: unit.kind === 'event' ? String(unit.id) : '',
    kind: unit.kind === 'event' ? 'event' : 'chapter',
    unit_id: unit.unit_id ?? null,
    chapter_id: unit.kind === 'chapter' ? String(unit.id) : null,
    chapter_ordinal: Number.isInteger(unit.chapter_ordinal) ? unit.chapter_ordinal : null,
    event_ordinal: Number.isInteger(unit.event_ordinal) ? unit.event_ordinal : null,
    where: proseSeatLabel(unit),
  }
}

/**
 * Replay every state change onto the entity it names.
 *
 * A state change is the one `story_events` member with an id but no `canon/` file:
 * the prose could say what happened, but nothing could say what it happened TO, so
 * an entity's own history had no reader. `subject` supplies that tie, and this
 * projection is the reader — one record per subject, in reading order, so the
 * Canon record can show what state the thing is in and how it got there.
 *
 * Two channels feed it, because the schema grew a second one and a person must not
 * end up with two histories:
 *
 * - `state_changes` — the newer, addressable channel. Names its entity in `subject`,
 *   carries an id the prose can point at with `〖state:…〗`, and covers every entity
 *   type.
 * - `character_state_changes` — the older `{character id: sentence}` map. It names
 *   its character in the KEY, so it cannot address anything but a character, and a
 *   row from it has no id of its own. Its rows are given a seat-derived id and
 *   marked `source` so a reader can tell which channel wrote what.
 *
 * Entries with no subject are skipped rather than guessed at: a change that names
 * no entity cannot be attributed to one. A subject that Canon never declared is
 * still projected here (nothing is silently dropped); the index reports it as
 * `reference_unregistered` instead.
 *
 * @param {Array<object>} units - prose units in reading order, as built by
 *   {@link buildLedger}'s `proseInReadingOrder`.
 * @returns {Map<string, object>} one `{subject, latest, changes}` per subject.
 */
export function projectEntityStates(units) {
  const states = new Map()

  /** Append one row, keeping `latest` as the last row in reading order. */
  const record = (subject, entry) => {
    if (!states.has(subject)) states.set(subject, { subject, latest: null, changes: [] })
    const state = states.get(subject)
    state.changes.push(entry)
    state.latest = entry
  }

  for (const unit of [...units].sort(byReadingOrder)) {
    const events = unit.story_events ?? {}

    // The addressable channel first: a chapter that writes both channels has the
    // two rows in the order the author's own ids suggest, not in map-key order.
    for (const change of Array.isArray(events.state_changes) ? events.state_changes : []) {
      const subject = typeof change?.subject === 'string' ? change.subject : ''
      if (subject.length === 0) continue
      const stateId = typeof change?.id === 'string' ? change.id : ''
      if (stateId.length === 0) continue
      const entry = {
        id: stateId,
        text: typeof change.text === 'string' ? change.text : '',
        source: 'state_changes',
        ...seatOf(unit),
      }
      if (typeof change.slot === 'string' && change.slot.length > 0) entry.slot = change.slot
      if (typeof change.delta === 'number' && Number.isFinite(change.delta)) entry.delta = change.delta
      if (change.after !== undefined && change.after !== null) entry.after = change.after
      record(subject, entry)
    }

    // Then the older map. Its key IS the character, and its value is the sentence;
    // there is no id to address, so the seat plus the key becomes one.
    const charChanges = events.character_state_changes
    if (charChanges && typeof charChanges === 'object' && !Array.isArray(charChanges)) {
      for (const [characterId, sentence] of Object.entries(charChanges)) {
        if (typeof characterId !== 'string' || characterId.length === 0) continue
        const text = typeof sentence === 'string' ? sentence : ''
        if (text.length === 0) continue
        const seat = seatOf(unit)
        record(characterId, {
          id: `${seat.chapter_id ?? seat.path ?? String(unit.id)}:character_state_changes:${characterId}`,
          text,
          source: 'character_state_changes',
          ...seat,
        })
      }
    }
  }

  return states
}

/**
 * Replay optional `(subject, slot)` container/attribute transitions in reading order.
 *
 * When a change declares both numeric `delta` and numeric `after` on a slot whose
 * previous value was numeric, verifies `prev + delta === after` and records any drift.
 *
 * @param {Array<object>} units - prose units in reading order.
 * @returns {{ slots: Map<string, Record<string, object>>, issues: Array<object> }}
 */
export function projectStateSlots(units) {
  const rawSlots = new Map()
  const issues = []

  for (const unit of [...units].sort(byReadingOrder)) {
    const stateChanges = unit?.story_events?.state_changes
    if (!Array.isArray(stateChanges)) continue
    const seat = seatOf(unit)

    for (const change of stateChanges) {
      const subject = typeof change?.subject === 'string' ? change.subject : ''
      const slot = typeof change?.slot === 'string' ? change.slot : ''
      if (subject.length === 0 || slot.length === 0) continue

      const hasDelta = typeof change.delta === 'number' && Number.isFinite(change.delta)
      const hasAfter =
        typeof change.after === 'string' ||
        typeof change.after === 'boolean' ||
        (typeof change.after === 'number' && Number.isFinite(change.after))
      if (!hasDelta && !hasAfter) continue

      if (!rawSlots.has(subject)) rawSlots.set(subject, new Map())
      const subjectSlots = rawSlots.get(subject)
      const existing = subjectSlots.get(slot)
      const prev = existing ? existing.value : undefined

      if (hasDelta && hasAfter && typeof prev === 'number' && typeof change.after === 'number') {
        const expected = Number((prev + change.delta).toFixed(6))
        if (Math.abs(expected - change.after) > 1e-6) {
          issues.push({
            code: 'state_slot_arithmetic_mismatch',
            subject,
            slot,
            id: typeof change.id === 'string' ? change.id : '',
            prev,
            delta: change.delta,
            expected,
            actual: change.after,
            text: typeof change.text === 'string' ? change.text : '',
            ...seat,
          })
        }
      }

      let nextValue
      if (hasAfter) {
        nextValue = change.after
      } else if (hasDelta && typeof prev === 'number') {
        nextValue = Number((prev + change.delta).toFixed(6))
      } else {
        nextValue = change.delta
      }

      const history = existing ? [...existing.history] : []
      history.push({
        id: typeof change.id === 'string' ? change.id : '',
        ...(hasDelta ? { delta: change.delta } : {}),
        after: nextValue,
        text: typeof change.text === 'string' ? change.text : '',
        where: seat.where,
        path: seat.path,
        chapter_id: seat.chapter_id,
      })

      subjectSlots.set(slot, {
        value: nextValue,
        updated_at: seat.where,
        path: seat.path,
        chapter_id: seat.chapter_id,
        history,
      })
    }
  }

  const slots = new Map()
  for (const [subject, slotMap] of [...rawSlots.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    slots.set(subject, sortedEntries(slotMap))
  }
  return { slots, issues }
}

/**
 * Slice a unified World State Snapshot strictly BEFORE `target` (path or unit id).
 * If `target` is absent (e.g. a brand-new unwritten event), returns the latest state
 * across all recorded prose units.
 *
 * @param {object} ledger - ledger returned by {@link buildLedger}.
 * @param {string|null} [target] - event path or chapter/event id.
 * @returns {{ target: string|null, state_slots: Record<string, Record<string, object>>, relations: Record<string, object>, open_threads: Array<object> }}
 */
export function buildPreEventSnapshot(ledger, target = null) {
  const order = Array.isArray(ledger?.prose_order) ? ledger.prose_order : []
  const rankById = new Map()
  order.forEach((entry, index) => {
    if (entry.id) rankById.set(entry.id, index)
    if (entry.path) rankById.set(entry.path, index)
  })
  const cutoff = target && rankById.has(target) ? rankById.get(target) : order.length

  const beforeCutoff = (row) => {
    const key = row.path || row.chapter_id || ''
    if (!key || !rankById.has(key)) return true
    return rankById.get(key) < cutoff
  }

  const stateSlots = {}
  for (const [subject, slotMap] of Object.entries(ledger?.state_slots || {})) {
    const sliced = {}
    for (const [slot, rec] of Object.entries(slotMap || {})) {
      const prior = (rec.history || []).filter(beforeCutoff)
      if (prior.length === 0) continue
      const latest = prior[prior.length - 1]
      sliced[slot] = {
        value: latest.after,
        updated_at: latest.where,
        path: latest.path,
      }
    }
    if (Object.keys(sliced).length > 0) stateSlots[subject] = sliced
  }

  const relations = {}
  for (const [pairKey, rec] of Object.entries(ledger?.relation_states || {})) {
    const prior = (rec.changes || []).filter(beforeCutoff)
    if (prior.length === 0) continue
    relations[pairKey] = {
      pair: rec.pair,
      latest: prior[prior.length - 1],
    }
  }

  const openThreads = []
  for (const thread of Object.values(ledger?.threads || {})) {
    if (!thread || thread.known === false) continue
    const prior = (thread.events || []).filter((ev) => {
      const key = ev.chapter_id || ''
      return !key || !rankById.has(key) || rankById.get(key) < cutoff
    })
    const state = prior.length === 0 ? 'unplanted' : prior[prior.length - 1].action
    if (state !== 'resolve' && state !== 'resolved') {
      openThreads.push({ id: thread.id, title: thread.title, state, prior_events: prior.length })
    }
  }

  return { target, state_slots: stateSlots, relations, open_threads: openThreads }
}

/**
 * A pair key that does not depend on which end the prose wrote first.
 *
 * A relationship is unordered as a subject: 甲与乙决裂 and 乙与甲决裂 are one edge
 * moving, and `canon/relations.yaml` files the pair once. Keying by the written
 * order would split one edge into two histories depending on which chapter wrote
 * it which way round.
 *
 * @param {string} a - one endpoint id.
 * @param {string} b - the other endpoint id.
 * @returns {string} a stable key for the unordered pair.
 */
function relationPairKey(a, b) {
  const left = String(a ?? '')
  const right = String(b ?? '')
  return left <= right ? `${left}\u0000${right}` : `${right}\u0000${left}`
}

/**
 * Replay every `relationship_changes` entry onto the edge it moved.
 *
 * This is the same idea as {@link projectEntityStates} one level out: an entity has
 * a history of states, an edge has a history of changes. Without it, a work can say
 * what happened between two people and nothing can answer "what is between them
 * now, and how did it get that way" — the relations canvas could list the changes
 * per chapter, but only for works that have chapters, and never as one record.
 *
 * The key is the endpoint pair rather than `rel_id`, deliberately. `rel_id` is
 * required but may be the empty string, which is how a chapter records an edge that
 * `canon/relations.yaml` has not registered; keying on it would put the registered
 * and unregistered halves of the same relationship into two separate histories.
 * Each row still carries its `rel_id`, so a reader can tell which edge record it
 * belongs to.
 *
 * Rows are in reading order and `latest` is the last one, the same contract as
 * {@link projectEntityStates}.
 *
 * @param {Array<object>} units - prose units in reading order.
 * @returns {Map<string, object>} one `{pair, from, to, rel_id, latest, changes}` per edge.
 */
export function projectRelationStates(units) {
  const states = new Map()

  for (const unit of [...units].sort(byReadingOrder)) {
    const changes = Array.isArray(unit.story_events?.relationship_changes)
      ? unit.story_events.relationship_changes
      : []
    for (const change of changes) {
      const from = typeof change?.from === 'string' ? change.from : ''
      const to = typeof change?.to === 'string' ? change.to : ''
      // An edge needs two ends. A row naming fewer than two parties is not a
      // relationship change, and guessing the missing end would invent an edge.
      if (from.length === 0 || to.length === 0) continue
      const key = relationPairKey(from, to)
      if (!states.has(key)) {
        // The pair is stored once, in the order the FIRST row wrote it, so the
        // record reads the way the manuscript introduced it.
        states.set(key, { pair: key, from, to, rel_id: '', latest: null, changes: [] })
      }
      const state = states.get(key)
      const entry = {
        from,
        to,
        rel_id: typeof change.rel_id === 'string' ? change.rel_id : '',
        text: typeof change.change === 'string' ? change.change : '',
        type: typeof change.type === 'string' ? change.type : null,
        sentiment: typeof change.sentiment === 'string' ? change.sentiment : null,
        strength: Number.isInteger(change.strength) ? change.strength : null,
        ...seatOf(unit),
      }
      // The newest registered id wins: a row that names the edge record is better
      // authority than one that does not.
      if (entry.rel_id.length > 0) state.rel_id = entry.rel_id
      state.changes.push(entry)
      state.latest = entry
    }
  }

  return states
}

/**
 * Build the reverse `chapter -> scenes` index from scene `adapted_from` entries
 * A reference to a missing chapter is preserved and reported as
 * `dangling_adaptation_source`; it is never rewritten or dropped.
 * @param {Array<object>} scenes - scene records.
 * @param {Set<string>} chapterIds - the chapter ids that exist.
 * @returns {{index: Map<string, Array<object>>, dangling: Array<object>}} projections.
 */
export function projectAdaptations(scenes, chapterIds) {
  const index = new Map()
  const dangling = []

  for (const scene of [...scenes].sort(byId)) {
    for (const reference of scene.adapted_from || []) {
      const chapterId = reference?.chapter_id
      if (typeof chapterId !== 'string' || chapterId.length === 0) continue
      const entry = {
        scene_id: scene.id,
        episode_id: scene.episode_id ?? null,
        role: reference.role ?? null,
        coverage: reference.coverage ?? null,
        note: typeof reference.note === 'string' ? reference.note : '',
      }
      if (!index.has(chapterId)) index.set(chapterId, [])
      index.get(chapterId).push(entry)
      if (!chapterIds.has(chapterId)) {
        dangling.push({ chapter_id: chapterId, scene_id: scene.id, episode_id: scene.episode_id ?? null })
      }
    }
  }

  for (const entries of index.values()) {
    entries.sort((a, b) => String(a.scene_id).localeCompare(String(b.scene_id)))
  }
  return { index, dangling }
}

/**
 * Build the whole ledger from a work snapshot. Pure and deterministic.
 *
 * @param {object} snapshot - indexed work assets.
 * @param {string} snapshot.projectPath - e.g. `works/demo`.
 * @param {object|null} [snapshot.book] - book record.
 * @param {object|null} [snapshot.world] - world record.
 * @param {Array<object>} [snapshot.entities] - entity records.
 * @param {object|null} [snapshot.relations] - relations record.
 * @param {Array<object>} [snapshot.foreshadowing] - foreshadowing definitions.
 * @param {object|null} [snapshot.blueprint] - blueprint record.
 * @param {Array<object>} [snapshot.chapters] - chapter records with `body`/`word_count`.
 * @param {Array<object>} [snapshot.scenes] - scene records.
 * @param {string} [snapshot.sourceFingerprint] - content hash of the inputs.
 * @param {string} [snapshot.fastSignature] - cheap `size+mtime` signature of the inputs.
 * @param {string} [snapshot.builtAt] - ISO timestamp; the only non-deterministic field.
 * @returns {object} the ledger.
 */
export function buildLedger(snapshot) {
  const {
    projectPath,
    book = null,
    world = null,
    entities = [],
    relations = null,
    foreshadowing = [],
    blueprint = null,
    outline = null,
    units = [],
    chapters = [],
    events = [],
    scenes = [],
    sourceFingerprint = '',
    fastSignature = '',
    builtAt = new Date().toISOString(),
  } = snapshot

  const orderedChapters = [...chapters].sort(byReadingOrder)
  const chapterIds = new Set(orderedChapters.map((chapter) => chapter.id))

  // ── entities ────────────────────────────────────────────────────────────────
  const ENTITY_SPEC_BY_TYPE = {
    character: 'character',
    faction: 'faction',
    location: 'location',
    item: 'item',
    technique: 'technique',
  }
  const unknownEntityTypes = []
  const entityProjection = new Map()
  for (const entity of [...entities].sort(byId)) {
    const specName = ENTITY_SPEC_BY_TYPE[entity.type]
    let needsCompletion = []
    if (specName) {
      needsCompletion = needsCompletionFor(specName, entity)
    } else {
      unknownEntityTypes.push({ id: entity.id, type: entity.type ?? null })
    }
    entityProjection.set(entity.id, {
      id: entity.id,
      type: entity.type ?? null,
      name: entity.name ?? '',
      aliases: Array.isArray(entity.aliases) ? [...entity.aliases] : [],
      // Ownership and cultivation are the only authority for
      // 战力与资产 lens, so they must survive the projection. The fixed
      // ties are the second relation ledger (plan D1): a field dropped here is a
      // dashed edge the canvas silently cannot draw, so this list matches the one
      // `buildBibleSummary` projects.
      tier: entity.tier ?? null,
      initial_owner: entity.initial_owner ?? null,
      faction_id: entity.faction_id ?? null,
      leader_id: entity.leader_id ?? null,
      headquarters_id: entity.headquarters_id ?? null,
      parent_location_id: entity.parent_location_id ?? null,
      controlling_faction_id: entity.controlling_faction_id ?? null,
      practitioners: Array.isArray(entity.practitioners) ? [...entity.practitioners] : [],
      needs_completion: needsCompletion,
    })
  }

  /**
   * Every piece of prose, in the order a reader meets it.
   *
   * An event has no chapter number: it carries `unit_id` and its own `ordinal`, and
   * the unit carries `order` inside a volume whose order lives in the blueprint. The
   * reading position is therefore the triple (volume order, unit order, event
   * ordinal), and the ordinal handed to the thread projection is that triple
   * flattened — a number that sorts correctly without pretending the event is a
   * chapter.
   *
   * Chapters are still included when a work has them: a work that has not migrated
   * keeps its prose there, and dropping it would make every thread in that work look
   * unplanted. They sort after the events of the same position, because a chapter is
   * cut FROM prose that already exists rather than sitting beside it.
   *
   * @returns {Array<object>} prose units, ordered.
   */
  function proseInReadingOrder() {
    const volumeOrder = new Map()
    const blueprintVolumes = Array.isArray(blueprint?.volumes) ? blueprint.volumes : []
    blueprintVolumes.forEach((volume, index) => {
      if (volume && typeof volume.id === 'string') {
        volumeOrder.set(volume.id, Number.isFinite(Number(volume.order)) ? Number(volume.order) : index + 1)
      }
    })
    const unitOrder = new Map()
    const declaredUnits = Array.isArray(units) ? units : []
    declaredUnits.forEach((unit, index) => {
      if (!unit || typeof unit.id !== 'string') return
      unitOrder.set(unit.id, {
        volume: volumeOrder.get(unit.volume_id) ?? Number.MAX_SAFE_INTEGER,
        unit: Number.isFinite(Number(unit.order)) ? Number(unit.order) : index + 1,
        title: typeof unit.title === 'string' ? unit.title : '',
      })
    })

    const prose = []
    for (const event of Array.isArray(events) ? events : []) {
      if (!event || typeof event.unit_id !== 'string') continue
      const seat = unitOrder.get(event.unit_id) ?? { volume: Number.MAX_SAFE_INTEGER, unit: Number.MAX_SAFE_INTEGER, title: '' }
      const ordinal = Number.isFinite(Number(event.ordinal)) ? Number(event.ordinal) : 0
      prose.push({
        id: event.path || `${event.unit_id}/${ordinal}`,
        ordinal: seat.volume * 1000000 + seat.unit * 10000 + ordinal,
        title: seat.title,
        story_events: event.story_events,
        kind: 'event',
        // Carried for the labels a reader is shown: an event has no chapter number,
        // so "which unit, which event" is the only address it has.
        unit_id: event.unit_id,
        event_ordinal: ordinal,
      })
    }
    for (const chapter of orderedChapters) {
      prose.push({ ...chapter, kind: 'chapter', chapter_ordinal: chapter.ordinal ?? null })
    }
    return prose.sort(byReadingOrder)
  }

  // ── foreshadowing ───────────────────────────────────────────────────────────
  // One reading order, built once: two projections that each rebuilt it could
  // disagree the moment the flattening rule changed.
  const prose = proseInReadingOrder()
  const definitions = new Map([...foreshadowing].sort(byId).map((record) => [record.id, record]))
  const threads = projectThreads(prose, definitions)

  const unplantedUndeclared = []
  for (const [threadId, definition] of definitions) {
    const thread = threads.get(threadId)
    const hasEvent = (thread?.events.length ?? 0) > 0
    if (!isLegallyUnplanted(definition, hasEvent)) {
      unplantedUndeclared.push(threadId)
    }
  }

  // ── entity state history ────────────────────────────────────────────────────
  const entityStates = projectEntityStates(prose)

  // ── slot state transitions ──────────────────────────────────────────────────
  const { slots: stateSlots, issues: stateSlotIssues } = projectStateSlots(prose)

  // ── relation history ────────────────────────────────────────────────────────
  const relationStates = projectRelationStates(prose)

  // ── chapter projection ─────────────────────────────────────────────────────
  const chapterProjection = new Map()
  for (const chapter of orderedChapters) {
    chapterProjection.set(chapter.id, {
      id: chapter.id,
      ordinal: chapter.ordinal ?? null,
      volume_id: chapter.volume_id ?? null,
      title: chapter.title ?? '',
      word_count: Number.isInteger(chapter.word_count) ? chapter.word_count : 0,
      summary: chapter.summary ?? '',
      summary_status: chapter.summary_status ?? 'empty',
      follow_goal: chapter.follow_goal ?? '',
      needs_completion: needsCompletionFor('chapter', chapter),
      // the 12-key closed set and the ledger projection
      // correspond one-to-one, so the projection carries **every** event key,
      // normalised to its declared type. Projecting only a convenient subset
      // would reintroduce the silent dropping the plan removes.
      story_events: projectStoryEvents(chapter.story_events),
    })
  }

  // ── references that point at ids Canon does not declare ────
  const unregisteredReferences = []
  const knownEntityIds = new Set([...entityProjection.keys()])
  const noteReference = (kind, id, unitId, unitPath) => {
    if (typeof id !== 'string' || id.length === 0) return
    if (!knownEntityIds.has(id)) {
      unregisteredReferences.push({ kind, id, chapter_id: unitId, path: unitPath })
    }
  }
  for (const unit of prose) {
    const unitPath = unit.kind === 'event' ? String(unit.id) : '01_novel/chapters'
    for (const id of unit.story_events?.entities_active || []) noteReference('entity', id, unit.id, unitPath)
    for (const id of unit.story_events?.locations_active || []) noteReference('location', id, unit.id, unitPath)
    for (const id of Object.keys(unit.story_events?.character_state_changes || {})) noteReference('character', id, unit.id, unitPath)
    for (const change of unit.story_events?.relationship_changes || []) {
      noteReference('entity', change?.from, unit.id, unitPath)
      noteReference('entity', change?.to, unit.id, unitPath)
    }
    for (const change of unit.story_events?.state_changes || []) {
      noteReference('entity', change?.subject, unit.id, unitPath)
    }
  }
  unregisteredReferences.sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id) || String(a.chapter_id).localeCompare(String(b.chapter_id)),
  )

  // ── adaptations ────────────────────────────────────────────────────────────
  const adaptations = projectAdaptations(scenes, chapterIds)

  // ── statistics ──────────────────────────────────
  const activeThreads = [...threads.values()].filter((thread) => thread.known)
  const resolved = activeThreads.filter((thread) => thread.state === 'resolved')
  const volumeIds = new Set(
    (blueprint?.volumes || []).map((volume) => volume?.id).filter((id) => typeof id === 'string'),
  )
  const unknownVolumeChapters = orderedChapters
    .filter((chapter) => chapter.volume_id !== null && chapter.volume_id !== undefined && !volumeIds.has(chapter.volume_id))
    .map((chapter) => chapter.id)

  const validEvents = Array.isArray(events) ? events : []
  const chapterWordCount = orderedChapters.reduce(
    (sum, chapter) => sum + (Number.isInteger(chapter.word_count) ? chapter.word_count : 0),
    0,
  )
  const eventWordCount = validEvents.reduce(
    (sum, event) => sum + (Number.isInteger(event?.word_count) ? event.word_count : 0),
    0,
  )

  const statistics = {
    chapter_count: orderedChapters.length,
    event_count: validEvents.length,
    total_word_count: orderedChapters.length > 0 ? chapterWordCount : eventWordCount,
    volume_count: (blueprint?.volumes || []).length,
    entity_count: entityProjection.size,
    character_count: [...entityProjection.values()].filter((entity) => entity.type === 'character').length,
    faction_count: [...entityProjection.values()].filter((entity) => entity.type === 'faction').length,
    location_count: [...entityProjection.values()].filter((entity) => entity.type === 'location').length,
    item_count: [...entityProjection.values()].filter((entity) => entity.type === 'item').length,
    technique_count: [...entityProjection.values()].filter((entity) => entity.type === 'technique').length,
    relation_count: (relations?.relations || []).length,
    world_rule_count: (world?.rules || []).length,
    foreshadowing_total: activeThreads.length,
    foreshadowing_resolved: resolved.length,
    foreshadowing_unplanted_declared: activeThreads.filter((thread) => thread.events.length === 0 && thread.declared_not_planted).length,
    foreshadowing_unplanted_undeclared: unplantedUndeclared.length,
    /** closure rate over active Canon threads. */
    foreshadowing_closure_rate: activeThreads.length === 0 ? 0 : Number((resolved.length / activeThreads.length).toFixed(4)),
    scene_count: scenes.length,
    dangling_adaptation_source_count: adaptations.dangling.length,
    unknown_volume_chapter_count: unknownVolumeChapters.length,
    unregistered_reference_count: unregisteredReferences.length,
    summary_empty_count: orderedChapters.filter((chapter) => (chapter.summary_status ?? 'empty') === 'empty').length,
    summary_generated_count: orderedChapters.filter((chapter) => chapter.summary_status === 'generated').length,
    summary_reviewed_count: orderedChapters.filter((chapter) => chapter.summary_status === 'reviewed').length,
    needs_completion_count:
      [...entityProjection.values()].reduce((sum, entity) => sum + entity.needs_completion.length, 0) +
      [...chapterProjection.values()].reduce((sum, chapter) => sum + chapter.needs_completion.length, 0) +
      [...definitions.values()].reduce((sum, record) => sum + needsCompletionFor('foreshadowing', record).length, 0) +
      (book === null ? 0 : needsCompletionFor('book', book).length),
  }

  return {
    schema_version: LEDGER_SCHEMA_VERSION,
    builder_version: LEDGER_BUILDER_VERSION,
    source_fingerprint: sourceFingerprint,
    // The cheap signature is stored alongside the content hash so the next
    // request can decide "probably unchanged" without reading a single body
    fast_signature: fastSignature,
    built_at: builtAt,
    project_path: projectPath,
    entities: sortedEntries(entityProjection),
    threads: sortedEntries(threads),
    // One entry per entity a state change named, in reading order. This is the only
    // place an entity's own history exists: the Canon file holds its current value,
    // and the prose holds the changes, but nothing joined the two.
    entity_states: sortedEntries(entityStates),
    // Replayable `(subject, slot)` container/attribute states across reading order.
    state_slots: sortedEntries(stateSlots),
    // Unified reading order across events and chapters, used to slice pre-event snapshots.
    prose_order: prose.map((unit) => ({
      id: String(unit.id),
      path: unit.kind === 'event' ? String(unit.id) : '',
      kind: unit.kind,
      ordinal: unit.ordinal ?? null,
    })),
    // The same history one level out: what moved between two entities, per edge.
    relation_states: sortedEntries(relationStates),
    chapter_projection: sortedEntries(chapterProjection),
    reverse_adaptation_index: sortedEntries(adaptations.index),
    relations: [...(relations?.relations || [])].sort(byId),
    volumes: [...(blueprint?.volumes || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || byId(a, b)),
    book: book === null ? null : { title: book.title ?? '', genre: book.genre ?? '', needs_completion: needsCompletionFor('book', book) },
    statistics,
    diagnostics: {
      dangling_adaptation_source: adaptations.dangling,
      unplanted_undeclared: unplantedUndeclared,
      unknown_volume_chapters: unknownVolumeChapters,
      unregistered_references: unregisteredReferences,
      unknown_entity_types: unknownEntityTypes,
      state_slot_issues: stateSlotIssues,
    },
  }
}

/**
 * Compare two ledgers on their business projection only.
 *
 * Every field that describes the cache rather than the story is excluded:
 * `built_at` is a timestamp, and `fast_signature` is a `size+mtime` heuristic
 * that legitimately differs between an incrementally-updated ledger and a cold
 * rebuild of the same tree. Comparing them would make the rule-9 guarantee
 * untestable and would report a cache artifact as a projection drift.
 *
 * @param {object} left - ledger A.
 * @param {object} right - ledger B.
 * @returns {boolean} true when the business projections are identical.
 */
/** Canonicalise a value so equal content compares equal whatever its key order. */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, canonical(entry)]),
    )
  }
  return value
}

export function projectionsEqual(left, right) {
  // Compared on canonicalised content rather than serialized text. A JSON string
  // comparison makes the result depend on key insertion order, which would report
  // semantically identical projections as drift — and this function is precisely
  // how "same projection after a rebuild" is verified, so a false
  // negative here would be indistinguishable from a real regression.
  const strip = (ledger) => {
    const {
      built_at: _builtAt,
      fast_signature: _fastSignature,
      ...rest
    } = ledger ?? {}
    return JSON.stringify(canonical(rest))
  }
  return strip(left) === strip(right)
}

// ── Fingerprinting ────────────────────────────────────────────

/**
 * Compute both fingerprint levels over an explicit file list.
 *
 * The fast path is `path + size + mtimeMs`, which is cheap enough to run on
 * every request; the definitive value is `sha256(content)` and is what gets
 * exposed. Callers may reuse a cached ledger when the fast signature matches.
 *
 * @param {Array<{path: string, content: string, size?: number, mtimeMs?: number}>} files - files in scope.
 * @returns {{fingerprint: string, fast: string, fileCount: number}} signatures.
 */
export function computeSignature(files) {
  const ordered = [...files].sort((a, b) => a.path.localeCompare(b.path))
  const fingerprintHash = createHash('sha256')
  const fastHash = createHash('sha256')
  for (const file of ordered) {
    const content = typeof file.content === 'string' ? file.content : ''
    const size = Number.isInteger(file.size) ? file.size : Buffer.byteLength(content, 'utf8')
    fingerprintHash.update(file.path).update('\u0000').update(content).update('\u0000')
    fastHash.update(file.path).update('\u0000').update(String(size)).update('\u0000').update(String(file.mtimeMs ?? 0)).update('\u0000')
  }
  return {
    fingerprint: fingerprintHash.digest('hex'),
    fast: fastHash.digest('hex'),
    fileCount: ordered.length,
  }
}

/**
 * Compute the cheap signature from `stat` alone, without reading any content.
 * a fast-path hit must not open a single chapter body.
 * @param {Array<{path: string, size: number, mtimeMs: number}>} stats - stat results.
 * @returns {string} the fast signature.
 */
export function computeFastSignature(stats) {
  const ordered = [...stats].sort((a, b) => a.path.localeCompare(b.path))
  const hash = createHash('sha256')
  for (const entry of ordered) {
    hash.update(entry.path).update('\u0000').update(String(entry.size)).update('\u0000').update(String(entry.mtimeMs)).update('\u0000')
  }
  return hash.digest('hex')
}

/**
 * Decide whether a cached ledger may be reused.
 * @param {object|null} cached - the ledger read from `.novel-workbench/cache/`.
 * @param {object} expected - expectations.
 * @returns {{reuse: boolean, reason: string}} verdict, with a reason for rebuilds.
 */
export function ledgerFreshness(cached, expected) {
  if (cached === null || cached === undefined) return { reuse: false, reason: 'missing' }
  if (cached.schema_version !== LEDGER_SCHEMA_VERSION) return { reuse: false, reason: 'schema_version' }
  if (cached.builder_version !== LEDGER_BUILDER_VERSION) return { reuse: false, reason: 'builder_version' }
  if (expected.fast !== undefined && cached.fast_signature !== undefined && cached.fast_signature === expected.fast) {
    return { reuse: true, reason: 'fast_path' }
  }
  if (expected.fingerprint !== undefined && cached.source_fingerprint !== expected.fingerprint) {
    return { reuse: false, reason: 'fingerprint' }
  }
  if (expected.fingerprint === undefined) return { reuse: false, reason: 'fingerprint_unknown' }
  return { reuse: true, reason: 'fingerprint' }
}

// ── Store: atomic write + per-work serialisation ─────────────

/** In-flight builds keyed by project path, so one work builds serially. */
const buildQueue = new Map()

/**
 * Run `task` serialised against every other build of the same project.
 * @param {string} key - project path.
 * @param {Function} task - the build/write work.
 * @returns {Promise<unknown>} the task result.
 */
export function serializeBuild(key, task) {
  const previous = buildQueue.get(key) ?? Promise.resolve()
  // A failed build must not poison the queue for the next request.
  const next = previous.then(task, task)
  buildQueue.set(
    key,
    next.then(
      () => undefined,
      () => undefined,
    ),
  )
  return next
}

/**
 * Write JSON through a temp file and an atomic rename.
 * @param {string} targetPath - final path.
 * @param {unknown} value - JSON-serialisable value.
 * @param {object} [io] - injectable fs surface for tests.
 */
export function writeJsonAtomic(targetPath, value, io = {}) {
  const mkdir = io.mkdirSync ?? mkdirSync
  const writeFile = io.writeFileSync ?? writeFileSync
  const rename = io.renameSync ?? renameSync
  mkdir(dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`
  try {
    writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    rename(tempPath, targetPath)
  } catch (error) {
    try {
      ;(io.rmSync ?? rmSync)(tempPath, { force: true })
    } catch {
      // Best effort; the rename is what matters.
    }
    throw error
  }
}

/**
 * Read a cached ledger, treating damage as "absent" so the caller rebuilds
 * Never throws.
 * @param {string} path - cache file path.
 * @param {object} [io] - injectable fs surface.
 * @returns {object|null} the ledger or null.
 */
export function readLedgerCache(path, io = {}) {
  const readFile = io.readFileSync ?? readFileSync
  try {
    const raw = readFile(path, 'utf8')
    const value = JSON.parse(raw)
    return value !== null && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

/**
 * Read the fast signature of every file in scope using `stat` only — no content
 * reads. Used to answer "probably unchanged" cheaply.
 * @param {string[]} absolutePaths - files in fingerprint scope.
 * @param {object} [io] - injectable stat.
 * @returns {Array<{path: string, size: number, mtimeMs: number}>} stat rows.
 */
export function statFiles(absolutePaths, io = {}) {
  const stat = io.statSync ?? statSync
  const rows = []
  for (const path of absolutePaths) {
    try {
      const info = stat(path)
      rows.push({ path, size: info.size, mtimeMs: info.mtimeMs })
    } catch {
      // A file that vanished between listing and stat simply leaves the scope.
    }
  }
  return rows
}

export { SCHEMA_IDS }
