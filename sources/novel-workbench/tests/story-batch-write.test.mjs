/**
 * Multi-file write-back tests.
 *
 * The load-bearing assertions are the failure semantics: a partial failure must
 * stop rather than continue, must report what was and was not written, and must
 * leave the untouched remainder byte-identical. A re-run must be safe.
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  applyBatch,
  backupPathFor,
  batchConfirmToken,
  lineDiff,
  previewBatch,
} from '../../../plugins/novel-workbench/runtime/core/src/story-batch-write.mjs'
import { FileVersionStore } from '../../../plugins/novel-workbench/runtime/core/src/workspace-version.mjs'

/**
 * Create a temporary workspace, await an **async** body against it, and only
 * then remove it. Cleaning up while a write is still in flight would delete the
 * very files under test.
 * @param {(root: string) => Promise<unknown>} run - the body.
 * @returns {Promise<unknown>} the body result.
 */
async function withWorkspace(run) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-batch-'))
  try {
    return await run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function seedWork(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const absolute = join(root, relative)
    mkdirSync(join(absolute, '..'), { recursive: true })
    writeFileSync(absolute, content, 'utf8')
  }
}

const chapterFile = (id, ordinal) => `---
schema: novel.chapter.v2
id: ${id}
ordinal: ${ordinal}
volume_id: null
title: ${id}
word_count: 1
summary: ""
summary_status: empty
story_events: {}
---

# ${id}

正文。
`

test('the confirmation token is the typed WRITE N FILES form', () => {
  assert.equal(batchConfirmToken(0), 'WRITE 0 FILES')
  assert.equal(batchConfirmToken(3), 'WRITE 3 FILES')
})

test('the backup path follows the existing per-work convention', () => {
  const path = backupPathFor('works/demo/01_novel/chapters/chapter_001_序章.md', '2024-01-01T00:00:00.000Z')
  assert.match(path, /^works\/demo\/\.novel-workbench-backups\//)
  assert.match(path, /chapter_001_序章\.md$/)
})

test('lineDiff reports context, removals and additions', () => {
  const rows = lineDiff('a\nb\nc', 'a\nB\nc')
  assert.deepEqual(rows, [
    { type: 'context', text: 'a' },
    { type: 'remove', text: 'b' },
    { type: 'add', text: 'B' },
    { type: 'context', text: 'c' },
  ])
  assert.deepEqual(lineDiff('', 'x'), [{ type: 'add', text: 'x' }])
  assert.deepEqual(lineDiff('x', ''), [{ type: 'remove', text: 'x' }])
})

test('preview describes creates, updates and deletes without touching disk', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, {
      'works/demo/01_novel/chapters/chapter_001_a.md': chapterFile('chapter_001', 1),
      'works/demo/01_novel/chapters/chapter_002_b.md': chapterFile('chapter_002', 2),
    })
    const before = readFileSync(join(root, 'works/demo/01_novel/chapters/chapter_001_a.md'), 'utf8')

    const preview = await previewBatch({
      workspaceRoot: root,
      projectPath: 'works/demo',
      writes: [
        { path: 'works/demo/01_novel/chapters/chapter_001_a.md', content: chapterFile('chapter_001', 5) },
        { path: 'works/demo/01_novel/chapters/chapter_003_c.md', content: chapterFile('chapter_003', 3) },
      ],
      deletes: [{ path: 'works/demo/01_novel/chapters/chapter_002_b.md' }],
    })

    assert.equal(preview.project_path, 'works/demo')
    assert.equal(preview.confirm_token, 'WRITE 3 FILES')
    assert.deepEqual(preview.summary, { total: 3, create: 1, update: 1, delete: 1, changed: 3 })
    assert.deepEqual(preview.blocking, [])

    const update = preview.files.find((file) => file.action === 'update')
    assert.equal(update.changed, true)
    assert.ok(update.diff.some((row) => row.type === 'add' && row.text.includes('ordinal: 5')))
    assert.match(update.backup_path, /\.novel-workbench-backups/)

    // Preview is read-only.
    assert.equal(readFileSync(join(root, 'works/demo/01_novel/chapters/chapter_001_a.md'), 'utf8'), before)
    assert.equal(existsSync(join(root, 'works/demo/01_novel/chapters/chapter_003_c.md')), false)
  })
})

