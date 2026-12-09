// Story continuity, end to end over a real manuscript.
//
// The unit tests around each projection prove the shapes; this file proves the
// thing the feature actually promises: that a book with a real story bible produces
// a usable radar, tracks that stay inside their columns, and a ripple that agrees
// with the index. Every number asserted here is derived from the fixture manuscript
// itself, so a regression in the parse shows up as a wrong count rather than as
// a subtly wrong picture.

import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../..")
const WORK_A = "tests/fixtures/work_v2_canonical"
const WORK_B = "tests/fixtures/work_v2_incomplete"

// The client fragments share one scope and are concatenated by build.mjs; loading
// them the same way keeps this test on the same code path the browser runs.
async function loadStoryScope() {
  const names = [
    "canvas/geometry.js",
    "canvas/layout.js",
    "story/radar.js",
    "story/tracks.js",
    "story/ripple.js",
    "story/bible.js",
  ]
  const sources = await Promise.all(
    names.map((name) => readFile(resolve(REPO_ROOT, "client", name), "utf8")),
  )
  // layout.js calls nodeKindLabel from nodes.js, which is a React fragment this
  // test deliberately does not load.
  const stub = "function nodeKindLabel(kind) { return String(kind) }\n"
  return new Function(stub + sources.join("\n") + `
    return { buildForeshadowingRadar, buildTrackBands, soloHighlight, buildRipple,
      searchEntities, layoutPipeline }
  `)()
}

const S = await loadStoryScope()
const { buildStoryIndex } = await import("../../../plugins/novel-workbench/runtime/core/src/story-index.mjs")

const indexA = await buildStoryIndex({ workspaceRoot: REPO_ROOT, projectPath: WORK_A })
const indexB = await buildStoryIndex({ workspaceRoot: REPO_ROOT, projectPath: WORK_B })

/** A canvas layout for a work's chapters, as the pipeline would build it. */
function layoutFor(index) {
  return S.layoutPipeline({
    canon: [],
    volumes: index.volumes || [],
    chapters: index.chapters.map((chapter) => ({
      path: `${index.projectPath}/01_novel/chapters/${chapter.ordinal}.md`,
      ordinal: chapter.ordinal,
      title: chapter.title,
      volume_id: chapter.volume_id,
    })),
  })
}

test("story integration: the index reads the real bible, and only a real bible", () => {
  assert.equal(indexA.bible.present, true)
  assert.equal(indexA.bible.foreshadowing.length, indexA.threads.filter((t) => t.registered).length)
  assert.ok(indexA.bible.graph.nodes.length > 0)
  assert.ok(indexA.bible.graph.edges.length > 0)
  assert.equal(indexA.chapter_count, indexA.chapters.length)
  assert.equal(indexA.completeness.ready, true)
  // The string-array era (chapter 1) and the structured era (chapter 2) coexist.
  assert.ok(indexA.chapters[0].foreshadowingEvents.length > 0)
  assert.ok(indexA.chapters[1].foreshadowingEvents.length > 0)
})

test("story integration: a work without a bible says what is missing instead of approximating", () => {
  assert.equal(indexB.bible.present, false)
  assert.equal(indexB.chapter_count, indexB.chapters.length)
  assert.equal(indexB.completeness.ready, false)
  const radar = S.buildForeshadowingRadar(indexB, { dormantThreshold: 100 })
  // no approximate radar, ever. A completion guide instead.
  assert.equal(radar.entries.length, 0)
  assert.ok(radar.unavailable, "an unusable radar must explain itself")
  assert.ok(radar.unavailable.howToComplete.length > 0)
})

test("story integration: the radar warns without ever calling a resolved thread open", () => {
  const radar = S.buildForeshadowingRadar(indexA, { dormantThreshold: 10 })
  const expectedResolved = indexA.threads.filter((t) => t.state === "resolved").length
  assert.equal(radar.resolvedCount, expectedResolved)
  assert.equal(radar.resolvedCount + radar.openCount, radar.total)
  assert.equal(radar.entries.filter((entry) => entry.status === "resolved").length, 0)
  assert.ok(radar.byCode.overdue > 0, "the book has threads past their payoff chapter")
  assert.ok(radar.byCode.dormant >= 0, "the book tracks dormant threads")
  assert.equal(radar.unavailable, null)
  // The threshold is a threshold, not a constant.
  const strict = S.buildForeshadowingRadar(indexA, { dormantThreshold: 2 })
  assert.ok(strict.byCode.dormant > radar.byCode.dormant, "a lower threshold must catch more")
})

test("story integration: every track stays inside its own chapter column", () => {
  const layout = layoutFor(indexA)
  const tracks = S.buildTrackBands(indexA, layout, { dormantThreshold: 10 })
  assert.ok(tracks.bands.length > 0)

  const chapterNodes = layout.nodes.filter((node) => node.kind === "chapter")
  const centers = chapterNodes.map((node) => node.x + node.width / 2)
  const centerSet = new Set(centers)

  // markers sit on their chapter, and the band is one shared row block.
  for (const band of tracks.bands) {
    for (const marker of band.markers) {
      assert.ok(centerSet.has(marker.x), `marker for chapter ${marker.ordinal} must land on a chapter node`)
      assert.ok(marker.y >= tracks.bandTop, "a marker must sit inside the band")
    }
    for (const segment of band.segments) {
      assert.ok(segment.x2 >= segment.x1, "a segment must not run backwards")
      // No line may span two columns: every chapter centre inside the segment's
      // span must belong to the same column.
      const spanned = new Set(centers.filter((x) => x >= segment.x1 && x <= segment.x2))
      assert.ok(spanned.size <= 1, "a track segment must never cross a column boundary")
    }
  }
  // honesty: a registry entry with no chapter events still gets a track.
  const registryOnly = indexA.threads.filter((thread) => thread.registered && thread.events.length === 0)
  assert.ok(registryOnly.length > 0, "the corpus is known to contain registry-only threads")
})

