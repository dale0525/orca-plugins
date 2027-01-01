// Tests for the Worker-route CLI probe (B of #51). They inject a fake CLI seam so every scenario is
// deterministic: empty host, confirmed default, short-TTL cache, manual refresh, in-flight merge,
// timeout / failure fallback, workspace isolation, effortsKnown and argv-injection safety. All values
// are synthetic; nothing here records a real agent, model id or private path.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createOrcaCli,
  type AgentInstalledProbeResult,
  type AgentModelsResult,
  type ExecFileFn,
  type ExecFileResult,
} from '../src/orca-cli.ts'
import { createWorkerRoutesProbe, type WorkerRoutesProbeCli } from '../src/worker-routes-probe.ts'
import type { RawInstalledAgent } from '../src/protocol.ts'

function fakeProbeCli(handlers: {
  installed?: () => Promise<RawInstalledAgent[] | null>
  installedProbe?: () => Promise<AgentInstalledProbeResult>
  models?: (input: { agent: string; worktree?: string }) => Promise<AgentModelsResult>
}): WorkerRoutesProbeCli {
  const cli: WorkerRoutesProbeCli = {
    agentModels: handlers.models ?? (async (input) => ({ ok: true, agent: input.agent, models: [] })),
  }
  if (handlers.installedProbe) cli.agentInstalledProbe = handlers.installedProbe
  else cli.agentInstalled = handlers.installed ?? (async () => [])
  return cli
}

type Call = { file: string; args: string[] }
function fakeExec(handler: (args: string[]) => ExecFileResult): { execFile: ExecFileFn; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    execFile: async (file, args) => {
      calls.push({ file, args })
      return handler(args)
    },
  }
}

test('empty host: no installed agents, live source, and no default agent', async () => {
  const probe = createWorkerRoutesProbe(fakeProbeCli({ installed: async () => [] }))
  const result = await probe.listInstalledAgents()
  assert.deepEqual(result.agents, [])
  assert.equal(result.probe.source, 'live')
  assert.equal(result.probe.stale, false)
  assert.equal(result.defaultAgent, undefined)
})

test('a confirmed default agent is surfaced by its id and flagged on the view', async () => {
  const probe = createWorkerRoutesProbe(
    fakeProbeCli({
      installed: async () => [
        { id: 'alpha', name: 'Alpha', default: false },
        { id: 'beta', name: 'Beta', default: true },
      ],
    }),
  )
  const result = await probe.listInstalledAgents()
  assert.equal(result.defaultAgent, 'beta')
  assert.equal(result.agents.find((agent) => agent.id === 'beta')?.isDefault, true)
  assert.equal(result.agents.find((agent) => agent.id === 'alpha')?.isDefault, undefined)
})

test('a second call within the short TTL serves cache; manual refresh bypasses it', async () => {
  let spawns = 0
  const probe = createWorkerRoutesProbe(
    fakeProbeCli({
      installed: async () => {
        spawns += 1
        return [{ id: 'alpha', default: true }]
      },
    }),
    { ttlMs: 60_000 },
  )
  const first = await probe.listInstalledAgents()
  assert.equal(first.probe.source, 'live')
  const cached = await probe.listInstalledAgents()
  assert.equal(cached.probe.source, 'cache')
  assert.equal(cached.probe.stale, false)
  assert.equal(spawns, 1, 'a fresh cache must not spawn again')
  const refreshed = await probe.listInstalledAgents(true)
  assert.equal(refreshed.probe.source, 'live')
  assert.equal(spawns, 2, 'manual refresh bypasses the cache')
})

test('concurrent calls merge into one in-flight spawn', async () => {
  let spawns = 0
  let release: (value: RawInstalledAgent[] | null) => void = () => {}
  const gate = new Promise<RawInstalledAgent[] | null>((resolve) => {
    release = resolve
  })
  const probe = createWorkerRoutesProbe(
    fakeProbeCli({
      installed: async () => {
        spawns += 1
        return gate
      },
    }),
  )
  const first = probe.listInstalledAgents()
  const second = probe.listInstalledAgents()
  release([{ id: 'alpha', default: true }])
  const [a, b] = await Promise.all([first, second])
  assert.equal(spawns, 1, 'an in-flight probe is shared, not duplicated')
  assert.deepEqual(a, b)
  assert.equal(a.defaultAgent, 'alpha')
})

