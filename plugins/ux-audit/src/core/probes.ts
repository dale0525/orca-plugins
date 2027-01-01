/**
 * Deterministic page probes.
 *
 * Three execution mechanisms, kept separate on purpose:
 *
 *  - **In-page evaluation** (`overflow`, `truncation`, `overlap`, `contrast`) runs as a
 *    self-contained function inside the page. It cannot reference module scope: `page.evaluate`
 *    serialises the function source, so a closure over an import would throw at run time.
 *  - **Keyboard-driven sampling** (`focus`) needs real key events, which only Playwright can
 *    dispatch, paired with read-only in-page reads of `document.activeElement`.
 *  - **Page event listening** (`console`) must be attached *before* navigation and accumulates
 *    across the run; it is read from the driver, never evaluated in the page.
 *
 * Every predicate here is decidable. Anything that is not — whether an error message reads as
 * friendly, whether a layout "looks" balanced — is left to the calling model, which sees the
 * screenshots.
 *
 * @module ux-audit/probes
 */
import type { PwPage } from './playwright-loader.ts'

import { DEFAULT_EVAL_TIMEOUT_MS, raceWithAbortAndTimeout, throwIfAborted } from './abort.ts'
import type { ConsoleEvent, Finding, ProbeName, ProbeOptions, ProbeReport } from './driver.ts'

/** DOM elements scanned per in-page pass; high enough that ordinary pages are fully covered. */
const MAX_SCAN_ELEMENTS = 5000

/** Sub-pixel tolerance: layout rounding alone must not report a defect. */
const PIXEL_TOLERANCE = 2

/** Fraction of the smaller element's area that counts as a real overlap. */
const OVERLAP_RATIO = 0.2

/** Tabs pressed during one focus sample. Upper bound only; the walk stops on a repeat. */
const FOCUS_STEPS = 60

/** Console events kept per run. */
const MAX_CONSOLE_EVENTS = 200

/** Longest finding message carried on the wire; longer messages get a visible suffix. */
export const MAX_FINDING_MESSAGE_CHARS = 500

/** Marker appended to a truncated finding message. */
export const FINDING_TRUNCATED_SUFFIX = '…[truncated]'

/**
 * Truncate a finding message to the wire budget without silently dropping the cut.
 *
 * @param text - the raw message.
 * @param max - maximum characters kept before the suffix.
 * @returns the original text, or the prefix plus a truncation marker.
 */
