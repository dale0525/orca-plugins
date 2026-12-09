// Acceptance contract for 听书 on the chapter page.
//
// The chapter body is read by the system speech service, so the workbench never
// synthesises audio itself: it splits the prose into speakable blocks and hands
// them to `window.speechSynthesis` one at a time. The blocks come from the same
// block split the editing surface renders, so what is read aloud cannot drift from
// what the writer sees.
//
// The shell harness installs a `window` without `speechSynthesis`, exactly like a
// browser that has none, so every test here injects its own engine. That absence
// is the one environment boundary the component is allowed to guard.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  CLIENT_DIR,
  attachProseRegion,
  fakeProseRegion,
  installShellEnvironment,
  instantiateClient,
  loadClientSource,
  renderWorkbench,
} from './workbench-v2-harness.mjs'
import { spliceProseAnchorGrammar } from '../../../plugins/novel-workbench/runtime/cli/lib/client-build.mjs'

const SOURCE = await loadClientSource()
const ROOT = '/tmp/novel-works'
const CWD = ROOT + '/works/01_测试作品'
const CHAPTER_PATH = 'works/01_测试作品/01_novel/chapters/001.md'

const VALID_45_SUMMARY = '示例甲在晨光初现之时推开客栈木门，晨雾未散，长街寂静，他握紧了腰间短刀，准备迎接未知的一战。'

const MOCK_VOLUMES = [
  { id: 'vol_01', order: 1, title: '风起云涌', summary: '第一卷描述' },
]

const PROJECT = {
  project_id: 'p1',
  title: '测试作品',
  path: 'works/01_测试作品',
  current_stage: '01_novel',
  aspect_ratio: '16:9',
  chapter_count: 1,
  chapters: [{ id: '001.md', ordinal: 1, title: '001_开篇', path: CHAPTER_PATH }],
  first_chapter_path: CHAPTER_PATH,
  volumes: MOCK_VOLUMES,
  blueprint: { volumes: MOCK_VOLUMES },
}

const CATALOG = { schema_version: 1, projects: [PROJECT], voices: [] }

const SAMPLE_STORY_EVENTS = {
  time_anchor: '第一天清晨',
  location_anchor: 'loc_village',
  participants: ['char_hero', 'char_mentor'],
  state_changes: [{ id: 'state_hero_awakened', text: '主角觉醒' }],
  character_state_changes: { char_hero: '觉醒' },
  relationship_changes: [],
  revealed_clues: [],
  prop_changes: [],
  sub_plot_tracks: [],
  foreshadowing: [],
  domain_state: { tension: 'high' },
  scene_intent: '开篇伏笔交代',
}

const BODY = '\n第一段正文。\n\n第二段正文。\n\n第三段正文。\n'

function makeChapterContent(body = BODY) {
  return `---
schema: novel.chapter.v2
id: chapter_001
ordinal: 1
volume_id: vol_01
title: 开篇
summary: ${VALID_45_SUMMARY}
summary_status: reviewed
story_events: ${JSON.stringify(SAMPLE_STORY_EVENTS)}
---
${body}`
}

// ── The pure block splitter ──────────────────────────────────────────────────

const SURFACE_SOURCE = await readFile(join(CLIENT_DIR, 'prose-surface.js'), 'utf8')
const surface = new Function(
  'h',
  spliceProseAnchorGrammar(SURFACE_SOURCE) + '\nreturn { splitProseBody, proseSpeechBlocks, proseBodyHtml, readProse, markProseBlock, proseBlockIndexOfNode, joinProseBody }\n',
)((type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }))

test('听书 splits the prose into speakable blocks', () => {
  // One utterance per paragraph. A scene break is structure, not prose: reading
  // three asterisks aloud is noise.
  const blocks = surface.splitProseBody('\n第一段。\n\n***\n\n第二段。\n').blocks
  assert.deepEqual(surface.proseSpeechBlocks(blocks), [
    { at: 0, text: '第一段。' },
    { at: 2, text: '第二段。' },
  ])
})

test('听书 does not read a marker aloud', () => {
  // A marker is an address into the setting library, not a word in the sentence.
  // Reading it would put `fs_early_coin_stake` into the writer's ears.
  const blocks = surface.splitProseBody('\n他说完就走。〖fs:fs_early_coin_stake·plant〗\n').blocks
  assert.deepEqual(surface.proseSpeechBlocks(blocks), [{ at: 0, text: '他说完就走。' }])
})

