/**
 * Mentor-sample extraction: one-book-one-teacher and five-axis modes.
 *
 * The corpus mixes encodings, so the decoding contract is pinned with real byte
 * sequences rather than a round-trip through the same decoder.
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  corpusBookPath,
  decodeCorpusBuffer,
  extractBookSamples,
  extractMentorSample,
  loadCatalog,
  resolveCorpusDir,
} from '../../../plugins/novel-workbench/runtime/cli/lib/mentor-samples.mjs'

const STYLE_SAMPLES = resolve(import.meta.dirname, 'fixtures/synthetic-samples')

function withCorpus(run) {
  const root = mkdtempSync(join(tmpdir(), 'novel-corpus-'))
  try {
    const gbk = Buffer.from(Array.from({ length: 60 }, () => [0xb2, 0xe2]).flat())
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('二'.repeat(60), 'utf16le')])
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('三'.repeat(60), 'utf8')])
    const utf8 = Buffer.from('四'.repeat(60), 'utf8')
    writeFileSync(join(root, 'gbk.txt'), gbk)
    writeFileSync(join(root, 'utf16.txt'), utf16)
    writeFileSync(join(root, 'bom.txt'), bom)
    writeFileSync(join(root, 'utf8.txt'), utf8)
    writeFileSync(join(root, 'catalog.json'), JSON.stringify({
      batches: [{
        id: 'b1',
        label: '编码夹具',
        books: [
          { file: 'gbk.txt', title: 'GBK 书', author: '甲', encoding: 'gb18030', chars: 60 },
          { file: 'utf16.txt', title: 'UTF16 书', author: '乙', encoding: 'utf-16le', chars: 60 },
          { file: 'bom.txt', title: 'BOM 书', author: '丙', encoding: 'utf-8-bom', chars: 60 },
          { file: 'utf8.txt', title: 'UTF8 书', author: '丁', encoding: 'utf-8', chars: 60 },
        ],
      }],
    }))
    return run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('decodeCorpusBuffer decodes gb18030, utf-16le, utf-8-bom and utf-8 without mojibake', () => {
  assert.equal(decodeCorpusBuffer(Buffer.from([0xb2, 0xe2, 0xca, 0xd4]), 'gb18030'), '测试')
  assert.equal(
    decodeCorpusBuffer(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('测试', 'utf16le')]), 'utf-16le'),
    '测试',
  )
  assert.equal(
    decodeCorpusBuffer(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('测试', 'utf8')]), 'utf-8-bom'),
    '测试',
  )
  assert.equal(decodeCorpusBuffer(Buffer.from('测试', 'utf8'), 'utf-8'), '测试')
})

test('book mode reads every catalog encoding and returns structured sources', () => {
  withCorpus((corpus) => {
    const cases = [
      ['GBK 书', 'gb18030', '测'],
      ['UTF16 书', 'utf-16le', '二'],
      ['BOM 书', 'utf-8-bom', '三'],
      ['UTF8 书', 'utf-8', '四'],
    ]
    for (const [book, encoding, expected] of cases) {
      const result = extractBookSamples({ corpus_dir: corpus, book, count: 1 })
      assert.equal(result.mode, 'book')
      assert.equal(result.sources.length, 1, `${book} must yield one passage`)
      assert.equal(result.sources[0].encoding, encoding)
      assert.equal(result.sources[0].text, expected.repeat(60))
      assert.equal(result.totalChars, 60)
    }
  })
})

test('auto mode picks book mode when a book is supplied and axes otherwise', () => {
  withCorpus((corpus) => {
    const byBook = extractMentorSample({ corpus_dir: corpus, book: 'GBK 书', count: 1 })
    assert.equal(byBook.mode, 'book')
    const axes = extractMentorSample({
      corpus_dir: corpus,
      samples_dir: STYLE_SAMPLES,
      genre: 'xianxia',
    })
    assert.equal(axes.mode, 'axes')
    assert.ok(axes.sources.length > 0, 'the synthetic style samples must yield xianxia passages')
    assert.equal(axes.sources[0].axis, 'genre')
    assert.equal(axes.sources[0].tag, 'xianxia')
  })
})

test('axes list mode reports available axes without reading sample text', () => {
  const listed = extractMentorSample({ samples_dir: STYLE_SAMPLES, list: true })
  assert.equal(listed.mode, 'axes')
  assert.ok(listed.available && typeof listed.available === 'object')
})

test('corpusBookPath refuses traversal and symlinks that leave corpus_dir', () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-corpus-boundary-'))
  try {
    const corpus = join(root, 'corpus')
    mkdirSync(corpus, { recursive: true })
    const outside = join(root, 'outside.txt')
    writeFileSync(outside, '外部文本')
    assert.throws(
      () => corpusBookPath(corpus, { file: '../outside.txt' }),
      (error) => error.code === 'path_outside_corpus',
    )
    symlinkSync(outside, join(corpus, 'escaped.txt'))
    assert.throws(
      () => corpusBookPath(corpus, { file: 'escaped.txt' }),
      (error) => error.code === 'path_outside_corpus',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('empty corpusDir reports not configured instead of reading cwd/catalog.json', () => {
  const saved = {
    novel: process.env.NOVEL_CORPUS_DIR,
    workbench: process.env.NOVEL_WORKBENCH_CORPUS_DIR,
  }
  delete process.env.NOVEL_CORPUS_DIR
  delete process.env.NOVEL_WORKBENCH_CORPUS_DIR
  try {
    assert.equal(loadCatalog(''), null)
    const result = extractBookSamples({ corpus_dir: '' })
    assert.equal(result.sources.length, 0)
    assert.ok(result.warnings.some((warning) => warning.includes('未配置')))
  } finally {
    if (saved.novel === undefined) delete process.env.NOVEL_CORPUS_DIR
    else process.env.NOVEL_CORPUS_DIR = saved.novel
    if (saved.workbench === undefined) delete process.env.NOVEL_WORKBENCH_CORPUS_DIR
    else process.env.NOVEL_WORKBENCH_CORPUS_DIR = saved.workbench
  }
})

test('NOVEL_CORPUS_DIR is read on every call and expands ~', () => {
  const saved = process.env.NOVEL_CORPUS_DIR
  const first = mkdtempSync(join(tmpdir(), 'novel-corpus-first-'))
  const second = mkdtempSync(join(tmpdir(), 'novel-corpus-second-'))
  try {
    process.env.NOVEL_CORPUS_DIR = first
    assert.equal(resolveCorpusDir({}), resolve(first))
    process.env.NOVEL_CORPUS_DIR = second
    assert.equal(resolveCorpusDir({}), resolve(second))
    process.env.NOVEL_CORPUS_DIR = '~/demo-corpus'
    assert.equal(resolveCorpusDir({}), resolve(join(homedir(), 'demo-corpus')))
  } finally {
    if (saved === undefined) delete process.env.NOVEL_CORPUS_DIR
    else process.env.NOVEL_CORPUS_DIR = saved
    rmSync(first, { recursive: true, force: true })
    rmSync(second, { recursive: true, force: true })
  }
})