export function truncateFindingMessage(text: string, max = MAX_FINDING_MESSAGE_CHARS): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}${FINDING_TRUNCATED_SUFFIX}`
}

/** Facts needed to judge one screen-reader-only element, decoupled from a live DOM. */
export type ScreenReaderOnlyFact = {
  readonly clip: string
  readonly clipPath: string
  readonly position: string
  readonly width: number
  readonly height: number
  readonly left: number
  readonly top: number
}

/**
 * Whether an element is hidden from sight but kept for assistive tech (`sr-only`/`visually-hidden`).
 *
 * Such a node carries real text and a real `scrollWidth`, so a naive overflow/truncation read
 * reports it as broken. The patterns below are the conventional ways to hide it — a clipped
 * `rect(0,0,0,0)`, a `clip-path`, or a 1px absolutely-positioned box parked off-screen. The in-page
 * probe mirrors this predicate because `page.evaluate` cannot see module scope.
 *
 * @param fact - the element's computed clip/position and rect.
 * @returns whether the element is invisible to sighted users but exposed to assistive tech.
 */
export function isScreenReaderOnly(fact: ScreenReaderOnlyFact): boolean {
  const clip = fact.clip.trim()
  if (
    clip !== '' && clip !== 'auto'
    && /rect\(\s*0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?\s*\)/u.test(clip)
  ) {
    return true
  }
  const clipPath = fact.clipPath.trim()
  if (clipPath !== '' && clipPath !== 'none') return true
  if (fact.position === 'absolute' || fact.position === 'fixed') {
    if (fact.width <= 1 || fact.height <= 1) return true
    if (fact.left < -1000 || fact.top < -1000) return true
  }
  return fact.width <= 1 && fact.height <= 1
}

/** One geometric overlap between two interactive elements, with the facts needed to judge it. */
export type OverlapCandidate = {
  readonly a: string
  readonly b: string
  readonly ratio: number
  readonly aPointerEventsNone: boolean
  readonly bPointerEventsNone: boolean
  readonly aHidden: boolean
  readonly bHidden: boolean
  readonly aBackgroundLocked: boolean
  readonly bBackgroundLocked: boolean
  readonly aPosition: string
  readonly bPosition: string
  readonly aInScrollable: boolean
  readonly bInScrollable: boolean
  /** Which of the two has the smaller area — the one a click is most likely aimed at. */
  readonly smaller: 'a' | 'b'
  /** At the smaller element's centre, which element `elementFromPoint` returned. */
  readonly topAtSmallerCenter: 'a' | 'b' | 'other'
}

/** What an overlap candidate turns out to be: a real click-steal, or an excluded case. */
export type OverlapVerdict =
  | { readonly report: true; readonly occluded: string; readonly occludedBy: string; readonly ratio: number }
  | { readonly report: false; readonly reason: string }

/**
 * Decide whether a geometric overlap is a real click-steal worth a P0, or an excluded case.
 *
 * The noise sources a naive rectangle intersection flags, all excluded here:
 *  - an element that paints nothing to clicks (`pointer-events: none`) or is hidden from AT
 *    (`aria-hidden`/`inert`) cannot meaningfully "win" a click;
 *  - a background layer locked by a modal overlay — the overlay, not the sibling, owns the click;
 *  - a third element sitting on top of both (a backdrop or decoration), which is judged on its own
 *    pairs instead;
 *  - the smaller element winning the hit-test at its own centre — it is reachable, so no steal;
 *  - a `fixed`/`sticky` header occluding scrollable content, which is the normal intermediate
 *    state of a page scrolled partway, not a defect.
 *
 * What remains is a transparent or absolutely-positioned interactive hotspot covering a sibling
 * control so the click lands on the wrong element; the verdict names both, so the report can say
 * who occludes whom.
 *
 * @param candidate - the pair's geometry and hit-test facts.
 * @returns a report verdict with the occluder/occluded, or an exclusion reason.
 */
export function classifyOverlapPair(candidate: OverlapCandidate): OverlapVerdict {
  if (candidate.aPointerEventsNone || candidate.bPointerEventsNone) {
    return { report: false, reason: 'pointer-events:none 的元素不接收点击，无法抢占' }
  }
  if (candidate.aHidden || candidate.bHidden) {
    return { report: false, reason: 'aria-hidden/inert 元素不参与交互遮挡' }
  }
  if (candidate.aBackgroundLocked || candidate.bBackgroundLocked) {
    return { report: false, reason: '模态遮罩锁定的背景层' }
  }
  if (candidate.topAtSmallerCenter === 'other') {
    return { report: false, reason: '重叠区被第三个元素覆盖（遮罩或装饰层）' }
  }
  if (candidate.topAtSmallerCenter === candidate.smaller) {
    return { report: false, reason: '较小元素自身位于顶层，可正常点击' }
  }
  const occluded = candidate.smaller === 'a' ? candidate.a : candidate.b
  const occludedBy = candidate.smaller === 'a' ? candidate.b : candidate.a
  const occluderPosition = candidate.smaller === 'a' ? candidate.bPosition : candidate.aPosition
  const occludedInScroll = candidate.smaller === 'a' ? candidate.aInScrollable : candidate.bInScrollable
  if ((occluderPosition === 'fixed' || occluderPosition === 'sticky') && occludedInScroll) {
    return { report: false, reason: 'fixed/sticky 元素遮挡可滚动内容的正常中间态' }
  }
  return { report: true, occluded, occludedBy, ratio: candidate.ratio }
}

/**
 * Whether an element is part of a document-scrolled page (the viewport is the scroll container).
 *
 * `insideScrollable` only looked for an overflow auto/scroll ancestor; on an ordinary page the
 * scroll happens at the document level, so a fixed/sticky header covering normal-flow content must
 * still count as "over a scrolling page" and be exempted from the overlap P0. A `position: fixed`
 * subtree does not move with the document, so it is excluded.
 *
 * Mirrored inside `domProbeScript` (which cannot see module scope).
 *
 * @param docScrollable - whether the document itself can scroll.
 * @param insideFixedSubtree - whether the element or an ancestor is `position: fixed`.
 * @returns whether document scroll moves this element.
 */
export function elementInDocumentScroll(docScrollable: boolean, insideFixedSubtree: boolean): boolean {
  return docScrollable && !insideFixedSubtree
}

/** Raw shape one in-page pass returns; mirrored by the page-side literal. */
interface DomProbePayload {
  readonly overflow: {
    readonly docOverflow: boolean
    readonly scrollWidth: number
    readonly clientWidth: number
    readonly clipped: {
      readonly selector: string
      readonly scrollWidth: number
      readonly clientWidth: number
      readonly text: string
    }[]
  }
  readonly truncation: {
    readonly items: { readonly selector: string; readonly text: string; readonly accessibleLabel: boolean }[]
  }
  readonly overlap: {
    readonly candidates: OverlapCandidate[]
  }
  readonly contrast: {
    readonly low: {
      readonly selector: string
      readonly ratio: number
      readonly fontSize: number
      readonly text: string
    }[]
    /** Everything this probe could not decide, split by cause so the report can say which. */
    readonly skipped: number
    readonly skippedComplexPaint: number
    readonly skippedUnsupportedColor: number
    readonly complexPaintSamples: string[]
    readonly unsupportedColorSamples: string[]
  }
  readonly inspected: number
  readonly domTotal: number
}

/**
 * Run the in-page probes and translate them into findings.
 *
 * @param page - the live page.
 * @param checks - which probes to run; unknown names are filtered by the caller.
 * @param _options - probe-wide options; DOM probes take none yet, but the signature mirrors the driver contract.
 * @returns findings plus the counts of what was skipped.
 */
export async function runDomProbes(
  page: PwPage,
  checks: readonly ProbeName[],
  _options?: ProbeOptions,
  signal?: AbortSignal,
): Promise<ProbeReport> {
  // Layout shifts while a webfont is still loading; wait for it (bounded in-page, 2.5s) so a
  // truncation/overflow read does not measure a fallback-font intermediate layout.
  await waitForFonts(page, signal)
  throwIfAborted(signal, 'probe: dom')
  const payload = await raceWithAbortAndTimeout(
    page.evaluate(domProbeScript, {
      maxElements: MAX_SCAN_ELEMENTS,
      tolerance: PIXEL_TOLERANCE,
      overlapRatio: OVERLAP_RATIO,
    }),
    signal,
    DEFAULT_EVAL_TIMEOUT_MS,
    'probe: dom',
  )
  const findings: Finding[] = []
  const inconclusive: { probe: string; reason: string; count: number }[] = []

  if (checks.includes('overflow')) {
    if (payload.overflow.docOverflow) {
      findings.push({
        probe: 'overflow',
        severity: 'P1',
        title: '页面出现横向滚动条',
        selector: 'html',
        detail: {
          scrollWidth: payload.overflow.scrollWidth,
          clientWidth: payload.overflow.clientWidth,
          excess: payload.overflow.scrollWidth - payload.overflow.clientWidth,
        },
      })
    }
    for (const item of payload.overflow.clipped) {
      findings.push({
        probe: 'overflow',
        severity: 'P0',
        title: '内容被裁切且无法滚动查看',
        selector: item.selector,
        detail: {
          scrollWidth: item.scrollWidth,
          clientWidth: item.clientWidth,
          excess: item.scrollWidth - item.clientWidth,
          text: item.text,
        },
      })
    }
  }

  if (checks.includes('truncation')) {
    for (const item of payload.truncation.items) {
      // A value exposed in full through `title`/`aria-label` is not lost to assistive tech even
      // though CSS clips it with an ellipsis, so it is not reported as information loss.
      if (item.accessibleLabel) continue
      findings.push({
        probe: 'truncation',
        severity: 'P1',
        title: '文本被省略号截断',
        selector: item.selector,
        detail: { text: item.text },
      })
    }
  }

  if (checks.includes('overlap')) {
    for (const candidate of payload.overlap.candidates) {
      const verdict = classifyOverlapPair(candidate)
      if (verdict.report === false) continue
      findings.push({
        probe: 'overlap',
        severity: 'P0',
        title: '可交互热区被其它元素遮挡，点击可能被抢',
        selector: verdict.occluded,
        detail: { occludedBy: verdict.occludedBy, ratio: Number(verdict.ratio.toFixed(3)) },
      })
    }
  }

  if (checks.includes('contrast')) {
    for (const item of payload.contrast.low) {
      findings.push({
        probe: 'contrast',
        severity: 'P1',
        title: '文本与背景对比度不足',
        selector: item.selector,
        detail: {
          ratio: Number(item.ratio.toFixed(2)),
          fontSize: Math.round(item.fontSize),
          threshold: item.fontSize >= 24 ? 3 : 4.5,
          text: item.text,
        },
      })
    }
    if (payload.contrast.skippedComplexPaint > 0) {
      inconclusive.push({
        probe: 'contrast',
        reason: `文本直接绘制在渐变/图片/滤镜之上，无法静态计算对比度；样本：${
          payload.contrast.complexPaintSamples.join(' ; ') || '（未采样）'
        }`,
        count: payload.contrast.skippedComplexPaint,
      })
    }
    if (payload.contrast.skippedUnsupportedColor > 0) {
      // A colour space this probe cannot read is stated with a sample, never treated as white:
      // `color-mix()` / `oklch()` text on white would otherwise "pass" without being measured.
      inconclusive.push({
        probe: 'contrast',
        reason: `颜色使用了无法解析到 sRGB 的色空间（如 color-mix()/oklch()），未计算对比度；样本：${
          payload.contrast.unsupportedColorSamples.join(' ; ') || '（未采样）'
        }`,
        count: payload.contrast.skippedUnsupportedColor,
      })
    }
  }

  if (payload.domTotal > payload.inspected) {
    inconclusive.push({
      probe: 'dom',
      reason: `页面共有 ${payload.domTotal} 个 DOM 元素，仅检查了前 ${payload.inspected} 个，其余部分未覆盖`,
      count: 1,
    })
  }

  return { findings, inconclusive, truncated: 0 }
}

/**
 * Wait for webfonts to settle before measuring, bounded so a stalled font never hangs the probe.
 *
 * Runs the `document.fonts.ready` wait inside the page, raced against a 2.5s timer. A page with no
 * Font Loading API resolves immediately.
 *
 * @param page - the live page.
 */
async function waitForFonts(page: PwPage, signal?: AbortSignal): Promise<void> {
  try {
    await raceWithAbortAndTimeout(page.evaluate(fontsReadyScript, {}), signal, DEFAULT_EVAL_TIMEOUT_MS, 'probe: fonts')
  } catch {
    // Font readiness is best-effort; measuring a fallback layout beats failing the whole probe.
    // A cancelled/timed-out call still propagates: that is not a font failure.
    throwIfAborted(signal, 'probe: fonts')
  }
}

/**
 * In-page body for {@link waitForFonts}. Self-contained by contract.
 *
 * @param _options - unused; present so the signature matches other probe scripts.
 * @returns a promise that settles when fonts are ready or 2.5s have passed.
 */
function fontsReadyScript(_options: Record<string, never>): Promise<void> {
  const fonts = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts
  if (fonts === undefined || fonts.ready === undefined) return Promise.resolve()
  const timeout = new Promise<void>((resolve) => {
    setTimeout(resolve, 2500)
  })
  return Promise.race([fonts.ready.then(() => undefined), timeout])
}

/**
 * Sample the keyboard focus order and the modal focus contract.
 *
 * The two rules that look like defects and are not:
 *  - a normal page whose Tab sequence wraps back to `BODY` — measured on a plain three-control
 *    page as `['a','b','c','BODY','a']`;
 *  - a native Tab skipping `tabindex="-1"` — measured as `['x','z','x']`.
 *
 * What is reported: a modal that never takes focus, focus escaping an open modal into the
 * background, a keyboard trap, and a control that receives focus with no visible indication.
 *
 * The walk stops as soon as a Tab lands on an element it has already visited (the sequence has
 * cycled), instead of pressing a fixed count; a legitimate focus cycle inside an open modal is a
 * designed trap and is not reported as a keyboard trap. The page's original focus is restored
 * afterwards on a best-effort basis.
 *
 * @param page - the live page.
 * @returns findings plus the observed sequence for the report.
 */
export async function runFocusProbe(
  page: PwPage,
  signal?: AbortSignal,
  evalTimeoutMs = DEFAULT_EVAL_TIMEOUT_MS,
): Promise<ProbeReport & { readonly sequence: string[] }> {
  const findings: Finding[] = []
  const sequence: string[] = []

  throwIfAborted(signal, 'probe: focus')
  await raceWithAbortAndTimeout(page.evaluate(markInitialFocusScript), signal, evalTimeoutMs, 'probe: focus')
  const modal = await raceWithAbortAndTimeout(page.evaluate(modalProbeScript), signal, evalTimeoutMs, 'probe: focus')
  if (modal.present && !modal.focusInside) {
    findings.push({
      probe: 'focus',
      severity: 'P0',
      title: '模态打开后焦点没有进入模态内部',
      selector: modal.selector,
      detail: { activeElement: modal.activeElement },
    })
  }

  // Walk Tab until a previously visited identity recurs (the ring has cycled). Visiting an element
  // again is the *normal* outcome of a wrap, not a trap; the trap test below is narrower.
  const focusedStyles = new Map<string, string>()
  const insideModalByIdentity = new Map<string, boolean>()
  const selectorByIdentity = new Map<string, string>()
  let escaped = false
  for (let step = 0; step < FOCUS_STEPS; step += 1) {
    throwIfAborted(signal, 'probe: focus')
    await raceWithAbortAndTimeout(page.keyboard.press('Tab'), signal, evalTimeoutMs, 'probe: focus')
    const state = await raceWithAbortAndTimeout(page.evaluate(focusStateScript), signal, evalTimeoutMs, 'probe: focus')
    const stop = shouldStopFocusWalk(sequence, state.identity)
    sequence.push(state.identity)
    if (state.identity !== '' && !insideModalByIdentity.has(state.identity)) {
      insideModalByIdentity.set(state.identity, state.insideModal)
    }
    if (state.identity !== '' && state.identity !== 'BODY' && state.selector !== '') {
      selectorByIdentity.set(state.identity, state.selector)
    }
    if (state.identity === '' || state.identity === 'BODY') {
      if (stop) break
      continue
    }
    if (!focusedStyles.has(state.selector)) focusedStyles.set(state.selector, state.style)
    if (modal.present && !state.insideModal) {
      findings.push({
        probe: 'focus',
        severity: 'P0',
        title: '模态打开期间焦点逃逸到背景内容',
        selector: state.selector,
        detail: { identity: state.identity, modal: modal.selector },
      })
      escaped = true
      break
    }
    if (stop) break
  }

  if (!escaped) {
    const focusableMatches = await raceWithAbortAndTimeout(page.evaluate(focusableCountScript), signal, evalTimeoutMs, 'probe: focus')
    const trapped = detectTrap(sequence, focusableMatches)
    if (trapped !== undefined) {
      const insideModal = insideModalByIdentity.get(trapped.selector) === true
      if (!isLegalModalFocusCycle(modal.present, insideModal)) {
        findings.push({
          probe: 'focus',
          severity: 'P0',
          title: '键盘焦点陷入循环，无法离开该区域',
          selector: selectorByIdentity.get(trapped.selector) ?? trapped.selector,
          detail: { cycleLength: trapped.cycle, focusableOnPage: trapped.focusable },
        })
      }
    }
  }

  // Baseline first: blur whatever the walk left focused and read each control's blurred style.
  // Then restore the original focus, so the baseline blur cannot immediately undo the restore.
  const blurred = await raceWithAbortAndTimeout(page.evaluate(blurredStylesScript), signal, evalTimeoutMs, 'probe: focus')
  try {
    throwIfAborted(signal, 'probe: focus')
    await raceWithAbortAndTimeout(page.evaluate(restoreFocusScript), signal, evalTimeoutMs, 'probe: focus')
  } catch {
    // Restoring focus is cosmetic; never fail the probe over it. A cancelled/timed-out call is not
    // a cosmetic failure though, so it still propagates.
    throwIfAborted(signal, 'probe: focus')
  }
  const noIndicator = compareFocusStyles(focusedStyles, blurred)
  for (const item of noIndicator.items) {
    findings.push({
      probe: 'focus',
      severity: 'P1',
      title: '控件获得焦点后没有可见的焦点样式',
      selector: item.selector,
      detail: { text: item.text },
    })
  }

  const inconclusive: { probe: string; reason: string; count: number }[] = [{
    probe: 'focus',
    reason: 'focus 探针发送了真实 Tab 按键，可能触发表单 focusout/校验并改变页面状态',
    count: 1,
  }]
  if (noIndicator.skipped > 0) {
    inconclusive.push({
      probe: 'focus',
      reason: '部分控件在 Tab 序列中未出现（可能被遮挡或不在首屏），未做焦点样式比对',
      count: noIndicator.skipped,
    })
  }

  return { findings, inconclusive, truncated: 0, sequence }
}

/**
 * Whether the Tab walk has come back to an element it already visited and should stop.
 *
 * @param sequence - identities observed so far, in order (not including `nextIdentity`).
 * @param nextIdentity - the identity just read from the page.
 * @returns whether pressing Tab again would only repeat the ring.
 */
export function shouldStopFocusWalk(sequence: readonly string[], nextIdentity: string): boolean {
  if (nextIdentity === '') {
    return sequence.length > 0 && sequence[sequence.length - 1] === ''
  }
  return sequence.includes(nextIdentity)
}

/**
 * Whether a detected trap is a legitimate focus cycle inside an open modal.
 *
 * A modal that keeps Tab within itself is the intended behaviour of a focus trap, so it must not be
 * reported as a keyboard trap; a trap anywhere else, or when no modal is open, is a real defect.
 *
 * @param modalPresent - whether a modal is open.
 * @param trappedInsideModal - whether the trapped element lives inside that modal.
 * @returns whether the trap is the designed, legal case.
 */
export function isLegalModalFocusCycle(modalPresent: boolean, trappedInsideModal: boolean): boolean {
  return modalPresent && trappedInsideModal
}

/**
 * Mark the element that holds focus before the walk so it can be restored afterwards.
 *
 * A temporary `data-ux-focus-restore` attribute is used rather than an id/tag lookup: a DOM id may
 * be absent or duplicated, and an ancestor title cannot identify the exact node. Body/null focus
 * needs no marker. Self-contained by contract.
 */
export function markInitialFocusScript(): void {
  const active = document.activeElement
  if (active === null || active === document.body) return
  active.setAttribute('data-ux-focus-restore', '1')
}

/**
 * Put focus back on the marked element and strip every temporary probe attribute.
 *
 * The marker is removed whether or not focus succeeded, so the page carries no residue. When
 * nothing was marked (initial focus was body) the walk's focus is cleared instead.
 * Self-contained by contract.
 */
export function restoreFocusScript(): void {
  const marked = Array.from(document.querySelectorAll('[data-ux-focus-restore]'))
  for (const node of marked) {
    if (typeof (node as HTMLElement).focus === 'function') (node as HTMLElement).focus()
    node.removeAttribute('data-ux-focus-restore')
  }
  if (marked.length === 0) {
    const active = document.activeElement
    if (active !== null && typeof (active as HTMLElement).blur === 'function') (active as HTMLElement).blur()
  }
  for (const node of Array.from(document.querySelectorAll('[data-ux-focus-id]'))) {
    node.removeAttribute('data-ux-focus-id')
  }
}

/**
 * Compare focused and blurred styles for the controls the Tab walk visited.
 *
 * Only visited controls are compared: a control the walk never reached was not observed under
 * focus, and inventing a verdict for it would be a guess.
 *
 * @param focused - selector → style signature observed while focused.
 * @param blurred - one entry per focusable control, with its blurred style.
 * @returns the controls whose focus state is indistinguishable from blur.
 */
export function compareFocusStyles(
  focused: ReadonlyMap<string, string>,
  blurred: readonly { readonly selector: string; readonly style: string; readonly text: string }[],
): { items: { selector: string; text: string }[]; skipped: number } {
  const items: { selector: string; text: string }[] = []
  const bySelector = new Map(blurred.map((entry) => [entry.selector, entry]))
  let skipped = 0
  for (const [selector, focusedStyle] of focused) {
    const entry = bySelector.get(selector)
    if (entry === undefined) {
      skipped += 1
      continue
    }
    if (entry.style === focusedStyle && items.length < 20) items.push({ selector, text: entry.text })
  }
  return { items, skipped }
}

/**
 * Attach the page event listeners a run needs before it navigates.
 *
 * @param page - a freshly created page, before the first `goto`.
 * @param sink - the run's accumulator.
 * @returns a detach function, which the driver calls when the run ends.
 */
export function attachConsoleListeners(page: PwPage, sink: ConsoleEvent[]): () => void {
  const onConsole = (message: { type(): string; text(): string; location(): { url: string } }): void => {
    if (message.type() !== 'error') return
    if (sink.length >= MAX_CONSOLE_EVENTS) return
    // A browser console error such as a failed 404 load carries the *resource* URL in
    // `location()`, which is what identifies the failing request; only fall back to the page URL
    // when the location is empty.
    const location = message.location()
    sink.push({ kind: 'error', text: message.text(), url: location.url !== '' ? location.url : page.url() })
  }
  const onPageError = (error: Error): void => {
    if (sink.length >= MAX_CONSOLE_EVENTS) return
    sink.push({ kind: 'pageerror', text: `${error.name}: ${error.message}`, url: page.url() })
  }
  const onRequestFailed = (request: { url(): string; failure(): { errorText: string } | null }): void => {
    if (sink.length >= MAX_CONSOLE_EVENTS) return
    const failure = request.failure()
    sink.push({
      kind: 'requestfailed',
      text: failure?.errorText ?? 'request failed',
      url: request.url(),
    })
  }
  page.on('console', onConsole)
  page.on('pageerror', onPageError)
  page.on('requestfailed', onRequestFailed)
  return () => {
    page.off('console', onConsole)
    page.off('pageerror', onPageError)
    page.off('requestfailed', onRequestFailed)
  }
}

/**
 * Whether a captured console/network event is navigation/unload noise rather than a real failure.
 *
 * When a page unloads or navigates, in-flight `blob:` and `data:` requests are cancelled and the
 * browser reports `net::ERR_ABORTED`; that is expected teardown, not a broken resource. Real load
 * failures (a missing script, a 404, `net::ERR_FAILED`) never match here and are kept.
 *
 * @param event - one captured event.
 * @returns whether it should be dropped as teardown noise.
 */
export function consoleEventIsNoise(event: ConsoleEvent): boolean {
  if (!/ERR_ABORTED/u.test(event.text)) return false
  return /(?:blob|data):/iu.test(event.url) || /(?:blob|data):/iu.test(event.text)
}

/**
 * Translate accumulated console events into findings.
 *
 * @param events - everything captured for the run so far.
 * @returns one finding per distinct message, with an occurrence count.
 */
export function consoleFindings(events: readonly ConsoleEvent[]): Finding[] {
  const grouped = new Map<string, { count: number; kind: string; text: string; url: string }>()
  for (const event of events) {
    if (consoleEventIsNoise(event)) continue
    const key = `${event.kind}: ${event.text} @ ${event.url}`
    const seen = grouped.get(key)
    if (seen !== undefined) seen.count += 1
    else grouped.set(key, { count: 1, kind: event.kind, text: event.text, url: event.url })
  }
  const findings: Finding[] = []
  for (const value of grouped.values()) {
    findings.push({
      probe: 'console',
      severity: 'P1',
      title: value.kind === 'pageerror' ? '页面抛出未捕获异常' : '控制台报错',
      detail: { message: truncateFindingMessage(value.text), url: value.url, occurrences: value.count },
    })
  }
  return findings
}

/**
 * In-page probe body. Serialised into the page, so it must stay self-contained.
 *
 * @param options - element budget, sub-pixel tolerance, and overlap threshold.
 * @returns every probe's raw result in one pass.
 */
function domProbeScript(options: { maxElements: number; tolerance: number; overlapRatio: number }): DomProbePayload {
  const INTERACTIVE = 'a[href],button,input,select,textarea,[role="button"],[role="link"],[role="tab"],[tabindex]:not([tabindex="-1"])'
  const tolerance = options.tolerance

  /** A stable-enough selector for a report: id, else tag plus a text prefix. */
  const selectorOf = (element: Element): string => {
    const id = element.getAttribute('id')
    if (id !== null && id !== '') return `#${id}`
    const cls = element.getAttribute('class')
    const first = cls === null ? '' : cls.trim().split(/\s+/u)[0] ?? ''
    const tag = element.tagName.toLowerCase()
    return first === '' ? tag : `${tag}.${first}`
  }

  /** Text shown to the model, trimmed so a report line stays readable. */
  const textOf = (element: Element): string => (element.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 80)

  /** Whether an element is rendered at all. */
  const visible = (element: Element): boolean => {
    const rect = element.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return false
    const style = getComputedStyle(element)
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0
  }

  /** Mirror of the exported `isScreenReaderOnly` (page.evaluate cannot see module scope). */
  const screenReaderOnly = (style: CSSStyleDeclaration, rect: DOMRect): boolean => {
    const clip = (style.clip ?? '').trim()
    if (
      clip !== '' && clip !== 'auto'
      && /rect\(\s*0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?\s*\)/u.test(clip)
    ) {
      return true
    }
    const clipPath = (style.clipPath ?? '').trim()
    if (clipPath !== '' && clipPath !== 'none') return true
    if (style.position === 'absolute' || style.position === 'fixed') {
      if (rect.width <= 1 || rect.height <= 1) return true
      if (rect.left < -1000 || rect.top < -1000) return true
    }
    return rect.width <= 1 && rect.height <= 1
  }

  /** Whether an element or any ancestor is hidden from assistive tech (`aria-hidden`/`inert`). */
  const hiddenFromAT = (element: Element): boolean => {
    let node: Element | null = element
    let guard = 0
    while (node !== null && guard < 64) {
      if (node.getAttribute('aria-hidden') === 'true') return true
      if (node.getAttribute('inert') !== null) return true
      node = node.parentElement
      guard += 1
    }
    return false
  }

  /** Whether an element sits inside a container that scrolls on either axis. */
  const insideScrollable = (element: Element): boolean => {
    let node: Element | null = element.parentElement
    let guard = 0
    while (node !== null && guard < 64) {
      const style = getComputedStyle(node)
      if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && node.scrollHeight > node.clientHeight + tolerance) {
        return true
      }
      if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && node.scrollWidth > node.clientWidth + tolerance) {
        return true
      }
      node = node.parentElement
      guard += 1
    }
    // Document-level scroll: the viewport is the scroll container, not an overflow ancestor.
    const doc = document.documentElement
    const docScrollable = doc.scrollHeight > doc.clientHeight + tolerance
      || (document.body !== null && document.body.scrollHeight > document.body.clientHeight + tolerance)
    if (!docScrollable) return false
    // A fixed subtree does not move with the document, so it is not scrolling content.
    let probe: Element | null = element
    let fixedGuard = 0
    while (probe !== null && fixedGuard < 64) {
      if (getComputedStyle(probe).position === 'fixed') return false
      probe = probe.parentElement
      fixedGuard += 1
    }
    return true
  }

  /**
   * Whether `title`/`aria-label` exposes the full value.
   *
   * The element's own attribute always exempts it. An ancestor's attribute only exempts when its
   * length is at least the element's visible text length (and non-empty): otherwise a short generic
   * tooltip on a container would silence every truncation inside it.
   */
  const hasAccessibleFullText = (element: Element): boolean => {
    const ownTitle = (element.getAttribute('title') ?? '').trim()
    const ownLabel = (element.getAttribute('aria-label') ?? '').trim()
    if (ownTitle !== '' || ownLabel !== '') return true
    const visibleLength = (element.textContent ?? '').replace(/\s+/gu, ' ').trim().length
    let node: Element | null = element.parentElement
    let guard = 0
    while (node !== null && guard < 64) {
      const title = (node.getAttribute('title') ?? '').trim()
      const label = (node.getAttribute('aria-label') ?? '').trim()
      if (title !== '' && title.length >= visibleLength) return true
      if (label !== '' && label.length >= visibleLength) return true
      node = node.parentElement
      guard += 1
    }
    return false
  }

  // An open modal whose overlay intercepts clicks makes every control outside it unreachable.
  const modal = Array.from(
    document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open]'),
  ).find((element) => {
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
  }) ?? null

  /** All elements in the document, capped so a pathological DOM cannot stall the page. */
  const nodes = document.querySelectorAll('*')
  const domTotal = nodes.length
  const all = Array.from(nodes).slice(0, options.maxElements)

  const docOverflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + tolerance
  const clipped: DomProbePayload['overflow']['clipped'] = []
  for (const element of all) {
    if (clipped.length >= 40) break
    if (!visible(element)) continue
    const style = getComputedStyle(element)
    const rect = element.getBoundingClientRect()
    // An `sr-only`/`visually-hidden` node (clipped rect, clip-path, or a 1px off-screen box) holds
    // real text but is invisible on purpose; reporting its scrollWidth as clipped is a false P0.
    if (screenReaderOnly(style, rect)) continue
    const overflowX = style.overflowX
    // An ellipsis is the author's stated intent to clip, and `truncation` reports it at P1;
    // treating it as clipping here would double-report the same element at P0 and P1. Measured on
    // a 120px cell holding 304px of text: scrollWidth 304 > clientWidth 120 with overflowX "hidden".
    if (style.textOverflow === 'ellipsis') continue
    if (overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'visible') continue
    if (element.scrollWidth > element.clientWidth + tolerance) {
      clipped.push({
        selector: selectorOf(element),
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        text: textOf(element),
      })
    }
  }

  const truncation: DomProbePayload['truncation']['items'] = []
  for (const element of all) {
    if (truncation.length >= 40) break
    if (!visible(element)) continue
    const style = getComputedStyle(element)
    if (style.textOverflow !== 'ellipsis') continue
    if (element.scrollWidth <= element.clientWidth + tolerance) continue
    const rect = element.getBoundingClientRect()
    if (screenReaderOnly(style, rect)) continue
    truncation.push({
      selector: selectorOf(element),
      text: textOf(element),
      accessibleLabel: hasAccessibleFullText(element),
    })
  }

  const interactive = Array.from(document.querySelectorAll(INTERACTIVE))
    .filter((element) => visible(element))
    .slice(0, 60)
  const candidates: OverlapCandidate[] = []
  for (let i = 0; i < interactive.length; i += 1) {
    for (let j = i + 1; j < interactive.length; j += 1) {
      if (candidates.length >= 60) break
      const a = interactive[i]
      const b = interactive[j]
      if (a === undefined || b === undefined) continue
      if (a.contains(b) || b.contains(a)) continue
      const ra = a.getBoundingClientRect()
      const rb = b.getBoundingClientRect()
      const width = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left)
      const height = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top)
      if (width <= 0 || height <= 0) continue
      const areaA = ra.width * ra.height
      const areaB = rb.width * rb.height
      const smallerArea = Math.min(areaA, areaB)
      if (smallerArea <= 0) continue
      const ratio = (width * height) / smallerArea
      if (ratio <= options.overlapRatio) continue
      // Which control the click is most likely aimed at: the smaller one, at its own centre.
      const smaller: 'a' | 'b' = areaA <= areaB ? 'a' : 'b'
      const smallerRect = smaller === 'a' ? ra : rb
      const cx = smallerRect.left + smallerRect.width / 2
      const cy = smallerRect.top + smallerRect.height / 2
      let topAtSmallerCenter: 'a' | 'b' | 'other' = 'other'
      if (cx >= 0 && cy >= 0 && cx <= window.innerWidth && cy <= window.innerHeight) {
        const top = document.elementFromPoint(cx, cy)
        if (top !== null) {
          if (top === a || a.contains(top)) topAtSmallerCenter = 'a'
          else if (top === b || b.contains(top)) topAtSmallerCenter = 'b'
        }
      }
      const styleA = getComputedStyle(a)
      const styleB = getComputedStyle(b)
      candidates.push({
        a: selectorOf(a),
        b: selectorOf(b),
        ratio,
        aPointerEventsNone: styleA.pointerEvents === 'none',
        bPointerEventsNone: styleB.pointerEvents === 'none',
        aHidden: hiddenFromAT(a),
        bHidden: hiddenFromAT(b),
        aBackgroundLocked: modal !== null && !modal.contains(a),
        bBackgroundLocked: modal !== null && !modal.contains(b),
        aPosition: styleA.position,
        bPosition: styleB.position,
        aInScrollable: insideScrollable(a),
        bInScrollable: insideScrollable(b),
        smaller,
        topAtSmallerCenter,
      })
    }
  }

  type Rgba = { r: number; g: number; b: number; a: number }

  /** What the page paints outside every element; a page with no background is white. */
  const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 }

  /** A fully transparent layer, which contributes nothing to a composite. */
  const CLEAR: Rgba = { r: 0, g: 0, b: 0, a: 0 }

  /**
   * Resolve one computed colour string to sRGB, parsed once per unique string.
   *
   * `oklch()`/`lab()`/`color()`/`hwb()`/`color-mix()` all compute to a string `rgb()` parsing
   * cannot read. A 1×1 Canvas 2D context resolves them to real device sRGB bytes; a sentinel value
   * written into `fillStyle` first tells an *illegal* colour apart (assigning it leaves `fillStyle`
   * unchanged) so garbage is reported unsupported rather than silently read as the sentinel.
   */
  const colorCache = new Map<string, Rgba | 'transparent' | 'unsupported'>()
  const SENTINEL = 'rgb(1, 2, 3)'
  let canvasContext: CanvasRenderingContext2D | null | undefined
  const resolveViaCanvas = (value: string): Rgba | 'transparent' | 'unsupported' => {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return 'unsupported'
    if (canvasContext === undefined) {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = 1
        canvas.height = 1
        canvasContext = canvas.getContext('2d', { willReadFrequently: true })
      } catch {
        canvasContext = null
      }
    }
    if (canvasContext === null || canvasContext === undefined) return 'unsupported'
    try {
      canvasContext.clearRect(0, 0, 1, 1)
      canvasContext.fillStyle = SENTINEL
      const before = canvasContext.fillStyle
      canvasContext.fillStyle = value
      // An illegal colour string is ignored, leaving the sentinel visible in `fillStyle`.
      if (canvasContext.fillStyle === before) return 'unsupported'
      canvasContext.fillRect(0, 0, 1, 1)
      const data = canvasContext.getImageData(0, 0, 1, 1).data
      const alpha = (data[3] ?? 0) / 255
      if (alpha === 0) return 'transparent'
      return { r: data[0] ?? 0, g: data[1] ?? 0, b: data[2] ?? 0, a: alpha }
    } catch {
      return 'unsupported'
    }
  }

  /** Parse the legacy `rgb()`/`rgba()` forms exactly, without the canvas. */
  const parseRgbString = (text: string): Rgba | 'transparent' | 'unsupported' => {
    const match = /^rgba?\(([^)]+)\)$/u.exec(text)
    if (match === null || match[1] === undefined) return 'unsupported'
    const parts = match[1].split(/[,/\s]+/u).filter((part) => part !== '')
    const channel = (raw: string | undefined): number | undefined => {
      if (raw === undefined) return undefined
      const numeric = Number.parseFloat(raw)
      if (Number.isNaN(numeric)) return undefined
      return raw.endsWith('%') ? (numeric / 100) * 255 : numeric
    }
    const alpha = (raw: string | undefined): number => {
      if (raw === undefined) return 1
      const numeric = Number.parseFloat(raw)
      if (Number.isNaN(numeric)) return 1
      const scaled = raw.endsWith('%') ? numeric / 100 : numeric
      return Math.min(1, Math.max(0, scaled))
    }
    const r = channel(parts[0])
    const g = channel(parts[1])
    const b = channel(parts[2])
    if (r === undefined || g === undefined || b === undefined) return 'unsupported'
    const a = alpha(parts[3])
    if (a === 0) return 'transparent'
    return { r, g, b, a }
  }

  /**
   * Parse one computed colour into components plus alpha.
   *
   * `rgb()`/`rgba()` are read directly; every other colour syntax (hsl, oklch, lab, hwb, color(),
   * color-mix()) is resolved through the canvas. Results are cached by the raw string so a page
   * that repeats one `oklch()` colour pays for the canvas once.
   *
   * @param value - the computed colour string.
   * @returns the components, `'transparent'` when it paints nothing, or `'unsupported'`.
   */
  const parseColor = (value: string): Rgba | 'transparent' | 'unsupported' => {
    const text = value.trim().toLowerCase()
    const cached = colorCache.get(text)
    if (cached !== undefined) return cached
    let result: Rgba | 'transparent' | 'unsupported'
    if (text === '' || text === 'transparent') result = 'transparent'
    else if (/^rgba?\(/u.test(text)) result = parseRgbString(text)
    else result = resolveViaCanvas(text)
    colorCache.set(text, result)
    return result
  }

  /** WCAG relative luminance of one opaque colour. */
  const luminance = (color: { r: number; g: number; b: number }): number => {
    const channel = (value: number): number => {
      const scaled = value / 255
      return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
  }

  /** Composite `top` over `bottom` with source-over. */
  const over = (top: Rgba, bottom: Rgba): Rgba => {
    const a = top.a + bottom.a * (1 - top.a)
    if (a === 0) return CLEAR
    return {
      r: (top.r * top.a + bottom.r * bottom.a * (1 - top.a)) / a,
      g: (top.g * top.a + bottom.g * bottom.a * (1 - top.a)) / a,
      b: (top.b * top.a + bottom.b * bottom.a * (1 - top.a)) / a,
      a,
    }
  }

  /**
   * Measure the contrast of one text element against what is actually painted behind it.
   *
   * Backgrounds are composited from the element outward, each layer first multiplied by its own
   * `opacity`, so black-on-white inside `opacity: .25` is measured as the near-invisible pair it
   * really is. The walk stops the moment the composited background becomes fully opaque: layers
   * further out (an ancestor's background image, filter, or blend mode) can no longer show through,
   * so they must not make the whole element `inconclusive`. Complex paint is only undecidable while
   * it is still visible behind the text — i.e. before an opaque layer is reached.
   *
   * @param element - the element that directly holds text.
   * @returns the ratio, or why it could not be measured.
   */
  const contrastOf = (
    element: Element,
  ): { ratio: number } | { complexPaint: string } | { unsupported: string } | { invisible: true } => {
    const chain: Element[] = []
    let node: Element | null = element
    while (node !== null) {
      chain.push(node)
      node = node.parentElement
    }
    const ownStyle = getComputedStyle(element)
    const foregroundRaw = parseColor(ownStyle.color)
    if (foregroundRaw === 'unsupported') {
      return { unsupported: `${selectorOf(element)} color: ${ownStyle.color}` }
    }
    let foreground: Rgba = foregroundRaw === 'transparent' ? CLEAR : foregroundRaw
    let background: Rgba = CLEAR
    for (const item of chain) {
      const style = getComputedStyle(item)
      const opacityRaw = Number.parseFloat(style.opacity)
      const opacity = Number.isNaN(opacityRaw) ? 1 : Math.min(1, Math.max(0, opacityRaw))
      // `opacity` is not inherited, so a faded-out ancestor still leaves the child's own computed
      // opacity at 1. A zero anywhere in the chain paints nothing at all: measuring it would report
      // a fake 1:1 ratio, and calling it inconclusive would invent doubt.
      if (opacity === 0) return { invisible: true }
      const opaque = background.a >= 1 - 1e-6
      if (!opaque) {
        if (style.backgroundImage !== 'none') {
          return { complexPaint: `${selectorOf(item)} background-image: ${style.backgroundImage}` }
        }
        if (style.backdropFilter !== 'none' && style.backdropFilter !== '') {
          return { complexPaint: `${selectorOf(item)} backdrop-filter: ${style.backdropFilter}` }
        }
        if (style.filter !== 'none' && style.filter !== '') {
          return { complexPaint: `${selectorOf(item)} filter: ${style.filter}` }
        }
        if (style.mixBlendMode !== 'normal' && style.mixBlendMode !== '') {
          return { complexPaint: `${selectorOf(item)} mix-blend-mode: ${style.mixBlendMode}` }
        }
      }
      const parsed = parseColor(style.backgroundColor)
      if (parsed === 'unsupported') {
        return { unsupported: `${selectorOf(item)} background-color: ${style.backgroundColor}` }
      }
      const layer: Rgba = parsed === 'transparent' ? CLEAR : parsed
      foreground = over(foreground, layer)
      background = over(background, layer)
      foreground = { ...foreground, a: foreground.a * opacity }
      background = { ...background, a: background.a * opacity }
      if (background.a >= 1 - 1e-6) break
    }
    const finalBackground = over(background, WHITE)
    const finalForeground = over(foreground, WHITE)
    const light = luminance(finalForeground)
    const dark = luminance(finalBackground)
    return { ratio: (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05) }
  }

  const low: DomProbePayload['contrast']['low'] = []
  let skippedComplexPaint = 0
  let skippedUnsupportedColor = 0
  const complexPaintSamples: string[] = []
  const unsupportedColorSamples: string[] = []
  const TEXT_RE = /[\p{L}\p{N}]/u
  for (const element of all) {
    if (low.length >= 40) break
    if (!visible(element)) continue
    const disabledByAttr = typeof (element as Element).closest === 'function'
      && (element as Element).closest('[disabled],[aria-disabled="true"]') !== null
    // WCAG exempts disabled controls; decorative/watermark text (aria-hidden, presentation role, or
    // pure separators with no letters/digits) carries no information to hold to a contrast minimum.
    if (disabledByAttr) continue
    if (hiddenFromAT(element)) continue
    const role = element.getAttribute('role')
    if (role === 'presentation' || role === 'none') continue
    const direct = Array.from(element.childNodes).some(
      (child) => child.nodeType === 3 && (child.textContent ?? '').trim() !== '',
    )
    if (!direct) continue
    if (!TEXT_RE.test((element.textContent ?? ''))) continue
    const style = getComputedStyle(element)
    const outcome = contrastOf(element)
    if ('invisible' in outcome) continue
    if ('complexPaint' in outcome) {
      skippedComplexPaint += 1
      if (complexPaintSamples.length < 5) complexPaintSamples.push(outcome.complexPaint)
      continue
    }
    if ('unsupported' in outcome) {
      skippedUnsupportedColor += 1
      if (unsupportedColorSamples.length < 5) unsupportedColorSamples.push(outcome.unsupported)
      continue
    }
    const fontSize = Number.parseFloat(style.fontSize)
    const threshold = fontSize >= 24 ? 3 : 4.5
    if (outcome.ratio < threshold) {
      low.push({ selector: selectorOf(element), ratio: outcome.ratio, fontSize, text: textOf(element) })
    }
  }

  return {
    overflow: {
      docOverflow,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      clipped,
    },
    truncation: { items: truncation },
    overlap: { candidates },
    contrast: {
      low,
      skipped: skippedComplexPaint + skippedUnsupportedColor,
      skippedComplexPaint,
      skippedUnsupportedColor,
      complexPaintSamples,
      unsupportedColorSamples,
    },
    inspected: all.length,
    domTotal,
  }
}

/** In-page modal detection result. */
interface ModalState {
  readonly present: boolean
  readonly selector: string
  readonly focusInside: boolean
  readonly activeElement: string
}

/**
 * Detect an open modal and whether it holds focus. Self-contained by contract.
 *
 * @returns the modal's identity and focus state.
 */
function modalProbeScript(): ModalState {
  const candidates = Array.from(
    document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open]'),
  ).filter((element) => {
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
  })
  const modal = candidates[0]
  if (modal === undefined) {
    return { present: false, selector: '', focusInside: false, activeElement: '' }
  }
  const id = modal.getAttribute('id')
  const selector = id !== null && id !== '' ? `#${id}` : modal.tagName.toLowerCase()
  const active = document.activeElement
  const inside = active !== null && active !== document.body && modal.contains(active)
  return {
    present: true,
    selector,
    focusInside: inside,
    activeElement: active === null ? '' : active.tagName.toLowerCase(),
  }
}

