// V2 stage-view behaviour: each stage view is executed against a scripted Host
// API so the per-stage gates in the workbench layout contract are covered —
//   V2-3 novel: locate → edit → dirty → conflict → resolve → save
//   V2-4 production + voices: shot cards, ledger folding, filtering, binding
//   V2-5 screenplay: editor + source-reference drawer (search, cite, collapse)
//   V2-0/V2-2 library: gallery and empty state
//
// Interactions are fired through the rendered props and the tree is settled
// again, so these assertions describe behaviour rather than source text.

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
const CHAPTER = 'works/01_测试作品/01_novel/chapters/001.md'

const PROJECT = {
  project_id: 'p1',
  title: '测试作品',
  path: 'works/01_测试作品',
  current_stage: '01_novel',
  aspect_ratio: '16:9',
  chapter_count: 2,
  chapters: [
    { id: '001.md', ordinal: 1, title: '001_开篇', path: CHAPTER },
    { id: '002.md', ordinal: 2, title: '002_转折', path: 'works/01_测试作品/01_novel/chapters/002.md' },
  ],
  first_chapter_path: CHAPTER,
  episode_count: 1,
}

const CATALOG = {
  schema_version: 1,
  projects: [PROJECT],
  voices: [
    { id: 'v1', name: 'Adam', gender: '男', style: '沉稳', tags: ['叙事'], sample_path: 'assets/voices/v1.mp3', sample_exists: true },
    { id: 'v2', name: 'Bella', gender: '女', style: '清亮', tags: ['少女'], sample_path: 'assets/voices/v2.mp3', sample_exists: true },
    { id: 'v3', name: 'Cato', gender: '男', style: '苍老', tags: [], sample_path: '', sample_exists: false },
  ],
}

/** Render one stage with a fresh client instance and simulated shell. */

/** The prose surface of a settled tree. */
const surfaceOf = (mini, tree) => find(mini, tree, (node) => propsOf(node)['data-dn-prose'] === 'true')

/**
 * Type into the chapter's prose surface.
 *
 * The surface reads its text out of the DOM, so an edit is made by changing the
 * region and firing `onInput` — the same pair of events a keystroke produces.
 * @param {object} mini - the mini renderer.
 * @param {object} tree - the settled tree.
 * @param {object} element - the render root.
 * @param {string[]} blocks - the new paragraph texts.
 * @returns {Promise<object>} the tree after the edit.
 */
async function typeProse(mini, tree, element, blocks) {
  const region = attachProseRegion(mini, tree, blocks)
  surfaceOf(mini, tree)[0].props.onInput({ currentTarget: region })
  return await mini.render(element)
}

async function renderStage(stage, extra = {}) {
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const result = await renderWorkbench({
    cwd: extra.cwd ?? CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: extra.catalog ?? CATALOG,
    files: extra.files ?? {
      [CHAPTER]: { path: CHAPTER, content: '# 第一章\n\n正文内容。', version: 'v1' },
    },
    jobs: extra.jobs,
    respond: extra.respond,
    layout: {
      selectedProjectId: 'p1',
      selectedStage: stage,
      selectedFile: extra.selectedFile ?? CHAPTER,
      ...(extra.layout || {}),
    },
  })
  return { ...result, environment, mini }
}

// Text nodes carry no props, so guards are mandatory before reading them.
const propsOf = (node) => node.props || {}
const find = (mini, tree, predicate) => mini.collect(tree, (node) => predicate(node) === true)
const text = (mini, node) => mini.text(node)
const byClass = (mini, tree, className) =>
  find(mini, tree, (node) => String(propsOf(node).className || '').split(/\s+/).includes(className))
const buttonWith = (mini, tree, label) =>
  find(mini, tree, (node) => node.type === 'button' && text(mini, node).trim() === label)
const inputWithLabel = (mini, tree, label) =>
  find(mini, tree, (node) => (node.type === 'input' || node.type === 'select') && propsOf(node)['aria-label'] === label)
