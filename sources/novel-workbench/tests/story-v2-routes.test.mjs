/**
 * Host routes for the Story Data V2 creation surface.
 *
 * These routes are the only transport the canvas has for creating a work and for
 * the chapter CRUD / reorder / move / delete cycle, so the shapes asserted here
 * are the feature's real acceptance surface. Everything runs over the actual
 * Connection Fetch adapter the browser uses, against a temporary workspace.
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { mountCoreRoutes } from './support/core-routes.mjs'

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
    async *[Symbol.asyncIterator]() {
      yield payload
    },
  }
}

function requestRaw(method, url) {
  return {
    method,
    url,
    headers: {},
    async *[Symbol.asyncIterator]() {},
  }
}

/**
 * Run a body against a fresh temporary workspace.
 * @param {(context: object) => Promise<unknown>} run - the body.
 */
async function withWorkspace(run) {
  const root = mkdtempSync(join(tmpdir(), 'novel-v2-routes-'))
  const previousRoot = process.env.NOVEL_WORKBENCH_ROOT
  const previousHome = process.env.NOVEL_WORKBENCH_HOME
  process.env.NOVEL_WORKBENCH_ROOT = root
  process.env.NOVEL_WORKBENCH_HOME = join(root, 'novel-workbench-home')
  try {
    const routes = mountCoreRoutes()
    const call = async (path, method, url, body) => {
      const res = responseCapture()
      const req = body === undefined ? requestRaw(method, url) : requestJson(method, url, body)
      await routes.get(path)(req, res)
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

const SCAFFOLD = '/api/novel/scaffold'
const STORY_LINT = '/api/novel/story-lint'
const CHAPTERS = '/api/novel/chapters'

/** Create a chapter through the real route (preview + apply). */
async function addChapter(call, projectPath, title) {
  const query = `?project_path=${encodeURIComponent(projectPath)}`
  const preview = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title })
  assert.equal(preview.status, 200, JSON.stringify(preview.json))
  const applied = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, {
    title,
    confirm_token: preview.json.confirm_token,
  })
  assert.equal(applied.status, 200, JSON.stringify(applied.json))
  assert.equal(applied.json.status, 'written')
  return applied
}

test('POST /scaffold creates a compliant Flat work through the real transport', async () => {
  await withWorkspace(async ({ root, call }) => {
    const created = await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'demo', title: '示例作品' })
    assert.equal(created.status, 201)
    assert.equal(created.json.projectPath, 'works/demo')
    assert.equal(created.json.firstChapter.id, 'chapter_001')
    assert.equal(created.json.firstChapter.volumeId, null, 'the default is Flat mode')

    for (const relative of [
      'works/demo/project.yaml',
      'works/demo/canon/book.yaml',
      'works/demo/canon/world.yaml',
      'works/demo/canon/relations.yaml',
      'works/demo/01_novel/outlines/blueprint.yaml',
      'works/demo/03_production/voices/bindings.yaml',
    ]) {
      assert.equal(existsSync(join(root, relative)), true, `${relative} must exist`)
    }

    // The chapters skeleton stays an empty directory; no seed chapter is written.
    assert.deepEqual(
      readdirSync(join(root, 'works/demo/01_novel/chapters')),
      [],
      'scaffold must not generate an empty seed chapter',
    )
  })
})

test('POST /scaffold accepts a volume preset and refuses escaping slugs', async () => {
  await withWorkspace(async ({ call }) => {
    const preset = await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'multi', volumes: 2 })
    assert.equal(preset.status, 201)
    assert.equal(preset.json.volumes.length, 2)
    assert.equal(preset.json.firstChapter.volumeId, 'vol_part_1')

    const escape = await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: '../escape' })
    assert.equal(escape.status, 422)
    assert.equal(escape.json.code, 'invalid_slug')

    const nested = await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'a/b' })
    assert.equal(nested.status, 422)
  })
})

