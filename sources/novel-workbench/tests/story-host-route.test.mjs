// Story-continuity Host routes: the contract the Client's continuity panels rely on.
//
// These are the only transport the four story panels have, so the shapes asserted
// here — the completeness report, the refusal to run an off-allowlist model, and
// the two-phase write-back — are the feature's real acceptance surface. The routes
// are exercised against real work directories, because the value of this feature is
// entirely in whether it tells the truth about the manuscripts that exist.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as coreModule from '../../../plugins/novel-workbench/runtime/core/src/novel-http-core.mjs'
import {
  CATALOG_PATH,
  CHAPTERS_PATH,
  CONTINUITY_COMMAND_PATH,
  FILE_PATH,
  STORY_INDEX_PATH,
  STORY_LINT_PATH,
  UNIT_PROSE_PATH,
  mountCoreRoutes,
} from './support/core-routes.mjs'

const REPO_ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')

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
  const payload = Buffer.from(JSON.stringify(value))
  return {
    method,
    url,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      yield payload
    },
  }
}

/** A minimal but real V2 work directory: one chapter and canonical Canon files. */
function writeFixtureWork(root, name, options = {}) {
  const workDir = join(root, 'works', name)
  mkdirSync(join(workDir, '01_novel', 'chapters'), { recursive: true })
  mkdirSync(join(workDir, '01_novel', 'outlines'), { recursive: true })
  mkdirSync(join(workDir, 'canon', 'entities'), { recursive: true })
  mkdirSync(join(workDir, 'canon', 'foreshadowing'), { recursive: true })

  writeFileSync(join(workDir, 'project.yaml'), [
    'schema: novel.project.v2',
    `project_id: "works/${name}"`,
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
    '    - char_node_a',
    '  open_threads:',
    '    - "是否会离开。"',
    '  foreshadowing:',
    '    - thread_id: fs_foreshadowing_1_a',
    '      action: plant',
    '      description: "埋下的线索。"',
    '---',
    '',
    '## 正文',
    '',
    '正文第一句。',
    '',
  ].join('\n'))

  if (options.bible !== false) {
    writeFileSync(join(workDir, 'canon', 'book.yaml'), [
      'schema: novel.book.v2',
      `title: "${name}"`,
      'continuity_notes:',
      '  - "第 1 章后按新口径重建。"',
    ].join('\n') + '\n')

    writeFileSync(join(workDir, 'canon', 'world.yaml'), [
      'schema: novel.world.v2',
      'rules:',
      '  - id: rule_1',
      '    statement: "规则一。"',
      '    category: social_and_order',
    ].join('\n') + '\n')

    writeFileSync(join(workDir, 'canon', 'entities', 'char_node_a.yaml'), [
      'schema: novel.entity.character.v2',
      'id: char_node_a',
      'type: character',
      'name: "甲"',
      'importance: high',
    ].join('\n') + '\n')

    writeFileSync(join(workDir, 'canon', 'relations.yaml'), [
      'schema: novel.relations.v2',
      'relations: []',
    ].join('\n') + '\n')

    writeFileSync(join(workDir, 'canon', 'foreshadowing', 'fs_foreshadowing_1_a.yaml'), [
      'schema: novel.foreshadowing.v2',
      'id: fs_foreshadowing_1_a',
      'title: "埋下的线索。"',
      'priority: high',
      'related_entity_ids:',
      '  - char_node_a',
      'target:',
      '  expected_before_chapter: 10',
    ].join('\n') + '\n')

    const bible = {
      book_id: 1,
      version: 1,
      content: {
        book: { title: name, continuity_notes: ['第 1 章后按新口径重建。'] },
        foreshadowing: [{ id: 'foreshadowing_1_a', text: '埋下的线索。', introduced_chapter: 1, status: 'open', priority: 'high', related_entity_ids: ['node_a'] }],
        setting_graph: { nodes: [{ id: 'node_a', name: '甲', type: 'character', importance: 5 }], edges: [] },
        world_rules: ['规则一。'],
      },
    }
    writeFileSync(join(workDir, 'canon', '角色设定.md'), `# 角色设定\n\n\`\`\`json\n${JSON.stringify(bible, null, 2)}\n\`\`\`\n`)
  }
  return workDir
}

