// Tests for Continuity Command Parser and AI Routing

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ContinuityCommandError,
  CONTINUITY_TIERS,
  REASONING_EFFORTS,
  CONTINUITY_SCOPES,
  parseContinuityCommand,
  parseModelAllowlist,
  validateRouting,
} from '../../../plugins/novel-workbench/runtime/core/src/continuity-command.mjs'

describe('parseContinuityCommand', () => {
  it('rejects null, undefined, or empty string with empty_command', () => {
    assert.throws(() => parseContinuityCommand(null), (err) => err instanceof ContinuityCommandError && err.code === 'empty_command')
    assert.throws(() => parseContinuityCommand(undefined), (err) => err instanceof ContinuityCommandError && err.code === 'empty_command')
    assert.throws(() => parseContinuityCommand(''), (err) => err instanceof ContinuityCommandError && err.code === 'empty_command')
    assert.throws(() => parseContinuityCommand('   '), (err) => err instanceof ContinuityCommandError && err.code === 'empty_command')
    assert.throws(() => parseContinuityCommand('{}'), (err) => err instanceof ContinuityCommandError && err.code === 'empty_command')
    assert.throws(() => parseContinuityCommand({}), (err) => err instanceof ContinuityCommandError && err.code === 'empty_command')
  })

  it('rejects invalid JSON string with empty_command', () => {
    assert.throws(() => parseContinuityCommand('{ invalid json '), (err) => err instanceof ContinuityCommandError && err.code === 'empty_command')
  })

  it('rejects invalid action with invalid_action', () => {
    assert.throws(
      () => parseContinuityCommand({ action: 'other_action', project_path: 'works/test', scope: 'chapter' }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_action',
    )
  })

  it('rejects invalid project_path with invalid_project_path', () => {
    const invalidPaths = ['works/', 'works/a/b', '../works/a', 'other/novel', '', 123]
    for (const project_path of invalidPaths) {
      assert.throws(
        () => parseContinuityCommand({ project_path, scope: 'chapter' }),
        (err) => err instanceof ContinuityCommandError && err.code === 'invalid_project_path',
        `should reject ${project_path}`,
      )
    }
  })

  it('rejects invalid scope with invalid_scope', () => {
    const invalidScopes = ['all', 'paragraph', '', null, 123]
    for (const scope of invalidScopes) {
      assert.throws(
        () => parseContinuityCommand({ project_path: 'works/test', scope }),
        (err) => err instanceof ContinuityCommandError && err.code === 'invalid_scope',
      )
    }
  })

  it('rejects invalid chapters with invalid_chapters and too_many_chapters', () => {
    // not array
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', chapters: '1,2' }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_chapters',
    )
    // non-positive / non-integer
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', chapters: [0, 1] }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_chapters',
    )
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', chapters: [-1] }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_chapters',
    )
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', chapters: [1.5] }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_chapters',
    )
    // not strictly ascending (duplicates)
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', chapters: [1, 1, 2] }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_chapters',
    )
    // not ascending (descending)
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', chapters: [3, 2, 1] }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_chapters',
    )
    // > 200 items -> too_many_chapters
    const over200 = Array.from({ length: 201 }, (_, i) => i + 1)
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', chapters: over200 }),
      (err) => err instanceof ContinuityCommandError && err.code === 'too_many_chapters',
    )
  })

  it('rejects invalid entity_ids and thread_ids', () => {
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', entity_ids: 'not-array' }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_entity_ids',
    )
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', entity_ids: ['valid', ''] }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_entity_ids',
    )
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', thread_ids: 'not-array' }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_thread_ids',
    )
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', thread_ids: [123] }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_thread_ids',
    )
  })

  it('rejects invalid tier and reasoning_effort', () => {
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', tier: 't3' }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_tier',
    )
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', reasoning_effort: 'extreme' }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_reasoning_effort',
    )
  })

  it('rejects invalid routing structure or half-specified provider/model', () => {
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', routing: 'invalid' }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_routing',
    )
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', routing: { provider: 'provider-a' } }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_routing',
    )
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', routing: { model: 'model-a' } }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_routing',
    )
    assert.throws(
      () => parseContinuityCommand({ project_path: 'works/test', scope: 'chapter', routing: { provider: 123, model: 'model-a' } }),
      (err) => err instanceof ContinuityCommandError && err.code === 'invalid_routing',
    )
  })

  it('defaults tier to t1 with inherited route (provider/model null) and medium effort', () => {
    const cmd = parseContinuityCommand({
      project_path: 'works/01_test',
      scope: 'chapter',
    })
    assert.equal(cmd.schema, 'novel.continuity-command.v1')
    assert.equal(cmd.action, 'continuity_review')
    assert.equal(cmd.confirmation_required, true)
    assert.deepEqual(cmd.routing, {
      tier: 't1',
      provider: null,
      model: null,
      reasoning_effort: 'medium',
    })
    assert.deepEqual(cmd.chapters, [])
    assert.deepEqual(cmd.entity_ids, [])
    assert.deepEqual(cmd.thread_ids, [])
  })

  it('t2 explicit provider/model + high round-trips, and bare {tier:"t2"} inherits session route', () => {
    const explicit = parseContinuityCommand({
      project_path: 'works/01_test',
      scope: 'volume',
      chapters: [1, 2, 3],
      tier: 't2',
      provider: 'provider-a',
      model: 'model-fast',
      reasoning_effort: 'high',
    })
    assert.deepEqual(explicit.routing, {
      tier: 't2',
      provider: 'provider-a',
      model: 'model-fast',
      reasoning_effort: 'high',
    })

    const bare = parseContinuityCommand({
      project_path: 'works/01_test',
      scope: 'volume',
      chapters: [1, 2, 3],
      tier: 't2',
    })
    assert.deepEqual(bare.routing, CONTINUITY_TIERS.t2)
    assert.deepEqual(bare.routing, {
      tier: 't2',
      provider: null,
      model: null,
      reasoning_effort: 'high',
    })

    // Empty strings from UI inputs normalize to inherited null route
    const blank = parseContinuityCommand({
      project_path: 'works/01_test',
      scope: 'chapter',
      tier: 't1',
      provider: '   ',
      model: '',
    })
    assert.deepEqual(blank.routing, CONTINUITY_TIERS.t1)
  })
})

