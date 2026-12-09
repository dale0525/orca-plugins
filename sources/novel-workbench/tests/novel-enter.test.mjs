// 事件正文页的换行契约。
//
// 正文是一段一段写下来的，回车就是分段。这件事有两半，各自能独立失败：
//   1. 回车必须由浏览器插入。处理函数把回车拦下、自己拼一个 <p> 插进去，段落会落到
//      可编辑区之外——keydown 的 target 就是区域本身（不是光标所在的段落），
//      「插在光标后面」查不到任何段落，于是光标处什么也没有发生。
//   2. 浏览器插进来的空段落是一个占位的 <br>，不是软换行。读回来必须是一个空块，
//      否则作者在空段落上停手两秒，文件末尾就多一行空行。

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  attachProseRegion,
  fakeElement,
  installShellEnvironment,
  instantiateClient,
  loadClientSource,
  renderWorkbench,
} from './workbench-v2-harness.mjs'

const SOURCE = await loadClientSource()
const ROOT = '/tmp/novel-works'
const CWD = ROOT + '/works/01_测试作品'
const EVENT_PATH = 'works/01_测试作品/01_novel/events/unit_v01_u01/001.md'

const PROJECT = {
  project_id: 'p1',
  title: '测试作品',
  path: 'works/01_测试作品',
  current_stage: '01_novel',
  aspect_ratio: '16:9',
  chapter_count: 0,
  chapters: [],
  first_chapter_path: null,
  episode_count: 0,
  volumes: [{ id: 'vol_1', order: 1, status: 'active', title: '第一卷' }],
  outline_events: {
    schema_id: 'novel.outline-event.v2',
    units: [{
      id: 'unit_v01_u01',
      volume_id: 'vol_1',
      order: 1,
      title: '第一单元',
      summary: '单元摘要。',
      event_count: 1,
      written_count: 1,
      unbound: [],
      events: [
        { outline_text: '他拒绝继续背锅。', status: 'written', path: EVENT_PATH, ordinal: 1, word_count: 420 },
      ],
    }],
    event_count: 1,
    written_count: 1,
    unbound: [],
    orphan_units: [],
  },
}

const CATALOG = { schema_version: 1, projects: [PROJECT], voices: [] }

const EVENT_CONTENT = [
  '---',
  'schema: novel.outline-event.v2',
  'unit_id: unit_v01_u01',
  'ordinal: 1',
  'outline_text: 他拒绝继续背锅。',
  'word_count: 420',
  '---',
  '雨没有停。',
  '',
].join('\n')

const realSetTimeout = globalThis.setTimeout

const propsOf = (node) => (node && node.props) || {}
const find = (mini, tree, predicate) => mini.collect(tree, (node) => predicate(node) === true)
const surfaceOf = (mini, tree) => find(mini, tree, (node) => propsOf(node)['data-dn-prose'] === 'true')
const saves = (calls) => calls.filter((call) => call.method === 'POST' && call.path.startsWith('/api/novel/story-save'))
const previews = (calls) => saves(calls).filter((call) => !call.body.confirm_token)

/**
 * A fake clock for the long timers only.
 *
 * The autosave pause is two seconds; short delays stay real because the mini
 * renderer settles through `setTimeout(…, 0)`.
 * @param {object} t - the test context, so the swap is undone afterwards.
 * @returns {{pending: Array<object>, fire: Function}} the queue and its trigger.
 */
function installFakeClock(t) {
  const realClear = globalThis.clearTimeout
  const pending = []
  let nextId = 1
  globalThis.setTimeout = (fn, delay, ...rest) => {
    if (Number(delay) < 1000) return realSetTimeout(fn, delay, ...rest)
    const id = nextId++
    pending.push({ id, fn, delay: Number(delay) })
    return id
  }
  globalThis.clearTimeout = (id) => {
    const index = pending.findIndex((timer) => timer.id === id)
    if (index >= 0) {
      pending.splice(index, 1)
      return
    }
    realClear(id)
  }
  t.after(() => {
    globalThis.setTimeout = realSetTimeout
    globalThis.clearTimeout = realClear
  })
  return {
    pending,
    fire() {
      for (const timer of pending.splice(0)) timer.fn()
    },
  }
}

/** Render the workbench with the event editor open on EVENT_PATH. */
async function renderEvent() {
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const result = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: CATALOG,
    files: {
      [EVENT_PATH]: { path: EVENT_PATH, content: EVENT_CONTENT, version: 'e1' },
    },
    layout: {
      selectedProjectId: 'p1',
      selectedStage: 'volumes',
      volumesView: 'outline',
      volumesPane: 'event',
      selectedFile: EVENT_PATH,
    },
  })
  return { ...result, environment, mini }
}

test('回车交给浏览器插入，处理函数不在正文里另造一段', async () => {
  const { tree, mini, dispose } = await renderEvent()
  const region = attachProseRegion(mini, tree, ['雨没有停。'])

  let prevented = 0
  // 浏览器里 keydown 的 target 就是区域本身：光标在哪个段落，事件都不来自那个段落。
  surfaceOf(mini, tree)[0].props.onKeyDown({
    key: 'Enter',
    target: region,
    currentTarget: region,
    preventDefault: () => { prevented += 1 },
  })

  assert.equal(prevented, 0, '拦下回车就等于取消了插入，浏览器不会再动正文')
  assert.equal(region.children.length, 1, '处理函数没有往区域里塞第二段')

  dispose()
  mini.unmount()
})

test('回车留下的空段落读成空块，不是一个软换行', async (t) => {
  const clock = installFakeClock(t)
  const { tree, mini, element, calls, dispose } = await renderEvent()
  const region = attachProseRegion(mini, tree, ['雨没有停。'])

  // Chrome 在段落末尾回车时插入的形状：段落被克隆，空段落的占位是一个 <br>。
  const fresh = fakeElement('p')
  fresh.setAttribute('data-dn-block', 'paragraph')
  fresh.appendChild(fakeElement('br'))
  region.appendChild(fresh)

  surfaceOf(mini, tree)[0].props.onInput({ currentTarget: region })
  await mini.render(element)
  clock.fire()
  await mini.render(element)

  assert.equal(
    previews(calls)[0].body.files[0].body,
    '雨没有停。\n\n\n',
    '空段落不贡献换行：段落分隔两行加文件末尾一行，第四行是占位 <br> 漏进去的软换行',
  )

  dispose()
  mini.unmount()
})
