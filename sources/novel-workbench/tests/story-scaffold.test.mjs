/**
 * Greenfield scaffold tests ("脚手架断言").
 *
 * The contract is behavioural: create from zero, then assert the product passes
 * its own V2 validation without a human touching it.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { PATHS, SCHEMA_IDS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import { validateRecord } from '../../../plugins/novel-workbench/runtime/core/src/story-validate.mjs'
import { parseYaml } from '../../../plugins/novel-workbench/runtime/core/src/story-yaml.mjs'
import { allocateChapterId } from '../../../plugins/novel-workbench/runtime/core/src/story-chapters.mjs'
import {
  chapterFileName,
  chapterIdForOrdinal,
  safeScaffoldPath,
  sanitizeTitleForFileName,
  scaffoldWork,
} from '../../../plugins/novel-workbench/runtime/core/src/story-scaffold.mjs'

function withTempWorkspace(run) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-scaffold-'))
  try {
    return run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function readYamlFile(root, relativePath) {
  const parsed = parseYaml(readFileSync(join(root, relativePath), 'utf8'))
  assert.equal(parsed.ok, true, `${relativePath} must be valid YAML: ${JSON.stringify(parsed.errors)}`)
  return parsed.value
}

test('scaffold produces the full skeleton and a green V2 validation', () => {
  withTempWorkspace((root) => {
    const report = scaffoldWork({ workspaceRoot: root, slug: 'demo-work', title: '示例作品' })
    const projectPath = 'works/demo-work'

    assert.equal(report.projectPath, projectPath)
    for (const relativePath of [
      PATHS.project,
      PATHS.book,
      PATHS.world,
      PATHS.relations,
      PATHS.blueprint,
      PATHS.voiceBindings,
      PATHS.screenplayPlan,
      PATHS.productionReadme,
    ]) {
      assert.equal(existsSync(join(root, projectPath, relativePath)), true, `${relativePath} must exist`)
    }
    // Empty directories the plan requires.
    for (const dir of ['canon/entities', 'canon/foreshadowing', '02_screenplay/episodes', '.novel-workbench/cache']) {
      assert.equal(existsSync(join(root, projectPath, dir)), true, `${dir} must exist`)
    }
    // The assembly area for un-split prose is gone. Prose lives one file per
    // event under `01_novel/events/`, and a unit's continuous text is joined on
    // demand, so there is nothing to gather here. The directory must NOT come
    // back — prose belongs in the event files, not in a second copy.
    assert.equal(existsSync(join(root, projectPath, '01_novel/drafts')), false, '01_novel/drafts must not exist')
    assert.equal(existsSync(join(root, projectPath, PATHS.historyDir)), true, '.novel-workbench/history must exist')
    // No centralised alias file.
    assert.equal(existsSync(join(root, projectPath, 'canon/entity_aliases.yaml')), false)

    // Every YAML passes its own Spec validation with zero errors.
    const checks = [
      ['project', readYamlFile(root, `${projectPath}/${PATHS.project}`)],
      ['book', readYamlFile(root, `${projectPath}/${PATHS.book}`)],
      ['world', readYamlFile(root, `${projectPath}/${PATHS.world}`)],
      ['relations', readYamlFile(root, `${projectPath}/${PATHS.relations}`)],
      ['blueprint', readYamlFile(root, `${projectPath}/${PATHS.blueprint}`)],
    ]
    for (const [spec, value] of checks) {
      const issues = validateRecord(spec, value)
      assert.deepEqual(issues.filter((i) => i.severity === 'error'), [], `${spec} must have no errors: ${JSON.stringify(issues)}`)
    }
    assert.equal(checks[0][1].schema, SCHEMA_IDS.project)
    assert.equal(checks[0][1].title, undefined, 'project.yaml must not carry title (R12 G3)')
    assert.equal(checks[1][1].title, '示例作品')
  })
})

test('scaffold defaults to Flat mode: volumes [] and volume_id null', () => {
  withTempWorkspace((root) => {
    const report = scaffoldWork({ workspaceRoot: root, slug: 'flat-work' })
    assert.deepEqual(report.volumes, [])
    assert.equal(report.firstChapter.volumeId, null)
    assert.equal(report.firstChapter.id, 'chapter_001')
    assert.equal(report.firstChapter.ordinal, 1)

    const blueprint = readYamlFile(root, 'works/flat-work/' + PATHS.blueprint)
    assert.deepEqual(blueprint.volumes, [])
  })
})

test('the scaffold writes no seed chapter and leaves 01_novel/chapters empty', () => {
  withTempWorkspace((root) => {
    scaffoldWork({ workspaceRoot: root, slug: 'seed-work' })
    const chaptersDir = join(root, 'works/seed-work/01_novel/chapters')
    assert.equal(existsSync(chaptersDir), true, 'the chapters skeleton directory is kept')
    assert.deepEqual(readdirSync(chaptersDir), [], 'no empty seed chapter file is generated')
    assert.equal(
      existsSync(join(chaptersDir, 'chapter_001_序章.md')),
      false,
      'the retired seed chapter must not be written',
    )
  })
})

test('scaffold is idempotent once past the overwrite gate: fills gaps, never clobbers', () => {
  withTempWorkspace((root) => {
    const first = scaffoldWork({ workspaceRoot: root, slug: 'idem-work', title: '甲' })
    assert.ok(first.created.length > 0)

    // An author edit must survive a re-run.
    const bookRelative = 'works/idem-work/' + PATHS.book
    const edited = readFileSync(join(root, bookRelative), 'utf8').replace('title: 甲', 'title: 乙改过')
    writeFileSync(join(root, bookRelative), edited, 'utf8')

    // gates the re-run; assertion 6 governs what it then does.
    const second = scaffoldWork({ workspaceRoot: root, slug: 'idem-work', title: '甲', overwrite: true })
    assert.deepEqual(second.created, [], 'nothing may be created on a re-run')
    assert.ok(second.skipped.length > 0, 'existing files must be reported as skipped')
    assert.equal(readFileSync(join(root, bookRelative), 'utf8'), edited, 'the author edit must be intact')
  })
})

test('scaffold fills a missing file without disturbing the others', () => {
  withTempWorkspace((root) => {
    scaffoldWork({ workspaceRoot: root, slug: 'gap-work', title: '甲' })
    const worldRelative = 'works/gap-work/' + PATHS.world
    const bookRelative = 'works/gap-work/' + PATHS.book
    const editedBook = readFileSync(join(root, bookRelative), 'utf8').replace('title: 甲', 'title: 乙改过')
    writeFileSync(join(root, bookRelative), editedBook, 'utf8')
    rmSync(join(root, worldRelative))

    const report = scaffoldWork({ workspaceRoot: root, slug: 'gap-work', title: '甲', overwrite: true })
    assert.deepEqual(report.created, ['works/gap-work/' + PATHS.world], 'only the missing file is recreated')
    assert.equal(existsSync(join(root, worldRelative)), true)
    assert.equal(readFileSync(join(root, bookRelative), 'utf8'), editedBook, 'the surviving edit stays intact')
  })
})

test('scaffold refuses to re-initialise a non-empty project.yaml unless overwrite is set', () => {
  withTempWorkspace((root) => {
    scaffoldWork({ workspaceRoot: root, slug: 'guard-work' })
    assert.throws(
      () => scaffoldWork({ workspaceRoot: root, slug: 'guard-work' }),
      /already exists and is not empty/,
    )
    // An explicit overwrite flag is allowed and still refuses to clobber files.
    const reported = scaffoldWork({ workspaceRoot: root, slug: 'guard-work', overwrite: true })
    assert.deepEqual(reported.created, [])
  })
})

test('scaffold refuses to write outside the workspace root', () => {
  withTempWorkspace((root) => {
    assert.throws(() => scaffoldWork({ workspaceRoot: root, slug: '../escape' }), /invalid path/)
    assert.throws(() => scaffoldWork({ workspaceRoot: root, slug: '/absolute' }), /invalid path/)
    assert.throws(() => scaffoldWork({ workspaceRoot: root, slug: 'a/../b' }), /invalid path/)
    assert.throws(() => safeScaffoldPath(root, 'works/../../etc/passwd'), /invalid path/)
  })
})

test('--volumes preset creates the requested volumes, active first then planned', () => {
  withTempWorkspace((root) => {
    const report = scaffoldWork({ workspaceRoot: root, slug: 'multi-work', volumes: 3 })
    assert.equal(report.volumes.length, 3)
    assert.equal(report.firstChapter.volumeId, 'vol_part_1')

    const blueprint = readYamlFile(root, 'works/multi-work/' + PATHS.blueprint)
    assert.equal(blueprint.volumes.length, 3)
    assert.deepEqual(blueprint.volumes.map((v) => v.id), ['vol_part_1', 'vol_part_2', 'vol_part_3'])
    assert.deepEqual(blueprint.volumes.map((v) => v.order), [1, 2, 3])
    // the first volume is `active`; later outline-only volumes are `planned`.
    assert.deepEqual(blueprint.volumes.map((v) => v.status), ['active', 'planned', 'planned'])
    assert.deepEqual(validateRecord('blueprint', blueprint).filter((i) => i.severity === 'error'), [])

    assert.deepEqual(readdirSync(join(root, 'works/multi-work/01_novel/chapters')), [], 'no seed chapter is generated')
  })
})

test('chapter file naming uses the immutable id prefix and never doubles it', () => {
  assert.equal(chapterIdForOrdinal(1), 'chapter_001')
  assert.equal(chapterIdForOrdinal(42), 'chapter_042')
  assert.equal(chapterFileName('chapter_001', '序章'), 'chapter_001_序章.md')
  assert.equal(chapterFileName(chapterIdForOrdinal(7), '高楼新令'), 'chapter_007_高楼新令.md')
  // Path-hostile characters (including the macOS-meaningful colon) are stripped.
  assert.equal(sanitizeTitleForFileName('a/b:c*d?e"f<g>h|i'), 'a_b_c_d_e_f_g_h_i')
  assert.equal(sanitizeTitleForFileName('   '), 'untitled')
})

test('the scaffold does not consume chapter_001 or create an allocation log', () => {
  withTempWorkspace((root) => {
    scaffoldWork({ workspaceRoot: root, slug: 'alloc-work' })
    const logPath = join(root, 'works/alloc-work/.novel-workbench/history/chapter-allocations.jsonl')
    assert.equal(existsSync(logPath), false, 'no allocation is recorded for a chapter that was not written')

    // The first chapter actually created later still receives chapter_001.
    const next = allocateChapterId({ aliveIds: [], allocationHistory: [] })
    assert.equal(next.id, 'chapter_001', 'no seed id was consumed')
  })
})

test('the generated project_id is stable and matches the namespace', () => {
  withTempWorkspace((root) => {
    const report = scaffoldWork({ workspaceRoot: root, slug: 'id-work' })
    assert.match(report.projectId, /^project_[0-9a-f]{8}$/)
    const project = readYamlFile(root, 'works/id-work/' + PATHS.project)
    assert.equal(project.project_id, report.projectId)
    assert.deepEqual(validateRecord('project', project).filter((i) => i.severity === 'error'), [])

    // A second work gets its own identifier.
    const other = scaffoldWork({ workspaceRoot: root, slug: 'id-work-2' })
    assert.notEqual(other.projectId, report.projectId)
  })
})

test('voice bindings are valid YAML (not JSON) as requires', () => {
  withTempWorkspace((root) => {
    scaffoldWork({ workspaceRoot: root, slug: 'voices-work' })
    const text = readFileSync(join(root, 'works/voices-work/' + PATHS.voiceBindings), 'utf8')
    assert.equal(text.trimStart().startsWith('{'), false, 'bindings.yaml must not be a JSON blob')
    const parsed = parseYaml(text)
    assert.equal(parsed.ok, true)
    assert.deepEqual(parsed.value.characters, [])
  })
})

test('the ignore rules version the audit trail and ignore only the cache', () => {
  // `.novel-workbench/cache/` is a deletable, rebuildable cache. `.novel-workbench/history/` is a
  // controlled audit record and must stay under version control, so the entry
  // has to name the cache directory rather than all of `.dsh/`. Losing this
  // distinction would silently drop the chapter-allocation watermark that makes
  // "a deleted chapter id is never reused" enforceable.
  const root = resolve(import.meta.dirname, '..', '..', '..')
  const ignore = readFileSync(join(root, '.gitignore'), 'utf8')
  const entries = ignore
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))

  // The contents are excluded rather than the directory, because git will not
  // re-include a file whose parent directory is excluded — and `cache/zhuque/` IS
  // re-included: a verdict costs allowance that cannot be bought, so it must survive
  // a change of machine, unlike the ledger sitting beside it.
  assert.ok(entries.includes('**/.novel-workbench/cache/*'), '.gitignore must ignore the cache under every work')
  assert.ok(entries.includes('!**/.novel-workbench/cache/zhuque/'), 'the Zhuque verdicts must be re-included')
  assert.ok(entries.includes('!**/.novel-workbench/cache/zhuque/**'), 'the verdict files must be re-included, not just the directory')
  assert.ok(entries.includes('/.novel-workbench/'), 'this repository must ignore only its own runtime directory, never a work\'s versioned history')
  assert.equal(entries.includes('.dsh/'), false, 'ignoring all of .dsh/ would drop the versioned history')
})