test('a timeout keeps the last verified cache and marks it stale', async () => {
  let attempt = 0
  const probe = createWorkerRoutesProbe(
    fakeProbeCli({
      models: async ({ agent }) => {
        attempt += 1
        if (attempt === 1) {
          return { ok: true, agent, models: [{ id: 'cached/model', efforts: [], effortsKnown: true }] }
        }
        return { ok: false, agent, error: 'timeout' }
      },
    }),
    { ttlMs: 0 },
  )
  const first = await probe.listAgentModels({ agent: 'codex' })
  assert.equal(first.probe.source, 'live')
  const second = await probe.listAgentModels({ agent: 'codex', refresh: true })
  assert.equal(second.probe.source, 'cache')
  assert.equal(second.probe.stale, true)
  assert.equal(second.probe.error, 'timeout')
  assert.deepEqual(second.models.map((model) => model.id), ['cached/model'], 'cached models survive a failed probe')
})

test('failure with no prior cache returns no models and surfaces the probe error', async () => {
  const probe = createWorkerRoutesProbe(
    fakeProbeCli({ models: async ({ agent }) => ({ ok: false, agent, error: 'cli_missing' }) }),
  )
  const result = await probe.listAgentModels({ agent: 'codex' })
  assert.deepEqual(result.models, [])
  assert.equal(result.probe.source, 'none')
  assert.equal(result.probe.error, 'cli_missing')
})

test('an empty agent id is never probed and yields no source', async () => {
  let spawns = 0
  const probe = createWorkerRoutesProbe(
    fakeProbeCli({
      models: async ({ agent }) => {
        spawns += 1
        return { ok: true, agent, models: [] }
      },
    }),
  )
  const result = await probe.listAgentModels({ agent: '   ' })
  assert.equal(spawns, 0)
  assert.deepEqual(result.models, [])
  assert.equal(result.probe.source, 'none')
})

test('effortsKnown:false never ships invented effort levels', async () => {
  const probe = createWorkerRoutesProbe(
    fakeProbeCli({
      models: async ({ agent }) => ({
        ok: true,
        agent,
        models: [
          { id: 'known/model', efforts: [{ value: 'low' }, { value: 'high', label: 'High' }], effortsKnown: true, isDefault: true },
          // Even if a stray list slips through, a false flag must drop it entirely.
          { id: 'unknown/model', efforts: [{ value: 'invented' }], effortsKnown: false },
        ],
      }),
    }),
  )
  const result = await probe.listAgentModels({ agent: 'codex' })
  const known = result.models.find((model) => model.id === 'known/model')
  const unknown = result.models.find((model) => model.id === 'unknown/model')
  assert.equal(known?.effortsKnown, true)
  assert.deepEqual(known?.efforts.map((effort) => effort.value), ['low', 'high'])
  assert.equal(known?.isDefault, true)
  assert.equal(unknown?.effortsKnown, false)
  assert.deepEqual(unknown?.efforts, [], 'unknown efforts must stay empty, never fabricated')
})

