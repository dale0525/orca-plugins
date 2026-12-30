// Part C tests (#51): the read-only route service — hot reads with revision-keyed parse reuse,
// last-valid fallback, level-by-level degradation that only trusts confirmed probe data, preview with
// content digest + per-rule availability, an explicit-CAS save that refuses unverified or invalid
// content, and the phone health summary that never waits on a probe. All fixtures are synthetic;
// nothing here touches the real userData directory or a real CLI.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { utimes, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  WORKER_ROUTE_PROFILE_NAME_MAX_LENGTH,
  WORKER_ROUTE_RESOLVED_FROM_LOCAL_AGENT,
  WORKER_ROUTES_REVISION_ABSENT,
  WORKER_ROUTES_V1_EXAMPLE_JSON,
  WORKER_ROUTES_V1_EXAMPLE_REVISION,
  validateWorkerRouteProfileName,
  type RouteAgentView,
  type RouteModelView,
  type WorkerRoutesProbeState,
} from '../src/protocol.ts'
import {
  WORKER_ROUTES_SUMMARY_TTL_MS,
  createWorkerRoutesService,
  type WorkerRoutesProbe,
} from '../src/worker-routes-service.ts'
import { validateWorkerRoutes } from '../src/worker-routes-file.ts'

type ProbeCall = { method: 'agents' | 'models'; input?: unknown }

type ProbeConfig = {
  agents?: RouteAgentView[]
  defaultAgent?: string
  models?: Record<string, RouteModelView[]>
  agentsProbe?: Partial<WorkerRoutesProbeState>
  modelsProbe?: Partial<WorkerRoutesProbeState>
  /** Simulate a probe that never answers, to prove the caller's wait is bounded. */
  hangAgents?: boolean
  hangModels?: boolean
}

function probeState(overrides: Partial<WorkerRoutesProbeState> = {}): WorkerRoutesProbeState {
  return { source: 'live', stale: false, ...overrides }
}

/** Synthetic in-memory probe; `config` stays mutable so a test can flip the probe's reliability. */
function fakeProbe(config: ProbeConfig = {}): WorkerRoutesProbe & { calls: ProbeCall[]; config: ProbeConfig } {
  const calls: ProbeCall[] = []
  return {
    config,
    calls,
    async listInstalledAgents() {
      calls.push({ method: 'agents' })
      if (config.hangAgents) return new Promise(() => undefined)
      const agents = config.agents ?? [{ id: config.defaultAgent ?? 'alpha', installed: true }]
      return {
        agents,
        probe: probeState(config.agentsProbe),
        ...(config.defaultAgent === undefined ? {} : { defaultAgent: config.defaultAgent }),
      }
    },
    async listAgentModels(input: { agent: string; worktree?: string; refresh?: boolean }) {
      calls.push({ method: 'models', input })
      if (config.hangModels) return new Promise(() => undefined)
      return { models: config.models?.[input.agent] ?? [], probe: probeState(config.modelsProbe) }
    },
  }
}

async function tempRoutesPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tf-worker-routes-'))
  return join(dir, 'worker-routes.json')
}

function routesDocument(profiles: Record<string, Record<string, string>>): unknown {
  return { schemaVersion: 1, profiles }
}

function canonical(document: unknown): string {
  return JSON.stringify(document)
}

function revisionOf(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

/** Preview then save, the only supported write path (revision + content digest bound). */
async function previewAndSave(
  service: ReturnType<typeof createWorkerRoutesService>,
  document: unknown,
  expectedRevision: string,
) {
  const preview = await service.previewWorkerRoutes({ document, expectedRevision })
  return {
    preview,
    saved: await service.saveWorkerRoutes({
      document,
      expectedRevision,
      previewRevision: preview.revision,
      ...(preview.digest ? { previewDigest: preview.digest } : {}),
    }),
  }
}

test('cold start builds a virtual default from the confirmed local agent and writes nothing', async () => {
  const path = await tempRoutesPath()
  const probe = fakeProbe({ defaultAgent: 'alpha' })
  const service = createWorkerRoutesService({ path, probe })

  const got = await service.getWorkerRoutes()
  assert.equal(got.ok, true)
  assert.equal(got.source, 'virtual-default')
  assert.equal(got.revision, WORKER_ROUTES_REVISION_ABSENT)
  assert.deepEqual(Object.keys(got.document?.profiles ?? {}), ['default'])
  assert.equal(got.document?.profiles.default?.agent, 'alpha')
  assert.equal(got.document?.profiles.default?.model, undefined, 'virtual default omits model')
  assert.equal(got.document?.profiles.default?.effort, undefined, 'virtual default omits effort')
  await assert.rejects(readFile(path), 'cold start never fabricates a sync file')

  const callsBefore = probe.calls.length
  assert.deepEqual(await service.health(), { ruleCount: 0, status: 'ok', warningCount: 0 })
  assert.equal(probe.calls.length, callsBefore, 'a cold-start health read never probes the CLI')
})

test('cold start with no trusted agent reports ok:false and never invents arguments', async () => {
  const path = await tempRoutesPath()
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({ agents: [], agentsProbe: { source: 'none', stale: false } }),
  })
  const resolved = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(resolved.ok, false)
  assert.deepEqual(resolved.cliArgs, [])
  assert.equal(resolved.agent, undefined)
  assert.equal(resolved.revision, WORKER_ROUTES_REVISION_ABSENT)
  assert.equal('usageNote' in resolved, false, 'failed resolve carries no usage note')
  assert.ok(resolved.warnings.some((warning) => warning.code === 'no_trusted_agent'))
  const listed = await service.listWorkerRoutes()
  assert.equal(listed.ok, false)
  assert.deepEqual(listed.routes, [])
  assert.equal(listed.revision, WORKER_ROUTES_REVISION_ABSENT)
})

test('an exact profile hit returns resolvedFrom plus a flat argv with a slash model intact', async () => {
  const path = await tempRoutesPath()
  await writeFile(path, WORKER_ROUTES_V1_EXAMPLE_JSON, 'utf8')
  const probe = fakeProbe({
    defaultAgent: 'example',
    models: {
      example: [{ id: 'provider/model', efforts: [{ value: 'high' }, { value: 'low' }], effortsKnown: true }],
    },
  })
  const service = createWorkerRoutesService({ path, probe })

  const resolved = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(resolved.ok, true)
  assert.equal(resolved.profile, 'review')
  assert.equal(resolved.resolvedFrom, 'review')
  assert.equal(resolved.agent, 'example')
  assert.equal(resolved.model, 'provider/model')
  assert.equal(resolved.effort, 'high')
  assert.deepEqual(resolved.cliArgs, ['--agent=example', '--model=provider/model', '--effort=high'])
  assert.equal(resolved.revision, WORKER_ROUTES_V1_EXAMPLE_REVISION, 'resolve echoes the current file revision')
  assert.match(resolved.usageNote ?? '', /--terminal/)
  assert.ok(
    resolved.cliArgs.every((arg) => /^--[a-z]+=[^ ]+$/.test(arg)),
    'every argv item is a single token, never a shell fragment',
  )
  assert.deepEqual(resolved.warnings, [])

  const read = await service.getWorkerRoutes()
  assert.equal(read.source, 'file')
  assert.equal(read.revision, WORKER_ROUTES_V1_EXAMPLE_REVISION, 'revision is the exact-byte digest')

  const listed = await service.listWorkerRoutes()
  assert.deepEqual(listed.routes.map((route) => route.verified), [true, true], 'fresh probe verifies both rules')
})

test('a missed profile falls back to default, and an unreadable file falls back to the local agent', async () => {
  const path = await tempRoutesPath()
  await writeFile(path, canonical(routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha' } })), 'utf8')
  const service = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'alpha' }) })

  const missed = await service.resolveWorkerRoute({ profile: 'nobody' })
  assert.equal(missed.ok, true)
  assert.equal(missed.resolvedFrom, 'default')
  assert.equal(missed.agent, 'alpha')
  assert.ok(missed.warnings.some((warning) => warning.code === 'profile_fallback_default'))

  await writeFile(path, '{bad json', 'utf8')
  const fresh = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'alpha' }) })
  const degraded = await fresh.resolveWorkerRoute({ profile: 'review' })
  assert.equal(degraded.ok, true)
  assert.equal(degraded.resolvedFrom, 'default', 'cold start degrades through the virtual local default')
  assert.ok(degraded.warnings.some((warning) => warning.code === 'profile_fallback_default'))
  assert.equal(degraded.agent, 'alpha')
  assert.equal(degraded.model, undefined)
  assert.deepEqual(degraded.cliArgs, ['--agent=alpha'])
  assert.ok(degraded.warnings.some((warning) => warning.code === 'corrupt_fallback'))
})

