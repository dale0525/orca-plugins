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
  mountWorkerRoutesPanel,
  orderProfileNames,
  parseImportJson,
  readImportFile,
  ruleHealth,
  safeFailureSummary,
  safeIssueText,
  safeWarningText,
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
  // Removed rows are no longer in the next document (no local check), so they show「将移除」
  // instead of a permanent probing badge.
  assert.deepEqual(byName.get('old')?.health, { tone: 'removed', label: '将移除' })
  assert.equal(rows.some((row) => row.diffKind === 'removed' && row.health.tone === 'probing'), false)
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
  // A poisoned RPC message is ignored: only the closed refusal code maps to local text.
  const poisoned = '/srv/secret/route stderr: ENOENT SECRET_MARKER'
  const byCode = describeSaveResult({ ok: false, refusal: 'write_failed', message: poisoned })
  assert.equal(byCode.kind, 'refused')
  assert.equal(byCode.message, '保存被拒绝：写入失败，草稿已保留。')
  const unknown = describeSaveResult({ ok: false, refusal: 'not_a_code' as never, message: poisoned })
  assert.equal(unknown.message, '保存被拒绝，草稿已保留。')
  for (const outcome of [byCode, unknown]) {
    assert.equal(outcome.message.includes('SECRET_MARKER'), false)
    assert.equal(outcome.message.includes('/srv/secret'), false)
  }
})

