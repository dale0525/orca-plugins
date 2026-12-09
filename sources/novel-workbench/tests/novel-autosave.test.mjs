// 事件正文页的自动保存契约。
//
// 正文是一件事一件事写下来的，事件文件很小，所以「写完一句话停手」就值得落盘一次：
// 自动保存按「打字停下来」触发，手动「保存」按钮保留为「现在就写」的显式动作。
// 这里锁定四件各自能独立失败的事：
//   1. 干净缓冲不排定时器；打字后按 AUTOSAVE_DELAY_MS 排一个。
//   2. 停手后走两阶段保存（preview → confirm_token），提交的是事件文档与它自己的
//      baseVersion，成功后状态是「已自动保存」，而正文 DOM 不被重写（光标不动）。
//   3. 再次打字把定时器重新排过，只有最后一份草稿落盘。
//   4. 自动保存撞上并发修改时停在「冲突」，不自动重试；⌘S / Ctrl+S 与 beforeunload
//      是自动保存之外的另外两条手动出口。

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  attachProseRegion,
  installShellEnvironment,
  instantiateClient,
  loadClientSource,
  renderWorkbench,
} from './workbench-v2-harness.mjs'

const SOURCE = await loadClientSource()
const ROOT = '/tmp/novel-works'
const CWD = ROOT + '/works/01_测试作品'
const EVENT_PATH = 'works/01_测试作品/01_novel/events/unit_v01_u01/001.md'

// The view's own pause length. Pinned here so that changing it is a visible
// decision rather than a silently weaker test: the fake clock below defers any
// timer at or above a second, so a longer pause would still be measured here.
const AUTOSAVE_DELAY_MS = 2000

const OUTLINE_EVENTS = {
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
}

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
  outline_events: OUTLINE_EVENTS,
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
const textOf = (mini, node) => mini.text(node)
const buttonWith = (mini, tree, label) =>
  find(mini, tree, (node) => node.type === 'button' && textOf(mini, node).trim() === label)
const surfaceOf = (mini, tree) => find(mini, tree, (node) => propsOf(node)['data-dn-prose'] === 'true')

/** One macrotask, so every pending promise chain in the client has settled. */
const macrotask = () => new Promise((done) => realSetTimeout(done, 0))

/**
 * A fake clock for the long timers only.
 *
 * The client reads `setTimeout` off the global at call time, so swapping it here
 * is what makes a two-second pause observable without waiting two seconds. Short
 * delays stay real: the mini renderer's own settle step is `setTimeout(…, 0)`, and
 * a fake that swallowed it would deadlock the test.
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
      // Drained before firing, so a callback that re-arms lands in a fresh queue
      // instead of being fired by this same call.
      for (const timer of pending.splice(0)) timer.fn()
    },
  }
}

/** Render the workbench with the event editor open on EVENT_PATH. */
async function renderEvent(extra = {}) {
  const environment = installShellEnvironment()
  const listeners = []
  // The harness's window accepts listeners and forgets them, which would make the
  // beforeunload registration invisible. Recording them is the point of the test.
  environment.window.addEventListener = (type, fn) => { listeners.push({ type, fn }) }
  environment.window.removeEventListener = (type, fn) => {
    const index = listeners.findIndex((row) => row.type === type && row.fn === fn)
    if (index >= 0) listeners.splice(index, 1)
  }
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const result = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: extra.catalog ?? CATALOG,
    files: extra.files ?? {
      [EVENT_PATH]: { path: EVENT_PATH, content: EVENT_CONTENT, version: 'e1' },
    },
    respond: extra.respond,
    layout: {
      selectedProjectId: 'p1',
      selectedStage: 'volumes',
      volumesView: 'outline',
      volumesPane: 'event',
      selectedFile: EVENT_PATH,
    },
  })
  return { ...result, environment, mini, listeners }
}

/** Type into the event's prose surface, the way a keystroke does. */
async function typeProse(mini, tree, element, blocks) {
  const region = attachProseRegion(mini, tree, blocks)
  surfaceOf(mini, tree)[0].props.onInput({ currentTarget: region })
  return await mini.render(element)
}

/** The story-save calls, split by phase. */
const saves = (calls) => calls.filter((call) => call.method === 'POST' && call.path.startsWith('/api/novel/story-save'))
const previews = (calls) => saves(calls).filter((call) => !call.body.confirm_token)
const applies = (calls) => saves(calls).filter((call) => Boolean(call.body.confirm_token))

