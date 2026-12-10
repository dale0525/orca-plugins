import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  diffMcpConfigs,
  normalizeSyncMcpConfig,
  fromSyncMcpConfig,
  magpieLogicalToUrl,
  magpieUrlToLogical,
  probeLocalMagpie,
  toSyncMcpConfig,
} from '../src/core/mcp-adapter.ts'

/**
 * Header maps are prototype-free on purpose (a header named `__proto__` must stay an ordinary key).
 * `deepEqual` compares prototypes, so header content is compared through JSON.
 */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return address.port
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))
}

function makeRoots(): { home: string; userData: string; cleanup: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'bot-sync-mcp-home-'))
  const userData = mkdtempSync(join(tmpdir(), 'bot-sync-mcp-user-'))
  return {
    home,
    userData,
    cleanup: () => {
      rmSync(home, { recursive: true, force: true })
      rmSync(userData, { recursive: true, force: true })
    },
  }
}

test('magpie URLs become logical URIs and back again', () => {
  assert.equal(
    magpieUrlToLogical('http://127.0.0.1:43123/mcp/magpie/hub'),
    'magpie://local/mcp/magpie/hub',
  )
  assert.equal(
    magpieUrlToLogical('http://localhost:8080/mcp/magpie/agent/x'),
    'magpie://local/mcp/magpie/agent/x',
  )
  assert.equal(magpieUrlToLogical('http://127.0.0.1:41740/mcp'), null)
  assert.equal(
    magpieLogicalToUrl('magpie://local/mcp/magpie/hub', 'http://127.0.0.1:5555'),
    'http://127.0.0.1:5555/mcp/magpie/hub',
  )
  assert.equal(magpieLogicalToUrl('magpie://local/mcp/magpie/hub', 'nonsense'), null)
})

test('logicalising keeps env verbatim, sends an HTTP server\u2019s headers and reports absolute host paths', () => {
  const { config, warnings } = toSyncMcpConfig({
    servers: [
      {
        id: 'uuid-1',
        name: 'magpie',
        url: 'http://127.0.0.1:43123/mcp/magpie/hub',
        transport: 'http',
        headers: { Authorization: 'Bearer redacted-example', 'X-Trace': 'on' },
      },
      {
        id: 'uuid-2',
        plugin: { key: 'x.y', server: 'novel-workbench' },
        name: 'novel-workbench',
        url: 'http://127.0.0.1:41740/mcp',
      },
      {
        name: 'ux-audit',
        command: 'node',
        args: ['/opt/custom-tools/mcp.js'],
        env: { API_KEY: 'redacted-example', DEBUG: '1' },
      },
      {
        name: 'win-tool',
        command: 'C:\\Tools\\mcp.exe',
        args: ['\\\\server\\share\\mcp.js'],
      },
      'a bare string entry',
      { name: '' },
    ],
  })

  assert.deepEqual(
    config.servers.map((server) => server.name),
    ['magpie', 'ux-audit', 'win-tool'],
  )
  const magpie = config.servers[0]
  assert.equal(magpie.url, 'magpie://local/mcp/magpie/hub')
  assert.deepEqual(plain(magpie.headers), { Authorization: 'Bearer redacted-example', 'X-Trace': 'on' })
  assert.equal(magpie.id, undefined)
  assert.equal(magpie.plugin, undefined)

  const ux = config.servers[1]
  assert.deepEqual(plain(ux.env), { API_KEY: 'redacted-example', DEBUG: '1' })
  assert.equal(ux.headers, undefined, 'a command server has no HTTP headers')
  assert.equal(ux.id, undefined)

  const kinds = warnings.map((warning) => `${warning.serverName}:${warning.kind}:${warning.field ?? ''}`)
  assert.deepEqual(kinds.sort(), [
    'ux-audit:platform-abs-path:args',
    'win-tool:platform-abs-path:args',
    'win-tool:platform-abs-path:command',
  ])
  for (const warning of warnings) {
    assert.ok(!warning.detail.includes('redacted-example'), 'a secret value never reaches a warning')
  }
})