test('resolve omits revision when input is invalid before reading or when a read fails', async () => {
  const path = await tempRoutesPath()
  const valid = canonical(routesDocument({ default: { agent: 'alpha' } }))
  await writeFile(path, valid, 'utf8')
  const service = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'alpha' }) })

  const badWorktree = await service.resolveWorkerRoute({ profile: 'default', worktree: '--flag' })
  assert.equal(badWorktree.ok, false)
  assert.equal('revision' in badWorktree, false, 'invalid worktree must not report absent for an existing file')
  assert.equal('usageNote' in badWorktree, false)

  const badProfile = await service.resolveWorkerRoute({ profile: '--flag' })
  assert.equal(badProfile.ok, false)
  assert.equal('revision' in badProfile, false, 'invalid profile must not report absent for an existing file')

  const good = await service.resolveWorkerRoute({ profile: 'default' })
  assert.equal(good.ok, true)
  assert.equal(good.revision, revisionOf(valid))

  // Replace the real file with a directory: the current read throws and falls back to lastValid.
  await rm(path)
  await mkdir(path)
  const degraded = await service.resolveWorkerRoute({ profile: 'default' })
  assert.equal(degraded.ok, true)
  assert.ok(degraded.warnings.some((warning) => warning.code === 'corrupt_fallback'))
  assert.equal('revision' in degraded, false, 'read failure must not leak the old digest or fabricate absent')
  assert.match(degraded.usageNote ?? '', /--terminal/)
})

test('a hot replacement with an unchanged mtime is visible on the very next read', async () => {
  const path = await tempRoutesPath()
  await writeFile(path, canonical(routesDocument({ default: { agent: 'alpha' } })), 'utf8')
  const fixed = new Date('2024-01-01T00:00:00.000Z')
  await utimes(path, fixed, fixed)
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({
      agents: [{ id: 'alpha', installed: true }, { id: 'beta', installed: true }],
      defaultAgent: 'alpha',
    }),
  })

  const before = await service.resolveWorkerRoute({ profile: 'default' })
  assert.deepEqual(before.cliArgs, ['--agent=alpha'])
  assert.equal((await service.health()).ruleCount, 1)

  await writeFile(path, canonical(routesDocument({ default: { agent: 'beta' }, extra: { agent: 'beta' } })), 'utf8')
  await utimes(path, fixed, fixed)

  const after = await service.resolveWorkerRoute({ profile: 'default' })
  assert.deepEqual(after.cliArgs, ['--agent=beta'])
  assert.equal((await service.health()).ruleCount, 2)
  assert.notEqual((await service.getWorkerRoutes()).revision, WORKER_ROUTES_REVISION_ABSENT)
})

test('a corrupt file is preserved, the last valid copy keeps serving, and saving over it is refused', async () => {
  const path = await tempRoutesPath()
  const valid = canonical(routesDocument({ default: { agent: 'alpha' } }))
  await writeFile(path, valid, 'utf8')
  const service = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'alpha' }) })
  await service.listWorkerRoutes()

  const corrupt = '{"schemaVersion":1,"profiles":{"default":{"agent":"alpha"'
  await writeFile(path, corrupt, 'utf8')

  const resolved = await service.resolveWorkerRoute({ profile: 'default' })
  assert.equal(resolved.ok, true)
  assert.equal(resolved.agent, 'alpha')
  assert.ok(resolved.warnings.some((warning) => warning.code === 'corrupt_fallback'))
  assert.equal(await readFile(path, 'utf8'), corrupt, 'the corrupt original is never rewritten')

  const health = await service.health()
  assert.equal(health.ruleCount, 1, 'the recent valid copy still counts')
  assert.equal(health.status, 'warning')
  assert.equal(health.warningCount, 1)

  const preview = await service.previewWorkerRoutes({
    document: routesDocument({ default: { agent: 'beta' } }),
  })
  assert.equal(preview.ok, false)
  assert.equal(preview.readOnly, true, 'preview marks an unverified origin read-only')
  assert.equal(preview.conflict, 'corrupt_current')

  const saved = await service.saveWorkerRoutes({
    document: routesDocument({ default: { agent: 'beta' } }),
    expectedRevision: (await service.getWorkerRoutes()).revision,
  })
  assert.equal(saved.ok, false)
  assert.equal(saved.conflict, 'corrupt_current')
  assert.equal(await readFile(path, 'utf8'), corrupt)
})

test('a corrupt file with no recent copy degrades to the local agent, and health becomes error', async () => {
  const path = await tempRoutesPath()
  await writeFile(path, 'not json at all', 'utf8')
  const service = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'alpha' }) })
  const resolved = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(resolved.ok, true)
  assert.equal(resolved.resolvedFrom, 'default')
  assert.equal(resolved.agent, 'alpha')
  assert.deepEqual(await service.health(), { ruleCount: 0, status: 'error', warningCount: 1 })
})

test('an unsupported schema version is read-only: preserved, previewed read-only, save refused', async () => {
  const path = await tempRoutesPath()
  const future = canonical({ schemaVersion: 2, profiles: { default: { agent: 'alpha' } } })
  await writeFile(path, future, 'utf8')
  const service = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'alpha' }) })

  const resolved = await service.resolveWorkerRoute({ profile: 'default' })
  assert.equal(resolved.ok, true)
  assert.ok(resolved.warnings.some((warning) => warning.code === 'unsupported_version'))

  const read = await service.getWorkerRoutes()
  const preview = await service.previewWorkerRoutes({
    document: routesDocument({ default: { agent: 'alpha' } }),
    expectedRevision: read.revision,
  })
  assert.equal(preview.ok, false)
  assert.equal(preview.readOnly, true)
  assert.equal(preview.conflict, 'unsupported_version')
  assert.ok(preview.issues.some((issue) => issue.code === 'unknown_version'))

  const saved = await service.saveWorkerRoutes({
    document: routesDocument({ default: { agent: 'alpha' } }),
    expectedRevision: read.revision,
  })
  assert.equal(saved.ok, false)
  assert.equal(saved.conflict, 'unsupported_version')
  assert.equal(await readFile(path, 'utf8'), future, 'an unknown version is never overwritten')
})

test('a structurally invalid but parseable origin is also read-only and never overwritten', async () => {
  const path = await tempRoutesPath()
  const invalid = canonical({ schemaVersion: 1, profiles: {} })
  await writeFile(path, invalid, 'utf8')
  const service = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'alpha' }) })

  const read = await service.getWorkerRoutes()
  const preview = await service.previewWorkerRoutes({
    document: routesDocument({ default: { agent: 'alpha' } }),
    expectedRevision: read.revision,
  })
  assert.equal(preview.readOnly, true)
  assert.equal(preview.conflict, 'corrupt_current')

  const saved = await service.saveWorkerRoutes({
    document: routesDocument({ default: { agent: 'alpha' } }),
    expectedRevision: read.revision,
  })
  assert.equal(saved.ok, false)
  assert.equal(saved.conflict, 'corrupt_current')
  assert.equal(await readFile(path, 'utf8'), invalid, 'the unverified original is preserved')
})

test('a fresh probe downgrades a confirmed-missing agent, and a stale cache still checks membership', async () => {
  const path = await tempRoutesPath()
  await writeFile(path, canonical(routesDocument({ default: { agent: 'alpha' }, review: { agent: 'ghost' } })), 'utf8')

  const fresh = createWorkerRoutesService({
    path,
    probe: fakeProbe({ agents: [{ id: 'alpha', installed: true }], defaultAgent: 'alpha' }),
  })
  const downgraded = await fresh.resolveWorkerRoute({ profile: 'review' })
  assert.equal(downgraded.ok, true)
  assert.equal(downgraded.resolvedFrom, 'default')
  assert.equal(downgraded.agent, 'alpha')
  assert.ok(downgraded.warnings.some((warning) => warning.code === 'agent_uninstalled'))
  assert.ok(downgraded.warnings.some((warning) => warning.code === 'profile_fallback_default'))

  // A stale cache is last-verified data: it cannot "confirm" an uninstall, so the rule stays valid but
  // unverified (and saving it is blocked) instead of being judged dead.
  const stale = createWorkerRoutesService({
    path,
    probe: fakeProbe({
      agents: [{ id: 'alpha', installed: true }],
      defaultAgent: 'alpha',
      agentsProbe: { source: 'cache', stale: true },
    }),
  })
  const kept = await stale.resolveWorkerRoute({ profile: 'review' })
  assert.equal(kept.resolvedFrom, 'review', 'a stale cache never confirms an uninstall')
  assert.equal(kept.agent, 'ghost')
  assert.equal(kept.warnings.some((warning) => warning.code === 'agent_uninstalled'), false)
  assert.ok(kept.warnings.some((warning) => warning.code === 'probe_stale'))
  const listed = await stale.listWorkerRoutes()
  const staleReview = listed.routes.find((route) => route.profile === 'review')
  assert.equal(staleReview?.valid, true, 'stale data cannot confirm invalidity')
  assert.equal(staleReview?.verified, false, 'stale data is never verified')
  assert.equal(listed.routes.some((route) => route.verified === true), false)
})

