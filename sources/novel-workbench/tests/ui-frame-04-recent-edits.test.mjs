/**
 * Tests for the 最近编辑 table rendering and recentEditLabel helper.
 *
 * Spec: docs/design/prompts.json (02-library)
 * "DIRECTLY BENEATH the card grid, filling the rest of the panel, a full-width
 * bordered panel titled 最近编辑 containing a 4-row table whose columns are a
 * small file glyph with a Chinese work or chapter name, a muted timestamp, and
 * a small stage chip; each row is a thin flat text row, and the panel ends flush
 * at the bottom of the library area."
 *
 * The file name keeps the frame number this test was written against; the
 * 最近编辑 panel itself is specified by the 02-library frame.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { createMiniReact } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')

function loadScope(files, exports, mini = createMiniReact()) {
  const React = mini.react
  const h = React.createElement
  const src = files.map((file) => readFileSync(resolve(CLIENT_DIR, file), 'utf8')).join('\n')
  const factory = new Function('React', 'h', src + '\nreturn { ' + exports + ' }\n')
  return { ...factory(React, h), mini, React, h }
}

const REQUIRED_FILES = [
  'constants.js',
  'runtime.js',
  'styles.js',
  'ui.js',
  'views/library.js',
]

test('recentEditLabel is a pure function that strips chapter prefix and preserves other names', () => {
  const { recentEditLabel } = loadScope(REQUIRED_FILES, 'recentEditLabel')
  assert.equal(typeof recentEditLabel, 'function', 'recentEditLabel must be exported as a top-level function')

  // Chapter path with machine prefix chapter_<number>_
  assert.equal(
    recentEditLabel({
      path: '01_novel/chapters/chapter_001_第一章_二零一零年八月的包夜.md',
      name: 'chapter_001_第一章_二零一零年八月的包夜',
    }),
    '第一章_二零一零年八月的包夜',
    'strips chapter_<digits>_ prefix for chapter files',
  )

  assert.equal(
    recentEditLabel({
      path: '01_novel/chapters/chapter_24_第二十四章_重逢.md',
      name: 'chapter_24_第二十四章_重逢',
    }),
    '第二十四章_重逢',
    'strips multi-digit chapter prefix',
  )

  // Non-chapter paths should keep row.name verbatim
  assert.equal(
    recentEditLabel({
      path: 'canon/entities/char_demo_lead.yaml',
      name: 'char_demo_lead',
    }),
    'char_demo_lead',
    'non-chapter path preserves row.name verbatim',
  )

  assert.equal(
    recentEditLabel({
      path: 'canon/book.yaml',
      name: 'book',
    }),
    'book',
    'canon/book.yaml preserves row.name',
  )

  assert.equal(
    recentEditLabel({
      path: '02_screenplay/scenes/scene_001.md',
      name: 'scene_001',
    }),
    'scene_001',
    'screenplay scene preserves row.name',
  )

  // Boundary checks
  assert.equal(recentEditLabel(null), '', 'returns empty string for null row')
  assert.equal(recentEditLabel({}), '', 'returns empty string for empty row')
})

test('RecentEditsPanel renders table, thead, tbody and two header columns', async () => {
  const mini = createMiniReact()
  const { RecentEditsPanel } = loadScope(REQUIRED_FILES, 'RecentEditsPanel', mini)

  const project = {
    project_id: 'p',
    recent_edits: [
      { path: '01_novel/chapters/chapter_001_第一章.md', name: 'chapter_001_第一章', stage: '01_novel', mtime_ms: 1000 },
    ],
  }

  const tree = await mini.render(mini.react.createElement(RecentEditsPanel, { project }))
  assert.ok(tree, 'panel must render when rows exist')

  // 1. Structure has table, thead, tbody
  const tables = mini.collect(tree, (n) => n.type === 'table')
  assert.equal(tables.length, 1, 'must render a table element')

  const theads = mini.collect(tree, (n) => n.type === 'thead')
  assert.equal(theads.length, 1, 'must render a thead element')

  const tbodies = mini.collect(tree, (n) => n.type === 'tbody')
  assert.equal(tbodies.length, 1, 'must render a tbody element')

  // 2. Header text has 名称 and 更新时间
  const ths = mini.collect(theads[0], (n) => n.type === 'th')
  assert.equal(ths.length, 2, 'header must have exactly two columns')
  const thTexts = ths.map((th) => mini.text(th))
  assert.ok(thTexts[0].includes('名称'), 'first header cell must contain 名称')
  assert.ok(thTexts[1].includes('更新时间'), 'second header cell must contain 更新时间')
})

test('RecentEditsPanel renders rows matching recent_edits count and order', async () => {
  const mini = createMiniReact()
  const { RecentEditsPanel } = loadScope(REQUIRED_FILES, 'RecentEditsPanel', mini)

  const recent_edits = [
    { path: '01_novel/chapters/chapter_003_第三章.md', name: 'chapter_003_第三章', stage: '01_novel', mtime_ms: 3000 },
    { path: 'canon/entities/char_demo_lead.yaml', name: 'char_demo_lead', stage: 'canon', mtime_ms: 2000 },
    { path: '01_novel/chapters/chapter_001_第一章.md', name: 'chapter_001_第一章', stage: '01_novel', mtime_ms: 1000 },
  ]

  const tree = await mini.render(mini.react.createElement(RecentEditsPanel, { project: { recent_edits } }))

  // 3. Render count and order match input
  const rows = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-recent-row']))
  assert.equal(rows.length, recent_edits.length, 'must render as many rows as recent_edits provided')

  for (let i = 0; i < recent_edits.length; i += 1) {
    assert.equal(
      rows[i].props['data-dn-recent-row'],
      recent_edits[i].path,
      'row order must match Host input order verbatim',
    )
  }
})

test('RecentEditsPanel renders file icon in every row', async () => {
  const mini = createMiniReact()
  const { RecentEditsPanel } = loadScope(REQUIRED_FILES, 'RecentEditsPanel', mini)

  const project = {
    project_id: 'p',
    recent_edits: [
      { path: '01_novel/chapters/chapter_001_第一章.md', name: 'chapter_001_第一章', stage: '01_novel', mtime_ms: 1000 },
      { path: 'canon/book.yaml', name: 'book', stage: 'canon', mtime_ms: 2000 },
    ],
  }

  const tree = await mini.render(mini.react.createElement(RecentEditsPanel, { project }))
  const rows = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-recent-row']))
  assert.equal(rows.length, 2)

  // 4. Every row renders a file icon (svg)
  for (const row of rows) {
    const svgs = mini.collect(row, (n) => n.type === 'svg')
    assert.ok(svgs.length >= 1, 'every row must contain an icon svg element')
  }
})

test('RecentEditsPanel displays stripped Chinese name for chapters and verbatim name for non-chapters', async () => {
  const mini = createMiniReact()
  const { RecentEditsPanel } = loadScope(REQUIRED_FILES, 'RecentEditsPanel', mini)

  const chapterPath = '01_novel/chapters/chapter_001_第一章_二零一零年八月的包夜.md'
  const nonChapterPath = 'canon/entities/char_demo_lead.yaml'

  const project = {
    project_id: 'p',
    recent_edits: [
      { path: chapterPath, name: 'chapter_001_第一章_二零一零年八月的包夜', stage: '01_novel', mtime_ms: 1000 },
      { path: nonChapterPath, name: 'char_demo_lead', stage: 'canon', mtime_ms: 2000 },
    ],
  }

  const tree = await mini.render(mini.react.createElement(RecentEditsPanel, { project }))
  const rows = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-recent-row']))
  assert.equal(rows.length, 2)

  const chapterRow = rows.find((r) => r.props['data-dn-recent-row'] === chapterPath)
  const nonChapterRow = rows.find((r) => r.props['data-dn-recent-row'] === nonChapterPath)

  assert.ok(chapterRow, 'chapter row must exist')
  assert.ok(nonChapterRow, 'non-chapter row must exist')

  // 5. Chapter row visible text does NOT contain chapter_001, and DOES contain 第一章
  const chapterRowText = mini.text(chapterRow)
  assert.equal(
    chapterRowText.includes('chapter_001'),
    false,
    'chapter row visible text must NOT contain machine prefix chapter_001',
  )
  assert.ok(
    chapterRowText.includes('第一章'),
    'chapter row visible text must contain Chinese chapter title 第一章',
  )

  const chapterNameSpan = mini.collect(chapterRow, (n) => Boolean(
    n.props && n.props['data-dn-recent-name'] === 'true'
  ))[0]
  assert.ok(chapterNameSpan, 'chapter recent-name span must exist')
  assert.equal(
    mini.text(chapterNameSpan),
    '第一章_二零一零年八月的包夜',
    'chapter name span must display stripped Chinese title',
  )

  // 6. Non-chapter row name column displays char_demo_lead
  const nonChapterTds = mini.collect(nonChapterRow, (n) => n.type === 'td')
  assert.ok(nonChapterTds.length >= 1, 'row must have td cells')
  const nonChapterNameSpan = mini.collect(nonChapterRow, (n) => Boolean(
    n.props && n.props['data-dn-recent-name'] === 'true'
  ))[0]
  assert.ok(nonChapterNameSpan, 'non-chapter recent-name span must exist')
  assert.equal(
    mini.text(nonChapterNameSpan),
    'char_demo_lead',
    'non-chapter name column must display char_demo_lead',
  )
})

test('RecentEditsPanel returns null when recent_edits is empty or missing', async () => {
  const mini = createMiniReact()
  const { RecentEditsPanel } = loadScope(REQUIRED_FILES, 'RecentEditsPanel', mini)

  // 7. Empty array returns null
  const emptyResult = await mini.render(mini.react.createElement(RecentEditsPanel, {
    project: { project_id: 'p', recent_edits: [] },
  }))
  assert.equal(emptyResult, null, 'empty recent_edits array must return null')

  // Missing recent_edits returns null
  const missingResult = await mini.render(mini.react.createElement(RecentEditsPanel, {
    project: { project_id: 'p' },
  }))
  assert.equal(missingResult, null, 'missing recent_edits must return null')

  // Null project returns null
  const nullResult = await mini.render(mini.react.createElement(RecentEditsPanel, {
    project: null,
  }))
  assert.equal(nullResult, null, 'null project must return null')
})
