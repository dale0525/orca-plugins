// The continuity dispatch must carry the book contract.
//
// The continuity command is the Agent's entry point for 巡检 / 续写建议. Before
// C2 the dispatch described what to review but never what the author promised
// the reader, so a reviewer could not tell whether a chapter kept its promises.
// This test drives the real Host route, because the dispatch is assembled there
// and nowhere else.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CONTINUITY_COMMAND_PATH, mountCoreRoutes } from './support/core-routes.mjs'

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

const BOOK_YAML = [
  'schema: novel.book.v2',
  'title: "契约作品"',
  'premise: "前提。"',
  'genre: "女性复仇 / 真假千金"',
  'audience: "女频读者"',
  'strategic_spine: "靠账本取证逐层反打"',
  'reader_promises:',
  '  - "关键线索必然前置"',
  '  - "复仇绝不隔章"',
  'selling_points:',
  '  - "取证爽感"',
  '  - "智商在线"',
  'writing_constraints:',
  '  taboo:',
  '    - "原谅仇人"',
  '    - "工具人化"',
].join('\n') + '\n'

/** A real-enough V2 work: project file, blueprint, one chapter, book.yaml. */
function writeFixtureWork(root, name) {
  const workDir = join(root, 'works', name)
  mkdirSync(join(workDir, '01_novel', 'chapters'), { recursive: true })
  mkdirSync(join(workDir, '01_novel', 'outlines'), { recursive: true })
  mkdirSync(join(workDir, 'canon'), { recursive: true })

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
    '---',
    '',
    '正文第一句。',
    '',
  ].join('\n'))
  writeFileSync(join(workDir, 'canon', 'book.yaml'), BOOK_YAML)
  return workDir
}

async function withRoot(run) {
  const root = mkdtempSync(join(tmpdir(), 'novel-book-contract-'))
  const previousRoot = process.env.NOVEL_WORKBENCH_ROOT
  const previousHome = process.env.NOVEL_WORKBENCH_HOME
  try {
    process.env.NOVEL_WORKBENCH_ROOT = root
    process.env.NOVEL_WORKBENCH_HOME = join(root, 'novel-workbench-home')
    return await run(root)
  } finally {
    if (previousRoot === undefined) delete process.env.NOVEL_WORKBENCH_ROOT
    else process.env.NOVEL_WORKBENCH_ROOT = previousRoot
    if (previousHome === undefined) delete process.env.NOVEL_WORKBENCH_HOME
    else process.env.NOVEL_WORKBENCH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
}

test('the continuity dispatch carries book_contract matching canon/book.yaml', async () => {
  await withRoot(async (root) => {
    writeFixtureWork(root, '01_契约')
    const routes = mountCoreRoutes()

    const request = {
      project_path: 'works/01_契约',
      scope: 'chapter',
      chapters: [1],
    }
    // The preview phase (no `confirm`) returns the same dispatch the applied
    // phase does, which is what makes the two-phase contract honest.
    const preview = responseCapture()
    await routes.get(CONTINUITY_COMMAND_PATH)(requestJson('POST', CONTINUITY_COMMAND_PATH, request), preview)
    assert.equal(preview.statusCode, 200, preview.body)
    const previewBody = JSON.parse(preview.body)
    const contract = previewBody.dispatch.book_contract

    assert.equal(contract.strategic_spine, '靠账本取证逐层反打')
    assert.deepEqual(contract.reader_promises, ['关键线索必然前置', '复仇绝不隔章'])
    assert.deepEqual(contract.selling_points, ['取证爽感', '智商在线'])
    assert.deepEqual(contract.writing_constraints.taboo, ['原谅仇人', '工具人化'])
    // C2 adds one block; the pre-existing dispatch keys must not move.
    assert.equal(previewBody.dispatch.action, 'continuity_review')
    assert.equal(previewBody.dispatch.project_path, 'works/01_契约')
    assert.deepEqual(previewBody.dispatch.chapters, [1])
    assert.equal(previewBody.dispatch.confirmation_required, true)

    const applied = responseCapture()
    await routes.get(CONTINUITY_COMMAND_PATH)(requestJson('POST', CONTINUITY_COMMAND_PATH, { ...request, confirm: true }), applied)
    assert.equal(applied.statusCode, 200, applied.body)
    const appliedBody = JSON.parse(applied.body)
    assert.equal(appliedBody.status, 'dispatched')
    assert.deepEqual(appliedBody.dispatch.book_contract, contract)
  })
})

test('a work without book.yaml still dispatches, with an empty contract', async () => {
  await withRoot(async (root) => {
    const workDir = writeFixtureWork(root, '01_空书')
    rmSync(join(workDir, 'canon', 'book.yaml'), { force: true })
    const routes = mountCoreRoutes()

    const res = responseCapture()
    await routes.get(CONTINUITY_COMMAND_PATH)(requestJson('POST', CONTINUITY_COMMAND_PATH, {
      project_path: 'works/01_空书',
      scope: 'chapter',
      chapters: [1],
    }), res)
    // The command contract is about review scope, so a work with no canon yet
    // must not be turned away because there is no contract to project.
    assert.equal(res.statusCode, 200, res.body)
    const body = JSON.parse(res.body)
    assert.equal(body.dispatch.book_contract.strategic_spine, null)
    assert.deepEqual(body.dispatch.book_contract.reader_promises, [])
    assert.deepEqual(body.dispatch.book_contract.selling_points, [])
    assert.deepEqual(body.dispatch.book_contract.writing_constraints.taboo, [])
  })
})
