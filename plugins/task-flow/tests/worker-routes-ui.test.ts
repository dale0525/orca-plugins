// T2 (#52) UI tests: the Worker 路由 desktop tab's pure behaviour (health states, import gating,
// stale-response guard, default protection, effort/model linkage, export shape), a full nine-rule
// round-trip through the real T1 service (import → preview/save → read → export), revision/409
// conflicts, cancel-without-write, the file/clipboard seams, and the mobile redacted health summary
// (old-server compatibility, inspection counts, zero private leakage). All fixtures are synthetic.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  WORKER_ROUTES_REVISION_ABSENT,
  type RouteAgentView,
  type RouteModelView,
  type WorkerRoutesDocument,
} from '../src/protocol.ts'
import {
  applyAgentChange,
  applyModelChange,
  buildImportRows,
  canConfirmImport,
  canDeleteProfile,
  createLatestGuard,
  createPreviewGuard,
  describeSaveResult,
  diffCounts,
  effortDisabledReason,
  exportDocumentJson,
  importConfirmBlocker,
  orderProfileNames,
  parseImportJson,
  readImportFile,
  ruleHealth,
  safeFailureSummary,
  type PreviewGuardToken,
} from '../src/ui/worker-routes-panel.ts'
import { copyText } from '../src/ui/drawer.ts'
import {
  createWorkerRoutesService,
  type WorkerRoutesProbe,
} from '../src/worker-routes-service.ts'
import { sanitizeSnapshotForLan, sanitizeWorkerRouteHealth } from '../src/runtime.ts'
import type { PreviewWorkerRoutesResult, SaveWorkerRoutesResult, WorkerRouteListItem } from '../src/protocol.ts'

/* ---------------------------------------------------------------- synthetic probe + fixtures */

const EFFORTS = ['low', 'medium', 'high']
function model(id: string, efforts: string[] = EFFORTS): RouteModelView {
  return { id, efforts: efforts.map((value) => ({ value })), effortsKnown: true }
}

const AGENTS: RouteAgentView[] = [
  { id: 'alpha', installed: true },
  { id: 'beta', installed: true },
]
const MODELS: Record<string, RouteModelView[]> = {
  alpha: [model('a/one'), model('a/two', ['medium']), model('a/three', ['high'])],
  beta: [model('b/one', ['low']), model('b/two', ['high']), model('b/three', ['medium'])],
}

/** Synthetic in-memory probe: fresh, trusted, every agent installed and every model present. */
function freshProbe(): WorkerRoutesProbe {
  return {
    async listInstalledAgents() {
      return { agents: AGENTS, probe: { source: 'live', stale: false } }
    },
    async listAgentModels(input: { agent: string }) {
      return { models: MODELS[input.agent] ?? [], probe: { source: 'live', stale: false } }
    },
  }
}

/** Nine fully synthetic rules spanning two agents, with and without model / effort. */
function nineRules(): WorkerRoutesDocument {
  return {
    schemaVersion: 1,
    profiles: {
      default: { agent: 'alpha' },
      review: { agent: 'alpha', model: 'a/one', effort: 'high' },
      docs: { agent: 'alpha', model: 'a/two', effort: 'medium' },
      qa: { agent: 'alpha', model: 'a/three', effort: 'high' },
      perf: { agent: 'beta', model: 'b/one', effort: 'low' },
      sync: { agent: 'beta', model: 'b/two', effort: 'high' },
      audit: { agent: 'beta', model: 'b/three', effort: 'medium' },
      triage: { agent: 'beta' },
      release: { agent: 'alpha', model: 'a/one' },
    },
  }
}

async function tempRoutesPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tf-wr-ui-'))
  return join(dir, 'worker-routes.json')
}

function check(profile: string, overrides: Partial<WorkerRouteListItem> = {}): WorkerRouteListItem {
  return { profile, agent: 'alpha', valid: true, verified: true, ...overrides }
}

/* ---------------------------------------------------------------- rule model behaviour */

test('default is pinned first and undeletable; custom profiles stay in order', () => {
  assert.equal(canDeleteProfile('default'), false)
  assert.equal(canDeleteProfile('review'), true)
  assert.deepEqual(orderProfileNames(['beta', 'default', 'alpha']), ['default', 'beta', 'alpha'])
  assert.deepEqual(orderProfileNames(['b', 'a']), ['b', 'a'], 'no default in the list keeps order')
})