test('POST /scaffold refuses to re-initialise a non-empty project.yaml (409)', async () => {
  await withWorkspace(async ({ call }) => {
    assert.equal((await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'guard' })).status, 201)
    const again = await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'guard' })
    assert.equal(again.status, 409)
    assert.equal(again.json.code, 'project_exists')

    const overwrite = await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'guard', overwrite: true })
    assert.equal(overwrite.status, 201)
    assert.deepEqual(overwrite.json.created, [], 'an overwrite still never clobbers')
  })
})

test('the chapter cycle: create, list, reorder, move, delete — all two-phase', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'cycle', volumes: 2 })
    const project = 'works/cycle'
    const query = `?project_path=${encodeURIComponent(project)}`
    await addChapter(call, project, '序章')

    // ── create ────────────────────────────────────────────────────────────────
    const preview = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title: '高楼新令' })
    assert.equal(preview.status, 200)
    assert.equal(preview.json.confirmation_required, true)
    assert.equal(preview.json.confirm_token, 'WRITE 1 FILES')
    assert.equal(preview.json.action, 'create')
    assert.match(preview.json.chapter.path, /chapter_002_高楼新令\.md$/)
    assert.equal(existsSync(join(root, preview.json.chapter.path)), false, 'a preview writes nothing')

    const applied = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, {
      title: '高楼新令',
      confirm_token: preview.json.confirm_token,
    })
    assert.equal(applied.status, 200)
    assert.equal(applied.json.status, 'written')
    assert.equal(existsSync(join(root, applied.json.chapter.path)), true)

    const created = readFileSync(join(root, applied.json.chapter.path), 'utf8')
    assert.match(created, /id: chapter_002/)
    assert.match(created, /summary_status: empty/)

    // ── list: order follows ordinal, not the file name ────────────────────────
    const listed = await call(CHAPTERS, 'GET', `${CHAPTERS}${query}`)
    assert.equal(listed.status, 200)
    assert.deepEqual(listed.json.chapters.map((chapter) => chapter.id), ['chapter_001', 'chapter_002'])
    assert.equal(listed.json.volumes.length, 2)

    // ── reorder: ordinal changes, id and file name do not ─────────────────────
    const reorderPreview = await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, {
      action: 'reorder',
      chapter_ids: ['chapter_002', 'chapter_001'],
    })
    assert.equal(reorderPreview.status, 200)
    assert.equal(reorderPreview.json.action, 'reorder')
    const reorder = await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, {
      action: 'reorder',
      chapter_ids: ['chapter_002', 'chapter_001'],
      confirm_token: reorderPreview.json.confirm_token,
    })
    assert.equal(reorder.json.status, 'written')

    const afterReorder = await call(CHAPTERS, 'GET', `${CHAPTERS}${query}`)
    assert.deepEqual(afterReorder.json.chapters.map((chapter) => chapter.id), ['chapter_002', 'chapter_001'])
    const reorderedText = readFileSync(join(root, 'works/cycle/01_novel/chapters/chapter_001_序章.md'), 'utf8')
    assert.match(reorderedText, /id: chapter_001/)
    assert.match(reorderedText, /ordinal: 2/, 'the ordinal moved')
    assert.equal(existsSync(join(root, 'works/cycle/01_novel/chapters/chapter_001_序章.md')), true, 'the file name did not move')

    // ── move across volumes ───────────────────────────────────────────────────
    const movePreview = await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, {
      action: 'move',
      chapter_ids: ['chapter_001'],
      volume_id: 'vol_part_2',
    })
    assert.equal(movePreview.status, 200)
    const move = await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, {
      action: 'move',
      chapter_ids: ['chapter_001'],
      volume_id: 'vol_part_2',
      confirm_token: movePreview.json.confirm_token,
    })
    assert.equal(move.json.status, 'written')
    const movedText = readFileSync(join(root, 'works/cycle/01_novel/chapters/chapter_001_序章.md'), 'utf8')
    assert.match(movedText, /volume_id: vol_part_2/)

    const unknownVolume = await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, {
      action: 'move', chapter_ids: ['chapter_001'], volume_id: 'vol_nope',
    })
    assert.equal(unknownVolume.status, 422)
    assert.equal(unknownVolume.json.code, 'unknown_volume')

    // ── delete with same-batch compact ────────────────────────────────────────
    const deletePreview = await call(CHAPTERS, 'DELETE', `${CHAPTERS}${query}&chapter_id=chapter_002`)
    assert.equal(deletePreview.status, 200)
    assert.equal(deletePreview.json.action, 'delete')
    assert.equal(deletePreview.json.deleted.id, 'chapter_002')
    const removed = await call(
      CHAPTERS, 'DELETE',
      `${CHAPTERS}${query}&chapter_id=chapter_002&confirm_token=${encodeURIComponent(deletePreview.json.confirm_token)}`,
    )
    assert.equal(removed.json.status, 'written')
    assert.equal(existsSync(join(root, 'works/cycle/01_novel/chapters/chapter_002_高楼新令.md')), false)

    // The surviving chapter is compacted to ordinal 1 in the same batch.
    const survivor = readFileSync(join(root, 'works/cycle/01_novel/chapters/chapter_001_序章.md'), 'utf8')
    assert.match(survivor, /ordinal: 1/)
  })
})

