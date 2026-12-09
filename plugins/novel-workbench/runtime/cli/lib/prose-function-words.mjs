#!/usr/bin/env node
/**
 * Measure the four Chinese function-word densities that decide whether a
 * chapter reads like a person speaking or like a written summary.
 *
 * Why this exists: a chapter was flagged for AI flavour with concrete
 * instances of compressed, summary-like phrasing. The first diagnosis compared the chapter
 * against four style samples that all happened to sit high in their own
 * distributions, and concluded "all four dimensions below every published
 * sample". Re-run against the full corpus of 57 samples, only the aspect
 * markers were genuinely low; two dimensions sat on the median. A handful of
 * samples can invert the verdict, so the baseline here is always the whole
 * corpus.
 *
 * This IS a gate, unlike prose-rhythm.mjs. Sentence and paragraph rhythm
 * legitimately vary with content: clipped dialogue and long description are
 * both published prose. Function-word density does not vary that way.
 * Dropping 量词, 后缀, 语气词 and 动态助词 is not a style choice, it is
 * compression, and it reads as machine-written no matter how good the plot
 * is.
 *
 * The floor is p10, not p25. Requiring all four at p25 was tried first and
 * rejected by the data: the dimensions trade off against each other in
 * published prose (genre/comedy runs 14.6 particles but 0.5 possessives;
 * scene/courtroom runs 0.7 particles), so a joint p25 floor fails 35 of the
 * 57 published samples. A gate that rejects 61% of published prose is
 * measuring its own strictness, not the defect. p10 -- "may not sit in the
 * bottom tenth of published prose on any of these four measures" -- clears
 * 40 of 57 samples while still catching every instance of the defect this
 * probe was built for.
 *
 * Never paste these numbers into a dispatch brief. A seat handed a number
 * optimises the number; hand it the samples instead. See
 * novel-event-dispatch section 11.
 *
 * Usage:
 *   node cli/scripts/prose-function-words.mjs --chapter <file>
 *   node cli/scripts/prose-function-words.mjs --chapter <file> --floor p10
 *   node cli/scripts/prose-function-words.mjs --corpus
 */

import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { bodyOf } from './prose-rhythm.mjs'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const DEFAULT_SAMPLE_ROOT = resolve(REPO_ROOT, '.agents', 'skills', 'web-novel-craft', 'references', 'style-samples')

const AXES = ['genre', 'element', 'scene', 'object', 'industry']

/** The four dimensions. Each regex is a plain character class, applied the same
 *  way to the chapter and to every corpus sample, so the comparison is exact
 *  even though a character like 过 also appears inside 经过. */
export const DIMENSIONS = [
  { key: 'suffix', label: '名词后缀', hint: '子/儿/头/面', re: /[子儿头面]/g },
  { key: 'particle', label: '语气词', hint: '呢/吧/啊/嘛/呀/哦', re: /[呢吧啊嘛呀哦]/g },
  { key: 'aspect', label: '动态助词', hint: '着/了/过', re: /[着了过]/g },
  { key: 'possessive', label: '物主代词', hint: '他/她/我的', re: /[他她我]的/g },
]

export const FLOORS = { p10: 0.1, p25: 0.25, p50: 0.5 }

const HAN = /[\u4e00-\u9fff]/g

/** Number of Han characters in a passage. */
export function hanCount(text) {
  return (text.match(HAN) || []).length
}

/** Density per 1000 Han characters, per dimension. */
export function ratesOf(text) {
  const han = hanCount(text)
  const out = {}
  for (const d of DIMENSIONS) {
    out[d.key] = han ? ((text.match(d.re) || []).length / han) * 1000 : 0
  }
  return out
}

/** Linear-interpolated percentile over an ascending array. */
export function percentile(sorted, p) {
  if (!sorted.length) return 0
  const i = (sorted.length - 1) * p
  const lo = Math.floor(i)
  const hi = Math.ceil(i)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo)
}

/** Every published sample file, across all five axes. */
export function sampleFiles(sampleRoot = DEFAULT_SAMPLE_ROOT) {
  const files = []
  for (const axis of AXES) {
    for (const f of readdirSync(resolve(sampleRoot, axis))) {
      if (f.endsWith('.md') && !f.endsWith('.notes.md')) {
        files.push({ label: axis + '/' + f.replace(/\.md$/, ''), path: resolve(sampleRoot, axis, f) })
      }
    }
  }
  return files
}