test('an expired EMPTY agent cache never dispatches an unconfirmed agent', async () => {
  const path = await tempRoutesPath()
  await writeFile(path, canonical(routesDocument({ default: { agent: 'alpha' } })), 'utf8')
  // A successful probe once returned an empty host, then a later refresh failed → stale, empty cache.
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({ agents: [], agentsProbe: { source: 'cache', stale: true } }),
  })
  const resolved = await service.resolveWorkerRoute({ profile: 'default' })
  assert.equal(resolved.ok, false, 'a stale empty cache has no trustworthy member record to dispatch')
  assert.deepEqual(resolved.cliArgs, [])
  assert.ok(resolved.warnings.some((warning) => warning.code === 'probe_stale'))
})

test('an expired (stale) model cache surfaces probe_stale and is never treated as verified', async () => {
  const path = await tempRoutesPath()
  await writeFile(
    path,
    canonical(routesDocument({ default: { agent: 'alpha', model: 'provider/model', effort: 'high' } })),
    'utf8',
  )
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({
      defaultAgent: 'alpha',
      agentsProbe: { source: 'cache', stale: true },
      models: { alpha: [{ id: 'provider/model', efforts: [{ value: 'high' }], effortsKnown: true }] },
      modelsProbe: { source: 'cache', stale: true },
    }),
  })
  const resolved = await service.resolveWorkerRoute({ profile: 'default' })
  assert.equal(resolved.ok, true, 'last-verified (stale) data may still resolve')
  assert.ok(resolved.warnings.some((warning) => warning.code === 'probe_stale'), 'expired model data must surface probe_stale')
  const listed = await service.listWorkerRoutes()
  const def = listed.routes.find((route) => route.profile === 'default')
  assert.equal(def?.valid, true, 'stale data cannot confirm the model is gone')
  assert.equal(def?.verified, false, 'stale model data is never verified')
})

test('when no file-level rule survives, the third level is the confirmed local agent', async () => {
  const path = await tempRoutesPath()
  await writeFile(path, canonical(routesDocument({ default: { agent: 'ghost' }, review: { agent: 'ghost' } })), 'utf8')
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({ agents: [{ id: 'alpha', installed: true }], defaultAgent: 'alpha' }),
  })
  const resolved = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(resolved.ok, true)
  assert.equal(resolved.resolvedFrom, WORKER_ROUTE_RESOLVED_FROM_LOCAL_AGENT)
  assert.equal(resolved.agent, 'alpha')
  assert.equal(resolved.model, undefined)
  assert.equal(resolved.effort, undefined)
  assert.deepEqual(resolved.cliArgs, ['--agent=alpha'])
  const codes = resolved.warnings.map((warning) => warning.code)
  assert.ok(codes.includes('agent_uninstalled'))
  assert.ok(codes.includes('default_fallback_local_agent'))
})

test('an unlisted model is kept as a custom model with model_unverified and can be saved', async () => {
  const path = await tempRoutesPath()
  const current = canonical(
    routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha', model: 'provider/model', effort: 'high' } }),
  )
  await writeFile(path, current, 'utf8')
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({
      defaultAgent: 'alpha',
      models: { alpha: [{ id: 'other/model', efforts: [{ value: 'high' }], effortsKnown: true }] },
    }),
  })
  const resolved = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(resolved.ok, true)
  assert.equal(resolved.resolvedFrom, 'review', 'a custom model stays on its own rule')
  assert.equal(resolved.model, 'provider/model')
  assert.equal(resolved.effort, 'high')
  assert.deepEqual(resolved.cliArgs, ['--agent=alpha', '--model=provider/model', '--effort=high'])
  assert.ok(resolved.warnings.some((warning) => warning.code === 'model_unverified'))
  assert.equal(resolved.warnings.some((warning) => warning.code === 'model_unavailable'), false)

  const listed = await service.listWorkerRoutes()
  const review = listed.routes.find((route) => route.profile === 'review')
  assert.equal(review?.valid, true)
  assert.equal(review?.verified, false)
  assert.ok(review?.warnings?.includes('model_unverified'))

  const preview = await service.previewWorkerRoutes({
    document: routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha', model: 'provider/model', effort: 'high' } }),
    expectedRevision: revisionOf(current),
  })
  assert.equal(preview.ok, true)
  assert.equal(preview.checks.find((check) => check.profile === 'review')?.verified, false)
  assert.ok(preview.warnings?.some((warning) => warning.code === 'model_unverified'))
  const saved = await service.saveWorkerRoutes({
    document: routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha', model: 'provider/model', effort: 'high' } }),
    expectedRevision: preview.revision,
    previewRevision: preview.revision,
    previewDigest: preview.digest,
  })
  assert.equal(saved.ok, true, 'a custom unlisted model is saveable as unverified')
})

test('an invalid effort level only omits the effort, keeping model and resolvedFrom', async () => {
  const path = await tempRoutesPath()
  await writeFile(
    path,
    canonical(routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha', model: 'provider/model', effort: 'high' } })),
    'utf8',
  )
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({ defaultAgent: 'alpha', models: { alpha: [{ id: 'provider/model', efforts: [{ value: 'low' }], effortsKnown: true }] } }),
  })
  const resolved = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(resolved.resolvedFrom, 'review')
  assert.equal(resolved.model, 'provider/model')
  assert.equal(resolved.effort, undefined)
  assert.deepEqual(resolved.cliArgs, ['--agent=alpha', '--model=provider/model'])
  assert.ok(resolved.warnings.some((warning) => warning.code === 'effort_omitted'))

  const listed = await service.listWorkerRoutes()
  const review = listed.routes.find((route) => route.profile === 'review')
  assert.equal(review?.valid, true, 'an unusable effort does not invalidate the rule')
  assert.equal(review?.verified, false, 'but the rule is not fully verified')
})

test('unknown effort levels keep the declared effort and are never reported as verified', async () => {
  const path = await tempRoutesPath()
  await writeFile(
    path,
    canonical(routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha', model: 'provider/model', effort: 'high' } })),
    'utf8',
  )
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({ defaultAgent: 'alpha', models: { alpha: [{ id: 'provider/model', efforts: [], effortsKnown: false }] } }),
  })
  const resolved = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(resolved.effort, 'high')
  assert.deepEqual(resolved.cliArgs, ['--agent=alpha', '--model=provider/model', '--effort=high'])
  assert.ok(resolved.warnings.some((warning) => warning.code === 'probe_stale'))
  assert.equal(resolved.warnings.some((warning) => warning.code === 'effort_omitted'), false)
})

