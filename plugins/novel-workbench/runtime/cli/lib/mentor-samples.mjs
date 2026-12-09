/**
 * Mentor-sample extraction shared by the CLI and the MCP tool.
 *
 * Two modes, one contract:
 *   - `book`   — 一书一师: fuzzy-match a corpus book, decode it with the
 *                encoding recorded in `catalog.json`, and pull deterministic
 *                passages around the requested scene words.
 *   - `axes`   — the five-axis sample library (genre / element / scene /
 *                industry / object), read from the skill's style-samples or the
 *                corpus' style-candidates directory.
 *
 * The module never writes: the caller only ever receives structured text.
 */

import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'

import {
  AXES,
  auditRequest,
  cleanExcerpt,
  listSamples,
  pickExcerpts,
  sampleBook,
  splitSamples,
} from './dispatch-samples.mjs'

export const MAX_BOOK_SAMPLES = 5
export const MAX_BOOK_CHARS = 8000
export const DEFAULT_BOOK_CHARS = 2400

function expandHome(value) {
  if (typeof value !== 'string' || value === '') return value
  if (value === '~') return homedir()
  if (value.startsWith('~/')) return join(homedir(), value.slice(2))
  return value
}

/** Resolve the corpus directory from options or the environment, dynamically. */
export function resolveCorpusDir(options = {}) {
  const explicit = expandHome(
    options.corpus_dir || process.env.NOVEL_CORPUS_DIR || process.env.NOVEL_WORKBENCH_CORPUS_DIR || '',
  )
  return typeof explicit === 'string' && explicit.trim() !== '' ? resolve(explicit) : ''
}

/**
 * Resolve the five-axis sample directory.
 *
 * Preference order: explicit option, environment, the linked Bot's skill
 * reference directory, then the corpus' style-candidates directory. A missing
 * directory is returned as-is so the caller can degrade with a warning.
 */
export function resolveSamplesDir(options = {}) {
  const explicit = expandHome(options.samples_dir || process.env.NOVEL_WORKBENCH_SAMPLES_DIR || '')
  if (explicit !== '') return resolve(explicit)
  const corpus = resolveCorpusDir(options)
  if (corpus === '') return ''
  const candidates = [
    join(corpus, '..', 'skills', 'web-novel-craft', 'references', 'style-samples'),
    join(corpus, 'style-candidates'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return resolve(candidate)
  }
  return resolve(candidates[0])
}

/** Decode a corpus file using the encoding recorded in the catalog. */
export function decodeCorpusBuffer(buffer, encoding) {
  const label = encoding === 'utf-8-bom' ? 'utf-8' : (encoding || 'utf-8')
  let text
  try {
    text = new TextDecoder(label, { fatal: false }).decode(buffer)
  } catch {
    text = new TextDecoder('utf-8', { fatal: false }).decode(buffer)
  }
  // A UTF-8 BOM decodes to U+FEFF; a UTF-16LE BOM is consumed by the decoder.
  return text.replace(/^\uFEFF/, '')
}

/** Read `catalog.json`, tolerating absence. */
export function loadCatalog(corpusDir) {
  if (typeof corpusDir !== 'string' || corpusDir.trim() === '') return null
  const path = join(corpusDir, 'catalog.json')
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return parsed && Array.isArray(parsed.batches) ? parsed : null
  } catch {
    return null
  }
}

/** Flatten the catalog into one book row per file. */
export function catalogBooks(catalog) {
  if (!catalog) return []
  const rows = []
  for (const batch of catalog.batches) {
    for (const book of batch.books || []) {
      if (!book || typeof book.file !== 'string') continue
      rows.push({
        batch: batch.id,
        batchLabel: batch.label,
        file: book.file,
        title: book.title || book.file,
        author: book.author || '',
        encoding: book.encoding || 'utf-8',
        chars: Number(book.chars) || 0,
        repoPath: book.repoPath || '',
      })
    }
  }
  return rows
}

