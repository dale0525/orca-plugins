#!/usr/bin/env node
/**
 * Measure a chapter's prose rhythm and compare it against the style-sample baseline.
 *
 * Why this exists: a revision seat was asked for three named fixes and returned a
 * whole-chapter rewrite that also flattened the paragraph rhythm. It had converted
 * the qualitative rule "一段通常只承载一到三个句子" (scene-prose-craft.md) into an
 * invented hard cap ("no paragraph over 55 characters") that appears nowhere in this
 * repository, and split 22 of the 28 paragraphs that exceeded it. Facts, schema and
 * the full test suite all passed; the flattened rhythm was invisible to every
 * existing probe.
 *
 * This is an INSTRUMENT, not a gate. It prints distributions and the delta against
 * comparable published prose, and never invents a threshold. A probe encoding
 * "p90 must exceed N" would repeat the exact error it exists to catch, and any
 * number printed here would become a quota to optimise. The verdict belongs to the
 * reader; see novel-event-dispatch §11.
 *
 * Never paste this output into a dispatch brief: measured numbers handed to a
 * writing seat get optimised as quotas.
 *
 * Length is counted with punctuation and whitespace removed, on both sides of the
 * comparison, so the two distributions are measured the same way.
 *
 * Usage:
 *   node cli/scripts/prose-rhythm.mjs --file works/demo-novel/01_novel/events/unit_v01_u01/001.md
 *   node cli/scripts/prose-rhythm.mjs --file <file> --against <other-file>
 *   node cli/scripts/prose-rhythm.mjs --file <file> --baseline genre/modern-romance-entertainment
 */

import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { splitFrontmatter } from '../../core/src/story-yaml.mjs'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const DEFAULT_SAMPLE_ROOT = resolve(REPO_ROOT, '.agents', 'skills', 'web-novel-craft', 'references', 'style-samples')

const CLOSERS = new Set(['”', '』', '」', '）', ')'])

/** Characters that carry no prose weight when measuring a line. */
const NOISE = /[\s，。！？…、“”「」『』《》：；—－\-·（）()【】]/g

/** Measured length of a line: punctuation and whitespace do not count. */
export function weigh(text) {
  return text.replace(NOISE, '').length
}

/** The body below a document's frontmatter. */
export function bodyOf(content) {
  const parts = splitFrontmatter(content)
  return parts.hasFrontmatter ? parts.body : content
}

/** Prose paragraphs: non-empty, not headings, not block quotes. */
export function paragraphsOf(content) {
  return bodyOf(content).split('\n').map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.startsWith('>') && weigh(line) >= 2)
}

/**
 * Sentences in one paragraph.
 *
 * Splitting after terminal punctuation strands the closing quote of dialogue
 * ("……三百万？”" leaves "”" behind), so a fragment that opens with a closing
 * mark is folded back into the sentence it belongs to. The stranded-quote bug
 * shipped once in a throwaway measuring script and inflated the count of
 * one-character sentences by 24.
 */
export function sentencesOf(paragraph) {
  const out = []
  for (const raw of paragraph.split(/(?<=[。！？…])/)) {
    let piece = raw.trim()
    if (!piece) continue
    // A closing mark sitting after the terminal punctuation closes the
    // sentence that just ended; splitting put it at the head of the next
    // piece, which both severed a line in two and invented a fragment.
    let lead = ''
    while (piece && CLOSERS.has(piece[0])) {
      lead += piece[0]
      piece = piece.slice(1)
    }
    if (lead) {
      if (out.length > 0) out[out.length - 1] += lead
      else lead = ''
    }
    piece = piece.trim()
    if (weigh(piece) < 2) continue
    out.push(piece)
  }
  return out
}

export const BANDS = [[1, 10], [11, 20], [21, 30], [31, 40], [41, 50], [51, 70], [71, Infinity]]

export function statsOf(lengths) {
  if (!lengths.length) return { n: 0, mean: 0, median: 0, p90: 0, max: 0, bands: [] }
  const sorted = [...lengths].sort((a, b) => a - b)
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
  return {
    n: sorted.length,
    mean: sorted.reduce((a, b) => a + b, 0) / sorted.length,
    median: at(0.5),
    p90: at(0.9),
    max: sorted[sorted.length - 1],
    bands: BANDS.map((band) => ({
      lo: band[0],
      hi: band[1],
      share: lengths.filter((x) => x >= band[0] && x <= band[1]).length / lengths.length,
    })),
  }
}

export function measure(content) {
  const paragraphs = paragraphsOf(content)
  const sentences = paragraphs.flatMap(sentencesOf)
  return {
    paragraphStats: statsOf(paragraphs.map(weigh)),
    sentenceStats: statsOf(sentences.map(weigh)),
    longestSentences: [...sentences].sort((a, b) => weigh(b) - weigh(a)).slice(0, 5),
    paragraphs,
    sentences,
  }
}

