import assert from 'node:assert/strict'
import { connect as connectNet, createServer as createNetServer } from 'node:net'
import { request as httpRequest } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { mockHost, mountWorker, type TestWorker } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  MobileHttpError,
  planMobileListenPort,
  startMobileWebServer,
  type MobileWebDeps,
  type MobileWebHandlers,
  type MobileWebServer,
} from '../src/web-server.ts'
import { createWorkerRuntime, type RuntimeDeps, type WorkerRuntime } from '../src/runtime.ts'
import type { OrcaCli, HandoffInput } from '../src/orca-cli.ts'
import type { Snapshot } from '../src/protocol.ts'

const FIXTURE = mkdtempSync(join(tmpdir(), 'task-flow-mobile-web-'))
after(() => rmSync(FIXTURE, { recursive: true, force: true }))
mkdirSync(join(FIXTURE, 'icons'), { recursive: true })
writeFileSync(join(FIXTURE, 'index.html'), '<!doctype html><title>Task Flow</title><div id="app"></div>')
writeFileSync(join(FIXTURE, 'app.js'), 'console.log("app")')
writeFileSync(join(FIXTURE, 'markdown.js'), 'export function renderMarkdown(x){return x}')
writeFileSync(join(FIXTURE, 'app.css'), 'body{color:#111827}')
writeFileSync(join(FIXTURE, 'manifest.webmanifest'), '{"name":"Task Flow","version":"__TASK_FLOW_VERSION__"}')
writeFileSync(join(FIXTURE, 'sw.js'), 'const VERSION = "__TASK_FLOW_VERSION__";')
writeFileSync(join(FIXTURE, 'icons/icon-192.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
writeFileSync(join(FIXTURE, 'icons/icon-512.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
writeFileSync(join(FIXTURE, 'icons/apple-touch-icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
writeFileSync(join(FIXTURE, 'secret.txt'), 'TOP_SECRET_FILE_CONTENT')

type HttpResponse = {
  status: number
  headers: Record<string, string | string[] | undefined>
  text: string
  json: () => unknown
}

function request(
  port: number,
  path: string,
  options: {
    method?: string
    headers?: Record<string, string>
    body?: string | Buffer
  } = {},
): Promise<HttpResponse> {
  return new Promise((resolveResponse, rejectResponse) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: options.method ?? 'GET',
        headers: {
          ...(options.headers ?? {}),
          ...(options.body !== undefined
            ? { 'content-length': String(Buffer.byteLength(options.body)) }
            : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          resolveResponse({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text,
            json: () => (text.length > 0 ? JSON.parse(text) : null),
          })
        })
      },
    )
    req.on('error', rejectResponse)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createNetServer()
    server.once('error', rejectPort)
    server.listen(0, '0.0.0.0', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        server.close()
        rejectPort(new Error('no port'))
        return
      }
      const port = address.port
      server.close(() => resolvePort(port))
    })
  })
}

function occupyPort(port: number): Promise<() => Promise<void>> {
  return new Promise((resolveOccupy, rejectOccupy) => {
    const server = createNetServer()
    server.once('error', rejectOccupy)
    server.listen(port, '0.0.0.0', () => {
      resolveOccupy(
        () =>
          new Promise<void>((resolveClose) => {
            server.close(() => resolveClose())
            server.closeAllConnections?.()
          }),
      )
    })
  })
}

async function occupyConsecutivePorts(
  count: number,
): Promise<{ start: number; release: () => Promise<void> }> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const start = await getFreePort()
    if (start + count - 1 > 65535) continue
    const releases: (() => Promise<void>)[] = []
    try {
      for (let offset = 0; offset < count; offset++) {
        releases.push(await occupyPort(start + offset))
      }
      return {
        start,
        release: async () => {
          for (const release of releases.reverse()) await release()
        },
      }
    } catch {
      for (const release of releases) await release()
    }
  }
  throw new Error(`could not occupy ${count} consecutive ports`)
}

function apiHandlers(calls: { name: string; input: unknown }[]): MobileWebHandlers {
  const record = (name: string, result: unknown = { ok: true, handler: name }) =>
    (input?: unknown) => {
      calls.push({ name, input })
      return result
    }
  return {
    getSnapshot: record('getSnapshot', { generatedAt: 1 }),
    heartbeat: record('heartbeat', { ok: true, signature: null, generatedAt: '1' }),
    getAvatar: record('getAvatar', { dataUrl: null, fingerprint: null }),
    getChatMessages: record('getChatMessages', {
      chatId: 'chat-1',
      closed: false,
      chatTitle: 't',
      botName: 'b',
      state: null,
      limited: false,
      entries: [],
    }),
    sendChatMessage: record('sendChatMessage', { ok: true, requestId: null, delivery: null }),
    getChatDecision: record('getChatDecision', { chatId: 'chat-1', items: [], storedDecisions: [] }),
    answerChatDecision: record('answerChatDecision', { ok: true, requestId: null, itemNumber: 1, sentAt: 2 }),
    listIssues: record('listIssues', { ok: true, repos: [], issues: [], fetchedAt: 1 }),
    dispatchIssue: record('dispatchIssue', { ok: true, message: 'ok' }),
    createTodo: record('createTodo', { ok: true }),
    updateTodo: record('updateTodo', { ok: true }),
    deleteTodo: record('deleteTodo', { ok: true }),
    startTodo: record('startTodo', { ok: true, message: 'ok' }),
    moveCard: record('moveCard', { ok: true, lane: 'done', requiresInspection: false }),
    inspectCleanup: record('inspectCleanup', { cardId: 'card-1' }),
    executeCleanup: record('executeCleanup', { cardId: 'card-1', cleanupState: 'reclaimed' }),
    retryCloseChats: record('retryCloseChats', { ok: true, message: 'ok' }),
    retryLegacyChat: record('retryLegacyChat', { ok: true, chatId: 'chat-1', removed: true, message: 'ok' }),
    ignoreLegacyChat: record('ignoreLegacyChat', { ok: true, chatId: 'chat-1', message: 'ok' }),
    restoreLegacyChat: record('restoreLegacyChat', { ok: true, chatId: 'chat-1', message: 'ok' }),
    archiveCard: record('archiveCard', { ok: true }),
    getWatchdog: record('getWatchdog', {
      enabled: false,
      lastScanAt: null,
      alerts: [],
      counts: { total: 0, critical: 0, warning: 0 },
    }),
    runWatchdogNow: record('runWatchdogNow', { ok: true, message: 'ok', scannedAt: 1 }),
    triggerWatchdogAction: record('triggerWatchdogAction', { ok: true, message: 'ok' }),
    delegateWatchdog: record('delegateWatchdog', { ok: true, message: 'ok' }),
    ignoreWatchdogAlert: record('ignoreWatchdogAlert', { ok: true, message: 'ok' }),
    restoreWatchdogIgnored: record('restoreWatchdogIgnored', { ok: true, restoredCount: 0 }),
    getSettings: record('getSettings', { enableMobileWeb: false, mobileWebPort: 41744 }),
    saveSettings: record('saveSettings', { ok: true, settings: {}, warnings: [] }),
    listAgentClis: record('listAgentClis', { ok: true, items: [], managers: [], checkedAt: 1 }),
    runAgentCliAction: record('runAgentCliAction', { ok: true }),
    cancelAgentCliAction: record('cancelAgentCliAction', { ok: true }),
    openBoard: record('openBoard', { ok: true }),
    openNode: record('openNode', { ok: true }),
    focusNode: record('focusNode', { ok: true }),
    selectChat: record('selectChat', { ok: true }),
  }
}

