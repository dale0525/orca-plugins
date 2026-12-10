/**
 * The eight model-facing tools: schemas, instructions, handlers, and the session they drive.
 *
 * Every tool body runs inside `session.exclusive()`, so an idle close or a cross-target switch can
 * never tear a driver down mid-operation. Two rules the tool layer owns rather than leaves to the
 * driver:
 *
 *  - **One result inlines at most {@link MAX_INLINE_IMAGES} images.** Every capture is still
 *    written to disk and the value carries its path, so nothing is lost when the cap is hit.
 *  - **The probe default is `driver.capabilities.probes`**, not the full name list: a driver runs
 *    the probes it can actually decide, and an explicitly requested probe it cannot decide lands
 *    in `inconclusive`, never a fabricated pass.
 *
 * The factory shape (`createUxAuditTools(deps)`) is what makes the toolset testable without a
 * browser and reusable by both the worker and an end-to-end harness.
 *
 * @module ux-audit/mcp/tools
 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { UxAuditConfig } from '../core/config.ts'
import type {
  ActionName,
  AuditDriver,
  DriverCallContext,
  DriverShotOptions,
  Finding,
  InconclusiveItem,
  OpenTarget,
  ProbeName,
  ProbeReport,
  TargetKind,
  ViewportRequest,
} from '../core/driver.ts'
import { ACTION_NAMES, PROBE_NAMES, STRESS_MODES } from '../core/driver.ts'
import type { FlowStep, StepOutcome } from '../core/flow.ts'
import { resolveAuditHome } from '../core/home.ts'
import { ensureRunDirs, pruneRuns, writeReport } from '../core/report.ts'
import { AuditSession, type AuditRun } from '../core/session.ts'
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
  'Address elements by their index in that table, by visible text, or by screenshot pixel coordinates via x/y.',
  'ux_act refreshes the element table; indices from an older table may be stale.',
  'Probes the driver cannot decide come back under "inconclusive", never as a silent pass.',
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
}

/** The metadata shape written into the JSON text block. */
interface ShotMeta {
  readonly path: string
  readonly mediaType: 'image/jpeg' | 'image/png'
  readonly bytes: number
  readonly width: number
  readonly height: number
}

/** What the status bar shows about the session. */
export type SessionState = {
  readonly active: boolean
  readonly kind: TargetKind | null
  readonly runId: string | null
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
  /** Close the active run (or the one named); used by the `uxAudit.closeSession` command. */
  closeSession(runId?: string): Promise<{ closed: boolean; runId: string }>
  dispose(): Promise<void>
}

const TARGET_KINDS = ['web', 'cdp', 'desktop', 'android', 'ios'] as const
const VIEWPORT_NAMES = ['desktop', 'tablet', 'mobile'] as const
const DIRECTIONS = ['up', 'down', 'left', 'right'] as const
const SHOT_FORMATS = ['jpeg', 'png'] as const
const FLOW_ACTIONS = [
  'goto', 'viewport', 'click', 'fill', 'press', 'scroll', 'hover', 'hotkey', 'swipe', 'rotate', 'wait', 'assert',
] as const
const FLOW_SCREENSHOTS = ['none', 'viewport', 'full'] as const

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
 * Validate one flow step before it reaches the driver.
 *
 * The MCP server does not enforce `inputSchema`, so an unknown action or a string where a number
 * belongs would otherwise reach a driver and fail with a much less actionable error (or silently
 * do the wrong thing).
 */