test('preview flags a stale baseVersion as blocking rather than silently overwriting', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/a.md': 'original\n' })
    const preview = await previewBatch({
      workspaceRoot: root,
      writes: [{ path: 'works/demo/a.md', content: 'new\n', baseVersion: 'not-the-real-version' }],
    })
    assert.equal(preview.blocking.length, 1)
    assert.equal(preview.blocking[0].code, 'version_mismatch')
  })
})

test('preview marks an identical rewrite as already applied instead of changed', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/a.md': 'same\n' })
    const preview = await previewBatch({
      workspaceRoot: root,
      writes: [{ path: 'works/demo/a.md', content: 'same\n' }],
    })
    assert.equal(preview.files[0].changed, false)
    assert.equal(preview.files[0].already_applied, true)
    assert.equal(preview.summary.changed, 0)
  })
})

test('preview refuses a path outside works/', async () => {
  await assert.rejects(
    previewBatch({ workspaceRoot: '/tmp', writes: [{ path: 'etc/passwd', content: 'x' }] }),
    /invalid path outside works\//,
  )
  await assert.rejects(
    previewBatch({ workspaceRoot: '/tmp', writes: [{ path: 'works/a/../../etc/passwd', content: 'x' }] }),
    /invalid path outside works\//,
  )
})

test('apply requires the exact confirmation token', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/a.md': 'a\n' })
    await assert.rejects(
      applyBatch({
        workspaceRoot: root,
        writes: [{ path: 'works/demo/a.md', content: 'b\n' }],
        confirmToken: 'WRITE 2 FILES',
      }),
      /confirmation token/,
    )
  })
})

test('apply writes an update and a create, backing up the modified file', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/chapters/one.md': 'old content\n' })
    return applyBatch({
      workspaceRoot: root,
      writes: [
        { path: 'works/demo/chapters/one.md', content: 'new content\n' },
        { path: 'works/demo/chapters/two.md', content: 'created\n' },
      ],
      confirmToken: 'WRITE 2 FILES',
      timestamp: '2024-01-01T00:00:00.000Z',
    }).then((result) => {
      assert.equal(result.status, 'written')
      assert.equal(result.unwritten.length, 0)
      assert.deepEqual(result.written.map((entry) => entry.action), ['update', 'create'])
      assert.equal(readFileSync(join(root, 'works/demo/chapters/one.md'), 'utf8'), 'new content\n')
      assert.equal(readFileSync(join(root, 'works/demo/chapters/two.md'), 'utf8'), 'created\n')
      // The original content survives in a backup.
      assert.ok(result.backups.length >= 1)
      const backup = result.backups.find((entry) => entry.relativePath.includes('one.md'))
      assert.equal(readFileSync(backup.absolutePath, 'utf8'), 'old content\n')
    })
  })
})

test('apply stops at the first conflict and leaves the remainder untouched', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, {
      'works/demo/a.md': 'a-original\n',
      'works/demo/b.md': 'b-original\n',
      'works/demo/c.md': 'c-original\n',
    })

    return applyBatch({
      workspaceRoot: root,
      writes: [
        { path: 'works/demo/a.md', content: 'a-new\n' },
        // b carries a stale version: this must abort the batch.
        { path: 'works/demo/b.md', content: 'b-new\n', baseVersion: 'stale' },
        { path: 'works/demo/c.md', content: 'c-new\n' },
      ],
      confirmToken: 'WRITE 3 FILES',
      timestamp: '2024-01-01T00:00:00.000Z',
    }).then((result) => {
      assert.equal(result.status, 'partial', 'the first file was written, so this is partial')
      assert.deepEqual(result.written.map((entry) => entry.path), ['works/demo/a.md'])
      assert.equal(result.unwritten.some((entry) => entry.path === 'works/demo/b.md' && entry.code === 'version_mismatch'), true)
      assert.equal(result.unwritten.some((entry) => entry.path === 'works/demo/c.md'), true, 'c is reported as untouched')

      // a changed; b and c did not.
      assert.equal(readFileSync(join(root, 'works/demo/a.md'), 'utf8'), 'a-new\n')
      assert.equal(readFileSync(join(root, 'works/demo/b.md'), 'utf8'), 'b-original\n')
      assert.equal(readFileSync(join(root, 'works/demo/c.md'), 'utf8'), 'c-original\n')
    })
  })
})

