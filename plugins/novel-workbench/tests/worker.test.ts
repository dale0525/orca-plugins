import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { hostError, mountWorker, mockHost, test } from 'orca/testing'
import * as workerModule from '../src/worker.ts'
import { startBridgeServer } from '../src/bridge-server.ts'
import { createServerManager } from '../src/server-manager.ts'
import { pickWorkspaceRoot, resolveConfiguredWorksRoot } from '../src/workspace-detect.ts'
import { keyFingerprint } from '../src/zhuque-key.ts'

const workerOptions = {
  events: ['workspace.changed', 'workspace.removed', 'agent.status.changed'],
  commands: ['novelWorkbench.open', 'novelWorkbench.restartServer', 'novelWorkbench.showStatus'],
  hooks: ['agent.prompt.before'],
}

function workspaceResults(path: string, workspaceId = 'ws-test', hostId = 'local') {
  return {
    'workspace.readContext': {
      workspaceId,
      branch: 'main',
      displayName: 'test',
      terminals: [],
    },
    'workspace.list': {
      workspaces: [{
        id: workspaceId,
        path,
        hostId,
        kind: 'worktree',
        branch: 'main',
        name: 'test',
      }],
      truncated: false,
    },
  }
}

function makeWorksRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  mkdirSync(join(root, 'works'), { recursive: true })
  return root
}

test('a non-workbench window prefers the explicit novelRepoPath over the discovered root', () => {
  const explicit = makeWorksRoot('novel-worker-explicit-')
  const discovered = makeWorksRoot('novel-worker-discovered-')
  const active = makeWorksRoot('novel-worker-active-')
  try {
    assert.equal(
      pickWorkspaceRoot({
        active: null,
        configured: resolveConfiguredWorksRoot({ novelRepoPath: explicit }),
        discovered,
      }),
      explicit,
      'the explicit novelRepoPath must win over the scanned root',
    )
    assert.equal(pickWorkspaceRoot({ active: null, configured: '', discovered }), discovered)
    assert.equal(
      pickWorkspaceRoot({ active: null, configured: join(explicit, 'missing'), discovered }),
      discovered,
      'a stale explicit path must fall through to the discovered root',
    )
    assert.equal(
      pickWorkspaceRoot({
        active: { worksRoot: active, worksRootValid: true },
        configured: explicit,
        discovered,
      }),
      active,
      'the active window still wins',
    )
  } finally {
    rmSync(explicit, { recursive: true, force: true })
    rmSync(discovered, { recursive: true, force: true })
    rmSync(active, { recursive: true, force: true })
  }
})

async function bridgeInfo(worker: { command: (id: string) => Promise<unknown> }, host: ReturnType<typeof mockHost>) {
  const status = await worker.command('novelWorkbench.showStatus') as string
  const url = /^bridge: (http:\/\/\S+)$/m.exec(status)?.[1]
  const token = host.data().storage.bridgeToken as string
  assert.ok(url, status)
  assert.ok(token)
  return { url, token }
}

