// V2 session isolation: the browsed work belongs to one conversation.
//
// The Host injects "which work this conversation is about" into the model's system
// prompt from what the workbench reports, so a browsed position that outlives its
// conversation is not a cosmetic leak: open a second conversation while the first
// one is browsing 作品一 and the second conversation is told it is about 作品一 too,
// and the model starts editing a work nobody opened there.
//
// One flat localStorage record for the whole tab is what made that happen. These
// assertions describe the replacement contract: the work is per conversation, the
// tab-wide chrome is not, and the Host is told the work of the conversation that is
// actually open.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  installShellEnvironment,
  instantiateClient,
  loadClientSource,
  renderWorkbench,
} from './workbench-v2-harness.mjs'

const SOURCE = await loadClientSource()
const ROOT = '/tmp/novel-works'
const CWD = ROOT + '/works/01_测试作品'
const LAYOUT_KEY = 'NOVEL_WORKBENCH_LAYOUT_V3'
const ACTIVE_PROJECT_PATH = '/api/novel/active-project'

const project = (id, title) => ({
  project_id: id,
  title,
  path: 'works/' + id,
  current_stage: '01_novel',
  aspect_ratio: '16:9',
  chapter_count: 0,
  chapters: [],
  first_chapter_path: null,
  episode_count: 0,
})

const CATALOG = {
  schema_version: 1,
  projects: [project('p1', '作品一'), project('p2', '作品二')],
  voices: [],
}

const propsOf = (node) => node.props || {}
const find = (mini, tree, predicate) => mini.collect(tree, (node) => predicate(node) === true)
const text = (mini, node) => mini.text(node)
const storedBlob = (environment) => JSON.parse(environment.localStorage.getItem(LAYOUT_KEY) || 'null')
const reports = (calls) => calls.filter((call) => call.path === ACTIVE_PROJECT_PATH)

/** The location chain the top bar is showing, ancestors first. */
const crumbs = (mini, tree) => find(mini, tree, (node) => String(propsOf(node)['data-dn-crumb'] || '') !== '')
  .map((node) => text(mini, node).trim())

/** Click one control and settle the tree again. */
async function click(mini, element, tree, predicate) {
  const target = find(mini, tree, predicate)[0]
  assert.ok(target, 'the control must be on screen before it can be clicked')
  target.props.onClick()
  return await mini.render(element)
}

const crumbButton = (name) => (node) => propsOf(node)['data-dn-crumb'] === name
const workCard = (title) => (node) => propsOf(node)['aria-label'] === '打开 ' + title

/** Move mainView retention, which is how the host marks the open conversation. */
function switchTo(sessions, sessionId) {
  for (const row of Object.values(sessions.byId)) {
    row.retainedBy = { mainView: row.id === sessionId ? 1 : 0 }
  }
}

/**
 * Mount the workbench over two conversations of the same workspace, the first open.
 * @param {object} [layout] - the position the first conversation starts from.
 * @returns {Promise<object>} the mount plus the mutable session store.
 */
async function mountTwoConversations(layout) {
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const sessions = {
    ids: ['s1', 's2'],
    byId: {
      s1: { id: 's1', cwd: CWD, retainedBy: { mainView: 1 } },
      s2: { id: 's2', cwd: CWD, retainedBy: { mainView: 0 } },
    },
    phase: 'ready',
  }
  const mounted = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: CATALOG,
    sessionsState: sessions,
    layout,
  })
  return { ...mounted, environment, mini, clientModule, sessions }
}

