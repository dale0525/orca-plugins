/**
 * Schema dual-read / single-write contract.
 *
 * Historical works carry `dsh-novel.<rest>` ids; new writes must only emit
 * `novel.<rest>`. Readers normalize the legacy prefix so an existing repository
 * opens, indexes and validates without a single `schema_id_invalid`.
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  SCHEMA_IDS,
  isEquivalentSchemaId,
  normalizeSchemaId,
} from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import { validateRecord } from '../../../plugins/novel-workbench/runtime/core/src/story-validate.mjs'
import { buildChapterFrontmatter } from '../../../plugins/novel-workbench/runtime/core/src/story-chapters.mjs'
import { scaffoldWork } from '../../../plugins/novel-workbench/runtime/core/src/story-scaffold.mjs'
import { loadWork } from '../../../plugins/novel-workbench/runtime/core/src/story-index-v2.mjs'
import { buildStoryIndex } from '../../../plugins/novel-workbench/runtime/core/src/story-index.mjs'
import { parseDocumentFrontmatter, parseYaml } from '../../../plugins/novel-workbench/runtime/core/src/story-yaml.mjs'
import { createNovelCore } from '../../../plugins/novel-workbench/runtime/core/src/novel-http-core.mjs'
import { prepareChapterSave, prepareYamlSave } from '../../../plugins/novel-workbench/runtime/core/src/story-save.mjs'

const FIXTURE_ROOT = resolve(import.meta.dirname, 'fixtures')
const LEGACY_PROJECT_PATH = 'works/demo-novel'

function writeLegacyWork(root, ordinals = [1, 2]) {
  const work = join(root, 'works', 'demo')
  mkdirSync(join(work, '01_novel', 'chapters'), { recursive: true })
  mkdirSync(join(work, '01_novel', 'outlines'), { recursive: true })
  mkdirSync(join(work, 'canon'), { recursive: true })
  writeFileSync(join(work, 'project.yaml'), [
    'schema: dsh-novel.project.v2',
    'project_id: "works/demo"',
    'current_stage: "01_novel"',
  ].join('\n') + '\n')
  writeFileSync(join(work, 'canon', 'book.yaml'), 'schema: dsh-novel.book.v2\ntitle: "旧作"\n')
  writeFileSync(join(work, 'canon', 'world.yaml'), 'schema: dsh-novel.world.v2\nrules: []\n')
  writeFileSync(join(work, 'canon', 'relations.yaml'), 'schema: dsh-novel.relations.v2\nrelations: []\n')
  writeFileSync(join(work, '01_novel', 'outlines', 'blueprint.yaml'), 'schema: dsh-novel.blueprint.v2\nvolumes: []\n')
  ordinals.forEach((ordinal, index) => {
    const suffix = String(ordinal).padStart(3, '0')
    writeFileSync(join(work, '01_novel', 'chapters', `chapter_${suffix}_第${index + 1}章.md`), [
      '---',
      'schema: dsh-novel.chapter.v2',
      `id: chapter_${suffix}`,
      `ordinal: ${ordinal}`,
      'volume_id: null',
      `title: "第${index + 1}章"`,
      'word_count: 4',
      'summary: "摘要。"',
      'summary_status: empty',
      'story_events:',
      '  entities_active: []',
      '  open_threads: []',
      '  foreshadowing: []',
      '---',
      '',
      '旧正文。',
      '',
    ].join('\n'))
  })
  return work
}

function responseCapture() {
  const chunks = []
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) { this.statusCode = status; this.headers = headers },
    write(chunk) { chunks.push(Buffer.from(chunk)) },
    end(chunk) {
      if (chunk) chunks.push(Buffer.from(chunk))
      this.body = Buffer.concat(chunks).toString('utf8')
    },
  }
}

async function call(handler, method, url, value) {
  const payload = Buffer.from(JSON.stringify(value ?? {}))
  const req = {
    method,
    url,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { yield payload },
  }
  const res = responseCapture()
  await handler(req, res)
  return { status: res.statusCode, json: res.body === '' ? null : JSON.parse(res.body) }
}

test('normalizeSchemaId maps only the historical prefix and leaves everything else alone', () => {
  assert.equal(normalizeSchemaId('dsh-novel.project.v2'), 'novel.project.v2')
  assert.equal(normalizeSchemaId('dsh-novel.entity.character.v2'), 'novel.entity.character.v2')
  assert.equal(normalizeSchemaId('novel.project.v2'), 'novel.project.v2')
  assert.equal(normalizeSchemaId('other.project.v2'), 'other.project.v2')
  assert.equal(normalizeSchemaId(null), null)
  assert.equal(normalizeSchemaId(undefined), undefined)
})

test('isEquivalentSchemaId treats the legacy id as the canonical id', () => {
  assert.equal(isEquivalentSchemaId('dsh-novel.project.v2', 'novel.project.v2'), true)
  assert.equal(isEquivalentSchemaId('novel.project.v2', 'dsh-novel.project.v2'), true)
  assert.equal(isEquivalentSchemaId('dsh-novel.project.v2', 'novel.book.v2'), false)
})

test('validateRecord accepts a legacy project record without schema_id_invalid', () => {
  const parsed = parseYaml(readFileSync(join(FIXTURE_ROOT, LEGACY_PROJECT_PATH, 'project.yaml'), 'utf8'))
  assert.equal(parsed.ok, true)
  assert.match(parsed.value.schema, /^dsh-novel\./)
  const issues = validateRecord('project', parsed.value)
  assert.equal(issues.filter((issue) => issue.code === 'schema_id_invalid').length, 0)
})

test('loadWork and buildStoryIndex read a legacy work with zero schema errors', async () => {
  const loaded = await loadWork({
    absoluteProject: join(FIXTURE_ROOT, LEGACY_PROJECT_PATH),
    projectPath: LEGACY_PROJECT_PATH,
  })
  assert.equal(loaded.issues.filter((issue) => issue.code === 'schema_id_invalid').length, 0)
  assert.ok(loaded.snapshot.project, 'the legacy project must load')

  const index = await buildStoryIndex({ workspaceRoot: FIXTURE_ROOT, projectPath: LEGACY_PROJECT_PATH })
  assert.ok(index && typeof index === 'object')
})

test('every write path emits novel.* ids, never the legacy prefix', () => {
  const chapter = buildChapterFrontmatter({ id: 'ch_v01_001', ordinal: 1, title: '第一章' })
  assert.equal(chapter.schema, SCHEMA_IDS.chapter)
  assert.equal(chapter.schema.startsWith('novel.'), true)

  const root = mkdtempSync(join(tmpdir(), 'novel-schema-write-'))
  try {
    scaffoldWork({ workspaceRoot: root, slug: 'demo' })
    const project = parseYaml(readFileSync(join(root, 'works/demo/project.yaml'), 'utf8'))
    assert.equal(project.ok, true)
    assert.equal(project.value.schema, SCHEMA_IDS.project)
    const book = parseYaml(readFileSync(join(root, 'works/demo/canon/book.yaml'), 'utf8'))
    assert.equal(book.ok, true)
    assert.equal(book.value.schema, SCHEMA_IDS.book)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('editing a legacy document rewrites its schema to novel.*', () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-schema-save-'))
  try {
    const work = writeLegacyWork(root)
    const chapterPath = join(work, '01_novel', 'chapters', 'chapter_001_第1章.md')
    const chapterContent = readFileSync(chapterPath, 'utf8')
    const parsed = parseDocumentFrontmatter(chapterContent)
    assert.equal(parsed.ok, true)
    const chapterSave = prepareChapterSave({
      path: 'works/demo/01_novel/chapters/chapter_001_第1章.md',
      frontmatterData: parsed.frontmatter,
      body: '新的正文。',
      baseVersion: 'v1',
      existingContent: chapterContent,
      existingVersion: 'v1',
    })
    assert.equal(chapterSave.ok, true)
    assert.match(chapterSave.write.content, /^schema: novel\.chapter\.v2$/m)
    assert.doesNotMatch(chapterSave.write.content, /dsh-novel\./)

    const bookPath = join(work, 'canon', 'book.yaml')
    const bookContent = readFileSync(bookPath, 'utf8')
    const yamlSave = prepareYamlSave({
      path: 'works/demo/canon/book.yaml',
      data: { schema: 'dsh-novel.book.v2', title: '旧作' },
      baseVersion: 'v1',
      existingContent: bookContent,
      existingVersion: 'v1',
    })
    assert.equal(yamlSave.ok, true)
    assert.match(yamlSave.write.content, /^schema: novel\.book\.v2$/m)
    assert.doesNotMatch(yamlSave.write.content, /dsh-novel\./)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('reordering and compacting legacy chapters writes novel.* back to disk', async () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-schema-chapters-'))
  try {
    const work = writeLegacyWork(root, [1, 3])
    const core = createNovelCore({ resolveWorkspaceRoot: () => root })
    const url = '/api/novel/chapters?project_path=' + encodeURIComponent('works/demo')
    const preview = await call(core.handlers.chapters, 'PATCH', url, {
      action: 'reorder',
      chapter_ids: ['chapter_003', 'chapter_001'],
    })
    assert.equal(preview.status, 200)
    const applied = await call(core.handlers.chapters, 'PATCH', url, {
      action: 'reorder',
      chapter_ids: ['chapter_003', 'chapter_001'],
      confirm_token: preview.json.confirm_token,
    })
    assert.equal(applied.status, 200)
    for (const name of ['chapter_003_第2章.md', 'chapter_001_第1章.md']) {
      const text = readFileSync(join(work, '01_novel', 'chapters', name), 'utf8')
      assert.match(text, /^schema: novel\.chapter\.v2$/m, `${name} must be written back canonically`)
      assert.doesNotMatch(text, /dsh-novel\./)
    }

    const compactPreview = await call(core.handlers.chapters, 'PATCH', url, { action: 'compact' })
    assert.equal(compactPreview.status, 200)
    if (compactPreview.json.confirm_token) {
      const compacted = await call(core.handlers.chapters, 'PATCH', url, {
        action: 'compact',
        confirm_token: compactPreview.json.confirm_token,
      })
      assert.equal(compacted.status, 200)
    }
    for (const name of ['chapter_003_第2章.md', 'chapter_001_第1章.md']) {
      const text = readFileSync(join(work, '01_novel', 'chapters', name), 'utf8')
      assert.match(text, /^schema: novel\.chapter\.v2$/m)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('compacting an ordinal gap reports the survivor as rewritten and writes it back canonically', async () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-schema-compact-gap-'))
  try {
    // A chapter file was removed outside the workbench, leaving ordinals 1 and 3.
    const work = writeLegacyWork(root, [1, 3])
    const core = createNovelCore({ resolveWorkspaceRoot: () => root })
    const url = '/api/novel/chapters?project_path=' + encodeURIComponent('works/demo')

    const preview = await call(core.handlers.chapters, 'PATCH', url, { action: 'compact' })
    assert.equal(preview.status, 200)
    assert.deepEqual(preview.json.rewritten, ['chapter_003'], 'the gap survivor needs a new ordinal')
    assert.deepEqual(preview.json.unchanged, ['chapter_001'], 'unchanged is an array, not a boolean flag')
    assert.ok(preview.json.confirm_token, 'a real repair preview issues a confirmation token')

    const applied = await call(core.handlers.chapters, 'PATCH', url, {
      action: 'compact',
      confirm_token: preview.json.confirm_token,
    })
    assert.equal(applied.status, 200)

    const survivor = readFileSync(join(work, '01_novel', 'chapters', 'chapter_003_第2章.md'), 'utf8')
    assert.match(survivor, /^ordinal: 2$/m, 'the survivor is renumbered to close the gap')
    assert.match(survivor, /^schema: novel\.chapter\.v2$/m, 'a rewritten chapter is written canonically')
    assert.doesNotMatch(survivor, /dsh-novel\./)

    const untouched = readFileSync(join(work, '01_novel', 'chapters', 'chapter_001_第1章.md'), 'utf8')
    assert.match(untouched, /^schema: dsh-novel\.chapter\.v2$/m, 'an untouched chapter is not rewritten')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
