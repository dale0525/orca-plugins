/**
 * Continuous backup watch contract.
 *
 * The guarantee under test: a version that reaches the disk is retained even
 * when the writer bypassed the plugin, and the watcher never snapshots its own
 * output.
 */

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  BACKUP_WATCH_DEBOUNCE_MS,
  BACKUP_WATCH_RETAIN,
  startBackupWatch,
  watchedWorkspacePath,
} from '../../../plugins/novel-workbench/runtime/core/src/story-backup-watch.mjs'
import { applyBatch } from '../../../plugins/novel-workbench/runtime/core/src/story-batch-write.mjs'

const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Read every backup's content, tolerating files that vanish mid-read.
 *
 * The watcher prunes concurrently with these reads, so a name listed a moment
 * ago can be gone by the time it is opened. A vanished file is a version that
 * was retired, not a failure to observe the contract, so it is skipped rather
 * than allowed to abort the test with ENOENT.
 */
async function backupContents(root) {
  const files = await backupFiles(root)
  const contents = await Promise.all(files.map((file) => readFile(file, 'utf8').catch(() => null)))
  return contents.filter((text) => text !== null)
}

/**
 * Wait until the backups satisfy `predicate`, or fail the test on timeout.
 *
 * The watcher is asynchronous by nature -- an event, a debounce, then a read --
 * so a fixed sleep only guesses how long that takes. Under a loaded full-suite
 * run the guess is what breaks, not the watcher, so wait for the condition
 * itself and keep the assertion about the condition.
 */
async function waitForBackups(root, predicate, message) {
  const deadline = Date.now() + 8000
  let contents = []
  while (Date.now() < deadline) {
    contents = await backupContents(root)
    if (predicate(contents)) return contents
    await settle(50)
  }
  assert.fail(`${message} (backups: ${JSON.stringify(contents)})`)
}

/**
 * Start a watch and wait until it is actually observing the tree.
 *
 * `fs.watch` returns before its FSEvents stream is armed, so a write issued
 * immediately after it can be missed. That is an arming race rather than a lost
 * version: the host arms its watch at startup and authors edit much later. The
 * probe lives in its own work, so proving the stream is live never adds a
 * version to the work a test counts.
 */
async function startWatchAndWaitUntilLive(root, options = {}) {
  await mkdir(join(root, 'works', 'liveprobe'), { recursive: true })
  const stop = startBackupWatch({ workspaceRoot: root, ...options })
  const probe = join(root, 'works', 'liveprobe', 'liveness.md')
  // Each probe write must be followed by more than one debounce window.
  // Rewriting sooner than that keeps resetting the timer, so no capture ever
  // runs and the wait would time out against a watcher that is working fine.
  const quietMs = (options.io?.debounceMs ?? BACKUP_WATCH_DEBOUNCE_MS) + 250
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    await writeFile(probe, `live ${Date.now()}\n`)
    await settle(quietMs)
    const files = await backupFiles(root, 'liveprobe')
    const captured = await Promise.all(files.map((file) => readFile(file, 'utf8').catch(() => null)))
    if (captured.some((text) => typeof text === 'string' && text.startsWith('live '))) return stop
  }
  assert.fail('the watch never observed the tree')
}

/** Every backup file under the work, newest last. */
async function backupFiles(root, work = 'demo') {
  const base = join(root, 'works', work, '.novel-workbench-backups')
  const walk = async (dir) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    const found = []
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) found.push(...await walk(full))
      else found.push(full)
    }
    return found
  }
  return (await walk(base)).sort()
}

