#!/usr/bin/env node
/**
 * Assemble the style-sample excerpts a chapter dispatch brief pastes in.
 *
 * The dispatch used to hand the writer subagent a list of sample file paths and
 * tell it to go read them. It did not reliably do that, and when it did it chose
 * its own passages. Root now selects the passages and pastes them into the brief,
 * which is what this script is for: it turns "genre xianxia, elements
 * character-introduction + interiority" into a ready block of verbatim excerpts,
 * each labelled with the book it came from.
 *
 * Only the `.md` files are read. `.notes.md` holds our own craft analysis ("why
 * this is an example"), and handing that to a writer turns analysis into a
 * writing instruction — a failure that already shipped once.
 *
 * Usage:
 *   node cli/lib/dispatch-samples.mjs --genre xianxia --elements character-introduction,interiority
 *   node cli/lib/dispatch-samples.mjs --list
 *   node cli/lib/dispatch-samples.mjs --genre urban --elements payoff --per-file 2 --max-chars 900
 *   node cli/lib/dispatch-samples.mjs --audit --genre romance --elements openings,action-body
 *
 * --audit is the pre-flight check: it reports what each requested axis would
 * actually yield, and exits non-zero when one of them yields nothing. Run it
 * before writing a brief, not after a chapter came back off-target.
 */

import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/**
 * Where the sample library lives. The skill is versioned with the repository, so
 * the library resolves from this checkout rather than from a machine-local
 * install; a search list is kept so a second root can be added without touching
 * the readers below.
 */
export const SAMPLE_ROOTS = [
  resolve(REPO_ROOT, '.agents', 'skills', 'web-novel-craft', 'references', 'style-samples'),
]

/** Paragraphs shorter than this are section furniture, not prose to imitate. */
const MIN_EXCERPT_CHARS = 120

/**
 * The axes a dispatch can draw from.
 *
 * `genre` and `element` are curated by hand: one answers what a kind of story
 * sounds like, the other how a particular move is written. The remaining three
 * answer where a scene happens, which trade it involves, and which physical
 * objects it keeps returning to — questions that come up per chapter and that
 * the two hand-curated axes cannot answer. Those three are filled on demand
 * from the reference corpus by `cli/lib/find-excerpts.mjs`.
 */
export const AXES = ['genre', 'element', 'scene', 'industry', 'object']

/** An axis or sample name must be one safe path segment. */
function isSafeAxisName(value) {
  return typeof value === 'string'
    && value !== ''
    && value !== '.'
    && value !== '..'
    && !/[/\\\0]/.test(value)
}

