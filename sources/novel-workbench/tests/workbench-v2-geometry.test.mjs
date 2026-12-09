// V2 pure-layer contract: workbench geometry, host parsing, and workspace gating.
// These functions decide whether the workbench may take over the shell and how
// wide every region becomes, so they are tested directly rather than by source
// pattern matching. Expectations come from the workbench layout constants and
// the geometry contract asserted below.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const CLIENT_DIR = new URL('../client/', import.meta.url)

async function loadPureLayer() {
  const sources = await Promise.all(
    ['constants.js', 'dom-anchor.js', 'gating.js'].map((name) => readFile(new URL(name, CLIENT_DIR), 'utf8')),
  )
  // The client ships as ordered fragments concatenated into one factory scope;
  // evaluating them the same way exercises the real shipped declarations.
  const factory = new Function(
    sources.join('\n') +
      '\nreturn { computeGeometry, isMobileForm, parseGridColumns, chatContentWidth, isWithinWorkspace, decideActivation, centerIsClaimed, applySqueeze, restoreSqueeze, readHostColumns }\n',
  )
  return factory()
}

const pure = await loadPureLayer()

/** Minimal stand-in for a centre-column element: only the surface the squeeze touches. */
function fakeElement(initial = {}) {
  const properties = new Map()
  return {
    style: {
      paddingLeft: initial.paddingLeft || '',
      boxSizing: initial.boxSizing || '',
      getPropertyValue: (name) => properties.get(name) || '',
      setProperty: (name, value) => { properties.set(name, value) },
      removeProperty: (name) => { properties.delete(name) },
    },
    attributes: new Map(),
    setAttribute(name, value) { this.attributes.set(name, value) },
    removeAttribute(name) { this.attributes.delete(name) },
  }
}

test('V2 geometry matches the spec size table', () => {
  const cases = [
    { frameWidth: 1440, sidebar: 280, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false,
      center: 1160, chatW: 460, workbenchW: 700, main: 700, engage: true },
    { frameWidth: 1280, sidebar: 280, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false,
      center: 1000, chatW: 460, workbenchW: 540, main: 540, engage: true },
    { frameWidth: 1100, sidebar: 280, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false,
      center: 820, chatW: 400, workbenchW: 420, main: 420, engage: true },
    { frameWidth: 1440, sidebar: 280, rightbarTrack: 0, chatWidth: 460, chatCollapsed: true,
      center: 1160, chatW: 0, workbenchW: 1160, main: 1160, engage: true },
  ]
  for (const expected of cases) {
    const actual = pure.computeGeometry(expected)
    for (const key of ['center', 'chatW', 'workbenchW', 'main', 'engage']) {
      assert.equal(actual[key], expected[key], `${expected.frameWidth}px/${key}`)
    }
  }
})

test('V2 geometry concedes chat width before the main floor', () => {
  // A right column track shrinks the centre: chat must yield, main must survive.
  const withRightbar = pure.computeGeometry({ frameWidth: 1440, sidebar: 280, rightbarTrack: 340, chatWidth: 460, chatCollapsed: false })
  assert.equal(withRightbar.center, 820)
  assert.equal(withRightbar.chatW, 400)
  assert.equal(withRightbar.main, 420)
  // Chat yields to its own minimum wherever that minimum still fits: the writer's
  // saved width is a preference for a roomy centre, not a claim on a cramped one.
  const cramped = pure.computeGeometry({ frameWidth: 1060, sidebar: 280, rightbarTrack: 0, chatWidth: 640, chatCollapsed: false })
  assert.equal(cramped.chatW, 360)
  assert.equal(cramped.workbenchW, 420)
  // Below both floors together the main region is the one that is protected: the
  // chat column takes the remainder, so the workbench always keeps MAIN_FLOOR.
  const tight = pure.computeGeometry({ frameWidth: 1011, sidebar: 280, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false })
  assert.equal(tight.center, 731)
  assert.equal(tight.chatW, 311)
  assert.equal(tight.workbenchW, 420)
})

