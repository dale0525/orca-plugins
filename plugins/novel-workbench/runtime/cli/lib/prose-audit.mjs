#!/usr/bin/env node
/**
 * Deterministic prose audit & naked-fact extractor for Novel Workbench Route A workflow.
 *
 * Flags the four proven failure modes without LLM cost:
 *  1. Parenthetical tech-doc notes (`（...）` / `(...)`) & English-dense paragraphs
 *  2. Local sliding-window rhythm jumps & short-sentence telegraph clusters
 *  3. Style fingerprint, both quote-based & spoken-dialogue silence spans, clichés, and 12-gram mentor overlap
 *  4. `--naked` stripped fact table (money/accounts, speed/size/time physics, era tools) paired with
 *     the work's Ledger Pre-Event World State Snapshot for read-only cross-model review.
 *
 * Usage:
 *   node cli/scripts/prose-audit.mjs <prose.md> [--work works/<slug>] [--mentor <file> ...] [--naked]
 */
import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { splitFrontmatter } from '../../core/src/story-yaml.mjs'
import { stripProseAnchors } from '../../core/src/prose-anchors.mjs'
import { loadWork, ledgerFromLoaded } from '../../core/src/story-index-v2.mjs'
import { buildPreEventSnapshot } from '../../core/src/story-ledger.mjs'
import { DIMENSIONS, hanCount, percentile } from './prose-function-words.mjs'

const BUREAUCRATIC_RE = /悄然|随即|径直|蓦然|倏然|骤然|不禁|不由得|一丝|一抹|嘴角扬起|弧度/g
// `哪怕是` is a concession, not an inference: the bare `怕是` alternative would
// read it as one.
const DEDUCTION_RE = /(?:多半|必定|必然|(?<!哪)怕是|只怕是|只会如此|显然|毫无疑问)/g
const QUOTE_RE = /[“「][^”」\n]{1,500}[”」]/g
const PAREN_RE = /[（(][^）)\n]{1,80}[）)]/g
const ENG_WORD_RE = /\b[A-Za-z][A-Za-z0-9_+-]{1,}\b/g

const MONEY_RE =
  /(?:[零一二三四五六七八九十百千万两\d]+(?:\.\d+)?\s*(?:元|块钱?|万元|千元|美元|美金|人民币)|余额|尾号|现金|存款|银行卡|储蓄卡|信用卡|借记卡|房租|押金|悬赏|钱包|入账|转账|工行|建行|农行|招行|支付宝|红包|工资|月薪|欠款|债务|报价|单价|手续费)/
const QUANT_RE =
  /(?:\d+(?:\.\d+)?\s*(?:KB|MB|GB|TB|M|G|ms|%|倍|秒|分钟|小时|年|月|岁|兆|并发)|[零一二三四五六七八九十百千万两]+(?:兆|并发|秒|分钟|小时|成|公里|千米|米|斤|吨|万元|千元)|QPS|CPU|水管|网速|带宽|下载速度)/i
const ERA_TOOL_RE =
  /200\d|201\d|202\d|Windows|XP|IE6|QQ|珊瑚虫|PuTTY|Vim|Source\s*Insight|诺基亚|CRT|双飞燕|昂达|DDR2|PCI|GTX|光纤|宽带|柜员机|ATM|银企|快捷|bitcoin|比特币/i

function stripAnchors(text) {
  return stripProseAnchors(text)
}

function splitSentences(text) {
  return text
    .split(/[。！？!?]+/)
    .map((s) => s.trim())
    .filter((s) => hanCount(s) >= 2)
}

/**
 * Run deterministic structural, rhythm, anti-doc, and naked-fact audit on prose text.
 * @param {string} rawText - raw markdown (with or without YAML frontmatter).
 * @param {{ mentorTexts?: string[], draftPath?: string }} [options]
 * @returns {object}
 */
