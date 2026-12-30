// T0 (#51) contract tests: freeze the shared Worker-route types, the v1 sample and its byte digest,
// the lock record / stale-reclaim rule, the concurrency vectors, the two read-only MCP tool names,
// the five desktop RPCs and the phone's three-field health whitelist. These are pure-contract checks
// only; A/B/C/D implement against them and must reproduce the same frozen vectors.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import {
  WORKER_ROUTE_HEALTH_STATUSES,
  WORKER_ROUTE_RESOLVED_FROM_LOCAL_AGENT,
  WORKER_ROUTES_CONCURRENCY_VECTORS,
  WORKER_ROUTES_DESKTOP_RPCS,
  WORKER_ROUTES_FILE_NAME,
  WORKER_ROUTES_LOCK_FILE_NAME,
  WORKER_ROUTES_MCP_TOOL_NAMES,
  WORKER_ROUTES_REVISION_ABSENT,
  WORKER_ROUTES_SCHEMA_VERSION,
  WORKER_ROUTES_SYNC_RELATIVE_PATH,
  WORKER_ROUTES_V1_EXAMPLE,
  WORKER_ROUTES_V1_EXAMPLE_JSON,
  WORKER_ROUTES_V1_EXAMPLE_REVISION,
  buildWorkerRouteCliArgs,
  buildWorkerRouteHealth,
  canReclaimWorkerRoutesLock,
  isAbsentWorkerRoutesRevision,
  isWorkerRoutesLockRecord,
  type WorkerRouteResolveResult,
  type WorkerRoutesProbeState,
} from '../src/protocol.ts'

test('v1 synthetic example is a single-default document with neutral values and effort only with model', () => {
  assert.equal(WORKER_ROUTES_V1_EXAMPLE.schemaVersion, WORKER_ROUTES_SCHEMA_VERSION)
  const profiles = WORKER_ROUTES_V1_EXAMPLE.profiles
  assert.deepEqual(Object.keys(profiles), ['default', 'review'], 'exactly one default plus one named rule')
  assert.equal(profiles.default.agent, 'example')
  for (const [name, rule] of Object.entries(profiles)) {
    assert.equal(typeof rule.agent, 'string', `${name}.agent is a string`)
    assert.ok(rule.agent.length > 0, `${name}.agent is non-empty`)
    if (rule.effort !== undefined) {
      assert.equal(typeof rule.model, 'string', `${name}.effort requires a model`)
    }
    if (rule.model !== undefined) assert.ok(rule.model.includes('/'), `${name}.model keeps a valid slash id`)
  }
  // Public-repo guard: the sample never carries a real private agent / model / business profile.
  assert.doesNotMatch(WORKER_ROUTES_V1_EXAMPLE_JSON, /private|internal|corp|acme/i)
})

test('the canonical v1 bytes and their SHA-256 are frozen for cross-plugin compatibility', () => {
  assert.equal(
    WORKER_ROUTES_V1_EXAMPLE_JSON,
    '{"schemaVersion":1,"profiles":{"default":{"agent":"example"},"review":{"agent":"example","model":"provider/model","effort":"high"}}}',
  )
  const digest = createHash('sha256').update(Buffer.from(WORKER_ROUTES_V1_EXAMPLE_JSON, 'utf8')).digest('hex')
  assert.match(WORKER_ROUTES_V1_EXAMPLE_REVISION, /^[0-9a-f]{64}$/)
  assert.equal(digest, WORKER_ROUTES_V1_EXAMPLE_REVISION)
})

test('a missing file uses a distinct revision sentinel that can never be confused with a digest', () => {
  assert.equal(WORKER_ROUTES_REVISION_ABSENT, 'absent')
  assert.equal(isAbsentWorkerRoutesRevision(WORKER_ROUTES_REVISION_ABSENT), true)
  assert.equal(isAbsentWorkerRoutesRevision(WORKER_ROUTES_V1_EXAMPLE_REVISION), false)
  assert.doesNotMatch(WORKER_ROUTES_REVISION_ABSENT, /^[0-9a-f]{64}$/)
})

test('the local and remote file names are the fixed, isolated ones', () => {
  assert.equal(WORKER_ROUTES_FILE_NAME, 'worker-routes.json')
  assert.equal(WORKER_ROUTES_LOCK_FILE_NAME, 'worker-routes.json.lock')
  assert.equal(WORKER_ROUTES_SYNC_RELATIVE_PATH, 'task-flow/worker-routes.json')
})

test('a lock record is well-formed and only a dead pid on the same host is reclaimable', () => {
  const record = { pid: 4242, host: 'host-a', token: 'tok', acquiredAt: 1_700_000_000_000 }
  assert.equal(isWorkerRoutesLockRecord(record), true)
  assert.equal(isWorkerRoutesLockRecord({ pid: 0, host: 'h', token: 't', acquiredAt: 1 }), false)
  assert.equal(isWorkerRoutesLockRecord({ pid: 1, host: '', token: 't', acquiredAt: 1 }), false)
  assert.equal(isWorkerRoutesLockRecord({ pid: 1, host: 'h', token: '', acquiredAt: 1 }), false)
  assert.equal(isWorkerRoutesLockRecord(null), false)

  const alive = () => true
  const dead = () => false
  assert.equal(canReclaimWorkerRoutesLock(record, { host: 'host-a', isPidAlive: alive }), false, 'a live holder is never reclaimed')
  assert.equal(canReclaimWorkerRoutesLock(record, { host: 'host-a', isPidAlive: dead }), true, 'a dead holder on this host is reclaimable')
  assert.equal(canReclaimWorkerRoutesLock(record, { host: 'host-b', isPidAlive: dead }), false, 'a cross-host lock is never reclaimed')
  assert.equal(canReclaimWorkerRoutesLock(null, { host: 'host-a', isPidAlive: dead }), false)
})

