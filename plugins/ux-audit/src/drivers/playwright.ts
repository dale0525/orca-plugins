/**
 * L1: the Playwright driver, serving both `web` and `cdp`.
 *
 * One driver, not two, because `web` and `cdp` share every page operation — screenshot, element
 * table, DOM probes, `fill`/`click`, stress. They differ only in connector lifecycle and viewport
 * strategy, and that difference lives in a private `Connection` seam chosen by `kind`:
 *
 *  - `web` launches its own persistent-context browser, which it owns and closes.
 *  - `cdp` attaches to an already-running app (Electron/Tauri/WebView2 or an Android debug WebView
 *    bridged by `adb forward`). It must never close the user's page or context —
 *    `browser.close()` on a `connectOverCDP` browser only detaches the WebSocket, and even the
 *    emulation overrides are unwound in a fixed order before detaching.
 *
 * Touch semantics are enabled with `hasTouch` alone, never `isMobile`: measured, `isMobile: true`
 * lays a page without a `<meta viewport>` out at 980px while the screenshot still crops at 390px,
 * and `hasTouch` already yields `pointer: coarse` + `hover: none`. `deviceScaleFactor` is never
 * set, because raw CDP screenshots are independent of DPR and setting it only perturbs the page's
 * own media queries.
 *
 * @module ux-audit/drivers/playwright
 */
import { stat } from 'node:fs/promises'
import { join } from 'node:path'

import type { UxAuditConfig } from '../core/config.ts'
import { browserGuidance, defaultResolveEnv, resolveBrowser, type BrowserResolution } from '../core/browser-resolve.ts'
import {
  createEphemeralDir,
  isProfileLockError,
  profileLockMessage,
  removeEphemeralDir,
  resolveAdbBin,
  resolveAuditHome,
  resolveNamedProfileDir,
} from '../core/home.ts'
import {
  isTextualMime,
  redactRequestBody,
  redactSensitiveUrl,
  validateHarPath,
  writeSanitizedHarAtomic,
  type HarSaveResult,
  type NetworkMode,
  type ReplayMiss,
} from '../core/har.ts'
import {
  loadPlaywright,
  type PwBrowser,
  type PwBrowserContext,
  type PwCdpSession,
  type PwPage,
  type PwRequest,
} from '../core/playwright-loader.ts'
import { processes, validateDeviceId } from '../core/process.ts'
import { isTouchViewport, resolveViewport } from '../core/viewport.ts'
import type {
  ActionRequest,
  ActionResult,
  AuditDriver,
  CaptureResult,
  CloseReason,
  ColorScheme,
  ConsoleEvent,
  DriverCallContext,
  DriverCapabilities,
  DriverShotOptions,
  ElementRef,
  ElementSnapshot,
  Expectation,
  OpenOptions,
  OpenTarget,
  ProbeName,
  ProbeOptions,
  ReadSnapshot,
  ProbeReport,
  StressOutcome,
  StressRequest,
  TargetDescriptor,
  TargetKind,
  ViewportRequest,
} from '../core/driver.ts'
import { MAX_ELEMENTS_PER_TABLE } from '../core/driver.ts'
import {
  elementWheelPointScript,
  MAX_READ_TEXT_CHARS,
  offsetsChanged,
  readStateScript,
  scrollOffsetsAtPointScript,
  type ScrollOffsetEntry,
  settleFrameScript,
  STABLE_FRAME_TIMEOUT_MS,
} from '../core/dom-scripts.ts'
import {
  attachConsoleListeners,
  consoleFindings,
  runDomProbes,
  runFocusProbe,
  runSafeAreaProbe,
  runTouchTargetProbe,
} from '../core/probes.ts'
import { capture, isViewportCapture, mapShotPoint, nextShotFrame } from '../core/shots.ts'
import { runStress } from '../core/stress.ts'
import { checkExpectation as checkDomExpectation, normalizeHotkeyKeys, performAction, resolveTarget } from '../core/flow.ts'

/**
 * Named profiles currently held by a live run of this process.
 *
 * Chrome's own `SingletonLock` would refuse the second launch, but only after a browser process
 * has already started and with a message that names a path rather than the run holding it; the
 * set turns that into an immediate, actionable error. Keys are resolved absolute paths, lowered
 * on Windows where the filesystem is case-insensitive.
 */
const activeNamedProfiles = new Set<string>()

/** Replay misses kept per run; enough to name what is missing without flooding a tool result. */
const MAX_REPLAY_MISSES = 50

/** Bounded wait for a wheel to move any scroll offset before the action reports `changed`; never an error on expiry. */
const WHEEL_SETTLE_TIMEOUT_MS = 500

/**
 * Hard wall-clock cap for the post-action frame wait, enforced in Node.
 *
 * The page-side timer cannot be trusted as the bound: a hidden/background tab throttles page
 * timers (roughly 1s, or far more under intensive throttling). Node timers are not throttled, so
 * this is what guarantees the action cannot be dragged out by the page.
 */
export const STABLE_FRAME_NODE_TIMEOUT_MS = 120

/**
 * Largest request body the replay normaliser will decode.
 *
 * Above this a body is treated as an opaque upload: it cannot be a documented credential carrier,
 * and decoding it would allocate a string the size of the upload (or throw on the limit).
 */
const MAX_REPLAY_BODY_BYTES = 10 * 1024 * 1024

/** The base probe set the `web` driver can decide (no safe-area — that is端侧 only). */
const WEB_PROBES: readonly ProbeName[] = [
  'overflow', 'truncation', 'overlap', 'contrast', 'focus', 'console',
]

/** The `cdp` set: the web set, plus safe-area in WebView mode. */
const CDP_PROBES: readonly ProbeName[] = [
  'overflow', 'truncation', 'overlap', 'contrast', 'focus', 'console',
]

/** Options the driver factory carries in. */
export interface PlaywrightDriverOptions {
  readonly kind: Extract<TargetKind, 'web' | 'cdp'>
  readonly config: () => UxAuditConfig
  readonly logger: { info(message: string): void; warn(message: string): void }
}

/**
 * Reject a CDP URL that is not loopback or not http(s)/ws(s).
 *
 * Attaching over CDP drives arbitrary pages; confining the target to loopback keeps the connector
 * from being pointed at a production debug port.
 *
 * @param cdpUrl - the URL the caller supplied.
 * @throws when the protocol is not allowed or the host is not loopback.
 */
export function assertLoopbackCdpUrl(cdpUrl: string): void {
  let parsed: URL
  try {
    parsed = new URL(cdpUrl)
  } catch {
    throw new Error(`ux_audit: cdpUrl "${cdpUrl}" is not a valid URL.`)
  }
  const protocol = parsed.protocol
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(protocol)) {
    throw new Error(`ux_audit: cdpUrl protocol "${protocol}" is not allowed; use http(s) or ws(s).`)
  }
  if (!isLoopbackHost(parsed.hostname)) {
    throw new Error(
      `ux_audit: cdpUrl host "${parsed.hostname}" is not loopback; only 127.0.0.1 / localhost / [::1] are allowed.`,
    )
  }
}