function baseDeps(overrides: Partial<MobileWebDeps> = {}): MobileWebDeps {
  return {
    handlers: apiHandlers([]),
    version: '0.8.0',
    staticRoot: FIXTURE,
    interfaces: { en0: [{ address: '192.168.1.20', family: 'IPv4', internal: false } as never] },
    hostname: 'test-mac',
    logger: () => undefined,
    ...overrides,
  }
}

async function startTestServer(overrides: Partial<MobileWebDeps> = {}): Promise<{
  server: MobileWebServer
  port: number
  calls: { name: string; input: unknown }[]
}> {
  const calls: { name: string; input: unknown }[] = []
  const deps = baseDeps({ handlers: overrides.handlers ?? apiHandlers(calls), ...overrides })
  const port = await getFreePort()
  const server = await startMobileWebServer({ ...deps, port })
  return { server, port: server.port, calls }
}

test('static whitelist serves assets with version substitution, security headers and traversal protection', async () => {
  const { server, port } = await startTestServer()
  try {
    const index = await request(port, '/')
    assert.equal(index.status, 200)
    assert.match(String(index.headers['content-type']), /text\/html/)
    assert.match(String(index.headers['content-security-policy']), /default-src 'self'/)
    assert.equal(index.headers['x-content-type-options'], 'nosniff')
    assert.equal(index.headers['referrer-policy'], 'no-referrer')
    assert.equal(index.headers['cache-control'], 'no-cache')
    assert.equal(index.headers['access-control-allow-origin'], undefined)
    assert.ok(index.text.includes('Task Flow'))

    const sw = await request(port, '/sw.js')
    assert.equal(sw.status, 200)
    assert.ok(sw.text.includes('"0.8.0"'))
    assert.equal(sw.text.includes('__TASK_FLOW_VERSION__'), false)
    assert.equal(sw.headers['cache-control'], 'no-cache')
    assert.match(String(sw.headers['content-type']), /javascript/)

    const manifest = await request(port, '/manifest.webmanifest')
    assert.equal(manifest.status, 200)
    assert.ok(manifest.text.includes('0.8.0'))
    assert.match(String(manifest.headers['content-type']), /manifest\+json/)

    const js = await request(port, '/app.js')
    assert.equal(js.status, 200)
    assert.match(String(js.headers['content-type']), /javascript/)
    const md = await request(port, '/mobile/markdown.js')
    assert.equal(md.status, 200)
    assert.match(String(md.headers['content-type']), /javascript/)
    assert.equal(md.text, 'export function renderMarkdown(x){return x}')
    const css = await request(port, '/app.css')
    assert.equal(css.status, 200)
    assert.match(String(css.headers['content-type']), /text\/css/)
    const icon = await request(port, '/icons/icon-192.png')
    assert.equal(icon.status, 200)
    assert.equal(icon.headers['content-type'], 'image/png')
    const apple = await request(port, '/apple-touch-icon.png')
    assert.equal(apple.status, 200)
    assert.equal(apple.headers['content-type'], 'image/png')

    const head = await request(port, '/', { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.text, '')

    for (const traversal of [
      '/icons/..%2f..%2fsecret.txt',
      '/..%2fsecret.txt',
      '/icons/%2e%2e/secret.txt',
      '/secret.txt',
    ]) {
      const blocked = await request(port, traversal)
      assert.equal(blocked.status, 404, traversal)
      assert.equal(blocked.text.includes('TOP_SECRET_FILE_CONTENT'), false)
    }
  } finally {
    await server.close()
  }
})

test('API routes delegate to injected handlers and keep JSON no-store without CORS', async () => {
  const calls: { name: string; input: unknown }[] = []
  const { server, port } = await startTestServer({ handlers: apiHandlers(calls) })
  try {
    const health = await request(port, '/api/health')
    assert.equal(health.status, 200)
    assert.deepEqual(health.json(), { ok: true, version: '0.8.0', port })
    assert.equal(health.headers['cache-control'], 'no-store')
    assert.equal(health.headers['access-control-allow-origin'], undefined)

    const snapshot = await request(port, '/api/snapshot?selectedChatId=chat-1&refresh=1')
    assert.equal(snapshot.status, 200)
    assert.deepEqual(calls.at(-1), { name: 'getSnapshot', input: { selectedChatId: 'chat-1', refresh: true } })

    await request(port, '/api/heartbeat')
    assert.equal(calls.at(-1)?.name, 'heartbeat')
    await request(port, '/api/avatar/bot-1')
    assert.deepEqual(calls.at(-1), { name: 'getAvatar', input: { botId: 'bot-1' } })
    await request(port, '/api/chat/chat-1/messages?limit=10')
    assert.deepEqual(calls.at(-1), { name: 'getChatMessages', input: { chatId: 'chat-1', limit: 10 } })
    await request(port, '/api/chat/chat-1/decision')
    assert.deepEqual(calls.at(-1), { name: 'getChatDecision', input: { chatId: 'chat-1' } })
    await request(port, '/api/issues?repo=acme%2Fwebapp&limit=5&refresh=1')
    assert.deepEqual(calls.at(-1), {
      name: 'listIssues',
      input: { repo: 'acme/webapp', limit: 5, refresh: true },
    })
    await request(port, '/api/card/card-1/cleanup')
    assert.deepEqual(calls.at(-1), { name: 'inspectCleanup', input: { cardId: 'card-1' } })
    const watchdog = await request(port, '/api/watchdog')
    assert.equal(watchdog.status, 200)
    assert.equal((watchdog.json() as { ok: boolean }).ok, true)

    const jsonHeaders = { 'content-type': 'application/json; charset=utf-8' }
    const writes: [string, string, unknown, string][] = [
      ['POST', '/api/issues/dispatch', { repo: 'acme/webapp', number: 1 }, 'dispatchIssue'],
      ['POST', '/api/todo', { title: '待办' }, 'createTodo'],
      ['PATCH', '/api/todo/todo-1', { title: '新标题' }, 'updateTodo'],
      ['DELETE', '/api/todo/todo-1', {}, 'deleteTodo'],
      ['POST', '/api/todo/todo-1/start', {}, 'startTodo'],
      ['POST', '/api/chat/chat-1/send', { text: '继续' }, 'sendChatMessage'],
      ['POST', '/api/chat/chat-1/decision', { itemNumber: 1 }, 'answerChatDecision'],
      ['POST', '/api/card/card-1/move', { toLane: 'done' }, 'moveCard'],
      ['POST', '/api/card/card-1/cleanup', { mode: 'auto_clean' }, 'executeCleanup'],
      ['POST', '/api/card/card-1/retry-close-chats', {}, 'retryCloseChats'],
      ['POST', '/api/card/card-1/archive', { archived: true }, 'archiveCard'],
      ['POST', '/api/legacy/chat-1/retry', {}, 'retryLegacyChat'],
      ['POST', '/api/legacy/chat-1/ignore', {}, 'ignoreLegacyChat'],
      ['POST', '/api/legacy/chat-1/restore', {}, 'restoreLegacyChat'],
      ['POST', '/api/watchdog/run', {}, 'runWatchdogNow'],
      ['POST', '/api/watchdog/action', { alertId: 'a1' }, 'triggerWatchdogAction'],
      ['POST', '/api/watchdog/delegate', { alertId: 'a1' }, 'delegateWatchdog'],
      ['POST', '/api/watchdog/ignore', { alertId: 'a1', hours: 24 }, 'ignoreWatchdogAlert'],
      ['POST', '/api/watchdog/restore', { alertId: 'a1' }, 'restoreWatchdogIgnored'],
    ]
    for (const [method, path, body, expected] of writes) {
      const response = await request(port, path, {
        method,
        headers: jsonHeaders,
        body: JSON.stringify(body),
      })
      assert.equal(response.status, 200, `${method} ${path}`)
      assert.equal(calls.at(-1)?.name, expected, `${method} ${path}`)
    }
    assert.deepEqual(calls.find((call) => call.name === 'moveCard')?.input, {
      cardId: 'card-1',
      toLane: 'done',
    })
    assert.deepEqual(calls.find((call) => call.name === 'archiveCard')?.input, {
      cardId: 'card-1',
      archived: true,
    })
    assert.deepEqual(calls.find((call) => call.name === 'updateTodo')?.input, {
      id: 'todo-1',
      body: { title: '新标题' },
    })
    for (const action of ['retry', 'ignore', 'restore'] as const) {
      const response = await request(port, `/api/legacy/${encodeURIComponent('chat:1')}/${action}`, {
        method: 'POST',
        headers: jsonHeaders,
        body: '{}',
      })
      assert.equal(response.status, 200)
      assert.deepEqual(calls.at(-1), { name: `${action}LegacyChat`, input: { chatId: 'chat:1' } })
      assert.deepEqual(response.json(), {
        ok: true,
        chatId: 'chat-1',
        ...(action === 'retry' ? { removed: true } : {}),
        message: 'ok',
      })
    }
  } finally {
    await server.close()
  }
})

test('Host, Origin, Sec-Fetch-Site and Content-Type hygiene reject bad requests', async () => {
  const calls: { name: string; input: unknown }[] = []
  const { server, port } = await startTestServer({ handlers: apiHandlers(calls) })
  try {
    const badHost = await request(port, '/api/health', { headers: { host: 'evil.example' } })
    assert.equal(badHost.status, 403)
    assert.equal((badHost.json() as { error: string }).error, 'forbidden_host')

    const tailscaleHost = await request(port, '/api/health', {
      headers: { host: 'my-mac.tail1234.ts.net' },
    })
    assert.equal(tailscaleHost.status, 200)

    const crossSite = await request(port, '/api/health', {
      headers: { 'sec-fetch-site': 'cross-site' },
    })
    assert.equal(crossSite.status, 403)
    assert.equal((crossSite.json() as { error: string }).error, 'forbidden_cross_site')

    const badOrigin = await request(port, '/api/todo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
      body: '{"title":"x"}',
    })
    assert.equal(badOrigin.status, 403)
    assert.equal((badOrigin.json() as { error: string }).error, 'forbidden_origin')

    for (const origin of [`http://127.0.0.1:${port}`, 'https://my-mac.tail1234.ts.net']) {
      const ok = await request(port, '/api/todo', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: '{"title":"x"}',
      })
      assert.equal(ok.status, 200, origin)
    }

    const wrongType = await request(port, '/api/todo', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{"title":"x"}',
    })
    assert.equal(wrongType.status, 415)
    assert.equal((wrongType.json() as { error: string }).error, 'unsupported_media_type')

    const missingType = await request(port, '/api/todo', { method: 'POST', body: '{"title":"x"}' })
    assert.equal(missingType.status, 415)

    const deleteNoType = await request(port, '/api/todo/todo-1', { method: 'DELETE' })
    assert.equal(deleteNoType.status, 415)

    const invalidJson = await request(port, '/api/todo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad',
    })
    assert.equal(invalidJson.status, 400)
    assert.equal((invalidJson.json() as { error: string }).error, 'invalid_json')

    const tooLarge = await request(port, '/api/todo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'x'.repeat(140 * 1024) }),
    })
    assert.equal(tooLarge.status, 413)
    assert.equal((tooLarge.json() as { error: string }).error, 'request_too_large')

    const unknown = await request(port, '/api/nope')
    assert.equal(unknown.status, 404)
    const unknownPost = await request(port, '/api/nope', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(unknownPost.status, 404)
    const missingAsset = await request(port, '/missing.js')
    assert.equal(missingAsset.status, 404)
  } finally {
    await server.close()
  }
})

