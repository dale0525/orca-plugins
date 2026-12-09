// Acceptance contract for Slice 1: P9 · U7 novel editor extras (frame 07)

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  attachProseRegion,
  installShellEnvironment,
  instantiateClient,
  loadClientSource,
  renderWorkbench,
} from './workbench-v2-harness.mjs'

import {
  validateSummary,
  SUMMARY_MIN_LENGTH,
  SUMMARY_MAX_LENGTH,
} from '../../../plugins/novel-workbench/runtime/core/src/story-summary.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = await loadClientSource()
const ROOT = '/tmp/novel-works'
const CWD = ROOT + '/works/01_测试作品'
const CHAPTER_PATH = 'works/01_测试作品/01_novel/chapters/001.md'

const MOCK_VOLUMES = [
  { id: 'vol_01', order: 1, title: '风起云涌', summary: '第一卷描述' },
  { id: 'vol_02', order: 2, title: '江湖夜雨', summary: '第二卷描述' },
]

const PROJECT = {
  project_id: 'p1',
  title: '测试作品',
  path: 'works/01_测试作品',
  current_stage: '01_novel',
  aspect_ratio: '16:9',
  chapter_count: 1,
  chapters: [
    { id: '001.md', ordinal: 1, title: '001_开篇', path: CHAPTER_PATH },
  ],
  first_chapter_path: CHAPTER_PATH,
  volumes: MOCK_VOLUMES,
  blueprint: {
    volumes: MOCK_VOLUMES,
  },
}

const CATALOG = {
  schema_version: 1,
  projects: [PROJECT],
  voices: [],
}

const SAMPLE_STORY_EVENTS = {
  time_anchor: '第一天清晨',
  location_anchor: 'loc_village',
  participants: ['char_hero', 'char_mentor'],
  state_changes: [{ id: 'state_hero_awakened', text: '主角觉醒' }],
  // `character_state_changes` is `openMap(STR)` (story-schema.mjs:267) — an object
  // keyed by entity id. An earlier revision mocked it as an array of
  // `{ character_id, change }`, a shape the schema never produces, so the fixture
  // exercised a document that cannot exist.
  character_state_changes: { char_hero: '觉醒' },
  relationship_changes: [],
  revealed_clues: [],
  prop_changes: [],
  sub_plot_tracks: [],
  foreshadowing: [],
  domain_state: { tension: 'high' },
  scene_intent: '开篇伏笔交代',
}

const VALID_45_SUMMARY = '示例甲在晨光初现之时推开客栈木门，晨雾未散，长街寂静，他握紧了腰间短刀，准备迎接未知的一战。'

function makeChapterContent({ volumeId = 'vol_01', summary = VALID_45_SUMMARY, summaryStatus = 'reviewed' } = {}) {
  const volLine = volumeId === null ? '' : `volume_id: ${volumeId}\n`
  return `---
schema: novel.chapter.v2
id: chapter_001
ordinal: 1
${volLine}title: 开篇
summary: ${summary}
summary_status: ${summaryStatus}
story_events: ${JSON.stringify(SAMPLE_STORY_EVENTS)}
---
这是正文第一段。`
}

const propsOf = (node) => (node && node.props) || {}
const find = (mini, tree, predicate) => mini.collect(tree, (node) => predicate(node) === true)
const textOf = (mini, node) => mini.text(node)
const byClass = (mini, tree, className) =>
  find(mini, tree, (node) => String(propsOf(node).className || '').split(/\s+/).includes(className))
const buttonWith = (mini, tree, label) =>
  find(mini, tree, (node) => node.type === 'button' && textOf(mini, node).trim() === label)
const settle = async () => { await new Promise((done) => setTimeout(done, 0)) }

async function renderNovelStage(extra = {}) {
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const initialContent = extra.initialContent ?? makeChapterContent()
  const result = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: extra.catalog ?? CATALOG,
    files: extra.files ?? {
      [CHAPTER_PATH]: { path: CHAPTER_PATH, content: initialContent, version: 'v1' },
    },
    respond: extra.respond,
    layout: {
      selectedProjectId: 'p1',
      selectedStage: 'novel',
      selectedFile: CHAPTER_PATH,
    },
  })
  return { ...result, environment, mini }
}

test('U7 Host-side validation is authoritative and rejects over-limit summary', () => {
  // Validate that story-summary.mjs validateSummary enforces 40–80 budget
  assert.equal(SUMMARY_MIN_LENGTH, 40)
  assert.equal(SUMMARY_MAX_LENGTH, 80)

  const tooShort = validateSummary({ text: '太短了', status: 'reviewed' })
  assert.ok(tooShort.some((issue) => issue.code === 'summary_length_out_of_budget'), 'short summary flagged by Host')

  const tooLong = validateSummary({ text: '长'.repeat(85), status: 'reviewed' })
  assert.ok(tooLong.some((issue) => issue.code === 'summary_length_out_of_budget'), 'over-80 summary flagged by Host')

  const emptyReviewed = validateSummary({ text: '', status: 'reviewed' })
  assert.ok(emptyReviewed.some((issue) => issue.severity === 'error' && issue.code === 'summary_missing_text'), 'empty summary rejected by Host')

  const inRange = validateSummary({ text: '正'.repeat(50), status: 'reviewed' })
  assert.equal(inRange.filter((issue) => issue.severity === 'warning' || issue.severity === 'error').length, 0, 'in-range summary passes Host validation')
})

test('REGRESSION PROHIBITION: story_events survives a prose edit byte-identical', async () => {
  // The property bar that used to expose `story_events` as an editable field is gone,
  // so the static half of this test no longer has a field list to inspect. What still
  // has to hold is the guarantee it protected: editing the prose must round-trip the
  // structured record untouched. That is now the only path left that could corrupt it.
  const { tree, mini, element, calls } = await renderNovelStage()

  // Type into the prose surface the way a keystroke does: the region the editor
  // reads back from is the one carrying the blocks.
  const region = attachProseRegion(mini, tree, ['改过的正文。'])
  const surface = find(mini, tree, (node) => propsOf(node)['data-dn-prose'] === 'true')[0]
  assert.ok(surface, 'the prose surface is mounted')
  surface.props.onInput({ currentTarget: region })
  const dirty = await mini.render(element)
  const saveBtn = buttonWith(mini, dirty, '保存')[0]
  assert.ok(saveBtn && !saveBtn.props.disabled, 'save button is enabled')
  saveBtn.props.onClick()
  await settle()

  const saveCalls = calls.filter((c) => c.path === '/api/novel/story-save' && c.body && c.body.confirm_token)
  assert.ok(saveCalls.length > 0, 'save was submitted')
  const submitted = saveCalls[0].body.files[0].frontmatterData
  assert.deepEqual(submitted.story_events, SAMPLE_STORY_EVENTS, 'story_events must survive save unchanged byte-for-byte')
  assert.equal(typeof submitted.id, 'string', 'and the rest of the frontmatter still travels with it')
})
