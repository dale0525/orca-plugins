// D (#51 rework) directed tests: the Worker-route runtime gateway (probe/service seam, three-field
// phone summary, bounded reads, CLI-switch reset), the LAN snapshot whitelist, and the real runtime
// wiring of five desktop RPCs + two read MCP callbacks over real HTTP. All data is synthetic
// (example agent / model); paths live under a temp dir; no private values or fixed user paths.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  createWorkerRoutesGateway,
  createWorkerRuntime,
  sanitizeSnapshotForLan,
  sanitizeWorkerRouteHealth,
  type RuntimeDeps,
  type WorkerRoutesProbeLike,
  type WorkerRoutesServiceLike,
  type WorkerRoutesRuntimeLike,
} from '../src/runtime.ts'
import { startMobileWebServer, type MobileWebHandlers } from '../src/web-server.ts'
import type { OrcaCli } from '../src/orca-cli.ts'
import { PLUGIN_KEY } from '../src/board-file.ts'
import {
  WORKER_ROUTES_V1_EXAMPLE,
  WORKER_ROUTES_V1_EXAMPLE_JSON,
  type Snapshot,
} from '../src/protocol.ts'

const ROOT = mkdtempSync(join(tmpdir(), 'task-flow-worker-routes-'))
after(() => rmSync(ROOT, { recursive: true, force: true }))

const HEALTH_KEYS = ['ruleCount', 'status', 'warningCount']
const SECRET = 'SYNTHETIC_PRIVATE_ROUTE_SENTINEL'

function fakeProbe(overrides: Partial<WorkerRoutesProbeLike> = {}): WorkerRoutesProbeLike {
  return {
    async listInstalledAgents() {
      return {
        agents: [{ id: 'example', name: 'Example', installed: true, isDefault: true }],
        probe: { source: 'live', stale: false },
        defaultAgent: 'example',
      }
    },
    async listAgentModels() {
      return {
        models: [{ id: 'provider/model', efforts: [{ value: 'high' }], effortsKnown: true }],
        probe: { source: 'live', stale: false },
      }
    },
    ...overrides,
  }
}

function fakeService(overrides: Partial<WorkerRoutesServiceLike> = {}): WorkerRoutesServiceLike {
  return {
    async resolveWorkerRoute() {
      return {
        ok: true,
        profile: 'review',
        resolvedFrom: 'review',
        agent: 'example',
        model: 'provider/model',
        effort: 'high',
        cliArgs: ['--agent=example', '--model=provider/model', '--effort=high'],
        revision: 'abc',
        warnings: [],
      }
    },
    async listWorkerRoutes() {
      return { ok: true, routes: [], revision: 'abc', warnings: [] }
    },
    async getWorkerRoutes() {
      return { ok: true, revision: 'abc', source: 'file', warnings: [] }
    },
    async previewWorkerRoutes() {
      return { ok: true, revision: 'abc', digest: 'd1', diff: { added: [], modified: [], removed: [] }, checks: [], issues: [] }
    },
    async saveWorkerRoutes() {
      return { ok: true, revision: 'def' }
    },
    async health() {
      return { ruleCount: 2, status: 'warning', warningCount: 1 }
    },
    ...overrides,
  }
}

