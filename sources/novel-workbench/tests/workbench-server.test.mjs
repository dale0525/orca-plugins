/**
 * The standalone workbench server.
 *
 * Starts the real HTTP server on an OS-assigned port and drives it with raw
 * requests, so the Host/Origin boundary, the instance file and the LAN split are
 * exercised at the transport level rather than by calling helpers in isolation.
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { CORE_ROUTE_PATHS, findCheckoutRoot } from '../../../plugins/novel-workbench/runtime/core/src/novel-http-core.mjs'
import { createWorkbenchServer } from '../../../plugins/novel-workbench/runtime/server/src/server.mjs'

const BIN = resolve(fileURLToPath(new URL('..', import.meta.url)), '../../plugins/novel-workbench/runtime/server/bin/novel-workbench-server.mjs')

test('a read-only server serves the catalogue without writing workbench state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-readonly-server-'))
  try {
    writeWorkNamed(root, 'demo', '只读作品')
    const running = await createWorkbenchServer({ root, port: 0, readOnly: true })
    try {
      const response = await fetch(`${running.url}/api/novel/catalog`, { headers: { accept: 'application/json' } })
      assert.equal(response.status, 200)
      const catalog = await response.json()
      assert.equal(catalog.projects.length, 1)
      assert.equal(catalog.projects[0].title, '只读作品')

      const context = await fetch(`${running.url}/api/novel/context`, { headers: { accept: 'application/json' } })
      assert.equal(context.status, 200)
      assert.equal((await context.json()).readOnly, true)

      const health = await fetch(`${running.url}/api/health`, { headers: { accept: 'application/json' } })
      assert.equal(health.status, 200)
      assert.equal((await health.json()).readOnly, true)

      const chapterPath = 'works/demo/01_novel/chapters/chapter_001_first.md'
      for (const [method, path, body] of [
        ['POST', '/api/novel/story-save', { project_path: 'works/demo', files: [] }],
        ['POST', '/api/novel/chapters?project_path=works%2Fdemo', { action: 'compact' }],
        ['PUT', `/api/novel/file?path=${encodeURIComponent(chapterPath)}`, { content: '改写' }],
        ['DELETE', `/api/novel/chapters?project_path=works%2Fdemo&chapter_id=chapter_001`, undefined],
        ['POST', '/api/novel/bridge/dispatch', { mode: 'chat', prompt: '继续写' }],
        ['POST', '/api/novel/bridge/register', { bridgeUrl: 'http://127.0.0.1:1' }],
      ]) {
        const blocked = await fetch(`${running.url}${path}`, {
          method,
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        assert.equal(blocked.status, 403, `${method} ${path} must be refused in read-only mode`)
        assert.deepEqual(await blocked.json(), {
          error: '工作台处于只读模式，禁止写入操作',
          code: 'read_only',
        })
      }

      writeFileSync(join(root, chapterPath), '外部改动。', 'utf8')
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 700))
      assert.equal(
        existsSync(join(root, 'works', 'demo', '.novel-workbench-backups')),
        false,
        'read-only mode must never start the backup watch',
      )
      assert.equal(existsSync(join(root, '.novel-workbench')), false, 'read-only mode must not create runtime state')
      assert.equal(existsSync(join(root, 'works', 'demo', '.novel-workbench')), false, 'read-only mode must not persist the ledger cache')
    } finally {
      await running.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function writeWorkNamed(root, slug, title, body = '正文。') {
  const workDir = join(root, 'works', slug)
  mkdirSync(join(workDir, '01_novel', 'chapters'), { recursive: true })
  mkdirSync(join(workDir, '01_novel', 'outlines'), { recursive: true })
  mkdirSync(join(workDir, 'canon'), { recursive: true })

  writeFileSync(join(workDir, 'project.yaml'), [
    'schema: novel.project.v2',
    `project_id: "works/${slug}"`,
    'current_stage: "01_novel"',
  ].join('\n') + '\n')

  writeFileSync(join(workDir, 'canon', 'book.yaml'), [
    'schema: novel.book.v2',
    `title: "${title}"`,
  ].join('\n') + '\n')

  writeFileSync(join(workDir, 'canon', 'world.yaml'), [
    'schema: novel.world.v2',
    'rules: []',
  ].join('\n') + '\n')

  writeFileSync(join(workDir, 'canon', 'relations.yaml'), [
    'schema: novel.relations.v2',
    'relations: []',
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
    'word_count: 4',
    'summary: "摘要。"',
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
  ].join('\n'))
}

function writeWork(root, title = '独立工作台') {
  writeWorkNamed(root, 'demo', title)
}

function httpCall(port, path, options = {}) {
  const method = options.method || 'GET'
  const host = options.host || '127.0.0.1'
  const payload = options.body === undefined ? null : Buffer.from(options.body)
  const headers = {
    ...(payload ? { 'content-length': String(payload.length) } : {}),
    ...(options.headers || {}),
  }
  return new Promise((resolvePromise, reject) => {
    const request = httpRequest({ host, port, path, method, headers }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      response.on('end', () => resolvePromise({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    request.on('error', reject)
    if (payload) request.write(payload)
    request.end()
  })
}

/** A loopback stand-in for the Orca worker's control endpoint. */
async function startFakeBridge() {
  const requests = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const body = chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : ''
      requests.push({ method: req.method, url: req.url, headers: req.headers, body })
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, agents: [{ id: 'agent-1' }] }))
        return
      }
      if (req.url === '/dispatch') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, accepted: true }))
        return
      }
      if (req.url === '/active-project') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
    })
  })
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  const port = server.address().port
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolvePromise) => server.close(resolvePromise)),
  }
}

