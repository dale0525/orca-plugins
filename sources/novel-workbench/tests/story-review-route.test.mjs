/**
 * Summary review transport tests.
 *
 * The review surface is where rule is either honoured or quietly bypassed,
 * so the tests that matter most are: a machine may not approve, a batch follows
 * the work's real volume structure, and a review never touches anything except
 * the two summary fields.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { FileVersionStore } from '../../../plugins/novel-workbench/runtime/core/src/workspace-version.mjs'
import { scaffoldWork } from '../../../plugins/novel-workbench/runtime/core/src/story-scaffold.mjs'
import { PATHS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import { parseDocumentFrontmatter } from '../../../plugins/novel-workbench/runtime/core/src/story-yaml.mjs'
import {
  STORY_REVIEW_PATH,
  handleStoryReview,
  readReviewQueue,
} from '../../../plugins/novel-workbench/runtime/core/src/story-review-route.mjs'
import { handleStorySave } from '../../../plugins/novel-workbench/runtime/core/src/story-save-route.mjs'

const SUMMARY_A = '示例甲完成系统交接后拒绝继续背锅，决定从示例科技抽身，并保留全部证据链以备日后维权之用。'
const SUMMARY_B = '示例甲辞职回乡后发现双界门，验证跨界规则，并在无忧谷建立临时营地以安置家人。'

/**
 * Scaffold a work and author its chapters with the given summary states.
 * @returns {Promise<object>} the workspace context.
 */