test('V2 geometry engages wherever the two floors still fit', () => {
  // 980px window -> 700px centre, the exact width of both floors together.
  assert.equal(pure.computeGeometry({ frameWidth: 900, sidebar: 280, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false }).engage, false)
  assert.equal(pure.computeGeometry({ frameWidth: 980, sidebar: 280, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false }).engage, true)
  // Regression, measured on the live shell: a 1024px window keeps the full sidebar
  // (the host collapses it below 1024), leaving a 744px centre, and an 1838px window
  // with the right panel open leaves 731px. Both used to be refused, which is what
  // made the workbench impossible to expand on a remote or scaled-up display.
  const narrowWindow = pure.computeGeometry({ frameWidth: 1024, sidebar: 280, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false })
  assert.equal(narrowWindow.center, 744)
  assert.equal(narrowWindow.engage, true)
  const rightPanelOpen = pure.computeGeometry({ frameWidth: 1838, sidebar: 280, rightbarTrack: 827, chatWidth: 460, chatCollapsed: false })
  assert.equal(rightPanelOpen.center, 731)
  assert.equal(rightPanelOpen.engage, true)
  // Malformed input degrades to a safe non-engaging geometry instead of NaN.
  const garbage = pure.computeGeometry({ frameWidth: undefined, sidebar: null, rightbarTrack: undefined, chatWidth: 'wide', chatCollapsed: false })
  assert.equal(garbage.engage, false)
  assert.equal(garbage.main, 0)
})

test('V2 geometry hands the whole centre column to the mobile form', () => {
  // Measured on the live shell: a 390px viewport collapses the host sidebar to a
  // 56px rail, leaving a 334px centre — less than half the desktop threshold, so
  // dividing it between workbench and conversation cannot work.
  const phone = pure.computeGeometry({ viewportWidth: 390, frameWidth: 390, sidebar: 56, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false })
  assert.equal(phone.center, 334)
  assert.equal(phone.mobile, true)
  assert.equal(phone.engage, true)
  assert.equal(phone.chatW, 0)
  assert.equal(phone.workbenchW, 334)
  assert.equal(phone.main, 334)
  // The host keeps its right-hand panel open across sessions; on a phone it must
  // take nothing away from the workbench's claim on the centre column.
  const withRightbar = pure.computeGeometry({ viewportWidth: 430, frameWidth: 430, sidebar: 56, rightbarTrack: 120, chatWidth: 460, chatCollapsed: false })
  assert.equal(withRightbar.mobile, true)
  assert.equal(withRightbar.center, 254)
  assert.equal(withRightbar.engage, true)
  assert.equal(withRightbar.main, 254)
})

test('V2 the mobile form owns every viewport up to the theme breakpoint', () => {
  // The threshold is the host theme's own mobile breakpoint (900px), not a value
  // derived from the workbench's floors. It used to be CENTER_ENGAGE_MIN + 56 = 756,
  // which only answered "where does the split stop fitting" — so a tablet at 834px
  // still got the split, 404px per column, while the theme around it had already
  // switched to its mobile layout. The two panes now never share the screen there.
  const lastMobile = pure.computeGeometry({ viewportWidth: 900, frameWidth: 900, sidebar: 0, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false })
  assert.equal(lastMobile.mobile, true)
  assert.equal(lastMobile.chatW, 0)
  assert.equal(lastMobile.workbenchW, 900)
  assert.equal(lastMobile.main, 900)
  assert.equal(lastMobile.engage, true)
  // A tablet in landscape that used to get a 404px-per-column split.
  const tablet = pure.computeGeometry({ viewportWidth: 834, frameWidth: 834, sidebar: 0, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false })
  assert.equal(tablet.mobile, true, '834px is one pane, not two 404px columns')
  assert.equal(tablet.workbenchW, 834)
  // One pixel wider the desktop split takes over and the mobile form is gone.
  const firstDesktop = pure.computeGeometry({ viewportWidth: 901, frameWidth: 901, sidebar: 56, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false })
  assert.equal(firstDesktop.mobile, false)
  assert.equal(firstDesktop.engage, true)
  assert.equal(firstDesktop.center, 845)
  assert.equal(firstDesktop.chatW, 425)
  assert.equal(firstDesktop.workbenchW, 420)
})