test('听书 locates the block a node sits in', () => {
  // The caret starts on a text node one level under the paragraph, so the lookup has
  // to walk up to the region's direct child rather than test the node itself.
  const root = fakeProseRegion(['第一段。', '***', '第二段。'])
  assert.equal(surface.proseBlockIndexOfNode(root, root.children[0].children[0]), 0)
  assert.equal(surface.proseBlockIndexOfNode(root, root.children[2].children[0]), 2)
  assert.equal(surface.proseBlockIndexOfNode(root, root), -1, 'the region itself is not a block')
  assert.equal(surface.proseBlockIndexOfNode(root, { parentNode: null }), -1, 'a node outside the region has no block')
})

// ── The reader bar in the chapter preview ────────────────────────────────────

/** A scriptable stand-in for the browser speech service. */
function createSpeechEngine(voices = []) {
  const engine = {
    voices,
    spoken: [],
    cancelCalls: 0,
    pauseCalls: 0,
    resumeCalls: 0,
    paused: false,
    listeners: [],
    getVoices() { return engine.voices },
    addEventListener(type, handler) { if (type === 'voiceschanged') engine.listeners.push(handler) },
    removeEventListener(type, handler) {
      if (type !== 'voiceschanged') return
      engine.listeners = engine.listeners.filter((item) => item !== handler)
    },
    speak(utterance) { engine.spoken.push(utterance) },
    cancel() { engine.cancelCalls += 1; engine.paused = false },
    pause() { engine.pauseCalls += 1; engine.paused = true },
    resume() { engine.resumeCalls += 1; engine.paused = false },
  }
  return engine
}

// What a Windows browser that has downloaded a Chinese natural voice reports: the
// natural voice, a local SAPI voice, and natural voices for other languages.
const NATURAL_ZH = { name: 'Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)', lang: 'zh-CN' }
const LOCAL_ZH = { name: 'Microsoft Huihui - Chinese (Simplified, PRC)', lang: 'zh-CN' }
const NATURAL_AF = { name: 'Microsoft Adri Online (Natural) - Afrikaans (South Africa)', lang: 'af-ZA' }

class FakeUtterance {
  constructor(text) { this.text = text }
}

const propsOf = (node) => (node && node.props) || {}
const find = (mini, tree, predicate) => mini.collect(tree, (node) => predicate(node) === true)
const textOf = (mini, node) => mini.text(node)
const buttonWith = (mini, tree, label) =>
  find(mini, tree, (node) => node.type === 'button' && textOf(mini, node).trim() === label)
const progressOf = (mini, tree) =>
  find(mini, tree, (node) => propsOf(node)['data-dn-reader-progress'] === 'true')[0]
const voicePickerOf = (mini, tree) =>
  find(mini, tree, (node) => propsOf(node)['data-dn-reader-voice'] === 'true')[0]
const ratePickerOf = (mini, tree) =>
  find(mini, tree, (node) => propsOf(node)['data-dn-reader-rate'] === 'true')[0]
const speakingBlocks = (mini, tree) =>
  find(mini, tree, (node) => propsOf(node)['data-dn-speaking'] === 'true')

async function renderNovelStage({ speech = true, content = makeChapterContent(), voices = [] } = {}) {
  const environment = installShellEnvironment()
  let engine = null
  if (speech) {
    engine = createSpeechEngine(voices)
    environment.window.speechSynthesis = engine
    environment.window.SpeechSynthesisUtterance = FakeUtterance
  }
  const { clientModule, mini } = await instantiateClient(SOURCE)
  // The Host API keeps these entry objects by reference, so a test can change the
  // disk copy under a running reader by writing to them.
  const files = { [CHAPTER_PATH]: { path: CHAPTER_PATH, content, version: 'v1' } }
  const result = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: CATALOG,
    files,
    layout: { selectedProjectId: 'p1', selectedStage: 'novel', selectedFile: CHAPTER_PATH },
  })
  return { ...result, mini, engine, files, environment }
}