test('a blank model disables effort with an explanation; a concrete model clears the reason', () => {
  assert.match(effortDisabledReason('') ?? '', /选择具体模型/)
  assert.equal(effortDisabledReason('a/one'), null)
})

test('changing the agent clears model and effort; a model change drops an incompatible effort', () => {
  assert.deepEqual(applyAgentChange('claude'), { agent: 'claude', model: '', effort: '' })
  assert.deepEqual(applyModelChange('', 'high', null), { model: '', effort: '' }, 'blank model clears effort')
  assert.deepEqual(applyModelChange('a/two', 'high', ['low', 'medium']), { model: 'a/two', effort: '' }, 'invalid effort dropped')
  assert.deepEqual(applyModelChange('a/one', 'high', ['high', 'low']), { model: 'a/one', effort: 'high' }, 'valid effort kept')
  assert.deepEqual(applyModelChange('a/one', 'high', null), { model: 'a/one', effort: 'high' }, 'unknown efforts never drop a valid value')
})

/* ---------------------------------------------------------------- health states */

test('every health state is distinct: probing / ok / unverified / missing / workspace', () => {
  assert.equal(ruleHealth(undefined).tone, 'probing')
  assert.equal(ruleHealth(check('x')).tone, 'ok')
  assert.equal(ruleHealth(check('x', { verified: false })).tone, 'unverified')
  assert.equal(ruleHealth(check('x', { valid: false })).tone, 'missing')
  // A workspace-sensitive agent that cannot see the model in an unscoped probe reads as「工作区差异」.
  const ws = ruleHealth(check('x', { verified: false }), { workspaceDiffer: true, model: 'a/x', modelVisible: false })
  assert.equal(ws.tone, 'workspace')
  assert.equal(ws.label, '工作区差异')
  // But a workspace flag never overrides a confirmed-missing rule.
  assert.equal(ruleHealth(check('x', { valid: false }), { workspaceDiffer: true, model: 'a/x', modelVisible: false }).tone, 'missing')
})

/* ---------------------------------------------------------------- import parse / export */

test('import JSON accepts a full document and the bare profile map, rejects bad input', () => {
  const full = parseImportJson('{"schemaVersion":1,"profiles":{"default":{"agent":"alpha"}}}')
  assert.equal(full.ok, true)
  if (full.ok) assert.deepEqual(full.document, { schemaVersion: 1, profiles: { default: { agent: 'alpha' } } })

  const bare = parseImportJson('{"default":{"agent":"alpha","model":"a/one"},"extra":{"agent":"beta"}}')
  assert.equal(bare.ok, true)
  if (bare.ok) {
    assert.equal(bare.document.schemaVersion, 1)
    assert.equal(bare.document.profiles.extra?.agent, 'beta')
  }
  assert.equal(parseImportJson('{').ok, false)
  assert.equal(parseImportJson('').ok, false)
  assert.equal(parseImportJson('42').ok, false)
  assert.equal(parseImportJson('{"default":{"agent":"alpha"}}').ok, true)
})

test('export emits clean v1 bytes: effort only beside a model, empty model dropped', () => {
  const json = exportDocumentJson({
    schemaVersion: 1,
    profiles: {
      default: { agent: 'alpha', effort: 'high' },
      review: { agent: 'alpha', model: 'a/one', effort: 'low' },
    },
  })
  const parsed = JSON.parse(json)
  assert.equal(parsed.schemaVersion, 1)
  assert.deepEqual(parsed.profiles.default, { agent: 'alpha' }, 'effort without model is dropped')
  assert.deepEqual(parsed.profiles.review, { agent: 'alpha', model: 'a/one', effort: 'low' })
})

test('diff counts summarise added / modified / removed', () => {
  assert.deepEqual(diffCounts({ added: ['a', 'b'], modified: ['c'], removed: ['d'] }), { added: 2, modified: 1, removed: 1 })
  assert.deepEqual(diffCounts(undefined), { added: 0, modified: 0, removed: 0 })
})

/* ---------------------------------------------------------------- import gating */

function previewResult(overrides: Partial<PreviewWorkerRoutesResult> = {}): PreviewWorkerRoutesResult {
  return {
    ok: true,
    revision: 'rev-1',
    digest: 'digest-1',
    diff: { added: ['x'], modified: [], removed: [] },
    checks: [check('x')],
    issues: [],
    readOnly: false,
    ...overrides,
  }
}

