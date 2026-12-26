/**
 * The shared action layer: one locator strategy and one probe runner for web.
 *
 * `ux_act` (explore) and `ux_run_flow` (replay) differ only in who chooses the next step. Keeping
 * them on one executor is what makes a replayed flow comparable to the exploration that produced
 * it: the same element resolution, the same probe set, the same findings.
 *
 * **Text-first locating, ambiguity is an error.** A flow written after one run has to hit the
 * same control on the next. `getByRole`/`getByText` survives a class rename and a DOM reshuffle
 * that a CSS selector does not; but a text match with several candidates is a coin flip, and
 * silently taking the first would attribute a defect to the wrong component. So the count is
 * checked first, and the error names every candidate.
 *
 * This module only drives a DOM page. Non-DOM drivers build their own locator logic; the shared
 * types (action/expectation/step outcome) live in `driver.ts` so both sides agree on the shape.
 *
 * @module ux-audit/flow
 */
import type { PwLocator, PwPage } from './playwright-loader.ts'

import { DEFAULT_EVAL_TIMEOUT_MS, raceWithAbortAndTimeout, throwIfAborted } from './abort.ts'
import type {
  ActionResult,
  ColorScheme,
  ElementRef,
  Expectation,
  Finding,
  ProbeName,
  ReadState,
} from './driver.ts'
import { PROBE_NAMES } from './driver.ts'

export type { ActionResult, Expectation }

/** How a target was addressed. */
export type TargetRef = number | string

/**
 * The unique locator for one table element: its injected `ref` when present (a single
 * `[data-ux-idx="N"]`), else the readable but possibly non-unique selector.
 *
 * @param page - the live page.
 * @param element - the table row.
 * @returns a locator scoped to that one node.
 */
function elementLocator(page: PwPage, element: ElementRef): PwLocator {
  return page.locator(element.ref ?? element.selector).first()
}

/**
 * Build the ambiguity error, listing what matched.
 *
 * @param target - the requested target.
 * @param count - how many candidates matched.
 * @param strategy - which locator strategy produced them.
 * @returns the error to throw.
 */
function ambiguity(target: string, count: number, strategy: string): Error {
  return new Error(
    `ux_audit: "${target}" is ambiguous — ${count} elements matched by ${strategy}. `
    + 'Pass a more specific target or an element index from the element table; taking the first match would audit the wrong element.',
  )
}

/**
 * Fall back to the element table when a text target matches several nodes.
 *
 * A canvas node or a menu whose label repeats elsewhere cannot be pinned by text, but the element
 * table holds the specific addressable node. When exactly one row's accessible name equals (or,
 * failing that, contains) the target, its ref clicks that node's geometric center
 * deterministically; a still-ambiguous table still raises the ambiguity error rather than
 * guessing.
 *
 * @param page - the live page.
 * @param target - the text target.
 * @param elements - the run's last element table.
 * @returns the resolved locator, or undefined when the table cannot disambiguate.
 */
async function resolveFromTable(
  page: PwPage,
  target: string,
  elements: readonly ElementRef[],
): Promise<{ locator: PwLocator; label: string } | undefined> {
  const exact = elements.filter((element) => element.name === target)
  const candidates = exact.length > 0 ? exact : elements.filter((element) => element.name.includes(target))
  if (candidates.length !== 1) return undefined
  const element = candidates[0]
  if (element === undefined) return undefined
  const locator = elementLocator(page, element)
  if (await locator.count() === 0) return undefined
  return { locator, label: `${element.ref ?? element.selector} (${element.role} "${element.name}") via element table` }
}

/**
 * Resolve a target to a locator, refusing ambiguous text matches.
 *
 * @param page - the live page.
 * @param target - an element index from the last table, or text/CSS.
 * @param elements - the run's last element table, for index addressing.
 * @returns the locator plus the selector text used in findings.
 */
