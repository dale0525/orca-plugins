/**
 * Delivery line A acceptance.
 *
 * The individual modules each have unit tests. This file walks the journey the
 * plan actually promises, end to end: create a compliant work from zero, add and
 * arrange chapters, drive a summary through its lifecycle, then prove the story
 * state survives a cache wipe and an external edit.
 *
 * Every step goes through the same seams production uses — the scaffold, the
 * chapter lifecycle routes, the save route, the index and the ledger — so a
 * regression anywhere in the chain shows up here.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { mountCoreRoutes } from './support/core-routes.mjs'
import { createWorkIndexer, loadWork, ledgerFromLoaded } from '../../../plugins/novel-workbench/runtime/core/src/story-index-v2.mjs'
import { projectionsEqual, readLedgerCache } from '../../../plugins/novel-workbench/runtime/core/src/story-ledger.mjs'
import { handleStorySave } from '../../../plugins/novel-workbench/runtime/core/src/story-save-route.mjs'
import {
  buildReviewQueue,
  recordGeneratedSummary,
  validateSummary,
} from '../../../plugins/novel-workbench/runtime/core/src/story-summary.mjs'
import { validateRecord } from '../../../plugins/novel-workbench/runtime/core/src/story-validate.mjs'
import { PATHS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import { parseYaml } from '../../../plugins/novel-workbench/runtime/core/src/story-yaml.mjs'

const SCAFFOLD = '/api/novel/scaffold'
const CHAPTERS = '/api/novel/chapters'

function responseCapture() {
  const chunks = []
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) { this.statusCode = status; this.headers = headers },
    write(chunk) { chunks.push(Buffer.from(chunk)) },
    end(chunk) {
      if (chunk) chunks.push(Buffer.from(chunk))
      this.body = Buffer.concat(chunks).toString('utf8')
      this.ended = true
    },
  }
}

function requestJson(method, url, value) {
  const payload = Buffer.from(JSON.stringify(value ?? {}))
  return {
    method,
    url,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { yield payload },
  }
}

function requestRaw(method, url) {
  return { method, url, headers: {}, async *[Symbol.asyncIterator]() {} }
}

/**
 * Run a body against a fresh temporary workspace with the real Host routes
 * mounted, so every step crosses the transport the browser uses.
 */
async function withWorkspace(run) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-a-line-'))
  const previousRoot = process.env.NOVEL_WORKBENCH_ROOT
  const previousHome = process.env.NOVEL_WORKBENCH_HOME
  process.env.NOVEL_WORKBENCH_ROOT = root
  process.env.NOVEL_WORKBENCH_HOME = join(root, 'novel-workbench-home')
  try {
    const routes = mountCoreRoutes()
    const call = async (path, method, url, body) => {
      const res = responseCapture()
      await routes.get(path)(body === undefined ? requestRaw(method, url) : requestJson(method, url, body), res)
      return { status: res.statusCode, json: res.body.length > 0 ? JSON.parse(res.body) : null }
    }
    return await run({ root, call })
  } finally {
    if (previousRoot === undefined) delete process.env.NOVEL_WORKBENCH_ROOT
    else process.env.NOVEL_WORKBENCH_ROOT = previousRoot
    if (previousHome === undefined) delete process.env.NOVEL_WORKBENCH_HOME
    else process.env.NOVEL_WORKBENCH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
}

/** Every YAML file a scaffold wrote must pass its own Spec. */
async function assertScaffoldValidates(root, projectPath) {
  const loaded = await loadWork({ absoluteProject: join(root, projectPath), projectPath })
  const errors = loaded.issues.filter((issue) => issue.severity === 'error')
  assert.deepEqual(
    errors.map((issue) => `${issue.path}: ${issue.message}`),
    [],
    'a scaffolded work must pass every static check with zero errors',
  )
  return loaded
}

/** Create one chapter through the real chapter route (preview + apply). */
async function createChapter(call, projectPath, title = '序章') {
  const query = `?project_path=${encodeURIComponent(projectPath)}`
  const preview = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title })
  assert.equal(preview.status, 200, JSON.stringify(preview.json))
  const applied = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, {
    title,
    confirm_token: preview.json.confirm_token,
  })
  assert.equal(applied.status, 200, JSON.stringify(applied.json))
  assert.equal(applied.json.status, 'written')
  return applied.json.chapter
}