test('with no probe data at all it returns no arguments, unless the same profile was verified earlier', async () => {
  const path = await tempRoutesPath()
  await writeFile(
    path,
    canonical(routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha', model: 'provider/model', effort: 'high' } })),
    'utf8',
  )
  const probe = fakeProbe({
    defaultAgent: 'alpha',
    models: { alpha: [{ id: 'provider/model', efforts: [{ value: 'high' }], effortsKnown: true }] },
  })
  const service = createWorkerRoutesService({ path, probe })

  // No probe data at all and nothing verified in this process: never fabricate arguments.
  probe.config.agentsProbe = { source: 'none', stale: false }
  probe.config.modelsProbe = { source: 'none', stale: false }
  probe.config.agents = []
  probe.config.defaultAgent = undefined
  const empty = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(empty.ok, false)
  assert.deepEqual(empty.cliArgs, [])
  assert.ok(empty.warnings.some((warning) => warning.code === 'no_trusted_agent'))

  // Restore a working probe, verify the route once, then lose the probe again.
  probe.config.agentsProbe = undefined
  probe.config.modelsProbe = undefined
  probe.config.agents = undefined
  probe.config.defaultAgent = 'alpha'
  const verified = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(verified.ok, true)
  assert.deepEqual(verified.cliArgs, ['--agent=alpha', '--model=provider/model', '--effort=high'])

  probe.config.agentsProbe = { source: 'none', stale: true }
  probe.config.modelsProbe = { source: 'none', stale: true }
  probe.config.agents = []
  probe.config.defaultAgent = undefined
  const replayed = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(replayed.ok, true, 'the last verified result is replayed, marked unverified')
  assert.deepEqual(replayed.cliArgs, ['--agent=alpha', '--model=provider/model', '--effort=high'])
  assert.ok(replayed.warnings.some((warning) => warning.code === 'probe_stale'))
})

test('list reports every rule with validity, verification, revision and probe caveat', async () => {
  const path = await tempRoutesPath()
  const text = canonical(
    routesDocument({
      default: { agent: 'alpha' },
      ghost: { agent: 'ghost' },
      review: { agent: 'alpha', model: 'provider/model' },
      broken: { agent: 'alpha', model: 'missing/model' },
    }),
  )
  await writeFile(path, text, 'utf8')
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({
      agents: [{ id: 'alpha', installed: true }],
      defaultAgent: 'alpha',
      models: { alpha: [{ id: 'provider/model', efforts: [{ value: 'high' }], effortsKnown: true }] },
    }),
  })
  const listed = await service.listWorkerRoutes()
  assert.equal(listed.ok, true)
  assert.equal(listed.revision, revisionOf(text))
  const byProfile = new Map(listed.routes.map((route) => [route.profile, route]))
  assert.deepEqual([...byProfile.keys()].sort(), ['broken', 'default', 'ghost', 'review'])
  assert.equal(byProfile.get('default')?.valid, true)
  assert.equal(byProfile.get('ghost')?.valid, false, 'a confirmed-uninstalled agent is invalid')
  assert.equal(byProfile.get('review')?.valid, true)
  assert.equal(byProfile.get('broken')?.valid, true, 'an unlisted model is a saveable custom model')
  assert.equal(byProfile.get('broken')?.verified, false)
  assert.ok(byProfile.get('broken')?.warnings?.includes('model_unverified'))
  assert.deepEqual(byProfile.get('review')?.model, 'provider/model')
})

test('preview returns the diff, per-rule checks and the content digest without touching the file', async () => {
  const path = await tempRoutesPath()
  const current = canonical(
    routesDocument({
      default: { agent: 'alpha', model: 'old/model' },
      gone: { agent: 'alpha' },
    }),
  )
  await writeFile(path, current, 'utf8')
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({
      defaultAgent: 'alpha',
      models: { alpha: [{ id: 'provider/model', efforts: [{ value: 'high' }], effortsKnown: true }] },
    }),
  })
  const next = routesDocument({
    default: { agent: 'alpha', model: 'provider/model' },
    review: { agent: 'alpha', model: 'provider/model', effort: 'high' },
  })
  const preview = await service.previewWorkerRoutes({ document: next, expectedRevision: revisionOf(current) })
  assert.equal(preview.ok, true)
  assert.equal(preview.revision, revisionOf(current))
  assert.equal(preview.readOnly, false)
  assert.match(preview.digest ?? '', /^[0-9a-f]{64}$/)
  assert.deepEqual(preview.diff, { added: ['review'], modified: ['default'], removed: ['gone'] })
  assert.equal(preview.checks.length, 2)
  assert.ok(preview.checks.every((check) => check.valid === true && check.verified === true))
  assert.deepEqual(preview.warnings, [], 'a fully verified preview carries no degradation warning')
  assert.equal(await readFile(path, 'utf8'), current, 'preview is a dry-run')
})

test('preview flags a stale baseline and never claims ok against a replaced origin', async () => {
  const path = await tempRoutesPath()
  const current = canonical(routesDocument({ default: { agent: 'alpha' } }))
  await writeFile(path, current, 'utf8')
  const service = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'alpha' }) })
  const preview = await service.previewWorkerRoutes({
    document: routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha' } }),
    expectedRevision: WORKER_ROUTES_REVISION_ABSENT,
  })
  assert.equal(preview.ok, false)
  assert.equal(preview.conflict, 'revision_mismatch')
  assert.equal(preview.readOnly, false)
  assert.match(preview.digest ?? '', /^[0-9a-f]{64}$/, 'the digest is still available for the diff being shown')
})

test('preview blocks duplicate keys, missing default, orphan effort, option disguise and credentials', async () => {
  const path = await tempRoutesPath()
  await writeFile(path, WORKER_ROUTES_V1_EXAMPLE_JSON, 'utf8')
  const service = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'example' }) })

  const cases: { document: unknown; code: string }[] = [
    { document: { schemaVersion: 1, profiles: { review: { agent: 'example' } } }, code: 'missing_default' },
    {
      document: { schemaVersion: 1, profiles: { default: { agent: 'example', effort: 'high' } } },
      code: 'effort_without_model',
    },
    { document: { schemaVersion: 1, profiles: { default: { agent: '--flag' } } }, code: 'option_disguise' },
    { document: { schemaVersion: 1, profiles: { default: { agent: 'a\u0007b' } } }, code: 'control_char' },
    { document: { schemaVersion: 1, profiles: { default: { agent: '/tmp/agent' } } }, code: 'path' },
    {
      document: { schemaVersion: 1, profiles: { default: { agent: 'sk-synthetic-fixture-0000' } } },
      code: 'credential',
    },
    {
      document: { schemaVersion: 1, profiles: { default: { agent: 'example', extra: 'x' } } },
      code: 'unknown_field',
    },
  ]
  for (const entry of cases) {
    const preview = await service.previewWorkerRoutes({ document: entry.document })
    assert.equal(preview.ok, false, `expected ${entry.code} to be blocked`)
    assert.ok(
      preview.issues.some((issue) => issue.code === entry.code),
      `expected issue code ${entry.code}, got ${preview.issues.map((issue) => issue.code).join(',')}`,
    )
  }

  const duplicateKeys = await service.previewWorkerRoutes({
    document: '{"schemaVersion":1,"profiles":{"default":{"agent":"example","agent":"other"}}}',
  })
  assert.equal(duplicateKeys.ok, false)
  assert.ok(duplicateKeys.issues.some((issue) => issue.code === 'duplicate_key'))
  assert.equal(await readFile(path, 'utf8'), WORKER_ROUTES_V1_EXAMPLE_JSON, 'every rejected preview leaves the file alone')
})

test('save requires an explicit revision, the previewed digest and a matching baseline', async () => {
  const path = await tempRoutesPath()
  const existing = WORKER_ROUTES_V1_EXAMPLE_JSON
  await writeFile(path, existing, 'utf8')
  const probe = fakeProbe({
    defaultAgent: 'example',
    models: { example: [{ id: 'provider/model', efforts: [{ value: 'high' }], effortsKnown: true }] },
  })
  const service = createWorkerRoutesService({ path, probe })
  const next = routesDocument({ default: { agent: 'example' }, review: { agent: 'example', model: 'provider/model' } })

  // No revision at all: never guess a baseline (not even absent).
  const revisionless = await service.saveWorkerRoutes({ document: next })
  assert.equal(revisionless.ok, false)
  assert.equal(revisionless.refusal, 'missing_revision')

  const preview = await service.previewWorkerRoutes({ document: next, expectedRevision: revisionOf(existing) })
  assert.equal(preview.ok, true)

  // Missing digest.
  const undigested = await service.saveWorkerRoutes({
    document: next,
    expectedRevision: preview.revision,
    previewRevision: preview.revision,
  })
  assert.equal(undigested.ok, false)
  assert.equal(undigested.refusal, 'missing_preview')

  // Preview/inline revision mismatch is a conflict, not a digest refusal.
  const mismatched = await service.saveWorkerRoutes({
    document: next,
    expectedRevision: preview.revision,
    previewRevision: WORKER_ROUTES_REVISION_ABSENT,
    previewDigest: preview.digest,
  })
  assert.equal(mismatched.ok, false)
  assert.equal(mismatched.conflict, 'revision_mismatch')

  // Correct preview, but a different document is submitted: the digest binding refuses it.
  const swapped = await service.saveWorkerRoutes({
    document: routesDocument({ default: { agent: 'example' }, extra: { agent: 'example' } }),
    expectedRevision: preview.revision,
    previewRevision: preview.revision,
    previewDigest: preview.digest,
  })
  assert.equal(swapped.ok, false)
  assert.equal(swapped.refusal, 'digest_mismatch')
  assert.equal(await readFile(path, 'utf8'), existing, 'no refused save ever writes')

  // The exact previewed content saves.
  const saved = await service.saveWorkerRoutes({
    document: next,
    expectedRevision: preview.revision,
    previewRevision: preview.revision,
    previewDigest: preview.digest,
  })
  assert.equal(saved.ok, true)
  assert.equal(saved.revision, revisionOf(canonical(next)))
  assert.equal(await readFile(path, 'utf8'), canonical(next))
  assert.equal(
    (await service.resolveWorkerRoute({ profile: 'review' })).model,
    'provider/model',
    'the fresh save is hot on the next read',
  )
})

