#!/usr/bin/env node
/**
 * Scan the reference corpus for the craft material behind the canon presets.
 *
 * The presets shipped to the workbench (character dispositions, world rules,
 * foreshadowing shapes, progression ladders) must be traceable to something an
 * author actually wrote. This script finds the candidates: it decodes each book
 * with its catalogued encoding, matches the category's patterns, and emits the
 * verbatim excerpt with its source. Distillation into a preset is a separate,
 * reviewed step — this script never writes a preset.
 *
 * Sampling is round-robin across books. A plain `--limit` would exhaust the
 * budget on whichever batch sorts first and silently report that the corpus has
 * no material from the other 250 books, which is a sampling artefact, not a fact.
 *
 * Usage:
 *   node scripts/scan-corpus.mjs --category character --limit 400
 *   node scripts/scan-corpus.mjs --category progression --per-book 6
 *   node scripts/scan-corpus.mjs --list-categories
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CATALOG_PATH, decodeText } from './index-corpus.mjs'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const OUT_DIR = resolve(REPO_ROOT, 'corpus', 'candidates')
export const EVIDENCE_DIR = resolve(REPO_ROOT, 'corpus', 'evidence')

/**
 * One entry per preset family. `patterns` are matched against paragraph text;
 * a paragraph is kept when any pattern hits and its length is inside the window.
 * The window keeps out chapter headings (too short) and whole scenes (too long):
 * a preset is distilled from a unit an author would recognise as one move.
 */
export const CATEGORIES = {
  character: {
    label: '角色',
    minChars: 40,
    maxChars: 400,
    patterns: [
      /说话|开口|语气|声音|嗓音|哼了一声|冷笑|淡淡道|笑道|沉声|低声道|开口问道/,
      /性格|脾气|为人|向来|一向|骨子里|本性|生性/,
      /眼神|目光|神情|表情|脸色|嘴角/,
    ],
  },
  world: {
    label: '世界观',
    minChars: 40,
    maxChars: 420,
    patterns: [
      /规则|法则|定律|铁律|规律|必须|不得|禁止|只能|无法|不能违背/,
      /代价|交换|等价|损耗|折损|反噬|契约|条件/,
      /世界|大陆|天地|此界|自古以来|传说|据说/,
    ],
  },
  foreshadowing: {
    label: '伏笔',
    minChars: 40,
    maxChars: 400,
    patterns: [
      /不对劲|奇怪|异样|古怪|蹊跷|隐约|似乎|好像|莫名/,
      /记住|别忘|迟早|总有一天|以后|将来|等着|会有那么一天/,
      /原来|竟然|没想到|居然|早已|一直/,
    ],
  },
  progression: {
    label: '境界',
    minChars: 30,
    maxChars: 380,
    patterns: [
      /境界|层次|等级|阶段|修为|实力|阶层|品阶|级别/,
      /突破|进阶|晋升|跨入|踏入|迈入|瓶颈|关隘/,
      /练气|炼气|筑基|结丹|金丹|元婴|化神|炼虚|合体|大乘|渡劫|真仙|宗师|大宗师/,
      /觉醒|蜕变|质变|飞跃|登临|蜕凡/,
    ],
  },
}