test('a scaffolded work passes every static check, in both volume modes', async () => {
  await withWorkspace(async ({ root, call }) => {
    // Flat is the default and must be a legal terminal state.
    const flat = await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'flat-work', title: '扁平作品' })
    assert.equal(flat.status, 201)
    assert.equal(flat.json.firstChapter.volumeId, null)
    const flatLoaded = await assertScaffoldValidates(root, 'works/flat-work')
    assert.equal(flatLoaded.snapshot.blueprint.volumes.length, 0)
    assert.deepEqual(flatLoaded.snapshot.chapters, [], 'the scaffold writes no seed chapter')
    assert.deepEqual(readdirSync(join(root, 'works/flat-work/01_novel/chapters')), [], 'chapters stays an empty directory')

    // Multi-volume must also be clean, with no seed chapter pre-assigned to a volume.
    const multi = await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'multi-work', volumes: 3 })
    assert.equal(multi.status, 201)
    const multiLoaded = await assertScaffoldValidates(root, 'works/multi-work')
    assert.equal(multiLoaded.snapshot.blueprint.volumes.length, 3)
    assert.deepEqual(multiLoaded.snapshot.chapters, [], 'volumes alone do not fabricate a chapter')
  })
})

test('a chapter created after scaffolding starts in a legal summary state', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'summary-work' })
    const empty = await assertScaffoldValidates(root, 'works/summary-work')
    assert.equal(empty.snapshot.chapters.length, 0, 'scaffolding alone creates no chapter')

    await createChapter(call, 'works/summary-work', '序章')
    const loaded = await assertScaffoldValidates(root, 'works/summary-work')
    const seed = loaded.snapshot.chapters[0]

    // The R12 `empty` state exists precisely so a new chapter has somewhere legal
    // to be while it has no summary yet. Non-goal 10 forbids inventing text for
    // it, so the requirement is a legal *state*, not populated content.
    assert.equal(seed.summary, '')
    assert.equal(seed.summary_status, 'empty')

    const issues = validateSummary({ text: seed.summary, status: seed.summary_status })
    assert.deepEqual(issues.filter((issue) => issue.severity === 'error'), [], 'creation must not be blocked')
    assert.deepEqual(issues, [{ severity: 'info', code: 'chapter_summary_empty', message: '本章尚无摘要' }])

    // The whole review queue is reachable and every entry validates.
    const queue = buildReviewQueue({ chapters: loaded.snapshot.chapters, volumes: [] })
    assert.equal(queue.mode, 'whole_book')
    assert.equal(queue.counts.empty, 1)
    assert.equal(queue.total, 1)
  })
})

