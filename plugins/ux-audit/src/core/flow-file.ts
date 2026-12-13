/**
 * Flow files: reading a `*.json` script from disk, checking its header, and expanding `{{var}}`.
 *
 * A flow file is how a regression suite is kept: the same steps run before and after a fix, and
 * the file — not a chat transcript — is the record of what "the flow" means. That makes two
 * things load-bearing:
 *
 *  - **Interpolation is strict and single-pass.** A missing variable fails the run before the
 *    first navigation, because a literal `{{baseUrl}}/login` in a `goto` would otherwise "pass"
 *    against a URL that does not exist. Values are never re-scanned: a variable whose value
 *    contains `{{…}}` must stay text, not become a second substitution.
 *  - **Discovery order is the filesystem's, made deterministic.** `ux_run_suite` runs flows in
 *    name order, and `localeCompare` would order the same directory differently on two machines.
 *
 * @module ux-audit/flow-file
 */
import { readdir, readFile } from 'node:fs/promises'
import { dirname, extname, join, resolve } from 'node:path'

import type { ColorScheme, TargetKind, ViewportRequest } from './driver.ts'
import type { FlowStep } from './flow.ts'
import { validateFlowSteps } from './flow.ts'
import type { NetworkPolicy } from './har.ts'
import { expandHomePath } from './home.ts'

/** The target kinds a flow file may name. `desktop` belongs to orca-computer-use. */
const FLOW_TARGETS = ['web', 'cdp', 'android', 'ios'] as const

/** The network policies a flow file may declare. */
const FLOW_POLICIES = ['none', 'har-replay', 'project-mock'] as const

/** The viewport presets a flow header may name. */
const FLOW_VIEWPORTS = ['desktop', 'tablet', 'mobile'] as const

/** The colour schemes a flow header may name. */
const FLOW_COLOR_SCHEMES = ['light', 'dark'] as const

/** One parsed flow file. */
export type FlowDocument = {
  readonly name?: string
  readonly description?: string
  readonly targetType?: Exclude<TargetKind, 'desktop'>
  readonly url?: string
  readonly cdpUrl?: string
  readonly pageMatch?: string
  readonly androidWebView?: string
  readonly deviceId?: string
  readonly appPackage?: string
  readonly bundleId?: string
  readonly viewport?: ViewportRequest
  readonly colorScheme?: ColorScheme
  readonly networkPolicy?: NetworkPolicy
  readonly harFile?: string
  readonly liveVerifiedAt?: string
  readonly skip?: boolean
  readonly skipReason?: string
  readonly steps: readonly FlowStep[]
}

/** A loaded flow file plus the directory its relative paths resolve against. */
export type LoadedFlow = { readonly path: string; readonly dir: string; readonly doc: FlowDocument }

/** The placeholder form one variable takes. */
const VARIABLE_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}/gu

/**
 * Expand `{{name}}` placeholders in one string.
 *
 * @param template - the string to expand.
 * @param vars - the variable dictionary.
 * @returns the expanded string.
 * @throws when the template names a variable the dictionary does not hold.
 */
export function interpolateString(template: string, vars: Readonly<Record<string, string>>): string {
  return template.replace(VARIABLE_RE, (_match, key: string) => {
    // `Object.hasOwn`, not a truthiness read: `{{toString}}` would otherwise resolve to the
    // prototype method and be substituted instead of reported as a missing variable.
    if (!Object.hasOwn(vars, key)) {
      throw new Error(`ux_audit: missing flow variable "${key}". Pass it in "vars".`)
    }
    return vars[key] as string
  })
}

/**
 * Expand every interpolatable field of one flow, steps included.
 *
 * Only fields a person would template are expanded: URLs, targets, values, keys, expectations and
 * the header's connection details. Screenshot policies and viewport names are enumerated values,
 * not templates.
 *
 * @param doc - the parsed flow.
 * @param vars - the variable dictionary.
 * @returns a new flow with every placeholder replaced.
 * @throws when any placeholder is missing from the dictionary.
 */
