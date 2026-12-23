/**
 * LAN access boundary: the pure address/host/origin functions plus the real
 * HTTP server driven with an injected remote-address and network-interface seam.
 *
 * The seam lets one server answer as both a loopback peer and a LAN peer, and
 * lets a test mutate the visible NICs mid-flight to prove the allowlist is
 * recomputed per request rather than frozen at startup.
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  allowedHosts,
  createWorkbenchServer,
  isAllowedOrigin,
  isLoopbackAddress,
  lanAddresses,
  LOCAL_ONLY_PATHS,
  LOCAL_ONLY_WRITE_PATHS,
} from '../../../plugins/novel-workbench/runtime/server/src/server.mjs'

const BIN = resolve(fileURLToPath(new URL('..', import.meta.url)), '../../plugins/novel-workbench/runtime/server/bin/novel-workbench-server.mjs')

function writeWork(root) {
  const workDir = join(root, 'works', 'demo')
  mkdirSync(join(workDir, '01_novel', 'chapters'), { recursive: true })
  mkdirSync(join(workDir, '01_novel', 'outlines'), { recursive: true })
  mkdirSync(join(workDir, 'canon'), { recursive: true })
  mkdirSync(join(workDir, 'notes'), { recursive: true })

  writeFileSync(join(workDir, 'project.yaml'), [
    'schema: novel.project.v2',
    'project_id: "works/demo"',
    'current_stage: "01_novel"',
  ].join('\n') + '\n')
  writeFileSync(join(workDir, 'canon', 'book.yaml'), 'schema: novel.book.v2\ntitle: "局域网作品"\n')
  writeFileSync(join(workDir, 'canon', 'world.yaml'), 'schema: novel.world.v2\nrules: []\n')
  writeFileSync(join(workDir, 'canon', 'relations.yaml'), 'schema: novel.relations.v2\nrelations: []\n')
  writeFileSync(join(workDir, '01_novel', 'outlines', 'blueprint.yaml'), 'schema: novel.blueprint.v2\nvolumes: []\n')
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
    '正文。',
    '',
  ].join('\n'))
  writeFileSync(join(workDir, 'notes', 'scratch.md'), '# 草稿\n\n初始内容。\n')
}

function lanInterfaces(addresses) {
  return () => {
    const result = {}
    addresses.forEach((address, index) => {
      result[`en${index}`] = [{ family: 'IPv4', address, internal: false }]
    })
    return result
  }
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

/** Resolve on response headers, then drop the connection (for SSE). */
function openAndClose(port, path, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', headers: options.headers || {} }, (response) => {
      resolvePromise({ status: response.statusCode, headers: response.headers })
      response.destroy()
      request.destroy()
    })
    request.on('error', reject)
    request.end()
  })
}

function withTempRoot(run) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-lan-access-'))
  return Promise.resolve(run(root)).finally(() => rmSync(root, { recursive: true, force: true }))
}

/** A currently-free loopback port. */
function freePort() {
  return new Promise((resolvePromise, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port
      probe.close(() => resolvePromise(port))
    })
  })
}

/** Resolve with the first stdout JSON line matching `predicate`. */
function waitForStdoutJson(child, predicate, timeoutMs = 10_000) {
  return new Promise((resolvePromise, reject) => {
    let buffer = ''
    let stderr = ''
    const timer = setTimeout(() => { cleanup(); reject(new Error(`timed out waiting for ready: ${stderr}`)) }, timeoutMs)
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
    const onExit = (code) => { cleanup(); reject(new Error(`child exited before ready (code ${code}): ${stderr}`)) }
    child.stdout.on('data', onData)
    child.stderr.on('data', onStderr)
    child.once('exit', onExit)
  })
}