/**
 * Whether a hostname is a loopback literal.
 *
 * @param host - hostname from a parsed URL.
 * @returns whether it names the local machine.
 */
function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
}

/**
 * Select one business page from a CDP connection, refusing ambiguity.
 *
 * @param browser - the connected browser.
 * @param pageMatch - optional title/URL substring.
 * @returns the chosen page.
 * @throws when zero or several pages match.
 */
export async function selectPage(browser: PwBrowser, pageMatch: string | undefined): Promise<PwPage> {
  const pages: PwPage[] = []
  for (const context of browser.contexts()) pages.push(...context.pages())
  const business = pages.filter((page) => {
    const url = page.url()
    return !url.startsWith('devtools://') && !url.startsWith('chrome-extension://')
  })
  const candidates = pageMatch === undefined || pageMatch === ''
    ? business
    : business.filter((page) => page.url().toLowerCase().includes(pageMatch.toLowerCase()))
  if (candidates.length === 1) {
    const page = candidates[0]
    if (page === undefined) throw new Error('ux_audit: page selection failed.')
    return page
  }
  const described = candidates.map((page) => `"${page.url()}"`).join(', ')
  if (candidates.length === 0) {
    throw new Error(
      `ux_audit: no matching page on the CDP target${
        pageMatch === undefined ? '' : ` for "${pageMatch}"`
      }. Call ux_open with pageMatch or open the target page first.`,
    )
  }
  throw new Error(`ux_audit: ${candidates.length} pages matched (${described}); pass pageMatch to disambiguate.`)
}

/** One swipe end point from a start point and direction. */
function swipeEnd(
  from: { x: number; y: number },
  direction: 'up' | 'down' | 'left' | 'right',
  distance: number,
): { x: number; y: number } {
  if (direction === 'up') return { x: from.x, y: from.y - distance }
  if (direction === 'down') return { x: from.x, y: from.y + distance }
  if (direction === 'left') return { x: from.x - distance, y: from.y }
  return { x: from.x + distance, y: from.y }
}

/**
 * The wheel/scroll delta one direction and distance mean.
 *
 * @param direction - the scroll direction.
 * @param amount - pixels to scroll.
 * @returns the delta, in the sign convention `mouse.wheel` and `scrollBy` both use.
 */
function scrollDelta(direction: 'up' | 'down' | 'left' | 'right', amount: number): { x: number; y: number } {
  if (direction === 'up') return { x: 0, y: -amount }
  if (direction === 'down') return { x: 0, y: amount }
  if (direction === 'left') return { x: -amount, y: 0 }
  return { x: amount, y: 0 }
}

/**
 * Turn an element index string into a number, else keep it as text.
 *
 * @param raw - the target as received.
 * @returns the index when it is one, else the string.
 */
function targetOf(raw: string | undefined): number | string | undefined {
  if (raw === undefined) return undefined
  const numeric = Number(raw)
  return Number.isInteger(numeric) && String(numeric) === raw ? numeric : raw
}

/** Raw element row, mirrored by the page-side literal. */
interface RawElement {
  readonly role: string
  readonly name: string
  readonly selector: string
  readonly ref: string
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
}

/**
 * In-page element table. Self-contained by contract.
 *
 * @param options - row budget.
 * @returns the addressable elements in DOM order.
 */
function elementTableScript(options: { limit: number }): RawElement[] {
  const CANDIDATES = 'a[href],button,input,select,textarea,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="menuitem"],[tabindex]:not([tabindex="-1"])'
  const rows: RawElement[] = []
  // Monotonic per-page counter so every included element gets a stable, unique `data-ux-idx`. A
  // fresh id each read means a node that later stops being a candidate keeps an older, different
  // id instead of colliding with a new one.
  const state = window as unknown as { __uxAuditSeq?: number }
  let seq = state.__uxAuditSeq ?? 0
  for (const element of Array.from(document.querySelectorAll(CANDIDATES))) {
    if (rows.length >= options.limit) break
    const rect = element.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) continue
    const style = getComputedStyle(element)
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue
    const id = element.getAttribute('id')
    const cls = element.getAttribute('class')
    const first = cls === null ? '' : cls.trim().split(/\s+/u)[0] ?? ''
    const tag = element.tagName.toLowerCase()
    const selector = id !== null && id !== '' ? `#${id}` : first === '' ? tag : `${tag}.${first}`
    const role = element.getAttribute('role') ?? tag
    const label = element.getAttribute('aria-label')
      ?? element.getAttribute('placeholder')
      ?? (element.textContent ?? '').replace(/\s+/gu, ' ').trim()
    seq += 1
    element.setAttribute('data-ux-idx', String(seq))
    rows.push({
      role,
      name: label.slice(0, 60),
      selector,
      ref: `[data-ux-idx="${seq}"]`,
      rect: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    })
  }
  state.__uxAuditSeq = seq
  return rows
}

/**
 * Read the addressable element table of the current page.
 *
 * @param page - the live page.
 * @returns the elements, capped at {@link MAX_ELEMENTS_PER_TABLE}.
 */
export async function readElementTable(page: PwPage): Promise<ElementRef[]> {
  const raw = await page.evaluate(elementTableScript, { limit: MAX_ELEMENTS_PER_TABLE })
  return raw.map((element, index) => ({ index, ...element }))
}

/**
 * The Playwright driver.
 */
export class PlaywrightDriver implements AuditDriver {
  readonly kind: Extract<TargetKind, 'web' | 'cdp'>

  private readonly options: PlaywrightDriverOptions
  private browser: PwBrowser | undefined
  private context: PwBrowserContext | undefined
  private page: PwPage | undefined
  private consoleEvents: ConsoleEvent[] = []
  private detachConsole: (() => void) | undefined
  private viewport = { width: 0, height: 0 }
  private touch = false
  /** Persistent CDP session used for in-flow viewport/touch overrides. */
  private emulation: PwCdpSession | undefined
  /** `adb forward` port allocated for an Android WebView CDP bridge, if any. */
  private adbForwardPort: number | undefined
  /** The device that port was forwarded for, so the removal names it on a multi-device host. */
  private adbDeviceId: string | undefined
  /** `androidWebView` mode enables the safe-area probe. */
  private webviewMode = false
  /** Final normalized screenshot size, set by `syncShotFrame`. */
  private shotWidth = 0
  private shotHeight = 0
  /** Whether the most recent `screenshot` was a plain viewport capture (the only kind that frames coordinates). */
  private lastCaptureViewportOnly = false
  /** Last target descriptor fields that do not need a live page read. */
  private label = ''
  /** Cached descriptor, refreshed on open and after each state change. */
  private descriptor: TargetDescriptor = {
    targetLabel: '',
    title: null,
    url: null,
    viewport: '0x0',
    docWidth: 0,
    docHeight: 0,
    overflowX: null,
  }
  /** The network mode the current run uses; `live` until a web run sets one. */
  private networkMode: NetworkMode = 'live'

