/**
 * The nine model-facing tools: schemas, instructions, handlers, and the session they drive.
 *
 * Every tool body runs inside `session.exclusive(runId, …)`, so an idle close can never tear a
 * driver down mid-operation, and two runs stay genuinely parallel instead of queueing behind each
 * other. A run is named explicitly whenever several are open; a call that omits `runId` while two
 * runs are live is an error rather than a guess, because acting on the wrong page is worse than
 * asking.
 *
 * Three rules the tool layer owns rather than leaves to a driver:
 *
 *  - **One result inlines at most {@link MAX_INLINE_IMAGES} images.** Every capture is still
 *    written to disk and the value carries its path, so nothing is lost when the cap is hit.
 *  - **The probe default is `driver.capabilities.probes`**, not the full name list: a driver runs
 *    the probes it can actually decide, and an explicitly requested probe it cannot decide lands
 *    in `inconclusive`, never a fabricated pass.
 *  - **A replay that missed anything failed.** `replayMisses` is never a footnote: an unrecorded
 *    request means the run was not the offline run it claimed to be.
 *
 * The factory shape (`createUxAuditTools(deps)`) is what makes the toolset testable without a
 * browser and reusable by both the worker and an end-to-end harness.
 *
 * @module ux-audit/mcp/tools
 */
import { writeFile } from 'node:fs/promises'
import { basename, extname, join, relative, resolve } from 'node:path'

import type { UxAuditConfig } from '../core/config.ts'
import type {
  ActionName,
  ActionResult,
  AuditDriver,
  CaptureResult,
  ColorScheme,
  DriverCallContext,
  DriverShotOptions,
  Finding,
  InconclusiveItem,
  OpenTarget,
  ProbeOptions,
  ProbeName,
  ProbeReport,
  TargetKind,
  ViewportRequest,
} from '../core/driver.ts'
import { ACTION_NAMES, PROBE_NAMES, STRESS_MODES } from '../core/driver.ts'
import { withCallBudget, throwIfAborted } from '../core/abort.ts'
import { formatToolErrorResult, UxAuditError } from '../core/errors.ts'
import { resolveViewport } from '../core/viewport.ts'
import type { FlowStep, StepOutcome } from '../core/flow.ts'
import { validateFlowSteps } from '../core/flow.ts'
import {
  interpolateFlow,
  loadFlowFile,
  discoverFlowFiles,
  type FlowDocument,
  type LoadedFlow,
} from '../core/flow-file.ts'
import {
  resolveNetworkConfig,
  validateHarPath,
  type HarSaveResult,
  type NetworkMode,
  type ReplayMiss,
} from '../core/har.ts'
import { expandHomePath, resolveAuditHome } from '../core/home.ts'
import { ensureRunDirs, pruneRuns, writeReport } from '../core/report.ts'
import { AuditSession, type AuditRun, type CloseOutcome } from '../core/session.ts'
import { MAX_INLINE_IMAGES } from '../core/shots.ts'
import { AndroidDriver } from '../drivers/android.ts'
import { IosDriver } from '../drivers/ios.ts'
import { PlaywrightDriver } from '../drivers/playwright.ts'
import type { CallToolResult, ContentBlock, McpTool } from './rpc.ts'

/** Why `desktop` is refused, and where the caller should go instead. */
export const DESKTOP_UNSUPPORTED =
  'ux_audit: 本插件不支持 targetType "desktop"。原生桌面审计请使用 orca-computer-use；'
  + '本服务器支持 web、cdp、android、ios 四端。'

/** The rules handed to the model when it loads this toolset. */
export const INSTRUCTIONS = [
  'Call ux_open first; it returns a runId and an element table. Default targetType is "web" (needs url); use "cdp", "android" or "ios" for other surfaces. Native desktop windows are outside this plugin: use orca-computer-use.',
  'Every ux_open creates a new isolated run with its own temporary browser profile; name the run with runId as soon as more than one is open, since a call that omits runId while several runs are live is an error.',
  'Pass profileName to reuse one persistent profile across runs (e.g. to keep a login); omit it to get a throwaway profile that is deleted when the run closes.',
  'Address elements by their index in that table, by visible text, or by screenshot pixel coordinates via x/y.',
  'ux_act refreshes the element table; indices from an older table may be stale. Use action "read" for structured read-only state (full text, attributes, scroll metrics) instead of evaluating JS.',
  'Probes the driver cannot decide come back under "inconclusive", never as a silent pass.',
  'ux_run_flow replays inline steps or a flowPath file; pass vars to fill {{placeholders}} in either form. ux_run_suite runs a directory of flow files as an isolated regression suite.',
  'networkMode "record" saves a sanitized HAR (cookies, tokens and credentials are stripped); networkMode "replay" serves the run from that HAR with no network at all, and any unrecorded request is reported in replayMisses as a failure.',
  'Screenshots are written under the run directory and returned inline as MCP image content blocks (at most 4 per result).',
  'Finish with ux_report, then ux_close to release the target.',
].join('\n')

/** A saved screenshot plus the bytes needed for the MCP image block. */
interface SavedShot {
  readonly path: string
  readonly mediaType: 'image/jpeg' | 'image/png'
  readonly bytes: number
  readonly width: number
  readonly height: number
  readonly data: Buffer
  /** Set when this shot is one band of a split full-page capture. */
  readonly segment?: { readonly index: number; readonly total: number; readonly top: number }
}

/** The metadata shape written into the JSON text block. */
interface ShotMeta {
  readonly path: string
  readonly mediaType: 'image/jpeg' | 'image/png'
  readonly bytes: number
  readonly width: number
  readonly height: number
  /** Carried through from {@link SavedShot.segment} so a caller can line shots up with bands. */
  readonly segment?: { readonly index: number; readonly total: number; readonly top: number }
}

/** What the status bar shows about the session. */
export type SessionState = {
  readonly active: boolean
  /** How many runs are live; the status bar shows the count once there is more than one. */
  readonly count: number
  readonly kind: TargetKind | null
  readonly runId: string | null
  readonly runs: readonly { readonly runId: string; readonly kind: TargetKind }[]
}

/** Services the toolset needs. */
export type UxAuditToolsDeps = {
  /** Live configuration accessor; re-read on every call so a Settings edit applies at once. */
  getConfig(): UxAuditConfig
  readonly logger: { info(message: string): void; warn(message: string): void }
  /** Called whenever a run opens or closes, so the worker can refresh its status bar item. */
  onSessionChange?(state: SessionState): void
  /** Test seam: build the driver for a target instead of the real platform drivers. */
  makeDriver?(target: OpenTarget): AuditDriver
}

/** The toolset one plugin instance owns. */
export type UxAuditTools = {
  readonly tools: readonly McpTool[]
  readonly instructions: string
  readonly session: AuditSession
  callTool(name: string, args: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<CallToolResult>
  /** Close one run, or every run when no id is given; used by `uxAudit.closeSession`. */
  closeSession(runId?: string): Promise<{
    closed: boolean
    runId: string
    closedRunIds: string[]
    /** Why a requested HAR was not written; the caller must not report a clean close. */
    harError?: string
  }>
  dispose(): Promise<void>
}

const TARGET_KINDS = ['web', 'cdp', 'desktop', 'android', 'ios'] as const
const VIEWPORT_NAMES = ['desktop', 'tablet', 'mobile'] as const
const DIRECTIONS = ['up', 'down', 'left', 'right'] as const
const SHOT_FORMATS = ['jpeg', 'png'] as const
const SHOT_SCREENSHOTS = ['viewport', 'full', 'none'] as const
const NETWORK_MODES = ['live', 'record', 'replay'] as const
const COLOR_SCHEMES = ['light', 'dark'] as const
/** The `ux_act` action surface: the driver actions plus the run-level viewport/colorScheme/goto controls. */
const ACT_ACTION_NAMES = [...ACTION_NAMES, 'viewport', 'colorScheme', 'goto'] as const

function enumValue<T extends string>(value: unknown, label: string, allowed: readonly T[]): T | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new Error(`ux_audit: ${label} must be one of ${allowed.join(', ')}; got "${String(value)}".`)
  }
  return value as T
}

function enumArg<T extends string>(args: Record<string, unknown>, key: string, allowed: readonly T[]): T | undefined {
  return enumValue(args[key], `"${key}"`, allowed)
}

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`ux_audit: "${key}" must be a string.`)
  return value === '' ? undefined : value
}

function stringValueArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`ux_audit: "${key}" must be a string.`)
  return value
}

function booleanArg(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new Error(`ux_audit: "${key}" must be a boolean.`)
  return value
}

function finiteNumberValue(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`ux_audit: ${label} must be a finite number.`)
  }
  return value
}

function numberArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key]
  return value === undefined ? undefined : finiteNumberValue(value, `"${key}"`)
}

function positiveIntegerValue(value: unknown, label: string): number {
  const number = finiteNumberValue(value, label)
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error(`ux_audit: ${label} must be a positive integer.`)
  }
  return number
}

function positiveIntegerArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key]
  return value === undefined ? undefined : positiveIntegerValue(value, `"${key}"`)
}

/** Read an optional integer argument restricted to `[min, max]`; invalid values are INVALID_ARGUMENT. */
function integerRangeArg(args: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  const value = args[key]
  if (value === undefined) return undefined
  const number = finiteNumberValue(value, `"${key}"`)
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new UxAuditError('INVALID_ARGUMENT', `ux_audit: "${key}" must be an integer between ${min} and ${max}.`)
  }
  return number
}

function nonNegativeIntegerArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key]
  if (value === undefined) return undefined
  const number = finiteNumberValue(value, `"${key}"`)
  if (!Number.isInteger(number) || number < 0) {
    throw new Error(`ux_audit: "${key}" must be a non-negative integer.`)
  }
  return number
}

/** Read the optional `settleMs` wait, validated to 0..10000. */
function settleMsArg(args: Record<string, unknown>): number | undefined {
  const value = args.settleMs
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 10000) {
    throw new Error('ux_audit: "settleMs" must be an integer between 0 and 10000.')
  }
  return value
}

/** Wait before a capture/action so a just-triggered transition can settle; the value is honoured in full (validated to 10s). */
async function settleDelay(ms: number | undefined, signal?: AbortSignal): Promise<void> {
  if (ms === undefined || ms <= 0) return
  if (signal === undefined) {
    await new Promise((resolve) => setTimeout(resolve, ms))
    return
  }
  // Interruptible: a cancelled request must not sit out the whole wait (up to 10s) before the call
  // returns. Reject with the signal's own reason so the structured error keeps ABORTED/TIMEOUT.
  const abortReason = (): UxAuditError => signal.reason instanceof UxAuditError
    ? signal.reason
    : new UxAuditError('ABORTED', 'ux_audit: aborted during settle', { stage: 'settle' })
  if (signal.aborted) throw abortReason()
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); resolve() }, ms)
    const onAbort = (): void => { cleanup(); reject(abortReason()) }
    const cleanup = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** The default per-call wall-clock budget that keeps a run under a 60s client timeout. */
export const DEFAULT_TIME_BUDGET_MS = 45000

/**
 * Read `timeBudgetMs`: a whole-millisecond wall-clock budget, `0` disabling it.
 *
 * The default of {@link DEFAULT_TIME_BUDGET_MS} is deliberately below 60s so a flow or suite
 * that outgrows the client's request timeout still returns its completed work as `partial`
 * instead of losing everything.
 */
function timeBudgetArg(args: Record<string, unknown>, defaultMs: number = DEFAULT_TIME_BUDGET_MS): number {
  const value = args.timeBudgetMs
  if (value === undefined) return defaultMs
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 600000) {
    throw new Error('ux_audit: "timeBudgetMs" must be an integer between 0 and 600000.')
  }
  return value
}

/** Read an optional array of non-empty strings (e.g. `include` / `exclude`). */
function stringListArg(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item === '')) {
    throw new UxAuditError('INVALID_ARGUMENT', `ux_audit: "${key}" must be an array of non-empty strings.`)
  }
  return value as string[]
}

/**
 * Zero-backtracking wildcard match for `*` (any run) and `?` (one character).
 *
 * The classic two-pointer algorithm: it advances a star only after a mismatch, so its cost is a
 * bounded polynomial and a pattern with many stars (e.g. `a*a*a*a*a*a*a*a*b`) can never blow the
 * event loop up the way a `.*`-per-star regular expression can.
 */
function wildcardMatch(pattern: string, text: string): boolean {
  let p = 0
  let t = 0
  let star = -1
  let mark = 0
  while (t < text.length) {
    const pc = pattern[p]
    if (pc !== undefined && (pc === '?' || pc === text[t])) {
      p += 1
      t += 1
    } else if (pc === '*') {
      star = p
      mark = t
      p += 1
    } else if (star !== -1) {
      p = star + 1
      mark += 1
      t = mark
    } else {
      return false
    }
  }
  while (pattern[p] === '*') p += 1
  return p === pattern.length
}

/**
 * Match one `include`/`exclude` pattern against the candidate strings for one flow file.
 *
 * A pattern with `*`/`?` is a glob against the relative path or file name; without wildcards it is
 * a case-insensitive substring of either. Only the relative path and the base name are matched —
 * never the absolute path — so a parent directory containing the pattern cannot select a flow.
 */
function flowPathMatches(pattern: string, targets: readonly string[]): boolean {
  const lowered = pattern.toLowerCase()
  if (lowered.includes('*') || lowered.includes('?')) {
    return targets.some((target) => wildcardMatch(lowered, target.toLowerCase()))
  }
  return targets.some((target) => target.toLowerCase().includes(lowered))
}