test('isLoopbackAddress accepts only loopback shapes and fails closed', () => {
  for (const value of ['127.0.0.1', '127.5.6.7', '127.0.0.0', '  127.0.0.1  ', '::1', '[::1]', '::ffff:127.0.0.1', '[::ffff:127.0.0.1]', '::ffff:127.8.9.10']) {
    assert.equal(isLoopbackAddress(value), true, `${value} is loopback`)
  }
  for (const value of [
    '192.168.1.5', '::ffff:192.168.1.5', '10.0.0.7', '', '   ', undefined, null, 'evil.example',
    '128.0.0.1', '::2', '999.0.0.1',
    // Tightened P2-1 edge cases: a malformed mapped-IPv6 must not collapse to ::1,
    // leading zeros are refused, and non-loopback IPv6 is not loopback.
    '::ffff:::1', '127.00.00.01', '127.0.0.1%lo0', '::ffff:7f00:1', 'fe80::1',
  ]) {
    assert.equal(isLoopbackAddress(value), false, `${value} is not loopback`)
  }
})

test('lanAddresses drops virtual/APIPA interfaces, sorts en* first, dedupes, returns all', () => {
  const ifaces = () => ({
    lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    docker0: [{ family: 'IPv4', address: '172.17.0.1', internal: false }],
    utun3: [{ family: 'IPv4', address: '10.8.0.2', internal: false }],
    en1: [{ family: 'IPv4', address: '192.168.0.20', internal: false }],
    en0: [
      { family: 'IPv6', address: 'fe80::1', internal: false },
      { family: 'IPv4', address: '169.254.10.10', internal: false },
      { family: 'IPv4', address: '192.168.1.50', internal: false },
    ],
    wlan0: [{ family: 'IPv4', address: '192.168.1.50', internal: false }],
    eth1: [{ family: 'IPv4', address: '10.0.0.7', internal: false }],
  })
  assert.deepEqual(lanAddresses(ifaces), ['192.168.1.50', '192.168.0.20', '10.0.0.7'])
  assert.deepEqual(lanAddresses(() => ({})), [])
})

test('allowedHosts and isAllowedOrigin widen the allowlist only with lanAccess', () => {
  const ifaces = lanInterfaces(['192.168.1.50'])
  const port = 10001
  const local = allowedHosts(port, { getNetworkInterfaces: ifaces })
  assert.ok(local.has('127.0.0.1:10001'))
  assert.ok(local.has('localhost:10001'))
  assert.ok(local.has('[::1]:10001'))
  assert.equal(local.has('192.168.1.50:10001'), false)

  const lan = allowedHosts(port, { lanAccess: true, getNetworkInterfaces: ifaces, extraHosts: ['MyBox.Lan:10001'] })
  assert.ok(lan.has('192.168.1.50:10001'))
  assert.ok(lan.has('mybox.lan:10001'), 'extraHosts are matched case-insensitively')

  assert.equal(isAllowedOrigin('http://127.0.0.1:10001', port, {}), true)
  assert.equal(isAllowedOrigin('http://192.168.1.50:10001', port, { getNetworkInterfaces: ifaces }), false)
  assert.equal(isAllowedOrigin('http://192.168.1.50:10001', port, { lanAccess: true, getNetworkInterfaces: ifaces }), true)
  assert.equal(isAllowedOrigin('https://192.168.1.50:10001', port, { lanAccess: true, getNetworkInterfaces: ifaces }), false)
  assert.equal(isAllowedOrigin('null', port, { lanAccess: true }), false)

  // Port 80: the browser drops `:80`, so loopback, LAN IP, hostname and an
  // explicit `--lan-origin http://host:80` all have to match the bare Host.
  const port80 = allowedHosts(80, {
    lanAccess: true,
    getNetworkInterfaces: ifaces,
    extraHosts: ['mybox.lan:80', 'plain.lan'],
  })
  for (const host of ['127.0.0.1', 'localhost', '[::1]', '192.168.1.50', 'mybox.lan', 'plain.lan']) {
    assert.ok(port80.has(host), `${host} is accepted without :80`)
  }
  assert.ok(port80.has('192.168.1.50:80'), 'the explicit :80 form is still accepted')
  assert.equal(isAllowedOrigin('http://192.168.1.50', 80, { lanAccess: true, getNetworkInterfaces: ifaces }), true)
  assert.equal(isAllowedOrigin('http://mybox.lan', 80, { lanAccess: true, extraHosts: ['mybox.lan:80'] }), true)
  assert.equal(isAllowedOrigin('http://192.168.1.50:80', 80, { lanAccess: true, getNetworkInterfaces: ifaces }), true)

  // hostEntryFromOrigin only accepts a plain http origin: an https extra host
  // never enters the allowlist.
  assert.equal(isAllowedOrigin('https://secure.lan:10001', 10001, { lanAccess: true, extraHosts: ['secure.lan:10001'] }), false)
})