describe('parseModelAllowlist', () => {
  it('parses settings.yaml inline flow-mapping list format', () => {
    const yaml = `
subagent-model-selection:
  enabled: true
  allowedModels:
    - { provider: provider-a, model: model-a }
    - { provider: provider-b, model: model-b }
    - { provider: provider-c, model: group/model-c }
`
    const parsed = parseModelAllowlist(yaml)
    assert.equal(parsed.enabled, true)
    assert.deepEqual(parsed.allowedModels, [
      { provider: 'provider-a', model: 'model-a' },
      { provider: 'provider-b', model: 'model-b' },
      { provider: 'provider-c', model: 'group/model-c' },
    ])
  })

  it('parses indented block mapping list format with quotes and comments', () => {
    const yaml = `
# System settings
subagent-model-selection:
  enabled: true # enabled flag
  allowedModels:
    - provider: "provider-a"
      model: 'model-a'
    - provider: provider-b
      model: model-b
`
    const parsed = parseModelAllowlist(yaml)
    assert.equal(parsed.enabled, true)
    assert.deepEqual(parsed.allowedModels, [
      { provider: 'provider-a', model: 'model-a' },
      { provider: 'provider-b', model: 'model-b' },
    ])
  })

  it('handles absent block by returning { enabled: false, allowedModels: [] }', () => {
    const yaml = `
agent-default-model:
  provider: provider-a
  model: model-a
`
    const parsed = parseModelAllowlist(yaml)
    assert.equal(parsed.enabled, false)
    assert.deepEqual(parsed.allowedModels, [])

    const empty = parseModelAllowlist('')
    assert.equal(empty.enabled, false)
    assert.deepEqual(empty.allowedModels, [])
  })

  it('handles enabled: false correctly', () => {
    const yaml = `
subagent-model-selection:
  enabled: false
  allowedModels:
    - { provider: provider-a, model: model-a }
`
    const parsed = parseModelAllowlist(yaml)
    assert.equal(parsed.enabled, false)
    assert.equal(parsed.allowedModels.length, 1)
  })
})

