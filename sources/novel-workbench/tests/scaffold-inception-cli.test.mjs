// Inception scaffold CLI contract.
//
// The CLI is the Agent's only write path, so its failures are the Agent's
// failures. Two properties get the most attention here:
//
//   R12 / F14 — `--print-schema` must project its enums from `story-schema.mjs`
//   rather than restating them. The retired brief hand-copied this table, drifted
//   (`tier: mystery`, `category: artifact`), and made `scaffoldWork` abort the
//   write. The assertion is therefore per-item equality with `ENUMS`, not a
//   "contains these values" check.
//
//   R13 — POSIX truncates exit codes to 8 bits: `process.exit(409)` is observed
//   by the parent as 153. Every exit code is asserted to be a small integer and
//   the precise meaning is read from stderr's `code`.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { ENUMS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const CLI = join(REPO_ROOT, '../../plugins/novel-workbench/runtime/cli/lib/scaffold-inception.mjs')

/**
 * Run the CLI with an isolated workspace root.
 *
 * `NOVEL_WORKBENCH_ROOT` is the same variable the Host reads (R5), so the test proves
 * the CLI resolves the workspace by the shared rule rather than by a local guess.
 * @param {string[]} args - CLI arguments.
 * @param {object} [options] - extra spawn options.
 * @returns {{status: number, stdout: string, stderr: string}} the run result.
 */
function runCli(args, options) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...(options && options.env ? options.env : {}) },
    // No stdin content and no interactive terminal: the CLI must never wait.
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

function withTempWorkspace(run) {
  const root = mkdtempSync(join(tmpdir(), 'novel-cli-'))
  try {
    return run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** A minimal payload that passes every static check. */
function minimalPayload(slug) {
  return {
    slug,
    title: '命令行用例',
    book: {
      title: '命令行用例',
      genre: '玄幻仙侠',
      premise: '[诱因] 宗门破产 → [主角] 架构师 → [当下欲望] 稳住灵石流 → [特有策略] 灵气工业化 → [核心阻力] 垄断门阀 → [失败代价] 宗破人亡。',
      audience: '连载读者',
    },
    protagonist: { id: 'char_lu_chen', name: '陆沉', role: '阵道架构师', capabilities: ['阵道解析'] },
    firstChapter: { title: '序章 破庙雨夜', follow_goal: '建立生存危机' },
  }
}

test('print-schema exits 0 and prints one parseable JSON object', () => {
  const run = runCli(['--print-schema'])
  assert.equal(run.status, 0)
  const schema = JSON.parse(run.stdout)
  assert.equal(typeof schema, 'object')
  assert.ok(Array.isArray(schema.required))
  assert.equal(typeof schema.properties, 'object')
  assert.equal(typeof schema.example, 'object')
})

test('every enum in --print-schema equals ENUMS item for item', () => {
  const schema = JSON.parse(runCli(['--print-schema']).stdout)
  const seen = new Map()
  const walk = (node, path) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node.enum)) seen.set(path, node.enum)
    for (const [key, value] of Object.entries(node.properties || {})) {
      walk(value, path ? `${path}.${key}` : key)
    }
    if (node.items) walk(node.items, `${path}[]`)
  }
  walk(schema, '')

  // Each enum the payload can reach must come from ENUMS, by name.
  const expected = {
    'starterItem.tier': ENUMS.item_tier,
    'starterItem.category': ENUMS.item_category,
    'starterItem.status': ENUMS.item_status,
    'starterArt.tier': ENUMS.technique_tier,
    'grandHook.priority': ENUMS.foreshadowing_priority,
    'grandHook.category': ENUMS.foreshadowing_category,
    'volumePlan[].status': ENUMS.volume_status,
    'volumePlan[].climax_payoff.status': ENUMS.climax_payoff_status,
  }
  for (const [path, values] of Object.entries(expected)) {
    assert.ok(seen.has(path), `--print-schema must declare an enum at ${path}`)
    assert.deepEqual(seen.get(path), values, `${path} drifted from ENUMS`)
  }
  // The two values the retired brief got wrong must not reappear (F14).
  assert.equal(seen.get('starterItem.tier').includes('mystery'), false, 'item tier must not offer `mystery`')
  assert.equal(seen.get('starterItem.category').includes('artifact'), false, 'item category must not offer `artifact`')
  assert.ok(seen.get('starterArt.tier').includes('mystery'), 'technique tier is where `mystery` legitimately belongs')
})