export function auditProseText(rawText, options = {}) {
  const { body: rawBody } = splitFrontmatter(rawText)
  const body = stripAnchors(rawBody)
  const rawLines = body.split(/\r?\n/)

  const paras = []
  rawLines.forEach((line, idx) => {
    const text = line.trim()
    if (text.length > 0 && !/^第[零一二三四五六七八九十百千万0-9]+章/.test(text) && !/^#/.test(text) && text !== '---') {
      paras.push({ lineNo: idx + 1, text, han: hanCount(text) })
    }
  })

  const joined = paras.map((p) => p.text).join('\n')
  const han = hanCount(joined)
  const quotes = joined.match(QUOTE_RE) || []
  const dialogueHan = quotes.reduce((acc, q) => acc + hanCount(q), 0)
  const dialogueParaCount = paras.filter((p) => /[“「][^”」]+[”」]/.test(p.text)).length

  // Two silence-span definitions: any quote vs spoken dialogue (>=6 chars or starts a dialogue turn)
  let maxNoDlgHan = 0
  let curNoDlgHan = 0
  let maxNoSpokenHan = 0
  let curNoSpokenHan = 0
  for (const p of paras) {
    const hasAnyQuote = /[“「][^”」]+[”」]/.test(p.text)
    const hasSpoken = /^[“「]/.test(p.text) || /[：:]\s*[“「][^”」]{4,}[”」]/.test(p.text)
    if (!hasAnyQuote) {
      curNoDlgHan += p.han
      if (curNoDlgHan > maxNoDlgHan) maxNoDlgHan = curNoDlgHan
    } else {
      curNoDlgHan = 0
    }
    if (!hasSpoken) {
      curNoSpokenHan += p.han
      if (curNoSpokenHan > maxNoSpokenHan) maxNoSpokenHan = curNoSpokenHan
    } else {
      curNoSpokenHan = 0
    }
  }

  const paraLens = paras.map((p) => p.han).filter((n) => n > 0).sort((a, b) => a - b)
  const allSents = splitSentences(joined).map((s) => hanCount(s)).sort((a, b) => a - b)

  // 1. Parenthetical & English-density check
  const parenHits = []
  const engDenseParas = []
  for (const p of paras) {
    const pm = p.text.match(PAREN_RE)
    if (pm) parenHits.push({ lineNo: p.lineNo, hits: pm, snippet: p.text.slice(0, 90) })
    const em = p.text.match(ENG_WORD_RE) || []
    if (em.length >= 3) {
      engDenseParas.push({ lineNo: p.lineNo, count: em.length, words: em, snippet: p.text.slice(0, 90) })
    }
  }

  // 2. Sliding-window rhythm shift & short-sentence telegraph detector (~550 Han per window)
  const windows = []
  let wParas = []
  let wHan = 0
  const flushWindow = () => {
    if (!wParas.length) return
    const text = wParas.map((p) => p.text).join('\n')
    const sents = splitSentences(text)
    const sentLens = sents.map((s) => hanCount(s)).sort((a, b) => a - b)
    const nonDlgSents = wParas
      .filter((p) => !/^[“「]/.test(p.text))
      .flatMap((p) => splitSentences(p.text))
    const shortNonDlgCount = nonDlgSents.filter((s) => hanCount(s) <= 12).length
    const shortNonDlgPct = nonDlgSents.length
      ? Number(((shortNonDlgCount / nonDlgSents.length) * 100).toFixed(1))
      : 0

    let maxShortRun = 0
    let curRun = 0
    for (const s of nonDlgSents) {
      if (hanCount(s) <= 12) {
        curRun += 1
        if (curRun > maxShortRun) maxShortRun = curRun
      } else {
        curRun = 0
      }
    }

    let commaChoppedHits = 0
    for (const s of nonDlgSents) {
      const clauses = s.split(/[，,]/).map((c) => hanCount(c)).filter((n) => n > 0)
      if (clauses.length >= 4 && clauses.filter((n) => n <= 6).length >= 3) {
        commaChoppedHits += 1
      }
    }

    windows.push({
      startLine: wParas[0].lineNo,
      endLine: wParas[wParas.length - 1].lineNo,
      han: wHan,
      sentP50: Math.round(percentile(sentLens, 0.5)),
      shortNonDlgPct,
      maxShortRun,
      commaChoppedHits,
    })
    wParas = []
    wHan = 0
  }

  for (const p of paras) {
    wParas.push(p)
    wHan += p.han
    if (wHan >= 550) flushWindow()
  }
  flushWindow()

  const rhythmAlerts = []
  windows.forEach((w, i) => {
    if (w.shortNonDlgPct >= 40 || w.maxShortRun >= 3 || w.commaChoppedHits >= 2) {
      rhythmAlerts.push({
        type: 'short_sentence_cluster',
        lines: `L${w.startLine}-L${w.endLine}`,
        detail: `sentP50=${w.sentP50}, shortNonDlgPct=${w.shortNonDlgPct}%, maxShortRun=${w.maxShortRun}, commaChopped=${w.commaChoppedHits}`,
      })
    }
    // A trailing remainder window (or any window under ~150 Han) is too small for a
    // median to mean anything; comparing it with its predecessor reports a jump that
    // is an artefact of the window size, not of the prose.
    const comparable = i > 0 && w.han >= 150 && windows[i - 1].han >= 150
    if (comparable && Math.abs(w.sentP50 - windows[i - 1].sentP50) >= 10) {
      rhythmAlerts.push({
        type: 'window_rhythm_jump',
        lines: `L${windows[i - 1].startLine}-L${windows[i - 1].endLine} -> L${w.startLine}-L${w.endLine}`,
        detail: `sentP50 jumped ${windows[i - 1].sentP50} -> ${w.sentP50}`,
      })
    }
  })

  // 3. Naked-sentence extraction for arithmetic, era/tech common sense & account audit
  const nakedFacts = []
  for (const p of paras) {
    const tags = []
    if (MONEY_RE.test(p.text) && /\d|[零一二三四五六七八九十百千万两]/.test(p.text)) tags.push('money/account')
    if (QUANT_RE.test(p.text)) tags.push('quant/physics')
    if (ERA_TOOL_RE.test(p.text)) tags.push('era/tool')
    if (PAREN_RE.test(p.text)) tags.push('paren')
    if (tags.length > 0) nakedFacts.push({ lineNo: p.lineNo, tags, text: p.text })
  }

  // 4. 12-gram overlap against mentor texts
  const mentorGrams = new Set()
  for (const mt of options.mentorTexts || []) {
    const norm = stripFrontmatterOnly(mt).replace(/[^\u4e00-\u9fff]/g, '')
    for (let i = 0; i <= norm.length - 12; i += 1) mentorGrams.add(norm.slice(i, i + 12))
  }
  const draftNorm = joined.replace(/[^\u4e00-\u9fff]/g, '')
  const overlaps = []
  if (mentorGrams.size > 0) {
    for (let i = 0; i <= draftNorm.length - 12; i += 1) {
      const g = draftNorm.slice(i, i + 12)
      if (mentorGrams.has(g)) {
        overlaps.push(g)
        i += 11
      }
    }
  }

  // 5. Function-word rates (reusing prose-function-words.mjs definitions)
  const rates = {}
  for (const d of DIMENSIONS) {
    const count = (joined.match(d.re) || []).length
    rates[d.key] = han ? Number(((count / han) * 1000).toFixed(1)) : 0
  }

  const burHits = joined.match(BUREAUCRATIC_RE) || []
  const dedHits = joined.match(DEDUCTION_RE) || []

  return {
    draftPath: options.draftPath || null,
    summary: {
      han,
      paraCount: paras.length,
      paraP50: Math.round(percentile(paraLens, 0.5)),
      paraP90: Math.round(percentile(paraLens, 0.9)),
      sentP50: Math.round(percentile(allSents, 0.5)),
      sentP90: Math.round(percentile(allSents, 0.9)),
      dialogueRatioPct: han ? Number(((dialogueHan / han) * 100).toFixed(1)) : 0,
      dialogueParaPct: paras.length ? Number(((dialogueParaCount / paras.length) * 100).toFixed(1)) : 0,
      maxNoDlgHan,
      maxNoSpokenHan,
      exclamPerK: han ? Number((((joined.match(/！/g) || []).length / han) * 1000).toFixed(1)) : 0,
      questPerK: han ? Number((((joined.match(/？/g) || []).length / han) * 1000).toFixed(1)) : 0,
      rates,
      bureaucraticCount: burHits.length,
      bureaucraticHits: [...new Set(burHits)],
      deductionCount: dedHits.length,
      deductionHits: [...new Set(dedHits)],
      parenCount: parenHits.reduce((a, b) => a + b.hits.length, 0),
      engDenseParaCount: engDenseParas.length,
      rhythmAlertCount: rhythmAlerts.length,
      plagiarism12GramOverlaps: overlaps.length,
    },
    redFlags: {
      parenHits,
      engDenseParas,
      rhythmAlerts,
      overlaps: overlaps.slice(0, 10),
    },
    windows,
    nakedFactsCount: nakedFacts.length,
    nakedFacts,
  }
}