describe('validateRouting', () => {
  const allowlist = {
    enabled: true,
    allowedModels: [
      { provider: 'provider-a', model: 'model-a' },
      { provider: 'provider-b', model: 'model-b' },
      { provider: 'provider-c', model: 'group/model-c' },
    ],
  }

  it('allows inherited route (provider/model omitted) without allowlist rejection or degradation', () => {
    const routing = { tier: 't2', provider: null, model: null, reasoning_effort: 'high' }
    const withAllowlist = validateRouting(routing, allowlist)
    assert.equal(withAllowlist.ok, true)
    assert.equal(withAllowlist.degraded, false)
    assert.equal(withAllowlist.note, '')
    assert.deepEqual(withAllowlist.routing, routing)

    const withoutAllowlist = validateRouting(routing, { enabled: false, allowedModels: [] })
    assert.equal(withoutAllowlist.ok, true)
    assert.equal(withoutAllowlist.degraded, false)
    assert.equal(withoutAllowlist.note, '')
    assert.deepEqual(withoutAllowlist.routing, routing)
  })

  it('accepts explicit model in allowlist', () => {
    const routing = { tier: 't1', provider: 'provider-b', model: 'model-b', reasoning_effort: 'medium' }
    const result = validateRouting(routing, allowlist)
    assert.equal(result.ok, true)
    assert.equal(result.degraded, false)
    assert.equal(result.note, '')
    assert.deepEqual(result.routing, routing)
  })

  it('whitelist-external provider/model rejected with readable Chinese error and code:model_not_allowed (assert no silent fallback)', () => {
    const rejectedRouting = {
      tier: 't1',
      provider: 'provider-b',
      model: 'model-blocked',
      reasoning_effort: 'medium',
    }
    const result = validateRouting(rejectedRouting, allowlist)

    assert.equal(result.ok, false)
    assert.equal(result.code, 'model_not_allowed')
    assert.match(result.error, /provider-b\/model-blocked/)
    assert.match(result.error, /白名单/)
    assert.match(result.error, /provider-b\/model-b/)

    // Also assert exact matching (case sensitivity)
    const upperRouting = {
      tier: 't1',
      provider: 'Provider-a',
      model: 'model-a',
      reasoning_effort: 'medium',
    }
    const upperResult = validateRouting(upperRouting, allowlist)
    assert.equal(upperResult.ok, false)
    assert.equal(upperResult.code, 'model_not_allowed')
  })

  it('explicit model with enabled:false (or empty allowlist) degrades to inherited session route with non-empty Chinese note', () => {
    const disabledAllowlist = {
      enabled: false,
      allowedModels: [{ provider: 'provider-a', model: 'model-a' }],
    }
    const res1 = validateRouting({ tier: 't2', provider: 'provider-b', model: 'model-b', reasoning_effort: 'high' }, disabledAllowlist)
    assert.equal(res1.ok, true)
    assert.equal(res1.degraded, true)
    assert.ok(res1.note.length > 0, 'note must be non-empty Chinese explanation')
    assert.deepEqual(res1.routing, CONTINUITY_TIERS.t2)
    assert.equal(res1.routing.provider, null)
    assert.equal(res1.routing.model, null)

    const emptyAllowlist = {
      enabled: true,
      allowedModels: [],
    }
    const res2 = validateRouting({ tier: 't1', provider: 'provider-b', model: 'model-b', reasoning_effort: 'medium' }, emptyAllowlist)
    assert.equal(res2.ok, true)
    assert.equal(res2.degraded, true)
    assert.ok(res2.note.length > 0)
    assert.deepEqual(res2.routing, CONTINUITY_TIERS.t1)

    const res3 = validateRouting({ tier: 't1', provider: 'provider-b', model: 'model-b' }, null)
    assert.equal(res3.ok, true)
    assert.equal(res3.degraded, true)
    assert.deepEqual(res3.routing, CONTINUITY_TIERS.t1)
  })
})
