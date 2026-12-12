import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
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
    await worker.deactivate()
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
    await worker.deactivate()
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
    await worker.deactivate()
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
    await worker.deactivate()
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
    await worker.deactivate()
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
    await worker.deactivate()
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
    await worker.deactivate()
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
    await worker.deactivate()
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
    await worker.deactivate()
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
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
    rmSync(deadRoot, { recursive: true, force: true })
  }
})
