/**
 * Outline-event prose projection.
 *
 * The outline declares a unit's events as plain sentences and each event's prose
 * lives in its own file. Nothing on disk links the two, so this module is the only
 * place that decides which file belongs to which sentence.
 *
 * The binding rule is the whole point of the contract: a file stores the sentence
 * it was written for, and binding matches that sentence against the unit's current
 * event list. The ordinal in the file name is a stable handle for the file — it is
 * **not** the binding key. Binding by position would let a single insert or delete
 * in the outline silently re-point every later file's prose at a different
 * happening, with no validator in a position to notice.
 *
 * Consequently two states are reported rather than repaired:
 *
 * - a file whose stored sentence no longer appears in its unit is 待重新挂接, listed
 *   separately for a human decision;
 * - a directory that names no declared unit is an orphan, likewise reported.
 *
 * Neither is ever attached to whatever happens to be nearby, and neither is
 * dropped: a silent drop is the failure this module exists to prevent.
 *
 * A unit's prose is derived here, never stored: it is the concatenation of its
 * events' prose in outline order, so there is no unit file to keep in sync.
 */

import { SCHEMA_IDS } from './story-schema.mjs'

/** Whether one outline event has prose yet. */
export const EVENT_STATUS = { written: 'written', missing: 'missing' }

const ORDINAL_PAD = 3

/**
 * The path of one event's prose file.
 *
 * The ordinal is zero-padded for a readable directory listing. The padding is a
 * sort aid, not a limit: a unit past 999 simply carries a longer number.
 *
 * @param {string} unitId - the unit's id, e.g. `unit_v01_u01`.
 * @param {number} ordinal - the file's own ordinal.
 * @returns {string} workspace-relative path.
 */
export function eventFilePath(unitId, ordinal) {
  return `01_novel/events/${unitId}/${String(ordinal).padStart(ORDINAL_PAD, '0')}.md`
}

/**
 * The next ordinal to allocate inside one unit.
 *
 * `max + 1`, never a freed number: an ordinal that was once used may still be
 * named by a note, a link or a stale reference, and handing it to new prose would
 * make that reference quietly mean something else. The same rule chapter
 * allocation already follows.
 *
 * @param {Array<object>} files - every event file of the work.
 * @param {string} unitId - the unit to allocate inside.
 * @returns {number} the ordinal to use.
 */
export function nextEventOrdinal(files, unitId) {
  let max = 0
  for (const file of files) {
    if (file?.unit_id !== unitId) continue
    const ordinal = Number(file.ordinal)
    if (Number.isFinite(ordinal) && ordinal > max) max = ordinal
  }
  return max + 1
}

/** Reading order for units: by volume, then the outline's own order. */
function byVolumeThenOrder(a, b) {
  return String(a?.volume_id ?? '').localeCompare(String(b?.volume_id ?? ''))
    || (Number(a?.order ?? 0) - Number(b?.order ?? 0))
    || String(a?.id ?? '').localeCompare(String(b?.id ?? ''))
}

/**
 * Project every declared event against the prose files that exist for it.
 *
 * This is a metadata projection: it carries no prose, because the work's catalogue
 * ships it for a whole outline (thousands of events in a long work) and the text
 * is only ever needed one unit at a time. Bodies stay in the file records, and
 * {@link buildUnitProse} joins them back for the one unit being read.
 *
 * @param {object} options - projection inputs.
 * @param {Array<object>} [options.units] - the outline's units, each with `events`.
 * @param {Array<object>} [options.files] - parsed event prose records.
 * @param {string} [options.pathPrefix] - prefixed onto every emitted `path`.
 * @returns {object} the projection the client renders.
 */