const settle = async () => { await new Promise((done) => setTimeout(done, 0)) }

test('V2 library stage renders one card per work and a count badge', async () => {
  const { tree, mini } = await renderStage('library')
  assert.ok(tree, 'the workbench must render for a workspace session')
  const cards = find(mini, tree, (node) => propsOf(node)['data-dn-card'] !== undefined)
  assert.equal(cards.length, 1, 'one card per project')
  assert.match(text(mini, cards[0]), /测试作品/)
  assert.match(text(mini, tree), /共 1 部作品/)
  assert.equal(byClass(mini, tree, 'dn-empty').length, 0, 'a populated library shows no empty state')
})

test('V2 a library card states the work, so the gallery is readable without opening anything', async () => {
  // The card is the work's whole representation on the landing page, so it carries
  // the work's own identity: what kind of work it is, who it is for, how much of it
  // exists, when it was last touched, and what it is about. A card that printed only
  // a title and a directory path made the writer open every work to tell them apart.
  const project = {
    project_id: 'p1',
    title: '测试作品',
    path: 'works/01_测试作品',
    current_stage: '01_novel',
    aspect_ratio: '16:9',
    chapter_count: 12,
    episode_count: 4,
    chapters: [],
    config: { default_engine: 'minimax-h3-ref2va' },
    bible_summary: {
      book: { genre: '玄幻仙侠', audience: '男频', premise: '一个关于旧账与灯火的故事。' },
      counts: { characters: 7, worldRules: 3 },
    },
    recent_edits: [{ path: '01_novel/chapters/001.md', name: '001_开篇', mtime_ms: Date.now() - 5 * 60000 }],
  }
  const { tree, mini } = await renderStage('library', { catalog: { schema_version: 1, projects: [project], voices: [] } })
  const card = find(mini, tree, (node) => propsOf(node)['data-dn-card'] !== undefined)[0]
  const shown = text(mini, card)
  for (const expected of ['测试作品', '玄幻仙侠', '男频', '12 章', '5 分钟前', '一个关于旧账与灯火的故事。']) {
    assert.ok(shown.includes(expected), 'the card must state ' + expected)
  }
  assert.ok(!shown.includes('works/01_测试作品'), 'the file-system path is plumbing and stays off the card')
  // The card is one control: the whole surface opens the work, so there is no
  // separate enter button competing with it.
  const openers = find(mini, card, (node) => node.type === 'button')
  assert.equal(openers.length, 1, 'the card is a single control')
  assert.equal(propsOf(openers[0])['aria-label'], '打开 测试作品')
})