/** In-page focus state after one Tab press. */
interface FocusState {
  readonly identity: string
  readonly selector: string
  readonly insideModal: boolean
  readonly style: string
}

/**
 * Read where focus landed, and how the focused control is painted.
 *
 * The style signature is taken here, while the element is genuinely focused by a real Tab press,
 * and not by calling `element.focus()`: Chrome paints its default ring through `:focus-visible`,
 * which a programmatic focus does not trigger, so a `focus()`-based probe reports "no focus
 * indicator" on every default button. Measured on a plain `<button>`: `focus()` leaves
 * `outline-style: none` while a Tab press yields `outline-style: auto`.
 *
 * Each element is given a unique `data-ux-focus-id` on first sight, so two controls with the same
 * tag and no id are never merged into one identity by the walk, the trap test or the modal check.
 * `BODY` keeps a fixed identity so a normal wrap back to the body stays recognisable.
 * Self-contained by contract.
 *
 * @returns the focused element's identity, its modal membership, and its style.
 */
export function focusStateScript(): FocusState {
  const active = document.activeElement
  if (active === null) return { identity: '', selector: '', insideModal: false, style: '' }
  let identity: string
  if (active.tagName === 'BODY') {
    identity = 'BODY'
  } else {
    let assigned = active.getAttribute('data-ux-focus-id')
    if (assigned === null || assigned === '') {
      const store = document as Document & { __uxFocusSeq?: number }
      const next = (store.__uxFocusSeq ?? 0) + 1
      store.__uxFocusSeq = next
      assigned = `f${next}`
      active.setAttribute('data-ux-focus-id', assigned)
    }
    identity = assigned
  }
  const id = active.getAttribute('id')
  const cls = active.getAttribute('class')
  const first = cls === null ? '' : cls.trim().split(/\s+/u)[0] ?? ''
  const selector = id !== null && id !== ''
    ? `#${id}`
    : first === '' ? active.tagName.toLowerCase() : `${active.tagName.toLowerCase()}.${first}`
  const modal = document.querySelector('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open]')
  const style = getComputedStyle(active)
  return {
    identity,
    selector,
    insideModal: modal !== null && modal.contains(active),
    style: [
      style.outlineStyle,
      style.outlineWidth,
      style.outlineColor,
      style.boxShadow,
      style.borderColor,
      style.borderWidth,
      style.backgroundColor,
    ].join('|'),
  }
}