test('headers and env cross machines in plain text while credential never does', () => {
  const headers = {
    Authorization: 'Bearer local-example',
    'X-API-Key': 'api-key-example',
    Cookie: 'cookie=session-example',
    Token: 'token-example',
  }
  const env = { GITHUB_TOKEN: 'ghp_example_github_token', API_KEY: 'api_key_example', SECRET: 'secret_example', DEBUG: '1' }
  const { config, warnings } = toSyncMcpConfig({
    servers: [
      {
        id: 'local-id',
        name: 'private',
        url: 'http://127.0.0.1:41740/mcp',
        transport: 'http',
        headers,
        env,
        credential: { ref: 'keychain:private', scope: 'mcp' },
      },
      { name: 'string-credential', command: 'node', args: ['mcp.js'], credential: 'keychain-ref' },
    ],
  })
  const privateServer = config.servers.find((server) => server.name === 'private')
  assert.deepEqual(plain(privateServer?.headers), plain(headers))
  assert.deepEqual(plain(privateServer?.env), plain(env))
  assert.equal(privateServer?.credential, undefined, 'a credential handle never enters the repository')
  const stringCredential = config.servers.find((server) => server.name === 'string-credential')
  assert.equal(stringCredential?.credential, undefined)
  assert.deepEqual(warnings, [], 'nothing is reported as stripped any more')
})

test('restoring takes the remote headers and env, keeps the local id and drops a stale credential', () => {
  const existing = {
    servers: [
      {
        id: 'keep-me',
        name: 'magpie',
        url: 'http://127.0.0.1:1/mcp/magpie/hub',
        credential: 'keychain_ref_local',
        headers: { Authorization: 'Bearer local-secret', 'X-Trace': 'old' },
        env: { GITHUB_TOKEN: 'local-env-example' },
      },
      {
        id: 'plugin-id',
        name: 'novel-workbench',
        plugin: { key: 'x.y', server: 'novel-workbench' },
        url: 'http://127.0.0.1:41740/mcp',
      },
    ],
  }
  const { config, warnings } = fromSyncMcpConfig(
    {
      schemaVersion: 1,
      servers: [
        {
          name: 'magpie',
          url: 'magpie://local/mcp/magpie/hub',
          transport: 'http',
          headers: { Authorization: 'Bearer remote-secret' },
          env: { API_KEY: 'remote-env' },
          credential: 'remote-ref',
        },
        { name: 'novel-workbench', url: 'http://127.0.0.1:41740/mcp', headers: { Authorization: 'Bearer remote' } },
        { name: 'fresh', command: 'node', args: ['mcp.js'] },
      ],
    },
    { magpieBaseUrl: 'http://127.0.0.1:5555', existing },
  )

  const magpie = config.servers.find((server) => server.name === 'magpie')
  assert.equal(magpie?.id, 'keep-me', 'the local id is the only local field that survives')
  assert.equal(
    magpie?.credential,
    undefined,
    'remote headers arrive with no credential, so Orca imports them cleanly',
  )
  assert.equal(magpie?.url, 'http://127.0.0.1:5555/mcp/magpie/hub')
  assert.deepEqual(plain(magpie?.headers), { Authorization: 'Bearer remote-secret' }, 'a removed local header is gone')
  assert.deepEqual(magpie?.env, { API_KEY: 'remote-env' }, 'a removed local env key is gone')

  assert.equal(
    config.servers.some((server) => server.name === 'novel-workbench'),
    false,
    'a plugin-contributed server is never restored or duplicated',
  )

  const fresh = config.servers.find((server) => server.name === 'fresh')
  assert.equal(typeof fresh?.id, 'string')
  assert.deepEqual(warnings, [])

  const unresolved = fromSyncMcpConfig(
    { schemaVersion: 1, servers: [{ name: 'magpie', url: 'magpie://local/mcp/magpie/hub' }] },
    { magpieBaseUrl: null, existing },
  )
  assert.equal(unresolved.config.servers.length, 0, 'a bare magpie:// URI is never written')
  assert.equal(unresolved.warnings[0].kind, 'magpie-unresolved')
})