  /** The emulated colour scheme this run set, so a CDP close can restore the host page. */
  private colorScheme: ColorScheme | undefined
  /** The isolated profile directory this run created, deleted on close. */
  private ephemeralProfileDir: string | undefined
  /** The key of the named profile this run holds, released on close. */
  private namedProfileKey: string | undefined
  /** Where Playwright writes the raw capture; inside a temporary directory. */
  private rawHarPath: string | undefined
  /** Where the sanitised HAR must land. */
  private finalHarPath: string | undefined
  /** The temporary directory holding the raw capture. */
  private tempHarDir: string | undefined
  /** What the last sanitised save changed, read by `ux_close` / `ux_run_flow` / `ux_run_suite`. */
  private lastHarSave: HarSaveResult | undefined
  /** Why the last sanitised save failed, when it did. */
  private lastHarSaveError: string | undefined
  /** Requests a replay could not serve from its HAR. */
  private replayMisses: ReplayMiss[] = []

  constructor(options: PlaywrightDriverOptions) {
    this.options = options
    this.kind = options.kind
  }

  /**
   * The declared capabilities, recomputed live.
   *
   * A getter rather than a fixed field: the applicable probe set depends on the current viewport
   * (`touch-target` only on touch viewports) and WebView mode (`safe-area` only there). A stale
   * snapshot would let the tooling default to `touch-target` on a desktop run, which is the
   * false-positive this fixes.
   */
  get capabilities(): DriverCapabilities {
    return {
      fullPageScreenshot: true,
      clipScreenshot: true,
      viewportResize: true,
      probes: this.activeProbes(),
      actions: ['click', 'fill', 'select', 'press', 'scroll', 'hover', 'hotkey', 'swipe', 'read'],
      stressModes: ['rapid-click', 'long-input', 'empty-submit'],
      networkCounting: true,
    }
  }

  /** The probe set in force: touch-target on touch viewports, safe-area in WebView mode. */
  private activeProbes(): readonly ProbeName[] {
    const base: ProbeName[] = this.kind === 'cdp' ? [...CDP_PROBES] : [...WEB_PROBES]
    if (this.touch) base.push('touch-target')
    if (this.kind === 'cdp' && this.webviewMode) base.push('safe-area')
    return base
  }

  async open(target: OpenTarget, options: OpenOptions, call: DriverCallContext): Promise<TargetDescriptor> {
    const size = resolveViewport(options.viewport)
    const touch = isTouchViewport(options.viewport)
    const visible = options.headed

    if (this.kind === 'web') {
      return this.openWeb(target, size, touch, visible, call, options)
    }
    return this.openCdp(target, size, touch, call, options)
  }

  private async openWeb(
    target: OpenTarget,
    size: { width: number; height: number },
    touch: boolean,
    visible: boolean,
    call: DriverCallContext,
    options: OpenOptions,
  ): Promise<TargetDescriptor> {
    void call
    // A flow whose first step is `goto` starts on about:blank, so the replay routes exist before
    // the first navigation; anything else must name the page it wants.
    const blank = options.allowBlankUrl === true && (target.url === undefined || target.url === '')
    if (!blank && (target.url === undefined || target.url === '')) {
      throw new Error('ux_audit: targetType "web" requires a url.')
    }
    try {
      // One driver instance serves one run. A reopen must release the previous context — and the
      // named profile lock it holds — before another browser starts on the same directory.
      if (this.page !== undefined || this.context !== undefined) await this.close('switch')

      const networkMode: NetworkMode = options.networkMode ?? 'live'
      let harPath: string | undefined
      if (networkMode === 'record') {
        harPath = validateHarPath(options.harPath ?? '')
        this.tempHarDir = await createEphemeralDir('ux-audit-har-')
        this.rawHarPath = join(this.tempHarDir, 'raw.har')
        this.finalHarPath = harPath
      } else if (networkMode === 'replay') {
        harPath = validateHarPath(options.harPath ?? '')
        const info = await stat(harPath).catch(() => undefined)
        if (info === undefined || !info.isFile()) {
          throw new Error(
            `ux_audit: replay HAR not found: ${harPath}. Record it first with networkMode: "record".`,
          )
        }
      }

      const profileDir = await this.prepareProfileDir(options.profileName)
      const config = this.options.config()
      const resolution = resolveBrowser(
        { browserChannel: config.browserChannel, browserPath: config.browserPath },
        defaultResolveEnv(),
      )
      const { chromium } = await loadPlaywright()
      const context = await launchContext(chromium, profileDir, resolution, {
        headless: !visible,
        viewport: size,
        hasTouch: touch,
        ...(options.colorScheme === undefined ? {} : { colorScheme: options.colorScheme }),
        ...(this.rawHarPath === undefined
          ? {}
          : { recordHar: { path: this.rawHarPath, content: 'embed' as const, mode: 'minimal' as const } }),
      }, config.browserPath)
      // Assigned the moment each exists: anything that throws below (newPage, setViewportSize,
      // attachConsoleListeners, route mounting, goto) must still be able to close the browser.
      this.context = context
      const page = context.pages()[0] ?? (await context.newPage())
      this.page = page
      await page.setViewportSize(size)
      const consoleEvents: ConsoleEvent[] = []
      const detachConsole = attachConsoleListeners(page, consoleEvents)
      this.consoleEvents = consoleEvents
      this.detachConsole = detachConsole
      this.viewport = size
      this.touch = touch
      this.colorScheme = options.colorScheme
      this.networkMode = networkMode
      this.label = target.url === undefined || target.url === '' ? 'about:blank' : target.url
      if (networkMode === 'replay' && harPath !== undefined) {
        await this.mountReplayRoutes(context, page, harPath)
      }
      if (!blank) await this.gotoOrExplain(target.url ?? '', networkMode, harPath)
      return await this.refreshDescriptor()
    } catch (error) {
      // A failed launch must not leave a browser, a named profile lock, a temp profile or a raw
      // HAR behind; `close('dispose')` releases all of them and never writes the capture.
      await this.close('dispose').catch((closeError: unknown) => {
        this.options.logger.warn(`ux-audit: cleaning up a failed open failed: ${String(closeError)}`)
      })
      throw error
    }
  }

  /**
   * Resolve the profile directory one web run uses, holding its lock.
   *
   * @param profileName - the named profile to reuse, or undefined for an isolated temporary one.
   * @returns the absolute directory.
   * @throws when the named profile is already held by another live run.
   */
  private async prepareProfileDir(profileName: string | undefined): Promise<string> {
    if (profileName !== undefined && profileName !== '') {
      const dir = resolveNamedProfileDir(resolveAuditHome(this.options.config()).root, profileName)
      const key = profileKey(dir)
      if (activeNamedProfiles.has(key)) throw new Error(profileLockMessage(dir, profileName))
      activeNamedProfiles.add(key)
      this.namedProfileKey = key
      return dir
    }
    const dir = await createEphemeralDir('ux-audit-profile-')
    this.ephemeralProfileDir = dir
    return dir
  }