/** Densities for every corpus sample. */
export function corpusRates(sampleRoot = DEFAULT_SAMPLE_ROOT) {
  return sampleFiles(sampleRoot).map((s) => ratesOf(bodyOf(readFileSync(s.path, 'utf8'))))
}

/** Floor value per dimension at percentile p. */
export function floorsOf(corpus, p) {
  const out = {}
  for (const d of DIMENSIONS) {
    out[d.key] = percentile(corpus.map((c) => c[d.key]).sort((a, b) => a - b), p)
  }
  return out
}

/** Share of the corpus that clears every dimension at the given floor. */
export function corpusPassRate(corpus, floors) {
  const ok = corpus.filter((c) => DIMENSIONS.every((d) => c[d.key] >= floors[d.key])).length
  return { ok, total: corpus.length }
}

function cell(value, width) {
  return String(value).padStart(width, ' ')
}

function padRight(value, width) {
  return String(value).padEnd(width, ' ')
}

export function main(argv) {
  const opts = { chapter: null, floor: 'p10', corpus: false, samplesDir: null }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === '--chapter' || flag === '--file') opts.chapter = argv[++i]
    else if (flag === '--floor') opts.floor = argv[++i]
    else if (flag === '--corpus') opts.corpus = true
    else if (flag === '--samples-dir') opts.samplesDir = argv[++i]
  }
  if (!opts.chapter && !opts.corpus) {
    console.error('usage: node cli/scripts/prose-function-words.mjs --file <event-or-chapter.md> [--floor p10|p25|p50]')
    return 1
  }

  const corpus = corpusRates(opts.samplesDir || DEFAULT_SAMPLE_ROOT)
  const p = FLOORS[opts.floor]
  if (p === undefined) {
    console.error('unknown floor: ' + opts.floor + ' (expected p10, p25 or p50)')
    return 1
  }
  const floors = floorsOf(corpus, p)
  const pass = corpusPassRate(corpus, floors)

  console.log('=== 出版语料基线（' + corpus.length + ' 份样本，floor=' + opts.floor + '）===')
  console.log('  ' + padRight('维度', 12) + cell('p10', 7) + cell('p25', 7) + cell('中位', 7) + cell('p75', 7))
  for (const d of DIMENSIONS) {
    const v = corpus.map((c) => c[d.key]).sort((a, b) => a - b)
    console.log('  ' + padRight(d.label, 12) + cell(percentile(v, 0.1).toFixed(1), 7) +
      cell(percentile(v, 0.25).toFixed(1), 7) + cell(percentile(v, 0.5).toFixed(1), 7) +
      cell(percentile(v, 0.75).toFixed(1), 7))
  }
  console.log('  样本自身通过率: ' + pass.ok + '/' + pass.total + ' (' + Math.round((pass.ok / pass.total) * 100) + '%)')

  if (opts.corpus) return 0

  const text = bodyOf(readFileSync(opts.chapter, 'utf8'))
  const rates = ratesOf(text)
  console.log('')
  console.log('=== ' + opts.chapter.split('/').pop() + '（' + hanCount(text) + ' 汉字）===')
  console.log('  ' + padRight('维度', 12) + cell('实测', 8) + cell('下限', 8) + cell('百分位', 8) + '  判定')
  let failed = 0
  for (const d of DIMENSIONS) {
    const v = corpus.map((c) => c[d.key]).sort((a, b) => a - b)
    const below = v.filter((x) => x < rates[d.key]).length
    const pct = Math.round((below / v.length) * 100)
    const ok = rates[d.key] >= floors[d.key]
    if (!ok) failed += 1
    console.log('  ' + padRight(d.label, 12) + cell(rates[d.key].toFixed(1), 8) +
      cell(floors[d.key].toFixed(1), 8) + cell(pct + '%', 8) + '  ' + (ok ? 'PASS' : 'FAIL'))
  }
  console.log('')
  if (failed) {
    console.log('  判定: FAIL（' + failed + ' 项低于出版语料 ' + opts.floor + ' 线）')
    console.log('  处理: 按 novel-event-dispatch section 8 的三级顺序腾空间，再回席位补口语成分。')
    return 1
  }
  console.log('  判定: PASS（四项均不低于出版语料 ' + opts.floor + ' 线）')
  return 0
}

const invoked = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (invoked) process.exit(main(process.argv.slice(2)))