test('models are cached per workspace and a global entry survives a single workspace miss', async () => {
  const spawnsByKey: Record<string, number> = {}
  const bump = (key: string) => {
    spawnsByKey[key] = (spawnsByKey[key] ?? 0) + 1
  }
  const probe = createWorkerRoutesProbe(
    fakeProbeCli({
      models: async ({ agent, worktree }) => {
        if (worktree === 'ws-a') {
          bump('ws-a')
          return { ok: true, agent, models: [{ id: 'a/model', efforts: [], effortsKnown: true, isDefault: true }], modelsDifferByWorkspace: true }
        }
        if (worktree === 'ws-b') {
          bump('ws-b')
          // This workspace cannot see any model: it must NOT erase the global or ws-a views.
          return { ok: true, agent, models: [], modelsDifferByWorkspace: true }
        }
        bump('global')
        return { ok: true, agent, models: [{ id: 'global/model', efforts: [], effortsKnown: true }], modelsDifferByWorkspace: true }
      },
    }),
    { ttlMs: 60_000 },
  )

  const a1 = await probe.listAgentModels({ agent: 'codex', worktree: 'ws-a' })
  assert.deepEqual(a1.models.map((model) => model.id), ['a/model'])
  assert.equal(a1.probe.modelsDifferByWorkspace, true)
  assert.equal(a1.probe.worktree, 'ws-a')

  const b1 = await probe.listAgentModels({ agent: 'codex', worktree: 'ws-b' })
  assert.deepEqual(b1.models, [], 'ws-b has no visible models without deleting others')

  const a2 = await probe.listAgentModels({ agent: 'codex', worktree: 'ws-a' })
  assert.deepEqual(a2.models.map((model) => model.id), ['a/model'], 'ws-a keeps its own isolated cache')

  const global1 = await probe.listAgentModels({ agent: 'codex' })
  assert.deepEqual(global1.models.map((model) => model.id), ['global/model'])
  const global2 = await probe.listAgentModels({ agent: 'codex' })
  assert.equal(global2.probe.source, 'cache', 'the global view is still cached after a workspace missed')

  assert.equal(spawnsByKey['ws-a'], 1)
  assert.equal(spawnsByKey['ws-b'], 1)
  assert.equal(spawnsByKey.global, 1)
})

test('agentModels builds one flat argv and refuses injection-shaped ids before spawning', async () => {
  const body = JSON.stringify({
    ok: true,
    result: {
      agent: 'codex',
      models: [{ id: 'provider/model', label: 'Model', efforts: [{ value: 'high', label: 'High' }], isDefault: true }],
      modelsDifferByWorkspace: true,
      origin: 'catalog',
      fetchedAt: 123,
    },
  })
  const ok = fakeExec(() => ({ stdout: body, stderr: '', code: 0 }))
  const cli = createOrcaCli({ orcaCli: 'orca', execFile: ok.execFile })

  const result = await cli.agentModels!({ agent: 'codex', worktree: 'current' })
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.deepEqual(result.models.map((model) => model.id), ['provider/model'])
    assert.equal(result.models[0]?.name, 'Model')
    assert.deepEqual(result.models[0]?.efforts.map((effort) => effort.value), ['high'])
    assert.equal(result.models[0]?.effortsKnown, true)
    assert.equal(result.models[0]?.isDefault, true)
    assert.equal(result.modelsDifferByWorkspace, true)
  }
  assert.equal(ok.calls.length, 1)
  assert.deepEqual(ok.calls[0]?.args, ['agent', 'models', '--agent', 'codex', '--worktree', 'current', '--json'])

  const before = ok.calls.length
  assert.equal((await cli.agentModels!({ agent: '--agent=evil' })).ok, false, 'a leading-dash id is refused')
  assert.equal((await cli.agentModels!({ agent: 'codex; rm -rf /' })).ok, false, 'shell metacharacters in the id are refused')
  assert.equal((await cli.agentModels!({ agent: 'codex', worktree: 'a\nb' })).ok, false, 'control chars in the selector are refused')
  assert.equal(ok.calls.length, before, 'refused inputs never reach execFile')
})

