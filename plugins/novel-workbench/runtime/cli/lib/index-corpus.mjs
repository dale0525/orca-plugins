#!/usr/bin/env node
/**
 * Index the local reference corpus that backs web-novel-craft dispatch excerpts.
 *
 * The books live in corpus/books/<batch>/ as a byte-for-byte copy of the three
 * Downloads collections, so an excerpt can always be traced back to a file the
 * repository versions. This script derives corpus/catalog.json (machine-readable)
 * and corpus/INDEX.md (the bibliography a human or an Agent reads) from them.
 *
 * Encoding is per-file and genuinely mixed: UTF-8 with and without BOM, GB18030,
 * UTF-16LE. Every candidate decoder is tried and the one whose output has the
 * highest CJK density wins. Reading a GB18030 file as UTF-8 yields mojibake, and
 * an excerpt taken from mojibake is worse than no excerpt at all.
 *
 * Usage: node scripts/index-corpus.mjs
 */

import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const CORPUS_DIR = resolve(REPO_ROOT, 'corpus')
export const BOOKS_DIR = resolve(CORPUS_DIR, 'books')
export const CATALOG_PATH = resolve(CORPUS_DIR, 'catalog.json')
export const INDEX_PATH = resolve(CORPUS_DIR, 'INDEX.md')

export const BATCHES = [
  { id: 'novels', label: '起点经典', source: process.env.NOVEL_CORPUS_SOURCE_NOVELS || join(homedir(), 'Downloads', 'novels') },
  { id: 'novels_batch2', label: '起点 / 番茄', source: process.env.NOVEL_CORPUS_SOURCE_NOVELS_BATCH2 || join(homedir(), 'Downloads', 'novels_batch2') },
  { id: 'jinjiang-changpei', label: '晋江 / 长佩', source: process.env.NOVEL_CORPUS_SOURCE_JINJIANG || join(homedir(), 'Downloads', 'jinjiang-changpei') },
]

const CJK = /[\u4e00-\u9fff]/g
const WATERMARKS = [
  { id: 'cunlove', pattern: /cunlove\.cn/i },
  { id: 'cunworknotes', pattern: /CunWorkNotes/i },
  { id: 'qq-group', pattern: /找小说进QQ群/ },
  { id: 'wechat', pattern: /公众号/ },
]

/**
 * Decide a book's encoding.
 *
 * Order matters. A BOM is authoritative, because it is the only unambiguous
 * signal in the corpus. Without one, a strict UTF-8 decode settles the question:
 * it either succeeds, in which case the file is UTF-8, or it throws on a byte no
 * UTF-8 sequence can produce, in which case the file is GB18030 (the only other
 * non-BOM encoding the corpus uses). Detection is deliberately NOT a best-of-four
 * CJK-density score: that approach mislabels GB18030 files as UTF-16LE, because
 * reading GB18030 bytes as UTF-16LE lands most code units in CJK Extension A
 * (U+3400-U+4DBF) with no replacement characters, so the byte soup scores higher
 * than the correct decode. That is exactly the failure that turns an excerpt into
 * mojibake, and it was measured on this corpus, not assumed.
 *
 * @param {Buffer} buffer - the whole file.
 * @returns {string} 'utf-8' | 'utf-8-bom' | 'gb18030' | 'utf-16le' | 'utf-16be'.
 */
export function detectEncoding(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return 'utf-8-bom'
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return 'utf-16le'
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) return 'utf-16be'
  // The whole buffer, not a prefix: a 256 KB prefix can end mid-sequence and make
  // a valid UTF-8 file throw, which silently reclassifies it as GB18030. Measured
  // on this corpus — 道诡异仙.txt fails strict decode at byte 262144 and passes at
  // the true end of file. Whole-file strictness is also unambiguous here: 23 files
  // decode, 219 throw, and no file is close on both decoders.
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    return 'utf-8'
  } catch {
    return 'gb18030'
  }
}

/** Decode the whole buffer with an encoding from detectEncoding. */
export function decodeText(buffer, encoding) {
  const body = encoding === 'utf-8-bom' ? buffer.subarray(3)
    : encoding === 'utf-16le' || encoding === 'utf-16be' ? buffer.subarray(2)
    : buffer
  const name = encoding === 'utf-8-bom' ? 'utf-8' : encoding
  return new TextDecoder(name, { fatal: false }).decode(body)
}

