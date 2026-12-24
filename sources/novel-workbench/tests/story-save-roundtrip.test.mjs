/**
 * V2 save round-trip integration tests.
 *
 * `story-save.mjs` decides what a save should contain, `story-batch-write.mjs`
 * writes it, and `story-index-v2.mjs` reads it back. Each has unit tests; this
 * file proves they agree — that what one composes, the next can write, and the
 * third reads as the same story.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { applyBatch, previewBatch } from '../../../plugins/novel-workbench/runtime/core/src/story-batch-write.mjs'
import { createWorkIndexer, loadWork } from '../../../plugins/novel-workbench/runtime/core/src/story-index-v2.mjs'
import { prepareChapterSave, prepareSaveBatch, prepareYamlSave, SAVE_KIND } from '../../../plugins/novel-workbench/runtime/core/src/story-save.mjs'
import { scaffoldWork } from '../../../plugins/novel-workbench/runtime/core/src/story-scaffold.mjs'
import { buildChapterFrontmatter } from '../../../plugins/novel-workbench/runtime/core/src/story-chapters.mjs'
import { composeChapterFile } from '../../../plugins/novel-workbench/runtime/core/src/story-yaml.mjs'
import { SCHEMA_IDS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import { FileVersionStore } from '../../../plugins/novel-workbench/runtime/core/src/workspace-version.mjs'

async function withWorkspace(run) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-save-rt-'))
  try {
    scaffoldWork({ workspaceRoot: root, slug: 'w' })
    writeChapterFixture(root, 'works/w', 'chapter_001', '序章')
    return await run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** Write a chapter fixture through the production frontmatter template. */
function writeChapterFixture(root, projectPath, id, title) {
  const composed = composeChapterFile({
    frontmatterData: buildChapterFrontmatter({ id, ordinal: 1, volumeId: null, title }),
    body: `\n# ${title}\n\n`,
    hasExistingFile: false,
  })
  assert.equal(composed.ok, true, JSON.stringify(composed.errors))
  writeFileSync(join(root, projectPath, '01_novel/chapters', `${id}_${title}.md`), composed.content, 'utf8')
}

/** Read the chapter fixture, in the shape a save request uses. */
function readChapter(root, relative) {
  return readFileSync(join(root, relative), 'utf8')
}

test('a chapter save writes through the batch path and reads back identically', async () => {
  await withWorkspace(async (root) => {
    const projectPath = 'works/w'
    const chapterRel = '01_novel/chapters/chapter_001_序章.md'
    const workspaceRel = `${projectPath}/${chapterRel}`
    const store = new FileVersionStore(root)
    const current = await store.read(workspaceRel)

    const body = '## 场景\n\n示例甲  走进 **office**，把工牌放在桌上。\n\n\n他决定不再替别人兜底。\n'
    const prepared = prepareChapterSave({
      path: workspaceRel,
      frontmatterData: {
        schema: SCHEMA_IDS.chapter,
        id: 'chapter_001',
        ordinal: 1,
        volume_id: null,
        title: '序章',
        summary: '示例甲在交接日拒绝继续背锅，决定抽身离开并保留证据。',
        summary_status: 'generated',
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
          context: '离职交接日',
        },
      },
      body,
      baseVersion: current.version,
      existingContent: current.content,
      existingVersion: current.version,
    })
    assert.equal(prepared.ok, true, JSON.stringify(prepared.errors ?? prepared.message))

    const preview = await previewBatch({
      workspaceRoot: root, projectPath, writes: [prepared.write],
    })
    assert.deepEqual(preview.blocking, [])
    assert.equal(preview.files[0].action, 'update')

    const applied = await applyBatch({
      workspaceRoot: root, projectPath, writes: [prepared.write],
      confirmToken: preview.confirm_token, store,
    })
    assert.equal(applied.status, 'written')

    // The prose came back byte-exact through write and re-read.
    const onDisk = readChapter(root, workspaceRel)
    assert.ok(onDisk.endsWith(body), 'the authored body must survive the round trip verbatim')
    assert.match(onDisk, /summary_status: generated/)

    // The index sees the new summary and the recomputed word count.
    const loaded = await loadWork({ absoluteProject: join(root, projectPath), projectPath })
    const chapters = loaded.snapshot.chapters
    assert.equal(chapters.length, 1)
    assert.equal(chapters[0].summary_status, 'generated')
    assert.match(chapters[0].summary, /交接日/)
    assert.ok(chapters[0].word_count > 0, 'the Host must have computed a real word count')

    const { buildLedger } = await import('../../../plugins/novel-workbench/runtime/core/src/story-ledger.mjs')
    const ledger = buildLedger({ ...loaded.snapshot, projectPath })
    assert.equal(ledger.statistics.total_word_count, chapters[0].word_count)
    assert.equal(ledger.statistics.summary_generated_count, 1)
  })
})

