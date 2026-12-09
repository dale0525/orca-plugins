/**
 * Multi-file atomic write-back for chapter CRUD and reorder.
 *
 * The plan is explicit about the failure semantics, because no cross-file
 * transaction primitive exists: the existing CAS is a **single-file** primitive
 * (`FileVersionStore`). The contract this module implements is therefore:
 *
 *   1. preview every file first, and hand the caller a typed confirmation token;
 *   2. on apply, back up each existing file **before** touching it — a failed
 *      backup aborts that file and everything after it;
 *   3. CAS-check each file individually and write it;
 *   4. if any file fails, **stop**, and report exactly which files were written
 * and which were left untouched (never continue writing the rest);
 *   5. a re-run after a partial failure is safe: a file already carrying the
 *      desired content is reported as already-applied rather than rewritten or
 *      treated as an error.
 *
 * Nothing here reimplements version checking or the backup layout; it composes
 * `FileVersionStore` and `writeBackup` from the existing modules.
 */

import { FileVersionStore } from './workspace-version.mjs'
import { backupRelativePath, writeBackup } from './story-write.mjs'

/** The typed confirmation token the caller must echo back. */
export function batchConfirmToken(fileCount) {
  return `WRITE ${fileCount} FILES`
}

function assertWorkspacePath(relativePath) {
  const normalized = String(relativePath ?? '').replaceAll('\\', '/')
  if (
    !normalized.startsWith('works/') ||
    normalized.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    const error = new Error(`invalid path outside works/: ${relativePath}`)
    error.code = 'invalid_path'
    throw error
  }
  return normalized
}

/**
 * The backup location for one project-relative file, matching the existing
 * `works/<work>/.novel-workbench-backups/...` convention.
 * @param {string} normalizedPath - `works/<work>/...`.
 * @param {string} timestamp - ISO timestamp.
 * @returns {string} workspace-relative backup path.
 */
export function backupPathFor(normalizedPath, timestamp) {
  const match = /^works\/([^/]+)\/(.*)$/.exec(normalizedPath)
  if (match === null) return backupRelativePath(normalizedPath, timestamp)
  return `works/${match[1]}/${backupRelativePath(match[2], timestamp)}`
}

/**
 * Build the unified diff of two text blobs, line by line. Small and dependency
 * free: it only has to be readable in a preview panel.
 * @param {string} before - original text ('' for a creation).
 * @param {string} after - new text ('' for a deletion).
 * @returns {Array<{type: string, text: string}>} diff rows.
 */
export function lineDiff(before, after) {
  const left = before.length === 0 ? [] : before.split('\n')
  const right = after.length === 0 ? [] : after.split('\n')
  const rows = []
  const max = Math.max(left.length, right.length)
  for (let index = 0; index < max; index += 1) {
    const a = left[index]
    const b = right[index]
    if (a === b) {
      if (a !== undefined) rows.push({ type: 'context', text: a })
      continue
    }
    if (a !== undefined) rows.push({ type: 'remove', text: a })
    if (b !== undefined) rows.push({ type: 'add', text: b })
  }
  return rows
}

/**
 * Normalise a write entry into a concrete action.
 * @param {object} entry - `{path, content, baseVersion?, action?}`.
 * @returns {object} normalised entry.
 */
function normalizeWrite(entry) {
  const path = assertWorkspacePath(entry?.path)
  return {
    path,
    content: typeof entry?.content === 'string' ? entry.content : '',
    baseVersion: typeof entry?.baseVersion === 'string' ? entry.baseVersion : null,
    // A caller that means "create" has to say so. Without this flag the writer
    // cannot tell an intended create from an update that omitted its version, and
    // the safe default (update) is the destructive one: it overwrites whatever
    // occupies the path. `mustCreate` makes the intent explicit so an occupied
    // path is refused instead of clobbered.
    mustCreate: entry?.mustCreate === true,
  }
}