/** Split decoded book text into paragraphs, dropping the release-group headers. */
export function paragraphsOf(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

/** Release-group furniture, chapter headings and stray punctuation, not prose. */
export function looksLikeNoise(line) {
  if (/cunlove|CunWorkNotes|公众号|找小说进QQ群|免费分享|耗时整理/i.test(line)) return true
  if (/^[=\-—*#]{4,}/.test(line)) return true
  if (/^第[一二三四五六七八九十百千0-9]+[章节卷]/.test(line)) return true
  if (/^\s*[（(][^）)]{0,20}[）)]\s*$/.test(line)) return true
  return false
}

/**
 * Collect candidates for one category from one decoded book.
 *
 * Passages are drawn from windows spread across the whole book rather than from
 * the top. Every release-group file opens with the same furniture — a disclaimer
 * banner, then the publisher's blurb — and taking the first N matches returned
 * almost nothing but blurbs: the 境界 pack's first entries were plot summaries
 * (「一个普通的山村穷小子…」) instead of the rank statements the category is for.
 * Spreading the windows reaches the prose, and the blurb window is skipped.
 *
 * @param {object} book - a catalog book record.
 * @param {string} text - decoded book text.
 * @param {string} category - a key of CATEGORIES.
 * @param {number} perBook - how many excerpts to take.
 * @returns {string[]} the excerpts, in reading order.
 */
export function scanBook(book, text, category, perBook) {
  const spec = CATEGORIES[category]
  const paragraphs = paragraphsOf(text)
  // The first 2% of a release-group file is banner and blurb, never the book.
  const start = Math.floor(paragraphs.length * 0.02)
  const span = paragraphs.length - start
  const out = []
  const seen = new Set()
  const windows = Math.max(1, perBook)
  for (let w = 0; w < windows && out.length < perBook; w += 1) {
    // Walk a window at an even stride through the body, so each excerpt comes
    // from a different part of the book.
    const windowStart = start + Math.floor((span * w) / windows)
    const windowEnd = start + Math.floor((span * (w + 1)) / windows)
    for (let i = windowStart; i < windowEnd && out.length < perBook; i += 1) {
      const line = paragraphs[i]
      if (!line) continue
      if (looksLikeNoise(line)) continue
      if (line.length < spec.minChars || line.length > spec.maxChars) continue
      if (!spec.patterns.some((pattern) => pattern.test(line))) continue
      const key = line.slice(0, 40)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(line)
    }
  }
  return out
}

/**
 * Scan every book and interleave the results, so the limit is spent evenly.
 * @returns {Array<object>} candidates in round-robin order.
 */
export function collect(category, perBook) {
  const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'))
  const books = catalog.batches.flatMap((batch) => batch.books)
  const perBookHits = books.map((book) => {
    const text = decodeText(readFileSync(resolve(REPO_ROOT, book.repoPath)), book.encoding)
    return scanBook(book, text, category, perBook).map((excerpt) => ({
      book: book.title, author: book.author, file: book.file, encoding: book.encoding, excerpt,
    }))
  })
  const out = []
  const deepest = Math.max(0, ...perBookHits.map((hits) => hits.length))
  for (let round = 0; round < deepest; round += 1) {
    for (const hits of perBookHits) if (hits[round]) out.push(hits[round])
  }
  return out
}

/** Render the evidence pack a preset author reads before writing. */
export function renderEvidence(category, candidates) {
  const spec = CATEGORIES[category]
  const books = [...new Set(candidates.map((c) => c.book))]
  const out = []
  out.push('# ' + spec.label + ' · 语料证据包')
  out.push('')
  out.push('供撰写 `' + category + '` 预置时核对。每段都是**逐字摘录**，不得改写；出处见每段标题。')
  out.push('')
  out.push('- 段落数：' + candidates.length)
  out.push('- 覆盖书目：' + books.length + ' 部')
  out.push('- 生成：`node scripts/scan-corpus.mjs --category ' + category + '`')
  out.push('')
  out.push('## 用法')
  out.push('')
  out.push('预置是**给作者点选的选项**，不是语料摘抄。读这些段落，提炼出可复用的**动作/机制**，')
  out.push('再写成一条独立成立的选项。每条预置都要能在下面找到支撑它的段落。')
  out.push('')
  out.push('## 摘录')
  out.push('')
  candidates.forEach((candidate, index) => {
    out.push('### ' + (index + 1) + ' · 《' + candidate.book + '》（作者：' + candidate.author + '）')
    out.push('')
    out.push(candidate.excerpt)
    out.push('')
  })
  return out.join('\n')
}

function parseArgs(argv) {
  const args = { category: null, limit: 300, perBook: 8, list: false }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === '--list-categories') args.list = true
    else if (flag === '--category') args.category = argv[++i]
    else if (flag === '--limit') args.limit = Number(argv[++i])
    else if (flag === '--per-book') args.perBook = Number(argv[++i])
  }
  return args
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.list) {
    for (const [id, spec] of Object.entries(CATEGORIES)) console.log(id + '\t' + spec.label)
    return
  }
  if (!args.category || !CATEGORIES[args.category]) {
    console.error('usage: node scripts/scan-corpus.mjs --category <' + Object.keys(CATEGORIES).join('|') + '>')
    process.exit(2)
  }
  const candidates = collect(args.category, args.perBook).slice(0, args.limit)
  mkdirSync(OUT_DIR, { recursive: true })
  mkdirSync(EVIDENCE_DIR, { recursive: true })
  writeFileSync(
    resolve(OUT_DIR, args.category + '.json'),
    JSON.stringify({ category: args.category, count: candidates.length, candidates }, null, 2) + '\n',
  )
  writeFileSync(resolve(EVIDENCE_DIR, args.category + '.md'), renderEvidence(args.category, candidates) + '\n')
  const books = new Set(candidates.map((c) => c.book)).size
  console.log('[scan] ' + args.category + ': ' + candidates.length + ' excerpts from ' + books + ' books')
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main()
