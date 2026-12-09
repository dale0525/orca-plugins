import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import * as storyIndexModule from "../../../plugins/novel-workbench/runtime/core/src/story-index.mjs"
import {
  STORY_INDEX_SCHEMA,
  buildStoryIndex,
} from "../../../plugins/novel-workbench/runtime/core/src/story-index.mjs"

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../..")
const WORK_CANONICAL_REL = "tests/fixtures/work_v2_canonical"
const WORK_FLAT_REL = "tests/fixtures/work_v2_flat"

/**
 * Recursively hash all files in a directory to prove read-only behavior.
 * @param {string} dir - directory path.
 * @returns {Promise<Map<string, string>>} map of relative path to file hash.
 */
async function hashDirectory(dir) {
  const hashes = new Map()
  async function walk(currentDir) {
    const entries = await readdir(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name)
      if (entry.isDirectory()) {
        await walk(fullPath)
      } else if (entry.isFile()) {
        const content = await readFile(fullPath)
        const hash = createHash("sha256").update(content).digest("hex")
        hashes.set(fullPath, hash)
      }
    }
  }
  await walk(dir)
  return hashes
}

test("Retired legacy parser: deriveForeshadowingId, extractBibleJson, and normalizeStateDelta are eradicated", () => {
  assert.equal(storyIndexModule.deriveForeshadowingId, undefined, "deriveForeshadowingId must be deleted outright")
  assert.equal(storyIndexModule.extractBibleJson, undefined, "extractBibleJson fence parser must be deleted outright")
  assert.equal(storyIndexModule.normalizeStateDelta, undefined, "normalizeStateDelta legacy normaliser must be deleted outright")
})

test("a thread planted in an event file reaches the radar with a reading position", async () => {
  // Prose lives one file per event, so the planting is recorded against an event
  // path rather than a chapter id. The radar compares that position against a
  // payoff target stated in chapters; if the event cannot answer with an ordinal,
  // a planted thread reads as never planted and every deadline looks satisfied.
  const index = await buildStoryIndex({
    workspaceRoot: resolve(REPO_ROOT, "tests/fixtures"),
    projectPath: "works/demo-novel",
  })

  const thread = index.threads.find((entry) => entry.id === "fs_demo_thread")
  assert.ok(thread, "the thread must be projected")
  assert.equal(thread.state, "planted")
  assert.match(thread.first_planted_chapter, /^01_novel\/events\/unit_v01_u01\/001\.md$/)
  assert.equal(
    typeof thread.first_planted_ordinal,
    "number",
    "an event planting must resolve to a reading position, not null",
  )
})

test("V2 canonical fixture: buildStoryIndex derives clean V2 projection, 0 issues", async () => {
  const index = await buildStoryIndex({
    workspaceRoot: REPO_ROOT,
    projectPath: WORK_CANONICAL_REL,
  })

  assert.equal(index.schema, STORY_INDEX_SCHEMA)
  assert.equal(index.schema, "novel.story-index.v2")
  assert.equal(index.chapter_count, 3)
  assert.equal(index.chapters.length, 3)

  // Chapters are sorted by ordinal
  assert.equal(index.chapters[0].ordinal, 1)
  assert.equal(index.chapters[1].ordinal, 2)
  assert.equal(index.chapters[2].ordinal, 3)

  // V2 Story Events in chapters
  assert.ok(Array.isArray(index.chapters[0].story_events?.entities_active))
  assert.ok(index.chapters[0].story_events.entities_active.includes("char_demo_lead"))

  // Threads have clean V2 fs_* IDs (zero colons)
  assert.ok(index.threads.length > 0)
  for (const thread of index.threads) {
    assert.ok(typeof thread.id === "string" && thread.id.startsWith("fs_"))
    assert.ok(!thread.id.includes(":"), `Thread ID must never contain colon: ${thread.id}`)
    assert.ok(thread.state, `Thread must have V2 state: ${thread.id}`)
  }

  // Entities loaded from canon/entities/*.yaml
  assert.ok(Object.keys(index.entities).length >= 5)
  assert.ok(index.entities.char_demo_lead)
  assert.equal(index.entities.char_demo_lead.name, "示例甲")
  assert.ok(Array.isArray(index.entities.char_demo_lead.related_foreshadowing))

  // Relations loaded from canon/relations.yaml
  assert.ok(Array.isArray(index.relations))
  assert.ok(index.relations.length >= 2)
  assert.ok(index.relations.some((r) => r.from === "char_demo_lead" && r.to === "char_demo_colleague"))

  // Book & World & Blueprint
  assert.equal(index.book.title, "示例作品V2")
  assert.ok(Array.isArray(index.world.rules))
  assert.equal(index.blueprint.volumes.length, 2)

  // Ledger statistics & diagnostics
  assert.ok(index.statistics)
  assert.equal(index.statistics.chapter_count, 3)
  assert.ok(index.diagnostics)

  // Completeness & Bible compatibility summary
  assert.equal(index.completeness.ready, true)
  assert.equal(index.bible.present, true)
  assert.equal(index.bible.worldRules.length, 1)
  assert.equal(index.bible.continuityNotes.length, 1)

  // The state history reaches the index, so a record page can show it without
  // walking the prose itself. This fixture writes its changes through the older
  // `character_state_changes` map rather than `subject`, and both channels feed the
  // same history — so the two characters the prose moved are the ones listed.
  assert.ok(index.entity_states && typeof index.entity_states === 'object')
  assert.deepEqual(Object.keys(index.entity_states), ['char_demo_colleague', 'char_demo_lead'])
  assert.equal(index.entity_states.char_demo_lead.changes.length, 2, 'one character, one history, both chapters')
  assert.equal(index.entity_states.char_demo_lead.latest.text, '建立示例商会临时驻地')
})