test('warning and issue codes map to local Chinese text; RPC-supplied messages are never used', () => {
  const poisoned = 'SECRET_MARKER /srv/secret/route stderr: ENOENT'
  assert.equal(safeWarningText({ code: 'corrupt_fallback', message: poisoned }), '当前配置损坏，已按只读回退展示。')
  assert.equal(safeWarningText({ code: 'unknown_code', message: poisoned }), '路由配置存在降级告警。')
  assert.equal(safeWarningText(undefined), '路由配置存在降级告警。')
  assert.equal(safeIssueText({ code: 'path', message: poisoned }), '字段不能是路径。')
  assert.equal(safeIssueText({ code: 'unknown_code', message: poisoned }), '配置存在校验问题，请修正后再试。')
  for (const text of [
    safeWarningText({ code: 'corrupt_fallback', message: poisoned }),
    safeWarningText({ code: 'unknown_code', message: poisoned }),
    safeIssueText({ code: 'path', message: poisoned }),
    safeIssueText({ code: 'unknown_code', message: poisoned }),
  ]) {
    assert.equal(text.includes('SECRET_MARKER'), false)
    assert.equal(text.includes('/srv/secret'), false)
    assert.equal(text.includes('stderr'), false)
  }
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

test('the mobile source keeps a permanent inspection entry with exactly three header actions', () => {
  const source = readFileSync(new URL('../src/mobile/app.js', import.meta.url), 'utf8')
  const headerStart = source.indexOf('function renderHeader(')
  const headerEnd = source.indexOf('/* ------------------------------------------------------------------ rendering: board */')
  const header = source.slice(headerStart, headerEnd)
  // The inspection control is rendered unconditionally from watchdogEntryView (never behind a `> 0`).
  assert.match(header, /data-action="open-watchdog"/)
  assert.match(header, /watchdogEntryView\(state\.snapshot\)/)
  assert.doesNotMatch(header, /wdStrong > 0/, 'the old conditional pill is gone')
  const boardHeader = header.slice(header.lastIndexOf('header.innerHTML = `'))
  const actions = [...boardHeader.matchAll(/data-action="([^"]+)"/g)].map((match) => match[1])
  assert.deepEqual(actions, ['open-watchdog', 'theme', 'refresh'], 'the board header has exactly these three actions')
  assert.equal(boardHeader.includes('data-action="open-issues"'), false, 'the removed issues entry is gone from the header')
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

/* ---------------------------------------------------------------- panel event seam */

type PanelRoot = {
  innerHTML: string
  addEventListener(type: string, listener: (event: unknown) => void): void
  querySelector(selector: string): null
  dispatch(type: string, event: unknown): void
}

function createPanelRoot(): PanelRoot {
  let html = ''
  const listeners = new Map<string, Array<(event: unknown) => void>>()
  return {
    get innerHTML() {
      return html
    },
    set innerHTML(value: string) {
      html = value
    },
    addEventListener(type, listener) {
      const list = listeners.get(type) ?? []
      list.push(listener)
      listeners.set(type, list)
    },
    querySelector() {
      return null
    },
    dispatch(type, event) {
      for (const listener of listeners.get(type) ?? []) listener(event)
    },
  }
}

function clickRole(root: PanelRoot, role: string): void {
  const target = {
    dataset: { role },
    closest(selector: string) {
      return selector === '[data-role]' ? target : null
    },
  }
  root.dispatch('click', { target })
}

function typeImportText(root: PanelRoot, value: string): void {
  root.dispatch('input', {
    target: { dataset: { role: 'import-text' }, value, closest: () => null },
  })
}

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const SAMPLE_DOCUMENT: WorkerRoutesDocument = { schemaVersion: 1, profiles: { default: { agent: 'alpha' } } }
const SAMPLE_AGENTS = { ok: true, agents: [{ id: 'alpha', name: 'Alpha' }], probe: { source: 'cli', stale: false } }
const SAMPLE_MODELS = { ok: true, agent: 'alpha', models: [], probe: { source: 'cli', stale: false } }
const SAMPLE_LIST = {
  ok: true,
  routes: [{ profile: 'default', agent: 'alpha', valid: true, verified: true }],
  revision: 'rev-1',
  warnings: [],
}
const VALID_PREVIEW = {
  ok: true,
  revision: 'rev-1',
  digest: 'digest-1',
  diff: { added: [], modified: [], removed: [] },
  checks: [{ profile: 'default', agent: 'alpha', valid: true, verified: true }],
  issues: [],
  warnings: [],
}

type Handler = (input: unknown) => unknown
function mountPanel(handlers: Record<string, Handler>) {
  const root = createPanelRoot()
  const calls: Array<{ name: string; input: unknown }> = []
  const saved: string[] = []
  const request = (name: string, input?: unknown): Promise<unknown> => {
    calls.push({ name, input })
    const handler = handlers[name]
    if (!handler) return Promise.reject(new Error(`unexpected RPC ${name}`))
    return Promise.resolve(handler(input))
  }
  const panel = mountWorkerRoutesPanel(root as unknown as HTMLElement, {
    request: request as unknown as Parameters<typeof mountWorkerRoutesPanel>[1]['request'],
    onSaved: (revision) => saved.push(revision),
  })
  return { root, calls, panel, saved }
}

function defaultHandlers(overrides: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    'taskflow.getWorkerRoutes': () => ({ ok: true, document: SAMPLE_DOCUMENT, revision: 'rev-1', source: 'file', warnings: [] }),
    'taskflow.listRouteAgents': () => SAMPLE_AGENTS,
    'taskflow.listRouteModels': () => SAMPLE_MODELS,
    'taskflow.listWorkerRoutes': () => SAMPLE_LIST,
    'taskflow.previewWorkerRoutes': () => VALID_PREVIEW,
    'taskflow.saveWorkerRoutes': () => ({ ok: true, revision: 'rev-2' }),
    ...overrides,
  }
}

test('panel DOM never renders poisoned RPC messages from success bodies (path/stderr/marker)', async () => {
  const MARKER = 'SECRET_RPC_MARKER_R2'
  const ABS = '/srv/secret/route/worker-routes.json'
  const STDERR = 'stderr: ENOENT /Applications/Orca/private'
  const poisoned = `${MARKER} ${ABS} ${STDERR}`

  // 1) Read success with a poisoned warning message.
  const readHarness = mountPanel(
    defaultHandlers({
      'taskflow.getWorkerRoutes': () => ({
        ok: true,
        document: SAMPLE_DOCUMENT,
        revision: 'rev-1',
        source: 'file',
        warnings: [{ code: 'probe_stale', message: poisoned }],
      }),
    }),
  )
  await flush(20)
  const readHtml = readHarness.root.innerHTML
  assert.ok(readHtml.includes('本机探测结果可能已过期。'))
  for (const forbidden of [MARKER, ABS, STDERR, 'ENOENT']) assert.equal(readHtml.includes(forbidden), false)
  readHarness.panel.dispose()

  // 2) Read failure with a poisoned warning message.
  const failHarness = mountPanel(
    defaultHandlers({
      'taskflow.getWorkerRoutes': () => ({
        ok: false,
        revision: 'rev-1',
        source: 'file',
        warnings: [{ code: 'corrupt_fallback', message: poisoned }],
      }),
    }),
  )
  await flush(20)
  assert.ok(failHarness.root.innerHTML.includes('当前配置损坏，已按只读回退展示。'))
  for (const forbidden of [MARKER, ABS, STDERR]) assert.equal(failHarness.root.innerHTML.includes(forbidden), false)
  failHarness.panel.dispose()

  // 3) Preview body with a poisoned issue message.
  const issueHarness = mountPanel(
    defaultHandlers({
      'taskflow.previewWorkerRoutes': () => ({
        ...VALID_PREVIEW,
        issues: [{ path: 'profiles.x', code: 'path', message: poisoned }],
      }),
    }),
  )
  await flush(20)
  clickRole(issueHarness.root, 'open-import')
  typeImportText(issueHarness.root, '{"default":{"agent":"alpha"}}')
  await flush(420)
  const issueHtml = issueHarness.root.innerHTML
  assert.ok(issueHtml.includes('配置存在校验问题，请修正后再试。'))
  for (const forbidden of [MARKER, ABS, STDERR]) assert.equal(issueHtml.includes(forbidden), false)
  issueHarness.panel.dispose()

  // 4) Save refusal with a poisoned message.
  const saveHarness = mountPanel(
    defaultHandlers({
      'taskflow.saveWorkerRoutes': () => ({ ok: false, refusal: 'write_failed', message: poisoned }),
    }),
  )
  await flush(20)
  clickRole(saveHarness.root, 'open-import')
  typeImportText(saveHarness.root, '{"default":{"agent":"alpha"}}')
  await flush(420)
  clickRole(saveHarness.root, 'import-confirm')
  await flush(30)
  const saveHtml = saveHarness.root.innerHTML
  assert.ok(saveHtml.includes('保存被拒绝：写入失败，草稿已保留。'))
  for (const forbidden of [MARKER, ABS, STDERR]) assert.equal(saveHtml.includes(forbidden), false)
  saveHarness.panel.dispose()
})

test('panel confirmImport rejects busy re-entry, invalidates on input change, and preserves new input', async () => {
  const saveDeferred = deferred<unknown>()
  const saveInputs: Array<{ document: WorkerRoutesDocument }> = []
  let currentRevision = 'rev-1'
  const harness = mountPanel(
    defaultHandlers({
      'taskflow.getWorkerRoutes': () => ({ ok: true, document: SAMPLE_DOCUMENT, revision: currentRevision, source: 'file', warnings: [] }),
      'taskflow.saveWorkerRoutes': (input) => {
        saveInputs.push(input as { document: WorkerRoutesDocument })
        return saveDeferred.promise
      },
    }),
  )
  await flush(20)
  const JSON_A = '{"default":{"agent":"alpha_marker_a"}}'
  const JSON_B = '{"default":{"agent":"beta_marker_b"}}'
  clickRole(harness.root, 'open-import')
  typeImportText(harness.root, JSON_A)
  await flush(420)
  assert.equal(harness.root.innerHTML.includes('data-role="import-confirm" disabled'), false)

  clickRole(harness.root, 'import-confirm')
  await flush()
  assert.equal(saveInputs.length, 1)
  // Busy re-entry: a second confirm while the save is pending must not issue another RPC.
  clickRole(harness.root, 'import-confirm')
  await flush()
  assert.equal(saveInputs.length, 1)
  // Save is in flight: busy button and readonly textarea.
  assert.ok(harness.root.innerHTML.includes('处理中…'))
  assert.match(harness.root.innerHTML, /data-role="import-text"[^>]*readonly/)

  // Edit the textarea while the save is pending; the save result must be invalidated, not clear it.
  typeImportText(harness.root, JSON_B)
  currentRevision = 'rev-2'
  saveDeferred.resolve({ ok: true, revision: 'rev-2' })
  await flush(30)

  // The save request was bound to the snapshot confirmed at save start (JSON_A).
  assert.equal(saveInputs[0].document.profiles.default?.agent, 'alpha_marker_a')
  const html = harness.root.innerHTML
  assert.ok(html.includes('beta_marker_b'), 'new input survives the save success')
  assert.equal(html.includes('alpha_marker_a'), false, 'old input is not shown as the current text')
  assert.ok(html.includes('保存期间输入已变更'))
  assert.equal(harness.saved.includes('rev-2'), true)
  harness.panel.dispose()
})

test('panel preview events discard a late older response after the newer input preview completes', async () => {
  const previewDeferreds: Array<Deferred<unknown>> = []
  const harness = mountPanel(
    defaultHandlers({
      'taskflow.previewWorkerRoutes': () => {
        const pending = deferred<unknown>()
        previewDeferreds.push(pending)
        return pending.promise
      },
    }),
  )
  await flush(20)
  clickRole(harness.root, 'open-import')
  typeImportText(harness.root, '{"default":{"agent":"alpha_input"}}')
  await flush(380)
  assert.equal(previewDeferreds.length, 1)
  typeImportText(harness.root, '{"default":{"agent":"beta_input"}}')
  await flush(380)
  assert.equal(previewDeferreds.length, 2)
  // Newer preview completes first and is committed.
  previewDeferreds[1].resolve({
    ...VALID_PREVIEW,
    diff: { added: ['beta_profile'], modified: [], removed: [] },
    checks: [{ profile: 'beta_profile', agent: 'alpha', valid: true, verified: true }],
  })
  await flush(20)
  assert.ok(harness.root.innerHTML.includes('beta_profile'))
  assert.equal(harness.root.innerHTML.includes('alpha_profile'), false)
  // Older preview arrives late and must be discarded.
  previewDeferreds[0].resolve({
    ...VALID_PREVIEW,
    diff: { added: ['alpha_profile'], modified: [], removed: [] },
    checks: [{ profile: 'alpha_profile', agent: 'alpha', valid: true, verified: true }],
  })
  await flush(20)
  assert.ok(harness.root.innerHTML.includes('beta_profile'))
  assert.equal(harness.root.innerHTML.includes('alpha_profile'), false)
  harness.panel.dispose()
})

test('panel quick cancel + reopen clears the pending import preview timer and shows no stale syntax error', async () => {
  const previewInputs: Array<{ document: WorkerRoutesDocument }> = []
  const harness = mountPanel(
    defaultHandlers({
      'taskflow.previewWorkerRoutes': (input) => {
        previewInputs.push(input as { document: WorkerRoutesDocument })
        return VALID_PREVIEW
      },
    }),
  )
  await flush(20)
  clickRole(harness.root, 'open-import')
  typeImportText(harness.root, '{"default":{"agent":"alpha_marker"}}')
  // The 350ms debounce has not fired yet: cancel + reopen immediately.
  clickRole(harness.root, 'import-cancel')
  clickRole(harness.root, 'open-import')
  await flush(420)
  // The old timer must never invoke the preview RPC nor show the empty-input syntax error.
  assert.equal(previewInputs.length, 0)
  assert.ok(harness.root.innerHTML.includes('data-mode="import"'))
  assert.equal(harness.root.innerHTML.includes('JSON 语法无效'), false)
  assert.equal(harness.root.innerHTML.includes('JSON 语法或结构无效'), false)
  // A fresh edit after reopen schedules a preview for the new input only.
  typeImportText(harness.root, '{"default":{"agent":"beta_marker"}}')
  await flush(420)
  assert.equal(previewInputs.length, 1)
  assert.equal(previewInputs[0].document.profiles.default?.agent, 'beta_marker')
  assert.ok(harness.root.innerHTML.includes('beta_marker'))
  harness.panel.dispose()
})

/* ---------------------------------------------------------------- UX R1 fixes */

test('panel renders the structured two-row toolbar with add-rule on top and import/export below', async () => {
  const harness = mountPanel(defaultHandlers())
  await flush(20)
  const html = harness.root.innerHTML
  const toolbarStart = html.indexOf('<div class="tf-wr__toolbar">')
  const listStart = html.indexOf('data-role="rule-list"')
  assert.ok(toolbarStart >= 0 && listStart > toolbarStart)
  const toolbar = html.slice(toolbarStart, listStart)
  const top = toolbar.indexOf('tf-wr__toolbar-row--top')
  const bottom = toolbar.indexOf('tf-wr__toolbar-row--bottom')
  const refresh = toolbar.indexOf('data-role="refresh-probe"')
  const add = toolbar.indexOf('data-role="add-rule"')
  const imp = toolbar.indexOf('data-role="open-import"')
  const exp = toolbar.indexOf('data-role="open-export"')
  assert.ok(top >= 0 && bottom > top, 'two structured rows exist')
  assert.ok(top < refresh && refresh < add && add < bottom, 'row 1: probe + refresh left, add rule right')
  assert.ok(bottom < imp && imp < exp, 'row 2: compact left-aligned import/export')
  assert.equal(toolbar.slice(bottom).includes('data-role="add-rule"'), false)
  harness.panel.dispose()

  const css = readFileSync(new URL('../src/ui/drawer.css', import.meta.url), 'utf8')
  assert.match(css, /\.tf-wr__toolbar\s*\{[^}]*flex-direction:\s*column/)
  assert.match(css, /\.tf-wr__toolbar-row\s*\{[^}]*flex-wrap:\s*nowrap/)
  assert.match(css, /\.tf-wr__toolbar-row--top\s*\{[^}]*justify-content:\s*space-between/)
  const preview = readFileSync(new URL('../preview/desktop.html', import.meta.url), 'utf8')
  assert.match(preview, /mountWorkerRoutesPanel/)
  assert.match(preview, /mountAgentCliPanel/)
  assert.match(preview, /\.\.\/src\/ui\/worker-routes-panel\.ts/)
  assert.equal(preview.includes('<div class="tf-wr__toolbar">'), false, 'preview must render the real panel, not handwritten fake DOM')
  assert.equal(preview.includes('将移除'), false, 'preview must not fake panel warnings/concepts as static HTML')
  const server = readFileSync(new URL('../preview/server.mjs', import.meta.url), 'utf8')
  assert.match(server, /stripTypeScriptTypes/)
  assert.match(server, /preview\/desktop\.html/)
  assert.match(server, /realpath/)
  assert.match(server, /ALLOWED_FILES/)
  assert.match(server, /Internal Server Error/)
  assert.doesNotMatch(server, /String\(error\)/)
})

test('import preview renders removed rows with a 将移除 badge instead of a permanent probing badge', async () => {
  const harness = mountPanel(
    defaultHandlers({
      'taskflow.previewWorkerRoutes': () => ({
        ...VALID_PREVIEW,
        diff: { added: [], modified: [], removed: ['legacy_qa'] },
        checks: [],
      }),
    }),
  )
  await flush(20)
  clickRole(harness.root, 'open-import')
  typeImportText(harness.root, '{"default":{"agent":"alpha"}}')
  await flush(420)
  const html = harness.root.innerHTML
  assert.ok(html.includes('将移除'))
  assert.equal(html.includes('探测中…'), false)
  harness.panel.dispose()
})

test('mobile zero-alert inspection shows the normal banner and drops the old ambiguous empty state', () => {
  const app = readFileSync(new URL('../src/mobile/app.js', import.meta.url), 'utf8')
  assert.ok(app.includes('任务巡检正常 · 0 条待处理告警'))
  assert.ok(app.includes('Worker 路由状态独立统计，不计入顶栏巡检计数'))
  assert.match(app, /wd-ok-banner/)
  assert.equal(app.includes('暂无异常'), false)
  assert.equal(app.includes('当前没有需要处理的巡检异常'), false)
  // Keeps the persistent three-field card, old-server degradation and non-zero alert groups.
  assert.match(app, /workerRouteHealthCardHtml\(\)/)
  assert.match(app, /当前服务端版本暂未提供路由健康摘要/)
  const drawerSource = app.slice(app.indexOf('function renderWatchdogDrawer('))
  assert.ok(drawerSource.indexOf('wd-ok-banner') < drawerSource.indexOf('workerRouteHealthCardHtml()'))
  assert.match(app, /!wd\.loading && alerts\.length > 0 \? groups : ''/)

  const preview = readFileSync(new URL('../preview/mobile.html', import.meta.url), 'utf8')
  assert.ok(preview.includes('任务巡检正常 · 0 条待处理告警'))
  assert.ok(preview.includes('Worker 路由状态独立统计，不计入顶栏巡检计数'))
  assert.equal(preview.includes('暂无异常'), false)
  assert.equal(preview.includes('当前没有需要处理的巡检异常'), false)
  assert.match(preview, /wd-ok-banner/)

  const css = readFileSync(new URL('../src/mobile/app.css', import.meta.url), 'utf8')
  assert.match(css, /\.wd-ok-banner\s*\{/)
})

test('dark small-text overrides lift the diff removed, probing health and zero badge contrast', () => {
  const drawer = readFileSync(new URL('../src/ui/drawer.css', import.meta.url), 'utf8')
  assert.match(drawer, /html\.dark \.tf-wr-health--probing\s*\{[^}]*color:\s*var\(--tf-text-secondary\)/)
  assert.match(
    drawer,
    /html\.dark \.tf-wr-diff--removed,\s*html\.dark \.tf-wr-diff--blocked\s*\{[^}]*color:\s*var\(--tf-danger-strong\)/,
  )
  const mobile = readFileSync(new URL('../src/mobile/app.css', import.meta.url), 'utf8')
  assert.match(
    mobile,
    /html\.dark \.wd-entry__badge\.is-zero,\s*html\.dark \.wd-entry--info \.wd-entry__badge\s*\{[^}]*color:\s*var\(--tf-text-secondary\)/,
  )
})


/* ---------------------------------------------------------------- T3 #75 warnings & scope */

test('new tool warnings map to gentle Chinese notices and custom models stay confirmable', () => {
  assert.match(safeWarningText({ code: 'model_unverified' }), /自定义模型/)
  assert.match(safeWarningText({ code: 'agent_chat_only' }), /Chat 模式/)
  assert.match(safeWarningText({ code: 'agent_requires_worktree' }), /现有工作区/)
  assert.match(safeWarningText({ code: 'agent_does_not_accept_model' }), /不支持指定模型/)
  assert.match(safeWarningText({ code: 'agent_unconfigured' }), /尚未完成配置/)
  assert.match(safeWarningText({ code: 'variant_effort_conflict' }), /#variant/)
  assert.match(safeIssueText({ code: 'variant_effort_conflict' }), /#variant/)

  const custom = previewResult({
    checks: [check('x', { verified: false, warnings: ['model_unverified'] })],
  })
  assert.equal(importConfirmBlocker(custom), null, 'a custom unverified model is saveable')
  assert.equal(canConfirmImport(custom), true)
  const customChat = previewResult({
    checks: [check('x', { verified: false, warnings: ['model_unverified', 'agent_chat_only'] })],
  })
  assert.equal(importConfirmBlocker(customChat), null)
  const stale = previewResult({
    checks: [check('x', { verified: false, warnings: ['probe_stale'] })],
  })
  assert.equal(importConfirmBlocker(stale), 'unverified', 'stale probe remains blocking')
  assert.deepEqual(ruleHealth(check('x', { verified: false, warnings: ['model_unverified'] })), {
    tone: 'unverified',
    label: '自定义模型（未验证）',
  })
  assert.equal(ruleHealth(check('x', { valid: false, warnings: ['agent_unconfigured'] })).label, '工具尚未配置')
})

test('panel renders effort.label while submitting the standard effort value', async () => {
  const document: WorkerRoutesDocument = {
    schemaVersion: 1,
    profiles: { default: { agent: 'antigravity', model: 'provider/model', effort: 'xhigh' } },
  }
  const harness = mountPanel(
    defaultHandlers({
      'taskflow.getWorkerRoutes': () => ({ ok: true, document, revision: 'rev-1', source: 'file', warnings: [] }),
      'taskflow.listRouteAgents': () => ({
        ok: true,
        agents: [{ id: 'antigravity', name: 'Antigravity', installed: true }],
        probe: { source: 'live', stale: false },
      }),
      'taskflow.listRouteModels': () => ({
        ok: true,
        agent: 'antigravity',
        models: [
          {
            id: 'provider/model',
            efforts: [{ value: 'xhigh', label: 'Extra' }, { value: 'high', label: 'High' }],
            effortsKnown: true,
          },
        ],
        probe: { source: 'live', stale: false },
      }),
      'taskflow.listWorkerRoutes': () => ({
        ok: true,
        routes: [
          {
            profile: 'default',
            agent: 'antigravity',
            model: 'provider/model',
            effort: 'xhigh',
            valid: true,
            verified: true,
          },
        ],
        revision: 'rev-1',
        warnings: [],
      }),
    }),
  )
  await flush(20)
  const html = harness.root.innerHTML
  assert.ok(html.includes('<option value="xhigh" selected>Extra</option>'))
  assert.ok(html.includes('<option value="high">High</option>'))
  harness.panel.dispose()
})

test('panel forwards the optional worktree scope to probe, list, preview and save RPCs', async () => {
  const previewInputs: Array<Record<string, unknown>> = []
  const saveInputs: Array<Record<string, unknown>> = []
  const harness = mountPanel(
    defaultHandlers({
      'taskflow.previewWorkerRoutes': (input) => {
        previewInputs.push(input as Record<string, unknown>)
        return VALID_PREVIEW
      },
      'taskflow.saveWorkerRoutes': (input) => {
        saveInputs.push(input as Record<string, unknown>)
        return { ok: true, revision: 'rev-2' }
      },
    }),
  )
  await flush(20)
  harness.root.dispatch('change', {
    target: { dataset: { role: 'worktree-scope' }, value: 'current' },
  })
  await flush(20)
  assert.ok(
    harness.calls.some(
      (entry) =>
        entry.name === 'taskflow.listRouteModels' &&
        (entry.input as { worktree?: string }).worktree === 'current',
    ),
    'model probe receives the worktree scope',
  )
  assert.ok(
    harness.calls.some(
      (entry) =>
        entry.name === 'taskflow.listWorkerRoutes' &&
        (entry.input as { worktree?: string } | undefined)?.worktree === 'current',
    ),
    'rule health list receives the worktree scope',
  )
  clickRole(harness.root, 'open-import')
  typeImportText(harness.root, '{"default":{"agent":"alpha"}}')
  await flush(420)
  assert.equal(previewInputs.at(-1)?.worktree, 'current')
  clickRole(harness.root, 'import-confirm')
  await flush(30)
  assert.equal(saveInputs.at(-1)?.worktree, 'current')

  // An invalid scope is rejected locally without sending a probe request.
  const callsBefore = harness.calls.length
  harness.root.dispatch('change', {
    target: { dataset: { role: 'worktree-scope' }, value: '--flag' },
  })
  assert.ok(harness.root.innerHTML.includes('工作区作用域不合法'))
  assert.equal(harness.calls.length, callsBefore)
  harness.panel.dispose()
})

test('saveable custom-model warnings use neutral chrome, never the danger-red block', async () => {
  assert.equal(
    importConfirmBlocker(
      previewResult({
        checks: [check('x', { verified: false, warnings: ['probe_stale', 'model_unverified'] })],
      }),
    ),
    'unverified',
    'stale agent probe remains blocking even next to model_unverified',
  )
  const harness = mountPanel(
    defaultHandlers({
      'taskflow.previewWorkerRoutes': () =>
        previewResult({
          checks: [
            check('default', {
              agent: 'pi',
              model: 'provider/custom-model',
              verified: false,
              warnings: ['model_unverified'],
            }),
          ],
        }),
    }),
  )
  await flush(20)
  clickRole(harness.root, 'open-import')
  typeImportText(harness.root, '{"default":{"agent":"pi","model":"provider/custom-model"}}')
  await flush(420)
  const html = harness.root.innerHTML
  assert.ok(html.includes('data-role="import-gentle-warning"'))
  assert.ok(html.includes('该模型不在当前探测列表中，已按自定义模型保留，尚未验证。'))
  assert.equal(html.includes('tf-wr-check__block'), false, 'gentle hint must not reuse danger-red chrome')
  const style = /data-role="import-gentle-warning" style="([^"]*)"/.exec(html)?.[1] ?? ''
  assert.match(style, /var\(--tf-lane\)|var\(--tf-warning/)
  assert.equal(/danger/i.test(style), false)
  assert.equal(harness.root.innerHTML.includes('data-role="import-confirm" disabled'), false)
  harness.panel.dispose()
})

test('preview ok=false with empty checks renders safe issue text and disables confirm', async () => {
  const POISON = 'SECRET_SERVER_ISSUE_MESSAGE'
  const conflictPreview = {
    ok: false,
    revision: 'rev-1',
    digest: 'digest-1',
    diff: { added: [], modified: [], removed: [] },
    checks: [],
    issues: [
      {
        path: 'profiles.default.effort',
        code: 'variant_effort_conflict',
        message: POISON,
      },
    ],
    readOnly: false,
  }
  const harness = mountPanel(
    defaultHandlers({
      'taskflow.previewWorkerRoutes': () => conflictPreview,
    }),
  )
  await flush(20)
  clickRole(harness.root, 'open-import')
  typeImportText(harness.root, '{"default":{"agent":"opencode","model":"provider/model#fast","effort":"high"}}')
  await flush(420)
  const html = harness.root.innerHTML
  assert.ok(html.includes('data-role="import-issues"'))
  assert.ok(html.includes(safeIssueText({ code: 'variant_effort_conflict' })))
  assert.ok(html.includes('预检未通过，无法导入。'))
  assert.ok(html.includes('data-role="import-confirm" disabled'))
  assert.equal(html.includes(POISON), false, 'raw server issue message is never rendered')
  harness.panel.dispose()

  const emptyPreview = {
    ...conflictPreview,
    issues: [],
  }
  const emptyHarness = mountPanel(
    defaultHandlers({
      'taskflow.previewWorkerRoutes': () => emptyPreview,
    }),
  )
  await flush(20)
  clickRole(emptyHarness.root, 'open-import')
  typeImportText(emptyHarness.root, '{"default":{"agent":"alpha"}}')
  await flush(420)
  const emptyHtml = emptyHarness.root.innerHTML
  assert.ok(emptyHtml.includes('预检未通过，无法导入。'), 'preview_failed footer must not be swallowed')
  assert.ok(emptyHtml.includes('data-role="import-confirm" disabled'))
  emptyHarness.panel.dispose()
})

test('invalid custom model syntax fails preview and blocks import confirmation consistently', async () => {
  const path = await tempRoutesPath()
  const service = createWorkerRoutesService({ path, probe: freshProbe() })
  for (const model of ['p//', '/a', 'a/', 'a//b', '@', '@/', '#', 'a#', '#b', 'a##', 'a##b', 'a#b#c', 'a:', ':b', 'a::b']) {
    const preview = await service.previewWorkerRoutes({
      document: { schemaVersion: 1, profiles: { default: { agent: 'alpha', model } } },
      expectedRevision: WORKER_ROUTES_REVISION_ABSENT,
    })
    assert.equal(preview.ok, false, `invalid model must fail preview: ${model}`)
    assert.ok(
      (preview.issues ?? []).some((issue) => issue.path === 'profiles.default.model'),
      `invalid model must carry a model issue: ${model}`,
    )
    assert.notEqual(importConfirmBlocker(preview), null, `invalid model must block confirm: ${model}`)
    assert.equal(canConfirmImport(preview), false, `invalid model must not be confirmable: ${model}`)
  }
})
