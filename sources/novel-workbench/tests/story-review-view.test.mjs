// Summary batch review surface contract (frame 08; slice P1).
//
// The Host half of this feature has existed since `story-review-route.mjs`
// landed, and `tests/story-review-route.test.mjs` already proves the wire and the
// state machine. This file proves the third thing that can break independently:
// that the UI exists, that it batches by the Host's volumes rather than its own
// arithmetic, that it marks a `generated` row 待审, that it never stages a write
// before the writer confirms, and that it never claims a row is `reviewed` on its
// own authority.
//
// It is driven through the real client against stubbed Host responses, so a
// missing binding or a bad prop name fails here rather than in the browser.

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { installShellEnvironment, instantiateClient, loadClientSource, renderWorkbench } from './workbench-v2-harness.mjs'
import { PATHS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import { scaffoldWork } from '../../../plugins/novel-workbench/runtime/core/src/story-scaffold.mjs'
import { handleStoryReview } from '../../../plugins/novel-workbench/runtime/core/src/story-review-route.mjs'
import { handleStorySave } from '../../../plugins/novel-workbench/runtime/core/src/story-save-route.mjs'
import { FileVersionStore } from '../../../plugins/novel-workbench/runtime/core/src/workspace-version.mjs'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')

const SOURCE = await loadClientSource()
const ROOT = '/tmp/novel-works'
const CWD = ROOT + '/works/01_测试作品'
const CHAPTER = 'works/01_测试作品/01_novel/chapters/001.md'

const CATALOG = {
  schema_version: 1,
  voices: [],
  projects: [{
    project_id: 'p1',
    title: '测试作品',
    path: 'works/01_测试作品',
    current_stage: '01_novel',
    aspect_ratio: '16:9',
    chapter_count: 3,
    first_chapter_path: CHAPTER,
    chapters: [
      { id: '001.md', ordinal: 1, title: '001_开篇', path: CHAPTER },
      { id: '002.md', ordinal: 2, title: '002_转折', path: 'works/01_测试作品/01_novel/chapters/002.md' },
      { id: '003.md', ordinal: 3, title: '003_收束', path: 'works/01_测试作品/01_novel/chapters/003.md' },
    ],
    canon_files: [],
    outline_files: [],
    config: {},
  }],
}

/**
 * Load the review fragment plus its dependencies into one scope, so the pure
 * helpers can be asserted without a DOM.
 * @returns {object} the fragment's top-level names.
 */
function loadReviewScope() {
  const files = ['constants.js', 'runtime.js', 'styles.js', 'ui.js', 'story/radar.js', 'story/tracks.js', 'story/ripple.js', 'story/bible.js', 'story/panel.js', 'views/novel.js', 'views/review.js']
  const src = files.map((file) => readFileSync(resolve(CLIENT_DIR, file), 'utf8')).join('\n')
  const factory = new Function(
    'React',
    'h',
    'Icon',
    src + '\nreturn { REVIEW_FILTERS, REVIEW_STATUS_PRESENTATION, reviewStatusPresentation,'
      + ' isPendingReview, summaryLength, summaryHint, reviewProgress, reviewFilterValue,'
      + ' canAcceptSummary, reviewDecisionFor }\n',
  )
  return factory({}, () => {}, () => {})
}

/**
 * A review queue shaped exactly like `handleStoryReview`'s GET body for a work
 * with two real volumes plus a planned one (the batch is the volume).
 * @param {{filter?: string|null}} [options]
 * @returns {object} the queue payload.
 */
function reviewQueue(options = {}) {
  const filter = options.filter ?? null
  return {
    project_path: 'works/01_测试作品',
    mode: 'by_volume',
    batch_rule: '按 blueprint.yaml 的实际卷结构分批（含计划中的卷与暂存区）',
    total: 3,
    counts: { empty: 1, generated: 1, reviewed: 1 },
    filter,
    batches: [
      {
        key: 'vol_1',
        title: '第一卷 · 起',
        volume_status: 'drafting',
        chapters: [{
          id: '001.md',
          ordinal: 1,
          path: CHAPTER,
          summary: '甲在雨夜收到一封没有署名的信，收信人却是三年前已经下葬的人。',
          summary_status: 'reviewed',
          excerpt: '雨落在青石板上。',
          excerpt_truncated: false,
          issues: [{ severity: 'info', code: 'chapter_summary_empty', message: '本章尚无摘要' }],
        }],
      },
      {
        key: 'vol_2',
        title: '第二卷 · 承',
        volume_status: 'planned',
        chapters: [{
          id: '002.md',
          ordinal: 2,
          path: 'works/01_测试作品/01_novel/chapters/002.md',
          summary: '甲顺着信上的墨迹查到一间早已停业的当铺。',
          summary_status: 'generated',
          excerpt: '当铺的门板落着灰。',
          excerpt_truncated: true,
          issues: [],
        }],
      },
      {
        key: '\u0000unassigned',
        title: '未定卷（暂存区）',
        volume_status: null,
        chapters: [{
          id: '003.md',
          ordinal: 3,
          path: 'works/01_测试作品/01_novel/chapters/003.md',
          summary: '',
          summary_status: 'empty',
          excerpt: '',
          excerpt_truncated: false,
          issues: [],
        }],
      },
    ],
  }
}

/**
 * Render the 小说 stage with a scripted review route.
 * @param {{queue?: Function, respond?: Function}} [options]
 * @returns {Promise<object>} the settled harness result.
 */
async function renderReviewStage(options = {}) {
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const result = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: options.catalog ?? CATALOG,
    files: {},
    respond: async (call) => {
      if (options.respond) {
        const custom = await options.respond(call)
        if (custom) return custom
      }
      if (call.path.startsWith('/api/novel/review')) {
        if (call.method === 'GET') {
          const query = new URLSearchParams(call.search || '')
          const payload = options.queue
            ? await options.queue({ filter: query.get('filter'), method: call.method })
            : reviewQueue({ filter: query.get('filter') })
          return { value: payload }
        }
        // Phase one: no token means preview. Phase two: with a token, apply.
        const body = call.init && call.init.body ? JSON.parse(call.init.body) : {}
        if (!body.confirm_token) {
          return {
            value: {
              project_path: body.project_path,
              confirm_token: 'WRITE ' + body.decisions.length + ' FILES',
              confirmation_required: true,
              files: body.decisions.map((decision) => ({ path: 'chapters/' + decision.id, action: 'update' })),
              updates: body.decisions.map((decision) => ({ id: decision.id, from: 'generated', to: 'reviewed' })),
            },
          }
        }
        return {
          value: {
            project_path: body.project_path,
            status: 'written',
            written: body.decisions.map((decision) => ({ path: 'chapters/' + decision.id, action: 'update' })),
            unwritten: [],
            skipped: [],
          },
        }
      }
      return null
    },
    layout: {
      selectedProjectId: 'p1',
      selectedStage: 'novel',
      selectedFile: CHAPTER,
    },
  })
  await mini.render(result.element)
  return { ...result, mini }
}