export function interpolateFlow(doc: FlowDocument, vars: Readonly<Record<string, string>>): FlowDocument {
  const steps = doc.steps.map((step): FlowStep => ({
    ...step,
    name: interpolateString(step.name, vars),
    ...(step.url === undefined ? {} : { url: interpolateString(step.url, vars) }),
    ...(typeof step.target === 'string' ? { target: interpolateString(step.target, vars) } : {}),
    ...(step.value === undefined ? {} : { value: interpolateString(step.value, vars) }),
    ...(step.key === undefined ? {} : { key: interpolateString(step.key, vars) }),
    ...(step.keys === undefined ? {} : { keys: step.keys.map((key) => interpolateString(key, vars)) }),
    ...(step.expect === undefined
      ? {}
      : {
        expect: {
          ...step.expect,
          ...(step.expect.visible === undefined ? {} : { visible: interpolateString(step.expect.visible, vars) }),
          ...(step.expect.text === undefined ? {} : { text: interpolateString(step.expect.text, vars) }),
          ...(step.expect.url === undefined ? {} : { url: interpolateString(step.expect.url, vars) }),
        },
      }),
  }))
  return {
    ...doc,
    ...(doc.name === undefined ? {} : { name: interpolateString(doc.name, vars) }),
    ...(doc.description === undefined ? {} : { description: interpolateString(doc.description, vars) }),
    ...(doc.url === undefined ? {} : { url: interpolateString(doc.url, vars) }),
    ...(doc.cdpUrl === undefined ? {} : { cdpUrl: interpolateString(doc.cdpUrl, vars) }),
    ...(doc.pageMatch === undefined ? {} : { pageMatch: interpolateString(doc.pageMatch, vars) }),
    ...(doc.androidWebView === undefined
      ? {}
      : { androidWebView: interpolateString(doc.androidWebView, vars) }),
    ...(doc.deviceId === undefined ? {} : { deviceId: interpolateString(doc.deviceId, vars) }),
    ...(doc.appPackage === undefined ? {} : { appPackage: interpolateString(doc.appPackage, vars) }),
    ...(doc.bundleId === undefined ? {} : { bundleId: interpolateString(doc.bundleId, vars) }),
    ...(doc.harFile === undefined ? {} : { harFile: interpolateString(doc.harFile, vars) }),
    ...(doc.skipReason === undefined ? {} : { skipReason: interpolateString(doc.skipReason, vars) }),
    steps,
  }
}