test('听书 reads the chapter body one paragraph at a time', async () => {
  const { tree, mini, element, engine } = await renderNovelStage()

  const play = buttonWith(mini, tree, '听书')[0]
  assert.ok(play, 'the chapter page offers 听书')
  assert.equal(play.props.disabled, undefined, 'and it is usable when the browser has a speech service')

  play.props.onClick()
  let settled = await mini.render(element)
  assert.deepEqual(engine.spoken.map((u) => u.text), ['第一段正文。'], 'reading starts at the first block')
  assert.match(textOf(mini, progressOf(mini, settled)), /1 \/ 3/, 'and the progress says which block')

  // Each block is spoken after the previous one finishes, so the browser's own
  // queue is never asked to hold the whole chapter.
  engine.spoken[0].onend()
  settled = await mini.render(element)
  assert.deepEqual(engine.spoken.map((u) => u.text), ['第一段正文。', '第二段正文。'])
  assert.match(textOf(mini, progressOf(mini, settled)), /2 \/ 3/)

  engine.spoken[1].onend()
  settled = await mini.render(element)
  assert.equal(engine.spoken.length, 3, 'every block is read')
  assert.ok(buttonWith(mini, settled, '暂停')[0], 'the control turns into 暂停 while reading')

  // The last block ends the run: no fourth utterance, and the control returns to
  // 听书 rather than sitting in a paused-looking state.
  engine.spoken[2].onend()
  settled = await mini.render(element)
  assert.equal(engine.spoken.length, 3, 'the end of the body does not start another utterance')
  assert.ok(buttonWith(mini, settled, '听书')[0], 'the control is back to 听书')
  assert.equal(progressOf(mini, settled), undefined, 'and the progress is gone')
})

test('听书 pauses, resumes, and stops the system speech service', async () => {
  const { tree, mini, element, engine } = await renderNovelStage()

  buttonWith(mini, tree, '听书')[0].props.onClick()
  let settled = await mini.render(element)

  buttonWith(mini, settled, '暂停')[0].props.onClick()
  settled = await mini.render(element)
  assert.equal(engine.pauseCalls, 1, '暂停 pauses the service rather than cancelling it')
  assert.ok(buttonWith(mini, settled, '继续')[0], 'and the control offers 继续')

  buttonWith(mini, settled, '继续')[0].props.onClick()
  settled = await mini.render(element)
  assert.equal(engine.resumeCalls, 1, '继续 resumes the same utterance')
  assert.ok(buttonWith(mini, settled, '暂停')[0], 'and the control offers 暂停 again')

  buttonWith(mini, settled, '停止')[0].props.onClick()
  settled = await mini.render(element)
  assert.equal(engine.cancelCalls, 1, '停止 cancels the service')
  assert.ok(buttonWith(mini, settled, '听书')[0], 'and the control is back to 听书')
  assert.equal(progressOf(mini, settled), undefined, 'with no progress left over')

  // A cancelled run must not be revived by the browser delivering the `onend` of
  // the utterance that was cut off.
  engine.spoken[0].onend()
  settled = await mini.render(element)
  assert.equal(engine.spoken.length, 1, 'a stopped run stays stopped')
  assert.ok(buttonWith(mini, settled, '听书')[0], 'and the control is still 听书')
})

test('听书 marks the paragraph it is reading', async () => {
  // The reading is hands-free, so the writer looks away. The mark is what lets them
  // find their place again when they look back, and it has to move with the voice.
  // The surface's DOM is the browser's, so the mark is written onto the block
  // element itself rather than through a re-render. A test reads it off the region
  // the view installed.
  const { tree, mini, element, engine } = await renderNovelStage()
  const region = attachProseRegion(mini, tree, ['第一段正文。', '第二段正文。', '第三段正文。'])

  buttonWith(mini, tree, '听书')[0].props.onClick()
  let settled = await mini.render(element)
  const markedNow = () => region.children.filter((child) => child.getAttribute('data-dn-speaking') === 'true')
  assert.equal(markedNow().length, 1, 'exactly one block is marked')
  assert.match(markedNow()[0].children.map((node) => node.nodeValue || '').join(''), /第一段正文/, 'and it is the block being read')

  engine.spoken[0].onend()
  settled = await mini.render(element)
  assert.equal(markedNow().length, 1, 'the mark follows the reading to the next block')
  assert.match(markedNow()[0].children.map((node) => node.nodeValue || '').join(''), /第二段正文/)

  buttonWith(mini, settled, '停止')[0].props.onClick()
  settled = await mini.render(element)
  assert.equal(markedNow().length, 0, 'and it is cleared when the reading stops')
})