test('LOCAL_ONLY_PATHS names the bridge/zhuque/command routes; active-project is write-only', () => {
  assert.ok(LOCAL_ONLY_PATHS.includes('/api/novel/bridge/dispatch'))
  assert.ok(LOCAL_ONLY_PATHS.includes('/api/novel/bridge/register'))
  assert.ok(LOCAL_ONLY_PATHS.includes('/api/novel/bridge/status'))
  assert.ok(LOCAL_ONLY_PATHS.includes('/api/novel/zhuque'))
  assert.ok(LOCAL_ONLY_PATHS.includes('/api/novel/chat-command'))
  assert.equal(LOCAL_ONLY_PATHS.includes('/api/novel/scaffold'), false)
  assert.ok(LOCAL_ONLY_WRITE_PATHS.includes('/api/novel/active-project'), 'active-project writes are local-only')
  assert.equal(LOCAL_ONLY_WRITE_PATHS.includes('/api/novel/scaffold'), false)
})

test('a LAN peer is 403 local_only on every high-risk route while read/edit stay open', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    let remote = '192.168.1.50'
    const running = await createWorkbenchServer({
      root,
      port: 0,
      lanAccess: true,
      resolveRemoteAddress: () => remote,
      getNetworkInterfaces: lanInterfaces(['192.168.1.50']),
      distDir: join(root, 'dist'),
    })
    const port = running.port
    const lanHost = `192.168.1.50:${port}`
    try {
      remote = '192.168.1.50'
      const highRisk = [
        ['POST', '/api/novel/bridge/register', { bridgeUrl: 'http://127.0.0.1:1' }],
        ['POST', '/api/novel/bridge/dispatch', { mode: 'chat', prompt: '继续写' }],
        ['GET', '/api/novel/bridge/status', undefined],
        // HEAD must not slip past the method-paired table (P1-1).
        ['HEAD', '/api/novel/bridge/status', undefined],
        ['GET', '/api/novel/zhuque', undefined],
        ['HEAD', '/api/novel/zhuque', undefined],
        ['POST', '/api/novel/zhuque', {}],
        ['POST', '/api/novel/chat-command', { command: 'x' }],
      ]
      for (const [method, path, body] of highRisk) {
        const response = await httpCall(port, path, {
          method,
          headers: { host: lanHost, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        assert.equal(response.status, 403, `${method} ${path} must be 403 on LAN`)
        if (method !== 'HEAD') {
          const json = JSON.parse(response.body)
          assert.equal(json.error, 'local_only', `${method} ${path} error code`)
          assert.equal(json.message, '该功能仅支持在本机 Orca 中操作')
        }
      }

      // Reading is fully open on the LAN.
      const catalog = await httpCall(port, '/api/novel/catalog', { headers: { host: lanHost } })
      assert.equal(catalog.status, 200)
      const chapter = await httpCall(
        port,
        `/api/novel/file?path=${encodeURIComponent('works/demo/01_novel/chapters/chapter_001_first.md')}`,
        { headers: { host: lanHost } },
      )
      assert.equal(chapter.status, 200)

      // A real edit+save lands on the LAN.
      const readScratch = await httpCall(
        port,
        `/api/novel/file?path=${encodeURIComponent('works/demo/notes/scratch.md')}`,
        { headers: { host: lanHost } },
      )
      assert.equal(readScratch.status, 200)
      const scratchVersion = JSON.parse(readScratch.body).version
      const savedScratch = await httpCall(
        port,
        `/api/novel/file?path=${encodeURIComponent('works/demo/notes/scratch.md')}`,
        {
          method: 'PUT',
          headers: { host: lanHost, 'content-type': 'application/json' },
          body: JSON.stringify({ content: '# 草稿\n\n局域网改稿。\n', baseVersion: scratchVersion }),
        },
      )
      assert.equal(savedScratch.status, 200, 'LAN may edit and save prose')

      // story-save reaches its validation (422 missing_files) rather than a 403.
      const storySave = await httpCall(port, '/api/novel/story-save', {
        method: 'POST',
        headers: { host: lanHost, 'content-type': 'application/json' },
        body: JSON.stringify({ project_path: 'works/demo', files: [] }),
      })
      assert.equal(storySave.status, 422)
      assert.equal(JSON.parse(storySave.body).code, 'missing_files')

      // review and scaffold are not local-only.
      const review = await httpCall(
        port,
        '/api/novel/review?project_path=' + encodeURIComponent('works/demo'),
        { headers: { host: lanHost } },
      )
      assert.notEqual(review.status, 403)
      const scaffold = await httpCall(port, '/api/novel/scaffold', {
        method: 'POST',
        headers: { host: lanHost, 'content-type': 'application/json' },
        body: '{}',
      })
      assert.notEqual(scaffold.status, 403, 'scaffold is allowed on LAN')

      // The SSE stream is allowed and stays open.
      const events = await openAndClose(port, '/api/novel/events', { headers: { host: lanHost } })
      assert.equal(events.status, 200)

      // Loopback keeps working exactly as before for high-risk routes.
      remote = '127.0.0.1'
      const loopbackHost = `127.0.0.1:${port}`
      const status = await httpCall(port, '/api/novel/bridge/status', { headers: { host: loopbackHost } })
      assert.equal(status.status, 200)
      const dispatch = await httpCall(port, '/api/novel/bridge/dispatch', {
        method: 'POST',
        headers: { host: loopbackHost, 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'chat', prompt: '继续写' }),
      })
      assert.equal(dispatch.status, 200, 'loopback dispatch keeps its original behaviour')
    } finally {
      await running.close()
    }
  })
})