export function projectOutlineEvents({ units = [], files = [], pathPrefix = '' } = {}) {
  const declared = Array.isArray(units) ? units.filter((unit) => unit && typeof unit.id === 'string') : []
  const declaredIds = new Set(declared.map((unit) => unit.id))
  const allFiles = Array.isArray(files) ? files.filter((file) => file && typeof file.unit_id === 'string') : []
  // Every emitted path goes through this. The client opens an event by handing the
  // path it was given straight to `/file`, which only accepts `works/<作品>/…`
  // (the same shape the catalogue already gives chapters, 卷纲 and Canon). Emitting
  // the index's project-relative path here would make every event row a 415.
  const addressed = (path) => (pathPrefix ? `${pathPrefix}/${path}` : path)

  const projected = []
  let eventCount = 0
  let writtenCount = 0

  for (const unit of [...declared].sort(byVolumeThenOrder)) {
    const unitFiles = allFiles.filter((file) => file.unit_id === unit.id)
    // Claimed files leave the pool. A second file carrying a sentence another
    // file already claimed therefore stays unclaimed and is reported, instead of
    // being silently swallowed as "the same event".
    const pool = [...unitFiles]
    const events = []
    const sentences = Array.isArray(unit.events) ? unit.events : []
    const nextOrdinal = nextEventOrdinal(allFiles, unit.id)
    let planned = 0

    for (const outlineText of sentences) {
      const index = pool.findIndex((file) => file.outline_text === outlineText)
      eventCount += 1
      if (index < 0) {
        // An event with no prose yet still has an address: the writer has to be able
        // to click it and start writing. The ordinal is free by construction (it
        // starts above every ordinal in use), and it is only ever a filename — the
        // prose binds to `outline_text`, so a create that loses a race to another
        // event's file is refused and retried rather than misfiling anyone's words.
        const ordinal = nextOrdinal + planned
        planned += 1
        events.push({
          outline_text: outlineText,
          status: EVENT_STATUS.missing,
          path: addressed(eventFilePath(unit.id, ordinal)),
          ordinal,
          word_count: 0,
        })
        continue
      }
      const [claimed] = pool.splice(index, 1)
      writtenCount += 1
      events.push({
        outline_text: outlineText,
        status: EVENT_STATUS.written,
        path: addressed(claimed.path),
        ordinal: claimed.ordinal,
        word_count: claimed.word_count ?? 0,
        // The heading the event page shows. `outline_text` is a whole sentence and
        // reads badly as a title, so the file may carry a short name; shipped only
        // when present, and the client falls back to the sentence.
        ...(typeof claimed.short_title === 'string' && claimed.short_title.trim() !== ''
          ? { short_title: claimed.short_title }
          : {}),
        // What the writer declared this event moved. The reference panel reads THIS
        // rather than the prose's inline markers: a marker is a locator the author has
        // to remember to type, while this block is the statement the writing seat is
        // asked for. Shipped as-is and only when present, so an event written before
        // the field existed costs nothing.
        ...(claimed.story_events && typeof claimed.story_events === 'object'
          ? { story_events: claimed.story_events }
          : {}),
      })
    }

    projected.push({
      id: unit.id,
      volume_id: typeof unit.volume_id === 'string' ? unit.volume_id : null,
      order: Number.isFinite(Number(unit.order)) ? Number(unit.order) : null,
      title: typeof unit.title === 'string' ? unit.title : '',
      summary: typeof unit.summary === 'string' ? unit.summary : '',
      events,
      // Sentences that left the outline, and files whose sentence another file
      // already claimed. Both need a human: which one is the real prose?
      unbound: pool.map((file) => ({
        path: addressed(file.path),
        ordinal: file.ordinal,
        outline_text: file.outline_text,
        word_count: file.word_count ?? 0,
      })),
    })
  }

  const orphans = new Map()
  for (const file of allFiles) {
    if (declaredIds.has(file.unit_id)) continue
    if (!orphans.has(file.unit_id)) orphans.set(file.unit_id, [])
    orphans.get(file.unit_id).push({
      path: addressed(file.path),
      ordinal: file.ordinal,
      outline_text: file.outline_text,
      word_count: file.word_count ?? 0,
    })
  }

  return {
    schema_id: SCHEMA_IDS.event,
    units: projected,
    orphan_units: [...orphans.entries()]
      .map(([unitId, entries]) => ({ unit_id: unitId, files: entries }))
      .sort((a, b) => a.unit_id.localeCompare(b.unit_id)),
    event_count: eventCount,
    written_count: writtenCount,
  }
}

/**
 * One unit's prose, as an ordered list of labelled blocks.
 *
 * The unit's shape comes from the outline, not from which events happen to be
 * written, so an unwritten event keeps its place with an empty body rather than
 * closing the gap and making the unit look finished.
 *
 * @param {object} unit - one entry of {@link projectOutlineEvents}.units.
 * @param {Array<object>} [files] - the same event file records the projection read.
 * @param {string} [pathPrefix] - the same prefix the projection was given, so the
 *   join matches: the projection's paths are addressed, the file records are not.
 * @returns {Array<object>} blocks in outline order.
 */
export function buildUnitProse(unit, files = [], pathPrefix = '') {
  const byPath = new Map()
  for (const file of Array.isArray(files) ? files : []) {
    if (file && typeof file.path === 'string') {
      byPath.set(pathPrefix ? `${pathPrefix}/${file.path}` : file.path, file)
    }
  }
  const events = Array.isArray(unit?.events) ? unit.events : []
  return events.map((event, index) => {
    const file = event.path === null ? null : byPath.get(event.path) ?? null
    return {
      position: index + 1,
      ordinal: event.ordinal,
      outline_text: event.outline_text,
      status: event.status,
      path: event.path,
      word_count: event.word_count ?? 0,
      body: file && typeof file.body === 'string' ? file.body : '',
    }
  })
}
