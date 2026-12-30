import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createWorkerRoutesGateway,
  sanitizeWorkerRouteHealth,
  type WorkerRoutesRuntimeLike,
} from '../src/worker-routes-gateway.ts'

function runtime(overrides: Partial<WorkerRoutesRuntimeLike['service']> = {}): WorkerRoutesRuntimeLike {
  return {
    probe: {
      async listInstalledAgents() {
        return {
          agents: [{ id: 'codex', name: 'Codex', available: true }],
          probe: { source: 'installed', stale: false },
        }
      },
      async listAgentModels(input) {
        return {
          models: [{ id: 'gpt-5', label: 'GPT-5', available: true }],
          probe: { source: 'installed', stale: false },
        }
      },
    },
    service: {
      async resolveWorkerRoute(input) {
        return { ok: true, profile: input.profile, resolvedFrom: 'rule', cliArgs: [], revision: 'r1', warnings: [] }
      },
      async listWorkerRoutes() {
        return { ok: true, routes: [], revision: 'r1', warnings: [] }
      },
      async getWorkerRoutes() {
        return { ok: true, revision: 'r1', source: 'stored', warnings: [] }
      },
      async previewWorkerRoutes() {
        return { ok: true, revision: 'r1', diff: { added: [], modified: [], removed: [] }, checks: [], issues: [] }
      },
      async saveWorkerRoutes() {
        return { ok: true, revision: 'r2' }
      },
      async health() {
        return { ruleCount: 2, status: 'ok', warningCount: 0, raw: 'must be stripped' } as never
      },
      ...overrides,
    },
  }
}

test('sanitizeWorkerRouteHealth keeps only the three whitelisted fields', () => {
  assert.deepEqual(
    sanitizeWorkerRouteHealth({ ruleCount: 3, status: 'warning', warningCount: 1, path: '/private', cliError: 'x' }),
    { ruleCount: 3, status: 'warning', warningCount: 1 },
  )
  assert.deepEqual(sanitizeWorkerRouteHealth({ ruleCount: -1, status: 'ok', warningCount: 0 }), {
    ruleCount: 0,
    status: 'ok',
    warningCount: 0,
  })
  assert.equal(sanitizeWorkerRouteHealth({ ruleCount: Number.NaN, status: 'ok', warningCount: 0 }), null)
  assert.equal(sanitizeWorkerRouteHealth({ ruleCount: 1, status: 'bogus', warningCount: 0 }), null)
  assert.equal(sanitizeWorkerRouteHealth(null), null)
})

test('gateway loads lazily once, sanitizes health and resets the memoized runtime', async () => {
  let loads = 0
  let invalidations = 0
  const fake = runtime({
    async health() {
      return { ruleCount: 2, status: 'ok', warningCount: 0, raw: 'hidden' } as never
    },
    invalidateHealth() {
      invalidations += 1
    },
  })
  const gateway = createWorkerRoutesGateway({
    load: async () => {
      loads += 1
      return fake
    },
  })
  assert.equal(loads, 0)
  assert.deepEqual(await gateway.health(), { ruleCount: 2, status: 'ok', warningCount: 0 })
  assert.deepEqual(await gateway.health(), { ruleCount: 2, status: 'ok', warningCount: 0 })
  assert.equal(loads, 1, 'runtime load is memoized')
  await gateway.ready()
  gateway.invalidateHealth()
  await Promise.resolve()
  assert.equal(invalidations, 1)
  gateway.reset()
  await gateway.ready()
  assert.equal(loads, 2, 'reset drops the memoized runtime')
})

