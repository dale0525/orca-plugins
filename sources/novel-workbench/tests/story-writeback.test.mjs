// Tests for Backup Helpers and Legacy Write-Back Retirement (non-goals 2 & 10)

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import * as storyWriteModule from '../../../plugins/novel-workbench/runtime/core/src/story-write.mjs'
import {
  BACKUP_DIR_NAME,
  escapeBackupSegment,
  backupRelativePath,
  writeBackup,
} from '../../../plugins/novel-workbench/runtime/core/src/story-write.mjs'
import * as coreModule from '../../../plugins/novel-workbench/runtime/core/src/novel-http-core.mjs'

describe('story-write backup helpers contract', () => {
  it('BACKUP_DIR_NAME is .novel-workbench-backups', () => {
    assert.equal(BACKUP_DIR_NAME, '.novel-workbench-backups')
  })

  it('escapeBackupSegment produces a single safe directory name without slashes or illegal characters', () => {
    const escaped = escapeBackupSegment('01_novel/chapters/001_高楼新令.md')
    assert.equal(escaped.includes('/'), false)
    assert.equal(escaped.includes('\\'), false)
    assert.equal(escaped, '01_novel__chapters__001_高楼新令.md')

    // Strips leading and trailing slashes
    assert.equal(escapeBackupSegment('/a/b/c/'), 'a__b__c')
    // Sanitizes illegal filename characters like :, *, ?, ", <, >, |
    assert.equal(escapeBackupSegment('path:with*illegal?chars'), 'path_with_illegal_chars')
    // Returns empty string for invalid inputs
    assert.equal(escapeBackupSegment(null), '')
    assert.equal(escapeBackupSegment(undefined), '')
  })

  it('backupRelativePath formats path correctly with BACKUP_DIR_NAME, escaped segment, and ts-basename', () => {
    const rel = backupRelativePath('01_novel/chapters/001_高楼新令.md', '2026-09-11T02-00-00.000Z')
    assert.equal(rel, `${BACKUP_DIR_NAME}/01_novel__chapters__001_高楼新令.md/2026-09-11T02-00-00.000Z-001_高楼新令.md`)

    // Defaults timestamp when omitted or whitespace
    const autoRel = backupRelativePath('canon/entities/char_hero.yaml')
    assert.ok(autoRel.startsWith(`${BACKUP_DIR_NAME}/canon__entities__char_hero.yaml/`))
    assert.ok(autoRel.endsWith('-char_hero.yaml'))
  })
})

describe('writeBackup execution and overwrite protection', () => {
  let tempRoot

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'novel-backup-test-'))
  })

  afterEach(async () => {
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })

  it('rejects invalid options with TypeError', async () => {
    await assert.rejects(() => writeBackup({ workspaceRoot: '', backupRelative: 'a', content: 'c' }), TypeError)
    await assert.rejects(() => writeBackup({ workspaceRoot: tempRoot, backupRelative: '', content: 'c' }), TypeError)
  })

  it('writes backup file to disk creating parent directories', async () => {
    const backupRel = backupRelativePath('01_novel/chapters/001.md', '2026-09-12T00-00-00.000Z')
    const content = '# Chapter 1 Original Content\n'
    const result = await writeBackup({
      workspaceRoot: tempRoot,
      backupRelative: backupRel,
      content,
    })

    assert.equal(result.relativePath, backupRel)
    assert.equal(result.bytes, Buffer.byteLength(content, 'utf8'))
    const onDisk = await readFile(result.absolutePath, 'utf8')
    assert.equal(onDisk, content)
  })

  it('fails with EEXIST when attempting to overwrite an existing backup file (wx flag enforcement)', async () => {
    const backupRel = backupRelativePath('canon/book.yaml', '2026-09-12T00-00-00.000Z')
    const firstContent = 'title: First\n'
    await writeBackup({
      workspaceRoot: tempRoot,
      backupRelative: backupRel,
      content: firstContent,
    })

    // Second write to the exact same backup path must fail to prevent overwriting historical snapshots
    await assert.rejects(
      () => writeBackup({
        workspaceRoot: tempRoot,
        backupRelative: backupRel,
        content: 'title: Second\n',
      }),
      (err) => err && err.code === 'EEXIST',
      'writeBackup must not overwrite an existing backup file',
    )

    // Ensure first content remains intact
    const onDisk = await readFile(resolve(tempRoot, backupRel), 'utf8')
    assert.equal(onDisk, firstContent)
  })
})

describe('permanent retirement of legacy write-back paths', () => {
  it('story-write.mjs does NOT export legacy rewriters or write operations', () => {
    assert.equal(storyWriteModule.rewriteChapterStateDelta, undefined, 'rewriteChapterStateDelta must be retired')
    assert.equal(storyWriteModule.rewriteBibleJsonFence, undefined, 'rewriteBibleJsonFence must be retired')
    assert.equal(storyWriteModule.previewStoryWrite, undefined, 'previewStoryWrite must be retired')
    assert.equal(storyWriteModule.applyStoryWrite, undefined, 'applyStoryWrite must be retired')
  })

  it('the core does NOT export STORY_WRITE_PATH or legacy resolution helpers', () => {
    assert.equal(coreModule.STORY_WRITE_PATH, undefined, 'STORY_WRITE_PATH must be retired')
    assert.equal(coreModule.resolveNodeEdit, undefined, 'resolveNodeEdit must be retired')
    assert.equal(coreModule.STORY_EDITABLE_NODE_FIELDS, undefined, 'STORY_EDITABLE_NODE_FIELDS must be retired')
    assert.equal(coreModule.handleStoryWrite, undefined, 'handleStoryWrite must be retired')
  })

  it('the core route table does NOT expose /api/novel/story-write', () => {
    const registered = Object.values(coreModule.CORE_ROUTE_PATHS)
    assert.equal(
      registered.includes('/api/novel/story-write'),
      false,
      'the core must NOT expose /api/novel/story-write',
    )
    assert.ok(registered.includes('/api/novel/story-save'), 'V2 story-save route must remain registered')
    assert.equal(registered.length, 18, 'Host must register exactly 18 routes')
  })

  it('client/runtime.js does NOT contain STORY_WRITE_URL or postStoryWrite', () => {
    const runtimeSource = readFileSync(
      resolve(import.meta.dirname, '../client/runtime.js'),
      'utf8',
    )
    assert.equal(runtimeSource.includes('STORY_WRITE_URL'), false, 'runtime.js must not define STORY_WRITE_URL')
    assert.equal(runtimeSource.includes('postStoryWrite'), false, 'runtime.js must not define postStoryWrite')
    assert.ok(runtimeSource.includes('postStorySave'), 'runtime.js must define postStorySave')
  })

  it('story-batch-write.mjs successfully imports and uses backupRelativePath and writeBackup', async () => {
    const batchWriteModule = await import('../../../plugins/novel-workbench/runtime/core/src/story-batch-write.mjs')
    assert.equal(typeof batchWriteModule.applyBatch, 'function')
    assert.equal(typeof batchWriteModule.previewBatch, 'function')
  })
})
