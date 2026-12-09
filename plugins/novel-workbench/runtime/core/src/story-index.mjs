/**
 * Story Data V2 continuity projection.
 *
 * A pure composition of loadWork + buildLedger + buildBibleSummary, shaped for
 * the continuity panels: the closed 12-key `story_events` system, the thread
 * lifecycle, the entity/relation graph, and a completeness report that says what
 * a work is still missing.
 *
 * It adds no parsing of its own. Every field below is a projection of the V2
 * index, so there is exactly one reader and one truth.
 */

import { resolve } from "node:path"
import {
  buildBibleSummary,
  createWorkIndexer,
  ledgerFromLoaded,
  loadWork,
} from "./story-index-v2.mjs"

export const STORY_INDEX_SCHEMA = "novel.story-index.v2"

/**
 * Build the V2 continuity projection for one work.
 * Pure composition of loadWork + buildLedger + buildBibleSummary.
 *
 * @param {object} options - build options.
 * @param {string} options.workspaceRoot - workspace root directory.
 * @param {string} options.projectPath - e.g. works/<work>.
 * @param {object} [options.io] - injectable filesystem surface.
 * @returns {Promise<object>} the V2 StoryIndex continuity projection.
 */
export async function buildStoryIndex({ workspaceRoot, projectPath, io = {} }) {
  const absoluteProject = resolve(workspaceRoot, projectPath)
  const loaded = await loadWork({ absoluteProject, projectPath, io })
  const { ledger, fingerprint, fast } = ledgerFromLoaded({ loaded })
  const bibleSummary = buildBibleSummary({ loaded, ledger })

  const definitions = new Map(
    (loaded.snapshot.foreshadowing || []).map((record) => [record.id, record]),
  )
  const rawChapters = loaded.snapshot.chapters || []
  const chapters = rawChapters.map((ch) => ({
    ...ch,
    foreshadowingEvents: ch.story_events?.foreshadowing || [],
  }))
  // Prose is stored one file per event, so a thread's first planting is recorded
  // against an event path rather than a chapter id. The radar compares that
  // position with a payoff target stated in chapters, so every event has to answer
  // with the ordinal it stands at: the same (volume, unit, ordinal) flattening the
  // ledger sorts by, or the thread would look unplanted to the radar while the
  // ledger says it is planted.
  const chapterOrdinalById = new Map(
    chapters.map((ch) => [ch.id, ch.ordinal ?? null]),
  )
  const volumeOrderForUnits = new Map(
    (loaded.snapshot.blueprint?.volumes || [])
      .filter((volume) => volume && typeof volume.id === 'string')
      .map((volume, index) => [volume.id, Number.isFinite(Number(volume.order)) ? Number(volume.order) : index + 1]),
  )
  const unitSeatById = new Map(
    (loaded.snapshot.units || [])
      .filter((unit) => unit && typeof unit.id === 'string')
      .map((unit, index) => [unit.id, {
        volume: volumeOrderForUnits.get(unit.volume_id) ?? Number.MAX_SAFE_INTEGER,
        unit: Number.isFinite(Number(unit.order)) ? Number(unit.order) : index + 1,
      }]),
  )
  for (const event of loaded.snapshot.events || []) {
    if (!event || typeof event.unit_id !== 'string') continue
    const seat = unitSeatById.get(event.unit_id)
    if (!seat) continue
    const ordinal = Number.isFinite(Number(event.ordinal)) ? Number(event.ordinal) : 0
    const key = event.path || `${event.unit_id}/${ordinal}`
    chapterOrdinalById.set(key, seat.volume * 1000000 + seat.unit * 10000 + ordinal)
  }

  // The volume each prose unit belongs to, as an ordinal. A thread's payoff target
  // may be stated in volumes rather than chapters (a blueprint that fixes no
  // chapter numbers can only plan in volumes), so the radar needs the current
  // volume ordinal to judge it. `volume_id` is optional in Flat mode, so a unit
  // without one simply contributes no volume.
  //
  // A work whose prose is stored per event has no chapters at all, so the frontier
  // volume has to be derived from the events' owning units too — otherwise every
  // volume-stated payoff target would look un-overdue forever.
  const volumeOrderById = new Map(
    (ledger.volumes || [])
      .filter((volume) => typeof volume?.id === 'string' && Number.isInteger(volume.order))
      .map((volume) => [volume.id, volume.order]),
  )
  const chapterVolumeById = new Map(
    chapters.map((ch) => [
      ch.id,
      typeof ch.volume_id === 'string' ? (volumeOrderById.get(ch.volume_id) ?? null) : null,
    ]),
  )
  // The unit's volume, keyed by unit id, for the event-derived case.
  const unitVolumeById = new Map(
    (loaded.snapshot.units || [])
      .filter((unit) => unit && typeof unit.id === 'string')
      .map((unit) => [
        unit.id,
        typeof unit.volume_id === 'string' ? (volumeOrderById.get(unit.volume_id) ?? null) : null,
      ]),
  )
  for (const event of loaded.snapshot.events || []) {
    if (!event || typeof event.unit_id !== 'string' || event.path == null) continue
    chapterVolumeById.set(event.path, unitVolumeById.get(event.unit_id) ?? null)
  }
  // The work's frontier volume: the highest volume any written chapter has
  // reached. That is the volume the author is standing in right now.
  let currentVolumeOrdinal = null
  for (const ordinal of chapterVolumeById.values()) {
    if (ordinal != null && (currentVolumeOrdinal == null || ordinal > currentVolumeOrdinal)) {
      currentVolumeOrdinal = ordinal
    }
  }
  // A work with no chapters yet has not started, so nothing is overdue.

  // Enrich ledger threads with definition priority, target, and first_planted_ordinal
  const threadMap = {}
  const threadList = []
  for (const [id, t] of Object.entries(ledger.threads || {})) {
    const def = definitions.get(id) ?? null
    const firstOrdinal = t.first_planted_chapter ? (chapterOrdinalById.get(t.first_planted_chapter) ?? null) : null
    const enriched = {
      ...t,
      registered: Boolean(def ?? t.known),
      priority: def?.priority ?? "medium",
      expected_before_chapter: def?.target?.expected_before_chapter ?? null,
      expected_before_volume: def?.target?.expected_before_volume ?? null,
      related_entity_ids: def?.related_entity_ids ?? [],
      first_planted_ordinal: firstOrdinal,
    }
    threadMap[id] = enriched
    threadList.push(enriched)
  }

  // Enrich entities with related_foreshadowing
  const entityMap = {}
  for (const [id, ent] of Object.entries(ledger.entities || {})) {
    const relatedForeshadowing = []
    for (const def of definitions.values()) {
      if ((def.related_entity_ids || []).includes(id)) {
        relatedForeshadowing.push(def.id)
      }
    }
    entityMap[id] = {
      ...ent,
      related_foreshadowing: relatedForeshadowing.sort(),
    }
  }

  const hasBook = Boolean(loaded.snapshot.book)
  const hasForeshadowing = definitions.size > 0
  const hasEntities = (loaded.snapshot.entities?.length || 0) > 0

  const completeness = {
    ready: Boolean(hasBook && hasForeshadowing && hasEntities),
    items: [
      {
        key: 'bible_file',
        required: true,
        present: hasBook,
        reason: hasBook ? null : '作品缺少故事圣经（canon/book.yaml）',
        howToComplete: '请创建 canon/book.yaml 补充书级元数据。',
      },
      {
        key: 'foreshadowing_registry',
        required: true,
        present: hasForeshadowing,
        reason: hasForeshadowing ? null : '作品缺少伏笔登记表（canon/foreshadowing/）',
        howToComplete: '请在 canon/foreshadowing/ 中创建伏笔定义。',
      },
      {
        key: 'setting_graph',
        required: true,
        present: hasEntities,
        reason: hasEntities ? null : '作品缺少实体设定（canon/entities/）',
        howToComplete: '请在 canon/entities/ 中创建角色、势力或地点设定。',
      },
    ],
  }

  const graphNodes = (Array.isArray(bibleSummary.entities) && bibleSummary.entities.length > 0)
    ? bibleSummary.entities
    : Object.values(entityMap)
  const rawEdges = Array.isArray(ledger.relations)
    ? ledger.relations
    : (Array.isArray(loaded.snapshot.relations?.relations) ? loaded.snapshot.relations.relations : [])
  const graphEdges = rawEdges.map((e) => ({
    ...e,
    source: e.source ?? e.from,
    target: e.target ?? e.to,
  }))

  const bible = {
    present: hasBook,
    foreshadowing: bibleSummary.foreshadowing || [],
    graph: {
      nodes: graphNodes,
      edges: graphEdges,
    },
    worldRules: bibleSummary.worldRules || [],
    continuityNotes: bibleSummary.continuityNotes || [],
  }

  return {
    schema: STORY_INDEX_SCHEMA,
    project_path: projectPath,
    source_fingerprint: fingerprint,
    fast_signature: fast,
    chapter_count: chapters.length,
    chapters,
    // The prose a work is written in. New works store one file per outline event and
    // have no chapters at all, so a reader that only walks `chapters` sees an empty
    // work — the continuity lint did exactly that and reported a clean result over
    // zero documents. Both shapes are projected because both are read.
    events: loaded.snapshot.events || [],
    // The volume the author is standing in, as a blueprint `order`. Null means
    // "before volume 1" (no chapter written yet). A volume-stated payoff target
    // is overdue once this cursor has passed it.
    current_volume_ordinal: currentVolumeOrdinal,
    chapter_projection: ledger.chapter_projection,
    threads: threadList,
    thread_map: threadMap,
    entities: entityMap,
    // What the prose did to each entity it named a state change for. The Canon file
    // holds one current value per record; the changes that produced it live in the
    // prose, and the ledger is the only place they are joined.
    entity_states: ledger.entity_states,
    // The same join one level out: each pair's changes, in reading order. The
    // relations canvas used to read `index.chapters` and therefore saw nothing in a
    // work that writes its prose per event; this is what it reads instead.
    relation_states: ledger.relation_states,
    relations: ledger.relations || [],
    volumes: ledger.volumes || [],
    // The outline canvas reads units from the project payload, the same way the
    // relations canvas reads `relations` and the volumes stage reads `volumes`.
    units: loaded.snapshot.units || [],
    book: ledger.book,
    world: loaded.snapshot.world,
    blueprint: loaded.snapshot.blueprint,
    scenes: loaded.snapshot.scenes || [],
    bible_summary: bibleSummary,
    statistics: ledger.statistics,
    diagnostics: ledger.diagnostics,
    ledger,
    issues: loaded.issues || [],
    completeness,
    bible,
  }
}