function requestStatus(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const req = httpRequest({
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: options.method ?? 'GET',
      headers: options.headers,
    }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

function memoryStorage(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = { ...initial }
  return {
    data,
    async get(key: string) {
      return Object.hasOwn(data, key) ? data[key] : null
    },
    async set(key: string, value: unknown) {
      data[key] = value
      return { ok: true }
    },
  }
}

function makeCheckout(prefix: string, gitIsDirectory: boolean) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  mkdirSync(join(root, 'works'), { recursive: true })
  if (gitIsDirectory) mkdirSync(join(root, '.git'), { recursive: true })
  else writeFileSync(join(root, '.git'), 'gitdir: /elsewhere\n')
  mkdirSync(join(root, 'packages', 'server', 'bin'), { recursive: true })
  writeFileSync(join(root, 'packages', 'server', 'bin', 'novel-workbench-server.mjs'), '// stub\n')
  return root
}

type SpawnRecord = { args: string[]; env: NodeJS.ProcessEnv }

function fakeSpawn(records: SpawnRecord[], delayMs = 0) {
  return ((_command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    records.push({ args, env: options.env })
    const child = new EventEmitter() as EventEmitter & {
      pid: number
      stdout: PassThrough
      stderr: PassThrough
      unref: () => void
      kill: () => void
    }
    const index = records.length
    child.pid = 41000 + index
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.unref = () => {}
    child.kill = () => {}
    setTimeout(() => {
      child.stdout.write(`${JSON.stringify({
        event: 'ready',
        url: `http://127.0.0.1:${51000 + index}`,
        port: 51000 + index,
        pid: child.pid,
      })}\n`)
    }, delayMs)
    return child
  }) as never
}

function offlineFetch() {
  return (async () => ({ ok: false })) as unknown as typeof fetch
}

test('a non Novel Workbench workspace hides the status bar', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-m2-other-'))
  const host = mockHost({
    settings: { autoStartServer: false },
    results: workspaceResults(root),
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    const updates = host.callsOf('statusBar.update') as any[]
    assert.ok(updates.some((params) => params?.visible === false))
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
  }
})

test('a non local host hides the status bar even for a Novel Workbench tree', async () => {
  const root = makeWorksRoot('novel-worker-remote-')
  const host = mockHost({
    settings: { autoStartServer: false },
    results: workspaceResults(root, 'ws-remote', 'ssh:build-box'),
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    const updates = host.callsOf('statusBar.update') as any[]
    assert.ok(updates.some((params) => params?.visible === false))
    assert.equal(updates.some((params) => params?.visible === true), false)
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
  }
})

test('a Novel Workbench workspace shows the Novel status item', async () => {
  const root = makeWorksRoot('novel-worker-works-')
  const host = mockHost({
    settings: { autoStartServer: false },
    results: workspaceResults(root),
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    const updates = host.callsOf('statusBar.update') as any[]
    const visible = updates.find((params) => params?.visible === true)
    assert.ok(visible)
    assert.equal(visible.text, 'Novel')
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
  }
})

test('switching to a non Novel Workbench workspace hides the status bar again', async () => {
  const root = makeWorksRoot('novel-worker-works-')
  const other = mkdtempSync(join(tmpdir(), 'dsh-m2-other-'))
  const host = mockHost({
    settings: { autoStartServer: false },
    results: workspaceResults(root),
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    host.respond('workspace.list', {
      workspaces: [{
        id: 'ws-other',
        path: other,
        hostId: 'local',
        kind: 'worktree',
        branch: 'main',
        name: 'other',
      }],
      truncated: false,
    })
    await worker.emit('workspace.changed', {
      context: { workspaceId: 'ws-other', branch: 'main', displayName: 'other', terminals: [] },
    })
    const updates = host.callsOf('statusBar.update') as any[]
    assert.equal(updates.at(-1)?.visible, false)
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})

test('the bridge rejects a wrong token and active-project updates the status bar', async () => {
  const root = makeWorksRoot('novel-worker-bridge-')
  const host = mockHost({
    settings: { autoStartServer: false },
    results: workspaceResults(root),
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    const bridge = await bridgeInfo(worker, host)

    const wrong = await fetch(`${bridge.url}/health`, {
      headers: { 'x-novel-workbench-bridge-token': 'wrong-token' },
    })
    assert.equal(wrong.status, 401)

    const health = await fetch(`${bridge.url}/health`, {
      headers: { 'x-novel-workbench-bridge-token': bridge.token },
    })
    assert.equal(health.status, 200)
    const healthBody = await health.json()
    assert.equal(healthBody.plugin, 'novel-workbench')
    assert.equal(healthBody.dispatchTarget, 'bot')
    assert.equal(healthBody.linkedBotName, '白金网络作家')

    const pushed = await fetch(`${bridge.url}/active-project`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-novel-workbench-bridge-token': bridge.token,
      },
      body: JSON.stringify({
        workspaceId: 'ws-test',
        activeProject: {
          project_id: 'demo-novel',
          path: 'works/demo-novel',
          title: '示例作品',
        },
      }),
    })
    assert.equal(pushed.status, 200)
    const updates = host.callsOf('statusBar.update') as any[]
    assert.equal(updates.at(-1)?.text, 'Novel · 示例作品')
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
  }
})

test('an active project from a Bot window sharing worksRoot updates the works window status bar', async () => {
  const root = makeWorksRoot('novel-worker-shared-')
  const botHome = mkdtempSync(join(tmpdir(), 'novel-worker-bot-'))
  const host = mockHost({
    settings: { autoStartServer: false, novelRepoPath: root, linkedBotName: '白金网络作家' },
    results: workspaceResults(root),
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    const bridge = await bridgeInfo(worker, host)
    host.respond('workspace.list', {
      workspaces: [
        {
          id: 'ws-test',
          path: root,
          hostId: 'local',
          kind: 'worktree',
          branch: 'main',
          name: 'test',
        },
        {
          id: 'folder:bot',
          path: botHome,
          hostId: 'local',
          kind: 'folder',
          name: '白金网络作家',
        },
      ],
      truncated: false,
    })

    const pushed = await fetch(`${bridge.url}/active-project`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-novel-workbench-bridge-token': bridge.token,
      },
      body: JSON.stringify({
        workspaceId: 'folder:bot',
        activeProject: {
          project_id: 'demo-novel',
          path: 'works/demo-novel',
          title: '示例作品',
        },
      }),
    })
    assert.equal(pushed.status, 200)
    const updates = host.callsOf('statusBar.update') as any[]
    assert.equal(updates.at(-1)?.text, 'Novel · 示例作品')
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
    rmSync(botHome, { recursive: true, force: true })
  }
})

test('the bridge enforces Host, method, JSON and body limits', async () => {
  const root = makeWorksRoot('novel-worker-bridge-')
  const host = mockHost({
    settings: { autoStartServer: false },
    results: workspaceResults(root),
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    const bridge = await bridgeInfo(worker, host)
    const auth = { 'x-novel-workbench-bridge-token': bridge.token }

    const forbidden = await requestStatus(`${bridge.url}/health`, {
      headers: { ...auth, host: 'evil.example' },
    })
    assert.equal(forbidden.status, 403)

    const badMethod = await requestStatus(`${bridge.url}/health`, {
      method: 'POST',
      headers: auth,
    })
    assert.equal(badMethod.status, 405)

    const badJson = await requestStatus(`${bridge.url}/dispatch`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: '{not json',
    })
    assert.equal(badJson.status, 400)

    const tooLarge = await requestStatus(`${bridge.url}/dispatch`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: 'x'.repeat(1024 * 1024 + 1),
    })
    assert.equal(tooLarge.status, 413)

    const dispatched = await requestStatus(`${bridge.url}/dispatch`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'chat', prompt: '' }),
    })
    assert.equal(dispatched.status, 200)
    assert.equal(JSON.parse(dispatched.body).fallback, 'clipboard')
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
  }
})

test('server manager starts, adopts, restarts and stops the real M1 server', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-m2-server-'))
  const bridgeToken = 'test-bridge-token'
  const storage = memoryStorage()
  const bridge = await startBridgeServer({
    token: bridgeToken,
    onDispatch: async () => ({ ok: true }),
    onActiveProject: async () => {},
  })
  const options = {
    bridgeUrl: bridge.url,
    bridgeToken,
    getSettings: async () => ({
      defaultPort: 0,
      enableLanReader: false,
      lanReaderPort: 10000,
    }),
    storage,
    log: () => {},
  }
  const manager = createServerManager(options)
  const manager2 = createServerManager(options)
  const workspace = { workspaceId: 'ws-server', path: root }
  let pid: number | null = null
  try {
    mkdirSync(join(root, 'works'), { recursive: true })
    mkdirSync(join(root, '.git'), { recursive: true })

    const first = await manager.ensureServer(workspace)
    pid = first.pid
    assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+$/)
    const health = await fetch(`${first.url}/api/health`).then((response) => response.json())
    assert.equal(health.ok, true)
    assert.equal(realpathSync(health.root), realpathSync(root))
    const bridgeStatus = await fetch(`${first.url}/api/novel/bridge/status`).then((response) => response.json())
    assert.equal(bridgeStatus.connected, true)

    const adopted = await manager2.ensureServer(workspace)
    assert.equal(adopted.adopted, true)
    assert.equal(adopted.pid, first.pid)

    const restarted = await manager2.restartServer(workspace)
    pid = restarted.pid
    assert.notEqual(restarted.pid, first.pid)
    const restartedHealth = await fetch(`${restarted.url}/api/health`).then((response) => response.json())
    assert.equal(restartedHealth.ok, true)
    assert.equal(restartedHealth.pid, restarted.pid)

    const stopped = await manager2.stopForWorkspace(root)
    assert.equal(stopped.stopped, true)
    await new Promise((resolve) => setTimeout(resolve, 250))
    await assert.rejects(fetch(`${restarted.url}/api/health`))
    pid = null
  } finally {
    if (pid) {
      try { process.kill(pid, 'SIGTERM') } catch { /* best effort */ }
    }
    manager.deactivate()
    manager2.deactivate()
    await bridge.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('deactivate leaves a healthy server running', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-m2-deactivate-'))
  const bridgeToken = '{{SECRET_deact1ve}}'
  const bridge = await startBridgeServer({
    token: bridgeToken,
    onDispatch: async () => ({ ok: true }),
    onActiveProject: async () => {},
  })
  const manager = createServerManager({
    bridgeUrl: bridge.url,
    bridgeToken,
    getSettings: async () => ({ defaultPort: 0, enableLanReader: false }),
    storage: memoryStorage(),
    log: () => {},
  })
  const workspace = { workspaceId: 'ws-deactivate', path: root }
  let pid: number | null = null
  try {
    mkdirSync(join(root, 'works'), { recursive: true })
    mkdirSync(join(root, '.git'), { recursive: true })
    const server = await manager.ensureServer(workspace)
    pid = server.pid
    manager.deactivate()
    const health = await fetch(`${server.url}/api/health`).then((response) => response.json())
    assert.equal(health.ok, true)
    assert.equal(health.pid, pid)
    await manager.stopForWorkspace(root)
    pid = null
  } finally {
    if (pid) {
      try { process.kill(pid, 'SIGTERM') } catch { /* best effort */ }
    }
    await bridge.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('concurrent ensureServer calls spawn only once', async () => {
  const root = makeCheckout('dsh-m2-concurrent-', true)
  const records: SpawnRecord[] = []
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: '{{SECRET_concurrent}}',
    getSettings: async () => ({ defaultPort: 0, enableLanReader: false }),
    storage: memoryStorage(),
    log: () => {},
    deps: { spawn: fakeSpawn(records, 20), fetch: offlineFetch() },
  })
  try {
    const [first, second] = await Promise.all([
      manager.ensureServer({ workspaceId: 'ws-c', path: root }),
      manager.ensureServer({ workspaceId: 'ws-c', path: root }),
    ])
    assert.equal(records.length, 1)
    assert.equal(first.pid, second.pid)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('concurrent restartServer calls on one root are serialized', async () => {
  const root = makeCheckout('dsh-m2-restart-serial-', true)
  const records: SpawnRecord[] = []
  let active = 0
  let maxActive = 0
  const spawn = ((_command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    records.push({ args, env: options.env })
    active += 1
    maxActive = Math.max(maxActive, active)
    const index = records.length
    const child = new EventEmitter() as EventEmitter & {
      pid: number
      stdout: PassThrough
      stderr: PassThrough
      unref: () => void
      kill: () => void
    }
    child.pid = 42000 + index
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.unref = () => {}
    child.kill = () => {}
    setTimeout(() => {
      child.stdout.write(`${JSON.stringify({
        event: 'ready',
        url: `http://127.0.0.1:${52000 + index}`,
        port: 52000 + index,
        pid: child.pid,
      })}\n`)
      active -= 1
    }, 30)
    return child
  }) as never
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: '{{SECRET_restartserial}}',
    getSettings: async () => ({ defaultPort: 0, enableLanReader: false }),
    storage: memoryStorage(),
    log: () => {},
    deps: { spawn, fetch: offlineFetch() },
  })
  try {
    const [first, second] = await Promise.all([
      manager.restartServer({ workspaceId: 'ws-serial', path: root }),
      manager.restartServer({ workspaceId: 'ws-serial', path: root }),
    ])
    assert.equal(records.length, 2, 'each restart spawns exactly one server')
    assert.equal(maxActive, 1, 'the two restarts must not spawn at the same time')
    assert.notEqual(first.pid, second.pid)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a stale lock from a different root is cleaned before spawning', async () => {
  const root = makeCheckout('dsh-m2-zombie-', true)
  const records: SpawnRecord[] = []
  const storage = memoryStorage()
  const recordPath = join(root, '.novel-workbench', 'workbench-server.json')
  mkdirSync(join(root, '.novel-workbench'), { recursive: true })
  writeFileSync(recordPath, JSON.stringify({
    port: 4321,
    pid: process.pid,
    url: 'http://127.0.0.1:4321',
    root,
  }))
  const fetchImpl = (async () => ({
    ok: true,
    json: async () => ({ ok: true, root: '/another/checkout', pid: process.pid, port: 4321 }),
  })) as unknown as typeof fetch
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: '{{SECRET_zombie}}',
    getSettings: async () => ({ defaultPort: 0, enableLanReader: false }),
    storage,
    log: () => {},
    deps: { spawn: fakeSpawn(records), fetch: fetchImpl },
  })
  try {
    const server = await manager.ensureServer({ workspaceId: 'ws-z', path: root })
    assert.equal(records.length, 1)
    assert.equal(existsSync(recordPath), false)
    assert.equal(server.adopted, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('restartServer clears a stale lock even when the pid was reused', async () => {
  const root = makeCheckout('dsh-m2-restart-stale-', true)
  const records: SpawnRecord[] = []
  const storage = memoryStorage()
  mkdirSync(join(root, '.novel-workbench'), { recursive: true })
  writeFileSync(join(root, '.novel-workbench', 'workbench-server.json'), JSON.stringify({
    port: 4322,
    pid: process.pid,
    url: 'http://127.0.0.1:4322',
    root,
  }))
  const fetchImpl = (async () => ({
    ok: true,
    json: async () => ({ ok: true, root: '/another/checkout', pid: process.pid, port: 4322 }),
  })) as unknown as typeof fetch
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: '{{SECRET_restart}}',
    getSettings: async () => ({ defaultPort: 0, enableLanReader: false }),
    storage,
    log: () => {},
    deps: { spawn: fakeSpawn(records), fetch: fetchImpl },
  })
  try {
    const server = await manager.restartServer({ workspaceId: 'ws-r', path: root })
    assert.equal(records.length, 1)
    assert.equal(server.adopted, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('enableLanReader is only passed for the main checkout', async () => {
  const mainRoot = makeCheckout('dsh-m2-lan-main-', true)
  const secondaryRoot = makeCheckout('dsh-m2-lan-secondary-', false)
  const records: SpawnRecord[] = []
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: '{{SECRET_lanreader}}',
    getSettings: async () => ({ defaultPort: 0, enableLanReader: true, lanReaderPort: 10001 }),
    storage: memoryStorage(),
    log: () => {},
    deps: { spawn: fakeSpawn(records), fetch: offlineFetch() },
  })
  try {
    await manager.ensureServer({ workspaceId: 'ws-main', path: mainRoot })
    await manager.ensureServer({ workspaceId: 'ws-secondary', path: secondaryRoot })
    assert.equal(records.length, 2)
    const main = records.find((record) => record.args.includes(`--root`) && record.args.includes(realpathSync(mainRoot)))
    const secondary = records.find((record) => record.args.includes(realpathSync(secondaryRoot)))
    assert.ok(main)
    assert.ok(secondary)
    assert.ok(main.args.includes('--lan'))
    assert.deepEqual(main.args.slice(main.args.indexOf('--lan-port'), main.args.indexOf('--lan-port') + 2), ['--lan-port', '10001'])
    assert.equal(secondary.args.includes('--lan'), false)
  } finally {
    rmSync(mainRoot, { recursive: true, force: true })
    rmSync(secondaryRoot, { recursive: true, force: true })
  }
})

test('workspace.removed still recycles a server whose directory is gone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-m2-removed-'))
  const bridgeToken = '{{SECRET_removed}}'
  const storage = memoryStorage()
  const bridge = await startBridgeServer({
    token: bridgeToken,
    onDispatch: async () => ({ ok: true }),
    onActiveProject: async () => {},
  })
  const manager = createServerManager({
    bridgeUrl: bridge.url,
    bridgeToken,
    getSettings: async () => ({ defaultPort: 0, enableLanReader: false }),
    storage,
    log: () => {},
  })
  let pid: number | null = null
  try {
    mkdirSync(join(root, 'works'), { recursive: true })
    mkdirSync(join(root, '.git'), { recursive: true })
    const server = await manager.ensureServer({ workspaceId: 'ws-removed', path: root })
    pid = server.pid
    const unresolved = root
    rmSync(root, { recursive: true, force: true })
    const stopped = await manager.stopForWorkspace(unresolved)
    assert.equal(stopped.stopped, true)
    assert.equal(stopped.pid, pid)
    assert.deepEqual(Object.keys(storage.data.servers as Record<string, unknown>), [])
    pid = null
  } finally {
    if (pid) {
      try { process.kill(pid, 'SIGTERM') } catch { /* best effort */ }
    }
    await bridge.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('a pasted Zhuque key moves into the plugin secrets and the plaintext setting is blanked', async () => {
  const root = makeWorksRoot('novel-worker-zhuque-')
  const host = mockHost({
    settings: { autoStartServer: false, zhuqueApiKey: '  pasted-key  ' },
    results: workspaceResults(root),
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    const data = host.data()
    assert.equal(data.secrets.zhuqueApiKey, 'pasted-key', 'the key is stored encrypted')
    assert.equal(data.settings.zhuqueApiKey, '', 'the plaintext does not stay in the settings')
    assert.deepEqual(host.callsOf('notifications.show'), [], 'a protected keyring needs no warning')
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
  }
})

test('without a keyring the pasted Zhuque key stays in the setting and the writer is warned', async () => {
  const root = makeWorksRoot('novel-worker-zhuque-unprotected-')
  const host = mockHost({
    settings: { autoStartServer: false, zhuqueApiKey: 'pasted-key' },
    results: { ...workspaceResults(root), 'secrets.protection': { status: 'unavailable' } },
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    const data = host.data()
    assert.equal(Object.hasOwn(data.secrets, 'zhuqueApiKey'), false, 'nothing was written without a keyring')
    assert.equal(data.settings.zhuqueApiKey, 'pasted-key', 'the pasted key is not dropped silently')
    const notices = host.callsOf('notifications.show') as any[]
    assert.ok(notices.some((notice) => String(notice?.body).includes('朱雀密钥未保存')))
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
  }
})

test('an unreadable Zhuque secret still adopts the surviving servers, and restarts nothing', async () => {
  const root = makeWorksRoot('novel-worker-zhuque-unreadable-')
  const deadRoot = makeWorksRoot('novel-worker-zhuque-unreadable-dead-')
  const rootKey = realpathSync(root)
  const deadKey = realpathSync(deadRoot)
  const stored = keyFingerprint('the-stored-key')
  // A live pid whose /api/health does not answer: `adopt` cannot verify it and therefore keeps
  // the record exactly as it is, which is what a failed secret read must not disturb.
  const livePid = process.pid
  mkdirSync(join(deadRoot, '.novel-workbench'), { recursive: true })
  writeFileSync(join(deadRoot, '.novel-workbench', 'workbench-server.json'), JSON.stringify({
    root: deadKey,
    url: 'http://127.0.0.1:53601',
    port: 53601,
    pid: 999999,
  }))
  const host = mockHost({
    settings: { autoStartServer: false },
    storage: {
      servers: {
        [rootKey]: {
          root: rootKey,
          path: rootKey,
          workspaceId: 'ws-test',
          url: 'http://127.0.0.1:53600',
          port: 53600,
          pid: livePid,
          keyFingerprint: stored,
        },
        [deadKey]: {
          root: deadKey,
          path: deadKey,
          workspaceId: 'ws-test',
          url: 'http://127.0.0.1:53601',
          port: 53601,
          pid: 999999,
          keyFingerprint: stored,
        },
      },
    },
    results: {
      ...workspaceResults(root),
      'secrets.get': () => { throw hostError('unavailable', 'the keyring is locked') },
    },
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    const servers = host.data().storage.servers as Record<string, any>
    assert.equal(
      servers[rootKey]?.keyFingerprint,
      stored,
      'a failed read must not rewrite the fingerprint as "none" and restart the server',
    )
    assert.equal(servers[rootKey]?.pid, livePid, 'the running record is left exactly as it was')
    assert.equal(
      Object.hasOwn(servers, deadKey),
      false,
      'the dead record was cleaned up, which only an adopt attempt does',
    )
    assert.equal(existsSync(join(deadRoot, '.novel-workbench', 'workbench-server.json')), false)
    assert.deepEqual(Object.keys(servers), [rootKey], 'and no server was spawned on a guessed key')
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
    rmSync(deadRoot, { recursive: true, force: true })
  }
})

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let last: T
  for (;;) {
    last = await read()
    if (done(last)) return last
    if (Date.now() >= deadline) throw new Error('timed out waiting for the worker state')
    await sleepMs(40)
  }
}

function statusPid(status: string): number | null {
  const match = /^server: http:\/\/127\.0\.0\.1:(\d+) \(pid (\d+)\)$/m.exec(status)
  return match ? Number(match[2]) : null
}

function statusUrl(status: string): string | null {
  const match = /^server: (http:\/\/\S+) \(pid \d+\)$/m.exec(status)
  return match ? match[1] : null
}

async function waitForStatus(
  worker: { command: (id: string) => Promise<unknown> },
  done: (status: string) => boolean,
  timeoutMs = 8000,
): Promise<string> {
  return waitFor(async () => String(await worker.command('novelWorkbench.showStatus')), done, timeoutMs)
}

async function waitForNotification(
  host: ReturnType<typeof mockHost>,
  done: (body: string) => boolean,
  timeoutMs = 8000,
): Promise<string> {
  return waitFor(
    async () => (host.callsOf('notifications.show') as any[]).map((call) => String(call?.body ?? '')),
    (bodies) => bodies.some(done),
    timeoutMs,
  ).then((bodies) => bodies.find(done) ?? '')
}

async function stopRecordedServer(root: string): Promise<void> {
  const candidates = [join(root, '.novel-workbench', 'workbench-server.json')]
  try {
    const real = realpathSync(root)
    if (real !== root) candidates.push(join(real, '.novel-workbench', 'workbench-server.json'))
  } catch {
    // The root may already be gone; the direct path is still checked.
  }
  for (const recordPath of candidates) {
    if (!existsSync(recordPath)) continue
    let pid = NaN
    try {
      pid = Number(JSON.parse(readFileSync(recordPath, 'utf8')).pid)
    } catch {
      continue
    }
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      continue
    }
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0)
      } catch {
        break
      }
      await sleepMs(50)
    }
    try {
      process.kill(pid, 0)
      process.kill(pid, 'SIGKILL')
    } catch {
      // Already exited.
    }
  }
}

async function cleanupWorker(
  worker: { deactivate: () => Promise<void> },
  ...roots: string[]
): Promise<void> {
  await worker.deactivate()
  for (const root of roots) await stopRecordedServer(root)
}

function writeFakeOrcaCli(dir: string): string {
  const script = join(dir, 'fake-orca.mjs')
  writeFileSync(script, [
    '#!/usr/bin/env node',
    "import { appendFileSync } from 'node:fs'",
    'const args = process.argv.slice(2)',
    'const log = process.env.FAKE_ORCA_TAB_LOG',
    "if (log) appendFileSync(log, JSON.stringify(args) + '\\n')",
    'const sub = args[1]',
    "const oldOrigin = process.env.FAKE_ORCA_OLD_ORIGIN || ''",
    "const workspaceId = process.env.FAKE_ORCA_WORKSPACE_ID || 'ws-test'",
    "if (sub === 'list') {",
    '  const tabs = []',
    '  if (oldOrigin) {',
    "    tabs.push({ url: oldOrigin + '/?workspace_id=' + workspaceId + '&theme=auto', browserPageId: 'page-old' })",
    "    tabs.push({ url: oldOrigin + '/?workspace_id=ws-other', browserPageId: 'page-other' })",
    "    tabs.push({ url: 'http://127.0.0.1:1/?workspace_id=' + workspaceId, browserPageId: 'page-other-origin' })",
    '  }',
    "  process.stdout.write(JSON.stringify({ ok: true, result: { tabs } }))",
    "} else if (sub === 'create') {",
    "  process.stdout.write(JSON.stringify({ ok: true, result: { browserPageId: 'page-new' } }))",
    "} else if (sub === 'switch') {",
    "  process.stdout.write(JSON.stringify({ ok: true, result: {} }))",
    "} else if (sub === 'close') {",
    "  process.stdout.write(JSON.stringify({ ok: true, result: {} }))",
    '} else {',
    "  process.stdout.write(JSON.stringify({ ok: true, result: {} }))",
    '}',
    '',
  ].join('\n'), { mode: 0o755 })
  return script
}

function readTabCalls(logPath: string): string[][] {
  if (!existsSync(logPath)) return []
  return readFileSync(logPath, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as string[])
}

async function withFakeOrcaCli<T>(fn: (logPath: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'novel-fake-orca-'))
  const cliPath = writeFakeOrcaCli(dir)
  const logPath = join(dir, 'calls.log')
  const previous = {
    cli: process.env.ORCA_CLI_COMMAND,
    log: process.env.FAKE_ORCA_TAB_LOG,
    origin: process.env.FAKE_ORCA_OLD_ORIGIN,
    workspace: process.env.FAKE_ORCA_WORKSPACE_ID,
  }
  process.env.ORCA_CLI_COMMAND = cliPath
  process.env.FAKE_ORCA_TAB_LOG = logPath
  process.env.FAKE_ORCA_WORKSPACE_ID = 'ws-test'
  delete process.env.FAKE_ORCA_OLD_ORIGIN
  try {
    return await fn(logPath)
  } finally {
    if (previous.cli === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = previous.cli
    if (previous.log === undefined) delete process.env.FAKE_ORCA_TAB_LOG
    else process.env.FAKE_ORCA_TAB_LOG = previous.log
    if (previous.origin === undefined) delete process.env.FAKE_ORCA_OLD_ORIGIN
    else process.env.FAKE_ORCA_OLD_ORIGIN = previous.origin
    if (previous.workspace === undefined) delete process.env.FAKE_ORCA_WORKSPACE_ID
    else process.env.FAKE_ORCA_WORKSPACE_ID = previous.workspace
    rmSync(dir, { recursive: true, force: true })
  }
}

function freePort(): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '0.0.0.0', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        server.close(() => reject(new Error('no TCP address')))
        return
      }
      const port = address.port
      server.close(() => resolvePromise(port))
    })
  })
}

async function spawnArgsFor(root: string, settings: Record<string, any>): Promise<string[]> {
  const records: SpawnRecord[] = []
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: '{{SECRET_lanargs}}',
    getSettings: async () => settings,
    storage: memoryStorage(),
    log: () => {},
    deps: { spawn: fakeSpawn(records), fetch: offlineFetch() },
  })
  try {
    await manager.ensureServer({ workspaceId: 'ws-args', path: root })
    assert.equal(records.length, 1)
    return records[0].args
  } finally {
    manager.deactivate()
  }
}

test('enableLanAccess chooses lanAccessPort (default 10001), falls back safely, and keeps worktrees random', async () => {
  const mainRoot = makeCheckout('dsh-lan-args-main-', true)
  const worktreeRoot = makeCheckout('dsh-lan-args-wt-', false)
  try {
    const mainDefault = await spawnArgsFor(mainRoot, { defaultPort: 0, enableLanAccess: true })
    assert.equal(mainDefault[mainDefault.indexOf('--port') + 1], '10001')
    assert.ok(mainDefault.includes('--lan-access'))
    assert.ok(mainDefault.includes('--port-auto-increment'))

    const mainCustom = await spawnArgsFor(mainRoot, {
      defaultPort: 4567,
      enableLanAccess: true,
      lanAccessPort: 12345,
    })
    assert.equal(mainCustom[mainCustom.indexOf('--port') + 1], '12345', 'lanAccessPort wins while LAN access is on')
    assert.ok(mainCustom.includes('--lan-access'))
    assert.ok(mainCustom.includes('--port-auto-increment'))

    for (const invalid of [0, -1, 80, 70000, 'not-a-port']) {
      const fallback = await spawnArgsFor(mainRoot, { defaultPort: 0, enableLanAccess: true, lanAccessPort: invalid })
      assert.equal(
        fallback[fallback.indexOf('--port') + 1],
        '10001',
        `invalid lanAccessPort ${String(invalid)} falls back to 10001`,
      )
    }

    const worktreeDefault = await spawnArgsFor(worktreeRoot, { defaultPort: 0, enableLanAccess: true })
    assert.equal(worktreeDefault[worktreeDefault.indexOf('--port') + 1], '0')
    assert.ok(worktreeDefault.includes('--lan-access'))
    assert.equal(worktreeDefault.includes('--port-auto-increment'), false)

    const worktreeFixed = await spawnArgsFor(worktreeRoot, {
      defaultPort: 4567,
      enableLanAccess: true,
      lanAccessPort: 12345,
    })
    assert.equal(worktreeFixed[worktreeFixed.indexOf('--port') + 1], '0')
    assert.ok(worktreeFixed.includes('--lan-access'))
    assert.equal(worktreeFixed.includes('--port-auto-increment'), false)

    const offOmitted = await spawnArgsFor(mainRoot, { defaultPort: 0 })
    const offFalse = await spawnArgsFor(mainRoot, { defaultPort: 0, enableLanAccess: false })
    assert.deepEqual(offFalse, offOmitted, 'the off state must keep the exact previous args')
    assert.equal(offFalse.includes('--lan-access'), false)
    assert.equal(offFalse.includes('--port-auto-increment'), false)
    assert.equal(offFalse[offFalse.indexOf('--port') + 1], '0')

    const offFixed = await spawnArgsFor(mainRoot, {
      defaultPort: 4567,
      enableLanAccess: false,
      lanAccessPort: 12345,
    })
    assert.equal(offFixed[offFixed.indexOf('--port') + 1], '4567', 'LAN off keeps the defaultPort logic')
    assert.equal(offFixed.includes('--port-auto-increment'), false)
  } finally {
    rmSync(mainRoot, { recursive: true, force: true })
    rmSync(worktreeRoot, { recursive: true, force: true })
  }
})

test('enableLanAccess and enableLanReader use 10001 and 10000 by default without colliding', async () => {
  const mainRoot = makeCheckout('dsh-lan-reader-args-main-', true)
  try {
    const args = await spawnArgsFor(mainRoot, {
      defaultPort: 0,
      enableLanAccess: true,
      enableLanReader: true,
    })
    assert.equal(args[args.indexOf('--port') + 1], '10001')
    assert.deepEqual(args.slice(args.indexOf('--lan-port'), args.indexOf('--lan-port') + 2), ['--lan-port', '10000'])
    assert.ok(args.includes('--lan'))
    assert.ok(args.includes('--lan-access'))
    assert.ok(args.includes('--port-auto-increment'))
  } finally {
    rmSync(mainRoot, { recursive: true, force: true })
  }
})

test('the server state records the LAN fields the ready line reports', async () => {
  const root = makeCheckout('dsh-lan-state-', true)
  const fakeSpawn = (() => {
    const child = new EventEmitter() as EventEmitter & {
      pid: number
      stdout: PassThrough
      stderr: PassThrough
      unref: () => void
      kill: () => void
    }
    child.pid = 47000
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.unref = () => {}
    child.kill = () => {}
    setTimeout(() => {
      child.stdout.write(`${JSON.stringify({
        event: 'ready',
        url: 'http://127.0.0.1:10001',
        port: 10001,
        pid: child.pid,
        lanEnabled: true,
        lanUrls: ['http://192.168.1.9:10001'],
      })}\n`)
    }, 0)
    return child
  }) as never
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: '{{SECRET_lanstate}}',
    getSettings: async () => ({ defaultPort: 0, enableLanAccess: true }),
    storage: memoryStorage(),
    log: () => {},
    deps: { spawn: fakeSpawn, fetch: offlineFetch() },
  })
  try {
    const state = await manager.ensureServer({ workspaceId: 'ws-state', path: root })
    assert.equal(state.lanEnabled, true)
    assert.deepEqual(state.lanUrls, ['http://192.168.1.9:10001'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the LAN notification and status lines cover all three states', () => {
  assert.equal(
    workerModule.lanAccessNotification(true, ['http://192.168.1.5:10001', 'http://10.0.0.2:10001']),
    '已开启局域网访问：http://192.168.1.5:10001, http://10.0.0.2:10001',
  )
  assert.equal(
    workerModule.lanAccessNotification(true, []),
    '已开启局域网访问，但未检测到可用局域网地址，请检查网络连接',
  )
  assert.equal(workerModule.lanAccessNotification(false, []), '已关闭局域网访问，已恢复仅本机访问')
  assert.equal(
    workerModule.lanPortChangeNotification(['http://192.168.1.5:10001']),
    '局域网访问端口已更新：http://192.168.1.5:10001',
  )
  assert.equal(
    workerModule.lanPortChangeNotification([]),
    '局域网访问端口已更新，但未检测到可用局域网地址，请检查网络连接',
  )

  assert.equal(workerModule.lanStatusLine(null), 'lan: 未开启')
  assert.equal(workerModule.lanStatusLine({ lanEnabled: false, lanUrls: [] }), 'lan: 未开启')
  assert.equal(
    workerModule.lanStatusLine({ lanEnabled: true, lanUrls: ['http://192.168.1.5:10001'] }),
    'lan: http://192.168.1.5:10001',
  )
  assert.equal(
    workerModule.lanStatusLine({ lanEnabled: true, lanUrls: [] }),
    'lan: 未检测到可用局域网地址，请检查网络连接',
  )
})

test('selectLanUrls prefers the main checkout and falls back to the active workspace', () => {
  const mainRoot = makeCheckout('novel-worker-lan-pick-main-', true)
  const worktreeRoot = makeCheckout('novel-worker-lan-pick-wt-', false)
  try {
    assert.deepEqual(
      workerModule.selectLanUrls([
        { workspaceId: 'ws-wt', rootKey: worktreeRoot, port: 41001, lanUrls: ['http://10.0.0.9:41001'] },
        { workspaceId: 'ws-main', rootKey: mainRoot, port: 10001, lanUrls: ['http://10.0.0.9:10001'] },
      ], 'ws-wt'),
      ['http://10.0.0.9:10001'],
      'the main checkout wins over a worktree random port',
    )
    assert.deepEqual(
      workerModule.selectLanUrls([
        { workspaceId: 'ws-a', rootKey: worktreeRoot, port: 41001, lanUrls: ['http://10.0.0.9:41001'] },
        { workspaceId: 'ws-b', rootKey: worktreeRoot, port: 41002, lanUrls: ['http://10.0.0.9:41002'] },
      ], 'ws-b'),
      ['http://10.0.0.9:41002'],
      'without a main checkout the active workspace is shown',
    )
    assert.equal(workerModule.selectLanUrls([
      { workspaceId: 'ws-a', rootKey: worktreeRoot, port: 41001, lanUrls: [] },
    ], 'ws-a'), null)
  } finally {
    rmSync(mainRoot, { recursive: true, force: true })
    rmSync(worktreeRoot, { recursive: true, force: true })
  }
})

test('showStatus reads the live LAN fields from /api/health in all three states', async () => {
  const root = makeWorksRoot('novel-worker-lan-status-')
  const rootKey = realpathSync(root)
  const lanState = { lanEnabled: false, lanUrls: [] as string[] }
  const server = createServer((req, res) => {
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    if (req.url === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        ok: true,
        workspaceId: 'ws-test',
        port,
        url: `http://127.0.0.1:${port}`,
        pid: 987654,
        root: rootKey,
        lanEnabled: lanState.lanEnabled,
        lanUrls: lanState.lanUrls,
      }))
      return
    }
    if (req.url === '/api/novel/bridge/register' && req.method === 'POST') {
      req.resume()
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, connected: true }))
      })
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address() as { port: number }
  const url = `http://127.0.0.1:${address.port}`
  const host = mockHost({
    settings: { autoStartServer: false },
    storage: {
      servers: {
        [rootKey]: {
          root: rootKey,
          path: rootKey,
          workspaceId: 'ws-test',
          url,
          port: address.port,
          pid: 987654,
          keyFingerprint: 'none',
        },
      },
    },
    results: workspaceResults(rootKey),
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    const off = await worker.command('novelWorkbench.showStatus') as string
    assert.match(off, /^lan: 未开启$/m)

    lanState.lanEnabled = true
    lanState.lanUrls = ['http://192.168.1.20:4173']
    const on = await worker.command('novelWorkbench.showStatus') as string
    assert.match(on, /^lan: http:\/\/192\.168\.1\.20:4173$/m)

    lanState.lanUrls = []
    const empty = await worker.command('novelWorkbench.showStatus') as string
    assert.match(empty, /^lan: 未检测到可用局域网地址，请检查网络连接$/m)
  } finally {
    await cleanupWorker(worker, root)
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
})