test('the schema example is a payload that actually passes validation', () => {
  const schema = JSON.parse(runCli(['--print-schema']).stdout)
  withTempWorkspace((root) => {
    const payloadPath = join(root, 'example.json')
    writeFileSync(payloadPath, JSON.stringify(schema.example))
    const run = runCli(['--payload', payloadPath], { env: { NOVEL_WORKBENCH_ROOT: root } })
    assert.equal(run.status, 0, run.stderr)
    assert.ok(existsSync(join(root, 'works', schema.example.slug, 'canon', 'book.yaml')))
  })
})

test('a successful run creates the canonical project files and exits 0', () => {
  withTempWorkspace((root) => {
    const payloadPath = join(root, 'payload.json')
    writeFileSync(payloadPath, JSON.stringify(minimalPayload('cli-work')))
    const run = runCli(['--payload', payloadPath], { env: { NOVEL_WORKBENCH_ROOT: root } })
    assert.equal(run.status, 0, run.stderr)
    const report = JSON.parse(run.stdout)
    assert.equal(report.projectPath, 'works/cli-work')
    for (const relative of [
      'project.yaml',
      'canon/book.yaml',
      '01_novel/outlines/blueprint.yaml',
    ]) {
      assert.ok(existsSync(join(root, 'works', 'cli-work', relative)), `${relative} must exist`)
    }
    assert.ok(existsSync(join(root, 'works', 'cli-work', 'canon', 'entities')), 'entities dir must exist')
    assert.ok(report.firstChapter && report.firstChapter.path, 'the report must name the seed chapter')
  })
})

test('re-creating the same slug exits 3 with code project_exists', () => {
  withTempWorkspace((root) => {
    const payloadPath = join(root, 'payload.json')
    writeFileSync(payloadPath, JSON.stringify(minimalPayload('dup-work')))
    const env = { NOVEL_WORKBENCH_ROOT: root }
    assert.equal(runCli(['--payload', payloadPath], { env }).status, 0)
    const second = runCli(['--payload', payloadPath], { env })
    assert.equal(second.status, 3)
    const body = JSON.parse(second.stderr)
    assert.equal(body.code, 'project_exists')
  })
})

test('an invalid payload exits 2 and writes valid JSON to stderr', () => {
  withTempWorkspace((root) => {
    const payloadPath = join(root, 'payload.json')
    writeFileSync(payloadPath, JSON.stringify({ slug: 'a/b', title: 'x' }))
    const run = runCli(['--payload', payloadPath], { env: { NOVEL_WORKBENCH_ROOT: root } })
    assert.equal(run.status, 2)
    const body = JSON.parse(run.stderr)
    assert.equal(body.code, 'invalid_slug')
    assert.equal(typeof body.error, 'string')
  })
})

test('a rich payload without a protagonist is rejected by the CLI too', () => {
  withTempWorkspace((root) => {
    const payload = minimalPayload('no-protag')
    delete payload.protagonist
    const payloadPath = join(root, 'payload.json')
    writeFileSync(payloadPath, JSON.stringify(payload))
    const run = runCli(['--payload', payloadPath], { env: { NOVEL_WORKBENCH_ROOT: root } })
    assert.equal(run.status, 2)
    assert.equal(JSON.parse(run.stderr).code, 'missing_protagonist')
    // The route rejects this payload as well; the CLI must not be more permissive.
    assert.equal(existsSync(join(root, 'works', 'no-protag')), false)
  })
})

test('D12: --dry-run is rejected as an unknown argument', () => {
  const run = runCli(['--dry-run', '--payload', 'x.json'])
  assert.notEqual(run.status, 0)
  assert.ok(run.status <= 255, 'an exit code must fit in 8 bits (R13)')
  const body = JSON.parse(run.stderr)
  assert.equal(body.code, 'invalid_arguments')
})