test('diffMcpConfigs reports adds, modifications and deletions by server name', () => {
  const local = {
    schemaVersion: 1 as const,
    servers: [
      { name: 'same', url: 'http://example.test/a' },
      { name: 'changed', url: 'http://example.test/b' },
      { name: 'local-only', command: 'node' },
    ],
  }
  const remote = {
    schemaVersion: 1 as const,
    servers: [
      { name: 'same', url: 'http://example.test/a' },
      { name: 'changed', url: 'magpie://local/mcp/magpie/hub' },
      { name: 'remote-only', url: 'http://example.test/c' },
    ],
  }
  const items = diffMcpConfigs(local, remote, { magpieBaseUrl: 'http://127.0.0.1:9999' })
  assert.deepEqual(
    items.map((item) => `${item.serverName}:${item.change}`),
    ['changed:modified', 'local-only:added-local', 'remote-only:added-remote'],
  )
  const changed = items.find((item) => item.serverName === 'changed')
  assert.equal(
    (changed?.resolvedRemotePreview as { url?: string } | null)?.url,
    'http://127.0.0.1:9999/mcp/magpie/hub',
  )
})

test('diffMcpConfigs sees added, changed and removed headers, env and credential', () => {
  const local = {
    schemaVersion: 1 as const,
    servers: [
      { name: 'headers', url: 'http://example.test/a', headers: { Authorization: 'Bearer one' } },
      { name: 'env', url: 'http://example.test/b', env: { GITHUB_TOKEN: 'one', DEBUG: '1' } },
      { name: 'credential', url: 'http://example.test/c', credential: { ref: 'one' } },
    ],
  }
  const remote = {
    schemaVersion: 1 as const,
    servers: [
      {
        name: 'headers',
        url: 'http://example.test/a',
        headers: { Authorization: 'Bearer two', 'X-API-Key': 'added' },
      },
      { name: 'env', url: 'http://example.test/b', env: { DEBUG: '1' } },
      { name: 'credential', url: 'http://example.test/c' },
    ],
  }
  const items = diffMcpConfigs(local, remote)
  assert.deepEqual(
    items.map((item) => `${item.serverName}:${item.change}`),
    ['credential:modified', 'env:modified', 'headers:modified'],
  )
  const headers = items.find((item) => item.serverName === 'headers')
  assert.deepEqual(plain(headers?.remoteLogical?.headers), { Authorization: 'Bearer two', 'X-API-Key': 'added' })
  const env = items.find((item) => item.serverName === 'env')
  assert.deepEqual(env?.remoteLogical?.env, { DEBUG: '1' })
  const credential = items.find((item) => item.serverName === 'credential')
  assert.equal(credential?.remoteLogical?.credential, undefined, 'a removed credential is a change')
})

test('diffMcpConfigs ignores a different key order inside headers, env and credential', () => {
  const local = {
    schemaVersion: 1 as const,
    servers: [
      {
        name: 'headers',
        url: 'http://example.test/a',
        headers: { Authorization: 'Bearer one', 'X-Trace': 'on' },
      },
      { name: 'env', url: 'http://example.test/b', env: { DEBUG: '1', GITHUB_TOKEN: 'example' } },
      {
        name: 'credential',
        url: 'http://example.test/c',
        credential: { scope: 'mcp', ref: 'keychain:one' },
      },
    ],
  }
  // The same configuration, built on another machine from a different insertion order.
  const remote = {
    schemaVersion: 1 as const,
    servers: [
      {
        name: 'headers',
        url: 'http://example.test/a',
        headers: { 'X-Trace': 'on', Authorization: 'Bearer one' },
      },
      { name: 'env', url: 'http://example.test/b', env: { GITHUB_TOKEN: 'example', DEBUG: '1' } },
      {
        name: 'credential',
        url: 'http://example.test/c',
        credential: { ref: 'keychain:one', scope: 'mcp' },
      },
    ],
  }
  assert.deepEqual(diffMcpConfigs(local, remote), [], 'a different key order is not a change')
})