export async function resolveTarget(
  page: PwPage,
  target: TargetRef,
  elements: readonly ElementRef[],
): Promise<{ locator: PwLocator; label: string }> {
  if (typeof target === 'number') {
    const element = elements[target]
    if (element === undefined) {
      throw new Error(
        `ux_audit: element index ${target} is outside the last element table (0..${elements.length - 1}). `
        + 'Call ux_open or ux_act again to refresh the table.',
      )
    }
    const locator = elementLocator(page, element)
    if (await locator.count() === 0) {
      throw new Error(`ux_audit: element ${target} (${element.selector}) is no longer in the page; refresh the element table.`)
    }
    return { locator, label: `${element.selector} (${element.role} "${element.name}")` }
  }

  const byRole = page.getByRole('button', { name: target, exact: false })
  const roleCount = await byRole.count()
  if (roleCount === 1) return { locator: byRole, label: `role=button name~"${target}"` }
  if (roleCount > 1) {
    const fallback = await resolveFromTable(page, target, elements)
    if (fallback !== undefined) return fallback
    throw ambiguity(target, roleCount, 'role=button')
  }

  const byText = page.getByText(target, { exact: false })
  const textCount = await byText.count()
  if (textCount === 1) return { locator: byText, label: `text~"${target}"` }
  if (textCount > 1) {
    const fallback = await resolveFromTable(page, target, elements)
    if (fallback !== undefined) return fallback
    throw ambiguity(target, textCount, 'text')
  }

  const byCss = page.locator(target)
  const cssCount = await byCss.count()
  if (cssCount === 1) return { locator: byCss.first(), label: `css="${target}"` }
  if (cssCount > 1) throw ambiguity(target, cssCount, 'css')

  const fallback = await resolveFromTable(page, target, elements)
  if (fallback !== undefined) return fallback
  throw new Error(
    `ux_audit: nothing matched "${target}" as a button role, as text, or as a CSS selector. `
    + 'Address the element by index from the element table, or pass x/y coordinates for canvas/menu controls.',
  )
}

/**
 * Normalize a hotkey chord's key names to Playwright's `keyboard.press` vocabulary.
 *
 * A flow written by a human names modifiers by habit (`cmd`, `ctrl`, `alt`, `option`) and single
 * keys in lowercase (`tab`, `enter`), but Playwright only accepts the canonical `Meta`/`Control`/
 * `Alt`/`Shift` modifier names and the `Tab`/`Enter`/... key names. Anything else passes through
 * unchanged, so a single character such as `w` stays `w`.
 *
 * @param keys - the chord's keys, modifier first (e.g. `['cmd', 'w']`).
 * @returns the same chord in canonical names.
 */
export function normalizeHotkeyKeys(keys: readonly string[]): string[] {
  const MODIFIERS: Record<string, string> = {
    cmd: 'Meta',
    command: 'Meta',
    meta: 'Meta',
    ctrl: 'Control',
    control: 'Control',
    alt: 'Alt',
    option: 'Alt',
    shift: 'Shift',
  }
  const KEYS: Record<string, string> = {
    tab: 'Tab',
    enter: 'Enter',
    escape: 'Escape',
    space: 'Space',
    backspace: 'Backspace',
    delete: 'Delete',
    arrowup: 'ArrowUp',
    arrowdown: 'ArrowDown',
    arrowleft: 'ArrowLeft',
    arrowright: 'ArrowRight',
    pageup: 'PageUp',
    pagedown: 'PageDown',
    home: 'Home',
    end: 'End',
  }
  return keys.map((key) => {
    const lower = key.toLowerCase()
    return MODIFIERS[lower] ?? KEYS[lower] ?? key
  })
}

/** One option offered by a native `<select>`, reduced to what the matcher needs. */
export type SelectOption = { readonly value: string; readonly label: string }

/** How `decideSelect` resolved a wanted string against a select's options. */
export type SelectDecision =
  | { readonly by: 'value' }
  | { readonly by: 'label' }
  | { readonly by: 'ambiguous-label'; readonly count: number }
  | { readonly by: 'none' }

/**
 * Decide how to address one option: exact value first (the empty string included), then an exact
 * visible label. A label that matches several options is ambiguous — the caller must fall back to
 * `optionIndex` — and a total miss is a hard error, never a silent success.
 *
 * Kept pure so the precedence rules are testable without a browser.
 *
 * @param options - the select's options.
 * @param wanted - the requested value or visible label; the empty string is a real value.
 * @returns how to address the option.
 */
export function decideSelect(options: readonly SelectOption[], wanted: string): SelectDecision {
  if (options.some((option) => option.value === wanted)) return { by: 'value' }
  const labels = options.filter((option) => option.label === wanted)
  if (labels.length === 1) return { by: 'label' }
  if (labels.length > 1) return { by: 'ambiguous-label', count: labels.length }
  return { by: 'none' }
}