/** Resolve when the child prints one JSON line matching the predicate. */
function waitForStdoutJson(child, predicate, timeoutMs = 10_000) {
  return new Promise((resolvePromise, reject) => {
    let buffer = ''
    let stderr = ''
    const cleanup = () => {
      clearTimeout(timer)
      child.stdout.off('data', onData)
      child.stderr.off('data', onStderr)
      child.off('exit', onExit)
    }
    const onStderr = (chunk) => { stderr += String(chunk) }
    const onData = (chunk) => {
      buffer += String(chunk)
      let index = buffer.indexOf('\n')
      while (index !== -1) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        let value = null
        try { value = JSON.parse(line) } catch { value = null }
        if (value && predicate(value)) {
          cleanup()
          resolvePromise(value)
          return
        }
        index = buffer.indexOf('\n')
      }
    }
    const onExit = (code) => {
      cleanup()
      reject(new Error(`child exited before the expected line (code ${code}): ${stderr}`))
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`timed out waiting for child output: ${stderr}`))
    }, timeoutMs)
    child.stdout.on('data', onData)
    child.stderr.on('data', onStderr)
    child.on('exit', onExit)
  })
}

function withTempRoot(run) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-workbench-server-'))
  return Promise.resolve(run(root)).finally(() => rmSync(root, { recursive: true, force: true }))
}