test('a deleted chapter id is never reissued', async () => {
  await withWorkspace(async ({ call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'reuse' })
    const query = `?project_path=${encodeURIComponent('works/reuse')}`
    await addChapter(call, 'works/reuse', '序章')

    const first = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title: '第二章' })
    await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title: '第二章', confirm_token: first.json.confirm_token })
    assert.match(first.json.chapter.path, /chapter_002_/)

    const preview = await call(CHAPTERS, 'DELETE', `${CHAPTERS}${query}&chapter_id=chapter_002`)
    await call(
      CHAPTERS, 'DELETE',
      `${CHAPTERS}${query}&chapter_id=chapter_002&confirm_token=${encodeURIComponent(preview.json.confirm_token)}`,
    )

    // The next chapter must not reuse chapter_002.
    const next = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title: '第三章' })
    assert.match(next.json.chapter.path, /chapter_003_/)
    assert.match(next.json.chapter.path, /chapter_003_/, 'the watermark survives the delete')
  })
})

test('a delete of a chapter referenced by a scene requires explicit confirmation', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'refs' })
    const query = `?project_path=${encodeURIComponent('works/refs')}`
    await addChapter(call, 'works/refs', '序章')

    // Author a scene that references chapter_001.
    const scenesDir = join(root, 'works/refs/02_screenplay/episodes/ep_001/scenes')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(scenesDir, { recursive: true })
    writeFileSync(join(scenesDir, 'scene_ep01_001.md'), `---
schema: novel.screenplay-scene.v2
id: scene_ep01_001
episode_id: episode_001
ordinal: 1
title: 工牌落桌
adapted_from:
  - chapter_id: chapter_001
    role: primary
    coverage: partial
---

场次正文。
`, 'utf8')

    const blocked = await call(CHAPTERS, 'DELETE', `${CHAPTERS}${query}&chapter_id=chapter_001`)
    assert.equal(blocked.status, 200)
    assert.equal(blocked.json.status, 'needs_confirmation')
    assert.equal(blocked.json.reference_count, 1)
    assert.equal(blocked.json.references[0].scene_id, 'scene_ep01_001')
    assert.equal(existsSync(join(root, 'works/refs/01_novel/chapters/chapter_001_序章.md')), true, 'nothing is deleted yet')

    const preview = await call(CHAPTERS, 'DELETE', `${CHAPTERS}${query}&chapter_id=chapter_001&confirm_references=true`)
    assert.equal(preview.json.confirm_token, 'WRITE 1 FILES')
    await call(
      CHAPTERS, 'DELETE',
      `${CHAPTERS}${query}&chapter_id=chapter_001&confirm_references=true&confirm_token=${encodeURIComponent(preview.json.confirm_token)}`,
    )
    assert.equal(existsSync(join(root, 'works/refs/01_novel/chapters/chapter_001_序章.md')), false)

    // the scene keeps its original reference; it is never rewritten.
    const scene = readFileSync(join(scenesDir, 'scene_ep01_001.md'), 'utf8')
    assert.match(scene, /chapter_id: chapter_001/)
  })
})

