/**
 * The driver contract: the one seam every platform plugs into.
 *
 * The plugin keeps a single tool surface and a single report pipeline, but the thing it drives
 * is not always a DOM. This module is the whole boundary: an `AuditDriver` captures screenshots,
 * reads a control tree, runs probes, performs actions, and cleans itself up. Web/CDP, Android
 * and iOS each implement it; nothing above it knows which is which.
 *
 * Two rules make the seam honest rather than decorative:
 *
 *  - **A driver declares what it can actually measure.** `DriverCapabilities` is the source of
 *    truth for the default probe set, and a probe a driver cannot decide goes into
 *    `inconclusive`, never a fabricated zero-finding "pass" (which would read as green on a
 *    platform that never looked).
 *  - **Coordinates are one space.** `ElementRef.rect`, the pixels the model sees in the returned
 *    screenshot, and the pixels an action accepts are the same space. Cross-platform differences
 *    are converted once, inside the driver; the caller never guesses a conversion.
 *
 * @module ux-audit/driver
 */

/** A JSON-compatible value, as tool results and evidence records carry. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

/** Which platform backend a run is driving. */
export type TargetKind = 'web' | 'cdp' | 'desktop' | 'android' | 'ios'

/** Why a driver was closed; the session routes a switch/idle/dispose through `close()`. */
export type CloseReason = 'user' | 'switch' | 'idle' | 'dispose'

/** Severity of one finding; the report groups by it. */
export type Severity = 'P0' | 'P1'

/**
 * One audit finding, as the report and the model both consume it.
 *
 * A type alias, not an interface: a tool value has to satisfy `JsonValue`, and TypeScript gives
 * a type alias an implicit index signature while an interface gets none.
 */
export type Finding = {
  readonly probe: string
  readonly severity: Severity
  readonly title: string
  readonly selector?: string
  readonly detail: Record<string, string | number | boolean>
}

/** One check that could not reach a verdict, with the reason and how many. */
export type InconclusiveItem = {
  readonly probe: string
  readonly reason: string
  readonly count: number
  /** Optional context so a caller can say which element/check was skipped. */
  readonly title?: string
  readonly selector?: string
  readonly note?: string
}

/** Options that shape one element-table read. */
export type ElementReadOptions = { readonly refresh?: boolean }

/** Options that shape one probe run. */
export type ProbeOptions = {
  readonly minTouchTargetCssPx?: number
  readonly minTouchTargetDp?: number
  readonly refresh?: boolean
}

/** Result of one probe run: findings plus what could not be decided. */
export type ProbeReport = {
  readonly findings: Finding[]
  /** Checks or elements skipped for a stated reason, with the reason counted. */
  readonly inconclusive: InconclusiveItem[]
  /** Findings dropped by `maxFindings`, so a cut is never silent. */
  readonly truncated: number
}

/** The probe names the tools accept. */
export const PROBE_NAMES = [
  'overflow',
  'truncation',
  'overlap',
  'contrast',
  'focus',
  'console',
  'touch-target',
  'safe-area',
] as const

/** One accepted probe name. */
export type ProbeName = (typeof PROBE_NAMES)[number]

/** The actions `ux_act` and flow steps can perform. */
export const ACTION_NAMES = ['click', 'fill', 'select', 'press', 'scroll', 'hover', 'hotkey', 'swipe', 'read'] as const

/** One accepted action name. */
export type ActionName = (typeof ACTION_NAMES)[number]

/** The colour scheme a run or a step can emulate. */
export type ColorScheme = 'light' | 'dark'

/**
 * Network behaviour and HAR bookkeeping live in `har.ts` (the module that owns what a saved HAR
 * may contain); they are re-exported here so a driver imports one module for its whole contract.
 */
export type { HarSaveResult, HarSanitizeStats, NetworkMode, NetworkPolicy, ReplayMiss } from './har.ts'

/** The stress modes `ux_stress` accepts. */
export const STRESS_MODES = ['rapid-click', 'long-input', 'empty-submit', 'rotate'] as const

/** One accepted stress mode. */
export type StressMode = (typeof STRESS_MODES)[number]

/**
 * One addressable element in the table a driver returns.
 *
 * A type alias, not an interface: tool values must satisfy `JsonValue`.
 */
export type ElementRef = {
  readonly index: number
  readonly role: string
  readonly name: string
  readonly selector: string
  /**
   * Web/CDP only: a stable, unique locator for index addressing, distinct from `selector` (which
   * is a readable but non-unique CSS-ish hint that may match several nodes). Set to an injected
   * `[data-ux-idx="N"]`; when present it is what `ux_act` re-queries, so index clicks never fall
   * through `.first()` to a same-class sibling.
   */
  readonly ref?: string
  /** Control rectangle, in the pixel space of the most recent screenshot. */
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  /** L3 Android resource-id or iOS accessibilityIdentifier. */
  readonly resourceId?: string
  /** Control-tree parent index, so overlap can exclude parent/child pairs. */
  readonly parentIndex?: number
  /** Whether the control is interactive by the platform's own rule. */
  readonly interactive?: boolean
}

