/**
 * The shared novel HTTP core.
 *
 * These tests drive `createNovelCore` directly, without Cordis and without the
 * standalone server. The point is the seam: the same handlers must read a
 * workspace through the injected root resolver, report workbench writes to the
 * host adapter, and keep per-root caches from answering another root's request.
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { createNovelCore } from '../../../plugins/novel-workbench/runtime/core/src/novel-http-core.mjs'

function responseCapture() {
  const chunks = []
  return {
    statusCode: 0,
    headers: {},
    body: '',
    ended: false,
    writeHead(status, headers = {}) {
      this.statusCode = status
      this.headers = headers
    },
    write(chunk) { chunks.push(Buffer.from(chunk)) },
    end(chunk) {
      if (chunk) chunks.push(Buffer.from(chunk))
      this.body = Buffer.concat(chunks).toString('utf8')
      this.ended = true
    },
  }
}

function requestRaw(method, url, headers = {}) {
  return {
    method,
    url,
    headers,
    async *[Symbol.asyncIterator]() {},
  }
}

function requestJson(method, url, value, headers = {}) {
  const payload = Buffer.from(JSON.stringify(value ?? {}))
  return {
    method,
    url,
    headers: { 'content-type': 'application/json', ...headers },
    async *[Symbol.asyncIterator]() { yield payload },
  }
}

async function call(handler, method, url, body, headers = {}) {
  const res = responseCapture()
  const req = body === undefined ? requestRaw(method, url, headers) : requestJson(method, url, body, headers)
  await handler(req, res)
  return {
    status: res.statusCode,
    headers: res.headers,
    json: res.body.length > 0 ? JSON.parse(res.body) : null,
  }
}

/** A small but indexable V2 work. */
function writeWork(root, title, chapterBody = '正文第一句。') {
  const workDir = join(root, 'works', 'demo')
  mkdirSync(join(workDir, '01_novel', 'chapters'), { recursive: true })
  mkdirSync(join(workDir, '01_novel', 'outlines'), { recursive: true })
  mkdirSync(join(workDir, 'canon', 'entities'), { recursive: true })
  mkdirSync(join(workDir, 'canon', 'foreshadowing'), { recursive: true })

  writeFileSync(join(workDir, 'project.yaml'), [
    'schema: novel.project.v2',
    'project_id: "works/demo"',
    'current_stage: "01_novel"',
  ].join('\n') + '\n')

  writeFileSync(join(workDir, 'canon', 'book.yaml'), [
    'schema: novel.book.v2',
    `title: "${title}"`,
    'continuity_notes:',
    '  - "第一章后核对口径。"',
  ].join('\n') + '\n')

  writeFileSync(join(workDir, 'canon', 'world.yaml'), [
    'schema: novel.world.v2',
    'rules: []',
  ].join('\n') + '\n')

  writeFileSync(join(workDir, 'canon', 'entities', 'char_a.yaml'), [
    'schema: novel.entity.character.v2',
    'id: char_a',
    'type: character',
    'name: "甲"',
    'importance: high',
  ].join('\n') + '\n')

  writeFileSync(join(workDir, 'canon', 'relations.yaml'), [
    'schema: novel.relations.v2',
    'relations: []',
  ].join('\n') + '\n')

  writeFileSync(join(workDir, 'canon', 'foreshadowing', 'fs_one.yaml'), [
    'schema: novel.foreshadowing.v2',
    'id: fs_one',
    'title: "埋下的线索。"',
    'priority: high',
    'related_entity_ids:',
    '  - char_a',
    'target:',
    '  expected_before_chapter: 10',
  ].join('\n') + '\n')

  writeFileSync(join(workDir, '01_novel', 'outlines', 'blueprint.yaml'), [
    'schema: novel.blueprint.v2',
    'volumes: []',
  ].join('\n') + '\n')

  writeFileSync(join(workDir, '01_novel', 'chapters', 'chapter_001_first.md'), [
    '---',
    'schema: novel.chapter.v2',
    'id: chapter_001',
    'ordinal: 1',
    'volume_id: null',
    'title: "第一章"',
    'word_count: 5',
    'summary: "第一章摘要。"',
    'summary_status: empty',
    'story_events:',
    '  entities_active:',
    '    - char_a',
    '  open_threads:',
    '    - "是否会离开。"',
    '  foreshadowing:',
    '    - thread_id: fs_one',
    '      action: plant',
    '      description: "埋下的线索。"',
    '---',
    '',
    '## 正文',
    '',
    chapterBody,
    '',
  ].join('\n'))

  writeFileSync(join(workDir, 'notes.md'), '原始笔记。\n')
}

/** Make every file in a tree share one mtime, so two roots can have equal signatures. */
function freezeTree(directory, time) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) freezeTree(full, time)
    else utimesSync(full, time, time)
  }
}

function withTempRoot(run) {
  const root = mkdtempSync(join(tmpdir(), 'novel-core-'))
  return Promise.resolve(run(root)).finally(() => rmSync(root, { recursive: true, force: true }))
}