test('a hostile but valid selector still travels as exactly one argv token (no shell split)', async () => {
  const body = JSON.stringify({ ok: true, result: { agent: 'codex', models: [] } })
  const cap = fakeExec(() => ({ stdout: body, stderr: '', code: 0 }))
  const cli = createOrcaCli({ orcaCli: 'orca', execFile: cap.execFile })
  const hostile = '; rm -rf /'
  const result = await cli.agentModels!({ agent: 'codex', worktree: hostile })
  assert.equal(result.ok, true)
  assert.equal(cap.calls.length, 1)
  const argv = cap.calls[0]?.args ?? []
  // `execFile` never uses a shell, so the whole selector is a single literal argument.
  assert.ok(argv.includes(hostile), 'the selector is passed verbatim as one token')
  assert.equal(argv.filter((arg) => arg === hostile).length, 1)
  assert.deepEqual(argv, ['agent', 'models', '--agent', 'codex', '--worktree', hostile, '--json'])
})

test('agentModels classifies timeout, missing CLI and unparsable JSON as explicit errors', async () => {
  const timedOut = createOrcaCli({ orcaCli: 'orca', execFile: async () => ({ stdout: '', stderr: '', code: 0, timedOut: true }) })
  assert.deepEqual(await timedOut.agentModels!({ agent: 'codex' }), { ok: false, agent: 'codex', error: 'timeout' })

  const missing = createOrcaCli({ orcaCli: 'orca', execFile: async () => ({ stdout: '', stderr: 'spawn orca ENOENT', code: 1 }) })
  assert.deepEqual(await missing.agentModels!({ agent: 'codex' }), { ok: false, agent: 'codex', error: 'cli_missing' })

  const garbled = createOrcaCli({ orcaCli: 'orca', execFile: async () => ({ stdout: 'not json', stderr: '', code: 0 }) })
  assert.deepEqual(await garbled.agentModels!({ agent: 'codex' }), { ok: false, agent: 'codex', error: 'parse_error' })
})

test('agentModels marks efforts unknown when the CLI omits the efforts array', async () => {
  const body = JSON.stringify({
    ok: true,
    result: {
      agent: 'codex',
      models: [
        { id: 'with/efforts', label: 'W', efforts: [{ value: 'low' }] },
        { id: 'no/efforts', label: 'N' },
      ],
    },
  })
  const cli = createOrcaCli({ orcaCli: 'orca', execFile: async () => ({ stdout: body, stderr: '', code: 0 }) })
  const result = await cli.agentModels!({ agent: 'codex' })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const withEfforts = result.models.find((model) => model.id === 'with/efforts')
  const noEfforts = result.models.find((model) => model.id === 'no/efforts')
  assert.equal(withEfforts?.effortsKnown, true)
  assert.deepEqual(withEfforts?.efforts.map((effort) => effort.value), ['low'])
  assert.equal(noEfforts?.effortsKnown, false)
  assert.deepEqual(noEfforts?.efforts, [])
})

test('agentInstalled preserves the Orca default flag the probe fallback relies on', async () => {
  const body = JSON.stringify({
    ok: true,
    result: {
      agents: [
        { id: 'alpha', name: 'Alpha', default: false },
        { id: 'beta', name: 'Beta', default: true },
      ],
    },
  })
  const cli = createOrcaCli({ orcaCli: 'orca', execFile: async () => ({ stdout: body, stderr: '', code: 0 }) })
  const rows = await cli.agentInstalled!()
  assert.deepEqual(rows, [
    { id: 'alpha', name: 'Alpha', default: false },
    { id: 'beta', name: 'Beta', default: true },
  ])
})

/* --- 返工回归（首审 P0#3 / P1#8）：原始错误不落告警/日志/返回；effortsKnown 与不完整目录 --- */