test('health, all 17 routes, host/origin guards, bridge fallback and instance cleanup', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const running = await createWorkbenchServer({
      root,
      host: '127.0.0.1',
      port: 0,
      workspaceId: 'ws-test',
      distDir: join(root, 'dist'),
    })
    const port = running.port
    const instancePath = join(root, '.novel-workbench', 'workbench-server.json')
    try {
      const health = await httpCall(port, '/api/health', { headers: { host: `127.0.0.1:${port}` } })
      assert.equal(health.status, 200)
      const healthJson = JSON.parse(health.body)
      assert.equal(healthJson.ok, true)
      assert.equal(healthJson.pid, process.pid)
      assert.equal(healthJson.root, root)
      assert.equal(healthJson.workspaceId, 'ws-test')
      assert.equal(healthJson.port, port)
      assert.equal(healthJson.host, '127.0.0.1')
      assert.equal(healthJson.url, `http://127.0.0.1:${port}`)
      assert.equal(healthJson.lanUrl, null)
      assert.equal(healthJson.sseClients, 0)
      assert.equal(healthJson.bridgeConnected, false)
      assert.equal(typeof healthJson.uptimeMs, 'number')
      assert.equal(typeof healthJson.version, 'string')

      assert.equal(running.routePaths.length, 17)
      assert.deepEqual([...running.routePaths].sort(), Object.values(CORE_ROUTE_PATHS).sort())

      const catalog = await httpCall(port, '/api/novel/catalog', { headers: { host: `127.0.0.1:${port}` } })
      assert.equal(catalog.status, 200)
      assert.equal(JSON.parse(catalog.body).projects[0].path, 'works/demo')

      // Every declared route is actually mounted. A route-specific rejection
      // (400/405/422, or a media 404) is fine; the generic API 404 is not.
      for (const path of Object.values(CORE_ROUTE_PATHS)) {
        const response = await httpCall(port, path, { headers: { host: `127.0.0.1:${port}` } })
        assert.notEqual(response.status, 500, `${path} must not fail with 500`)
        if (response.status === 404) {
          assert.notEqual(JSON.parse(response.body).error, 'not found', `${path} must be mounted`)
        }
      }

      // The retired AI 巡检 route is gone: a POST falls through to the API 404,
      // never to a handler. Scope A removed continuity-command entirely.
      const retired = await httpCall(port, '/api/novel/continuity-command', {
        method: 'POST',
        headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json' },
        body: '{}',
      })
      assert.equal(retired.status, 404, 'the retired continuity-command path must 404')
      assert.equal(JSON.parse(retired.body).error, 'not found')

      const foreignHost = await httpCall(port, '/api/health', { headers: { host: 'evil.example' } })
      assert.equal(foreignHost.status, 403)

      const mixedCaseHost = await httpCall(port, '/api/health', {
        headers: { host: `LOCALHOST:${port}` },
      })
      assert.equal(mixedCaseHost.status, 200, 'the Host header must be compared case-insensitively')

      const foreignOrigin = await httpCall(port, '/api/novel/bridge/dispatch', {
        method: 'POST',
        headers: {
          host: `127.0.0.1:${port}`,
          origin: 'http://evil.example',
          'content-type': 'application/json',
        },
        body: '{}',
      })
      assert.equal(foreignOrigin.status, 403)

      const dispatch = await httpCall(port, '/api/novel/bridge/dispatch', {
        method: 'POST',
        headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'chat', prompt: '继续写。' }),
      })
      assert.equal(dispatch.status, 200)
      assert.deepEqual(JSON.parse(dispatch.body), {
        ok: false,
        fallback: 'clipboard',
        reason: 'orca_bridge_unavailable',
      })

      assert.equal(existsSync(instancePath), true)
      const record = JSON.parse(readFileSync(instancePath, 'utf8'))
      assert.equal(record.port, port)
      assert.equal(record.root, root)
      assert.equal(record.pid, process.pid)
    } finally {
      await running.close()
    }
    assert.equal(existsSync(instancePath), false)
  })
})

test('the LAN listener is a separate read-only surface with no API routes', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const running = await createWorkbenchServer({
      root,
      host: '127.0.0.1',
      port: 0,
      lan: true,
      lanPort: 0,
      workspaceId: 'ws-lan',
      distDir: join(root, 'dist'),
    })
    try {
      const lanPort = running.lanServer.address().port
      assert.notEqual(lanPort, 0)

      const shelf = await httpCall(lanPort, '/novels')
      assert.equal(shelf.status, 200)
      assert.match(shelf.headers['content-type'], /text\/html/)

      const source = await httpCall(lanPort, '/novel-source')
      assert.equal(source.status, 200)
      assert.match(source.headers['content-type'], /application\/json/)

      const api = await httpCall(lanPort, '/api/novel/catalog')
      assert.equal(api.status, 404)

      const write = await httpCall(lanPort, '/novels', { method: 'POST', body: '{}' })
      assert.equal(write.status, 405)
      assert.equal(write.headers.allow, 'GET, HEAD')

      const health = await httpCall(running.port, '/api/health', { headers: { host: `127.0.0.1:${running.port}` } })
      assert.equal(health.status, 200)
      assert.equal(JSON.parse(health.body).workspaceId, 'ws-lan')
    } finally {
      await running.close()
    }
  })
})

test('bridge registration is disabled without a token and rejects a wrong one', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const fake = await startFakeBridge()
    const disabled = await createWorkbenchServer({
      root,
      host: '127.0.0.1',
      port: 0,
      distDir: join(root, 'dist'),
    })
    try {
      const response = await httpCall(disabled.port, '/api/novel/bridge/register', {
        method: 'POST',
        headers: { host: `127.0.0.1:${disabled.port}`, 'content-type': 'application/json' },
        body: JSON.stringify({ bridgeUrl: fake.url }),
      })
      assert.equal(response.status, 403)
      assert.deepEqual(JSON.parse(response.body), { error: 'bridge registration disabled' })
    } finally {
      await disabled.close()
    }

    const guarded = await createWorkbenchServer({
      root,
      host: '127.0.0.1',
      port: 0,
      bridgeToken: 'secret-token',
      distDir: join(root, 'dist'),
    })
    try {
      const wrong = await httpCall(guarded.port, '/api/novel/bridge/register', {
        method: 'POST',
        headers: {
          host: `127.0.0.1:${guarded.port}`,
          'content-type': 'application/json',
          'x-novel-workbench-bridge-token': 'wrong-token',
        },
        body: JSON.stringify({ bridgeUrl: fake.url }),
      })
      assert.equal(wrong.status, 403)
      assert.equal(JSON.parse(wrong.body).error, 'invalid bridge token')

      const nonLoopback = await httpCall(guarded.port, '/api/novel/bridge/register', {
        method: 'POST',
        headers: {
          host: `127.0.0.1:${guarded.port}`,
          'content-type': 'application/json',
          'x-novel-workbench-bridge-token': 'secret-token',
        },
        body: JSON.stringify({ bridgeUrl: 'http://example.com:9999' }),
      })
      assert.equal(nonLoopback.status, 200)
      assert.equal(JSON.parse(nonLoopback.body).ok, false)
      assert.equal(JSON.parse(nonLoopback.body).reason, 'bridge_url_not_loopback')
    } finally {
      await guarded.close()
      await fake.close()
    }
  })
})