/** Path of a catalog row relative to the corpus directory. */
export function corpusBookPath(corpusDir, book) {
  const base = resolve(corpusDir)
  const repoRelative = String(book.repoPath || '').replace(/^corpus\//, '')
  const target = resolve(base, repoRelative || book.file)
  const lexical = relative(base, target)
  if (isAbsolute(lexical) || lexical.startsWith('..')) {
    throw Object.assign(new Error(`corpus book escapes corpus_dir: ${book.file}`), { code: 'path_outside_corpus' })
  }
  let baseReal
  let targetReal
  try {
    baseReal = realpathSync(base)
  } catch {
    return target
  }
  try {
    targetReal = realpathSync(target)
  } catch {
    return target
  }
  if (targetReal !== baseReal && !targetReal.startsWith(baseReal + sep)) {
    throw Object.assign(new Error(`corpus book escapes corpus_dir: ${book.file}`), { code: 'path_outside_corpus' })
  }
  return target
}

/**
 * Fuzzy-match books by title, author, or file name.
 * @param {Array<object>} books - flattened catalog rows.
 * @param {string} query - book title/author/file fragment.
 * @returns {Array<object>} matches, best first.
 */
export function matchBooks(books, query) {
  const needle = String(query || '').trim().toLowerCase()
  if (needle === '') return []
  const scored = []
  for (const book of books) {
    const title = String(book.title).toLowerCase()
    const author = String(book.author).toLowerCase()
    const file = String(book.file).toLowerCase()
    let score = 0
    if (title === needle) score = 100
    else if (author === needle) score = 95
    else if (file === needle) score = 90
    else if (title.includes(needle)) score = 70
    else if (author.includes(needle)) score = 60
    else if (file.includes(needle)) score = 50
    if (score > 0) scored.push({ book, score })
  }
  return scored.sort((a, b) => b.score - a.score || a.book.title.localeCompare(b.book.title, 'zh-Hans'))
    .map((entry) => entry.book)
}

function paragraphRows(text) {
  const rows = []
  const pattern = /[^\n]+(?:\n[^\n]+)*/g
  let match
  while ((match = pattern.exec(text)) !== null) {
    const raw = match[0]
    const trimmed = raw.trim()
    if (trimmed.length < 40) continue
    rows.push({ offset: match.index + raw.indexOf(trimmed), text: trimmed })
  }
  return rows
}

function splitTerms(query) {
  return String(query || '').split(/\s+/).map((term) => term.trim()).filter(Boolean)
}

/**
 * Pick passages from one decoded book.
 *
 * Deterministic: the same book + query always returns the same passages, in
 * reading order. A passage matches when it contains every query term; when no
 * passage does, passages containing any term are used; when none do, the first
 * long paragraphs are used and a warning explains the fallback.
 */
export function pickBookPassages(text, { query = '', chapterHint = '', count = 2, maxChars = DEFAULT_BOOK_CHARS } = {}) {
  const rows = paragraphRows(text)
  const terms = splitTerms(query)
  const hint = String(chapterHint || '').trim()
  const filtered = hint === '' ? rows : rows.filter((row) => row.text.includes(hint))
  const pool = filtered.length > 0 ? filtered : rows
  const warnings = []
  let matched = pool
  if (terms.length > 0) {
    const all = pool.filter((row) => terms.every((term) => row.text.includes(term)))
    const any = pool.filter((row) => terms.some((term) => row.text.includes(term)))
    if (all.length > 0) matched = all
    else if (any.length > 0) {
      matched = any
      warnings.push(`没有同时包含全部检索词的段落，已退化为任一检索词匹配：${terms.join(' ')}`)
    } else {
      matched = pool
      warnings.push(`没有段落包含检索词，已退化为顺序抽样：${terms.join(' ')}`)
    }
  }
  if (hint !== '' && filtered.length === 0) {
    warnings.push(`章节提示「${hint}」未命中，已退回全书抽样`)
  }
  const picked = []
  let used = 0
  for (const row of matched) {
    if (picked.length >= count) break
    const remaining = maxChars - used
    if (remaining <= 0) break
    const textValue = row.text.length > remaining ? row.text.slice(0, remaining) : row.text
    if (textValue.trim() === '') continue
    picked.push({ offset: row.offset, text: textValue })
    used += textValue.length
  }
  if (picked.length === 0) warnings.push('未找到可用段落')
  return { picked, warnings }
}

function clampInteger(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

/** Book mode (一书一师). */
export function extractBookSamples(options = {}) {
  const corpusDir = resolveCorpusDir(options)
  if (corpusDir === '') {
    return {
      mode: 'book',
      sources: [],
      totalChars: 0,
      warnings: ['未配置语料目录：请设置 corpus_dir 或 NOVEL_CORPUS_DIR'],
    }
  }
  const warnings = []
  const catalog = loadCatalog(corpusDir)
  if (!catalog) {
    return { mode: 'book', sources: [], totalChars: 0, warnings: [`未找到或无法解析 ${join(corpusDir, 'catalog.json')}`] }
  }
  const books = catalogBooks(catalog)
  const matches = matchBooks(books, options.book)
  if (matches.length === 0) {
    return {
      mode: 'book',
      sources: [],
      totalChars: 0,
      warnings: [`catalog.json 中没有匹配「${options.book}」的书目`],
    }
  }
  const count = clampInteger(options.count, 2, 1, MAX_BOOK_SAMPLES)
  const maxChars = clampInteger(options.max_chars, DEFAULT_BOOK_CHARS, 1, MAX_BOOK_CHARS)
  const sources = []
  let used = 0
  for (const book of matches) {
    if (sources.length >= count || used >= maxChars) break
    const absolute = corpusBookPath(corpusDir, book)
    let buffer
    try {
      buffer = readFileSync(absolute)
    } catch {
      warnings.push(`无法读取 ${book.file}`)
      continue
    }
    const text = decodeCorpusBuffer(buffer, book.encoding)
    const remainingCount = count - sources.length
    const remainingChars = maxChars - used
    const picked = pickBookPassages(text, {
      query: options.query,
      chapterHint: options.chapter_hint,
      count: remainingCount,
      maxChars: remainingChars,
    })
    warnings.push(...picked.warnings.map((warning) => `${book.title}：${warning}`))
    for (const passage of picked.picked) {
      sources.push({
        book: book.title,
        author: book.author,
        file: book.file,
        encoding: book.encoding,
        offset: passage.offset,
        text: passage.text,
        chars: passage.text.length,
      })
      used += passage.text.length
    }
  }
  return { mode: 'book', sources, totalChars: used, warnings }
}

function normalizeAxisList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean)
  if (typeof value === 'string') return value.split(',').map((item) => item.trim()).filter(Boolean)
  return []
}