test('the index joins a state change to the entity it names', async () => {
  // The Canon file holds one current value; the changes behind it live in the prose.
  // A subject is the tie between the two, and this projection is what makes an
  // entity's own history readable at all.
  const index = await buildStoryIndex({
    workspaceRoot: REPO_ROOT,
    projectPath: 'tests/fixtures/work_v2_entity_state',
  })

  const state = index.entity_states.item_sword
  assert.ok(state, 'the named entity has a state history in the index')
  assert.equal(state.latest.id, 'state_sword_broken')
  assert.deepEqual(state.changes.map((change) => change.id), ['state_sword_found', 'state_sword_broken'])
  // A subject Canon never declared is still projected, and reported rather than
  // dropped: the author can see the typo instead of a silently missing history.
  assert.ok(index.entity_states.item_ghost, 'an undeclared subject is projected')
  assert.ok(
    index.diagnostics.unregistered_references.some((entry) => entry.id === 'item_ghost'),
    'an undeclared subject is reported',
  )
})

test("V2 flat mode fixture: volumes is empty, volume_id is null, zero schema errors", async () => {
  const index = await buildStoryIndex({
    workspaceRoot: REPO_ROOT,
    projectPath: WORK_FLAT_REL,
  })

  assert.equal(index.schema, STORY_INDEX_SCHEMA)
  assert.equal(index.chapter_count, 2)
  assert.equal(index.blueprint.volumes.length, 0)
  for (const chapter of index.chapters) {
    assert.equal(chapter.volume_id, null)
  }
  assert.equal(index.completeness.ready, true)
})

test("Read-only proof: file hashes under work_v2_canonical are unchanged before and after build", async () => {
  const workDir = resolve(REPO_ROOT, WORK_CANONICAL_REL)
  const beforeHashes = await hashDirectory(workDir)

  await buildStoryIndex({
    workspaceRoot: REPO_ROOT,
    projectPath: WORK_CANONICAL_REL,
  })

  const afterHashes = await hashDirectory(workDir)
  assert.equal(beforeHashes.size, afterHashes.size)
  for (const [filePath, hash] of beforeHashes.entries()) {
    assert.equal(afterHashes.get(filePath), hash, `File modified during build: ${filePath}`)
  }
})

test("Determinism: independent builds of the same workspace produce identical fingerprint", async () => {
  const index1 = await buildStoryIndex({
    workspaceRoot: REPO_ROOT,
    projectPath: WORK_CANONICAL_REL,
  })
  const index2 = await buildStoryIndex({
    workspaceRoot: REPO_ROOT,
    projectPath: WORK_CANONICAL_REL,
  })

  assert.equal(index1.source_fingerprint, index2.source_fingerprint)
  assert.equal(index1.fast_signature, index2.fast_signature)
  assert.deepEqual(index1.threads, index2.threads)
  assert.deepEqual(index1.chapter_projection, index2.chapter_projection)
})

test("Incomplete work: reports actionable howToComplete without guessing approximate data", async () => {
  const index = await buildStoryIndex({
    workspaceRoot: REPO_ROOT,
    projectPath: "tests/fixtures/work_v2_incomplete",
  })

  assert.equal(index.schema, STORY_INDEX_SCHEMA)
  assert.equal(index.completeness.ready, false)
  const bibleItem = index.completeness.items.find((i) => i.key === "bible_file")
  assert.ok(bibleItem)
  assert.equal(bibleItem.present, false)
  assert.ok(bibleItem.howToComplete && bibleItem.howToComplete.length > 0)
})

test('the index projects volume-stated payoff targets and the current volume cursor', async () => {
  // The canonical fixture writes chapters in vol_001 (ordinals 1-2) and vol_002
  // (ordinal 3), so the work stands in volume 2. A volume-stated target is
  // useless without this cursor: the radar would have nothing to compare against.
  const index = await buildStoryIndex({
    workspaceRoot: REPO_ROOT,
    projectPath: WORK_CANONICAL_REL,
  })

  assert.equal(index.current_volume_ordinal, 2, 'the frontier volume is the one chapter 3 sits in')
  for (const thread of index.threads) {
    assert.equal('expected_before_volume' in thread, true, `${thread.id} must carry the volume target key`)
  }
})