/**
 * Decide whether a Tab walk is a keyboard trap.
 *
 * A trap is a cycle that contains one element while the page has other focusable elements the
 * walk never reached. A page whose whole tab ring is three controls cycles through all three, so
 * its cycle length equals the focusable count and nothing is reported.
 *
 * @param sequence - element identities observed, in order.
 * @param focusable - how many focusable elements the page has.
 * @returns the trapped element and the cycle length, or undefined.
 */
export function detectTrap(
  sequence: readonly string[],
  focusable: number,
): { selector: string; cycle: number; focusable: number } | undefined {
  const real = sequence.filter((identity) => identity !== '' && identity !== 'BODY')
  if (real.length < 2) return undefined
  const distinct = new Set(real)
  // The cycle is the shortest repeating tail; with a single distinct element and more than one
  // focusable control on the page, Tab cannot leave it.
  if (distinct.size === 1 && focusable > 1) {
    return { selector: real[0] ?? '', cycle: 1, focusable }
  }
  return undefined
}

/** How many focusable controls the page has, for the trap comparison. */
function focusableCountScript(): number {
  const FOCUSABLE = 'a[href],button,input,select,textarea,[role="button"],[tabindex]:not([tabindex="-1"])'
  let count = 0
  for (const element of Array.from(document.querySelectorAll(FOCUSABLE))) {
    const rect = element.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) continue
    const style = getComputedStyle(element)
    if (style.visibility === 'hidden' || style.display === 'none') continue
    count += 1
  }
  return count
}