function normalizeDelete(entry) {
  const path = assertWorkspacePath(entry?.path)
  return { path, baseVersion: typeof entry?.baseVersion === 'string' ? entry.baseVersion : null }
}

/**
 * Preview a batch without modifying anything.
 *
 * @param {object} options - preview options.
 * @param {string} options.workspaceRoot - absolute workspace root.
 * @param {string} [options.projectPath] - `works/<work>` handle, for reporting.
 * @param {Array<object>} [options.writes] - `{path, content, baseVersion?}` entries.
 * @param {Array<object>} [options.deletes] - `{path, baseVersion?}` entries.
 * @param {FileVersionStore} [options.store] - injectable store.
 * @param {string} [options.timestamp] - ISO timestamp for backup naming.
 * @returns {Promise<{project_path: string|null, confirm_token: string, files: Array<object>, summary: object, blocking: Array<object>}>} the preview.
 */
export async function previewBatch({
  workspaceRoot,
  projectPath = null,
  writes = [],
  deletes = [],
  store,
  timestamp,
}) {
  const fileStore = store ?? new FileVersionStore(workspaceRoot)
  const ts = typeof timestamp === 'string' && timestamp.trim() ? timestamp.trim() : new Date().toISOString()
  const files = []
  const blocking = []

  for (const entry of writes) {
    const write = normalizeWrite(entry)
    let existing = null
    try {
      existing = await fileStore.read(write.path)
    } catch {
      existing = null
    }

    const intendedCreate = write.mustCreate
    const action = existing === null ? 'create' : (intendedCreate ? 'create-blocked' : 'update')
    const alreadyApplied = existing !== null && existing.content === write.content
    const changed = !alreadyApplied

    // An intended create whose target is occupied is a conflict the caller must
    // resolve, never something to apply. Reporting it here lets the caller see the
    // refusal in the preview rather than discovering a clobbered file afterwards.
    if (intendedCreate && existing !== null) {
      blocking.push({ path: write.path, code: 'already_exists', message: '目标文件已存在，创建被拒绝' })
    }
    if (action === 'update' && write.baseVersion !== null && existing.version !== write.baseVersion) {
      blocking.push({ path: write.path, code: 'version_mismatch', message: '文件已在磁盘上被修改' })
    }

    files.push({
      path: write.path,
      action,
      changed,
      already_applied: alreadyApplied,
      base_version: existing === null ? null : existing.version,
      next_version: null,
      backup_path: existing === null ? null : backupPathFor(write.path, ts),
      diff: changed ? lineDiff(existing === null ? '' : existing.content, write.content) : [],
      content: write.content,
    })
  }

  for (const entry of deletes) {
    const removal = normalizeDelete(entry)
    let existing = null
    try {
      existing = await fileStore.read(removal.path)
    } catch {
      existing = null
    }
    if (existing === null) {
      // A delete of an absent file is already applied — a re-run must not fail.
      files.push({
        path: removal.path, action: 'delete', changed: false, already_applied: true,
        base_version: null, backup_path: null, diff: [], content: '',
      })
      continue
    }
    if (removal.baseVersion !== null && existing.version !== removal.baseVersion) {
      blocking.push({ path: removal.path, code: 'version_mismatch', message: '文件已在磁盘上被修改' })
    }
    files.push({
      path: removal.path,
      action: 'delete',
      changed: true,
      already_applied: false,
      base_version: existing.version,
      backup_path: backupPathFor(removal.path, ts),
      diff: lineDiff(existing.content, ''),
      content: '',
    })
  }

  return {
    project_path: projectPath,
    confirm_token: batchConfirmToken(files.length),
    files,
    summary: {
      total: files.length,
      create: files.filter((file) => file.action === 'create').length,
      update: files.filter((file) => file.action === 'update').length,
      delete: files.filter((file) => file.action === 'delete').length,
      changed: files.filter((file) => file.changed).length,
    },
    blocking,
  }
}