function realPathOrNull(path) {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/** Read one axis sample after proving it stays inside the axis directory. */
function readAxisSample(root, axis, name) {
  if (!isSafeAxisName(axis) || !isSafeAxisName(name)) {
    throw new Error('invalid sample name: ' + axis + '/' + name)
  }
  const axisDir = resolve(root, axis)
  const axisReal = realPathOrNull(axisDir)
  if (axisReal === null) throw new Error('no such sample: ' + axis + '/' + name + '.md')
  const filePath = resolve(axisDir, name + '.md')
  const lexical = relative(axisDir, filePath)
  if (lexical.startsWith('..') || isAbsolute(lexical)) {
    throw new Error('sample escapes its axis: ' + axis + '/' + name)
  }
  const actual = realPathOrNull(filePath)
  if (actual === null) throw new Error('no such sample: ' + axis + '/' + name + '.md')
  if (actual !== axisReal && !actual.startsWith(axisReal + sep)) {
    throw new Error('sample escapes its axis: ' + axis + '/' + name)
  }
  return readFileSync(actual, 'utf8')
}

/** Resolve the sample library root, or null when it is not installed here. */
export function sampleRoot() {
  for (const root of SAMPLE_ROOTS) {
    try {
      readdirSync(resolve(root, 'element'))
      return root
    } catch {
      continue
    }
  }
  return null
}

/** Every available sample name on an axis, without the `.md` extension. */
export function listSamples(root) {
  const axes = {}
  for (const axis of AXES) {
    let names = []
    try {
      names = readdirSync(resolve(root, axis))
    } catch {
      // An axis directory that does not exist yet simply has no samples; it is
      // not an error, because the on-demand axes start empty.
      names = []
    }
    axes[axis] = names
      .filter((name) => name.endsWith('.md') && !name.endsWith('.notes.md'))
      .map((name) => name.replace(/\.md$/, ''))
      .sort()
  }
  return axes
}

/**
 * Split one sample file into its labelled samples.
 *
 * The file shape is fixed by the library's README: `## 样本 N ·《书名》（作者：X）`
 * followed by the quoted passage. Splitting on that heading is what lets a
 * dispatch carry two passages from a file instead of the whole file.
 *
 * @param {string} text - the `.md` file body.
 * @returns {Array<{heading: string, body: string}>} samples in file order.
 */
export function splitSamples(text) {
  const out = []
  const lines = text.split('\n')
  let heading = null
  let buffer = []
  for (const line of lines) {
    const match = line.match(/^##\s+样本\s*(.+)$/)
    if (match) {
      if (heading) out.push({ heading, body: buffer.join('\n').trim() })
      heading = match[1].trim()
      buffer = []
      continue
    }
    if (heading) buffer.push(line)
  }
  if (heading) out.push({ heading, body: buffer.join('\n').trim() })
  return out
}

/** Strip the markdown blockquote marker so the excerpt reads as prose. */
export function cleanExcerpt(body) {
  return body
    .split('\n')
    .map((line) => line.replace(/^>\s?/, ''))
    .join('\n')
    .trim()
}

/**
 * Take up to `perFile` excerpts from one sample file.
 *
 * Passages are taken from the top of the file rather than at random so the same
 * brief always produces the same excerpts — a dispatch that changes between runs
 * cannot be reviewed against the chapter it produced.
 *
 * @param {string} root - sample library root.
 * @param {'genre'|'element'} axis - which axis to read.
 * @param {string} name - sample name without extension.
 * @param {number} perFile - how many excerpts to take.
 * @param {number} maxChars - skip a passage longer than this (a whole scene).
 * @returns {Array<{source: string, heading: string, text: string}>}
 */
export function pickExcerpts(root, axis, name, perFile, maxChars) {
  const raw = readAxisSample(root, axis, name)
  const picked = []
  for (const sample of splitSamples(raw)) {
    if (picked.length >= perFile) break
    const text = cleanExcerpt(sample.body)
    if (text.length < MIN_EXCERPT_CHARS) continue
    if (text.length > maxChars) continue
    picked.push({ source: axis + '/' + name + '.md', heading: sample.heading, text })
  }
  return picked
}

/**
 * The book title out of a sample heading such as 1 ·《书名》（作者：X）.
 *
 * Not every heading carries a title bracket (4 of 446 do not), so the fallback
 * strips the sample number and the trailing author or sub-topic clause rather
 * than echoing a heading that would read as a book called "2 ·【补番】…".
 */
export function sampleBook(heading) {
  const text = String(heading)
  const bracketed = text.match(/《([^》]+)》/)
  if (bracketed) return bracketed[1]
  return text
    .replace(/^\s*\d+\s*·\s*/, '')
    .replace(/（作者：[^）]*）/g, '')
    .replace(/\s*作者：\S+\s*$/g, '')
    .replace(/\s*·\s*[^·]*$/, '')
    .trim()
}

/**
 * Report what one dispatch request would actually get, axis by axis.
 *
 * The brief promises a few-shot excerpt per requested axis, and breaks that
 * promise silently: an axis whose passages all fall outside the length window
 * yields nothing while the command still exits 0. This walks every sample on
 * every requested axis and states the outcome, so a gap shows up before the
 * brief is written instead of in the finished chapter.
 *
 * It reports mechanical availability only. Whether a passage actually matches
 * the action being written is a judgement this script cannot make.
 *
 * @param {string} root - sample library root.
 * @param {object} request - same shape as the CLI arguments.
 * @returns {{rows: Array<object>, gaps: string[]}}
 */
export function auditRequest(root, request) {
  const perFile = request.perFile ?? 1
  const maxChars = request.maxChars ?? 1200
  const wants = []
  for (const name of request.genres ?? []) wants.push({ axis: 'genre', name, perFile: 2 })
  for (const name of request.elements ?? []) wants.push({ axis: 'element', name, perFile })
  for (const name of request.scenes ?? []) wants.push({ axis: 'scene', name, perFile })
  for (const name of request.industries ?? []) wants.push({ axis: 'industry', name, perFile })
  for (const name of request.objects ?? []) wants.push({ axis: 'object', name, perFile })
  if (request.dialogue) wants.push({ axis: 'genre', name: 'dialogue', perFile: 1 })

  const rows = []
  for (const want of wants) {
    let raw = null
    try {
      raw = readAxisSample(root, want.axis, want.name)
    } catch {
      raw = null
    }
    if (raw === null) {
      rows.push({ axis: want.axis, name: want.name, perFile: want.perFile, status: 'missing', total: 0, usable: 0, picked: 0, skippedShort: 0, skippedLong: 0, chars: 0, books: [] })
      continue
    }
    const samples = splitSamples(raw)
    let skippedShort = 0
    let skippedLong = 0
    const usable = []
    for (const sample of samples) {
      const text = cleanExcerpt(sample.body)
      if (text.length < MIN_EXCERPT_CHARS) {
        skippedShort += 1
        continue
      }
      if (text.length > maxChars) {
        skippedLong += 1
        continue
      }
      usable.push({ heading: sample.heading, text })
    }
    const picked = usable.slice(0, want.perFile)
    let status = 'ok'
    if (samples.length === 0) status = 'empty'
    else if (usable.length === 0) status = 'blocked'
    else if (picked.length < want.perFile) status = 'short'
    rows.push({
      axis: want.axis,
      name: want.name,
      perFile: want.perFile,
      status,
      total: samples.length,
      usable: usable.length,
      picked: picked.length,
      skippedShort,
      skippedLong,
      chars: picked.reduce((sum, s) => sum + s.text.length, 0),
      books: Array.from(new Set(picked.map((s) => sampleBook(s.heading)))),
    })
  }
  const gaps = rows
    .filter((row) => row.status === 'missing' || row.status === 'empty' || row.status === 'blocked')
    .map((row) => row.axis + '/' + row.name)
  return { rows, gaps }
}

/** Render an audit as a plain-text report Root reads before writing a brief. */
export function renderAudit(audit, request) {
  const lines = []
  const requested = [
    ['genre', (request.genres || []).join(',')],
    ['elements', (request.elements || []).join(',')],
    ['scenes', (request.scenes || []).join(',')],
    ['industries', (request.industries || []).join(',')],
    ['objects', (request.objects || []).join(',')],
  ].filter(([, value]) => value)
  lines.push('参考材料审计  ' + requested.map(([k, v]) => k + '=' + v).join('  ') +
    '  max-chars=' + (request.maxChars ?? 1200))
  lines.push('')
  for (const row of audit.rows) {
    const parts = [
      row.axis + '/' + row.name,
      '取用 ' + row.picked + '/' + row.perFile,
      '可用 ' + row.usable + '/' + row.total,
      row.chars + ' 字',
    ]
    if (row.status === 'missing') parts.push('GAP（样本库无此轴）')
    else if (row.status === 'empty') parts.push('GAP（文件里没有样本）')
    else if (row.status === 'blocked') parts.push('GAP（可用段为 0：' + row.skippedLong + ' 段超长，' + row.skippedShort + ' 段过短）')
    else if (row.status === 'short') parts.push('SHORT（可用段不足：' + row.skippedLong + ' 段超长，' + row.skippedShort + ' 段过短）')
    else parts.push('ok')
    lines.push('  ' + parts.join('　'))
    if (row.books.length) lines.push('      来源：' + row.books.join('、'))
  }
  lines.push('')
  const missing = audit.rows.filter((row) => row.status === 'missing' || row.status === 'empty')
  const blocked = audit.rows.filter((row) => row.status === 'blocked')
  if (audit.gaps.length) {
    lines.push('缺口：' + audit.gaps.join('、'))
    if (missing.length) {
      // Name the exact command per gap. A gap report that only says "go look in
      // corpus/" is what let this promise break silently before: the reader has
      // to reconstruct the category name and the tool. Print both.
      const onDemand = missing.filter((row) => row.axis !== 'genre' && row.axis !== 'element')
      const curated = missing.filter((row) => row.axis === 'genre' || row.axis === 'element')
      if (onDemand.length) {
        lines.push('  这几条轴按需从语料补，逐条跑：')
        for (const row of onDemand) {
          lines.push('    node cli/lib/find-excerpts.mjs --category ' + row.axis + '/' + row.name + ' --limit 40')
        }
        lines.push('  跑完会得到候选池（约 40 段），读过之后选 8 段写成 ' +
          'style-samples/<轴>/<名>.md + <名>.notes.md，再派单。')
      }
      if (curated.length) {
        lines.push('  ' + curated.map((row) => row.axis + '/' + row.name).join('、') +
          '：这两条轴是人工策展的，没有现成的现抽通道。确认分类名拼写，或用 --list 看当下可用的名字。')
      }
    }
    if (blocked.length) {
      lines.push('  ' + blocked.map((row) => row.axis + '/' + row.name).join('、') +
        '：轴在，但可用段为 0，是 --max-chars ' + (request.maxChars ?? 1200) + ' 把它们全筛掉了。调大窗口即可，不是缺样本。')
    }
  } else {
    lines.push('缺口：无。每个请求的轴都取到了可用段落。')
  }
  const short = audit.rows.filter((row) => row.status === 'short')
  if (short.length) {
    lines.push('未取满：' + short.map((row) => row.axis + '/' + row.name + '（' + row.picked + '/' + row.perFile + '）').join('、') +
      '。轴里有料但可用段不够，可用 --per-file 降低要求，或调大窗口。')
  }
  lines.push('本审计只查机械可用性（轴在不在、段落取不取得出）。语义对不对得上——比如某个动作在 15 个轴里有没有对口样本——脚本判断不了，仍需人读。')
  return lines.join('\n') + '\n'
}

function parseArgs(argv) {
  const args = {
    genres: [],
    elements: [],
    scenes: [],
    industries: [],
    objects: [],
    perFile: 1,
    maxChars: 1200,
    list: false,
    dialogue: false,
    audit: false,
  }
  const list = (value) => String(value).split(',').map((s) => s.trim()).filter(Boolean)
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === '--list') args.list = true
    else if (flag === '--genre') args.genres = list(argv[++i])
    else if (flag === '--elements') args.elements = list(argv[++i])
    else if (flag === '--scenes') args.scenes = list(argv[++i])
    else if (flag === '--industries') args.industries = list(argv[++i])
    else if (flag === '--objects') args.objects = list(argv[++i])
    else if (flag === '--per-file') args.perFile = Number(argv[++i])
    else if (flag === '--max-chars') args.maxChars = Number(argv[++i])
    else if (flag === '--dialogue') args.dialogue = true
    else if (flag === '--audit') args.audit = true
  }
  return args
}

