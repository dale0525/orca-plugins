/**
 * Chapter lifecycle planning.
 *
 * This module is pure: it turns a work's current chapter set into a **write
 * plan** — which frontmatter maps change, which file is created or removed —
 * and never touches the disk. The Host route layer is what previews the plan,
 * CAS-checks each file and performs the atomic multi-file write-back.
 *
 * Two rules drive most of the design:
 *
 * - `id` is opaque and immutable. Reorder changes `ordinal`
 *     only; the file name never moves. If `id` were a function of `ordinal`,
 *     inserting a chapter at position 5 would silently re-point every
 *     `adapted_from` in the screenplay and invalidate saved canvas positions.
 *
 * - `ordinal` is reading order, not identity. A gap is a
 *     `warning` with a Host-side compact repair, never a blocker: deleting one
 *     file in Finder must not make the whole work unsavable. A duplicate is a
 *     genuine `error` because no order can be inferred.
 *
 * Allocation of a never-reused id needs a watermark, because after a delete the
 * highest surviving id is lower than the highest id ever handed out. That
 * watermark lives in `.novel-workbench/history/` — the plan's controlled, versioned audit
 * directory — so it survives cache deletion and external edits.
 */

import { PATHS } from './story-schema.mjs'
import { sanitizeTitleForFileName, chapterIdForOrdinal } from './story-scaffold.mjs'

/** The audit file that makes "never reuse a deleted chapter id" enforceable. */
export const CHAPTER_ALLOCATION_HISTORY = `${PATHS.historyDir}/chapter-allocations.jsonl`

/** Status of a delete request that needs the author's explicit confirmation. */
export const DELETE_STATUS = {
  ok: 'ok',
  needsConfirmation: 'needs_confirmation',
  notFound: 'not_found',
}

/**
 * Parse the allocation ledger.
 * @param {string} text - JSONL contents; an empty or missing file is fine.
 * @returns {Array<{id: string, event: string}>} records, malformed lines skipped.
 */
export function parseAllocationHistory(text) {
  if (typeof text !== 'string' || text.trim().length === 0) return []
  const records = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    try {
      const value = JSON.parse(trimmed)
      if (value && typeof value.id === 'string') records.push(value)
    } catch {
      // A damaged audit line must never block an author from writing.
    }
  }
  return records
}

/** Serialise one allocation record as a JSONL line. */
export function serializeAllocationRecord(record) {
  return `${JSON.stringify(record)}\n`
}

function numericSuffix(id) {
  const match = /^chapter_(\d+)$/.exec(typeof id === 'string' ? id : '')
  return match === null ? 0 : Number.parseInt(match[1], 10)
}

/**
 * Allocate the next chapter id.
 *
 * asks for `chapter_<max+1>` while forbids reusing a
 * deleted id. Those agree only while the highest id is still alive, so the
 * allocation is driven by the highest id **ever** recorded, not merely the
 * highest survivor.
 *
 * @param {object} options - allocation inputs.
 * @param {string[]} options.aliveIds - ids currently on disk.
 * @param {Array<{id: string}>} [options.allocationHistory] - records from the audit file.
 * @returns {{id: string, ordinal: number, watermark: number}} the allocation.
 */
export function allocateChapterId({ aliveIds = [], allocationHistory = [] }) {
  const aliveMax = aliveIds.reduce((max, id) => Math.max(max, numericSuffix(id)), 0)
  const historyMax = allocationHistory.reduce((max, record) => Math.max(max, numericSuffix(record?.id)), 0)
  const watermark = Math.max(aliveMax, historyMax)
  const next = watermark + 1
  return { id: chapterIdForOrdinal(next), ordinal: next, watermark }
}

/**
 * The standard V2 chapter frontmatter a new chapter starts from.
 * `summary_status` is `empty`: the R12 state that lets a chapter exist before it
 * has a summary, breaking the create/Schema deadlock.
 * @param {object} options - chapter identity.
 * @returns {object} a complete, valid frontmatter map.
 */
export function buildChapterFrontmatter({ id, ordinal, volumeId = null, title }) {
  return {
    schema: 'novel.chapter.v2',
    id,
    ordinal,
    volume_id: volumeId,
    title,
    word_count: 0,
    summary: '',
    summary_status: 'empty',
    follow_goal: '',
    story_events: {
      entities_active: [],
      locations_active: [],
      state_changes: [],
      character_state_changes: {},
      relationship_changes: [],
      domain_state: {},
      resources_changed: [],
      open_threads: [],
      continuity_updates: [],
      foreshadowing: [],
      plot_notes: [],
      context: '',
    },
  }
}

/** The canonical chapter file name: `<id>_<title>.md`. */
export function chapterPathFor(id, title) {
  return `${PATHS.chaptersDir}/${id}_${sanitizeTitleForFileName(title)}.md`
}

