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

import type { ConsoleEvent, Finding, ProbeName, ProbeReport } from './driver.ts'

/** DOM elements scanned per in-page pass; high enough that ordinary pages are fully covered. */
const MAX_SCAN_ELEMENTS = 5000

/** Sub-pixel tolerance: layout rounding alone must not report a defect. */
const PIXEL_TOLERANCE = 2

/** Fraction of the smaller element's area that counts as a real overlap. */
const OVERLAP_RATIO = 0.2

/** Tabs pressed during one focus sample. */
const FOCUS_STEPS = 25

/** Console events kept per run. */
const MAX_CONSOLE_EVENTS = 200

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
    readonly items: { readonly selector: string; readonly text: string }[]
  }
  readonly overlap: {
    readonly pairs: {
      readonly a: string
      readonly b: string
      readonly ratio: number
    }[]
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
 * @returns findings plus the counts of what was skipped.
 */
export async function runDomProbes(page: PwPage, checks: readonly ProbeName[]): Promise<ProbeReport> {
  const payload = await page.evaluate(domProbeScript, {
    maxElements: MAX_SCAN_ELEMENTS,
    tolerance: PIXEL_TOLERANCE,
    overlapRatio: OVERLAP_RATIO,
  })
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
    for (const pair of payload.overlap.pairs) {
      findings.push({
        probe: 'overlap',
        severity: 'P0',
        title: '两个可交互元素重叠',
        selector: pair.a,
        detail: { other: pair.b, ratio: Number(pair.ratio.toFixed(3)) },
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
        reason: '背景为渐变、背景图、滤镜或混合模式，无法计算静态对比度',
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
 * @param page - the live page.
 * @returns findings plus the observed sequence for the report.
 */
export async function runFocusProbe(page: PwPage): Promise<ProbeReport & { readonly sequence: string[] }> {
  const findings: Finding[] = []
  const sequence: string[] = []

  const modal = await page.evaluate(modalProbeScript)
  if (modal.present && !modal.focusInside) {
    findings.push({
      probe: 'focus',
      severity: 'P0',
      title: '模态打开后焦点没有进入模态内部',
      selector: modal.selector,
      detail: { activeElement: modal.activeElement },
    })
  }

  // Walk Tab until the sequence repeats a full cycle. A page with three controls cycles
  // a→b→c→BODY→a, and visiting an element again is the *normal* outcome, not a trap. A trap is
  // narrower: focus reaches the same element and the page holds no way out — the cycle contains
  // exactly one focusable element while other focusable elements exist outside the cycle.
  const focusedStyles = new Map<string, string>()
  for (let step = 0; step < FOCUS_STEPS; step += 1) {
    await page.keyboard.press('Tab')
    const state = await page.evaluate(focusStateScript)
    sequence.push(state.identity)
    if (state.identity === '' || state.identity === 'BODY') continue
    if (!focusedStyles.has(state.selector)) focusedStyles.set(state.selector, state.style)
    if (modal.present && !state.insideModal) {
      findings.push({
        probe: 'focus',
        severity: 'P0',
        title: '模态打开期间焦点逃逸到背景内容',
        selector: state.selector,
        detail: { identity: state.identity, modal: modal.selector },
      })
      break
    }
  }

  const trapped = detectTrap(sequence, await page.evaluate(focusableCountScript))
  if (trapped !== undefined) {
    findings.push({
      probe: 'focus',
      severity: 'P0',
      title: '键盘焦点陷入循环，无法离开该区域',
      selector: trapped.selector,
      detail: { cycleLength: trapped.cycle, focusableOnPage: trapped.focusable },
    })
  }

  // Baseline: every focusable control's style while nothing is focused. Compared against the
  // style each control showed under a real Tab press above.
  const blurred = await page.evaluate(blurredStylesScript)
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

  return {
    findings,
    inconclusive: noIndicator.skipped > 0
      ? [{
        probe: 'focus',
        reason: '部分控件在 Tab 序列中未出现（可能被遮挡或不在首屏），未做焦点样式比对',
        count: noIndicator.skipped,
      }]
      : [],
    truncated: 0,
    sequence,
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
 * Translate accumulated console events into findings.
 *
 * @param events - everything captured for the run so far.
 * @returns one finding per distinct message, with an occurrence count.
 */
export function consoleFindings(events: readonly ConsoleEvent[]): Finding[] {
  const grouped = new Map<string, { count: number; kind: string; text: string; url: string }>()
  for (const event of events) {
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
      detail: { message: value.text, url: value.url, occurrences: value.count },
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
    truncation.push({ selector: selectorOf(element), text: textOf(element) })
  }

  const interactive = Array.from(document.querySelectorAll(INTERACTIVE))
    .filter((element) => visible(element))
    .slice(0, 60)
  const pairs: DomProbePayload['overlap']['pairs'] = []
  for (let i = 0; i < interactive.length; i += 1) {
    for (let j = i + 1; j < interactive.length; j += 1) {
      if (pairs.length >= 20) break
      const a = interactive[i]
      const b = interactive[j]
      if (a === undefined || b === undefined) continue
      if (a.contains(b) || b.contains(a)) continue
      const ra = a.getBoundingClientRect()
      const rb = b.getBoundingClientRect()
      const width = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left)
      const height = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top)
      if (width <= 0 || height <= 0) continue
      const smaller = Math.min(ra.width * ra.height, rb.width * rb.height)
      if (smaller <= 0) continue
      const ratio = (width * height) / smaller
      if (ratio > options.overlapRatio) {
        pairs.push({ a: selectorOf(a), b: selectorOf(b), ratio })
      }
    }
  }

  type Rgba = { r: number; g: number; b: number; a: number }

  /** What the page paints outside every element; a page with no background is white. */
  const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 }

  /** A fully transparent layer, which contributes nothing to a composite. */
  const CLEAR: Rgba = { r: 0, g: 0, b: 0, a: 0 }

  /**
   * Colour functions whose computed value is not an sRGB 0-255 triple.
   *
   * Chrome keeps `oklch()`/`lab()`/`color()` as written and resolves `color-mix()` to
   * `color(srgb …)`, so none of them can be read as `rgb()`. They are reported as unsupported
   * rather than guessed.
   */
  const UNSUPPORTED_COLOR_RE = /^(?:color-mix|color|oklch|oklab|lch|lab|hwb|device-cmyk)\(/u

  /**
   * Parse one computed colour into components plus alpha.
   *
   * Accepts both the legacy comma form and the modern space/slash form, with `%` alpha.
   *
   * @param value - the computed colour string.
   * @returns the components, `'transparent'` when it paints nothing, or `'unsupported'`.
   */
  const parseColor = (value: string): Rgba | 'transparent' | 'unsupported' => {
    const text = value.trim().toLowerCase()
    if (text === '' || text === 'transparent') return 'transparent'
    if (UNSUPPORTED_COLOR_RE.test(text)) return 'unsupported'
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
   * Real pages rarely set a background on the element that holds the text: a measured card had
   * `backgroundColor: "rgba(0, 0, 0, 0)"` on the span and the white on an ancestor. And an
   * ancestor's `opacity` fades both the text and its background toward whatever is behind it, so
   * black-on-white inside `opacity: .25` is genuinely near-invisible — the 0.1.0 probe compared
   * the un-faded colours and called it a comfortable 21:1.
   *
   * The two buffers (background and foreground) are therefore composited from the inside out, each
   * layer first multiplied by its own `opacity`, then placed over its parent's background, and
   * finally both over white.
   *
   * @param element - the element that directly holds text.
   * @returns the ratio, or why it could not be measured.
   */
  const contrastOf = (
    element: Element,
  ): { ratio: number } | { complexPaint: true } | { unsupported: string } | { invisible: true } => {
    const chain: Element[] = []
    let node: Element | null = element
    while (node !== null) {
      chain.push(node)
      node = node.parentElement
    }
    const backgrounds: Rgba[] = []
    const opacities: number[] = []
    let unsupported: string | undefined
    for (const item of chain) {
      const style = getComputedStyle(item)
      if (style.backgroundImage !== 'none') return { complexPaint: true }
      if (style.backdropFilter !== 'none' && style.backdropFilter !== '') return { complexPaint: true }
      if (style.filter !== 'none' && style.filter !== '') return { complexPaint: true }
      if (style.mixBlendMode !== 'normal') return { complexPaint: true }
      const parsed = parseColor(style.backgroundColor)
      if (parsed === 'unsupported') {
        unsupported ??= `${selectorOf(item)} background-color: ${style.backgroundColor}`
        backgrounds.push(CLEAR)
      } else {
        backgrounds.push(parsed === 'transparent' ? CLEAR : parsed)
      }
      const opacity = Number.parseFloat(style.opacity)
      const clamped = Number.isNaN(opacity) ? 1 : Math.min(1, Math.max(0, opacity))
      // `opacity` is not inherited, so a faded-out ancestor still leaves the child's own computed
      // opacity at 1 and it passes `visible()`. A zero anywhere in the chain paints nothing at all:
      // measuring it would report a fake 1:1 ratio, and calling it inconclusive would invent doubt.
      if (clamped === 0) return { invisible: true }
      opacities.push(clamped)
    }
    const ownStyle = getComputedStyle(element)
    const foreground = parseColor(ownStyle.color)
    if (foreground === 'unsupported') {
      return { unsupported: unsupported ?? `${selectorOf(element)} color: ${ownStyle.color}` }
    }
    if (unsupported !== undefined) return { unsupported }

    const ownBackground = backgrounds[0] ?? CLEAR
    let backgroundBuffer: Rgba = ownBackground
    let foregroundBuffer: Rgba = over(foreground === 'transparent' ? CLEAR : foreground, ownBackground)
    for (let index = 0; index < chain.length; index += 1) {
      const opacity = opacities[index] ?? 1
      backgroundBuffer = { ...backgroundBuffer, a: backgroundBuffer.a * opacity }
      foregroundBuffer = { ...foregroundBuffer, a: foregroundBuffer.a * opacity }
      const parent = backgrounds[index + 1]
      if (parent !== undefined) {
        backgroundBuffer = over(backgroundBuffer, parent)
        foregroundBuffer = over(foregroundBuffer, parent)
      }
    }
    const finalBackground = over(backgroundBuffer, WHITE)
    const finalForeground = over(foregroundBuffer, WHITE)
    const light = luminance(finalForeground)
    const dark = luminance(finalBackground)
    return { ratio: (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05) }
  }

  const low: DomProbePayload['contrast']['low'] = []
  let skippedComplexPaint = 0
  let skippedUnsupportedColor = 0
  const unsupportedColorSamples: string[] = []
  for (const element of all) {
    if (low.length >= 40) break
    if (!visible(element)) continue
    const direct = Array.from(element.childNodes).some(
      (child) => child.nodeType === 3 && (child.textContent ?? '').trim() !== '',
    )
    if (!direct) continue
    const style = getComputedStyle(element)
    const outcome = contrastOf(element)
    if ('invisible' in outcome) continue
    if ('complexPaint' in outcome) {
      skippedComplexPaint += 1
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
    overlap: { pairs },
    contrast: {
      low,
      skipped: skippedComplexPaint + skippedUnsupportedColor,
      skippedComplexPaint,
      skippedUnsupportedColor,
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
 * Self-contained by contract.
 *
 * @returns the focused element's identity, its modal membership, and its style.
 */
function focusStateScript(): FocusState {
  const active = document.activeElement
  if (active === null) return { identity: '', selector: '', insideModal: false, style: '' }
  const id = active.getAttribute('id')
  const identity = id !== null && id !== '' ? id : active.tagName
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
  if (real.length < 3) return undefined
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
 * Scan interactive elements for touch targets smaller than {@link TOUCH_TARGET_MIN}.
 *
 * Only meaningful at mobile/tablet viewports. The one false positive the design has to avoid is
 * an inline link inside a paragraph — `<p>… <a>服务条款</a> …</p>` — whose clickable box is the
 * height of the text (measured 64×22), which no user intends as a touch button. The exemption is
 * decided deterministically: the `<a>` itself is `display: inline`, is not inside a nav, and its
 * nearest block ancestor carries more than 40 characters of text. A button-styled link
 * (`inline-block`/`block`/`flex`) is not exempt.
 *
 * @param page - the live page.
 * @returns findings for undersized interactive targets.
 */
export async function runTouchTargetProbe(page: PwPage): Promise<ProbeReport> {
  const payload = await page.evaluate(touchTargetScript, { min: TOUCH_TARGET_MIN })
  const findings: Finding[] = payload.small.map((item) => ({
    probe: 'touch-target',
    severity: 'P1',
    title: '触控热区过小',
    selector: item.selector,
    detail: { width: item.width, height: item.height, min: TOUCH_TARGET_MIN, text: item.text },
  }))
  return { findings, inconclusive: [], truncated: 0 }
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