test('V2 a second conversation does not inherit the first one\'s work', async () => {
  const mounted = await mountTwoConversations({
    selectedProjectId: 'p1',
    selectedStage: 'overview',
    selectedFile: null,
  })
  const { mini, element, environment, sessions } = mounted

  assert.deepEqual(crumbs(mini, mounted.tree), ['作品库', '作品一', '作品总览'])

  // The writer browses to the other work, in this conversation.
  let tree = await click(mini, element, mounted.tree, crumbButton('library'))
  assert.deepEqual(crumbs(mini, tree), ['作品库'], 'the gallery names no work')
  tree = await click(mini, element, tree, workCard('作品二'))
  assert.deepEqual(crumbs(mini, tree), ['作品库', '作品二', '作品总览'])

  // A conversation that has never opened a work lands on the gallery.
  switchTo(sessions, 's2')
  tree = await mini.render(element)
  assert.deepEqual(crumbs(mini, tree), ['作品库'], 'a new conversation starts at the gallery')

  // Each conversation remembers its own position, and neither write drops the other.
  let records = storedBlob(environment).records
  assert.equal(records.s1.projectId, 'p2', 'the first conversation keeps its own work')
  assert.equal(records.s2, undefined, 'a conversation that opened nothing stores nothing')

  tree = await click(mini, element, tree, workCard('作品一'))
  assert.deepEqual(crumbs(mini, tree), ['作品库', '作品一', '作品总览'])
  records = storedBlob(environment).records
  assert.equal(records.s2.projectId, 'p1', 'the second conversation records its own work')
  assert.equal(records.s1.projectId, 'p2', 'writing one conversation leaves the other alone')

  // Going back restores what that conversation was looking at.
  switchTo(sessions, 's1')
  tree = await mini.render(element)
  assert.deepEqual(crumbs(mini, tree), ['作品库', '作品二', '作品总览'])
})

test('V2 the Host is told the work of the open conversation, not the last one browsed', async () => {
  const mounted = await mountTwoConversations({
    selectedProjectId: 'p1',
    selectedStage: 'overview',
    selectedFile: null,
  })
  const { mini, element, sessions, calls } = mounted

  const lastReport = () => reports(calls).at(-1)
  assert.equal(lastReport().body.project_id, 'p1')
  assert.match(lastReport().search, /session_id=s1/)

  // The leak the writer reported: the second conversation is about nothing, and the
  // Host has to be told so rather than left holding the first conversation's work.
  switchTo(sessions, 's2')
  await mini.render(element)
  assert.match(lastReport().search, /session_id=s2/)
  assert.equal(lastReport().body.project_id, null, 'a conversation with no work reports none')
  assert.equal(lastReport().body.path, null)
  assert.equal(lastReport().body.title, null)
})

test('V2 a read-only workbench never posts the active project', async () => {
  globalThis.__NW_READ_ONLY = true
  try {
    const mounted = await mountTwoConversations({
      selectedProjectId: 'p1',
      selectedStage: 'overview',
      selectedFile: null,
    })
    const { mini, element, calls } = mounted

    assert.equal(reports(calls).length, 0, 'loading a work must not write active-project in read-only mode')

    let tree = await click(mini, element, mounted.tree, crumbButton('library'))
    tree = await click(mini, element, tree, workCard('作品二'))
    assert.deepEqual(crumbs(mini, tree), ['作品库', '作品二', '作品总览'], 'selection still changes locally')
    assert.equal(reports(calls).length, 0, 'switching works must not write active-project in read-only mode')
  } finally {
    delete globalThis.__NW_READ_ONLY
  }
})

test('V2 the tab-wide chrome stays shared across conversations', async () => {
  const mounted = await mountTwoConversations({
    selectedProjectId: 'p1',
    selectedStage: 'overview',
    selectedFile: null,
    chatWidth: 520,
    chatCollapsed: true,
  })
  const { mini, element, environment, sessions } = mounted

  switchTo(sessions, 's2')
  let tree = await mini.render(element)
  const chatToggle = () => find(mini, tree, (node) => propsOf(node)['aria-label'] === '展开对话列')
  assert.equal(chatToggle().length, 1, 'the collapsed chat column is a tab setting, not a per-work one')

  // A write made in the second conversation keeps the first one's chrome and work.
  tree = await click(mini, element, tree, workCard('作品一'))
  assert.deepEqual(crumbs(mini, tree), ['作品库', '作品一', '作品总览'])
  const blob = storedBlob(environment)
  assert.equal(blob.chatWidth, 520)
  assert.equal(blob.chatCollapsed, true)
  assert.equal(blob.records.s1.projectId, 'p1')
})