/** Elements one table carries before it is truncated. */
export const MAX_ELEMENTS_PER_TABLE = 120

/** What a run reports about its target, for `ux_open`/`ux_act`/`ux_report`. */
export type TargetDescriptor = {
  readonly targetLabel: string
  readonly title: string | null
  readonly url: string | null
  readonly viewport: string
  readonly docWidth: number
  readonly docHeight: number
  /** Only Web/CDP have a horizontal overflow pixel value; others are `null`, never `0`. */
  readonly overflowX: number | null
}

/** The target `ux_open` asks a driver to open. */
export type OpenTarget = {
  readonly targetType: TargetKind
  readonly url?: string
  readonly cdpUrl?: string
  readonly pageMatch?: string
  readonly androidWebView?: string
  readonly app?: string
  readonly windowId?: number
  readonly deviceId?: string
  readonly appPackage?: string
  readonly bundleId?: string
}

/** A viewport request, by preset name or explicit size. */
export type ViewportRequest = 'desktop' | 'tablet' | 'mobile' | { readonly width: number; readonly height: number }

/** Options that shape how a target is opened. */
export type OpenOptions = {
  readonly viewport: ViewportRequest
  readonly headed: boolean
  /** Long edge the returned screenshot is scaled toward, best effort per driver. */
  readonly targetLongEdge: number
  /** Emulated `prefers-color-scheme` for web/cdp runs. */
  readonly colorScheme?: ColorScheme
  /**
   * Named persistent profile to reuse. Omitted means an isolated temporary profile that is
   * deleted when the run closes: two runs of the same plugin must never fight over one Chrome
   * `SingletonLock`.
   */
  readonly profileName?: string
  /** `live` (default), `record` into `harPath`, or `replay` from it. */
  readonly networkMode?: 'live' | 'record' | 'replay'
  /** The HAR file a `record`/`replay` run writes to or reads from. */
  readonly harPath?: string
  /**
   * Internal: a flow whose first step is `goto` may start the web context on `about:blank`, so
   * the replay routes are mounted before the first navigation happens.
   */
  readonly allowBlankUrl?: boolean
  /** How long a native `uiautomator dump` may take before falling back (Android). */
  readonly dumpTimeoutMs?: number
}

/** A control-tree snapshot. */
export type ElementSnapshot = {
  readonly elements: ElementRef[]
  readonly truncated: boolean
  /** Tree read timed out and the previous tree was reused (L3 Android). */
  readonly stale?: boolean
  /** Milliseconds the tree dump took, for diagnostics and timeout tuning. */
  readonly dumpMs?: number
  /** Semantic tree is sparse (Flutter/self-drawn); the model should fall back to coordinates. */
  readonly treeSparse?: boolean
  /** Why reading the tree failed, when it did; the previous tree may have been reused. */
  readonly treeError?: string
}

/** One action to perform, addressed by index / text / pixel. */
export type ActionRequest = {
  readonly action: ActionName
  /** Element-table index string, or visible text / CSS selector. */
  readonly target?: string
  /** Pixel coordinates in the most recent screenshot space (fallback addressing). */
  readonly x?: number
  readonly y?: number
  readonly value?: string
  readonly key?: string
  readonly keys?: readonly string[]
  readonly direction?: 'up' | 'down' | 'left' | 'right'
  readonly amount?: number
  readonly durationMs?: number
  /** Option index for `select`, when the target exposes an option list by position. */
  readonly optionIndex?: number
  /** Per-field text cap for the `read` action; defaults to the 2000-char wire budget. */
  readonly maxTextLength?: number
  /** Ask the driver to re-read the element table after the action. */
  readonly refresh?: boolean
}

/** Whitelisted read-only attributes and form state of one element. */
export type ReadAttributes = {
  readonly title: string | null
  readonly role: string | null
  readonly class: string | null
  readonly href: string | null
  readonly placeholder: string | null
  readonly disabled: boolean | null
  readonly checked: boolean | null
  /** Current value; `[REDACTED]` for a password input, never the plaintext. */
  readonly value: string | null
  readonly aria: Record<string, string>
  readonly data: Record<string, string>
}

/** Scroll and geometry metrics of one element (or the document scroll root). */
export type ReadMetrics = {
  readonly scrollTop: number
  readonly scrollLeft: number
  readonly scrollHeight: number
  readonly scrollWidth: number
  readonly clientHeight: number
  readonly clientWidth: number
  /** `Math.max(0, scrollHeight - clientHeight - scrollTop)` — how much is left to scroll down. */
  readonly distanceToBottom: number
}

/** Structured read-only state without the address label. */
export type ReadSnapshot = {
  /** Full text, each field capped at the read limit; `truncated` when either was cut. */
  readonly text: { readonly textContent: string; readonly innerText: string; readonly truncated: boolean }
  readonly attributes: ReadAttributes
  readonly metrics: ReadMetrics
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly visible: boolean
  readonly inViewport: boolean
}

