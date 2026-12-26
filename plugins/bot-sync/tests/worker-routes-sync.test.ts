import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, statSync, symlinkSync, existsSync, readdirSync, renameSync, unlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolveRuntimePaths } from '../src/core/paths.ts'
import { createGitEngine } from '../src/core/git-engine.ts'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import childProcess, { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { mountWorker, mockHost } from 'orca/testing'
import * as workerModule from '../src/worker.ts'
import { renderRoutesCard, renderRouteConflicts } from '../src/panel/routes-view.ts'
import { ROUTE_RELATIVE_PATH, TASK_FLOW_PLUGIN_KEY, WorkerRoutesSync, saveRouteAtomic, validateRouteDoc, type RouteDoc } from '../src/core/worker-routes-sync.ts'

const doc = (agent: string): RouteDoc => ({ schemaVersion: 1, profiles: { default: { agent } } })
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-routes-'))
  const bare = join(root, 'remote.git')
  const seed = join(root, 'seed')
  mkdirSync(bare); git(bare, 'init', '--bare', '-b', 'main')
  mkdirSync(seed); git(seed, 'init', '-b', 'main'); git(seed, 'config', 'user.name', 'Synthetic'); git(seed, 'config', 'user.email', 'synthetic@example.invalid')
  mkdirSync(join(seed, 'task-flow'), { recursive: true }); writeFileSync(join(seed, ROUTE_RELATIVE_PATH), JSON.stringify(doc('example')))
  writeFileSync(join(seed, 'unrelated.txt'), 'synthetic')
  git(seed, 'add', '--', ROUTE_RELATIVE_PATH, 'unrelated.txt'); git(seed, 'commit', '-m', 'synthetic fixture'); git(seed, 'remote', 'add', 'origin', bare); git(seed, 'push', '-u', 'origin', 'main')
  return { root, bare, seed, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('v1 allowlist requires default and rejects unknown fields or malformed profiles', () => {
  assert.equal(validateRouteDoc(doc('example')), true)
  assert.equal(validateRouteDoc({ schemaVersion: 1, profiles: { review: { agent: 'example' } } }), false)
  assert.equal(validateRouteDoc({ schemaVersion: 1, profiles: { default: { agent: 'example', extra: 'x' } } }), false)
  assert.equal(validateRouteDoc({ schemaVersion: 2, profiles: { default: { agent: 'example' } } }), false)
})

test('route state and canonical path are JSON-safe and use the task-flow plugin key', () => {
  const root = mkdtempSync(join(tmpdir(), 'route-json-state-'))
  try {
    const sync = new WorkerRoutesSync(root, join(root, 'cache'), () => undefined)
    const state = sync.getState()
    assert.equal(sync.path, join(root, 'plugins-data', TASK_FLOW_PLUGIN_KEY, 'worker-routes.json'))
    assert.deepEqual(JSON.parse(JSON.stringify(state)), state)
    assert.doesNotMatch(JSON.stringify(state), /undefined/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
test('saveRouteAtomic uses the #51 same-directory lock, 0600 mode and revision CAS', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-route-cas-'))
  try {
    const path = join(root, 'worker-routes.json')
    const first = await saveRouteAtomic(path, doc('example'), 'absent')
    assert.equal(statSync(path).mode & 0o777, 0o600)
    assert.notEqual(first, 'absent')
    await assert.rejects(() => saveRouteAtomic(path, doc('stale'), 'absent'), { code: 'revision_mismatch' })
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), doc('example'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('route sync stages and commits only the fixed route file in a synthetic bare repository', async () => {
  const f = fixture()
  const userData = join(f.root, 'user')
  const localPath = join(userData, 'plugins-data', 'dale0525.task-flow', 'worker-routes.json')
  mkdirSync(join(userData, 'plugins-data', 'dale0525.task-flow'), { recursive: true })
  writeFileSync(localPath, JSON.stringify(doc('local-example')), { mode: 0o600 })
  const stateChanges: string[] = []
  const sync = new WorkerRoutesSync(userData, join(f.root, 'cache'), (state) => stateChanges.push(state.status), Date.now, f.bare, 'dale0525.task-flow', async () => true)
  try {
    sync.enable({ owner: 'example-owner', repo: 'example-repo', branch: 'main', pat: null }, true)
    for (let i = 0; i < 100 && sync.getState().status === 'syncing'; i++) await new Promise((resolve) => setTimeout(resolve, 20))
    const state = sync.getState()
    assert.equal(state.status, 'conflict', state.message)
    assert.deepEqual(state.conflicts.map((entry) => entry.profile), ['default'])
    await sync.resolve({ default: 'local' })
    assert.equal(sync.getState().status, 'idle')
    const names = git(f.bare, 'show', '--pretty=format:', '--name-only', 'HEAD').trim().split('\n').filter(Boolean)
    assert.deepEqual(names, [ROUTE_RELATIVE_PATH])
    assert.equal(readFileSync(join(f.bare, 'HEAD'), 'utf8').trim(), 'ref: refs/heads/main')
    assert.ok(stateChanges.includes('syncing'))
  } finally { sync.disable(); f.cleanup() }
})

const target = { owner: 'example-owner', repo: 'example-repo', branch: 'main', folder: '' }

test('v1 refuses options, paths, credentials and unknown document fields', () => {
  for (const value of ['--help', '../escape', 'ghp_' + 'X'.repeat(21), 'sk-' + 'a'.repeat(20)]) {
    for (const field of ['agent', 'model', 'effort']) {
      assert.equal(validateRouteDoc({ schemaVersion: 1, profiles: { default: { agent: 'one', model: 'provider/model', [field]: value } } }), false)
    }
    assert.equal(validateRouteDoc({ schemaVersion: 1, profiles: { ...doc('one').profiles, [value]: { agent: 'two' } } }), false)
  }
  assert.equal(validateRouteDoc({ ...doc('one'), extra: true }), false)
  assert.equal(validateRouteDoc({ schemaVersion: 1, profiles: { default: { agent: 'one', model: 'provider/model', effort: '' } } }), true)
})

test('a symlinked plugins-data or plugin directory cannot redirect CAS', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'route-parent-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const outside = join(root, 'outside')
  mkdirSync(outside)
  for (const dir of ['plugins-data', 'plugin']) {
    const parent = join(root, dir)
    symlinkSync(outside, parent, 'dir')
    const path = dir === 'plugins-data' ? join(parent, 'sub', 'worker-routes.json') : join(parent, 'worker-routes.json')
    await assert.rejects(saveRouteAtomic(path, doc('one'), 'absent'), /unsafe/)
    assert.equal(existsSync(path), false)
  }
})

test('both automatic and conflict publication recheck privacy immediately before push', async (t) => {
  for (const conflict of [false, true]) {
    const f = fixture()
    let checks = 0
    const sync = new WorkerRoutesSync(f.root, join(f.root, 'cache'), () => {}, Date.now, f.bare, 'test', async () => ++checks < (conflict ? 3 : 2))
    t.after(() => { sync.dispose(); f.cleanup() })
    await saveRouteAtomic(sync.path, doc('local'), 'absent')
    sync.enable({ ...target, folder: conflict ? '' : 'sub', pat: null }, true)
    await sync.refresh()
    if (conflict) {
      assert.equal(sync.getState().status, 'conflict')
      await sync.resolve({ default: 'local' })
    }
    assert.equal(sync.getState().status, 'error')
    assert.equal(git(f.bare, 'rev-parse', 'HEAD'), git(f.seed, 'rev-parse', 'HEAD'))
    assert.deepEqual(JSON.parse(readFileSync(sync.path, 'utf8')), doc('local'))
  }
})

test('a concurrent push is fetched and recomputed from the agreed baseline', async (t) => {
  const f = fixture()
  let race = false
  let count = 0
  const sync = new WorkerRoutesSync(f.root, join(f.root, 'cache'), () => {}, Date.now, f.bare, 'test', async () => {
    if (race && ++count === 2) {
      writeFileSync(join(f.seed, ROUTE_RELATIVE_PATH), JSON.stringify(doc('other')))
      git(f.seed, 'commit', '-am', 'parallel edit')
      git(f.seed, 'push')
    }
    return true
  })
  t.after(() => { sync.dispose(); f.cleanup() })
  sync.enable({ ...target, pat: null }, true)
  assert.equal((await sync.refresh()).status, 'idle')
  writeFileSync(sync.path, JSON.stringify(doc('local')))
  race = true
  const state = await sync.refresh()
  assert.equal(state.status, 'conflict')
  assert.equal(state.conflicts[0].remote?.agent, 'other')
  assert.equal(git(f.bare, 'rev-parse', 'HEAD'), git(f.seed, 'rev-parse', 'HEAD'))
  await sync.resolve({ default: 'local' })
  assert.deepEqual(JSON.parse(git(f.bare, 'show', 'HEAD:' + ROUTE_RELATIVE_PATH)), doc('local'))
})

test('a non-fast-forward on independent profiles retries once and preserves both edits', async (t) => {
  const f = fixture()
  let race = false
  let checks = 0
  const sync = new WorkerRoutesSync(f.root, join(f.root, 'cache'), () => {}, Date.now, f.bare, 'test', async () => {
    if (race && ++checks === 2) {
      writeFileSync(join(f.seed, ROUTE_RELATIVE_PATH), JSON.stringify(doc('changed')))
      git(f.seed, 'commit', '-am', 'independent edit')
      git(f.seed, 'push')
    }
    return true
  })
  t.after(async () => { await sync.dispose(); f.cleanup() })
  sync.enable({ ...target, pat: null }, true)
  await sync.refresh()
  const edited = doc('example')
  edited.profiles.review = { agent: 'reviewer' }
  writeFileSync(sync.path, JSON.stringify(edited))
  race = true
  assert.equal((await sync.refresh()).status, 'idle')
  edited.profiles.default.agent = 'changed'
  assert.deepEqual(JSON.parse(readFileSync(sync.path, 'utf8')), edited)
  assert.deepEqual(JSON.parse(git(f.bare, 'show', 'HEAD:' + ROUTE_RELATIVE_PATH)), edited)
  assert.equal(git(f.bare, 'rev-parse', 'HEAD^'), git(f.seed, 'rev-parse', 'HEAD'))
})

test('the route card discloses the complete target and offers a manual refresh', () => {
  const state = { enabled: false, confirmed: false, status: 'disabled' as const, conflicts: [], local: null, remote: null, lastSyncAt: null }
  const html = renderRoutesCard(state, { ...target, folder: 'nested/dir' })
  for (const value of ['example-owner/example-repo', 'main', 'nested/dir/task-flow/worker-routes.json']) assert.ok(html.includes(value))
  assert.match(renderRoutesCard({ ...state, enabled: true }, target), /data-action="routes-refresh"/)
})

function gate() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

test('a saved target change revokes pending publication and requires a fresh confirmation', async (t) => {
  const f = fixture()
  const started = gate()
  const release = gate()
  let checks = 0
  const module = workerModule.createWorker({
    userData: f.root, remoteUrl: f.bare,
    verifyPrivate: async () => {
      if (++checks === 2) { started.resolve(); await release.promise }
      return true
    },
  })
  const worker = await mountWorker(module, { commands: ['botSync.refresh', 'botSync.showStatus', 'botSync.checkHealth'] })
  t.after(async () => { release.resolve(); await worker.deactivate(); f.cleanup() })
  const original = { ...target, folder: 'original' }
  await worker.request('config.save', original)
  const path = join(f.root, 'plugins-data', 'dale0525.task-flow', 'worker-routes.json')
  await saveRouteAtomic(path, doc('local'), 'absent')
  await worker.request('routes.enable', { confirmed: true, target: original })
  await started.promise
  await worker.request('config.save', { ...target, folder: 'new' })
  release.resolve()
  assert.equal((await worker.request('routes.getState')).enabled, false)
  await assert.rejects(worker.request('routes.enable', { confirmed: true, target: original }))
  await worker.deactivate()
  assert.equal(git(f.bare, 'rev-parse', 'HEAD'), git(f.seed, 'rev-parse', 'HEAD'))
})

test('two mounted workers sync through a bare repo, restore only matching consent and refresh without Bots', async (t) => {
  const f = fixture()
  t.after(() => f.cleanup())
  const commands = ['botSync.refresh', 'botSync.showStatus', 'botSync.checkHealth']
  const configured = { ...target, folder: 'nested/routes' }
  const launch = async (name: string, host = mockHost()) => {
    const userData = join(f.root, name)
    const module = workerModule.createWorker({ userData, remoteUrl: f.bare, verifyPrivate: async () => true })
    const worker = await mountWorker(module, { host, commands })
    const path = join(userData, 'plugins-data', 'dale0525.task-flow', 'worker-routes.json')
    return { worker, path }
  }
  const a = await launch('a')
  const b = await launch('b')
  try {
    await saveRouteAtomic(a.path, doc('first'), 'absent')
    for (const { worker } of [a, b]) {
      await worker.request('config.save', configured)
      await worker.request('routes.enable', { confirmed: true, target: configured })
      assert.equal((await worker.request('routes.refresh')).status, 'idle')
    }
    assert.deepEqual(JSON.parse(readFileSync(b.path, 'utf8')), doc('first'))
    assert.equal(statSync(b.path).mode & 0o777, 0o600)
    writeFileSync(b.path, JSON.stringify(doc('second')))
    assert.equal((await b.worker.request('routes.refresh')).status, 'idle')
    assert.deepEqual(git(f.bare, 'show', '--pretty=format:', '--name-only', 'HEAD').trim(), configured.folder + '/' + ROUTE_RELATIVE_PATH)
    await a.worker.deactivate()
    const restored = await launch('a', a.worker.host)
    try {
      assert.equal((await restored.worker.request('routes.getState')).enabled, true)
      assert.equal((await restored.worker.request('routes.refresh')).status, 'idle')
      assert.deepEqual(JSON.parse(readFileSync(a.path, 'utf8')), doc('second'))
    } finally { await restored.worker.deactivate() }
    const stale = await launch('a', mockHost({
      settings: { ...configured, branch: 'other' },
      storage: { workerRoutesSyncEnabled: a.worker.host.data().storage.workerRoutesSyncEnabled as string },
    }))
    try { assert.equal((await stale.worker.request('routes.getState')).enabled, false) }
    finally { await stale.worker.deactivate() }
  } finally { await a.worker.deactivate(); await b.worker.deactivate() }
})

test('background timers poll at 60s, back off on failed verification and debounce local edits', async (t) => {
  const f = fixture()
  const scheduled = new Map<object, { delay: number; fire: () => void }>()
  const timers = {
    setTimeout: ((fire: () => void, delay: number) => {
      const handle = {}
      scheduled.set(handle, { delay, fire: () => { scheduled.delete(handle); fire() } })
      return handle
    }) as unknown as typeof setTimeout,
    clearTimeout: ((handle: object) => { scheduled.delete(handle) }) as unknown as typeof clearTimeout,
  }
  let allowed = true
  const sync = new WorkerRoutesSync(f.root, join(f.root, 'cache'), () => {}, () => 1000, f.bare, 'test', async () => allowed, timers)
  t.after(async () => { await sync.dispose(); f.cleanup() })
  sync.enable({ ...target, pat: null }, true)
  await sync.refresh()
  const delays = () => [...scheduled.values()].map(task => task.delay)
  assert.deepEqual(delays(), [60000])
  allowed = false
  ;[...scheduled.values()][0].fire()
  assert.equal((await sync.refresh()).status, 'error')
  assert.deepEqual(delays(), [120000])
  allowed = true
  writeFileSync(sync.path, JSON.stringify(doc('debounced')))
  sync.localChanged()
  sync.localChanged()
  assert.deepEqual(delays(), [120000, 700])
  ;[...scheduled.values()][1].fire()
  assert.equal((await sync.refresh()).status, 'idle')
  assert.deepEqual(JSON.parse(git(f.bare, 'show', 'HEAD:' + ROUTE_RELATIVE_PATH)), doc('debounced'))
  assert.deepEqual(delays(), [60000])
  sync.disable()
  assert.equal(scheduled.size, 0)
})


const commands = ['botSync.refresh', 'botSync.showStatus', 'botSync.checkHealth']
function isolated(f: ReturnType<typeof fixture>, verify = async () => true) {
  return new WorkerRoutesSync(f.root, join(f.root, 'route-cache'), () => {}, Date.now, f.bare, 'test', verify)
}

test('development activation reads only ORCA_USER_DATA_PATH even with a populated default HOME', async (t) => {
  const f = fixture()
  const env = { ...process.env }
  const home = join(f.root, 'home')
  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.XDG_CONFIG_HOME = join(home, '.config')
  process.env.APPDATA = join(home, 'AppData', 'Roaming')
  delete process.env.BOT_SYNC_USER_DATA
  const custom = join(f.root, 'active')
  process.env.ORCA_USER_DATA_PATH = ' ' + custom + ' '
  const dir = process.platform === 'darwin' ? join(home, 'Library', 'Application Support') : process.platform === 'win32' ? process.env.APPDATA : process.env.XDG_CONFIG_HOME
  const route = (root: string) => join(root, 'plugins-data', 'dale0525.task-flow', 'worker-routes.json')
  t.after(() => {
    for (const key of ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'APPDATA', 'BOT_SYNC_USER_DATA', 'ORCA_USER_DATA_PATH']) {
      if (env[key] === undefined) delete process.env[key]
      else process.env[key] = env[key]
    }
    f.cleanup()
  })
  await saveRouteAtomic(route(join(dir, 'orca')), doc('decoy'), 'absent')
  await saveRouteAtomic(route(custom), doc('active'), 'absent')
  const worker = await mountWorker(workerModule.createWorker({ remoteUrl: f.bare, verifyPrivate: async () => true }), { commands })
  try {
    const dest = { ...target, folder: 'dev' }
    await worker.request('config.save', dest)
    await worker.request('routes.enable', { target: dest, confirmed: true })
    assert.equal((await worker.request('routes.refresh')).status, 'idle')
    assert.deepEqual(JSON.parse(git(f.bare, 'show', 'HEAD:dev/' + ROUTE_RELATIVE_PATH)), doc('active'))
    assert.equal(resolveRuntimePaths().userData, custom)
  } finally { await worker.deactivate() }
})

test('duplicate keys including escaped spellings preserve exact originals and empty optionals normalize', async (t) => {
  const f = fixture()
  const sync = isolated(f)
  t.after(async () => { await sync.dispose(); f.cleanup() })
  const dirty = doc('example')
  dirty.profiles.default = { agent: 'example', model: '', effort: '' }
  await saveRouteAtomic(sync.path, dirty, 'absent')
  const normalized = JSON.parse(readFileSync(sync.path, 'utf8'))
  sync.enable({ ...target, pat: null }, true)
  await sync.refresh()
  for (const raw of [
    '{"schemaVersion":2,"schemaVersion":1,"profiles":{"default":{"agent":"one"}}}',
    '{"schemaVersion":1,"profiles":{"default":{"agent":"one","\\u0061gent":"two"}}}',
    '{"schemaVersion":1,"profiles":{"default":{"agent":"one"},"default":{"agent":"two"}}}',
  ]) {
    writeFileSync(sync.path, raw)
    const state = await sync.refresh()
    assert.match(state.message ?? '', /损坏.*恢复/)
    await assert.rejects(saveRouteAtomic(sync.path, doc('two'), createHash('sha256').update(raw).digest('hex')), /corrupt/)
    assert.equal(readFileSync(sync.path, 'utf8'), raw)
  }
  assert.deepEqual(normalized, doc('example'))
  assert.equal(git(f.seed, 'rev-parse', 'HEAD'), git(f.bare, 'rev-parse', 'HEAD'))
})

test('invalid external branch and folder never inherit fallback authorization', async (t) => {
  const f = fixture()
  t.after(() => f.cleanup())
  for (const patch of [{ branch: '--bad' }, { folder: '../escape' }]) {
    let checks = 0
    const host = mockHost({ settings: { ...target, ...patch }, storage: { workerRoutesSyncEnabled: JSON.stringify(Object.values(target)) } })
    const worker = await mountWorker(workerModule.createWorker({ userData: f.root, remoteUrl: f.bare, verifyPrivate: async () => { checks++; return true } }), { commands, host })
    try {
      assert.equal((await worker.request('routes.getState')).enabled, false)
      assert.equal(host.data().storage.workerRoutesSyncEnabled, false)
      await assert.rejects(worker.request('routes.enable', { target, confirmed: true }))
      assert.equal(checks, 0)
    } finally { await worker.deactivate() }
  }
})

test('an external invalid edit revokes a live worker even when the fallback matches', async (t) => {
  const f = fixture()
  const module = workerModule.createWorker({ userData: f.root, remoteUrl: f.bare, verifyPrivate: async () => true })
  let set!: (key: string, value: string) => Promise<void>
  const worker = await mountWorker({
    ...module,
    default(api) {
      set = (key, value) => api.settings.set(key, value)
      module.default(api)
    },
  }, { commands })
  t.after(async () => { await worker.deactivate(); f.cleanup() })
  for (const [key, value] of [['branch', '--bad'], ['folder', '../escape']]) {
    await worker.request('config.save', target)
    await worker.request('routes.enable', { confirmed: true, target })
    await worker.request('routes.refresh')
    await set(key, value)
    assert.equal((await worker.request('routes.getState')).enabled, false)
    assert.equal(worker.host.data().storage.workerRoutesSyncEnabled, false)
  }
})

test('a duplicate remote schema cannot overwrite a local document', async (t) => {
  const f = fixture()
  const sync = isolated(f)
  t.after(async () => { await sync.dispose(); f.cleanup() })
  sync.enable({ ...target, pat: null }, true)
  await sync.refresh()
  const original = readFileSync(sync.path)
  const raw = '{"schemaVersion":2,"schemaVersion":1,"profiles":{"default":{"agent":"changed"}}}'
  writeFileSync(join(f.seed, ROUTE_RELATIVE_PATH), raw)
  git(f.seed, 'commit', '-am', 'invalid document')
  git(f.seed, 'push')
  assert.match((await sync.refresh()).message ?? '', /损坏.*恢复/)
  assert.deepEqual(readFileSync(sync.path), original)
  assert.equal(git(f.bare, 'show', 'HEAD:' + ROUTE_RELATIVE_PATH), raw)
})

test('offline first fetch recovers and a dirty or ahead clone never contributes its changes', async (t) => {
  const f = fixture()
  const sync = isolated(f)
  t.after(async () => { await sync.dispose(); f.cleanup() })
  renameSync(f.bare, f.bare + '.offline')
  sync.enable({ ...target, pat: null }, true)
  assert.equal((await sync.refresh()).status, 'error')
  renameSync(f.bare + '.offline', f.bare)
  assert.equal((await sync.refresh()).status, 'idle')
  const cache = join(f.root, 'route-cache', 'worker-routes')
  const child = (path: string) => join(path, readdirSync(path)[0])
  const clone = child(child(cache))
  git(clone, 'checkout', '-B', 'main', 'refs/remotes/origin/main')
  const residue = join(clone, ROUTE_RELATIVE_PATH)
  writeFileSync(residue, 'unfinished')
  writeFileSync(join(clone, 'keep.txt'), 'unrelated')
  git(clone, 'add', '--', 'keep.txt', ROUTE_RELATIVE_PATH)
  writeFileSync(sync.path, JSON.stringify(doc('one')))
  assert.equal((await sync.refresh()).status, 'idle')
  assert.equal(readFileSync(residue, 'utf8'), 'unfinished')
  git(clone, '-c', 'user.name=Example', '-c', 'user.email=example@example.invalid', 'commit', '-m', 'local residue')
  const ahead = git(clone, 'rev-parse', 'HEAD')
  writeFileSync(sync.path, JSON.stringify(doc('two')))
  assert.equal((await sync.refresh()).status, 'idle')
  assert.equal(git(clone, 'rev-parse', 'HEAD'), ahead)
  assert.equal(git(f.bare, 'ls-tree', '--name-only', 'HEAD', 'keep.txt'), '')
  assert.equal(git(f.bare, 'rev-list', '--count', 'HEAD').trim(), '3')
  assert.deepEqual(JSON.parse(git(f.bare, 'show', 'HEAD:' + ROUTE_RELATIVE_PATH)), doc('two'))
})

test('each target keeps its baseline across A -> B -> restart -> A and detects missing files', async (t) => {
  const f = fixture()
  let sync = isolated(f)
  t.after(async () => { await sync.dispose(); f.cleanup() })
  for (const folder of ['', 'other']) {
    sync.enable({ ...target, folder, pat: null }, true)
    assert.equal((await sync.refresh()).status, 'idle')
  }
  await sync.dispose()
  sync = isolated(f)
  unlinkSync(sync.path)
  sync.enable({ ...target, pat: null }, true)
  assert.match((await sync.refresh()).message ?? '', /缺失.*恢复/)
  assert.equal(existsSync(sync.path), false)
  const root = join(f.root, 'plugins-data', 'test')
  const files = readdirSync(root).filter(name => name.endsWith('.json'))
  assert.equal(files.length, 2)
  for (const file of files) assert.equal(statSync(join(root, file)).mode & 0o777, 0o600)
})

test('dead three-level locks recover, malformed lock records remain untouched', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'route-lock-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'worker-routes.json')
  const record = { host: hostname(), pid: 2147483646, token: 'synthetic', acquiredAt: 1 }
  for (const suffix of ['.lock', '.lock.reclaim', '.lock.reclaim.recover']) writeFileSync(path + suffix, JSON.stringify(record))
  const revision = await saveRouteAtomic(path, doc('one'), 'absent')
  const malformed = JSON.stringify({ ...record, token: '' })
  writeFileSync(path + '.lock', malformed)
  await assert.rejects(saveRouteAtomic(path, doc('two'), revision), /timed out/)
  assert.equal(readFileSync(path + '.lock', 'utf8'), malformed)
})

test('deletion marks only its own side and special names require explicit choices', () => {
  const state = { enabled: true, confirmed: true, status: 'conflict' as const, local: null, remote: null, lastSyncAt: null, conflicts: [
    { profile: '__proto__', local: null, remote: { agent: 'one' } },
    { profile: 'constructor', local: { agent: 'two' }, remote: null },
  ] }
  const html = renderRouteConflicts(state, {})
  assert.match(html, /class="bs-route-delete"><small>本机版本<\/small><code>本机已删除此规则/)
  assert.match(html, /class="bs-route-delete"><small>远端版本<\/small><code>远端已删除此规则/)
  assert.match(html, /已解决 0 \/ 2 条 · 全部解决后可应用/)
  assert.match(html, /data-choice="skip" aria-pressed="true"/)
  assert.match(html, /routes-apply" disabled/)
  assert.match(renderRouteConflicts({ ...state, conflicts: [] }, {}), /routes-apply" disabled/)
  const partial = renderRouteConflicts(state, { ['__proto__']: 'remote', constructor: 'skip' })
  assert.match(partial, /已解决 1 \/ 2 条 · 全部解决后可应用/)
  assert.match(partial, /routes-apply" disabled/)
  const selected = renderRouteConflicts(state, { ['__proto__']: 'remote', constructor: 'local' })
  assert.match(selected, /已解决 2 \/ 2 条<\/span>/)
  assert.doesNotMatch(selected, /全部解决后可应用/)
  assert.doesNotMatch(selected, /routes-apply" disabled/)
  assert.equal(selected.match(/bs-route-preview-selected/g)?.length, 2)
  const conflictCard = renderRoutesCard(state, target)
  assert.equal(conflictCard.match(/bs-btn-primary/g)?.length, 1)
  assert.match(conflictCard, /class="bs-btn bs-btn-primary" data-action="routes-conflicts"/)
  assert.match(conflictCard, /class="bs-btn" data-action="routes-refresh"/)
})

test('a failed pending-push write prevents Git from starting a push', async (t) => {
  const f = fixture()
  const sync = isolated(f)
  t.after(async () => { await sync.dispose(); f.cleanup() })
  sync.enable({ ...target, pat: null }, true)
  assert.equal((await sync.refresh()).status, 'idle')
  const before = git(f.bare, 'rev-parse', 'HEAD')
  writeFileSync(sync.path, JSON.stringify(doc('unpublished')))
  let pushes = 0
  const spawn = childProcess.spawn
  const watch = t.mock.method(childProcess, 'spawn', (cmd: string, args: string[], options: childProcess.SpawnOptions) => {
    if (cmd === 'git' && args[0] === 'push') pushes++
    return spawn(cmd, args, options)
  })
  const rename = fs.renameSync
  const fault = t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (to.includes('worker-routes-sync-')) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    rename(from, to)
  })
  syncBuiltinESMExports()
  try {
    assert.equal((await sync.refresh()).status, 'error')
    assert.equal(pushes, 0)
    assert.equal(git(f.bare, 'rev-parse', 'HEAD'), before)
  } finally {
    watch.mock.restore()
    fault.mock.restore()
    syncBuiltinESMExports()
  }
})

test('lost push acknowledgement survives restart, blocks unknown ancestry and preserves a local undo', async (t) => {
  const f = fixture()
  let sync = isolated(f)
  t.after(async () => { await sync.dispose(); f.cleanup() })
  sync.enable({ ...target, pat: null }, true)
  assert.equal((await sync.refresh()).status, 'idle')
  const addition = doc('example')
  addition.profiles.extra = { agent: 'added' }
  writeFileSync(sync.path, JSON.stringify(addition))
  const spawn = childProcess.spawn
  let lost = false
  let unknown = true
  const fault = t.mock.method(childProcess, 'spawn', (cmd: string, args: string[], options: childProcess.SpawnOptions) => {
    if (cmd === 'git' && args[0] === 'merge-base' && unknown) throw new Error('ancestry unavailable')
    const child = spawn(cmd, args, options)
    if (cmd === 'git' && args[0] === 'push' && !lost) {
      child.prependOnceListener('close', code => {
        if (code !== 0) return
        lost = true
        writeFileSync(sync.path, JSON.stringify(doc('example')))
        child.emit('error', new Error('lost response'))
      })
    }
    return child
  })
  syncBuiltinESMExports()
  try {
    assert.equal((await sync.refresh()).status, 'error')
    assert.equal(lost, true)
    assert.deepEqual(JSON.parse(git(f.bare, 'show', 'HEAD:' + ROUTE_RELATIVE_PATH)), addition)
    await sync.dispose()
    git(f.seed, 'pull', '--ff-only')
    addition.profiles.default.agent = 'concurrent'
    writeFileSync(join(f.seed, ROUTE_RELATIVE_PATH), JSON.stringify(addition))
    git(f.seed, 'commit', '-am', 'another profile')
    git(f.seed, 'push')
    sync = isolated(f)
    sync.enable({ ...target, pat: null }, true)
    assert.equal((await sync.refresh()).status, 'error')
    assert.deepEqual(JSON.parse(readFileSync(sync.path, 'utf8')), doc('example'))
    unknown = false
    assert.equal((await sync.refresh()).status, 'idle')
    assert.deepEqual(JSON.parse(readFileSync(sync.path, 'utf8')), doc('concurrent'))
    assert.deepEqual(JSON.parse(git(f.bare, 'show', 'HEAD:' + ROUTE_RELATIVE_PATH)), doc('concurrent'))
  } finally {
    fault.mock.restore()
    syncBuiltinESMExports()
  }
})

for (const scenario of ['edit', 'undo', 'restart', 'remote-edit']) {
test('post-push CAS reconciles ' + scenario + ' without reviving a withdrawn profile', async (t) => {
  const f = fixture()
  let sync = isolated(f)
  t.after(async () => { await sync.dispose(); f.cleanup() })
  sync.enable({ ...target, pat: null }, true)
  await sync.refresh()
  const local = doc('example')
  local.profiles.extra = { agent: 'local' }
  writeFileSync(sync.path, JSON.stringify(local))
  writeFileSync(join(f.seed, ROUTE_RELATIVE_PATH), JSON.stringify(doc('remote')))
  git(f.seed, 'commit', '-am', 'other update')
  git(f.seed, 'push')
  const lock = sync.path + '.lock'
  writeFileSync(lock, JSON.stringify({ host: hostname(), pid: process.pid, token: 'holder', acquiredAt: Date.now() }))
  const pending = sync.refresh()
  for (let i = 0; i < 80 && git(f.bare, 'rev-parse', 'HEAD') === git(f.seed, 'rev-parse', 'HEAD'); i++) await new Promise(done => setTimeout(done, 25))
  assert.notEqual(git(f.bare, 'rev-parse', 'HEAD'), git(f.seed, 'rev-parse', 'HEAD'))
  await new Promise(done => setTimeout(done, 120))
  const latest = doc(scenario === 'edit' ? 'newer' : 'example')
  writeFileSync(sync.path, JSON.stringify(latest))
  unlinkSync(lock)
  assert.match((await pending).message ?? '', /本机.*重算/)
  assert.deepEqual(JSON.parse(readFileSync(sync.path, 'utf8')), latest)
  if (scenario === 'remote-edit') {
    git(f.seed, 'pull', '--ff-only')
    const changed = doc('remote')
    changed.profiles.extra = { agent: 'another' }
    writeFileSync(join(f.seed, ROUTE_RELATIVE_PATH), JSON.stringify(changed))
    git(f.seed, 'commit', '-am', 'concurrent edit')
    git(f.seed, 'push')
  }
  if (scenario === 'restart' || scenario === 'remote-edit') {
    await sync.dispose()
    sync = isolated(f)
    sync.enable({ ...target, pat: null }, true)
  }
  const state = await sync.refresh()
  if (scenario === 'edit' || scenario === 'remote-edit') {
    assert.equal(state.status, 'conflict')
    assert.deepEqual(JSON.parse(readFileSync(sync.path, 'utf8')), latest)
    assert.equal(state.conflicts[0].profile, scenario === 'edit' ? 'default' : 'extra')
  } else {
    assert.equal(state.status, 'idle')
    assert.deepEqual(JSON.parse(readFileSync(sync.path, 'utf8')), doc('remote'))
    assert.deepEqual(JSON.parse(git(f.bare, 'show', 'HEAD:' + ROUTE_RELATIVE_PATH)), doc('remote'))
  }
})
}

for (const restore of [false, true]) {
  test('changing the repository while secrets are pending invalidates ' + (restore ? 'restore' : 'enable'), async (t) => {
    const f = fixture()
    const started = gate(), release = gate()
    const host = mockHost({ settings: target, storage: { workerRoutesSyncEnabled: restore ? JSON.stringify(Object.values(target)) : false } })
    let checks = 0
    const module = workerModule.createWorker({ userData: f.root, remoteUrl: f.bare, verifyPrivate: async () => { checks++; return true } })
    let change!: () => Promise<void>
    const worker = await mountWorker({
      ...module,
      default(api) {
        change = () => api.settings.set('repo', 'different-repo')
        module.default({ ...api, secrets: { ...api.secrets, get: async () => {
          started.resolve()
          await release.promise
          return null
        } } })
      },
    }, { host, commands })
    t.after(async () => { release.resolve(); await worker.deactivate(); f.cleanup() })
    const request = restore ? undefined : worker.request('routes.enable', { target, confirmed: true })
    await started.promise
    await change()
    release.resolve()
    if (request) await request.catch(() => undefined)
    const state = await worker.request('routes.getState')
    assert.equal(state.enabled, false)
    assert.equal(host.data().storage.workerRoutesSyncEnabled, false)
    assert.equal(checks, 0)
  })
}

test('a settings change immediately aborts an active route operation while credentials are pending', async (t) => {
  const f = fixture()
  const started = gate()
  const release = gate()
  let blocked = false
  let change!: (key: string, value: string) => Promise<void>
  const module = workerModule.createWorker({ userData: f.root, remoteUrl: f.bare, verifyPrivate: async () => true })
  const worker = await mountWorker({
    ...module,
    default(api) {
      change = (key, value) => api.settings.set(key, value)
      module.default({
        ...api,
        secrets: {
          ...api.secrets,
          get: async () => {
            if (blocked) {
              started.resolve()
              await release.promise
            }
            return null
          },
        },
      })
    },
  }, { commands })
  t.after(async () => { release.resolve(); await worker.deactivate(); f.cleanup() })
  try {
    await worker.request('config.save', target)
    await worker.request('routes.enable', { target, confirmed: true })
    blocked = true
    const pending = worker.request('routes.enable', { target, confirmed: true })
    await started.promise
    await change('repo', 'different-repo')
    assert.ok(worker.posts.some(({ event, payload }) => event === 'routes.stateChanged' && (payload as { enabled?: boolean })?.enabled === false))
    release.resolve()
    await pending.catch(() => undefined)
    assert.equal((await worker.request('routes.getState')).enabled, false)
    assert.equal(worker.host.data().storage.workerRoutesSyncEnabled, false)
  } finally {
    release.resolve()
    await worker.deactivate()
    f.cleanup()
  }
})
test('production worker reads the host route root when BOT_SYNC_USER_DATA disagrees', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'route-root-'))
  const env = { ...process.env }
  process.env.HOME = join(root, 'home')
  process.env.ORCA_USER_DATA_PATH = join(root, 'host')
  process.env.BOT_SYNC_USER_DATA = join(root, 'other')
  const seen: string[] = []
  const read = fs.readFileSync
  const spy = t.mock.method(fs, 'readFileSync', (path: string, ...args: []) => {
    if (String(path).endsWith('worker-routes.json')) seen.push(String(path))
    return read(path, ...args)
  })
  syncBuiltinESMExports()
  t.after(() => {
    spy.mock.restore()
    syncBuiltinESMExports()
    for (const key of ['HOME', 'ORCA_USER_DATA_PATH', 'BOT_SYNC_USER_DATA']) {
      if (env[key] === undefined) delete process.env[key]
      else process.env[key] = env[key]
    }
    rmSync(root, { recursive: true, force: true })
  })
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false }))
  const route = (dir: string) => join(root, dir, 'plugins-data', 'dale0525.task-flow', 'worker-routes.json')
  for (const dir of ['host', 'other']) await saveRouteAtomic(route(dir), doc(dir), 'absent')
  const worker = await mountWorker(workerModule, { commands, host: mockHost({ settings: target }) })
  try {
    await worker.request('routes.enable', { target, confirmed: true })
    assert.deepEqual([...new Set(seen)], [route('host')])
  } finally { await worker.deactivate() }
})

test('a failed exclusive open never removes another holder’s lock', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'route-open-'))
  const path = join(root, 'worker-routes.json')
  const lock = path + '.lock'
  writeFileSync(lock, 'other holder')
  const open = fs.openSync
  const spy = t.mock.method(fs, 'openSync', (file: string, flags: string, mode?: number) => {
    if (file === lock && flags === 'wx') throw Object.assign(new Error('open failed'), { code: 'EMFILE' })
    return open(file, flags, mode)
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(saveRouteAtomic(path, doc('example'), 'absent'), { code: 'EMFILE' })
    assert.equal(readFileSync(lock, 'utf8'), 'other holder')
  } finally {
    spy.mock.restore()
    syncBuiltinESMExports()
    rmSync(root, { recursive: true, force: true })
  }
})