function stripFrontmatterOnly(text) {
  return splitFrontmatter(text).body
}

/**
 * Render a stripped naked-fact audit table, optionally prefixed with a Pre-Event World State Snapshot.
 * @param {object} report - output of {@link auditProseText}.
 * @param {object|null} [snapshot] - output of `buildPreEventSnapshot`.
 * @returns {string}
 */
export function renderNakedFactTable(report, snapshot = null) {
  const lines = [`# 裸句常识/算术/账户抽检表${report.draftPath ? ` (${report.draftPath})` : ''} — 共 ${report.nakedFactsCount} 行`, '']
  if (snapshot) {
    lines.push('## 本场前权威世界状态快照（Ledger Pre-Event Snapshot）')
    const slotEntries = Object.entries(snapshot.state_slots || {})
    if (slotEntries.length === 0) {
      lines.push('- （本场前无已登记槽位状态）')
    } else {
      for (const [subject, slotMap] of slotEntries) {
        for (const [slot, rec] of Object.entries(slotMap || {})) {
          lines.push(`- ${subject}.${slot} = ${JSON.stringify(rec.value)}${rec.updated_at ? ` (${rec.updated_at})` : ''}`)
        }
      }
    }
    const relEntries = Object.values(snapshot.relations || {})
    if (relEntries.length > 0) {
      lines.push('### 登场关系当前态')
      for (const rel of relEntries) {
        lines.push(`- ${rel.pair.join(' <-> ')}: ${rel.latest?.change || ''} (${rel.latest?.type || ''})`)
      }
    }
    lines.push('')
  }
  lines.push('## 待核裸句清单（剥离剧情滤镜，逐行核对算术 / 年代常识 / 容器归属 / 零括号）')
  for (const item of report.nakedFacts || []) {
    lines.push(`- L${item.lineNo} [${item.tags.join(', ')}]: ${item.text}`)
  }
  return lines.join('\n') + '\n'
}

