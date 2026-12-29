// COUNTEREXAMPLE PATCH (test-only, isolated temp copy) — #51 final freeze.
// These tests encode the CORRECT behavior but are expected to FAIL on the current uncommitted
// tree; each failure is a reproducible counterexample for the review. They use the REAL runtime /
// probe / service / file and only synthesize the underlying `orca` CLI reads (no injected service).
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  createWorkerRoutesGateway,
  createWorkerRuntime,
  type RuntimeDeps,
} from '../src/runtime.ts'
import type { OrcaCli } from '../src/orca-cli.ts'
import { PLUGIN_KEY } from '../src/board-file.ts'
import type { Snapshot } from '../src/protocol.ts'

const ROOT = mkdtempSync(join(tmpdir(), 'tf51-cex-'))
after(() => rmSync(ROOT, { recursive: true, force: true }))

const ROUTES_PATH = join(ROOT, 'plugins-data', PLUGIN_KEY, 'worker-routes.json')

function seed(doc: unknown): string {
  mkdirSync(join(ROOT, 'plugins-data', PLUGIN_KEY), { recursive: true })
  writeFileSync(ROUTES_PATH, JSON.stringify(doc), 'utf8')
  return ROUTES_PATH
}

/** Synthetic CLI only: one installed agent `example`; model list flips on `state.modelsOk`. */
function makeCli(state: { modelsOk: boolean; defaultAgent?: boolean; unsupportedModel?: boolean }): OrcaCli {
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
    agentInstalledProbe: async () => ({
      ok: true,
      agents: [{ id: 'example', name: 'Example', ...(state.defaultAgent === false ? {} : { default: true }) }],
    }),
    agentInstalled: async () => [
      { id: 'example', name: 'Example', ...(state.defaultAgent === false ? {} : { default: true }) },
    ],
    agentModels: async (input: { agent: string }) =>
      state.unsupportedModel
        ? { ok: false, agent: input.agent, error: 'agent_does_not_accept_model' }
        : state.modelsOk
          ? {
              ok: true,
              agent: input.agent,
              models: [{ id: 'provider/model', efforts: [{ value: 'high' }], effortsKnown: true, isDefault: true }],
              modelsDifferByWorkspace: false,
            }
          : {
              ok: true,
              agent: input.agent,
              models: [{ id: 'other/model', efforts: [], effortsKnown: false }],
              modelsDifferByWorkspace: false,
            },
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

type Harness = { request(name: string, input?: unknown): Promise<unknown>; readonly mcpUrl: string | null; dispose(): Promise<void> }

function harness(cli: OrcaCli, options: { mcpPort?: number } = {}): Harness {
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
      handle: (name: string, h: (input: unknown, context: unknown) => unknown) => {
        handlers.set(name, h)
        return { dispose() { handlers.delete(name) } }
      },
      post: () => {},
    },
    settings: {
      get: async (key?: string) => (key === undefined ? Object.fromEntries(settingsStore) : settingsStore.get(key)),
      set: async (k: string, v: unknown) => void settingsStore.set(k, v),
      onDidChange: () => disposable,
    },
    storage: {
      get: async (k: string) => storageStore.get(k) ?? null,
      set: async (k: string, v: unknown) => void storageStore.set(k, v),
    },
    host: { call: async () => ({}), has: () => false },
  }
  const runtime = createWorkerRuntime(stub as unknown as OrcaWorkerApi, {
    cli,
    now: () => Date.now(),
    profileStateDbPath: null,
    env: { ORCA_USER_DATA_PATH: ROOT },
    minRefreshGapMs: 0,
    pathPresence: () => 'present',
    shellEnv: { PATH: '/usr/bin', HOME: ROOT },
    platform: 'darwin',
    home: ROOT,
    ...(options.mcpPort !== undefined ? { mcpPort: options.mcpPort } : {}),
  } satisfies RuntimeDeps)
  return {
    async request(name, input) {
      const h = handlers.get(name)
      if (!h) throw new Error(`handler not registered: ${name}`)
      return await h(input, undefined)
    },
    get mcpUrl() {
      return runtime.mcpUrl ?? null
    },
    async dispose() {
      runtime.dispose()
      await new Promise((r) => setTimeout(r, 50))
    },
  }
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer()
    srv.once('error', rejectPort)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      if (!addr || typeof addr === 'string') { srv.close(); rejectPort(new Error('no port')); return }
      const port = addr.port
      srv.close(() => resolvePort(port))
    })
  })
}

function rpc(port: number, path: string, body: unknown): Promise<Record<string, unknown>> {
  return new Promise((resolveResponse, rejectResponse) => {
    const req = httpRequest(
      { hostname: '127.0.0.1', port, path, method: 'POST', agent: false, headers: { connection: 'close', 'content-type': 'application/json' } },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(Buffer.from(c)))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          res.destroy(); req.destroy()
          resolveResponse(JSON.parse(text) as Record<string, unknown>)
        })
      },
    )
    req.on('error', rejectResponse)
    req.write(JSON.stringify(body))
    req.end()
  })
}

function toolPayload(response: Record<string, unknown>): Record<string, unknown> {
  const result = response.result as
    | { structuredContent?: Record<string, unknown>; content?: { text?: string }[] }
    | undefined
  if (result?.structuredContent) return result.structuredContent
  const text = result?.content?.[0]?.text
  if (text) {
    const parsed = JSON.parse(text) as unknown
    if (parsed && typeof parsed === 'object' && 'ok' in (parsed as Record<string, unknown>)) {
      return parsed as Record<string, unknown>
    }
    return { ok: false, raw: parsed } as Record<string, unknown>
  }
  return (result as Record<string, unknown>) ?? (response as Record<string, unknown>)
}

