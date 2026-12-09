/**
 * Summary review transport.
 *
 * requires a batch review surface that can accept a summary, edit-and-accept
 * it, send it back for regeneration, show the chapter it belongs to, and filter
 * by state. The state machine and the batching already exist
 * (`story-summary.mjs`); this module is the HTTP seam that exposes them, and it
 * follows the same two-phase shape as every other write route: a request without
 * a token previews, and a request carrying the typed `WRITE N FILES` token
 * applies.
 *
 * also fixes the batching rule: review batches follow the work's **actual**
 * blueprint volumes, never a fixed chapter count, and a Flat work is a single
 * whole-book batch. A fixed size would cut across volume boundaries and ask the
 * author to judge a batch that corresponds to no unit of the book.
 *
 * The one thing this route will not do is promote a machine-written summary on a
 * machine's word. `applyReviewDecisions` defaults to the human actor, and the
 * route never overrides it, so "AI 与脚本不得自行标记 reviewed" holds at
 * the transport boundary rather than only inside the state machine.
 */

import { FileVersionStore } from './workspace-version.mjs'
import { applyBatch, previewBatch } from './story-batch-write.mjs'
import { loadWork } from './story-index-v2.mjs'
import { prepareChapterSave } from './story-save.mjs'
import { REVIEW_BATCH, applyReviewDecisions, buildReviewQueue, recordGeneratedSummary } from './story-summary.mjs'
import { buildReviewEntry } from './story-summary-generate.mjs'

/** The exact path this handler is registered under. */
export const STORY_REVIEW_PATH = '/api/novel/review'

/** The states a review queue may be filtered to. */
const REVIEW_FILTERS = new Set(['empty', 'generated', 'reviewed'])

/**
 * The actions the review surface may request.
 *
 * `record_generated` is the generator's own path: it writes a draft and
 * can only ever produce `generated`. Giving the AI a designed entry point that
 * *cannot* yield `reviewed` is what makes structural rather than a
 * convention — without it the only way to write a summary would be the general
 * save route, which accepts any `summary_status` the caller sends.
 */
const REVIEW_ACTIONS = new Set(['accept', 'edit_and_accept', 'send_back', 'record_generated'])

/**
 * Read one chapter's current content and version.
 * @param {FileVersionStore} store - the workspace store.
 * @param {string} path - workspace-relative path.
 * @returns {Promise<{content: string, version: string}|null>} the snapshot, or null.
 */
async function readExisting(store, path) {
  try {
    const snapshot = await store.read(path)
    return { content: snapshot.content, version: snapshot.version }
  } catch {
    return null
  }
}

/**
 * Build the review queue for one work.
 *
 * @param {object} options - queue inputs.
 * @param {string} options.projectPath - `works/<work>` handle.
 * @param {string} options.absoluteProject - absolute project directory.
 * @param {string|null} [options.filter] - a `summary_status` to narrow the queue.
 * @param {number} [options.excerptLimit] - body characters per entry.
 * @returns {Promise<object>} the queue payload.
 */
export async function readReviewQueue({
  projectPath,
  absoluteProject,
  filter = null,
  excerptLimit = 240,
}) {
  const loaded = await loadWork({ absoluteProject, projectPath })
  const volumes = Array.isArray(loaded.snapshot.blueprint?.volumes) ? loaded.snapshot.blueprint.volumes : []

  const queue = buildReviewQueue({
    chapters: loaded.snapshot.chapters,
    volumes,
    filterStatus: filter,
  })

  // lets a reviewer open the chapter a summary belongs to, so every entry
  // carries a bounded body excerpt beside the draft it must judge.
  const byId = new Map(loaded.snapshot.chapters.map((chapter) => [chapter.id, chapter]))
  const batches = queue.batches.map((batch) => ({
    ...batch,
    chapters: batch.chapters.map((entry) => {
      const chapter = byId.get(entry.id)
      const built = buildReviewEntry({ chapter: { ...chapter, ...entry, body: chapter?.body ?? '' }, excerptLimit })
      return {
        ...entry,
        path: chapter ? `${projectPath}/${chapter.path}` : null,
        excerpt: built.excerpt,
        excerpt_truncated: built.excerpt_truncated,
      }
    }),
  }))

  return {
    project_path: projectPath,
    mode: queue.mode,
    // a Flat work is reviewed as one whole-book batch, never by fixed count.
    batch_rule: queue.mode === REVIEW_BATCH.byVolume
      ? '按 blueprint.yaml 的实际卷结构分批'
      : 'Flat 模式全书单批',
    total: queue.total,
    counts: queue.counts,
    filter,
    batches,
  }
}