test('听书 stops when the prose it is reading is replaced', async () => {
  // A block boundary means nothing once the text under it has changed: carrying on
  // would read a chapter the writer is no longer looking at.
  const { tree, mini, element, engine, files } = await renderNovelStage()
  buttonWith(mini, tree, '听书')[0].props.onClick()
  let settled = await mini.render(element)
  assert.equal(engine.cancelCalls, 0, 'the reading is running')

  // 刷新 finds a different disk copy and offers the conflict; taking it is one of the
  // ways the prose under a running reader gets replaced.
  files[CHAPTER_PATH].content = makeChapterContent('\n改过的正文。\n')
  files[CHAPTER_PATH].version = 'v2'
  buttonWith(mini, settled, '刷新')[0].props.onClick()
  settled = await mini.render(element)

  buttonWith(mini, settled, '采用远端版本')[0].props.onClick()
  settled = await mini.render(element)
  assert.equal(engine.cancelCalls, 1, 'replacing the prose stops the reading')
  assert.ok(buttonWith(mini, settled, '听书')[0], 'and the control is back to 听书')
  assert.equal(progressOf(mini, settled), undefined, 'with no progress left over')
  assert.equal(speakingBlocks(mini, settled).length, 0, 'and no paragraph left marked')
})

test('听书 stops when the prose it is reading is rewritten', async () => {
  // Carrying on would read a sentence the writer has already changed, so the run
  // ends the moment the block boundaries it was reading stop describing the page.
  const { tree, mini, element, engine } = await renderNovelStage()
  const region = attachProseRegion(mini, tree, ['第一段正文。', '第二段正文。', '第三段正文。'])
  buttonWith(mini, tree, '听书')[0].props.onClick()
  let settled = await mini.render(element)
  assert.equal(engine.cancelCalls, 0, 'the reading is running')

  region.children[0].children[0].nodeValue = '改过的第一段。'
  find(mini, settled, (node) => propsOf(node)['data-dn-prose'] === 'true')[0].props.onInput({
    currentTarget: region,
  })
  settled = await mini.render(element)
  assert.equal(engine.cancelCalls, 1, 'rewriting the prose stops the reading')
  assert.ok(buttonWith(mini, settled, '听书')[0], 'and the control is back to 听书')
})

test('听书 cancels the speech service when the chapter page is torn down', async () => {
  const { tree, mini, element, engine } = await renderNovelStage()
  buttonWith(mini, tree, '听书')[0].props.onClick()
  await mini.render(element)
  assert.equal(engine.cancelCalls, 0, 'starting a run cancels nothing')

  // Switching chapter, or closing the workbench, unmounts the reader.
  // Speech outlives the DOM unless the unmount cancels it, and the writer would
  // hear the chapter they just left.
  mini.unmount()
  assert.equal(engine.cancelCalls, 1, 'the unmount cancels the service')
})

test('听书 is replaced by an honest note when the browser has no speech service', async () => {
  const { tree, mini } = await renderNovelStage({ speech: false })
  assert.equal(buttonWith(mini, tree, '听书').length, 0, 'a control that cannot work is not offered')
  assert.match(
    textOf(mini, find(mini, tree, (node) => propsOf(node)['data-dn-reader-bar'] === 'true')[0]),
    /不支持/,
    'the reader bar says why instead of showing a dead button',
  )
})

test('听书 is not offered for a chapter that has no prose yet', async () => {
  // A new chapter holds frontmatter and an empty body. The control would otherwise
  // read out nothing while claiming "第 1 / 0 段".
  const { tree, mini } = await renderNovelStage({
    content: '---\nschema: novel.chapter.v2\nid: chapter_001\nordinal: 1\ntitle: 开篇\n---\n',
  })
  assert.equal(buttonWith(mini, tree, '听书').length, 0, 'an empty chapter offers no 听书')
  assert.match(
    textOf(mini, find(mini, tree, (node) => propsOf(node)['data-dn-reader-bar'] === 'true')[0]),
    /还没有正文/,
    'and the bar says the chapter is empty',
  )
})

// ── The voice the reader speaks in ──────────────────────────────────────────

test('听书 reads with a Chinese natural voice rather than the document default', async () => {
  // The host page is `<html lang="en">`, so an utterance that names no voice and no
  // language is read by an English voice. Naming both is what makes the prose sound
  // like Chinese.
  const { tree, mini, element, engine } = await renderNovelStage({
    voices: [NATURAL_AF, LOCAL_ZH, NATURAL_ZH],
  })

  buttonWith(mini, tree, '听书')[0].props.onClick()
  await mini.render(element)

  const utterance = engine.spoken[0]
  assert.equal(utterance.lang, 'zh-CN', 'the utterance declares the language it is reading')
  assert.equal(utterance.voice, NATURAL_ZH, 'and carries the natural Chinese voice')
})