test('catalog and file routes read through the injected root', async () => {
  await withTempRoot(async (root) => {
    writeWork(root, '根甲')
    const mutations = []
    const core = createNovelCore({
      resolveWorkspaceRoot: () => root,
      workspaceId: 'ws-a',
      onFileMutated: (mutation) => mutations.push(mutation),
    })

    const catalog = await call(core.handlers.catalog, 'GET', '/api/novel/catalog')
    assert.equal(catalog.status, 200)
    assert.equal(catalog.json.projects.length, 1)
    assert.equal(catalog.json.projects[0].path, 'works/demo')
    assert.equal(catalog.json.projects[0].title, '根甲')

    const read = await call(core.handlers.file, 'GET', '/api/novel/file?path=' + encodeURIComponent('works/demo/notes.md'))
    assert.equal(read.status, 200)
    assert.equal(read.json.content, '原始笔记。\n')
    assert.match(read.json.version, /^[0-9a-f]{64}$/)

    const written = await call(
      core.handlers.file,
      'PUT',
      '/api/novel/file?path=' + encodeURIComponent('works/demo/notes.md'),
      { content: '工作台写入。\n', baseVersion: read.json.version },
      { 'x-dn-client-id': 'tab-a' },
    )
    assert.equal(written.status, 200)
    assert.equal(written.json.content, '工作台写入。\n')
    assert.equal(mutations.length, 1)
    assert.deepEqual(mutations[0].paths, ['works/demo/notes.md'])
    assert.equal(mutations[0].versions['works/demo/notes.md'], written.json.version)
    assert.equal(mutations[0].clientId, 'tab-a')
    assert.equal(mutations[0].root, root)
  })
})

test('the media route re-checks the dereferenced path before serving it', async () => {
  await withTempRoot(async (root) => {
    writeWork(root, '媒体边界')
    mkdirSync(join(root, 'works', 'demo', 'assets'), { recursive: true })
    writeFileSync(join(root, '.env'), 'SECRET=1\n')
    symlinkSync(join(root, '.env'), join(root, 'works', 'demo', 'assets', 'cover.png'))
    const core = createNovelCore({ resolveWorkspaceRoot: () => root })
    const response = await call(
      core.handlers.media,
      'GET',
      '/api/novel/media?path=' + encodeURIComponent('works/demo/assets/cover.png'),
    )
    assert.equal(response.status, 404, 'a symlink must not turn a non-media file into an allowed media path')
  })
})

test('story-save is delegated with the root, store and anchor resolver', async () => {
  await withTempRoot(async (root) => {
    writeWork(root, '根甲')
    const mutations = []
    let received = null
    const core = createNovelCore({
      resolveWorkspaceRoot: () => root,
      onFileMutated: (mutation) => mutations.push(mutation),
      routeDeps: {
        handleStorySave: async (input) => {
          received = input
          return { status: 200, body: { written: [{ path: 'works/demo/notes.md', version: 'deadbeef' }] } }
        },
      },
    })

    const saved = await call(core.handlers.storySave, 'POST', '/api/novel/story-save', { project_path: 'works/demo' })
    assert.equal(saved.status, 200)
    assert.equal(received.workspaceRoot, root)
    assert.equal(received.store, core.getStore(root))
    assert.equal(typeof received.resolveKnownIds, 'function')
    const knownIds = await received.resolveKnownIds()
    assert.equal(knownIds instanceof Set, true)
    assert.equal(knownIds.has('char_a'), true)
    assert.deepEqual(mutations[0].paths, ['works/demo/notes.md'])
  })
})

test('active-project selection is scoped and reported to the adapter', async () => {
  await withTempRoot(async (root) => {
    writeWork(root, '根甲')
    const changes = []
    const core = createNovelCore({
      resolveWorkspaceRoot: () => root,
      scopeIdFromRequest: (req) => new URL(req.url, 'http://novel.internal').searchParams.get('session_id') || 'ws-a',
      onActiveProjectChange: (scopeId, record) => changes.push({ scopeId, record }),
    })

    const record = { project_id: 'project_one', path: 'works/demo', title: '根甲' }
    const saved = await call(core.handlers.activeProject, 'POST', '/api/novel/active-project?session_id=scope-a', record)
    assert.equal(saved.status, 200)
    assert.deepEqual(core.getActiveProject('scope-a'), record)
    assert.deepEqual(changes.at(-1), { scopeId: 'scope-a', record })

    const read = await call(core.handlers.activeProject, 'GET', '/api/novel/active-project?session_id=scope-a')
    assert.deepEqual(read.json.active_project, record)

    const cleared = await call(core.handlers.activeProject, 'POST', '/api/novel/active-project?session_id=scope-a', { project_id: null })
    assert.equal(cleared.status, 200)
    assert.equal(core.getActiveProject('scope-a'), null)
    assert.deepEqual(changes.at(-1), { scopeId: 'scope-a', record: null })
  })
})