/**
 * Collect every focusable control's style while nothing is focused.
 *
 * Blurred on purpose: `document.activeElement` is moved to the body first so the baseline never
 * accidentally captures a focused control's ring. Self-contained by contract.
 *
 * @returns one entry per focusable control, with its blurred style signature.
 */
function blurredStylesScript(): { selector: string; style: string; text: string }[] {
  const FOCUSABLE = 'a[href],button,input,select,textarea,[role="button"],[tabindex]:not([tabindex="-1"])'
  const active = document.activeElement
  if (active !== null && typeof (active as HTMLElement).blur === 'function') (active as HTMLElement).blur()
  const rows: { selector: string; style: string; text: string }[] = []
  for (const element of Array.from(document.querySelectorAll(FOCUSABLE)).slice(0, 60)) {
    const rect = element.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) continue
    const style = getComputedStyle(element)
    const id = element.getAttribute('id')
    const cls = element.getAttribute('class')
    const first = cls === null ? '' : cls.trim().split(/\s+/u)[0] ?? ''
    const selector = id !== null && id !== ''
      ? `#${id}`
      : first === '' ? element.tagName.toLowerCase() : `${element.tagName.toLowerCase()}.${first}`
    rows.push({
      selector,
      text: (element.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 60),
      style: [
        style.outlineStyle,
        style.outlineWidth,
        style.outlineColor,
        style.boxShadow,
        style.borderColor,
        style.borderWidth,
        style.backgroundColor,
      ].join('|'),
    })
  }
  return rows
}

