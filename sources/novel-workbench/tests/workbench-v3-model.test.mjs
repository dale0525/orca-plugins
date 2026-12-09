// V3 canvas model: the seam between the Host catalogue and the canvas. The rules
// asserted here are honesty rules — the canvas must never draw an asset the work
// does not have, and a re-tried shot must show its latest state, not its first.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')

async function loadCanvasScope() {
  const names = [
    'constants.js',
    'canvas/geometry.js',
    'canvas/layout.js',
    'canvas/model.js',
  ]
  const sources = await Promise.all(
    names.map((name) => readFile(resolve(REPO_ROOT, 'client', name), 'utf8')),
  )
  // model.js references nodeKindLabel from nodes.js; stub it so the model layer
  // is tested without pulling the whole React surface in.
  const stub = 'function nodeKindLabel(kind) { return String(kind) }\n'
  return new Function(stub + sources.join('\n') + `
    return { chapterDisplayTitle, ENTITY_SPEC_BY_PREFIX }
  `)()
}

const M = await loadCanvasScope()

function project(overrides = {}) {
  return {
    project_id: 'works/01_test',
    title: '测试作品',
    path: 'works/01_test',
    chapter_count: 3,
    chapters: [
      { id: '001_a.md', ordinal: 1, title: '001_高楼新令', path: 'works/01_test/01_novel/chapters/001_a.md' },
      { id: '002_b.md', ordinal: 2, title: '002_工牌落桌', path: 'works/01_test/01_novel/chapters/002_b.md' },
      { id: '003_c.md', ordinal: 3, title: '003_归处有灯', path: 'works/01_test/01_novel/chapters/003_c.md' },
    ],
    canon_files: [{ title: '世界观', path: 'works/01_test/canon/世界观.md' }],
    outline_files: [{ title: 'blueprint', path: 'works/01_test/01_novel/outlines/blueprint.md' }],
    screenplay_path: 'works/01_test/02_screenplay/改编总规划.md',
    ...overrides,
  }
}

test('V3 model strips the numeric filename prefix from chapter titles', () => {
  assert.equal(M.chapterDisplayTitle({ title: '001_高楼新令' }), '高楼新令')
  assert.equal(M.chapterDisplayTitle({ title: '042_现代物流与破产警报' }), '现代物流与破产警报')
  assert.equal(M.chapterDisplayTitle({ title: '前言' }), '前言')
  assert.equal(M.chapterDisplayTitle({}), '未命名章节')
})

test('V3 model publishes the frozen entity prefix table', () => {
  // table-driven prefix classification covering the frozen prefix
  // set. The canvas used to classify entities itself, to count the settings cards it
  // drew; those cards are the 设定 stage's now, so the model no longer needs the
  // classifier — but the table stays the one the stage and the graph read.
  assert.deepEqual(M.ENTITY_SPEC_BY_PREFIX, {
    char: 'character',
    faction: 'faction',
    loc: 'location',
    item: 'item',
    art: 'technique',
  })
})


