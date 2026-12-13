/**
 * Report and run-directory management.
 *
 * The report is HTML because a reviewer wants to scan it, and every byte of it is generated from
 * data the audited page produced: element text, console messages, URLs, page titles. That data is
 * untrusted — a page can print `<script>alert(1)</script>` into a console error — and the report
 * is opened in a browser that is also logged into whatever the person is logged into. So every
 * interpolated value goes through {@link escapeHtml}, and no attribute, event handler or external
 * resource is ever emitted.
 *
 * @module ux-audit/report
 */
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { Finding, Severity } from './driver.ts'

/** What one `ux_report` call supplies. */
export interface ReportInput {
  readonly runId: string
  /** Web/CDP carry a URL; native targets pass `null`, never an empty string. */
  readonly url: string | null
  readonly targetType: string
  readonly targetLabel: string
  readonly viewport: string
  readonly findings: readonly Finding[]
  readonly inconclusive: readonly { readonly probe: string; readonly reason: string; readonly count: number }[]
  readonly truncated: number
}

/** Where a report landed, and what it contains. */
export interface ReportOutput {
  readonly reportPath: string
  readonly findingsPath: string
  readonly shotsDir: string
  readonly counts: Readonly<Record<Severity, number>>
  readonly truncated: number
}

/**
 * Create a run's directory tree.
 *
 * @param runsRoot - the `runs/` directory of the data root.
 * @param runId - the run to create.
 * @returns the run root, its shots directory, and the runs root.
 */
export async function ensureRunDirs(runsRoot: string, runId: string): Promise<{
  runDir: string
  shotsDir: string
  root: string
}> {
  const runDir = join(runsRoot, runId)
  const shotsDir = join(runDir, 'shots')
  await mkdir(shotsDir, { recursive: true })
  return { runDir, shotsDir, root: runsRoot }
}

/**
 * Escape one value for HTML text and attribute contexts.
 *
 * @param value - untrusted text.
 * @returns the escaped text.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;')
}

/**
 * Render the target segment of the header.
 *
 * Web/CDP show the URL; a native target has no URL and shows its label (page application, window,
 * or device/package) instead — never an empty `·  ·` gap.
 *
 * @param input - the report input.
 * @returns escaped target markup fragment.
 */
function headerTarget(input: ReportInput): string {
  const url = input.url
  if (url === null || url === '') return escapeHtml(input.targetLabel)
  return url === input.targetLabel ? escapeHtml(url) : `${escapeHtml(input.targetLabel)} · ${escapeHtml(url)}`
}

/**
 * Render one finding as a list item.
 *
 * @param finding - the finding.
 * @returns HTML with every value escaped.
 */
function renderFinding(finding: Finding): string {
  const detail = Object.entries(finding.detail)
    .map(([key, value]) => `<dt>${escapeHtml(key)}</dt><dd>${escapeHtml(String(value))}</dd>`)
    .join('')
  const selector = finding.selector === undefined
    ? ''
    : `<dt>选择器</dt><dd><code>${escapeHtml(finding.selector)}</code></dd>`
  return `<li><div class="title">${escapeHtml(finding.title)}</div><dl><dt>探针</dt><dd><code>${
    escapeHtml(finding.probe)
  }</code></dd>${selector}${detail}</dl></li>`
}

/**
 * Render the report body.
 *
 * @param input - findings plus run identity.
 * @param counts - severity counts of the kept findings.
 * @returns a complete HTML document with no script and no external resource.
 */