/**
 * Turn review decisions into chapter save entries.
 *
 * @param {object} options - inputs.
 * @param {Array<object>} options.chapters - the work's chapters (with `frontmatter` and `body`).
 * @param {Array<object>} options.decisions - the requested decisions.
 * @param {string} options.projectPath - `works/<work>` handle.
 * @param {FileVersionStore} options.store - the workspace store.
 * @param {string} [options.actor] - defaults to the human reviewer.
 * @returns {Promise<{writes: Array<object>, rejected: Array<object>, updates: Array<object>, skipped: Array<object>}>} the prepared writes.
 */
async function prepareReviewWrites({ chapters, decisions, projectPath, store, actor }) {
  const byId = new Map(chapters.map((chapter) => [chapter.id, chapter]))
  const rejected = []
  const updates = []

  // `record_generated` is the generator's channel and is handled by the state
  // machine's own generator entry point, which can only ever produce
  // `generated`. Everything else is a reviewer decision. Both produce the same
  // `{id, from, to, summary}` update shape, so every write below is composed by
  // one code path and a mixed batch is handled correctly.
  const recordDecisions = decisions.filter((decision) => decision.action === 'record_generated')
  const reviewDecisions = decisions.filter((decision) => decision.action !== 'record_generated')

  for (const decision of recordDecisions) {
    const chapter = byId.get(decision?.id)
    if (chapter === undefined) {
      rejected.push({ id: decision?.id ?? null, code: 'chapter_not_found', message: '章节不存在' })
      continue
    }
    // The actor is asserted as `ai` here regardless of what the caller claims:
    // this endpoint exists so a generator has a safe write path, so it must never
    // be usable to approve a summary.
    const outcome = recordGeneratedSummary({
      chapter: { ...chapter, summary_status: chapter.summary_status ?? 'empty' },
      summary: decision.summary,
      actor: 'ai',
    })
    if (!outcome.ok) {
      rejected.push({ id: chapter.id, code: outcome.code, message: outcome.message })
      continue
    }
    updates.push(outcome.update)
  }

  if (reviewDecisions.length > 0) {
    const decided = applyReviewDecisions({ chapters, decisions: reviewDecisions, actor })
    updates.push(...decided.updates)
    rejected.push(...decided.rejected)
  }

  const writes = []
  const skipped = []

  for (const update of updates) {
    const chapter = byId.get(update.id)
    if (chapter === undefined) {
      rejected.push({ id: update.id, code: 'chapter_not_found', message: '章节不存在' })
      continue
    }
    const workspacePath = `${projectPath}/${chapter.path}`
    const existing = await readExisting(store, workspacePath)
    if (existing === null) {
      rejected.push({ id: update.id, code: 'chapter_file_missing', message: `章节文件不存在：${workspacePath}` })
      continue
    }

    // The review only changes `summary` and `summary_status`; every other field
    // must round-trip unchanged, including `story_events`, which this surface has
    // no business touching.
    const prepared = prepareChapterSave({
      path: workspacePath,
      frontmatterData: {
        ...chapter.frontmatter,
        summary: update.summary,
        summary_status: update.to,
      },
      body: chapter.body,
      baseVersion: existing.version,
      existingContent: existing.content,
      existingVersion: existing.version,
    })

    if (!prepared.ok) {
      rejected.push({ id: update.id, code: prepared.code, message: prepared.message })
      continue
    }

    // A decision can be legal yet change nothing — accepting an already-reviewed
    // summary, for instance. Comparing composed content catches that reliably,
    // whereas counting updates would report a write that rewrites a file with
    // identical bytes and then ask the author to confirm a no-op.
    if (prepared.write.content === existing.content) {
      skipped.push({ id: update.id, reason: 'already_in_target_state' })
      continue
    }
    writes.push(prepared.write)
  }

  return { writes, rejected, updates, skipped }
}

/**
 * Handle a review request.
 *
 * @param {object} options - handler options.
 * @param {object} options.input - the parsed request body (POST only).
 * @param {string|null} [options.projectPathFromQuery] - the `project_path` query parameter.
 * @param {string|null} options.filter - the `filter` query parameter.
 * @param {string} options.workspaceRoot - absolute workspace root.
 * @param {Function} options.resolveProjectPath - validates and resolves `project_path`.
 * @param {string} [options.actor] - the acting identity; omitted means a human reviewer.
 * @param {FileVersionStore} [options.store] - injectable store.
 * @returns {Promise<{status: number, body: object}>} the response.
 */