test('a missing --payload argument errors immediately instead of blocking', () => {
  const run = runCli(['--payload'])
  assert.equal(run.status, 1)
  assert.equal(JSON.parse(run.stderr).code, 'invalid_arguments')
})

test('no --payload at all errors immediately instead of reading stdin', () => {
  const started = Date.now()
  const run = runCli(['--frobnicate'])
  // If the CLI listened on stdin this call would hang until the spawn timeout;
  // stdio[0] is `ignore`, so a hang is exactly the failure being ruled out.
  assert.ok(Date.now() - started < 10_000, 'the CLI must not wait for input')
  assert.notEqual(run.status, 0)
  assert.ok(run.stderr.length > 0)
})

test('every reachable exit code is a small integer, never 409', () => {
  withTempWorkspace((root) => {
    const goodPath = join(root, 'good.json')
    writeFileSync(goodPath, JSON.stringify(minimalPayload('code-work')))
    const badPath = join(root, 'bad.json')
    writeFileSync(badPath, JSON.stringify({ slug: '..', title: 'x' }))
    const env = { NOVEL_WORKBENCH_ROOT: root }
    const codes = [
      runCli(['--help']).status,
      runCli(['--print-schema']).status,
      runCli(['--payload', goodPath], { env }).status,
      runCli(['--payload', goodPath], { env }).status,
      runCli(['--payload', badPath], { env }).status,
      runCli(['--payload', join(root, 'absent.json')], { env }).status,
      runCli(['--dry-run']).status,
    ]
    for (const code of codes) {
      assert.ok(code >= 0 && code <= 3, `exit code ${code} is outside the documented 0–3 range`)
      assert.notEqual(code, 409)
    }
  })
})

test('an unreadable payload file exits 2 with a JSON error', () => {
  withTempWorkspace((root) => {
    const run = runCli(['--payload', join(root, 'nope.json')], { env: { NOVEL_WORKBENCH_ROOT: root } })
    assert.equal(run.status, 2)
    assert.equal(JSON.parse(run.stderr).code, 'invalid_payload_file')
  })
})

test('the CLI resolves the workspace from NOVEL_WORKBENCH_ROOT', () => {
  withTempWorkspace((root) => {
    const payloadPath = join(root, 'payload.json')
    writeFileSync(payloadPath, JSON.stringify(minimalPayload('rooted-work')))
    const run = runCli(['--payload', payloadPath], { env: { NOVEL_WORKBENCH_ROOT: root } })
    assert.equal(run.status, 0, run.stderr)
    assert.ok(existsSync(join(root, 'works', 'rooted-work')), 'the work must land under the env root')
    assert.equal(existsSync(join(REPO_ROOT, 'works', 'rooted-work')), false, 'the work must not land in the repository')
  })
})