test('compact repairs an ordinal gap left by an external delete', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'gap' })
    const query = `?project_path=${encodeURIComponent('works/gap')}`
    await addChapter(call, 'works/gap', '序章')
    for (const title of ['第二章', '第三章']) {
      const preview = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title })
      await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title, confirm_token: preview.json.confirm_token })
    }

    // Simulate a Finder deletion: remove chapter_002 by hand, leaving a gap.
    rmSync(join(root, 'works/gap/01_novel/chapters/chapter_002_第二章.md'))

    const before = await call(CHAPTERS, 'GET', `${CHAPTERS}${query}`)
    assert.deepEqual(before.json.chapters.map((chapter) => chapter.ordinal), [1, 3], 'the gap is visible')

    const preview = await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, { action: 'compact' })
    assert.equal(preview.status, 200)
    assert.equal(preview.json.action, 'compact')
    const applied = await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, {
      action: 'compact',
      confirm_token: preview.json.confirm_token,
    })
    assert.equal(applied.json.status, 'written')

    const after = await call(CHAPTERS, 'GET', `${CHAPTERS}${query}`)
    assert.deepEqual(after.json.chapters.map((chapter) => chapter.ordinal), [1, 2], 'the sequence is contiguous again')
    assert.deepEqual(after.json.chapters.map((chapter) => chapter.id), ['chapter_001', 'chapter_003'], 'ids are untouched')
  })
})

test('reorder rejects an incomplete id list instead of guessing', async () => {
  await withWorkspace(async ({ call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'bad' })
    const query = `?project_path=${encodeURIComponent('works/bad')}`
    await addChapter(call, 'works/bad', '序章')
    const preview = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title: '第二章' })
    await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title: '第二章', confirm_token: preview.json.confirm_token })

    const partial = await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, {
      action: 'reorder', chapter_ids: ['chapter_001'],
    })
    assert.equal(partial.status, 422)
    assert.equal(partial.json.code, 'invalid_reorder')

    const unknownAction = await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, { action: 'explode' })
    assert.equal(unknownAction.status, 422)
    assert.equal(unknownAction.json.code, 'invalid_action')

    const missingProject = await call(CHAPTERS, 'GET', CHAPTERS)
    assert.equal(missingProject.status, 400)
  })
})

test('the reorder write preserves the prose body byte for byte', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'prose' })
    const query = `?project_path=${encodeURIComponent('works/prose')}`
    await addChapter(call, 'works/prose', '序章')
    const second = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title: '第二章' })
    await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title: '第二章', confirm_token: second.json.confirm_token })

    const chapterPath = join(root, 'works/prose/01_novel/chapters/chapter_001_序章.md')
    const body = '\n## 手工正文\n\n示例甲  走进 **office**。\n\n\n尾注。\n'
    const original = readFileSync(chapterPath, 'utf8')
    const cut = original.indexOf('---\n', 4) + 4
    writeFileSync(chapterPath, original.slice(0, cut) + body, 'utf8')

    const preview = await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, {
      action: 'reorder', chapter_ids: ['chapter_002', 'chapter_001'],
    })
    await call(CHAPTERS, 'PATCH', `${CHAPTERS}${query}`, {
      action: 'reorder', chapter_ids: ['chapter_002', 'chapter_001'], confirm_token: preview.json.confirm_token,
    })

    const rewritten = readFileSync(chapterPath, 'utf8')
    assert.equal(rewritten.slice(rewritten.indexOf('---\n', 4) + 4), body, 'the作者 prose is untouched')
    assert.match(rewritten, /ordinal: 2/)
  })
})