test('explicit absent CAS creates the first file, and cannot overwrite an existing one', async () => {
  const path = await tempRoutesPath()
  const probe = fakeProbe({ defaultAgent: 'alpha' })
  const service = createWorkerRoutesService({ path, probe })
  const document = routesDocument({ default: { agent: 'alpha' } })

  const { saved } = await previewAndSave(service, document, WORKER_ROUTES_REVISION_ABSENT)
  assert.equal(saved.ok, true)
  assert.equal(await readFile(path, 'utf8'), canonical(document))

  // A second writer still holding the absent baseline must conflict, never overwrite.
  const stale = await service.saveWorkerRoutes({
    document: routesDocument({ default: { agent: 'beta' } }),
    expectedRevision: WORKER_ROUTES_REVISION_ABSENT,
  })
  assert.equal(stale.ok, false)
  assert.equal(stale.conflict, 'revision_mismatch')
  assert.equal(await readFile(path, 'utf8'), canonical(document))

  // A revision-less first create is refused too (explicit CAS includes absent).
  const otherPath = await tempRoutesPath()
  const otherService = createWorkerRoutesService({ path: otherPath, probe: fakeProbe({ defaultAgent: 'alpha' }) })
  const preview = await otherService.previewWorkerRoutes({ document })
  const noRevision = await otherService.saveWorkerRoutes({
    document,
    previewDigest: preview.digest,
  })
  assert.equal(noRevision.ok, false)
  assert.equal(noRevision.refusal, 'missing_revision')
  await assert.rejects(readFile(otherPath), 'nothing is created without an explicit revision')
})

test('save refuses a confirmed-invalid rule and keeps the draft', async () => {
  const path = await tempRoutesPath()
  const existing = canonical(routesDocument({ default: { agent: 'alpha' } }))
  await writeFile(path, existing, 'utf8')
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({ agents: [{ id: 'alpha', installed: true }], defaultAgent: 'alpha' }),
  })
  const next = routesDocument({ default: { agent: 'alpha' }, review: { agent: 'ghost' } })
  const preview = await service.previewWorkerRoutes({ document: next, expectedRevision: revisionOf(existing) })
  assert.equal(preview.checks.find((check) => check.profile === 'review')?.valid, false)
  assert.ok(
    (preview.warnings ?? []).some((warning) => warning.code === 'agent_uninstalled'),
    'preview surfaces the degradation warnings instead of dropping them',
  )

  const saved = await service.saveWorkerRoutes({
    document: next,
    expectedRevision: preview.revision,
    previewRevision: preview.revision,
    previewDigest: preview.digest,
  })
  assert.equal(saved.ok, false)
  assert.equal(saved.refusal, 'invalid_route')
  assert.ok((saved.warnings ?? []).some((warning) => warning.code === 'agent_uninstalled'))
  assert.equal(await readFile(path, 'utf8'), existing, 'an invalid rule is never written')
})

test('save refuses to write while the probe cannot verify the content', async () => {
  const path = await tempRoutesPath()
  const existing = canonical(routesDocument({ default: { agent: 'alpha' } }))
  await writeFile(path, existing, 'utf8')
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({ agents: [], agentsProbe: { source: 'none', stale: false } }),
  })
  const next = routesDocument({ default: { agent: 'alpha' } })
  const preview = await service.previewWorkerRoutes({ document: next, expectedRevision: revisionOf(existing) })
  assert.equal(preview.checks.every((check) => check.verified === false), true)

  const saved = await service.saveWorkerRoutes({
    document: next,
    expectedRevision: preview.revision,
    previewRevision: preview.revision,
    previewDigest: preview.digest,
  })
  assert.equal(saved.ok, false)
  assert.equal(saved.refusal, 'unverified_route')
  assert.equal(await readFile(path, 'utf8'), existing, 'unverified content is never written')
})

test('an old draft with a stale revision is rejected and keeps the newer configuration', async () => {
  const path = await tempRoutesPath()
  await writeFile(path, WORKER_ROUTES_V1_EXAMPLE_JSON, 'utf8')
  const probe = fakeProbe({
    defaultAgent: 'example',
    models: { example: [{ id: 'provider/model', efforts: [{ value: 'high' }], effortsKnown: true }] },
  })
  const service = createWorkerRoutesService({ path, probe })
  const read = await service.getWorkerRoutes()

  const next = routesDocument({ default: { agent: 'example' }, review: { agent: 'example', model: 'provider/model' } })
  const preview = await service.previewWorkerRoutes({ document: next, expectedRevision: read.revision })
  const saved = await service.saveWorkerRoutes({
    document: next,
    expectedRevision: preview.revision,
    previewRevision: preview.revision,
    previewDigest: preview.digest,
  })
  assert.equal(saved.ok, true)

  const stale = await service.saveWorkerRoutes({
    document: WORKER_ROUTES_V1_EXAMPLE_JSON,
    expectedRevision: read.revision,
    previewDigest: preview.digest,
  })
  assert.equal(stale.ok, false)
  assert.equal(stale.conflict, 'revision_mismatch')
  assert.equal(await readFile(path, 'utf8'), canonical(next))
})

test('health aggregates the last verification, so a known-broken rule is no longer reported ok', async () => {
  const path = await tempRoutesPath()
  await writeFile(path, canonical(routesDocument({ default: { agent: 'alpha' }, review: { agent: 'ghost' } })), 'utf8')
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({ agents: [{ id: 'alpha', installed: true }], defaultAgent: 'alpha' }),
  })
  await service.listWorkerRoutes()
  const health = await service.health()
  assert.equal(health.ruleCount, 2)
  assert.equal(health.warningCount, 1, 'a known-invalid rule counts as one degraded warning')
  assert.equal(health.status, 'warning')
  assert.deepEqual(Object.keys(health).sort(), ['ruleCount', 'status', 'warningCount'])
  const serialized = JSON.stringify(health)
  for (const needle of [path, 'provider/model', 'ghost', 'review', 'profiles']) {
    assert.equal(serialized.includes(needle), false, `health must not leak ${needle}`)
  }
})

test('health never waits for a probe, and the total verification wait is bounded', async () => {
  const path = await tempRoutesPath()
  await writeFile(path, canonical(routesDocument({ default: { agent: 'alpha' } })), 'utf8')
  const hangingAgents = createWorkerRoutesService({
    path,
    probe: fakeProbe({ defaultAgent: 'alpha', hangAgents: true }),
    verifyWaitMs: 40,
  })
  const started = Date.now()
  const health = await hangingAgents.health()
  const healthElapsed = Date.now() - started
  assert.deepEqual(Object.keys(health).sort(), ['ruleCount', 'status', 'warningCount'])
  assert.ok(healthElapsed < 500, `health answered in ${healthElapsed}ms without waiting for the probe`)

  // A hanging model probe must not multiply the wait per agent: one shared deadline caps the whole check.
  const manyRules = routesDocument({
    default: { agent: 'alpha' },
    one: { agent: 'alpha', model: 'provider/one' },
    two: { agent: 'alpha', model: 'provider/two' },
    three: { agent: 'beta', model: 'provider/three' },
  })
  await writeFile(path, canonical(manyRules), 'utf8')
  const hangingModels = createWorkerRoutesService({
    path,
    probe: fakeProbe({
      agents: [{ id: 'alpha', installed: true }, { id: 'beta', installed: true }],
      defaultAgent: 'alpha',
      hangModels: true,
    }),
    verifyWaitMs: 40,
  })
  const checkStarted = Date.now()
  const listed = await hangingModels.listWorkerRoutes()
  const checkElapsed = Date.now() - checkStarted
  assert.equal(listed.ok, true)
  assert.ok(checkElapsed < 1000, `the whole check finished in ${checkElapsed}ms`)
  const byProfile = new Map(listed.routes.map((route) => [route.profile, route]))
  assert.equal(byProfile.get('default')?.verified, true, 'the model-less rule is verified from the fresh agent probe')
  for (const name of ['one', 'two', 'three']) {
    assert.equal(byProfile.get(name)?.verified, false, `timed-out model probe leaves ${name} unverified`)
  }
  assert.ok(listed.warnings.some((warning) => warning.code === 'probe_stale'))
})