  /**
   * Serve every request from the HAR, with a credential normaliser in front of it.
   *
   * Playwright runs the newest route first, so the HAR router is mounted first and this
   * normaliser second. The normaliser never continues a request itself: it rewrites the
   * credential-bearing parts back into the exact form the HAR stored, then falls back — which
   * leaves `notFound: 'abort'` as the only outcome for a request the HAR does not hold.
   *
   * @param context - the live context.
   * @param page - the page whose failures are recorded.
   * @param harPath - the sanitised HAR.
   */
  private async mountReplayRoutes(context: PwBrowserContext, page: PwPage, harPath: string): Promise<void> {
    await context.routeFromHAR(harPath, { notFound: 'abort', update: false })
    await context.route('**/*', async (route) => {
      try {
        const request = route.request()
        const overrides: { url?: string; postData?: string } = {}
        const redactedUrl = redactSensitiveUrl(request.url())
        if (redactedUrl !== request.url()) overrides.url = redactedUrl
        const postData = await this.normalisedReplayBody(request)
        if (postData !== undefined) overrides.postData = postData
        await route.fallback(overrides)
      } catch {
        // A route handler that throws becomes an unhandled rejection and takes the whole
        // trusted-worker process down — every parallel run and the MCP endpoint with it. Hand the
        // request on untouched instead: the HAR router is still ahead of this handler and aborts
        // anything the capture does not hold, so nothing can reach the network by this path.
        await route.fallback().catch(async () => {
          await route.abort().catch(() => undefined)
        })
      }
    })
    page.on('requestfailed', (raw: unknown) => {
      const request = raw as PwRequest
      const failure = request.failure()
      // `routeFromHAR` with `notFound: 'abort'` surfaces as exactly this failure; a DNS or
      // connection error is a different problem and is left to the console probe.
      if (failure === null || failure.errorText !== 'net::ERR_FAILED') return
      const url = request.url()
      if (!/^https?:\/\//u.test(url)) return
      this.recordReplayMiss({
        method: request.method(),
        url,
        resourceType: request.resourceType(),
        errorText: failure.errorText,
      })
    })
  }

  /**
   * Canonicalise one live request body into the form the HAR stored it in.
   *
   * @param request - the intercepted request.
   * @returns the rewritten body, or undefined when it needs no rewrite (or must not be decoded).
   */
  private async normalisedReplayBody(request: PwRequest): Promise<string | undefined> {
    const body = request.postDataBuffer()
    if (body === null || body.length === 0 || body.length > MAX_REPLAY_BODY_BYTES) return undefined
    const headers = await request.headersArray().catch(() => [])
    const contentType = headers.find((header) => header.name.toLowerCase() === 'content-type')?.value ?? ''
    // Only text is decoded: a binary upload is not a credential carrier, and `toString('utf8')`
    // on a large one is exactly the allocation this guard exists to avoid.
    if (!isTextualMime(contentType)) return undefined
    const text = body.toString('utf8')
    const redacted = redactRequestBody(text, contentType)
    return redacted === text ? undefined : redacted
  }

  /** Remember one replay miss, de-duplicated and capped. */
  private recordReplayMiss(miss: ReplayMiss): void {
    if (this.replayMisses.length >= MAX_REPLAY_MISSES) return
    if (this.replayMisses.some((item) => item.method === miss.method && item.url === miss.url)) return
    this.replayMisses.push(miss)
  }

  /**
   * Navigate, turning a replay miss into the error that names the HAR and the fix.
   *
   * @param url - the page to load.
   * @param networkMode - the run's network mode.
   * @param harPath - the HAR the run replays, when it replays one.
   */
  private async gotoOrExplain(url: string, networkMode: NetworkMode, harPath: string | undefined): Promise<void> {
    try {
      await this.requirePage().goto(url, { waitUntil: 'domcontentloaded' })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (networkMode !== 'replay' || !/ERR_FAILED/u.test(message)) throw error
      const misses = this.replayMisses.map((miss) => `${miss.method} ${miss.url}`).join(', ')
      throw new Error(
        `ux_audit: replay could not serve ${url} from ${harPath ?? 'the HAR'} `
        + `(${misses === '' ? 'no matching entry' : `missing: ${misses}`}). `
        + 'Re-record the HAR with networkMode: "record".',
      )
    }
  }

  private async openCdp(
    target: OpenTarget,
    size: { width: number; height: number },
    touch: boolean,
    call: DriverCallContext,
    options: OpenOptions,
  ): Promise<TargetDescriptor> {
    // A CDP session drives a context this plugin does not own: recording a HAR into it, or
    // re-routing its traffic, would silently change the host app the person is using.
    const networkMode = options.networkMode ?? 'live'
    if (networkMode !== 'live') {
      throw new Error(
        `ux_audit: networkMode "${networkMode}" is only supported for targetType "web"; `
        + 'a cdp session belongs to a running app this plugin does not control.',
      )
    }
    // A same-kind reopen reuses this instance: the previous CDP session, its listeners and the
    // forwarded host port have to be released before a second set replaces (and leaks) them.
    await this.close('switch')
    let cdpUrl = target.cdpUrl
    if (target.androidWebView !== undefined && target.androidWebView !== '') {
      this.adbDeviceId = deviceOf(target.deviceId)
      const socket = await this.resolveWebViewSocket(target.androidWebView, this.adbDeviceId)
      const port = await this.forwardWebView(socket, this.adbDeviceId)
      this.adbForwardPort = port
      this.webviewMode = true
      cdpUrl = `http://127.0.0.1:${port}`
    }
    if (cdpUrl === undefined || cdpUrl === '') {
      throw new Error('ux_audit: targetType "cdp" requires cdpUrl or androidWebView.')
    }
    assertLoopbackCdpUrl(cdpUrl)
    void call

    const { chromium } = await loadPlaywright()
    this.browser = await chromium.connectOverCDP(cdpUrl, { timeout: 10_000 })
    const page = await selectPage(this.browser, target.pageMatch)
    this.page = page
    this.viewport = size
    this.touch = touch

    const consoleEvents: ConsoleEvent[] = []
    this.consoleEvents = consoleEvents
    this.detachConsole = attachConsoleListeners(page, consoleEvents)

    // A persistent CDP session carries the viewport/touch overrides for the whole run:
    // `detach()` on a transient session would revert touch to `false`.
    this.emulation = await page.context().newCDPSession(page)
    await this.applyViewport(size, touch)
    if (options.colorScheme !== undefined) {
      await page.emulateMedia({ colorScheme: options.colorScheme })
      this.colorScheme = options.colorScheme
    }

    if (target.url !== undefined && target.url !== '') {
      await page.goto(target.url, { waitUntil: 'domcontentloaded' })
    }
    this.label = target.pageMatch ?? cdpUrl
    return await this.refreshDescriptor()
  }

  async screenshot(options: DriverShotOptions, _call: DriverCallContext): Promise<CaptureResult> {
    const page = this.requirePage()
    // Only a plain viewport capture aligns screenshot pixels with CSS pixels; a clip or full-page
    // capture is a different geometry and must not move the coordinate frame (see `syncShotFrame`).
    this.lastCaptureViewportOnly = isViewportCapture(options)
    return capture(page, {
      fullPage: options.fullPage,
      ...(options.clip === undefined ? {} : { clip: options.clip }),
      ...(options.scale === undefined ? {} : { scale: options.scale }),
      ...(options.format === undefined ? {} : { format: options.format }),
      targetLongEdge: options.targetLongEdge,
    })
  }

  syncShotFrame(width: number, height: number): void {
    // `ux_open`/`ux_act` capture a viewport shot and each `ux_screenshot` follows whatever it asked
    // for; a clip or full-page shot would otherwise leave pointToViewport dividing by that image's
    // size, so only a viewport capture is allowed to move the frame.
    const frame = nextShotFrame(
      { width: this.shotWidth, height: this.shotHeight },
      { viewportOnly: this.lastCaptureViewportOnly, shot: { width, height } },
    )
    this.shotWidth = frame.width
    this.shotHeight = frame.height
  }

  /**
   * Map a screenshot-pixel point to viewport (CSS) pixels.
   *
   * Captures are scaled toward `targetLongEdge` (desktop 1440 is captured at 1280), so a point
   * read off the returned image must be divided by that factor before it addresses the live page.
   * With no frame synced yet the point is passed through unchanged.
   *
   * @param x - x in the most recent screenshot's pixels.
   * @param y - y in the most recent screenshot's pixels.
   * @returns the point in viewport pixels.
   */
  private pointToViewport(x: number, y: number): { x: number; y: number } {
    return mapShotPoint(
      x,
      y,
      { width: this.shotWidth, height: this.shotHeight },
      this.viewport,
    )
  }

  async readElements(_call: DriverCallContext): Promise<ElementSnapshot> {
    const page = this.requirePage()
    const elements = await readElementTable(page)
    return { elements, truncated: elements.length >= MAX_ELEMENTS_PER_TABLE }
  }

  async probe(checks: readonly ProbeName[], _call: DriverCallContext, options?: ProbeOptions): Promise<ProbeReport> {
    const page = this.requirePage()
    const findings = []
    const inconclusive = []
    let sequence: readonly string[] | undefined

    const domChecks = checks.filter(
      (check) => check !== 'focus' && check !== 'console' && check !== 'touch-target' && check !== 'safe-area',
    )
    if (domChecks.length > 0) {
      const report = await runDomProbes(page, domChecks)
      findings.push(...report.findings)
      inconclusive.push(...report.inconclusive)
    }
    if (checks.includes('touch-target')) {
      if (this.touch) {
        const report = await runTouchTargetProbe(page, options)
        findings.push(...report.findings)
        inconclusive.push(...report.inconclusive)
      } else {
        inconclusive.push({
          probe: 'touch-target',
          reason: 'touch-target 探针仅在触屏视口（mobile/tablet）可用；desktop 视口不测量触控热区',
          count: 1,
        })
      }
    }
    if (checks.includes('safe-area')) {
      if (this.kind === 'cdp' && this.webviewMode) {
        const report = await runSafeAreaProbe(page)
        findings.push(...report.findings)
        inconclusive.push(...report.inconclusive)
      } else {
        inconclusive.push({ probe: 'safe-area', reason: 'safe-area 探针仅在 Android WebView (cdp) 模式下可用', count: 1 })
      }
    }
    if (checks.includes('focus')) {
      const report = await runFocusProbe(page)
      findings.push(...report.findings)
      inconclusive.push(...report.inconclusive)
      sequence = report.sequence
    }
    if (checks.includes('console')) {
      findings.push(...consoleFindings(this.consoleEvents))
    }

    return {
      findings,
      inconclusive: sequence === undefined
        ? inconclusive
        : [...inconclusive, { probe: 'focus', reason: `Tab 序列：${sequence.join(' → ')}`, count: 1 }],
      truncated: 0,
    }
  }

  async act(request: ActionRequest, elements: readonly ElementRef[], _call: DriverCallContext): Promise<ActionResult> {
    const page = this.requirePage()
    if (request.action === 'read') return await this.readAction(page, request, elements)
    if (request.action === 'hotkey') {
      if (request.keys === undefined || request.keys.length === 0) {
        throw new Error('ux_audit: hotkey needs a keys array, e.g. ["Control","a"].')
      }
      const keys = normalizeHotkeyKeys(request.keys)
      await page.keyboard.press(keys.join('+'))
      await this.waitStableFrame(page)
      await this.refreshDescriptor()
      return { target: `hotkey:${keys.join('+')}`, changed: true }
    }
    if (request.action === 'swipe') {
      const size = page.viewportSize() ?? { width: this.viewport.width, height: this.viewport.height }
      const from = request.x !== undefined && request.y !== undefined
        ? { x: request.x, y: request.y }
        : { x: Math.round(size.width / 2), y: Math.round(size.height / 2) }
      const to = swipeEnd(from, request.direction ?? 'up', request.amount ?? 300)
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 10 })
      await page.mouse.up()
      await this.waitStableFrame(page)
      await this.refreshDescriptor()
      return { target: `swipe:${request.direction ?? 'up'}`, changed: true }
    }
    const action = request.action
    if (action === 'select') {
      const selected = await performAction(page, 'select', targetOf(request.target), request.value, elements, request.optionIndex)
      await this.waitStableFrame(page)
      await this.refreshDescriptor()
      return { target: selected.target, changed: selected.changed }
    }
    if (action === 'scroll') {
      return await this.scrollAction(page, request, elements)
    }
    if (action !== 'click' && action !== 'fill' && action !== 'press' && action !== 'hover') {
      throw new Error(`ux_audit: action "${action}" is not supported by the web driver.`)
    }
    // Coordinate fallback: a control drawn on a canvas or a same-text menu item has no stable
    // text/selector to resolve, so click/hover accept x/y straight from the screenshot the model
    // just looked at.
    if (
      request.target === undefined && request.x !== undefined && request.y !== undefined
      && (action === 'click' || action === 'hover')
    ) {
      const before = await page.content()
      const point = this.pointToViewport(request.x, request.y)
      if (action === 'click') await page.mouse.click(point.x, point.y)
      else await page.mouse.move(point.x, point.y)
      await this.waitStableFrame(page)
      await this.refreshDescriptor()
      const changed = action === 'click' ? (await page.content()) !== before : false
      return { target: `${action}:(${request.x},${request.y})`, changed }
    }
    // `press` accepts `key` (the documented field) and still reads `value`, so a flow written
    // against 0.1.0 keeps working.
    const actionValue = action === 'press' ? (request.key ?? request.value) : request.value
    const result = await performAction(page, action, targetOf(request.target), actionValue, elements)
    await this.waitStableFrame(page)
    await this.refreshDescriptor()
    return { target: result.target, changed: result.changed }
  }

  /**
   * Wait one bounded double-rAF frame after a web/CDP interaction.
   *
   * The element table is read right after `act`; for a sync or single-frame DOM update the paint
   * has not happened yet without this, so the table showed the previous tick. The timeout keeps a
   * throttled/background tab from stalling the call.
   *
   * @param page - the live page.
   */
  private async waitStableFrame(page: PwPage): Promise<void> {
    // The page-side wait is a hint; the real bound is the Node timer below. A destroyed or closed
    // page (navigation during the action) must not fail the action itself: the table read after it
    // is best-effort too, and `act` already did its work.
    const inPage = page.evaluate(settleFrameScript, STABLE_FRAME_TIMEOUT_MS).then(
      () => undefined,
      () => undefined,
    )
    let timer: ReturnType<typeof setTimeout> | undefined
    const nodeBound = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STABLE_FRAME_NODE_TIMEOUT_MS)
    })
    try {
      await Promise.race([inPage, nodeBound])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /**
   * Structured read-only state for one element, or the document scroll root when target is omitted.
   *
   * Uses the same target resolution as every other action and a fixed page-side script: no
   * caller-supplied code is ever evaluated, so the action stays deterministic and read-only.
   *
   * @param page - the live page.
   * @param request - the read request (optional target).
   * @param elements - the run's last element table.
   * @returns the read state with `changed: false`.
   */
  private async readAction(
    page: PwPage,
    request: ActionRequest,
    elements: readonly ElementRef[],
  ): Promise<ActionResult> {
    const options = { textLimit: MAX_READ_TEXT_CHARS, documentRoot: request.target === undefined }
    let target: string
    let snapshot: ReadSnapshot
    if (request.target === undefined) {
      target = 'document'
      snapshot = await page.locator(':root').first().evaluate(readStateScript, options)
    } else {
      const rawTarget = targetOf(request.target)
      if (rawTarget === undefined) throw new Error('ux_audit: read target could not be read.')
      const resolved = await resolveTarget(page, rawTarget, elements)
      target = resolved.label
      snapshot = await resolved.locator.evaluate(readStateScript, options)
    }
    await this.refreshDescriptor()
    return { target, changed: false, read: { target, ...snapshot } }
  }

  /**
   * Scroll the page or a container through a real mouse wheel and report whether any scroll
   * offset moved.
   *
   * `x`/`y` (screenshot pixels, mapped to viewport CSS pixels) wheel at that point. A `target` is
   * first scrolled into view and then receives the wheel at its visible hit centre — which covers
   * both a scrollable container and a non-scrolling overlay/button whose `onWheel` handler
   * forwards the gesture. A target whose own `scrollTop` does not change is never an error, and a
   * `target` with no direction/amount keeps its 0.1.0 bring-into-view behaviour.
   *
   * @param page - the live page.
   * @param request - the scroll request.
   * @param elements - the run's last element table.
   * @returns what was addressed and whether any scroll offset changed.
   */
  private async scrollAction(
    page: PwPage,
    request: ActionRequest,
    elements: readonly ElementRef[],
  ): Promise<ActionResult> {
    const direction = request.direction ?? 'down'
    const delta = scrollDelta(direction, request.amount ?? 400)
    if (request.target === undefined) {
      if ((request.x === undefined) !== (request.y === undefined)) {
        throw new Error('ux_audit: scroll needs both "x" and "y" together, or neither.')
      }
      let point: { x: number; y: number }
      let label: string
      if (request.x !== undefined && request.y !== undefined) {
        point = this.pointToViewport(request.x, request.y)
        label = `wheel:(${request.x},${request.y})`
      } else {
        const size = page.viewportSize() ?? this.viewport
        point = { x: Math.round(size.width / 2), y: Math.round(size.height / 2) }
        label = `scroll:${direction}`
      }
      const changed = await this.wheelAt(page, point, delta)
      await this.waitStableFrame(page)
      await this.refreshDescriptor()
      return { target: label, changed }
    }
    const target = targetOf(request.target)
    if (target === undefined) throw new Error('ux_audit: scroll target could not be read.')
    const { locator, label } = await resolveTarget(page, target, elements)
    await locator.scrollIntoViewIfNeeded({ timeout: 10_000 })
    if (request.direction === undefined && request.amount === undefined) {
      await this.refreshDescriptor()
      return { target: label, changed: false }
    }
    const point = await locator.evaluate(elementWheelPointScript)
    if (point === null) {
      throw new Error(`ux_audit: "${label}" has no visible area in the viewport to dispatch a wheel at.`)
    }
    const changed = await this.wheelAt(page, point, delta)
    await this.waitStableFrame(page)
    await this.refreshDescriptor()
    return { target: label, changed }
  }

  /** Move the pointer to a viewport point, dispatch the wheel, and report whether anything scrolled. */
  private async wheelAt(
    page: PwPage,
    point: { x: number; y: number },
    delta: { x: number; y: number },
  ): Promise<boolean> {
    const before = await page.evaluate(scrollOffsetsAtPointScript, point)
    await this.dispatchWheel(page, point, delta)
    const after = await this.settleWheel(page, point, before)
    return offsetsChanged(before, after)
  }

  /**
   * Dispatch one real wheel event at a viewport point.
   *
   * CDP targets go through `Input.dispatchMouseEvent` (`mouseWheel`) on the persistent session;
   * a web run uses Playwright's `mouse.wheel`, which drives the same compositor input path.
   */
  private async dispatchWheel(
    page: PwPage,
    point: { x: number; y: number },
    delta: { x: number; y: number },
  ): Promise<void> {
    await page.mouse.move(point.x, point.y)
    if (this.kind === 'cdp' && this.emulation !== undefined) {
      await this.emulation.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: point.x,
        y: point.y,
        deltaX: delta.x,
        deltaY: delta.y,
      })
      return
    }
    await page.mouse.wheel(delta.x, delta.y)
  }

  /**
   * Wait, bounded, for the wheel to move any offset at the point.
   *
   * A non-scrolling overlay never moves an offset; the loop then returns the last snapshot after
   * the bound (so `changed` stays false) without turning that into an error.
   */
  private async settleWheel(
    page: PwPage,
    point: { x: number; y: number },
    before: readonly ScrollOffsetEntry[],
    timeoutMs = WHEEL_SETTLE_TIMEOUT_MS,
  ): Promise<ScrollOffsetEntry[]> {
    const deadline = Date.now() + timeoutMs
    let current: ScrollOffsetEntry[] = [...before]
    while (Date.now() < deadline) {
      current = await page.evaluate(scrollOffsetsAtPointScript, point)
      if (offsetsChanged(before, current)) {
        // One more tick, so the `scroll` handler has run before the next step asserts on it.
        await page.waitForTimeout(50)
        return await page.evaluate(scrollOffsetsAtPointScript, point)
      }
      await page.waitForTimeout(50)
    }
    return current
  }

  async stress(
    request: StressRequest,
    elements: readonly ElementRef[],
    _call: DriverCallContext,
  ): Promise<StressOutcome> {
    const page = this.requirePage()
    if (request.mode === 'rotate') {
      return {
        observation: { mode: 'rotate' },
        findings: [],
        inconclusive: [{ probe: 'rotate', reason: 'web/cdp 驱动不支持 rotate；请用视口切换替代', count: 1 }],
      }
    }
    const { observation, findings } = await runStress(
      page,
      request.mode,
      String(request.selector ?? ''),
      elements,
      request.times,
      request.length,
    )
    return { observation: observation as unknown as Record<string, never>, findings, inconclusive: [] }
  }

  async checkExpectation(expect: Expectation, _call: DriverCallContext): Promise<string | undefined> {
    return checkDomExpectation(this.requirePage(), expect, this.consoleEvents.length)
  }

  async goto(url: string, _call: DriverCallContext): Promise<void> {
    await this.gotoOrExplain(url, this.networkMode, this.finalHarPath)
    await this.refreshDescriptor()
  }

  async setViewport(size: ViewportRequest, _call: DriverCallContext): Promise<void> {
    const resolved = resolveViewport(size)
    const touch = isTouchViewport(size)
    this.viewport = resolved
    this.touch = touch
    if (this.emulation !== undefined) {
      await this.applyViewport(resolved, touch)
    } else {
      await this.requirePage().setViewportSize(resolved)
    }
  }

  async setColorScheme(scheme: ColorScheme, _call: DriverCallContext): Promise<void> {
    await this.requirePage().emulateMedia({ colorScheme: scheme })
    this.colorScheme = scheme
  }

  getReplayMisses(): readonly ReplayMiss[] {
    return this.replayMisses
  }

  getLastHarSave(): HarSaveResult | undefined {
    return this.lastHarSave
  }

  getLastHarSaveError(): string | undefined {
    return this.lastHarSaveError
  }

  describeTarget(): TargetDescriptor {
    return this.descriptor
  }

  /** Rebuild the descriptor from the live page and cache it. */
  private async refreshDescriptor(): Promise<TargetDescriptor> {
    const page = this.page
    const viewport = `${this.viewport.width}x${this.viewport.height}`
    if (page === undefined) {
      this.descriptor = {
        targetLabel: this.label,
        title: null,
        url: null,
        viewport,
        docWidth: this.viewport.width,
        docHeight: this.viewport.height,
        overflowX: null,
      }
      return this.descriptor
    }
    const metrics = await this.readMetrics()
    this.descriptor = {
      targetLabel: this.label,
      title: await page.title(),
      url: page.url(),
      viewport,
      docWidth: metrics.width,
      docHeight: metrics.height,
      overflowX: metrics.overflowX,
    }
    return this.descriptor
  }

  /** Read live document metrics; the sync `describeTarget` cannot await `evaluate`. */
  async readMetrics(): Promise<{ width: number; height: number; overflowX: number }> {
    const page = this.requirePage()
    return page.evaluate(() => ({
      width: Math.max(document.documentElement.scrollWidth, document.documentElement.clientWidth),
      height: Math.max(document.documentElement.scrollHeight, document.documentElement.clientHeight),
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }))
  }

  /** The live page title, for `ux_open`. */
  async readTitle(): Promise<string> {
    return this.requirePage().title()
  }

  async close(reason?: CloseReason): Promise<void> {
    const why: CloseReason = reason ?? 'user'
    const detach = this.detachConsole
    this.detachConsole = undefined
    detach?.()

    try {
      // A CDP run borrows the host page: restore its media emulation before detaching, so the app
      // the person is actually using is not left in the audit's colour scheme.
      const page = this.page
      if (this.kind === 'cdp' && page !== undefined && this.colorScheme !== undefined) {
        await page.emulateMedia({ colorScheme: null }).catch(() => undefined)
      }
      this.colorScheme = undefined

      const emulation = this.emulation
      this.emulation = undefined
      if (emulation !== undefined) {
        if (this.kind === 'cdp') {
          // Unwind in order: clear metrics, then touch (clear doesn't clear touch), then detach.
          await emulation.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined)
          await emulation.send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => undefined)
        }
        await emulation.detach().catch(() => undefined)
      }

      // Remove any adb forward the WebView bridge created.
      const port = this.adbForwardPort
      const device = this.adbDeviceId
      this.adbForwardPort = undefined
      this.adbDeviceId = undefined
      if (port !== undefined) {
        await this.removeForward(port, device).catch(() => undefined)
      }

      if (this.kind === 'web') {
        const context = this.context
        this.context = undefined
        if (context !== undefined) {
          // `context.close()` also flushes the HAR recorder, so the raw capture is complete here.
          await context.close().catch((error: unknown) => {
            this.options.logger.warn(`ux-audit: closing web context failed: ${String(error)}`)
          })
        }
        await this.saveHar(why)
      } else {
        const browser = this.browser
        this.browser = undefined
        if (browser !== undefined) {
          // For connectOverCDP, close() only detaches the WebSocket — it does not close the user's
          // contexts or pages.
          await browser.close().catch(() => undefined)
        }
      }
    } finally {
      // Whatever happened above — a failed context close, a failed HAR save, a thrown cleanup —
      // the lock and the temporary directories are released here, or this run's profile name stays
      // unusable for the rest of the plugin's life and the raw capture (with its credentials) stays
      // on disk.
      this.page = undefined
      this.consoleEvents = []
      this.webviewMode = false

      // Release the named profile so the next run on the same name can open it.
      const profileKey = this.namedProfileKey
      this.namedProfileKey = undefined
      if (profileKey !== undefined) activeNamedProfiles.delete(profileKey)

      // Remove the temporary directories this run created, whatever its reason for closing.
      const tempHarDir = this.tempHarDir
      const ephemeralProfileDir = this.ephemeralProfileDir
      this.tempHarDir = undefined
      this.ephemeralProfileDir = undefined
      this.rawHarPath = undefined
      this.finalHarPath = undefined
      if (tempHarDir !== undefined) {
        await removeEphemeralDir(tempHarDir).catch((error: unknown) => {
          this.options.logger.warn(`ux-audit: removing the temporary HAR directory failed: ${String(error)}`)
        })
      }
      if (ephemeralProfileDir !== undefined) {
        await removeEphemeralDir(ephemeralProfileDir).catch((error: unknown) => {
          this.options.logger.warn(`ux-audit: removing the temporary profile failed: ${String(error)}`)
        })
      }
    }
  }

  /**
   * Move the raw capture onto its final path, sanitised.
   *
   * A `dispose` never saves: the plugin is shutting down, and the raw capture holds the very
   * credentials the sanitised file exists to remove — it is deleted with its temp directory.
   *
   * @param reason - why the run is closing.
   */
  private async saveHar(reason: CloseReason): Promise<void> {
    const rawHarPath = this.rawHarPath
    const finalHarPath = this.finalHarPath
    if (rawHarPath === undefined || finalHarPath === undefined || reason === 'dispose') return
    try {
      this.lastHarSave = await writeSanitizedHarAtomic(rawHarPath, finalHarPath)
      this.lastHarSaveError = undefined
      this.options.logger.info(`ux-audit: sanitized HAR written to ${finalHarPath}`)
    } catch (error) {
      // Recorded, never swallowed: a run asked to record and then losing its capture must not be
      // reported as a clean close or a passed flow. The session surfaces this to the caller.
      this.lastHarSaveError = `ux_audit: the sanitized HAR could not be written to ${finalHarPath}: ${
        error instanceof Error ? error.message : String(error)
      }`
      this.options.logger.warn(this.lastHarSaveError)
    }
  }

  /** Apply a viewport + touch override on the persistent emulation session. */
  private async applyViewport(size: { width: number; height: number }, touch: boolean): Promise<void> {
    const session = this.emulation
    if (session === undefined) return
    // deviceScaleFactor: 0 keeps the host DPR; mobile: false avoids the 980px layout.
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: size.width,
      height: size.height,
      deviceScaleFactor: 0,
      mobile: false,
    })
    // A desktop viewport must not send `maxTouchPoints: 0`: the protocol rejects a touch point
    // count on a disabled override, which made every desktop CDP viewport change fail.
    await session.send('Emulation.setTouchEmulationEnabled', touch
      ? { enabled: true, maxTouchPoints: 5 }
      : { enabled: false })
  }

  private requirePage(): PwPage {
    if (this.page === undefined) throw new Error('ux_audit: no browser session is open. Call ux_open first.')
    return this.page
  }

  /** Resolve an Android WebView abstract socket name (`auto` probes `/proc/net/unix`). */
  private async resolveWebViewSocket(request: string, deviceId: string | undefined): Promise<string> {
    const device = deviceOf(deviceId)
    if (request !== 'auto') {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(request)) {
        throw new Error(`ux_audit: androidWebView socket "${request}" has an invalid shape.`)
      }
      return request
    }
    const adb = this.adbBin()
    const args = device === undefined
      ? ['shell', 'cat', '/proc/net/unix']
      : ['-s', device, 'shell', 'cat', '/proc/net/unix']
    const { stdout } = await processes.run(adb, args)
    const sockets = Array.from(new Set(
      stdout.toString('utf8').split('\n')
        .map((line) => line.trim().split(/\s+/u).pop() ?? '')
        .filter((name) => name.includes('webview_devtools_remote_'))
        // `/proc/net/unix` prints a leading `@`; the abstract socket name has none.
        .map((name) => name.replace(/^@/u, '')),
    ))
    if (sockets.length === 0) throw new Error('ux_audit: no webview_devtools_remote_* socket found on the device.')
    if (sockets.length > 1) {
      throw new Error(`ux_audit: multiple WebView sockets found (${sockets.join(', ')}); pass androidWebView explicitly.`)
    }
    const socket = sockets[0]
    if (socket === undefined) throw new Error('ux_audit: WebView socket resolution failed.')
    return socket
  }

  /** Atomically allocate a host port and forward it to the WebView abstract socket. */
  private async forwardWebView(socket: string, deviceId: string | undefined): Promise<number> {
    const adb = this.adbBin()
    const device = deviceOf(deviceId)
    const prefix = device === undefined ? [] : ['-s', device]
    const { stdout } = await processes.run(adb, [...prefix, 'forward', 'tcp:0', `localabstract:${socket}`])
    const text = stdout.toString('utf8').trim()
    const port = Number(text)
    if (!Number.isInteger(port) || port <= 0) {
      throw new Error(`ux_audit: adb forward did not return a port (got "${text}").`)
    }
    return port
  }

  private async removeForward(port: number, deviceId: string | undefined): Promise<void> {
    await processes.run(this.adbBin(), forwardRemoveArgs(port, deviceId))
  }

  private adbBin(): string {
    return resolveAdbBin(this.options.config().adbPath)
  }
}

