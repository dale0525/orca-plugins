/**
 * A server that survived a worker reload must not keep running on an old key.
 *
 * The worker reads the key once, at spawn, and a reload starts with nothing in memory — so the
 * stored record is the only evidence that a process started before the reload is still up, and
 * it has to say which key that process is holding. It carries a fingerprint, never the key: the
 * credential lives in the encrypted secrets file. Activation takes every surviving server over
 * again (liveness, `states`, bridge registration) and restarts the records that disagree (or that
 * predate fingerprints) exactly once, and only cleans up the ones that are gone.
 *
 * The storage, the spawn and the health endpoint are injected fakes, and `process.kill` is
 * replaced by a recorder, so no test here starts, signals or talks to a real server.
 */

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'orca/testing'
import { createServerManager } from '../src/server-manager.ts'
import { keyFingerprint } from '../src/zhuque-key.ts'

const CURRENT_KEY = 'sk-current-detector-key'
const OLD_KEY = 'sk-old-detector-key'
const CURRENT_FINGERPRINT = keyFingerprint(CURRENT_KEY)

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

function makeRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  mkdirSync(join(root, 'works'), { recursive: true })
  return root
}

type SpawnRecord = { args: string[]; env: NodeJS.ProcessEnv }

/** One entry in a shared timeline, so a test can prove adoption happens before a restart. */
const SPAWNED = 'spawn'

function fakeSpawn(records: SpawnRecord[], events: string[] = []) {
  return ((_command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    records.push({ args, env: options.env })
    events.push(SPAWNED)
    const child = new EventEmitter() as EventEmitter & {
      pid: number
      stdout: PassThrough
      stderr: PassThrough
      unref: () => void
      kill: () => void
    }
    const index = records.length
    child.pid = 43000 + index
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.unref = () => {}
    child.kill = () => {}
    setTimeout(() => {
      child.stdout.write(`${JSON.stringify({
        event: 'ready',
        url: `http://127.0.0.1:${53000 + index}`,
        port: 53000 + index,
        pid: child.pid,
      })}\n`)
    }, 0)
    return child
  }) as never
}

type FakeServer = { alive: boolean; pid: number; port: number; root: string }

/** One recorded server answering `/api/health` while it is `alive`; every other path is bridge noise. */
function fakeFetch(server: FakeServer, calls: string[] = []) {
  return (async (url: string) => {
    const target = String(url)
    calls.push(target)
    if (target.endsWith('/api/health')) {
      if (!server.alive) return { ok: false, json: async () => null }
      return {
        ok: true,
        json: async () => ({
          ok: true,
          root: server.root,
          pid: server.pid,
          port: server.port,
          url: `http://127.0.0.1:${server.port}`,
        }),
      }
    }
    return { ok: true, json: async () => ({ ok: true, connected: true }) }
  }) as unknown as typeof fetch
}

/**
 * Stands in for `process.kill` so a restart test never signals a real process: the recorded pid
 * belongs to the fake server alone, and a SIGTERM to it turns that server off.
 */
function fakeKill(server: FakeServer) {
  const original = process.kill
  const signals: string[] = []
  process.kill = ((pid: number, signal?: string | number) => {
    signals.push(`${String(signal)}:${pid}`)
    server.alive = false
    return true
  }) as typeof process.kill
  return {
    signals,
    restore() {
      process.kill = original
    },
  }
}

function recordPath(root: string): string {
  return join(root, '.novel-workbench', 'workbench-server.json')
}

function countEnding(calls: string[], suffix: string): number {
  return calls.filter((call) => call.endsWith(suffix)).length
}

