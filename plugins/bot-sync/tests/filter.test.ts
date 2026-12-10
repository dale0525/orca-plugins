import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  DEDICATED_CHANNEL_PATHS,
  LARGE_TEXT_THRESHOLD,
  categoryOf,
  hashFile,
  isExcludedPath,
  scanSyncableFiles,
} from '../src/core/filter.ts'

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
      ['corpus/chapter.txt', 'corpus/scan.bin', 'notes/n.md', 'skills/review/SKILL.md'],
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