test('profile names are rejected for edge whitespace, oversize, option disguise, paths and credentials', async () => {
  assert.equal(validateWorkerRouteProfileName('review'), null)
  assert.equal(validateWorkerRouteProfileName('review-2_x'), null)
  assert.equal(validateWorkerRouteProfileName(''), 'empty')
  assert.equal(validateWorkerRouteProfileName(' review'), 'edge_whitespace')
  assert.equal(validateWorkerRouteProfileName('review '), 'edge_whitespace')
  assert.equal(validateWorkerRouteProfileName('a'.repeat(WORKER_ROUTE_PROFILE_NAME_MAX_LENGTH + 1)), 'too_long')
  assert.equal(validateWorkerRouteProfileName('a\u0007b'), 'control_char')
  assert.equal(validateWorkerRouteProfileName('--flag'), 'option_disguise')
  assert.equal(validateWorkerRouteProfileName('a b'), 'option_disguise')
  assert.equal(validateWorkerRouteProfileName('a/b'), 'path')
  assert.equal(validateWorkerRouteProfileName('/abs'), 'path')
  assert.equal(validateWorkerRouteProfileName('sk-synthetic-fixture-0000'), 'credential')

  const path = await tempRoutesPath()
  await writeFile(path, WORKER_ROUTES_V1_EXAMPLE_JSON, 'utf8')
  const service = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'example' }) })
  for (const profile of [' review', 'review ', '--flag', 'a/b', 'x'.repeat(WORKER_ROUTE_PROFILE_NAME_MAX_LENGTH + 1)]) {
    const resolved = await service.resolveWorkerRoute({ profile })
    assert.equal(resolved.ok, false, `profile ${JSON.stringify(profile)} must not resolve`)
    assert.deepEqual(resolved.cliArgs, [])
    assert.ok(resolved.warnings.some((warning) => warning.code === 'invalid_profile'))
  }
  assert.equal((await service.resolveWorkerRoute({ profile: 'review' })).ok, true, 'a valid name still resolves')
})
test('a workspace-sensitive agent is never judged dead globally by an unscoped probe', async () => {
  const path = await tempRoutesPath()
  const text = canonical(
    routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha', model: 'provider/model' } }),
  )
  await writeFile(path, text, 'utf8')
  const probe = fakeProbe({
    defaultAgent: 'alpha',
    models: { alpha: [] },
    modelsProbe: { modelsDifferByWorkspace: true },
  })
  const service = createWorkerRoutesService({ path, probe })

  const listed = await service.listWorkerRoutes()
  const review = listed.routes.find((route) => route.profile === 'review')
  assert.equal(review?.valid, true, 'an unscoped miss is not proof the model is gone')
  assert.equal(review?.verified, false)
  assert.ok(listed.warnings.some((warning) => warning.code === 'probe_stale'))

  const resolved = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(resolved.ok, true)
  assert.equal(resolved.resolvedFrom, 'review')
  assert.equal(resolved.model, 'provider/model')
  assert.ok(resolved.warnings.some((warning) => warning.code === 'probe_stale'))

  const next = routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha', model: 'provider/model' } })
  const preview = await service.previewWorkerRoutes({ document: next, expectedRevision: revisionOf(text) })
  const saved = await service.saveWorkerRoutes({
    document: next,
    expectedRevision: preview.revision,
    previewRevision: preview.revision,
    previewDigest: preview.digest,
  })
  assert.equal(saved.ok, false)
  assert.equal(saved.refusal, 'unverified_route', 'unverified workspace-scoped rules keep the draft')

  // With an explicit workspace selector the same absence is a scoped miss: still a custom model.
  const scoped = await service.listWorkerRoutes({ worktree: 'synthetic-wt' })
  const scopedReview = scoped.routes.find((route) => route.profile === 'review')
  assert.equal(scopedReview?.valid, true)
  assert.equal(scopedReview?.verified, false)
  assert.ok(scopedReview?.warnings?.includes('model_unverified'))
})

test('an old draft cannot overwrite an externally replaced version, even by swapping the version fields', async () => {
  const path = await tempRoutesPath()
  const original = canonical(routesDocument({ default: { agent: 'alpha' } }))
  await writeFile(path, original, 'utf8')
  const probe = fakeProbe({ defaultAgent: 'alpha' })
  const service = createWorkerRoutesService({ path, probe })

  const draft = routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha' } })
  const preview = await service.previewWorkerRoutes({ document: draft, expectedRevision: revisionOf(original) })
  assert.equal(preview.ok, true)
  const oldDigest = preview.digest

  // Someone else replaces the file with a different version meanwhile.
  const replaced = canonical(routesDocument({ default: { agent: 'beta' }, extra: { agent: 'beta' } }))
  await writeFile(path, replaced, 'utf8')
  const newRevision = revisionOf(replaced)
  assert.notEqual(newRevision, revisionOf(original))

  // Omitting previewRevision is refused outright.
  const omitted = await service.saveWorkerRoutes({
    document: draft,
    expectedRevision: newRevision,
    previewDigest: oldDigest,
  })
  assert.equal(omitted.ok, false)
  assert.equal(omitted.refusal, 'missing_preview')

  // Keeping the old digest but moving both version fields to the new revision cannot pass the binding.
  const swapped = await service.saveWorkerRoutes({
    document: draft,
    expectedRevision: newRevision,
    previewRevision: newRevision,
    previewDigest: oldDigest,
  })
  assert.equal(swapped.ok, false)
  assert.equal(swapped.refusal, 'digest_mismatch')

  // Keeping the old baseline is a plain revision conflict.
  const staleBaseline = await service.saveWorkerRoutes({
    document: draft,
    expectedRevision: revisionOf(original),
    previewRevision: revisionOf(original),
    previewDigest: oldDigest,
  })
  assert.equal(staleBaseline.ok, false)
  assert.equal(staleBaseline.conflict, 'revision_mismatch')

  assert.equal(await readFile(path, 'utf8'), replaced, 'the externally replaced version survives every old draft')
})

test('the binding digest covers special own keys such as __proto__ entry by entry', async () => {
  const path = await tempRoutesPath()
  // JSON.parse is the only way to create a real own "__proto__" key (an object literal would set the prototype).
  const withProto = JSON.parse(
    '{"schemaVersion":1,"profiles":{"default":{"agent":"alpha"},"__proto__":{"agent":"alpha"}}}',
  )
  await writeFile(path, JSON.stringify(withProto), 'utf8')
  const service = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'alpha' }) })

  const preview = await service.previewWorkerRoutes({ document: withProto })
  assert.equal(preview.ok, true)
  assert.deepEqual(
    preview.checks.map((check) => check.profile).sort(),
    ['__proto__', 'default'],
    'the special own key is a real rule, not a lost key',
  )
  assert.match(preview.digest ?? '', /^[0-9a-f]{64}$/)

  // A document whose special key differs must produce a different digest.
  const protoWithModel = JSON.parse(
    '{"schemaVersion":1,"profiles":{"default":{"agent":"alpha"},"__proto__":{"agent":"alpha","model":"provider/model"}}}',
  )
  const other = await service.previewWorkerRoutes({ document: protoWithModel })
  assert.notEqual(other.digest, preview.digest)

  const mismatched = await service.saveWorkerRoutes({
    document: protoWithModel,
    expectedRevision: preview.revision,
    previewRevision: preview.revision,
    previewDigest: preview.digest,
  })
  assert.equal(mismatched.refusal, 'digest_mismatch')

  const saved = await service.saveWorkerRoutes({
    document: withProto,
    expectedRevision: preview.revision,
    previewRevision: preview.revision,
    previewDigest: preview.digest,
  })
  assert.equal(saved.ok, true)
  assert.match(await readFile(path, 'utf8'), /"__proto__"/, 'the special key really lands in the file')
})

test('a verified route is never replayed across content versions or after contrary evidence', async () => {
  const path = await tempRoutesPath()
  const first = canonical(routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha', model: 'provider/model' } }))
  await writeFile(path, first, 'utf8')
  const probe = fakeProbe({
    defaultAgent: 'alpha',
    models: { alpha: [{ id: 'provider/model', efforts: [{ value: 'high' }], effortsKnown: true }] },
  })
  const service = createWorkerRoutesService({ path, probe })
  const ok = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.cliArgs, ['--agent=alpha', '--model=provider/model'])

  // External replace with another version; now the probe has no data at all.
  await writeFile(path, canonical(routesDocument({ default: { agent: 'beta' } })), 'utf8')
  probe.config.agentsProbe = { source: 'none', stale: false }
  probe.config.modelsProbe = { source: 'none', stale: false }
  probe.config.agents = []
  probe.config.defaultAgent = undefined
  const acrossVersion = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(acrossVersion.ok, false, 'a cached result from another revision is never replayed')
  assert.deepEqual(acrossVersion.cliArgs, [])

  // Same revision again: verify, then a fresh probe confirms the agent is gone -> cache is revoked.
  await writeFile(path, first, 'utf8')
  probe.config.agentsProbe = undefined
  probe.config.modelsProbe = undefined
  probe.config.agents = undefined
  probe.config.defaultAgent = 'alpha'
  assert.equal((await service.resolveWorkerRoute({ profile: 'review' })).ok, true)
  probe.config.agents = []
  probe.config.defaultAgent = undefined
  const confirmed = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(confirmed.ok, false)
  assert.ok(confirmed.warnings.some((warning) => warning.code === 'agent_uninstalled'))

  // Even if the probe later has no data, the revoked cache must not come back.
  probe.config.agentsProbe = { source: 'none', stale: true }
  probe.config.modelsProbe = { source: 'none', stale: true }
  const afterEvidence = await service.resolveWorkerRoute({ profile: 'review' })
  assert.equal(afterEvidence.ok, false)
  assert.deepEqual(afterEvidence.cliArgs, [])
})

