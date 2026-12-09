/**
 * SSE anti-loop and refresh policy.
 *
 * Layer 1 is server-side: a workbench write is remembered by path, hash and tab,
 * then recognised when `fs.watch` reports it. Layers 2 and 3 are the client's
 * hash comparison and editor-state matrix; the pure decision function is tested
 * here so the dirty/IME rules cannot silently drift.
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { createNovelCore } from '../../../plugins/novel-workbench/runtime/core/src/novel-http-core.mjs'
import { scaffoldWork } from '../../../plugins/novel-workbench/runtime/core/src/story-scaffold.mjs'
import { SCHEMA_IDS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import {
  classifyPathKind,
  createSseHub,
  projectPathOf,
  RECENT_WRITE_TTL_MS,
  SSE_HEARTBEAT_MS,
} from '../../../plugins/novel-workbench/runtime/server/src/sse-hub.mjs'
import { createWorkbenchServer } from '../../../plugins/novel-workbench/runtime/server/src/server.mjs'
import {
  attachProseRegion,
  createHostApi,
  createMiniReact,
  installShellEnvironment,
  loadClientSource,
} from './workbench-v2-harness.mjs'

function fakeResponse() {
  const chunks = []
  return {
    chunks,
    status: 0,
    headers: {},
    ended: false,
    writeHead(status, headers = {}) {
      this.status = status
      this.headers = headers
    },
    write(chunk) { chunks.push(String(chunk)) },
    end(chunk) {
      if (chunk) chunks.push(String(chunk))
      this.ended = true
    },
  }
}

function eventsOf(res, name) {
  const text = res.chunks.join('')
  const pattern = new RegExp(`event: ${name}\\ndata: (.*)\\n\\n`, 'g')
  return [...text.matchAll(pattern)].map((match) => JSON.parse(match[1]))
}

function addClient(hub, clientId) {
  const res = fakeResponse()
  const handle = hub.add({ req: { on() {} }, res, clientId })
  return { res, handle }
}

test('a workbench write is labelled and suppressed only for the writing tab', () => {
  const hub = createSseHub()
  try {
    const a = addClient(hub, 'tab-a')
    const b = addClient(hub, 'tab-b')
    const path = 'works/demo/01_novel/chapters/chapter_001_first.md'

    hub.noteWrite({ paths: [path], versions: { [path]: 'hash-one' }, clientId: 'tab-a' })
    const payload = hub.publishFileChange({ path, digest: 'hash-one', deleted: false })

    assert.equal(payload.origin, 'workbench')
    assert.equal(payload.client_id, 'tab-a')
    assert.equal(payload.sha256, 'hash-one')
    assert.equal(payload.project_path, 'works/demo')
    assert.equal(payload.kind, 'chapter')
    assert.equal(eventsOf(a.res, 'file_changed').length, 0)
    assert.equal(eventsOf(b.res, 'file_changed').length, 1)
    assert.equal(eventsOf(b.res, 'file_changed')[0].origin, 'workbench')
  } finally {
    hub.close()
  }
})

test('a real core write reaches the hub and suppresses the writing tab', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-sse-write-'))
  mkdirSync(join(root, 'works', 'demo'), { recursive: true })
  writeFileSync(join(root, 'works', 'demo', 'notes.md'), '原始。\n')
  const hub = createSseHub()
  const core = createNovelCore({
    resolveWorkspaceRoot: () => root,
    onFileMutated: (mutation) => hub.noteWrite(mutation),
  })
  const a = addClient(hub, 'tab-a')
  const b = addClient(hub, 'tab-b')
  const response = () => {
    const chunks = []
    return {
      status: 0,
      body: '',
      writeHead(status) { this.status = status },
      write(chunk) { chunks.push(Buffer.from(chunk)) },
      end(chunk) {
        if (chunk) chunks.push(Buffer.from(chunk))
        this.body = Buffer.concat(chunks).toString('utf8')
      },
    }
  }
  const call = async (method, value, headers = {}) => {
    const res = response()
    const payload = value === undefined ? null : Buffer.from(JSON.stringify(value))
    await core.handlers.file({
      method,
      url: '/api/novel/file?path=' + encodeURIComponent('works/demo/notes.md'),
      headers,
      async *[Symbol.asyncIterator]() { if (payload) yield payload },
    }, res)
    return { status: res.status, json: res.body ? JSON.parse(res.body) : null }
  }
  try {
    const before = await call('GET')
    assert.equal(before.status, 200)
    const written = await call('PUT', { content: '工作台写入。\n', baseVersion: before.json.version }, { 'x-dn-client-id': 'tab-a' })
    assert.equal(written.status, 200)

    const payload = hub.publishFileChange({
      path: 'works/demo/notes.md',
      digest: written.json.version,
      deleted: false,
    })
    assert.equal(payload.origin, 'workbench')
    assert.equal(payload.client_id, 'tab-a')
    assert.equal(eventsOf(a.res, 'file_changed').length, 0)
    assert.equal(eventsOf(b.res, 'file_changed').length, 1)
  } finally {
    hub.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('an external change reaches every tab as external', () => {
  const hub = createSseHub()
  try {
    const a = addClient(hub, 'tab-a')
    const b = addClient(hub, 'tab-b')
    const path = 'works/demo/canon/book.yaml'

    const payload = hub.publishFileChange({ path, digest: 'outside-hash', deleted: false })
    assert.equal(payload.origin, 'external')
    assert.equal(payload.client_id, null)
    assert.equal(payload.kind, 'canon')
    assert.equal(eventsOf(a.res, 'file_changed').length, 1)
    assert.equal(eventsOf(b.res, 'file_changed').length, 1)
    assert.equal(eventsOf(a.res, 'file_changed')[0].origin, 'external')
  } finally {
    hub.close()
  }
})

test('the recent-write window expires and deletions match a null hash', () => {
  let clock = 1000
  const hub = createSseHub({ now: () => clock, heartbeatMs: 60_000 })
  try {
    const a = addClient(hub, 'tab-a')
    const path = 'works/demo/01_novel/events/unit_v01_u01/001.md'

    hub.noteWrite({ paths: [path], versions: { [path]: 'fresh' }, clientId: 'tab-a' })
    clock += RECENT_WRITE_TTL_MS + 1
    assert.equal(hub.publishFileChange({ path, digest: 'fresh', deleted: false }).origin, 'external')

    const deletedPath = 'works/demo/01_novel/events/unit_v01_u01/002.md'
    hub.noteWrite({ paths: [deletedPath], versions: { [deletedPath]: null }, clientId: 'tab-a' })
    const deleted = hub.publishFileChange({ path: deletedPath, digest: null, deleted: true })
    assert.equal(deleted.origin, 'workbench')
    assert.equal(deleted.deleted, true)
    assert.equal(eventsOf(a.res, 'file_changed').length, 1)
  } finally {
    hub.close()
  }
})

test('the heartbeat is a comment ping and the ready/shutdown events bracket it', async () => {
  const hub = createSseHub({ heartbeatMs: 5 })
  const client = addClient(hub, 'tab-a')
  try {
    assert.equal(eventsOf(client.res, 'ready').length, 1)
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.match(client.res.chunks.join(''), /: ping\n\n/)
  } finally {
    hub.close()
  }
  assert.equal(eventsOf(client.res, 'shutdown').length, 1)
  assert.equal(client.res.ended, true)
  assert.equal(SSE_HEARTBEAT_MS, 25_000)
})

test('path classification covers every kind the client branches on', () => {
  const cases = [
    ['works/demo/project.yaml', 'project'],
    ['works/demo/01_novel/events/unit_v01_u01/001.md', 'event'],
    ['works/demo/01_novel/chapters/chapter_001_first.md', 'chapter'],
    ['works/demo/canon/book.yaml', 'canon'],
    ['works/demo/01_novel/outlines/blueprint.yaml', 'outline'],
    ['works/demo/02_screenplay/episodes/ep01/scenes/001.md', 'screenplay'],
    ['works/demo/03_production/ep01/jobs.jsonl', 'production'],
    ['works/demo/notes.md', 'other'],
  ]
  for (const [path, kind] of cases) assert.equal(classifyPathKind(path), kind, path)
  assert.equal(projectPathOf('works/demo/notes.md'), 'works/demo')
  assert.equal(projectPathOf('docs/readme.md'), null)
})

test('the client decision matrix never overwrites a dirty or composing buffer', () => {
  const source = readFileSync(new URL('../client/runtime.js', import.meta.url), 'utf8')
  const decide = new Function(`${source}\nreturn decideExternalFileRefresh;`)()

  assert.equal(decide({ sameClient: true }), 'ignore')
  assert.equal(decide({ sameHash: true }), 'ignore')
  assert.equal(decide({ composing: true, dirty: true }), 'defer')
  assert.equal(decide({ autosaving: true, dirty: true }), 'defer')
  assert.equal(decide({ busy: true, dirty: true }), 'defer')
  assert.equal(decide({ dirty: false, recovery: false }), 'reload')
  assert.equal(decide({ dirty: true }), 'banner')
  assert.equal(decide({ recovery: { content: 'disk' } }), 'banner')
})

function responseCapture() {
  const chunks = []
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) {
      this.status = status
      this.headers = headers
    },
    write(chunk) { chunks.push(Buffer.from(chunk)) },
    end(chunk) {
      if (chunk) chunks.push(Buffer.from(chunk))
      this.body = Buffer.concat(chunks).toString('utf8')
    },
  }
}

test('a real story-save write is labelled workbench and suppressed for its tab', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-sse-save-'))
  try {
    scaffoldWork({ workspaceRoot: root, slug: 'w' })
    const hub = createSseHub()
    const core = createNovelCore({
      resolveWorkspaceRoot: () => root,
      onFileMutated: (mutation) => hub.noteWrite(mutation),
    })
    const a = addClient(hub, 'tab-a')
    const b = addClient(hub, 'tab-b')
    const chapterPath = 'works/w/01_novel/chapters/chapter_001_序章.md'
    const input = {
      project_path: 'works/w',
      files: [{
        path: chapterPath,
        kind: 'chapter',
        frontmatterData: {
          schema: SCHEMA_IDS.chapter,
          id: 'chapter_001',
          ordinal: 1,
          volume_id: null,
          title: '序章',
          summary: '',
          summary_status: 'empty',
          follow_goal: '',
          story_events: {},
        },
        body: '## 正文\n\n工作台写入的新正文。\n',
      }],
    }
    const call = async (value) => {
      const res = responseCapture()
      const payload = Buffer.from(JSON.stringify(value))
      await core.handlers.storySave({
        method: 'POST',
        url: '/api/novel/story-save',
        headers: { 'content-type': 'application/json', 'x-dn-client-id': 'tab-a' },
        async *[Symbol.asyncIterator]() { yield payload },
      }, res)
      return { status: res.status, json: res.body ? JSON.parse(res.body) : null }
    }
    try {
      const preview = await call(input)
      assert.equal(preview.status, 200)
      const applied = await call({ ...input, confirm_token: preview.json.confirm_token })
      assert.equal(applied.status, 200)
      assert.equal(applied.json.status, 'written')
      const written = applied.json.written[0]

      const payload = hub.publishFileChange({ path: chapterPath, digest: written.version, deleted: false })
      assert.equal(payload.origin, 'workbench')
      assert.equal(payload.client_id, 'tab-a')
      assert.equal(eventsOf(a.res, 'file_changed').length, 0, 'the writing tab must not receive its own echo')
      assert.equal(eventsOf(b.res, 'file_changed').length, 1, 'another tab still needs the new version')
    } finally {
      hub.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function openSse(port) {
  return new Promise((resolvePromise, reject) => {
    const request = httpRequest({
      host: '127.0.0.1',
      port,
      path: '/api/novel/events?client_id=tab-a',
      method: 'GET',
    }, (response) => {
      const events = []
      let buffer = ''
      response.on('data', (chunk) => {
        buffer += String(chunk)
        let boundary = buffer.indexOf('\n\n')
        while (boundary !== -1) {
          const block = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          const lines = block.split('\n')
          const eventLine = lines.find((line) => line.startsWith('event: '))
          const dataLine = lines.find((line) => line.startsWith('data: '))
          if (eventLine && dataLine) {
            try {
              events.push({ event: eventLine.slice(7), data: JSON.parse(dataLine.slice(6)) })
            } catch {
              // A heartbeat or malformed frame is not a file event.
            }
          }
          boundary = buffer.indexOf('\n\n')
        }
      })
      resolvePromise({ request, response, events })
    })
    request.on('error', reject)
    request.end()
  })
}

async function waitFor(predicate, timeoutMs = 8000) {
  const startedAt = Date.now()
  for (;;) {
    const value = predicate()
    if (value) return value
    if (Date.now() - startedAt > timeoutMs) throw new Error('timed out waiting for the condition')
    await new Promise((done) => setTimeout(done, 25))
  }
}

test('real fs.watch changes reach the HTTP SSE stream, including a pre-existing deletion', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-sse-e2e-'))
  try {
    scaffoldWork({ workspaceRoot: root, slug: 'demo' })
    const notesPath = join(root, 'works/demo/notes.md')
    const worldPath = join(root, 'works/demo/canon/world.yaml')
    mkdirSync(join(root, 'works/demo/canon'), { recursive: true })
    writeFileSync(notesPath, '原始笔记。\n')
    writeFileSync(worldPath, 'schema: novel.world.v2\nrules: []\n')

    const running = await createWorkbenchServer({
      root,
      host: '127.0.0.1',
      port: 0,
      distDir: join(root, 'dist'),
    })
    const sse = await openSse(running.port)
    try {
      await waitFor(() => sse.events.some((entry) => entry.event === 'ready'))

      writeFileSync(notesPath, '外部代理写入。\n')
      const changed = await waitFor(() => sse.events.find((entry) => entry.event === 'file_changed' && entry.data.path === 'works/demo/notes.md'))
      assert.equal(changed.data.deleted, false)
      assert.equal(changed.data.origin, 'external')

      // This file existed before the watcher started and was never modified, so
      // the old `wasTracked` gate would have swallowed its deletion entirely.
      rmSync(worldPath)
      const deleted = await waitFor(() => sse.events.find((entry) => entry.event === 'file_changed' && entry.data.path === 'works/demo/canon/world.yaml' && entry.data.deleted === true))
      assert.equal(deleted.data.sha256, null)
    } finally {
      sse.request.destroy()
      await running.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const NOVEL_PATH = 'works/demo/01_novel/chapters/chapter_001_first.md'
const NOVEL_PROJECT = {
  project_id: 'p1',
  title: '测试作品',
  path: 'works/demo',
  current_stage: '01_novel',
  chapter_count: 1,
  chapters: [{ id: 'chapter_001', ordinal: 1, title: '第一章', path: NOVEL_PATH }],
  first_chapter_path: NOVEL_PATH,
  volumes: [],
}

function chapterDocument(body) {
  return [
    '---',
    'schema: novel.chapter.v2',
    'id: chapter_001',
    'ordinal: 1',
    'volume_id: null',
    'title: "第一章"',
    'word_count: 2',
    'summary: ""',
    'summary_status: empty',
    'story_events:',
    '  entities_active: []',
    '  open_threads: []',
    '  foreshadowing: []',
    '---',
    '',
    '## 正文',
    '',
    body,
    '',
  ].join('\n')
}

let cachedClientSource = null
function clientSource() {
  if (!cachedClientSource) cachedClientSource = loadClientSource()
  return cachedClientSource
}

async function mountNovel({ files, event = null }) {
  const environment = installShellEnvironment()
  const mini = createMiniReact()
  const React = mini.react
  const source = await clientSource()
  const factory = new Function('require', 'module', 'exports', source + '\nreturn { NovelView }')
  const module = { exports: {} }
  const { NovelView } = factory((id) => (id === 'react' ? React : {}), module, module.exports)
  const api = createHostApi({
    root: '/tmp/novel-sse-view',
    catalog: { schema_version: 1, projects: [], voices: [] },
    files,
  })
  const saved = new Map()
  const globals = {
    document: environment.document,
    window: environment.window,
    localStorage: environment.localStorage,
    fetch: api.fetch,
    ResizeObserver: environment.FakeObserver,
    MutationObserver: environment.FakeObserver,
    console: environment.notes.console,
  }
  for (const [key, value] of Object.entries(globals)) {
    if (!saved.has(key)) saved.set(key, globalThis[key])
    globalThis[key] = value
  }
  const dispose = () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
    saved.clear()
  }
  const statuses = []
  const props = {
    sessionId: 's1',
    project: NOVEL_PROJECT,
    filePath: NOVEL_PATH,
    onStatus: (value) => statuses.push(value),
    externalFileEvent: event,
  }
  const element = React.createElement(NovelView, props)
  const tree = await mini.render(element)
  const rerender = async (nextEvent) => mini.render(React.createElement(NovelView, { ...props, externalFileEvent: nextEvent }))
  return { tree, mini, api, statuses, rerender, dispose, element }
}

const fileGets = (api) => api.calls.filter((call) => call.method === 'GET' && call.path === '/api/novel/file')

async function typeDraft(mounted, blocks) {
  const region = attachProseRegion(mounted.mini, mounted.tree, blocks)
  const surface = mounted.mini.collect(mounted.tree, (node) => node.props && node.props['data-dn-prose'] === 'true')[0]
  assert.ok(surface, 'the prose surface must be rendered')
  surface.props.onInput({ currentTarget: region })
  return mounted.mini.render(mounted.element)
}

test('NovelView reloads a clean document once and shows 外部已同步', async () => {
  const entry = { path: NOVEL_PATH, content: chapterDocument('原句。'), version: 'h1' }
  const files = { [NOVEL_PATH]: entry }
  const mounted = await mountNovel({ files })
  try {
    assert.equal(fileGets(mounted.api).length, 1)

    entry.content = chapterDocument('外部写入的新句。')
    entry.version = 'h2'
    const tree = await mounted.rerender({ path: NOVEL_PATH, sha256: 'h2', deleted: false, client_id: 'other-tab' })
    assert.match(mounted.mini.text(tree), /外部已同步/)
    assert.equal(fileGets(mounted.api).length, 2, 'one external event means one reload, not a loop')
    assert.ok(mounted.statuses.some((status) => status && status.label === '外部已同步'))
  } finally {
    mounted.dispose()
    mounted.mini.unmount()
  }
})

test('NovelView does not loop when the disk moved past the event hash twice', async () => {
  const entry = { path: NOVEL_PATH, content: chapterDocument('原句。'), version: 'h1' }
  const files = { [NOVEL_PATH]: entry }
  const mounted = await mountNovel({ files })
  try {
    assert.equal(fileGets(mounted.api).length, 1)

    // The event says h2, but the disk is already at h3 by the time it is read.
    entry.content = chapterDocument('第一次外部写入。')
    entry.version = 'h3'
    await mounted.rerender({ path: NOVEL_PATH, sha256: 'h2', deleted: false })
    assert.equal(fileGets(mounted.api).length, 2, 'the stale event must be handled exactly once')

    entry.content = chapterDocument('第二次外部写入。')
    entry.version = 'h5'
    await mounted.rerender({ path: NOVEL_PATH, sha256: 'h4', deleted: false })
    assert.equal(fileGets(mounted.api).length, 3, 'a second event reloads once; it does not re-enter')
  } finally {
    mounted.dispose()
    mounted.mini.unmount()
  }
})

test('NovelView keeps a draft and shows a non-blocking banner on an external change', async () => {
  const entry = { path: NOVEL_PATH, content: chapterDocument('原句。'), version: 'h1' }
  const files = { [NOVEL_PATH]: entry }
  const mounted = await mountNovel({ files })
  try {
    mounted.tree = await typeDraft(mounted, ['原句。', '本地草稿。'])
    assert.match(mounted.mini.text(mounted.tree), /6 字/)

    const tree = await mounted.rerender({ path: NOVEL_PATH, sha256: 'h2', deleted: false })
    const text = mounted.mini.text(tree)
    assert.match(text, /磁盘文件已被外部修改/)
    assert.match(text, /6 字/, 'the local draft must survive the banner')
    assert.match(text, /未保存/, 'the buffer is still the writer\'s unsaved draft')
    assert.equal(fileGets(mounted.api).length, 1, 'a dirty buffer is never reloaded automatically')
  } finally {
    mounted.dispose()
    mounted.mini.unmount()
  }
})

test('NovelView never re-reads a deleted file and keeps the draft', async () => {
  const entry = { path: NOVEL_PATH, content: chapterDocument('原句。'), version: 'h1' }
  const files = { [NOVEL_PATH]: entry }
  const mounted = await mountNovel({ files })
  try {
    mounted.tree = await typeDraft(mounted, ['原句。', '本地草稿。'])
    const before = fileGets(mounted.api).length

    const tree = await mounted.rerender({ path: NOVEL_PATH, sha256: null, deleted: true })
    const text = mounted.mini.text(tree)
    assert.match(text, /磁盘文件已被外部删除/)
    assert.match(text, /6 字/, 'the local draft must not be discarded')
    assert.match(text, /未保存/, 'the buffer is still the writer\'s unsaved draft')
    assert.doesNotMatch(text, /读取失败/)
    assert.equal(fileGets(mounted.api).length, before, 'a deletion event must not trigger a 404 read loop')
  } finally {
    mounted.dispose()
    mounted.mini.unmount()
  }
})
