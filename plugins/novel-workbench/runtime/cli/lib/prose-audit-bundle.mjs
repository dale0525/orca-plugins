/**
 * One-call, read-only prose audit bundle.
 *
 * Deterministically runs the three existing instruments and returns their
 * results together:
 *   1. `auditProseText` — structural / anti-doc / rhythm / naked-fact audit;
 *   2. `prose-function-words` — four function-word densities against the
 *      published-corpus floor;
 *   3. `prose-rhythm` — sentence and paragraph distributions against the
 *      style-sample baseline.
 *
 * Nothing in this module writes a work file. The ledger cache is not persisted
 * because `loadWork` only reads.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

import { countDocumentWords } from '../../core/src/word-count.mjs'
import { loadWork, ledgerFromLoaded } from '../../core/src/story-index-v2.mjs'
import { buildPreEventSnapshot } from '../../core/src/story-ledger.mjs'
import { auditProseText, renderNakedFactTable } from './prose-audit.mjs'
import {
  DIMENSIONS,
  FLOORS,
  corpusPassRate,
  corpusRates,
  floorsOf,
  hanCount,
  percentile,
  ratesOf,
} from './prose-function-words.mjs'
import {
  DEFAULT_SAMPLE_ROOT,
  bodyOf,
  measure,
  sampleFiles,
  statsOf,
  excerptsOf,
  sentencesOf,
  weigh,
} from './prose-rhythm.mjs'
import { resolveCorpusDir, resolveSamplesDir } from './mentor-samples.mjs'

const PROJECT_PATTERN = /^works\/[^/]+$/
const PROJECT_PREFIX = /^works\/[^/]+/
const FORBIDDEN_SEGMENTS = new Set([
  '.novel-workbench-backups',
  '.dsh-novel-backups',
  '.novel-workbench',
  '.dsh',
])

function relativeInside(root, absolute) {
  const rel = relative(root, absolute)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null
  return rel.split(sep).join('/')
}

function realPathOrNull(path) {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

function insideReal(rootReal, actual) {
  return actual === rootReal || actual.startsWith(rootReal + sep)
}

function assertAuditPath(root, value) {
  const absolute = isAbsolute(value) ? resolve(value) : resolve(root, value)
  const relativePath = relativeInside(root, absolute)
  if (relativePath === null || !relativePath.startsWith('works/')) {
    const error = new Error(`path is outside workspace_root: ${value}`)
    error.code = 'path_outside_works'
    throw error
  }
  if (relativePath.split('/').some((segment) => FORBIDDEN_SEGMENTS.has(segment))) {
    const error = new Error(`path points at a forbidden directory: ${value}`)
    error.code = 'path_outside_works'
    throw error
  }
  const worksReal = realPathOrNull(join(root, 'works'))
  const actual = realPathOrNull(absolute)
  if (worksReal !== null && actual !== null && !insideReal(worksReal, actual)) {
    const error = new Error(`path escapes works/ through a link: ${value}`)
    error.code = 'path_outside_works'
    throw error
  }
  return { absolute, relativePath }
}

/**
 * Prove one mentor path resolves inside works/, corpusDir or samplesDir.
 *
 * @param {{workspaceRoot: string, corpusDir: string, samplesDir: string, value: string}} input - path and roots.
 * @returns {string} the absolute path.
 */
export function assertMentorPathInside({ workspaceRoot, corpusDir, samplesDir, value }) {
  if (typeof value !== 'string' || value.trim() === '') {
    const error = new Error('mentor path must be a non-empty string')
    error.code = 'invalid_path'
    throw error
  }
  const root = resolve(workspaceRoot)
  const absolute = resolve(value)
  const allowed = [join(root, 'works')]
  if (typeof corpusDir === 'string' && corpusDir.trim() !== '') allowed.push(resolve(corpusDir))
  if (typeof samplesDir === 'string' && samplesDir.trim() !== '') allowed.push(resolve(samplesDir))
  const lexical = allowed.some((dir) => relativeInside(dir, absolute) !== null)
  if (!lexical) {
    const error = new Error(`mentor path is outside its allowed roots: ${value}`)
    error.code = 'path_outside_works'
    throw error
  }
  const actual = realPathOrNull(absolute)
  if (actual === null) return absolute
  for (const dir of allowed) {
    const real = realPathOrNull(dir)
    if (real !== null && insideReal(real, actual)) return absolute
  }
  const error = new Error(`mentor path escapes its allowed roots through a link: ${value}`)
  error.code = 'path_outside_works'
  throw error
}