test('a canon save writes through the batch path and the index picks it up', async () => {
  await withWorkspace(async (root) => {
    const projectPath = 'works/w'
    const store = new FileVersionStore(root)

    // Add an entity as a brand-new file.
    const entityRel = 'canon/entities/char_lu.yaml'
    const entitySave = prepareYamlSave({
      path: `${projectPath}/${entityRel}`,
      data: {
        schema: SCHEMA_IDS.character,
        id: 'char_lu',
        type: 'character',
        name: '示例甲',
        aliases: ['示例经理', '示例工'],
        role: 'protagonist',
      },
      baseVersion: null,
      existingContent: null,
    })
    assert.equal(entitySave.ok, true, JSON.stringify(entitySave.errors ?? entitySave.message))

    // Author world rules on top of the scaffold's empty list.
    const worldRel = 'canon/world.yaml'
    const worldCurrent = await store.read(`${projectPath}/${worldRel}`)
    const worldSave = prepareYamlSave({
      path: `${projectPath}/${worldRel}`,
      data: {
        schema: SCHEMA_IDS.world,
        rules: [
          { id: 'rule_dual_gate', statement: '双界门仅血脉可感应开启', category: 'physics_and_magic' },
        ],
      },
      baseVersion: worldCurrent.version,
      existingContent: worldCurrent.content,
      existingVersion: worldCurrent.version,
    })
    assert.equal(worldSave.ok, true)

    const preview = await previewBatch({
      workspaceRoot: root, projectPath,
      writes: [entitySave.write, worldSave.write],
    })
    assert.deepEqual(preview.blocking, [])
    assert.equal(preview.summary.create, 1)
    assert.equal(preview.summary.update, 1)

    const applied = await applyBatch({
      workspaceRoot: root, projectPath,
      writes: [entitySave.write, worldSave.write],
      confirmToken: preview.confirm_token, store,
    })
    assert.equal(applied.status, 'written')

    const loaded = await loadWork({ absoluteProject: join(root, projectPath), projectPath })
    const { entities, world } = loaded.snapshot
    assert.equal(entities.length, 1)
    assert.equal(entities[0].id, 'char_lu')
    assert.deepEqual(entities[0].aliases, ['示例经理', '示例工'])
    assert.equal(world.rules.length, 1)
    assert.equal(world.rules[0].id, 'rule_dual_gate')

    const { buildLedger } = await import('../../../plugins/novel-workbench/runtime/core/src/story-ledger.mjs')
    assert.equal(buildLedger({ ...loaded.snapshot, projectPath }).statistics.world_rule_count, 1)

    // The summary reaches the Canon cards, and it carries `role`,
    // which is the only field that can separate 主角 from 配角.
    const { buildBibleSummary } = await import('../../../plugins/novel-workbench/runtime/core/src/story-index-v2.mjs')
    const summary = buildBibleSummary({ loaded })
    assert.equal(summary.counts.worldRules, 1)
    assert.equal(summary.entities.find((entity) => entity.id === 'char_lu').role, 'protagonist')
  })
})

