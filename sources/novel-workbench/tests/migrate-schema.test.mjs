import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { migrateSchema, migrateText } from '../../../plugins/novel-workbench/runtime/cli/lib/migrate-schema.mjs'

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'novel-migrate-'))
  mkdirSync(join(root, 'works/demo/canon'), { recursive: true })
  mkdirSync(join(root, 'works/demo/01_novel/events'), { recursive: true })
  mkdirSync(join(root, 'works/demo/.dsh/cache'), { recursive: true })
  mkdirSync(join(root, 'works/orphan'), { recursive: true })
  writeFileSync(join(root, 'works/demo/project.yaml'), 'schema: dsh-novel.project.v2\nproject_id: demo\n')
  writeFileSync(join(root, 'works/demo/canon/book.yaml'), 'schema: dsh-novel.book.v2\ntitle: 演示\n')
  writeFileSync(
    join(root, 'works/demo/01_novel/events/001.md'),
    '---\nschema: dsh-novel.outline-event.v2\nid: ev_1\n---\n\n正文。\n',
  )
  writeFileSync(join(root, 'works/demo/.dsh/cache/ledger.yaml'), 'schema: dsh-novel.story-ledger.v2\n')
  writeFileSync(join(root, 'works/orphan/notes.yaml'), 'schema: dsh-novel.world.v2\n')
  return root
}

test('migrateText rewrites only schema lines and only inside frontmatter', () => {
  const yaml = 'schema: dsh-novel.project.v2\nnote: schema: dsh-novel.book.v2\n'
  const migrated = migrateText(yaml, '.yaml')
  assert.equal(migrated.text, 'schema: novel.project.v2\nnote: schema: dsh-novel.book.v2\n')
  assert.equal(migrated.changes.length, 1)

  const markdown = '---\nschema: dsh-novel.outline-event.v2\n---\nschema: dsh-novel.book.v2\n'
  const frontmatter = migrateText(markdown, '.md')
  assert.equal(frontmatter.text, '---\nschema: novel.outline-event.v2\n---\nschema: dsh-novel.book.v2\n')
})

test('migrateText accepts quoted schema values and keeps their quotes', () => {
  const doubleQuoted = migrateText('schema: "dsh-novel.book.v2"\ntitle: 演示\n', '.yaml')
  assert.equal(doubleQuoted.text, 'schema: "novel.book.v2"\ntitle: 演示\n')
  assert.equal(doubleQuoted.changes.length, 1)
  const singleQuoted = migrateText("schema: 'dsh-novel.book.v2' # 说明\n", '.yaml')
  assert.equal(singleQuoted.text, "schema: 'novel.book.v2' # 说明\n")
})

test('migrateText never rewrites an indented schema line inside a YAML block scalar', () => {
  const yaml = 'premise: |\n  schema: dsh-novel.book.v2\n  schema: dsh-novel.world.v2\n'
  const migrated = migrateText(yaml, '.yaml')
  assert.equal(migrated.text, yaml)
  assert.equal(migrated.changes.length, 0)
})

test('migrateText preserves a leading UTF-8 BOM in YAML and Markdown frontmatter', () => {
  const yaml = migrateText('\uFEFFschema: dsh-novel.book.v2\n', '.yaml')
  assert.equal(yaml.text, '\uFEFFschema: novel.book.v2\n')
  assert.equal(yaml.changes.length, 1)
  const markdown = migrateText('\uFEFF---\nschema: dsh-novel.book.v2\n---\n', '.md')
  assert.equal(markdown.text, '\uFEFF---\nschema: novel.book.v2\n---\n')
  assert.equal(markdown.changes.length, 1)
})

test('dry-run reports the exact file list and writes nothing', () => {
  const root = makeRepo()
  try {
    const before = readFileSync(join(root, 'works/demo/project.yaml'), 'utf8')
    const report = migrateSchema({ root })
    assert.equal(report.mode, 'dry-run')
    assert.equal(report.worksScanned, 1)
    assert.deepEqual(report.skipped, ['works/orphan'])
    assert.deepEqual(report.changes.map((entry) => entry.file).sort(), [
      'works/demo/01_novel/events/001.md',
      'works/demo/canon/book.yaml',
      'works/demo/project.yaml',
    ])
    assert.equal(readFileSync(join(root, 'works/demo/project.yaml'), 'utf8'), before)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('apply upgrades legacy ids, skips caches, and is idempotent on a second run', () => {
  const root = makeRepo()
  try {
    const applied = migrateSchema({ root, apply: true })
    assert.equal(applied.mode, 'apply')
    assert.equal(applied.filesChanged, 3)
    assert.match(readFileSync(join(root, 'works/demo/project.yaml'), 'utf8'), /^schema: novel\.project\.v2$/m)
    assert.match(readFileSync(join(root, 'works/demo/canon/book.yaml'), 'utf8'), /^schema: novel\.book\.v2$/m)
    assert.match(
      readFileSync(join(root, 'works/demo/01_novel/events/001.md'), 'utf8'),
      /^schema: novel\.outline-event\.v2$/m,
    )
    assert.match(
      readFileSync(join(root, 'works/demo/.dsh/cache/ledger.yaml'), 'utf8'),
      /^schema: dsh-novel\.story-ledger\.v2$/m,
      'cache directories are never rewritten',
    )

    const second = migrateSchema({ root, apply: true })
    assert.equal(second.filesChanged, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a directory without works/ is refused with a stable error code', () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-migrate-empty-'))
  try {
    assert.throws(
      () => migrateSchema({ root }),
      (error) => error.code === 'not_novel_works_workspace',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