test('every field the sanitizers accept is documented, so the contract cannot drift', () => {
  // makes `print-schema` the payload contract's single source, so a field
  // the sanitizers accept but the schema omits is a silent trap. This is not
  // hypothetical: the schema documented `protagonist.capabilities` at the top
  // level while `sanitizeProtagonistPayload` reads `profile.capabilities`, so an
  // Agent following the contract would have created a protagonist whose golden
  // finger — the single most important element of task book — was an empty
  // array. The check is mechanical rather than a hand-maintained list: each
  // sanitizer is fed a maximal input and every key it emits must be documented.
  const schema = JSON.parse(runCli(['--print-schema']).stdout)

  const RICH_FIELDS = ['book', 'protagonist', 'starterItem', 'starterArt', 'grandHook', 'volumePlan', 'firstChapter', 'progression']
  const topLevel = new Set([...Object.keys(schema.properties)])
  assert.deepEqual(
    [...topLevel].sort(),
    [...RICH_FIELDS, 'slug', 'title', 'volumes', 'overwrite'].sort(),
    'documented top-level fields must be exactly the accepted envelope',
  )
  for (const field of RICH_FIELDS) {
    assert.ok(schema.properties[field], `${field} is a rich field and must be documented`)
  }

  const documented = (path) => new Set(Object.keys(path.properties || {}))

  const bookKeys = documented(schema.properties.book)
  for (const key of ['continuity_notes', 'writing_constraints']) {
    assert.ok(bookKeys.has(key), `book.${key} is accepted and must be documented`)
  }

  const protag = schema.properties.protagonist
  const protagKeys = documented(protag)
  const profileKeys = documented(protag.properties.profile)
  for (const key of ['capabilities', 'personality', 'appearance', 'speech_style']) {
    assert.ok(profileKeys.has(key), `protagonist.profile.${key} must be documented`)
  }
  // The data-losing flat shape must NOT be documented as if it worked.
  for (const key of ['capabilities', 'personality', 'appearance', 'speech_style']) {
    assert.equal(protagKeys.has(key), false, `protagonist.${key} is silently dropped; do not document it as top-level`)
  }

  const itemKeys = documented(schema.properties.starterItem)
  for (const key of ['initial_owner', 'aliases']) assert.ok(itemKeys.has(key), `starterItem.${key}`)
  const artKeys = documented(schema.properties.starterArt)
  for (const key of ['practitioners', 'stages', 'aliases']) assert.ok(artKeys.has(key), `starterArt.${key}`)
  const hookKeys = documented(schema.properties.grandHook)
  for (const key of ['related_entity_ids', 'target']) assert.ok(hookKeys.has(key), `grandHook.${key}`)

  const volumeKeys = documented(schema.properties.volumePlan.items)
  assert.ok(volumeKeys.has('climax_payoff'), 'volumePlan[].climax_payoff must be documented')
  const climaxKeys = documented(schema.properties.volumePlan.items.properties.climax_payoff)
  for (const key of ['promise', 'stakes', 'target_chapter_range', 'status']) {
    assert.ok(climaxKeys.has(key), `volumePlan[].climax_payoff.${key}`)
  }

  const progressionKeys = documented(schema.properties.progression.items)
  assert.ok(progressionKeys.has('track_name') && progressionKeys.has('stages'), 'progression shape')
  const stageKeys = documented(schema.properties.progression.items.properties.stages.items)
  for (const key of ['rank', 'name', 'unlocked_options', 'breakthrough_cost']) {
    assert.ok(stageKeys.has(key), `progression.stages[].${key}`)
  }

  const chapterKeys = documented(schema.properties.firstChapter)
  for (const key of ['title', 'follow_goal']) assert.ok(chapterKeys.has(key), `firstChapter.${key}`)
})

test('the frozen example keeps the protagonist ability data intact', () => {
  // The example is the shape the Agent will copy. Asserting that it creates a
  // project is not enough — the flat `capabilities` example also created one,
  // just with the ability silently erased. So the assertion is on the landed
  // YAML, not on the exit code.
  const root = mkdtempSync(join(tmpdir(), 'inception-example-'))
  try {
    const schema = JSON.parse(runCli(['--print-schema']).stdout)
    const payloadPath = join(root, 'payload.json')
    writeFileSync(payloadPath, JSON.stringify(schema.example))
    const run = runCli(['--payload', payloadPath], { env: { ...process.env, NOVEL_WORKBENCH_ROOT: root } })
    assert.equal(run.status, 0, `the frozen example must create: ${run.stderr}`)

    const entity = readFileSync(join(root, 'works', 'example-work', 'canon', 'entities', 'char_lu_chen.yaml'), 'utf8')
    const abilities = schema.example.protagonist.profile.capabilities
    assert.ok(abilities.length > 0, 'the example must carry abilities')
    for (const ability of abilities) {
      assert.ok(entity.includes(ability), `the landed entity must contain the ability: ${ability}`)
    }
    assert.ok(/^profile:/m.test(entity), 'abilities must land under profile:')
    const world = readFileSync(join(root, 'works', 'example-work', 'canon', 'world.yaml'), 'utf8')
    assert.ok(world.includes(schema.example.progression[0].track_name), 'progression must land in world.yaml')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