function validChapters(chapters) {
  return (Array.isArray(chapters) ? chapters : []).filter(
    (chapter) => chapter && typeof chapter.id === 'string' && chapter.id.length > 0,
  )
}

/**
 * The work's chapters in reading order (ascending `ordinal`, id as tie-break so
 * the result is deterministic even while duplicate ordinals are being repaired).
 * @param {Array<object>} chapters - chapter records.
 * @returns {Array<object>} ordered chapters.
 */
export function orderChapters(chapters) {
  return [...validChapters(chapters)].sort((a, b) => {
    const left = Number.isInteger(a.ordinal) ? a.ordinal : Number.MAX_SAFE_INTEGER
    const right = Number.isInteger(b.ordinal) ? b.ordinal : Number.MAX_SAFE_INTEGER
    if (left !== right) return left - right
    return String(a.id).localeCompare(String(b.id))
  })
}

/**
 * Compute the global reading order after a set of chapters moves into a target
 * volume: volumes follow the blueprint's `order`, each keeps its current
 * sequence, moved chapters append to the end of their target volume, and
 * chapters with no volume (the Draft Overflow area) come last.
 * @param {object} options - ordering inputs.
 * @returns {Array<object>} chapters in final reading order.
 */
export function orderByVolumes({ chapters, volumes = [], movedIds = [], targetVolumeId = null }) {
  const moved = new Set(movedIds)
  const ordered = orderChapters(chapters)
  const volumeOrder = new Map(
    (Array.isArray(volumes) ? volumes : []).map((volume, index) => [
      volume?.id,
      Number.isInteger(volume?.order) ? volume.order : index + 1,
    ]),
  )

  const buckets = new Map()
  const unassignedKey = '\u0000unassigned'
  for (const chapter of ordered) {
    const volumeId = moved.has(chapter.id) ? targetVolumeId : chapter.volume_id ?? null
    const key = volumeId === null || volumeId === undefined ? unassignedKey : volumeId
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push({ ...chapter, volume_id: volumeId ?? null })
  }

  const volumeKeys = [...buckets.keys()]
    .filter((key) => key !== unassignedKey)
    .sort((a, b) => (volumeOrder.get(a) ?? Number.MAX_SAFE_INTEGER) - (volumeOrder.get(b) ?? Number.MAX_SAFE_INTEGER))

  const result = []
  for (const key of volumeKeys) result.push(...buckets.get(key))
  if (buckets.has(unassignedKey)) result.push(...buckets.get(unassignedKey))
  return result
}

/**
 * Plan the creation of one chapter at the end of the reading order.
 * @param {object} options - creation inputs.
 * @returns {{write: object, allocation: object, record: object}} the plan.
 */
export function planCreateChapter({ chapters = [], volumeId = null, title = '新章', allocationHistory = [], now = null }) {
  const alive = validChapters(chapters)
  const allocation = allocateChapterId({ aliveIds: alive.map((chapter) => chapter.id), allocationHistory })
  const ordinal = alive.reduce(
    (max, chapter) => (Number.isInteger(chapter.ordinal) ? Math.max(max, chapter.ordinal) : max),
    0,
  ) + 1

  const frontmatter = buildChapterFrontmatter({ id: allocation.id, ordinal, volumeId, title })
  const path = chapterPathFor(allocation.id, title)

  return {
    allocation,
    write: { path, frontmatterData: frontmatter, body: `\n# ${title}\n\n`, isNew: true },
    record: {
      id: allocation.id,
      ordinal,
      title,
      volume_id: volumeId,
      event: 'created',
      allocated_at: now,
    },
  }
}

/**
 * Plan a reorder: given the full chapter id list in its intended order, assign
 * `ordinal` 1..N. `id`, file name and `story_events` are untouched.
 * @param {object} options - reorder inputs.
 * @returns {{writes: Array<object>, unchanged: string[], error: string|null}} the plan.
 */
export function planReorderChapters({ chapters = [], chapterIds }) {
  const alive = validChapters(chapters)
  const requested = Array.isArray(chapterIds) ? chapterIds : []

  const aliveIds = new Set(alive.map((chapter) => chapter.id))
  const requestedSet = new Set(requested)
  if (requested.length !== aliveIds.size || requestedSet.size !== requested.length) {
    return { writes: [], unchanged: [], error: 'chapter_ids 必须恰好包含本作品全部章节且不重复' }
  }
  for (const id of requested) {
    if (!aliveIds.has(id)) {
      return { writes: [], unchanged: [], error: `未知章节 ${id}` }
    }
  }

  const byId = new Map(alive.map((chapter) => [chapter.id, chapter]))
  const writes = []
  const unchanged = []
  requested.forEach((id, index) => {
    const chapter = byId.get(id)
    const ordinal = index + 1
    if (chapter.ordinal === ordinal) {
      unchanged.push(id)
      return
    }
    writes.push({
      path: chapter.path,
      id,
      frontmatterData: { ...chapter.frontmatter, ordinal },
      // The body is carried through untouched — reorder never rewrites prose.
      body: chapter.body,
      changes: { ordinal: { from: chapter.ordinal, to: ordinal } },
    })
  })

  return { writes, unchanged, error: null }
}