/**
 * Format a select's options for an error message.
 *
 * @param options - the select's options.
 * @returns `value="label", ...` or `no options`.
 */
function describeOptions(options: readonly SelectOption[]): string {
  return options.map((option) => `${option.value}="${option.label}"`).join(', ') || 'no options'
}

/**
 * Perform one DOM action and report whether the page responded.
 *
 * @param page - the live page.
 * @param action - the action to take.
 * @param target - element index or text/CSS target; unused by `press`.
 * @param value - input text for `fill`, the option for `select`, key name for `press`.
 * @param elements - the run's last element table.
 * @param optionIndex - for `select`, the 0-based option position; wins over `value` when given.
 * @param signal - the call's cancellation; a spent budget/abort stops before the next side effect.
 * @param timeoutMs - per-operation bound, shrunk to the signal's remaining budget; defaults to the eval budget.
 * @returns what was addressed and whether the page changed.
 */
export async function performAction(
  page: PwPage,
  action: 'click' | 'fill' | 'select' | 'press' | 'scroll' | 'hover',
  target: TargetRef | undefined,
  value: string | undefined,
  elements: readonly ElementRef[],
  optionIndex?: number,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<ActionResult> {
  // Every page call below is bounded by the call's signal so a hung `content`/locator read cannot
  // wedge the run's exclusive queue, and every real side effect is preceded by an abort check so a
  // spent budget/abort never presses, clicks or fills "one more time".
  const effTimeoutMs = timeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS
  const bounded = <T>(operation: Promise<T>, stage: string): Promise<T> =>
    raceWithAbortAndTimeout(operation, signal, effTimeoutMs, stage)

  const before = await bounded(page.content(), 'act')
  if (action === 'press') {
    if (value === undefined || value === '') {
      throw new Error('ux_audit: press requires a key name, e.g. "Tab", "Enter" or "Escape".')
    }
    throwIfAborted(signal, 'act')
    await bounded(page.keyboard.press(value), 'act')
    const after = await bounded(page.content(), 'act')
    return { target: `key:${value}`, changed: before !== after }
  }

  if (target === undefined) throw new Error(`ux_audit: ${action} requires a target.`)
  throwIfAborted(signal, 'act')
  const { locator, label } = await bounded(resolveTarget(page, target, elements), 'act')

  if (action === 'click') {
    throwIfAborted(signal, 'act')
    await bounded(locator.click({ timeout: 10_000 }), 'act')
  } else if (action === 'fill') {
    if (value === undefined) throw new Error('ux_audit: fill requires a value.')
    throwIfAborted(signal, 'act')
    await bounded(locator.fill(value, { timeout: 10_000 }), 'act')
  } else if (action === 'select') {
    throwIfAborted(signal, 'act')
    await bounded(selectOption(locator, value, optionIndex, signal, effTimeoutMs), 'act')
  } else if (action === 'hover') {
    throwIfAborted(signal, 'act')
    await bounded(locator.hover({ timeout: 10_000 }), 'act')
  } else {
    throwIfAborted(signal, 'act')
    await bounded(locator.scrollIntoViewIfNeeded({ timeout: 10_000 }), 'act')
  }

  const after = await bounded(page.content(), 'act')
  return { target: label, changed: before !== after }
}

/**
 * Pick one option of a native `<select>` by position, exact value (empty string included) or
 * exact visible label.
 *
 * The match is decided from the options read out of the page rather than by guessing: a select
 * whose option values are ids (`value="7"`) is normally addressed by its visible label ("北京"),
 * and passing the label to `selectOption({ value })` would silently fail. `optionIndex` wins when
 * given, which is the only way to disambiguate a label that repeats.
 *
 * @param locator - the resolved `<select>`.
 * @param value - the option value (the empty string selects an empty/placeholder option) or its visible label.
 * @param optionIndex - the 0-based option position; wins over `value` when given.
 * @param signal - the call's cancellation; a spent budget/abort stops before the write.
 * @param timeoutMs - per-operation bound, shrunk to the signal's remaining budget; defaults to the eval budget.
 * @throws when the element is not a native select, the index is out of range, or no option matches.
 */
async function selectOption(
  locator: PwLocator,
  value: string | undefined,
  optionIndex?: number,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<void> {
  // The option read and the actual write are bounded and separately abort-checked, so a slow read
  // that outlives the budget cannot fall through to `selectOption` and change the value after the
  // caller already gave up.
  const effTimeoutMs = timeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS
  const bounded = <T>(operation: Promise<T>, stage: string): Promise<T> =>
    raceWithAbortAndTimeout(operation, signal, effTimeoutMs, stage)

  throwIfAborted(signal, 'act')
  const info = await bounded(locator.evaluate((element) => {
    if (!(element instanceof HTMLSelectElement)) return { select: false, options: [] as SelectOption[] }
    const options = Array.from(element.options).map((option) => ({
      value: option.value,
      label: (option.textContent ?? '').trim(),
    }))
    return { select: true, options }
  }), 'act')
  if (!info.select) {
    throw new Error('ux_audit: select only supports a native <select> element; use click on a custom dropdown.')
  }
  const options = info.options
  if (optionIndex !== undefined) {
    if (optionIndex < 0 || optionIndex >= options.length) {
      throw new Error(
        `ux_audit: optionIndex ${optionIndex} is out of range; the select has ${options.length} option(s): ${describeOptions(options)}.`,
      )
    }
    throwIfAborted(signal, 'act')
    await bounded(locator.selectOption({ index: optionIndex }, { timeout: 10_000 }), 'act')
    return
  }
  if (value === undefined) {
    throw new Error('ux_audit: select requires a value (the option value or visible label) or an optionIndex.')
  }
  const decision = decideSelect(options, value)
  if (decision.by === 'value') {
    throwIfAborted(signal, 'act')
    await bounded(locator.selectOption({ value }, { timeout: 10_000 }), 'act')
    return
  }
  if (decision.by === 'label') {
    throwIfAborted(signal, 'act')
    await bounded(locator.selectOption({ label: value }, { timeout: 10_000 }), 'act')
    return
  }
  if (decision.by === 'ambiguous-label') {
    throw new Error(
      `ux_audit: "${value}" matches ${decision.count} options by label; pass optionIndex to pick one. Available: ${describeOptions(options)}.`,
    )
  }
  throw new Error(`ux_audit: no <option> of the select matches "${value}"; available: ${describeOptions(options)}.`)
}

/**
 * Check one expectation against the page.
 *
 * @param page - the live page.
 * @param expect - the expectation.
 * @param consoleErrorCount - console errors observed so far, for `noError`.
 * @returns undefined when satisfied, else why not.
 */
export async function checkExpectation(
  page: PwPage,
  expect: Expectation,
  consoleErrorCount: number,
): Promise<string | undefined> {
  if (expect.visible !== undefined) {
    const reason = await visibilityFailure(page, expect.visible)
    if (reason !== undefined) return reason
  }
  if (expect.text !== undefined) {
    const body = await page.evaluate(() => document.body.innerText)
    if (!body.includes(expect.text)) return `expected page text to contain "${expect.text}"`
  }
  if (expect.url !== undefined) {
    const url = page.url()
    if (!url.includes(expect.url)) return `expected URL to contain "${expect.url}", got "${url}"`
  }
  if (expect.noError === true && consoleErrorCount > 0) {
    return `expected no console errors, but ${consoleErrorCount} occurred`
  }
  return undefined
}

/**
 * Whether any of the first few matched nodes is really painted.
 *
 * `count()` only proves a node exists: a `display: none` or `visibility: hidden` node still
 * matches its text, so an existence check would report a hidden control as present and pass a
 * regression that hid it.
 *
 * @param locator - the candidate locator.
 * @returns how many matched and whether at least one is visible.
 */
async function visibility(locator: PwLocator): Promise<{ count: number; visible: boolean }> {
  const count = await locator.count()
  const limit = Math.min(count, 20)
  for (let index = 0; index < limit; index += 1) {
    if (await locator.nth(index).isVisible()) return { count, visible: true }
  }
  return { count, visible: false }
}

/**
 * Explain why `expect.visible` did not hold, or return undefined when it did.
 *
 * Text first (what a flow usually names), then the string as a CSS selector: a flow that targets
 * `#dialog` should not have to switch syntax just because the target is an element rather than
 * a label.
 *
 * @param page - the live page.
 * @param text - the text or selector the flow expects to see.
 * @returns the failure reason, or undefined when something matched and is visible.
 */
async function visibilityFailure(page: PwPage, text: string): Promise<string | undefined> {
  const byText = await visibility(page.getByText(text, { exact: false }))
  if (byText.visible) return undefined
  if (byText.count > 0) {
    return `expected "${text}" to be visible, but all ${byText.count} matched element(s) are hidden`
  }
  let bySelector: PwLocator | undefined
  let bySelectorResult: { count: number; visible: boolean } | undefined
  try {
    bySelector = page.locator(text)
    bySelectorResult = await visibility(bySelector)
  } catch {
    // Not a selector either: the text simply is not on the page.
    bySelectorResult = undefined
  }
  if (bySelectorResult?.visible === true) return undefined
  if (bySelectorResult !== undefined && bySelectorResult.count > 0) {
    return `expected "${text}" to be visible, but all ${bySelectorResult.count} matched element(s) are hidden`
  }
  return `expected "${text}" to be visible, but nothing matched`
}

/** The actions a flow step can name. */
export const FLOW_ACTIONS = [
  'goto',
  'viewport',
  'colorScheme',
  'click',
  'fill',
  'select',
  'press',
  'scroll',
  'hover',
  'hotkey',
  'swipe',
  'read',
  'rotate',
  'wait',
  'assert',
] as const

/** One accepted flow action. */
export type FlowAction = (typeof FLOW_ACTIONS)[number]

/** The screenshot policies a step accepts. */
export const FLOW_SCREENSHOTS = ['none', 'viewport', 'full'] as const

/** One step of a replayable flow. */
export type FlowStep = {
  readonly name: string
  readonly action: FlowAction
  readonly url?: string
  readonly viewport?: 'desktop' | 'tablet' | 'mobile' | { readonly width: number; readonly height: number }
  /** Colour scheme a `colorScheme` step switches to. */
  readonly colorScheme?: ColorScheme
  readonly target?: string | number
  readonly value?: string
  readonly key?: string
  readonly keys?: readonly string[]
  readonly x?: number
  readonly y?: number
  readonly direction?: 'up' | 'down' | 'left' | 'right'
  readonly amount?: number
  readonly durationMs?: number
  /** For `select`: the 0-based option position, used when value/label cannot disambiguate. */
  readonly optionIndex?: number
  readonly ms?: number
  readonly expect?: Expectation
  readonly probe?: readonly ProbeName[]
  readonly screenshot?: 'none' | 'viewport' | 'full'
  readonly refreshTree?: boolean
}

/** The viewport presets a step may name. */
const STEP_VIEWPORTS = ['desktop', 'tablet', 'mobile'] as const

/** The directions an action may name. */
const STEP_DIRECTIONS = ['up', 'down', 'left', 'right'] as const

/** The colour schemes a step may switch to. */
const STEP_COLOR_SCHEMES = ['light', 'dark'] as const

/**
 * Validate one flow step array before it reaches a driver.
 *
 * The MCP server does not enforce `inputSchema`, so an unknown action or a string where a number
 * belongs would otherwise reach a driver and fail with a much less actionable error (or silently
 * do the wrong thing). Inline steps and flow files run through this same check, so a flow file
 * cannot smuggle in a shape the inline path would reject.
 *
 * @param steps - the raw value from the tool call or the flow file.
 * @param label - what to call the array in an error message.
 * @returns the steps, narrowed.
 * @throws when any step is malformed.
 */
export function validateFlowSteps(steps: unknown, label = 'steps'): FlowStep[] {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error(`ux_audit: ux_run_flow needs a non-empty ${label} array.`)
  }
  for (const [index, raw] of steps.entries()) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error(`ux_audit: step ${index} must be an object.`)
    }
    const step = raw as Record<string, unknown>
    if (typeof step.name !== 'string' || step.name === '') {
      throw new Error(`ux_audit: step ${index} has no name; every step needs one for the report.`)
    }
    if (typeof step.action !== 'string' || !FLOW_ACTIONS.includes(step.action as FlowAction)) {
      throw new Error(
        `ux_audit: step ${index} action must be one of ${FLOW_ACTIONS.join(', ')}; got "${String(step.action)}".`,
      )
    }
    if (step.url !== undefined && typeof step.url !== 'string') {
      throw new Error(`ux_audit: step ${index} url must be a string.`)
    }
    if (step.viewport !== undefined) {
      if (typeof step.viewport === 'string') {
        if (!STEP_VIEWPORTS.includes(step.viewport as (typeof STEP_VIEWPORTS)[number])) {
          throw new Error(`ux_audit: step ${index} viewport must be one of ${STEP_VIEWPORTS.join(', ')}.`)
        }
      } else if (typeof step.viewport === 'object' && step.viewport !== null && !Array.isArray(step.viewport)) {
        const viewport = step.viewport as Record<string, unknown>
        for (const side of ['width', 'height'] as const) {
          const value = viewport[side]
          if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
            throw new Error(`ux_audit: step ${index} viewport.${side} must be a positive integer.`)
          }
        }
      } else {
        throw new Error(`ux_audit: step ${index} viewport must be a preset name or {width,height}.`)
      }
    }
    if (step.colorScheme !== undefined) {
      if (typeof step.colorScheme !== 'string' || !STEP_COLOR_SCHEMES.includes(step.colorScheme as ColorScheme)) {
        throw new Error(`ux_audit: step ${index} colorScheme must be "light" or "dark".`)
      }
    }
    if (step.action === 'colorScheme' && step.colorScheme === undefined) {
      throw new Error(`ux_audit: step ${index} is a colorScheme step and needs a colorScheme value.`)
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
    if (step.keys !== undefined) {
      if (!Array.isArray(step.keys) || step.keys.some((item) => typeof item !== 'string')) {
        throw new Error(`ux_audit: step ${index} keys must be an array of strings.`)
      }
    }
    for (const field of ['x', 'y', 'amount', 'durationMs', 'ms'] as const) {
      const value = step[field]
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
        throw new Error(`ux_audit: step ${index} ${field} must be a finite number.`)
      }
    }
    if (step.optionIndex !== undefined) {
      if (typeof step.optionIndex !== 'number' || !Number.isInteger(step.optionIndex) || step.optionIndex < 0) {
        throw new Error(`ux_audit: step ${index} optionIndex must be a non-negative integer.`)
      }
    }
    if (step.direction !== undefined) {
      if (typeof step.direction !== 'string' || !STEP_DIRECTIONS.includes(step.direction as (typeof STEP_DIRECTIONS)[number])) {
        throw new Error(`ux_audit: step ${index} direction must be one of ${STEP_DIRECTIONS.join(', ')}.`)
      }
    }
    if (step.probe !== undefined) {
      if (!Array.isArray(step.probe)) throw new Error(`ux_audit: step ${index} probe must be an array of probe names.`)
      for (const item of step.probe) {
        if (typeof item !== 'string' || !PROBE_NAMES.includes(item as ProbeName)) {
          throw new Error(`ux_audit: unknown probe "${String(item)}" in step ${index}; use ${PROBE_NAMES.join(', ')}.`)
        }
      }
    }
    if (step.screenshot !== undefined) {
      if (typeof step.screenshot !== 'string' || !FLOW_SCREENSHOTS.includes(step.screenshot as (typeof FLOW_SCREENSHOTS)[number])) {
        throw new Error(`ux_audit: step ${index} screenshot must be one of ${FLOW_SCREENSHOTS.join(', ')}.`)
      }
    }
    if (step.refreshTree !== undefined && typeof step.refreshTree !== 'boolean') {
      throw new Error(`ux_audit: step ${index} refreshTree must be a boolean.`)
    }
    if (step.expect !== undefined) {
      if (typeof step.expect !== 'object' || step.expect === null || Array.isArray(step.expect)) {
        throw new Error(`ux_audit: step ${index} expect must be an object.`)
      }
      // Checked here rather than in the interpolator: a non-string expectation would otherwise
      // surface as a bare `TypeError` from `String.prototype.replace`.
      const expect = step.expect as Record<string, unknown>
      for (const field of ['visible', 'text', 'url'] as const) {
        if (expect[field] !== undefined && typeof expect[field] !== 'string') {
          throw new Error(`ux_audit: step ${index} expect.${field} must be a string.`)
        }
      }
      if (expect.noError !== undefined && typeof expect.noError !== 'boolean') {
        throw new Error(`ux_audit: step ${index} expect.noError must be a boolean.`)
      }
    }
  }
  return steps as FlowStep[]
}

/**
 * What one executed step produced.
 *
 * A type alias, not an interface: the value travels inside a tool result and must satisfy
 * `JsonValue`.
 */
export type StepOutcome = {
  readonly index: number
  readonly name: string
  readonly ok: boolean
  readonly findings: Finding[]
  readonly inconclusive: { probe: string; reason: string; count: number }[]
  readonly shotPaths: string[]
  readonly reason?: string
  /** Set when the step was a `read` action: the structured read-only state. */
  readonly read?: ReadState
}
