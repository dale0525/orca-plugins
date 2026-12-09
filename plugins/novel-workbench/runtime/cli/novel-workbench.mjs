#!/usr/bin/env node
/**
 * Unified `novel-workbench` CLI.
 *
 * Every subcommand is a thin adapter over the same modules the MCP server uses,
 * so a Bot, a terminal, and the workbench cannot drift into three behaviours.
 */

import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import { auditProseText, renderNakedFactTable } from './lib/prose-audit.mjs'
import { auditEventProse, resolveAuditTarget } from './lib/prose-audit-bundle.mjs'
import {
  DIMENSIONS,
  FLOORS,
  corpusPassRate,
  corpusRates,
  floorsOf,
  hanCount,
  ratesOf,
} from './lib/prose-function-words.mjs'
import {
  DEFAULT_SAMPLE_ROOT,
  bodyOf,
  measure,
  sampleFiles,
  statsOf,
  excerptsOf,
  sentencesOf,
  weigh,
} from './lib/prose-rhythm.mjs'
import { extractMentorSample, resolveSamplesDir } from './lib/mentor-samples.mjs'
import { migrateSchema } from './lib/migrate-schema.mjs'
import { printSchema } from './lib/scaffold-inception.mjs'
import { runScaffold } from '../core/src/story-scaffold-payload.mjs'
import { countDocumentWords } from '../core/src/word-count.mjs'
import { loadWork, ledgerFromLoaded } from '../core/src/story-index-v2.mjs'
import { buildPreEventSnapshot } from '../core/src/story-ledger.mjs'

const EXIT_OK = 0
const EXIT_USAGE = 2
const EXIT_FAILED = 1

function parseArgs(argv) {
  const result = { _: [], flags: {}, lists: { mentor: [], baseline: [] } }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) {
      result._.push(token)
      continue
    }
    const equal = token.indexOf('=')
    const key = equal === -1 ? token.slice(2) : token.slice(2, equal)
    if (equal !== -1) {
      result.flags[key] = token.slice(equal + 1)
      continue
    }
    if (key === 'naked' || key === 'json' || key === 'list' || key === 'audit' || key === 'check'
      || key === 'print-schema' || key === 'dry-run' || key === 'apply') {
      result.flags[key] = true
      continue
    }
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) {
      result.flags[key] = true
      continue
    }
    index += 1
    if (key === 'mentor') result.lists.mentor.push(next)
    else if (key === 'baseline') result.lists.baseline.push(next)
    else result.flags[key] = next
  }
  return result
}

function usage() {
  return [
    '用法：novel-workbench <subcommand> [options]',
    '',
    '  audit <file> [--work works/<slug>] [--mentor <file>]... [--naked] [--json]',
    '  function-words --file <file> [--floor p10|p25|p50] [--samples-dir <dir>] [--json]',
    '  rhythm --file <file> [--against <file>] [--baseline <axis/name>]... [--samples-dir <dir>] [--json]',
    '  audit-event <file> [--work works/<slug>] [--floor p10|p25|p50] [--samples-dir <dir>] [--json]',
    '  sample [--book <q> | --genre <a,b> --elements <a,b> --scenes <a,b> --industries <a,b> --objects <a,b>]',
    '         [--corpus <dir>] [--samples-dir <dir>] [--max-chars N] [--list] [--audit] [--json]',
    '  scaffold-inception --payload <file> [--root <novelRepoPath>] [--print-schema]',
    '  export-craft-presets [--out <path>] [--check]',
    '  word-count <file> [--json]',
    '  migrate-schema --root <worksRepoDir> [--dry-run | --apply] [--json]',
  ].join('\n')
}

function fail(code, message, exitCode = EXIT_FAILED, extra = {}) {
  process.stderr.write(`${JSON.stringify({ error: code, message, ...extra })}\n`)
  process.exit(exitCode)
}

function outputJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}