test('legacy Git publication and cleanup keep the remote route blob intact', async (t) => {
  const f = fixture()
  t.after(() => f.cleanup())
  const engine = createGitEngine({ ...target, cacheRoot: join(f.root, 'legacy'), remoteUrl: f.bare, pat: null })
  const blob = () => git(f.bare, 'rev-parse', 'HEAD:' + ROUTE_RELATIVE_PATH)
  const original = blob()
  await engine.ensureClone()
  engine.writeFile('synthetic/old/example.txt', 'fixture')
  await engine.commitAndPush('synthetic edit')
  assert.equal(blob(), original)
  await engine.removePathsAndPush(['synthetic/old'], 'synthetic cleanup')
  assert.equal(blob(), original)
})

test('an unconfirmed or unverified public repository cannot upload route data', async () => {
  const f = fixture()
  const userData = join(f.root, 'user')
  const sync = new WorkerRoutesSync(userData, join(f.root, 'cache'), () => undefined, Date.now, f.bare, 'dale0525.task-flow', async () => false)
  try {
    assert.throws(() => sync.enable({ owner: 'example-owner', repo: 'example-repo', branch: 'main', pat: null }, false), /必须确认路由同步目标/)
    sync.enable({ owner: 'example-owner', repo: 'example-repo', branch: 'main', pat: null }, true)
    for (let i = 0; i < 100 && sync.getState().status === 'syncing'; i++) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(sync.getState().status, 'error')
    assert.match(sync.getState().message ?? '', /失败/)
    assert.equal(git(f.bare, 'rev-parse', 'HEAD').trim(), git(f.seed, 'rev-parse', 'HEAD').trim())
  } finally { sync.disable(); f.cleanup() }
})