test('switching enableLanAccess on restarts the running server, opens a tab and closes the stale one', async () => {
  const root = makeWorksRoot('novel-worker-lan-restart-')
  await withFakeOrcaCli(async (logPath) => {
    const host = mockHost({
      settings: { autoStartServer: true },
      results: workspaceResults(root),
    })
    const worker = await mountWorker(workerModule, { host, ...workerOptions })
    try {
      const before = await waitForStatus(worker, (status) => statusPid(status) !== null)
      const oldUrl = statusUrl(before)
      const oldPid = statusPid(before)
      assert.ok(oldUrl && oldPid)
      process.env.FAKE_ORCA_OLD_ORIGIN = new URL(oldUrl).origin

      await (host as any).worker.call('settings.set', { key: 'enableLanAccess', value: true })
      const enabledBody = await waitForNotification(host, (body) => body.startsWith('已开启局域网访问'))
      assert.ok(
        enabledBody.startsWith('已开启局域网访问：') || enabledBody.includes('未检测到可用局域网地址'),
        enabledBody,
      )
      const after = await waitForStatus(worker, (status) => statusPid(status) !== null && statusPid(status) !== oldPid)
      assert.match(after, /^lan: (?!未开启).+$/m)

      const calls = readTabCalls(logPath)
      assert.ok(calls.some((args) => args[1] === 'create'), 'a new tab is created when the origin changes')
      const closes = calls.filter((args) => args[1] === 'close')
      assert.ok(closes.some((args) => args.includes('page-old')), 'the stale old-origin tab is closed')
      assert.equal(closes.some((args) => args.includes('page-other')), false)
      assert.equal(closes.some((args) => args.includes('page-other-origin')), false)

      await (host as any).worker.call('settings.set', { key: 'enableLanAccess', value: false })
      await waitForNotification(host, (body) => body === '已关闭局域网访问，已恢复仅本机访问')
      const disabled = await waitForStatus(worker, (status) => statusPid(status) !== null && statusPid(status) !== statusPid(after))
      assert.match(disabled, /^lan: 未开启$/m)
    } finally {
      await cleanupWorker(worker, root)
      rmSync(root, { recursive: true, force: true })
    }
  })
})