/**
 * Validate the device a WebView bridge names, if it names one.
 *
 * @param deviceId - the `deviceId` from `ux_open`.
 * @returns the validated serial, or `undefined` when the caller left it out.
 * @throws when the serial has an unusable shape.
 */
function deviceOf(deviceId: string | undefined): string | undefined {
  if (deviceId === undefined || deviceId === '') return undefined
  return validateDeviceId(deviceId)
}

/**
 * The argv for removing one forwarded port, scoped to its device when the bridge knew one.
 *
 * Without `-s`, `adb forward --remove` is ambiguous on a host with several devices online: it
 * fails, and the host port stays forwarded after `ux_close`.
 *
 * @param port - the host port returned by `adb forward tcp:0`.
 * @param deviceId - the device the forward was made for.
 * @returns the adb argv after the executable.
 */
export function forwardRemoveArgs(port: number, deviceId: string | undefined): string[] {
  return [...(deviceId === undefined ? [] : ['-s', deviceId]), 'forward', '--remove', `tcp:${port}`]
}

/** The launch options this driver builds, kept out of `openWeb` for readability. */
type LaunchShape = {
  headless: boolean
  viewport: { width: number; height: number }
  hasTouch: boolean
  colorScheme?: 'light' | 'dark'
  recordHar?: { path: string; content?: 'embed' | 'attach' | 'omit'; mode?: 'full' | 'minimal' }
}