test('the gateway delegates to the injected service and adapts probe results', async () => {
  const seen: string[] = []
  const probe = fakeProbe({
    async listInstalledAgents(refresh) {
      seen.push(`agents:${String(refresh)}`)
      return {
        agents: [{ id: 'example', installed: true }],
        probe: { source: 'live', stale: false },
        defaultAgent: 'example',
      }
    },
    async listAgentModels(input) {
      seen.push(`models:${input.agent}:${input.worktree ?? '-'}:${String(input.refresh)}`)
      return { models: [{ id: 'provider/model', efforts: [], effortsKnown: false }], probe: { source: 'cache', stale: true } }
    },
  })
  const service = fakeService({
    async getWorkerRoutes() {
      seen.push('get')
      return { ok: true, revision: 'r1', source: 'file', warnings: [] }
    },
    async previewWorkerRoutes(input) {
      seen.push(`preview:${JSON.stringify(input.document)}`)
      return { ok: true, revision: 'r1', digest: 'd1', diff: { added: ['default'], modified: [], removed: [] }, checks: [], issues: [] }
    },
    async saveWorkerRoutes(input) {
      seen.push(`save:${input.expectedRevision ?? '-'}:${input.previewDigest ?? '-'}`)
      return { ok: false, conflict: 'revision_mismatch' }
    },
  })
  const gateway = createWorkerRoutesGateway({ load: async () => ({ probe, service }) })

  const agents = await gateway.listRouteAgents({ refresh: true })
  assert.deepEqual(agents, {
    ok: true,
    agents: [{ id: 'example', installed: true }],
    probe: { source: 'live', stale: false },
  })
  assert.equal('defaultAgent' in agents, false, 'defaultAgent stays internal to the probe, never on the wire result')

  const models = await gateway.listRouteModels({ agent: 'example', worktree: '/wt', refresh: true })
  assert.deepEqual(models, {
    ok: true,
    agent: 'example',
    models: [{ id: 'provider/model', efforts: [], effortsKnown: false }],
    probe: { source: 'cache', stale: true },
  })

  assert.equal((await gateway.getWorkerRoutes()).revision, 'r1')
  assert.equal((await gateway.previewWorkerRoutes({ document: { a: 1 } })).diff.added[0], 'default')
  assert.equal(
    (await gateway.saveWorkerRoutes({ document: {}, expectedRevision: 'r0', previewDigest: 'd1' })).conflict,
    'revision_mismatch',
  )
  assert.deepEqual(seen, ['agents:true', 'models:example:/wt:true', 'get', 'preview:{"a":1}', 'save:r0:d1'])
})

test('gateway reset drops the memoized probe so a CLI-path switch rebuilds it', async () => {
  let loads = 0
  let generation = 0
  const gateway = createWorkerRoutesGateway({
    load: async () => {
      loads += 1
      generation += 1
      const n = generation
      return {
        probe: fakeProbe(),
        service: fakeService({
          async health() {
            return { ruleCount: n, status: 'ok', warningCount: 0 }
          },
        }),
      }
    },
  })
  assert.deepEqual(await gateway.health(), { ruleCount: 1, status: 'ok', warningCount: 0 })
  assert.equal(loads, 1)
  gateway.reset()
  assert.deepEqual(await gateway.health(), { ruleCount: 2, status: 'ok', warningCount: 0 }, 'rebuild uses the new service')
  assert.equal(loads, 2)
})

test('missing A/B/C degrades to ok:false and a safe zero health without throwing', async () => {
  const gateway = createWorkerRoutesGateway({ load: async () => null })
  assert.equal((await gateway.getWorkerRoutes()).ok, false)
  assert.equal((await gateway.resolveWorkerRoute({ profile: 'x' })).ok, false)
  assert.equal((await gateway.listWorkerRoutes()).ok, false)
  assert.equal((await gateway.listRouteAgents()).ok, false)
  assert.equal((await gateway.listRouteModels({ agent: 'x' })).ok, false)
  assert.equal((await gateway.previewWorkerRoutes({ document: {} })).ok, false)
  assert.equal((await gateway.saveWorkerRoutes({ document: {} })).ok, false)
  assert.deepEqual(await gateway.health(), { ruleCount: 0, status: 'error', warningCount: 0 })
})

test('health keeps only the three whitelisted fields and never lets a slow probe stall a read', async () => {
  let mode: 'extra' | 'invalid' | 'hang' = 'extra'
  const service = fakeService({
    async health() {
      if (mode === 'hang') return new Promise(() => {})
      if (mode === 'invalid') return { ruleCount: 9, status: 'weird' as never, warningCount: 9 }
      return {
        ruleCount: 3,
        status: 'warning',
        warningCount: 1,
        agent: SECRET,
        model: 'provider/model',
        worktree: join(ROOT, 'synthetic', 'secret'),
        probeError: 'raw stderr',
      } as never
    },
  })
  const gateway = createWorkerRoutesGateway({ load: async () => ({ probe: fakeProbe(), service }), healthTimeoutMs: 30 })

  const first = await gateway.health()
  assert.deepEqual(Object.keys(first).sort(), HEALTH_KEYS)
  assert.deepEqual(first, { ruleCount: 3, status: 'warning', warningCount: 1 })
  const wire = JSON.stringify(first)
  assert.equal(wire.includes(SECRET), false)
  assert.equal(wire.includes('provider/model'), false)

  mode = 'invalid'
  assert.deepEqual(await gateway.health(), first, 'an invalid status keeps the last good summary')

  mode = 'hang'
  const startedAt = Date.now()
  const hung = await gateway.health()
  assert.ok(Date.now() - startedAt < 500, 'a hanging probe is bounded, never stalls the caller')
  assert.deepEqual(hung, first)
})