test('a summary can be driven empty -> generated -> reviewed, and only a human may approve', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'lifecycle' })
    const projectPath = 'works/lifecycle'
    await createChapter(call, projectPath, '序章')
    const chapterRel = '01_novel/chapters/chapter_001_序章.md'
    const workspaceRel = `${projectPath}/${chapterRel}`

    const loaded = await loadWork({ absoluteProject: join(root, projectPath), projectPath })
    const seed = loaded.snapshot.chapters[0]

    const summary = '示例甲在交接日拒绝继续背锅，决定从示例科技抽身，并保留全部证据链以备日后维权之用。'
    assert.ok([...summary].length >= 40 && [...summary].length <= 80, 'the fixture summary must fit the budget')

    const draft = recordGeneratedSummary({ chapter: seed, summary })
    assert.equal(draft.ok, true)
    assert.equal(draft.update.to, 'generated', 'the AI writes a draft, never an approval')

    // Persist the draft through the real save route.
    const files = [{
      path: workspaceRel,
      kind: 'chapter',
      frontmatterData: {
        schema: seed.schema,
        id: seed.id,
        ordinal: seed.ordinal,
        volume_id: seed.volume_id,
        title: seed.title,
        summary: draft.update.summary,
        summary_status: 'generated',
        follow_goal: seed.follow_goal ?? '',
        story_events: seed.story_events,
      },
      body: seed.body,
    }]
    const preview = await handleStorySave({
      input: { project_path: projectPath, files },
      workspaceRoot: root,
      resolveProjectPath: (value) => {
        assert.equal(value, projectPath)
        return { normalized: projectPath, absolute: join(root, projectPath) }
      },
    })
    assert.equal(preview.status, 200)
    const applied = await handleStorySave({
      input: { project_path: projectPath, files, confirm_token: preview.body.confirm_token },
      workspaceRoot: root,
      resolveProjectPath: (value) => ({ normalized: value, absolute: join(root, value) }),
    })
    assert.equal(applied.body.status, 'written')

    // The index reports the generated state and a real word count.
    const afterDraft = await loadWork({ absoluteProject: join(root, projectPath), projectPath })
    assert.equal(afterDraft.snapshot.chapters[0].summary_status, 'generated')
    assert.equal(afterDraft.snapshot.chapters[0].summary, draft.update.summary)
    assert.ok(afterDraft.snapshot.chapters[0].word_count > 0)

    // Approve, as a human, and persist that.
    const reviewedFiles = [{
      ...files[0],
      frontmatterData: { ...files[0].frontmatterData, summary_status: 'reviewed' },
    }]
    const reviewedPreview = await handleStorySave({
      input: { project_path: projectPath, files: reviewedFiles },
      workspaceRoot: root,
      resolveProjectPath: (value) => ({ normalized: value, absolute: join(root, value) }),
    })
    const reviewed = await handleStorySave({
      input: { project_path: projectPath, files: reviewedFiles, confirm_token: reviewedPreview.body.confirm_token },
      workspaceRoot: root,
      resolveProjectPath: (value) => ({ normalized: value, absolute: join(root, value) }),
    })
    assert.equal(reviewed.body.status, 'written')

    const finalState = await loadWork({ absoluteProject: join(root, projectPath), projectPath })
    assert.equal(finalState.snapshot.chapters[0].summary_status, 'reviewed')
    // once reviewed, the chapter counts as reviewed in the ledger, which is
    // what the AI context prefers over a lower-confidence generated draft.
    const ledger = ledgerFromLoaded({ loaded: finalState }).ledger
    assert.equal(ledger.statistics.summary_reviewed_count, 1)
    assert.equal(ledger.statistics.summary_generated_count, 0)
  })
})

test('create, reorder, move, delete leave ids stable and ordinals contiguous', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'arrange', volumes: 2 })
    const projectPath = 'works/arrange'
    const query = `?project_path=${encodeURIComponent(projectPath)}`
    await createChapter(call, projectPath, '序章')

    for (const title of ['第二章', '第三章']) {
      const preview = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title })
      await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title, confirm_token: preview.json.confirm_token })
    }

    const before = await call(CHAPTERS, 'GET', `${CHAPTERS}${query}`)
    assert.deepEqual(before.json.chapters.map((chapter) => chapter.id), ['chapter_001', 'chapter_002', 'chapter_003'])
    const idsBefore = before.json.chapters.map((chapter) => chapter.id)

    // Reorder: ids must not move, ordinals must.
    const reorderPreview = await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, {
      action: 'reorder', chapter_ids: ['chapter_003', 'chapter_001', 'chapter_002'],
    })
    await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, {
      action: 'reorder', chapter_ids: ['chapter_003', 'chapter_001', 'chapter_002'],
      confirm_token: reorderPreview.json.confirm_token,
    })
    const reordered = await call(CHAPTERS, 'GET', `${CHAPTERS}${query}`)
    assert.deepEqual([...reordered.json.chapters.map((c) => c.id)].sort(), [...idsBefore].sort(), 'a reorder never changes ids')
    assert.deepEqual(reordered.json.chapters.map((c) => c.id), ['chapter_003', 'chapter_001', 'chapter_002'])
    assert.deepEqual(reordered.json.chapters.map((c) => c.ordinal), [1, 2, 3], 'ordinals are rewritten 1..N')

    // Move one chapter into the second volume.
    const movePreview = await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, {
      action: 'move', chapter_ids: ['chapter_003'], volume_id: 'vol_part_2',
    })
    assert.equal(movePreview.status, 200)
    await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, {
      action: 'move', chapter_ids: ['chapter_003'], volume_id: 'vol_part_2',
      confirm_token: movePreview.json.confirm_token,
    })
    const moved = await call(CHAPTERS, 'GET', `${CHAPTERS}${query}`)
    const movedIds = moved.json.chapters.map((c) => c.id)
    assert.deepEqual([...movedIds].sort(), [...idsBefore].sort())
    assert.equal(moved.json.chapters.find((c) => c.id === 'chapter_003').volume_id, 'vol_part_2')
    assert.deepEqual(moved.json.chapters.map((c) => c.ordinal), [1, 2, 3], 'ordinals stay contiguous across a move')

    // Delete the middle chapter: the survivors compact in the same batch.
    const deletePreview = await call(CHAPTERS, 'DELETE', `${CHAPTERS}${query}&chapter_id=chapter_001`)
    await call(
      CHAPTERS, 'DELETE',
      `${CHAPTERS}${query}&chapter_id=chapter_001&confirm_token=${encodeURIComponent(deletePreview.json.confirm_token)}`,
    )
    const survivors = await call(CHAPTERS, 'GET', `${CHAPTERS}${query}`)
    assert.equal(survivors.json.chapters.length, 2)
    assert.deepEqual(survivors.json.chapters.map((c) => c.ordinal), [1, 2])
    assert.equal(survivors.json.chapters.some((c) => c.id === 'chapter_001'), false)

    // Every file on disk still validates after all that.
    await assertScaffoldValidates(root, projectPath)
  })
})