/** Resolve the audited file and its project path. */
export function resolveAuditTarget({ workspaceRoot, path, projectPath }) {
  const root = resolve(workspaceRoot)
  const { absolute, relativePath } = assertAuditPath(root, path)
  const explicitProject = typeof projectPath === 'string' && projectPath.trim() !== ''
    ? projectPath.trim()
    : null
  if (explicitProject !== null) {
    if (!PROJECT_PATTERN.test(explicitProject)) {
      const error = new Error(`project_path must look like works/<作品目录>: ${explicitProject}`)
      error.code = 'invalid_project_path'
      throw error
    }
    const projectAbsolute = resolve(root, explicitProject)
    const worksReal = realPathOrNull(join(root, 'works'))
    const projectReal = realPathOrNull(projectAbsolute)
    if (worksReal !== null && projectReal !== null && !insideReal(worksReal, projectReal)) {
      const error = new Error(`project_path escapes works/: ${explicitProject}`)
      error.code = 'path_outside_works'
      throw error
    }
  }
  let project = explicitProject
  if (project === null) {
    const match = PROJECT_PREFIX.exec(relativePath)
    project = match ? match[0] : null
  }
  return { root, absolute, relativePath, projectPath: project }
}

function safeSampleCorpus(samplesDir) {
  const warnings = []
  let corpus = []
  try {
    if (existsSync(samplesDir)) corpus = corpusRates(samplesDir)
  } catch (error) {
    warnings.push(`样本基线读取失败：${String(error?.message || error)}`)
  }
  if (corpus.length === 0) warnings.push(`样本目录为空或不存在，虚词/节奏基线已降级：${samplesDir}`)
  return { corpus, warnings }
}

function functionWordsReport(text, floor, corpus) {
  const p = FLOORS[floor]
  if (p === undefined) throw new Error(`unknown floor: ${floor}`)
  if (corpus.length === 0) {
    return {
      floor,
      baselineSamples: 0,
      dimensions: DIMENSIONS.map((dimension) => ({
        key: dimension.key,
        label: dimension.label,
        value: Number(ratesOf(text)[dimension.key].toFixed(1)),
        floor: null,
        percentile: null,
        pass: null,
      })),
      pass: null,
    }
  }
  const floors = floorsOf(corpus, p)
  const rates = ratesOf(text)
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
  return {
    floor,
    baselineSamples: corpus.length,
    corpusPassRate: corpusPassRate(corpus, floors),
    dimensions,
    pass: dimensions.every((dimension) => dimension.pass === true),
  }
}

function rhythmReport(content, samplesDir, baselineNames = []) {
  const target = measure(content)
  const targetSentence = target.sentenceStats
  let baseline = null
  if (existsSync(samplesDir)) {
    try {
      const files = sampleFiles(baselineNames, samplesDir)
      const excerptSentences = []
      const excerptParagraphs = []
      for (const file of files) {
        if (!existsSync(file.path)) continue
        const excerpts = excerptsOf(readFileSync(file.path, 'utf8'))
        excerptParagraphs.push(...excerpts.map(weigh))
        excerptSentences.push(...excerpts.flatMap(sentencesOf))
      }
      if (excerptSentences.length > 0) {
        baseline = {
          label: baselineNames.length ? baselineNames.join(' ') : `genre/*（${files.length} 文件）`,
          sentenceStats: statsOf(excerptSentences.map(weigh)),
          paragraphStats: statsOf(excerptParagraphs),
          excerptSentences: excerptSentences.length,
        }
      }
    } catch {
      baseline = null
    }
  }
  return {
    target: {
      sentenceStats: targetSentence,
      paragraphStats: target.paragraphStats,
      longestSentences: target.longestSentences.map((sentence) => ({ chars: weigh(sentence), text: sentence })),
    },
    baseline,
    delta: baseline ? {
      mean: Number((targetSentence.mean - baseline.sentenceStats.mean).toFixed(1)),
      median: targetSentence.median - baseline.sentenceStats.median,
      p90: targetSentence.p90 - baseline.sentenceStats.p90,
      max: targetSentence.max - baseline.sentenceStats.max,
    } : null,
  }
}

/**
 * Run the bundle.
 *
 * @param {object} options - request.
 * @param {string} options.workspaceRoot - works repository root.
 * @param {string} options.path - event/chapter file, relative to root or works/.
 * @param {string} [options.projectPath] - explicit `works/<slug>`.
 * @param {string[]} [options.mentor] - mentor file paths.
 * @param {boolean} [options.naked] - include the naked-sentence table.
 * @param {'p10'|'p25'|'p50'} [options.floor] - function-word floor.
 * @param {string} [options.samplesDir] - five-axis sample directory.
 * @returns {Promise<object>} the structured bundle.
 */