test('V2 library stage shows an actionable empty state when no work exists', async () => {
  const { tree, mini } = await renderStage('library', { catalog: { schema_version: 1, projects: [], voices: [] } })
  const empty = byClass(mini, tree, 'dn-empty')
  assert.equal(empty.length, 1)
  assert.match(text(mini, empty[0]), /目录中暂无作品/)
  assert.match(text(mini, empty[0]), /works\//, 'the hint must say what to do, not only what is missing')
})

test('V2 新建作品 opens the wizard above the gallery, with visible feedback on the button', async () => {
  // The wizard used to render after the gallery: 1325px down an 860px viewport,
  // with the button unchanged. The click looked like it did nothing. It now opens
  // directly under the head, and the button itself reports the open state.
  const { tree, mini, element } = await renderStage('library')
  const opener = buttonWith(mini, tree, '+ 新建作品')[0]
  assert.ok(opener, 'the library offers + 新建作品')
  assert.equal(opener.props['aria-expanded'], 'false')

  opener.props.onClick()
  const opened = await mini.render(element)
  const wizard = find(mini, opened, (node) => propsOf(node)['data-dn-inception-wizard'] === 'true')
  assert.equal(wizard.length, 1, 'the wizard is mounted')
  assert.match(text(mini, wizard[0]), /新建作品 · 五步立项向导/)

  const all = mini.collect(opened, () => true)
  const wizardAt = all.indexOf(wizard[0])
  const galleryAt = all.indexOf(find(mini, opened, (node) => propsOf(node)['data-dn-gallery'] === 'true')[0])
  assert.ok(wizardAt >= 0 && galleryAt >= 0 && wizardAt < galleryAt,
    'the wizard renders before the gallery, so it is in the first screen')

  const closer = buttonWith(mini, opened, '收起新建向导')[0]
  assert.ok(closer, 'the opener states that the wizard is open')
  assert.equal(closer.props['aria-expanded'], 'true')
  closer.props.onClick()
  const closed = await mini.render(element)
  assert.equal(find(mini, closed, (node) => propsOf(node)['data-dn-inception-wizard'] === 'true').length, 0)
  assert.ok(buttonWith(mini, closed, '+ 新建作品')[0], 'the button returns to its closed label')
})

test('V2 an empty catalogue with the wizard open shows no "no match" prompt', async () => {
  // When the catalogue is empty AND the writer has opened the create wizard, the
  // page must not fall through to the "no search match" branch: there is no search
  // in play, and the wizard is the content. The bug rendered 没有匹配「」的作品
  // under an empty gallery the moment the wizard opened.
  const { tree, mini, element } = await renderStage('library', { catalog: { schema_version: 1, projects: [], voices: [] } })
  assert.match(text(mini, tree), /目录中暂无作品/, 'the empty prompt shows before the wizard opens')
  const opener = buttonWith(mini, tree, '+ 新建作品')[0]
  assert.ok(opener, 'the empty library still offers + 新建作品')
  opener.props.onClick()
  const opened = await mini.render(element)
  assert.doesNotMatch(text(mini, opened), /没有匹配/, 'an empty catalogue is not an empty search result')
  assert.equal(find(mini, opened, (node) => propsOf(node)['data-dn-inception-wizard'] === 'true').length, 1,
    'the wizard is what the empty page shows')
})

test('V2 library search matches title and genre case-insensitively', async () => {
  // Titles and genres can carry Latin letters (Starfall / Hard Sci-Fi), and the
  // writer types them in whatever case comes to hand, so the filter lowercases both
  // sides before comparing.
  const sci = {
    project_id: 'p1',
    title: 'Starfall',
    path: 'works/starfall',
    current_stage: '01_novel',
    chapter_count: 1,
    chapters: [],
    bible_summary: { book: { genre: 'Hard Sci-Fi', audience: '星际读者' } },
  }
  const { tree, mini, element } = await renderStage('library', { catalog: { schema_version: 1, projects: [sci], voices: [] } })
  const input = find(mini, tree, (node) => propsOf(node)['aria-label'] === '搜索作品')[0]
  assert.ok(input, 'the search field renders')

  input.props.onChange({ target: { value: 'STAR' } })
  let after = await mini.render(element)
  assert.ok(find(mini, after, (node) => propsOf(node)['data-dn-card'] !== undefined).length === 1,
    'an uppercase needle matches the Latin title')

  const input2 = find(mini, after, (node) => propsOf(node)['aria-label'] === '搜索作品')[0]
  input2.props.onChange({ target: { value: 'hard SCI-FI' } })
  after = await mini.render(element)
  assert.ok(find(mini, after, (node) => propsOf(node)['data-dn-card'] !== undefined).length === 1,
    'a mixed-case genre needle matches too')

  const input3 = find(mini, after, (node) => propsOf(node)['aria-label'] === '搜索作品')[0]
  input3.props.onChange({ target: { value: 'zzz' } })
  after = await mini.render(element)
  assert.match(text(mini, after), /没有匹配/, 'a real non-match still says so')
})

test('V2-3 novel stage loads the chapter through the file route', async () => {
  const { tree, mini, element, calls } = await renderStage('novel')
  // There is one surface, and it is writable on arrival: no 编辑 step, and no
  // second read-only copy of the same text to keep in step with it.
  const surfaces = surfaceOf(mini, tree)
  assert.equal(surfaces.length, 1, 'the chapter renders exactly one prose surface')
  assert.equal(propsOf(surfaces[0]).contentEditable, true, 'and it is editable')
  assert.ok(
    byClass(mini, tree, 'dn-chip').some((badge) => /已加载/.test(text(mini, badge))),
    'the loaded state is visible as a badge',
  )
  assert.equal(byClass(mini, tree, 'dn-note').length, 0, 'a clean load shows no warning note')
  assert.ok(calls.some((call) => call.method === 'GET' && call.path.includes('/api/novel/file')), 'loading reads the file route')

  const region = attachProseRegion(mini, tree, ['正文内容。'])
  surfaceOf(mini, tree)[0].props.onInput({ currentTarget: region })
  const opened = await mini.render(element)
  assert.match(text(mini, opened), /未保存/, 'the loaded prose is the working copy')
})

/**
 * A `respond` stub that reports a blocked save, the way the V2 route does.
 *
 * replace the old 412-from-the-file-write with a
 * `blocking` entry on the save preview, so the conflict tests target the route
 * that actually decides a conflict now.
 * @param {string} remoteBody - the prose the "disk" holds.
 * @param {object} [remoteFrontmatter] - the Frontmatter the "disk" holds.
 * @returns {Function} a `respond` function.
 */
function blockedSave(remoteBody, remoteFrontmatter = { schema: 'novel.chapter.v2', id: 'chapter_001', ordinal: 1 }) {
  return ({ method, path, init }) => {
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
    if (method === 'GET' && path.startsWith('/api/novel/file')) {
      return {
        status: 200,
        value: { path: CHAPTER, content: `---\nid: chapter_001\n---\n${remoteBody}`, version: 'file-2', data: remoteFrontmatter, body: remoteBody, has_frontmatter: true },
      }
    }
    return null
  }
}

test('V2-3 novel stage marks an edit dirty, then saves it with the base version', async () => {
  const { tree, mini, element, calls } = await renderStage('novel')
  assert.equal(buttonWith(mini, tree, '保存')[0].props.disabled, true, 'save is disabled on a clean buffer')

  const dirty = await typeProse(mini, tree, element, ['人工修改。'])

  assert.match(text(mini, dirty), /未保存/, 'a dirty buffer is reported')
  const save = buttonWith(mini, dirty, '保存')[0]
  assert.equal(save.props.disabled, false, 'save becomes available once dirty')
  assert.match(String(propsOf(save).className), /border-accent\/40/, 'the primary next action is emphasised')

  save.props.onClick()
  await settle()
  const saved = await mini.render(element)

  // the save is a V2 save carrying structured Frontmatter and the
  // body, applied with the typed token — not a pre-composed document.
  const saved_calls = calls.filter((call) => call.path === '/api/novel/story-save')
  assert.ok(saved_calls.length >= 1, 'saving must issue a V2 save')
  const applied = saved_calls.find((call) => call.body && call.body.confirm_token)
  assert.ok(applied, 'the save is applied with the confirmation token')
  const entry = applied.body.files[0]
  assert.equal(entry.kind, 'chapter')
  assert.equal(entry.baseVersion, 'v1', 'the write is based on the loaded version')
  assert.equal(entry.body, '人工修改。', 'the draft is what gets submitted as the body')
  assert.equal(typeof entry.frontmatterData, 'object', 'the metadata is submitted as structured data')
  assert.match(text(mini, saved), /已保存/, 'the saved state is reported')
})

test('V2-3 novel stage surfaces a conflict and resolves it by adopting the disk version', async () => {
  const { tree, mini, element } = await renderStage('novel', {
    respond: blockedSave('# 磁盘更新'),
  })

  const dirty = await typeProse(mini, tree, element, ['本地草稿'])
  buttonWith(mini, dirty, '保存')[0].props.onClick()
  await settle()
  const conflicted = await mini.render(element)

  assert.match(text(mini, conflicted), /冲突/, 'the conflict state is reported')
  assert.ok(buttonWith(mini, conflicted, '采用远端版本')[0], 'adopting the remote version is offered')
  assert.ok(buttonWith(mini, conflicted, '保留本地草稿')[0], 'keeping the local draft is offered')
  assert.equal(buttonWith(mini, conflicted, '保存')[0].props.disabled, true, 'saving stays blocked until resolved')

  buttonWith(mini, conflicted, '采用远端版本')[0].props.onClick()
  const resolved = await mini.render(element)
  // The surface is re-written from the disk body, which is what "adopting" means:
  // the HTML the browser will show is rebuilt, not just an internal string.
  const html = String(propsOf(surfaceOf(mini, resolved)[0]).dangerouslySetInnerHTML.__html)
  assert.match(html, /磁盘更新/, 'the disk version replaces the draft')
  assert.doesNotMatch(html, /本地草稿/, 'and the local draft is gone')
  assert.doesNotMatch(text(mini, resolved), /冲突/, 'the conflict clears once resolved')
})

test('V2-3 novel stage keeps the local draft when the user chooses it', async () => {
  const { tree, mini, element } = await renderStage('novel', {
    respond: blockedSave('# 磁盘更新'),
  })
  const dirty = await typeProse(mini, tree, element, ['本地草稿'])
  buttonWith(mini, dirty, '保存')[0].props.onClick()
  await settle()
  const conflicted = await mini.render(element)

  buttonWith(mini, conflicted, '保留本地草稿')[0].props.onClick()
  const kept = await mini.render(element)
  assert.match(text(mini, kept), /保留本地草稿/, 'the local draft survives')
  assert.doesNotMatch(text(mini, kept), /冲突/, 'the conflict clears once resolved')
})

test('V2-3 novel stage reports a read failure instead of showing an empty editor', async () => {
  const { tree, mini } = await renderStage('novel', { files: {} })
  assert.match(text(mini, tree), /读取失败/, 'a failed read is reported to the user')
  assert.ok(byClass(mini, tree, 'dn-note').length >= 1, 'a failure is shown as a note, not silently')
})

test('V2-4 production stage renders shots and folds ledger detail away', async () => {
  const jobs = {
    jobs: [
      { shot_id: 'shot-001', production_status: 'completed', prompt: '开场镜头', output_path: 'ep01/shot-001.mp4', input_hash: 'abc' },
      { shot_id: 'shot-002', production_status: 'failed', prompt: '雨夜对峙', failure_reason: '缺少 Picture 1' },
    ],
  }
  const { tree, mini } = await renderStage('production', { jobs })
  assert.ok(tree, 'the production stage renders')
  assert.ok(text(mini, tree).length > 0, 'the stage renders content')
  // The ledger the test hands in must actually reach the view. Without this the
  // fixture above is decorative: the stage would render its empty-state and every
  // assertion below would still pass, because they only check that *something*
  // rendered and that folded regions are labelled.
  const rendered = text(mini, tree)
  assert.match(rendered, /shot-001/, 'the ledger shot id reaches the stage')
  assert.match(rendered, /雨夜对峙/, 'the ledger prompt reaches the stage')
  // Debug fields belong in a folded region, never in the primary reading path.
  for (const node of find(mini, tree, (n) => n.type === 'details')) {
    assert.ok(/详情|账本|Ledger/i.test(text(mini, node)), 'every folded region is labelled')
  }
})

test('V2-4 production stage never fabricates media', async () => {
  const { tree, mini } = await renderStage('production', { jobs: { jobs: [] } })
  assert.doesNotMatch(text(mini, tree), /已生成视频|渲染完成|生成成功/, 'no view may claim a render that did not happen')
  assert.equal(find(mini, tree, (node) => node.type === 'video').length, 0, 'no video element without a real output file')
})

test('V2-4 voices stage filters the library and reports an honest count', async () => {
  const { tree, mini, element } = await renderStage('voices')
  assert.match(text(mini, tree), /显示 3 \/ 3/, 'the unfiltered count reflects the whole library')

  inputWithLabel(mini, tree, '筛选音色')[0].props.onChange({ target: { value: 'Adam' } })
  const filtered = await mini.render(element)
  assert.match(text(mini, filtered), /显示 1 \/ 3/, 'filtering narrows the count against the full library')
  assert.match(text(mini, filtered), /Adam/)
  assert.doesNotMatch(text(mini, filtered), /Bella/)

  inputWithLabel(mini, filtered, '筛选音色')[0].props.onChange({ target: { value: '不存在的音色' } })
  const none = await mini.render(element)
  assert.match(text(mini, none), /显示 0 \/ 3/)
  assert.ok(byClass(mini, none, 'dn-empty').length >= 1, 'an empty filter result explains itself')
})

test('V2-4 voices stage offers audition only for real samples', async () => {
  const { tree, mini } = await renderStage('voices')
  assert.equal(find(mini, tree, (node) => node.type === 'audio').length, 2, 'only voices with an existing sample offer audition')
  assert.match(text(mini, tree), /暂无可试听样本/, 'a missing sample is stated, not silently omitted')
  assert.ok(inputWithLabel(mini, tree, '按性别筛选音色')[0], 'the gender filter exists')
})

test('V2-5 screenplay stage keeps the reference drawer collapsed by default', async () => {
  const { tree, mini } = await renderStage('screenplay')
  assert.ok(tree, 'the screenplay stage renders')
  assert.equal(byClass(mini, tree, 'dn-ref').length, 0, 'the reference drawer starts collapsed')
  const open = find(mini, tree, (node) => node.type === 'button' && /原著参考/.test(propsOf(node)['aria-label'] || text(mini, node)))[0]
  assert.ok(open, 'a control opens the reference drawer')
})

test('V2-5 screenplay stage opens the drawer with search and citation, then reclaims the width', async () => {
  const { tree, mini, element } = await renderStage('screenplay')
  find(mini, tree, (node) => node.type === 'button' && /原著参考/.test(propsOf(node)['aria-label'] || text(mini, node)))[0].props.onClick()
  const opened = await mini.render(element)

  assert.equal(byClass(mini, opened, 'dn-ref').length, 1, 'the drawer opens')
  assert.ok(
    find(mini, opened, (node) => node.type === 'input' && /检索/.test(propsOf(node)['aria-label'] || propsOf(node).placeholder || ''))[0],
    'the drawer offers source search',
  )
  assert.ok(
    find(mini, opened, (node) => node.type === 'button' && /引用/.test(text(mini, node)))[0],
    'the drawer offers citation into the draft',
  )

  const close = find(mini, opened, (node) => node.type === 'button' && propsOf(node)['aria-label'] === '收起原著参考抽屉')[0]
  assert.ok(close, 'the drawer closes from its own header')
  close.props.onClick()
  const collapsed = await mini.render(element)
  assert.equal(byClass(mini, collapsed, 'dn-ref').length, 0, 'collapsing the drawer returns the width to the editor')
})

test('V2-5 screenplay stage always leaves exactly one editable script surface', async () => {
  const { tree, mini } = await renderStage('screenplay')
  assert.equal(find(mini, tree, (node) => node.type === 'textarea').length, 1, 'exactly one script textarea is editable')
})

test('V2 stages render nothing at all outside the Novel Workbench workspace', async () => {
  const { tree } = await renderStage('voices', { cwd: '/tmp/other-workspace' })
  assert.equal(tree, null, 'no stage may render for a foreign workspace')
})
