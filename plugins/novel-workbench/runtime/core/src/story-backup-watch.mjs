/**
 * Continuous backup watch for the work tree.
 *
 * The batch writer backs a file up before overwriting it, so any change that
 * goes through the plugin keeps the version it replaced. A change made by
 * anything else -- an external editor, a script, a direct file write -- has no
 * such hook: the version it replaced is gone the moment the new one lands, and
 * nothing reports that a version was lost.
 *
 * This module closes that gap by watching `works/` and snapshotting every
 * version that reaches the disk, whoever wrote it. It snapshots the content that
 * LANDED, not the one that was replaced, because the replaced one is already
 * unreadable by the time the event arrives; keeping what landed still yields the
 * complete guarantee -- every version that ever existed on disk is retained.
 *
 * Two facts about `fs.watch` shape the implementation, both measured on macOS
 * rather than assumed:
 *
 *   - the event type is useless (`write` arrives as `rename`, and a single save
 *     can emit several events), so nothing here branches on it;
 *   - one save emits several events, so captures are debounced per path and then
 *     deduplicated by content hash. A save that lands the same bytes twice does
 *     not produce a second backup.
 */

import { createHash } from 'node:crypto'
import { watch } from 'node:fs'
import { readFile, readdir, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { backupPathFor } from './story-batch-write.mjs'
import { writeBackup } from './story-write.mjs'

/** How long to wait for a save's event burst to settle before snapshotting. */
export const BACKUP_WATCH_DEBOUNCE_MS = 400

/** How many versions of one file to keep; older ones are pruned. */
export const BACKUP_WATCH_RETAIN = 20

/**
 * Extensions worth snapshotting. The work tree holds prose and setting YAML; a
 * binary asset would only waste space, since a byte-identical copy of an image
 * is not a recoverable version of anything an author typed.
 */
const WATCHED_EXTENSIONS = ['.md', '.yaml', '.yml']

/** Normalise caller-supplied extensions (`.jsonl`, `jsonl`) to lowercase dotted form. */
function normalizeExtensions(values) {
  if (!Array.isArray(values)) return []
  return values
    .filter((value) => typeof value === 'string' && value !== '')
    .map((value) => (value.startsWith('.') ? value : `.${value}`).toLowerCase())
}

/**
 * Turn an `fs.watch` filename (relative to `works/`) into a workspace-relative
 * path, or null when this file is not one to snapshot.
 *
 * The backup directory lives inside the watched tree, so excluding it is not
 * tidiness -- without it every backup would trigger another backup.
 *
 * @param {string} filename - path as reported by `fs.watch`.
 * @param {string[]} [extraExtensions] - additional extensions to report without backing up.
 * @returns {?string} `works/<work>/...`, or null to ignore.
 */
export function watchedWorkspacePath(filename, extraExtensions = []) {
  const normalized = filename.replaceAll('\\', '/').replace(/^\/+/, '')
  if (normalized === '') return null
  const segments = normalized.split('/')
  // Dot-prefixed segments are the tool's own state (`.novel-workbench-backups`,
  // `.novel-workbench`, `.git`) or an editor's scratch file, never authored content.
  if (segments.some((segment) => segment.startsWith('.'))) return null
  const lowered = normalized.toLowerCase()
  const extensions = [...WATCHED_EXTENSIONS, ...normalizeExtensions(extraExtensions)]
  if (!extensions.some((extension) => lowered.endsWith(extension))) return null
  return `works/${normalized}`
}

/**
 * Start snapshotting every version that lands under `works/`.
 *
 * @param {object} options - watch options.
 * @param {string} options.workspaceRoot - absolute workspace root.
 * @param {object} [options.io] - injectable seam for tests.
 * @param {number} [options.io.debounceMs] - event-burst settle time.
 * @param {number} [options.io.retain] - versions kept per file.
 * @param {(change: {path: string, digest: string|null, deleted: boolean, mtimeMs: number|null}) => void} [options.onChange] - change observer.
 * @param {string[]} [options.extraNotifyExtensions] - extensions to report without snapshotting.
 * @returns {() => void} stop function; idempotent.
 */
export function startBackupWatch({ workspaceRoot, io = {}, onChange, extraNotifyExtensions = [] }) {
  const watchFn = io.watch ?? watch
  const readFileFn = io.readFile ?? readFile
  const readdirFn = io.readdir ?? readdir
  const unlinkFn = io.unlink ?? unlink
  const statFn = io.stat ?? stat
  const writeBackupFn = io.writeBackup ?? writeBackup
  const now = io.now ?? (() => new Date().toISOString())
  const debounceMs = io.debounceMs ?? BACKUP_WATCH_DEBOUNCE_MS
  const retain = io.retain ?? BACKUP_WATCH_RETAIN
  const notifyExtensions = normalizeExtensions(extraNotifyExtensions)
  const isBackupPath = (workspaceRelative) => WATCHED_EXTENSIONS.some((extension) => workspaceRelative.toLowerCase().endsWith(extension))

  /** Last snapshotted content hash per workspace-relative path. */
  const captured = new Map()
  /** Paths already reported deleted, so a burst of ENOENTs notifies once. */
  const deletedReported = new Set()
  /** Pending debounce timer per workspace-relative path. */
  const pending = new Map()
  let closed = false

  /**
   * Existing backup names for one file, oldest first.
   *
   * Backup names begin with an ISO timestamp, so a plain lexicographic sort is
   * chronological.
   */
  const backupNamesFor = async (workspaceRelative, backupRelative) => {
    const directory = dirname(resolve(workspaceRoot, backupRelative))
    const suffix = `-${basename(workspaceRelative)}`
    const names = await readdirFn(directory).catch(() => [])
    return { directory, versions: names.filter((name) => name.endsWith(suffix)).sort() }
  }

  /**
   * Collapse duplicate versions and drop those beyond the retention cap.
   *
   * Two writers record the same document: the batch writer stores the version a
   * plugin write replaces, and this watch stores the version that lands. A
   * version that a plugin write displaces is therefore stored twice -- once when
   * it landed, once when it was replaced -- so the cap would hold half the
   * history it advertises. Both sources are already committed to disk by the
   * time this runs, and neither can see the other's timing, so the only place
   * that can reconcile them is here: group by content, keep the earliest
   * occurrence (the moment that version first existed on disk), then cap.
   */
  const prune = async (workspaceRelative, backupRelative) => {
    const { directory, versions } = await backupNamesFor(workspaceRelative, backupRelative)
    const seen = new Set()
    const duplicates = []
    const distinct = []
    for (const name of versions) {
      const content = await readFileFn(join(directory, name)).catch(() => null)
      const digest = content === null ? `unreadable:${name}` : createHash('sha256').update(content).digest('hex')
      if (seen.has(digest)) duplicates.push(name)
      else {
        seen.add(digest)
        distinct.push(name)
      }
    }
    const excess = distinct.slice(0, Math.max(0, distinct.length - retain))
    for (const name of [...duplicates, ...excess]) await unlinkFn(join(directory, name)).catch(() => {})
  }

  const capture = async (workspaceRelative) => {
    let buffer
    try {
      buffer = await readFileFn(resolve(workspaceRoot, workspaceRelative))
    } catch (error) {
      // Gone, or not readable as a file: there is no version to keep. A file
      // that existed before the watcher started was never in `captured`, so
      // `wasTracked` cannot gate the deletion notice; the reported set prevents
      // a burst of ENOENT events from repeating it instead.
      captured.delete(workspaceRelative)
      if (typeof onChange === 'function' && error?.code === 'ENOENT' && !deletedReported.has(workspaceRelative)) {
        deletedReported.add(workspaceRelative)
        try {
          onChange({ path: workspaceRelative, digest: null, deleted: true, mtimeMs: null })
        } catch {
          // An observer must never take the watcher down.
        }
      }
      return
    }
    deletedReported.delete(workspaceRelative)
    const digest = createHash('sha256').update(buffer).digest('hex')
    if (captured.get(workspaceRelative) === digest) return
    captured.set(workspaceRelative, digest)

    if (typeof onChange === 'function') {
      const info = await statFn(resolve(workspaceRoot, workspaceRelative)).catch(() => null)
      try {
        onChange({ path: workspaceRelative, digest, deleted: false, mtimeMs: info ? info.mtimeMs : null })
      } catch {
        // An observer must never take the watcher down.
      }
    }

    if (!isBackupPath(workspaceRelative)) {
      return
    }

    const backupRelative = backupPathFor(workspaceRelative, now())
    try {
      await writeBackupFn({ workspaceRoot, backupRelative, content: buffer })
    } catch {
      // The only expected failure is a name collision, which means an identical
      // instant was already snapshotted. Losing that duplicate is not losing a
      // version, and a watcher must never take the host down over a backup.
      return
    }
    await prune(workspaceRelative, backupRelative)
  }

  const schedule = (workspaceRelative) => {
    const timer = pending.get(workspaceRelative)
    if (timer !== undefined) clearTimeout(timer)
    pending.set(workspaceRelative, setTimeout(() => {
      pending.delete(workspaceRelative)
      void capture(workspaceRelative)
    }, debounceMs))
  }

  let watcher
  try {
    watcher = watchFn(join(workspaceRoot, 'works'), { recursive: true }, (_event, filename) => {
      if (closed || typeof filename !== 'string') return
      const workspaceRelative = watchedWorkspacePath(filename, notifyExtensions)
      if (workspaceRelative !== null) schedule(workspaceRelative)
    })
  } catch {
    // No `works/` yet (a checkout before its first work exists). Nothing to
    // watch is a normal state, not an error.
    return () => {}
  }
  // A watcher holds the event loop open, which would keep the host process (and
  // any test that mounts the plugin) alive after its work is done. The watch is
  // ambient background work, so it must never be the reason a process runs on.
  watcher.unref?.()

  return () => {
    if (closed) return
    closed = true
    for (const timer of pending.values()) clearTimeout(timer)
    pending.clear()
    try {
      watcher.close()
    } catch {
      // Already closed.
    }
  }
}
