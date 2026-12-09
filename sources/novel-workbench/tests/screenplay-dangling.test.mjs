// Acceptance contract for Slice 2: P10 · U8 screenplay dangling-source marking (frame 09)
// The dangling rule is story-chapters.mjs:342.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createMiniReact } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')

/**
 * Load the scene editor client scope with dependencies into a simulated environment.
 */
function loadSceneScope(mini = createMiniReact()) {
  const React = mini.react
  const h = React.createElement
  const files = [
    'constants.js',
    'runtime.js',
    'markdown.js',
    'styles.js',
    'ui.js',
    'views/screenplay-scene.js',
  ]
  const src = files.map((file) => readFileSync(resolve(CLIENT_DIR, file), 'utf8')).join('\n')
  const factory = new Function(
    'React',
    'h',
    src + '\nreturn { ScreenplaySceneView, SelectField, TextField, Badge, Note }\n'
  )
  return { ...factory(React, h), mini }
}

const EXISTING_CHAPTERS = [
  { id: 'ch_01', ordinal: 1, title: '第一章 启程', path: 'works/test/01_novel/chapters/ch_01.md' },
  { id: 'ch_02', ordinal: 2, title: '第二章 试炼', path: 'works/test/01_novel/chapters/ch_02.md' },
]

const PROJECT = {
  project_id: 'p1',
  path: 'works/test',
  chapters: EXISTING_CHAPTERS,
}

const SCENE_FILE_PATH = 'works/test/02_screenplay/episodes/ep01/scenes/scene_001.md'

function makeSceneData({ adaptedFrom = [] } = {}) {
  return {
    schema: 'novel.screenplay-scene.v2',
    id: 'scene_001',
    episode_id: 'ep01',
    ordinal: 1,
    title: '第一场 开端',
    adapted_from: adaptedFrom,
  }
}