/** Resolve baseline sample files by `axis/name`; defaults to every genre sample. */
export function sampleFiles(names, sampleRoot = DEFAULT_SAMPLE_ROOT) {
  if (names.length) return names.map((name) => ({ label: name, path: resolve(sampleRoot, name + '.md') }))
  const dir = resolve(sampleRoot, 'genre')
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md') && !f.endsWith('.notes.md'))
    .map((f) => ({ label: 'genre/' + f.replace(/\.md$/, ''), path: resolve(dir, f) }))
}

/** Quoted excerpt lines only: the sample files wrap published prose in `>`. */
export function excerptsOf(content) {
  return content.split('\n').map((line) => line.trim())
    .filter((line) => line.startsWith('>'))
    .map((line) => line.slice(1).trim())
    .filter((line) => weigh(line) >= 6)
}

const cell = (value, width) => String(value).padStart(width, " ")
const pct = (x) => (Number.isFinite(x) ? Math.round(x * 100) + "%" : "-")

function header(width) {
  return cell("", width) + cell("n", 6) + cell("mean", 8) + cell("med", 6) +
    cell("p90", 6) + cell("max", 6) + cell("≤30", 7) + cell("≥51", 7)
}

function row(label, stats, width) {
  if (!stats.n) return cell(label, width) + cell(0, 6)
  const low = stats.bands.slice(0, 3).reduce((a, b) => a + b.share, 0)
  const high = stats.bands.slice(5).reduce((a, b) => a + b.share, 0)
  return cell(label, width) + cell(stats.n, 6) + cell(stats.mean.toFixed(1), 8) +
    cell(stats.median, 6) + cell(stats.p90, 6) + cell(stats.max, 6) +
    cell(pct(low), 7) + cell(pct(high), 7)
}

function report(label, measured, width) {
  console.log(header(width))
  console.log(row(label, measured.sentenceStats, width) + "   ← 句子")
  console.log(row("", measured.paragraphStats, width) + "   ← 段落")
}

export function main(argv) {
  const opts = { chapter: null, against: null, baseline: [], samplesDir: null }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === "--chapter" || flag === "--file") opts.chapter = argv[++i]
    else if (flag === "--against") opts.against = argv[++i]
    else if (flag === "--baseline") opts.baseline.push(argv[++i])
    else if (flag === "--samples-dir") opts.samplesDir = argv[++i]
  }
  if (!opts.chapter) {
    console.error("usage: node cli/scripts/prose-rhythm.mjs --file <event-or-chapter.md> [--against <file>] [--baseline <axis/name>]")
    return 1
  }

  const target = measure(readFileSync(opts.chapter, "utf8"))
  const width = 26

  console.log("=== 句长 / 段长分布（标点与空白不计）===")
  report(opts.chapter.split("/").pop(), target, width)

  if (opts.against) {
    report("对照 " + opts.against.split("/").pop(), measure(readFileSync(opts.against, "utf8")), width)
  }

  const files = sampleFiles(opts.baseline, opts.samplesDir || DEFAULT_SAMPLE_ROOT)
  const excerptSentences = []
  const excerptParagraphs = []
  for (const file of files) {
    const excerpts = excerptsOf(readFileSync(file.path, "utf8"))
    excerptParagraphs.push(...excerpts.map(weigh))
    excerptSentences.push(...excerpts.flatMap(sentencesOf))
  }
  const base = {
    sentenceStats: statsOf(excerptSentences.map(weigh)),
    paragraphStats: statsOf(excerptParagraphs),
  }
  const label = opts.baseline.length ? opts.baseline.join(" ") : "genre/*（" + files.length + " 文件）"
  report("参照 " + label, base, width)

  const t = target.sentenceStats
  const b = base.sentenceStats
  console.log("")
  console.log("=== 差距（本文 − 参照）===")
  console.log("  句长 mean " + (t.mean - b.mean).toFixed(1) + "   med " + (t.median - b.median) +
    "   p90 " + (t.p90 - b.p90) + "   max " + (t.max - b.max))

  console.log("")
  console.log("=== 本文最长的 5 句 ===")
  for (const sentence of target.longestSentences) {
    console.log("  " + cell(weigh(sentence), 4) + " | " + sentence.slice(0, 84))
  }

  console.log("")
  console.log("=== 参照物最长的 3 句 ===")
  const longestRefs = [...excerptSentences].sort((a, b) => weigh(b) - weigh(a)).slice(0, 3)
  for (const sentence of longestRefs) {
    console.log("  " + cell(weigh(sentence), 4) + " | " + sentence.slice(0, 84))
  }
  console.log("  参照物共 " + excerptSentences.length + " 句，最长 " +
    Math.max(...excerptSentences.map(weigh)) + " 字。")

  console.log("")
  console.log("说明：这是量尺，不是门禁。它不判合格与否——分布该长什么样由参照物决定，不由某个数字决定。")
  console.log("      上限被夹死的信号在上尾，不在最大值：看 p90 的差距与 ≥51 字占比（本文对参照）。")
  console.log("      单看 max 会漏判——本文最长句可能刚好压在参照 p90 上方，而上尾早已被削平。")
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2))
}