test('a mixed batch applies atomically and an invalid entry blocks only itself', async () => {
  await withWorkspace(async (root) => {
    const projectPath = 'works/w'
    const store = new FileVersionStore(root)
    const chapterRel = '01_novel/chapters/chapter_001_序章.md'
    const current = await store.read(`${projectPath}/${chapterRel}`)

    const batch = prepareSaveBatch({
      files: [
        {
          path: `${projectPath}/${chapterRel}`,
          kind: SAVE_KIND.chapter,
          frontmatterData: { schema: SCHEMA_IDS.chapter, id: 'chapter_001', ordinal: 1, title: '序章', summary: '', summary_status: 'empty', story_events: {} },
          body: '\n# 序章\n\n新正文。\n',
          baseVersion: current.version,
          existingContent: current.content,
          existingVersion: current.version,
        },
        {
          // An invalid relation type: rejected before anything is written.
          path: `${projectPath}/canon/relations.yaml`,
          kind: SAVE_KIND.yaml,
          data: { schema: SCHEMA_IDS.relations, relations: [{ id: 'rel_a', from: 'char_a', to: 'char_b', type: 'siblings' }] },
          existingContent: null,
        },
      ],
    })

    assert.equal(batch.writes.length, 1)
    assert.equal(batch.rejected.length, 1)
    // Only the valid entry reaches the writer, which is what keeps one bad card
    // from blocking an otherwise-good set of edits.
    const applied = await applyBatch({
      workspaceRoot: root, projectPath, writes: batch.writes,
      confirmToken: `WRITE ${batch.writes.length} FILES`, store,
    })
    assert.equal(applied.status, 'written')
    assert.match(readChapter(root, `${projectPath}/${chapterRel}`), /新正文/)
  })
})

test('an external edit between prepare and apply surfaces as a conflict, not a silent overwrite', async () => {
  await withWorkspace(async (root) => {
    const projectPath = 'works/w'
    const store = new FileVersionStore(root)
    const chapterRel = '01_novel/chapters/chapter_001_序章.md'
    const workspaceRel = `${projectPath}/${chapterRel}`
    const current = await store.read(workspaceRel)

    const prepared = prepareChapterSave({
      path: workspaceRel,
      frontmatterData: { schema: SCHEMA_IDS.chapter, id: 'chapter_001', ordinal: 1, title: '序章', summary: '', summary_status: 'empty', story_events: {} },
      body: '我的正文\n',
      baseVersion: current.version,
      existingContent: current.content,
      existingVersion: current.version,
    })
    assert.equal(prepared.ok, true)

    // Someone else edits the file first.
    writeFileSync(join(root, workspaceRel), `${current.content}\n外部追加。\n`, 'utf8')

    const applied = await applyBatch({
      workspaceRoot: root, projectPath, writes: [prepared.write],
      confirmToken: 'WRITE 1 FILES', store,
    })
    assert.equal(applied.status, 'failed')
    assert.equal(applied.unwritten[0].code, 'version_mismatch')
    assert.match(readChapter(root, workspaceRel), /外部追加/, 'the external edit survives')
  })
})

test('a save invalidates the cache and an incremental projection matches a cold rebuild', async () => {
  await withWorkspace(async (root) => {
    const projectPath = 'works/w'
    const absolute = join(root, projectPath)
    const store = new FileVersionStore(root)
    const chapterRel = '01_novel/chapters/chapter_001_序章.md'
    const workspaceRel = `${projectPath}/${chapterRel}`

    const indexer = createWorkIndexer({ persistLedger: false })
    await indexer.get({ absoluteProject: absolute, projectPath })

    const current = await store.read(workspaceRel)
    const prepared = prepareChapterSave({
      path: workspaceRel,
      frontmatterData: {
        schema: SCHEMA_IDS.chapter, id: 'chapter_001', ordinal: 1, title: '序章',
        summary: '示例甲在交接日拒绝继续背锅，决定抽身离开并保留全部证据。',
        summary_status: 'reviewed', story_events: {},
      },
      body: '\n# 序章\n\n保存后的正文。\n',
      baseVersion: current.version,
      existingContent: current.content,
      existingVersion: current.version,
    })
    const applied = await applyBatch({
      workspaceRoot: root, projectPath, writes: [prepared.write],
      confirmToken: 'WRITE 1 FILES', store,
    })
    assert.equal(applied.status, 'written')

    // an in-app single-file save updates the projection, and the
    // result must equal a cold rebuild rather than drift from it.
    const incremental = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal(incremental.reused, false, 'the save invalidated the fast signature')
    assert.equal(incremental.index.ledger.statistics.summary_reviewed_count, 1)

    const fresh = await loadWork({ absoluteProject: absolute, projectPath })
    const { ledgerFromLoaded } = await import('../../../plugins/novel-workbench/runtime/core/src/story-index-v2.mjs')
    const { projectionsEqual } = await import('../../../plugins/novel-workbench/runtime/core/src/story-ledger.mjs')
    const rebuilt = ledgerFromLoaded({ loaded: fresh }).ledger
    assert.equal(projectionsEqual(incremental.index.ledger, rebuilt), true)
  })
})
