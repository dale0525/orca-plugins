import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs, { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { mock, test } from 'node:test'
import {
  DEDICATED_CHANNEL_PATHS,
  LARGE_TEXT_THRESHOLD,
  categoryOf,
  hashFile,
  invalidateHashCacheForPrefix,
  isExcludedPath,
  listUnsyncedFiles,
  scanSyncableFiles,
  scanUnsyncedCandidates,
} from '../src/core/filter.ts'
import { MAX_GITIGNORE_BYTES } from '../src/core/gitignore.ts'

function makeBotDir(): string {
  const botDir = mkdtempSync(join(tmpdir(), 'bot-sync-filter-'))
  mkdirSync(join(botDir, 'skills', 'review'), { recursive: true })
  mkdirSync(join(botDir, 'corpus'), { recursive: true })
  mkdirSync(join(botDir, 'notes'), { recursive: true })
  mkdirSync(join(botDir, 'memory'), { recursive: true })
  mkdirSync(join(botDir, '.agents', 'skills'), { recursive: true })
  mkdirSync(join(botDir, '.claude', 'skills'), { recursive: true })
  mkdirSync(join(botDir, '.orca'), { recursive: true })
  mkdirSync(join(botDir, '.git'), { recursive: true })

  writeFileSync(join(botDir, 'SOUL.md'), '# Bot\n\nA bot.\n')
  writeFileSync(join(botDir, 'avatar.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  writeFileSync(join(botDir, 'MEMORY.md'), '- a fact\n')
  writeFileSync(join(botDir, 'memory', 'topic.md'), '# topic\n')
  writeFileSync(join(botDir, 'AGENTS.md'), '# agents\n')
  writeFileSync(join(botDir, 'CLAUDE.md'), '@AGENTS.md\n')
  writeFileSync(join(botDir, 'bot.json'), '{}\n')
  writeFileSync(join(botDir, '.orca', 'bot-tools.json'), '{ "servers": [] }\n')
  writeFileSync(join(botDir, '.orca', 'bot-skill-copies.json'), '{}\n')
  writeFileSync(join(botDir, '.agents', 'skills', 'review'), 'mirror\n')
  writeFileSync(join(botDir, '.claude', 'skills', 'review'), 'mirror\n')
  writeFileSync(join(botDir, '.DS_Store'), 'junk')
  writeFileSync(join(botDir, 'Thumbs.db'), 'junk')
  writeFileSync(join(botDir, 'desktop.ini'), 'junk')
  writeFileSync(join(botDir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(botDir, 'state.sqlite'), '')
  writeFileSync(join(botDir, 'state.sqlite-wal'), '')
  writeFileSync(join(botDir, 'profile.db'), '')
  writeFileSync(join(botDir, 'profile.db-shm'), '')
  writeFileSync(join(botDir, 'skills', 'review', 'SKILL.md'), '# review\n')
  writeFileSync(join(botDir, 'corpus', 'chapter.txt'), '正文\n')
  writeFileSync(join(botDir, 'corpus', 'scan.bin'), Buffer.from([0, 1, 2, 3]))
  writeFileSync(join(botDir, 'notes', 'n.md'), 'note\n')
  symlinkSync(join(botDir, 'skills'), join(botDir, 'linked-skills'))
  symlinkSync(join(botDir, 'corpus', 'chapter.txt'), join(botDir, 'corpus', 'linked.txt'))
  return botDir
}

test('the exclusion list keeps Orca-owned and host-specific files home', () => {
  for (const relPath of [
    'MEMORY.md',
    'memory/topic.md',
    'AGENTS.md',
    'CLAUDE.md',
    'bot.json',
    '.agents/skills/review',
    '.claude/skills/review',
    '.orca/bot-skill-copies.json',
    '.git/HEAD',
    '.DS_Store',
    'Thumbs.db',
    'desktop.ini',
    'state.sqlite',
    'state.sqlite-wal',
    'profile.db',
    'profile.db-shm',
  ]) {
    assert.equal(isExcludedPath(relPath), true, `${relPath} must never sync`)
  }
  for (const relPath of DEDICATED_CHANNEL_PATHS) {
    assert.equal(isExcludedPath(relPath), true, `${relPath} has its own channel`)
  }
  for (const relPath of ['skills/review/SKILL.md', 'corpus/chapter.txt', 'notes/n.md']) {
    assert.equal(isExcludedPath(relPath), false, `${relPath} must sync`)
  }
})

test('scanSyncableFiles skips symlinks, derived files and binary-hostile names', async () => {
  const botDir = makeBotDir()
  try {
    const files = await scanSyncableFiles(botDir)
    assert.deepEqual(
      files.map((file) => file.relPath),
      ['corpus/chapter.txt', 'corpus/scan.bin', 'skills/review/SKILL.md'],
      'by default only the skills/ and corpus/ whitelist syncs; notes/ stays home',
    )
    const scoped = await scanSyncableFiles(botDir, {
      scope: { schemaVersion: 1, include: ['notes'], exclude: [] },
    })
    assert.deepEqual(
      scoped.map((file) => file.relPath),
      ['corpus/chapter.txt', 'corpus/scan.bin', 'notes/n.md', 'skills/review/SKILL.md'],
      'an included top-level folder enters the sync candidates',
    )
    const scan = files.find((file) => file.relPath === 'corpus/scan.bin')
    assert.equal(scan?.isBinary, true, 'a NUL byte in the first 8 KiB marks the file binary')
    const chapter = files.find((file) => file.relPath === 'corpus/chapter.txt')
    assert.equal(chapter?.isBinary, false)
    assert.equal(
      chapter?.sha256,
      createHash('sha256').update(Buffer.from('正文\n', 'utf8')).digest('hex'),
    )
    assert.equal(chapter?.size, Buffer.byteLength('正文\n'))
  } finally {
    rmSync(botDir, { recursive: true, force: true })
  }
})

test('hashFile streams a multi-megabyte file and matches a whole-buffer digest', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-sync-hash-'))
  const file = join(dir, 'big.txt')
  const payload = Buffer.alloc(5 * 1024 * 1024, 0x61)
  writeFileSync(file, payload)
  try {
    const digest = await hashFile(file)
    assert.equal(digest.size, payload.length)
    assert.equal(digest.isBinary, false)
    assert.equal(digest.sha256, createHash('sha256').update(payload).digest('hex'))
    assert.ok(payload.length > LARGE_TEXT_THRESHOLD)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('categories follow the top-level folder', () => {
  assert.equal(categoryOf('skills/review/SKILL.md'), 'skill')
  assert.equal(categoryOf('corpus/chapter.txt'), 'corpus')
  assert.equal(categoryOf('notes/n.md'), 'other')
})

test('hashFile normalises line endings without ever reading the whole file at once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-sync-normalize-'))
  const lf = join(dir, 'lf.md')
  const crlf = join(dir, 'crlf.md')
  const extra = join(dir, 'extra.md')
  const binary = join(dir, 'binary.bin')
  try {
    writeFileSync(lf, '# Title\n\nBody.\n')
    writeFileSync(crlf, '# Title\r\n\r\nBody.\r\n')
    writeFileSync(extra, '# Title\n\nBody.\n\n')
    writeFileSync(binary, Buffer.from([0x00, 0x0a, 0x0d, 0x0a]))

    const lfDigest = await hashFile(lf)
    const crlfDigest = await hashFile(crlf)
    const extraDigest = await hashFile(extra)
    const binaryDigest = await hashFile(binary)

    assert.notEqual(lfDigest.sha256, crlfDigest.sha256, 'the raw bytes really do differ')
    assert.equal(lfDigest.normalizedTextSha256, crlfDigest.normalizedTextSha256)
    assert.notEqual(
      lfDigest.normalizedTextSha256,
      extraDigest.normalizedTextSha256,
      'only ONE trailing newline is ignored',
    )
    assert.equal(
      lfDigest.normalizedTextSha256,
      createHash('sha256').update(Buffer.from('# Title\n\nBody.', 'utf8')).digest('hex'),
    )
    assert.equal(binaryDigest.normalizedTextSha256, undefined, 'binary files get no text hash')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a large text file keeps the streaming digest and gets no normalised hash', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-sync-normalize-large-'))
  const file = join(dir, 'big.md')
  const payload = Buffer.alloc(LARGE_TEXT_THRESHOLD + 1, 0x61)
  writeFileSync(file, payload)
  try {
    const digest = await hashFile(file)
    assert.equal(digest.size, payload.length)
    assert.equal(digest.sha256, createHash('sha256').update(payload).digest('hex'))
    assert.equal(digest.normalizedTextSha256, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a CRLF split across two read chunks still normalises as one newline', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-sync-normalize-chunk-'))
  const file = join(dir, 'boundary.md')
  // 64 KiB is the stream's chunk size: put the CR at the last byte of the first chunk.
  const head = 'a'.repeat(64 * 1024 - 1)
  writeFileSync(file, `${head}\r\nb\n`)
  try {
    const digest = await hashFile(file)
    assert.equal(
      digest.normalizedTextSha256,
      createHash('sha256').update(Buffer.from(`${head}\nb`, 'utf8')).digest('hex'),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------- 0.1.3: run-time caches

test('run-time caches, dependency folders and editor leftovers never sync', () => {
  for (const relPath of [
    'skills/a/scripts/__pycache__',
    'skills/a/scripts/__pycache__/run.cpython-314.pyc',
    'skills/a/.venv/bin/python',
    'skills/a/venv/pyvenv.cfg',
    'skills/a/node_modules/pkg/index.js',
    'skills/a/.pytest_cache/v/cache/lastfailed',
    'skills/a/.mypy_cache/x.json',
    'skills/a/.ruff_cache/y',
    'skills/a/.tox/z',
    'skills/a/.nox/z',
    'skills/a/.hypothesis/z',
    'skills/a/.cache/z',
    'skills/a/.parcel-cache/z',
    'skills/a/.turbo/z',
    'skills/a/.next/z',
    'skills/a/.nuxt/z',
    'skills/a/.pixi/z',
    'corpus/.ipynb_checkpoints/z.ipynb',
    'skills/a/.AppleDouble/z',
    'skills/a/__MACOSX/z',
    'skills/a/foo.swp',
    'skills/a/foo.swo',
    'skills/a/foo.swn',
    'skills/a/run.pyc',
    'skills/a/run.pyo',
    'skills/a/run.pyd',
    'corpus/draft.tmp',
    'corpus/draft.bak',
    'corpus/draft.orig',
    'skills/a/foo~',
    'skills/a/.#lock',
  ]) {
    assert.equal(isExcludedPath(relPath), true, `${relPath} is a run-time artefact`)
  }
  for (const relPath of [
    'skills/a/run.py',
    'skills/a/README.md',
    'corpus/data.json',
    'skills/a/.gitignore',
    '.gitignore',
    'skills/a/dist/app.js',
    'skills/a/build/app.js',
    '.env',
  ]) {
    assert.equal(isExcludedPath(relPath), false, `${relPath} may legitimately cross machines`)
  }
})

test('scanSyncableFiles stacks .gitignore rules per directory and keeps the file itself', async () => {
  const botDir = mkdtempSync(join(tmpdir(), 'bot-sync-gitignore-scan-'))
  try {
    mkdirSync(join(botDir, 'skills', 'a', 'generated'), { recursive: true })
    mkdirSync(join(botDir, 'skills', 'b'), { recursive: true })
    writeFileSync(
      join(botDir, 'skills', 'a', '.gitignore'),
      ['*.log', 'generated/', '!generated/keep.txt'].join('\n'),
    )
    writeFileSync(join(botDir, 'skills', 'a', 'SKILL.md'), '# a\n')
    writeFileSync(join(botDir, 'skills', 'a', 'debug.log'), 'noise\n')
    writeFileSync(join(botDir, 'skills', 'a', 'generated', 'drop.txt'), 'dropped\n')
    writeFileSync(join(botDir, 'skills', 'a', 'generated', 'keep.txt'), 'kept\n')
    writeFileSync(join(botDir, 'skills', 'b', 'debug.log'), 'a sibling folder is not governed\n')

    const files = await scanSyncableFiles(botDir)
    assert.deepEqual(files.map((file) => file.relPath), [
      'skills/a/.gitignore',
      'skills/a/SKILL.md',
      'skills/a/generated/keep.txt',
      'skills/b/debug.log',
    ])

    const withRoot = await scanSyncableFiles(botDir, { rootGitignore: '*.log\n' })
    assert.deepEqual(withRoot.map((file) => file.relPath), [
      'skills/a/.gitignore',
      'skills/a/SKILL.md',
      'skills/a/generated/keep.txt',
    ], 'a repository-level layer applies before the Bot folder rules')
  } finally {
    rmSync(botDir, { recursive: true, force: true })
  }
})

test('a symlinked or oversized .gitignore never governs the local scan', async () => {
  const botDir = mkdtempSync(join(tmpdir(), 'bot-sync-gitignore-safety-'))
  const outside = join(tmpdir(), `bot-sync-outside-rules-${process.pid}-${Date.now()}`)
  try {
    mkdirSync(join(botDir, 'skills'), { recursive: true })
    writeFileSync(outside, 'secret.txt\n')
    writeFileSync(join(botDir, 'skills', 'secret.txt'), 'kept\n')
    symlinkSync(outside, join(botDir, '.gitignore'))
    const linked = await scanSyncableFiles(botDir)
    assert.deepEqual(
      linked.map((file) => file.relPath),
      ['skills/secret.txt'],
      'a symlinked rule file is skipped by the walk and never read',
    )

    rmSync(join(botDir, '.gitignore'))
    writeFileSync(join(botDir, '.gitignore'), `secret.txt\n${'#'.repeat(MAX_GITIGNORE_BYTES)}\n`)
    const oversized = await scanSyncableFiles(botDir)
    assert.deepEqual(
      oversized.map((file) => file.relPath),
      ['skills/secret.txt'],
      'an oversized rule file is skipped whole instead of being obeyed',
    )
  } finally {
    rmSync(outside, { force: true })
    rmSync(botDir, { recursive: true, force: true })
  }
})

test('a repository-root .gitignore is matched in the same frame as the Bot folder', async () => {
  const botDir = mkdtempSync(join(tmpdir(), 'bot-sync-gitignore-root-'))
  try {
    mkdirSync(join(botDir, 'corpus', 'tmp'), { recursive: true })
    writeFileSync(join(botDir, 'draft.txt'), 'draft\n')
    writeFileSync(join(botDir, 'corpus', 'tmp', 'x.md'), 'x\n')
    writeFileSync(join(botDir, 'corpus', 'keep.md'), 'keep\n')
    const files = await scanSyncableFiles(botDir, { rootGitignore: '/draft.txt\ncorpus/tmp/\n' })
    assert.deepEqual(
      files.map((file) => file.relPath),
      ['corpus/keep.md'],
      'anchored rules of the repository ignore file are relative to the Bot file root',
    )
  } finally {
    rmSync(botDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------- scope whitelist (Issue #9)

test('reports and references are unsynced candidates while logs, taskflow files and top-level dot entries are filtered as noise', async () => {
  const botDir = mkdtempSync(join(tmpdir(), 'bot-sync-scope-default-'))
  try {
    mkdirSync(join(botDir, 'skills', 'review'), { recursive: true })
    mkdirSync(join(botDir, 'corpus'), { recursive: true })
    mkdirSync(join(botDir, 'reports', '2026'), { recursive: true })
    mkdirSync(join(botDir, 'inventory'), { recursive: true })
    mkdirSync(join(botDir, 'references'), { recursive: true })
    mkdirSync(join(botDir, 'memory'), { recursive: true })
    mkdirSync(join(botDir, '.tool'), { recursive: true })
    writeFileSync(join(botDir, 'skills', 'review', 'SKILL.md'), '# review\n')
    writeFileSync(join(botDir, 'corpus', 'chapter.txt'), '正文\n')
    writeFileSync(join(botDir, 'reports', '2026', 'summary.html'), '<html></html>\n')
    writeFileSync(join(botDir, 'reports', 'run.err'), 'noise\n')
    writeFileSync(join(botDir, 'reports', 'run.log'), 'log\n')
    writeFileSync(join(botDir, 'inventory', 'assets.json'), '{}\n')
    writeFileSync(join(botDir, 'references', 'ref.md'), 'ref\n')
    writeFileSync(join(botDir, 'notes.md'), 'note\n')
    writeFileSync(join(botDir, 'build.err'), 'error\n')
    writeFileSync(join(botDir, 'build.ERR'), 'error\n')
    writeFileSync(join(botDir, 'build.out'), 'output\n')
    writeFileSync(join(botDir, 'session.taskflow'), '{}\n')
    writeFileSync(join(botDir, '.gitignore'), '*.log\n')
    writeFileSync(join(botDir, '.tool', 'state.json'), '{}\n')
    writeFileSync(join(botDir, 'MEMORY.md'), '- fact\n')
    writeFileSync(join(botDir, 'memory', 'topic.md'), '# topic\n')

    const files = await scanSyncableFiles(botDir)
    assert.deepEqual(files.map((file) => file.relPath), ['corpus/chapter.txt', 'skills/review/SKILL.md'])

    const unsynced = scanUnsyncedCandidates(botDir, { schemaVersion: 1, include: [], exclude: [] })
    assert.deepEqual(unsynced.groups, [
      { path: 'inventory', kind: 'dir', fileCount: 1, totalBytes: 3 },
      { path: 'notes.md', kind: 'file', fileCount: 1, totalBytes: 5 },
      { path: 'references', kind: 'dir', fileCount: 1, totalBytes: 4 },
      { path: 'reports', kind: 'dir', fileCount: 2, totalBytes: Buffer.byteLength('<html></html>\n') + 4 },
    ])
    assert.equal(unsynced.total, 5)
    const unsyncedFiles = listUnsyncedFiles(botDir, { schemaVersion: 1, include: [], exclude: [] })
    for (const noise of [
      'build.err',
      'build.ERR',
      'build.out',
      'session.taskflow',
      '.gitignore',
      '.tool/state.json',
      'reports/run.err',
    ]) {
      assert.equal(unsyncedFiles.some((file) => file.relPath === noise), false, `${noise} is noise, not a candidate`)
    }
    assert.equal(
      unsyncedFiles.some((file) => file.relPath.startsWith('skills/') || file.relPath.startsWith('corpus/')),
      false,
      'in-scope files are never reported as unsynced candidates',
    )
    assert.equal(
      unsyncedFiles.some((file) => file.relPath === 'MEMORY.md' || file.relPath.startsWith('memory/')),
      false,
      'red lines are never reported as unsynced candidates',
    )
  } finally {
    rmSync(botDir, { recursive: true, force: true })
  }
})

test('an explicitly included folder syncs and .gitignore still applies inside it', async () => {
  const botDir = mkdtempSync(join(tmpdir(), 'bot-sync-scope-include-'))
  try {
    mkdirSync(join(botDir, 'reports', 'tmp'), { recursive: true })
    mkdirSync(join(botDir, 'skills', 'a'), { recursive: true })
    writeFileSync(join(botDir, 'reports', '.gitignore'), 'tmp/\n*.draft\n')
    writeFileSync(join(botDir, 'reports', 'summary.html'), '<html></html>\n')
    writeFileSync(join(botDir, 'reports', 'notes.draft'), 'draft\n')
    writeFileSync(join(botDir, 'reports', 'tmp', 'scratch.txt'), 'scratch\n')
    writeFileSync(join(botDir, 'skills', 'a', 'SKILL.md'), '# a\n')

    const scope = { schemaVersion: 1 as const, include: ['reports'], exclude: [] }
    const files = await scanSyncableFiles(botDir, { scope })
    assert.deepEqual(
      files.map((file) => file.relPath),
      ['reports/.gitignore', 'reports/summary.html', 'skills/a/SKILL.md'],
      'the .gitignore inside an included folder still filters its own tree',
    )

    const excluded = await scanSyncableFiles(botDir, {
      scope: { schemaVersion: 1, include: ['reports'], exclude: ['reports/tmp', 'skills'] },
    })
    assert.deepEqual(excluded.map((file) => file.relPath), ['reports/.gitignore', 'reports/summary.html'])

    const unsynced = scanUnsyncedCandidates(botDir, {
      schemaVersion: 1,
      include: ['reports'],
      exclude: ['skills'],
    })
    assert.deepEqual(
      unsynced.groups.map((group) => `${group.path}:${group.kind}:${group.fileCount}`),
      ['skills:dir:1'],
      'an explicitly excluded default folder becomes an unsynced candidate group',
    )
  } finally {
    rmSync(botDir, { recursive: true, force: true })
  }
})

test('a root .gitignore keeps filtering inside included folders and symlinks are never counted', async () => {
  const botDir = mkdtempSync(join(tmpdir(), 'bot-sync-scope-root-ignore-'))
  try {
    mkdirSync(join(botDir, 'skills'), { recursive: true })
    mkdirSync(join(botDir, 'corpus', 'tmp'), { recursive: true })
    mkdirSync(join(botDir, 'reports'), { recursive: true })
    writeFileSync(join(botDir, 'skills', 'keep.md'), 'keep\n')
    writeFileSync(join(botDir, 'skills', 'drop.log'), 'log\n')
    writeFileSync(join(botDir, 'corpus', 'tmp', 'x.md'), 'x\n')
    writeFileSync(join(botDir, 'corpus', 'keep.md'), 'keep\n')
    writeFileSync(join(botDir, 'reports', 'real.md'), 'real\n')
    symlinkSync(join(botDir, 'reports'), join(botDir, 'linked-reports'))
    symlinkSync(join(botDir, 'reports', 'real.md'), join(botDir, 'skills', 'linked.md'))

    const files = await scanSyncableFiles(botDir, { rootGitignore: '*.log\ncorpus/tmp/\n' })
    assert.deepEqual(
      files.map((file) => file.relPath),
      ['corpus/keep.md', 'skills/keep.md'],
      'the repository root layer applies inside the default folders too',
    )

    const unsyncedFiles = listUnsyncedFiles(botDir, { schemaVersion: 1, include: [], exclude: [] })
    assert.deepEqual(
      unsyncedFiles.map((file) => file.relPath),
      ['reports/real.md'],
      'a symlinked directory or file is skipped instead of followed',
    )
    const unsynced = scanUnsyncedCandidates(botDir, { schemaVersion: 1, include: [], exclude: [] })
    assert.equal(unsynced.groups[0].totalBytes, Buffer.byteLength('real\n'))
  } finally {
    rmSync(botDir, { recursive: true, force: true })
  }
})

test('hashFile reuses the stat-verified digest cache without reopening file content', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-sync-hash-cache-'))
  const file = join(dir, 'cached.md')
  writeFileSync(file, 'cached body\n')
  let streams = 0
  const original = fs.createReadStream
  mock.method(fs, 'createReadStream', (...args: Parameters<typeof fs.createReadStream>) => {
    streams += 1
    return original(...args)
  })
  syncBuiltinESMExports()
  try {
    const first = await hashFile(file)
    const second = await hashFile(file)
    assert.equal(streams, 1, 'the second hash must come from the stat cache')
    assert.equal(second.sha256, first.sha256)
  } finally {
    mock.restoreAll()
    syncBuiltinESMExports()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hashFile invalidates cached digests when content or mtime changes and rejects symlinks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-sync-hash-cache-invalidate-'))
  const file = join(dir, 'skills', 'review', 'SKILL.md')
  const outside = join(dir, 'outside.md')
  mkdirSync(join(dir, 'skills', 'review'), { recursive: true })
  writeFileSync(file, 'alpha\n')
  writeFileSync(outside, 'outside\n')
  try {
    const first = await hashFile(file)
    writeFileSync(file, 'bravo\n')
    const later = new Date(Date.now() + 10_000)
    utimesSync(file, later, later)
    const second = await hashFile(file)
    assert.notEqual(second.sha256, first.sha256)
    assert.equal(second.sha256, createHash('sha256').update('bravo\n').digest('hex'))

    unlinkSync(file)
    symlinkSync(outside, file)
    await assert.rejects(() => hashFile(file), /symbolic link|non-regular file/i)
    const scanned = await scanSyncableFiles(dir)
    assert.equal(scanned.some((entry) => entry.relPath === 'skills/review/SKILL.md'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('invalidateHashCacheForPrefix clears exact path boundaries without evicting sibling prefixes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-sync-hash-prefix-'))
  const fooDir = join(dir, 'foo')
  const siblingDir = join(dir, 'foobar')
  mkdirSync(fooDir)
  mkdirSync(siblingDir)
  const inside = join(fooDir, 'a.md')
  const sibling = join(siblingDir, 'b.md')
  writeFileSync(inside, 'inside\n')
  writeFileSync(sibling, 'sibling\n')
  let streams = 0
  const original = fs.createReadStream
  try {
    await hashFile(inside)
    await hashFile(sibling)
    mock.method(fs, 'createReadStream', (...args: Parameters<typeof fs.createReadStream>) => {
      streams += 1
      return original(...args)
    })
    syncBuiltinESMExports()
    invalidateHashCacheForPrefix(fooDir)
    await hashFile(sibling)
    assert.equal(streams, 0, 'foobar must not be evicted by invalidating foo')
    await hashFile(inside)
    assert.equal(streams, 1, 'foo itself must be evicted')
  } finally {
    mock.restoreAll()
    syncBuiltinESMExports()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hashFile skips writing back a digest when the file changes while streaming', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-sync-hash-stream-race-'))
  const file = join(dir, 'race.md')
  writeFileSync(file, 'version one\n')
  let held: PassThrough | null = null
  let blockNext = true
  let signalStarted!: () => void
  const started = new Promise<void>((resolve) => { signalStarted = resolve })
  const original = fs.createReadStream
  mock.method(fs, 'createReadStream', (...args: Parameters<typeof fs.createReadStream>) => {
    if (blockNext && String(args[0]) === file) {
      blockNext = false
      const stream = new PassThrough()
      held = stream
      signalStarted()
      return stream as unknown as ReturnType<typeof fs.createReadStream>
    }
    return original(...args)
  })
  syncBuiltinESMExports()
  try {
    const staleRead = hashFile(file)
    await started
    writeFileSync(file, 'version two\n')
    const fresh = await hashFile(file)
    held?.end(Buffer.from('version one\n'))
    const stale = await staleRead
    assert.equal(stale.sha256, createHash('sha256').update('version one\n').digest('hex'))
    assert.equal(fresh.sha256, createHash('sha256').update('version two\n').digest('hex'))

    let extraStreams = 0
    mock.method(fs, 'createReadStream', (...args: Parameters<typeof fs.createReadStream>) => {
      extraStreams += 1
      return original(...args)
    })
    syncBuiltinESMExports()
    const cached = await hashFile(file)
    assert.equal(cached.sha256, fresh.sha256)
    assert.equal(extraStreams, 0, 'the late stale stream must not evict the fresh cache entry')
  } finally {
    held?.destroy()
    mock.restoreAll()
    syncBuiltinESMExports()
    rmSync(dir, { recursive: true, force: true })
  }
})