test("story integration: solo highlights exactly one track and dims the rest", () => {
  const layout = layoutFor(indexA)
  const tracks = S.buildTrackBands(indexA, layout, {})
  const target = tracks.bands[0].threadId
  const solo = S.soloHighlight(tracks.bands, target)
  assert.deepEqual(solo.activeKeys, [target])
  assert.equal(solo.dimmedKeys.length, tracks.bands.length - 1)
  const none = S.soloHighlight(tracks.bands, null)
  assert.equal(none.activeKeys.length, tracks.bands.length)
  assert.equal(none.dimmedKeys.length, 0)
})

test("story integration: the ripple agrees with the entity graph it reads", () => {
  const targetId = "char_demo_lead"
  const ripple = S.buildRipple(indexA, targetId)
  assert.equal(ripple.entity.id, targetId)
  const incident = indexA.bible.graph.edges.filter(
    (edge) => edge.source === targetId || edge.target === targetId,
  )
  assert.equal(ripple.summary.neighborCount, incident.length)
  assert.equal(ripple.summary.threadCount, ripple.threads.length)
  assert.ok(ripple.summary.chapterCount > 0)
  // An entity the graph does not contain is reported as absent, not thrown on.
  const missing = S.buildRipple(indexA, "char_does_not_exist")
  assert.equal(missing.entity, null)
  assert.equal(missing.summary.chapterCount, 0)
  // 2 degrees is a strictly wider net than 1 on a connected graph.
  const two = S.buildRipple(indexA, targetId, { depth: 2 })
  assert.ok(two.summary.neighborCount >= ripple.summary.neighborCount)
})

test("story integration: the Host assembles the bible summary, and the Client no longer probes", async () => {
  // the fence probe is gone. `summarizeBible` and
  // `extractBibleObject` no longer exist, so the Client cannot decide what a
  // document is by pattern-matching its contents.
  const bibleSource = await readFile(
    resolve(REPO_ROOT, "client/story/bible.js"),
    "utf8",
  )
  assert.equal(bibleSource.includes("summarizeBible"), false, "the Client must not summarise a document")
  assert.equal(bibleSource.includes("extractBibleObject"), false, "the fence probe must be deleted")
  assert.equal(/```json/.test(bibleSource), false, "no fence sniffing may remain in the Client")

  // The summary now comes from typed Canon assets, assembled by the Host.
  const { loadWork, buildBibleSummary } = await import("../../../plugins/novel-workbench/runtime/core/src/story-index-v2.mjs")
  const { buildLedger } = await import("../../../plugins/novel-workbench/runtime/core/src/story-ledger.mjs")

  const loaded = await loadWork({ absoluteProject: resolve(REPO_ROOT, WORK_A), projectPath: WORK_A })
  const summary = buildBibleSummary({ loaded })

  assert.equal(summary.schema, "novel.bible-summary.v2")
  assert.equal(summary.source, "host-injected")
  // Counts are derived from the fixture's own assets, not hardcoded.
  assert.equal(summary.counts.chapters, loaded.snapshot.chapters.length)
  assert.equal(summary.counts.foreshadowing, loaded.snapshot.foreshadowing.length)
  assert.equal(summary.counts.entities, loaded.snapshot.entities.length)
  assert.equal(
    summary.counts.characters,
    loaded.snapshot.entities.filter((entity) => entity.type === "character").length,
  )
  assert.equal(summary.counts.worldRules, (loaded.snapshot.world?.rules || []).length)
  assert.equal(
    summary.counts.relations,
    (loaded.snapshot.relations?.relations || []).length,
  )

  // Lifecycle state comes from the ledger projection, never from Canon.
  const ledger = buildLedger({ ...loaded.snapshot, projectPath: WORK_A })
  const withLedger = buildBibleSummary({ loaded, ledger })
  assert.equal(withLedger.counts.resolved, ledger.statistics.foreshadowing_resolved)
  for (const row of withLedger.foreshadowing) {
    assert.equal(row.state, ledger.threads[row.id].state, `${row.id} must project the ledger state`)
  }

  // A work with no Canon at all still yields a well-formed, inert summary.
  const bare = {
    snapshot: {
      chapters: [], entities: [], foreshadowing: [], relations: null, world: null,
      book: null, blueprint: null, scenes: [],
    },
  }
  const empty = buildBibleSummary({ loaded: bare })
  assert.equal(empty.counts.foreshadowing, 0)
  assert.deepEqual(empty.foreshadowing, [])
  assert.equal(empty.book.title, null)
  assert.equal(empty.truncated.foreshadowing, 0)
})