test('the story-index cache is keyed by root as well as project path', async () => {
  await withTempRoot(async (rootA) => {
    const rootB = mkdtempSync(join(tmpdir(), 'novel-core-b-'))
    try {
      writeWork(rootA, '甲')
      writeWork(rootB, '乙')
      // Same fixture, same byte length and same mtimes: the signatures are
      // intentionally equal. A cache keyed only by `works/demo` would then serve
      // root B's index to root A, which is the cross-worktree bug this guards.
      const frozen = new Date('2026-01-01T00:00:00.000Z')
      freezeTree(rootA, frozen)
      freezeTree(rootB, frozen)

      let currentRoot = rootA
      const core = createNovelCore({ resolveWorkspaceRoot: () => currentRoot })
      const indexOf = async () => {
        const result = await call(
          core.handlers.storyIndex,
          'GET',
          '/api/novel/story-index?project_path=' + encodeURIComponent('works/demo'),
        )
        assert.equal(result.status, 200)
        return result.json.index
      }

      assert.equal((await indexOf()).book.title, '甲')
      currentRoot = rootB
      assert.equal((await indexOf()).book.title, '乙')
      currentRoot = rootA
      assert.equal((await indexOf()).book.title, '甲')

      assert.notEqual(core.getStore(rootA), core.getStore(rootB))
      assert.notEqual(core.getWorkIndexer(rootA), core.getWorkIndexer(rootB))
      const indexer = core.getWorkIndexer(rootA)
      core.invalidateCaches(rootA)
      assert.equal(core.getWorkIndexer(rootA), indexer)
      core.invalidateCaches(rootA, 'works/demo')
      assert.equal((await indexOf()).book.title, '甲')
    } finally {
      rmSync(rootB, { recursive: true, force: true })
    }
  })
})

test('invalidateCaches really drops the work index and rebuilds it from disk', async () => {
  await withTempRoot(async (root) => {
    writeWork(root, '甲')
    const core = createNovelCore({ resolveWorkspaceRoot: () => root })
    const indexer = core.getWorkIndexer(root)

    const first = await call(core.handlers.catalog, 'GET', '/api/novel/catalog')
    assert.equal(first.status, 200)
    assert.equal(first.json.projects[0].title, '甲')
    assert.equal(indexer.stats.rebuilds, 1)

    const bookPath = join(root, 'works/demo/canon/book.yaml')
    writeFileSync(bookPath, [
      'schema: novel.book.v2',
      'title: "乙"',
      'continuity_notes:',
      '  - "第一章后核对口径。"',
    ].join('\n') + '\n')
    const future = new Date(Date.now() + 5000)
    utimesSync(bookPath, future, future)

    core.invalidateCaches(root, 'works/demo')
    const second = await call(core.handlers.catalog, 'GET', '/api/novel/catalog')
    assert.equal(second.status, 200)
    assert.equal(second.json.projects[0].title, '乙')
    assert.equal(indexer.stats.rebuilds, 2, 'the invalidated index must be rebuilt, not served from cache')
  })
})

test('createNovelCore accepts an injected model allowlist resolver', async () => {
  await withTempRoot(async (root) => {
    writeWork(root, '根甲')
    const core = createNovelCore({
      resolveWorkspaceRoot: () => root,
      resolveModelAllowlist: async () => ({
        enabled: true,
        allowedModels: [{ provider: 'local', model: 'm1' }],
      }),
    })

    const response = await call(core.handlers.continuityCommand, 'POST', '/api/novel/continuity-command', {
      action: 'continuity_review',
      project_path: 'works/demo',
      scope: 'book',
      routing: { tier: 't1', provider: 'local', model: 'm1' },
    })
    assert.equal(response.status, 200)
    assert.equal(response.json.command.routing.provider, 'local')
    assert.equal(response.json.command.routing.model, 'm1')
    assert.equal(response.json.degraded, false, 'the injected allowlist must be the one consulted')
  })
})

test('active-project carries optional stage/file fields and clears them with null', async () => {
  await withTempRoot(async (root) => {
    writeWork(root, '根甲')
    const changes = []
    const core = createNovelCore({
      resolveWorkspaceRoot: () => root,
      scopeIdFromRequest: () => 'ws-a',
      onActiveProjectChange: (scopeId, record) => changes.push({ scopeId, record }),
    })

    const record = {
      project_id: 'project_one',
      path: 'works/demo',
      title: '根甲',
      stage: 'volumes',
      file: 'works/demo/01_novel/chapters/chapter_001_first.md',
    }
    const saved = await call(core.handlers.activeProject, 'POST', '/api/novel/active-project', record)
    assert.equal(saved.status, 200)
    assert.deepEqual(core.getActiveProject('ws-a'), record)
    assert.deepEqual(changes.at(-1).record, record)

    const cleared = await call(core.handlers.activeProject, 'POST', '/api/novel/active-project', { project_id: null })
    assert.equal(cleared.status, 200)
    assert.equal(core.getActiveProject('ws-a'), null)
    assert.equal(changes.at(-1).record, null)
  })
})