test('a failed installed probe logs bounded raw stderr while warnings and the result stay closed', async () => {
  const marker = 'SYNTHETIC_PRIVATE_INSTALL_MARKER'
  const tail = 'SYNTHETIC_INSTALL_TAIL_BEYOND_BOUND'
  // Built at runtime so no real-looking home path literal sits in this public fixture.
  const privatePath = ['', 'synthetic', 'home', 'secret'].join('/')
  const warnings: string[] = []
  const logs: string[] = []
  const cli = createOrcaCli({
    orcaCli: 'orca',
    execFile: async () => ({ stdout: '', stderr: `spawn orca ENOENT ${marker} ${privatePath} ${'x'.repeat(400)} ${tail}`, code: 1 }),
    onWarning: (message) => warnings.push(message),
    onLog: (message) => logs.push(message),
  })
  const result = await cli.agentInstalledProbe!()
  assert.deepEqual(result, { ok: false, error: 'cli_missing' })
  assert.equal(warnings.length, 0, 'the shared warning channel stays clean')
  assert.ok(
    logs.some((line) => line.includes(marker) && line.includes(privatePath)),
    'the local log carries the bounded raw stderr/path',
  )
  assert.ok(logs.every((line) => line.length <= 400), 'the logged diagnostic is length-capped')
  assert.equal(logs.some((line) => line.includes(tail)), false, 'text past the bound is not logged')

  // The probe result itself still carries only the closed code.
  const probe = createWorkerRoutesProbe(cli)
  const listed = await probe.listInstalledAgents()
  assert.equal(listed.probe.error, 'cli_missing')
  assert.deepEqual(listed.agents, [])
  const probeWire = JSON.stringify(listed)
  assert.equal(probeWire.includes(marker), false)
  assert.equal(probeWire.includes(privatePath), false)
})

test('a failed models probe logs bounded raw stderr while the result stays a closed code', async () => {
  const marker = 'SYNTHETIC_MODELS_MARKER'
  const tail = 'SYNTHETIC_MODELS_TAIL_BEYOND_BOUND'
  const privatePath = ['', 'synthetic', 'home', 'secret'].join('/')
  const warnings: string[] = []
  const logs: string[] = []
  const cli = createOrcaCli({
    orcaCli: 'orca',
    execFile: async () => ({ stdout: '', stderr: `boom ${marker} ${privatePath} ${'x'.repeat(400)} ${tail}`, code: 1 }),
    onWarning: (message) => warnings.push(message),
    onLog: (message) => logs.push(message),
  })
  const result = await cli.agentModels!({ agent: 'codex' })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error, 'unknown')
  assert.equal(warnings.length, 0)
  assert.ok(
    logs.some((line) => line.includes(marker) && line.includes(privatePath)),
    'the local log carries the bounded raw stderr/path',
  )
  assert.ok(logs.every((line) => line.length <= 400), 'the logged diagnostic is length-capped')
  assert.equal(logs.some((line) => line.includes(tail)), false, 'text past the bound is not logged')
})

test('explicit effortsKnown:false is respected even with an efforts array (never flipped true)', async () => {
  const withEmpty = JSON.stringify({
    ok: true,
    result: { origin: 'probe', models: [{ id: 'm/model', label: 'M', efforts: [], effortsKnown: false }] },
  })
  const emptyCli = createOrcaCli({ orcaCli: 'orca', execFile: async () => ({ stdout: withEmpty, stderr: '', code: 0 }) })
  const emptyResult = await emptyCli.agentModels!({ agent: 'codex' })
  assert.equal(emptyResult.ok, true)
  if (emptyResult.ok) {
    assert.equal(emptyResult.models[0]?.effortsKnown, false, 'explicit false must not become true')
    assert.deepEqual(emptyResult.models[0]?.efforts, [])
  }

  const withList = JSON.stringify({
    ok: true,
    result: { origin: 'probe', models: [{ id: 'm/model', label: 'M', efforts: [{ value: 'high' }], effortsKnown: false }] },
  })
  const listCli = createOrcaCli({ orcaCli: 'orca', execFile: async () => ({ stdout: withList, stderr: '', code: 0 }) })
  const listResult = await listCli.agentModels!({ agent: 'codex' })
  assert.equal(listResult.ok, true)
  if (listResult.ok) {
    assert.equal(listResult.models[0]?.effortsKnown, false)
    assert.deepEqual(listResult.models[0]?.efforts, [], 'a false flag drops the stray list')
  }
})