test('a conflict on the very first file reports failed, with nothing written', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/a.md': 'a\n' })
    return applyBatch({
      workspaceRoot: root,
      writes: [{ path: 'works/demo/a.md', content: 'new\n', baseVersion: 'stale' }],
      confirmToken: 'WRITE 1 FILES',
    }).then((result) => {
      assert.equal(result.status, 'failed')
      assert.deepEqual(result.written, [])
      assert.equal(readFileSync(join(root, 'works/demo/a.md'), 'utf8'), 'a\n')
    })
  })
})

test('a failed backup aborts before the file is modified', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/a.md': 'original\n' })
    return applyBatch({
      workspaceRoot: root,
      writes: [{ path: 'works/demo/a.md', content: 'new\n' }],
      confirmToken: 'WRITE 1 FILES',
      backupWriter: async () => {
        throw new Error('backup disk full')
      },
    }).then((result) => {
      assert.equal(result.status, 'failed')
      assert.equal(result.unwritten[0].code, 'backup_failed')
      assert.equal(readFileSync(join(root, 'works/demo/a.md'), 'utf8'), 'original\n', 'the file is untouched')
    })
  })
})

test('a re-run after a partial failure is safe and completes the work', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/a.md': 'a-original\n', 'works/demo/b.md': 'b-original\n' })
    const store = new FileVersionStore(root)

    return previewBatch({ workspaceRoot: root, store, writes: [{ path: 'works/demo/a.md', content: 'a-new\n' }] })
      .then(() =>
        applyBatch({
          workspaceRoot: root,
          store,
          writes: [
            { path: 'works/demo/a.md', content: 'a-new\n' },
            { path: 'works/demo/b.md', content: 'b-new\n', baseVersion: 'stale' },
          ],
          confirmToken: 'WRITE 2 FILES',
          timestamp: '2024-01-01T00:00:00.000Z',
        }),
      )
      .then((first) => {
        assert.equal(first.status, 'partial')
        // The re-run uses the fresh version and finishes the job.
        return applyBatch({
          workspaceRoot: root,
          store,
          writes: [{ path: 'works/demo/b.md', content: 'b-new\n' }],
          confirmToken: 'WRITE 1 FILES',
          timestamp: '2024-01-02T00:00:00.000Z',
        }).then((second) => {
          assert.equal(second.status, 'written')
          assert.equal(readFileSync(join(root, 'works/demo/b.md'), 'utf8'), 'b-new\n')
        })
      })
  })
})

test('re-applying an already-applied batch is a no-op, not an error', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/a.md': 'a\n' })
    const writes = [{ path: 'works/demo/a.md', content: 'a-new\n' }]
    return applyBatch({ workspaceRoot: root, writes, confirmToken: 'WRITE 1 FILES', timestamp: '2024-01-01T00:00:00.000Z' })
      .then((first) => {
        assert.equal(first.status, 'written')
        return applyBatch({ workspaceRoot: root, writes, confirmToken: 'WRITE 1 FILES', timestamp: '2024-01-02T00:00:00.000Z' })
      })
      .then((second) => {
        assert.equal(second.status, 'written')
        assert.deepEqual(second.written, [])
        assert.deepEqual(second.skipped, [{ path: 'works/demo/a.md', reason: 'already_applied' }])
      })
  })
})

test('delete is backed up, removes the file, and a re-delete is a no-op', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/gone.md': 'bye\n', 'works/demo/stay.md': 'hi\n' })
    const deletes = [{ path: 'works/demo/gone.md' }]
    return applyBatch({ workspaceRoot: root, deletes, confirmToken: 'WRITE 1 FILES', timestamp: '2024-01-01T00:00:00.000Z' })
      .then((first) => {
        assert.equal(first.status, 'written')
        assert.equal(existsSync(join(root, 'works/demo/gone.md')), false)
        assert.equal(existsSync(join(root, 'works/demo/stay.md')), true, 'unrelated files are untouched')
        const backup = first.backups.find((entry) => entry.relativePath.includes('gone.md'))
        assert.equal(readFileSync(backup.absolutePath, 'utf8'), 'bye\n')
        return applyBatch({ workspaceRoot: root, deletes, confirmToken: 'WRITE 1 FILES', timestamp: '2024-01-02T00:00:00.000Z' })
      })
      .then((second) => {
        assert.equal(second.status, 'written')
        assert.deepEqual(second.skipped, [{ path: 'works/demo/gone.md', reason: 'already_absent' }])
      })
  })
})