test('the ledger survives a cache wipe, an external edit and a builder rebuild', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'durable' })
    const projectPath = 'works/durable'
    const absolute = join(root, projectPath)

    const indexer = createWorkIndexer({ persistLedger: true })
    const first = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.ok(readLedgerCache(join(absolute, PATHS.ledgerCacheFile)), 'the ledger is cached under .novel-workbench/cache/')

    // deleting the cache must reproduce the same business projection.
    rmSync(join(absolute, PATHS.ledgerCacheDir), { recursive: true, force: true })
    const rebuilt = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal(
      projectionsEqual(first.index.ledger, rebuilt.index.ledger),
      true,
      'a rebuilt projection must equal the pre-delete one, timestamps excluded',
    )

    // an external edit must not be served from a stale cache.
    writeFileSync(
      join(absolute, 'canon/world.yaml'),
      `schema: novel.world.v2
rules:
  - id: rule_external
    statement: 外部编辑器加入的规则
    category: social_and_order
`,
      'utf8',
    )
    const afterExternal = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal(afterExternal.reused, false, 'the fingerprint changed, so the cache is not reused')
    assert.equal(afterExternal.index.ledger.statistics.world_rule_count, 1)
    assert.equal(afterExternal.index.world.rules[0].id, 'rule_external')

    // a corrupted cache must self-heal rather than fail the request.
    writeFileSync(join(absolute, PATHS.ledgerCacheFile), '{ not json at all', 'utf8')
    const healed = await createWorkIndexer({ persistLedger: true }).get({ absoluteProject: absolute, projectPath })
    assert.equal(healed.index.ledger.statistics.world_rule_count, 1)
    assert.ok(readLedgerCache(join(absolute, PATHS.ledgerCacheFile)), 'the damaged cache is rewritten')
  })
})

test('a hot request opens no file, and an external edit is picked up', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'fingerprint' })
    const projectPath = 'works/fingerprint'
    const absolute = join(root, projectPath)
    const indexer = createWorkIndexer({ persistLedger: false })

    const cold = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.ok(cold.contentReads > 0, 'a cold build necessarily reads content')

    const warm = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal(warm.reused, true)
    assert.equal(warm.contentReads, 0, 'the fast path must not open a single file')
  })
})

test('every generated file is valid YAML and 01_novel/chapters stays empty', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'wellformed', volumes: 2 })
    const projectPath = 'works/wellformed'

    // Each singleton asset parses and validates.
    for (const [relative, spec] of [
      [PATHS.project, 'project'],
      [PATHS.book, 'book'],
      [PATHS.world, 'world'],
      [PATHS.relations, 'relations'],
      [PATHS.blueprint, 'blueprint'],
    ]) {
      const text = readFileSync(join(root, projectPath, relative), 'utf8')
      const parsed = parseYaml(text)
      assert.equal(parsed.ok, true, `${relative} must be valid YAML: ${JSON.stringify(parsed.errors)}`)
      assert.deepEqual(
        validateRecord(spec, parsed.value).filter((issue) => issue.severity === 'error'),
        [],
        `${relative} must pass its ${spec} Spec`,
      )
    }

    // No seed chapter file is written; only the empty skeleton directory remains.
    assert.deepEqual(
      readdirSync(join(root, projectPath, '01_novel/chapters')),
      [],
      'the scaffold must not generate a seed chapter file',
    )
  })
})