test('Host and write-Origin are checked per request against the live allowlist', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    let interfaces = ['192.168.1.50']
    const running = await createWorkbenchServer({
      root,
      port: 0,
      lanAccess: true,
      resolveRemoteAddress: () => '192.168.1.50',
      getNetworkInterfaces: () => lanInterfaces(interfaces)(),
      distDir: join(root, 'dist'),
    })
    const port = running.port
    try {
      const okHost = await httpCall(port, '/api/health', { headers: { host: `192.168.1.50:${port}` } })
      assert.equal(okHost.status, 200, 'the current LAN IP is an accepted Host')

      const evilHost = await httpCall(port, '/api/health', { headers: { host: `evil.example:${port}` } })
      assert.equal(evilHost.status, 403)

      const evilOrigin = await httpCall(port, '/api/novel/file?path=' + encodeURIComponent('works/demo/notes/scratch.md'), {
        method: 'PUT',
        headers: { host: `192.168.1.50:${port}`, origin: 'http://evil.example', 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'x', baseVersion: 'deadbeef' }),
      })
      assert.equal(evilOrigin.status, 403, 'a cross-site write Origin is refused')
      assert.equal(JSON.parse(evilOrigin.body).error, 'forbidden origin')

      // Switching Wi-Fi: the old IP stops matching and the new one starts, on the
      // same running instance, with no restart.
      interfaces = ['10.0.0.9']
      const staleHost = await httpCall(port, '/api/health', { headers: { host: `192.168.1.50:${port}` } })
      assert.equal(staleHost.status, 403, 'the previous NIC address no longer matches')
      const freshHost = await httpCall(port, '/api/health', { headers: { host: `10.0.0.9:${port}` } })
      assert.equal(freshHost.status, 200, 'the new NIC address matches immediately')
      const freshHealth = JSON.parse(freshHost.body)
      assert.deepEqual(freshHealth.lanUrls, [`http://10.0.0.9:${port}`])
    } finally {
      await running.close()
    }
  })
})