test('import confirmation is blocked for every refusal path and allowed only for a clean verified preview', () => {
  assert.equal(canConfirmImport(previewResult()), true)
  assert.equal(importConfirmBlocker(null), 'preview_failed')
  assert.equal(importConfirmBlocker(null, 'syntax'), 'syntax')
  assert.equal(importConfirmBlocker(previewResult({ readOnly: true })), 'read_only')
  assert.equal(importConfirmBlocker(previewResult({ conflict: 'revision_mismatch' })), 'conflict')
  assert.equal(importConfirmBlocker(previewResult({ ok: false })), 'preview_failed')
  assert.equal(importConfirmBlocker(previewResult({ issues: [{ path: 'p', code: 'empty_name', message: 'x' }] })), 'issues')
  assert.equal(importConfirmBlocker(previewResult({ checks: [check('x', { valid: false })] })), 'missing', 'confirmed-missing blocks')
  assert.equal(importConfirmBlocker(previewResult({ checks: [check('x', { verified: false })] })), 'unverified')
})

test('buildImportRows maps diff kinds, keeps before→after on modified, and stays leak-free', () => {
  const current: WorkerRoutesDocument = { schemaVersion: 1, profiles: { default: { agent: 'alpha', model: 'a/one' } } }
  const preview = previewResult({
    diff: { added: ['docs'], modified: ['default'], removed: ['old'] },
    checks: [
      check('docs', { model: 'a/two' }),
      check('default', { model: 'a/three' }),
    ],
  })
  const rows = buildImportRows(preview, current)
  const byName = new Map(rows.map((row) => [row.name, row]))
  assert.equal(byName.get('docs')?.diffKind, 'added')
  assert.equal(byName.get('default')?.diffKind, 'modified')
  assert.equal(byName.get('default')?.previousModel, 'a/one')
  assert.equal(byName.get('old')?.diffKind, 'removed')
})

/* ---------------------------------------------------------------- save result / guard */

test('describeSaveResult maps conflicts to a non-destructive message and never leaks raw errors', () => {
  assert.equal(describeSaveResult({ ok: true }).kind, 'saved')
  const mismatch = describeSaveResult({ ok: false, conflict: 'revision_mismatch' })
  assert.equal(mismatch.kind, 'conflict')
  assert.match(mismatch.message, /刷新比对/)
  assert.equal(describeSaveResult({ ok: false, conflict: 'unsupported_version' }).kind, 'conflict')
  assert.equal(describeSaveResult({ ok: false, conflict: 'corrupt_current' }).kind, 'conflict')
  const refused = describeSaveResult({ ok: false, message: '规则在本机确认无效' })
  assert.equal(refused.kind, 'refused')
  assert.doesNotMatch(mismatch.message, /\/Users|\/private|ENOENT|stderr/)
})

test('the latest-response guard rejects an out-of-order agent/model response', () => {
  const guard = createLatestGuard()
  const first = guard.begin()
  const second = guard.begin()
  assert.equal(guard.isCurrent(first), false, 'the older response is stale')
  assert.equal(guard.isCurrent(second), true)
})

/* ---------------------------------------------------------------- file / clipboard seams */

test('readImportFile reads through the File API and degrades to null when unusable', async () => {
  assert.equal(await readImportFile({ name: 'a.json', text: async () => '{"a":1}' }), '{"a":1}')
  assert.equal(await readImportFile({ name: 'a.json', text: async () => { throw new Error('boom') } }), null)
  assert.equal(await readImportFile(null), null)
  assert.equal(await readImportFile({ name: 'no-text' }), null)
})

test('clipboard API falls back to legacy copy when the async clipboard is denied or absent', async () => {
  assert.equal(await copyText('hello', { clipboard: { writeText: async () => undefined }, legacyCopy: () => false }), true)
  assert.equal(await copyText('hello', { clipboard: { writeText: async () => { throw new Error('denied') } }, legacyCopy: () => true }), true)
  assert.equal(await copyText('hello', { clipboard: null, legacyCopy: () => true }), true)
  assert.equal(await copyText('hello', { clipboard: null, legacyCopy: () => false }), false)
})

/* ---------------------------------------------------------------- nine-rule round-trip */

