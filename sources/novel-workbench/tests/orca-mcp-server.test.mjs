/**
 * Orca MCP server integration tests.
 *
 * Every assertion drives a real child process over stdin/stdout JSON-RPC, so the
 * transport, workspace discovery and the dynamic reuse of the worktree's own
 * domain modules are all exercised at the boundary the Agent sees.
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { scaffoldWork } from '../../../plugins/novel-workbench/runtime/core/src/story-scaffold.mjs'
import { countTextWords } from '../../../plugins/novel-workbench/runtime/core/src/word-count.mjs'
import { parseDocumentFrontmatter } from '../../../plugins/novel-workbench/runtime/core/src/story-yaml.mjs'

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const MCP_ENTRY = join(REPO_ROOT, '../../plugins/novel-workbench/mcp/server.mjs')
const MCP_LAUNCHER = join(REPO_ROOT, '../../plugins/novel-workbench/runtime/server/bin/novel-workbench-mcp.mjs')
const STYLE_SAMPLES = join(REPO_ROOT, 'tests/fixtures/synthetic-samples')
const TOOL_NAMES = [
  'get_active_work',
  'get_work_overview',
  'query_story_ledger',
  'read_story_file',
  'story_save_preview',
  'story_save_apply',
  'extract_mentor_sample',
  'audit_event_prose',
]

function writeFile(path, content) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content, 'utf8')
}

function makeFixture({ active = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'novel-mcp-'))
  mkdirSync(join(root, 'packages'), { recursive: true })
  symlinkSync(join(REPO_ROOT, '../../plugins/novel-workbench/runtime/core'), join(root, 'packages/core'), 'dir')
  scaffoldWork({ workspaceRoot: root, slug: 'demo', title: 'MCP 测试作品', volumes: 1 })

  const project = join(root, 'works/demo')
  writeFile(join(project, '01_novel/outlines/blueprint.yaml'), [
    'schema: novel.blueprint.v2',
    'volumes:',
    '  - id: vol_01',
    '    order: 1',
    '    status: active',
    '    title: 第一卷',
    '',
  ].join('\n'))
  writeFile(join(project, '01_novel/outlines/outline.yaml'), [
    'schema: novel.outline.v2',
    'units:',
    '  - id: unit_v01_u01',
    '    volume_id: vol_01',
    '    order: 1',
    '    title: 交接日',
    '    summary: 他决定抽身。',
    '    events:',
    '      - 他拒绝继续背锅。',
    '    excludes: []',
    '',
  ].join('\n'))
  writeFile(join(project, 'canon/entities/char_lu.yaml'), [
    'schema: novel.entity.character.v2',
    'id: char_lu',
    'type: character',
    'name: 示例甲',
    'role: protagonist',
    '',
  ].join('\n'))
  writeFile(join(project, 'canon/entities/char_lin.yaml'), [
    'schema: novel.entity.character.v2',
    'id: char_lin',
    'type: character',
    'name: 林小满',
    'role: supporting',
    '',
  ].join('\n'))
  writeFile(join(project, 'canon/relations.yaml'), [
    'schema: novel.relations.v2',
    'relations:',
    '  - id: rel_lu_lin',
    '    from: char_lu',
    '    to: char_lin',
    '    type: alliance',
    '    direction: mutual',
    '    sentiment: positive',
    '    strength: 3',
    '    label: 同盟',
    '',
  ].join('\n'))
  writeFile(join(project, 'canon/foreshadowing/fs_arch.yaml'), [
    'schema: novel.foreshadowing.v2',
    'id: fs_arch',
    'title: 错误配置导致系统崩溃',
    'priority: high',
    'related_entity_ids:',
    '  - char_lu',
    'declared_not_planted: true',
    '',
  ].join('\n'))

  const chapterPath = join(project, '01_novel/chapters/chapter_001_序章.md')
  const chapter = [
    '---',
    'schema: novel.chapter.v2',
    'id: chapter_001',
    'ordinal: 1',
    'volume_id: vol_01',
    'title: 序章',
    'word_count: 2',
    'summary: 摘要。',
    'summary_status: empty',
    'follow_goal: ""',
    'story_events:',
    '  entities_active: [char_lu]',
    '  open_threads: []',
    '  foreshadowing: []',
    '  state_changes:',
    '    - id: state_hp_1',
    '      text: 示例甲受伤。',
    '      subject: char_lu',
    '      slot: hp',
    '      delta: -10',
    '      after: 90',
    '---',
    '',
    '正文。',
    '',
  ].join('\n')
  writeFile(chapterPath, chapter)

  if (active) {
    writeFile(join(root, '.novel-workbench/active-work.json'), JSON.stringify({
      project_id: 'works/demo',
      path: 'works/demo',
      title: 'MCP 测试作品',
      stage: '01_novel',
      file: 'works/demo/01_novel/chapters/chapter_001_序章.md',
      updated_at: new Date().toISOString(),
    }))
  }

  return {
    root,
    project,
    chapterPath,
    chapter,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

function startClient(cwd, entry = MCP_ENTRY, env = {}) {
  const child = spawn(process.execPath, [entry], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, NOVEL_WORKBENCH_ROOT: '', ...env },
  })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')

  let buffer = ''
  let stderr = ''
  let nextId = 1
  const queue = []
  const waiters = []
  const pending = new Map()

  function deliver(message) {
    const id = message?.id
    if (id !== undefined && pending.has(id)) {
      const entry = pending.get(id)
      clearTimeout(entry.timer)
      pending.delete(id)
      entry.resolve(message)
      return
    }
    const waiter = waiters.shift()
    if (waiter) waiter(message)
    else queue.push(message)
  }

  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (line !== '') deliver(JSON.parse(line))
      newline = buffer.indexOf('\n')
    }
  })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  child.on('exit', () => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new Error(`MCP server exited: ${stderr}`))
    }
    pending.clear()
  })

  function request(method, params) {
    const id = nextId
    nextId += 1
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`timed out waiting for ${method}: ${stderr}`))
      }, 10000)
      pending.set(id, { resolve: resolvePromise, reject, timer })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  function notify(method, params = {}) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }

  function nextMessage(timeoutMs = 5000) {
    if (queue.length > 0) return Promise.resolve(queue.shift())
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for a message: ${stderr}`)), timeoutMs)
      waiters.push((message) => {
        clearTimeout(timer)
        resolvePromise(message)
      })
    })
  }

  async function initialize() {
    const response = await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'orca-mcp-test', version: '0' },
    })
    notify('notifications/initialized')
    return response
  }

  async function callTool(name, args = {}) {
    return request('tools/call', { name, arguments: args })
  }

  async function stop() {
    child.stdin.end()
    child.kill('SIGTERM')
    await Promise.race([once(child, 'exit'), new Promise((resolvePromise) => setTimeout(resolvePromise, 1000))])
  }

  return {
    request,
    notify,
    nextMessage,
    initialize,
    callTool,
    stop,
    writeRaw: (line) => child.stdin.write(line),
    writeRawBuffer: (buffer) => child.stdin.write(buffer),
    queueSize: () => queue.length,
    stderr: () => stderr,
  }
}

function payloadOf(result) {
  assert.ok(Array.isArray(result.content) && result.content[0]?.type === 'text', 'tool result must carry text content')
  return JSON.parse(result.content[0].text)
}

test('initialize and tools/list expose exactly the eight deep tools', async (t) => {
  const fixture = makeFixture()
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })

  const initialized = await client.initialize()
  assert.equal(initialized.jsonrpc, '2.0')
  assert.equal(initialized.result.protocolVersion, '2024-11-05')
  assert.deepEqual(initialized.result.capabilities, { tools: {} })
  assert.deepEqual(initialized.result.serverInfo, { name: 'novel-workbench', version: '0.1.0' })

  const listed = await client.request('tools/list', {})
  assert.equal(listed.result.tools.length, 8)
  assert.deepEqual(listed.result.tools.map((tool) => tool.name), TOOL_NAMES)
  for (const tool of listed.result.tools) {
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 20)
    assert.equal(tool.inputSchema.type, 'object')
    assert.equal(tool.inputSchema.additionalProperties, false)
    assert.equal(typeof tool.inputSchema.properties, 'object')
  }

  const pong = await client.request('ping', {})
  assert.deepEqual(pong.result, {})
})

test('the workspace-relative launcher starts the same server', async (t) => {
  const fixture = makeFixture()
  const client = startClient(fixture.root, MCP_LAUNCHER)
  t.after(async () => { await client.stop(); fixture.cleanup() })

  const initialized = await client.initialize()
  assert.equal(initialized.result.serverInfo.name, 'novel-workbench')
  const listed = await client.request('tools/list', {})
  assert.equal(listed.result.tools.length, 8)
})

test('get_active_work reads active-work.json and falls back to the works scan', async (t) => {
  const fixture = makeFixture({ active: true })
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  const active = payloadOf((await client.callTool('get_active_work')).result)
  assert.equal(active.active_work.path, 'works/demo')
  assert.equal(active.active_work.stage, '01_novel')
  assert.equal(active.active_work.file, 'works/demo/01_novel/chapters/chapter_001_序章.md')
  assert.equal(active.available_works.length, 1)
  assert.equal(active.available_works[0].path, 'works/demo')
  assert.equal(active.available_works[0].title, 'MCP 测试作品')

  rmSync(join(fixture.root, '.novel-workbench/active-work.json'))
  const fallback = payloadOf((await client.callTool('get_active_work')).result)
  assert.equal(fallback.active_work, null)
  assert.equal(fallback.available_works.length, 1)
  assert.equal(fallback.available_works[0].path, 'works/demo')
})

test('get_work_overview uses the active work and an explicit project_path without shipping prose', async (t) => {
  const fixture = makeFixture({ active: true })
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  const implicit = payloadOf((await client.callTool('get_work_overview')).result)
  assert.equal(implicit.meta.path, 'works/demo')
  assert.equal(implicit.meta.title, 'MCP 测试作品')
  assert.equal(implicit.meta.chapter_count, 1)
  assert.equal(implicit.meta.volume_count, 1)
  assert.equal(implicit.meta.unit_count, 1)
  assert.equal(implicit.meta.event_count, 1)
  assert.equal(implicit.chapters[0].path, 'works/demo/01_novel/chapters/chapter_001_序章.md')
  assert.equal(implicit.chapters[0].body, undefined)
  assert.equal(implicit.units[0].events[0].path, 'works/demo/01_novel/events/unit_v01_u01/001.md')
  assert.equal(implicit.units[0].events[0].body, undefined)
  assert.equal(typeof implicit.bible_summary, 'object')
  assert.ok(Array.isArray(implicit.issues))

  const explicit = payloadOf((await client.callTool('get_work_overview', { project_path: 'works/demo' })).result)
  assert.equal(explicit.meta.path, 'works/demo')
  assert.equal(explicit.meta.chapter_count, 1)
})

test('query_story_ledger serves summary, entities, foreshadowing, diagnostics and lint', async (t) => {
  const fixture = makeFixture({ active: true })
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  const summary = payloadOf((await client.callTool('query_story_ledger', { section: 'summary' })).result)
  assert.equal(summary.project_path, 'works/demo')
  assert.equal(summary.counts.chapters, 1)
  assert.ok(summary.counts.entities >= 1)
  assert.ok(summary.counts.threads >= 1)
  assert.equal(typeof summary.statistics, 'object')

  const entities = payloadOf((await client.callTool('query_story_ledger', { section: 'entities' })).result)
  assert.ok(entities.entities.some((entity) => entity.id === 'char_lu'))
  const filteredEntity = payloadOf((await client.callTool('query_story_ledger', { section: 'entities', entity_id: 'char_lu' })).result)
  assert.deepEqual(filteredEntity.entities.map((entity) => entity.id), ['char_lu'])

  const foreshadowing = payloadOf((await client.callTool('query_story_ledger', { section: 'foreshadowing' })).result)
  assert.ok(foreshadowing.foreshadowing.some((thread) => thread.id === 'fs_arch'))
  const filteredThread = payloadOf((await client.callTool('query_story_ledger', { section: 'foreshadowing', thread_id: 'fs_arch' })).result)
  assert.deepEqual(filteredThread.foreshadowing.map((thread) => thread.id), ['fs_arch'])

  const diagnostics = payloadOf((await client.callTool('query_story_ledger', { section: 'diagnostics' })).result)
  assert.equal(typeof diagnostics.diagnostics, 'object')
  assert.ok(Array.isArray(diagnostics.issues))

  const lint = payloadOf((await client.callTool('query_story_ledger', { section: 'lint' })).result)
  assert.ok(Array.isArray(lint.findings))
  assert.ok(Array.isArray(lint.unavailable))
})

test('read_story_file returns the exact version, parsed data and body, and refuses traversal', async (t) => {
  const fixture = makeFixture()
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  const read = payloadOf((await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
  })).result)
  assert.equal(read.version, createHash('sha256').update(fixture.chapter).digest('hex'))
  assert.equal(read.data.id, 'chapter_001')
  assert.equal(read.data.title, '序章')
  assert.ok(read.body.includes('正文。'))
  assert.equal(read.content, fixture.chapter)

  for (const path of ['works/demo/../../etc/passwd', '/etc/passwd', 'works/demo/01_novel/chapters/../../../etc/passwd']) {
    const rejected = await client.callTool('read_story_file', { path })
    assert.equal(rejected.result.isError, true)
    assert.ok(['invalid_path', 'path_outside_works'].includes(payloadOf(rejected.result).error))
  }
})

test('story_save_preview rejects invalid Spec fields and dangling anchors, and tokens a valid batch', async (t) => {
  const fixture = makeFixture()
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  const read = payloadOf((await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
  })).result)

  const invalidSpec = await client.callTool('story_save_preview', {
    project_path: 'works/demo',
    files: [{
      path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
      kind: 'chapter',
      frontmatterData: { ...read.data, bogus_field: true },
      body: '正文。',
      baseVersion: read.version,
    }],
  })
  assert.equal(invalidSpec.result.isError, true)
  const invalidSpecPayload = payloadOf(invalidSpec.result)
  assert.equal(invalidSpecPayload.error, 'schema_invalid')
  assert.ok(invalidSpecPayload.rejected[0].errors.some((issue) => issue.code === 'schema_unknown_field'))

  const traversal = await client.callTool('story_save_preview', {
    project_path: 'works/demo',
    files: [{
      path: 'works/demo/../../etc/passwd',
      kind: 'chapter',
      frontmatterData: { ...read.data },
      body: '正文。',
      baseVersion: read.version,
    }],
  })
  assert.equal(traversal.result.isError, true)
  assert.equal(payloadOf(traversal.result).error, 'invalid_path')

  const badKind = await client.callTool('story_save_preview', {
    project_path: 'works/demo',
    files: [{
      path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
      kind: 'bogus',
      frontmatterData: { ...read.data },
      body: '正文。',
      baseVersion: read.version,
    }],
  })
  assert.equal(badKind.result.isError, true)
  assert.equal(payloadOf(badKind.result).error, 'invalid_kind')

  const danglingAnchor = await client.callTool('story_save_preview', {
    project_path: 'works/demo',
    files: [{
      path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
      kind: 'chapter',
      frontmatterData: { ...read.data },
      body: '正文。〖fs:missing_thread〗',
      baseVersion: read.version,
    }],
  })
  assert.equal(danglingAnchor.result.isError, true)
  assert.equal(payloadOf(danglingAnchor.result).error, 'prose_anchor_unknown_id')

  const valid = payloadOf((await client.callTool('story_save_preview', {
    project_path: 'works/demo',
    files: [{
      path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
      kind: 'chapter',
      frontmatterData: { ...read.data, word_count: 9999 },
      body: '新的正文。\n\n第二段。',
      baseVersion: read.version,
    }],
  })).result)
  assert.equal(valid.confirm_token, 'WRITE 1 FILES')
  assert.equal(valid.confirmation_required, true)
  assert.equal(valid.summary.total, 1)
  assert.equal(valid.blocking.length, 0)
  assert.ok(Array.isArray(valid.files[0].diff))
})

test('story_save_apply enforces the token, refuses stale CAS, backs up and recomputes word_count', async (t) => {
  const fixture = makeFixture()
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  const read = payloadOf((await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
  })).result)
  const body = '新的正文。\n\n第二段。'
  const files = [{
    path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
    kind: 'chapter',
    frontmatterData: { ...read.data, word_count: 9999 },
    body,
    baseVersion: read.version,
  }]

  const wrongToken = await client.callTool('story_save_apply', {
    project_path: 'works/demo',
    files,
    confirm_token: 'WRITE 2 FILES',
  })
  assert.equal(wrongToken.result.isError, true)
  assert.equal(payloadOf(wrongToken.result).error, 'confirmation_required')

  const preview = payloadOf((await client.callTool('story_save_preview', {
    project_path: 'works/demo',
    files,
  })).result)
  const applied = payloadOf((await client.callTool('story_save_apply', {
    project_path: 'works/demo',
    files,
    confirm_token: preview.confirm_token,
  })).result)
  assert.equal(applied.status, 'written')
  assert.equal(applied.written.length, 1)
  assert.equal(applied.unwritten.length, 0)
  assert.equal(applied.backups.length, 1)
  assert.ok(existsSync(join(fixture.project, '.novel-workbench-backups')))
  assert.equal(readFileSync(join(fixture.root, applied.backups[0].relativePath), 'utf8'), fixture.chapter)

  const written = parseDocumentFrontmatter(readFileSync(fixture.chapterPath, 'utf8'))
  assert.equal(written.ok, true)
  assert.equal(written.frontmatter.word_count, countTextWords(body))
  assert.notEqual(written.frontmatter.word_count, 9999)
  assert.ok(written.body.includes('第二段。'))

  const current = payloadOf((await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
  })).result)
  writeFileSync(fixture.chapterPath, `${readFileSync(fixture.chapterPath, 'utf8')}外部修改。\n`, 'utf8')
  const stale = payloadOf((await client.callTool('story_save_preview', {
    project_path: 'works/demo',
    files: [{
      path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
      kind: 'chapter',
      frontmatterData: { ...current.data },
      body: '冲突正文。',
      baseVersion: current.version,
    }],
  })).result)
  assert.ok(stale.blocking.some((entry) => entry.code === 'version_mismatch'))

  const staleApply = await client.callTool('story_save_apply', {
    project_path: 'works/demo',
    files: [{
      path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
      kind: 'chapter',
      frontmatterData: { ...current.data },
      body: '冲突正文。',
      baseVersion: current.version,
    }],
    confirm_token: 'WRITE 1 FILES',
  })
  assert.equal(staleApply.result.isError, true)
  assert.equal(payloadOf(staleApply.result).error, 'version_mismatch')
})

test('a non-works cwd returns not_novel_works_workspace and creates nothing', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'novel-mcp-outside-'))
  const client = startClient(root)
  t.after(async () => { await client.stop(); rmSync(root, { recursive: true, force: true }) })
  await client.initialize()

  const before = readdirSync(root)
  const result = await client.callTool('get_active_work')
  assert.equal(result.result.isError, true)
  assert.equal(payloadOf(result.result).error, 'not_novel_works_workspace')
  assert.deepEqual(readdirSync(root), before)
  assert.equal(existsSync(join(root, 'works')), false)
  assert.equal(existsSync(join(root, '.novel-workbench')), false)
})

test('invalid JSON and unknown methods return JSON-RPC errors without killing the process', async (t) => {
  const fixture = makeFixture()
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  client.writeRaw('this is not json\n')
  const parseError = await client.nextMessage()
  assert.equal(parseError.error.code, -32700)
  assert.equal(parseError.id, null)

  const unknown = await client.request('does/not/exist', {})
  assert.equal(unknown.error.code, -32601)
  assert.match(unknown.error.message, /Method not found/)

  const pong = await client.request('ping', {})
  assert.deepEqual(pong.result, {})
  const listed = await client.request('tools/list', {})
  assert.equal(listed.result.tools.length, 8)
})

test('legal inline anchors survive preview, apply and lint', async (t) => {
  const fixture = makeFixture()
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  const read = payloadOf((await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
  })).result)
  const body = '示例甲〖char:char_lu〗出手。〖fs:fs_arch·plant〗'
  const files = [{
    path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
    kind: 'chapter',
    frontmatterData: { ...read.data },
    body,
    baseVersion: read.version,
  }]

  const preview = payloadOf((await client.callTool('story_save_preview', {
    project_path: 'works/demo',
    files,
  })).result)
  assert.equal(preview.confirm_token, 'WRITE 1 FILES')
  assert.equal(preview.blocking.length, 0)
  assert.ok(!preview.warnings.some((warning) => warning.code === 'prose_anchor_unknown_id'))

  const applied = payloadOf((await client.callTool('story_save_apply', {
    project_path: 'works/demo',
    files,
    confirm_token: preview.confirm_token,
  })).result)
  assert.equal(applied.status, 'written')

  const lint = payloadOf((await client.callTool('query_story_ledger', {
    project_path: 'works/demo',
    section: 'lint',
  })).result)
  assert.ok(!lint.findings.some((finding) => finding.code === 'prose_anchor_unknown_id'))

  const after = payloadOf((await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
  })).result)
  assert.ok(after.body.includes('〖char:char_lu〗'))
  assert.ok(after.body.includes('〖fs:fs_arch·plant〗'))
})

test('states keep their subject and relations filter by entity', async (t) => {
  const fixture = makeFixture({ active: true })
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  const states = payloadOf((await client.callTool('query_story_ledger', { section: 'states' })).result)
  assert.deepEqual(states.state_slots.map((row) => row.subject), ['char_lu'])
  assert.equal(states.state_slots[0].slots.hp.value, 90)

  const filtered = payloadOf((await client.callTool('query_story_ledger', {
    section: 'states',
    entity_id: 'char_lu',
  })).result)
  assert.deepEqual(filtered.state_slots.map((row) => row.subject), ['char_lu'])

  const empty = payloadOf((await client.callTool('query_story_ledger', {
    section: 'states',
    entity_id: 'char_lin',
  })).result)
  assert.deepEqual(empty.state_slots, [])

  const relations = payloadOf((await client.callTool('query_story_ledger', { section: 'relations' })).result)
  assert.ok(relations.relations.some((row) => row.id === 'rel_lu_lin'))
  const filteredRelations = payloadOf((await client.callTool('query_story_ledger', {
    section: 'relations',
    entity_id: 'char_lin',
  })).result)
  assert.deepEqual(filteredRelations.relations.map((row) => row.id), ['rel_lu_lin'])
  const noRelations = payloadOf((await client.callTool('query_story_ledger', {
    section: 'relations',
    entity_id: 'char_nobody',
  })).result)
  assert.deepEqual(noRelations.relations, [])
})

test('symbolic links and forbidden directories are refused', async (t) => {
  const fixture = makeFixture()
  const outside = mkdtempSync(join(tmpdir(), 'dsh-mcp-outside-file-'))
  const outsideFile = join(outside, 'outside.md')
  writeFileSync(outsideFile, 'outside\n', 'utf8')
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup(); rmSync(outside, { recursive: true, force: true }) })
  await client.initialize()

  const chapters = join(fixture.project, '01_novel/chapters')
  symlinkSync(outsideFile, join(chapters, 'outside.md'))
  const external = await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/outside.md',
  })
  assert.equal(external.result.isError, true)
  assert.equal(payloadOf(external.result).error, 'path_outside_works')

  symlinkSync(join(fixture.root, 'missing-target.md'), join(chapters, 'dangling.md'))
  const dangling = await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/dangling.md',
  })
  assert.equal(dangling.result.isError, true)
  assert.equal(payloadOf(dangling.result).error, 'path_outside_works')

  mkdirSync(join(fixture.root, 'works/secret/canon'), { recursive: true })
  writeFile(join(fixture.root, 'works/secret/canon/book.yaml'), 'schema: novel.book.v2\ntitle: 秘密\n')
  symlinkSync(
    join(fixture.root, 'works/secret/canon/book.yaml'),
    join(fixture.project, 'canon/book_link.yaml'),
  )
  const crossWork = await client.callTool('story_save_preview', {
    project_path: 'works/demo',
    files: [{
      path: 'works/demo/canon/book_link.yaml',
      kind: 'yaml',
      data: { title: 'pwned' },
    }],
  })
  assert.equal(crossWork.result.isError, true)
  assert.equal(payloadOf(crossWork.result).error, 'path_outside_works')

  const nul = await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/bad\0.md',
  })
  assert.equal(nul.result.isError, true)
  assert.equal(payloadOf(nul.result).error, 'invalid_path')

  for (const path of [
    'works/demo/.novel-workbench-backups/evil.yaml',
    'works/demo/.dsh/evil.yaml',
  ]) {
    const forbidden = await client.callTool('story_save_preview', {
      project_path: 'works/demo',
      files: [{ path, kind: 'yaml', data: { title: 'pwned' } }],
    })
    assert.equal(forbidden.result.isError, true)
    assert.equal(payloadOf(forbidden.result).error, 'invalid_path')
  }
})

test('preview never writes, and existing files require their baseVersion', async (t) => {
  const fixture = makeFixture()
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  const read = payloadOf((await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
  })).result)
  const preview = payloadOf((await client.callTool('story_save_preview', {
    project_path: 'works/demo',
    files: [{
      path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
      kind: 'chapter',
      frontmatterData: { ...read.data },
      body: '预览不应落盘。',
      baseVersion: read.version,
    }],
  })).result)
  assert.equal(preview.confirm_token, 'WRITE 1 FILES')
  assert.equal(readFileSync(fixture.chapterPath, 'utf8'), fixture.chapter)
  assert.equal(existsSync(join(fixture.project, '.novel-workbench-backups')), false)

  const missingVersion = await client.callTool('story_save_preview', {
    project_path: 'works/demo',
    files: [{
      path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
      kind: 'chapter',
      frontmatterData: { ...read.data },
      body: '绕过 CAS。',
    }],
  })
  assert.equal(missingVersion.result.isError, true)
  assert.equal(payloadOf(missingVersion.result).error, 'missing_base_version')
})

test('AI may not mark a chapter summary reviewed', async (t) => {
  const fixture = makeFixture()
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  const read = payloadOf((await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
  })).result)
  const files = [{
    path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
    kind: 'chapter',
    frontmatterData: { ...read.data, summary_status: 'reviewed' },
    body: '正文。',
    baseVersion: read.version,
  }]

  const preview = await client.callTool('story_save_preview', {
    project_path: 'works/demo',
    files,
  })
  assert.equal(preview.result.isError, true)
  assert.equal(payloadOf(preview.result).error, 'review_requires_human')

  const applied = await client.callTool('story_save_apply', {
    project_path: 'works/demo',
    files,
    confirm_token: 'WRITE 1 FILES',
  })
  assert.equal(applied.result.isError, true)
  assert.equal(payloadOf(applied.result).error, 'review_requires_human')
  assert.equal(readFileSync(fixture.chapterPath, 'utf8'), fixture.chapter)
})

test('a multi-file apply stops on the first conflict and reports written and unwritten', async (t) => {
  const fixture = makeFixture()
  const secondPath = join(fixture.project, '01_novel/chapters/chapter_002_第二章.md')
  const second = [
    '---',
    'schema: novel.chapter.v2',
    'id: chapter_002',
    'ordinal: 2',
    'volume_id: vol_01',
    'title: 第二章',
    'word_count: 2',
    'summary: 摘要。',
    'summary_status: empty',
    'follow_goal: ""',
    'story_events:',
    '  entities_active: []',
    '  open_threads: []',
    '  foreshadowing: []',
    '---',
    '',
    '第二章正文。',
    '',
  ].join('\n')
  writeFile(secondPath, second)
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  const first = payloadOf((await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
  })).result)
  const secondRead = payloadOf((await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/chapter_002_第二章.md',
  })).result)
  const files = [
    {
      path: 'works/demo/01_novel/chapters/chapter_001_序章.md',
      kind: 'chapter',
      frontmatterData: { ...first.data },
      body: '第一份写入。',
      baseVersion: first.version,
    },
    {
      path: 'works/demo/01_novel/chapters/chapter_002_第二章.md',
      kind: 'chapter',
      frontmatterData: { ...secondRead.data },
      body: '第二份写入。',
      baseVersion: 'deadbeef',
    },
  ]
  const preview = payloadOf((await client.callTool('story_save_preview', {
    project_path: 'works/demo',
    files,
  })).result)
  assert.equal(preview.confirm_token, 'WRITE 2 FILES')
  assert.ok(preview.blocking.some((entry) => entry.code === 'version_mismatch'))

  const applied = await client.callTool('story_save_apply', {
    project_path: 'works/demo',
    files,
    confirm_token: preview.confirm_token,
  })
  assert.equal(applied.result.isError, true)
  const payload = payloadOf(applied.result)
  assert.equal(payload.error, 'version_mismatch')
  assert.equal(payload.written.length, 1)
  assert.equal(payload.unwritten.length, 1)
  assert.ok(readFileSync(fixture.chapterPath, 'utf8').includes('第一份写入。'))
  assert.equal(readFileSync(secondPath, 'utf8'), second)
})

test('stdio framing handles split UTF-8, silent notifications and strict params', async (t) => {
  const fixture = makeFixture()
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  const line = `${JSON.stringify({
    jsonrpc: '2.0',
    id: 99,
    method: 'tools/call',
    params: {
      name: 'read_story_file',
      arguments: { path: 'works/demo/01_novel/chapters/chapter_001_序章.md' },
    },
  })}\n`
  const buffer = Buffer.from(line, 'utf8')
  const split = buffer.indexOf(Buffer.from('序', 'utf8')) + 1
  assert.ok(split > 0)
  client.writeRawBuffer(buffer.subarray(0, split))
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 10))
  client.writeRawBuffer(buffer.subarray(split))
  const splitResponse = await client.nextMessage()
  assert.equal(splitResponse.id, 99)
  assert.ok(splitResponse.result.content[0].text.includes('序章'))

  client.notify('ping')
  client.notify('initialize', { protocolVersion: '2024-11-05' })
  client.notify('tools/list')
  const listed = await client.request('tools/list', {})
  assert.equal(listed.result.tools.length, 8)
  assert.equal(client.queueSize(), 0)

  client.writeRaw(`${JSON.stringify({ jsonrpc: '2.0', id: 77 })}\n`)
  const noMethod = await client.nextMessage()
  assert.equal(noMethod.error.code, -32600)

  const nullParams = await client.request('tools/call', null)
  assert.equal(nullParams.error.code, -32602)
  const emptyName = await client.request('tools/call', { name: '  ', arguments: {} })
  assert.equal(emptyName.error.code, -32602)
  const badArguments = await client.request('tools/call', { name: 'get_active_work', arguments: 'bad' })
  assert.equal(badArguments.error.code, -32602)
})

test('missing files and directories are reported without leaking the host path', async (t) => {
  const fixture = makeFixture()
  mkdirSync(join(fixture.project, '01_novel/chapters/a_directory.md'))
  const client = startClient(fixture.root)
  t.after(async () => { await client.stop(); fixture.cleanup() })
  await client.initialize()

  const missing = await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/missing.md',
  })
  assert.equal(missing.result.isError, true)
  const missingPayload = payloadOf(missing.result)
  assert.equal(missingPayload.error, 'file_not_found')
  assert.ok(!missing.result.content[0].text.includes(fixture.root))

  const directory = await client.callTool('read_story_file', {
    path: 'works/demo/01_novel/chapters/a_directory.md',
  })
  assert.equal(directory.result.isError, true)
  const directoryPayload = payloadOf(directory.result)
  assert.equal(directoryPayload.error, 'not_a_file')
  assert.ok(!directory.result.content[0].text.includes(fixture.root))
})

test('a nested old-branch workspace_root never climbs to the parent checkout', async (t) => {
  const parent = mkdtempSync(join(tmpdir(), 'dsh-mcp-nested-'))
  mkdirSync(join(parent, '.git'), { recursive: true })
  mkdirSync(join(parent, 'packages', 'core'), { recursive: true })
  scaffoldWork({ workspaceRoot: parent, slug: 'main-only', title: '主检出作品', volumes: 1 })
  writeFile(join(parent, 'works/main-only/01_novel/chapters/main.txt'), '主检出正文')

  const worktree = join(parent, '.worktrees', 'old-branch')
  mkdirSync(join(worktree, 'packages', 'core'), { recursive: true })
  writeFileSync(join(worktree, '.git'), `gitdir: ${join(parent, '.git', 'worktrees', 'old-branch')}\n`)
  scaffoldWork({ workspaceRoot: worktree, slug: 'old-only', title: '旧分支作品', volumes: 1 })
  writeFile(join(worktree, 'works/old-only/01_novel/chapters/old.txt'), '旧分支正文')

  const fromWorktree = startClient(worktree)
  const fromParent = startClient(parent)
  t.after(async () => {
    await fromWorktree.stop()
    await fromParent.stop()
    rmSync(parent, { recursive: true, force: true })
  })
  await fromWorktree.initialize()
  await fromParent.initialize()

  const implicit = payloadOf((await fromWorktree.callTool('get_active_work')).result)
  assert.deepEqual(implicit.available_works.map((work) => work.path), ['works/old-only'])
  const implicitFile = payloadOf((await fromWorktree.callTool('read_story_file', {
    path: 'works/old-only/01_novel/chapters/old.txt',
  })).result)
  assert.match(implicitFile.content, /旧分支正文/)
  assert.doesNotMatch(implicitFile.content, /主检出正文/)

  const explicit = payloadOf((await fromParent.callTool('get_active_work', {
    workspace_root: worktree,
  })).result)
  assert.deepEqual(explicit.available_works.map((work) => work.path), ['works/old-only'])
})

test('extract_mentor_sample and audit_event_prose work end to end and refuse escapes', async (t) => {
  const fixture = makeFixture()
  const outside = mkdtempSync(join(tmpdir(), 'novel-mcp-audit-outside-'))
  const outsideFile = join(outside, 'outside.md')
  writeFileSync(outsideFile, 'outside prose\n')
  symlinkSync(outsideFile, join(fixture.project, '01_novel/chapters/outside.md'))
  const client = startClient(fixture.root)
  t.after(async () => {
    await client.stop()
    fixture.cleanup()
    rmSync(outside, { recursive: true, force: true })
  })
  await client.initialize()

  const extracted = payloadOf((await client.callTool('extract_mentor_sample', {
    samples_dir: STYLE_SAMPLES,
    genre: ['xianxia'],
  })).result)
  assert.equal(extracted.mode, 'axes')
  assert.ok(extracted.sources.length > 0)

  const degraded = payloadOf((await client.callTool('extract_mentor_sample', {
    samples_dir: join(fixture.root, 'no-such-samples'),
    genre: ['xianxia'],
  })).result)
  assert.ok(degraded.warnings.some((warning) => warning.includes('样本目录不存在')))

  const auditPath = 'works/demo/01_novel/chapters/chapter_001_序章.md'
  const normal = payloadOf((await client.callTool('audit_event_prose', { path: auditPath })).result)
  assert.equal(normal.summary.path, auditPath)

  const axisEscape = await client.callTool('extract_mentor_sample', {
    samples_dir: STYLE_SAMPLES,
    genre: ['../../etc'],
  })
  assert.equal(axisEscape.result.isError, true)
  assert.equal(payloadOf(axisEscape.result).error, 'invalid_path')

  for (const args of [
    { path: 'works/demo/../../etc/passwd' },
    { path: auditPath, project_path: 'works/../demo' },
    { path: 'works/demo/01_novel/chapters/outside.md' },
    { path: auditPath, mentor: ['/etc/passwd'] },
  ]) {
    const refused = await client.callTool('audit_event_prose', args)
    assert.equal(refused.result.isError, true)
    assert.ok(
      ['path_outside_works', 'invalid_path', 'invalid_project_path'].includes(payloadOf(refused.result).error),
      JSON.stringify(payloadOf(refused.result)),
    )
  }
})

test('the stdio server prefers the current works checkout over NOVEL_WORKS_ROOT', async (t) => {
  const fixture = makeFixture()
  const other = mkdtempSync(join(tmpdir(), 'novel-mcp-env-root-'))
  mkdirSync(join(other, 'packages'), { recursive: true })
  symlinkSync(join(REPO_ROOT, '../../plugins/novel-workbench/runtime/core'), join(other, 'packages/core'), 'dir')
  scaffoldWork({ workspaceRoot: other, slug: 'env-only', title: '环境兜底作品', volumes: 1 })
  const client = startClient(fixture.root, MCP_ENTRY, { NOVEL_WORKS_ROOT: other })
  t.after(async () => {
    await client.stop()
    fixture.cleanup()
    rmSync(other, { recursive: true, force: true })
  })
  await client.initialize()

  const active = payloadOf((await client.callTool('get_active_work')).result)
  assert.deepEqual(active.available_works.map((work) => work.path), ['works/demo'])
})