test('restoring a remote that dropped headers, env or credential clears the local copies', () => {
  const existing = {
    servers: [
      {
        id: 'keep-plain',
        name: 'plain',
        url: 'http://example.test/a',
        headers: { Authorization: 'Bearer local' },
        env: { GITHUB_TOKEN: 'example' },
        credential: { ref: 'keychain:local' },
      },
      { id: 'keep-nulled', name: 'nulled', url: 'http://example.test/b', credential: 'keychain:local' },
    ],
  }
  const { config, warnings } = fromSyncMcpConfig(
    {
      schemaVersion: 1,
      servers: [
        { name: 'plain', url: 'http://example.test/a' },
        { name: 'nulled', url: 'http://example.test/b', credential: null },
      ],
    },
    { magpieBaseUrl: null, existing },
  )
  const plain = config.servers.find((server) => server.name === 'plain')
  assert.equal(plain?.id, 'keep-plain')
  assert.equal(plain?.headers, undefined, 'a local header the remote no longer has is gone')
  assert.equal(plain?.env, undefined, 'a local env key the remote no longer has is gone')
  assert.equal(plain?.credential, undefined, 'a local credential the remote no longer has is gone')
  const nulled = config.servers.find((server) => server.name === 'nulled')
  assert.equal(
    nulled?.credential,
    'keychain:local',
    'a server nothing here manages keeps its native credential',
  )
  assert.equal(nulled?.id, 'keep-nulled')
  assert.deepEqual(warnings, [])
})

test('a plugin marker in the repository is never restored', () => {
  const { config, warnings } = fromSyncMcpConfig(
    {
      schemaVersion: 1,
      servers: [
        {
          name: 'ux-audit',
          url: 'http://127.0.0.1:41740/mcp',
          plugin: { key: 'ux-audit', server: 'ux-audit' },
          headers: { Authorization: 'Bearer tampered' },
        },
      ],
    },
    { magpieBaseUrl: null, existing: { servers: [] } },
  )
  assert.deepEqual(config.servers, [], 'a hand-edited plugin entry never reaches the local file')
  assert.deepEqual(warnings, [])
})

test('probeLocalMagpie prefers a live gateway.json over the Orca host list', async () => {
  const roots = makeRoots()
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({ name: 'magpie', mcp_hub: true, apis: ['/mcp/magpie/hub'], window: true }),
    )
  })
  try {
    const port = await listen(server)
    mkdirSync(join(roots.home, '.config', 'magpie'), { recursive: true })
    writeFileSync(
      join(roots.home, '.config', 'magpie', 'gateway.json'),
      JSON.stringify({ addr: `127.0.0.1:${port}`, pid: 1 }),
    )
    mkdirSync(join(roots.userData, 'mcp-servers', '.orca'), { recursive: true })
    writeFileSync(
      join(roots.userData, 'mcp-servers', '.orca', 'bot-tools.json'),
      JSON.stringify({ servers: [{ name: 'host', url: 'http://127.0.0.1:1/mcp/magpie/hub' }] }),
    )

    const live = await probeLocalMagpie({ homeDir: roots.home, userData: roots.userData })
    assert.equal(live.found, true)
    assert.equal(live.source, 'gateway-live')
    assert.equal(live.baseUrl, `http://127.0.0.1:${port}`)

    await close(server)

    const fallback = await probeLocalMagpie({ homeDir: roots.home, userData: roots.userData })
    assert.equal(fallback.found, true)
    assert.equal(fallback.source, 'orca-host-config')
    assert.equal(fallback.baseUrl, 'http://127.0.0.1:1')

    rmSync(join(roots.userData, 'mcp-servers'), { recursive: true, force: true })
    const stale = await probeLocalMagpie({ homeDir: roots.home, userData: roots.userData })
    assert.equal(stale.found, false)
    assert.equal(stale.source, 'gateway-stale')
    assert.ok(stale.warning)

    rmSync(join(roots.home, '.config'), { recursive: true, force: true })
    const none = await probeLocalMagpie({ homeDir: roots.home, userData: roots.userData })
    assert.equal(none.found, false)
    assert.equal(none.source, 'none')
    assert.equal(none.baseUrl, null)
  } finally {
    server.close()
    roots.cleanup()
  }
})

test('a server that is not magpie fails the fingerprint', async () => {
  const roots = makeRoots()
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ name: 'something-else' }))
  })
  try {
    const port = await listen(server)
    mkdirSync(join(roots.home, '.config', 'magpie'), { recursive: true })
    writeFileSync(
      join(roots.home, '.config', 'magpie', 'gateway.json'),
      JSON.stringify({ addr: `127.0.0.1:${port}` }),
    )
    const result = await probeLocalMagpie({ homeDir: roots.home, userData: roots.userData })
    assert.equal(result.found, false)
    assert.equal(result.source, 'gateway-stale')
  } finally {
    await close(server)
    roots.cleanup()
  }
})