describe('watchedWorkspacePath', () => {
  it('accepts authored prose and setting files', () => {
    assert.equal(watchedWorkspacePath('demo/01_novel/events/u1/001.md'), 'works/demo/01_novel/events/u1/001.md')
    assert.equal(watchedWorkspacePath('demo/canon/book.yaml'), 'works/demo/canon/book.yaml')
    assert.equal(watchedWorkspacePath('demo/canon/book.yml'), 'works/demo/canon/book.yml')
  })

  it('rejects the backup directory, tool state, and non-document files', () => {
    // Snapshotting a backup would recurse forever: each write makes another.
    assert.equal(watchedWorkspacePath('demo/.novel-workbench-backups/01_novel__x/2026-01-01T00:00:00.000Z-001.md'), null)
    assert.equal(watchedWorkspacePath('demo/.novel-workbench/cache/story-ledger.v2.json'), null)
    assert.equal(watchedWorkspacePath('demo/01_novel/events/001.md.swp'), null)
    assert.equal(watchedWorkspacePath('demo/cover.png'), null)
    assert.equal(watchedWorkspacePath(''), null)
  })

  it('rejects dot-prefixed scratch files an editor leaves beside the document', () => {
    assert.equal(watchedWorkspacePath('demo/01_novel/.#001.md'), null)
    assert.equal(watchedWorkspacePath('demo/01_novel/.001.md.swp'), null)
  })
})