test('a spawned server records the fingerprint of the key it runs with, never the key', async () => {
  const root = makeRoot('dsh-key-spawn-')
  const rootKey = realpathSync(root)
  const records: SpawnRecord[] = []
  const storage = memoryStorage()
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: '{{SECRET_keyfingerprint}}',
    getSettings: async () => ({ defaultPort: 0, enableLanReader: false, zhuqueApiKey: CURRENT_KEY }),
    storage,
    log: () => {},
    getKeyFingerprint: () => keyFingerprint(CURRENT_KEY),
    deps: { spawn: fakeSpawn(records), fetch: fakeFetch({ alive: false, pid: 0, port: 0, root: rootKey }) },
  })
  try {
    await manager.ensureServer({ workspaceId: 'ws-key', path: root })
    assert.equal(records.length, 1)
    assert.equal(records[0].env.NOVEL_ZHUQUE_API_KEY, CURRENT_KEY, 'the process still gets the key itself')

    const stored = (storage.data.servers as Record<string, any>)[rootKey]
    assert.equal(stored.keyFingerprint, CURRENT_FINGERPRINT)
    assert.equal(stored.pid, 43001)
    assert.equal(
      JSON.stringify(storage.data).includes(CURRENT_KEY),
      false,
      'the record must carry the digest only, never the key',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a record whose fingerprint already matches is adopted but not restarted', async () => {
  const root = makeRoot('dsh-key-same-')
  const rootKey = realpathSync(root)
  const records: SpawnRecord[] = []
  const calls: string[] = []
  const storage = memoryStorage({
    servers: {
      [rootKey]: {
        root: rootKey,
        path: rootKey,
        workspaceId: 'ws-key',
        url: 'http://127.0.0.1:53100',
        port: 53100,
        pid: 43101,
        keyFingerprint: CURRENT_FINGERPRINT,
      },
    },
  })
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: '{{SECRET_keysame}}',
    getSettings: async () => ({ defaultPort: 0, enableLanReader: false, zhuqueApiKey: CURRENT_KEY }),
    storage,
    log: () => {},
    getKeyFingerprint: () => keyFingerprint(CURRENT_KEY),
    deps: {
      spawn: fakeSpawn(records),
      fetch: fakeFetch({ alive: true, pid: 43101, port: 53100, root: rootKey }, calls),
      isProcessAlive: () => true,
    },
  })
  try {
    await manager.adoptAndReconcile(CURRENT_FINGERPRINT)
    assert.equal(records.length, 0, 'a matching key must not restart anything')
    assert.equal(manager.states.get(rootKey)?.pid, 43101, 'the surviving server must be taken over')
    assert.equal(manager.states.get(rootKey)?.adopted, true)
    assert.equal(countEnding(calls, '/api/health'), 1, 'liveness is probed exactly once')
    assert.equal(
      countEnding(calls, '/api/novel/bridge/register'),
      1,
      'the bridge registration that died with the reload must be redone',
    )
    const stored = (storage.data.servers as Record<string, any>)[rootKey]
    assert.equal(stored.pid, 43101)
    assert.equal(stored.keyFingerprint, CURRENT_FINGERPRINT)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an unknown key still adopts the surviving server but restarts nothing', async () => {
  const root = makeRoot('dsh-key-unknown-')
  const rootKey = realpathSync(root)
  const records: SpawnRecord[] = []
  const calls: string[] = []
  const storage = memoryStorage({
    servers: {
      [rootKey]: {
        root: rootKey,
        path: rootKey,
        workspaceId: 'ws-key',
        url: 'http://127.0.0.1:53500',
        port: 53500,
        pid: 43501,
        keyFingerprint: keyFingerprint(OLD_KEY),
      },
    },
  })
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: '{{SECRET_keyunknown}}',
    getSettings: async () => ({ defaultPort: 0, enableLanReader: false, zhuqueApiKey: '' }),
    storage,
    log: () => {},
    getKeyFingerprint: () => 'none',
    deps: {
      spawn: fakeSpawn(records),
      fetch: fakeFetch({ alive: true, pid: 43501, port: 53500, root: rootKey }, calls),
      isProcessAlive: () => true,
    },
  })
  try {
    await manager.adoptAndReconcile(null)
    assert.equal(manager.states.get(rootKey)?.pid, 43501, 'an unreadable key is no reason to skip the takeover')
    assert.equal(countEnding(calls, '/api/novel/bridge/register'), 1, 'the bridge is registered again')
    assert.equal(records.length, 0, 'and nothing is respawned on a guessed key')
    const stored = (storage.data.servers as Record<string, any>)[rootKey]
    assert.equal(stored.keyFingerprint, keyFingerprint(OLD_KEY), 'the recorded fingerprint is not rewritten')
    assert.equal(stored.pid, 43501)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a record on another key is adopted first, then restarted once and rewritten', async () => {
  const root = makeRoot('dsh-key-diff-')
  const rootKey = realpathSync(root)
  const records: SpawnRecord[] = []
  const timeline: string[] = []
  const server: FakeServer = { alive: true, pid: 43201, port: 53200, root: rootKey }
  const kill = fakeKill(server)
  const storage = memoryStorage({
    servers: {
      [rootKey]: {
        root: rootKey,
        path: rootKey,
        workspaceId: 'ws-key',
        url: 'http://127.0.0.1:53200',
        port: 53200,
        pid: 43201,
        keyFingerprint: keyFingerprint(OLD_KEY),
      },
    },
  })
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: '{{SECRET_keydiff}}',
    getSettings: async () => ({ defaultPort: 0, enableLanReader: false, zhuqueApiKey: CURRENT_KEY }),
    storage,
    log: () => {},
    getKeyFingerprint: () => keyFingerprint(CURRENT_KEY),
    deps: {
      spawn: fakeSpawn(records, timeline),
      fetch: fakeFetch(server, timeline),
      isProcessAlive: () => server.alive,
      sleep: async () => {},
    },
  })
  try {
    await manager.adoptAndReconcile(CURRENT_FINGERPRINT)
    const bridgeAt = timeline.indexOf('http://127.0.0.1:53200/api/novel/bridge/register')
    const spawnAt = timeline.indexOf(SPAWNED)
    assert.ok(bridgeAt >= 0, 'the old process is taken over and its bridge registered')
    assert.ok(spawnAt > bridgeAt, 'and only then replaced by a process on the current key')
    assert.deepEqual(kill.signals, ['SIGTERM:43201'], 'the stale process must be stopped, once')
    assert.equal(records.length, 1, 'and respawned once')
    assert.equal(records[0].env.NOVEL_ZHUQUE_API_KEY, CURRENT_KEY)
    const stored = (storage.data.servers as Record<string, any>)[rootKey]
    assert.equal(stored.keyFingerprint, CURRENT_FINGERPRINT)
    assert.equal(stored.pid, 43001)

    // A second activation must find nothing left to restart.
    await manager.adoptAndReconcile(CURRENT_FINGERPRINT)
    assert.equal(records.length, 1, 'the rewritten record must not restart a second time')
    assert.deepEqual(kill.signals, ['SIGTERM:43201'])
  } finally {
    kill.restore()
    rmSync(root, { recursive: true, force: true })
  }
})