test('听书 offers only the natural Chinese voices, and remembers the pick', async () => {
  // A local SAPI voice reads in one flat tone, which is the reading 听书 exists to
  // avoid, so it is not offered next to the natural ones. Other languages are not
  // offered either: the prose is Chinese.
  const { tree, mini, element, engine, environment } = await renderNovelStage({
    voices: [NATURAL_AF, LOCAL_ZH, NATURAL_ZH],
  })

  const picker = voicePickerOf(mini, tree)
  assert.ok(picker, 'the reader bar offers a voice picker')
  assert.deepEqual(picker.children.map((option) => option.props.value), [NATURAL_ZH.name], 'only the natural Chinese voice is listed')
  assert.equal(picker.props.value, NATURAL_ZH.name, 'and it is what the reader would use')

  picker.props.onChange({ target: { value: NATURAL_ZH.name } })
  await mini.render(element)
  assert.equal(environment.localStorage.getItem('NOVEL_WORKBENCH_SPEECH_VOICE'), NATURAL_ZH.name, 'the pick is kept for the next chapter')

  buttonWith(mini, tree, '听书')[0].props.onClick()
  await mini.render(element)
  assert.equal(engine.spoken[0].voice, NATURAL_ZH, 'and the reading uses it')
})

test('听书 keeps the browser default when the device offers no natural Chinese voice', async () => {
  // Nothing to pick from, so there is nothing to show: the reader falls back to
  // what the browser would have done on its own, apart from the language.
  const { tree, mini, element, engine } = await renderNovelStage({ voices: [NATURAL_AF, LOCAL_ZH] })

  assert.equal(voicePickerOf(mini, tree), undefined, 'no picker when it would be empty')

  buttonWith(mini, tree, '听书')[0].props.onClick()
  await mini.render(element)
  assert.equal(engine.spoken[0].voice, undefined, 'no voice is forced onto the utterance')
  assert.equal(engine.spoken[0].lang, 'zh-CN', 'but the language is still named')
})

// ── Where the reading starts ────────────────────────────────────────────────

/**
 * A stand-in for `window.getSelection` holding a caret inside one node.
 * @param {object} node - the container the caret sits in.
 * @param {object} root - the editable region, whose `contains` decides membership.
 * @returns {object} a selection the reader can read.
 */
function caretIn(node) {
  return {
    rangeCount: 1,
    isCollapsed: true,
    getRangeAt: () => ({ startContainer: node, startOffset: 0, endContainer: node, endOffset: 0 }),
  }
}

test('听书 starts at the paragraph holding the caret', async () => {
  // The writer leaves the caret where they are working, so that is where the voice
  // starts: re-hearing everything above it is the one thing 听书 must not do.
  const { tree, mini, element, engine, environment } = await renderNovelStage()
  const region = attachProseRegion(mini, tree, ['第一段正文。', '第二段正文。', '第三段正文。'])
  const secondParagraph = region.children[1]
  environment.window.getSelection = () => caretIn(secondParagraph.children[0])

  buttonWith(mini, tree, '听书')[0].props.onClick()
  const settled = await mini.render(element)
  assert.deepEqual(engine.spoken.map((u) => u.text), ['第二段正文。'], 'reading starts at the caret, not at the top')
  assert.match(textOf(mini, progressOf(mini, settled)), /2 \/ 3/, 'and the progress counts from it')
})

test('听书 starts at the top when the caret is not in the prose', async () => {
  // No caret at all, and a caret somewhere else on the page (the settings form, the
  // detection band), both mean "nothing in the prose is being pointed at" — the
  // reading then starts from the beginning, as it always did.
  const first = await renderNovelStage()
  const firstRegion = attachProseRegion(first.mini, first.tree, ['第一段正文。', '第二段正文。'])
  first.environment.window.getSelection = () => ({ rangeCount: 0, isCollapsed: true, getRangeAt: () => null })
  buttonWith(first.mini, first.tree, '听书')[0].props.onClick()
  await first.mini.render(first.element)
  assert.deepEqual(first.engine.spoken.map((u) => u.text), ['第一段正文。'], 'no caret reads from the first block')

  assert.ok(firstRegion)
  const second = await renderNovelStage()
  attachProseRegion(second.mini, second.tree, ['第一段正文。', '第二段正文。'])
  // A node that is not inside the editable region.
  second.environment.window.getSelection = () => caretIn({ nodeType: 3, nodeValue: 'x', parentNode: null })
  buttonWith(second.mini, second.tree, '听书')[0].props.onClick()
  await second.mini.render(second.element)
  assert.deepEqual(second.engine.spoken.map((u) => u.text), ['第一段正文。'], 'a caret outside the prose reads from the first block')
})

