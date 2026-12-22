/**
 * Self-contained in-page scripts for v0.2.2's web/CDP read, wheel-dispatch and settle behaviour.
 *
 * Every script here is a fixed function: callers choose *where* to read or wheel, never *what
 * code* runs in the page. There is no expression/script parameter, no `eval`, no `new Function` —
 * that is what keeps the read action read-only, deterministic and inside the existing permission
 * envelope.
 *
 * The functions are exported so the pure ones can be unit-tested against a fake DOM without a
 * browser (the same pattern `probes.ts` uses).
 *
 * @module ux-audit/dom-scripts
 */
import type { ReadSnapshot } from './driver.ts'

/** Safety cap for each returned text field, so one giant node cannot blow the result budget. */
export const MAX_READ_TEXT_CHARS = 8192

/** Wait bound for the post-action double-rAF frame, so a headless/background tab cannot hang. */
export const STABLE_FRAME_TIMEOUT_MS = 100

/** Arguments the read script receives. */
export type ReadScriptOptions = {
  readonly textLimit: number
  /** Read the document scroll root and its body text instead of the addressed element. */
  readonly documentRoot: boolean
}

/**
 * Read the structured read-only state of one element, or the document scroll root.
 *
 * @param element - the addressed element (the `:root` locator resolves to `<html>`).
 * @param options - per-call text cap and root/document mode.
 * @returns the read-only snapshot.
 */
export function readStateScript(element: Element, options: ReadScriptOptions): ReadSnapshot {
  const doc = document
  const root: Element = options.documentRoot ? (doc.scrollingElement ?? element) : element
  const textSource: Element = options.documentRoot ? (doc.body ?? root) : root
  const node = root as HTMLElement
  const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

  const rect = root.getBoundingClientRect()
  const left = typeof rect.left === 'number' ? rect.left : rect.x
  const top = typeof rect.top === 'number' ? rect.top : rect.y
  const width = num(rect.width)
  const height = num(rect.height)
  const right = typeof rect.right === 'number' ? rect.right : left + width
  const bottom = typeof rect.bottom === 'number' ? rect.bottom : top + height

  const style = getComputedStyle(root)
  const opacity = style.opacity === undefined || style.opacity === '' ? 1 : Number(style.opacity)
  const visible = width > 0 && height > 0
    && style.display !== 'none'
    && style.visibility !== 'hidden'
    && (Number.isFinite(opacity) ? opacity !== 0 : true)
  const inViewport = visible
    && right > 0
    && bottom > 0
    && left < window.innerWidth
    && top < window.innerHeight

  const scrollTop = num(node.scrollTop)
  const scrollLeft = num(node.scrollLeft)
  const scrollHeight = num(node.scrollHeight)
  const scrollWidth = num(node.scrollWidth)
  const clientHeight = num(node.clientHeight)
  const clientWidth = num(node.clientWidth)

  const textContentFull = textSource.textContent ?? ''
  const rawInner = (textSource as HTMLElement).innerText
  const innerTextFull = typeof rawInner === 'string' ? rawInner : textContentFull
  const limit = options.textLimit
  const truncated = textContentFull.length > limit || innerTextFull.length > limit

  const attributeOf = (name: string): string | null => root.getAttribute(name)
  const rawNames = typeof root.getAttributeNames === 'function'
    ? root.getAttributeNames()
    : Object.keys((root as unknown as { attributes?: Record<string, string> }).attributes ?? {})
  const aria: Record<string, string> = {}
  const data: Record<string, string> = {}
  for (const name of [...rawNames].sort()) {
    const value = root.getAttribute(name) ?? ''
    if (name.startsWith('aria-')) aria[name] = value
    else if (name.startsWith('data-')) data[name] = value
  }

  const tag = (root.tagName ?? '').toLowerCase()
  const typeAttr = (attributeOf('type') ?? '').toLowerCase()
  const isPassword = tag === 'input' && typeAttr === 'password'
  const rawValue = (root as unknown as { value?: unknown }).value
  const value = typeof rawValue === 'string' ? (isPassword ? '[REDACTED]' : rawValue) : null
  const rawDisabled = (root as unknown as { disabled?: unknown }).disabled
  const disabled = typeof rawDisabled === 'boolean' ? rawDisabled : null
  const rawChecked = (root as unknown as { checked?: unknown }).checked
  const checked = typeof rawChecked === 'boolean' ? rawChecked : null

  return {
    text: {
      textContent: textContentFull.slice(0, limit),
      innerText: innerTextFull.slice(0, limit),
      truncated,
    },
    attributes: {
      title: attributeOf('title'),
      role: attributeOf('role'),
      class: attributeOf('class'),
      href: attributeOf('href'),
      placeholder: attributeOf('placeholder'),
      disabled,
      checked,
      value,
      aria,
      data,
    },
    metrics: {
      scrollTop,
      scrollLeft,
      scrollHeight,
      scrollWidth,
      clientHeight,
      clientWidth,
      distanceToBottom: Math.max(0, scrollHeight - clientHeight - scrollTop),
    },
    rect: { x: left, y: top, width, height },
    visible,
    inViewport,
  }
}

