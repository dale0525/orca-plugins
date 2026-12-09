// Novel Workbench workbench V2 — layout geometry and host anchoring.
//
// Every function here is either pure (geometry) or a thin, snapshot-based DOM
// adapter (squeeze). The host contract it depends on is version sensitive: only
// host-published anchors are used, never class-name sniffing, and a host that
// stops publishing them must degrade to an inactive workbench rather than a
// broken page (implementation constraint, asserted by tests/workbench-v2-harness.mjs).

// Host-published attributes.
const HOST_OVERLAY_SELECTOR = '[data-shell-overlay]'
const HOST_MAIN_SLOT_SELECTOR = '[data-slot="main"]'
const HOST_PHASE_SELECTOR = '[data-phase]'

// Our own markers.
const SQUEEZE_ATTR = 'data-dn-squeeze'
const CHAT_CONTENT_VAR = '--dn-chat-content-width'

/**
 * Parse the host frame's inline `grid-template-columns` value.
 * The host writes `${sidebar}px minmax(0, 1fr) ${rightbar}px`, so the px
 * literals are the sidebar and rightbar track widths in order.
 * @param {string} value - inline grid-template-columns.
 * @returns {{sidebar: number, rightbarTrack: number}|null} parsed tracks, or null.
 */
function parseGridColumns(value) {
  if (typeof value !== 'string' || value.trim() === '') return null
  const matches = value.match(/-?\d+(?:\.\d+)?px/g)
  // A three-column frame writes two px tracks around a minmax() centre; fewer
  // than two means this is not the host's three-column form.
  if (!matches || matches.length < 2) return null
  const numbers = matches.map((token) => Number.parseFloat(token))
  if (numbers.some((number) => !Number.isFinite(number))) return null
  return { sidebar: Math.max(0, numbers[0]), rightbarTrack: Math.max(0, numbers[numbers.length - 1]) }
}

/**
 * Whether a viewport is narrow enough for the mobile form.
 * Pure, so the form switch is testable and so the predicate has one owner rather
 * than being re-derived at each `window.innerWidth` read. A viewport that cannot
 * be measured is not mobile: the desktop geometry is driven by the frame width
 * alone, and a missing reading must not reinterpret every caller.
 * @param {unknown} viewportWidth - `window.innerWidth`.
 * @returns {boolean} true when the mobile form owns this viewport.
 */
function isMobileForm(viewportWidth) {
  const width = Number(viewportWidth)
  if (!Number.isFinite(width) || width <= 0) return false
  return width <= MOBILE_MAX_WIDTH
}

/**
 * Derive the whole workbench geometry from one frame measurement.
 * Pure: no DOM access, so the size table in the spec is directly testable.
 * @param {{viewportWidth?: number, frameWidth: number, sidebar: number,
 *   rightbarTrack: number, chatWidth: number, chatCollapsed: boolean}} input -
 *   raw measurements.
 * @returns {object} resolved geometry including the engagement decision.
 *   The main region is the whole workbench width: there is no internal navigation
 *   column left to subtract.
 */
function computeGeometry(input) {
  const frameWidth = Math.max(0, Math.round(Number(input.frameWidth) || 0))
  const sidebar = Math.max(0, Math.round(Number(input.sidebar) || 0))
  const rightbarTrack = Math.max(0, Math.round(Number(input.rightbarTrack) || 0))
  const center = Math.max(0, frameWidth - sidebar - rightbarTrack)
  // The mobile form is decided by the viewport, not the centre column: it is the
  // width the writer holds in their hand that decides whether a side-by-side split
  // is offered at all. It then hands the workbench the whole centre column,
  // whatever the host's own tracks leave of it.
  const mobile = isMobileForm(input.viewportWidth)
  if (mobile) {
    return {
      frameWidth,
      sidebar,
      rightbarTrack,
      center,
      mobile,
      chatW: 0,
      chatCollapsed: true,
      workbenchW: center,
      main: center,
      engage: true,
    }
  }
  const chatCollapsed = input.chatCollapsed === true
  // The chat column concedes before the main region drops below its floor.
  const chatCeiling = Math.max(0, Math.min(CHAT_MAX, center - MAIN_FLOOR))
  // In a centre too tight for both floors the chat column is the one that gives:
  // MAIN_FLOOR is the region the workbench exists to show, and the conversation
  // keeps the rest. The writer's saved width is a preference for a roomy centre,
  // not a claim on a cramped one — every centre wide enough to honour it still does.
  const chatFloor = Math.min(CHAT_MIN, chatCeiling)
  const chatW = chatCollapsed ? 0 : Math.round(clampNumber(input.chatWidth, chatFloor, chatCeiling))
  const workbenchW = Math.max(0, center - chatW)
  return {
    frameWidth,
    sidebar,
    rightbarTrack,
    center,
    mobile,
    chatW,
    chatCollapsed,
    workbenchW,
    // The workbench's whole width is its main region. It used to reserve a column
    // for the left 工作区导航, which no longer exists: navigation is the top bar's
    // breadcrumb, so the stage content starts at the workbench's own left edge.
    main: workbenchW,
    engage: center >= CENTER_ENGAGE_MIN,
  }
}

/**
 * Content width for the conversation column, clamped so a narrow column still
 * renders legibly instead of collapsing to zero.
 * @param {number} chatW - resolved chat column width.
 * @returns {number} content width in px.
 */