test('with lanAccess off a LAN Host is still refused', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const running = await createWorkbenchServer({
      root,
      port: 0,
      resolveRemoteAddress: () => '192.168.1.50',
      getNetworkInterfaces: lanInterfaces(['192.168.1.50']),
      distDir: join(root, 'dist'),
    })
    try {
      const response = await httpCall(running.port, '/api/health', { headers: { host: `192.168.1.50:${running.port}` } })
      assert.equal(response.status, 403)
    } finally {
      await running.close()
    }
  })
})

test('a non-loopback bind without lanAccess still throws', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    await assert.rejects(
      createWorkbenchServer({ root, host: '0.0.0.0', port: 0, distDir: join(root, 'dist') }),
      /loopback/,
    )
  })
})

test('/api/health hides root and pid from LAN but keeps them locally', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    let remote = '127.0.0.1'
    const running = await createWorkbenchServer({
      root,
      port: 0,
      lanAccess: true,
      resolveRemoteAddress: () => remote,
      getNetworkInterfaces: lanInterfaces(['192.168.1.50']),
      distDir: join(root, 'dist'),
    })
    const port = running.port
    const lanHost = `192.168.1.50:${port}`
    const localHost = `127.0.0.1:${port}`
    try {
      remote = '127.0.0.1'
      const local = JSON.parse((await httpCall(port, '/api/health', { headers: { host: localHost } })).body)
      assert.equal(local.scope, 'local')
      assert.equal(local.pid, process.pid)
      assert.equal(local.root, root)
      assert.equal(local.lanEnabled, true)
      assert.deepEqual(local.lanUrls, [`http://192.168.1.50:${port}`])
      assert.equal(local.url, `http://127.0.0.1:${port}`, 'the reported url is always loopback')

      remote = '192.168.1.50'
      const lan = JSON.parse((await httpCall(port, '/api/health', { headers: { host: lanHost } })).body)
      assert.equal(lan.scope, 'lan')
      assert.equal('root' in lan, false, 'LAN must not see the filesystem path')
      assert.equal('pid' in lan, false, 'LAN must not see the process id')
      assert.equal(lan.lanEnabled, true)
      assert.deepEqual(lan.lanUrls, [`http://192.168.1.50:${port}`])
      assert.equal(lan.url, `http://127.0.0.1:${port}`)

      const context = JSON.parse((await httpCall(port, '/api/novel/context', { headers: { host: lanHost } })).body)
      assert.equal(context.scope, 'lan')
      assert.equal(context.lanEnabled, true)
      assert.deepEqual(context.lanUrls, [`http://192.168.1.50:${port}`])
    } finally {
      await running.close()
    }
  })
})

test('autoIncrementPort walks past an occupied port; false fails fast', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const blocker = createServer()
    await new Promise((resolvePromise) => blocker.listen(0, '127.0.0.1', resolvePromise))
    const busy = blocker.address().port
    let running = null
    try {
      running = await createWorkbenchServer({
        root,
        port: busy,
        autoIncrementPort: true,
        distDir: join(root, 'dist'),
      })
      assert.ok(running.port > busy, 'the occupied port was skipped')
      assert.equal(running.url, `http://127.0.0.1:${running.port}`)
      assert.equal(running.record.port, running.port, 'the persisted/ready record names the real port')
      const health = JSON.parse((await httpCall(running.port, '/api/health', { headers: { host: `127.0.0.1:${running.port}` } })).body)
      assert.equal(health.port, running.port)
    } finally {
      if (running) await running.close()
      await new Promise((resolvePromise) => blocker.close(resolvePromise))
    }

    const blocker2 = createServer()
    await new Promise((resolvePromise) => blocker2.listen(0, '127.0.0.1', resolvePromise))
    const busy2 = blocker2.address().port
    try {
      await assert.rejects(
        createWorkbenchServer({ root, port: busy2, autoIncrementPort: false, distDir: join(root, 'dist') }),
        (error) => error?.code === 'EADDRINUSE',
      )
    } finally {
      await new Promise((resolvePromise) => blocker2.close(resolvePromise))
    }
  })
})