// ── acceptance over the real transport ─────────────────────────

const CATALOG = '/api/novel/catalog'

test('sorting truth: the catalogue orders by ordinal even when file names disagree', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'order' })
    const query = `?project_path=${encodeURIComponent('works/order')}`
    await addChapter(call, 'works/order', '序章')

    // Create two more chapters, then deliberately give every file a name whose
    // sort order contradicts its ordinal. If anything in the catalogue still
    // sorted by file name, the assertion below cannot pass.
    for (const title of ['第二章', '第三章']) {
      const preview = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title })
      await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title, confirm_token: preview.json.confirm_token })
    }
    const dir = join(root, 'works/order/01_novel/chapters')
    const renames = [
      ['chapter_001_序章.md', 'zzz_第3.md'],
      ['chapter_002_第二章.md', 'aaa_第1.md'],
      ['chapter_003_第三章.md', 'mmm_第2.md'],
    ]
    for (const [from, to] of renames) {
      const text = readFileSync(join(dir, from), 'utf8')
      writeFileSync(join(dir, to), text, 'utf8')
      rmSync(join(dir, from))
    }

    const catalog = await call(CATALOG, 'GET', CATALOG)
    assert.equal(catalog.status, 200)
    const project = catalog.json.projects.find((entry) => entry.path === 'works/order')
    assert.ok(project)

    // Reading order comes from Frontmatter `ordinal`, not from the names above.
    assert.deepEqual(project.chapters.map((chapter) => chapter.ordinal), [1, 2, 3])
    assert.deepEqual(project.chapters.map((chapter) => chapter.id), ['chapter_001', 'chapter_002', 'chapter_003'])
    // The file-name order really is different, so the assertion above is testing
    // the ordering rule rather than coinciding with it.
    const names = project.chapters.map((chapter) => chapter.path.slice(chapter.path.lastIndexOf('/') + 1))
    const sortedByName = [...names].sort()
    assert.notDeepEqual(names, sortedByName, 'the fixture must actually contradict file-name order')
  })
})

test('the catalogue takes the book title from canon/book.yaml, not project.yaml', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'titled', title: '权威书名' })
    const catalog = await call(CATALOG, 'GET', CATALOG)
    const project = catalog.json.projects.find((entry) => entry.path === 'works/titled')
    assert.equal(project.title, '权威书名')
    assert.equal(project.config.title, undefined, 'project.yaml must not carry a title at all')

    // Emptying book.yaml falls back to the directory name rather than surfacing
    // an empty card.
    writeFileSync(
      join(root, 'works/titled/canon/book.yaml'),
      'schema: novel.book.v2\ntitle: ""\nsubtitle: ""\npremise: ""\ngenre: ""\naudience: ""\n',
      'utf8',
    )
    const fallback = await call(CATALOG, 'GET', CATALOG)
    const again = fallback.json.projects.find((entry) => entry.path === 'works/titled')
    assert.equal(again.title, 'titled')
  })
})

test('a failed create does not write an allocation record', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'audit' })
    const query = `?project_path=${encodeURIComponent('works/audit')}`
    const logPath = join(root, 'works/audit/.novel-workbench/history/chapter-allocations.jsonl')
    assert.equal(existsSync(logPath), false, 'the scaffold itself consumes no chapter id')

    // Occupy the target path with a *file*, so `createIfAbsent` reports
    // `already_exists` and the batch returns a failure. A directory would make the
    // create throw instead, which leaves the route before it can record anything —
    // exercising a different path than the one under test.
    const preview = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title: '会失败的章节' })
    assert.equal(preview.status, 200)
    const blockedPath = join(root, preview.json.chapter.path)
    writeFileSync(blockedPath, 'occupied\n', 'utf8')

    const applied = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, {
      title: '会失败的章节',
      confirm_token: preview.json.confirm_token,
    })
    assert.notEqual(applied.json.status, 'written', 'the create must fail')
    // The occupying file is left alone: the batch refused rather than overwrote.
    assert.equal(readFileSync(blockedPath, 'utf8'), 'occupied\n')
    rmSync(blockedPath, { force: true })

    assert.equal(
      existsSync(logPath),
      false,
      'a failed create must not append an allocation record, which would both falsify the log and burn an id',
    )
  })
})