export async function handleStoryReview({
  input = null,
  projectPathFromQuery = null,
  filter = null,
  workspaceRoot,
  resolveProjectPath,
  actor,
  store,
}) {
  // The project handle arrives as a query parameter, matching every other route
  // on this transport. A write body may repeat it, but the query
  // is authoritative so a read never depends on having a body at all.
  const rawProjectPath = projectPathFromQuery ?? input?.project_path ?? null
  const project = resolveProjectPath(rawProjectPath)
  const projectPath = project.normalized
  const absoluteProject = project.absolute ?? project.workspaceRoot
  const fileStore = store ?? new FileVersionStore(workspaceRoot)

  if (filter !== null && filter !== '' && !REVIEW_FILTERS.has(filter)) {
    return { status: 422, body: { error: `未知的筛选值：${filter}`, code: 'invalid_filter' } }
  }

  // ── read the queue ────────────────────────────────────────────────────────
  if (input === null || input.decisions === undefined) {
    const queue = await readReviewQueue({
      projectPath,
      absoluteProject,
      filter: filter === '' ? null : filter,
    })
    return { status: 200, body: queue }
  }

  // ── apply review decisions ────────────────────────────────────────────────
  const decisions = input.decisions
  if (!Array.isArray(decisions) || decisions.length === 0) {
    return { status: 422, body: { error: 'decisions 不能为空', code: 'missing_decisions' } }
  }

  const unknown = decisions.find((decision) => !REVIEW_ACTIONS.has(decision?.action))
  if (unknown !== undefined) {
    return { status: 422, body: { error: `未知的审阅动作：${unknown?.action}`, code: 'invalid_action' } }
  }

  const loaded = await loadWork({ absoluteProject, projectPath })
  const chapters = loaded.snapshot.chapters.map((chapter) => {
    // `loadWork` spreads the Frontmatter at the top level and adds the reader's
    // own fields, so the Frontmatter has to be separated back out. Passing the
    // whole record to the Spec would report `path`/`body` as unregistered keys.
    const { path: relativePath, body, _bodyBytes, ...frontmatter } = chapter
    return {
      id: chapter.id,
      ordinal: chapter.ordinal,
      volume_id: chapter.volume_id ?? null,
      title: chapter.title,
      path: relativePath,
      summary: chapter.summary ?? '',
      summary_status: chapter.summary_status ?? 'empty',
      frontmatter,
      body: body ?? '',
    }
  })

  const prepared = await prepareReviewWrites({
    chapters,
    decisions,
    projectPath,
    store: fileStore,
    actor,
  })

  // A rejected decision stops the request before anything is written: applying
  // half a review pass would leave the author unsure which summaries they had
  // actually approved.
  if (prepared.rejected.length > 0) {
    return {
      status: 422,
      body: {
        error: prepared.rejected[0].message,
        code: prepared.rejected[0].code,
        project_path: projectPath,
        rejected: prepared.rejected,
        accepted: prepared.updates.map((update) => update.id),
        confirmation_required: false,
      },
    }
  }

  if (prepared.writes.length === 0) {
    // Every decision was already in its target state: nothing to write, and a
    // no-op batch would only produce a confusing confirmation prompt.
    return {
      status: 200,
      body: {
        project_path: projectPath,
        status: 'written',
        written: [],
        unwritten: [],
        backups: [],
        skipped: prepared.skipped,
        confirmation_required: false,
      },
    }
  }

  if (typeof input.confirm_token !== 'string' || input.confirm_token.length === 0) {
    const preview = await previewBatch({
      workspaceRoot,
      projectPath,
      writes: prepared.writes,
      store: fileStore,
    })
    return {
      status: 200,
      body: {
        project_path: projectPath,
        ...preview,
        updates: prepared.updates.map((update) => ({ id: update.id, from: update.from, to: update.to })),
        confirmation_required: true,
      },
    }
  }

  const result = await applyBatch({
    workspaceRoot,
    projectPath,
    writes: prepared.writes,
    confirmToken: input.confirm_token,
    store: fileStore,
  })
  const status = result.status === 'written' ? 200 : result.status === 'partial' ? 409 : 422
  return {
    status,
    body: {
      project_path: projectPath,
      ...result,
      updates: prepared.updates.map((update) => ({ id: update.id, from: update.from, to: update.to })),
    },
  }
}
