import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { test } from 'orca/testing'
import { startBridgeServer } from '../src/bridge-server.ts'
import { createServerManager, resolveServerEntry } from '../src/server-manager.ts'
import { isNovelWorksRoot } from '../src/workspace-detect.ts'

const pluginRoot = fileURLToPath(new URL('..', import.meta.url))
const pluginServerEntry = join(pluginRoot, 'runtime', 'server', 'bin', 'novel-workbench-server.mjs')
const standaloneFiles = [
  join('dist', 'index.html'),
  join('dist', 'workbench-standalone.js'),
  join('dist', 'vendor', 'react.production.min.js'),
  join('dist', 'vendor', 'react-dom.production.min.js'),
]

function ensureStandaloneBuilt(): void {
  const packageRoot = join(pluginRoot, 'runtime', 'server')
  for (const file of standaloneFiles) {
    assert.equal(
      existsSync(join(packageRoot, file)),
      true,
      `the plugin must ship its built bundle: ${join(packageRoot, file)}`,
    )
  }
}

function writeStandaloneBundle(packageRoot: string): void {
  mkdirSync(join(packageRoot, 'dist', 'vendor'), { recursive: true })
  writeFileSync(join(packageRoot, 'dist', 'index.html'), '<!doctype html>\n')
  writeFileSync(join(packageRoot, 'dist', 'workbench-standalone.js'), '// bundle\n')
  writeFileSync(join(packageRoot, 'dist', 'vendor', 'react.production.min.js'), '// react\n')
  writeFileSync(join(packageRoot, 'dist', 'vendor', 'react-dom.production.min.js'), '// react-dom\n')
}

function writePluginDependency(packageRoot: string): void {
  const pluginPackage = join(packageRoot, 'node_modules', '@novel-workbench', 'core')
  mkdirSync(pluginPackage, { recursive: true })
  writeFileSync(join(pluginPackage, 'package.json'), JSON.stringify({
    name: '@novel-workbench/core',
    type: 'module',
    exports: { './core': { default: './core.mjs' } },
  }))
  writeFileSync(join(pluginPackage, 'core.mjs'), 'export const core = true\n')
}

function offlineFetch() {
  return (async () => ({ ok: false })) as unknown as typeof fetch
}

function freePort(): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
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