test('sanitizeWorkerRouteHealth enforces the finite status enum and clamps counts', () => {
  assert.deepEqual(sanitizeWorkerRouteHealth({ ruleCount: 5, status: 'ok', warningCount: 0 }), {
    ruleCount: 5,
    status: 'ok',
    warningCount: 0,
  })
  assert.equal(sanitizeWorkerRouteHealth({ ruleCount: 1, status: 'bogus', warningCount: 0 }), null)
  assert.equal(sanitizeWorkerRouteHealth({ ruleCount: 'x', status: 'ok', warningCount: 0 }), null)
  assert.deepEqual(sanitizeWorkerRouteHealth({ ruleCount: -2, status: 'warning', warningCount: -1 }), {
    ruleCount: 0,
    status: 'warning',
    warningCount: 0,
  })
  assert.equal(sanitizeWorkerRouteHealth(null), null)
})

test('sanitizeSnapshotForLan keeps normal diagnostics and only redacts raw CLI/path leakage', () => {
  const bindingFilePath = join(ROOT, 'private', 'bindings.md')
  const orcaCli = '/Applications/Orca/bin/orca'
  const snapshot = {
    generatedAt: 1,
    warnings: [
      '普通告警：orca bot list 为空',
      `raw diagnostic ${SECRET} under ${join(ROOT, 'private')}`,
      `orca bot list 失败：${SECRET} (raw stderr)`,
    ],
    cliError: `/Applications/Orca raw ${SECRET}`,
    settings: { orchestratorBot: 'Orch', bindingFilePath, orcaCli },
  } as unknown as Snapshot
  const out = sanitizeSnapshotForLan(snapshot, {
    ruleCount: 2,
    status: 'ok',
    warningCount: 0,
    agent: SECRET,
    model: 'provider/model',
  } as never)
  // Normal board diagnostics stay; only the path/raw-CLI entry is dropped.
  assert.deepEqual(out.warnings, ['普通告警：orca bot list 为空'])
  // A raw CLI error detail becomes a safe status instead of null (existing API kept).
  assert.equal(out.cliError, 'orca CLI 暂不可用')
  assert.deepEqual(Object.keys(out.workerRouteHealth ?? {}).sort(), HEALTH_KEYS)
  // Existing settings API is preserved (no indiscriminate blanking).
  assert.equal(out.settings.orchestratorBot, 'Orch')
  assert.equal(out.settings.bindingFilePath, bindingFilePath)
  assert.equal(out.settings.orcaCli, orcaCli)
  // Route/raw leakage is gone from the diagnostic fields and the health summary.
  assert.equal(out.warnings.join('|').includes(SECRET), false)
  assert.equal(out.warnings.join('|').includes(ROOT), false)
  assert.equal(out.cliError.includes(SECRET), false)
  assert.equal(JSON.stringify(out.workerRouteHealth).includes(SECRET), false)
  assert.equal(JSON.stringify(out.workerRouteHealth).includes('provider/model'), false)
})

/* --- mobile HTTP boundary --------------------------------------------------------------- */

function freePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createNetServer()
    server.once('error', rejectPort)
    server.listen(0, '127.0.0.1', () => {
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

type HttpResponse = { status: number; json: () => unknown }

function httpReq(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<HttpResponse> {
  return new Promise((resolveResponse, rejectResponse) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: options.method ?? 'GET',
        agent: false,
        headers: {
          connection: 'close',
          ...(options.headers ?? {}),
          ...(options.body !== undefined ? { 'content-length': String(Buffer.byteLength(options.body)) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          res.destroy()
          req.destroy()
          resolveResponse({ status: res.statusCode ?? 0, json: () => (text ? JSON.parse(text) : null) })
        })
      },
    )
    req.on('error', rejectResponse)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

function handlersWith(health: unknown): MobileWebHandlers {
  return { getSnapshot: () => ({ generatedAt: 1, workerRouteHealth: health }) }
}

test('the phone server refuses a LAN worker-route config write with 403 and serves only the 3-field summary', async () => {
  const health = { ruleCount: 4, status: 'ok', warningCount: 0 }
  const lanPort = await freePort()
  const lanServer = await startMobileWebServer({
    handlers: handlersWith(health),
    version: 'test',
    staticRoot: ROOT,
    resolveRemoteAddress: () => '192.168.1.50',
    port: lanPort,
  })
  try {
    const write = await httpReq(lanServer.port, '/api/worker-routes/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(write.status, 403)
    assert.equal((write.json() as { error: string }).error, 'local_only')

    const snapshot = await httpReq(lanServer.port, '/api/snapshot')
    assert.equal(snapshot.status, 200)
    const body = snapshot.json() as { workerRouteHealth: Record<string, unknown> }
    assert.deepEqual(Object.keys(body.workerRouteHealth).sort(), HEALTH_KEYS)
    assert.deepEqual(body.workerRouteHealth, health)
  } finally {
    await lanServer.close()
  }

  // A loopback config write is not exposed either: it falls through to 404, never a write handler.
  const loopPort = await freePort()
  const loopServer = await startMobileWebServer({
    handlers: handlersWith(health),
    version: 'test',
    staticRoot: ROOT,
    resolveRemoteAddress: () => '127.0.0.1',
    port: loopPort,
  })
  try {
    const localWrite = await httpReq(loopServer.port, '/api/worker-routes/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(localWrite.status, 404)
    const localRead = await httpReq(loopServer.port, '/api/worker-routes')
    assert.equal(localRead.status, 404, 'no phone read surface for the raw route document')
  } finally {
    await loopServer.close()
  }
})

/* --- runtime integration (real A/B/C modules, stubbed Orca worker API) ------------------ */

/** A tolerant fake CLI returning an empty world plus one synthetic installed agent/model. */
function tolerantCli(): OrcaCli {
  const empty = async () => []
  const base: Record<string, unknown> = {
    botList: empty,
    repoList: empty,
    botChats: empty,
    botItems: empty,
    botItemsForChat: empty,
    botWork: empty,
    worktreePs: empty,
    orchestrationWorkerList: empty,
    orchestrationInbox: empty,
    orchestrationInboxForChat: async () => ({ ok: true, messages: [], unknown: false }),
    orchestrationWorkerShow: async () => null,
    orchestrationDispatchShow: async () => ({ ok: false }),
    agentList: empty,
    readBindings: empty,
    probeFailures: () => ({}),
    botItemsFailedBots: () => new Set<string>(),
    lastError: () => null,
    binaryPath: () => 'orca',
    closeChatsSupported: () => false,
    // The closed-code seam B prefers; never raw stderr.
    agentInstalledProbe: async () => ({ ok: true, agents: [{ id: 'example', name: 'Example', default: true }] }),
    agentInstalled: async () => [{ id: 'example', name: 'Example', default: true }],
    agentModels: async (input: { agent: string }) => ({
      ok: true,
      agent: input.agent,
      models: [{ id: 'provider/model', efforts: [{ value: 'high' }], effortsKnown: true, isDefault: true }],
      modelsDifferByWorkspace: false,
    }),
    gitProbe: async (path: string) => ({
      path,
      isRepo: true,
      branch: null,
      hasUpstream: false,
      aheadCount: 0,
      isDirty: false,
      changedFiles: [],
    }),
    closeChats: async () => ({ ok: true, supported: false, chats: [] }),
    sendHandoff: async () => ({ ok: false, message: 'no' }),
    stopWorker: async () => false,
    releaseWorker: async () => ({ ok: false, state: 'error' }),
    abandonWorker: async () => false,
    openChat: async () => false,
    openEditor: async () => false,
    switchTerminal: async () => false,
    agentRead: async () => ({ ok: false }),
    agentSend: async () => ({ ok: false }),
  }
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return (target as Record<string, unknown>)[prop as string]
      return empty
    },
  }) as unknown as OrcaCli
}

type RuntimeHarnessOptions = { mcpPort?: number; workerRoutes?: WorkerRoutesRuntimeLike }

type RuntimeHarness = {
  request(name: string, input?: unknown): Promise<unknown>
  readonly mcpUrl: string | null
  dispose(): Promise<void>
}

/** Build the real runtime over a stub Orca worker API, so real HTTP surfaces can be exercised. */
function createRuntimeHarness(options: RuntimeHarnessOptions = {}): RuntimeHarness {
  const handlers = new Map<string, (input: unknown, context: unknown) => unknown>()
  const disposable = { dispose() {} }
  const settingsStore = new Map<string, unknown>()
  const storageStore = new Map<string, unknown>()
  const stub = {
    log: () => {},
    commands: { register: () => disposable },
    events: { on: () => disposable },
    hooks: { on: () => disposable },
    panels: {
      handle: (name: string, handler: (input: unknown, context: unknown) => unknown) => {
        handlers.set(name, handler)
        return { dispose() { handlers.delete(name) } }
      },
      post: () => {},
    },
    settings: {
      get: async (key?: string) => (key === undefined ? Object.fromEntries(settingsStore) : settingsStore.get(key)),
      set: async (key: string, value: unknown) => {
        settingsStore.set(key, value)
      },
      onDidChange: () => disposable,
    },
    storage: {
      get: async (key: string) => storageStore.get(key) ?? null,
      set: async (key: string, value: unknown) => {
        storageStore.set(key, value)
      },
    },
    host: { call: async () => ({}), has: () => false },
  }
  const runtime = createWorkerRuntime(stub as unknown as OrcaWorkerApi, {
    cli: tolerantCli(),
    now: () => Date.now(),
    profileStateDbPath: null,
    env: { ORCA_USER_DATA_PATH: ROOT },
    minRefreshGapMs: 0,
    pathPresence: () => 'present',
    shellEnv: { PATH: '/usr/bin', HOME: ROOT },
    platform: 'darwin',
    home: ROOT,
    ...(options.mcpPort !== undefined ? { mcpPort: options.mcpPort } : {}),
    ...(options.workerRoutes ? { workerRoutes: options.workerRoutes } : {}),
  } satisfies RuntimeDeps)
  return {
    async request(name, input) {
      const handler = handlers.get(name)
      if (!handler) throw new Error(`handler not registered: ${name}`)
      return await handler(input, undefined)
    },
    get mcpUrl() {
      return runtime.mcpUrl ?? null
    },
    async dispose() {
      runtime.dispose()
      await new Promise((resolve) => setTimeout(resolve, 50))
    },
  }
}

async function waitUntil(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await check()) return
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

function seedRoutesFile(): string {
  const pluginData = join(ROOT, 'plugins-data', PLUGIN_KEY)
  mkdirSync(pluginData, { recursive: true })
  const routesPath = join(pluginData, 'worker-routes.json')
  writeFileSync(routesPath, WORKER_ROUTES_V1_EXAMPLE_JSON, 'utf8')
  return routesPath
}

/** Build a gateway over the real A/C service+probe against the seeded temp file (production wiring). */
async function realGateway(): Promise<{ gateway: ReturnType<typeof createWorkerRoutesGateway>; routesPath: string }> {
  const routesPath = seedRoutesFile()
  const { createWorkerRoutesProbe } = await import('../src/worker-routes-probe.ts')
  const { createWorkerRoutesService } = await import('../src/worker-routes-service.ts')
  const probe = createWorkerRoutesProbe(tolerantCli())
  const service = createWorkerRoutesService({ path: routesPath, probe, dataDir: ROOT } as never)
  return { gateway: createWorkerRoutesGateway({ load: async () => ({ probe, service }) }), routesPath }
}

test('runtime wires all five desktop RPCs against the real A/B/C modules', async () => {
  seedRoutesFile()
  const harness = createRuntimeHarness()
  try {
    const routes = (await harness.request('taskflow.getWorkerRoutes', {})) as {
      ok: boolean
      revision: string
      source: string
      document?: { profiles: Record<string, unknown> }
    }
    assert.equal(routes.ok, true)
    assert.equal(routes.source, 'file')
    assert.equal(Object.keys(routes.document?.profiles ?? {}).length, 2)

    const agents = (await harness.request('taskflow.listRouteAgents', { refresh: true })) as {
      ok: boolean
      agents: unknown[]
    }
    assert.equal(agents.ok, true)
    assert.ok(Array.isArray(agents.agents) && agents.agents.length >= 1, `installed agents: ${JSON.stringify(agents)}`)

    const models = (await harness.request('taskflow.listRouteModels', { agent: 'example' })) as {
      ok: boolean
      agent: string
      models: unknown[]
    }
    assert.equal(models.ok, true)
    assert.equal(models.agent, 'example')
    assert.ok(models.models.length >= 1)

    const nextDoc = {
      schemaVersion: 1,
      profiles: { ...WORKER_ROUTES_V1_EXAMPLE.profiles, extra: { agent: 'example' } },
    }
    const preview = (await harness.request('taskflow.previewWorkerRoutes', {
      document: nextDoc,
      expectedRevision: routes.revision,
    })) as { ok: boolean; revision: string; digest?: string; diff: { added: string[] }; readOnly?: boolean }
    assert.equal(preview.ok, true)
    assert.deepEqual(preview.diff.added, ['extra'])
    assert.equal(typeof preview.digest, 'string', 'preview returns the canonical content digest')

  } finally {
    await harness.dispose()
  }
})

test('the five desktop RPCs are registered and delegate with the preview revision/digest binding', async () => {
  const seen: string[] = []
  const probe = fakeProbe({
    async listInstalledAgents(refresh) {
      seen.push(`agents:${String(refresh)}`)
      return { agents: [{ id: 'example', installed: true }], probe: { source: 'live', stale: false }, defaultAgent: 'example' }
    },
    async listAgentModels(input) {
      seen.push(`models:${input.agent}`)
      return { models: [{ id: 'provider/model', efforts: [], effortsKnown: false }], probe: { source: 'live', stale: false } }
    },
  })
  const service = fakeService({
    async getWorkerRoutes() {
      seen.push('get')
      return { ok: true, revision: 'r1', source: 'file', warnings: [] }
    },
    async previewWorkerRoutes(input) {
      seen.push(`preview:${input.expectedRevision ?? '-'}`)
      return { ok: true, revision: 'r1', digest: 'd1', diff: { added: [], modified: [], removed: [] }, checks: [], issues: [] }
    },
    async saveWorkerRoutes(input) {
      seen.push(`save:${input.expectedRevision ?? '-'}:${input.previewRevision ?? '-'}:${input.previewDigest ?? '-'}`)
      return { ok: true, revision: 'r2' }
    },
  })
  const harness = createRuntimeHarness({ workerRoutes: { probe, service } })
  try {
    assert.equal(((await harness.request('taskflow.getWorkerRoutes', {})) as { revision: string }).revision, 'r1')
    assert.equal(((await harness.request('taskflow.listRouteAgents', { refresh: true })) as { ok: boolean }).ok, true)
    assert.equal(((await harness.request('taskflow.listRouteModels', { agent: 'example' })) as { ok: boolean }).ok, true)
    assert.equal(
      ((await harness.request('taskflow.previewWorkerRoutes', { document: {}, expectedRevision: 'r1' })) as { ok: boolean }).ok,
      true,
    )
    const saved = (await harness.request('taskflow.saveWorkerRoutes', {
      document: {},
      expectedRevision: 'r1',
      previewRevision: 'r1',
      previewDigest: 'd1',
    })) as { ok: boolean; revision?: string }
    assert.equal(saved.ok, true)
    assert.equal(saved.revision, 'r2')
    assert.ok(seen.includes('save:r1:r1:d1'), `the save callback receives the bound revision+digest: ${seen.join(',')}`)
  } finally {
    await harness.dispose()
  }
})

test('real gateway health hot-reads an external replace with the real service and file', async () => {
  const routesPath = seedRoutesFile()
  const { createWorkerRoutesProbe } = await import('../src/worker-routes-probe.ts')
  const { createWorkerRoutesService } = await import('../src/worker-routes-service.ts')
  const probe = createWorkerRoutesProbe(tolerantCli())
  const service = createWorkerRoutesService({ path: routesPath, probe })
  const gateway = createWorkerRoutesGateway({ load: async () => ({ probe, service }) })

  assert.equal((await gateway.health()).ruleCount, 2)
  writeFileSync(
    routesPath,
    JSON.stringify({
      schemaVersion: 1,
      profiles: {
        default: { agent: 'example' },
        a: { agent: 'example' },
        b: { agent: 'example' },
        c: { agent: 'example' },
      },
    }),
    'utf8',
  )
  assert.equal((await gateway.health()).ruleCount, 4, 'next read reflects the external replace with no restart')
})

test('real production path: real runtime snapshot + real service health over a real LAN server', async () => {
  const harness = createRuntimeHarness()
  const { gateway, routesPath } = await realGateway()
  const port = await freePort()
  const server = await startMobileWebServer({
    handlers: {
      getSnapshot: async (input) => {
        const snapshot = (await harness.request('taskflow.getSnapshot', input)) as Snapshot
        return sanitizeSnapshotForLan(snapshot, await gateway.health())
      },
    },
    version: 'test',
    staticRoot: ROOT,
    resolveRemoteAddress: () => '192.168.1.50',
    port,
  })
  try {
    const first = await httpReq(server.port, '/api/snapshot')
    assert.equal(first.status, 200)
    const firstBody = first.json() as { workerRouteHealth: Record<string, unknown> }
    assert.deepEqual(Object.keys(firstBody.workerRouteHealth).sort(), HEALTH_KEYS)
    assert.equal(firstBody.workerRouteHealth.ruleCount, 2)

    // External replace is visible on the next LAN read without a restart.
    writeFileSync(
      routesPath,
      JSON.stringify({
        schemaVersion: 1,
        profiles: {
          default: { agent: 'example' },
          a: { agent: 'example' },
          b: { agent: 'example' },
          c: { agent: 'example' },
        },
      }),
      'utf8',
    )
    const second = await httpReq(server.port, '/api/snapshot')
    assert.equal((second.json() as { workerRouteHealth: Record<string, unknown> }).workerRouteHealth.ruleCount, 4)

    // LAN has no config write surface.
    const write = await httpReq(server.port, '/api/worker-routes/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(write.status, 403)
    assert.equal((write.json() as { error: string }).error, 'local_only')
  } finally {
    await server.close()
    await harness.dispose()
  }
})

test('the real runtime snapshot keeps normal warnings for the phone and adds only the 3-field health', async () => {
  seedRoutesFile()
  const harness = createRuntimeHarness()
  try {
    await harness.request('taskflow.saveSettings', { orchestratorBot: 'MissingOrchestratorSynthetic' })
    const panel = (await harness.request('taskflow.getSnapshot', {})) as Snapshot
    assert.ok(
      panel.warnings.some((warning) => warning.includes('MissingOrchestratorSynthetic')),
      'the real panel snapshot carries the normal board warning',
    )
    const lan = sanitizeSnapshotForLan(panel, { ruleCount: 2, status: 'ok', warningCount: 0 })
    // A normal (non-path, non-raw-CLI) warning is a legitimate diagnostic and must survive.
    assert.ok(
      lan.warnings.some((warning) => warning.includes('MissingOrchestratorSynthetic')),
      'normal board warnings are preserved for the phone',
    )
    assert.deepEqual(Object.keys(lan.workerRouteHealth ?? {}).sort(), HEALTH_KEYS)
    // Existing settings API is preserved.
    assert.equal(lan.settings.bindingFilePath, panel.settings.bindingFilePath)
    assert.equal(lan.settings.orcaCli, panel.settings.orcaCli)
  } finally {
    await harness.dispose()
  }
})

test('the real MCP HTTP endpoint exposes the two read-only route tools and answers them', async () => {
  seedRoutesFile()
  const mcpPort = await freePort()
  const harness = createRuntimeHarness({ mcpPort })
  try {
    await waitUntil(() => harness.mcpUrl !== null, 'mcp endpoint start')
    const url = new URL(harness.mcpUrl!)
    const port = Number(url.port)
    const rpc = async (method: string, params: unknown): Promise<Record<string, unknown>> => {
      const res = await httpReq(port, url.pathname, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      return res.json() as Record<string, unknown>
    }

    const list = await rpc('tools/list', {})
    const names = ((list.result as { tools: { name: string }[] }).tools ?? []).map((tool) => tool.name)
    assert.ok(names.includes('taskflow_resolve_worker_route'))
    assert.ok(names.includes('taskflow_list_worker_routes'))

    const resolved = await rpc('tools/call', {
      name: 'taskflow_resolve_worker_route',
      arguments: { profile: 'review' },
    })
    const resolvedText = JSON.stringify(resolved)
    assert.equal(resolvedText.includes('"isError":true'), false)
    assert.ok(resolvedText.includes('--agent=example'))
    assert.ok(resolvedText.includes('resolvedFrom'))

    const listed = await rpc('tools/call', { name: 'taskflow_list_worker_routes', arguments: {} })
    const listedText = JSON.stringify(listed)
    assert.equal(listedText.includes('"isError":true'), false)
    assert.ok(listedText.includes('revision'))
  } finally {
    await harness.dispose()
  }
})