test('a header-only bridge token is forwarded to every later callback', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const fake = await startFakeBridge()
    const running = await createWorkbenchServer({
      root,
      host: '127.0.0.1',
      port: 0,
      bridgeToken: 'secret-token',
      distDir: join(root, 'dist'),
    })
    try {
      const registered = await httpCall(running.port, '/api/novel/bridge/register', {
        method: 'POST',
        headers: {
          host: `127.0.0.1:${running.port}`,
          'content-type': 'application/json',
          'x-novel-workbench-bridge-token': 'secret-token',
        },
        body: JSON.stringify({ bridgeUrl: fake.url }),
      })
      assert.equal(registered.status, 200)
      assert.equal(JSON.parse(registered.body).ok, true)

      const health = fake.requests.filter((request) => request.url === '/health').at(-1)
      assert.equal(health.headers['x-novel-workbench-bridge-token'], 'secret-token', 'the probe must carry the header token')

      const dispatched = await httpCall(running.port, '/api/novel/bridge/dispatch', {
        method: 'POST',
        headers: { host: `127.0.0.1:${running.port}`, 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'chat', prompt: '继续写。' }),
      })
      assert.equal(dispatched.status, 200)
      assert.equal(JSON.parse(dispatched.body).ok, true)
      const forward = fake.requests.filter((request) => request.url === '/dispatch').at(-1)
      assert.equal(forward.headers['x-novel-workbench-bridge-token'], 'secret-token', 'the dispatch must carry the header token')
    } finally {
      await running.close()
      await fake.close()
    }
  })
})

test('the request scope overrides the registered workspace for selection and dispatch', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const fake = await startFakeBridge()
    const running = await createWorkbenchServer({
      root,
      host: '127.0.0.1',
      port: 0,
      bridgeToken: 'secret-token',
      workspaceId: 'ws-works',
      distDir: join(root, 'dist'),
    })
    try {
      const registered = await httpCall(running.port, '/api/novel/bridge/register', {
        method: 'POST',
        headers: {
          host: `127.0.0.1:${running.port}`,
          'content-type': 'application/json',
          'x-novel-workbench-bridge-token': 'secret-token',
        },
        body: JSON.stringify({ bridgeUrl: fake.url }),
      })
      assert.equal(registered.status, 200)
      assert.equal(JSON.parse(registered.body).ok, true)

      const selected = await httpCall(
        running.port,
        '/api/novel/active-project?session_id=' + encodeURIComponent('folder:bot'),
        {
          method: 'POST',
          headers: { host: `127.0.0.1:${running.port}`, 'content-type': 'application/json' },
          body: JSON.stringify({ project_id: 'demo', path: 'works/demo', title: '独立工作台' }),
        },
      )
      assert.equal(selected.status, 200)
      const active = fake.requests.filter((request) => request.url === '/active-project').at(-1)
      assert.equal(JSON.parse(active.body).workspaceId, 'folder:bot')

      const dispatched = await httpCall(running.port, '/api/novel/bridge/dispatch', {
        method: 'POST',
        headers: { host: `127.0.0.1:${running.port}`, 'content-type': 'application/json' },
        body: JSON.stringify({ workspaceId: 'folder:bot', mode: 'chat', prompt: '继续写。' }),
      })
      assert.equal(dispatched.status, 200)
      const forward = fake.requests.filter((request) => request.url === '/dispatch').at(-1)
      assert.equal(JSON.parse(forward.body).workspaceId, 'folder:bot')
    } finally {
      await running.close()
      await fake.close()
    }
  })
})