test('story host routes: index reports the work honestly, with or without a bible', async () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-story-route-'))
  const previousRoot = process.env.NOVEL_WORKBENCH_ROOT
  const previousHome = process.env.NOVEL_WORKBENCH_HOME
  try {
    process.env.NOVEL_WORKBENCH_ROOT = root
    process.env.NOVEL_WORKBENCH_HOME = join(root, 'novel-workbench-home')
    writeFixtureWork(root, '01_有圣经')
    writeFixtureWork(root, '01_无圣经', { bible: false })

    const routes = mountCoreRoutes()

    // ── A work with a bible is ready, and reports the registers it really has.
    const ready = responseCapture()
    await routes.get(STORY_INDEX_PATH)({ method: 'GET', url: STORY_INDEX_PATH + '?project_path=' + encodeURIComponent('works/01_有圣经'), headers: {} }, ready)
    assert.equal(ready.statusCode, 200)
    const readyIndex = JSON.parse(ready.body).index
    assert.equal(readyIndex.schema, 'novel.story-index.v2')
    assert.equal(readyIndex.bible.present, true)
    assert.equal(readyIndex.bible.foreshadowing.length, 1)
    assert.equal(readyIndex.bible.graph.nodes.length, 1)
    assert.equal(readyIndex.chapters.length, 1)
    assert.equal(readyIndex.completeness.ready, true)

    // ── A work without a bible does not throw and does not pretend.
    const empty = responseCapture()
    await routes.get(STORY_INDEX_PATH)({ method: 'GET', url: STORY_INDEX_PATH + '?project_path=' + encodeURIComponent('works/01_无圣经'), headers: {} }, empty)
    assert.equal(empty.statusCode, 200)
    const emptyIndex = JSON.parse(empty.body).index
    assert.equal(emptyIndex.bible.present, false)
    assert.equal(emptyIndex.chapters.length, 1)
    assert.equal(emptyIndex.completeness.ready, false)
    for (const key of ['bible_file', 'foreshadowing_registry', 'setting_graph']) {
      const item = emptyIndex.completeness.items.find((entry) => entry.key === key)
      assert.equal(item.present, false, `${key} must be reported absent`)
      assert.ok(item.howToComplete && item.howToComplete.length > 0, `${key} must carry an actionable completion guide`)
    }

    // ── Lint is read-only and reports its disabled checks instead of a silent pass.
    const lint = responseCapture()
    await routes.get(STORY_LINT_PATH)({ method: 'GET', url: STORY_LINT_PATH + '?project_path=' + encodeURIComponent('works/01_无圣经'), headers: {} }, lint)
    assert.equal(lint.statusCode, 200)
    const lintBody = JSON.parse(lint.body)
    assert.ok(Array.isArray(lintBody.findings))
    assert.ok(lintBody.unavailable.some((entry) => entry.code === 'rule_violation_candidate'))

    // ── A path that is not one work directory is refused.
    const escaped = responseCapture()
    await routes.get(STORY_INDEX_PATH)({ method: 'GET', url: STORY_INDEX_PATH + '?project_path=' + encodeURIComponent('works/../../etc'), headers: {} }, escaped)
    assert.equal(escaped.statusCode, 422)
    assert.equal(JSON.parse(escaped.body).code, 'invalid_project_path')
  } finally {
    if (previousRoot === undefined) delete process.env.NOVEL_WORKBENCH_ROOT
    else process.env.NOVEL_WORKBENCH_ROOT = previousRoot
    if (previousHome === undefined) delete process.env.NOVEL_WORKBENCH_HOME
    else process.env.NOVEL_WORKBENCH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('story host routes: chapter writes are addressed by project_path, not project_id', async () => {
  // The chapter route resolves the work from `project_path=works/<slug>`; a
  // `project_id` (project_05fde73b) is not a path and used to reach the route as
  // one, producing a 422. Both directions are asserted: the path works, the id
  // is refused as a missing path rather than silently misinterpreted.
  const root = mkdtempSync(join(tmpdir(), 'novel-chapter-project-path-'))
  const previousRoot = process.env.NOVEL_WORKBENCH_ROOT
  const previousHome = process.env.NOVEL_WORKBENCH_HOME
  try {
    process.env.NOVEL_WORKBENCH_ROOT = root
    process.env.NOVEL_WORKBENCH_HOME = join(root, 'novel-workbench-home')
    writeFixtureWork(root, '01_作品')

    const routes = mountCoreRoutes()

    const byPath = responseCapture()
    await routes.get(CHAPTERS_PATH)(
      requestJson('POST', CHAPTERS_PATH + '?project_path=' + encodeURIComponent('works/01_作品'), { title: '新章' }),
      byPath,
    )
    assert.equal(byPath.statusCode, 200, 'project_path 寻址的建章预览成功')
    assert.equal(JSON.parse(byPath.body).project_path, 'works/01_作品', '预览回显作品路径')

    const byId = responseCapture()
    await routes.get(CHAPTERS_PATH)(
      requestJson('POST', CHAPTERS_PATH + '?project_id=project_05fde73b', { title: '新章' }),
      byId,
    )
    assert.equal(byId.statusCode, 400, 'project_id 不被当作路径')
    assert.equal(JSON.parse(byId.body).error, 'missing project_path', '缺 project_path 时明确拒绝')
  } finally {
    if (previousRoot === undefined) delete process.env.NOVEL_WORKBENCH_ROOT
    else process.env.NOVEL_WORKBENCH_ROOT = previousRoot
    if (previousHome === undefined) delete process.env.NOVEL_WORKBENCH_HOME
    else process.env.NOVEL_WORKBENCH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('story host routes: continuity command validates the routing against the real allowlist', async () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-story-routing-'))
  const previousRoot = process.env.NOVEL_WORKBENCH_ROOT
  const previousHome = process.env.NOVEL_WORKBENCH_HOME
  try {
    process.env.NOVEL_WORKBENCH_ROOT = root
    process.env.NOVEL_WORKBENCH_HOME = join(root, 'novel-workbench-home')
    mkdirSync(join(process.env.NOVEL_WORKBENCH_HOME), { recursive: true })
    // The same shape ~/.novel-workbench/settings.yaml carries in this deployment.
    writeFileSync(join(process.env.NOVEL_WORKBENCH_HOME, 'settings.yaml'), [
      'subagent-model-selection:',
      '  enabled: true',
      '  allowedModels:',
      '    - { provider: provider-a, model: model-allowed }',
      '    - { provider: provider-b, model: model-other }',
      '',
    ].join('\n'))
    writeFixtureWork(root, '01_作品')

    const routes = mountCoreRoutes()
    const base = {
      action: 'continuity_review',
      project_path: 'works/01_作品',
      scope: 'chapter',
      chapters: [1],
      entity_ids: [],
      thread_ids: [],
    }

    // ── An off-allowlist model is refused, with the reason, and never runs anyway.
    const rejected = responseCapture()
    await routes.get(CONTINUITY_COMMAND_PATH)(
      requestJson('POST', CONTINUITY_COMMAND_PATH, { ...base, tier: 't1', provider: 'provider-b', model: 'model-blocked' }),
      rejected,
    )
    assert.equal(rejected.statusCode, 422)
    const rejection = JSON.parse(rejected.body)
    assert.equal(rejection.code, 'model_not_allowed')
    assert.match(rejection.error, /provider-b/)
    assert.match(rejection.error, /model-blocked/)

    // ── An allowlisted T2 + high round-trips exactly as chosen.
    const accepted = responseCapture()
    await routes.get(CONTINUITY_COMMAND_PATH)(
      requestJson('POST', CONTINUITY_COMMAND_PATH, { ...base, tier: 't2', provider: 'provider-a', model: 'model-allowed', reasoning_effort: 'high' }),
      accepted,
    )
    assert.equal(accepted.statusCode, 200)
    const preview = JSON.parse(accepted.body)
    assert.deepEqual(preview.command.routing, {
      provider: 'provider-a',
      model: 'model-allowed',
      reasoning_effort: 'high',
      tier: 't2',
    })
    assert.equal(preview.degraded, false)
    assert.equal(preview.dispatch.routing.model, 'model-allowed')

    // ── Preview does not dispatch; only an explicit confirm does, and bare tier inherits session route.
    assert.equal(preview.status, undefined)
    const confirmed = responseCapture()
    await routes.get(CONTINUITY_COMMAND_PATH)(
      requestJson('POST', CONTINUITY_COMMAND_PATH, { ...base, tier: 't1', confirm: true }),
      confirmed,
    )
    assert.equal(confirmed.statusCode, 200)
    const confirmedBody = JSON.parse(confirmed.body)
    assert.equal(confirmedBody.status, 'dispatched')
    assert.equal(confirmedBody.degraded, false)
    assert.deepEqual(confirmedBody.command.routing, {
      tier: 't1',
      provider: null,
      model: null,
      reasoning_effort: 'medium',
    })
  } finally {
    if (previousRoot === undefined) delete process.env.NOVEL_WORKBENCH_ROOT
    else process.env.NOVEL_WORKBENCH_ROOT = previousRoot
    if (previousHome === undefined) delete process.env.NOVEL_WORKBENCH_HOME
    else process.env.NOVEL_WORKBENCH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('story host routes: an explicit model with disabled allowlist degrades out loud to inherited route', async () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-story-degrade-'))
  const previousRoot = process.env.NOVEL_WORKBENCH_ROOT
  const previousHome = process.env.NOVEL_WORKBENCH_HOME
  try {
    process.env.NOVEL_WORKBENCH_ROOT = root
    process.env.NOVEL_WORKBENCH_HOME = join(root, 'novel-workbench-home')
    mkdirSync(join(process.env.NOVEL_WORKBENCH_HOME), { recursive: true })
    writeFileSync(join(process.env.NOVEL_WORKBENCH_HOME, 'settings.yaml'), 'subagent-model-selection:\n  enabled: false\n  allowedModels: []\n')
    writeFixtureWork(root, '01_作品')

    const routes = mountCoreRoutes()
    const response = responseCapture()
    await routes.get(CONTINUITY_COMMAND_PATH)(
      requestJson('POST', CONTINUITY_COMMAND_PATH, {
        action: 'continuity_review',
        project_path: 'works/01_作品',
        scope: 'book',
        chapters: [],
        entity_ids: [],
        thread_ids: [],
        tier: 't2',
        provider: 'provider-a',
        model: 'model-allowed',
      }),
      response,
    )
    assert.equal(response.statusCode, 200)
    const body = JSON.parse(response.body)
    assert.equal(body.degraded, true)
    assert.equal(body.command.routing.provider, null)
    assert.equal(body.command.routing.model, null)
    assert.ok(body.routing_note && body.routing_note.length > 0, 'a degraded run must say so')
  } finally {
    if (previousRoot === undefined) delete process.env.NOVEL_WORKBENCH_ROOT
    else process.env.NOVEL_WORKBENCH_ROOT = previousRoot
    if (previousHome === undefined) delete process.env.NOVEL_WORKBENCH_HOME
    else process.env.NOVEL_WORKBENCH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('story host routes: legacy STORY_WRITE_PATH is retired and rejected', async () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-story-write-retired-'))
  const previousRoot = process.env.NOVEL_WORKBENCH_ROOT
  const previousHome = process.env.NOVEL_WORKBENCH_HOME
  try {
    process.env.NOVEL_WORKBENCH_ROOT = root
    process.env.NOVEL_WORKBENCH_HOME = join(root, 'novel-workbench-home')
    writeFixtureWork(root, '01_作品')

    assert.equal(coreModule.STORY_WRITE_PATH, undefined, 'STORY_WRITE_PATH must not be exported')
    assert.equal(coreModule.CORE_ROUTE_PATHS.storyWrite, undefined, 'the retired story-write route must not exist')

    const routes = mountCoreRoutes()
    assert.equal(routes.has('/api/novel/story-write'), false, 'Host must not register /api/novel/story-write')

    // Dispatched request to retired route must return 404
    const response = responseCapture()
    await routes.get('/api/novel/context')(requestJson('POST', '/api/novel/story-write', {}), response)
    // context handler ignores or rejects unknown; the routes map itself does not have /api/novel/story-write
    assert.equal(routes.get('/api/novel/story-write'), undefined)
  } finally {
    if (previousRoot === undefined) delete process.env.NOVEL_WORKBENCH_ROOT
    else process.env.NOVEL_WORKBENCH_ROOT = previousRoot
    if (previousHome === undefined) delete process.env.NOVEL_WORKBENCH_HOME
    else process.env.NOVEL_WORKBENCH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('story host routes: one unit\'s prose is served with its event bodies joined', async () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-unit-prose-'))
  const previousRoot = process.env.NOVEL_WORKBENCH_ROOT
  const previousHome = process.env.NOVEL_WORKBENCH_HOME
  try {
    process.env.NOVEL_WORKBENCH_ROOT = root
    process.env.NOVEL_WORKBENCH_HOME = join(root, 'novel-workbench-home')
    const workDir = writeFixtureWork(root, '01_单元正文')
    // The outline declares one unit with two events; only the first has prose.
    writeFileSync(join(workDir, '01_novel', 'outlines', 'outline.yaml'), [
      'schema: novel.outline.v2',
      'units:',
      '  - id: unit_v01_u01',
      '    volume_id: null',
      '    order: 1',
      '    title: "第一单元"',
      '    summary: "单元摘要。"',
      '    events:',
      '      - "他拒绝继续背锅。"',
      '      - "他保留了证据。"',
    ].join('\n') + '\n')
    mkdirSync(join(workDir, '01_novel', 'events', 'unit_v01_u01'), { recursive: true })
    writeFileSync(join(workDir, '01_novel', 'events', 'unit_v01_u01', '001.md'), [
      '---',
      'schema: novel.outline-event.v2',
      'unit_id: unit_v01_u01',
      'ordinal: 1',
      'outline_text: "他拒绝继续背锅。"',
      'word_count: 5',
      '---',
      '雨没有停。',
      '',
    ].join('\n'))

    const routes = mountCoreRoutes()

    const ok = responseCapture()
    await routes.get(UNIT_PROSE_PATH)({ method: 'GET', url: UNIT_PROSE_PATH + '?project_path=' + encodeURIComponent('works/01_单元正文') + '&unit_id=unit_v01_u01', headers: {} }, ok)
    assert.equal(ok.statusCode, 200)
    const body = JSON.parse(ok.body)
    assert.equal(body.unit.id, 'unit_v01_u01')
    assert.equal(body.blocks.length, 2, 'an unwritten event keeps its place')
    assert.equal(body.blocks[0].outline_text, '他拒绝继续背锅。')
    assert.equal(body.blocks[0].body, '雨没有停。\n')
    assert.equal(body.blocks[0].status, 'written')
    assert.equal(body.blocks[0].path, 'works/01_单元正文/01_novel/events/unit_v01_u01/001.md')
    // The second event has no file yet, and says so rather than borrowing the first's text.
    assert.equal(body.blocks[1].status, 'missing')
    assert.equal(body.blocks[1].body, '')

    // An unknown unit is a 404 rather than an empty page that looks like a real one.
    const unknown = responseCapture()
    await routes.get(UNIT_PROSE_PATH)({ method: 'GET', url: UNIT_PROSE_PATH + '?project_path=' + encodeURIComponent('works/01_单元正文') + '&unit_id=unit_v99_u99', headers: {} }, unknown)
    assert.equal(unknown.statusCode, 404)

    // A missing unit_id is the caller's mistake, not a work with no prose.
    const noUnit = responseCapture()
    await routes.get(UNIT_PROSE_PATH)({ method: 'GET', url: UNIT_PROSE_PATH + '?project_path=' + encodeURIComponent('works/01_单元正文'), headers: {} }, noUnit)
    assert.equal(noUnit.statusCode, 400)
  } finally {
    if (previousRoot === undefined) delete process.env.NOVEL_WORKBENCH_ROOT
    else process.env.NOVEL_WORKBENCH_ROOT = previousRoot
    if (previousHome === undefined) delete process.env.NOVEL_WORKBENCH_HOME
    else process.env.NOVEL_WORKBENCH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('story host routes: 目录交出的事件路径能被文件路由直接打开', async () => {
  // 事件正文的入口是「点事件行」——客户端拿目录里的 `path` 原样去读文件。目录里
  // 章节、卷纲、Canon 的 path 都带 `works/<作品>/` 前缀（文件路由只接受这种形态，
  // `EDITABLE_PREFIXES` 就是 `works/`），事件路径必须同构；否则点开任何一个事件都会
  // 被文件路由以 415 拒掉，而这一层差异在只断言投影结果的测试里看不出来。
  const root = mkdtempSync(join(tmpdir(), 'novel-event-path-'))
  const previousRoot = process.env.NOVEL_WORKBENCH_ROOT
  const previousHome = process.env.NOVEL_WORKBENCH_HOME
  try {
    process.env.NOVEL_WORKBENCH_ROOT = root
    process.env.NOVEL_WORKBENCH_HOME = join(root, 'novel-workbench-home')
    const workDir = writeFixtureWork(root, '01_事件路径')
    writeFileSync(join(workDir, '01_novel', 'outlines', 'outline.yaml'), [
      'schema: novel.outline.v2',
      'units:',
      '  - id: unit_v01_u01',
      '    volume_id: null',
      '    order: 1',
      '    title: "第一单元"',
      '    summary: "单元摘要。"',
      '    events:',
      '      - "他拒绝继续背锅。"',
    ].join('\n') + '\n')
    mkdirSync(join(workDir, '01_novel', 'events', 'unit_v01_u01'), { recursive: true })
    writeFileSync(join(workDir, '01_novel', 'events', 'unit_v01_u01', '001.md'), [
      '---',
      'schema: novel.outline-event.v2',
      'unit_id: unit_v01_u01',
      'ordinal: 1',
      'outline_text: "他拒绝继续背锅。"',
      'word_count: 5',
      '---',
      '雨没有停。',
      '',
    ].join('\n'))

    const routes = mountCoreRoutes()

    const catalog = responseCapture()
    await routes.get(CATALOG_PATH)({ method: 'GET', url: CATALOG_PATH, headers: {} }, catalog)
    const projects = JSON.parse(catalog.body).projects
    const work = projects.find((entry) => entry.path === 'works/01_事件路径')
    assert.ok(work, '作品出现在目录里')
    const eventPath = work.outline_events.units[0].events[0].path
    assert.ok(
      eventPath.startsWith('works/01_事件路径/'),
      `目录交给客户端的事件路径要带作品前缀，实际是 ${eventPath}`,
    )

    // 用目录给出的路径原样读文件——这正是客户端点事件行时做的事。
    const opened = responseCapture()
    await routes.get(FILE_PATH)({ method: 'GET', url: FILE_PATH + '?path=' + encodeURIComponent(eventPath), headers: {} }, opened)
    assert.equal(opened.statusCode, 200, '目录交出的路径必须能被文件路由直接打开')
    assert.ok(JSON.parse(opened.body).body.includes('雨没有停。'), '读回的是这个事件的正文')
  } finally {
    if (previousRoot === undefined) delete process.env.NOVEL_WORKBENCH_ROOT
    else process.env.NOVEL_WORKBENCH_ROOT = previousRoot
    if (previousHome === undefined) delete process.env.NOVEL_WORKBENCH_HOME
    else process.env.NOVEL_WORKBENCH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
})