test('a delete with a stale version is refused and the file survives', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/keep.md': 'keep\n' })
    return applyBatch({
      workspaceRoot: root,
      deletes: [{ path: 'works/demo/keep.md', baseVersion: 'stale' }],
      confirmToken: 'WRITE 1 FILES',
    }).then((result) => {
      assert.equal(result.status, 'failed')
      assert.equal(result.unwritten[0].code, 'version_mismatch')
      assert.equal(existsSync(join(root, 'works/demo/keep.md')), true)
    })
  })
})

test('createIfAbsent is atomic and never clobbers an existing file', async () => {
  await withWorkspace(async (root) => {
    const store = new FileVersionStore(root)
    return store.createIfAbsent('works/demo/one.md', 'first\n').then((created) => {
      assert.equal(created.ok, true)
      assert.equal(created.status, 201)
      return store.createIfAbsent('works/demo/one.md', 'second\n')
    }).then((second) => {
      assert.equal(second.ok, false)
      assert.equal(second.reason, 'already_exists')
      assert.equal(readFileSync(join(root, 'works/demo/one.md'), 'utf8'), 'first\n', 'the original survives')
    })
  })
})

test('createIfAbsent and replaceIfVersion reject paths escaping the root', async () => {
  await withWorkspace(async (root) => {
    const store = new FileVersionStore(root)
    return assert.rejects(store.createIfAbsent('../escape.md', 'x'), /escapes root/)
      .then(() => assert.rejects(store.replaceIfVersion('/absolute.md', 'v', 'x'), /escapes root/))
  })
})

test('removeIfVersion deletes only on a matching version', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/a.md': 'a\n' })
    const store = new FileVersionStore(root)
    return store.read('works/demo/a.md').then((snapshot) =>
      store.removeIfVersion('works/demo/a.md', 'wrong').then((refused) => {
        assert.equal(refused.ok, false)
        assert.equal(existsSync(join(root, 'works/demo/a.md')), true)
        return store.removeIfVersion('works/demo/a.md', snapshot.version)
      }),
    ).then((removed) => {
      assert.equal(removed.ok, true)
      assert.equal(existsSync(join(root, 'works/demo/a.md')), false)
    })
  })
})

test('a failure in the write loop also reports the skipped deletes', () => {
  withWorkspace(async (root) => {
    seedWork(root, {
      'works/demo/a.md': 'A\n',
      'works/demo/b.md': 'B\n',
      'works/demo/doomed1.md': 'D1\n',
      'works/demo/doomed2.md': 'D2\n',
    })

    return applyBatch({
      workspaceRoot: root,
      writes: [
        { path: 'works/demo/a.md', content: 'A2\n' },
        // A stale version stops the batch on the second write.
        { path: 'works/demo/b.md', content: 'B2\n', baseVersion: 'stale' },
      ],
      deletes: [{ path: 'works/demo/doomed1.md' }, { path: 'works/demo/doomed2.md' }],
      confirmToken: 'WRITE 4 FILES',
      timestamp: '2024-01-01T00:00:00.000Z',
    }).then((result) => {
      assert.equal(result.status, 'partial')
      // The report must name every entry that was not applied. A stop in the write
      // loop used to leave the pending deletes out entirely, so the caller was told
      // fewer files were untouched than actually were and could not reconcile.
      const reported = new Set(result.unwritten.map((entry) => entry.path))
      assert.equal(reported.has('works/demo/b.md'), true, 'the failed write is reported')
      assert.equal(reported.has('works/demo/doomed1.md'), true, 'the first skipped delete is reported')
      assert.equal(reported.has('works/demo/doomed2.md'), true, 'the second skipped delete is reported')

      // The report matches the disk: the deletes really did not happen.
      assert.equal(existsSync(join(root, 'works/demo/doomed1.md')), true)
      assert.equal(existsSync(join(root, 'works/demo/doomed2.md')), true)
      assert.equal(readFileSync(join(root, 'works/demo/doomed1.md'), 'utf8'), 'D1\n')
    })
  })
})