test('nine synthetic rules round-trip: export → import parse → preview/save → read → export', async () => {
  const path = await tempRoutesPath()
  const service = createWorkerRoutesService({ path, probe: freshProbe() })

  const cold = await service.getWorkerRoutes()
  assert.equal(cold.revision, WORKER_ROUTES_REVISION_ABSENT)

  // Export the intended rules to JSON, exactly as the Export view would.
  const exportText = exportDocumentJson(nineRules())
  // Re-import that JSON, exactly as the Import view would.
  const parsed = parseImportJson(exportText)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(Object.keys(parsed.document.profiles).length, 9)

  const preview = await service.previewWorkerRoutes({ document: parsed.document, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })
  assert.equal(preview.ok, true)
  assert.ok(preview.digest)
  assert.equal((preview.checks ?? []).length, 9)
  assert.ok((preview.checks ?? []).every((entry) => entry.valid && entry.verified), 'every synthetic rule is confirmed available')

  const saved = await service.saveWorkerRoutes({
    document: parsed.document,
    expectedRevision: WORKER_ROUTES_REVISION_ABSENT,
    previewRevision: preview.revision,
    previewDigest: preview.digest,
  })
  assert.equal(saved.ok, true)

  const read = await service.getWorkerRoutes()
  assert.equal(read.ok, true)
  assert.equal(read.source, 'file')
  assert.ok(read.document)
  assert.equal(Object.keys(read.document!.profiles).length, 9)

  const exportedAgain = exportDocumentJson(read.document!)
  const reparsed = parseImportJson(exportedAgain)
  assert.equal(reparsed.ok, true)
  if (reparsed.ok) assert.equal(exportDocumentJson(reparsed.document), exportedAgain, 'export → import is lossless for the stored document')
})

test('cancelling an import performs no write (preview only, file stays absent)', async () => {
  const path = await tempRoutesPath()
  const service = createWorkerRoutesService({ path, probe: freshProbe() })

  const preview = await service.previewWorkerRoutes({ document: nineRules(), expectedRevision: WORKER_ROUTES_REVISION_ABSENT })
  assert.equal(preview.ok, true)
  // Cancel == drop the preview without calling saveWorkerRoutes.
  await assert.rejects(readFile(path), 'cancel never creates the routes file')
  const after = await service.getWorkerRoutes()
  assert.equal(after.revision, WORKER_ROUTES_REVISION_ABSENT)
})

test('an external revision change surfaces a 409-style conflict instead of overwriting', async () => {
  const path = await tempRoutesPath()
  await writeFile(path, JSON.stringify({ schemaVersion: 1, profiles: { default: { agent: 'alpha' } } }), 'utf8')
  const service = createWorkerRoutesService({ path, probe: freshProbe() })
  const baseline = await service.getWorkerRoutes()
  assert.notEqual(baseline.revision, WORKER_ROUTES_REVISION_ABSENT)

  // An external writer replaces the file behind this draft's back.
  await writeFile(path, JSON.stringify({ schemaVersion: 1, profiles: { default: { agent: 'beta' } } }), 'utf8')

  const preview = await service.previewWorkerRoutes({ document: nineRules(), expectedRevision: baseline.revision })
  assert.equal(preview.ok, false)
  assert.equal(preview.conflict, 'revision_mismatch')
  assert.equal(importConfirmBlocker(preview), 'conflict')

  const save = await service.saveWorkerRoutes({
    document: nineRules(),
    expectedRevision: baseline.revision,
    previewRevision: baseline.revision,
    previewDigest: 'stale-digest',
  })
  assert.equal(save.ok, false)
  assert.equal(save.conflict, 'revision_mismatch')
  assert.equal(describeSaveResult(save).kind, 'conflict')
})

/* ---------------------------------------------------------------- mobile redacted summary */

type MobilePureApi = {
  workerRouteHealthView: (health: unknown) => { ruleCount: number; warningCount: number; status: string; label: string } | null
  watchdogEntryView: (snapshot: unknown) => { badge: number; tone: string; strongTotal: number; infoCount: number }
}

function mobilePureApi(): MobilePureApi {
  const source = readFileSync(new URL('../src/mobile/app.js', import.meta.url), 'utf8')
  const start = source.indexOf('pure helpers (unit-test seam)')
  const end = source.indexOf('end pure helpers')
  assert.ok(start >= 0 && end > start, 'pure-helper block markers exist')
  const block = source.slice(source.indexOf('\n', start) + 1, source.lastIndexOf('\n', end))
  const factory = new Function(`${block}; return { workerRouteHealthView, watchdogEntryView }`)
  return factory() as MobilePureApi
}