test('V2 the composer entry reads the worktable state of its own conversation', async () => {
  // The two slot occupants stay mounted while the host switches conversations, so
  // they must not share one pinned position: an entry rendering for the new
  // conversation while the overlay still holds the old one must read the new one's
  // worktable state rather than the state the overlay is showing.
  const mounted = await mountTwoConversations({
    selectedProjectId: 'p1',
    selectedStage: 'overview',
    selectedFile: null,
  })
  const { mini, sessions } = mounted

  const toggle = mounted.registrations
    .find((entry) => entry.name === 'conversation.input.left').entry.owner
  const tree = await mini.render(mini.react.createElement(toggle, {
    sessionId: 's2',
    useSessions: (selector) => selector(sessions),
  }))

  const label = find(mini, tree, (node) => propsOf(node).className === 'dn-wb-entry-label')
  assert.equal(label.length, 1, 'the entry renders its label inside the workspace')
  assert.equal(text(mini, label[0]), '小说工作台', 'the entry reports the workbench is open')
})

test('V2 the catalogue is read for the conversation that is open, not the last one asked', async () => {
  // Two conversations of the SAME tab, each in a different checkout: one in a
  // worktree, one in the main checkout. One Novel Workbench process serves both, so the
  // Host resolves the workspace from the request's `session_id` — and the two
  // checkouts hold different outlines. A catalogue fetch that carries the other
  // conversation's id reports the other checkout's events, which is what made the
  // same unit read 9 events one moment and 11 the next.
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const WORKTREE = ROOT + '/.worktrees/demo-novel'
  const sessions = {
    ids: ['wt', 'main'],
    byId: {
      wt: { id: 'wt', cwd: WORKTREE, retainedBy: { mainView: 1 } },
      main: { id: 'main', cwd: ROOT, retainedBy: { mainView: 0 } },
    },
    phase: 'ready',
  }
  const unit = (count) => ({
    id: 'unit_v01_u01',
    volume_id: 'vol_part_1',
    order: 1,
    title: '示例章节',
    summary: '',
    events: Array.from({ length: count }, (_, i) => ({
      outline_text: '事件' + (i + 1), status: 'missing', path: '', ordinal: i + 1, word_count: 0,
    })),
    unbound: [],
  })
  const catalogFor = (count) => ({
    schema_version: 1,
    projects: [{
      ...project('demo-novel', '示例作品'),
      outline_events: { units: [unit(count)], event_count: count, written_count: 0 },
    }],
    voices: [],
  })
  // The Host answers per session, which is the whole point: each checkout has its
  // own root and its own outline, and the id in the request is the only thing that
  // picks one.
  const respond = ({ path, search }) => {
    const asked = new URLSearchParams(search).get('session_id')
    if (path.startsWith('/api/novel/context')) return { value: { root: asked === 'wt' ? WORKTREE : ROOT } }
    if (path.startsWith('/api/novel/catalog')) return { value: catalogFor(asked === 'wt' ? 9 : 11) }
    return undefined
  }
  const mounted = await renderWorkbench({
    cwd: WORKTREE,
    root: WORKTREE,
    environment,
    mini,
    clientModule,
    catalog: catalogFor(9),
    sessionsState: sessions,
    sessionId: 'wt',
    respond,
    layout: { selectedProjectId: 'demo-novel', selectedStage: 'volumes', selectedFile: null },
  })
  const { element, calls } = mounted
  // The stage a conversation is on is per session, so the second conversation needs
  // its own position: both are reading 示例作品's 卷与章, only the checkout differs.
  const blob = JSON.parse(environment.localStorage.getItem(LAYOUT_KEY))
  blob.records.main = { ...blob.records.wt }
  environment.localStorage.setItem(LAYOUT_KEY, JSON.stringify(blob))

  // The outline header states the event tally the author reads, which is exactly
  // what looked unstable: 9 events in the worktree, 11 in the main checkout.
  const tally = (tree) => (mini.text(tree).match(/·\s*(\d+) 事件/) || [])[1]
  const lastCatalog = () => calls.filter((call) => call.path === '/api/novel/catalog').at(-1)

  assert.match(lastCatalog().search, /session_id=wt/, 'the first read belongs to the open conversation')

  switchTo(sessions, 'main')
  const inMain = await mini.render(element)
  assert.match(lastCatalog().search, /session_id=main/, 'the read follows the conversation that is now open')
  assert.equal(tally(inMain), '11', 'the main checkout\'s outline is what that conversation sees')

  switchTo(sessions, 'wt')
  const backInWorktree = await mini.render(element)
  assert.match(lastCatalog().search, /session_id=wt/, 'switching back re-reads for this conversation')
  assert.equal(tally(backInWorktree), '9', 'the worktree\'s outline is what this conversation sees')
})