test('自动保存：干净缓冲不排定时器，打字后按停手时长排一个', async (t) => {
  const clock = installFakeClock(t)
  const { tree, mini, element, calls, dispose } = await renderEvent()

  assert.equal(clock.pending.length, 0, '刚读完的正文不需要保存，因此不排定时器')
  assert.equal(buttonWith(mini, tree, '保存')[0].props.disabled, true, '干净缓冲上保存按钮是灰的')

  const dirty = await typeProse(mini, tree, element, ['雨没有停。', '新写的一段。'])
  assert.match(textOf(mini, dirty), /未保存/, '打字之后缓冲是脏的')
  assert.equal(clock.pending.length, 1, '打字排出一个定时器')
  assert.equal(clock.pending[0].delay, AUTOSAVE_DELAY_MS, '等的是停手时长，而不是每按一次键就写一次')
  assert.equal(saves(calls).length, 0, '打字本身不写盘')

  dispose()
  mini.unmount()
})

test('自动保存：停手后走两阶段保存，落的是这个事件的文档与它自己的基线', async (t) => {
  const clock = installFakeClock(t)
  const { tree, mini, element, calls, dispose } = await renderEvent()

  const dirty = await typeProse(mini, tree, element, ['雨没有停。', '新写的一段。'])
  const htmlBefore = String(propsOf(surfaceOf(mini, dirty)[0]).dangerouslySetInnerHTML.__html)

  clock.fire()
  const saved = await mini.render(element)

  assert.equal(clock.pending.length, 0, '触发之后定时器不再挂着，不会重复写')
  assert.equal(previews(calls).length, 1, '先要一次预览')
  assert.equal(applies(calls).length, 1, '再带着 confirm_token 落盘')
  const entry = previews(calls)[0].body.files[0]
  assert.equal(entry.path, EVENT_PATH, '写的是这个事件自己的文件')
  assert.equal(entry.kind, 'event', '按事件文档校验，而不是按章节')
  assert.equal(entry.body, '雨没有停。\n\n新写的一段。\n', '正文原样提交')
  assert.equal(entry.baseVersion, 'e1', '基线是读到的那一版')
  assert.equal(previews(calls)[0].body.confirm_token, undefined, '预览不带 confirm_token')
  assert.ok(applies(calls)[0].body.confirm_token, '应用阶段才带 confirm_token')

  assert.match(textOf(mini, saved), /已自动保存/, '状态说清这是自动保存的结果')
  assert.equal(buttonWith(mini, saved, '保存')[0].props.disabled, true, '写完之后保存按钮回到灰色')

  // The region's HTML is written only when the body was replaced from outside.
  // An autosave re-reads the file, so a `setDraft` there would rewrite the DOM
  // under the caret — the writer's cursor would jump mid-sentence.
  assert.equal(
    String(propsOf(surfaceOf(mini, saved)[0]).dangerouslySetInnerHTML.__html),
    htmlBefore,
    '自动保存不改写正文 DOM',
  )

  dispose()
  mini.unmount()
})

test('自动保存：再次打字把定时器重新排过，只有最后一份草稿落盘', async (t) => {
  const clock = installFakeClock(t)
  const { tree, mini, element, calls, dispose } = await renderEvent()

  const first = await typeProse(mini, tree, element, ['雨没有停。', '先写的。'])
  assert.equal(clock.pending.length, 1, '第一段字排出一个定时器')

  await typeProse(mini, first, element, ['雨没有停。', '改过的。'])
  assert.equal(clock.pending.length, 1, '第二段字把上一个定时器换掉，而不是再排一个')

  clock.fire()
  await mini.render(element)

  assert.equal(previews(calls).length, 1, '一次停手只写一次')
  assert.equal(
    previews(calls)[0].body.files[0].body,
    '雨没有停。\n\n改过的。\n',
    '写下去的是最后那份草稿，不是先写的那份',
  )

  dispose()
  mini.unmount()
})