/** Mobile/tablet viewports run `touch-target`; smaller targets than this (CSS px) are P1. */
const TOUCH_TARGET_MIN = 44

/**
 * Scan interactive elements for touch targets smaller than the configured minimum.
 *
 * Only meaningful at mobile/tablet viewports. The one false positive the design has to avoid is
 * an inline link inside a paragraph — `<p>… <a>服务条款</a> …</p>` — whose clickable box is the
 * height of the text (measured 64×22), which no user intends as a touch button. The exemption is
 * decided deterministically: the `<a>` itself is `display: inline`, is not inside a nav, and its
 * nearest block ancestor carries more than 40 characters of text. A button-styled link
 * (`inline-block`/`block`/`flex`) is not exempt.
 *
 * @param page - the live page.
 * @param options - probe options; `minTouchTargetCssPx` overrides the 44px default.
 * @returns findings for undersized interactive targets.
 */
export async function runTouchTargetProbe(page: PwPage, options?: ProbeOptions): Promise<ProbeReport> {
  const min = options?.minTouchTargetCssPx ?? TOUCH_TARGET_MIN
  const payload = await page.evaluate(touchTargetScript, { min })
  const findings: Finding[] = payload.small.map((item) => ({
    probe: 'touch-target',
    severity: 'P1',
    title: '触控热区过小',
    selector: item.selector,
    detail: { width: item.width, height: item.height, min, text: item.text },
  }))
  return { findings, inconclusive: [], truncated: 0 }
}