test('a batch that stops on its first write reports every subsequent entry', () => {
  withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/a.md': 'A\n', 'works/demo/gone.md': 'G\n' })
    return applyBatch({
      workspaceRoot: root,
      writes: [
        { path: 'works/demo/a.md', content: 'A2\n', baseVersion: 'stale' },
        { path: 'works/demo/new.md', content: 'N\n' },
      ],
      deletes: [{ path: 'works/demo/gone.md' }],
      confirmToken: 'WRITE 3 FILES',
    }).then((result) => {
      assert.equal(result.status, 'failed')
      assert.deepEqual(result.written, [])
      const reported = result.unwritten.map((entry) => entry.path).sort()
      assert.deepEqual(reported, ['works/demo/a.md', 'works/demo/gone.md', 'works/demo/new.md'])
      assert.equal(existsSync(join(root, 'works/demo/new.md')), false, 'the un-attempted create did not happen')
      assert.equal(existsSync(join(root, 'works/demo/gone.md')), true, 'the un-attempted delete did not happen')
    })
  })
})

test('a declared create refuses an occupied path instead of clobbering it', () => {
  withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/taken.md': 'AUTHOR WROTE THIS\n' })

    // The create route sends no baseVersion, so without an explicit intent the
    // writer would treat this as an update and overwrite the file — destroying a
    // manuscript whenever a chapter id was no longer free.
    const result = await applyBatch({
      workspaceRoot: root,
      writes: [{ path: 'works/demo/taken.md', content: 'GENERATED\n', mustCreate: true }],
      confirmToken: 'WRITE 1 FILES',
    })

    assert.equal(result.status, 'failed')
    assert.deepEqual(result.written, [])
    assert.equal(result.unwritten[0].code, 'already_exists')
    assert.equal(
      readFileSync(join(root, 'works/demo/taken.md'), 'utf8'),
      'AUTHOR WROTE THIS\n',
      'the existing file is untouched',
    )
  })
})

test('a declared create still creates a genuinely new file', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/existing.md': 'x\n' })
    const result = await applyBatch({
      workspaceRoot: root,
      writes: [
        { path: 'works/demo/brand-new.md', content: 'NEW\n', mustCreate: true },
        // An update alongside it, with the version it actually has.
        { path: 'works/demo/existing.md', content: 'UPDATED\n' },
      ],
      confirmToken: 'WRITE 2 FILES',
    })
    assert.equal(result.status, 'written')
    assert.deepEqual(result.written.map((entry) => entry.action), ['create', 'update'])
    assert.equal(readFileSync(join(root, 'works/demo/brand-new.md'), 'utf8'), 'NEW\n')
    assert.equal(readFileSync(join(root, 'works/demo/existing.md'), 'utf8'), 'UPDATED\n')
  })
})

test('the preview reports a blocked create before anything is applied', async () => {
  await withWorkspace(async (root) => {
    seedWork(root, { 'works/demo/taken.md': 'kept\n' })
    return previewBatch({
      workspaceRoot: root,
      writes: [{ path: 'works/demo/taken.md', content: 'other\n', mustCreate: true }],
    }).then((preview) => {
      // The refusal is visible in the preview, so a caller learns about it without
      // applying and discovering a clobbered file afterwards.
      assert.equal(preview.blocking.some((entry) => entry.code === 'already_exists'), true)
      assert.equal(readFileSync(join(root, 'works/demo/taken.md'), 'utf8'), 'kept\n')
    })
  })
})

test('an empty batch succeeds without writing anything', async () => {
  await withWorkspace(async (root) =>
    applyBatch({ workspaceRoot: root, confirmToken: 'WRITE 0 FILES' }).then((result) => {
      assert.equal(result.status, 'written')
      assert.deepEqual(result.written, [])
      assert.deepEqual(result.unwritten, [])
    }),
  )
})