export async function main(argv) {
  let draftPath = null
  let workDir = null
  let naked = false
  const mentorPaths = []

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--naked') naked = true
    else if (arg === '--work' && argv[i + 1]) workDir = argv[++i]
    else if (arg === '--mentor' && argv[i + 1]) mentorPaths.push(argv[++i])
    else if (!arg.startsWith('-') && !draftPath) draftPath = arg
  }

  if (!draftPath) {
    console.error('Usage: node cli/scripts/prose-audit.mjs <prose.md> [--work works/<slug>] [--mentor <file> ...] [--naked]')
    return 1
  }

  const absDraft = resolve(draftPath)
  const raw = readFileSync(absDraft, 'utf8')
  const mentorTexts = mentorPaths.map((p) => readFileSync(resolve(p), 'utf8'))
  const report = auditProseText(raw, { mentorTexts, draftPath })

  let snapshot = null
  let snapshotMode = null
  if (workDir) {
    const absWork = resolve(workDir)
    const loaded = await loadWork({ absoluteProject: absWork, projectPath: workDir })
    const { ledger } = ledgerFromLoaded({ loaded, statRows: [] })
    const relTarget = relative(absWork, absDraft).replace(/\\/g, '/')
    const matchedOrder = (ledger.prose_order || []).some((row) => row.path === relTarget || row.id === relTarget)
    snapshotMode = matchedOrder ? 'pre-event' : 'latest-fallback'
    snapshot = buildPreEventSnapshot(ledger, relTarget)
    if (!matchedOrder && naked) {
      process.stderr.write(`[prose-audit] warning: "${relTarget}" not found in ledger.prose_order; snapshot reflects full-work latest state.\n`)
    }
  }

  if (naked) {
    process.stdout.write(renderNakedFactTable(report, snapshot))
  } else {
    const { nakedFacts, ...compact } = report
    process.stdout.write(JSON.stringify({ ...compact, snapshotMode, preEventSnapshot: snapshot }, null, 2) + '\n')
  }
  return 0
}

const invoked = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (invoked) {
  main(process.argv.slice(2)).then((code) => process.exit(code))
}