test('active-project reads on LAN but writes are local_only and leave local state untouched', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    let remote = '127.0.0.1'
    const running = await createWorkbenchServer({
      root,
      port: 0,
      lanAccess: true,
      resolveRemoteAddress: () => remote,
      getNetworkInterfaces: lanInterfaces(['192.168.1.50']),
      distDir: join(root, 'dist'),
    })
    const port = running.port
    const lanHost = `192.168.1.50:${port}`
    const localHost = `127.0.0.1:${port}`
    const activePath = join(root, '.novel-workbench', 'active-work.json')
    const path = '/api/novel/active-project?session_id=ws-a'
    try {
      remote = '127.0.0.1'
      const localWrite = await httpCall(port, path, {
        method: 'POST',
        headers: { host: localHost, 'content-type': 'application/json' },
        body: JSON.stringify({ project_id: 'project_a', path: 'works/demo', title: '本机作品' }),
      })
      assert.equal(localWrite.status, 200, 'loopback selection keeps working')
      assert.equal(existsSync(activePath), true)
      assert.equal(JSON.parse(readFileSync(activePath, 'utf8')).title, '本机作品')

      remote = '192.168.1.50'
      const lanRead = await httpCall(port, path, { headers: { host: lanHost } })
      assert.equal(lanRead.status, 200, 'GET stays readable on LAN')

      const lanWrite = await httpCall(port, path, {
        method: 'POST',
        headers: { host: lanHost, 'content-type': 'application/json' },
        body: JSON.stringify({ project_id: 'project_b', path: 'works/demo', title: '局域网注入' }),
      })
      assert.equal(lanWrite.status, 403)
      assert.equal(JSON.parse(lanWrite.body).error, 'local_only')
      assert.equal(JSON.parse(lanWrite.body).message, '该功能仅支持在本机 Orca 中操作')

      const lanPut = await httpCall(port, path, {
        method: 'PUT',
        headers: { host: lanHost, 'content-type': 'application/json' },
        body: JSON.stringify({ project_id: 'project_b', path: 'works/demo', title: '局域网注入' }),
      })
      assert.equal(lanPut.status, 403, 'PUT is refused too')

      assert.equal(JSON.parse(readFileSync(activePath, 'utf8')).title, '本机作品', 'LAN can never move the local state')

      remote = '127.0.0.1'
      const localRead = await httpCall(port, path, { headers: { host: localHost } })
      assert.equal(JSON.parse(localRead.body).active_project.title, '本机作品')
    } finally {
      await running.close()
    }
  })
})