/** What a `read` action returns: the state plus what was addressed (`document` for the root). */
export type ReadState = { readonly target: string } & ReadSnapshot

/** What one action resolved to and what changed. */
export type ActionResult = {
  readonly target: string
  readonly changed: boolean
  /** Side observations, e.g. `keyboardOcclusion` after a mobile `fill`. */
  readonly observation?: Record<string, JsonValue>
  /** Set only by the `read` action: the structured read-only state. */
  readonly read?: ReadState
}

/** One screenshot request a driver understands. */
export type DriverShotOptions = {
  readonly fullPage: boolean
  readonly clip?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly scale?: number
  readonly format?: 'jpeg' | 'png'
  readonly targetLongEdge: number
}

/** One captured image, as the driver hands it up before it is stored. */
export type CaptureResult = {
  readonly shots: readonly {
    readonly data: Buffer
    readonly mediaType: 'image/jpeg' | 'image/png'
    readonly width: number
    readonly height: number
    readonly segment?: { readonly index: number; readonly total: number; readonly top: number }
  }[]
  readonly pageWidth: number
  readonly pageHeight: number
  readonly scale: number
  readonly split: boolean
}

/** One stress request. */
export type StressRequest = {
  readonly mode: StressMode
  /** Not required by `rotate`. */
  readonly selector?: string
  readonly times?: number
  readonly length?: number
}

/** What one stress run observed plus what it could not decide. */
export type StressOutcome = {
  readonly observation: Record<string, JsonValue>
  readonly findings: Finding[]
  /** Undecidable dimensions, structured — never a free-form string. */
  readonly inconclusive: readonly InconclusiveItem[]
}

/** A post-condition a flow step or `ux_act` can assert. */
export type Expectation = {
  readonly visible?: string
  readonly text?: string
  readonly url?: string
  readonly noError?: boolean
}

/** What capabilities a driver declares, so the caller can default the probe set. */
export type DriverCapabilities = {
  readonly fullPageScreenshot: boolean
  readonly clipScreenshot: boolean
  readonly viewportResize: boolean
  /** The probes this driver can truly decide in the current mode. */
  readonly probes: readonly ProbeName[]
  readonly actions: readonly ActionName[]
  readonly stressModes: readonly StressMode[]
  readonly networkCounting: boolean
}

/**
 * The execution context one tool call hands a driver.
 *
 * Passed per call, never cached: a cached context would hand later calls an already-settled
 * signal, so a client that disconnects could no longer cancel the work it started.
 */
export interface DriverCallContext {
  /** This call's cancellation, which the driver must forward to native/child work. */
  readonly signal: AbortSignal
}

/** The one interface every platform backend implements. */
export interface AuditDriver {
  readonly kind: TargetKind
  readonly capabilities: DriverCapabilities
  open(target: OpenTarget, options: OpenOptions, call: DriverCallContext): Promise<TargetDescriptor>
  screenshot(options: DriverShotOptions, call: DriverCallContext): Promise<CaptureResult>
  /** Feedback after a shot is stored, so coordinate spaces align. */
  syncShotFrame?(width: number, height: number): void
  /** Project raw/logical element rects into the current displayed image frame for tool output. */
  projectElements?(elements: readonly ElementRef[]): ElementRef[]
  readElements(call: DriverCallContext, options?: ElementReadOptions): Promise<ElementSnapshot>
  probe(checks: readonly ProbeName[], call: DriverCallContext, options?: ProbeOptions): Promise<ProbeReport>
  act(request: ActionRequest, elements: readonly ElementRef[], call: DriverCallContext): Promise<ActionResult>
  stress(request: StressRequest, elements: readonly ElementRef[], call: DriverCallContext): Promise<StressOutcome>
  checkExpectation(expect: Expectation, call: DriverCallContext): Promise<string | undefined>
  /** Navigation and viewport control for flows; non-web drivers degrade or throw. */
  goto?(url: string, call: DriverCallContext): Promise<void>
  setViewport?(size: ViewportRequest, call: DriverCallContext): Promise<void>
  /** Switch the emulated colour scheme for the rest of the run. */
  setColorScheme?(scheme: ColorScheme, call: DriverCallContext): Promise<void>
  /** Requests a `replay` run could not serve from its HAR; empty when nothing missed. */
  getReplayMisses?(): readonly import('./har.ts').ReplayMiss[]
  /** What the sanitised HAR save changed, once `close()` finished writing it. */
  getLastHarSave?(): import('./har.ts').HarSaveResult | undefined
  /** Why the last sanitised HAR save failed, when it did; read after `close()`. */
  getLastHarSaveError?(): string | undefined
  /** Live read, for `ux_open` / `ux_act` / `ux_report`. */
  describeTarget(): TargetDescriptor
  /** Single idempotent cleanup entry (user close / switch / idle / dispose). */
  close(reason?: CloseReason): Promise<void>
}

/** The console events one run accumulates (Web/CDP only). */
export type ConsoleEvent = {
  readonly kind: 'error' | 'pageerror' | 'requestfailed'
  readonly text: string
  readonly url: string
}