/** The relative path (POSIX-normalised) and base name a pattern is matched against. */
function flowMatchTargets(filePath: string, baseDir: string | undefined): string[] {
  const name = basename(filePath)
  if (baseDir === undefined) return [name]
  const rel = relative(baseDir, filePath).replace(/\\/gu, '/')
  return rel === name ? [name] : [rel, name]
}

/** Keep a flow when any include pattern matches (when given) and no exclude pattern matches. */
function selectFlows(
  paths: readonly string[],
  include: readonly string[] | undefined,
  exclude: readonly string[] | undefined,
  baseDir?: string,
): string[] {
  return paths.filter((path) => {
    const targets = flowMatchTargets(path, baseDir)
    if (exclude !== undefined && exclude.some((pattern) => flowPathMatches(pattern, targets))) return false
    if (include !== undefined && include.length > 0 && !include.some((pattern) => flowPathMatches(pattern, targets))) return false
    return true
  })
}

function stringArrayValue(value: unknown, label: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`ux_audit: ${label} must be an array of strings.`)
  }
  return value as string[]
}

function probeNamesValue(value: unknown, label: string): ProbeName[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error(`ux_audit: ${label} must be an array of probe names.`)
  const names: ProbeName[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !PROBE_NAMES.includes(item as ProbeName)) {
      throw new Error(`ux_audit: unknown probe "${String(item)}" in ${label}; use ${PROBE_NAMES.join(', ')}.`)
    }
    names.push(item as ProbeName)
  }
  return names
}

/**
 * Read the `vars` dictionary a flow expands against.
 *
 * Scalars are stringified rather than refused: a port number or a boolean flag is a normal thing
 * to template, while an object or an array has no meaningful textual form inside a URL or a label.
 *
 * @param value - the raw `vars` argument.
 * @returns the string dictionary.
 * @throws when a value cannot be rendered as text.
 */
function varsArg(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('ux_audit: "vars" must be an object of string values.')
  }
  const vars: Record<string, string> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === 'string') {
      vars[key] = item
      continue
    }
    if (typeof item === 'number' || typeof item === 'boolean') {
      vars[key] = String(item)
      continue
    }
    throw new Error(`ux_audit: flow variable "${key}" must be a string, number or boolean.`)
  }
  return vars
}

/** Build the {@link OpenTarget} from tool arguments. */
function openTargetOf(args: Record<string, unknown>): OpenTarget {
  const targetType = enumArg(args, 'targetType', TARGET_KINDS) ?? 'web'
  const built: Record<string, unknown> = { targetType }
  for (const key of ['url', 'cdpUrl', 'pageMatch', 'androidWebView', 'app', 'deviceId', 'appPackage', 'bundleId'] as const) {
    const value = stringArg(args, key)
    if (value !== undefined) built[key] = value
  }
  const windowId = numberArg(args, 'windowId')
  if (windowId !== undefined) built.windowId = windowId
  return built as OpenTarget
}

/**
 * Reduce a probe report to the shape the tool schema declares.
 *
 * @param report - the driver's report.
 * @returns findings, inconclusive items and severity counts.
 */
function summarise(report: ProbeReport, maxFindings: number): {
  findings: Finding[]
  inconclusive: InconclusiveItem[]
  truncated: number
  counts: Record<string, number>
} {
  const findings = report.findings.slice(0, maxFindings)
  // Counts stay over the full, untruncated report (the real totals), while `truncated` states how
  // many findings were cut for the wire so the two numbers never silently disagree.
  const counts: Record<string, number> = { P0: 0, P1: 0 }
  for (const finding of report.findings) counts[finding.severity] = (counts[finding.severity] ?? 0) + 1
  return {
    findings,
    inconclusive: report.inconclusive,
    truncated: report.truncated + (report.findings.length - findings.length),
    counts,
  }
}

/** Turn arbitrary evidence into the flat record the report renders. */
function normaliseEvidence(evidence: unknown): Record<string, string | number | boolean> {
  if (evidence === undefined || evidence === null) return {}
  if (typeof evidence !== 'object') return { evidence: String(evidence) }
  const detail: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(evidence as Record<string, unknown>)) {
    if (value === null || value === undefined) continue
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      detail[key] = value
      continue
    }
    detail[key] = JSON.stringify(value).slice(0, 200)
  }
  return detail
}

/** Make a step name safe for a file name. */
function slug(name: string): string {
  const cleaned = name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/gu, '')
  return (cleaned === '' ? 'step' : cleaned).slice(0, 32)
}

function shotMeta(shot: SavedShot): ShotMeta {
  return {
    path: shot.path,
    mediaType: shot.mediaType,
    bytes: shot.bytes,
    width: shot.width,
    height: shot.height,
    ...(shot.segment === undefined ? {} : { segment: shot.segment }),
  }
}

/** Build one MCP tool result: a JSON text block followed by image blocks. */
function content(value: unknown, inline: readonly SavedShot[]): CallToolResult {
  const blocks: ContentBlock[] = [{ type: 'text', text: JSON.stringify(value) }]
  for (const shot of inline) {
    blocks.push({ type: 'image', data: shot.data.toString('base64'), mimeType: shot.mediaType })
  }
  return { content: blocks }
}

/** Build one MCP tool error result (the frozen structured-error JSON contract). */
function toolError(error: unknown): CallToolResult {
  return formatToolErrorResult(error)
}

/** The message a replay that missed requests reports. */
function replayMissMessage(misses: readonly ReplayMiss[], harPath: string | undefined): string {
  const list = misses.map((miss) => `${miss.method} ${miss.url} (${miss.resourceType})`).join(', ')
  return `ux_audit: replay missed ${misses.length} request(s) not recorded in ${harPath ?? 'the HAR'}: ${list}. `
    + 'The run was not fully offline; re-record the HAR with networkMode: "record".'
}

/**
 * The tool schemas, advertised by `tools/list`.
 *
 * Every schema sets `additionalProperties: false`: a misspelled argument must be an error the
 * model can see, not a silently ignored field.
 */