test('switching enableLanAccess keeps the same origin and reuses the tab when the port is fixed', async () => {
  const root = makeWorksRoot('novel-worker-lan-reuse-')
  mkdirSync(join(root, '.git'), { recursive: true })
  const fixedPort = await freePort()
  await withFakeOrcaCli(async (logPath) => {
    const host = mockHost({
      settings: { autoStartServer: true, defaultPort: fixedPort, lanAccessPort: fixedPort },
      results: workspaceResults(root),
    })
    const worker = await mountWorker(workerModule, { host, ...workerOptions })
    try {
      const before = await waitForStatus(worker, (status) => statusPid(status) !== null)
      const oldUrl = statusUrl(before)
      const oldPid = statusPid(before)
      assert.equal(oldUrl, `http://127.0.0.1:${fixedPort}`)
      assert.ok(oldPid)
      process.env.FAKE_ORCA_OLD_ORIGIN = new URL(oldUrl).origin

      await (host as any).worker.call('settings.set', { key: 'enableLanAccess', value: true })
      await waitForNotification(host, (body) => body.startsWith('已开启局域网访问'))
      const after = await waitForStatus(worker, (status) => statusPid(status) !== null && statusPid(status) !== oldPid)
      assert.equal(statusUrl(after), oldUrl, 'the fixed port keeps the same origin')

      const calls = readTabCalls(logPath)
      assert.equal(calls.some((args) => args[1] === 'create'), false)
      assert.ok(calls.some((args) => args[1] === 'switch' && args.includes('page-old')))
      assert.equal(calls.some((args) => args[1] === 'close'), false)
    } finally {
      await cleanupWorker(worker, root)
      rmSync(root, { recursive: true, force: true })
    }
  })
})