test('the frozen concurrency vectors cover every required scenario exactly once', () => {
  const required = [
    'one_writer_wins_other_conflict',
    'stale_lock_not_reclaimed_while_alive',
    'stale_lock_reclaimed_after_holder_dead',
    'same_mtime_replace_visible_next_read',
    'write_failure_cleans_temp_and_lock',
    'corrupt_preserved_fallback_warns',
    'unsupported_version_readonly',
    'old_draft_rejected',
  ]
  const outcomes = WORKER_ROUTES_CONCURRENCY_VECTORS.map((vector) => vector.outcome)
  assert.deepEqual([...outcomes].sort(), [...required].sort())
  const ids = WORKER_ROUTES_CONCURRENCY_VECTORS.map((vector) => vector.id)
  assert.equal(new Set(ids).size, ids.length, 'vector ids are unique')
  for (const vector of WORKER_ROUTES_CONCURRENCY_VECTORS) {
    assert.ok(vector.description.trim().length > 0, `${vector.id} carries a description`)
  }
})

test('cliArgs is a flat whitelist array: effort depends on model and values never split into flags', () => {
  assert.deepEqual(buildWorkerRouteCliArgs({ agent: 'example' }), ['--agent=example'])
  assert.deepEqual(buildWorkerRouteCliArgs({ agent: 'example', effort: 'high' }), ['--agent=example'], 'effort without model is omitted')
  assert.deepEqual(buildWorkerRouteCliArgs({ agent: 'example', model: 'provider/model', effort: 'high' }), [
    '--agent=example',
    '--model=provider/model',
    '--effort=high',
  ])
  assert.deepEqual(buildWorkerRouteCliArgs({ agent: 'example', model: 'a/b/c' }), ['--agent=example', '--model=a/b/c'])

  // A hostile-looking value stays inside exactly one token: no shell splitting, no new flags appear.
  const args = buildWorkerRouteCliArgs({ agent: 'example', model: 'x; rm -rf / --flag' })
  assert.equal(args.length, 2)
  assert.equal(args[1], '--model=x; rm -rf / --flag')
  assert.equal(args.filter((a) => a.startsWith('--')).length, 2)
})

test('probe state and resolve results express degrade-not-fabricate without inventing levels', () => {
  const staleProbe: WorkerRoutesProbeState = { source: 'cache', stale: true, modelsDifferByWorkspace: true, error: 'timeout' }
  assert.equal(staleProbe.source, 'cache')
  assert.equal(staleProbe.stale, true)

  const result: WorkerRouteResolveResult = {
    ok: true,
    profile: 'review',
    resolvedFrom: 'review',
    agent: 'example',
    model: 'provider/model',
    effort: 'high',
    cliArgs: buildWorkerRouteCliArgs({ agent: 'example', model: 'provider/model', effort: 'high' }),
    revision: WORKER_ROUTES_V1_EXAMPLE_REVISION,
    usageNote: 'cliArgs 仅用于新建 Worker，不可与 --terminal 复用参数同传（--agent/--model/--effort 与 --terminal 互斥）。',
    warnings: [],
  }
  assert.equal(result.profile, 'review')
  assert.deepEqual(result.cliArgs, ['--agent=example', '--model=provider/model', '--effort=high'])
  assert.ok(Array.isArray(result.warnings))
  assert.equal(WORKER_ROUTE_RESOLVED_FROM_LOCAL_AGENT, '__local_default_agent__')
})

test('two read-only MCP tools and five desktop RPCs are frozen by exact name', () => {
  assert.deepEqual([...WORKER_ROUTES_MCP_TOOL_NAMES], ['taskflow_resolve_worker_route', 'taskflow_list_worker_routes'])
  assert.deepEqual(
    [...WORKER_ROUTES_DESKTOP_RPCS],
    [
      'taskflow.getWorkerRoutes',
      'taskflow.listRouteAgents',
      'taskflow.listRouteModels',
      'taskflow.previewWorkerRoutes',
      'taskflow.saveWorkerRoutes',
    ],
  )
})

test('the phone health summary is exactly three whitelisted fields with a finite status enum', () => {
  const okHealth = buildWorkerRouteHealth({ ruleCount: 9, warningCount: 0, ok: true })
  assert.deepEqual(Object.keys(okHealth).sort(), ['ruleCount', 'status', 'warningCount'])
  assert.equal(okHealth.status, 'ok')
  assert.equal(buildWorkerRouteHealth({ ruleCount: 3, warningCount: 2, ok: true }).status, 'warning')
  assert.equal(buildWorkerRouteHealth({ ruleCount: 3, warningCount: 0, ok: false }).status, 'error')
  assert.deepEqual([...WORKER_ROUTE_HEALTH_STATUSES], ['ok', 'warning', 'error'])

  // Counts are clamped to non-negative integers so a bad probe can never ship a negative rule count.
  const clamped = buildWorkerRouteHealth({ ruleCount: -5, warningCount: -1, ok: true })
  assert.equal(clamped.ruleCount, 0)
  assert.equal(clamped.warningCount, 0)

  // Zero-leak guard: a synthetic private marker on the source document never reaches the 3-field wire.
  const secret = 'SYNTHETIC_PRIVATE_ROUTE_SENTINEL'
  const source = { schemaVersion: 1, profiles: { default: { agent: secret, model: `${secret}/model` } } }
  const health = buildWorkerRouteHealth({ ruleCount: Object.keys(source.profiles).length, warningCount: 1, ok: true })
  const wire = JSON.stringify({ workerRouteHealth: health })
  assert.equal(wire.includes(secret), false)
  assert.equal(wire.includes('model'), false)
})