test('U8 dangling item in adapted_from carries a visible in-editor marker', async () => {
  const mini = createMiniReact()
  const sceneData = makeSceneData({
    adaptedFrom: [
      { chapter_id: 'ch_01', role: 'primary', coverage: 'full', note: '正常源' },
      { chapter_id: 'ch_deleted_999', role: 'supporting', coverage: 'partial', note: '已被删除章节' },
    ],
  })

  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async (url) => {
      const payload = {
        version: 'v1',
        content: '---\n---',
        data: sceneData,
        body: '内景 客栈 - 日\n示例甲坐于窗前。',
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify(payload),
        json: async () => payload,
      }
    }

    const { ScreenplaySceneView } = loadSceneScope(mini)
    const tree = await mini.render(
      mini.react.createElement(ScreenplaySceneView, {
        project: PROJECT,
        filePath: SCENE_FILE_PATH,
      })
    )

    assert.ok(tree, 'ScreenplaySceneView must render')

    // 1. Locate dangling markers
    const danglingBadges = mini.collect(tree, (node) => Boolean(node.props && node.props['data-dn-dangling-badge']))
    assert.equal(danglingBadges.length, 1, 'must have exactly one dangling badge for the missing chapter')
    assert.match(mini.text(danglingBadges[0]), /悬空/, 'dangling badge must display 悬空 marker')

    // 2. Locate adapted rows
    const danglingRows = mini.collect(tree, (node) => Boolean(node.props && node.props['data-dn-dangling-source'] === 'ch_deleted_999'))
    assert.equal(danglingRows.length, 1, 'dangling row carries data-dn-dangling-source')

    // Verify row styling uses host warning token
    const rowStyle = danglingRows[0].props.style || {}
    assert.match(String(rowStyle.border || ''), /var\(--dn-warn\)/, 'dangling row border must use host warning token var(--dn-warn)')
    assert.doesNotMatch(String(rowStyle.border || ''), /#[0-9a-fA-F]{3,6}/, 'must not use literal hex colour')

    // 3. Valid source must NOT have dangling marker
    const validRows = mini.collect(tree, (node) => Boolean(node.props && node.props['data-dn-dangling-source'] === 'ch_01'))
    assert.equal(validRows.length, 0, 'valid source must not be marked as dangling')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('U8 all valid sources show no dangling markers', async () => {
  const mini = createMiniReact()
  const sceneData = makeSceneData({
    adaptedFrom: [
      { chapter_id: 'ch_01', role: 'primary', coverage: 'full', note: '第一章' },
      { chapter_id: 'ch_02', role: 'supporting', coverage: 'partial', note: '第二章' },
    ],
  })

  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify({ version: 'v1', data: sceneData, body: '场次正文' }),
      json: async () => ({ version: 'v1', data: sceneData, body: '场次正文' }),
    })

    const { ScreenplaySceneView } = loadSceneScope(mini)
    const tree = await mini.render(
      mini.react.createElement(ScreenplaySceneView, {
        project: PROJECT,
        filePath: SCENE_FILE_PATH,
      })
    )

    const danglingBadges = mini.collect(tree, (node) => Boolean(node.props && node.props['data-dn-dangling-badge']))
    assert.equal(danglingBadges.length, 0, 'no dangling badge when all sources exist')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('U8 dangling rule (story-chapters.mjs:342): dangling item is NOT silently rewritten on save', async () => {
  const mini = createMiniReact()
  const sceneData = makeSceneData({
    adaptedFrom: [
      { chapter_id: 'ch_deleted_999', role: 'primary', coverage: 'full', note: '已删除章节依然保留溯源' },
    ],
  })

  const saveCalls = []
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url)
      if (u.includes('/api/novel/file')) {
        const payload = { version: 'v1', data: sceneData, body: '原始内容' }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          text: async () => JSON.stringify(payload),
          json: async () => payload,
        }
      }
      if (u.includes('/api/novel/story-save')) {
        const body = init.body ? JSON.parse(init.body) : {}
        saveCalls.push(body)
        if (!body.confirm_token) {
          const preview = {
            project_path: body.project_path,
            confirm_token: 'WRITE 1 FILES',
            confirmation_required: true,
            files: [{ path: body.files[0].path, action: 'update', changed: true }],
            blocking: [],
          }
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            text: async () => JSON.stringify(preview),
            json: async () => preview,
          }
        }
        const applied = {
          project_path: body.project_path,
          status: 'written',
          written: [{ path: body.files[0].path, version: 'v2', content: '' }],
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          text: async () => JSON.stringify(applied),
          json: async () => applied,
        }
      }
      return { ok: false, status: 404, text: async () => '{}', json: async () => ({}) }
    }

    const { ScreenplaySceneView } = loadSceneScope(mini)
    const element = mini.react.createElement(ScreenplaySceneView, {
      project: PROJECT,
      filePath: SCENE_FILE_PATH,
    })
    const tree = await mini.render(element)

    // Edit textarea to make dirty
    const textarea = mini.collect(tree, (n) => n.type === 'textarea' && n.props['aria-label'] === '场次正文')[0]
    assert.ok(textarea, 'textarea must be editable')
    textarea.props.onChange({ target: { value: '修改后的场次正文' } })
    const dirtyTree = await mini.render(element)

    // Save
    const saveBtn = mini.collect(dirtyTree, (n) => n.type === 'button' && mini.text(n).trim() === '保存场次')[0]
    assert.ok(saveBtn && !saveBtn.props.disabled, 'save button is enabled')
    saveBtn.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 10))

    // Verify save call
    assert.ok(saveCalls.length >= 2, 'save preview and apply were called')
    const appliedCall = saveCalls.find((c) => c.confirm_token)
    assert.ok(appliedCall, 'applied call carried confirm_token')

    const submittedAdaptedFrom = appliedCall.files[0].frontmatterData.adapted_from
    assert.equal(submittedAdaptedFrom.length, 1)
    assert.equal(
      submittedAdaptedFrom[0].chapter_id,
      'ch_deleted_999',
      'dangling rule (story-chapters.mjs:342): dangling chapter_id must be preserved byte-identical, never rewritten or dropped',
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})