test('malformed Host/Origin/loopback inputs, cross-host ts.net origins and no-cors writes are rejected', async () => {
  const calls: { name: string; input: unknown }[] = []
  const { server, port } = await startTestServer({ handlers: apiHandlers(calls) })
  try {
    for (const host of [
      '127.evil',
      '127.0.0.1.evil',
      '..ts.net',
      '*.ts.net',
      'x.ts.net.evil.com',
      'my-mac.tail1234.ts.net:9999',
    ]) {
      const response = await request(port, '/api/health', { headers: { host } })
      assert.equal(response.status, 403, host)
      assert.equal((response.json() as { error: string }).error, 'forbidden_host', host)
    }

    for (const origin of [
      `http://evil@192.168.1.20:${port}`,
      `http://192.168.1.20:${port}/foo`,
      `http://192.168.1.20:${port}?x=1`,
      `http://192.168.1.20:${port}/`,
      'https://*.ts.net',
      'http://my-mac.tail1234.ts.net:443',
      'https://my-mac.tail1234.ts.net:80',
      'http://..ts.net',
    ]) {
      const response = await request(port, '/api/todo', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: '{"title":"x"}',
      })
      assert.equal(response.status, 403, origin)
      assert.equal((response.json() as { error: string }).error, 'forbidden_origin', origin)
    }

    // A different ts.net hostname is individually allowed by allowedHosts, but must match the Host.
    const crossTailnet = await request(port, '/api/todo', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: 'my-mac.tail1234.ts.net',
        origin: 'https://other.tail1234.ts.net',
      },
      body: '{"title":"x"}',
    })
    assert.equal(crossTailnet.status, 403)
    assert.equal((crossTailnet.json() as { error: string }).error, 'forbidden_origin')

    const sameTailnet = await request(port, '/api/todo', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: 'my-mac.tail1234.ts.net',
        origin: 'https://my-mac.tail1234.ts.net',
      },
      body: '{"title":"x"}',
    })
    assert.equal(sameTailnet.status, 200)

    // Non-loopback Host must match the Origin hostname exactly.
    const lanMismatch = await request(port, '/api/todo', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: `192.168.1.20:${port}`,
        origin: `http://127.0.0.1:${port}`,
      },
      body: '{"title":"x"}',
    })
    assert.equal(lanMismatch.status, 403)
    const lanMatch = await request(port, '/api/todo', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: `192.168.1.20:${port}`,
        origin: `http://192.168.1.20:${port}`,
      },
      body: '{"title":"x"}',
    })
    assert.equal(lanMatch.status, 200)

    // A loopback Host (Tailscale Serve rewriting Host) may carry an allowed public Origin.
    for (const [host, origin] of [
      [`127.0.0.1:${port}`, 'https://my-mac.tail1234.ts.net'],
      [`localhost:${port}`, `http://192.168.1.20:${port}`],
      [`[::1]:${port}`, 'https://my-mac.tail1234.ts.net'],
    ] as [string, string][]) {
      const ok = await request(port, '/api/todo', {
        method: 'POST',
        headers: { 'content-type': 'application/json', host, origin },
        body: '{"title":"x"}',
      })
      assert.equal(ok.status, 200, `${host} <- ${origin}`)
    }

    const before = calls.length
    const noCors = await request(port, '/api/todo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'sec-fetch-mode': 'no-cors' },
      body: '{"title":"x"}',
    })
    assert.equal(noCors.status, 403)
    assert.equal((noCors.json() as { error: string }).error, 'forbidden_cors_mode')
    assert.equal(calls.length, before, 'the no-cors write never reaches the handler')
  } finally {
    await server.close()
  }
})