test('a record from before fingerprints existed is restarted once and only once', async () => {
  const root = makeRoot('dsh-key-legacy-')
  const rootKey = realpathSync(root)
  const records: SpawnRecord[] = []
  const server: FakeServer = { alive: true, pid: 43301, port: 53300, root: rootKey }
  const kill = fakeKill(server)
  const storage = memoryStorage({
    servers: {
      [rootKey]: {
        root: rootKey,
        path: rootKey,
        workspaceId: 'ws-key',
        url: 'http://127.0.0.1:53300',
        port: 53300,
        pid: 43301,
      },
    },
  })
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: '{{SECRET_keylegacy}}',
    getSettings: async () => ({ defaultPort: 0, enableLanReader: false, zhuqueApiKey: CURRENT_KEY }),
    storage,
    log: () => {},
    getKeyFingerprint: () => keyFingerprint(CURRENT_KEY),
    deps: {
      spawn: fakeSpawn(records),
      fetch: fakeFetch(server),
      isProcessAlive: () => server.alive,
      sleep: async () => {},
    },
  })
  try {
    await manager.adoptAndReconcile(CURRENT_FINGERPRINT)
    assert.equal(records.length, 1, 'an upgraded record cannot be trusted to hold the current key')
    assert.equal(
      (storage.data.servers as Record<string, any>)[rootKey].keyFingerprint,
      CURRENT_FINGERPRINT,
    )

    await manager.adoptAndReconcile(CURRENT_FINGERPRINT)
    assert.equal(records.length, 1, 'the upgrade must not repeat on the next activation')
    assert.ok(manager.states.get(rootKey), 'and the rewritten server is taken over instead')
  } finally {
    kill.restore()
    rmSync(root, { recursive: true, force: true })
  }
})

test('a record whose process is gone is only cleaned up, never adopted or restarted', async () => {
  const root = makeRoot('dsh-key-dead-')
  const rootKey = realpathSync(root)
  const records: SpawnRecord[] = []
  const calls: string[] = []
  const storage = memoryStorage({
    servers: {
      [rootKey]: {
        root: rootKey,
        path: rootKey,
        workspaceId: 'ws-key',
        url: 'http://127.0.0.1:53400',
        port: 53400,
        pid: 43401,
        keyFingerprint: keyFingerprint(OLD_KEY),
      },
    },
  })
  mkdirSync(join(root, '.novel-workbench'), { recursive: true })
  writeFileSync(recordPath(root), JSON.stringify({
    root: rootKey,
    url: 'http://127.0.0.1:53400',
    port: 53400,
    pid: 43401,
  }))
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: '{{SECRET_keydead}}',
    getSettings: async () => ({ defaultPort: 0, enableLanReader: false, zhuqueApiKey: CURRENT_KEY }),
    storage,
    log: () => {},
    getKeyFingerprint: () => keyFingerprint(CURRENT_KEY),
    deps: {
      spawn: fakeSpawn(records),
      fetch: fakeFetch({ alive: false, pid: 43401, port: 53400, root: rootKey }, calls),
      isProcessAlive: () => false,
    },
  })
  try {
    await manager.adoptAndReconcile(CURRENT_FINGERPRINT)
    assert.equal(records.length, 0, 'there is nothing to restart once the process is gone')
    assert.equal(manager.states.has(rootKey), false, 'a dead server is not taken over')
    assert.equal(countEnding(calls, '/api/novel/bridge/register'), 0, 'and registers no bridge')
    assert.equal(Object.hasOwn(storage.data.servers as object, rootKey), false)
    assert.equal(existsSync(recordPath(root)), false, 'the stale lock file must be dropped too')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
