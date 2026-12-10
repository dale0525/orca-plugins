import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  diffMcpConfigs,
  fromSyncMcpConfig,
  magpieLogicalToUrl,
  magpieUrlToLogical,
  probeLocalMagpie,
  toSyncMcpConfig,
} from '../src/core/mcp-adapter.ts'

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

test('logicalising keeps headers and env verbatim and reports absolute host paths', () => {
  const { config, warnings } = toSyncMcpConfig({
    servers: [
      {
        id: 'uuid-1',
        name: 'magpie',
        url: 'http://127.0.0.1:43123/mcp/magpie/hub',
        transport: 'http',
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
        headers: { Authorization: 'Bearer redacted-example', 'X-Trace': 'on' },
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
  assert.equal(magpie.id, undefined)
  assert.equal(magpie.plugin, undefined)

  const ux = config.servers[1]
  assert.deepEqual(ux.env, { API_KEY: 'redacted-example', DEBUG: '1' })
  assert.deepEqual(ux.headers, { Authorization: 'Bearer redacted-example', 'X-Trace': 'on' })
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

test('every sensitive header, env key and credential crosses machines in plain text', () => {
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
  assert.deepEqual(privateServer?.headers, headers)
  assert.deepEqual(privateServer?.env, env)
  assert.deepEqual(privateServer?.credential, { ref: 'keychain:private', scope: 'mcp' })
  const stringCredential = config.servers.find((server) => server.name === 'string-credential')
  assert.equal(stringCredential?.credential, 'keychain-ref')
  assert.deepEqual(warnings, [], 'nothing is reported as stripped any more')
})

test('restoring takes the remote headers, env and credential and keeps only the local id', () => {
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
  assert.equal(magpie?.credential, 'remote-ref', 'the remote credential replaces the local one')
  assert.equal(magpie?.url, 'http://127.0.0.1:5555/mcp/magpie/hub')
  assert.deepEqual(magpie?.headers, { Authorization: 'Bearer remote-secret' }, 'a removed local header is gone')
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
  assert.deepEqual(headers?.remoteLogical?.headers, { Authorization: 'Bearer two', 'X-API-Key': 'added' })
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
  assert.equal(nulled?.credential, null, 'an explicit null in the repository clears the local credential')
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