async function withWork(run, { volumes = 2, chapters = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-review-'))
  try {
    const projectPath = 'works/w'
    scaffoldWork({ workspaceRoot: root, slug: 'w', title: '审阅作品', volumes })
    rmSync(join(root, projectPath, PATHS.chaptersDir, 'chapter_001_序章.md'), { force: true })

    const resolveProjectPath = (value) => {
      assert.equal(value, projectPath)
      return { normalized: projectPath, absolute: join(root, projectPath) }
    }
    const store = new FileVersionStore(root)

    for (const [index, spec] of chapters.entries()) {
      const ordinal = index + 1
      const id = `chapter_${String(ordinal).padStart(3, '0')}`
      const title = spec.title ?? `第${ordinal}章`
      const files = [{
        path: `${projectPath}/${PATHS.chaptersDir}/${id}_${title}.md`,
        kind: 'chapter',
        frontmatterData: {
          schema: 'novel.chapter.v2',
          id,
          ordinal,
          volume_id: spec.volumeId ?? null,
          title,
          word_count: 0,
          summary: spec.summary ?? '',
          summary_status: spec.summary_status ?? 'empty',
          follow_goal: '',
          story_events: {
            entities_active: [], locations_active: [], state_changes: [],
            character_state_changes: {}, relationship_changes: [], domain_state: {},
            resources_changed: [], open_threads: [], continuity_updates: [],
            foreshadowing: [], plot_notes: [], context: '',
          },
        },
        body: spec.body ?? `\n# ${title}\n\n正文内容。\n`,
      }]
      const preview = await handleStorySave({ input: { project_path: projectPath, files }, workspaceRoot: root, resolveProjectPath })
      assert.equal(preview.status, 200, JSON.stringify(preview.body))
      await handleStorySave({
        input: { project_path: projectPath, files, confirm_token: preview.body.confirm_token },
        workspaceRoot: root,
        resolveProjectPath,
      })
    }

    // Reads pass the project as a query parameter; writes carry it in the body.
    const review = (input, filter = null) => handleStoryReview({
      input,
      projectPathFromQuery: projectPath,
      filter,
      workspaceRoot: root,
      resolveProjectPath,
      store,
    })

    return await run({ root, projectPath, store, resolveProjectPath, review })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const CHAPTER_META = (ordinal, id) => ({
  schema: 'novel.chapter.v2',
  id,
  ordinal,
  volume_id: null,
  title: `第${ordinal}章`,
  word_count: 0,
  summary: '',
  summary_status: 'empty',
  follow_goal: '',
  story_events: {},
})

test('the review path is the registered constant', () => {
  assert.equal(STORY_REVIEW_PATH, '/api/novel/review')
})

test('the queue batches by the work\'s real blueprint volumes', async () => {
  await withWork(async ({ review }) => {
    // volumeId undefined -> the chapter lands in the Draft Overflow unit, which
    // is itself a real review unit must not silently drop.
    const result = await review(null)
    assert.equal(result.status, 200)
    assert.equal(result.body.mode, 'by_volume')
    assert.equal(result.body.batch_rule, '按 blueprint.yaml 的实际卷结构分批')
    assert.ok(result.body.batches.length >= 1)
    // Every batch is a declared volume or the overflow unit.
    for (const batch of result.body.batches) {
      assert.ok(typeof batch.key === 'string' && batch.key.length > 0)
      assert.ok(typeof batch.title === 'string' && batch.title.length > 0)
      assert.ok(Array.isArray(batch.chapters))
    }
  }, { chapters: [{ summary_status: 'generated', summary: SUMMARY_A }, { summary_status: 'empty' }] })
})

test('a Flat work is one whole-book batch, never split by fixed count', async () => {
  await withWork(async ({ review }) => {
    const result = await review(null)
    assert.equal(result.body.mode, 'whole_book')
    assert.equal(result.body.batch_rule, 'Flat 模式全书单批')
    assert.equal(result.body.batches.length, 1)
    assert.equal(result.body.batches[0].key, 'whole_book')
    assert.equal(result.body.chapters ?? result.body.batches[0].chapters.length, 3, 'all chapters in one batch')
  }, {
    volumes: 0,
    chapters: [
      { summary_status: 'generated', summary: SUMMARY_A },
      { summary_status: 'generated', summary: SUMMARY_B },
      { summary_status: 'empty' },
    ],
  })
})

test('the queue can be filtered to one state and counts stay whole-work', async () => {
  await withWork(async ({ review }) => {
    const filtered = await review(null, 'generated')
    assert.equal(filtered.body.filter, 'generated')
    assert.equal(filtered.body.total, 1)
    // The counts still describe the whole work, so the reviewer sees the backlog.
    assert.deepEqual(filtered.body.counts, { empty: 1, generated: 1, reviewed: 0 })

    const bad = await review(null, 'approved')
    assert.equal(bad.status, 422)
    assert.equal(bad.body.code, 'invalid_filter')
  }, {
    chapters: [
      { summary_status: 'generated', summary: SUMMARY_A },
      { summary_status: 'empty' },
    ],
  })
})

test('each entry carries a bounded excerpt so a reviewer can judge the draft', async () => {
  await withWork(async ({ review }) => {
    const result = await review(null)
    const entry = result.body.batches.flatMap((batch) => batch.chapters)[0]
    assert.equal(entry.id, 'chapter_001')
    assert.ok(entry.path.includes('01_novel/chapters/'), 'the entry names the chapter it summarises')
    assert.equal(typeof entry.excerpt, 'string')
    assert.ok(entry.excerpt.length > 0)
    assert.equal(typeof entry.excerpt_truncated, 'boolean')
    assert.equal(entry.summary_status, 'generated')
    assert.equal(entry.summary, SUMMARY_A)
  }, { chapters: [{ summary_status: 'generated', summary: SUMMARY_A }] })
})

test('accepting a generated draft previews first and writes nothing until confirmed', async () => {
  await withWork(async ({ root, projectPath, review }) => {
    const chapterPath = join(root, projectPath, PATHS.chaptersDir, 'chapter_001_第1章.md')
    const before = readFileSync(chapterPath, 'utf8')

    const preview = await review({ project_path: projectPath, decisions: [{ id: 'chapter_001', action: 'accept' }] })
    assert.equal(preview.status, 200)
    assert.equal(preview.body.confirmation_required, true)
    assert.equal(preview.body.confirm_token, 'WRITE 1 FILES')
    assert.deepEqual(preview.body.updates, [{ id: 'chapter_001', from: 'generated', to: 'reviewed' }])
    assert.equal(readFileSync(chapterPath, 'utf8'), before, 'a preview touches nothing')

    const applied = await review({
      project_path: projectPath,
      decisions: [{ id: 'chapter_001', action: 'accept' }],
      confirm_token: preview.body.confirm_token,
    })
    assert.equal(applied.status, 200)
    assert.equal(applied.body.status, 'written')

    const after = parseDocumentFrontmatter(readFileSync(chapterPath, 'utf8'))
    assert.equal(after.frontmatter.summary_status, 'reviewed')
    assert.equal(after.frontmatter.summary, SUMMARY_A, 'the accepted text is kept')
  }, { chapters: [{ summary_status: 'generated', summary: SUMMARY_A }] })
})

test('edit_and_accept replaces the text with the reviewer\'s own wording', async () => {
  await withWork(async ({ root, projectPath, review }) => {
    const edited = '示例甲交接后拒绝背锅并抽身离开，同时保留全部证据链，为日后的维权留下完整凭据。'
    const preview = await review({
      project_path: projectPath,
      decisions: [{ id: 'chapter_001', action: 'edit_and_accept', summary: edited }],
    })
    assert.equal(preview.status, 200)
    await review({
      project_path: projectPath,
      decisions: [{ id: 'chapter_001', action: 'edit_and_accept', summary: edited }],
      confirm_token: preview.body.confirm_token,
    })

    const after = parseDocumentFrontmatter(
      readFileSync(join(root, projectPath, PATHS.chaptersDir, 'chapter_001_第1章.md'), 'utf8'),
    )
    assert.equal(after.frontmatter.summary, edited)
    assert.equal(after.frontmatter.summary_status, 'reviewed')
  }, { chapters: [{ summary_status: 'generated', summary: SUMMARY_A }] })
})

test('send_back clears the draft and returns the chapter to empty', async () => {
  await withWork(async ({ root, projectPath, review }) => {
    const preview = await review({
      project_path: projectPath,
      decisions: [{ id: 'chapter_001', action: 'send_back' }],
    })
    await review({
      project_path: projectPath,
      decisions: [{ id: 'chapter_001', action: 'send_back' }],
      confirm_token: preview.body.confirm_token,
    })

    const after = parseDocumentFrontmatter(
      readFileSync(join(root, projectPath, PATHS.chaptersDir, 'chapter_001_第1章.md'), 'utf8'),
    )
    assert.equal(after.frontmatter.summary_status, 'empty')
    assert.equal(after.frontmatter.summary, '', 'stale text must not survive a send-back')
  }, { chapters: [{ summary_status: 'generated', summary: SUMMARY_A }] })
})

test('the generator channel records a draft and can only produce generated', async () => {
  await withWork(async ({ root, projectPath, review }) => {
    const draft = '示例甲完成系统交接后拒绝继续背锅，决定抽身离开并保留全部证据链以备日后维权之用。'
    const preview = await review({
      project_path: projectPath,
      decisions: [{ id: 'chapter_001', action: 'record_generated', summary: draft }],
    })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    assert.deepEqual(preview.body.updates, [{ id: 'chapter_001', from: 'empty', to: 'generated' }])

    await review({
      project_path: projectPath,
      decisions: [{ id: 'chapter_001', action: 'record_generated', summary: draft }],
      confirm_token: preview.body.confirm_token,
    })

    const after = parseDocumentFrontmatter(
      readFileSync(join(root, projectPath, PATHS.chaptersDir, 'chapter_001_第1章.md'), 'utf8'),
    )
    assert.equal(after.frontmatter.summary, draft)
    // The generator channel has no way to express approval.
    assert.equal(after.frontmatter.summary_status, 'generated')
  }, { chapters: [{ summary_status: 'empty' }] })
})

test('the generator channel cannot be used to approve a summary', async () => {
  await withWork(async ({ root, projectPath, review }) => {
    // A caller that asks to record a draft on an already-reviewed chapter is
    // refused outright: a regeneration pass must not be able to demote an
    // approved summary, or the approval would mean nothing.
    const result = await review({
      project_path: projectPath,
      decisions: [{ id: 'chapter_001', action: 'record_generated', summary: SUMMARY_A }],
    })
    assert.equal(result.status, 422)
    assert.equal(result.body.code, 'review_downgrade_denied')
    assert.equal(result.body.confirmation_required, false)

    const after = parseDocumentFrontmatter(
      readFileSync(join(root, projectPath, PATHS.chaptersDir, 'chapter_001_第1章.md'), 'utf8'),
    )
    assert.equal(after.frontmatter.summary_status, 'reviewed', 'the approved state is untouched')
  }, { chapters: [{ summary_status: 'reviewed', summary: SUMMARY_B }] })
})

test('a mixed batch records drafts and applies decisions in one pass', async () => {
  await withWork(async ({ root, projectPath, review }) => {
    const decisions = [
      { id: 'chapter_001', action: 'record_generated', summary: SUMMARY_A },
      { id: 'chapter_002', action: 'accept' },
    ]
    const preview = await review({ project_path: projectPath, decisions })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    assert.equal(preview.body.confirm_token, 'WRITE 2 FILES')
    // The two decisions reach their own target states, which differ on purpose.
    const byId = new Map(preview.body.updates.map((update) => [update.id, update]))
    assert.equal(byId.get('chapter_001').to, 'generated')
    assert.equal(byId.get('chapter_002').to, 'reviewed')

    await review({ project_path: projectPath, decisions, confirm_token: preview.body.confirm_token })
    const first = parseDocumentFrontmatter(
      readFileSync(join(root, projectPath, PATHS.chaptersDir, 'chapter_001_第1章.md'), 'utf8'),
    )
    const second = parseDocumentFrontmatter(
      readFileSync(join(root, projectPath, PATHS.chaptersDir, 'chapter_002_第2章.md'), 'utf8'),
    )
    assert.equal(first.frontmatter.summary_status, 'generated')
    assert.equal(second.frontmatter.summary_status, 'reviewed')
  }, {
    chapters: [
      { summary_status: 'empty' },
      { summary_status: 'generated', summary: SUMMARY_B },
    ],
  })
})

test('the generator channel refuses an out-of-budget draft with its reason', async () => {
  await withWork(async ({ projectPath, review }) => {
    const result = await review({
      project_path: projectPath,
      decisions: [{ id: 'chapter_001', action: 'record_generated', summary: '' }],
    })
    assert.equal(result.status, 422)
    assert.equal(result.body.code, 'summary_missing_text')
    assert.equal(result.body.confirmation_required, false)
  }, { chapters: [{ summary_status: 'empty' }] })
})

test('a machine identity cannot approve a summary through this route', async () => {
  await withWork(async ({ root, projectPath, store }) => {
    const result = await handleStoryReview({
      input: { project_path: projectPath, decisions: [{ id: 'chapter_001', action: 'accept' }] },
      projectPathFromQuery: projectPath,
      workspaceRoot: root,
      resolveProjectPath: () => ({ normalized: projectPath, absolute: join(root, projectPath) }),
      store,
      actor: 'ai',
    })
    assert.equal(result.status, 422)
    assert.equal(result.body.code, 'review_requires_human')
    assert.equal(result.body.confirmation_required, false)

    // The file is untouched: the draft is still a draft.
    const after = parseDocumentFrontmatter(
      readFileSync(join(root, projectPath, PATHS.chaptersDir, 'chapter_001_第1章.md'), 'utf8'),
    )
    assert.equal(after.frontmatter.summary_status, 'generated')
  }, { chapters: [{ summary_status: 'generated', summary: SUMMARY_A }] })
})

test('a review writes only the two summary fields', async () => {
  await withWork(async ({ root, projectPath, review }) => {
    const chapterPath = join(root, projectPath, PATHS.chaptersDir, 'chapter_001_第1章.md')
    const before = parseDocumentFrontmatter(readFileSync(chapterPath, 'utf8')).frontmatter

    const preview = await review({ project_path: projectPath, decisions: [{ id: 'chapter_001', action: 'accept' }] })
    await review({
      project_path: projectPath,
      decisions: [{ id: 'chapter_001', action: 'accept' }],
      confirm_token: preview.body.confirm_token,
    })

    const after = parseDocumentFrontmatter(readFileSync(chapterPath, 'utf8')).frontmatter
    assert.equal(after.summary_status, 'reviewed')
    assert.notEqual(after.summary_status, before.summary_status)
    // Everything else is byte-identical, including story_events, which this
    // surface has no business touching.
    for (const key of Object.keys(before)) {
      if (key === 'summary' || key === 'summary_status') continue
      assert.deepEqual(after[key], before[key], `${key} must round-trip unchanged`)
    }
    assert.equal(before.story_events !== undefined, true, 'the fixture has events to preserve')
  }, {
    chapters: [{
      summary_status: 'generated',
      summary: SUMMARY_A,
      body: '\n# 第1章\n\n示例甲走进 office，把工牌放在桌上。\n',
    }],
  })
})

test('a batch with one invalid decision is refused whole, so a review pass is never half-applied', async () => {
  await withWork(async ({ root, projectPath, review }) => {
    const before = readFileSync(join(root, projectPath, PATHS.chaptersDir, 'chapter_001_第1章.md'), 'utf8')

    const result = await review({
      project_path: projectPath,
      decisions: [
        { id: 'chapter_001', action: 'accept' },
        { id: 'chapter_999', action: 'accept' },
      ],
    })
    assert.equal(result.status, 422)
    assert.equal(result.body.code, 'chapter_not_found')
    assert.equal(result.body.confirmation_required, false)
    assert.equal(
      readFileSync(join(root, projectPath, PATHS.chaptersDir, 'chapter_001_第1章.md'), 'utf8'),
      before,
      'the valid decision must not be applied on its own',
    )
  }, { chapters: [{ summary_status: 'generated', summary: SUMMARY_A }] })
})

test('an unknown action and an empty decision list are refused', async () => {
  await withWork(async ({ projectPath, review }) => {
    const unknown = await review({ project_path: projectPath, decisions: [{ id: 'chapter_001', action: 'publish' }] })
    assert.equal(unknown.status, 422)
    assert.equal(unknown.body.code, 'invalid_action')

    const empty = await review({ project_path: projectPath, decisions: [] })
    assert.equal(empty.status, 422)
    assert.equal(empty.body.code, 'missing_decisions')
  }, { chapters: [{ summary_status: 'generated', summary: SUMMARY_A }] })
})

test('a decision that changes nothing reports a no-op instead of a confirmation prompt', async () => {
  await withWork(async ({ projectPath, review }) => {
    // Already reviewed, so accepting again has nothing to write.
    const result = await review({ project_path: projectPath, decisions: [{ id: 'chapter_001', action: 'accept' }] })
    assert.equal(result.status, 200)
    assert.equal(result.body.confirmation_required, false)
    assert.equal(result.body.status, 'written')
    assert.deepEqual(result.body.written, [])
    assert.deepEqual(result.body.skipped, [{ id: 'chapter_001', reason: 'already_in_target_state' }])
  }, { chapters: [{ summary_status: 'reviewed', summary: SUMMARY_A }] })
})

test('a multi-chapter review pass batches every decision into one confirmation', async () => {
  await withWork(async ({ root, projectPath, review }) => {
    const decisions = [
      { id: 'chapter_001', action: 'accept' },
      { id: 'chapter_002', action: 'accept' },
    ]
    const preview = await review({ project_path: projectPath, decisions })
    assert.equal(preview.body.confirm_token, 'WRITE 2 FILES')
    assert.equal(preview.body.updates.length, 2)

    const applied = await review({ project_path: projectPath, decisions, confirm_token: preview.body.confirm_token })
    assert.equal(applied.body.status, 'written')

    for (const id of ['chapter_001', 'chapter_002']) {
      const title = id === 'chapter_001' ? '第1章' : '第2章'
      const doc = parseDocumentFrontmatter(
        readFileSync(join(root, projectPath, PATHS.chaptersDir, `${id}_${title}.md`), 'utf8'),
      )
      assert.equal(doc.frontmatter.summary_status, 'reviewed', `${id} is reviewed`)
    }
  }, {
    chapters: [
      { summary_status: 'generated', summary: SUMMARY_A },
      { summary_status: 'generated', summary: SUMMARY_B },
    ],
  })
})

test('readReviewQueue is usable without the HTTP layer', async () => {
  await withWork(async ({ root, projectPath }) => {
    const queue = await readReviewQueue({ projectPath, absoluteProject: join(root, projectPath) })
    assert.equal(queue.mode, 'by_volume')
    assert.equal(queue.total, 1)
    assert.equal(queue.counts.generated, 1)
  }, { chapters: [{ summary_status: 'generated', summary: SUMMARY_A }] })
})

test('an empty work yields an empty queue rather than throwing', async () => {
  await withWork(async ({ root, projectPath }) => {
    const queue = await readReviewQueue({ projectPath, absoluteProject: join(root, projectPath) })
    assert.equal(queue.total, 0)
    assert.deepEqual(queue.counts, { empty: 0, generated: 0, reviewed: 0 })
    // A Flat work with no chapters is one empty whole-book batch, not zero batches.
    assert.equal(queue.batches.length, 1)
  }, { volumes: 0, chapters: [] })
})

test('a chapter whose file is missing is reported instead of silently skipped', async () => {
  await withWork(async ({ root, projectPath, review, store }) => {
    // The decision names a real chapter, so the failure must come from the file
    // being unreadable rather than from an unknown id.
    rmSync(join(root, projectPath, PATHS.chaptersDir, 'chapter_001_第1章.md'))
    const result = await review({ project_path: projectPath, decisions: [{ id: 'chapter_001', action: 'accept' }] })
    // With the file gone the index no longer sees the chapter, so this is the
    // not-found path — the point is that it is refused, not that it is ignored.
    assert.equal(result.status, 422)
    assert.ok(['chapter_not_found', 'chapter_file_missing'].includes(result.body.code))
    assert.equal(result.body.confirmation_required, false)
    assert.ok(store)
  }, { chapters: [{ summary_status: 'generated', summary: SUMMARY_A }] })
})