const propsOf = (node) => node.props || {}
const find = (mini, tree, predicate) => mini.collect(tree, (node) => predicate(node) === true)
const textOf = (mini, node) => mini.text(node)
const byAttr = (mini, tree, attr, value) =>
  find(mini, tree, (node) => propsOf(node)[attr] === value)
const buttonByAttr = (mini, tree, attr, value) =>
  find(mini, tree, (node) => node.type === 'button' && propsOf(node)[attr] === value)

/** Switch the 小说 stage to the review sub-view. */
async function openReview(result) {
  const switchToReview = buttonByAttr(result.mini, result.tree, 'data-dn-novel-mode', 'review')
  assert.equal(switchToReview.length, 1, 'the 小说 stage must offer a 摘要审阅 mode')
  switchToReview[0].props.onClick()
  result.tree = await result.mini.render(result.element)
  return result
}

/** Fire a button's click handler and settle the tree in place. */
async function click(result, node) {
  assert.ok(node, 'the control must exist before it can be clicked')
  node.props.onClick()
  result.tree = await result.mini.render(result.element)
  return result
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

test('F1 the filter list maps to the Host filter values, with 全部 meaning none', () => {
  const scope = loadReviewScope()
  assert.deepEqual(scope.REVIEW_FILTERS.map((entry) => entry.label), ['全部', '待审', '已审阅'])
  assert.equal(scope.reviewFilterValue('all'), null)
  assert.equal(scope.reviewFilterValue('generated'), 'generated')
  assert.equal(scope.reviewFilterValue('reviewed'), 'reviewed')
  assert.equal(scope.reviewFilterValue('nonsense'), null, 'an unknown filter must not reach the Host')
})

test('F1 only a generated row is 待审', () => {
  const scope = loadReviewScope()
  assert.equal(scope.isPendingReview({ summary_status: 'generated' }), true)
  assert.equal(scope.isPendingReview({ summary_status: 'reviewed' }), false)
  assert.equal(scope.isPendingReview({ summary_status: 'empty' }), false)
  assert.equal(scope.isPendingReview({}), false, 'a missing status is empty, never pending')
  assert.equal(scope.isPendingReview(null), false)
  // A `generated` row and a `reviewed` row must not read the same.
  assert.notEqual(
    scope.reviewStatusPresentation('generated').label,
    scope.reviewStatusPresentation('reviewed').label,
  )
  assert.equal(scope.reviewStatusPresentation('generated').tone, 'warn')
  assert.equal(scope.reviewStatusPresentation('reviewed').tone, 'ok')
})

test('F1 the character hint counts code points and reports the 40–80 range', () => {
  const scope = loadReviewScope()
  // Counted as characters, not UTF-16 units: an emoji is one character to the
  // contract and two to `.length`.
  assert.equal(scope.summaryLength('😀'), 1)
  assert.equal(scope.summaryLength(''), 0)
  assert.equal(scope.summaryHint('').inRange, false)
  assert.equal(scope.summaryHint('甲'.repeat(39)).inRange, false, '39 is below the budget')
  assert.equal(scope.summaryHint('甲'.repeat(40)).inRange, true, '40 is inside the budget')
  assert.equal(scope.summaryHint('甲'.repeat(80)).inRange, true, '80 is inside the budget')
  assert.equal(scope.summaryHint('甲'.repeat(81)).inRange, false, '81 is above the budget')
  assert.match(scope.summaryHint('甲'.repeat(5)).hint, /40–80/)
})

test('F1 progress counts reviewed over every chapter, not over the filtered selection', () => {
  const scope = loadReviewScope()
  const progress = scope.reviewProgress({ counts: { empty: 5, generated: 3, reviewed: 7 }, total: 7 })
  assert.equal(progress.reviewed, 7)
  assert.equal(progress.total, 15, 'the denominator is the whole work')
  assert.equal(progress.label, '已审阅 7 / 15')
  const empty = scope.reviewProgress(null)
  assert.equal(empty.reviewed, 0)
  assert.equal(empty.total, 0)
})

test('F1 a decision carries text only for edit_and_accept', () => {
  const scope = loadReviewScope()
  const entry = { id: '002.md', summary: '已经写好的一段摘要文本，长度足够。' }
  assert.deepEqual(scope.reviewDecisionFor(entry, 'accept'), { id: '002.md', action: 'accept' })
  assert.deepEqual(scope.reviewDecisionFor(entry, 'send_back'), { id: '002.md', action: 'send_back' })
  assert.deepEqual(
    scope.reviewDecisionFor(entry, 'edit_and_accept', '改过的摘要'),
    { id: '002.md', action: 'edit_and_accept', summary: '改过的摘要' },
  )
})

test('F1 accept is refused on a row with no summary text', () => {
  // The Host refuses the WHOLE batch with 422 `summary_missing_text` when one
  // decision has no text, so staging an `accept` on an 「未写」 row would silently
  // block every other decision submitted with it (blind review, P0/P1 seat,
  // item 11). Exactly one predicate decides this, and the button reads it too.
  const scope = loadReviewScope()
  for (const summary of ['', '   ', null, undefined]) {
    const entry = { id: '003.md', summary, summary_status: 'empty' }
    assert.equal(scope.canAcceptSummary(entry), false, `canAcceptSummary must refuse ${JSON.stringify(summary)}`)
    assert.equal(scope.reviewDecisionFor(entry, 'accept'), null, 'accept must not be stageable without text')
    assert.deepEqual(scope.reviewDecisionFor(entry, 'send_back'), { id: '003.md', action: 'send_back' },
      'send_back stays available: it is the action that asks for a rewrite')
  }
  assert.equal(scope.canAcceptSummary({ id: '002.md', summary: '有文本' }), true)
})

test('F1 the surface never fabricates a target state or an actor', () => {
  // `record_generated` is issued by the external generator, not by this surface
  // (non-goal 4), so there is deliberately no client helper for it — the route
  // accepting all four actions is proven against the route itself below.
  const source = readFileSync(resolve(CLIENT_DIR, 'views/review.js'), 'utf8')
  assert.doesNotMatch(source, /action:\s*'reviewed'/, 'the client must never send a `reviewed` target')
  assert.doesNotMatch(source, /\bactor\b\s*:/, 'the client must never send an actor: the route does not forward one')
  assert.doesNotMatch(source, /recordGeneratedDecision/, 'the dead client-side generator helper must stay deleted')
})

// ── Rendered behaviour ───────────────────────────────────────────────────────

test('F1 the 小说 stage hosts the review surface as a sub-view', async () => {
  const result = await renderReviewStage()
  try {
    const modes = byAttr(result.mini, result.tree, 'data-dn-novel-mode', 'review')
    assert.equal(modes.length, 1, 'the review surface is a sub-view of 小说')
    const edits = byAttr(result.mini, result.tree, 'data-dn-novel-mode', 'edit')
    assert.equal(edits.length, 1, 'the chapter editor remains reachable')
    await openReview(result)
    const rows = byAttr(result.mini, result.tree, 'data-dn-review-row', '002.md')
    assert.equal(rows.length, 1, 'the review queue renders its chapter rows')
  } finally {
    result.dispose()
  }
})

test('F1 the queue batches by the blueprint volumes, including a planned volume and the overflow', async () => {
  // the batch count equals the blueprint's real volume count (planned
  // volumes and the holding area included). The client must not re-batch.
  const result = await renderReviewStage()
  try {
    await openReview(result)
    const batches = find(result.mini, result.tree, (node) => propsOf(node)['data-dn-review-batch'] !== undefined)
    assert.deepEqual(
      batches.map((node) => propsOf(node)['data-dn-review-batch']),
      ['vol_1', 'vol_2', '\u0000unassigned'],
      'one group per Host batch, in the Host order',
    )
    const body = textOf(result.mini, result.tree)
    assert.match(body, /第一卷 · 起/)
    assert.match(body, /第二卷 · 承/)
    assert.match(body, /未定卷（暂存区）/, 'the draft-overflow unit is not silently dropped')
    assert.match(body, /计划中/, 'a planned volume is still a review unit')
  } finally {
    result.dispose()
  }
})

test('F1 a generated row carries the 待审 marker beside the chapter it belongs to', async () => {
  const result = await renderReviewStage()
  try {
    await openReview(result)
    const pending = byAttr(result.mini, result.tree, 'data-dn-review-row', '002.md')[0]
    assert.ok(pending, 'the generated chapter has a row')
    assert.equal(propsOf(pending)['data-dn-review-status'], 'generated')
    assert.match(textOf(result.mini, pending), /待审/, 'the row must be marked 待审')

    // The marker is specific to the generated row, not painted on every row.
    const reviewed = byAttr(result.mini, result.tree, 'data-dn-review-row', '001.md')[0]
    assert.equal(propsOf(reviewed)['data-dn-review-status'], 'reviewed')
    assert.doesNotMatch(textOf(result.mini, reviewed), /待审/)
    assert.match(textOf(result.mini, reviewed), /已审阅/)
  } finally {
    result.dispose()
  }
})

test('F1 the row shows the chapter, its draft summary, its body excerpt and its issues', async () => {
  const result = await renderReviewStage()
  try {
    await openReview(result)
    const row = byAttr(result.mini, result.tree, 'data-dn-review-row', '001.md')[0]
    const body = textOf(result.mini, row)
    assert.match(body, /第 1 章/)
    assert.match(body, /001\.md/, 'the row identifies the chapter from `id`/`path`')
    assert.match(body, /没有署名的信/, 'the draft summary is the thing being judged')
    assert.match(body, /雨落在青石板上/, 'the reviewer can see the chapter the summary belongs to')
    assert.match(body, /本章尚无摘要/, 'the Host-validated issues are shown')

    const truncated = byAttr(result.mini, result.tree, 'data-dn-review-row', '002.md')[0]
    assert.match(textOf(result.mini, truncated), /已截断/, 'a truncated excerpt says so')
  } finally {
    result.dispose()
  }
})

test('F1 every row offers 接受 / 修改并接受 / 退回重生成', async () => {
  const result = await renderReviewStage()
  try {
    await openReview(result)
    for (const id of ['001.md', '002.md', '003.md']) {
      assert.equal(buttonByAttr(result.mini, result.tree, 'data-dn-review-accept', id).length, 1, '接受 for ' + id)
      assert.equal(buttonByAttr(result.mini, result.tree, 'data-dn-review-edit', id).length, 1, '修改并接受 for ' + id)
      assert.equal(buttonByAttr(result.mini, result.tree, 'data-dn-review-sendback', id).length, 1, '退回重生成 for ' + id)
    }
  } finally {
    result.dispose()
  }
})

test('F1 修改并接受 opens an editable draft with a live counter', async () => {
  const result = await renderReviewStage()
  try {
    await openReview(result)
    await click(result, buttonByAttr(result.mini, result.tree, 'data-dn-review-edit', '002.md')[0])
    const counter = byAttr(result.mini, result.tree, 'data-dn-review-counter', '002.md')
    assert.equal(counter.length, 1, 'the editor shows a character counter')
    const area = find(result.mini, result.tree, (node) => node.type === 'textarea' && propsOf(node)['aria-label'] === '修改摘要')
    assert.equal(area.length, 1, 'the draft is editable')
    assert.match(String(propsOf(area[0]).value), /当铺/, 'it starts from the Host draft, not from empty')
    area[0].props.onChange({ target: { value: '短' } })
    result.tree = await result.mini.render(result.element)
    const after = byAttr(result.mini, result.tree, 'data-dn-review-counter', '002.md')
    assert.match(textOf(result.mini, after[0]), /40–80/, 'out of budget is visible')
  } finally {
    result.dispose()
  }
})

test('F1 nothing is written until the writer confirms, and the apply carries the token', async () => {
  // The whole point of the two-phase contract: staging a decision is local state.
  const result = await renderReviewStage()
  try {
    await openReview(result)
    const reviewCalls = () => result.calls.filter((call) => call.path.startsWith('/api/novel/review'))
    assert.equal(reviewCalls().filter((call) => call.method === 'POST').length, 0, 'opening the queue writes nothing')

    await click(result, buttonByAttr(result.mini, result.tree, 'data-dn-review-accept', '002.md')[0])
    assert.equal(reviewCalls().filter((call) => call.method === 'POST').length, 0, 'staging a decision writes nothing')

    // Phase one: the first submit previews and must not carry a token.
    await click(result, buttonByAttr(result.mini, result.tree, 'data-dn-review-submit', 'true')[0])
    const previews = reviewCalls().filter((call) => call.method === 'POST')
    assert.equal(previews.length, 1)
    assert.equal(previews[0].body.confirm_token, undefined, 'the preview must not carry a write token')
    assert.deepEqual(previews[0].body.decisions, [{ id: '002.md', action: 'accept' }])

    // The confirmation surface is present, and the apply is a separate gesture.
    const apply = buttonByAttr(result.mini, result.tree, 'data-dn-review-apply', 'true')
    assert.equal(apply.length, 1, 'the preview opens a confirmation')
    const dialog = find(result.mini, result.tree, (node) => propsOf(node).role === 'dialog')
    assert.equal(dialog.length, 1, 'the confirmation is a real modal dialog')

    await click(result, apply[0])
    const posts = reviewCalls().filter((call) => call.method === 'POST')
    assert.equal(posts.length, 2)
    assert.equal(posts[1].body.confirm_token, 'WRITE 1 FILES', 'the apply carries the Host-issued token')
    assert.deepEqual(posts[1].body.decisions, [{ id: '002.md', action: 'accept' }])
  } finally {
    result.dispose()
  }
})

test('F1 cancelling the confirmation writes nothing', async () => {
  const result = await renderReviewStage()
  try {
    await openReview(result)
    await click(result, buttonByAttr(result.mini, result.tree, 'data-dn-review-accept', '001.md')[0])
    await click(result, buttonByAttr(result.mini, result.tree, 'data-dn-review-submit', 'true')[0])
    const apply = buttonByAttr(result.mini, result.tree, 'data-dn-review-apply', 'true')[0]
    assert.ok(apply)
    // The harness document records nothing, so the cancel button drives the
    // dismissal here; the Escape path is covered in tests/ui-primitives.test.mjs,
    // and both routes call the same `onClose`.
    const cancel = find(result.mini, result.tree, (node) => node.type === 'button' && textOf(result.mini, node).trim() === '取消')
    assert.ok(cancel.length >= 1)
    await click(result, cancel[0])
    assert.equal(find(result.mini, result.tree, (node) => propsOf(node).role === 'dialog').length, 0, 'the dialog closed')
    const posts = result.calls.filter((call) => call.path.startsWith('/api/novel/review') && call.method === 'POST')
    assert.equal(posts.length, 1, 'only the preview was sent; no token was ever applied')
    assert.equal(posts.every((call) => call.body.confirm_token === undefined), true)
  } finally {
    result.dispose()
  }
})

test('F1 the filter is the Host query parameter, and the queue is re-read', async () => {
  const result = await renderReviewStage()
  try {
    await openReview(result)
    await click(result, buttonByAttr(result.mini, result.tree, 'data-dn-review-filter', 'generated')[0])
    const gets = result.calls.filter((call) => call.path.startsWith('/api/novel/review') && call.method === 'GET')
    assert.ok(gets.length >= 2, 'changing the filter re-reads the queue')
    assert.match(gets[gets.length - 1].search, /filter=generated/, 'the filter maps to the query parameter')
  } finally {
    result.dispose()
  }
})

test('F1 a review_requires_human rejection is surfaced and never retried as a write', async () => {
  // the human boundary is the Host's, and the UI must not paper over
  // a rejection by re-submitting something else.
  const result = await renderReviewStage({
    respond: async ({ path, method }) => {
      if (path.startsWith('/api/novel/review') && method === 'POST') {
        return {
          status: 422,
          value: {
            error: '非人工主体不得将摘要置为 reviewed',
            code: 'review_requires_human',
            rejected: [{ id: '002.md', code: 'review_requires_human', message: '非人工主体不得将摘要置为 reviewed' }],
          },
        }
      }
      return null
    },
  })
  try {
    await openReview(result)
    await click(result, buttonByAttr(result.mini, result.tree, 'data-dn-review-accept', '002.md')[0])
    await click(result, buttonByAttr(result.mini, result.tree, 'data-dn-review-submit', 'true')[0])
    const body = textOf(result.mini, result.tree)
    assert.match(body, /review_requires_human|非人工主体/, 'the rejection is shown to the writer')
    const posts = result.calls.filter((call) => call.path.startsWith('/api/novel/review') && call.method === 'POST')
    assert.equal(posts.length, 1, 'a rejected submit is not retried automatically')
    assert.equal(find(result.mini, result.tree, (node) => propsOf(node).role === 'dialog').length, 0, 'no confirmation is offered for a rejected submit')
  } finally {
    result.dispose()
  }
})

test('F1 a Flat work is a single whole-book batch and renders without volume grouping', async () => {
  const result = await renderReviewStage({
    queue: () => ({
      project_path: 'works/01_测试作品',
      mode: 'whole_book',
      batch_rule: 'Flat 作品（volumes: []）为单批',
      total: 1,
      counts: { empty: 0, generated: 1, reviewed: 0 },
      filter: null,
      batches: [{
        key: 'whole_book',
        title: '全书',
        chapters: [{
          id: '001.md',
          ordinal: 1,
          path: CHAPTER,
          summary: '甲在雨夜收到一封信。',
          summary_status: 'generated',
          excerpt: '',
          excerpt_truncated: false,
          issues: [],
        }],
      }],
    }),
  })
  try {
    await openReview(result)
    const batches = find(result.mini, result.tree, (node) => propsOf(node)['data-dn-review-batch'] !== undefined)
    assert.deepEqual(batches.map((node) => propsOf(node)['data-dn-review-batch']), ['whole_book'])
    assert.match(textOf(result.mini, result.tree), /全书/)
  } finally {
    result.dispose()
  }
})

test('F1 an empty filter result is an honest empty state, not a crash', async () => {
  const result = await renderReviewStage({
    queue: () => ({
      project_path: 'works/01_测试作品',
      mode: 'whole_book',
      batch_rule: '',
      total: 0,
      counts: { empty: 0, generated: 0, reviewed: 0 },
      filter: 'generated',
      batches: [],
    }),
  })
  try {
    await openReview(result)
    assert.match(textOf(result.mini, result.tree), /没有章节/)
  } finally {
    result.dispose()
  }
})

// ── End-to-end: the real Host payload, not a hand-authored one ────────────────
//
// Everything above drives the client with a payload this file wrote by hand, and
// that is exactly how a UI ends up reading a field the Host never sends: the
// fixture is richer than the wire, so the test cannot fail. These cases build the
// queue with the real route and feed the real body into the real client.

/**
 * Scaffold a 2-volume work, author chapters into it, and return the queue the
 * route really produces.
 * @returns {Promise<{root: string, body: object, projectPath: string}>} the fixture.
 */
async function realReviewQueue() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-review-view-'))
  const projectPath = 'works/w'
  scaffoldWork({ workspaceRoot: root, slug: 'w', title: '审阅作品', volumes: 2 })
  rmSync(join(root, projectPath, PATHS.chaptersDir, 'chapter_001_序章.md'), { force: true })

  const resolveProjectPath = (value) => {
    assert.equal(value, projectPath)
    return { normalized: projectPath, absolute: join(root, projectPath) }
  }
  const store = new FileVersionStore(root)

  // One chapter per summary state, split across both blueprint volumes and the
  // holding area, so the batch count is a real consequence of the blueprint.
  const authored = [
    { ordinal: 1, volumeId: 'vol_part_1', summary_status: 'reviewed', summary: '甲在雨夜收到一封没有署名的信，收信人却是三年前已经下葬的人。' },
    { ordinal: 2, volumeId: 'vol_part_1', summary_status: 'generated', summary: '甲顺着信上的墨迹查到一间早已停业的当铺，并在柜台下发现同样的笔迹。' },
    { ordinal: 3, volumeId: 'vol_part_2', summary_status: 'empty', summary: '' },
    { ordinal: 4, volumeId: null, summary_status: 'generated', summary: '甲把证据封进铁盒，交给一个从不相识的守夜人保管，并留下第二把钥匙。' },
  ]

  for (const spec of authored) {
    const id = 'chapter_' + String(spec.ordinal).padStart(3, '0')
    const files = [{
      path: projectPath + '/' + PATHS.chaptersDir + '/' + id + '_第' + spec.ordinal + '章.md',
      kind: 'chapter',
      frontmatterData: {
        schema: 'novel.chapter.v2',
        id,
        ordinal: spec.ordinal,
        volume_id: spec.volumeId,
        title: '第' + spec.ordinal + '章',
        word_count: 0,
        summary: spec.summary,
        summary_status: spec.summary_status,
        follow_goal: '',
        story_events: {
          entities_active: [], locations_active: [], state_changes: [],
          character_state_changes: {}, relationship_changes: [], domain_state: {},
          resources_changed: [], open_threads: [], continuity_updates: [],
          foreshadowing: [], plot_notes: [], context: '',
        },
      },
      body: '\n# 第' + spec.ordinal + '章\n\n正文内容，用于摘录。\n',
    }]
    const preview = await handleStorySave({ input: { project_path: projectPath, files }, workspaceRoot: root, resolveProjectPath })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    await handleStorySave({
      input: { project_path: projectPath, files, confirm_token: preview.body.confirm_token },
      workspaceRoot: root,
      resolveProjectPath,
    })
  }

  const result = await handleStoryReview({
    input: {},
    projectPathFromQuery: projectPath,
    filter: null,
    workspaceRoot: root,
    resolveProjectPath,
    store,
  })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  return { root, body: result.body, projectPath }
}