test('a successful delete records the deletion', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'audit-ok' })
    const query = `?project_path=${encodeURIComponent('works/audit-ok')}`
    await addChapter(call, 'works/audit-ok', '序章')
    const preview = await call(CHAPTERS, 'DELETE', `${CHAPTERS}${query}&chapter_id=chapter_001`)
    assert.equal(preview.json.confirmation_required ?? preview.json.confirmation_required, true)
    const applied = await call(
      CHAPTERS, 'DELETE',
      `${CHAPTERS}${query}&chapter_id=chapter_001&confirm_token=${encodeURIComponent(preview.json.confirm_token)}`,
    )
    assert.equal(applied.json.status, 'written')

    // The deletion must be recorded, and the record is what protects the id.
    const records = readFileSync(join(root, 'works/audit-ok/.novel-workbench/history/chapter-allocations.jsonl'), 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(records.some((entry) => entry.id === 'chapter_001' && entry.event === 'deleted'), true)
    // And a subsequent create must not re-issue it.
    const next = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title: '下一章' })
    assert.match(next.json.chapter.path, /chapter_002_/, 'the deleted id is never reused')
  })
})

test('after a chapter is created, the ledger projection equals a full rebuild', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'ledger' })
    const query = `?project_path=${encodeURIComponent('works/ledger')}`

    const projectPath = 'works/ledger'
    const absolute = join(root, projectPath)
    const { createWorkIndexer, loadWork, ledgerFromLoaded } = await import(
      '../../../plugins/novel-workbench/runtime/core/src/story-index-v2.mjs'
    )
    const { projectionsEqual } = await import('../../../plugins/novel-workbench/runtime/core/src/story-ledger.mjs')

    // Warm the incremental path, then add a chapter through the real route.
    const indexer = createWorkIndexer({ persistLedger: false })
    const before = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal(before.index.ledger.statistics.chapter_count, 0)

    const preview = await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title: '第一章' })
    await call(CHAPTERS, 'POST', `${CHAPTERS}${query}`, { title: '第一章', confirm_token: preview.json.confirm_token })

    const incremental = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal(incremental.reused, false, 'the write invalidated the cache')
    assert.equal(incremental.index.ledger.statistics.chapter_count, 1)

    // A cold full rebuild of the same tree must agree with the incremental
    // result. `ledgerFromLoaded` is the production rebuild path, so this compares
    // the same construction the indexer uses rather than a hand-rolled ledger.
    const fresh = await loadWork({ absoluteProject: absolute, projectPath })
    const rebuilt = ledgerFromLoaded({ loaded: fresh }).ledger
    assert.equal(
      rebuilt.source_fingerprint,
      incremental.index.ledger.source_fingerprint,
      'the same tree must fingerprint identically whether or not the cache was warm',
    )
    assert.equal(
      projectionsEqual(incremental.index.ledger, rebuilt),
      true,
      'an incremental projection must match a full rebuild',
    )
  })
})