/**
 * The visible hit centre of one element, clipped to the viewport.
 *
 * @param element - the target element.
 * @returns the centre in viewport CSS pixels, or null when no visible area remains.
 */
export function elementWheelPointScript(element: Element): { x: number; y: number } | null {
  const rect = element.getBoundingClientRect()
  const left = Math.max(rect.left, 0)
  const top = Math.max(rect.top, 0)
  const right = Math.min(rect.right, window.innerWidth)
  const bottom = Math.min(rect.bottom, window.innerHeight)
  if (right <= left || bottom <= top) return null
  return { x: (left + right) / 2, y: (top + bottom) / 2 }
}

/**
 * Scroll offsets of the hit element, its ancestors and the window at one viewport point.
 *
 * Captured before and after a wheel so `changed` reflects whatever actually scrolled (an inner
 * container, the window, or nothing at all for a non-scrolling overlay).
 *
 * @param point - viewport CSS pixel point.
 * @returns the flat offset list.
 */
export function scrollOffsetsAtPointScript(point: { x: number; y: number }): number[] {
  const offsets: number[] = []
  let current: Element | null = document.elementFromPoint(point.x, point.y)
  while (current !== null) {
    const node = current as HTMLElement
    offsets.push(Number.isFinite(node.scrollLeft) ? node.scrollLeft : 0)
    offsets.push(Number.isFinite(node.scrollTop) ? node.scrollTop : 0)
    current = current.parentElement
  }
  offsets.push(window.scrollX, window.scrollY)
  return offsets
}

/**
 * Whether two scroll-offset snapshots differ.
 *
 * @param before - snapshot before the wheel.
 * @param after - snapshot after the wheel.
 * @returns true when any offset moved (or the chain shape changed).
 */
export function offsetsChanged(before: readonly number[], after: readonly number[]): boolean {
  if (before.length !== after.length) return true
  return before.some((value, index) => value !== after[index])
}

/**
 * Wait one double-rAF render frame, bounded by `timeoutMs`.
 *
 * A background or headless tab may throttle or never run animation frames; the timeout guarantees
 * the wait resolves so the action's element-table read cannot hang.
 *
 * @param timeoutMs - the upper bound in milliseconds.
 * @returns resolves after two frames or the timeout, whichever comes first.
 */
export function settleFrameScript(timeoutMs: number): Promise<void> {
  const scope = globalThis as unknown as {
    requestAnimationFrame?: (callback: () => void) => number
  }
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    const timer = setTimeout(finish, timeoutMs)
    if (typeof scope.requestAnimationFrame !== 'function') {
      clearTimeout(timer)
      finish()
      return
    }
    try {
      scope.requestAnimationFrame(() => {
        scope.requestAnimationFrame?.(() => {
          clearTimeout(timer)
          finish()
        })
      })
    } catch {
      clearTimeout(timer)
      finish()
    }
  })
}