test('V2 the mobile form never claims a viewport it cannot measure', () => {
  // A missing or unusable viewport reading must not turn every caller into the
  // mobile form: the desktop size table above is driven by frameWidth alone.
  assert.equal(pure.isMobileForm(undefined), false)
  assert.equal(pure.isMobileForm(null), false)
  assert.equal(pure.isMobileForm(0), false)
  assert.equal(pure.isMobileForm(-1), false)
  assert.equal(pure.isMobileForm('wide'), false)
  assert.equal(pure.isMobileForm(390), true)
  assert.equal(pure.isMobileForm(834), true)
  assert.equal(pure.isMobileForm(900), true)
  assert.equal(pure.isMobileForm(901), false)
})

test('V2 parses the host inline grid tracks', () => {
  assert.deepEqual(pure.parseGridColumns('280px minmax(0, 1fr) 0px'), { sidebar: 280, rightbarTrack: 0 })
  assert.deepEqual(pure.parseGridColumns('56px minmax(0, 1fr) 468px'), { sidebar: 56, rightbarTrack: 468 })
  assert.equal(pure.parseGridColumns('minmax(0, 1fr)'), null)
  assert.equal(pure.parseGridColumns(''), null)
  assert.equal(pure.parseGridColumns(undefined), null)
})

test('V2 chat content width stays legible in a narrow column', () => {
  assert.equal(pure.chatContentWidth(460), 428)
  assert.equal(pure.chatContentWidth(360), 328)
  assert.equal(pure.chatContentWidth(200), 280)
})

test('V2 squeeze reserves the centre column and restores it exactly', () => {
  const center = fakeElement()
  const geometry = pure.computeGeometry({ frameWidth: 1440, sidebar: 280, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false })
  const snapshot = pure.applySqueeze(center, geometry)
  assert.equal(center.attributes.get('data-dn-squeeze'), 'true')
  assert.equal(center.style.boxSizing, 'border-box')
  assert.equal(center.style.paddingLeft, '700px')
  assert.equal(center.style.getPropertyValue('--dn-chat-content-width'), '428px')

  pure.restoreSqueeze(center, snapshot)
  assert.equal(center.attributes.has('data-dn-squeeze'), false)
  assert.equal(center.style.paddingLeft, '')
  assert.equal(center.style.boxSizing, '')
  assert.equal(center.style.getPropertyValue('--dn-chat-content-width'), '')
})

test('V2 squeeze leaves the centre column alone under the mobile form', () => {
  // The mobile form already owns the whole centre column, so there is no
  // conversation column to reserve space from. Measured at a 390px viewport: a
  // 334px padding-left and no padding at all render the identical workbench, and
  // the conversation column measures 0px wide either way — so the reservation is
  // dropped rather than written and then ignored.
  const center = fakeElement()
  const geometry = pure.computeGeometry({ viewportWidth: 390, frameWidth: 390, sidebar: 56, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false })
  assert.equal(geometry.mobile, true)
  const snapshot = pure.applySqueeze(center, geometry)
  assert.equal(center.style.paddingLeft, '')
  assert.equal(center.style.getPropertyValue('--dn-chat-content-width'), '')
  // It still marks the column as ours: the yield check reads that marker, and
  // without it a mobile-form workbench would refuse to resume after a re-measure.
  assert.equal(center.attributes.get('data-dn-squeeze'), 'true')

  pure.restoreSqueeze(center, snapshot)
  assert.equal(center.attributes.has('data-dn-squeeze'), false)
  assert.equal(center.style.paddingLeft, '')
})

test('V2 host columns are read from the solved grid, not the inline attribute', () => {
  // The theme rewrites the frame's track list for narrow viewports and leaves the
  // inline list in place. Measured at a 390px viewport: the attribute still said
  // `56px minmax(0px, 1fr) minmax(0px, 0px)` while the frame solved to
  // `0px 372px 0px`, so reading the attribute laid the workbench out 64px from the
  // left with 302px of width instead of filling the 372px centre column.
  const frame = fakeElement()
  frame.style.gridTemplateColumns = '56px minmax(0px, 1fr) minmax(0px, 0px)'
  const saved = globalThis.getComputedStyle
  globalThis.getComputedStyle = () => ({ gridTemplateColumns: '0px 372px 0px' })
  try {
    const columns = pure.readHostColumns(frame)
    assert.equal(columns.sidebar, 0, 'the collapsed rail is a 0px track')
    assert.equal(columns.rightbarTrack, 0)
  } finally {
    if (saved === undefined) delete globalThis.getComputedStyle
    else globalThis.getComputedStyle = saved
  }
})