export const MCP_TOOLS: readonly McpTool[] = [
  {
    name: 'ux_open',
    description:
      'Open a target for audit as a new isolated run. Default targetType "web" loads a URL in the audit browser (desktop '
      + '1440x900 / tablet 768x1024 / mobile 390x844). "cdp" attaches to a running Electron/Tauri/WebView2 app (cdpUrl) or '
      + 'an Android debug WebView (androidWebView). "android"/"ios" drive native devices. "desktop" is not available in '
      + 'this plugin; use orca-computer-use for native desktop windows. Every call returns a new runId, an element table '
      + 'you can address by index, and a screenshot.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        targetType: { type: 'string', enum: ['web', 'cdp', 'desktop', 'android', 'ios'], description: 'Platform to audit; defaults to "web".' },
        url: { type: 'string', description: 'Page URL. Required for "web"; optional navigation for "cdp".' },
        cdpUrl: { type: 'string', description: 'CDP endpoint for "cdp", e.g. http://127.0.0.1:9222. Loopback only.' },
        pageMatch: { type: 'string', description: 'Substring of page title/URL to pick among multiple CDP pages.' },
        androidWebView: { type: 'string', description: 'Android WebView socket name, or "auto", for a WebView CDP bridge.' },
        app: { type: 'string', description: 'Desktop app name or window title substring ("desktop").' },
        windowId: { type: 'integer', description: 'Desktop window id ("desktop").' },
        deviceId: { type: 'string', description: 'Android device serial ("android"); auto-selected if only one is online.' },
        appPackage: { type: 'string', description: 'Android package to launch ("android").' },
        bundleId: { type: 'string', description: 'iOS bundle id ("ios").' },
        viewport: { type: 'string', enum: ['desktop', 'tablet', 'mobile'], description: 'Viewport preset (web/cdp); defaults to the plugin setting.' },
        width: { type: 'integer', description: 'Explicit viewport width, overriding the preset.' },
        height: { type: 'integer', description: 'Explicit viewport height, overriding the preset.' },
        headed: { type: 'boolean', description: 'Show the browser window for this run (web/cdp).' },
        colorScheme: { type: 'string', enum: ['light', 'dark'], description: 'Emulated prefers-color-scheme for this run (web/cdp).' },
        profileName: {
          type: 'string',
          description: 'Reuse a named persistent profile under <dataDir>/profiles/<name>. Omit for a temporary profile that is deleted when the run closes.',
        },
        networkMode: {
          type: 'string',
          enum: ['live', 'record', 'replay'],
          description: 'Network behaviour for a "web" run: live, record into harPath (sanitized), or replay from harPath with no network.',
        },
        harPath: { type: 'string', description: 'HAR file for networkMode "record"/"replay"; plain .har only (not .zip).' },
        dumpTimeoutMs: { type: 'integer', minimum: 1, maximum: 60000, description: 'uiautomator dump 超时毫秒（Android），默认 12000。' },
        settleMs: { type: 'integer', minimum: 0, maximum: 10000, description: '打开后等待的毫秒数（0..10000），用于让页面稳定；默认 0。' },
        screenshot: { type: 'string', enum: [...SHOT_SCREENSHOTS], description: '首屏截图模式：viewport（默认）、full（整页）或 none（不截屏，返回 shots: []）。' },
        inlineImages: { type: 'boolean', description: '是否把截图内联为 base64 图片块；默认 true。false 时仍落盘并返回元数据。' },
        timeBudgetMs: { type: 'integer', minimum: 0, maximum: 600000, description: '整个调用的壁钟预算毫秒；默认 30000，0 表示不限制。' },
      },
    },
  },
  {
    name: 'ux_screenshot',
    description:
      'Capture the current target: the viewport, the whole scrollable surface, or one rectangular clip. '
      + 'Long web pages are split into bands so no image budget is exceeded. Native targets that cannot take '
      + 'a full-page or clip capture degrade to the current window/screen and say so in the note.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: { type: 'string', description: 'Run to capture; defaults to the only active run.' },
        fullPage: { type: 'boolean', description: 'Capture the whole scrollable surface instead of the viewport.' },
        x: { type: 'integer', description: 'Clip left edge in screenshot pixels.' },
        y: { type: 'integer', description: 'Clip top edge in screenshot pixels.' },
        width: { type: 'integer', description: 'Clip width in screenshot pixels.' },
        height: { type: 'integer', description: 'Clip height in screenshot pixels.' },
        scale: { type: 'number', description: 'Explicit scale; 1 keeps original pixels. Defaults to the long-edge setting.' },
        format: { type: 'string', enum: ['jpeg', 'png'], description: 'Encoder; defaults to jpeg.' },
        settleMs: { type: 'integer', minimum: 0, maximum: 10000, description: '截图前等待的毫秒数（0..10000），用于让页面稳定；默认 0。' },
        timeBudgetMs: { type: 'integer', minimum: 0, maximum: 600000, description: '整个调用的壁钟预算毫秒；默认 20000，0 表示不限制。' },
      },
    },
  },
  {
    name: 'ux_probe',
    description:
      'Run deterministic checks and return findings with measured values: overflow, truncation, overlap, contrast, '
      + 'focus, console, touch-target (mobile/tablet: interactive targets under 44px) and safe-area (Android WebView: '
      + 'controls inside the notch/gesture band). Contrast composites ancestor opacity and reports colours it cannot '
      + 'read (oklch(), color-mix()) as inconclusive instead of guessing. Omit `checks` to run exactly what the current '
      + 'driver can decide; a requested check the driver cannot decide is returned under `inconclusive`, not as a silent pass.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: { type: 'string', description: 'Run to probe; defaults to the only active run.' },
        checks: {
          type: 'array',
          items: { type: 'string', enum: [...PROBE_NAMES] },
          description: 'Which probes to run; omit to run the driver capability set.',
        },
        settleMs: { type: 'integer', minimum: 0, maximum: 10000, description: '探测前等待的毫秒数（0..10000），用于让页面稳定；默认 0。' },
        minTouchTargetCssPx: { type: 'integer', minimum: 1, description: 'touch-target 检查的最小 CSS 像素尺寸；默认按平台约定。' },
        minTouchTargetDp: { type: 'integer', minimum: 1, description: 'touch-target 检查的最小 dp（移动端）；默认按平台约定。' },
        refresh: { type: 'boolean', description: '探测前强制刷新元素树。' },
        maxFindings: { type: 'integer', minimum: 1, maximum: 10000, description: '返回的 findings 上限；默认取设置 maxFindings（200）。超出部分计入 truncated。' },
        timeBudgetMs: { type: 'integer', minimum: 0, maximum: 600000, description: '整个调用的壁钟预算毫秒；默认 25000，0 表示不限制。' },
      },
    },
  },
  {
    name: 'ux_act',
    description:
      'Perform one action on the target — click, fill, select an option, press a key, scroll, hover, hotkey, swipe, or read — '
      + 'then return the updated element table and a screenshot. Address the element by its index in the last element '
      + 'table, by visible text, or by screenshot pixel coordinates via x/y (click/hover, any platform). `scroll` without '
      + 'a target wheels the page at its centre; with x/y it wheels at that converted point; with a target it scrolls the '
      + 'element into view and wheels at its visible centre, so scrollable containers and non-scrolling onWheel overlays '
      + 'both receive a real wheel (a non-scrolling target is not an error). `read` returns structured read-only state for '
      + 'the target (or the document scroll root when omitted): full textContent/innerText capped with `truncated`, '
      + 'whitelisted attributes/state (password values redacted), scroll metrics incl. `distanceToBottom`, `rect`, '
      + '`visible` and `inViewport`; no JS expression evaluation. `settleMs` (0..10000) waits after the action before the '
      + 'element table is re-read; web/CDP also waits a bounded double-rAF frame so one-tick updates show up by default.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: { type: 'string', description: 'Run to act on; defaults to the only active run.' },
        action: { type: 'string', enum: [...ACT_ACTION_NAMES], description: 'The action to perform: click/fill/select/press/scroll/hover/hotkey/swipe/read, or the run-level viewport/colorScheme/goto (web/cdp only).' },
        target: { type: 'string', description: 'Element index from the last table, or visible text / CSS selector. Not used by press/hotkey/swipe-by-coordinates/page scroll. Omitted by read to read the document root.' },
        value: { type: 'string', description: 'Text for fill, option value or label for select, key name for press (e.g. Tab, Enter).' },
        key: { type: 'string', description: 'Key name for press, e.g. "Enter"; takes precedence over value.' },
        x: { type: 'integer', description: 'Screenshot pixel X (fallback addressing for click/swipe start, or the wheel point for scroll).' },
        y: { type: 'integer', description: 'Screenshot pixel Y (fallback addressing for click/swipe start, or the wheel point for scroll).' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'Direction for scroll (default down) / swipe (default up).' },
        amount: { type: 'integer', description: 'Pixels for scroll (default 400), or distance for swipe (default 300).' },
        keys: { type: 'array', items: { type: 'string' }, description: 'Key combo for hotkey, e.g. ["cmd","w"].' },
        durationMs: { type: 'integer', description: 'Swipe duration in milliseconds.' },
        optionIndex: { type: 'integer', minimum: 0, description: 'select 动作按位置选择选项时的下标（从 0 开始）。' },
        refresh: { type: 'boolean', description: '动作后强制刷新元素树。' },
        settleMs: { type: 'integer', minimum: 0, maximum: 10000, description: '动作后等待的毫秒数（0..10000），在重新读取元素表之前生效；默认 0。' },
        viewport: { type: 'string', enum: ['desktop', 'tablet', 'mobile'], description: 'action "viewport" 的预设视口；与 width/height 互斥。' },
        width: { type: 'integer', minimum: 1, maximum: 8192, description: 'action "viewport" 的显式宽度（1..8192），需与 height 同时提供。' },
        height: { type: 'integer', minimum: 1, maximum: 8192, description: 'action "viewport" 的显式高度（1..8192），需与 width 同时提供。' },
        colorScheme: { type: 'string', enum: ['light', 'dark'], description: 'action "colorScheme" 要切换的配色方案（web/cdp）。' },
        url: { type: 'string', description: 'action "goto" 要导航的目标地址（http/https/file/about:blank）。' },
        includeElements: { type: 'boolean', description: '是否读取并返回元素表；默认 true。false 时不读取，返回 elements: [] 与 elementsOmitted: true。' },
        screenshot: { type: 'string', enum: [...SHOT_SCREENSHOTS], description: '动作后截图模式：viewport（默认）、full 或 none（不截屏，返回 shots: []）。' },
        inlineImages: { type: 'boolean', description: '是否把截图内联为 base64 图片块；默认 true。' },
        timeBudgetMs: { type: 'integer', minimum: 0, maximum: 600000, description: '整个调用的壁钟预算毫秒；默认 20000，0 表示不限制。' },
      },
      required: ['action'],
    },
  },
  {
    name: 'ux_stress',
    description:
      'Stress one control and report what actually happened, without judging wording: rapid-click (submissions a '
      + 'burst produced and whether a loading/disabled state appeared), long-input (characters the field kept), '
      + 'empty-submit (whether an emptied required form reached the network), and rotate (mobile only: rotate the '
      + 'device and re-check layout). Undecidable dimensions come back under `inconclusive`.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: { type: 'string', description: 'Run to stress; defaults to the only active run.' },
        selector: { type: 'string', description: 'Element index or visible text of the control to stress. Not required for "rotate".' },
        mode: { type: 'string', enum: [...STRESS_MODES], description: 'Which stress to apply.' },
        times: { type: 'integer', description: 'Clicks for rapid-click; defaults to 10.' },
        length: { type: 'integer', description: 'Characters for long-input; defaults to 2000.' },
        screenshot: { type: 'string', enum: [...SHOT_SCREENSHOTS], description: '压测后截图模式：viewport（默认）、full 或 none（不截屏，返回 shots: []）。' },
        inlineImages: { type: 'boolean', description: '是否把截图内联为 base64 图片块；默认 true。' },
      },
      required: ['mode'],
    },
  },
  {
    name: 'ux_run_flow',
    description:
      'Replay a fixed sequence of steps against one run and collect per-step evidence, so the same flow can be run '
      + 'before and after a fix and the two probe results compared. Pass either inline `steps` (against an existing run) '
      + 'or a `flowPath` JSON file; without a runId a flow file gets its own isolated run that is closed at the end. '
      + '`vars` fills {{placeholders}} in either form. Every step screenshot is written to disk; only the last few are '
      + 'inlined. Stops at the first failure unless stopOnFailure is false. Steps support goto, viewport, colorScheme, '
      + 'click/fill/select/press/scroll/hover/hotkey/swipe/read, rotate, wait and assert; a read step carries its '
      + 'structured state on that step\'s `read` field.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: {
          type: 'string',
          description: 'Run to drive. With inline steps it defaults to the only active run; with flowPath and no runId a dedicated run is created and closed.',
        },
        targetType: { type: 'string', enum: ['web', 'cdp', 'desktop', 'android', 'ios'], description: 'Expected target type for inline steps; overrides the flow file header when a flowPath is used.' },
        steps: { type: 'array', items: { type: 'object' }, description: 'Inline steps: name, action, and the fields that action needs. Exactly one of steps/flowPath.' },
        flowPath: { type: 'string', description: 'Flow file path (~ allowed). Exactly one of steps/flowPath.' },
        vars: { type: 'object', description: 'Values for {{placeholder}} interpolation in either steps or the flow file.' },
        networkMode: {
          type: 'string',
          enum: ['live', 'record', 'replay'],
          description: 'Network mode for the run this call creates; defaults to the flow file networkPolicy. Not allowed with an existing runId.',
        },
        harPath: { type: 'string', description: 'HAR path, overriding the flow file harFile.' },
        profileName: { type: 'string', description: 'Named profile for the run this call creates; omit for an isolated temporary profile.' },
        headed: { type: 'boolean', description: 'Show the browser window for the run this call creates.' },
        stopOnFailure: { type: 'boolean', description: 'Stop at the first failed step; defaults to true.' },
        timeBudgetMs: {
          type: 'integer',
          minimum: 0,
          maximum: 600000,
          description: '整个调用（含建跑开销）的壁钟预算毫秒；默认 45000，0 表示不限制。触及预算时优雅收尾并返回 status "partial"、truncatedByTimeBudget 与 nextStepIndex，已完成步骤保留。',
        },
        fromStep: {
          type: 'integer',
          minimum: 0,
          description: '从第几步开始执行（0 起，默认 0）；与已有 runId 一起用于从 partial 的 nextStepIndex 续跑。',
        },
      },
    },
  },
  {
    name: 'ux_run_suite',
    description:
      'Run a regression suite of flow files. Each file gets its own isolated run (its own temporary profile, opened and '
      + 'closed in turn), and one failing file never stops the next. Files marked `skip: true` are reported as skipped. '
      + 'A file that declares networkPolicy "har-replay" replays its HAR offline; any request the HAR does not hold is '
      + 'reported in replayMisses and fails that file. Returns a per-file summary with no inline images. Prefer an explicit '
      + 'flowPaths list or an include filter for on-demand regressions; a large flowsDir is guarded by maxFlows (default 10).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        flowsDir: { type: 'string', description: 'Directory of *.json flow files, run in file-name order. Exactly one of flowsDir/flowPaths.' },
        flowPaths: { type: 'array', items: { type: 'string' }, description: 'Explicit ordered flow file paths. Exactly one of flowsDir/flowPaths.' },
        vars: { type: 'object', description: 'Values for {{placeholder}} interpolation in every flow file.' },
        networkMode: {
          type: 'string',
          enum: ['live', 'record', 'replay'],
          description: 'Override the network mode for every flow; defaults to each file networkPolicy.',
        },
        profileName: { type: 'string', description: 'Named profile reused by each file in turn (the lock is released between files).' },
        headed: { type: 'boolean', description: 'Show the browser window; defaults to the plugin setting.' },
        stopOnFailure: { type: 'boolean', description: 'Stop a single file at its first failed step; other files still run.' },
        timeBudgetMs: {
          type: 'integer',
          minimum: 0,
          maximum: 600000,
          description: '整个套件的壁钟预算毫秒；默认 45000，0 表示不限制。按文件边界检查：时间不足则不启动下一个文件，未启动文件列入 remainingFlows，返回 status "partial"。',
        },
        fromFlow: {
          type: ['integer', 'string'],
          description: '从哪个文件开始（0 起索引或文件名，默认 0）；用于从 partial 的 nextFlowIndex 继续。',
        },
        include: { type: 'array', items: { type: 'string' }, description: '只保留相对路径/文件名命中任一者（大小写不敏感子串或简易 * / ? glob）。' },
        exclude: { type: 'array', items: { type: 'string' }, description: '剔除相对路径/文件名命中任一者；优先级高于 include。' },
        maxFlows: { type: 'integer', minimum: 1, maximum: 200, description: 'flowsDir 发现后最多执行的剧本数，默认 10；超过时直接报错而非误跑。flowPaths 仅当调用方显式传值时才对其校验。' },
      },
    },
  },
  {
    name: 'ux_report',
    description:
      'Write a graded (P0/P1) HTML report plus findings.json for the current run and return the absolute local '
      + 'paths. Pass the findings you want recorded; the report escapes everything. The header names the platform, '
      + 'target and viewport.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: { type: 'string', description: 'Run to report on; defaults to the only active run.' },
        findings: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              severity: { type: 'string', enum: ['P0', 'P1'] },
              title: { type: 'string' },
              probe: { type: 'string' },
              selector: { type: 'string' },
              evidence: { type: 'object' },
            },
            required: ['severity', 'title'],
          },
          description: 'Array of {severity, title, evidence, probe?, selector?}. Pass probe through from ux_probe so the report names the check that found the issue; it defaults to "report" when omitted.',
        },
        inconclusive: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              probe: { type: 'string' },
              reason: { type: 'string' },
              count: { type: 'integer' },
              title: { type: 'string' },
              selector: { type: 'string' },
              note: { type: 'string' },
            },
            required: ['probe', 'reason', 'count'],
          },
          description: 'Array of {probe, reason, count} for checks that could not decide; title/selector/note are optional context.',
        },
      },
      required: ['findings'],
    },
  },
  {
    name: 'ux_close',
    description:
      'Close one audit run and release its resources (browser profile lock / CDP attach / adb forward / logcat), or '
      + 'every run with all: true. A run whose networkMode was "record" writes its sanitized HAR on close. Call this '
      + 'when an audit is finished; an idle run also closes itself after the configured idle timeout.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: { type: 'string', description: 'Run to close; defaults to the only active run.' },
        all: { type: 'boolean', description: 'Close every active run; defaults to false.' },
      },
    },
  },
]

/** How one flow ended: a complete pass, a real failure, or a budget/abort truncation. */
type FlowStatus = 'passed' | 'failed' | 'partial'

/** What one executed flow produced, before it is turned into a tool result. */
type FlowOutcome = {
  readonly outcomes: StepOutcome[]
  readonly findings: Finding[]
  readonly inconclusive: InconclusiveItem[]
  readonly saved: SavedShot[]
  readonly failedAt: number
  readonly status: FlowStatus
  /** True only when the wall-clock budget stopped the loop before the last step. */
  readonly truncatedByTimeBudget: boolean
  /** True when an external abort (client cancel) stopped the loop before the last step. */
  readonly aborted: boolean
  /** The 0-based step to resume from; null when the flow ran to completion. */
  readonly nextStepIndex: number | null
  readonly truncationReason?: string
}

/** One entry of a `ux_run_suite` result. */
type SuiteFlowResult = {
  readonly flowPath: string
  readonly name: string
  readonly status: 'passed' | 'failed' | 'skipped' | 'partial'
  readonly durationMs: number
  readonly runId: string | null
  readonly networkMode: NetworkMode | null
  readonly harPath: string | null
  readonly harSaved: HarSaveResult | null
  readonly failedStep: { readonly index: number; readonly name: string; readonly reason: string } | null
  readonly error: string | null
  readonly replayMisses: readonly ReplayMiss[]
  readonly shotPaths: string[]
  readonly findings: Finding[]
  readonly inconclusive: InconclusiveItem[]
  readonly counts: Record<string, number>
  /** Present and true when this file's own flow budget left it unfinished. */
  readonly truncatedByTimeBudget?: boolean
  /** Present and true when an external abort left this file unfinished. */
  readonly aborted?: boolean
  readonly nextStepIndex?: number | null
  /** Where the partial results were written, when a partial file was persisted. */
  readonly partialPath?: string
  /** Why the element tree could not be read, when it could not. */
  readonly treeError?: string
  /** Why a requested HAR was not written, when it was not. */
  readonly harError?: string
  /** 0-based index of the first failing step, retained even when a later budget made the file partial. */
  readonly failedAt?: number
}

/**
 * Build the toolset for one plugin instance.
 *
 * @param deps - live configuration, logger, status callback and an optional driver factory.
 * @returns the tools, the session behind them, and the two lifecycle helpers.
 */