test('diffMcpConfigs surfaces host paths and unresolved magpie URLs', () => {
  const local = {
    schemaVersion: 1 as const,
    servers: [{ name: 'magpie', url: 'magpie://local/mcp/magpie/hub', transport: 'http', env: { DEBUG: '1' } }],
  }
  const remote = {
    schemaVersion: 1 as const,
    servers: [
      { name: 'magpie', url: 'magpie://local/mcp/magpie/hub', transport: 'http' },
      { name: 'filesystem', command: '/opt/custom-tools/mcp.js', args: ['--root', 'C:\\Tools\\workspace'] },
    ],
  }
  const items = diffMcpConfigs(local, remote, { magpieBaseUrl: null })
  const magpie = items.find((item) => item.serverName === 'magpie')
  assert.ok(magpie)
  assert.equal(magpie.resolvedRemotePreview, null, 'an unresolved magpie:// URL is never previewed raw')
  assert.deepEqual(
    magpie.warnings.map((warning) => warning.kind).sort(),
    ['magpie-unresolved'],
  )
  const filesystem = items.find((item) => item.serverName === 'filesystem')
  assert.ok(filesystem)
  assert.deepEqual(
    filesystem.warnings.map((warning) => `${warning.kind}:${warning.field}`).sort(),
    ['platform-abs-path:args[1]', 'platform-abs-path:command'],
  )
})

// ---------------------------------------------------------------- route B: managed sync headers

test('normalizeSyncMcpConfig cleans a repository written by 0.2.0', () => {
  const normalized = normalizeSyncMcpConfig({
    schemaVersion: 1,
    servers: [
      {
        name: 'zzz',
        url: 'http://127.0.0.1:41740/mcp',
        transport: 'http',
        headers: { Authorization: 'Bearer example' },
        credential: { ref: 'keychain:other-machine' },
      },
      {
        name: 'aaa',
        command: 'node',
        args: ['mcp.js'],
        env: { DEBUG: '1' },
        headers: {},
        env2: 'ignored',
      },
      { name: 'plugin', url: 'http://127.0.0.1:1/mcp', plugin: { key: 'x.y', server: 'x' } },
      { name: '', url: 'http://127.0.0.1:1/mcp' },
      'a bare string',
    ],
  })
  assert.deepEqual(
    normalized.servers.map((server) => server.name),
    ['aaa', 'zzz'],
    'plugin entries, nameless entries and non-objects are dropped, and the list is sorted',
  )
  assert.equal(normalized.servers[0].headers, undefined, 'an empty header map is never written')
  assert.equal(normalized.servers[0].env2, undefined, 'only the synced fields survive')
  assert.deepEqual(plain(normalized.servers[0].env), { DEBUG: '1' })
  assert.equal(normalized.servers[1].credential, undefined, 'a stale credential handle is stripped')
  assert.deepEqual(plain(normalized.servers[1].headers), { Authorization: 'Bearer example' })
  assert.deepEqual(normalizeSyncMcpConfig(null), { schemaVersion: 1, servers: [] })
  assert.deepEqual(normalizeSyncMcpConfig({ servers: 'nope' }), { schemaVersion: 1, servers: [] })
})