function chatContentWidth(chatW) {
  return Math.max(CHAT_CONTENT_MIN, Math.round(chatW - CHAT_SIDE_CLEARANCE * 2))
}

/**
 * Resolve the live host anchors the workbench squeezes against.
 * @returns {{frame: HTMLElement, center: HTMLElement}|null} anchors, or null when
 *   the host contract is unavailable (caller must fall back, never guess).
 */
function resolveHostAnchors() {
  if (typeof document === 'undefined') return null
  const overlay = document.querySelector(HOST_OVERLAY_SELECTOR)
  const frame = overlay ? overlay.parentElement : null
  if (!frame) return null
  const mainOutlet = document.querySelector(HOST_MAIN_SLOT_SELECTOR)
  const center = mainOutlet ? mainOutlet.parentElement : null
  if (!center || center === frame) return null
  return { frame, center }
}

/**
 * Read the frame's live column tracks.
 *
 * The computed value is read first, not the inline one: the theme rewrites the
 * track list for narrow viewports (the collapsed rail becomes a 0px track), and
 * that rewrite lives in a stylesheet, so the inline `56px …` stays on the
 * attribute while the frame actually solves to `0px 372px 0px`. Measured at a
 * 390px viewport: the inline form claimed a 56px sidebar that no longer existed,
 * and the workbench was laid out 64px from the left with 302px of width instead
 * of filling the 372px centre column.
 *
 * @param {HTMLElement} frame - host frame element.
 * @returns {{sidebar: number, rightbarTrack: number}} measured tracks.
 */
function readHostColumns(frame) {
  const computed = typeof getComputedStyle === 'function' ? getComputedStyle(frame) : null
  const parsed = parseGridColumns(computed ? computed.gridTemplateColumns : '')
    || parseGridColumns(frame.style ? frame.style.gridTemplateColumns : '')
  if (parsed) return parsed
  // Fallback: measure the real columns when neither value is in a form the
  // parser recognises.
  const children = frame.children
  const sidebar = children.length > 0 ? children[0].getBoundingClientRect().width : 0
  const rightbar = children.length > 2 ? children[children.length - 1].getBoundingClientRect().width : 0
  return { sidebar: Math.max(0, sidebar), rightbarTrack: Math.max(0, rightbar) }
}

/**
 * Read the viewport width that decides the form.
 * The predicate that consumes it is pure (`isMobileForm`); this is the single
 * place the client touches the live viewport, so the form switch cannot drift
 * into a scattered `window.innerWidth` read.
 * @returns {number} viewport width in px, or 0 when unavailable.
 */
function readViewportWidth() {
  if (typeof window === 'undefined') return 0
  const width = Number(window.innerWidth)
  return Number.isFinite(width) && width > 0 ? width : 0
}

/**
 * Whether the centre column already carries a reservation that is not ours.
 * Two split engines fighting over one column produce a broken frame, so the
 * workbench yields instead of overwriting. Our own reservation is recognised by
 * its marker attribute, otherwise re-measuring mid-session would read our own
 * padding as a foreign claim and the workbench could never resume.
 * @param {HTMLElement} center - centre column.
 * @returns {boolean} true when another owner is present.
 */
function centerIsClaimed(center) {
  if (center.getAttribute && center.getAttribute(SQUEEZE_ATTR) === 'true') return false
  const paddingLeft = Number.parseFloat(center.style.paddingLeft || '0')
  return Number.isFinite(paddingLeft) && paddingLeft > 0
}

/**
 * Reserve the workbench's space inside the centre column and narrow the
 * conversation content to the leftover chat column.
 * `box-sizing: border-box` is mandatory: under content-box the padding would sit
 * outside the grid track and push content under the right column.
 * @param {HTMLElement} center - centre column.
 * @param {object} geometry - resolved geometry from computeGeometry.
 * @returns {object} snapshot for restoreSqueeze.
 */
function applySqueeze(center, geometry) {
  const snapshot = {
    paddingLeft: center.style.paddingLeft,
    boxSizing: center.style.boxSizing,
    chatContent: center.style.getPropertyValue(CHAT_CONTENT_VAR),
  }
  center.setAttribute(SQUEEZE_ATTR, 'true')
  center.style.boxSizing = 'border-box'
  // The mobile form already owns the whole centre column, so there is no
  // conversation column to reserve space from: the workbench fills the column
  // edge to edge and the padding would only be written to be ignored.
  if (geometry.mobile !== true) {
    center.style.paddingLeft = geometry.workbenchW + 'px'
  }
  // With the chat column collapsed there is no conversation column left to size,
  // so the override is removed rather than pinned to a meaningless width.
  if (geometry.chatW > 0) {
    center.style.setProperty(CHAT_CONTENT_VAR, chatContentWidth(geometry.chatW) + 'px')
  } else {
    center.style.removeProperty(CHAT_CONTENT_VAR)
  }
  return snapshot
}

/**
 * Undo applySqueeze exactly, leaving no trace in the host DOM.
 * @param {HTMLElement} center - centre column.
 * @param {object} snapshot - value returned by applySqueeze.
 */
function restoreSqueeze(center, snapshot) {
  center.removeAttribute(SQUEEZE_ATTR)
  if (!snapshot) return
  center.style.paddingLeft = snapshot.paddingLeft
  center.style.boxSizing = snapshot.boxSizing
  if (snapshot.chatContent) center.style.setProperty(CHAT_CONTENT_VAR, snapshot.chatContent)
  else center.style.removeProperty(CHAT_CONTENT_VAR)
}