test('LOCAL_ONLY malformed loopback peers are rejected and the handler re-checks the scope', async () => {
  for (const remote of ['127.evil', '127.0.0.1.evil', '::ffff:127.999.1.1']) {
    const calls: { name: string; input: unknown }[] = []
    const { server, port } = await startTestServer({
      handlers: apiHandlers(calls),
      resolveRemoteAddress: () => remote,
    })
    try {
      const response = await request(port, '/api/settings')
      assert.equal(response.status, 403, remote)
      assert.equal((response.json() as { error: string }).error, 'local_only', remote)
      assert.equal(calls.length, 0, remote)
    } finally {
      await server.close()
    }
  }

  const mappedLoopback = await startTestServer({
    resolveRemoteAddress: () => '::ffff:127.0.0.1',
  })
  try {
    assert.equal((await request(mappedLoopback.port, '/api/settings')).status, 200)
  } finally {
    await mappedLoopback.server.close()
  }

  // The entry guard sees loopback, then the handler's own assertLoopback() sees a remote peer.
  const calls: { name: string; input: unknown }[] = []
  let lookups = 0
  const flaky = await startTestServer({
    handlers: apiHandlers(calls),
    resolveRemoteAddress: () => (++lookups % 2 === 1 ? '127.0.0.1' : '192.168.1.50'),
  })
  try {
    const getSettings = await request(flaky.port, '/api/settings')
    assert.equal(getSettings.status, 403)
    assert.equal((getSettings.json() as { error: string }).error, 'local_only')
    const saveSettings = await request(flaky.port, '/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(saveSettings.status, 403)
    assert.equal((saveSettings.json() as { error: string }).error, 'local_only')
    const selectChat = await request(flaky.port, '/api/select-chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(selectChat.status, 403)
    assert.equal((selectChat.json() as { error: string }).error, 'local_only')
    assert.equal(calls.length, 0, 'no local-only handler runs when the re-check fails')
  } finally {
    await flaky.server.close()
  }
})

test('live interfaces changes immediately revoke the old Host and allow the new one', async () => {
  let current = {
    en0: [{ address: '192.168.1.20', family: 'IPv4', internal: false } as never],
  }
  const { server, port } = await startTestServer({ interfaces: () => current })
  try {
    assert.equal(
      (await request(port, '/api/health', { headers: { host: `192.168.1.20:${port}` } })).status,
      200,
    )
    current = {
      en0: [{ address: '192.168.1.30', family: 'IPv4', internal: false } as never],
    }
    const oldHost = await request(port, '/api/health', { headers: { host: `192.168.1.20:${port}` } })
    assert.equal(oldHost.status, 403)
    assert.equal((oldHost.json() as { error: string }).error, 'forbidden_host')
    assert.equal(
      (await request(port, '/api/health', { headers: { host: `192.168.1.30:${port}` } })).status,
      200,
    )
  } finally {
    await server.close()
  }
})

test('an aborted half-sent JSON body rejects instead of hanging the request', async () => {
  const logs: string[] = []
  const calls: { name: string; input: unknown }[] = []
  const { server, port } = await startTestServer({
    handlers: apiHandlers(calls),
    logger: (message) => logs.push(message),
  })
  try {
    await new Promise<void>((resolveSocket) => {
      const socket = connectNet({ host: '127.0.0.1', port }, () => {
        socket.write(
          `POST /api/todo HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"title":"half`,
        )
        setTimeout(() => {
          socket.destroy()
          resolveSocket()
        }, 30)
      })
      socket.on('error', () => resolveSocket())
    })
    await waitUntil(() => logs.some((line) => line.includes('POST /api/todo -> 400')), 'aborted body log')
    assert.equal(calls.length, 0)
    assert.equal((await request(port, '/api/health')).status, 200)
  } finally {
    await server.close()
  }
})

test('LOCAL_ONLY routes return 403 local_only for every method remotely and work on loopback', async () => {
  const paths = [
    '/api/settings',
    '/api/settings/',
    '/api/agent-clis',
    '/api/agent-clis/pi',
    '/api/open',
    '/api/openNode',
    '/api/focus',
    '/api/focus/1',
    '/api/board/open',
    '/api/select-chat',
  ]
  const remoteCalls: { name: string; input: unknown }[] = []
  const remote = await startTestServer({
    handlers: apiHandlers(remoteCalls),
    resolveRemoteAddress: () => '192.168.1.50',
  })
  try {
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const path of paths) {
        const response = await request(remote.port, path, {
          method,
          headers: method === 'GET' || method === 'HEAD' ? undefined : { 'content-type': 'application/json' },
          body: method === 'GET' || method === 'HEAD' ? undefined : '{}',
        })
        assert.equal(response.status, 403, `${method} ${path}`)
        if (method === 'HEAD') {
          assert.equal(response.text, '')
        } else {
          const body = response.json() as { error: string; message: string }
          assert.equal(body.error, 'local_only')
          assert.equal(body.message, '该操作仅支持在本机 Orca 桌面端执行')
        }
      }
    }
    assert.equal(remoteCalls.length, 0)
  } finally {
    await remote.server.close()
  }

  const localCalls: { name: string; input: unknown }[] = []
  const local = await startTestServer({
    handlers: apiHandlers(localCalls),
    resolveRemoteAddress: () => '127.0.0.1',
  })
  try {
    const settings = await request(local.port, '/api/settings')
    assert.equal(settings.status, 200)
    assert.deepEqual(settings.json(), { enableMobileWeb: false, mobileWebPort: 41744 })
    const saved = await request(local.port, '/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: '{"enableMobileWeb":true}',
    })
    assert.equal(saved.status, 200)
    assert.equal(localCalls.at(-1)?.name, 'saveSettings')
    const clis = await request(local.port, '/api/agent-clis')
    assert.equal(clis.status, 200)
    assert.equal(localCalls.at(-1)?.name, 'listAgentClis')
    const extra = await request(local.port, '/api/settings-extra')
    assert.equal(extra.status, 404)
  } finally {
    await local.server.close()
  }
})

