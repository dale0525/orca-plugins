/**
 * V2 save route handler.
 *
 * `story-save.mjs` decides what a save should contain and
 * `story-batch-write.mjs` writes it; this module is the HTTP seam that joins them
 * to the transport, following the same two-phase shape every other write route
 * uses: a request without a token previews, and a request with the typed
 * `WRITE N FILES` token applies.
 *
 * It is a separate module so the route table in `index.js` only has to register
 * one handler, which keeps the Host entry point thin and testable.
 *
 * The request body is `{ project_path, files, confirm_token? }` where each file is
 * either a chapter (`{path, kind:'chapter', frontmatterData, body, baseVersion?}`)
 * or a settings file (`{path, kind:'yaml', data, baseVersion?}`). The Client sends
 * plain JSON and never YAML: it has no parser by design, and the Host owns every
 * byte that reaches a file.
 *
 * A file that fails validation is rejected **before** any write happens, so a
 * single bad card cannot produce a half-applied manuscript. When some files are
 * rejected the response carries both sets, and the caller decides whether to
 * proceed with the remainder — an explicit choice rather than a silent one.
 */

import { FileVersionStore } from './workspace-version.mjs'
import { applyBatch, previewBatch } from './story-batch-write.mjs'
import { SAVE_KIND, prepareSaveBatch } from './story-save.mjs'
import { reconcileProseAnchors } from './prose-anchors.mjs'

/** The exact path this handler is registered under. */
export const STORY_SAVE_PATH = '/api/novel/story-save'

const MAX_SAVE_FILES = 64

/**
 * Read one file's current content and version, tolerating absence.
 * @param {FileVersionStore} store - the workspace store.
 * @param {string} path - workspace-relative path.
 * @returns {Promise<{content: string|null, version: string|null, exists: boolean}>} the snapshot.
 */
async function readExisting(store, path) {
  try {
    const snapshot = await store.read(path)
    return { content: snapshot.content, version: snapshot.version, exists: true }
  } catch {
    // A create is a normal case, not an error: the file simply does not exist yet.
    return { content: null, version: null, exists: false }
  }
}

/**
 * Handle a V2 save request.
 *
 * @param {object} options - handler options.
 * @param {object} options.input - the parsed request body.
 * @param {string} options.workspaceRoot - absolute workspace root.
 * @param {Function} options.resolveProjectPath - validates and resolves `project_path`.
 * @param {FileVersionStore} [options.store] - injectable store.
 * @param {Function} [options.resolveKnownIds] - resolves the set of ids `canon/`
 *   declares, for checking inline prose markers.
 * @returns {Promise<{status: number, body: object}>} the HTTP response.
 */