/** Read an optional string field, rejecting a wrong type instead of coercing it. */
function optionalString(
  source: Record<string, unknown>,
  key: string,
  label: string,
): string | undefined {
  const value = source[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error(`ux_audit: ${label}: "${key}" must be a string.`)
  return value
}

/** Read an optional enum field. */
function optionalEnum<T extends string>(
  source: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  label: string,
): T | undefined {
  const value = source[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new Error(`ux_audit: ${label}: "${key}" must be one of ${allowed.join(', ')}; got "${String(value)}".`)
  }
  return value as T
}

/**
 * Validate one parsed flow document.
 *
 * @param raw - the parsed JSON.
 * @param sourceLabel - how to name the source in an error message.
 * @returns the validated document.
 * @throws when the header or the steps are malformed.
 */
export function parseFlowDocument(raw: unknown, sourceLabel: string): FlowDocument {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`ux_audit: ${sourceLabel}: a flow file must be a JSON object.`)
  }
  const source = raw as Record<string, unknown>
  const label = `flow ${sourceLabel}`

  // Checked before the enum so the message points at the tool that does own desktop windows.
  if (source.targetType === 'desktop') {
    throw new Error(
      `ux_audit: ${label}: targetType "desktop" is not supported; native desktop flows belong to orca-computer-use.`,
    )
  }
  const targetType = optionalEnum(source, 'targetType', FLOW_TARGETS, label)
  let viewport: ViewportRequest | undefined
  if (source.viewport !== undefined && source.viewport !== null) {
    if (typeof source.viewport === 'string') {
      const preset = optionalEnum(source, 'viewport', FLOW_VIEWPORTS, label)
      if (preset !== undefined) viewport = preset
    } else if (typeof source.viewport === 'object' && !Array.isArray(source.viewport)) {
      const size = source.viewport as Record<string, unknown>
      for (const side of ['width', 'height'] as const) {
        const value = size[side]
        if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
          throw new Error(`ux_audit: ${label}: viewport.${side} must be a positive integer.`)
        }
      }
      viewport = { width: size.width as number, height: size.height as number }
    } else {
      throw new Error(`ux_audit: ${label}: "viewport" must be a preset name or {width,height}.`)
    }
  }
  if (source.skip !== undefined && typeof source.skip !== 'boolean') {
    throw new Error(`ux_audit: ${label}: "skip" must be a boolean.`)
  }
  if (source.steps === undefined) throw new Error(`ux_audit: ${label}: "steps" is required.`)
  let steps: FlowStep[]
  try {
    steps = validateFlowSteps(source.steps, `flow ${sourceLabel} steps`)
  } catch (error) {
    throw new Error(error instanceof Error ? error.message.replace('ux_run_flow needs', 'a flow file needs') : String(error))
  }

  const text = (key: string): string | undefined => optionalString(source, key, label)
  const name = text('name')
  const description = text('description')
  const url = text('url')
  const cdpUrl = text('cdpUrl')
  const pageMatch = text('pageMatch')
  const androidWebView = text('androidWebView')
  const deviceId = text('deviceId')
  const appPackage = text('appPackage')
  const bundleId = text('bundleId')
  const colorScheme = optionalEnum(source, 'colorScheme', FLOW_COLOR_SCHEMES, label)
  const networkPolicy = optionalEnum(source, 'networkPolicy', FLOW_POLICIES, label)
  const harFile = text('harFile')
  const liveVerifiedAt = text('liveVerifiedAt')
  const skipReason = text('skipReason')

  return {
    ...(name === undefined ? {} : { name }),
    ...(description === undefined ? {} : { description }),
    ...(targetType === undefined ? {} : { targetType }),
    ...(url === undefined ? {} : { url }),
    ...(cdpUrl === undefined ? {} : { cdpUrl }),
    ...(pageMatch === undefined ? {} : { pageMatch }),
    ...(androidWebView === undefined ? {} : { androidWebView }),
    ...(deviceId === undefined ? {} : { deviceId }),
    ...(appPackage === undefined ? {} : { appPackage }),
    ...(bundleId === undefined ? {} : { bundleId }),
    ...(viewport === undefined ? {} : { viewport }),
    ...(colorScheme === undefined ? {} : { colorScheme }),
    ...(networkPolicy === undefined ? {} : { networkPolicy }),
    ...(harFile === undefined ? {} : { harFile }),
    ...(liveVerifiedAt === undefined ? {} : { liveVerifiedAt }),
    ...(source.skip === true ? { skip: true } : {}),
    ...(skipReason === undefined ? {} : { skipReason }),
    steps,
  }
}

/**
 * Load and validate one flow file.
 *
 * @param flowPath - the file path, `~` allowed.
 * @returns the absolute path, its directory (for `harFile`) and the document.
 */
export async function loadFlowFile(flowPath: string): Promise<LoadedFlow> {
  const absolute = resolve(expandHomePath(flowPath))
  let text: string
  try {
    text = await readFile(absolute, 'utf8')
  } catch (error) {
    throw new Error(
      `ux_audit: flow file ${absolute} could not be read (${error instanceof Error ? error.message : String(error)}).`,
    )
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new Error(
      `ux_audit: flow file ${absolute} is not valid JSON (${error instanceof Error ? error.message : String(error)}).`,
    )
  }
  return { path: absolute, dir: dirname(absolute), doc: parseFlowDocument(raw, absolute) }
}

/**
 * List the flow files of one directory, in the order a suite must run them.
 *
 * Sorted by UTF-16 code unit rather than `localeCompare`: the same directory has to run in the
 * same order on every machine, and `localeCompare` answers differently per locale.
 *
 * @param flowsDir - the directory to scan, `~` allowed.
 * @returns absolute paths of the top-level `*.json` files.
 */
export async function discoverFlowFiles(flowsDir: string): Promise<string[]> {
  const absolute = resolve(expandHomePath(flowsDir))
  const entries = await readdir(absolute, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && extname(entry.name).toLowerCase() === '.json')
    .map((entry) => join(absolute, entry.name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}