test('planMobileListenPort and startMobileWebServer fall back sequentially and release ports on close', async () => {
  assert.deepEqual(planMobileListenPort(41744), [
    41744, 41745, 41746, 41747, 41748, 41749, 41750, 41751, 41752, 41753,
  ])
  assert.equal(planMobileListenPort(80)[0], 41744)
  assert.equal(planMobileListenPort(65533).length, 3)
  assert.deepEqual(planMobileListenPort(65533), [65533, 65534, 65535])
  assert.equal(planMobileListenPort(70000)[0], 41744)

  const occupied = await getFreePort()
  const releaseOccupied = await occupyPort(occupied)
  const server = await startMobileWebServer({ ...baseDeps(), port: occupied })
  try {
    assert.equal(server.port, occupied + 1)
    const health = await request(server.port, '/api/health')
    assert.equal(health.status, 200)
  } finally {
    await server.close()
    await releaseOccupied()
  }

  const reusePort = await getFreePort()
  const first = await startMobileWebServer({ ...baseDeps(), port: reusePort })
  assert.equal(first.port, reusePort)
  await first.close()
  const second = await startMobileWebServer({ ...baseDeps(), port: reusePort })
  try {
    assert.equal(second.port, reusePort)
  } finally {
    await second.close()
  }

  const allOccupied = await occupyConsecutivePorts(10)
  try {
    await assert.rejects(
      () => startMobileWebServer({ ...baseDeps(), port: allOccupied.start }),
      (error: Error) =>
        error.message.includes(`端口 ${allOccupied.start}–${allOccupied.start + 9} 均被占用`) &&
        error.message.includes('请更换端口'),
    )
  } finally {
    await allOccupied.release()
  }
})