test('a LAN jobs POST is allowed for plain ledger writes but refuses ref2va; loopback keeps the original path', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    let remote = '192.168.1.50'
    const running = await createWorkbenchServer({
      root,
      port: 0,
      lanAccess: true,
      resolveRemoteAddress: () => remote,
      getNetworkInterfaces: lanInterfaces(['192.168.1.50']),
      distDir: join(root, 'dist'),
    })
    const port = running.port
    const lanHost = `192.168.1.50:${port}`
    const localHost = `127.0.0.1:${port}`
    const jobsPath = '/api/novel/jobs?path=' + encodeURIComponent('works/demo/03_production/ep1/jobs.jsonl')
    try {
      remote = '192.168.1.50'
      const plain = await httpCall(port, jobsPath, {
        method: 'POST',
        headers: { host: lanHost, 'content-type': 'application/json' },
        body: JSON.stringify({ job_id: 'job-lan-1', shot_id: 'ep1-s1', input_hash: 'hash-lan-1', status: 'prepared' }),
      })
      assert.equal(plain.status, 201, 'a plain LAN ledger write stays allowed')

      const blocked = await httpCall(port, jobsPath, {
        method: 'POST',
        headers: { host: lanHost, 'content-type': 'application/json' },
        body: JSON.stringify({ shot_id: 'ep1-s1', ref2va: { shot_id: 'ep1-s1' } }),
      })
      assert.equal(blocked.status, 403)
      assert.equal(JSON.parse(blocked.body).error, 'local_only')
      assert.equal(JSON.parse(blocked.body).message, '该功能仅支持在本机 Orca 中操作')

      remote = '127.0.0.1'
      const localRef2va = await httpCall(port, jobsPath, {
        method: 'POST',
        headers: { host: localHost, 'content-type': 'application/json' },
        body: JSON.stringify({ shot_id: 'ep1-s1', ref2va: { shot_id: 'ep1-s1' } }),
      })
      assert.notEqual(localRef2va.status, 403, 'loopback ref2va is not refused by the LAN guard')
      assert.notEqual(JSON.parse(localRef2va.body).error, 'local_only', 'loopback reaches the original jobs logic')
    } finally {
      await running.close()
    }
  })
})

test('autoIncrementPort stops at the port ceiling instead of overrunning', async (t) => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const blocker = createServer()
    const bound = await new Promise((resolvePromise) => {
      blocker.once('error', () => resolvePromise(false))
      blocker.listen(65535, '127.0.0.1', () => resolvePromise(true))
    })
    if (!bound) {
      t.skip('port 65535 is busy in this environment')
      return
    }
    try {
      await assert.rejects(
        createWorkbenchServer({ root, port: 65535, autoIncrementPort: true, distDir: join(root, 'dist') }),
        (error) => error?.code === 'EADDRINUSE',
      )
    } finally {
      await new Promise((resolvePromise) => blocker.close(resolvePromise))
    }
  })
})

async function canBind(port, host) {
  const probe = createServer()
  const ok = await new Promise((resolvePromise) => {
    probe.once('error', () => resolvePromise(false))
    probe.listen(port, host, () => resolvePromise(true))
  })
  if (ok) await new Promise((resolvePromise) => probe.close(resolvePromise))
  return ok
}

async function findFreePortBlock(start, count) {
  for (let port = start; port <= start + 200; port += 1) {
    let free = true
    for (let offset = 0; offset < count; offset += 1) {
      if (!await canBind(port + offset, '0.0.0.0')) {
        free = false
        break
      }
    }
    if (free) return port
  }
  return null
}

async function findFreePortPair(start) {
  return findFreePortBlock(start, 2)
}

test('autoIncrementPort walks from occupied 10001 to 10002', async (t) => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const pair = await findFreePortPair(10001)
    if (pair !== 10001) {
      t.skip('ports 10001/10002 are busy in this environment')
      return
    }
    const blocker = createServer()
    await new Promise((resolvePromise, reject) => {
      blocker.once('error', reject)
      blocker.listen(10001, '0.0.0.0', resolvePromise)
    })
    let running = null
    try {
      running = await createWorkbenchServer({
        root,
        port: 10001,
        autoIncrementPort: true,
        lanAccess: true,
        getNetworkInterfaces: lanInterfaces(['192.168.1.50']),
        distDir: join(root, 'dist'),
      })
      assert.equal(running.port, 10002, 'the occupied 10001 port is skipped')
      assert.equal(running.url, 'http://127.0.0.1:10002')
      const health = JSON.parse((await httpCall(running.port, '/api/health', { headers: { host: `127.0.0.1:${running.port}` } })).body)
      assert.equal(health.port, 10002)
      assert.deepEqual(health.lanUrls, ['http://192.168.1.50:10002'])
    } finally {
      if (running) await running.close()
      await new Promise((resolvePromise) => blocker.close(resolvePromise))
    }
  })
})