test('a schema or builder version mismatch forces a safe rebuild', async () => {
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'stale' })
    const projectPath = 'works/stale'
    const absolute = join(root, projectPath)
    const { createWorkIndexer } = await import('../../../plugins/novel-workbench/runtime/core/src/story-index-v2.mjs')
    const { ledgerFreshness, LEDGER_SCHEMA_VERSION, LEDGER_BUILDER_VERSION } = await import(
      '../../../plugins/novel-workbench/runtime/core/src/story-ledger.mjs'
    )

    const indexer = createWorkIndexer({ persistLedger: true })
    const first = await indexer.get({ absoluteProject: absolute, projectPath })
    const persisted = indexer.readPersisted(absolute)
    assert.equal(persisted.schema_version, LEDGER_SCHEMA_VERSION)

    // The persisted envelope is otherwise fine, so only the version decides.
    assert.equal(
      ledgerFreshness({ ...persisted, schema_version: LEDGER_SCHEMA_VERSION - 1 }, { fingerprint: first.fingerprint }).reuse,
      false,
    )
    assert.equal(
      ledgerFreshness({ ...persisted, schema_version: LEDGER_SCHEMA_VERSION - 1 }, { fingerprint: first.fingerprint }).reason,
      'schema_version',
    )
    assert.equal(
      ledgerFreshness({ ...persisted, builder_version: `${LEDGER_BUILDER_VERSION}-old` }, { fingerprint: first.fingerprint }).reuse,
      false,
    )

    // Writing a stale envelope to disk must not stop the next request: the
    // damaged/stale cache rebuilds and is repaired in place.
    writeFileSync(join(absolute, '.novel-workbench/cache/story-ledger.v2.json'), JSON.stringify({ schema_version: 1 }), 'utf8')
    const recovered = await createWorkIndexer({ persistLedger: true }).get({ absoluteProject: absolute, projectPath })
    assert.equal(recovered.index.ledger.statistics.chapter_count, 0)
  })
})

test('a marker edited in event prose is reconciled, and the index cache notices it', async () => {
  // Prose is stored one file per outline event. Two separate failures hid that from
  // the continuity lint: it walked `chapters` only (so an event-written work checked
  // nothing), and the index cache's signature covered `canon` and
  // `01_novel/chapters` but not `01_novel/events` (so an event edit never
  // invalidated the cached index). Either one alone is enough to report a clean
  // result over broken prose.
  await withWorkspace(async ({ root, call }) => {
    await call(SCAFFOLD, 'POST', SCAFFOLD, { slug: 'events-lint' })
    const projectPath = 'works/events-lint'
    const query = `?project_path=${encodeURIComponent(projectPath)}`
    const absolute = join(root, projectPath)

    // Write an event prose file by hand: this test is about what the readers do with
    // it, not about how it gets written.
    const unitId = 'unit_v01_u01'
    const eventDir = join(absolute, '01_novel/events', unitId)
    mkdirSync(eventDir, { recursive: true })
    const eventPath = join(eventDir, '001.md')
    const writeEvent = (markerId) => writeFileSync(eventPath, [
      '---',
      'schema: novel.outline-event.v2',
      `unit_id: ${unitId}`,
      'ordinal: 1',
      'outline_text: "他签了字"',
      'word_count: 4',
      'story_events:',
      '  state_changes:',
      '    - id: state_signed',
      '      text: 合同签了',
      '---',
      `他签了字。〖state:${markerId}〗`,
      '',
    ].join('\n'), 'utf8')

    writeEvent('state_signed')
    const clean = await call(STORY_LINT, 'GET', `${STORY_LINT}${query}`)
    assert.equal(clean.status, 200)
    const cleanProse = (clean.json.findings || []).filter((f) => String(f.code).startsWith('prose_anchor'))
    assert.deepEqual(cleanProse, [], 'a matched pair in an event reports nothing')

    // Break the marker: it now names nothing the document declares, and the
    // declaration has lost its locator. Both are reported, and both name the file.
    writeEvent('state_typo')
    const broken = await call(STORY_LINT, 'GET', `${STORY_LINT}${query}`)
    assert.equal(broken.status, 200)
    const brokenProse = (broken.json.findings || []).filter((f) => String(f.code).startsWith('prose_anchor'))
    const codes = brokenProse.map((f) => f.code).sort()
    assert.deepEqual(codes, ['prose_anchor_unlocated', 'prose_anchor_unrecorded'])
    for (const finding of brokenProse) {
      assert.match(finding.message, /01_novel\/events\/unit_v01_u01\/001\.md/)
      assert.deepEqual(finding.chapters, [], 'an event offers no chapter button')
    }
  })
})