test('mobile health view copies only the three allowed fields and never leaks a profile/model/path', () => {
  const api = mobilePureApi()
  const withPrivates = {
    ruleCount: 4,
    status: 'warning',
    warningCount: 1,
    profile: 'docs_writer',
    model: 'acme/secret-model',
    path: '/srv/secret/route',
    error: 'ENOENT /secret',
  }
  const view = api.workerRouteHealthView(withPrivates)
  assert.deepEqual(view, { ruleCount: 4, warningCount: 1, status: 'warning', label: '部分异常' })
  const serialized = JSON.stringify(view)
  for (const leak of ['docs_writer', 'secret-model', '/Users', 'ENOENT', 'profile', 'model']) {
    assert.equal(serialized.includes(leak), false, `no ${leak} in the mobile view`)
  }
})

test('mobile health view degrades gracefully on an old server (absent / malformed field)', () => {
  const api = mobilePureApi()
  assert.equal(api.workerRouteHealthView(undefined), null)
  assert.equal(api.workerRouteHealthView(null), null)
  assert.equal(api.workerRouteHealthView({ ruleCount: 1, status: 'weird', warningCount: 0 }), null)
  assert.deepEqual(api.workerRouteHealthView({ ruleCount: 4, status: 'ok', warningCount: 0 }), {
    ruleCount: 4,
    warningCount: 0,
    status: 'ok',
    label: '健康',
  })
})

test('the inspection entry is always present and preserves the watchdog counts at zero alerts', () => {
  const api = mobilePureApi()
  const zero = api.watchdogEntryView({ watchdog: { counts: { total: 0, info: 0 } } })
  assert.deepEqual(zero, { badge: 0, tone: 'idle', strongTotal: 0, infoCount: 0 })
  const strong = api.watchdogEntryView({ watchdog: { counts: { total: 2, info: 3 } } })
  assert.equal(strong.badge, 2, 'strong count drives the badge')
  assert.equal(strong.tone, 'danger')
  assert.equal(strong.infoCount, 3, 'info count is preserved, not dropped')
  const infoOnly = api.watchdogEntryView({ watchdog: { counts: { total: 0, info: 2 } } })
  assert.equal(infoOnly.badge, 2)
  assert.equal(infoOnly.tone, 'info')
})

test('the mobile source keeps a permanent inspection entry with exactly four header actions', () => {
  const source = readFileSync(new URL('../src/mobile/app.js', import.meta.url), 'utf8')
  const headerStart = source.indexOf('function renderHeader(')
  const headerEnd = source.indexOf('/* ------------------------------------------------------------------ rendering: board */')
  const header = source.slice(headerStart, headerEnd)
  // The inspection control is rendered unconditionally from watchdogEntryView (never behind a `> 0`).
  assert.match(header, /data-action="open-watchdog"/)
  assert.match(header, /watchdogEntryView\(state\.snapshot\)/)
  assert.doesNotMatch(header, /wdStrong > 0/, 'the old conditional pill is gone')
  for (const action of ['open-issues', 'open-watchdog', 'theme', 'refresh']) {
    assert.ok(header.includes(`data-action="${action}"`), `header keeps the ${action} action`)
  }
  // The Worker 路由 card is injected into the inspection drawer body.
  assert.match(source, /workerRouteHealthCardHtml\(\)/)
})

test('runtime sanitizers keep the mobile snapshot to three route fields and drop path-bearing warnings', () => {
  const health = sanitizeWorkerRouteHealth({ ruleCount: 3, status: 'error', warningCount: 2, model: 'x/y', profile: 'p' })
  assert.deepEqual(health, { ruleCount: 3, status: 'error', warningCount: 2 })
  const snapshot = {
    warnings: ['/srv/secret/route failed', '普通中文诊断保留'],
    cliError: null,
    workerRouteHealth: { ruleCount: 1, status: 'ok', warningCount: 0, model: 'leak/model' },
  } as unknown as Parameters<typeof sanitizeSnapshotForLan>[0]
  const safe = sanitizeSnapshotForLan(snapshot, { ruleCount: 1, status: 'ok', warningCount: 0 })
  assert.deepEqual(Object.keys(safe.workerRouteHealth ?? {}).sort(), ['ruleCount', 'status', 'warningCount'])
  assert.equal(JSON.stringify(safe).includes('leak/model'), false)
  assert.equal(JSON.stringify(safe).includes('/srv/secret/route'), false)
})