function renderHtml(input: ReportInput, counts: Record<Severity, number>): string {
  const sections: string[] = []
  for (const severity of ['P0', 'P1'] as const) {
    const group = input.findings.filter((finding) => finding.severity === severity)
    if (group.length === 0) continue
    const rows = group.map((finding) => renderFinding(finding)).join('\n')
    sections.push(`<section><h2>${severity}（${group.length}）</h2><ol>${rows}</ol></section>`)
  }
  if (sections.length === 0) sections.push('<p class="clean">未发现可判定的问题。</p>')

  const inconclusive = input.inconclusive.length === 0
    ? ''
    : `<section><h2>未决项（${input.inconclusive.length}）</h2><ul>${
      input.inconclusive
        .map((item) => `<li><code>${escapeHtml(item.probe)}</code> ${escapeHtml(item.reason)}（${item.count} 项）</li>`)
        .join('')
    }</ul></section>`

  const truncated = input.truncated > 0
    ? `<p class="warn">已截断 ${input.truncated} 条超出上限的问题。</p>`
    : ''

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>UX 审计报告 ${escapeHtml(input.runId)}</title>
<style>
:root{color-scheme:light dark}
body{font:14px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;padding:32px;max-width:960px}
h1{font-size:20px;margin:0 0 4px}
h2{font-size:16px;margin:28px 0 8px}
.meta{color:#666;font-size:13px;margin:0 0 8px}
.warn{color:#a15c00;font-weight:600}
.clean{color:#0a7d33}
ol{padding-left:22px}
li{margin:0 0 14px}
.title{font-weight:600}
code{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;background:rgba(127,127,127,.14);padding:1px 5px;border-radius:4px}
dl{display:grid;grid-template-columns:max-content 1fr;gap:2px 12px;margin:6px 0 0;font-size:13px}
dt{color:#666}
dd{margin:0;word-break:break-word}
</style>
</head>
<body>
<h1>UX 审计报告</h1>
<p class="meta">运行 <code>${escapeHtml(input.runId)}</code> · 平台 ${escapeHtml(input.targetType)} · ${headerTarget(input)} · 视口 ${
    escapeHtml(input.viewport)
  }</p>
<p class="meta">P0 ${counts.P0} 条 · P1 ${counts.P1} 条</p>
${truncated}
${sections.join('\n')}
${inconclusive}
</body>
</html>
`
}

/**
 * Write `findings.json` and `report.html` for one run.
 *
 * @param runsRoot - the `runs/` directory of the data root.
 * @param input - the findings and the run they belong to.
 * @param maxFindings - how many findings the report may keep.
 * @returns the written paths and the severity counts actually reported.
 */
export async function writeReport(
  runsRoot: string,
  input: ReportInput,
  maxFindings: number,
): Promise<ReportOutput> {
  const { runDir, shotsDir } = await ensureRunDirs(runsRoot, input.runId)
  const kept = input.findings.slice(0, Math.max(1, maxFindings))
  const truncated = input.truncated + (input.findings.length - kept.length)
  const counts: Record<Severity, number> = { P0: 0, P1: 0 }
  for (const finding of kept) counts[finding.severity] += 1

  const findingsPath = join(runDir, 'findings.json')
  const reportPath = join(runDir, 'report.html')
  await writeFile(
    findingsPath,
    JSON.stringify({ ...input, findings: kept, truncated }, null, 2),
    'utf8',
  )
  await writeFile(reportPath, renderHtml({ ...input, findings: kept, truncated }, counts), 'utf8')
  return { reportPath, findingsPath, shotsDir, counts, truncated }
}

/**
 * Delete run directories older than the retention window.
 *
 * Called when a run opens, never on a timer: a pruning pass that fires while nobody is auditing
 * would be work with no audience, and the same pass at run start keeps the directory bounded by
 * use rather than by wall clock.
 *
 * @param runsRoot - the `runs/` directory of the data root.
 * @param retentionDays - days to keep; `0` disables pruning.
 * @param activeRunIds - the runs to spare; several runs can be open at once, and deleting one of
 *   them would remove the screenshots a live run is still writing into.
 * @returns the directories removed.
 */
export async function pruneRuns(
  runsRoot: string,
  retentionDays: number,
  activeRunIds: string | ReadonlySet<string>,
): Promise<string[]> {
  if (retentionDays <= 0) return []
  const spared = typeof activeRunIds === 'string' ? new Set([activeRunIds]) : activeRunIds
  let entries: string[]
  try {
    entries = await readdir(runsRoot)
  } catch {
    return []
  }
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000
  const removed: string[] = []
  for (const entry of entries) {
    if (spared.has(entry)) continue
    const path = join(runsRoot, entry)
    try {
      const info = await stat(path)
      if (!info.isDirectory()) continue
      if (info.mtimeMs >= cutoff) continue
      await rm(path, { recursive: true, force: true })
      removed.push(entry)
    } catch {
      // A directory removed by a concurrent prune is not a failure.
    }
  }
  return removed
}