/**
 * Apply a previewed batch.
 *
 * @param {object} options - apply options.
 * @param {string} options.workspaceRoot - absolute workspace root.
 * @param {string} [options.projectPath] - `works/<work>` handle.
 * @param {Array<object>} options.writes - `{path, content, baseVersion?}` entries.
 * @param {Array<object>} [options.deletes] - `{path, baseVersion?}` entries.
 * @param {string} options.confirmToken - must equal `WRITE N FILES`.
 * @param {FileVersionStore} [options.store] - injectable store.
 * @param {string} [options.timestamp] - ISO timestamp.
 * @param {Function} [options.backupWriter] - injectable backup writer.
 * @returns {Promise<{status: string, written: Array<object>, unwritten: Array<object>, backups: Array<object>, skipped: Array<object>}>} the outcome.
 */
export async function applyBatch({
  workspaceRoot,
  projectPath = null,
  writes = [],
  deletes = [],
  confirmToken,
  store,
  timestamp,
  backupWriter,
}) {
  if (typeof workspaceRoot !== 'string' || workspaceRoot.length === 0) {
    throw new TypeError('workspaceRoot must be a non-empty string')
  }

  const fileStore = store ?? new FileVersionStore(workspaceRoot)
  const ts = typeof timestamp === 'string' && timestamp.trim() ? timestamp.trim() : new Date().toISOString()
  const writeBackupFn = backupWriter ?? writeBackup

  const total = writes.length + deletes.length
  const expectedToken = batchConfirmToken(total)
  if (confirmToken !== expectedToken) {
    const error = new Error(`confirmation token must be "${expectedToken}"`)
    error.code = 'confirmation_required'
    throw error
  }

  const written = []
  const unwritten = []
  const skipped = []
  const backups = []
  let stopped = false

  const recordBackup = async (path, content) => {
    const relativeBackup = backupPathFor(path, ts)
    const backup = await writeBackupFn({ workspaceRoot, backupRelative: relativeBackup, content })
    backups.push({
      relativePath: backup?.relativePath ?? relativeBackup,
      absolutePath: backup?.absolutePath ?? null,
      bytes: backup?.bytes ?? 0,
    })
    return relativeBackup
  }

  /**
   * Mark every entry after `fromIndex` as unwritten, because one file already
   * failed (stop, and preserve the untouched remainder).
   *
   * This only covers the sequence being walked. A failure in the write loop also
   * skips every delete, so `reconcileUnwritten` below is what guarantees the
   * report is complete; this helper exists so the entries of the current
   * sequence are attributed to the failure that actually stopped them.
   */
  const stopRest = (sequence, fromIndex, failure) => {
    stopped = true
    for (const entry of sequence.slice(fromIndex)) {
      unwritten.push({ path: entry.path, code: failure.code, message: failure.message })
    }
  }

  const writeSequence = writes.map(normalizeWrite)
  const deleteSequence = deletes.map(normalizeDelete)

  for (let index = 0; index < writeSequence.length; index += 1) {
    if (stopped) break
    const entry = writeSequence[index]

    let existing = null
    try {
      existing = await fileStore.read(entry.path)
    } catch {
      existing = null
    }

    // A create whose target is occupied is refused, never applied. This is what
    // stops a create from silently replacing a manuscript: the caller asked for a
    // new file, and an existing one at that path means the caller's premise was
    // wrong — most likely a chapter id that is no longer free.
    if (entry.mustCreate && existing !== null) {
      unwritten.push({ path: entry.path, code: 'already_exists', message: '目标文件已存在，创建被拒绝' })
      stopRest(writeSequence, index + 1, { code: 'aborted', message: '前序文件冲突，已停止后续写入' })
      break
    }

    // Idempotent re-run: the file already carries the desired content.
    if (existing !== null && existing.content === entry.content) {
      skipped.push({ path: entry.path, reason: 'already_applied' })
      continue
    }

    if (existing !== null) {
      if (entry.baseVersion !== null && existing.version !== entry.baseVersion) {
        unwritten.push({ path: entry.path, code: 'version_mismatch', message: '文件已在磁盘上被修改' })
        stopRest(writeSequence, index + 1, { code: 'aborted', message: '前序文件冲突，已停止后续写入' })
        break
      }
      // Backup must succeed before the file is modified.
      let relativeBackup
      try {
        relativeBackup = await recordBackup(entry.path, existing.content)
      } catch (error) {
        unwritten.push({ path: entry.path, code: 'backup_failed', message: error?.message ?? '备份失败' })
        stopRest(writeSequence, index + 1, { code: 'aborted', message: '备份失败，已停止后续写入' })
        break
      }
      const outcome = await fileStore.replaceIfVersion(entry.path, existing.version, entry.content)
      if (!outcome.ok) {
        unwritten.push({ path: entry.path, code: outcome.reason ?? 'write_failed', message: 'CAS 校验失败' })
        stopRest(writeSequence, index + 1, { code: 'aborted', message: 'CAS 校验失败，已停止后续写入' })
        break
      }
      written.push({ path: entry.path, action: 'update', version: outcome.version, backup_path: relativeBackup })
      continue
    }

    const outcome = await fileStore.createIfAbsent(entry.path, entry.content)
    if (!outcome.ok) {
      unwritten.push({ path: entry.path, code: outcome.reason ?? 'create_failed', message: '创建失败' })
      stopRest(writeSequence, index + 1, { code: 'aborted', message: '创建失败，已停止后续写入' })
      break
    }
    written.push({ path: entry.path, action: 'create', version: outcome.version, backup_path: null })
  }

  for (let index = 0; index < deleteSequence.length; index += 1) {
    if (stopped) break
    const entry = deleteSequence[index]

    let existing = null
    try {
      existing = await fileStore.read(entry.path)
    } catch {
      existing = null
    }
    if (existing === null) {
      skipped.push({ path: entry.path, reason: 'already_absent' })
      continue
    }
    if (entry.baseVersion !== null && existing.version !== entry.baseVersion) {
      unwritten.push({ path: entry.path, code: 'version_mismatch', message: '文件已在磁盘上被修改' })
      stopRest(deleteSequence, index + 1, { code: 'aborted', message: '前序文件冲突，已停止后续删除' })
      break
    }
    let relativeBackup
    try {
      relativeBackup = await recordBackup(entry.path, existing.content)
    } catch (error) {
      unwritten.push({ path: entry.path, code: 'backup_failed', message: error?.message ?? '备份失败' })
      stopRest(deleteSequence, index + 1, { code: 'aborted', message: '备份失败，已停止后续删除' })
      break
    }
    const outcome = await fileStore.removeIfVersion(entry.path, existing.version)
    if (!outcome.ok) {
      unwritten.push({ path: entry.path, code: outcome.reason ?? 'delete_failed', message: '删除失败' })
      stopRest(deleteSequence, index + 1, { code: 'aborted', message: '删除失败，已停止后续删除' })
      break
    }
    written.push({ path: entry.path, action: 'delete', version: null, backup_path: relativeBackup })
  }

  // the report must reflect the disk truthfully. A stop in the write loop
  // used to leave the pending deletes out of `unwritten` entirely, so the caller
  // was told fewer files were left untouched than actually were and could not
  // reconcile the batch. Reconciling against the entries actually processed makes
  // the report complete by construction, wherever the stop happened and whichever
  // sequence it happened in.
  const accounted = new Set([
    ...written.map((entry) => entry.path),
    ...unwritten.map((entry) => entry.path),
    ...skipped.map((entry) => entry.path),
  ])
  for (const entry of [...writeSequence, ...deleteSequence]) {
    if (accounted.has(entry.path)) continue
    unwritten.push({
      path: entry.path,
      code: 'aborted',
      message: '前序文件失败，本文件未被尝试',
    })
  }

  const status = unwritten.length === 0 ? 'written' : written.length === 0 ? 'failed' : 'partial'
  return { project_path: projectPath, status, written, unwritten, backups, skipped }
}