function validateFlowSteps(steps: unknown): void {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error('ux_audit: ux_run_flow needs a non-empty steps array.')
  }
  for (const [index, raw] of steps.entries()) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error(`ux_audit: step ${index} must be an object.`)
    }
    const step = raw as Record<string, unknown>
    if (typeof step.name !== 'string' || step.name === '') {
      throw new Error(`ux_audit: step ${index} has no name; every step needs one for the report.`)
    }
    if (enumValue(step.action, `step ${index} action`, FLOW_ACTIONS) === undefined) {
      throw new Error(`ux_audit: step ${index} needs an action.`)
    }
    if (step.url !== undefined && typeof step.url !== 'string') {
      throw new Error(`ux_audit: step ${index} url must be a string.`)
    }
    if (step.viewport !== undefined) {
      if (typeof step.viewport === 'string') {
        enumValue(step.viewport, `step ${index} viewport`, VIEWPORT_NAMES)
      } else if (typeof step.viewport === 'object' && step.viewport !== null && !Array.isArray(step.viewport)) {
        const viewport = step.viewport as Record<string, unknown>
        positiveIntegerValue(viewport.width, `step ${index} viewport.width`)
        positiveIntegerValue(viewport.height, `step ${index} viewport.height`)
      } else {
        throw new Error(`ux_audit: step ${index} viewport must be a preset name or {width,height}.`)
      }
    }
    if (step.target !== undefined && typeof step.target !== 'string' && typeof step.target !== 'number') {
      throw new Error(`ux_audit: step ${index} target must be a string or number.`)
    }
    if (step.value !== undefined && typeof step.value !== 'string') {
      throw new Error(`ux_audit: step ${index} value must be a string.`)
    }
    if (step.key !== undefined && typeof step.key !== 'string') {
      throw new Error(`ux_audit: step ${index} key must be a string.`)
    }
    stringArrayValue(step.keys, `step ${index} keys`)
    if (step.x !== undefined) finiteNumberValue(step.x, `step ${index} x`)
    if (step.y !== undefined) finiteNumberValue(step.y, `step ${index} y`)
    if (step.direction !== undefined) enumValue(step.direction, `step ${index} direction`, DIRECTIONS)
    if (step.amount !== undefined) finiteNumberValue(step.amount, `step ${index} amount`)
    if (step.durationMs !== undefined) finiteNumberValue(step.durationMs, `step ${index} durationMs`)
    if (step.ms !== undefined) finiteNumberValue(step.ms, `step ${index} ms`)
    probeNamesValue(step.probe, `step ${index} probe`)
    if (step.screenshot !== undefined) enumValue(step.screenshot, `step ${index} screenshot`, FLOW_SCREENSHOTS)
    if (step.refreshTree !== undefined && typeof step.refreshTree !== 'boolean') {
      throw new Error(`ux_audit: step ${index} refreshTree must be a boolean.`)
    }
    if (step.expect !== undefined && (typeof step.expect !== 'object' || step.expect === null || Array.isArray(step.expect))) {
      throw new Error(`ux_audit: step ${index} expect must be an object.`)
    }
  }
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
function summarise(report: ProbeReport): {
  findings: Finding[]
  inconclusive: InconclusiveItem[]
  truncated: number
  counts: Record<string, number>
} {
  const counts: Record<string, number> = { P0: 0, P1: 0 }
  for (const finding of report.findings) counts[finding.severity] = (counts[finding.severity] ?? 0) + 1
  return {
    findings: report.findings,
    inconclusive: report.inconclusive,
    truncated: report.truncated,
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

/** Build one MCP tool error result. */
function toolError(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error)
  return { content: [{ type: 'text', text: message }], isError: true }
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
      'Open a target for audit. Default targetType "web" loads a URL in the audit browser (desktop 1440x900 / '
      + 'tablet 768x1024 / mobile 390x844). "cdp" attaches to a running Electron/Tauri/WebView2 app (cdpUrl) or an '
      + 'Android debug WebView (androidWebView). "android"/"ios" drive native devices. "desktop" is not available in '
      + 'this plugin; use orca-computer-use for native desktop windows. Returns a runId, an element table you can '
      + 'address by index, and a screenshot.',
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
        runId: { type: 'string', description: 'Run to capture; defaults to the active run.' },
        fullPage: { type: 'boolean', description: 'Capture the whole scrollable surface instead of the viewport.' },
        x: { type: 'integer', description: 'Clip left edge in screenshot pixels.' },
        y: { type: 'integer', description: 'Clip top edge in screenshot pixels.' },
        width: { type: 'integer', description: 'Clip width in screenshot pixels.' },
        height: { type: 'integer', description: 'Clip height in screenshot pixels.' },
        scale: { type: 'number', description: 'Explicit scale; 1 keeps original pixels. Defaults to the long-edge setting.' },
        format: { type: 'string', enum: ['jpeg', 'png'], description: 'Encoder; defaults to jpeg.' },
      },
    },
  },
  {
    name: 'ux_probe',
    description:
      'Run deterministic checks and return findings with measured values: overflow, truncation, overlap, contrast, '
      + 'focus, console, touch-target (mobile/tablet: interactive targets under 44px) and safe-area (Android WebView: '
      + 'controls inside the notch/gesture band). Omit `checks` to run exactly what the current driver can decide; a '
      + 'requested check the driver cannot decide is returned under `inconclusive`, not as a silent pass.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: { type: 'string', description: 'Run to probe; defaults to the active run.' },
        checks: {
          type: 'array',
          items: { type: 'string', enum: [...PROBE_NAMES] },
          description: 'Which probes to run; omit to run the driver capability set.',
        },
      },
    },
  },
  {
    name: 'ux_act',
    description:
      'Perform one action on the target — click, fill, press a key, scroll, hover, hotkey, or swipe — then return '
      + 'the updated element table and a screenshot. Address the element by its index in the last element table, by '
      + 'visible text, or by screenshot pixel coordinates via x/y (click/hover, any platform).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: { type: 'string', description: 'Run to act on; defaults to the active run.' },
        action: { type: 'string', enum: [...ACTION_NAMES], description: 'The action to perform.' },
        target: { type: 'string', description: 'Element index from the last table, or visible text / CSS selector. Not used by press/hotkey/swipe-by-coordinates.' },
        value: { type: 'string', description: 'Text for fill, key name for press (e.g. Tab, Enter, Escape).' },
        x: { type: 'integer', description: 'Screenshot pixel X (fallback addressing for click/swipe start).' },
        y: { type: 'integer', description: 'Screenshot pixel Y (fallback addressing for click/swipe start).' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'Direction for scroll/swipe.' },
        amount: { type: 'integer', description: 'Steps/amount for scroll, or distance for swipe.' },
        keys: { type: 'array', items: { type: 'string' }, description: 'Key combo for hotkey, e.g. ["cmd","w"].' },
        durationMs: { type: 'integer', description: 'Swipe duration in milliseconds.' },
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
        runId: { type: 'string', description: 'Run to stress; defaults to the active run.' },
        selector: { type: 'string', description: 'Element index or visible text of the control to stress. Not required for "rotate".' },
        mode: { type: 'string', enum: [...STRESS_MODES], description: 'Which stress to apply.' },
        times: { type: 'integer', description: 'Clicks for rapid-click; defaults to 10.' },
        length: { type: 'integer', description: 'Characters for long-input; defaults to 2000.' },
      },
      required: ['mode'],
    },
  },
  {
    name: 'ux_run_flow',
    description:
      'Replay a fixed sequence of steps against one run and collect per-step evidence, so the same flow can be run '
      + 'before and after a fix and the two probe results compared. Every step screenshot is written to disk; only '
      + 'the last few are inlined. Stops at the first failure unless stopOnFailure is false. Steps support goto, '
      + 'viewport, click/fill/press/scroll/hover/hotkey/swipe, rotate, wait and assert.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: { type: 'string', description: 'Run to drive; defaults to the active run.' },
        targetType: { type: 'string', enum: ['web', 'cdp', 'desktop', 'android', 'ios'], description: 'Expected target type; a mismatch is an error.' },
        steps: { type: 'array', items: { type: 'object' }, description: 'Array of step objects: name, action, and the fields that action needs.' },
        stopOnFailure: { type: 'boolean', description: 'Stop at the first failed step; defaults to true.' },
      },
      required: ['steps'],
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
        runId: { type: 'string', description: 'Run to report on; defaults to the active run.' },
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
            },
            required: ['probe', 'reason', 'count'],
          },
          description: 'Array of {probe, reason, count} for checks that could not decide.',
        },
      },
      required: ['findings'],
    },
  },
  {
    name: 'ux_close',
    description:
      'Close the current audit target and release its resources (browser profile lock / CDP attach / adb forward / '
      + 'logcat). Call this when an audit is finished; an idle session also closes itself after the configured '
      + 'idle timeout.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: { type: 'string', description: 'Run to close; defaults to the active run.' },
      },
    },
  },
]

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
    const run = session.current()
    deps.onSessionChange?.({
      active: run !== undefined,
      kind: run?.driver.kind ?? null,
      runId: run?.runId ?? null,
    })
  }

  function callContext(signal: AbortSignal | undefined): DriverCallContext {
    return { signal: signal ?? new AbortController().signal }
  }

  /** Resolve the run a call refers to, defaulting to the active one. */
  function requireRun(runId?: string): AuditRun {
    const run = session.current()
    if (run === undefined) throw new Error('ux_audit: no browser session is open. Call ux_open first.')
    if (runId !== undefined && runId !== '' && runId !== run.runId) {
      throw new Error(
        `ux_audit: run "${runId}" is not the active run ("${run.runId}"). `
        + 'Only one run is live at a time; call ux_open to start a new one.',
      )
    }
    return run
  }

  /** Save one captured shot to the run directory. */
  async function saveShot(
    run: AuditRun,
    shot: {
      data: Buffer
      mediaType: 'image/jpeg' | 'image/png'
      width: number
      height: number
      segment?: { index: number; total: number }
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
    }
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
    if (first !== undefined) run.driver.syncShotFrame?.(first.width, first.height)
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
  async function openTool(args: Record<string, unknown>, call: DriverCallContext): Promise<CallToolResult> {
    const width = positiveIntegerArg(args, 'width')
    const height = positiveIntegerArg(args, 'height')
    if ((width === undefined) !== (height === undefined)) {
      throw new Error('ux_audit: ux_open needs both "width" and "height" together, or neither.')
    }
    const preset = enumArg(args, 'viewport', VIEWPORT_NAMES) ?? config().defaultViewport
    const headed = booleanArg(args, 'headed') ?? config().headed
    const requested: ViewportRequest = width !== undefined && height !== undefined ? { width, height } : preset
    const target = openTargetOf(args)
    if (target.targetType === 'desktop') throw new Error(DESKTOP_UNSUPPORTED)
    const { run, saved } = await session.exclusive(async () => {
      const opened = await session.open(target, {
        viewport: requested,
        headed,
        targetLongEdge: config().targetLongEdge,
      }, call)
      await pruneRuns(runsRoot(), config().runRetentionDays, opened.runId)
      const shots = await captureRun(opened, 'open', call)
      return { run: opened, saved: shots }
    })
    notifySession()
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
      elements: run.elements,
      elementsTruncated: run.tree.truncated,
      ...(run.tree.stale === undefined ? {} : { stale: run.tree.stale }),
      ...(run.tree.dumpMs === undefined ? {} : { dumpMs: run.tree.dumpMs }),
      ...(run.tree.treeSparse === undefined ? {} : { treeSparse: run.tree.treeSparse }),
      shots: routed.inline.map(shotMeta),
      note: routed.note,
    }
    return content(value, routed.inline)
  }

  /** `ux_screenshot`. */
  async function screenshotTool(args: Record<string, unknown>, call: DriverCallContext): Promise<CallToolResult> {
    const runId = stringArg(args, 'runId')
    const x = numberArg(args, 'x')
    const y = numberArg(args, 'y')
    const width = positiveIntegerArg(args, 'width')
    const height = positiveIntegerArg(args, 'height')
    const scale = numberArg(args, 'scale')
    const format = enumArg(args, 'format', SHOT_FORMATS)
    const fullPage = booleanArg(args, 'fullPage') ?? false
    const clipParts = [x, y, width, height].filter((value) => value !== undefined).length
    if (clipParts !== 0 && clipParts !== 4) {
      throw new Error('ux_audit: ux_screenshot needs all of "x", "y", "width" and "height" for a clip, or none.')
    }

    const { captured, saved } = await session.exclusive(async () => {
      const active = requireRun(runId)
      const clip = x !== undefined && y !== undefined && width !== undefined && height !== undefined
        ? { x, y, width, height }
        : undefined
      const options: DriverShotOptions = {
        fullPage,
        ...(clip === undefined ? {} : { clip }),
        ...(scale === undefined ? {} : { scale }),
        ...(format === undefined ? {} : { format }),
        targetLongEdge: config().targetLongEdge,
      }
      const result = await active.driver.screenshot(options, call)
      const seq = String((active.shotSeq += 1)).padStart(3, '0')
      const shots = await Promise.all(
        result.shots.map((shot, index) => saveShot(active, shot, `${seq}-shot-${index + 1}`)),
      )
      const first = shots[0]
      if (first !== undefined) active.driver.syncShotFrame?.(first.width, first.height)
      return { captured: result, saved: shots }
    })

    const routed = routeShots(saved)
    const value = {
      pageWidth: captured.pageWidth,
      pageHeight: captured.pageHeight,
      scale: Number(captured.scale.toFixed(3)),
      split: captured.split,
      shots: routed.inline.map(shotMeta),
      note: routed.note,
    }
    return content(value, routed.inline)
  }

  /** `ux_probe`. */
  async function probeTool(args: Record<string, unknown>, call: DriverCallContext): Promise<CallToolResult> {
    const runId = stringArg(args, 'runId')
    const requested = probeNamesValue(args.checks, '"checks"')
    const report = await session.exclusive(async () => {
      const run = requireRun(runId)
      const checks: readonly ProbeName[] = requested === undefined || requested.length === 0
        ? run.driver.capabilities.probes
        : requested
      return run.driver.probe(checks, call)
    })
    return content(summarise(report), [])
  }

  /** `ux_act`. */
  async function actTool(args: Record<string, unknown>, call: DriverCallContext): Promise<CallToolResult> {
    const runId = stringArg(args, 'runId')
    const action = enumArg(args, 'action', ACTION_NAMES)
    if (action === undefined) throw new Error('ux_audit: ux_act needs an action.')
    const target = stringArg(args, 'target')
    const valueArg = stringValueArg(args, 'value')
    const x = numberArg(args, 'x')
    const y = numberArg(args, 'y')
    const direction = enumArg(args, 'direction', DIRECTIONS)
    const amount = numberArg(args, 'amount')
    const durationMs = numberArg(args, 'durationMs')
    const keys = stringArrayValue(args.keys, '"keys"')
    const { result, run, saved } = await session.exclusive(async () => {
      const active = requireRun(runId)
      const outcome = await active.driver.act({
        action: action as ActionName,
        ...(target === undefined ? {} : { target }),
        ...(valueArg === undefined ? {} : { value: valueArg }),
        ...(x === undefined ? {} : { x }),
        ...(y === undefined ? {} : { y }),
        ...(direction === undefined ? {} : { direction }),
        ...(amount === undefined ? {} : { amount }),
        ...(keys === undefined ? {} : { keys }),
        ...(durationMs === undefined ? {} : { durationMs }),
      }, active.elements, call)
      const snapshot = await active.driver.readElements(call)
      active.elements = snapshot.elements
      active.tree = snapshot
      active.target = active.driver.describeTarget()
      const shots = await captureRun(active, `act-${action}`, call)
      return { result: outcome, run: active, saved: shots }
    })
    const routed = routeShots(saved)
    const value = {
      runId: run.runId,
      target: result.target,
      changed: result.changed,
      url: run.target.url,
      elements: run.elements,
      elementsTruncated: run.tree.truncated,
      ...(result.observation === undefined ? {} : { observation: result.observation }),
      ...(run.tree.stale === undefined ? {} : { stale: run.tree.stale }),
      ...(run.tree.dumpMs === undefined ? {} : { dumpMs: run.tree.dumpMs }),
      ...(run.tree.treeSparse === undefined ? {} : { treeSparse: run.tree.treeSparse }),
      shots: routed.inline.map(shotMeta),
      note: routed.note,
    }
    return content(value, routed.inline)
  }

  /** `ux_stress`. */
  async function stressTool(args: Record<string, unknown>, call: DriverCallContext): Promise<CallToolResult> {
    const runId = stringArg(args, 'runId')
    const mode = enumArg(args, 'mode', STRESS_MODES)
    if (mode === undefined) throw new Error('ux_audit: ux_stress needs a mode.')
    const selector = stringArg(args, 'selector')
    const times = positiveIntegerArg(args, 'times')
    const length = positiveIntegerArg(args, 'length')
    const { outcome, saved } = await session.exclusive(async () => {
      const active = requireRun(runId)
      const result = await active.driver.stress({
        mode,
        ...(selector === undefined ? {} : { selector }),
        ...(times === undefined ? {} : { times }),
        ...(length === undefined ? {} : { length }),
      }, active.elements, call)
      const snapshot = await active.driver.readElements(call)
      active.elements = snapshot.elements
      active.tree = snapshot
      const shots = await captureRun(active, `stress-${mode}`, call)
      return { outcome: result, saved: shots }
    })
    const routed = routeShots(saved)
    const value = {
      observation: outcome.observation,
      findings: outcome.findings,
      inconclusive: [...outcome.inconclusive],
      shots: routed.inline.map(shotMeta),
      note: routed.note,
    }
    return content(value, routed.inline)
  }

  /**
   * Execute one flow step through the driver, collecting findings and inconclusive items.
   */
  async function runFlowStep(
    run: AuditRun,
    step: FlowStep,
    call: DriverCallContext,
    findings: Finding[],
    inconclusive: InconclusiveItem[],
  ): Promise<void> {
    const driver = run.driver
    if (step.action === 'goto') {
      if (step.url === undefined) throw new Error('goto needs a url')
      if (driver.goto === undefined) throw new Error(`${driver.kind} does not support goto`)
      await driver.goto(step.url, call)
    } else if (step.action === 'viewport') {
      if (driver.setViewport === undefined) throw new Error(`${driver.kind} does not support viewport switching`)
      await driver.setViewport(step.viewport ?? 'desktop', call)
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
      await driver.act({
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
  }

  /** `ux_run_flow`. */
  async function runFlowTool(args: Record<string, unknown>, call: DriverCallContext): Promise<CallToolResult> {
    const runId = stringArg(args, 'runId')
    const declaredTarget = enumArg(args, 'targetType', TARGET_KINDS)
    if (declaredTarget === 'desktop') throw new Error(DESKTOP_UNSUPPORTED)
    validateFlowSteps(args.steps)
    const steps = args.steps as FlowStep[]
    const stopOnFailure = booleanArg(args, 'stopOnFailure') ?? true

    const { outcomes, allFindings, allInconclusive, saved, failedAt, run } = await session.exclusive(async () => {
      const active = requireRun(runId)
      if (declaredTarget !== undefined && declaredTarget !== active.driver.kind) {
        throw new Error(
          `ux_audit: flow declares targetType "${declaredTarget}" but the active run is "${active.driver.kind}".`,
        )
      }
      const results: StepOutcome[] = []
      const findings: Finding[] = []
      const inconclusive: InconclusiveItem[] = []
      const shots: SavedShot[] = []
      let firstFailure = -1

      for (const [index, step] of steps.entries()) {
        if (typeof step.name !== 'string' || step.name === '') {
          throw new Error(`ux_audit: step ${index} has no name; every step needs one for the report.`)
        }
        const stepFindings: Finding[] = []
        const stepInconclusive: InconclusiveItem[] = []
        const stepShotPaths: string[] = []
        let reason: string | undefined
        const refreshTree = step.refreshTree ?? true

        try {
          await runFlowStep(active, step, call, stepFindings, stepInconclusive)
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
        })
        findings.push(...stepFindings)
        inconclusive.push(...stepInconclusive)
        if (!ok && firstFailure < 0) firstFailure = index
        if (!ok && stopOnFailure) break
      }
      return {
        outcomes: results,
        allFindings: findings,
        allInconclusive: inconclusive,
        saved: shots,
        failedAt: firstFailure,
        run: active,
      }
    })

    const routed = routeShots(saved.slice(-MAX_INLINE_IMAGES))
    const value = {
      runId: run.runId,
      steps: outcomes,
      failedAt,
      findings: allFindings,
      inconclusive: allInconclusive,
      shots: routed.inline.map(shotMeta),
      note: routed.note,
    }
    return content(value, routed.inline)
  }

  /** `ux_report`. */
  async function reportTool(args: Record<string, unknown>): Promise<CallToolResult> {
    const { runId, output } = await session.exclusive(async () => {
      const run = requireRun(stringArg(args, 'runId'))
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
          return { probe: item.probe, reason: item.reason, count: item.count }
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
    const result = await session.exclusive(async () => {
      const run = session.current()
      const closed = await session.close('user', runId)
      return { closed, runId: run?.runId ?? runId ?? '' }
    })
    notifySession()
    return content(result, [])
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
        case 'ux_report': return await reportTool(args)
        case 'ux_close': return await closeTool(args)
        default:
          return toolError(new Error(`Unknown tool "${name}". Available: ${[...TOOL_NAMES].join(', ')}`))
      }
    } catch (error) {
      return toolError(error)
    }
  }

  return {
    tools: MCP_TOOLS,
    instructions: INSTRUCTIONS,
    session,
    callTool,
    async closeSession(runId?: string) {
      const result = await session.exclusive(async () => {
        const run = session.current()
        const closed = await session.close('user', runId)
        return { closed, runId: run?.runId ?? runId ?? '' }
      })
      notifySession()
      return result
    },
    dispose: () => session.dispose(),
  }
}