test('a failed model probe is unknown, never a confirmed missing model', async () => {
  const path = await tempRoutesPath()
  const text = canonical(
    routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha', model: 'provider/model' } }),
  )
  await writeFile(path, text, 'utf8')
  const probe = fakeProbe({
    defaultAgent: 'alpha',
    models: { alpha: [] },
    modelsProbe: { source: 'none', stale: false },
  })
  const service = createWorkerRoutesService({ path, probe })
  const unknown = await service.listWorkerRoutes()
  const review = unknown.routes.find((route) => route.profile === 'review')
  assert.equal(review?.valid, true, 'an unknown model list cannot invalidate a rule')
  assert.equal(review?.verified, false)
  assert.ok(unknown.warnings.some((warning) => warning.code === 'probe_stale'))
  assert.equal(unknown.warnings.some((warning) => warning.code === 'model_unavailable'), false)

  const preview = await service.previewWorkerRoutes({ document: routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha', model: 'provider/model' } }) })
  const saved = await service.saveWorkerRoutes({
    document: routesDocument({ default: { agent: 'alpha' }, review: { agent: 'alpha', model: 'provider/model' } }),
    expectedRevision: preview.revision,
    previewRevision: preview.revision,
    previewDigest: preview.digest,
  })
  assert.equal(saved.refusal, 'unverified_route', 'unknown is blocked as unverified, not reported as invalid')

  // A fresh live probe with a real, different model id keeps the declared model as custom/unverified.
  probe.config.modelsProbe = { source: 'live', stale: false }
  probe.config.models = { alpha: [{ id: 'other/model', efforts: [{ value: 'high' }], effortsKnown: true }] }
  const confirmed = await service.listWorkerRoutes()
  const confirmedReview = confirmed.routes.find((route) => route.profile === 'review')
  assert.equal(confirmedReview?.valid, true)
  assert.equal(confirmedReview?.verified, false)
  assert.ok(confirmed.warnings.some((warning) => warning.code === 'model_unverified'))
  assert.equal(confirmed.warnings.some((warning) => warning.code === 'model_unavailable'), false)
})

test('a rejected draft never pollutes the phone health summary', async () => {
  const path = await tempRoutesPath()
  const valid = canonical(routesDocument({ default: { agent: 'alpha' } }))
  await writeFile(path, valid, 'utf8')
  const service = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'alpha' }) })

  const draft = routesDocument({ default: { agent: 'alpha' }, review: { agent: 'ghost' } })
  const preview = await service.previewWorkerRoutes({ document: draft, expectedRevision: revisionOf(valid) })
  assert.equal(preview.checks.find((check) => check.profile === 'review')?.valid, false)
  const saved = await service.saveWorkerRoutes({
    document: draft,
    expectedRevision: preview.revision,
    previewRevision: preview.revision,
    previewDigest: preview.digest,
  })
  assert.equal(saved.refusal, 'invalid_route')

  assert.deepEqual(await service.health(), { ruleCount: 1, status: 'ok', warningCount: 0 })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(
    await service.health(),
    { ruleCount: 1, status: 'ok', warningCount: 0 },
    'the background verification of the real origin is also clean',
  )
})

test('health counts real warnings and expires its summary, with a manual invalidate hook', async () => {
  const path = await tempRoutesPath()
  const text = canonical(
    routesDocument({ default: { agent: 'alpha' }, broken: { agent: 'ghost' } }),
  )
  await writeFile(path, text, 'utf8')
  const clock = { at: 1_000 }
  const probe = fakeProbe({ agents: [{ id: 'alpha', installed: true }], defaultAgent: 'alpha' })
  const service = createWorkerRoutesService({ path, probe, now: () => clock.at })

  await service.listWorkerRoutes()
  assert.deepEqual(await service.health(), { ruleCount: 2, status: 'warning', warningCount: 1 })

  // Manual refresh hook: drop the cached conclusion, the next read is file-level only until rechecked.
  service.invalidateHealth()
  assert.deepEqual(await service.health(), { ruleCount: 2, status: 'ok', warningCount: 0 })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(await service.health(), { ruleCount: 2, status: 'warning', warningCount: 1 }, 'the summary is rebuilt')

  // An expired summary must trigger a background recheck instead of staying fresh forever.
  const agentCallsBefore = probe.calls.filter((call) => call.method === 'agents').length
  clock.at += WORKER_ROUTES_SUMMARY_TTL_MS + 1
  await service.health()
  await new Promise((resolve) => setTimeout(resolve, 20))
  const agentCallsAfter = probe.calls.filter((call) => call.method === 'agents').length
  assert.ok(agentCallsAfter > agentCallsBefore, 'an expired summary triggers a background recheck')
})

test('health aggregates every real warning code, not a flat one per broken document', async () => {
  const path = await tempRoutesPath()
  await writeFile(
    path,
    canonical(
      routesDocument({
        default: { agent: 'alpha' },
        ghost: { agent: 'ghost' },
        broken: { agent: 'alpha', model: 'missing/model' },
      }),
    ),
    'utf8',
  )
  const service = createWorkerRoutesService({
    path,
    probe: fakeProbe({
      agents: [{ id: 'alpha', installed: true }],
      defaultAgent: 'alpha',
      models: { alpha: [{ id: 'provider/model', efforts: [{ value: 'high' }], effortsKnown: true }] },
    }),
  })
  await service.listWorkerRoutes()
  const health = await service.health()
  assert.equal(health.ruleCount, 3)
  assert.equal(health.warningCount, 2, 'agent_uninstalled and model_unavailable are two real warnings')
})

test('dataDir is passed through to the file layer so an out-of-root path is refused', async () => {
  const path = await tempRoutesPath()
  const otherRoot = await mkdtemp(join(tmpdir(), 'tf-worker-routes-root-'))
  await writeFile(path, canonical(routesDocument({ default: { agent: 'alpha' } })), 'utf8')
  const service = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'alpha' }), dataDir: otherRoot })

  const read = await service.getWorkerRoutes()
  assert.ok(read.warnings.some((warning) => warning.code === 'corrupt_fallback'), 'the out-of-root read is not trusted')

  const resolved = await service.resolveWorkerRoute({ profile: 'default' })
  assert.equal(resolved.ok, true)
  assert.ok(resolved.warnings.some((warning) => warning.code === 'corrupt_fallback'))
  assert.equal('revision' in resolved, false, 'read failure with no lastValid must not report unconfirmed absent')

  const preview = await service.previewWorkerRoutes({ document: routesDocument({ default: { agent: 'alpha' } }) })
  assert.equal(preview.readOnly, true)

  const saved = await service.saveWorkerRoutes({
    document: routesDocument({ default: { agent: 'alpha' } }),
    expectedRevision: read.revision,
    previewRevision: read.revision,
    previewDigest: preview.digest ?? 'x'.repeat(64),
  })
  assert.equal(saved.ok, false)
  assert.equal(saved.conflict, 'corrupt_current')
})