test('COUNTEREXAMPLE 1: a preview that contains a model must save immediately and hit disk', async () => {
  seed({
    schemaVersion: 1,
    profiles: {
      default: { agent: 'example', model: 'provider/model', effort: 'high' },
      review: { agent: 'example' },
    },
  })
  const h = harness(makeCli({ modelsOk: true }))
  try {
    const routes = (await h.request('taskflow.getWorkerRoutes', {})) as { revision: string }
    // Observe the model once so the cache is warm (the bug path), then preview + save the same doc.
    await h.request('taskflow.listRouteModels', { agent: 'example' })
    const nextDoc = {
      schemaVersion: 1,
      profiles: {
        default: { agent: 'example', model: 'provider/model', effort: 'high' },
        review: { agent: 'example' },
        added: { agent: 'example' },
      },
    }
    const preview = (await h.request('taskflow.previewWorkerRoutes', {
      document: nextDoc,
      expectedRevision: routes.revision,
    })) as { ok: boolean; revision: string; digest?: string }
    assert.equal(preview.ok, true, 'preview of a valid model config must be ok')
    assert.equal(typeof preview.digest, 'string', 'preview must return a digest')

    const saved = (await h.request('taskflow.saveWorkerRoutes', {
      document: nextDoc,
      expectedRevision: routes.revision,
      previewRevision: preview.revision,
      previewDigest: preview.digest,
    })) as { ok: boolean; refusal?: string; message?: string }
    assert.equal(saved.ok, true, `preview-with-model then immediate save must succeed, got ${JSON.stringify(saved)}`)

    const disk = JSON.parse(readFileSync(ROUTES_PATH, 'utf8')) as { profiles: Record<string, unknown> }
    assert.ok('added' in disk.profiles, 'the accepted document must be on disk')
  } finally {
    await h.dispose()
  }
})

test('COUNTEREXAMPLE 2: a confirmed-unsupported model must never be dispatched on two consecutive resolves', async () => {
  seed({ schemaVersion: 1, profiles: { default: { agent: 'example', model: 'missing/model' } } })
  // The host confirms the tool does not accept model parameters; the agent itself is installed.
  const h = harness(makeCli({ modelsOk: false, defaultAgent: false, unsupportedModel: true }), { mcpPort: await freePort() })
  try {
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 4000
      const poll = (): void => {
        if (h.mcpUrl) return resolve()
        if (Date.now() > deadline) return reject(new Error('mcp never started'))
        setTimeout(poll, 20)
      }
      poll()
    })
    const url = new URL(h.mcpUrl!)
    const port = Number(url.port)
    const call = async (): Promise<Record<string, unknown>> =>
      toolPayload(
        await rpc(port, url.pathname, {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'taskflow_resolve_worker_route', arguments: { profile: 'default' } },
        }),
      )

    const first = await call()
    assert.equal(first.ok, false, `first resolve of a confirmed-invalid model must fail, got ${JSON.stringify(first)}`)
    assert.equal(JSON.stringify(first.cliArgs ?? []).includes('missing/model'), false)

    const second = await call()
    assert.equal(
      JSON.stringify(second.cliArgs ?? []).includes('missing/model'),
      false,
      `the confirmed-invalid model must never appear in cliArgs on a second lookup, got ok=${String(second.ok)} cliArgs=${JSON.stringify(second.cliArgs)}`,
    )
  } finally {
    await h.dispose()
  }
})

test('COUNTEREXAMPLE 3: a manual model refresh on the same gateway must invalidate the health summary', async () => {
  const cfg = { schemaVersion: 1 as const, profiles: { default: { agent: 'example', model: 'provider/model', effort: 'high' } } }
  const routesPath = seed(cfg)
  const state = { modelsOk: false }
  const { createWorkerRoutesProbe } = await import('../src/worker-routes-probe.ts')
  const { createWorkerRoutesService } = await import('../src/worker-routes-service.ts')
  const probe = createWorkerRoutesProbe(makeCli(state))
  const service = createWorkerRoutesService({ path: routesPath, probe, dataDir: ROOT } as never)
  const gateway = createWorkerRoutesGateway({ load: async () => ({ probe, service }) })

  const rev = (await gateway.getWorkerRoutes()).revision
  const preview = await gateway.previewWorkerRoutes({ document: cfg, expectedRevision: rev })
  assert.equal(preview.ok, true)
  // health() schedules a background summary refresh; wait for the model_unavailable warning to appear.
  const waitForWarning = async (): Promise<number> => {
    const deadline = Date.now() + 2000
    for (;;) {
      const count = (await gateway.health()).warningCount
      if (count === 1) return count
      if (Date.now() > deadline) return count
      await new Promise((r) => setTimeout(r, 25))
    }
  }
  assert.equal(await waitForWarning(), 1, 'health must first report the model_unavailable warning')

  // The model reappears; a manual refresh succeeds.
  state.modelsOk = true
  const refreshed = await gateway.listRouteModels({ agent: 'example', refresh: true })
  assert.equal(refreshed.models.some((m) => m.id === 'provider/model'), true, 'manual refresh now sees the model')

  // The health summary must be invalidated so a fresh read no longer reports the stale warning.
  assert.equal(
    (await gateway.health()).warningCount,
    0,
    'a successful manual model refresh must invalidate the recorded health summary (still reporting 1 warning means it did not)',
  )
})