test('write requests reject cross-port, https, and null origins but allow the exact loopback origin', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const running = await createWorkbenchServer({
      root,
      host: '127.0.0.1',
      port: 0,
      distDir: join(root, 'dist'),
    })
    const port = running.port
    const post = (origin) => httpCall(port, '/api/novel/bridge/dispatch', {
      method: 'POST',
      headers: {
        host: `127.0.0.1:${port}`,
        origin,
        'content-type': 'application/json',
      },
      body: '{}',
    })
    try {
      assert.equal((await post('http://localhost')).status, 403, 'a bare host means port 80, not this port')
      assert.equal((await post(`https://localhost:${port}`)).status, 403, 'https is not this http origin')
      assert.equal((await post('null')).status, 403, 'Origin: null is never same-origin')
      assert.equal((await post(`http://localhost:${port}`)).status, 200, 'the exact loopback origin is allowed')
    } finally {
      await running.close()
    }
  })
})

test('non-loopback bind addresses are refused', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    await assert.rejects(
      createWorkbenchServer({ root, host: '0.0.0.0', port: 0, distDir: join(root, 'dist') }),
      /loopback/,
    )
  })
})

test('health and bridge status only answer GET/HEAD', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const running = await createWorkbenchServer({
      root,
      host: '127.0.0.1',
      port: 0,
      distDir: join(root, 'dist'),
    })
    try {
      for (const path of ['/api/health', '/api/novel/bridge/status']) {
        const response = await httpCall(running.port, path, {
          method: 'POST',
          headers: { host: `127.0.0.1:${running.port}`, 'content-type': 'application/json' },
          body: '{}',
        })
        assert.equal(response.status, 405, `${path} must not accept POST`)
        assert.equal(response.headers.allow, 'GET, HEAD')
      }
    } finally {
      await running.close()
    }
  })
})

test('--bridge-url registers the worker at startup', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const fake = await startFakeBridge()
    const running = await createWorkbenchServer({
      root,
      host: '127.0.0.1',
      port: 0,
      bridgeToken: 'secret-token',
      bridgeUrl: fake.url,
      workspaceId: 'ws-auto',
      distDir: join(root, 'dist'),
    })
    try {
      assert.equal(running.bridge.status().connected, true)
      const health = fake.requests.filter((request) => request.url === '/health').at(-1)
      assert.equal(health.headers['x-novel-workbench-bridge-token'], 'secret-token')
    } finally {
      await running.close()
      await fake.close()
    }
  })
})

test('the LAN source origin ignores a spoofed Host header', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const running = await createWorkbenchServer({
      root,
      host: '127.0.0.1',
      port: 0,
      lan: true,
      lanPort: 0,
      lanOrigin: 'http://192.0.2.10:4242',
      distDir: join(root, 'dist'),
    })
    try {
      const lanPort = running.lanServer.address().port
      const source = await httpCall(lanPort, '/novel-source', {
        headers: { host: `127.0.0.1:${running.port}` },
      })
      assert.equal(source.status, 200)
      const sources = JSON.parse(source.body)
      assert.equal(sources[0].bookSourceUrl, 'http://192.0.2.10:4242')
    } finally {
      await running.close()
    }
  })
})

test('IPv6 loopback is bound without brackets and reported with them', async (t) => {
  await withTempRoot(async (root) => {
    writeWork(root)
    let running
    try {
      running = await createWorkbenchServer({
        root,
        host: '[::1]',
        port: 0,
        distDir: join(root, 'dist'),
      })
    } catch (error) {
      if (error?.code === 'EADDRNOTAVAIL' || error?.code === 'ENOTFOUND') {
        t.skip(`IPv6 loopback unavailable: ${error.code}`)
        return
      }
      throw error
    }
    try {
      assert.match(running.url, /^http:\/\/\[::1\]:\d+$/)
      assert.equal(running.host, '[::1]')
      const health = await httpCall(running.port, '/api/health', {
        host: '::1',
        headers: { host: `[::1]:${running.port}` },
      })
      assert.equal(health.status, 200)
      assert.equal(JSON.parse(health.body).url, running.url)
    } finally {
      await running.close()
    }

    // The other spelling must also produce a valid URL: `listen` wants `::1`,
    // while a browser URL needs the brackets.
    const bare = await createWorkbenchServer({
      root,
      host: '::1',
      port: 0,
      distDir: join(root, 'dist'),
    })
    try {
      assert.match(bare.url, /^http:\/\/\[::1\]:\d+$/)
      assert.equal(bare.host, '[::1]')
    } finally {
      await bare.close()
    }
  })
})