/**
 * The key one named profile directory is locked under.
 *
 * Windows paths are case-insensitive, so `Profiles/Work` and `profiles/work` name one directory
 * there and two elsewhere; the lock has to follow the filesystem, not the string.
 *
 * @param dir - the resolved profile directory.
 * @returns the lock key.
 */
function profileKey(dir: string): string {
  return process.platform === 'win32' ? dir.toLowerCase() : dir
}

/**
 * Launch the persistent audit context, turning the two known failure classes into actionable
 * errors: a profile directory another browser already holds, and a browser that is not installed
 * where it was expected.
 *
 * A `channel` resolution carries an ordered candidate list (`auto` on Windows is `chrome` then
 * `msedge`): the Playwright channel is the last resort, so every candidate is tried before the
 * launch is reported as failed.
 *
 * @param chromium - the vendored Playwright chromium entry point.
 * @param profileDir - the user data directory.
 * @param resolution - the resolved browser.
 * @param shape - headless/viewport/touch.
 * @param browserPath - the explicit `browserPath` setting, named in the failure guidance.
 * @returns the launched context.
 * @throws when no candidate could be launched.
 */
export async function launchContext(
  chromium: Awaited<ReturnType<typeof loadPlaywright>>['chromium'],
  profileDir: string,
  resolution: BrowserResolution,
  shape: LaunchShape,
  browserPath = '',
): Promise<PwBrowserContext> {
  const base = {
    headless: shape.headless,
    viewport: shape.viewport,
    hasTouch: shape.hasTouch,
    args: ['--no-first-run', '--no-default-browser-check'],
    ...(shape.colorScheme === undefined ? {} : { colorScheme: shape.colorScheme }),
    ...(shape.recordHar === undefined ? {} : { recordHar: shape.recordHar }),
  }
  const failure = (error: unknown): Error => {
    const message = error instanceof Error ? error.message : String(error)
    if (isProfileLockError(message)) return new Error(profileLockMessage(profileDir))
    // Only a browser that is not where it was expected gets the "install it or name it" guidance;
    // any other launch failure is passed through with its own message.
    if (/not found|doesn't exist|ENOENT|Failed to launch|Cannot find/iu.test(message)) {
      return new Error(`${browserGuidance(process.platform, resolution.probed, browserPath)}\n原始错误：${message}`)
    }
    return error instanceof Error ? error : new Error(message)
  }
  if (resolution.kind === 'executable') {
    try {
      return await chromium.launchPersistentContext(profileDir, {
        ...base,
        executablePath: resolution.executablePath,
      })
    } catch (error) {
      throw failure(error)
    }
  }
  let lastError: unknown
  for (const channel of resolution.channels) {
    try {
      return await chromium.launchPersistentContext(profileDir, { ...base, channel })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (isProfileLockError(message)) throw new Error(profileLockMessage(profileDir))
      // A channel that is not installed must not stop the next candidate; anything else is real.
      if (!/not found|doesn't exist|ENOENT|Failed to launch|Cannot find/iu.test(message)) throw error
      lastError = error
    }
  }
  throw failure(lastError)
}