test('switching enableLanAccess with no running server does not fail and reports the saved-for-later state', async () => {
  const root = makeWorksRoot('novel-worker-lan-idle-')
  const host = mockHost({
    settings: { autoStartServer: false },
    results: workspaceResults(root),
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    await (host as any).worker.call('settings.set', { key: 'enableLanAccess', value: true })
    await waitForNotification(host, (body) => body === '设置已保存，工作台服务启动后生效')
    await (host as any).worker.call('settings.set', { key: 'enableLanAccess', value: false })
    await waitForNotification(host, (body) => body === '已关闭局域网访问，已恢复仅本机访问')
    const status = await worker.command('novelWorkbench.showStatus') as string
    assert.match(status, /^server: 未运行$/m)
    assert.match(status, /^lan: 未开启$/m)
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
  }
})

test('other settings changes do not restart the running server', async () => {
  const root = makeWorksRoot('novel-worker-lan-other-')
  const host = mockHost({
    settings: { autoStartServer: true },
    results: workspaceResults(root),
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    const before = await waitForStatus(worker, (status) => statusPid(status) !== null)
    const oldPid = statusPid(before)
    const noticesBefore = (host.callsOf('notifications.show') as any[]).length
    await (host as any).worker.call('settings.set', { key: 'enableLanReader', value: true })
    await (host as any).worker.call('settings.set', { key: 'splitDirection', value: 'left' })
    await sleepMs(400)
    const after = await worker.command('novelWorkbench.showStatus') as string
    assert.equal(statusPid(after), oldPid, 'unrelated settings must not restart the server')
    assert.equal((host.callsOf('notifications.show') as any[]).length, noticesBefore)
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
  }
})

test('changing lanAccessPort while LAN access is on restarts the server, closes the stale tab and notifies the new URL', async () => {
  const root = makeWorksRoot('novel-worker-lan-port-change-')
  mkdirSync(join(root, '.git'), { recursive: true })
  const firstPort = await freePort()
  let secondPort = await freePort()
  while (secondPort === firstPort) secondPort = await freePort()
  await withFakeOrcaCli(async (logPath) => {
    const host = mockHost({
      settings: { autoStartServer: true, enableLanAccess: true, lanAccessPort: firstPort },
      results: workspaceResults(root),
    })
    const worker = await mountWorker(workerModule, { host, ...workerOptions })
    try {
      const before = await waitForStatus(worker, (status) => statusPid(status) !== null)
      const oldUrl = statusUrl(before)
      const oldPid = statusPid(before)
      assert.equal(oldUrl, `http://127.0.0.1:${firstPort}`)
      assert.ok(oldPid)
      process.env.FAKE_ORCA_OLD_ORIGIN = new URL(oldUrl).origin

      await (host as any).worker.call('settings.set', { key: 'lanAccessPort', value: secondPort })
      const body = await waitForNotification(host, (text) => text.startsWith('局域网访问端口已更新'))
      assert.ok(
        body.includes(`:${secondPort}`) || body.includes('未检测到可用局域网地址'),
        body,
      )
      const after = await waitForStatus(worker, (status) => statusPid(status) !== null && statusPid(status) !== oldPid)
      assert.equal(statusUrl(after), `http://127.0.0.1:${secondPort}`)
      assert.match(after, new RegExp(`^lan: .*:${secondPort}`, 'm'))

      const calls = readTabCalls(logPath)
      assert.ok(calls.some((args) => args[1] === 'create'), 'a new tab is created for the new port')
      const closes = calls.filter((args) => args[1] === 'close')
      assert.ok(closes.some((args) => args.includes('page-old')), 'the stale old-port tab is closed')
      assert.equal(closes.some((args) => args.includes('page-other')), false)
      assert.equal(closes.some((args) => args.includes('page-other-origin')), false)
    } finally {
      await cleanupWorker(worker, root)
      rmSync(root, { recursive: true, force: true })
    }
  })
})

test('changing lanAccessPort while LAN access is off saves the setting without restarting', async () => {
  const root = makeWorksRoot('novel-worker-lan-port-off-')
  mkdirSync(join(root, '.git'), { recursive: true })
  const fixedPort = await freePort()
  const host = mockHost({
    settings: {
      autoStartServer: true,
      enableLanAccess: false,
      defaultPort: fixedPort,
      lanAccessPort: 10001,
    },
    results: workspaceResults(root),
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    const before = await waitForStatus(worker, (status) => statusPid(status) !== null)
    const oldPid = statusPid(before)
    assert.equal(statusUrl(before), `http://127.0.0.1:${fixedPort}`, 'LAN off keeps using defaultPort')
    const noticesBefore = (host.callsOf('notifications.show') as any[]).length
    await (host as any).worker.call('settings.set', { key: 'lanAccessPort', value: 12345 })
    await sleepMs(400)
    const after = await worker.command('novelWorkbench.showStatus') as string
    assert.equal(statusPid(after), oldPid, 'LAN off must not restart on a port change')
    assert.equal((host.callsOf('notifications.show') as any[]).length, noticesBefore)
    assert.equal((host.data().settings as Record<string, unknown>).lanAccessPort, 12345, 'the setting is still saved')
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
  }
})

test('changing lanAccessPort only restarts the main checkout and leaves worktrees untouched', async () => {
  const mainRoot = makeWorksRoot('novel-worker-lan-port-main-')
  const worktreeRoot = makeWorksRoot('novel-worker-lan-port-wt-')
  mkdirSync(join(mainRoot, '.git'), { recursive: true })
  writeFileSync(join(worktreeRoot, '.git'), 'gitdir: /elsewhere\n')
  const firstPort = await freePort()
  let secondPort = await freePort()
  while (secondPort === firstPort) secondPort = await freePort()
  await withFakeOrcaCli(async (logPath) => {
    const host = mockHost({
      settings: { autoStartServer: true, enableLanAccess: true, lanAccessPort: firstPort },
      results: {
        'workspace.readContext': {
          workspaceId: 'ws-main',
          branch: 'main',
          displayName: 'main',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            { id: 'ws-main', path: mainRoot, hostId: 'local', kind: 'worktree', branch: 'main', name: 'main' },
            { id: 'ws-wt', path: worktreeRoot, hostId: 'local', kind: 'worktree', branch: 'wt', name: 'wt' },
          ],
          truncated: false,
        },
      },
    })
    const worker = await mountWorker(workerModule, { host, ...workerOptions })
    try {
      await waitForStatus(worker, (status) => statusPid(status) !== null)
      await worker.emit('workspace.changed', {
        context: { workspaceId: 'ws-wt', branch: 'wt', displayName: 'wt', terminals: [] },
      })
      const mainKey = realpathSync(mainRoot)
      const wtKey = realpathSync(worktreeRoot)
      const servers = await waitFor(
        async () => host.data().storage.servers as Record<string, any>,
        (all) => Boolean(all?.[mainKey]?.pid && all?.[wtKey]?.pid),
      )
      const mainPidBefore = servers[mainKey].pid
      const wtPidBefore = servers[wtKey].pid
      const wtPortBefore = servers[wtKey].port
      await (host as any).worker.call('settings.set', { key: 'lanAccessPort', value: secondPort })
      await waitForNotification(host, (text) => text.startsWith('局域网访问端口已更新'))
      const updated = await waitFor(
        async () => host.data().storage.servers as Record<string, any>,
        (all) => all?.[mainKey]?.pid !== mainPidBefore,
      )
      assert.equal(updated[mainKey].port, secondPort)
      assert.equal(updated[wtKey].pid, wtPidBefore, 'the worktree server must not be restarted')
      assert.equal(updated[wtKey].port, wtPortBefore, 'the worktree keeps its random port')
      const calls = readTabCalls(logPath)
      assert.equal(
        calls.some((args) => args.includes(`path:${worktreeRoot}`)),
        false,
        'no tab action may touch the worktree window',
      )
    } finally {
      await cleanupWorker(worker, mainRoot, worktreeRoot)
      rmSync(mainRoot, { recursive: true, force: true })
      rmSync(worktreeRoot, { recursive: true, force: true })
    }
  })
})

test('rapid lanAccessPort changes are coalesced into one final restart without error notices', async () => {
  const root = makeWorksRoot('novel-worker-lan-port-rapid-')
  mkdirSync(join(root, '.git'), { recursive: true })
  const firstPort = await freePort()
  let secondPort = await freePort()
  while (secondPort === firstPort) secondPort = await freePort()
  let thirdPort = await freePort()
  while (thirdPort === firstPort || thirdPort === secondPort) thirdPort = await freePort()
  await withFakeOrcaCli(async () => {
    const host = mockHost({
      settings: { autoStartServer: true, enableLanAccess: true, lanAccessPort: firstPort },
      results: workspaceResults(root),
    })
    const worker = await mountWorker(workerModule, { host, ...workerOptions })
    try {
      const before = await waitForStatus(worker, (status) => statusPid(status) !== null)
      const oldPid = statusPid(before)
      assert.equal(statusUrl(before), `http://127.0.0.1:${firstPort}`)

      await Promise.all([
        (host as any).worker.call('settings.set', { key: 'lanAccessPort', value: secondPort }),
        (host as any).worker.call('settings.set', { key: 'lanAccessPort', value: thirdPort }),
      ])

      const body = await waitForNotification(host, (text) => text.startsWith('局域网访问端口已更新'))
      assert.ok(body.includes(`:${thirdPort}`) || body.includes('未检测到可用局域网地址'), body)
      const after = await waitForStatus(worker, (status) => statusPid(status) !== null && statusPid(status) !== oldPid)
      assert.equal(statusUrl(after), `http://127.0.0.1:${thirdPort}`)
      await sleepMs(200)

      const bodies = (host.callsOf('notifications.show') as any[]).map((call) => String(call?.body ?? ''))
      assert.equal(
        bodies.filter((text) => text.startsWith('局域网访问端口已更新')).length,
        1,
        `expected one port-change notification: ${bodies.join(' | ')}`,
      )
      assert.equal(
        bodies.some((text) => text.includes('重启失败')),
        false,
        `no restart errors: ${bodies.join(' | ')}`,
      )
    } finally {
      await cleanupWorker(worker, root)
      rmSync(root, { recursive: true, force: true })
    }
  })
})

test('enabling LAN access and setting lanAccessPort together restarts once on the new port', async () => {
  const root = makeWorksRoot('novel-worker-lan-both-')
  mkdirSync(join(root, '.git'), { recursive: true })
  const targetPort = await freePort()
  await withFakeOrcaCli(async () => {
    const host = mockHost({
      settings: { autoStartServer: true, enableLanAccess: false },
      results: workspaceResults(root),
    })
    const worker = await mountWorker(workerModule, { host, ...workerOptions })
    try {
      const before = await waitForStatus(worker, (status) => statusPid(status) !== null)
      const oldPid = statusPid(before)
      assert.ok(oldPid)

      await Promise.all([
        (host as any).worker.call('settings.set', { key: 'enableLanAccess', value: true }),
        (host as any).worker.call('settings.set', { key: 'lanAccessPort', value: targetPort }),
      ])

      const body = await waitForNotification(host, (text) => text.startsWith('已开启局域网访问'))
      assert.ok(body.includes(`:${targetPort}`) || body.includes('未检测到可用局域网地址'), body)
      const after = await waitForStatus(worker, (status) => statusPid(status) !== null && statusPid(status) !== oldPid)
      assert.equal(statusUrl(after), `http://127.0.0.1:${targetPort}`)
      assert.match(after, /^lan: (?!未开启).+$/m)
      await sleepMs(200)

      const bodies = (host.callsOf('notifications.show') as any[]).map((call) => String(call?.body ?? ''))
      assert.equal(
        bodies.filter((text) => text.startsWith('已开启局域网访问')).length,
        1,
        `expected one enable notification: ${bodies.join(' | ')}`,
      )
      assert.equal(
        bodies.some((text) => text.startsWith('局域网访问端口已更新')),
        false,
        `the combined change must not emit a second port-change notification: ${bodies.join(' | ')}`,
      )
      assert.equal(
        bodies.some((text) => text.includes('重启失败')),
        false,
        `no restart errors: ${bodies.join(' | ')}`,
      )
    } finally {
      await cleanupWorker(worker, root)
      rmSync(root, { recursive: true, force: true })
    }
  })
})

test('invalid lanAccessPort falls back to 10001 when LAN access is on', async () => {
  const root = makeWorksRoot('novel-worker-lan-invalid-')
  mkdirSync(join(root, '.git'), { recursive: true })
  const host = mockHost({
    settings: { autoStartServer: true, enableLanAccess: true, lanAccessPort: 70000 },
    results: workspaceResults(root),
  })
  const worker = await mountWorker(workerModule, { host, ...workerOptions })
  try {
    const status = await waitForStatus(worker, (text) => statusPid(text) !== null)
    const port = Number(new URL(statusUrl(status) as string).port)
    assert.ok(port >= 10001 && port <= 10010, `fallback should start at 10001, got ${port}`)
  } finally {
    await cleanupWorker(worker, root)
    rmSync(root, { recursive: true, force: true })
  }
})

test('rapid enableLanAccess toggles are coalesced into one final restart without error notices', async () => {
  const root = makeWorksRoot('novel-worker-lan-rapid-')
  await withFakeOrcaCli(async () => {
    const host = mockHost({
      settings: { autoStartServer: true },
      results: workspaceResults(root),
    })
    const worker = await mountWorker(workerModule, { host, ...workerOptions })
    try {
      const before = await waitForStatus(worker, (status) => statusPid(status) !== null)
      const oldPid = statusPid(before)
      const oldUrl = statusUrl(before)
      assert.ok(oldUrl)
      process.env.FAKE_ORCA_OLD_ORIGIN = new URL(oldUrl).origin

      await Promise.all([
        (host as any).worker.call('settings.set', { key: 'enableLanAccess', value: true }),
        (host as any).worker.call('settings.set', { key: 'enableLanAccess', value: false }),
        (host as any).worker.call('settings.set', { key: 'enableLanAccess', value: true }),
      ])

      await waitForNotification(host, (body) => body.startsWith('已开启局域网访问'))
      const after = await waitForStatus(worker, (status) => statusPid(status) !== null && statusPid(status) !== oldPid)
      assert.match(after, /^lan: (?!未开启).+$/m)
      await sleepMs(200)

      const bodies = (host.callsOf('notifications.show') as any[]).map((call) => String(call?.body ?? ''))
      assert.equal(
        bodies.filter((body) => body.startsWith('已开启局域网访问')).length,
        1,
        `expected one on-notification: ${bodies.join(' | ')}`,
      )
      assert.equal(
        bodies.some((body) => body.startsWith('已关闭局域网访问')),
        false,
        `the intermediate off must be merged away: ${bodies.join(' | ')}`,
      )
      assert.equal(
        bodies.some((body) => body.includes('重启失败')),
        false,
        `no restart errors: ${bodies.join(' | ')}`,
      )
    } finally {
      await cleanupWorker(worker, root)
      rmSync(root, { recursive: true, force: true })
    }
  })
})