describe('startBackupWatch', () => {
  let root
  let stop

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-backup-watch-'))
    await mkdir(join(root, 'works', 'demo', '01_novel'), { recursive: true })
    stop = null
  })

  afterEach(async () => {
    stop?.()
    await rm(root, { recursive: true, force: true })
  })

  it('snapshots a version written by anything other than the plugin', async () => {
    const target = join(root, 'works', 'demo', '01_novel', '001.md')
    stop = await startWatchAndWaitUntilLive(root)

    // A direct write with no plugin involved -- the case that had no backup.
    await writeFile(target, 'HAND_EDITED\n')

    await waitForBackups(root, (c) => c.includes('HAND_EDITED\n'), 'the hand-edited version must be retained')
  })

  it('retains the version that landed, so a later overwrite cannot destroy it', async () => {
    const target = join(root, 'works', 'demo', '01_novel', '001.md')
    stop = await startWatchAndWaitUntilLive(root)

    await writeFile(target, 'ORIGINAL\n')
    await waitForBackups(root, (c) => c.includes('ORIGINAL\n'), 'ORIGINAL must be snapshotted')
    await writeFile(target, 'MIDDLE\n')
    await waitForBackups(root, (c) => c.includes('MIDDLE\n'), 'the middle version must be snapshotted')
    await writeFile(target, 'LATEST\n')
    await waitForBackups(root, (c) => c.includes('LATEST\n'), 'the latest version must be retained')

    const contents = await waitForBackups(root, (c) => c.includes('MIDDLE\n') && c.includes('LATEST\n'), 'both versions must be retained')
    assert.ok(contents.includes('MIDDLE\n'), 'the middle version must survive the later overwrite')
  })

  it('does not snapshot its own backups', async () => {
    const target = join(root, 'works', 'demo', '01_novel', '001.md')
    stop = await startWatchAndWaitUntilLive(root)

    await writeFile(target, 'V1\n')
    await waitForBackups(root, (c) => c.includes('V1\n'), 'V1 must be snapshotted')
    await writeFile(target, 'V2\n')
    await waitForBackups(root, (c) => c.includes('V2\n'), 'V2 must be snapshotted')

    // A self-feeding watcher would keep growing this count without bound.
    const first = (await backupContents(root)).length
    await settle(BACKUP_WATCH_DEBOUNCE_MS + 600)
    assert.equal((await backupContents(root)).length, first, 'backup count must be stable once writing stops')
  })

  it('collapses one save into one backup, however many events it emits', async () => {
    const target = join(root, 'works', 'demo', '01_novel', '001.md')
    stop = await startWatchAndWaitUntilLive(root)
    await writeFile(target, 'ONLY\n')

    const contents = await waitForBackups(root, (c) => c.includes('ONLY\n'), 'the save must be snapshotted')
    assert.equal(contents.filter((text) => text === 'ONLY\n').length, 1, 'identical content must not be stored twice')
  })

  it('prunes to the retention cap, dropping the oldest first', async () => {
    const target = join(root, 'works', 'demo', '01_novel', '001.md')
    let clock = 0
    // A deterministic clock keeps the backup names ordered the way a real run
    // orders them, so pruning is decided by age rather than by name collisions.
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString()
    stop = await startWatchAndWaitUntilLive(root, { io: { now, debounceMs: 5, retain: 3 } })
    await writeFile(target, 'V0\n')
    await waitForBackups(root, (c) => c.includes('V0\n'), 'V0 must be snapshotted')

    for (let index = 1; index <= 5; index += 1) {
      await writeFile(target, `V${index}\n`)
      await waitForBackups(root, (c) => c.includes(`V${index}\n`), `V${index} must be snapshotted`)
    }

    const contents = await waitForBackups(root, (c) => c.length === 3, 'retention cap must hold')
    assert.equal(contents.length, 3, `retention cap must hold (got ${contents.length})`)
    assert.ok(contents.includes('V5\n'), 'the newest version must be kept')
    assert.ok(!contents.includes('V0\n'), 'the oldest version must be dropped first')
  })

  it('stop is idempotent and ends snapshotting', async () => {
    const target = join(root, 'works', 'demo', '01_novel', '001.md')
    const stopFn = await startWatchAndWaitUntilLive(root)
    await writeFile(target, 'BEFORE\n')
    await waitForBackups(root, (c) => c.includes('BEFORE\n'), 'BEFORE must be snapshotted')
    stopFn()
    stopFn()

    const before = (await backupContents(root)).length
    await writeFile(target, 'AFTER_STOP\n')
    // Waiting for absence is the one thing a poll cannot do, so this asserts on
    // a fixed window: a stopped watcher must stay silent through it.
    await settle(BACKUP_WATCH_DEBOUNCE_MS + 600)
    assert.equal((await backupContents(root)).length, before, 'a stopped watcher must not snapshot')
  })

  it('is a no-op when the workspace has no works/ directory', () => {
    const bare = join(root, 'no-works-here')
    const stopFn = startBackupWatch({ workspaceRoot: bare })
    assert.equal(typeof stopFn, 'function')
    stopFn()
  })

  it('exports a debounce and a retention cap', () => {
    assert.ok(BACKUP_WATCH_DEBOUNCE_MS > 0)
    assert.ok(BACKUP_WATCH_RETAIN > 1)
  })

  it('does not duplicate the version the batch writer already recorded', async () => {
    // The real interaction: a plugin write makes the batch writer record the
    // version it replaces, and this watcher then sees the new version land. If
    // the watcher also recorded the displaced version on the next write, every
    // intermediate version would be stored twice and the retention cap would
    // hold half the history it advertises.
    const target = join(root, 'works', 'demo', '01_novel', '001.md')
    stop = await startWatchAndWaitUntilLive(root)
    await writeFile(target, 'A\n')
    await waitForBackups(root, (c) => c.includes('A\n'), 'the initial version must be snapshotted')

    const pluginWrite = async (text) => {
      await applyBatch({
        workspaceRoot: root,
        writes: [{ path: 'works/demo/01_novel/001.md', content: text }],
        confirmToken: 'WRITE 1 FILES',
      })
    }
    await pluginWrite('B\n')
    await waitForBackups(root, (c) => c.includes('B\n'), 'B must be snapshotted')
    await pluginWrite('C\n')
    await waitForBackups(root, (c) => c.includes('C\n'), 'C must be snapshotted')

    // Deduplication happens when a capture prunes, and that prune runs
    // concurrently with the next write, so the collapse is eventual rather than
    // instantaneous: wait for it instead of reading once and judging the
    // intermediate state.
    const unique = (c) => ['A\n', 'B\n', 'C\n'].every((v) => c.filter((t) => t === v).length === 1)
    const contents = await waitForBackups(root, unique, 'each version must be stored exactly once')
    for (const version of ['A\n', 'B\n', 'C\n']) {
      assert.equal(
        contents.filter((text) => text === version).length,
        1,
        `version ${JSON.stringify(version)} must be stored exactly once (got ${JSON.stringify(contents)})`,
      )
    }
  })
})