test('unknown origin, listingInProgress and unavailable are not trustworthy (closed error)', async () => {
  const cases = [
    { origin: 'unknown', models: [] },
    { origin: 'probe', models: [], listingInProgress: true },
    { origin: 'probe', models: [], unavailable: { reason: 'notSignedIn' } },
  ]
  for (const body of cases) {
    const cli = createOrcaCli({
      orcaCli: 'orca',
      execFile: async () => ({ stdout: JSON.stringify({ ok: true, result: body }), stderr: '', code: 0 }),
    })
    const result = await cli.agentModels!({ agent: 'codex' })
    assert.deepEqual(result, { ok: false, agent: 'codex', error: 'unknown' }, JSON.stringify(body))
  }
})

test('an incomplete catalog keeps the verified cache marked stale and does not clear it', async () => {
  let phase = 0
  const good = JSON.stringify({ ok: true, result: { origin: 'probe', models: [{ id: 'kept/model', efforts: [], effortsKnown: true }] } })
  const incomplete = JSON.stringify({
    ok: true,
    result: { origin: 'unknown', models: [], listingInProgress: true, unavailable: { reason: 'notSignedIn' } },
  })
  const cli = createOrcaCli({
    orcaCli: 'orca',
    execFile: async () => ({ stdout: phase++ === 0 ? good : incomplete, stderr: '', code: 0 }),
  })
  const probe = createWorkerRoutesProbe(cli, { ttlMs: 0 })
  const first = await probe.listAgentModels({ agent: 'codex' })
  assert.equal(first.probe.source, 'live')
  assert.deepEqual(first.models.map((model) => model.id), ['kept/model'])
  const second = await probe.listAgentModels({ agent: 'codex', refresh: true })
  assert.equal(second.probe.source, 'cache')
  assert.equal(second.probe.stale, true)
  assert.deepEqual(second.models.map((model) => model.id), ['kept/model'], 'verified models survive an incomplete catalog')
})

test('a failure marker persists across cache reads until a later probe succeeds', async () => {
  let phase = 0
  const good = JSON.stringify({ ok: true, result: { origin: 'probe', models: [{ id: 'm/model', efforts: [], effortsKnown: true }] } })
  const cli = createOrcaCli({
    orcaCli: 'orca',
    execFile: async () => {
      if (phase === 0) {
        phase = 1
        return { stdout: good, stderr: '', code: 0 }
      }
      if (phase === 1) {
        phase = 2
        return { stdout: '', stderr: '', code: 0, timedOut: true }
      }
      return { stdout: good, stderr: '', code: 0 }
    },
  })
  const probe = createWorkerRoutesProbe(cli, { ttlMs: 60_000 })
  const live = await probe.listAgentModels({ agent: 'codex' })
  assert.equal(live.probe.source, 'live')
  const failed = await probe.listAgentModels({ agent: 'codex', refresh: true })
  assert.equal(failed.probe.stale, true)
  assert.equal(failed.probe.error, 'timeout')
  // A normal read inside the TTL must stay stale, not silently recover to fresh.
  const cached = await probe.listAgentModels({ agent: 'codex' })
  assert.equal(cached.probe.source, 'cache')
  assert.equal(cached.probe.stale, true)
  assert.equal(cached.probe.error, 'timeout')
  // Only a genuinely successful probe clears the marker.
  const recovered = await probe.listAgentModels({ agent: 'codex', refresh: true })
  assert.equal(recovered.probe.source, 'live')
  assert.equal(recovered.probe.stale, false)
  assert.equal(recovered.probe.error, undefined)
})