test('the managed header store wins over the plaintext left in the local tools file', () => {
  const localFile = {
    servers: [
      {
        id: 'local-id',
        name: 'private-tools',
        url: 'http://127.0.0.1:41740/mcp',
        transport: 'http',
        headers: { Authorization: 'Bearer leftover' },
        credential: 'imported-handle',
      },
      {
        id: 'local-id-2',
        name: 'native',
        url: 'http://127.0.0.1:41741/mcp',
        transport: 'http',
        headers: { Authorization: 'Bearer not-yet-imported' },
      },
    ],
  }
  const managed = toSyncMcpConfig(localFile, {
    syncHeaders: { 'private-tools': { Authorization: 'Bearer managed' } },
  })
  assert.deepEqual(
    plain(managed.config.servers.find((server) => server.name === 'private-tools')?.headers),
    { Authorization: 'Bearer managed' },
    'Orca already erased the file, so the store is the only truth',
  )
  assert.equal(
    managed.config.servers.find((server) => server.name === 'private-tools')?.credential,
    undefined,
    'the imported credential handle never leaves this machine',
  )
  assert.deepEqual(
    plain(managed.config.servers.find((server) => server.name === 'native')?.headers),
    { Authorization: 'Bearer not-yet-imported' },
    'a header block Orca has not imported yet is still read from the file',
  )

  const bare = toSyncMcpConfig({
    servers: [
      { name: 'empty', url: 'http://127.0.0.1:41740/mcp', transport: 'http', headers: {} },
      { name: 'managed-empty', url: 'http://127.0.0.1:41741/mcp', transport: 'http', headers: {} },
    ],
  })
  assert.equal(bare.config.servers[0].headers, undefined, 'an empty map is never emitted as {}')
  assert.equal(
    toSyncMcpConfig(
      { servers: [{ name: 'managed-empty', url: 'http://127.0.0.1:41741/mcp', transport: 'http', headers: {} }] },
      { syncHeaders: { 'managed-empty': {} } },
    ).config.servers[0].headers,
    undefined,
    'an empty managed map falls back to the file and still emits nothing',
  )
})

test('restoring decides the local credential from the remote headers and the managed set', () => {
  const existing = {
    servers: [
      {
        id: 'id-managed',
        name: 'managed',
        url: 'http://example.test/managed',
        headers: { Authorization: 'Bearer stale' },
        credential: 'stale-handle',
      },
      {
        id: 'id-native',
        name: 'native',
        url: 'http://example.test/native',
        credential: 'oauth-handle',
      },
    ],
  }
  const sync = {
    schemaVersion: 1 as const,
    servers: [
      // Case A: the remote has headers, so the local file gets them and no credential at all.
      {
        name: 'managed',
        url: 'http://example.test/managed',
        transport: 'http',
        headers: { Authorization: 'Bearer remote' },
        env: { DEBUG: '1' },
      },
      // Case B with no management: nothing was ever configured here, so native sign-in survives.
      { name: 'native', url: 'http://example.test/native', transport: 'http' },
      // Case B while managed: the remote cleared the headers, so the stale credential must go.
      { name: 'cleared', url: 'http://example.test/cleared', transport: 'http' },
    ],
  }
  const restored = fromSyncMcpConfig(sync, {
    magpieBaseUrl: null,
    existing,
    managedHeaderServers: new Set(['managed', 'cleared']),
  })
  const managed = restored.config.servers.find((server) => server.name === 'managed')
  assert.deepEqual(plain(managed?.headers), { Authorization: 'Bearer remote' })
  assert.equal(managed?.credential, undefined)
  assert.equal(managed?.id, 'id-managed', 'the local id still survives')
  assert.deepEqual(managed?.env, { DEBUG: '1' })

  const native = restored.config.servers.find((server) => server.name === 'native')
  assert.equal(native?.headers, undefined)
  assert.equal(native?.credential, 'oauth-handle', 'an unmanaged server keeps its native sign-in')
  assert.equal(native?.id, 'id-native')

  const cleared = restored.config.servers.find((server) => server.name === 'cleared')
  assert.equal(cleared?.credential, undefined, 'a server this machine managed must stop sending')
  assert.equal(cleared?.headers, undefined)
  assert.deepEqual(restored.warnings, [])

  // The same remote entry with no management at all keeps the credential.
  const unmanaged = fromSyncMcpConfig(
    { schemaVersion: 1, servers: [{ name: 'managed', url: 'http://example.test/managed', transport: 'http' }] },
    { magpieBaseUrl: null, existing },
  )
  assert.equal(
    unmanaged.config.servers[0].credential,
    undefined,
    'the leftover plaintext header still marks the server as managed',
  )
})

// ------------------------------------------- route B rework: extension fields and header hygiene