/** Resolve a workspace root and `works/<slug>` from a `--work` value. */
function resolveWork(work, explicitRoot) {
  const cwd = process.cwd()
  let root = explicitRoot || process.env.NOVEL_WORKS_ROOT || cwd
  if (typeof work !== 'string' || work.trim() === '') {
    return { root: resolve(root), projectPath: null }
  }
  const value = work.trim()
  if (isAbsolute(value)) {
    const marker = `${join('/', 'works')}/`
    const at = value.indexOf(marker)
    if (at !== -1) {
      const slug = value.slice(at + marker.length).split('/')[0]
      return { root: resolve(value.slice(0, at)), projectPath: `works/${slug}` }
    }
    return { root: resolve(dirname(dirname(value))), projectPath: `works/${basename(value)}` }
  }
  const normalized = value.replace(/^\.\//, '').replace(/\/+$/, '')
  if (normalized.startsWith('works/')) {
    return { root: resolve(root), projectPath: normalized }
  }
  return { root: resolve(root), projectPath: `works/${normalized}` }
}

function readFileOrFail(path, label) {
  const absolute = resolve(path)
  if (!existsSync(absolute)) fail('file_not_found', `${label}不存在：${absolute}`, EXIT_USAGE)
  return readFileSync(absolute, 'utf8')
}

async function commandAudit(args) {
  const file = args._[0]
  if (!file) fail('missing_file', 'audit 需要 <file>', EXIT_USAGE)
  const raw = readFileOrFail(file, '文件')
  const mentorTexts = args.lists.mentor.map((path) => readFileOrFail(path, '对照示范'))
  const report = auditProseText(raw, { mentorTexts, draftPath: resolve(file) })
  let snapshot = null
  let snapshotMode = null
  if (args.flags.work) {
    const { root, projectPath } = resolveWork(args.flags.work, args.flags.root)
    try {
      const loaded = await loadWork({ absoluteProject: join(root, projectPath), projectPath })
      const { ledger } = ledgerFromLoaded({ loaded, statRows: [] })
      const relTarget = resolve(file).startsWith(join(root, projectPath))
        ? resolve(file).slice(join(root, projectPath).length + 1)
        : resolve(file)
      const matched = (ledger.prose_order || []).some((row) => row.path === relTarget || row.id === relTarget)
      snapshotMode = matched ? 'pre-event' : 'latest-fallback'
      snapshot = buildPreEventSnapshot(ledger, relTarget)
    } catch (error) {
      fail('snapshot_failed', String(error?.message || error))
    }
  }
  if (args.flags.naked) {
    process.stdout.write(renderNakedFactTable(report, snapshot))
    return EXIT_OK
  }
  const { nakedFacts, ...compact } = report
  outputJson({ ...compact, snapshotMode, preEventSnapshot: snapshot })
  return EXIT_OK
}

async function commandFunctionWords(args) {
  const file = args.flags.file || args.flags.chapter || args._[0]
  if (!file) fail('missing_file', 'function-words 需要 --file <file>', EXIT_USAGE)
  const floor = args.flags.floor || 'p10'
  const p = FLOORS[floor]
  if (p === undefined) fail('invalid_floor', `未知 floor：${floor}`, EXIT_USAGE)
  const samplesDir = args.flags['samples-dir'] || resolveSamplesDir({})
  const corpus = corpusRates(samplesDir)
  if (corpus.length === 0) fail('samples_unavailable', `样本目录为空或不存在：${samplesDir}`, EXIT_FAILED)
  const text = bodyOf(readFileOrFail(file, '文件'))
  const rates = ratesOf(text)
  const floors = floorsOf(corpus, p)
  const dimensions = DIMENSIONS.map((dimension) => {
    const values = corpus.map((entry) => entry[dimension.key]).sort((a, b) => a - b)
    const below = values.filter((value) => value < rates[dimension.key]).length
    return {
      key: dimension.key,
      label: dimension.label,
      value: Number(rates[dimension.key].toFixed(1)),
      floor: Number(floors[dimension.key].toFixed(1)),
      percentile: Math.round((below / values.length) * 100),
      pass: rates[dimension.key] >= floors[dimension.key],
    }
  })
  const result = {
    file: resolve(file),
    han: hanCount(text),
    floor,
    baselineSamples: corpus.length,
    corpusPassRate: corpusPassRate(corpus, floors),
    dimensions,
    pass: dimensions.every((dimension) => dimension.pass),
  }
  if (args.flags.json) {
    outputJson(result)
  } else {
    process.stdout.write(`=== ${basename(file)}（${result.han} 汉字，floor=${floor}，${corpus.length} 份样本）===\n`)
    for (const dimension of dimensions) {
      process.stdout.write(
        `  ${dimension.label.padEnd(6)} 实测 ${String(dimension.value).padStart(5)}  下限 ${String(dimension.floor).padStart(5)}  百分位 ${String(dimension.percentile).padStart(3)}%  ${dimension.pass ? 'PASS' : 'FAIL'}\n`,
      )
    }
    process.stdout.write(`判定：${result.pass ? 'PASS' : 'FAIL'}\n`)
  }
  return result.pass ? EXIT_OK : EXIT_FAILED
}

async function commandRhythm(args) {
  const file = args.flags.file || args.flags.chapter || args._[0]
  if (!file) fail('missing_file', 'rhythm 需要 --file <file>', EXIT_USAGE)
  const samplesDir = args.flags['samples-dir'] || resolveSamplesDir({})
  const target = measure(readFileOrFail(file, '文件'))
  let against = null
  if (args.flags.against) against = measure(readFileOrFail(args.flags.against, '对照文件'))
  let baseline = null
  if (existsSync(samplesDir)) {
    const files = sampleFiles(args.lists.baseline, samplesDir)
    const excerptSentences = []
    const excerptParagraphs = []
    for (const sample of files) {
      if (!existsSync(sample.path)) continue
      const excerpts = excerptsOf(readFileSync(sample.path, 'utf8'))
      excerptParagraphs.push(...excerpts.map(weigh))
      excerptSentences.push(...excerpts.flatMap(sentencesOf))
    }
    if (excerptSentences.length > 0) {
      baseline = {
        label: args.lists.baseline.length ? args.lists.baseline.join(' ') : `genre/*（${files.length} 文件）`,
        sentenceStats: statsOf(excerptSentences.map(weigh)),
        paragraphStats: statsOf(excerptParagraphs),
        excerptSentences: excerptSentences.length,
      }
    }
  }
  const result = {
    file: resolve(file),
    target: {
      sentenceStats: target.sentenceStats,
      paragraphStats: target.paragraphStats,
      longestSentences: target.longestSentences.map((sentence) => ({ chars: weigh(sentence), text: sentence })),
    },
    against: against ? {
      sentenceStats: against.sentenceStats,
      paragraphStats: against.paragraphStats,
    } : null,
    baseline,
    delta: baseline ? {
      mean: Number((target.sentenceStats.mean - baseline.sentenceStats.mean).toFixed(1)),
      median: target.sentenceStats.median - baseline.sentenceStats.median,
      p90: target.sentenceStats.p90 - baseline.sentenceStats.p90,
      max: target.sentenceStats.max - baseline.sentenceStats.max,
    } : null,
  }
  if (args.flags.json) {
    outputJson(result)
  } else {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n')
  }
  return EXIT_OK
}

async function commandAuditEvent(args) {
  const file = args._[0]
  if (!file) fail('missing_file', 'audit-event 需要 <file>', EXIT_USAGE)
  const work = args.flags.work
  const { root, projectPath } = resolveWork(work, args.flags.root)
  const target = resolveAuditTarget({
    workspaceRoot: root,
    path: file,
    projectPath: projectPath || args.flags['project-path'],
  })
  const result = await auditEventProse({
    workspaceRoot: root,
    path: target.relativePath,
    projectPath: target.projectPath,
    mentor: args.lists.mentor,
    naked: args.flags.naked !== false,
    floor: args.flags.floor || 'p10',
    samplesDir: args.flags['samples-dir'] || resolveSamplesDir({}),
    baseline: args.lists.baseline,
  })
  if (args.flags.json) {
    outputJson(result)
  } else {
    const { summary } = result
    process.stdout.write(`=== ${summary.path} ===\n`)
    process.stdout.write(`字数 ${summary.wordCount}，句长中位 ${summary.sentenceP50}，裸句 ${summary.nakedFactsCount}\n`)
    process.stdout.write(`虚词门禁：${summary.functionWordsPass === null ? '无基线' : (summary.functionWordsPass ? 'PASS' : 'FAIL')}\n`)
    if (summary.attention.length) process.stdout.write(`关注：${summary.attention.join('；')}\n`)
    if (result.proseAudit.nakedTable) process.stdout.write(`\n${result.proseAudit.nakedTable}`)
  }
  return EXIT_OK
}

async function commandSample(args) {
  const options = {
    mode: args.flags.mode,
    book: args.flags.book,
    query: args.flags.query,
    chapter_hint: args.flags['chapter-hint'],
    count: args.flags.count,
    max_chars: args.flags['max-chars'],
    corpus_dir: args.flags.corpus,
    samples_dir: args.flags['samples-dir'],
    genre: args.flags.genre,
    elements: args.flags.elements,
    scenes: args.flags.scenes,
    industries: args.flags.industries,
    objects: args.flags.objects,
    per_file: args.flags['per-file'],
    list: args.flags.list === true,
    audit: args.flags.audit === true,
  }
  const result = extractMentorSample(options)
  if (args.flags.json) {
    outputJson(result)
  } else {
    if (result.available) {
      for (const [axis, names] of Object.entries(result.available)) {
        process.stdout.write(`${axis.padEnd(9)}${names.length ? names.join(', ') : '（空）'}\n`)
      }
      if (Array.isArray(result.books) && result.books.length) {
        process.stdout.write(`\n书目（${result.books.length}）：\n`)
        for (const book of result.books.slice(0, 50)) {
          process.stdout.write(`  ${book.title}${book.author ? ` · ${book.author}` : ''} [${book.encoding}]\n`)
        }
      }
      return EXIT_OK
    }
    if (result.audit) {
      process.stdout.write(JSON.stringify(result.audit, null, 2) + '\n')
      return result.gaps?.length ? EXIT_FAILED : EXIT_OK
    }
    for (const source of result.sources) {
      const label = source.book || source.tag || source.file
      process.stdout.write(`#### ${label}${source.axis ? `（${source.axis}/${source.tag}）` : ''}\n\n${source.text}\n\n`)
    }
    if (result.warnings.length) {
      process.stderr.write(result.warnings.map((warning) => `warning: ${warning}`).join('\n') + '\n')
    }
  }
  return EXIT_OK
}

async function commandScaffold(args) {
  if (args.flags['print-schema']) {
    outputJson(printSchema())
    return EXIT_OK
  }
  const payloadPath = args.flags.payload
  if (!payloadPath) fail('missing_payload', 'scaffold-inception 需要 --payload <file>', EXIT_USAGE)
  let payload
  try {
    payload = JSON.parse(readFileOrFail(payloadPath, '载荷文件'))
  } catch (error) {
    fail('invalid_payload_file', String(error?.message || error), EXIT_USAGE)
  }
  const root = resolve(args.flags.root || process.env.NOVEL_WORKS_ROOT || process.cwd())
  const result = runScaffold(payload, { workspaceRoot: root })
  if (result.ok) {
    outputJson(result.report)
    return EXIT_OK
  }
  fail(result.code || 'scaffold_failed', result.error, result.code === 'project_exists' ? 3 : EXIT_USAGE, { issues: result.issues })
}

async function commandExportPresets(args) {
  const module = await import('./scripts/export-craft-presets.mjs')
  const out = args.flags.out || module.DEFAULT_OUT
  const next = await module.renderCraftPresetReference()
  if (args.flags.check) {
    let current = null
    try { current = readFileSync(out, 'utf8') } catch { current = null }
    if (current !== next) fail('stale', `craft-presets 已过期：${out}`, EXIT_FAILED)
    process.stdout.write('craft-presets 与预置池一致\n')
    return EXIT_OK
  }
  const { writeFileSync } = await import('node:fs')
  writeFileSync(out, next)
  process.stdout.write(`[export] wrote ${out} (${next.length} chars)\n`)
  return EXIT_OK
}

async function commandWordCount(args) {
  const file = args._[0] || args.flags.file
  if (!file) fail('missing_file', 'word-count 需要 <file>', EXIT_USAGE)
  const content = readFileOrFail(file, '文件')
  const count = countDocumentWords(content)
  if (args.flags.json) outputJson({ file: resolve(file), wordCount: count })
  else process.stdout.write(`${count}\n`)
  return EXIT_OK
}

async function commandMigrate(args) {
  const root = args.flags.root || args._[0]
  if (!root) fail('missing_root', 'migrate-schema 需要 --root <worksRepoDir>', EXIT_USAGE)
  if (args.flags['dry-run'] && args.flags.apply) fail('conflicting_mode', '--dry-run 与 --apply 不能同时使用', EXIT_USAGE)
  const result = migrateSchema({ root, apply: args.flags.apply === true })
  if (args.flags.json) {
    outputJson(result)
  } else {
    process.stdout.write(`mode: ${result.mode}\nworks: ${result.worksScanned}  files: ${result.filesScanned}  changed: ${result.filesChanged}\n`)
    for (const change of result.changes) process.stdout.write(`  ${change.file}\n`)
    if (result.skipped.length) process.stdout.write(`skipped: ${result.skipped.join(', ')}\n`)
  }
  return EXIT_OK
}

async function main(argv) {
  const [subcommand, ...rest] = argv
  if (!subcommand || subcommand === '--help' || subcommand === '-h' || subcommand === 'help') {
    process.stdout.write(usage() + '\n')
    return subcommand ? EXIT_OK : EXIT_USAGE
  }
  const args = parseArgs(rest)
  switch (subcommand) {
    case 'audit': return commandAudit(args)
    case 'function-words': return commandFunctionWords(args)
    case 'rhythm': return commandRhythm(args)
    case 'audit-event': return commandAuditEvent(args)
    case 'sample': return commandSample(args)
    case 'scaffold-inception': return commandScaffold(args)
    case 'export-craft-presets': return commandExportPresets(args)
    case 'word-count': return commandWordCount(args)
    case 'migrate-schema': return commandMigrate(args)
    default:
      fail('unknown_subcommand', `未知子命令：${subcommand}\n\n${usage()}`, EXIT_USAGE)
  }
}

main(process.argv.slice(2))
  .then((code) => { process.exitCode = code })
  .catch((error) => {
    process.stderr.write(`${JSON.stringify({ error: 'unexpected_error', message: String(error?.stack || error) })}\n`)
    process.exitCode = EXIT_FAILED
  })