/** In-page touch-target payload. */
interface TouchTargetPayload {
  readonly small: {
    readonly selector: string
    readonly width: number
    readonly height: number
    readonly text: string
  }[]
}

/**
 * In-page body for {@link runTouchTargetProbe}. Self-contained by contract.
 *
 * @param options - the minimum target size in CSS px.
 * @returns the undersized interactive elements.
 */
function touchTargetScript(options: { min: number }): TouchTargetPayload {
  const INTERACTIVE = 'a[href],button,input,select,textarea,[role="button"],[role="link"],[role="tab"],[tabindex]:not([tabindex="-1"])'
  const selectorOf = (element: Element): string => {
    const id = element.getAttribute('id')
    if (id !== null && id !== '') return `#${id}`
    const cls = element.getAttribute('class')
    const first = cls === null ? '' : cls.trim().split(/\s+/u)[0] ?? ''
    const tag = element.tagName.toLowerCase()
    return first === '' ? tag : `${tag}.${first}`
  }
  const visible = (element: Element): boolean => {
    const rect = element.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return false
    const style = getComputedStyle(element)
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0
  }
  const inlineLinkExempt = (element: Element): boolean => {
    if (element.tagName.toLowerCase() !== 'a') return false
    if (getComputedStyle(element).display !== 'inline') return false
    if (element.closest('nav,[role="navigation"]') !== null) return false
    let block: Element | null = element.parentElement
    while (block !== null) {
      if (getComputedStyle(block).display !== 'inline') break
      block = block.parentElement
    }
    if (block === null) return false
    const text = (block.textContent ?? '').replace(/\s+/gu, ' ').trim()
    return text.length > 40
  }
  const small: TouchTargetPayload['small'] = []
  for (const element of Array.from(document.querySelectorAll(INTERACTIVE))) {
    if (small.length >= 40) break
    if (!visible(element)) continue
    if (inlineLinkExempt(element)) continue
    const rect = element.getBoundingClientRect()
    if (rect.width < options.min || rect.height < options.min) {
      small.push({
        selector: selectorOf(element),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        text: (element.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 60),
      })
    }
  }
  return { small }
}