export function createUxAuditTools(deps: UxAuditToolsDeps): UxAuditTools {
  const config = (): UxAuditConfig => deps.getConfig()
  const logger = deps.logger
  const runsRoot = (): string => resolveAuditHome(config()).runsRoot

  const makeDriver = (target: OpenTarget): AuditDriver => {
    if (deps.makeDriver !== undefined) return deps.makeDriver(target)
    if (target.targetType === 'web' || target.targetType === 'cdp') {
      return new PlaywrightDriver({ kind: target.targetType, config, logger })
    }
    if (target.targetType === 'android') return new AndroidDriver({ config, logger })
    if (target.targetType === 'ios') return new IosDriver({ config, logger })
    throw new Error(DESKTOP_UNSUPPORTED)
  }

  const session = new AuditSession(config, logger, makeDriver, { onClose: () => notifySession() })

  function notifySession(): void {
    const runs = session.list()
    deps.onSessionChange?.({
      active: runs.length > 0,
      count: runs.length,
      kind: runs.length === 1 ? runs[0]?.driver.kind ?? null : null,
      runId: runs.length === 1 ? runs[0]?.runId ?? null : null,
      runs: runs.map((run) => ({ runId: run.runId, kind: run.driver.kind })),
    })
  }

  function callContext(signal: AbortSignal | undefined): DriverCallContext {
    return { signal: signal ?? new AbortController().signal }
  }

  /** The ids of every live run, so pruning spares all of them. */
  function activeRunIds(): Set<string> {
    return new Set(session.list().map((run) => run.runId))
  }

  /** Save one captured shot to the run directory. */
  async function saveShot(
    run: AuditRun,
    shot: {
      data: Buffer
      mediaType: 'image/jpeg' | 'image/png'
      width: number
      height: number
      segment?: { index: number; total: number; top: number }
    },
    label: string,
  ): Promise<SavedShot> {
    const { shotsDir } = await ensureRunDirs(runsRoot(), run.runId)
    const extension = shot.mediaType === 'image/png' ? 'png' : 'jpg'
    const suffix = shot.segment === undefined ? '' : `-seg${shot.segment.index}of${shot.segment.total}`
    const path = join(shotsDir, `${label}${suffix}.${extension}`)
    await writeFile(path, shot.data)
    return {
      path,
      mediaType: shot.mediaType,
      bytes: shot.data.length,
      width: shot.width,
      height: shot.height,
      data: shot.data,
      ...(shot.segment === undefined ? {} : { segment: shot.segment }),
    }
  }

  /**
   * Derive the full-page band plan the caller saw, from the segment metadata the driver returned.
   *
   * Each band's height is the CSS distance to the next band's top (or the page bottom for the
   * last), so the numbers stay in page coordinates even though each image is scaled on capture.
   */
  function bandsOf(captured: CaptureResult): { top: number; height: number }[] {
    const segments = captured.shots
      .map((shot) => shot.segment)
      .filter((segment): segment is NonNullable<typeof segment> => segment !== undefined)
    // A full-page capture that fits in one band carries a single band spanning the page; fake or
    // native drivers that omit segment metadata still get the complete band plan.
    if (segments.length === 0) return [{ top: 0, height: Math.max(1, captured.pageHeight) }]
    return segments.map((segment, index) => {
      const next = segments[index + 1]
      const height = next === undefined
        ? Math.max(1, captured.pageHeight - segment.top)
        : Math.max(1, next.top - segment.top)
      return { top: segment.top, height }
    })
  }

  /** Capture the target and save every band, then align coordinate spaces. */
  async function captureRun(
    run: AuditRun,
    label: string,
    call: DriverCallContext,
    fullPage = false,
  ): Promise<SavedShot[]> {
    const options: DriverShotOptions = { fullPage, targetLongEdge: config().targetLongEdge }
    const captured = await run.driver.screenshot(options, call)
    const seq = String((run.shotSeq += 1)).padStart(3, '0')
    const saved = await Promise.all(
      captured.shots.map((shot, index) => saveShot(run, shot, `${seq}-${label}-${index + 1}`)),
    )
    const first = saved[0]
    // Only a plain viewport capture establishes the coordinate frame; a full-page band is a
    // different geometry and must not move it.
    if (first !== undefined && !fullPage) run.driver.syncShotFrame?.(first.width, first.height)
    return saved
  }

  /** Decide which captured shots travel inline, and say what happened to the rest. */
  function routeShots(saved: readonly SavedShot[]): { inline: SavedShot[]; note: string } {
    if (saved.length === 0) return { inline: [], note: '' }
    const paths = saved.map((shot) => shot.path).join(', ')
    const inline = saved.slice(0, MAX_INLINE_IMAGES)
    const note = saved.length > inline.length
      ? `只内联了前 ${inline.length} 张截图；其余已落盘：${paths}`
      : `截图已落盘：${paths}`
    return { inline, note }
  }

  /** `ux_open`. */
  async function openTool(args: Record<string, unknown>, outerCall: DriverCallContext): Promise<CallToolResult> {
    const budgetMs = timeBudgetArg(args, 30000)
    return withCallBudget(outerCall.signal, budgetMs, 'ux_open', async (signal) => {
      const call = callContext(signal)
      const width = positiveIntegerArg(args, 'width')
      const height = positiveIntegerArg(args, 'height')
      if ((width === undefined) !== (height === undefined)) {
        throw new Error('ux_audit: ux_open needs both "width" and "height" together, or neither.')
      }
      const preset = enumArg(args, 'viewport', VIEWPORT_NAMES) ?? config().defaultViewport
      const headed = booleanArg(args, 'headed') ?? config().headed
      const colorScheme = enumArg(args, 'colorScheme', COLOR_SCHEMES)
      const profileName = stringArg(args, 'profileName')
      const networkMode = enumArg(args, 'networkMode', NETWORK_MODES) ?? 'live'
      const requestedHarPath = stringArg(args, 'harPath')
      // Normalised here exactly as `resolveNetworkConfig` does for ux_run_flow/ux_run_suite, so the
      // path reported back to the caller is the absolute one that was actually used.
      const harPath = requestedHarPath === undefined ? undefined : validateHarPath(requestedHarPath)
      const dumpTimeoutMs = positiveIntegerArg(args, 'dumpTimeoutMs')
      const settleMs = settleMsArg(args)
      const screenshot = enumArg(args, 'screenshot', SHOT_SCREENSHOTS) ?? 'viewport'
      const inlineImages = booleanArg(args, 'inlineImages') ?? true
      const requested: ViewportRequest = width !== undefined && height !== undefined ? { width, height } : preset
      const target = openTargetOf(args)
      if (target.targetType === 'desktop') throw new Error(DESKTOP_UNSUPPORTED)
      if (target.targetType !== 'web' && networkMode !== 'live') {
        throw new Error(
          `ux_audit: networkMode "${networkMode}" is only supported for targetType "web"; `
          + `"${target.targetType}" runs cannot record or replay a HAR.`,
        )
      }
      if (networkMode !== 'live' && harPath === undefined) {
        throw new Error(`ux_audit: networkMode "${networkMode}" needs a harPath.`)
      }

      const run = await session.open(target, {
        viewport: requested,
        headed,
        targetLongEdge: config().targetLongEdge,
        ...(colorScheme === undefined ? {} : { colorScheme }),
        ...(profileName === undefined ? {} : { profileName }),
        networkMode,
        ...(harPath === undefined ? {} : { harPath }),
        ...(dumpTimeoutMs === undefined ? {} : { dumpTimeoutMs }),
      }, call)
      notifySession()
      // The caller may have given up while the run was being created. `session.open` already keeps
      // such a run out of `slots`, but a cancel that lands right after it returns would still leave
      // an orphan, so close it here before doing anything else.
      if (signal.aborted) {
        await session.close('dispose', run.runId).catch(() => {})
        notifySession()
        throwIfAborted(signal, 'ux_open')
      }
      try {
        await pruneRuns(runsRoot(), config().runRetentionDays, activeRunIds())
        // Settle inside the exclusive section so the idle timer is paused during the wait.
        const saved = await session.exclusive(run.runId, async (active) => {
          await settleDelay(settleMs, call.signal)
          if (screenshot === 'none') {
            // Calibration #2: skipping the first capture must still seed the coordinate frame, or a
            // later x/y action would reuse a stale (or missing) frame.
            if ((active.driver.kind === 'web' || active.driver.kind === 'cdp') && active.driver.syncShotFrame !== undefined) {
              const resolved = resolveViewport(requested)
              active.driver.syncShotFrame(resolved.width, resolved.height)
            }
            return []
          }
          return captureRun(active, 'open', call, screenshot === 'full')
        })
        const routed = routeShots(saved)
        const descriptor = run.target
        const value = {
          runId: run.runId,
          targetType: run.driver.kind,
          targetLabel: descriptor.targetLabel,
          capabilities: run.driver.capabilities,
          title: descriptor.title,
          url: descriptor.url,
          viewport: descriptor.viewport,
          docWidth: descriptor.docWidth,
          docHeight: descriptor.docHeight,
          overflowX: descriptor.overflowX,
          ...(colorScheme === undefined ? {} : { colorScheme }),
          profileMode: profileName === undefined ? 'ephemeral' : 'named',
          ...(profileName === undefined ? {} : { profileName }),
          networkMode,
          ...(harPath === undefined ? {} : { harPath }),
          elements: run.elements,
          elementsTruncated: run.tree.truncated,
          ...(run.tree.stale === undefined ? {} : { stale: run.tree.stale }),
          ...(run.tree.dumpMs === undefined ? {} : { dumpMs: run.tree.dumpMs }),
          ...(run.tree.treeSparse === undefined ? {} : { treeSparse: run.tree.treeSparse }),
          ...(run.tree.treeError === undefined ? {} : { treeError: run.tree.treeError }),
          shots: routed.inline.map(shotMeta),
          shotPaths: saved.map((shot) => shot.path),
          note: routed.note,
        }
        if (signal.aborted) {
          await session.close('dispose', run.runId).catch(() => {})
          notifySession()
          throwIfAborted(signal, 'ux_open')
        }
        return content(value, inlineImages ? routed.inline : [])
      } catch (error) {
        // The run is registered, but the caller never received its runId because a later init step
        // (settle, first capture, element read) failed or was cancelled. Close exactly the run this
        // open created so no orphaned live session (browser, profile lock, HAR) is left behind.
        await session.close('dispose', run.runId).catch(() => {})
        notifySession()
        throw error
      }
    })
  }

  /** `ux_screenshot`. */
  async function screenshotTool(args: Record<string, unknown>, outerCall: DriverCallContext): Promise<CallToolResult> {
    const budgetMs = timeBudgetArg(args, 20000)
    return withCallBudget(outerCall.signal, budgetMs, 'ux_screenshot', async (signal) => {
      const call = callContext(signal)
      const runId = stringArg(args, 'runId')
      const x = numberArg(args, 'x')
      const y = numberArg(args, 'y')
      const width = positiveIntegerArg(args, 'width')
      const height = positiveIntegerArg(args, 'height')
      const scale = numberArg(args, 'scale')
      const format = enumArg(args, 'format', SHOT_FORMATS)
      const fullPage = booleanArg(args, 'fullPage') ?? false
      const settleMs = settleMsArg(args)
      const clipParts = [x, y, width, height].filter((value) => value !== undefined).length
      if (clipParts !== 0 && clipParts !== 4) {
        throw new Error('ux_audit: ux_screenshot needs all of "x", "y", "width" and "height" for a clip, or none.')
      }
      const clip = x !== undefined && y !== undefined && width !== undefined && height !== undefined
        ? { x, y, width, height }
        : undefined

      const { captured, saved } = await session.exclusive(runId, async (active) => {
        const options: DriverShotOptions = {
          fullPage,
          ...(clip === undefined ? {} : { clip }),
          ...(scale === undefined ? {} : { scale }),
          ...(format === undefined ? {} : { format }),
          targetLongEdge: config().targetLongEdge,
        }
        await settleDelay(settleMs, call.signal)
        const result = await active.driver.screenshot(options, call)
        const seq = String((active.shotSeq += 1)).padStart(3, '0')
        const shots = await Promise.all(
          result.shots.map((shot, index) => saveShot(active, shot, `${seq}-shot-${index + 1}`)),
        )
        const first = shots[0]
        // A clip or full-page shot is a different geometry; only a plain viewport capture may move
        // the coordinate frame (see the driver's syncShotFrame contract).
        if (first !== undefined && fullPage !== true && clip === undefined) {
          active.driver.syncShotFrame?.(first.width, first.height)
        }
        return { captured: result, saved: shots }
      })

      const routed = routeShots(saved)
      const bands = fullPage ? bandsOf(captured) : undefined
      const value = {
        pageWidth: captured.pageWidth,
        pageHeight: captured.pageHeight,
        scale: Number(captured.scale.toFixed(3)),
        split: captured.split,
        ...(clip === undefined ? {} : { clip }),
        ...(bands === undefined ? {} : { bands }),
        shots: routed.inline.map(shotMeta),
        note: routed.note,
      }
      return content(value, routed.inline)
    })
  }

  /** `ux_probe`. */
  async function probeTool(args: Record<string, unknown>, outerCall: DriverCallContext): Promise<CallToolResult> {
    const budgetMs = timeBudgetArg(args, 25000)
    return withCallBudget(outerCall.signal, budgetMs, 'ux_probe', async (signal) => {
      const call = callContext(signal)
      const runId = stringArg(args, 'runId')
      const requested = probeNamesValue(args.checks, '"checks"')
      const settleMs = settleMsArg(args)
      const minTouchTargetCssPx = positiveIntegerArg(args, 'minTouchTargetCssPx')
      const minTouchTargetDp = positiveIntegerArg(args, 'minTouchTargetDp')
      const refresh = booleanArg(args, 'refresh')
      const maxFindings = integerRangeArg(args, 'maxFindings', 1, 10000) ?? config().maxFindings
      const report = await session.exclusive(runId, async (run) => {
        // Settle inside the exclusive section so the idle timer is paused during the wait.
        await settleDelay(settleMs, call.signal)
        const checks: readonly ProbeName[] = requested === undefined || requested.length === 0
          ? run.driver.capabilities.probes
          : requested
        const probeOptions: ProbeOptions = {
          ...(minTouchTargetCssPx === undefined ? {} : { minTouchTargetCssPx }),
          ...(minTouchTargetDp === undefined ? {} : { minTouchTargetDp }),
          ...(refresh === true ? { refresh: true } : {}),
        }
        return run.driver.probe(checks, call, probeOptions)
      })
      return content(summarise(report, maxFindings), [])
    })
  }

  /** `ux_act`. */
  async function actTool(args: Record<string, unknown>, outerCall: DriverCallContext): Promise<CallToolResult> {
    const budgetMs = timeBudgetArg(args, 20000)
    return withCallBudget(outerCall.signal, budgetMs, 'ux_act', async (signal) => {
      const call = callContext(signal)
      const runId = stringArg(args, 'runId')
      const action = enumArg(args, 'action', ACT_ACTION_NAMES)
      if (action === undefined) throw new Error('ux_audit: ux_act needs an action.')
      const target = stringArg(args, 'target')
      const valueArg = stringValueArg(args, 'value')
      const key = stringArg(args, 'key')
      const x = numberArg(args, 'x')
      const y = numberArg(args, 'y')
      const direction = enumArg(args, 'direction', DIRECTIONS)
      const amount = numberArg(args, 'amount')
      const durationMs = numberArg(args, 'durationMs')
      const keys = stringArrayValue(args.keys, '"keys"')
      const optionIndex = nonNegativeIntegerArg(args, 'optionIndex')
      const refresh = booleanArg(args, 'refresh')
      const settleMs = settleMsArg(args)
      const viewportPreset = enumArg(args, 'viewport', VIEWPORT_NAMES)
      const width = integerRangeArg(args, 'width', 1, 8192)
      const height = integerRangeArg(args, 'height', 1, 8192)
      const colorSchemeArg = enumArg(args, 'colorScheme', COLOR_SCHEMES)
      const urlArg = stringValueArg(args, 'url')
      const includeElements = booleanArg(args, 'includeElements') ?? true
      const screenshot = enumArg(args, 'screenshot', SHOT_SCREENSHOTS) ?? 'viewport'
      const inlineImages = booleanArg(args, 'inlineImages') ?? true

      const isViewportAction = action === 'viewport'
      const isColorSchemeAction = action === 'colorScheme'
      const isGotoAction = action === 'goto'
      const isSpecial = isViewportAction || isColorSchemeAction || isGotoAction

      let viewportRequest: ViewportRequest | undefined
      if (isViewportAction) {
        const hasPreset = viewportPreset !== undefined
        const hasWidth = width !== undefined
        const hasHeight = height !== undefined
        if (hasWidth !== hasHeight) {
          throw new UxAuditError('INVALID_ARGUMENT', 'ux_audit: action "viewport" needs both "width" and "height", or neither.')
        }
        if (hasPreset && (hasWidth || hasHeight)) {
          throw new UxAuditError('INVALID_ARGUMENT', 'ux_audit: action "viewport" accepts a "viewport" preset or explicit "width"/"height", not both.')
        }
        if (hasPreset) viewportRequest = viewportPreset
        else if (hasWidth && hasHeight) viewportRequest = { width: width as number, height: height as number }
        else throw new UxAuditError('INVALID_ARGUMENT', 'ux_audit: action "viewport" needs a "viewport" preset or both "width" and "height".')
      } else if (viewportPreset !== undefined || width !== undefined || height !== undefined) {
        throw new UxAuditError('INVALID_ARGUMENT', 'ux_audit: "viewport"/"width"/"height" are only valid for action "viewport".')
      }

      let colorScheme: ColorScheme | undefined
      if (isColorSchemeAction) {
        if (colorSchemeArg === undefined) {
          throw new UxAuditError('INVALID_ARGUMENT', 'ux_audit: action "colorScheme" needs a "colorScheme" value (light or dark).')
        }
        colorScheme = colorSchemeArg
      } else if (colorSchemeArg !== undefined) {
        throw new UxAuditError('INVALID_ARGUMENT', 'ux_audit: "colorScheme" is only valid for action "colorScheme".')
      }

      let gotoUrl: string | undefined
      if (isGotoAction) {
        if (urlArg === undefined || urlArg === '') {
          throw new UxAuditError('INVALID_ARGUMENT', 'ux_audit: action "goto" needs a non-empty "url".')
        }
        let parsed: URL
        try {
          parsed = new URL(urlArg)
        } catch {
          throw new UxAuditError('INVALID_ARGUMENT', `ux_audit: action "goto" needs a valid "url"; got "${urlArg}".`)
        }
        const isAboutBlank = parsed.protocol === 'about:' && parsed.pathname === 'blank'
        const allowed = parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'file:' || isAboutBlank
        if (!allowed) {
          throw new UxAuditError('INVALID_ARGUMENT', `ux_audit: action "goto" only supports http/https/file/about:blank URLs; got "${parsed.protocol}".`)
        }
        gotoUrl = urlArg
      } else if (urlArg !== undefined) {
        throw new UxAuditError('INVALID_ARGUMENT', 'ux_audit: "url" is only valid for action "goto".')
      }

      const { result, run, saved } = await session.exclusive(runId, async (active) => {
        let outcome: ActionResult | undefined
        if (isSpecial) {
          const kind = active.driver.kind
          if (kind !== 'web' && kind !== 'cdp') {
            throw new UxAuditError(
              'UNSUPPORTED_CAPABILITY',
              `ux_audit: action "${action}" is only supported for targetType "web" or "cdp"; "${kind}" cannot do that.`,
              { hint: '仅 Web/CDP 目标支持该动作。' },
            )
          }
          if (isGotoAction) {
            if (active.driver.goto === undefined) {
              throw new UxAuditError('UNSUPPORTED_CAPABILITY', `ux_audit: target "${kind}" does not support action "goto".`, { hint: '仅 Web/CDP 目标支持该动作。' })
            }
            await active.driver.goto(gotoUrl as string, call)
            outcome = { target: gotoUrl as string, changed: true }
          } else if (isViewportAction) {
            if (active.driver.setViewport === undefined) {
              throw new UxAuditError('UNSUPPORTED_CAPABILITY', `ux_audit: target "${kind}" does not support action "viewport".`, { hint: '仅 Web/CDP 目标支持该动作。' })
            }
            await active.driver.setViewport(viewportRequest as ViewportRequest, call)
            if (screenshot === 'none' && active.driver.syncShotFrame !== undefined) {
              const resolved = resolveViewport(viewportRequest as ViewportRequest)
              active.driver.syncShotFrame(resolved.width, resolved.height)
            }
            outcome = { target: typeof viewportRequest === 'string' ? viewportRequest : `${width}x${height}`, changed: true }
          } else {
            if (active.driver.setColorScheme === undefined) {
              throw new UxAuditError('UNSUPPORTED_CAPABILITY', `ux_audit: target "${kind}" does not support action "colorScheme".`, { hint: '仅 Web/CDP 目标支持该动作。' })
            }
            await active.driver.setColorScheme(colorScheme as ColorScheme, call)
            outcome = { target: colorScheme as ColorScheme, changed: true }
          }
        } else {
          outcome = await active.driver.act({
            action: action as ActionName,
            ...(target === undefined ? {} : { target }),
            ...(valueArg === undefined ? {} : { value: valueArg }),
            ...(key === undefined ? {} : { key }),
            ...(x === undefined ? {} : { x }),
            ...(y === undefined ? {} : { y }),
            ...(direction === undefined ? {} : { direction }),
            ...(amount === undefined ? {} : { amount }),
            ...(keys === undefined ? {} : { keys }),
            ...(durationMs === undefined ? {} : { durationMs }),
            ...(optionIndex === undefined ? {} : { optionIndex }),
            ...(refresh === true ? { refresh: true } : {}),
          }, active.elements, call)
        }
        // Settle after the action and before the element-table sample, so a one-tick DOM/scroll
        // update is in the current snapshot instead of one beat behind.
        await settleDelay(settleMs, call.signal)
        if (includeElements) {
          const snapshot = await active.driver.readElements(call, { refresh: refresh === true })
          active.elements = snapshot.elements
          active.tree = snapshot
        }
        active.target = active.driver.describeTarget()
        const shots = screenshot === 'none' ? [] : await captureRun(active, `act-${action}`, call, screenshot === 'full')
        return { result: outcome, run: active, saved: shots }
      })
      const routed = routeShots(saved)
      const value = {
        runId: run.runId,
        target: result?.target ?? '',
        changed: result?.changed ?? true,
        url: run.target.url,
        elements: includeElements ? run.elements : [],
        elementsTruncated: includeElements ? run.tree.truncated : false,
        ...(includeElements ? {} : { elementsOmitted: true, truncated: false }),
        ...(result?.observation === undefined ? {} : { observation: result.observation }),
        ...(result?.read === undefined ? {} : { read: result.read }),
        ...(includeElements && run.tree.stale !== undefined ? { stale: run.tree.stale } : {}),
        ...(includeElements && run.tree.dumpMs !== undefined ? { dumpMs: run.tree.dumpMs } : {}),
        ...(includeElements && run.tree.treeSparse !== undefined ? { treeSparse: run.tree.treeSparse } : {}),
        ...(includeElements && run.tree.treeError !== undefined ? { treeError: run.tree.treeError } : {}),
        shots: routed.inline.map(shotMeta),
        shotPaths: saved.map((shot) => shot.path),
        note: routed.note,
      }
      return content(value, inlineImages ? routed.inline : [])
    })
  }

  /** `ux_stress`. */
  async function stressTool(args: Record<string, unknown>, call: DriverCallContext): Promise<CallToolResult> {
    const runId = stringArg(args, 'runId')
    const mode = enumArg(args, 'mode', STRESS_MODES)
    if (mode === undefined) throw new Error('ux_audit: ux_stress needs a mode.')
    const selector = stringArg(args, 'selector')
    const times = positiveIntegerArg(args, 'times')
    const length = positiveIntegerArg(args, 'length')
    const screenshot = enumArg(args, 'screenshot', SHOT_SCREENSHOTS) ?? 'viewport'
    const inlineImages = booleanArg(args, 'inlineImages') ?? true
    const { outcome, saved } = await session.exclusive(runId, async (active) => {
      const result = await active.driver.stress({
        mode,
        ...(selector === undefined ? {} : { selector }),
        ...(times === undefined ? {} : { times }),
        ...(length === undefined ? {} : { length }),
      }, active.elements, call)
      const snapshot = await active.driver.readElements(call)
      active.elements = snapshot.elements
      active.tree = snapshot
      const shots = screenshot === 'none' ? [] : await captureRun(active, `stress-${mode}`, call, screenshot === 'full')
      return { outcome: result, saved: shots }
    })
    const routed = routeShots(saved)
    const value = {
      observation: outcome.observation,
      findings: outcome.findings,
      inconclusive: [...outcome.inconclusive],
      shots: routed.inline.map(shotMeta),
      shotPaths: saved.map((shot) => shot.path),
      note: routed.note,
    }
    return content(value, inlineImages ? routed.inline : [])
  }

  /** Execute one flow step through the driver, collecting findings and inconclusive items. */
  async function runFlowStep(
    run: AuditRun,
    step: FlowStep,
    call: DriverCallContext,
    findings: Finding[],
    inconclusive: InconclusiveItem[],
  ): Promise<ActionResult | undefined> {
    const driver = run.driver
    let acted: ActionResult | undefined
    if (step.action === 'goto') {
      if (step.url === undefined) throw new Error('goto needs a url')
      if (driver.goto === undefined) throw new Error(`${driver.kind} does not support goto`)
      await driver.goto(step.url, call)
    } else if (step.action === 'viewport') {
      if (driver.setViewport === undefined) throw new Error(`${driver.kind} does not support viewport switching`)
      await driver.setViewport(step.viewport ?? 'desktop', call)
    } else if (step.action === 'colorScheme') {
      if (step.colorScheme === undefined) throw new Error('colorScheme needs a colorScheme value')
      if (driver.setColorScheme === undefined) throw new Error(`${driver.kind} does not support colour scheme switching`)
      await driver.setColorScheme(step.colorScheme, call)
    } else if (step.action === 'rotate') {
      const outcome = await driver.stress({ mode: 'rotate' }, run.elements, call)
      findings.push(...outcome.findings)
      inconclusive.push(...outcome.inconclusive)
    } else if (step.action === 'wait') {
      await new Promise((resolve) => setTimeout(resolve, step.ms ?? 500))
    } else if (step.action === 'assert') {
      if (step.expect === undefined && (step.probe === undefined || step.probe.length === 0)) {
        throw new Error('assert needs an expect block or a probe list')
      }
    } else {
      acted = await driver.act({
        action: step.action as ActionName,
        ...(step.target === undefined ? {} : { target: String(step.target) }),
        ...(step.value === undefined ? {} : { value: step.value }),
        ...(step.key === undefined ? {} : { key: step.key }),
        ...(step.keys === undefined ? {} : { keys: step.keys }),
        ...(step.x === undefined ? {} : { x: step.x }),
        ...(step.y === undefined ? {} : { y: step.y }),
        ...(step.direction === undefined ? {} : { direction: step.direction }),
        ...(step.amount === undefined ? {} : { amount: step.amount }),
        ...(step.durationMs === undefined ? {} : { durationMs: step.durationMs }),
        ...(step.optionIndex === undefined ? {} : { optionIndex: step.optionIndex }),
      }, run.elements, call)
    }

    if (step.expect !== undefined) {
      const reason = await driver.checkExpectation(step.expect, call)
      if (reason !== undefined) throw new Error(reason)
    }
    if (step.probe !== undefined && step.probe.length > 0) {
      const report = await driver.probe(step.probe, call)
      findings.push(...report.findings)
      inconclusive.push(...report.inconclusive)
    }
    return acted
  }

  /** Run every step of one flow against one run. */
  async function executeFlow(
    active: AuditRun,
    steps: readonly FlowStep[],
    call: DriverCallContext,
    stopOnFailure: boolean,
    options: { fromStep?: number; deadline?: number } = {},
  ): Promise<FlowOutcome> {
    const results: StepOutcome[] = []
    const findings: Finding[] = []
    const inconclusive: InconclusiveItem[] = []
    const shots: SavedShot[] = []
    let firstFailure = -1
    const startIndex = options.fromStep ?? 0
    const deadline = options.deadline
    let truncated = false
    let aborted = false
    let nextStepIndex: number | null = null
    let truncationReason: string | undefined

    for (let index = startIndex; index < steps.length; index += 1) {
      // Budget and abort are checked only at step boundaries: cutting a step off mid-flight would
      // tear browser/page state the resumed step cannot recover from.
      if (deadline !== undefined && Date.now() >= deadline) {
        truncated = true
        nextStepIndex = index
        truncationReason = 'time budget exhausted'
        break
      }
      if (call.signal.aborted) {
        aborted = true
        nextStepIndex = index
        truncationReason = 'aborted'
        break
      }
      const step = steps[index]
      if (step === undefined) break
      if (typeof step.name !== 'string' || step.name === '') {
        throw new Error(`ux_audit: step ${index} has no name; every step needs one for the report.`)
      }
      const stepFindings: Finding[] = []
      const stepInconclusive: InconclusiveItem[] = []
      const stepShotPaths: string[] = []
      let reason: string | undefined
      let stepResult: ActionResult | undefined
      const refreshTree = step.refreshTree ?? true

      try {
        stepResult = await runFlowStep(active, step, call, stepFindings, stepInconclusive)
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error)
      }

      if ((step.screenshot ?? 'viewport') !== 'none') {
        const stepShots = await captureRun(
          active,
          `flow-${String(index + 1).padStart(2, '0')}-${slug(step.name)}`,
          call,
          step.screenshot === 'full',
        )
        stepShotPaths.push(...stepShots.map((shot) => shot.path))
        shots.push(...stepShots)
      }
      if (refreshTree) {
        const snapshot = await active.driver.readElements(call)
        active.elements = snapshot.elements
        active.tree = snapshot
      }
      active.target = active.driver.describeTarget()

      const ok = reason === undefined && stepFindings.every((finding) => finding.severity !== 'P0')
      results.push({
        index,
        name: step.name,
        ok,
        findings: stepFindings,
        inconclusive: stepInconclusive,
        shotPaths: stepShotPaths,
        ...(reason === undefined ? {} : { reason }),
        ...(stepResult?.read === undefined ? {} : { read: stepResult.read }),
      })
      findings.push(...stepFindings)
      inconclusive.push(...stepInconclusive)
      if (!ok && firstFailure < 0) firstFailure = index
      // An abort that lands during the last step still finished the flow; only a remaining step
      // makes this a partial result.
      if (call.signal.aborted && index < steps.length - 1) {
        aborted = true
        nextStepIndex = index + 1
        truncationReason = 'aborted'
        break
      }
      if (!ok && stopOnFailure) break
    }
    const stopped = truncated || aborted
    const status: FlowStatus = stopped ? 'partial' : firstFailure >= 0 ? 'failed' : 'passed'
    return {
      outcomes: results,
      findings,
      inconclusive,
      saved: shots,
      failedAt: firstFailure,
      status,
      truncatedByTimeBudget: truncated,
      aborted,
      nextStepIndex: stopped ? nextStepIndex : null,
      ...(truncationReason === undefined ? {} : { truncationReason }),
    }
  }

  /**
   * Persist the completed part of a truncated flow to its run directory.
   *
   * A client that timed out has already lost the tool response; the file on disk is what lets a
   * person or a follow-up run see where the flow stopped and what it found first.
   */
  async function persistPartial(run: AuditRun, outcome: FlowOutcome): Promise<string | undefined> {
    try {
      const { runDir } = await ensureRunDirs(runsRoot(), run.runId)
      const path = join(runDir, `flow-partial-${Date.now()}.json`)
      await writeFile(path, JSON.stringify({
        runId: run.runId,
        writtenAt: new Date().toISOString(),
        truncatedByTimeBudget: outcome.truncatedByTimeBudget,
        aborted: outcome.aborted,
        nextStepIndex: outcome.nextStepIndex,
        reason: outcome.truncationReason ?? null,
        steps: outcome.outcomes,
        findings: outcome.findings,
        inconclusive: outcome.inconclusive,
        shotPaths: outcome.saved.map((shot) => shot.path),
      }))
      return path
    } catch (error) {
      logger.warn(`ux-audit: writing partial results for ${run.runId} failed: ${String(error)}`)
      return undefined
    }
  }

  /** Build the target one flow file opens. */
  function flowTarget(doc: FlowDocument, declaredTarget: TargetKind | undefined): OpenTarget {
    const targetType: TargetKind = declaredTarget ?? doc.targetType ?? 'web'
    if (targetType === 'desktop') throw new Error(DESKTOP_UNSUPPORTED)
    const built: Record<string, unknown> = { targetType }
    for (const key of ['url', 'cdpUrl', 'pageMatch', 'androidWebView', 'deviceId', 'appPackage', 'bundleId'] as const) {
      const value = doc[key]
      if (value !== undefined && value !== '') built[key] = value
    }
    if (targetType === 'web' && built.url === undefined && !doc.steps.some((step) => step.action === 'goto')) {
      throw new Error(
        'ux_audit: a web flow needs a "url", or a step whose action is "goto".',
      )
    }
    return built as OpenTarget
  }

  /** Everything one flow-file run needs, resolved before the browser starts. */
  type FlowPlan = {
    readonly flowName: string
    readonly doc: FlowDocument
    readonly steps: readonly FlowStep[]
    readonly networkMode: NetworkMode
    readonly harPath?: string
  }

  /** Resolve a loaded flow file into a plan, including its network mode and HAR path. */
  function planFromLoaded(
    loaded: LoadedFlow,
    vars: Readonly<Record<string, string>>,
    explicitMode: NetworkMode | undefined,
    explicitHarPath: string | undefined,
  ): FlowPlan {
    const doc = interpolateFlow(loaded.doc, vars)
    const network = resolveNetworkConfig({
      ...(doc.networkPolicy === undefined ? {} : { policy: doc.networkPolicy }),
      ...(doc.harFile === undefined ? {} : { flowHarFile: doc.harFile }),
      flowDir: loaded.dir,
      ...(explicitMode === undefined ? {} : { explicitMode }),
      ...(explicitHarPath === undefined ? {} : { explicitHarPath }),
    })
    return {
      flowName: doc.name ?? basename(loaded.path, extname(loaded.path)),
      doc,
      steps: doc.steps,
      networkMode: network.mode,
      ...(network.harPath === undefined ? {} : { harPath: network.harPath }),
    }
  }

  /** Load a flow file and resolve it into a plan. */
  async function planFlow(
    flowPath: string,
    vars: Readonly<Record<string, string>>,
    explicitMode: NetworkMode | undefined,
    explicitHarPath: string | undefined,
  ): Promise<FlowPlan> {
    return planFromLoaded(await loadFlowFile(flowPath), vars, explicitMode, explicitHarPath)
  }

  /** What one flow run reported, whether it owned its run or reused one. */
  type FlowRun = {
    readonly runId: string
    readonly outcome: FlowOutcome
    readonly networkMode: NetworkMode
    readonly harPath?: string
    readonly harSaved?: HarSaveResult
    /** Why a requested HAR was not written; a run that was asked to record must say so. */
    readonly harError?: string
    /** Why the element tree could not be read, when it could not; surfaced instead of a silent empty table. */
    readonly treeError?: string
    readonly replayMisses: readonly ReplayMiss[]
    readonly autoClosed: boolean
    /** Where a truncated flow's completed part was persisted, when one was written. */
    readonly partialPath?: string
  }

  /** Run a plan in its own isolated run, closing it (and saving any HAR) at the end unless it was truncated. */
  async function runPlanInOwnRun(
    plan: FlowPlan,
    options: {
      declaredTarget?: TargetKind
      profileName?: string
      headed?: boolean
      stopOnFailure: boolean
      call: DriverCallContext
      fromStep?: number
      deadline?: number
    },
  ): Promise<FlowRun> {
    const target = flowTarget(plan.doc, options.declaredTarget)
    // Same gate as `ux_open`: an Android/iOS run cannot record or replay a HAR, and silently
    // running it against the real network is the opposite of what the flow asked for.
    if (target.targetType !== 'web' && plan.networkMode !== 'live') {
      throw new Error(
        `ux_audit: networkMode "${plan.networkMode}" is only supported for targetType "web"; `
        + `"${target.targetType}" runs cannot record or replay a HAR.`,
      )
    }
    const headed = options.headed ?? config().headed
    const viewport: ViewportRequest = plan.doc.viewport ?? config().defaultViewport
    const openOptions = {
      viewport,
      headed,
      targetLongEdge: config().targetLongEdge,
      ...(plan.doc.colorScheme === undefined ? {} : { colorScheme: plan.doc.colorScheme as ColorScheme }),
      ...(options.profileName === undefined ? {} : { profileName: options.profileName }),
      networkMode: plan.networkMode,
      ...(plan.harPath === undefined ? {} : { harPath: plan.harPath }),
      ...(target.url === undefined ? { allowBlankUrl: true } : {}),
    }
    // The browser launch is part of the flow's wall-clock budget: without this wrapper a slow
    // navigation could outlive the client timeout before the first step boundary is ever checked.
    let run: AuditRun
    if (options.deadline === undefined) {
      // No budget was set: open without a wall-clock wrapper.
      run = await session.open(target, openOptions, options.call)
    } else {
      // A budget WAS set. Distinguish "already spent" from "not set": once the deadline has
      // passed the flow must time out here, never fall through to an unbounded open.
      const openBudgetMs = options.deadline - Date.now()
      if (openBudgetMs <= 0) {
        throw new UxAuditError(
          'TIMEOUT',
          'ux_audit: ux_run_flow exhausted its time budget before the run could open',
          { stage: 'ux_run_flow:open', timeBudgetMs: openBudgetMs, hint: '可稍后重试，或显式提高 timeBudgetMs。' },
        )
      }
      run = await withCallBudget(options.call.signal, openBudgetMs, 'ux_run_flow:open', (signal) =>
        session.open(target, openOptions, callContext(signal)))
    }
    notifySession()
    // A cancel that lands right after the run opened must not leave an orphan browser behind for a
    // flow the caller already abandoned.
    if (options.call.signal?.aborted) {
      await session.close('dispose', run.runId).catch(() => {})
      notifySession()
      throwIfAborted(options.call.signal, 'ux_run_flow')
    }
    await pruneRuns(runsRoot(), config().runRetentionDays, activeRunIds())
    let outcome: FlowOutcome
    try {
      outcome = await session.exclusive(
        run.runId,
        (active) => executeFlow(active, plan.steps, options.call, options.stopOnFailure, {
          ...(options.fromStep === undefined ? {} : { fromStep: options.fromStep }),
          ...(options.deadline === undefined ? {} : { deadline: options.deadline }),
        }),
      )
    } catch (error) {
      // A flow that threw before finishing still owns a browser, a profile and possibly a raw HAR.
      await session.close('dispose', run.runId).catch((closeError: unknown) => {
        logger.warn(`ux-audit: closing ${run.runId} after a failed flow failed: ${String(closeError)}`)
      })
      notifySession()
      throw error
    }
    // A truncated flow keeps its run open so the caller can resume with runId + fromStep; the
    // idle timer (idleTimeoutSec) is the backstop that reclaims it if they never do.
    if (outcome.truncatedByTimeBudget || outcome.aborted) {
      const partialPath = await persistPartial(run, outcome)
      notifySession()
      const replayMisses = run.driver.getReplayMisses?.() ?? []
      const treeError = run.tree.treeError
      const harError = run.driver.getLastHarSaveError?.()
      return {
        runId: run.runId,
        outcome,
        networkMode: plan.networkMode,
        ...(plan.harPath === undefined ? {} : { harPath: plan.harPath }),
        ...(harError === undefined ? {} : { harError }),
        ...(treeError === undefined ? {} : { treeError }),
        replayMisses,
        autoClosed: false,
        ...(partialPath === undefined ? {} : { partialPath }),
      }
    }
    const closed = await session.close('user', run.runId).catch((error: unknown): CloseOutcome => {
      logger.warn(`ux-audit: closing ${run.runId} after a flow failed: ${String(error)}`)
      return { closed: false, runId: run.runId }
    })
    notifySession()
    const replayMisses = run.driver.getReplayMisses?.() ?? []
    const harSaved = closed.harSaved ?? run.driver.getLastHarSave?.()
    const harError = closed.harError ?? run.driver.getLastHarSaveError?.()
    const treeError = run.tree.treeError
    return {
      runId: run.runId,
      outcome,
      networkMode: plan.networkMode,
      ...(plan.harPath === undefined ? {} : { harPath: plan.harPath }),
      ...(harSaved === undefined ? {} : { harSaved }),
      ...(harError === undefined ? {} : { harError }),
      ...(treeError === undefined ? {} : { treeError }),
      replayMisses,
      autoClosed: true,
    }
  }

  /** Run a plan against an already open run. */
  async function runPlanInExistingRun(
    runId: string | undefined,
    plan: FlowPlan,
    options: {
      declaredTarget?: TargetKind
      stopOnFailure: boolean
      call: DriverCallContext
      fromStep?: number
      deadline?: number
    },
  ): Promise<FlowRun> {
    if (options.declaredTarget !== undefined && options.declaredTarget === 'desktop') {
      throw new Error(DESKTOP_UNSUPPORTED)
    }
    return await session.exclusive(runId, async (active) => {
      if (options.declaredTarget !== undefined && options.declaredTarget !== active.driver.kind) {
        throw new Error(
          `ux_audit: flow declares targetType "${options.declaredTarget}" but the active run is "${active.driver.kind}".`,
        )
      }
      const outcome = await executeFlow(active, plan.steps, options.call, options.stopOnFailure, {
        ...(options.fromStep === undefined ? {} : { fromStep: options.fromStep }),
        ...(options.deadline === undefined ? {} : { deadline: options.deadline }),
      })
      const replayMisses = active.driver.getReplayMisses?.() ?? []
      const harSaved = active.driver.getLastHarSave?.()
      const harError = active.driver.getLastHarSaveError?.()
      const treeError = active.tree.treeError
      const partialPath = outcome.truncatedByTimeBudget || outcome.aborted
        ? await persistPartial(active, outcome)
        : undefined
      return {
        runId: active.runId,
        outcome,
        // A run that reported a miss is a replay run; otherwise the flow's own declaration is the
        // most honest answer, since an existing run's mode is not readable from the driver.
        networkMode: replayMisses.length > 0 ? 'replay' : plan.networkMode,
        ...(plan.harPath === undefined ? {} : { harPath: plan.harPath }),
        ...(harSaved === undefined ? {} : { harSaved }),
        ...(harError === undefined ? {} : { harError }),
        ...(treeError === undefined ? {} : { treeError }),
        replayMisses,
        autoClosed: false,
        ...(partialPath === undefined ? {} : { partialPath }),
      }
    })
  }

  /** Build the tool result one flow run reports. */
  function flowResult(run: FlowRun, flowName: string): CallToolResult {
    const partial = run.outcome.truncatedByTimeBudget || run.outcome.aborted
    // A truncated run is not a claim that the flow passed; its incomplete HAR (if any) is reported
    // in the payload rather than thrown, so the completed steps are not lost.
    if (!partial) {
      if (run.harError !== undefined) {
        // The run was asked to record and lost its capture; reporting the steps as a success would
        // hide a HAR that the next replay depends on.
        throw new Error(
          `${run.harError} (${run.outcome.outcomes.length} step(s) ran, first failing step: ${run.outcome.failedAt}).`,
        )
      }
      if (run.replayMisses.length > 0) {
        // A replay that had to abort a request was not the offline run it claimed to be; saying so
        // is the whole point of recording a HAR.
        throw new Error(
          `${replayMissMessage(run.replayMisses, run.harPath)} `
          + `(${run.outcome.outcomes.length} step(s) ran, first failing step: ${run.outcome.failedAt}).`,
        )
      }
    }
    const routed = routeShots(run.outcome.saved.slice(-MAX_INLINE_IMAGES))
    return content({
      runId: run.runId,
      flowName,
      status: run.outcome.status,
      networkMode: run.networkMode,
      ...(run.harPath === undefined ? {} : { harPath: run.harPath }),
      ...(run.harSaved === undefined ? {} : { harSaved: run.harSaved }),
      ...(run.harError === undefined ? {} : { harError: run.harError }),
      ...(run.treeError === undefined ? {} : { treeError: run.treeError }),
      replayMisses: run.replayMisses,
      autoClosed: run.autoClosed,
      truncatedByTimeBudget: run.outcome.truncatedByTimeBudget,
      ...(run.outcome.aborted ? { aborted: true } : {}),
      nextStepIndex: run.outcome.nextStepIndex,
      ...(partial && run.partialPath !== undefined ? { partialPath: run.partialPath } : {}),
      ...(partial && run.outcome.truncationReason !== undefined ? { truncationReason: run.outcome.truncationReason } : {}),
      steps: run.outcome.outcomes,
      failedAt: run.outcome.failedAt,
      findings: run.outcome.findings,
      inconclusive: run.outcome.inconclusive,
      shots: routed.inline.map(shotMeta),
      note: routed.note,
    }, routed.inline)
  }

  /** `ux_run_flow`. */
  async function runFlowTool(args: Record<string, unknown>, call: DriverCallContext): Promise<CallToolResult> {
    const runId = stringArg(args, 'runId')
    const declaredTarget = enumArg(args, 'targetType', TARGET_KINDS)
    if (declaredTarget === 'desktop') throw new Error(DESKTOP_UNSUPPORTED)
    const flowPath = stringArg(args, 'flowPath')
    const hasSteps = args.steps !== undefined
    if (hasSteps === (flowPath !== undefined)) {
      throw new Error('ux_audit: ux_run_flow needs exactly one of "steps" (inline) or "flowPath" (a flow file).')
    }
    const vars = varsArg(args.vars)
    const explicitMode = enumArg(args, 'networkMode', NETWORK_MODES)
    const explicitHarPath = stringArg(args, 'harPath')
    const profileName = stringArg(args, 'profileName')
    const headed = booleanArg(args, 'headed')
    const stopOnFailure = booleanArg(args, 'stopOnFailure') ?? true
    // The budget covers the whole call including opening a run, so a slow browser launch does not
    // push the response past the client's 60s request timeout.
    const timeBudgetMs = timeBudgetArg(args)
    const fromStep = nonNegativeIntegerArg(args, 'fromStep') ?? 0
    const startedAt = Date.now()
    const deadline = timeBudgetMs > 0 ? startedAt + timeBudgetMs : undefined
    const budgetOptions = {
      stopOnFailure,
      call,
      fromStep,
      ...(deadline === undefined ? {} : { deadline }),
    }

    if (flowPath !== undefined) {
      const loaded = await loadFlowFile(flowPath)
      const reusing = runId !== undefined && runId !== ''
      if (reusing) {
        // Everything below only applies to a run this call would create. Reusing an open run means
        // its profile, its window mode and its network mode were decided at `ux_open`.
        if (explicitMode === 'record' || explicitMode === 'replay') {
          throw new UxAuditError(
            'INVALID_ARGUMENT',
            `ux_audit: networkMode "${explicitMode}" only applies when ux_run_flow creates its own run; `
            + `run "${runId}" already has its own network mode. Call ux_open with networkMode instead.`,
          )
        }
        if (profileName !== undefined || headed !== undefined) {
          throw new UxAuditError(
            'INVALID_ARGUMENT',
            `ux_audit: profileName and headed only apply when ux_run_flow creates its own run; `
            + `run "${runId}" already has them. Set them on ux_open instead.`,
          )
        }
        const doc = interpolateFlow(loaded.doc, vars)
        assertResumeStep(fromStep, doc.steps.length)
        const run = await runPlanInExistingRun(runId, {
          flowName: doc.name ?? basename(loaded.path, extname(loaded.path)),
          doc,
          steps: doc.steps,
          networkMode: 'live',
        }, { ...(declaredTarget === undefined ? {} : { declaredTarget }), ...budgetOptions })
        return flowResult(run, doc.name ?? basename(loaded.path, extname(loaded.path)))
      }
      const plan = planFromLoaded(loaded, vars, explicitMode, explicitHarPath)
      assertResumeStep(fromStep, plan.steps.length)
      const run = await runPlanInOwnRun(plan, {
        ...(declaredTarget === undefined ? {} : { declaredTarget }),
        ...(profileName === undefined ? {} : { profileName }),
        ...(headed === undefined ? {} : { headed }),
        ...budgetOptions,
      })
      return flowResult(run, plan.flowName)
    }

    if (explicitMode === 'record' || explicitMode === 'replay' || profileName !== undefined || headed !== undefined) {
      throw new UxAuditError(
        'INVALID_ARGUMENT',
        'ux_audit: networkMode, profileName and headed only apply when ux_run_flow opens its own run '
        + '(pass flowPath without runId); set them on ux_open instead.',
      )
    }
    const doc = interpolateFlow({ steps: validateFlowSteps(args.steps) }, vars)
    const plan: FlowPlan = {
      flowName: 'inline-flow',
      doc,
      steps: doc.steps,
      networkMode: 'live',
      ...(explicitHarPath === undefined ? {} : { harPath: explicitHarPath }),
    }
    assertResumeStep(fromStep, plan.steps.length)
    const run = await runPlanInExistingRun(runId, plan, {
      ...(declaredTarget === undefined ? {} : { declaredTarget }),
      ...budgetOptions,
    })
    return flowResult(run, 'inline-flow')
  }

  /** Refuse a `fromStep` that is past the end of the flow, naming the valid range. */
  function assertResumeStep(fromStep: number, stepCount: number): void {
    if (fromStep >= stepCount) {
      throw new Error(
        `ux_audit: "fromStep" ${fromStep} is out of range; the flow has ${stepCount} step(s) (valid 0..${stepCount - 1}).`,
      )
    }
  }

  /** Run one flow file as its own isolated suite entry, never throwing. */
  async function runSuiteEntry(
    flowPath: string,
    options: {
      vars: Readonly<Record<string, string>>
      explicitMode?: NetworkMode
      profileName?: string
      headed?: boolean
      stopOnFailure: boolean
      call: DriverCallContext
      deadline?: number
    },
  ): Promise<SuiteFlowResult> {
    const started = Date.now()
    const base = {
      flowPath,
      name: basename(flowPath, extname(flowPath)),
      shotPaths: [] as string[],
      findings: [] as Finding[],
      inconclusive: [] as InconclusiveItem[],
      counts: { P0: 0, P1: 0 } as Record<string, number>,
    }
    let loaded: LoadedFlow
    try {
      loaded = await loadFlowFile(flowPath)
    } catch (error) {
      return {
        ...base,
        status: 'failed',
        durationMs: Date.now() - started,
        runId: null,
        networkMode: null,
        harPath: null,
        harSaved: null,
        failedStep: null,
        error: error instanceof Error ? error.message : String(error),
        replayMisses: [],
      }
    }
    // `skip` is checked before interpolation and network resolution: a flow that is deliberately
    // parked (no HAR recorded yet, env-specific variables not passed) is skipped, not failed.
    if (loaded.doc.skip === true) {
      return {
        ...base,
        name: loaded.doc.name ?? base.name,
        status: 'skipped',
        durationMs: Date.now() - started,
        runId: null,
        networkMode: null,
        harPath: null,
        harSaved: null,
        failedStep: null,
        error: loaded.doc.skipReason ?? null,
        replayMisses: [],
      }
    }
    let plan: FlowPlan
    try {
      plan = planFromLoaded(loaded, options.vars, options.explicitMode, undefined)
    } catch (error) {
      return {
        ...base,
        name: loaded.doc.name ?? base.name,
        status: 'failed',
        durationMs: Date.now() - started,
        runId: null,
        networkMode: null,
        harPath: null,
        harSaved: null,
        failedStep: null,
        error: error instanceof Error ? error.message : String(error),
        replayMisses: [],
      }
    }
    try {
      const run = await runPlanInOwnRun(plan, {
        ...(options.profileName === undefined ? {} : { profileName: options.profileName }),
        ...(options.headed === undefined ? {} : { headed: options.headed }),
        stopOnFailure: options.stopOnFailure,
        call: options.call,
        ...(options.deadline === undefined ? {} : { deadline: options.deadline }),
      })
      const counts: Record<string, number> = { P0: 0, P1: 0 }
      for (const finding of run.outcome.findings) counts[finding.severity] = (counts[finding.severity] ?? 0) + 1
      const partial = run.outcome.status === 'partial'
      // Keep the failure info even when a later budget/abort made the file partial: the failing
      // step happened before the truncation and must not vanish from the summary.
      const failedStep = run.outcome.failedAt >= 0
        ? run.outcome.outcomes[run.outcome.failedAt]
        : undefined
      const failure = partial
        ? null
        : run.harError
          ?? (run.replayMisses.length > 0 ? replayMissMessage(run.replayMisses, run.harPath) : null)
      return {
        ...base,
        name: plan.flowName,
        status: partial ? 'partial' : failedStep === undefined && failure === null ? 'passed' : 'failed',
        durationMs: Date.now() - started,
        runId: run.runId,
        networkMode: run.networkMode,
        harPath: run.harPath ?? null,
        harSaved: run.harSaved ?? null,
        ...(partial
          ? {
            truncatedByTimeBudget: run.outcome.truncatedByTimeBudget,
            ...(run.outcome.aborted ? { aborted: true } : {}),
            nextStepIndex: run.outcome.nextStepIndex,
          }
          : {}),
        ...(run.partialPath === undefined ? {} : { partialPath: run.partialPath }),
        ...(run.harError === undefined ? {} : { harError: run.harError }),
        ...(run.treeError === undefined ? {} : { treeError: run.treeError }),
        ...(run.outcome.failedAt >= 0 ? { failedAt: run.outcome.failedAt } : {}),
        failedStep: failedStep === undefined
          ? null
          : {
            index: failedStep.index,
            name: failedStep.name,
            // A step can fail on a P0 finding rather than on a thrown reason; name the finding
            // instead of leaving an empty string.
            reason: failedStep.reason
              ?? failedStep.findings.find((finding) => finding.severity === 'P0')?.title
              ?? '',
          },
        error: failure,
        replayMisses: run.replayMisses,
        shotPaths: run.outcome.saved.map((shot) => shot.path),
        findings: run.outcome.findings,
        inconclusive: run.outcome.inconclusive,
        counts,
      }
    } catch (error) {
      return {
        ...base,
        name: plan.flowName,
        status: 'failed',
        durationMs: Date.now() - started,
        runId: null,
        networkMode: plan.networkMode,
        harPath: plan.harPath ?? null,
        harSaved: null,
        failedStep: null,
        error: error instanceof Error ? error.message : String(error),
        replayMisses: [],
      }
    }
  }

  /** `ux_run_suite`. */
  async function runSuiteTool(args: Record<string, unknown>, call: DriverCallContext): Promise<CallToolResult> {
    const flowsDir = stringArg(args, 'flowsDir')
    const flowPaths = stringArrayValue(args.flowPaths, '"flowPaths"')
    const hasPaths = flowPaths !== undefined && flowPaths.length > 0
    if ((flowsDir === undefined) === !hasPaths) {
      throw new Error('ux_audit: ux_run_suite needs exactly one of "flowsDir" or a non-empty "flowPaths".')
    }
    const vars = varsArg(args.vars)
    const explicitMode = enumArg(args, 'networkMode', NETWORK_MODES)
    const profileName = stringArg(args, 'profileName')
    const headed = booleanArg(args, 'headed')
    const stopOnFailure = booleanArg(args, 'stopOnFailure') ?? true
    const timeBudgetMs = timeBudgetArg(args)
    const include = stringListArg(args, 'include')
    const exclude = stringListArg(args, 'exclude')
    const maxFlowsExplicit = integerRangeArg(args, 'maxFlows', 1, 200)
    const flowsBase = flowsDir !== undefined ? resolve(expandHomePath(flowsDir)) : undefined
    const discovered = flowsDir !== undefined
      ? await discoverFlowFiles(flowsDir)
      : (flowPaths ?? []).map((item) => resolve(expandHomePath(item)))
    if (discovered.length === 0) throw new Error('ux_audit: no flow files found to run.')
    const discoveredCount = discovered.length
    const selected = selectFlows(discovered, include, exclude, flowsBase)
    const filteredOutCount = discoveredCount - selected.length
    if (selected.length === 0) {
      // An include/exclude that matches nothing is not an error and must not trigger a blind full
      // run: it returns an empty, passing suite so the caller sees exactly what was filtered.
      return content({
        total: 0,
        status: 'passed',
        passed: 0,
        failed: 0,
        skipped: 0,
        partial: 0,
        truncatedByTimeBudget: false,
        durationMs: 0,
        results: [],
        discoveredCount,
        filteredOutCount,
      }, [])
    }
    // A `flowsDir` is a guard rail against running an unintended large directory: `flowPaths` is an
    // explicit list and is only limited when the caller names maxFlows themselves.
    const maxFlows = maxFlowsExplicit ?? (flowsDir !== undefined ? 10 : Infinity)
    if (selected.length > maxFlows) {
      throw new UxAuditError(
        'INVALID_ARGUMENT',
        `ux_audit: flowsDir selected ${selected.length} flow(s) (discovered ${discoveredCount}) which exceeds maxFlows ${maxFlows}.`,
        { hint: '请用 flowPaths 或 include 按需筛选剧本，或显式调大 maxFlows。' },
      )
    }
    const paths = selected
    const fromFlowIndex = resolveFromFlow(args.fromFlow, paths)
    const started = Date.now()
    const deadline = timeBudgetMs > 0 ? started + timeBudgetMs : undefined

    const results: SuiteFlowResult[] = []
    let truncatedByBudget = false
    let aborted = false
    let nextFlowIndex: number | undefined
    let remainingFlows: string[] | undefined
    // Serial by design: every flow opens and closes its own browser, and one failing file must not
    // abort the rest. The budget is checked at each file boundary, before the next file starts.
    for (let index = fromFlowIndex; index < paths.length; index += 1) {
      const flowPath = paths[index]
      if (flowPath === undefined) continue
      if (deadline !== undefined && Date.now() >= deadline) {
        truncatedByBudget = true
        nextFlowIndex = index
        remainingFlows = paths.slice(index)
        break
      }
      if (call.signal.aborted) {
        aborted = true
        nextFlowIndex = index
        remainingFlows = paths.slice(index)
        break
      }
      const entry = await runSuiteEntry(flowPath, {
        vars,
        ...(explicitMode === undefined ? {} : { explicitMode }),
        ...(profileName === undefined ? {} : { profileName }),
        ...(headed === undefined ? {} : { headed }),
        stopOnFailure,
        call,
        ...(deadline === undefined ? {} : { deadline }),
      })
      results.push(entry)
      if (entry.status === 'partial') {
        // A file truncated by its own budget/abort stops the suite: the remaining time is gone and
        // resuming starts from this file (its run is kept open with a runId + nextStepIndex).
        if (entry.truncatedByTimeBudget === true) truncatedByBudget = true
        else if (entry.aborted === true) aborted = true
        else truncatedByBudget = true
        nextFlowIndex = index
        remainingFlows = paths.slice(index)
        break
      }
    }
    const stopped = truncatedByBudget || aborted
    return content({
      total: paths.length,
      status: stopped ? 'partial' : results.some((result) => result.status === 'failed') ? 'failed' : 'passed',
      passed: results.filter((result) => result.status === 'passed').length,
      failed: results.filter((result) => result.status === 'failed').length,
      skipped: results.filter((result) => result.status === 'skipped').length,
      partial: results.filter((result) => result.status === 'partial').length,
      truncatedByTimeBudget: truncatedByBudget,
      ...(aborted ? { aborted: true } : {}),
      ...(stopped && nextFlowIndex !== undefined ? { nextFlowIndex } : {}),
      ...(stopped && remainingFlows !== undefined ? { remainingFlows } : {}),
      durationMs: Date.now() - started,
      results,
      discoveredCount,
      filteredOutCount,
    }, [])
  }

  /**
   * Resolve `fromFlow` (a 0-based index or a file name) to a start index in `paths`.
   *
   * Accepts the file's base name with or without extension, or its full path, so a caller that
   * only knows the flow file it wants to resume from does not have to count files first.
   */
  function resolveFromFlow(raw: unknown, paths: readonly string[]): number {
    if (raw === undefined) return 0
    if (typeof raw === 'number') {
      if (!Number.isInteger(raw) || raw < 0) {
        throw new Error('ux_audit: "fromFlow" index must be a non-negative integer.')
      }
      if (raw >= paths.length) {
        throw new Error(
          `ux_audit: "fromFlow" ${raw} is out of range; the suite has ${paths.length} flow file(s) (valid 0..${paths.length - 1}).`,
        )
      }
      return raw
    }
    if (typeof raw === 'string') {
      const found = paths.findIndex((path) =>
        basename(path) === raw || basename(path, extname(path)) === raw || path === raw)
      if (found < 0) throw new Error(`ux_audit: "fromFlow" "${raw}" did not match any flow file in the suite.`)
      return found
    }
    throw new Error('ux_audit: "fromFlow" must be a file index (integer) or a file name (string).')
  }

  /** `ux_report`. */
  async function reportTool(args: Record<string, unknown>): Promise<CallToolResult> {
    const { runId, output } = await session.exclusive(stringArg(args, 'runId'), async (run) => {
      if (!Array.isArray(args.findings)) throw new Error('ux_audit: ux_report needs a findings array.')

      const findings: Finding[] = args.findings.map((raw, index) => {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
          throw new Error(`ux_audit: finding ${index} must be an object.`)
        }
        const item = raw as Record<string, unknown>
        const severity = item.severity === 'P0' || item.severity === 'P1' ? item.severity : undefined
        if (severity === undefined) {
          throw new Error(`ux_audit: finding ${index} has severity "${String(item.severity)}"; use "P0" or "P1".`)
        }
        if (typeof item.title !== 'string' || item.title === '') {
          throw new Error(`ux_audit: finding ${index} has no title.`)
        }
        if (item.probe !== undefined && typeof item.probe !== 'string') {
          throw new Error(`ux_audit: finding ${index} probe must be a string.`)
        }
        if (item.selector !== undefined && typeof item.selector !== 'string') {
          throw new Error(`ux_audit: finding ${index} selector must be a string.`)
        }
        if (item.evidence !== undefined
          && (typeof item.evidence !== 'object' || item.evidence === null || Array.isArray(item.evidence))) {
          throw new Error(`ux_audit: finding ${index} evidence must be an object.`)
        }
        return {
          probe: typeof item.probe === 'string' && item.probe !== '' ? item.probe : 'report',
          severity,
          title: item.title,
          ...(item.selector === undefined ? {} : { selector: item.selector }),
          detail: normaliseEvidence(item.evidence),
        }
      })
      if (args.inconclusive !== undefined && !Array.isArray(args.inconclusive)) {
        throw new Error('ux_audit: ux_report "inconclusive" must be an array.')
      }
      const inconclusive: InconclusiveItem[] = (Array.isArray(args.inconclusive) ? args.inconclusive : [])
        .map((raw, index) => {
          if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
            throw new Error(`ux_audit: inconclusive item ${index} must be an object.`)
          }
          const item = raw as Record<string, unknown>
          if (typeof item.probe !== 'string' || item.probe === '') {
            throw new Error(`ux_audit: inconclusive item ${index} needs a probe name.`)
          }
          if (typeof item.reason !== 'string') {
            throw new Error(`ux_audit: inconclusive item ${index} needs a reason string.`)
          }
          if (typeof item.count !== 'number' || !Number.isInteger(item.count) || item.count < 0) {
            throw new Error(`ux_audit: inconclusive item ${index} count must be a non-negative integer.`)
          }
          if (item.title !== undefined && typeof item.title !== 'string') {
            throw new Error(`ux_audit: inconclusive item ${index} title must be a string.`)
          }
          if (item.selector !== undefined && typeof item.selector !== 'string') {
            throw new Error(`ux_audit: inconclusive item ${index} selector must be a string.`)
          }
          if (item.note !== undefined && typeof item.note !== 'string') {
            throw new Error(`ux_audit: inconclusive item ${index} note must be a string.`)
          }
          return {
            probe: item.probe,
            reason: item.reason,
            count: item.count,
            ...(item.title === undefined ? {} : { title: item.title }),
            ...(item.selector === undefined ? {} : { selector: item.selector }),
            ...(item.note === undefined ? {} : { note: item.note }),
          }
        })
      const descriptor = run.target
      const written = await writeReport(
        runsRoot(),
        {
          runId: run.runId,
          url: descriptor.url,
          targetType: run.driver.kind,
          targetLabel: descriptor.targetLabel,
          viewport: descriptor.viewport,
          findings,
          inconclusive,
          truncated: 0,
        },
        config().maxFindings,
      )
      logger.info(`report written to ${written.reportPath}`)
      return { runId: run.runId, output: written }
    })
    return content({
      runId,
      reportPath: output.reportPath,
      findingsPath: output.findingsPath,
      shotsDir: output.shotsDir,
      counts: output.counts,
      truncated: output.truncated,
    }, [])
  }

  /** `ux_close`. */
  async function closeTool(args: Record<string, unknown>): Promise<CallToolResult> {
    const runId = stringArg(args, 'runId')
    const all = booleanArg(args, 'all') ?? false
    if (all) {
      const result = await session.closeAll('user')
      notifySession()
      // Every run did close, but a lost HAR must not be reported as a clean close: the caller
      // would go on to replay a capture that does not exist.
      if (result.harError !== undefined) {
        throw new Error(
          `${result.harError} (closed: ${result.closedRunIds.join(', ') || 'none'}).`,
        )
      }
      return content({
        closed: result.closedRunIds.length > 0,
        runId: result.closedRunIds.at(-1) ?? '',
        closedRunIds: result.closedRunIds,
        ...(result.harSaved === undefined ? {} : { harSaved: result.harSaved }),
      }, [])
    }
    const single = await session.close('user', runId)
    notifySession()
    if (single.harError !== undefined) {
      throw new Error(`${single.harError} (run "${single.runId}" is closed).`)
    }
    return content({
      closed: single.closed,
      runId: single.runId,
      closedRunIds: single.closed ? [single.runId] : [],
      ...(single.harSaved === undefined ? {} : { harSaved: single.harSaved }),
    }, [])
  }

  const TOOL_NAMES = new Set(MCP_TOOLS.map((tool) => tool.name))

  async function callTool(
    name: string,
    args: Record<string, unknown>,
    options: { signal?: AbortSignal } = {},
  ): Promise<CallToolResult> {
    const call = callContext(options.signal)
    try {
      switch (name) {
        case 'ux_open': return await openTool(args, call)
        case 'ux_screenshot': return await screenshotTool(args, call)
        case 'ux_probe': return await probeTool(args, call)
        case 'ux_act': return await actTool(args, call)
        case 'ux_stress': return await stressTool(args, call)
        case 'ux_run_flow': return await runFlowTool(args, call)
        case 'ux_run_suite': return await runSuiteTool(args, call)
        case 'ux_report': return await reportTool(args)
        case 'ux_close': return await closeTool(args)
        default:
          return toolError(new Error(`Unknown tool "${name}". Available: ${[...TOOL_NAMES].join(', ')}`))
      }
    } catch (error) {
      notifySession()
      return toolError(error)
    }
  }

  return {
    tools: MCP_TOOLS,
    instructions: INSTRUCTIONS,
    session,
    callTool,
    async closeSession(runId?: string) {
      if (runId !== undefined && runId !== '') {
        const single = await session.close('user', runId)
        notifySession()
        return {
          closed: single.closed,
          runId: single.runId,
          closedRunIds: single.closed ? [single.runId] : [],
          ...(single.harError === undefined ? {} : { harError: single.harError }),
        }
      }
      const all = await session.closeAll('user')
      notifySession()
      return {
        closed: all.closedRunIds.length > 0,
        runId: all.closedRunIds.at(-1) ?? '',
        closedRunIds: all.closedRunIds,
        ...(all.harError === undefined ? {} : { harError: all.harError }),
      }
    },
    dispose: () => session.dispose(),
  }
}