/** Five-axis mode. */
export function extractAxisSamples(options = {}) {
  const samplesDir = resolveSamplesDir(options)
  const warnings = []
  if (!existsSync(samplesDir)) {
    return {
      mode: 'axes',
      sources: [],
      totalChars: 0,
      warnings: [`五轴样本目录不存在：${samplesDir}`],
      samplesDir,
    }
  }
  if (options.list === true) {
    return { mode: 'axes', sources: [], totalChars: 0, warnings, samplesDir, available: listSamples(samplesDir) }
  }
  const request = {
    genres: normalizeAxisList(options.genre),
    elements: normalizeAxisList(options.elements),
    scenes: normalizeAxisList(options.scenes),
    industries: normalizeAxisList(options.industries),
    objects: normalizeAxisList(options.objects),
    perFile: clampInteger(options.per_file, 1, 1, 5),
    maxChars: clampInteger(options.max_chars, 2400, 120, MAX_BOOK_CHARS),
  }
  if (options.audit === true) {
    const audit = auditRequest(samplesDir, request)
    return {
      mode: 'axes',
      sources: [],
      totalChars: 0,
      warnings,
      samplesDir,
      audit,
      gaps: audit.gaps,
    }
  }
  const sources = []
  const push = (axis, name, perFile) => {
    try {
      for (const excerpt of pickExcerpts(samplesDir, axis, name, perFile, request.maxChars)) {
        sources.push({
          axis,
          tag: name,
          book: sampleBook(excerpt.heading),
          heading: excerpt.heading,
          file: excerpt.source,
          text: excerpt.text,
          chars: excerpt.text.length,
        })
      }
    } catch (error) {
      const message = String(error?.message || error)
      if (message.startsWith('invalid sample name') || message.startsWith('sample escapes')) throw error
      warnings.push(message)
    }
  }
  for (const name of request.genres) push('genre', name, 2)
  for (const name of request.elements) push('element', name, request.perFile)
  for (const name of request.scenes) push('scene', name, request.perFile)
  for (const name of request.industries) push('industry', name, request.perFile)
  for (const name of request.objects) push('object', name, request.perFile)
  const totalChars = sources.reduce((sum, source) => sum + source.chars, 0)
  if (sources.length === 0) warnings.push('没有取到任何样本；可用 --list 查看现有轴名')
  return { mode: 'axes', sources, totalChars, warnings, samplesDir }
}

/** Public entry used by both the CLI and the MCP tool. */
export function extractMentorSample(options = {}) {
  const hasBook = typeof options.book === 'string' && options.book.trim() !== ''
  const mode = options.mode === 'book' || options.mode === 'axes'
    ? options.mode
    : (hasBook ? 'book' : 'axes')
  if (mode === 'book') {
    if (!hasBook) {
      return { mode: 'book', sources: [], totalChars: 0, warnings: ['book 模式需要 book 参数'] }
    }
    return extractBookSamples(options)
  }
  const result = extractAxisSamples(options)
  if (options.list === true) {
    const catalog = loadCatalog(resolveCorpusDir(options))
    result.books = catalogBooks(catalog).map((book) => ({
      title: book.title,
      author: book.author,
      encoding: book.encoding,
    }))
  }
  return result
}

export { AXES }