function writeWork(root: string, slug: string, title: string, body: string): void {
  const project = join(root, 'works', slug)
  mkdirSync(join(project, '01_novel', 'chapters'), { recursive: true })
  mkdirSync(join(project, '01_novel', 'outlines'), { recursive: true })
  mkdirSync(join(project, 'canon'), { recursive: true })
  writeFileSync(join(project, 'project.yaml'), [
    'schema: novel.project.v2',
    `project_id: "works/${slug}"`,
    'current_stage: "01_novel"',
    '',
  ].join('\n'))
  writeFileSync(join(project, 'canon', 'book.yaml'), [
    'schema: novel.book.v2',
    `title: "${title}"`,
    '',
  ].join('\n'))
  writeFileSync(join(project, 'canon', 'world.yaml'), 'schema: novel.world.v2\nrules: []\n')
  writeFileSync(join(project, 'canon', 'relations.yaml'), 'schema: novel.relations.v2\nrelations: []\n')
  writeFileSync(join(project, '01_novel', 'outlines', 'blueprint.yaml'), 'schema: novel.blueprint.v2\nvolumes: []\n')
  writeFileSync(join(project, '01_novel', 'chapters', 'chapter_001_first.md'), [
    '---',
    'schema: novel.chapter.v2',
    'id: chapter_001',
    'ordinal: 1',
    'volume_id: null',
    `title: "${title} 第一章"`,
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

function makeParent(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  mkdirSync(join(root, '.git'), { recursive: true })
  mkdirSync(join(root, 'packages', 'server', 'bin'), { recursive: true })
  writeWork(root, 'main-only', '主检出作品', '主检出正文')
  return root
}

function makeOldBranchWorktree(parent: string, name: string): string {
  const root = join(parent, '.worktrees', name)
  mkdirSync(join(root, 'packages', 'core'), { recursive: true })
  writeFileSync(join(root, '.git'), `gitdir: ${join(parent, '.git', 'worktrees', name)}\n`)
  writeWork(root, `${name}-only`, `${name} 作品`, `${name} 正文`)
  return root
}

function makeUnbuiltWorktree(parent: string, name: string): string {
  const root = join(parent, '.worktrees', name)
  const bin = join(root, 'packages', 'server', 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(root, '.git'), `gitdir: ${join(parent, '.git', 'worktrees', name)}\n`)
  writeFileSync(join(bin, 'novel-workbench-server.mjs'), [
    'process.stderr.write("the unbuilt worktree entry must not be executed\\n")',
    'process.exit(9)',
    '',
  ].join('\n'))
  writeWork(root, `${name}-only`, `${name} 作品`, `${name} 正文`)
  return root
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

async function json(url: string, options?: RequestInit): Promise<any> {
  const response = await fetch(url, options)
  assert.equal(response.status, 200, `${url} returned ${response.status}`)
  return response.json()
}

function activeProjectBody(slug: string, title: string) {
  return JSON.stringify({
    project_id: `project_${slug}`,
    path: `works/${slug}`,
    title,
  })
}

test('old-branch and unbuilt worktrees are recognized as Novel Workbench roots', () => {
  const parent = makeParent('dsh-wt-detect-')
  try {
    const oldRoot = makeOldBranchWorktree(parent, 'old-branch')
    const freshRoot = makeUnbuiltWorktree(parent, 'fresh-branch')
    assert.equal(isNovelWorksRoot(parent), true)
    assert.equal(isNovelWorksRoot(oldRoot), true)
    assert.equal(isNovelWorksRoot(freshRoot), true)
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

test('a fully built worktree server entry is preferred over the plugin fallback', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-wt-built-'))
  try {
    const packageRoot = join(root, 'packages', 'server')
    const bin = join(packageRoot, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'novel-workbench-server.mjs'), '// built worktree entry\n')
    writeStandaloneBundle(packageRoot)
    writePluginDependency(packageRoot)
    mkdirSync(join(root, 'works'), { recursive: true })

    const resolution = resolveServerEntry(root)
    assert.equal(resolution.fallback, false)
    assert.equal(resolution.entry, join(bin, 'novel-workbench-server.mjs'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('resolveServerEntry reports a missing fallback entry', () => {
  const worktree = mkdtempSync(join(tmpdir(), 'dsh-wt-no-fallback-'))
  const fallbackRoot = mkdtempSync(join(tmpdir(), 'dsh-wt-fallback-missing-'))
  try {
    mkdirSync(join(worktree, 'works'), { recursive: true })
    const fallbackEntry = join(fallbackRoot, 'bin', 'novel-workbench-server.mjs')
    assert.throws(
      () => resolveServerEntry(worktree, { fallbackEntry }),
      (error: any) => {
        assert.equal(error.code, 'server_entry_missing')
        assert.match(error.message, /does not exist/)
        return true
      },
    )
  } finally {
    rmSync(worktree, { recursive: true, force: true })
    rmSync(fallbackRoot, { recursive: true, force: true })
  }
})

test('resolveServerEntry reports an incomplete fallback bundle', () => {
  const worktree = mkdtempSync(join(tmpdir(), 'dsh-wt-no-bundle-'))
  const fallbackRoot = mkdtempSync(join(tmpdir(), 'dsh-wt-fallback-unbuilt-'))
  try {
    mkdirSync(join(worktree, 'works'), { recursive: true })
    const packageRoot = join(fallbackRoot, 'packages', 'server')
    mkdirSync(join(packageRoot, 'bin'), { recursive: true })
    const fallbackEntry = join(packageRoot, 'bin', 'novel-workbench-server.mjs')
    writeFileSync(fallbackEntry, '// fallback entry\n')
    assert.throws(
      () => resolveServerEntry(worktree, { fallbackEntry }),
      (error: any) => {
        assert.equal(error.code, 'server_bundle_missing')
        assert.match(error.message, /reinstall the plugin/)
        return true
      },
    )
  } finally {
    rmSync(worktree, { recursive: true, force: true })
    rmSync(fallbackRoot, { recursive: true, force: true })
  }
})

test('the plugin fallback needs no node_modules', () => {
  const worktree = mkdtempSync(join(tmpdir(), 'dsh-wt-no-deps-'))
  const fallbackRoot = mkdtempSync(join(tmpdir(), 'dsh-wt-fallback-installed-'))
  try {
    mkdirSync(join(worktree, 'works'), { recursive: true })
    const packageRoot = join(fallbackRoot, 'packages', 'server')
    mkdirSync(join(packageRoot, 'bin'), { recursive: true })
    const fallbackEntry = join(packageRoot, 'bin', 'novel-workbench-server.mjs')
    writeFileSync(fallbackEntry, '// fallback entry\n')
    writeStandaloneBundle(packageRoot)
    const resolution = resolveServerEntry(worktree, { fallbackEntry })
    assert.equal(resolution.fallback, true)
    assert.equal(resolution.entry, fallbackEntry)
  } finally {
    rmSync(worktree, { recursive: true, force: true })
    rmSync(fallbackRoot, { recursive: true, force: true })
  }
})

test('dependencies resolved outside the worktree do not qualify its own entry', () => {
  ensureStandaloneBuilt()
  const worktree = mkdtempSync(join(tmpdir(), 'dsh-wt-outside-deps-'))
  const outside = mkdtempSync(join(tmpdir(), 'dsh-wt-outside-package-'))
  try {
    const packageRoot = join(worktree, 'packages', 'server')
    mkdirSync(join(packageRoot, 'bin'), { recursive: true })
    writeFileSync(join(packageRoot, 'bin', 'novel-workbench-server.mjs'), '// worktree entry\n')
    writeStandaloneBundle(packageRoot)
    writePluginDependency(outside)
    symlinkSync(join(outside, 'node_modules'), join(worktree, 'node_modules'), 'dir')

    const resolution = resolveServerEntry(worktree)
    assert.equal(resolution.fallback, true)
    assert.equal(realpathSync(resolution.entry), realpathSync(pluginServerEntry))
  } finally {
    rmSync(worktree, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('an old-branch worktree falls back to the plugin server and serves only its own works', async () => {
  ensureStandaloneBuilt()
  const parent = makeParent('dsh-wt-old-')
  const oldRoot = makeOldBranchWorktree(parent, 'old-branch')
  const bridgeToken = 'test-token-old-branch-00000001'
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
  let server: Awaited<ReturnType<typeof manager.ensureServer>> | null = null
  try {
    const resolution = resolveServerEntry(oldRoot)
    assert.equal(resolution.fallback, true)
    assert.equal(realpathSync(resolution.entry), realpathSync(pluginServerEntry))

    server = await manager.ensureServer({ workspaceId: 'ws-old', path: oldRoot })
    const health = await json(`${server.url}/api/health`)
    assert.equal(health.root, realpathSync(oldRoot))
    assert.equal(health.workspaceId, 'ws-old')

    const catalog = await json(`${server.url}/api/novel/catalog`)
    assert.deepEqual(catalog.projects.map((project: any) => project.path), ['works/old-branch-only'])

    const file = await json(`${server.url}/api/novel/file?path=${encodeURIComponent('works/old-branch-only/01_novel/chapters/chapter_001_first.md')}`)
    assert.match(file.content, /old-branch 正文/)
    assert.doesNotMatch(file.content, /主检出正文/)
  } finally {
    if (server) await manager.stopForWorkspace(oldRoot)
    await bridge.close()
    rmSync(parent, { recursive: true, force: true })
  }
})

test('an unbuilt new worktree falls back to the built plugin server and serves a 200 shell', async () => {
  ensureStandaloneBuilt()
  const parent = makeParent('dsh-wt-fresh-')
  const freshRoot = makeUnbuiltWorktree(parent, 'fresh-branch')
  const bridgeToken = 'test-token-fresh-branch-00000002'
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
  let server: Awaited<ReturnType<typeof manager.ensureServer>> | null = null
  try {
    const resolution = resolveServerEntry(freshRoot)
    assert.equal(resolution.fallback, true)
    assert.equal(realpathSync(resolution.entry), realpathSync(pluginServerEntry))

    server = await manager.ensureServer({ workspaceId: 'ws-fresh', path: freshRoot })
    const home = await fetch(`${server.url}/`)
    assert.equal(home.status, 200)
    assert.match(String(home.headers.get('content-type') || ''), /text\/html/)
    assert.match(await home.text(), /workbench-standalone/)

    const health = await json(`${server.url}/api/health`)
    assert.equal(health.root, realpathSync(freshRoot))
    const catalog = await json(`${server.url}/api/novel/catalog`)
    assert.deepEqual(catalog.projects.map((project: any) => project.path), ['works/fresh-branch-only'])
    const file = await json(`${server.url}/api/novel/file?path=${encodeURIComponent('works/fresh-branch-only/01_novel/chapters/chapter_001_first.md')}`)
    assert.match(file.content, /fresh-branch 正文/)
    assert.doesNotMatch(file.content, /主检出正文/)
  } finally {
    if (server) await manager.stopForWorkspace(freshRoot)
    await bridge.close()
    rmSync(parent, { recursive: true, force: true })
  }
})

test('a child that reports another root is killed and refused', async () => {
  ensureStandaloneBuilt()
  const root = mkdtempSync(join(tmpdir(), 'dsh-wt-mismatch-'))
  mkdirSync(join(root, 'works'), { recursive: true })
  mkdirSync(join(root, '.git'), { recursive: true })
  let killed = false
  const spawnRecords: string[][] = []
  const fakeSpawn = ((_command: string, args: string[]) => {
    spawnRecords.push(args)
    const child = new EventEmitter() as EventEmitter & {
      pid: number
      stdout: PassThrough
      stderr: PassThrough
      unref: () => void
      kill: () => void
    }
    child.pid = 45000 + spawnRecords.length
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.unref = () => {}
    child.kill = () => { killed = true }
    setTimeout(() => {
      child.stdout.write(`${JSON.stringify({
        event: 'ready',
        url: 'http://127.0.0.1:59999',
        port: 59999,
        pid: child.pid,
        root: join(root, 'some-other-root'),
      })}\n`)
    }, 0)
    return child
  }) as never
  const manager = createServerManager({
    bridgeUrl: 'http://127.0.0.1:1',
    bridgeToken: 'test-token-root-mismatch',
    getSettings: async () => ({ defaultPort: 0, enableLanReader: false }),
    storage: memoryStorage(),
    log: () => {},
    deps: { spawn: fakeSpawn, fetch: offlineFetch() },
  })
  try {
    await assert.rejects(
      manager.ensureServer({ workspaceId: 'ws-mismatch', path: root }),
      (error: any) => {
        assert.equal(error.code, 'server_root_mismatch')
        assert.match(error.message, /reported root/)
        return true
      },
    )
    assert.equal(killed, true)
    assert.equal(spawnRecords.length, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the Zhuque key setting reaches the server process and an empty one passes nothing', async () => {
  const cases = [
    { prefix: 'dsh-zhuque-set-', zhuqueApiKey: 'zhuque-fake-key' },
    { prefix: 'dsh-zhuque-unset-', zhuqueApiKey: '' },
  ]
  const envs: Array<Record<string, string | undefined>> = []
  for (const [index, entry] of cases.entries()) {
    const root = mkdtempSync(join(tmpdir(), entry.prefix))
    const fakeSpawn = ((_command: string, _args: string[], options: { env?: Record<string, string | undefined> }) => {
      envs.push(options.env ?? {})
      const child = new EventEmitter() as EventEmitter & {
        pid: number
        stdout: PassThrough
        stderr: PassThrough
        unref: () => void
        kill: () => void
      }
      child.pid = 46000 + index
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.unref = () => {}
      child.kill = () => {}
      setTimeout(() => {
        child.stdout.write(`${JSON.stringify({ event: 'ready', url: 'http://127.0.0.1:59998', port: 59998, pid: child.pid, root })}\n`)
      }, 0)
      return child
    }) as never
    const manager = createServerManager({
      bridgeUrl: 'http://127.0.0.1:1',
      bridgeToken: 'test-token-root-mismatch',
      getSettings: async () => ({ defaultPort: 0, enableLanReader: false, zhuqueApiKey: entry.zhuqueApiKey }),
      storage: memoryStorage(),
      log: () => {},
      deps: { spawn: fakeSpawn, fetch: offlineFetch() },
    })
    try {
      await manager.ensureServer({ workspaceId: 'ws-zhuque', path: root })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
  assert.equal(envs.length, 2)
  assert.equal(envs[0].NOVEL_ZHUQUE_API_KEY, 'zhuque-fake-key')
  assert.equal(Object.hasOwn(envs[1], 'NOVEL_ZHUQUE_API_KEY'), false, 'an empty setting passes no key at all')
  assert.ok(envs[0].NOVEL_WORKBENCH_BRIDGE_TOKEN, 'the bridge token is still passed')
})

test('a fixed main defaultPort is not applied to a worktree', async () => {
  ensureStandaloneBuilt()
  const parent = makeParent('dsh-wt-fixed-port-')
  const worktree = makeOldBranchWorktree(parent, 'fixed-branch')
  const fixedPort = await freePort()
  const bridgeToken = 'test-token-fixed-port'
  const bridge = await startBridgeServer({
    token: bridgeToken,
    onDispatch: async () => ({ ok: true }),
    onActiveProject: async () => {},
  })
  const manager = createServerManager({
    bridgeUrl: bridge.url,
    bridgeToken,
    getSettings: async () => ({ defaultPort: fixedPort, enableLanReader: false }),
    storage: memoryStorage(),
    log: () => {},
  })
  let mainServer: Awaited<ReturnType<typeof manager.ensureServer>> | null = null
  let worktreeServer: Awaited<ReturnType<typeof manager.ensureServer>> | null = null
  try {
    mainServer = await manager.ensureServer({ workspaceId: 'ws-fixed-main', path: parent })
    worktreeServer = await manager.ensureServer({ workspaceId: 'ws-fixed-worktree', path: worktree })
    assert.equal(mainServer.port, fixedPort)
    assert.notEqual(worktreeServer.port, fixedPort)
    assert.notEqual(mainServer.port, worktreeServer.port)
    const health = await json(`${mainServer.url}/api/health`)
    assert.equal(health.port, fixedPort)
  } finally {
    if (mainServer) await manager.stopForWorkspace(parent)
    if (worktreeServer) await manager.stopForWorkspace(worktree)
    await bridge.close()
    rmSync(parent, { recursive: true, force: true })
  }
})

test('a main checkout and a worktree run on separate ports with isolated works and active-work state', async () => {
  ensureStandaloneBuilt()
  const parent = makeParent('dsh-wt-pair-')
  const firstRoot = parent
  const secondRoot = makeOldBranchWorktree(parent, 'branch-a')
  const bridgeToken = 'test-token-branch-pair-00000003'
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
  let first: Awaited<ReturnType<typeof manager.ensureServer>> | null = null
  let second: Awaited<ReturnType<typeof manager.ensureServer>> | null = null
  try {
    first = await manager.ensureServer({ workspaceId: 'ws-main', path: firstRoot })
    second = await manager.ensureServer({ workspaceId: 'ws-branch-a', path: secondRoot })
    assert.notEqual(first.port, second.port)
    assert.notEqual(first.workspaceId, second.workspaceId)

    const firstHealth = await json(`${first.url}/api/health`)
    const secondHealth = await json(`${second.url}/api/health`)
    assert.equal(firstHealth.root, realpathSync(firstRoot))
    assert.equal(secondHealth.root, realpathSync(secondRoot))

    const firstCatalog = await json(`${first.url}/api/novel/catalog`)
    const secondCatalog = await json(`${second.url}/api/novel/catalog`)
    assert.deepEqual(firstCatalog.projects.map((project: any) => project.path), ['works/main-only'])
    assert.deepEqual(secondCatalog.projects.map((project: any) => project.path), ['works/branch-a-only'])

    const firstRecord = JSON.parse(readFileSync(join(firstRoot, '.novel-workbench', 'workbench-server.json'), 'utf8'))
    const secondRecord = JSON.parse(readFileSync(join(secondRoot, '.novel-workbench', 'workbench-server.json'), 'utf8'))
    assert.equal(firstRecord.port, first.port)
    assert.equal(secondRecord.port, second.port)

    await json(`${first.url}/api/novel/active-project`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: activeProjectBody('main-only', '主检出作品'),
    })
    await json(`${second.url}/api/novel/active-project`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: activeProjectBody('branch-a-only', '分支作品'),
    })

    const firstActive = JSON.parse(readFileSync(join(firstRoot, '.novel-workbench', 'active-work.json'), 'utf8'))
    const secondActive = JSON.parse(readFileSync(join(secondRoot, '.novel-workbench', 'active-work.json'), 'utf8'))
    assert.equal(firstActive.path, 'works/main-only')
    assert.equal(firstActive.title, '主检出作品')
    assert.equal(secondActive.path, 'works/branch-a-only')
    assert.equal(secondActive.title, '分支作品')
  } finally {
    if (first) await manager.stopForWorkspace(firstRoot)
    if (second) await manager.stopForWorkspace(secondRoot)
    await bridge.close()
    rmSync(parent, { recursive: true, force: true })
  }
})