export async function handleStorySave({ input, workspaceRoot, resolveProjectPath, store, resolveKnownIds }) {
  const project = resolveProjectPath(input?.project_path)
  if (!Array.isArray(input?.files) || input.files.length === 0) {
    return { status: 422, body: { error: 'files 不能为空', code: 'missing_files' } }
  }
  if (input.files.length > MAX_SAVE_FILES) {
    return { status: 413, body: { error: `一次最多保存 ${MAX_SAVE_FILES} 个文件`, code: 'too_many_files' } }
  }

  const fileStore = store ?? new FileVersionStore(workspaceRoot)

  // Every path must stay inside the project it claims. A save is the one place
  // where a malformed path could reach an unrelated work, so it is checked here
  // rather than trusted from the body.
  const pathPrefix = `${project.normalized}/`
  for (const file of input.files) {
    const path = typeof file?.path === 'string' ? file.path.replaceAll('\\', '/') : ''
    if (!path.startsWith(pathPrefix)) {
      return {
        status: 422,
        body: { error: `文件路径必须位于 ${project.normalized} 之内：${file?.path}`, code: 'invalid_path' },
      }
    }
  }

  // Attach the current content/version so `story-save` can refuse to overwrite a
  // document whose YAML it cannot parse, and so the writer can CAS each file.
  const enriched = []
  for (const file of input.files) {
    const path = String(file.path).replaceAll('\\', '/')
    const existing = await readExisting(fileStore, path)
    enriched.push({
      ...file,
      path,
      // Preserve `scene` and `event`: both are Frontmatter-plus-prose documents
      // like a chapter, but each is validated against its own Spec. Collapsing
      // either to `chapter` would validate it against the wrong field set.
      kind: [SAVE_KIND.yaml, SAVE_KIND.scene, SAVE_KIND.event].includes(file.kind) ? file.kind : SAVE_KIND.chapter,
      existingContent: existing.content,
      existingVersion: existing.version,
      // A brand-new file has no base version to compare against.
      baseVersion: file.baseVersion ?? existing.version ?? null,
    })
  }

  const prepared = prepareSaveBatch({ files: enriched })

  // A rejected file must stop the whole request before anything is written: a
  // save that silently applied its valid half would leave the author's document
  // set inconsistent with what they submitted.
  if (prepared.rejected.length > 0) {
    return {
      status: 422,
      body: {
        error: prepared.rejected[0].message,
        code: prepared.rejected[0].code,
        project_path: project.normalized,
        rejected: prepared.rejected,
        accepted: prepared.writes.map((write) => write.path),
        confirmation_required: false,
      },
    }
  }

  // Inline markers are checked here rather than in `story-save`, because the ids
  // they name live in `canon/` — which `story-save` deliberately never reads.
  // A marker pointing at nothing is refused before any write, exactly like a
  // schema error: it is a broken address, and saving it would record a locator
  // that leads nowhere. Everything the reconciliation reports as a warning — a
  // marker whose thread has no record, a recorded thread with no marker — is
  // allowed through, because the author editing a finished chapter must still be
  // able to save.
  const knownIds = typeof resolveKnownIds === 'function' ? await resolveKnownIds() : new Set()
  const anchorFindings = []
  for (const file of input.files) {
    if (typeof file?.body !== 'string' || file.body.length === 0) continue
    const reconciled = reconcileProseAnchors({
      body: file.body,
      storyEvents: file.frontmatterData && file.frontmatterData.story_events,
      knownIds,
    })
    for (const finding of reconciled.findings) {
      anchorFindings.push({ path: String(file.path), ...finding })
    }
  }
  const blockingAnchor = anchorFindings.find((finding) => finding.severity === 'error')
  if (blockingAnchor) {
    return {
      status: 422,
      body: {
        error: blockingAnchor.message,
        code: blockingAnchor.code,
        project_path: project.normalized,
        rejected: [{ path: blockingAnchor.path, code: blockingAnchor.code, message: blockingAnchor.message }],
        accepted: [],
        confirmation_required: false,
      },
    }
  }
  const anchorWarnings = anchorFindings.map((finding) => ({
    path: finding.path,
    code: finding.code,
    severity: finding.severity,
    message: finding.message,
  }))

  if (typeof input.confirm_token !== 'string' || input.confirm_token.length === 0) {
    const preview = await previewBatch({
      workspaceRoot: project.workspaceRoot ?? workspaceRoot,
      projectPath: project.normalized,
      writes: prepared.writes,
      store: fileStore,
    })
    return {
      status: 200,
      body: {
        project_path: project.normalized,
        ...preview,
        warnings: [...prepared.warnings, ...anchorWarnings],
        confirmation_required: true,
      },
    }
  }

  const result = await applyBatch({
    workspaceRoot: project.workspaceRoot ?? workspaceRoot,
    projectPath: project.normalized,
    writes: prepared.writes,
    confirmToken: input.confirm_token,
    store: fileStore,
  })
  const status = result.status === 'written' ? 200 : result.status === 'partial' ? 409 : 422
  return { status, body: { project_path: project.normalized, ...result, warnings: [...prepared.warnings, ...anchorWarnings] } }
}