test('自动保存：撞上并发修改就停在冲突，不自动重试', async (t) => {
  const clock = installFakeClock(t)
  const respond = ({ method, path, init }) => {
    if (method === 'POST' && path.startsWith('/api/novel/story-save')) {
      const body = init && init.body ? JSON.parse(init.body) : {}
      if (!body.confirm_token) {
        return {
          status: 200,
          value: {
            project_path: body.project_path,
            confirm_token: 'WRITE 1 FILES',
            confirmation_required: true,
            files: [{ path: body.files[0].path, action: 'update', changed: true }],
            summary: { total: 1, create: 0, update: 1, delete: 0, changed: 1 },
            blocking: [{ path: body.files[0].path, code: 'version_mismatch', message: '文件已在磁盘上被修改' }],
          },
        }
      }
    }
    return null
  }
  const { tree, mini, element, calls, dispose } = await renderEvent({ respond })

  const dirty = await typeProse(mini, tree, element, ['雨没有停。', '本地草稿。'])
  clock.fire()
  const conflicted = await mini.render(element)

  assert.equal(previews(calls).length, 1, '冲突在预览阶段就停下了')
  assert.equal(applies(calls).length, 0, '没有覆盖磁盘文件')
  assert.match(textOf(mini, conflicted), /冲突/, '顶栏报告冲突')
  assert.equal(buttonWith(mini, conflicted, '保存')[0].props.disabled, true, '解决之前保存是灰的')
  assert.ok(buttonWith(mini, conflicted, '采用远端版本')[0], '给出采用远端版本的出口')
  assert.ok(buttonWith(mini, conflicted, '保留本地草稿')[0], '给出保留本地草稿的出口')
  assert.equal(clock.pending.length, 0, '冲突期间不再排自动保存，否则会反复撞同一个冲突')

  clock.fire()
  await mini.render(element)
  assert.equal(saves(calls).length, 1, '剩下的定时器不会再写一次')

  dispose()
  mini.unmount()
})

test('自动保存：失败之后不自作主张重试，等作者再动笔', async (t) => {
  const clock = installFakeClock(t)
  const respond = ({ method, path }) => {
    if (method === 'POST' && path.startsWith('/api/novel/story-save')) {
      return {
        status: 422,
        value: { error: '未通过 novel.outline-event.v2 Spec 校验：ordinal 必须是整数', code: 'schema_invalid' },
      }
    }
    return null
  }
  const { tree, mini, element, calls, dispose } = await renderEvent({ respond })

  const dirty = await typeProse(mini, tree, element, ['雨没有停。', '本地草稿。'])
  clock.fire()
  const failed = await mini.render(element)

  assert.equal(saves(calls).length, 1, '试了一次')
  assert.match(textOf(mini, failed), /自动保存失败/, '失败要说清是自动保存失败')
  assert.equal(
    clock.pending.length,
    0,
    '同一个错误每两秒重试一次只会一直敲 Host，并把作者正在读的报错反复刷掉',
  )

  // Editing again is what re-arms it: a changed buffer is a new question.
  await typeProse(mini, dirty, element, ['雨没有停。', '改过之后。'])
  assert.equal(clock.pending.length, 1, '再动笔才重新排')

  dispose()
  mini.unmount()
})

test('⌘S / Ctrl+S 在正文里就地写盘，而不是让浏览器保存网页', async (t) => {
  installFakeClock(t)
  const { tree, mini, element, calls, dispose } = await renderEvent()

  let prevented = 0
  const press = (surface) => surface.props.onKeyDown({
    key: 's',
    metaKey: true,
    preventDefault: () => { prevented += 1 },
  })

  press(surfaceOf(mini, tree)[0])
  await mini.render(element)
  assert.equal(prevented, 1, '浏览器的保存被拦下')
  assert.equal(saves(calls).length, 0, '干净缓冲上按快捷键不写盘')

  const dirty = await typeProse(mini, tree, element, ['雨没有停。', '新写的一段。'])
  press(surfaceOf(mini, dirty)[0])
  const saved = await mini.render(element)

  assert.equal(saves(calls).length, 2, '快捷键走的是同一条两阶段保存')
  assert.match(textOf(mini, saved), /已保存/, '手动保存与自动保存用不同的措辞')

  dispose()
  mini.unmount()
})

test('未保存的草稿在关页面时被拦住，写完之后不再拦', async (t) => {
  const clock = installFakeClock(t)
  const { tree, mini, element, listeners, dispose } = await renderEvent()

  assert.equal(listeners.filter((row) => row.type === 'beforeunload').length, 0, '干净缓冲不拦关页面')

  const dirty = await typeProse(mini, tree, element, ['雨没有停。', '新写的一段。'])
  const guards = listeners.filter((row) => row.type === 'beforeunload')
  assert.equal(guards.length, 1, '脏缓冲挂上一个 beforeunload')

  // The handler must ask the browser rather than decide for it: a custom message
  // is ignored by every modern browser, and `returnValue` is what still counts.
  const event = { returnValue: undefined, preventDefault: () => { event.defaultPrevented = true } }
  guards[0].fn(event)
  assert.equal(event.defaultPrevented, true, '拦截由 preventDefault 表达')
  assert.equal(event.returnValue, '', 'returnValue 被置空，浏览器才会问一句')

  clock.fire()
  await mini.render(element)
  assert.equal(
    listeners.filter((row) => row.type === 'beforeunload').length,
    0,
    '写完之后拦人的钩子被摘掉',
  )

  dispose()
  mini.unmount()
})