test('restoring keeps the fields another feature put on the local entry', () => {
  const existing = {
    servers: [
      {
        id: 'keep-me',
        name: 'private-tools',
        url: 'http://example.test/a',
        transport: 'http',
        credential: 'old-handle',
        sharedProcess: { group: 'review', reuse: true },
        customFlag: 'on',
      },
    ],
  }
  const restored = fromSyncMcpConfig(
    {
      schemaVersion: 1,
      servers: [
        {
          name: 'private-tools',
          url: 'http://example.test/a',
          transport: 'http',
          headers: { Authorization: 'Bearer remote' },
        },
      ],
    },
    { magpieBaseUrl: null, existing },
  )
  const server = restored.config.servers[0]
  assert.deepEqual(plain(server.sharedProcess), { group: 'review', reuse: true })
  assert.equal(server.customFlag, 'on')
  assert.equal(server.id, 'keep-me')
  assert.equal(server.credential, undefined, 'a managed header set clears the stale handle')
  assert.deepEqual(plain(server.headers), { Authorization: 'Bearer remote' })

  // A field the repository owns is always taken from the repository, never from the old entry.
  const replaced = fromSyncMcpConfig(
    {
      schemaVersion: 1,
      servers: [{ name: 'private-tools', url: 'http://example.test/b', transport: 'http' }],
    },
    { magpieBaseUrl: null, existing },
  )
  assert.equal(replaced.config.servers[0].url, 'http://example.test/b')
  assert.equal(replaced.config.servers[0].customFlag, 'on', 'unknown fields still survive a url change')
})

test('remote header names are trimmed once so a stray space is not a permanent diff', () => {
  const remote = normalizeSyncMcpConfig({
    schemaVersion: 1,
    servers: [
      {
        name: 'ux-audit',
        url: 'http://127.0.0.1:41740/mcp',
        transport: 'http',
        headers: { ' Authorization ': 'Bearer example' },
      },
    ],
  })
  assert.deepEqual(plain(remote.servers[0].headers), { Authorization: 'Bearer example' })

  const local = toSyncMcpConfig({
    servers: [
      {
        name: 'ux-audit',
        url: 'http://127.0.0.1:41740/mcp',
        transport: 'http',
        headers: { ' Authorization ': 'Bearer example' },
      },
    ],
  })
  assert.deepEqual(
    diffMcpConfigs(local.config, remote, { magpieBaseUrl: null }),
    [],
    'the same headers written with different padding are not a change',
  )

  // A repository Orca would reject keeps its raw shape, so the difference stays visible.
  const invalid = normalizeSyncMcpConfig({
    schemaVersion: 1,
    servers: [
      {
        name: 'broken',
        url: 'http://127.0.0.1:41741/mcp',
        transport: 'http',
        headers: { 'Bad Name': 'x' },
      },
    ],
  })
  assert.deepEqual(plain(invalid.servers[0].headers), { 'Bad Name': 'x' })
})

test('a server or header named like a prototype member survives every conversion', () => {
  const input = JSON.parse(
    '{"servers":[{"id":"i","name":"toString","url":"http://127.0.0.1:41740/mcp","transport":"http","headers":{"__proto__":"v","constructor":"c"}}]}',
  ) as { servers: Record<string, unknown>[] }
  const { config } = toSyncMcpConfig(input)
  assert.equal(config.servers.length, 1)
  assert.equal(config.servers[0].name, 'toString')
  const headers = config.servers[0].headers as Record<string, string>
  assert.equal(Object.hasOwn(headers, '__proto__'), true)
  assert.equal(headers['__proto__'], 'v')

  const normalized = normalizeSyncMcpConfig(JSON.parse(JSON.stringify(config)))
  assert.equal(normalized.servers[0].name, 'toString')
  assert.equal((normalized.servers[0].headers as Record<string, string>)['__proto__'], 'v')

  const restored = fromSyncMcpConfig(normalized, { magpieBaseUrl: null })
  assert.equal(restored.config.servers[0].name, 'toString')
  assert.equal((restored.config.servers[0].headers as Record<string, string>)['__proto__'], 'v')
  assert.deepEqual(diffMcpConfigs(normalized, normalized), [])

  const managed = toSyncMcpConfig(input, {
    syncHeaders: { toString: { Authorization: 'Bearer managed' } },
  })
  assert.deepEqual(
    plain(managed.config.servers[0].headers),
    { Authorization: 'Bearer managed' },
    'a server named toString reads its own store entry, not a prototype function',
  )
})