/**
 * Plan a cross-volume move, then renumber the whole work so `ordinal` stays
 * contiguous.
 * @param {object} options - move inputs.
 * @returns {{writes: Array<object>, unchanged: string[], error: string|null, order: string[]}} the plan.
 */
export function planMoveChapters({ chapters = [], chapterIds, volumeId = null, volumes = [] }) {
  const alive = validChapters(chapters)
  const moved = Array.isArray(chapterIds) ? chapterIds : []
  const aliveIds = new Set(alive.map((chapter) => chapter.id))
  for (const id of moved) {
    if (!aliveIds.has(id)) return { writes: [], unchanged: [], error: `未知章节 ${id}`, order: [] }
  }

  const ordered = orderByVolumes({ chapters: alive, volumes, movedIds: moved, targetVolumeId: volumeId })
  const byId = new Map(alive.map((chapter) => [chapter.id, chapter]))
  const volumeOf = new Map(ordered.map((chapter) => [chapter.id, chapter.volume_id ?? null]))

  const writes = []
  const unchanged = []
  ordered.forEach((entry, index) => {
    const chapter = byId.get(entry.id)
    const ordinal = index + 1
    const nextVolumeId = volumeOf.get(entry.id) ?? null
    const volumeChanged = (chapter.volume_id ?? null) !== nextVolumeId
    const ordinalChanged = chapter.ordinal !== ordinal
    if (!volumeChanged && !ordinalChanged) {
      unchanged.push(chapter.id)
      return
    }
    const changes = {}
    if (ordinalChanged) changes.ordinal = { from: chapter.ordinal, to: ordinal }
    if (volumeChanged) changes.volume_id = { from: chapter.volume_id ?? null, to: nextVolumeId }
    writes.push({
      path: chapter.path,
      id: chapter.id,
      frontmatterData: { ...chapter.frontmatter, ordinal, volume_id: nextVolumeId },
      body: chapter.body,
      changes,
    })
  })

  return { writes, unchanged, error: null, order: ordered.map((chapter) => chapter.id) }
}

/**
 * Plan the compact (紧缩) repair: renumber `ordinal` continuously as 1..N in the
 * current reading order. Only `ordinal` moves — `id` and the file name stay.
 * @param {object} options - compact inputs.
 * @returns {{writes: Array<object>, unchanged: string[]}} the plan.
 */
export function planCompactOrdinals({ chapters = [] }) {
  const ordered = orderChapters(chapters)
  const writes = []
  const unchanged = []
  ordered.forEach((chapter, index) => {
    const ordinal = index + 1
    if (chapter.ordinal === ordinal) {
      unchanged.push(chapter.id)
      return
    }
    writes.push({
      path: chapter.path,
      id: chapter.id,
      frontmatterData: { ...chapter.frontmatter, ordinal },
      body: chapter.body,
      changes: { ordinal: { from: chapter.ordinal, to: ordinal } },
    })
  })
  return { writes, unchanged }
}

/**
 * Plan a delete, including the same-batch ordinal compact (R12).
 *
 * A chapter referenced by any scene's `adapted_from` returns
 * `needs_confirmation` with the reference list. After confirmation the delete
 * proceeds and the scene files are deliberately left alone: the plan keeps the
 * original value and reports `dangling_adaptation_source` from the Ledger
 * rather than rewriting the screenplay behind the author's back.
 *
 * @param {object} options - delete inputs.
 * @returns {{status: string, references: Array<object>, writes: Array<object>, deleted: object|null, history: object|null}} the plan.
 */
export function planDeleteChapter({ chapters = [], chapterId, references = [], confirmed = false, now = null }) {
  const alive = validChapters(chapters)
  const target = alive.find((chapter) => chapter.id === chapterId)
  if (target === undefined) {
    return { status: DELETE_STATUS.notFound, references: [], writes: [], deleted: null, history: null }
  }

  if (references.length > 0 && !confirmed) {
    return { status: DELETE_STATUS.needsConfirmation, references, writes: [], deleted: null, history: null }
  }

  const remaining = alive.filter((chapter) => chapter.id !== chapterId)
  // delete and compact happen in one atomic write-back batch.
  const compact = planCompactOrdinals({ chapters: remaining })

  return {
    status: DELETE_STATUS.ok,
    references,
    writes: compact.writes,
    deleted: { path: target.path, id: target.id, ordinal: target.ordinal },
    history: { id: target.id, event: 'deleted', ordinal: target.ordinal, deleted_at: now },
  }
}