test('the ignore rules keep the ledger out while letting a verdict in', () => {
  // The negation only works if the exclusion targets the directory's contents. An
  // earlier form excluded `**/.novel-workbench/cache/` — the directory itself — and git refuses to
  // descend into an excluded directory at all, so no negation below it can ever match.
  // `git check-ignore` is the only authority on this; the pattern text alone looks
  // correct either way.
  const root = mkdtempSync(join(tmpdir(), 'novel-ignore-rules-'))
  const ignored = (rel) => {
    try {
      execFileSync('git', ['check-ignore', '-q', rel], { cwd: root, stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  }
  try {
    execFileSync('git', ['init', '-q'], { cwd: root })
    writeFileSync(join(root, '.gitignore'), [
      '**/.novel-workbench/cache/*',
      '!**/.novel-workbench/cache/zhuque/',
      '!**/.novel-workbench/cache/zhuque/**',
      '',
    ].join('\n'))
    assert.equal(ignored('works/demo-novel/.novel-workbench/cache/story-ledger.v2.json'), true, 'the ledger stays out of git')
    assert.equal(ignored('works/demo-novel/.novel-workbench/cache/zhuque/unit_v01_u01__001.json'), false, 'a verdict is versioned')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a scaffolded work creates a versioned.novel-workbench/history next to the cache', () => {
  withTempWorkspace((root) => {
    scaffoldWork({ workspaceRoot: root, slug: 'novel-work' })
    assert.equal(existsSync(join(root, 'works/novel-work/.novel-workbench/cache')), true)
    assert.equal(existsSync(join(root, 'works/novel-work/.novel-workbench/history')), true)
    // The history directory carries its own explanation of the split.
    const readme = readFileSync(join(root, 'works/novel-work/.novel-workbench/history/README.md'), 'utf8')
    assert.match(readme, /\.novel-workbench\/cache\//)
    assert.match(readme, /版本控制|纳入/)
  })
})