/** In-page safe-area payload. */
interface SafeAreaPayload {
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly left: number
  readonly maxInset: number
  readonly hits: {
    readonly selector: string
    readonly edge: string
    readonly insetPx: number
    readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
    readonly text: string
  }[]
}

/**
 * Measure WebView safe-area insets and find interactive elements that fall into them.
 *
 * Reads `env(safe-area-inset-*)` through a throwaway `position: fixed` node, then compares each
 * visible interactive element against the unsafe bands the insets imply. A full-bleed container
 * that spans the whole band is excluded, so only a control that genuinely sits under the
 * notch/gesture bar is reported.
 *
 * When every inset is `0px` the probe cannot decide (the page may not be edge-to-edge, or the
 * host container already padded it), and returns `inconclusive` rather than moving native
 * `nonDecorInsets` into DOM coordinates, which would misreport against a WebView the native
 * layout already avoided.
 *
 * @param page - the live page.
 * @returns findings for controls in the unsafe area, or one inconclusive item.
 */
export async function runSafeAreaProbe(page: PwPage): Promise<ProbeReport> {
  const payload = await page.evaluate(safeAreaScript, {})
  if (payload.maxInset === 0) {
    return {
      findings: [],
      inconclusive: [{
        probe: 'safe-area',
        reason: 'WebView env(safe-area-inset-*) 均为 0px（页面可能未开启 edge-to-edge / viewport-fit=cover，或宿主原生容器已做安全区避让）',
        count: 1,
      }],
      truncated: 0,
    }
  }
  const findings: Finding[] = payload.hits.map((hit) => ({
    probe: 'safe-area',
    severity: 'P1',
    title: '交互元素进入 WebView 安全区外',
    selector: hit.selector,
    detail: {
      edge: hit.edge,
      insetPx: hit.insetPx,
      rect: `[${hit.rect.x},${hit.rect.y} ${hit.rect.width}x${hit.rect.height}]`,
      text: hit.text,
    },
  }))
  return { findings, inconclusive: [], truncated: 0 }
}

/**
 * In-page body for {@link runSafeAreaProbe}. Self-contained by contract.
 *
 * @param _options - unused; present so the signature matches other probe scripts.
 * @returns the measured insets and the controls that fall into them.
 */
function safeAreaScript(_options: Record<string, never>): SafeAreaPayload {
  const INTERACTIVE = 'a[href],button,input,select,textarea,[role="button"],[role="link"],[role="tab"],[tabindex]:not([tabindex="-1"])'
  const selectorOf = (element: Element): string => {
    const id = element.getAttribute('id')
    if (id !== null && id !== '') return `#${id}`
    const cls = element.getAttribute('class')
    const first = cls === null ? '' : cls.trim().split(/\s+/u)[0] ?? ''
    const tag = element.tagName.toLowerCase()
    return first === '' ? tag : `${tag}.${first}`
  }

  // Probe node: read the four insets, then remove it immediately.
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;'
    + 'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);'
  document.body.appendChild(probe)
  const style = getComputedStyle(probe)
  const top = Number.parseFloat(style.paddingTop) || 0
  const right = Number.parseFloat(style.paddingRight) || 0
  const bottom = Number.parseFloat(style.paddingBottom) || 0
  const left = Number.parseFloat(style.paddingLeft) || 0
  probe.remove()

  const maxInset = Math.max(top, right, bottom, left)
  const innerWidth = window.innerWidth
  const innerHeight = window.innerHeight
  const bands: { edge: string; insetPx: number; rect: { x: number; y: number; width: number; height: number } }[] = []
  if (top > 0) bands.push({ edge: 'top', insetPx: top, rect: { x: 0, y: 0, width: innerWidth, height: top } })
  if (bottom > 0) bands.push({ edge: 'bottom', insetPx: bottom, rect: { x: 0, y: innerHeight - bottom, width: innerWidth, height: bottom } })
  if (left > 0) bands.push({ edge: 'left', insetPx: left, rect: { x: 0, y: 0, width: left, height: innerHeight } })
  if (right > 0) bands.push({ edge: 'right', insetPx: right, rect: { x: innerWidth - right, y: 0, width: right, height: innerHeight } })

  const hits: SafeAreaPayload['hits'] = []
  const intersects = (
    a: { x: number; y: number; width: number; height: number },
    b: { x: number; y: number; width: number; height: number },
  ): number => {
    const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
    const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
    if (w <= 2 || h <= 2) return 0
    return w * h
  }
  const covers = (
    outer: { x: number; y: number; width: number; height: number },
    inner: { x: number; y: number; width: number; height: number },
  ): boolean =>
    outer.x <= inner.x && outer.y <= inner.y
    && outer.x + outer.width >= inner.x + inner.width
    && outer.y + outer.height >= inner.y + inner.height

  if (maxInset > 0) {
    for (const element of Array.from(document.querySelectorAll(INTERACTIVE))) {
      if (hits.length >= 40) break
      const r = element.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) continue
      if (r.height >= innerHeight * 0.9) continue
      const elementStyle = getComputedStyle(element)
      if (elementStyle.visibility === 'hidden' || elementStyle.display === 'none') continue
      const rect = { x: r.x, y: r.y, width: r.width, height: r.height }
      for (const band of bands) {
        if (intersects(rect, band.rect) <= 0) continue
        if (covers(rect, band.rect)) continue
        hits.push({
          selector: selectorOf(element),
          edge: band.edge,
          insetPx: Math.round(band.insetPx),
          rect: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
          text: (element.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 60),
        })
        break
      }
    }
  }

  return { top, right, bottom, left, maxInset, hits }
}