/** Render the paste-ready block a dispatch brief embeds. */
export function renderBlock(excerpts) {
  const out = []
  for (const entry of excerpts) {
    out.push('#### ' + entry.heading + '　（' + entry.source + '）')
    out.push('')
    out.push(entry.text)
    out.push('')
  }
  return out.join('\n')
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const root = sampleRoot()
  if (!root) {
    console.error('sample library not found; looked in:\n  ' + SAMPLE_ROOTS.join('\n  '))
    process.exit(2)
  }
  if (args.list) {
    const axes = listSamples(root)
    for (const axis of AXES) {
      const names = axes[axis]
      console.log(axis.padEnd(9) + (names.length ? names.join(', ') : '（空，按需从语料补）'))
    }
    return
  }
  if (args.audit) {
    const anyRequested = args.genres.length || args.elements.length || args.scenes.length ||
      args.industries.length || args.objects.length
    if (!anyRequested) {
      console.error('--audit 需要 --genre / --elements / --scenes / --industries / --objects 至少其一')
      process.exit(2)
    }
    const audit = auditRequest(root, args)
    process.stdout.write(renderAudit(audit, args))
    if (audit.gaps.length) process.exitCode = 1
    return
  }
  if (!args.genres.length) {
    console.error('usage: node cli/lib/dispatch-samples.mjs --genre <name>[,<name>] [--elements a,b] [--scenes a,b] [--industries a,b] [--objects a,b] [--per-file N] [--max-chars N]')
    console.error('       node cli/lib/dispatch-samples.mjs --audit --genre <name> --elements a,b --scenes a,b')
    console.error('       node cli/lib/dispatch-samples.mjs --list')
    process.exit(2)
  }
  const excerpts = []
  for (const name of args.genres) excerpts.push(...pickExcerpts(root, 'genre', name, 2, args.maxChars))
  for (const name of args.elements) excerpts.push(...pickExcerpts(root, 'element', name, args.perFile, args.maxChars))
  for (const name of args.scenes) excerpts.push(...pickExcerpts(root, 'scene', name, args.perFile, args.maxChars))
  for (const name of args.industries) excerpts.push(...pickExcerpts(root, 'industry', name, args.perFile, args.maxChars))
  for (const name of args.objects) excerpts.push(...pickExcerpts(root, 'object', name, args.perFile, args.maxChars))
  if (args.dialogue) excerpts.push(...pickExcerpts(root, 'genre', 'dialogue', 1, args.maxChars))
  process.stdout.write(renderBlock(excerpts))
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main()