test('gateway degrades to safe fallbacks when the runtime is unavailable or times out', async () => {
  const unavailable = createWorkerRoutesGateway({ load: async () => null })
  assert.equal(await unavailable.ready(), null)
  assert.deepEqual(await unavailable.health(), { ruleCount: 0, status: 'error', warningCount: 0 })
  const resolved = await unavailable.resolveWorkerRoute({ profile: 'default' })
  assert.equal(resolved.ok, false)
  assert.equal(resolved.profile, 'default')
  assert.equal('revision' in resolved, false, 'unavailable service never fabricates revision')
  assert.equal(resolved.warnings[0]?.code, 'no_trusted_agent')
  const listed = await unavailable.listWorkerRoutes()
  assert.equal(listed.ok, false)
  assert.equal(listed.warnings[0]?.code, 'no_trusted_agent')
  const routes = await unavailable.getWorkerRoutes()
  assert.equal(routes.ok, false)
  const agents = await unavailable.listRouteAgents()
  assert.equal(agents.ok, false)
  assert.equal(agents.probe.error, 'unknown')
  const models = await unavailable.listRouteModels({ agent: 'codex' })
  assert.equal(models.ok, false)
  const preview = await unavailable.previewWorkerRoutes({ routes: [] } as never)
  assert.equal(preview.ok, false)
  const saved = await unavailable.saveWorkerRoutes({ routes: [] } as never)
  assert.deepEqual(saved, { ok: false, message: 'Worker 路由服务暂不可用' })

  const hanging = createWorkerRoutesGateway({
    load: async () =>
      runtime({
        health: () => new Promise(() => {}),
      }),
    healthTimeoutMs: 5,
  })
  assert.deepEqual(await hanging.health(), { ruleCount: 0, status: 'error', warningCount: 0 })
})

test('gateway forwards route calls and invalidates health after manual refresh', async () => {
  let invalidations = 0
  const modelInputs: unknown[] = []
  const fake = runtime({
    invalidateHealth() {
      invalidations += 1
    },
  })
  const originalProbe = fake.probe
  fake.probe = {
    ...originalProbe,
    async listAgentModels(input) {
      modelInputs.push(input)
      return originalProbe.listAgentModels(input)
    },
  }
  const gateway = createWorkerRoutesGateway({ load: async () => fake })
  const resolved = await gateway.resolveWorkerRoute({ profile: 'default' })
  assert.equal(resolved.ok, true)
  assert.equal((await gateway.listWorkerRoutes()).ok, true)
  assert.equal((await gateway.getWorkerRoutes()).ok, true)
  assert.equal((await gateway.previewWorkerRoutes({} as never)).ok, true)
  assert.equal((await gateway.saveWorkerRoutes({} as never)).ok, true)

  const agents = await gateway.listRouteAgents({ refresh: true })
  assert.equal(agents.ok, true)
  assert.equal(agents.agents.length, 1)
  const models = await gateway.listRouteModels({ agent: 'codex', worktree: '/repo', refresh: true })
  assert.equal(models.ok, true)
  assert.equal(models.agent, 'codex')
  assert.deepEqual(modelInputs, [{ agent: 'codex', worktree: '/repo', refresh: true }])
  assert.equal(invalidations, 2, 'each manual refresh invalidates cached health after probing')
})


test('gateway forwards optional worktree scope and rejects malformed selectors', async () => {
  const resolvedInputs: unknown[] = []
  const listedCtxs: unknown[] = []
  const fake = runtime({
    async resolveWorkerRoute(input) {
      resolvedInputs.push(input)
      return { ok: true, profile: input.profile, resolvedFrom: 'default', cliArgs: [], revision: 'r1', warnings: [] }
    },
    async listWorkerRoutes(ctx) {
      listedCtxs.push(ctx)
      return { ok: true, routes: [], revision: 'r1', warnings: [] }
    },
  })
  const gateway = createWorkerRoutesGateway({ load: async () => fake })
  assert.equal((await gateway.resolveWorkerRoute({ profile: 'default', worktree: 'current' })).ok, true)
  assert.deepEqual(resolvedInputs, [{ profile: 'default', worktree: 'current' }])
  assert.equal((await gateway.listWorkerRoutes({ worktree: 'path:/repo/wt' })).ok, true)
  assert.deepEqual(listedCtxs, [{ worktree: 'path:/repo/wt' }])

  const invalid = await gateway.resolveWorkerRoute({ profile: 'default', worktree: '--flag' })
  assert.equal(invalid.ok, false)
  assert.equal('revision' in invalid, false, 'invalid worktree never reads or fabricates revision')
  assert.equal(invalid.warnings[0]?.code, 'invalid_worktree')
  const invalidList = await gateway.listWorkerRoutes({ worktree: 'a\nb' })
  assert.equal(invalidList.ok, false)
  assert.equal(invalidList.warnings[0]?.code, 'invalid_worktree')
  const invalidModels = await gateway.listRouteModels({ agent: 'codex', worktree: ' current' })
  assert.equal(invalidModels.ok, false)
})