test('听书 starts at the next paragraph when the caret sits in a scene break', async () => {
  // A scene break has no words of its own. Reading then has to begin at the next
  // paragraph that does, not at the break and not at the top.
  const { tree, mini, element, engine, environment } = await renderNovelStage({
    content: makeChapterContent('\n第一段正文。\n\n***\n\n第二段正文。\n'),
  })
  const region = attachProseRegion(mini, tree, ['第一段正文。', '***', '第二段正文。'])
  environment.window.getSelection = () => caretIn(region.children[1])

  buttonWith(mini, tree, '听书')[0].props.onClick()
  await mini.render(element)
  assert.deepEqual(engine.spoken.map((u) => u.text), ['第二段正文。'], 'the break is skipped to the next spoken block')
})

// ── How fast it reads ───────────────────────────────────────────────────────

test('听书 offers the seven speeds and starts at normal speed', async () => {
  const { tree, mini, element, engine } = await renderNovelStage()

  const picker = ratePickerOf(mini, tree)
  assert.ok(picker, 'the reader bar offers a speed picker')
  assert.deepEqual(picker.children.map((option) => propsOf(option).value), ['1', '1.25', '1.5', '1.75', '2', '2.5', '3'], 'every speed is listed')
  assert.equal(picker.props.value, '1', 'and normal speed is where it starts')

  buttonWith(mini, tree, '听书')[0].props.onClick()
  await mini.render(element)
  assert.equal(engine.spoken[0].rate, 1, 'the utterance carries the speed')
})

test('听书 reads at the chosen speed and keeps it for the next chapter', async () => {
  const { tree, mini, element, engine, environment } = await renderNovelStage()

  ratePickerOf(mini, tree).props.onChange({ target: { value: '1.75' } })
  let settled = await mini.render(element)
  assert.equal(environment.localStorage.getItem('NOVEL_WORKBENCH_SPEECH_RATE'), '1.75', 'the pick is kept for the next chapter')

  buttonWith(mini, settled, '听书')[0].props.onClick()
  await mini.render(element)
  assert.equal(engine.spoken[0].rate, 1.75, 'the reading uses it')

  // Every block of the run is read at it, not just the first: the next utterance is
  // built from the speed held when it is spoken.
  engine.spoken[0].onend()
  assert.equal(engine.spoken[1].rate, 1.75, 'and the following blocks too')
})

test('听书 speaks the current paragraph again when the speed changes mid-run', async () => {
  // A rate cannot be changed under an utterance already speaking, so the run is cut
  // and the paragraph is spoken again at the new speed rather than the change
  // silently waiting for the next one.
  const { tree, mini, element, engine } = await renderNovelStage()
  buttonWith(mini, tree, '听书')[0].props.onClick()
  let settled = await mini.render(element)
  engine.spoken[0].onend()
  settled = await mini.render(element)
  assert.equal(engine.spoken.length, 2, 'the run has moved to the second paragraph')

  ratePickerOf(mini, settled).props.onChange({ target: { value: '2' } })
  settled = await mini.render(element)
  assert.equal(engine.cancelCalls, 1, 'the utterance in flight is cut off')
  assert.equal(engine.spoken.length, 3, 'and the same paragraph is spoken again')
  assert.equal(engine.spoken[2].text, '第二段正文。', 'it is the paragraph that was being read')
  assert.equal(engine.spoken[2].rate, 2, 'at the new speed')
  assert.ok(buttonWith(mini, settled, '暂停')[0], 'and the run keeps going')

  // The cut-off utterance's `onend` must not push the run forward.
  engine.spoken[1].onend()
  assert.equal(engine.spoken.length, 3, 'the cancelled block does not restart itself')
})

test('听书 keeps the speed picker even when no voice can be picked', async () => {
  // Speed is not a property of a voice: a device with no natural Chinese voice still
  // reads at a speed the writer chose.
  const { tree, mini } = await renderNovelStage({ voices: [NATURAL_AF, LOCAL_ZH] })
  assert.equal(voicePickerOf(mini, tree), undefined, 'the voice picker is gone')
  assert.ok(ratePickerOf(mini, tree), 'but the speed picker is still there')
})