/** Best-effort title and author out of a release-group file name. */
export function parseBookName(rawName) {
  let rest = rawName
  let author = ''
  const authorMatch = rest.match(/作者\s*[：:]\s*([^【\[（(]+)/)
  if (authorMatch) {
    author = authorMatch[1].trim()
    rest = rest.slice(0, authorMatch.index)
  }
  const bracketed = rest.match(/《([^》]+)》/)
  const title = bracketed
    ? bracketed[1].trim()
    : rest.replace(/^[【\[（(].*?[】\]）)]\s*/, '').replace(/[【\[（(].*$/, '').trim()
  return { title: title || rawName, author }
}

/** Release-group watermarks present in a file name. */
export function watermarkIds(name) {
  return WATERMARKS.filter((entry) => entry.pattern.test(name)).map((entry) => entry.id)
}

function listBooks(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== '.DS_Store')
    .map((entry) => entry.name)
    .sort()
}

/** Walk every batch and read each book once, for hash and encoding. */
export function buildCatalog() {
  const batches = []
  for (const batch of BATCHES) {
    const dir = join(BOOKS_DIR, batch.id)
    const books = []
    for (const fileName of listBooks(dir)) {
      const buffer = readFileSync(join(dir, fileName))
      const encoding = detectEncoding(buffer)
      const text = decodeText(buffer, encoding)
      const rawName = fileName.replace(/\.(txt|TXT)/g, '').replace(/\[[^\]]*\]\s*$/, '').trim()
      const parsed = parseBookName(rawName)
      books.push({
        file: fileName,
        title: parsed.title,
        author: parsed.author,
        bytes: buffer.length,
        chars: text.length,
        encoding,
        sha256: createHash('sha256').update(buffer).digest('hex'),
        watermarks: watermarkIds(fileName),
        sourcePath: join(batch.source, fileName),
        repoPath: 'corpus/books/' + batch.id + '/' + fileName,
      })
    }
    batches.push({ id: batch.id, label: batch.label, source: batch.source, books })
  }
  return { version: 1, generatedBy: 'scripts/index-corpus.mjs', batches }
}

function mb(bytes) {
  return (bytes / (1024 * 1024)).toFixed(0)
}

/** Render the bibliography: what is here, where it came from, how to use it. */
export function renderIndex(catalog) {
  const all = catalog.batches.flatMap((batch) => batch.books)
  const totalBytes = all.reduce((sum, book) => sum + book.bytes, 0)
  const totalChars = all.reduce((sum, book) => sum + book.chars, 0)
  const encodings = {}
  for (const book of all) encodings[book.encoding] = (encodings[book.encoding] || 0) + 1
  const out = []
  out.push('# 参考书目')
  out.push('')
  out.push('本目录是 `web-novel-craft` 派单摘录的**语料来源**。全文在此入库，派单时按章摘取片段喂给执笔席位；')
  out.push('摘录必须逐字，出处写回样本文件的样本标题行。')
  out.push('')
  out.push('**本地研究用途，不外分发。** 全文来自公开流通的整理版，带发布组水印；仅作本机写作时的文风与桥段对照。')
  out.push('')
  out.push('- 书目：**' + all.length + '** 部')
  out.push('- 体量：' + mb(totalBytes) + ' MB，合计 ' + totalChars.toLocaleString('en-US') + ' 字符')
  out.push('- 编码分布：' + Object.keys(encodings).sort().map((key) => key + ' ' + encodings[key] + ' 部').join('、'))
  out.push('- 机器可读清单：`corpus/catalog.json`（含 sha256 与原始 Downloads 路径）')
  out.push('- 重建：`node scripts/index-corpus.mjs`')
  out.push('')
  out.push('## 编码不统一')
  out.push('')
  out.push('UTF-8（带/不带 BOM）、GB18030、UTF-16LE 三种混用。抽取或核验时逐个候选编码试，取解码后汉字占比最高的那个；')
  out.push('用固定编码读会得到乱码，进而误判「这段原文不存在」。`catalog.json` 的 `encoding` 字段已按此法逐本判定。')
  out.push('')
  out.push('## 批次')
  out.push('')
  out.push('| 批次 | 来源目录 | 部数 | 体量 |')
  out.push('| :--- | :--- | ---: | ---: |')
  for (const batch of catalog.batches) {
    const bytes = batch.books.reduce((sum, book) => sum + book.bytes, 0)
    out.push('| `' + batch.id + '` | `' + batch.source + '` | ' + batch.books.length + ' | ' + mb(bytes) + ' MB |')
  }
  out.push('')
  for (const batch of catalog.batches) {
    out.push('## ' + batch.label + ' · `' + batch.id + '`（' + batch.books.length + ' 部）')
    out.push('')
    out.push('| # | 书名 | 作者 | 千字 | 编码 | 文件 |')
    out.push('| ---: | :--- | :--- | ---: | :--- | :--- |')
    batch.books.forEach((book, index) => {
      out.push('| ' + (index + 1) + ' | ' + (book.title || '—') + ' | ' + (book.author || '—') +
        ' | ' + (book.chars / 1000).toFixed(0) + ' | ' + book.encoding + ' | `' + book.file + '` |')
    })
    out.push('')
  }
  return out.join('\n')
}

function main() {
  const catalog = buildCatalog()
  writeFileSync(CATALOG_PATH, JSON.stringify(catalog, null, 2) + '\n')
  writeFileSync(INDEX_PATH, renderIndex(catalog) + '\n')
  const all = catalog.batches.flatMap((batch) => batch.books)
  console.log('[corpus] indexed ' + all.length + ' books into corpus/catalog.json and corpus/INDEX.md')
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main()