test('OpenCode #variant combined with effort is hard-blocked with a clear Chinese issue', async () => {
  const path = await tempRoutesPath()
  const current = canonical(routesDocument({ default: { agent: 'alpha' } }))
  await writeFile(path, current, 'utf8')
  const service = createWorkerRoutesService({ path, probe: fakeProbe({ defaultAgent: 'alpha' }) })
  const invalid = routesDocument({
    default: { agent: 'opencode', model: 'provider/model#fast', effort: 'high' },
  })
  const preview = await service.previewWorkerRoutes({ document: invalid, expectedRevision: revisionOf(current) })
  assert.equal(preview.ok, false)
  const issue = preview.issues.find((entry) => entry.code === 'variant_effort_conflict')
  assert.ok(issue)
  assert.match(issue.message, /#variant/)
  assert.match(issue.message, /effort/)

  // The file validator rejects the same combo before it can ever be dispatched.
  const validation = validateWorkerRoutes(invalid)
  assert.equal(validation.ok, false)
  assert.ok(validation.issues.some((issue) => issue.code === 'variant_effort_conflict'))
})

test('tool-level model constraints surface structured warnings instead of generic probe_stale', async () => {
  const path = await tempRoutesPath()
  const doc = routesDocument({
    default: { agent: 'opencode2', model: 'provider/model' },
    dsh: { agent: 'dsh', model: 'provider/model' },
    oc: { agent: 'opencode', model: 'provider/model' },
    zcode: { agent: 'zcode', model: 'provider/model' },
    minimax: { agent: 'minimax-code', model: 'provider/model' },
  })
  await writeFile(path, canonical(doc), 'utf8')
  const probe = fakeProbe({
    agents: [
      { id: 'opencode2', installed: true },
      { id: 'dsh', installed: true },
      { id: 'opencode', installed: true },
      { id: 'zcode', installed: true },
      { id: 'minimax-code', installed: true },
    ],
    defaultAgent: 'opencode2',
    models: {
      opencode2: [{ id: 'provider/model', efforts: [], effortsKnown: true }],
      dsh: [{ id: 'provider/model', efforts: [], effortsKnown: true }],
      opencode: [{ id: 'provider/model', efforts: [], effortsKnown: true }],
    },
  })
  const service = createWorkerRoutesService({ path, probe })
  const listed = await service.listWorkerRoutes()
  const byProfile = new Map(listed.routes.map((route) => [route.profile, route]))
  assert.ok(byProfile.get('default')?.warnings?.includes('agent_chat_only'))
  assert.ok(byProfile.get('dsh')?.warnings?.includes('agent_chat_only'))
  assert.ok(byProfile.get('oc')?.warnings?.includes('agent_requires_worktree'))
  assert.equal(byProfile.get('zcode')?.valid, false)
  assert.ok(byProfile.get('zcode')?.warnings?.includes('agent_does_not_accept_model'))
  assert.equal(byProfile.get('minimax')?.valid, false)
  assert.ok(byProfile.get('minimax')?.warnings?.includes('agent_does_not_accept_model'))
  assert.ok(listed.warnings.some((warning) => warning.code === 'agent_chat_only'))
  assert.ok(listed.warnings.some((warning) => warning.code === 'agent_requires_worktree'))
  assert.ok(listed.warnings.some((warning) => warning.code === 'agent_does_not_accept_model'))

  const scoped = await service.listWorkerRoutes({ worktree: 'synthetic-wt' })
  assert.equal(
    scoped.routes.find((route) => route.profile === 'oc')?.warnings?.includes('agent_requires_worktree') ?? false,
    false,
    'an explicit worktree satisfies the opencode requirement',
  )
})

test('structured agent models errors map to explicit invalid reasons, not probe_stale', async () => {
  const path = await tempRoutesPath()
  const doc = routesDocument({ default: { agent: 'alpha', model: 'provider/model' } })
  await writeFile(path, canonical(doc), 'utf8')
  const probe = fakeProbe({
    defaultAgent: 'alpha',
    models: { alpha: [] },
    modelsProbe: { source: 'none', stale: false, error: 'agent_does_not_accept_model' },
  })
  const service = createWorkerRoutesService({ path, probe })
  const listed = await service.listWorkerRoutes()
  const check = listed.routes.find((route) => route.profile === 'default')
  assert.equal(check?.valid, false)
  assert.ok(check?.warnings?.includes('agent_does_not_accept_model'))
  assert.equal(check?.warnings?.includes('probe_stale'), false)
  const resolved = await service.resolveWorkerRoute({ profile: 'default' })
  assert.equal(resolved.ok, true)
  assert.equal(resolved.resolvedFrom, WORKER_ROUTE_RESOLVED_FROM_LOCAL_AGENT)
  assert.equal(resolved.model, undefined, 'the unsupported model is never emitted')
  assert.deepEqual(resolved.cliArgs, ['--agent=alpha'])
  assert.ok(resolved.warnings.some((warning) => warning.code === 'agent_does_not_accept_model'))

  probe.config.modelsProbe = { source: 'none', stale: false, error: 'agent_unconfigured' }
  const unconfigured = await service.listWorkerRoutes()
  const unconfiguredCheck = unconfigured.routes.find((route) => route.profile === 'default')
  assert.equal(unconfiguredCheck?.valid, false)
  assert.ok(unconfiguredCheck?.warnings?.includes('agent_unconfigured'))
  assert.equal(unconfiguredCheck?.warnings?.includes('probe_stale'), false)
})

test('worktree scope is forwarded to model probes and invalid scopes are rejected', async () => {
  const path = await tempRoutesPath()
  const doc = routesDocument({ default: { agent: 'alpha', model: 'provider/model' } })
  await writeFile(path, canonical(doc), 'utf8')
  const probe = fakeProbe({
    defaultAgent: 'alpha',
    models: { alpha: [{ id: 'provider/model', efforts: [], effortsKnown: true }] },
  })
  const service = createWorkerRoutesService({ path, probe })
  await service.listWorkerRoutes({ worktree: 'current' })
  const modelCall = probe.calls.find((call) => call.method === 'models')
  assert.deepEqual(modelCall?.input, { agent: 'alpha', worktree: 'current' })

  const invalid = await service.listWorkerRoutes({ worktree: '--flag' })
  assert.equal(invalid.ok, false)
  assert.ok(invalid.warnings.some((warning) => warning.code === 'invalid_worktree'))
  const resolved = await service.resolveWorkerRoute({ profile: 'default', worktree: 'a\nb' })
  assert.equal(resolved.ok, false)
  assert.ok(resolved.warnings.some((warning) => warning.code === 'invalid_worktree'))
})

test('overlong and shell-injection custom models are rejected before model_unverified can allow save', async () => {
  const path = await tempRoutesPath()
  const probe = fakeProbe({ agents: [{ id: 'pi', installed: true }], defaultAgent: 'pi', models: { pi: [] } })
  const service = createWorkerRoutesService({ path, probe })
  for (const model of ['$(id)', '`id`', 'provider/model;rm', 'x'.repeat(300)]) {
    const document = routesDocument({ default: { agent: 'pi', model } })
    const preview = await service.previewWorkerRoutes({ document, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })
    assert.equal(preview.ok, false)
    assert.equal(preview.checks.length, 0)
    assert.ok(preview.issues.some((issue) => issue.path === 'profiles.default.model'))
    assert.equal(
      preview.checks.some((check) => check.warnings?.includes('model_unverified')),
      false,
    )
    const saved = await service.saveWorkerRoutes({
      document,
      expectedRevision: WORKER_ROUTES_REVISION_ABSENT,
      previewRevision: preview.revision,
      previewDigest: preview.digest,
    })
    assert.equal(saved.ok, false)
    assert.equal(saved.refusal, 'invalid_route')
    assert.ok(saved.issues?.some((issue) => issue.path === 'profiles.default.model'))
  }
})

test('stale agent installation cache marks every rule stale and blocks custom-model save', async () => {
  const path = await tempRoutesPath()
  const document = routesDocument({ default: { agent: 'pi', model: 'provider/custom-model' } })
  const text = canonical(document)
  await writeFile(path, text, 'utf8')
  const revision = revisionOf(text)
  const probe = fakeProbe({
    agents: [{ id: 'pi', installed: true }],
    defaultAgent: 'pi',
    agentsProbe: { source: 'cache', stale: true },
    models: { pi: [] },
    modelsProbe: { source: 'live', stale: false },
  })
  const service = createWorkerRoutesService({ path, probe })
  const listed = await service.listWorkerRoutes()
  const route = listed.routes.find((entry) => entry.profile === 'default')
  assert.equal(route?.valid, true)
  assert.equal(route?.verified, false)
  assert.ok(route?.warnings?.includes('probe_stale'), 'per-rule warning must expose stale install cache')
  assert.equal(route?.warnings?.includes('model_unverified'), false)

  const preview = await service.previewWorkerRoutes({ document, expectedRevision: revision })
  assert.equal(preview.ok, true)
  const check = preview.checks.find((entry) => entry.profile === 'default')
  assert.equal(check?.valid, true)
  assert.equal(check?.verified, false)
  assert.deepEqual(check?.warnings, ['probe_stale'])

  const saved = await service.saveWorkerRoutes({
    document,
    expectedRevision: revision,
    previewRevision: preview.revision,
    previewDigest: preview.digest,
  })
  assert.equal(saved.ok, false)
  assert.equal(saved.refusal, 'unverified_route')
  assert.ok(saved.warnings?.some((warning) => warning.code === 'probe_stale'))
  assert.equal(await readFile(path, 'utf8'), text, 'the file must not be overwritten')
})