test('F1 the real route payload carries every field the client reads', async () => {
  // Guards the drift this fixture existed to hide: if the Host stops sending one
  // of these, the client silently renders nothing and no unit test notices.
  const { root, body } = await realReviewQueue()
  try {
    const entries = body.batches.flatMap((batch) => batch.chapters)
    assert.equal(entries.length, 4)
    for (const entry of entries) {
      for (const key of ['id', 'path', 'ordinal', 'summary', 'summary_status', 'excerpt', 'excerpt_truncated', 'issues']) {
        assert.ok(key in entry, 'the wire entry must carry `' + key + '`')
      }
    }
    const generated = entries.find((entry) => entry.id === 'chapter_002')
    assert.equal(generated.summary_status, 'generated')
    assert.match(generated.excerpt, /正文内容/, 'the reviewer can read the body the summary describes')
    assert.equal(entries.find((entry) => entry.id === 'chapter_001').summary_status, 'reviewed')
    assert.equal(entries.find((entry) => entry.id === 'chapter_003').summary_status, 'empty')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('F1 the client renders the real route payload and batches by the real volumes', async () => {
  const { root, body, projectPath } = await realReviewQueue()
  try {
    // 2 blueprint volumes (one of them `planned`) + the holding area = 3 units.
    const realVolumeCount = 2
    assert.equal(body.batches.length, realVolumeCount + 1, 'batch count follows the blueprint, not a fixed size')
    assert.deepEqual(
      body.batches.map((batch) => batch.key),
      ['vol_part_1', 'vol_part_2', '\u0000unassigned'],
    )
    assert.equal(body.batches[1].volume_status, 'planned', 'a planned volume is still a review unit')

    const result = await renderReviewStage({
      queue: () => body,
      catalog: {
        schema_version: 1,
        voices: [],
        projects: [{
          project_id: 'p1',
          title: '审阅作品',
          path: projectPath,
          current_stage: '01_novel',
          aspect_ratio: '16:9',
          chapter_count: 4,
          first_chapter_path: projectPath + '/' + PATHS.chaptersDir + '/chapter_001_第1章.md',
          chapters: [],
          canon_files: [],
          outline_files: [],
          config: {},
        }],
      },
    })
    try {
      await openReview(result)
      const batches = find(result.mini, result.tree, (node) => propsOf(node)['data-dn-review-batch'] !== undefined)
      assert.deepEqual(
        batches.map((node) => propsOf(node)['data-dn-review-batch']),
        ['vol_part_1', 'vol_part_2', '\u0000unassigned'],
        'the client renders the Host batch units in the Host order',
      )
      const pending = byAttr(result.mini, result.tree, 'data-dn-review-row', 'chapter_002')[0]
      assert.ok(pending, 'the real generated chapter has a row')
      assert.equal(propsOf(pending)['data-dn-review-status'], 'generated')
      assert.match(textOf(result.mini, pending), /待审/, 'the real generated row is marked 待审')

      // The row identifies the chapter from fields the Host really sends: `title`
      // is absent on the wire, so the file name must carry the label.
      assert.match(textOf(result.mini, pending), /chapter_002_第2章\.md/)
    } finally {
      result.dispose()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('F1 all four actions are accepted by the real review route', async () => {
  // The previous version of this test regex-matched the route's action set and
  // compared it with locally-built strings, so it passed even if the route
  // answered 422 for three of the four (blind review, P0/P1 seat, item 9). This
  // drives each action through `handleStoryReview` against a really scaffolded
  // work: a rejection answers 422 with `rejected`, and an accepted decision
  // prepares a write and asks for the confirmation token.
  const cases = [
    { action: 'accept', entryId: 'chapter_002' },
    { action: 'edit_and_accept', entryId: 'chapter_002', summary: '改过的摘要'.repeat(12) },
    { action: 'send_back', entryId: 'chapter_002' },
    // The generator's own action, issued against a chapter that has no summary.
    { action: 'record_generated', entryId: 'chapter_003', summary: '机器写的草稿'.repeat(12) },
  ]
  const routeSource = readFileSync(resolve(REPO_ROOT, '../../plugins/novel-workbench/runtime/core/src/story-review-route.mjs'), 'utf8')
  const declaration = routeSource.match(/REVIEW_ACTIONS = new Set\(\[([^\]]+)\]\)/)
  assert.ok(declaration, 'the route must declare its accepted action set')
  assert.deepEqual(
    [...declaration[1].matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort(),
    ['accept', 'edit_and_accept', 'record_generated', 'send_back'],
    'the route accepts exactly \'s four actions',
  )

  for (const item of cases) {
    const { root, projectPath } = await realReviewQueue()
    try {
      const decision = { id: item.entryId, action: item.action }
      if (item.summary !== undefined) decision.summary = item.summary
      const result = await handleStoryReview({
        input: { project_path: projectPath, decisions: [decision] },
        projectPathFromQuery: projectPath,
        workspaceRoot: root,
        resolveProjectPath: (value) => ({ normalized: value, absolute: join(root, value) }),
        store: new FileVersionStore(root),
      })
      assert.notEqual(result.status, 422,
        `${item.action} must be accepted by the route, got ${result.status}: ${JSON.stringify(result.body)}`)
      assert.equal(result.body.confirmation_required, true,
        `${item.action} must prepare a write and ask for the token, got ${JSON.stringify(result.body)}`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

test('F1 the preview phase writes nothing to disk', async () => {
  // 「未确认前零写入：预览阶段磁盘 mtime 不变」. The two-phase write is the
  // whole safety property of this surface, and nothing asserted it: the client
  // tests stub the transport, and the route tests never compared the file
  // (blind review, P0/P1 seat, item 8).
  const { root, projectPath } = await realReviewQueue()
  try {
    const file = join(root, projectPath, PATHS.chaptersDir, 'chapter_002_第2章.md')
    const beforeMtime = statSync(file).mtimeMs
    const beforeBody = readFileSync(file, 'utf8')
    const decisions = [{ id: 'chapter_002', action: 'send_back' }]
    const call = (input) => handleStoryReview({
      input,
      projectPathFromQuery: projectPath,
      workspaceRoot: root,
      resolveProjectPath: (value) => ({ normalized: value, absolute: join(root, value) }),
      store: new FileVersionStore(root),
    })

    const preview = await call({ project_path: projectPath, decisions })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    assert.equal(preview.body.confirmation_required, true, 'phase one must ask for the token')
    assert.ok(preview.body.confirm_token, 'phase one must issue a token')
    assert.equal(statSync(file).mtimeMs, beforeMtime, 'the preview must leave mtime untouched')
    assert.equal(readFileSync(file, 'utf8'), beforeBody, 'the preview must leave the bytes untouched')

    const applied = await call({ project_path: projectPath, decisions, confirm_token: preview.body.confirm_token })
    assert.equal(applied.status, 200, JSON.stringify(applied.body))
    assert.notEqual(readFileSync(file, 'utf8'), beforeBody, 'the confirmed write must change the chapter')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