test('V2 a workbench that moved out of its checkout re-asks instead of vanishing', async () => {
  // 「选择工作目录」moves a blank conversation into the checkout the writer picked
  // (orca-worktree-session lib/client.js:325 -> prepare -> workingDirectory.set). The
  // conversation's `workingDirectory` projection then follows it, and the Host's
  // answer follows too — but a root remembered before the move does not, so the gate
  // compares the NEW cwd against the OLD root, answers other-workspace, and the
  // workbench disappears for the rest of the page's life with no way back but a reload.
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const WORKTREE = ROOT + '/.worktrees/demo-novel'
  const sessions = {
    ids: ['s1'],
    byId: { s1: { id: 's1', cwd: WORKTREE, retainedBy: { mainView: 1 } } },
    phase: 'ready',
  }
  let hostRoot = WORKTREE
  const respond = ({ path }) => {
    if (path.startsWith('/api/novel/context')) return { value: { root: hostRoot } }
    return undefined
  }
  const mounted = await renderWorkbench({
    cwd: WORKTREE,
    root: WORKTREE,
    environment,
    mini,
    clientModule,
    catalog: CATALOG,
    sessionsState: sessions,
    sessionId: 's1',
    respond,
    layout: { selectedProjectId: 'p1', selectedStage: 'overview', selectedFile: null },
  })
  const { element, calls } = mounted
  assert.ok(await mini.render(element), 'the workbench mounts inside the worktree')

  // The conversation is moved to the main checkout: the projection and the Host's
  // answer both change with it.
  hostRoot = ROOT
  sessions.byId.s1.projectionValues = { workingDirectory: ROOT }
  const afterMove = await mini.render(element)

  assert.ok(afterMove, 'the workbench still mounts: the conversation is inside the main checkout now')
  assert.deepEqual(crumbs(mini, afterMove), ['作品库', '作品一', '作品总览'],
    'and it shows this conversation\'s work')
  assert.equal(
    calls.filter((call) => call.path === '/api/novel/context').length, 2,
    'the Host was asked again after the move, instead of trusting the remembered root',
  )
})

test('V2 the first frame after a switch does not paint the other conversation\'s work', async () => {
  // The panel outlives the conversation, so the catalogue of the conversation that was
  // open is still in state when the next one becomes open. Rendering it for even one
  // commit shows the writer another conversation's works — and the composer entry that
  // names the work sits right beside it, so the two disagree for that frame.
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const sessions = {
    ids: ['a', 'b'],
    byId: {
      a: { id: 'a', cwd: CWD, retainedBy: { mainView: 1 } },
      b: { id: 'b', cwd: CWD, retainedBy: { mainView: 0 } },
    },
    phase: 'ready',
  }
  const OTHER = { schema_version: 1, projects: [project('p2', '作品二')], voices: [] }
  let releaseSecond = null
  let holdSecond = false
  const respond = async ({ path, search }) => {
    if (!path.startsWith('/api/novel/catalog')) return undefined
    const asked = new URLSearchParams(search).get('session_id')
    // Conversation b's read is held open, so the frame under test is exactly the one
    // painted while the new conversation's catalogue is still in flight.
    if (asked === 'b' && holdSecond) await new Promise((resolve) => { releaseSecond = resolve })
    return { value: asked === 'a' ? CATALOG : OTHER }
  }
  const mounted = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: CATALOG,
    sessionsState: sessions,
    sessionId: 'a',
    respond,
    layout: { selectedProjectId: 'p1', selectedStage: 'library', selectedFile: null },
  })
  const { element } = mounted
  assert.match(mini.text(await mini.render(element)), /作品一/, 'the first conversation sees its own works')

  holdSecond = true
  switchTo(sessions, 'b')
  const firstFrame = mini.text(await mini.render(element, { passes: 1 }))
  assert.doesNotMatch(firstFrame, /作品一/, 'the frame painted for b never shows a\'s works')

  holdSecond = false
  if (releaseSecond) releaseSecond()
  assert.match(mini.text(await mini.render(element)), /作品二/, 'and b sees its own works once they arrive')
})