test('autoIncrementPort skips the LAN reader port when both listeners share one', async (t) => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const base = await findFreePortPair(10002)
    if (base === null) {
      t.skip('no free adjacent ports for the reader conflict test')
      return
    }
    const running = await createWorkbenchServer({
      root,
      port: base,
      lanPort: base,
      lan: true,
      lanAccess: true,
      autoIncrementPort: true,
      distDir: join(root, 'dist'),
    })
    try {
      assert.equal(running.port, base + 1, 'the main server skips the port the LAN reader owns')
      const health = JSON.parse((await httpCall(running.port, '/api/health', { headers: { host: `127.0.0.1:${running.port}` } })).body)
      assert.equal(health.port, base + 1)
    } finally {
      await running.close()
    }
  })
})

test('autoIncrementPort skips a LAN reader port encountered during the walk', async (t) => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const base = await findFreePortBlock(10100, 3)
    if (base === null) {
      t.skip('no free three-port block for the reader walk test')
      return
    }
    const blocker = createServer()
    await new Promise((resolvePromise, reject) => {
      blocker.once('error', reject)
      blocker.listen(base, '0.0.0.0', resolvePromise)
    })
    let running = null
    try {
      running = await createWorkbenchServer({
        root,
        port: base,
        lanPort: base + 1,
        lan: true,
        lanAccess: true,
        autoIncrementPort: true,
        distDir: join(root, 'dist'),
      })
      assert.equal(running.port, base + 2, 'occupied start and reader port are both skipped')
      const health = JSON.parse((await httpCall(running.port, '/api/health', { headers: { host: `127.0.0.1:${running.port}` } })).body)
      assert.equal(health.port, base + 2)
    } finally {
      if (running) await running.close()
      await new Promise((resolvePromise) => blocker.close(resolvePromise))
    }
  })
})

test('hostEntryFromOrigin only trusts a plain http lan-origin', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const httpsServer = await createWorkbenchServer({
      root,
      port: 0,
      lanAccess: true,
      lanOrigin: 'https://secure.example',
      getNetworkInterfaces: lanInterfaces(['192.168.1.50']),
      distDir: join(root, 'dist'),
    })
    try {
      const rejected = await httpCall(httpsServer.port, '/api/health', { headers: { host: 'secure.example' } })
      assert.equal(rejected.status, 403, 'an https lan-origin never enters the Host allowlist')
    } finally {
      await httpsServer.close()
    }

    const httpServer = await createWorkbenchServer({
      root,
      port: 0,
      lanAccess: true,
      lanOrigin: 'http://plain.example',
      getNetworkInterfaces: lanInterfaces(['192.168.1.50']),
      distDir: join(root, 'dist'),
    })
    try {
      const accepted = await httpCall(httpServer.port, '/api/health', { headers: { host: 'plain.example' } })
      assert.equal(accepted.status, 200, 'a plain http lan-origin is an accepted Host')
    } finally {
      await httpServer.close()
    }
  })
})

test('NOVEL_WORKBENCH_LAN_ORIGIN becomes the CLI default --lan-origin', async () => {
  await withTempRoot(async (root) => {
    writeWork(root)
    const port = await freePort()
    const envHost = `envhost.example:${port}`
    const child = spawn(process.execPath, [BIN, '--root', root, '--port', String(port), '--lan-access'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NOVEL_WORKBENCH_LAN_ORIGIN: `http://${envHost}` },
    })
    try {
      const ready = await waitForStdoutJson(child, (value) => value.event === 'ready')
      assert.equal(ready.port, port)
      const accepted = await httpCall(ready.port, '/api/health', { headers: { host: envHost } })
      assert.equal(accepted.status, 200, 'the env lan-origin host is on the allowlist')
      const rejected = await httpCall(ready.port, '/api/health', { headers: { host: `other.example:${port}` } })
      assert.equal(rejected.status, 403, 'an unrelated host stays refused')
    } finally {
      child.kill('SIGTERM')
      if (child.exitCode === null) await once(child, 'exit').catch(() => {})
    }
  })
})