test('V2 squeeze preserves whatever the centre column already had', () => {
  const center = fakeElement({ paddingLeft: '12px', boxSizing: 'content-box' })
  const geometry = pure.computeGeometry({ frameWidth: 1440, sidebar: 280, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false })
  const snapshot = pure.applySqueeze(center, geometry)
  pure.restoreSqueeze(center, snapshot)
  assert.equal(center.style.paddingLeft, '12px')
  assert.equal(center.style.boxSizing, 'content-box')
})

test('V2 squeeze drops the content override when chat is collapsed', () => {
  const center = fakeElement()
  const geometry = pure.computeGeometry({ frameWidth: 1440, sidebar: 280, rightbarTrack: 0, chatWidth: 460, chatCollapsed: true })
  pure.applySqueeze(center, geometry)
  assert.equal(center.style.paddingLeft, '1160px')
  assert.equal(center.style.getPropertyValue('--dn-chat-content-width'), '')
})

test('V2 activates only inside the Novel Workbench workspace', () => {
  const root = '/tmp/novel-works'
  assert.equal(pure.isWithinWorkspace(root, root), true)
  assert.equal(pure.isWithinWorkspace(root + '/works/01_x', root), true)
  assert.equal(pure.isWithinWorkspace(root + '/', root), true)
  assert.equal(pure.isWithinWorkspace('/tmp/other-workspace', root), false)
  assert.equal(pure.isWithinWorkspace('/tmp/novel-works-Other', root), false)
  assert.equal(pure.isWithinWorkspace(undefined, root), false)
  assert.equal(pure.isWithinWorkspace(root, undefined), false)
})

test('V2 decision reports the blocking reason and never activates on missing anchors', () => {
  const geometry = pure.computeGeometry({ frameWidth: 1440, sidebar: 280, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false })
  const base = { cwd: '/tmp/novel-works/works/01_x', root: '/tmp/novel-works', geometry, anchorsAvailable: true, yielded: false, worktableOpen: true }
  assert.deepEqual(pure.decideActivation(base), { active: true, reason: 'active' })
  assert.equal(pure.decideActivation({ ...base, anchorsAvailable: false }).reason, 'host-anchors-missing')
  assert.equal(pure.decideActivation({ ...base, yielded: true }).reason, 'center-claimed')
  assert.equal(pure.decideActivation({ ...base, worktableOpen: false }).reason, 'collapsed')
  assert.equal(pure.decideActivation({ ...base, cwd: '/tmp/other-workspace' }).reason, 'other-workspace')
  assert.equal(
    pure.decideActivation({ ...base, geometry: pure.computeGeometry({ frameWidth: 900, sidebar: 280, rightbarTrack: 0, chatWidth: 460, chatCollapsed: false }) }).reason,
    'center-too-narrow',
  )
  // A session with no recorded cwd must not be treated as belonging to the workspace.
  assert.equal(pure.decideActivation({ ...base, cwd: undefined }).active, false)
})

test('V2 yields to a foreign reservation but recognises its own', () => {
  assert.equal(pure.centerIsClaimed({ style: { paddingLeft: '420px' }, getAttribute: () => null }), true)
  assert.equal(pure.centerIsClaimed({ style: { paddingLeft: '' }, getAttribute: () => null }), false)
  assert.equal(pure.centerIsClaimed({ style: { paddingLeft: '0px' }, getAttribute: () => null }), false)
  // Our own reservation must not read as a foreign claim, or the workbench could
  // never resume after a re-measure.
  assert.equal(pure.centerIsClaimed({ style: { paddingLeft: '700px' }, getAttribute: (name) => (name === 'data-dn-squeeze' ? 'true' : null) }), false)
})
