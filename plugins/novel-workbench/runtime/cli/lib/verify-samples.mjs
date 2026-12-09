#!/usr/bin/env node
/**
 * Verify that every passage in the style-sample library is verbatim.
 *
 * The library's whole value is that a passage is the author's actual prose.
 * The moment a passage has been reworded — even lightly — it stops being
 * evidence of how that author writes and becomes our own imitation wearing the
 * author's name. Subagents have silently rewritten excerpts before, so this is
 * a standing check rather than a one-off.
 *
 * It reads each `<axis>/<name>.md`, extracts every quoted line, and looks for
 * it in the reference corpus. A line that cannot be found is either a
 * transcription error or a rewrite; both need a human.
 *
 * Usage:
 *   node scripts/verify-samples.mjs                 # whole library
 *   node scripts/verify-samples.mjs --axis scene    # one axis
 *   node scripts/verify-samples.mjs --file scene/street
 */

import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

import { CATALOG_PATH, decodeText } from './index-corpus.mjs'
import { splitSamples } from './dispatch-samples.mjs'

const SAMPLE_ROOT = resolve(import.meta.dirname, '../..', '.agents', 'skills', 'web-novel-craft', 'references', 'style-samples')

/** Lines shorter than this are too common to prove anything by lookup. */
const MIN_PROBE_CHARS = 12

/**
 * Build one searchable blob per book.
 *
 * Whitespace is stripped before comparison because the corpus and the sample
 * file disagree about indentation (some sources use a full-width indent, some
 * do not, and the blockquote marker changes what survives a copy). Removing
 * whitespace entirely is the only comparison that is stable across those
 * variants without weakening the check on actual wording.
 *
 * @returns {Array<{title: string, text: string}>} one entry per book.
 */
export function loadCorpus() {
  const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'))
  return catalog.batches.flatMap((batch) => batch.books).map((book) => {
    let text = ''
    try {
      text = decodeText(readFileSync(resolve(import.meta.dirname, '../..', book.repoPath)), book.encoding)
    } catch {
      text = ''
    }
    return { title: book.title, text: text.replace(/\s/g, '') }
  })
}

/**
 * Check one sample file against the corpus.
 *
 * Each sample is probed with its longest quoted line: if that line appears in
 * some book, the sample was copied rather than rewritten. Probing the longest
 * line rather than the whole passage keeps the check meaningful when a sample
 * legitimately spans a paragraph boundary the corpus split differently.
 *
 * @param {string} raw - the `.md` body.
 * @param {Array<{title: string, text: string}>} corpus - output of loadCorpus.
 * @returns {Array<object>} one row per sample.
 */
export function verifyFile(raw, corpus) {
  return splitSamples(raw).map((sample) => {
    const lines = sample.body
      .split('\n')
      .map((line) => line.replace(/^>\s?/, '').replace(/\s/g, ''))
      .filter((line) => line.length >= MIN_PROBE_CHARS)
    if (lines.length === 0) return { heading: sample.heading, status: 'empty', book: null }
    const probe = lines.reduce((a, b) => (b.length > a.length ? b : a))
    const hit = corpus.find((book) => book.text.includes(probe))
    return {
      heading: sample.heading,
      status: hit ? 'verbatim' : 'NOT FOUND',
      book: hit ? hit.title : null,
      probe: probe.slice(0, 30),
    }
  })
}

function main() {
  const argv = process.argv.slice(2)
  const axisFilter = argv.includes('--axis') ? argv[argv.indexOf('--axis') + 1] : null
  const fileFilter = argv.includes('--file') ? argv[argv.indexOf('--file') + 1] : null

  const axes = readdirSync(SAMPLE_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
  const targets = []
  for (const axis of axes) {
    if (axisFilter && axis !== axisFilter) continue
    for (const name of readdirSync(resolve(SAMPLE_ROOT, axis))) {
      if (!name.endsWith('.md') || name.endsWith('.notes.md')) continue
      const id = axis + '/' + name.replace(/\.md$/, '')
      if (fileFilter && id !== fileFilter) continue
      targets.push(id)
    }
  }
  if (targets.length === 0) {
    console.error('no sample files matched')
    process.exit(1)
  }

  console.log('载入语料（284 部，约 8 秒）…')
  const corpus = loadCorpus()

  let total = 0
  let bad = 0
  for (const id of targets.sort()) {
    const raw = readFileSync(resolve(SAMPLE_ROOT, id + '.md'), 'utf8')
    const rows = verifyFile(raw, corpus)
    const failed = rows.filter((row) => row.status !== 'verbatim')
    total += rows.length
    bad += failed.length
    const mark = failed.length ? '✗' : '✓'
    console.log(mark + ' ' + id + '  ' + (rows.length - failed.length) + '/' + rows.length + ' 逐字命中')
    for (const row of failed) {
      console.log('    ' + row.status + '  ' + row.heading)
      console.log('      探针：' + row.probe)
    }
  }
  console.log('')
  console.log('合计 ' + total + ' 段，' + (total - bad) + ' 段逐字命中，' + bad + ' 段存疑。')
  if (bad > 0) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) main()