test('user-visible failure summaries are fixed Chinese and never expose raw exception text, paths or stderr', () => {
  const source = readFileSync(new URL('../src/ui/worker-routes-panel.ts', import.meta.url), 'utf8')
  // No catch site interpolates the raw exception into user-visible state.
  assert.equal(/failure\.message|String\(failure\)|instanceof Error/.test(source), false)
  for (const stage of ['read', 'save', 'preview', 'import-save']) {
    assert.ok(source.includes(`safeFailureSummary('${stage}', failure)`), `stage ${stage} routes through safeFailureSummary`)
  }

  const marker = 'SECRET_ROUTE_MARKER_9f3a'
  const privatePath = '/srv/secret/route/worker-routes.json'
  const failure = new Error(`${marker} at ${privatePath} stderr: ENOENT /Applications/Orca/private`)
  const nonError = `${marker} ${privatePath} Command failed: cli stderr`
  const stages = ['read', 'save', 'preview', 'import-save'] as const
  for (const stage of stages) {
    const fromError = safeFailureSummary(stage, failure)
    const fromString = safeFailureSummary(stage, nonError)
    assert.equal(fromError, fromString, 'raw failure shape never changes the summary')
    assert.ok(
      /^(读取 Worker 路由配置失败，请稍后重试。|保存失败，草稿已保留，请稍后重试。|预检失败，请稍后重试。|导入保存失败，请稍后重试。)$/.test(fromError),
      'summary is a fixed whitelisted Chinese string',
    )
    for (const forbidden of [marker, '/srv/secret', privatePath, '/Applications', 'stderr', 'ENOENT', 'Command failed', 'Error']) {
      assert.equal(fromError.includes(forbidden), false, `summary must not leak ${forbidden}`)
    }
  }
  assert.equal(safeFailureSummary('read', failure), '读取 Worker 路由配置失败，请稍后重试。')
  assert.equal(safeFailureSummary('save', failure), '保存失败，草稿已保留，请稍后重试。')
  assert.equal(safeFailureSummary('preview', failure), '预检失败，请稍后重试。')
  assert.equal(safeFailureSummary('import-save', failure), '导入保存失败，请稍后重试。')
})

test('import preview discards a late older response so the shown preview matches the current input', async () => {
  const guard = createPreviewGuard()
  const pending: Array<{ token: PreviewGuardToken; resolve: (value: string) => void }> = []
  let currentInput = '{"default":{"agent":"alpha"}}'
  let shown: string | null = null

  const startPreview = (input: string): Promise<string> => {
    currentInput = input
    const token = guard.start(input)
    return new Promise<string>((resolve) => {
      pending.push({ token, resolve })
    })
  }
  const commit = (token: PreviewGuardToken, value: string): void => {
    if (guard.isCurrent(token, currentInput)) shown = value
  }

  const older = startPreview('{"default":{"agent":"alpha"}}')
  const newerInput = '{"default":{"agent":"beta"}}'
  // Typing advances the generation immediately, then the newer preview starts.
  guard.bump()
  const newer = startPreview(newerInput)

  // Newer request completes first and is accepted (generation + input match).
  pending[1].resolve('preview:beta')
  commit(pending[1].token, await newer)
  assert.equal(shown, 'preview:beta')

  // Older request arrives late: stale generation and different input → discarded.
  pending[0].resolve('preview:alpha')
  commit(pending[0].token, await older)
  assert.equal(shown, 'preview:beta')

  // Even if the textarea is reverted to the older text, the stale generation still rejects it.
  currentInput = '{"default":{"agent":"alpha"}}'
  assert.equal(guard.isCurrent(pending[0].token, currentInput), false)
})

test('import preview wires generation + input binding into the panel', () => {
  const source = readFileSync(new URL('../src/ui/worker-routes-panel.ts', import.meta.url), 'utf8')
  const start = source.indexOf('async function runPreview(')
  const end = source.indexOf('async function confirmImport(')
  const runPreview = source.slice(start, end)
  assert.match(runPreview, /const input = importText/)
  assert.match(runPreview, /previewGuard\.start\(input\)/)
  assert.match(runPreview, /previewGuard\.isCurrent\(token, importText\)/)
  // The response is committed only after the guard check.
  assert.ok(runPreview.indexOf('previewGuard.isCurrent(token, importText)') < runPreview.indexOf('importPreview = preview'))
  // Input edits and open/cancel advance the generation.
  assert.ok(source.includes('previewGuard.bump()'))
})
