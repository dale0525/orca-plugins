import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'orca/testing'
import { startBridgeServer } from '../src/bridge-server.ts'
import { createServerManager } from '../src/server-manager.ts'

const pluginRoot = fileURLToPath(new URL('..', import.meta.url))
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

/** A main checkout under a path that contains a space, like the real Application Support dir. */
function makeSpacedRoot(base: string): string {
  const root = join(base, 'Application Support', 'novel-workbench')
  mkdirSync(join(root, '.git'), { recursive: true })
  mkdirSync(join(root, 'works'), { recursive: true })
  writeWork(root, 'main-only', '主检出作品', '主检出正文')
  return root
}

function memoryStorage() {
  const data: Record<string, unknown> = {}
  return {
    async get(key: string) {
      return Object.hasOwn(data, key) ? data[key] : null
    },
    async set(key: string, value: unknown) {
      data[key] = value
      return { ok: true }
    },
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

async function json(url: string): Promise<any> {
  const response = await fetch(url)
  assert.equal(response.status, 200, `${url} returned ${response.status}`)
  return response.json()
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return Boolean(error && (error as NodeJS.ErrnoException).code === 'EPERM')
  }
}

test('a non-Node host executable resolves the real node and starts the server (red before the fix)', async () => {
  ensureStandaloneBuilt()
  const originalExecPath = process.execPath
  const originalPath = process.env.PATH
  const originalNodeOverride = process.env.NOVEL_WORKBENCH_NODE
  const base = mkdtempSync(join(tmpdir(), 'dsh-node-host-'))
  const root = makeSpacedRoot(base)
  // A stand-in for Orca's Bun AOT host: it treats the server entry as an unknown subcommand.
  const fakeRuntime = join(base, 'orca-runtime')
  writeFileSync(fakeRuntime, '#!/bin/sh\nprintf \'Unknown command: %s\\n\' "$1" >&2\nexit 1\n')
  chmodSync(fakeRuntime, 0o755)

  // Make the genuine node discoverable on PATH, then make the host look like orca-runtime.
  process.env.PATH = `${dirname(originalExecPath)}${delimiter}${originalPath ?? ''}`
  delete process.env.NOVEL_WORKBENCH_NODE
  Object.defineProperty(process, 'execPath', { value: fakeRuntime, configurable: true, writable: true })

  const bridgeToken = 'runtime-bridge-token'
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
    server = await manager.ensureServer({ workspaceId: 'ws-spaced', path: root })
    const health = await json(`${server.url}/api/health`)
    assert.equal(health.root, realpathSync(root))
    assert.equal(health.workspaceId, 'ws-spaced')
    // The child really ran under node, not the fake host.
    assert.equal(server.pid > 0, true)
  } finally {
    Object.defineProperty(process, 'execPath', { value: originalExecPath, configurable: true, writable: true })
    if (originalPath === undefined) delete process.env.PATH
    else process.env.PATH = originalPath
    if (originalNodeOverride === undefined) delete process.env.NOVEL_WORKBENCH_NODE
    else process.env.NOVEL_WORKBENCH_NODE = originalNodeOverride
    if (server) await manager.stopForWorkspace(root)
    await bridge.close()
    rmSync(base, { recursive: true, force: true })
  }
})

test('a real server starts, restarts twice and serves health under a spaced path, with LAN access on and off', async () => {
  ensureStandaloneBuilt()
  const base = mkdtempSync(join(tmpdir(), 'dsh-node-real-'))
  const root = makeSpacedRoot(base)
  const bridgeToken = 'runtime-bridge-token'
  const bridge = await startBridgeServer({
    token: bridgeToken,
    onDispatch: async () => ({ ok: true }),
    onActiveProject: async () => {},
  })
  try {
    // --- LAN access off: ephemeral port, two restarts, each a new live pid. ---
    const offline = createServerManager({
      bridgeUrl: bridge.url,
      bridgeToken,
      getSettings: async () => ({ defaultPort: 0, enableLanReader: false, enableLanAccess: false }),
      storage: memoryStorage(),
      log: () => {},
    })
    let first: Awaited<ReturnType<typeof offline.ensureServer>> | null = null
    let second: Awaited<ReturnType<typeof offline.ensureServer>> | null = null
    let third: Awaited<ReturnType<typeof offline.ensureServer>> | null = null
    try {
      first = await offline.ensureServer({ workspaceId: 'ws-real', path: root })
      const health = await json(`${first.url}/api/health`)
      assert.equal(health.root, realpathSync(root))
      assert.equal(first.lanEnabled, false)

      second = await offline.restartServer({ workspaceId: 'ws-real', path: root })
      assert.notEqual(second.pid, first.pid)
      assert.equal(isAlive(first.pid), false, 'the previous server must be stopped by restart')
      const secondHealth = await json(`${second.url}/api/health`)
      assert.equal(secondHealth.pid, second.pid)

      third = await offline.restartServer({ workspaceId: 'ws-real', path: root })
      assert.notEqual(third.pid, second.pid)
      assert.equal(isAlive(second.pid), false, 'the second server must be stopped by the next restart')
      const thirdHealth = await json(`${third.url}/api/health`)
      assert.equal(thirdHealth.pid, third.pid)
    } finally {
      await offline.stopForWorkspace(root)
    }

    // --- LAN access on: ready reports lanEnabled / lanUrls; health is reachable. ---
    const lanPort = await freePort()
    const lan = createServerManager({
      bridgeUrl: bridge.url,
      bridgeToken,
      getSettings: async () => ({ defaultPort: 0, lanAccessPort: lanPort, enableLanReader: false, enableLanAccess: true }),
      storage: memoryStorage(),
      log: () => {},
    })
    let lanServer: Awaited<ReturnType<typeof lan.ensureServer>> | null = null
    try {
      lanServer = await lan.ensureServer({ workspaceId: 'ws-lan', path: root })
      assert.equal(lanServer.lanEnabled, true)
      assert.equal(lanServer.port, lanPort)
      assert.equal(Array.isArray(lanServer.lanUrls), true)
      const health = await json(`${lanServer.url}/api/health`)
      assert.equal(health.root, realpathSync(root))
      assert.equal(health.lanEnabled, true)
      assert.equal(Array.isArray(health.lanUrls), true)
    } finally {
      await lan.stopForWorkspace(root)
    }
  } finally {
    await bridge.close()
    rmSync(base, { recursive: true, force: true })
  }
})