test('a completed empty catalog is a valid empty result, not a stale failure', async () => {
  let phase = 0
  const cli = createOrcaCli({
    orcaCli: 'orca',
    execFile: async () => {
      if (phase++ === 0) {
        return {
          stdout: JSON.stringify({ ok: true, result: { origin: 'probe', models: [{ id: 'had/model', efforts: [], effortsKnown: true }] } }),
          stderr: '',
          code: 0,
        }
      }
      return { stdout: JSON.stringify({ ok: true, result: { origin: 'probe', models: [] } }), stderr: '', code: 0 }
    },
  })
  const probe = createWorkerRoutesProbe(cli, { ttlMs: 60_000 })
  const first = await probe.listAgentModels({ agent: 'codex' })
  assert.deepEqual(first.models.map((model) => model.id), ['had/model'])
  const empty = await probe.listAgentModels({ agent: 'codex', refresh: true })
  assert.equal(empty.probe.source, 'live')
  assert.equal(empty.probe.stale, false)
  assert.deepEqual(empty.models, [])
  const cached = await probe.listAgentModels({ agent: 'codex' })
  assert.equal(cached.probe.source, 'cache')
  assert.equal(cached.probe.stale, false)
})

test('installed cache keeps a failure marker until a later success', async () => {
  let phase = 0
  const probe = createWorkerRoutesProbe(
    fakeProbeCli({
      installedProbe: async () => {
        if (phase === 0) {
          phase = 1
          return { ok: true, agents: [{ id: 'alpha', default: true }] }
        }
        if (phase === 1) {
          phase = 2
          return { ok: false, error: 'timeout' }
        }
        return { ok: true, agents: [{ id: 'beta', default: true }] }
      },
    }),
    { ttlMs: 60_000 },
  )
  const live = await probe.listInstalledAgents()
  assert.equal(live.probe.source, 'live')
  assert.equal(live.defaultAgent, 'alpha')
  const failed = await probe.listInstalledAgents(true)
  assert.equal(failed.probe.stale, true)
  assert.equal(failed.probe.error, 'timeout')
  assert.equal(failed.defaultAgent, 'alpha', 'verified cache survives the failure')
  const cached = await probe.listInstalledAgents()
  assert.equal(cached.probe.stale, true)
  assert.equal(cached.probe.error, 'timeout')
  const recovered = await probe.listInstalledAgents(true)
  assert.equal(recovered.probe.source, 'live')
  assert.equal(recovered.probe.stale, false)
  assert.equal(recovered.defaultAgent, 'beta')
})


test('agentModels preserves structured capability_unsupported and agent_unconfigured errors', async () => {
  const unsupported = createOrcaCli({
    orcaCli: 'orca',
    execFile: async () => ({
      stdout: JSON.stringify({
        ok: false,
        error: { code: 'capability_unsupported', message: 'Agent does not accept model parameters.' },
      }),
      stderr: '',
      code: 1,
    }),
  })
  assert.deepEqual(await unsupported.agentModels!({ agent: 'zcode' }), {
    ok: false,
    agent: 'zcode',
    error: 'agent_does_not_accept_model',
  })

  const unconfigured = createOrcaCli({
    orcaCli: 'orca',
    execFile: async () => ({
      stdout: JSON.stringify({
        ok: false,
        error: { code: 'agent_unconfigured', message: 'Agent is not installed on this host.' },
      }),
      stderr: '',
      code: 1,
    }),
  })
  assert.deepEqual(await unconfigured.agentModels!({ agent: 'codex' }), {
    ok: false,
    agent: 'codex',
    error: 'agent_unconfigured',
  })
})

test('agentModels rejects empty, overlong and option-disguised worktree scopes before spawning', async () => {
  let calls = 0
  const cli = createOrcaCli({
    orcaCli: 'orca',
    execFile: async () => {
      calls += 1
      return { stdout: JSON.stringify({ ok: true, result: { agent: 'codex', models: [] } }), stderr: '', code: 0 }
    },
  })
  for (const worktree of ['', '   ', '--flag', 'x'.repeat(513), ' current', 'current ', 'a\tb']) {
    const result = await cli.agentModels!({ agent: 'codex', worktree })
    assert.equal(result.ok, false, `worktree ${JSON.stringify(worktree)} must be refused`)
  }
  assert.equal(calls, 0)
  assert.equal((await cli.agentModels!({ agent: 'codex', worktree: 'current' })).ok, true)
  assert.equal(calls, 1)
})
