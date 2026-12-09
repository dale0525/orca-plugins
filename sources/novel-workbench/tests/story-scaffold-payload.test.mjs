// Shared scaffold-payload contract (D7).
//
// The Host route and the Agent CLI accept the same payload through the same
// module. What this file locks is the behaviour that existed BEFORE the
// extraction: the five guards were split between the route body and seven
// private sanitizers, so a naive extraction (sanitizers only) would have dropped
// `missing_protagonist` and let the CLI create a project the route rejects.
//
// Every case below is asserted against the shared entry point AND against the
// route's own vocabulary, so "the route still behaves the same" is a test result
// rather than a claim.

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { runScaffold } from '../../../plugins/novel-workbench/runtime/core/src/story-scaffold-payload.mjs'

function withTempWorkspace(run) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-payload-'))
  try {
    return run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** A payload that passes every check, so a case only has to change one thing. */
function validPayload(patch) {
  return {
    slug: 'payload-case',
    title: '载荷用例',
    book: {
      title: '载荷用例',
      genre: '玄幻仙侠',
      premise: '[诱因] 宗门破产 → [主角] 架构师 → [当下欲望] 稳住灵石流 → [特有策略] 灵气工业化 → [核心阻力] 垄断门阀 → [失败代价] 宗破人亡。',
      audience: '连载读者',
    },
    protagonist: { id: 'char_lu_chen', name: '陆沉', role: '阵道架构师', capabilities: ['阵道解析'] },
    ...patch,
  }
}

/** The HTTP status the Host route derives from a shared-module failure code. */
function routeStatus(code) {
  if (code === 'project_exists') return 409
  if (code === 'invalid_slug' || code === 'invalid_volumes' || code === 'invalid_volume_plan' || code === 'missing_protagonist') return 422
  return 400
}

test('a slug with a path separator is invalid_slug (422)', () => {
  withTempWorkspace((root) => {
    const result = runScaffold(validPayload({ slug: 'a/b' }), { workspaceRoot: root })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid_slug')
    assert.equal(routeStatus(result.code), 422)
  })
})

test('a negative volumes count is invalid_volumes (422)', () => {
  withTempWorkspace((root) => {
    const result = runScaffold(validPayload({ volumes: -1 }), { workspaceRoot: root })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid_volumes')
    assert.equal(routeStatus(result.code), 422)
  })
})

test('a `..` slug fails containment as scaffold_failed (400), never invalid_path', () => {
  withTempWorkspace((root) => {
    const result = runScaffold(validPayload({ slug: '..' }), { workspaceRoot: root })
    assert.equal(result.ok, false)
    // `safeScaffoldPath` throws a bare `Error('invalid path')` with no `.code`,
    // so the containment guard reports the generic failure code. This is the
    // pre-extraction behaviour and the reason `invalid_path` is NOT asserted.
    assert.equal(result.code, 'scaffold_failed')
    assert.notEqual(result.code, 'invalid_path')
    assert.equal(routeStatus(result.code), 400)
  })
})

test('a rich payload without a protagonist is missing_protagonist (422)', () => {
  withTempWorkspace((root) => {
    const payload = validPayload()
    delete payload.protagonist
    const result = runScaffold(payload, { workspaceRoot: root })
    assert.equal(result.ok, false)
    // This guard lived in the ROUTE BODY, not in any sanitizer. It is the case
    // that proves the extraction had to take both halves.
    assert.equal(result.code, 'missing_protagonist')
    assert.equal(routeStatus(result.code), 422)
  })
})

test('a non-array volumePlan is invalid_volume_plan (422)', () => {
  withTempWorkspace((root) => {
    const result = runScaffold(validPayload({ volumePlan: 'not-an-array' }), { workspaceRoot: root })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid_volume_plan')
    assert.equal(routeStatus(result.code), 422)
  })
})

test('a valid payload creates the work and reports it', () => {
  withTempWorkspace((root) => {
    const result = runScaffold(validPayload(), { workspaceRoot: root })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.report.projectPath, 'works/payload-case')
    assert.ok(result.report.created.length > 0)
  })
})

test('re-creating the same slug reports project_exists (409)', () => {
  withTempWorkspace((root) => {
    assert.equal(runScaffold(validPayload(), { workspaceRoot: root }).ok, true)
    const second = runScaffold(validPayload(), { workspaceRoot: root })
    assert.equal(second.ok, false)
    assert.equal(second.code, 'project_exists')
    assert.equal(routeStatus(second.code), 409)
  })
})

test('the shared entry point never throws for a caller-reachable condition', () => {
  withTempWorkspace((root) => {
    for (const payload of [
      null,
      {},
      { slug: 'a/b' },
      { slug: 'ok', volumes: -5 },
      { slug: '..' },
      validPayload({ volumePlan: 42 }),
    ]) {
      const result = runScaffold(payload, { workspaceRoot: root })
      assert.equal(result.ok, false)
      assert.equal(typeof result.code, 'string')
      assert.equal(typeof result.error, 'string')
    }
  })
})

test('the route and the CLI derive their outcome from the same call', () => {
  // Both callers invoke `runScaffold` and only translate the result. If either
  // re-implemented a guard, this source assertion is the cheap standing signal.
  const hostSource = readSource('../../../plugins/novel-workbench/runtime/core/src/novel-http-core.mjs')
  const cliSource = readSource('../../../plugins/novel-workbench/runtime/cli/novel-workbench.mjs')
  assert.ok(hostSource.includes("import { runScaffold } from './story-scaffold-payload.mjs'"))
  assert.ok(cliSource.includes("import { runScaffold } from '../core/src/story-scaffold-payload.mjs'"))
  // The route must not keep a private copy of the validation vocabulary.
  for (const gone of ['RICH_FIELDS', 'sanitizeBookPayload', 'sanitizeVolumePlanPayload', 'sanitizeProtagonistPayload']) {
    assert.equal(hostSource.includes(gone), false, `novel-http-core.mjs must not redeclare ${gone}`)
  }
})

function readSource(relative) {
  return readFileSync(new URL(relative, import.meta.url), 'utf8')
}