test('a LAN port conflict is tagged as a LAN failure, not the main port', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const blocker = createServer()
    await new Promise((resolvePromise) => blocker.listen(0, '0.0.0.0', resolvePromise))
    const occupied = blocker.address().port
    try {
      await assert.rejects(
        createWorkbenchServer({
          root,
          host: '127.0.0.1',
          port: 0,
          lan: true,
          lanPort: occupied,
          distDir: join(root, 'dist'),
        }),
        (error) => error?.code === 'EADDRINUSE' && error?.lanPort === true,
      )
    } finally {
      await new Promise((resolvePromise) => blocker.close(resolvePromise))
    }
  })
})

test('the CLI prints ready, writes the instance file, and removes it on SIGTERM', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const child = spawn(process.execPath, [BIN, '--root', root, '--port', '0'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    try {
      const ready = await waitForStdoutJson(child, (value) => value.event === 'ready')
      assert.equal(ready.root, root)
      assert.equal(typeof ready.port, 'number')
      const instancePath = join(root, '.novel-workbench', 'workbench-server.json')
      assert.equal(existsSync(instancePath), true)
      child.kill('SIGTERM')
      const [code] = await once(child, 'exit')
      assert.equal(code, 0)
      assert.equal(existsSync(instancePath), false)
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL')
    }
  })
})

test('the CLI rejects out-of-range port arguments', async () => {
  await withTempRoot(async (root) => {
    for (const args of [['--port', 'abc'], ['--lan-port', '70000']]) {
      const child = spawn(process.execPath, [BIN, '--root', root, ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stderr = ''
      child.stderr.on('data', (chunk) => { stderr += String(chunk) })
      const [code] = await once(child, 'exit')
      assert.notEqual(code, 0, `${args.join(' ')} must fail`)
      assert.match(stderr, /integer between 0 and 65535/)
    }
  })
})

test('findCheckoutRoot stops at an old-branch worktree instead of the parent checkout', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'dsh-workbench-parent-'))
  try {
    mkdirSync(join(parent, '.git'), { recursive: true })
    mkdirSync(join(parent, 'packages', 'core'), { recursive: true })
    writeWork(parent)
    const worktree = join(parent, '.worktrees', 'old-branch')
    mkdirSync(join(worktree, 'packages', 'core'), { recursive: true })
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(parent, '.git', 'worktrees', 'old-branch')}\n`)
    writeWorkNamed(worktree, 'old-only', '旧分支作品', '旧分支正文。')
    const found = await findCheckoutRoot(worktree)
    assert.ok(found)
    assert.equal(realpathSync(found), realpathSync(worktree))
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

test('an explicit --root inside a parent checkout never serves the parent works', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'dsh-workbench-nested-'))
  try {
    mkdirSync(join(parent, '.git'), { recursive: true })
    mkdirSync(join(parent, 'packages', 'core'), { recursive: true })
    writeWorkNamed(parent, 'demo', '主检出作品', '主检出正文。')
    const worktree = join(parent, '.worktrees', 'old-branch')
    mkdirSync(join(worktree, 'packages', 'core'), { recursive: true })
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(parent, '.git', 'worktrees', 'old-branch')}\n`)
    writeWorkNamed(worktree, 'old-only', '旧分支作品', '旧分支正文。')

    const root = realpathSync(worktree)
    const server = spawn(process.execPath, [BIN, '--root', root, '--port', '0'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    try {
      const ready = await waitForStdoutJson(server, (value) => value.event === 'ready')
      assert.equal(ready.root, root)
      const host = `127.0.0.1:${ready.port}`
      const health = await httpCall(ready.port, '/api/health', { headers: { host } })
      assert.equal(health.status, 200)
      assert.equal(JSON.parse(health.body).root, root)

      const catalog = await httpCall(ready.port, '/api/novel/catalog', { headers: { host } })
      assert.equal(catalog.status, 200)
      assert.deepEqual(
        JSON.parse(catalog.body).projects.map((project) => project.path),
        ['works/old-only'],
      )

      const file = await httpCall(
        ready.port,
        `/api/novel/file?path=${encodeURIComponent('works/old-only/01_novel/chapters/chapter_001_first.md')}`,
        { headers: { host } },
      )
      assert.equal(file.status, 200)
      assert.match(JSON.parse(file.body).content, /旧分支正文/)
      assert.doesNotMatch(JSON.parse(file.body).content, /主检出正文/)
    } finally {
      server.kill('SIGTERM')
      await once(server, 'exit')
    }
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})