/* --- runtime hot toggle / notifications / snapshot -------------------------------- */

type FakeRuntimeState = {
  bots: { id: string; name: string; agent?: string }[]
  chatsByBot: Record<string, { id: string; title: string; lastActivityAt: number; home: boolean; closed: boolean }[]>
  itemsByBot: Record<string, unknown[]>
  worktrees: unknown[]
  workers: unknown[]
  handoffs: HandoffInput[]
}

function runtimeState(): FakeRuntimeState {
  return {
    bots: [{ id: 'bot-orch', name: 'Orch', agent: 'pi' }],
    chatsByBot: {
      'bot-orch': [
        { id: 'chat-root', title: '根任务', lastActivityAt: Date.now() - 1000, home: false, closed: false },
      ],
    },
    itemsByBot: {
      'bot-orch': [
        { uid: 'item-root', number: 1, title: '根 Item', status: 'in_progress', chat: { id: 'chat-root' } },
      ],
    },
    worktrees: [
      { worktreeId: 'bot-home', path: '/repo/bots/orch', repo: 'Bots', branch: '', bot: 'Orch', botHome: true },
    ],
    workers: [],
    handoffs: [],
  }
}

function runtimeCli(target: FakeRuntimeState): OrcaCli {
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  return {
    async botList() {
      return clone(target.bots)
    },
    async repoList() {
      return []
    },
    async botChats(botId) {
      return clone(target.chatsByBot[botId] ?? [])
    },
    async closeChats() {
      return { ok: true, supported: true, chats: [] }
    },
    closeChatsSupported() {
      return true
    },
    async botItems(botId) {
      return clone(target.itemsByBot[botId] ?? []) as never
    },
    async botWork() {
      return []
    },
    async worktreePs() {
      return clone(target.worktrees) as never
    },
    async orchestrationInbox() {
      return []
    },
    async orchestrationWorkerList() {
      return clone(target.workers) as never
    },
    async orchestrationWorkerShow() {
      return null
    },
    async agentList() {
      return []
    },
    async agentRead() {
      return { ok: true, entries: [], limited: false, state: null }
    },
    async agentSend() {
      return { ok: true, requestId: 'req-1', delivery: 'admitted_queued' }
    },
    async agentInstalled() {
      return null
    },
    async terminalListVisualLayouts() {
      return { terminals: [], visualLayouts: [] }
    },
    async gitProbe(path) {
      return { path, isRepo: true, branch: 'main', hasUpstream: true, aheadCount: 0, isDirty: false, changedFiles: [] }
    },
    async readBindings() {
      return []
    },
    async stopWorker() {
      return true
    },
    async releaseWorker() {
      return { ok: true, state: 'released' as const }
    },
    async sendHandoff(input) {
      target.handoffs.push(clone(input))
      return { ok: true, message: '' }
    },
    async openChat() {
      return true
    },
    async switchTerminal() {
      return true
    },
    async openEditor() {
      return true
    },
    botItemsFailedBots() {
      return new Set()
    },
    probeFailures() {
      return { workerList: false, inbox: false, worktreePs: false }
    },
    lastError() {
      return null
    },
  } as unknown as OrcaCli
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitUntil(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(20)
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function settleWorker(worker: TestWorker): Promise<void> {
  await waitUntil(() => worker.host.callsOf('statusBar.update').length >= 2, 'initial snapshot')
}

async function mountRuntime(options: {
  interfaces?: Record<string, unknown>
  hostname?: string
  settings?: Record<string, unknown>
} = {}): Promise<{ worker: TestWorker; runtime: () => WorkerRuntime | null }> {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-mobile-runtime-'))
  const target = runtimeState()
  const host = mockHost({ settings: options.settings ?? {} })
  let runtime: WorkerRuntime | null = null
  const module = {
    default: (orca: OrcaWorkerApi) => {
      runtime = createWorkerRuntime(orca, {
        cli: runtimeCli(target),
        now: () => Date.now(),
        profileStateDbPath: null,
        env: { ORCA_USER_DATA_PATH: root },
        minRefreshGapMs: 0,
        pathPresence: () => 'present',
        mobileInterfaces: (options.interfaces ?? {
          en0: [{ address: '192.168.1.20', family: 'IPv4', internal: false }],
          utun3: [{ address: '100.64.1.2', family: 'IPv4', internal: false }],
        }) as never,
        mobileHostname: options.hostname ?? 'test-mac',
        mobileStaticRoot: FIXTURE,
        mobileLogger: () => undefined,
      } satisfies RuntimeDeps)
    },
    deactivate: () => {
      runtime?.dispose()
      rmSync(root, { recursive: true, force: true })
    },
  }
  const worker = await mountWorker(module, { host })
  return { worker, runtime: () => runtime }
}

function mobileNotes(worker: TestWorker): { title: string; body?: string }[] {
  return (worker.host.callsOf('notifications.show') as { title: string; body?: string }[]).filter((note) =>
    note.title.includes('手机网页版看板'),
  )
}

test('runtime hot-toggles the mobile listener, notifies in three states and rebuilds the snapshot field', async () => {
  const { worker } = await mountRuntime()
  const port = await getFreePort()
  const nextPort = await getFreePort()
  try {
    await settleWorker(worker)
    let snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
    assert.deepEqual(snapshot.mobileWeb, {
      enabled: false,
      listening: false,
      port: null,
      configuredPort: 41744,
      addresses: [],
    })
    assert.equal(mobileNotes(worker).length, 0)

    await worker.request('taskflow.saveSettings', { enableMobileWeb: true, mobileWebPort: port })
    await waitUntil(async () => {
      snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
      return snapshot.mobileWeb.listening === true && snapshot.mobileWeb.port === port
    }, 'mobile listener start')
    assert.equal(snapshot.mobileWeb.enabled, true)
    assert.equal(snapshot.mobileWeb.configuredPort, port)
    assert.equal(snapshot.mobileWeb.error, undefined)
    assert.deepEqual(snapshot.mobileWeb.addresses, [
      { url: `http://100.64.1.2:${port}`, kind: 'tailscale', label: 'utun3' },
      { url: `http://192.168.1.20:${port}`, kind: 'lan', label: 'en0' },
    ])
    assert.ok(Buffer.byteLength(JSON.stringify(snapshot.mobileWeb), 'utf8') < 1024)
    const notesOn = mobileNotes(worker)
    assert.equal(notesOn.length, 1)
    assert.match(notesOn[0]!.title, /手机网页版看板已开启/)
    assert.ok(notesOn[0]!.body?.includes(`http://100.64.1.2:${port}`))

    const health = await request(port, '/api/health')
    assert.equal(health.status, 200)
    assert.deepEqual(health.json(), { ok: true, version: '0.8.0', port })

    await worker.request('taskflow.saveSettings', { mobileWebPort: nextPort })
    await waitUntil(async () => {
      snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
      return snapshot.mobileWeb.port === nextPort
    }, 'mobile listener rebind')
    await assert.rejects(request(port, '/api/health'))
    assert.equal((await request(nextPort, '/api/health')).status, 200)
    assert.equal(mobileNotes(worker).length, 1, 'rebinding does not repeat the on notification')

    await worker.request('taskflow.saveSettings', { enableMobileWeb: false })
    await waitUntil(async () => {
      snapshot = (await worker.request('taskflow.getSnapshot', {})) as Snapshot
      return snapshot.mobileWeb.listening === false
    }, 'mobile listener stop')
    assert.deepEqual(snapshot.mobileWeb, {
      enabled: false,
      listening: false,
      port: null,
      configuredPort: nextPort,
      addresses: [],
    })
    await assert.rejects(request(nextPort, '/api/health'))
    const notesOff = mobileNotes(worker)
    assert.equal(notesOff.length, 2)
    assert.match(notesOff[1]!.title, /手机网页版看板已关闭/)
    // The port is really released: another listener can bind it immediately.
    const reuse = await occupyPort(nextPort)
    await reuse()
  } finally {
    await worker.deactivate()
  }
})

test('runtime reports no-address enablement and falls back when the configured port is occupied', async () => {
  const noAddress = await mountRuntime({ interfaces: {}, hostname: 'test-mac' })
  const portA = await getFreePort()
  try {
    await settleWorker(noAddress.worker)
    await noAddress.worker.request('taskflow.saveSettings', {
      enableMobileWeb: true,
      mobileWebPort: portA,
    })
    await waitUntil(async () => {
      const snapshot = (await noAddress.worker.request('taskflow.getSnapshot', {})) as Snapshot
      return snapshot.mobileWeb.listening === true
    }, 'no-address listener start')
    const snapshot = (await noAddress.worker.request('taskflow.getSnapshot', {})) as Snapshot
    assert.deepEqual(snapshot.mobileWeb.addresses, [])
    assert.equal(JSON.stringify(snapshot.mobileWeb).includes('0.0.0.0'), false)
    const notes = mobileNotes(noAddress.worker)
    assert.equal(notes.length, 1)
    assert.ok(notes[0]!.body?.includes('未检测到可用局域网或 Tailscale 地址，请检查网络'))
  } finally {
    await noAddress.worker.deactivate()
  }

  const fallback = await mountRuntime()
  const occupied = await getFreePort()
  const releaseOccupied = await occupyPort(occupied)
  try {
    await settleWorker(fallback.worker)
    await fallback.worker.request('taskflow.saveSettings', {
      enableMobileWeb: true,
      mobileWebPort: occupied,
    })
    await waitUntil(async () => {
      const snapshot = (await fallback.worker.request('taskflow.getSnapshot', {})) as Snapshot
      return snapshot.mobileWeb.listening === true && snapshot.mobileWeb.port !== null
    }, 'fallback listener start')
    const snapshot = (await fallback.worker.request('taskflow.getSnapshot', {})) as Snapshot
    assert.notEqual(snapshot.mobileWeb.port, occupied)
    assert.ok(
      snapshot.mobileWeb.port! >= occupied + 1 && snapshot.mobileWeb.port! <= occupied + 9,
      `fallback port ${snapshot.mobileWeb.port} follows ${occupied}`,
    )
    assert.equal(snapshot.mobileWeb.addresses[0]?.url.endsWith(`:${snapshot.mobileWeb.port}`), true)
    const health = await request(snapshot.mobileWeb.port!, '/api/health')
    assert.equal(health.status, 200)
    assert.equal((health.json() as { port: number }).port, snapshot.mobileWeb.port)
  } finally {
    await fallback.worker.deactivate()
    await releaseOccupied()
  }
})

// --- #28: 原始头像字节端点、Worker 只读 transcript、needs-you-context 路由 -------------------

test('#28 头像字节端点返回 image/* + ETag + immutable，支持 304，非法 botId 明确拒绝', async () => {
  const calls: { name: string; input: unknown }[] = []
  const png = Buffer.from([65, 66, 67, 68])
  const handlers: MobileWebHandlers = {
    ...apiHandlers(calls),
    getAvatarBytes: (input) => {
      calls.push({ name: 'getAvatarBytes', input })
      if (input.botId === 'bad..id') throw new MobileHttpError(400, 'invalid_bot_id', 'Bot 标识无效')
      const etag = '"fp-1"'
      return {
        status: input.ifNoneMatch === etag ? 304 : 200,
        contentType: 'image/png',
        etag,
        cacheControl: 'public, max-age=31536000, immutable',
        ...(input.ifNoneMatch === etag ? {} : { body: png }),
      }
    },
  }
  const { server, port } = await startTestServer({ handlers })
  try {
    const first = await request(port, '/api/avatar/bot-1?v=fp-1')
    assert.equal(first.status, 200)
    assert.equal(first.headers['content-type'], 'image/png')
    assert.equal(first.headers.etag, '"fp-1"')
    assert.equal(first.headers['cache-control'], 'public, max-age=31536000, immutable')
    assert.equal(first.text, 'ABCD')

    const cached = await request(port, '/api/avatar/bot-1?v=fp-1', { headers: { 'if-none-match': '"fp-1"' } })
    assert.equal(cached.status, 304)
    assert.equal(cached.text, '')
    assert.equal(cached.headers.etag, '"fp-1"')

    const bad = await request(port, '/api/avatar/bad..id')
    assert.equal(bad.status, 400)
    assert.equal((bad.json() as { error: string }).error, 'invalid_bot_id')
  } finally {
    await server.close()
  }
})

test('#28 Worker transcript 对局域网/Tailscale 手机只读开放，拒绝跨站，limit 封顶 100', async () => {
  const calls: { name: string; input: unknown }[] = []
  const handlers: MobileWebHandlers = {
    ...apiHandlers(calls),
    getWorkerTranscript: (input) => {
      calls.push({ name: 'getWorkerTranscript', input })
      return {
        dispatchId: input.dispatchId,
        ownerBotName: 'PM',
        ownerChatId: 'chat-pm',
        status: { state: 'working', active: true },
        entries: [],
        truncated: false,
      }
    },
  }
  const { server, port } = await startTestServer({
    handlers,
    resolveRemoteAddress: () => '192.168.1.50',
  })
  try {
    const ok = await request(port, '/api/worker/ctx-1/transcript?limit=999', {
      headers: { host: `192.168.1.20:${port}` },
    })
    assert.equal(ok.status, 200, 'a non-loopback LAN phone is allowed to read the transcript')
    assert.deepEqual(calls.at(-1), { name: 'getWorkerTranscript', input: { dispatchId: 'ctx-1', limit: 100 } })

    const crossSite = await request(port, '/api/worker/ctx-1/transcript?limit=5', {
      headers: { host: `192.168.1.20:${port}`, 'sec-fetch-site': 'cross-site' },
    })
    assert.equal(crossSite.status, 403)
    assert.equal((crossSite.json() as { error: string }).error, 'forbidden_cross_site')
  } finally {
    await server.close()
  }
})

test('#28 Worker transcript 读取失败时返回清晰中文错误而不崩溃', async () => {
  const handlers: MobileWebHandlers = {
    ...apiHandlers([]),
    getWorkerTranscript: () => {
      throw new MobileHttpError(502, 'worker_read_failed', '读取 Worker 进展失败：找不到该 Worker')
    },
  }
  const { server, port } = await startTestServer({ handlers })
  try {
    const response = await request(port, '/api/worker/missing/transcript')
    assert.equal(response.status, 502)
    const body = response.json() as { error: string; message: string }
    assert.equal(body.error, 'worker_read_failed')
    assert.match(body.message, /读取 Worker 进展失败/)
  } finally {
    await server.close()
  }
})

test('#28 needs-you-context 路由复用注入服务并传递 source / limit', async () => {
  const calls: { name: string; input: unknown }[] = []
  const handlers: MobileWebHandlers = {
    ...apiHandlers(calls),
    getNeedsYouContext: (input) => {
      calls.push({ name: 'getNeedsYouContext', input })
      return { chatId: input.chatId, question: { text: '', decisions: [], imageCount: 0 }, explanation: { source: 'downstream', sourceChatId: input.chatId, entries: [], hasMore: false } }
    },
  }
  const { server, port } = await startTestServer({ handlers })
  try {
    const response = await request(port, '/api/chat/chat-1/needs-you-context?source=downstream&limit=3&decisionId=dec-1')
    assert.equal(response.status, 200)
    assert.deepEqual(calls.at(-1), {
      name: 'getNeedsYouContext',
      input: { chatId: 'chat-1', source: 'downstream', decisionId: 'dec-1', limit: 3 },
    })
  } finally {
    await server.close()
  }
})