export async function auditEventProse(options = {}) {
  const target = resolveAuditTarget(options)
  const raw = readFileSync(target.absolute, 'utf8')
  const warnings = []
  const mentorTexts = []
  const samplesDir = options.samplesDir || resolveSamplesDir({ corpus_dir: options.corpusDir })
  const corpusDir = resolveCorpusDir({ corpus_dir: options.corpusDir })
  for (const mentorPath of options.mentor || []) {
    const absoluteMentor = assertMentorPathInside({
      workspaceRoot: target.root,
      corpusDir,
      samplesDir,
      value: resolve(mentorPath),
    })
    try {
      mentorTexts.push(readFileSync(absoluteMentor, 'utf8'))
    } catch {
      warnings.push(`无法读取对照示范：${mentorPath}`)
    }
  }
  const naked = options.naked !== false
  const floor = options.floor || 'p10'
  const report = auditProseText(raw, { mentorTexts, draftPath: target.relativePath })
  const body = bodyOf(raw)
  const wordCount = countDocumentWords(raw)

  let preEventSnapshot = null
  let snapshotMode = null
  if (target.projectPath !== null && existsSync(join(target.root, target.projectPath))) {
    try {
      const loaded = await loadWork({
        absoluteProject: join(target.root, target.projectPath),
        projectPath: target.projectPath,
      })
      const { ledger } = ledgerFromLoaded({ loaded, statRows: [] })
      const relTarget = relative(join(target.root, target.projectPath), target.absolute).split(sep).join('/')
      const matchedOrder = (ledger.prose_order || []).some((row) => row.path === relTarget || row.id === relTarget)
      snapshotMode = matchedOrder ? 'pre-event' : 'latest-fallback'
      preEventSnapshot = buildPreEventSnapshot(ledger, relTarget)
      if (!matchedOrder) {
        warnings.push(`"${relTarget}" 不在 ledger.prose_order 中，快照使用全作品最新状态`)
      }
    } catch (error) {
      warnings.push(`前置状态快照生成失败：${String(error?.message || error)}`)
    }
  } else {
    warnings.push('未找到对应作品目录，跳过前置状态快照')
  }

  const { corpus, warnings: baselineWarnings } = safeSampleCorpus(samplesDir)
  warnings.push(...baselineWarnings)
  const functionWords = functionWordsReport(body, floor, corpus)
  const rhythm = rhythmReport(raw, samplesDir, Array.isArray(options.baseline) ? options.baseline : [])

  const summary = {
    path: target.relativePath,
    projectPath: target.projectPath,
    wordCount,
    han: report.summary.han,
    sentenceP50: report.summary.sentP50,
    paragraphP50: report.summary.paraP50,
    dialogueRatioPct: report.summary.dialogueRatioPct,
    rhythmAlertCount: report.summary.rhythmAlertCount,
    nakedFactsCount: report.nakedFactsCount,
    functionWordsPass: functionWords.pass,
    functionWordsFloor: floor,
    snapshotMode,
    gates: {
      functionWords: functionWords.pass,
      rhythmAlerts: report.summary.rhythmAlertCount === 0,
      nakedFacts: report.nakedFactsCount === 0,
    },
    attention: [
      ...(functionWords.pass === false
        ? [`虚词密度低于 ${floor}：${functionWords.dimensions.filter((d) => d.pass === false).map((d) => d.label).join('、')}`]
        : []),
      ...(report.summary.rhythmAlertCount > 0 ? [`节奏告警 ${report.summary.rhythmAlertCount} 处`] : []),
      ...(report.summary.parenCount > 0 ? [`括号注释 ${report.summary.parenCount} 处`] : []),
      ...(report.summary.plagiarism12GramOverlaps > 0
        ? [`与示范 12-gram 重合 ${report.summary.plagiarism12GramOverlaps} 处`]
        : []),
    ],
  }

  const nakedSentences = naked ? (report.nakedFacts || []) : []
  return {
    path: target.relativePath,
    projectPath: target.projectPath,
    wordCount,
    proseAudit: {
      summary: report.summary,
      redFlags: report.redFlags,
      windows: report.windows,
      nakedFactsCount: report.nakedFactsCount,
      nakedSentences,
      nakedTable: naked ? renderNakedFactTable(report, preEventSnapshot) : null,
    },
    functionWords,
    rhythm,
    preEventSnapshot,
    snapshotMode,
    summary,
    warnings,
  }
}

export { DEFAULT_SAMPLE_ROOT, hanCount, percentile }
