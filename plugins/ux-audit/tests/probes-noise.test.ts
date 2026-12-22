/**
 * The pure decision halves of the DOM probes' noise reduction: the screen-reader-only predicate,
 * the overlap click-steal classifier, the console teardown filter, the focus-walk early-stop and
 * modal-cycle exemption, and the touch-target size option. None of these need a browser.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ConsoleEvent } from '../src/core/driver.ts'
import type { OverlapCandidate } from '../src/core/probes.ts'
import {
  classifyOverlapPair,
  consoleEventIsNoise,
  consoleFindings,
  detectTrap,
  isLegalModalFocusCycle,
  isScreenReaderOnly,
  runTouchTargetProbe,
  shouldStopFocusWalk,
} from '../src/core/probes.ts'

/** A default overlap candidate: two static siblings, one covering the other's centre. */
function candidate(overrides: Partial<OverlapCandidate> = {}): OverlapCandidate {
  return {
    a: '#a',
    b: '#b',
    ratio: 0.9,
    aPointerEventsNone: false,
    bPointerEventsNone: false,
    aHidden: false,
    bHidden: false,
    aBackgroundLocked: false,
    bBackgroundLocked: false,
    aPosition: 'static',
    bPosition: 'static',
    aInScrollable: false,
    bInScrollable: false,
    smaller: 'a',
    topAtSmallerCenter: 'b',
    ...overrides,
  }
}

test('sr-only: a clipped rect(0,0,0,0) element is screen-reader-only', () => {
  assert.equal(
    isScreenReaderOnly({ clip: 'rect(0px, 0px, 0px, 0px)', clipPath: 'none', position: 'static', width: 100, height: 20, left: 0, top: 0 }),
    true,
  )
})

test('sr-only: a clip-path element is screen-reader-only', () => {
  assert.equal(
    isScreenReaderOnly({ clip: 'auto', clipPath: 'inset(50%)', position: 'static', width: 100, height: 20, left: 0, top: 0 }),
    true,
  )
})

test('sr-only: an absolutely-positioned 1px box is screen-reader-only', () => {
  assert.equal(
    isScreenReaderOnly({ clip: 'auto', clipPath: 'none', position: 'absolute', width: 1, height: 1, left: 0, top: 0 }),
    true,
  )
})

test('sr-only: an element parked far off-screen is screen-reader-only', () => {
  assert.equal(
    isScreenReaderOnly({ clip: 'auto', clipPath: 'none', position: 'absolute', width: 100, height: 20, left: -9999, top: 0 }),
    true,
  )
})

test('sr-only: a normal visible element is not screen-reader-only', () => {
  assert.equal(
    isScreenReaderOnly({ clip: 'auto', clipPath: 'none', position: 'static', width: 100, height: 20, left: 0, top: 0 }),
    false,
  )
})

test('overlap: an occluding sibling on top of the smaller control is a click-steal', () => {
  const verdict = classifyOverlapPair(candidate())
  assert.equal(verdict.report, true)
  if (verdict.report !== true) return
  assert.equal(verdict.occluded, '#a')
  assert.equal(verdict.occludedBy, '#b')
})

test('overlap: a transparent absolute hotspot over a sibling is reported with who occludes', () => {
  // The hotspot paints nothing but still owns the click; the sibling's own centre is covered.
  const verdict = classifyOverlapPair(candidate({ smaller: 'a', topAtSmallerCenter: 'b', bPosition: 'absolute' }))
  assert.equal(verdict.report, true)
  if (verdict.report !== true) return
  assert.equal(verdict.occludedBy, '#b')
})

test('overlap: pointer-events:none cannot steal a click', () => {
  assert.equal(classifyOverlapPair(candidate({ bPointerEventsNone: true })).report, false)
})

test('overlap: aria-hidden/inert elements do not participate', () => {
  assert.equal(classifyOverlapPair(candidate({ aHidden: true })).report, false)
})

test('overlap: a background layer locked by a modal is excluded', () => {
  assert.equal(classifyOverlapPair(candidate({ bBackgroundLocked: true })).report, false)
})

test('overlap: a third element covering both is excluded', () => {
  assert.equal(classifyOverlapPair(candidate({ topAtSmallerCenter: 'other' })).report, false)
})

test('overlap: the smaller element winning its own centre is reachable, not stolen', () => {
  assert.equal(classifyOverlapPair(candidate({ topAtSmallerCenter: 'a' })).report, false)
})

test('overlap: a fixed header over scrollable content is the normal intermediate state', () => {
  const fixed = candidate({ smaller: 'a', topAtSmallerCenter: 'b', bPosition: 'fixed', aInScrollable: true })
  assert.equal(classifyOverlapPair(fixed).report, false)
})

test('overlap: a sticky element over non-scrolling content is still a real steal', () => {
  const sticky = candidate({ smaller: 'a', topAtSmallerCenter: 'b', bPosition: 'sticky', aInScrollable: false })
  assert.equal(classifyOverlapPair(sticky).report, true)
})

test('console: a blob:/data: net::ERR_ABORTED is teardown noise', () => {
  assert.equal(consoleEventIsNoise({ kind: 'requestfailed', text: 'net::ERR_ABORTED', url: 'blob:https://example.test/abc' }), true)
  assert.equal(consoleEventIsNoise({ kind: 'requestfailed', text: 'net::ERR_ABORTED', url: 'data:text/html;base64,AAAA' }), true)
})

test('console: a real resource failure is kept', () => {
  assert.equal(consoleEventIsNoise({ kind: 'requestfailed', text: 'net::ERR_ABORTED', url: 'https://example.test/app.js' }), false)
  assert.equal(consoleEventIsNoise({ kind: 'requestfailed', text: 'net::ERR_FAILED', url: 'https://example.test/missing.js' }), false)
})

test('consoleFindings drops blob:/data: aborts but keeps real failures', () => {
  const events: ConsoleEvent[] = [
    { kind: 'requestfailed', text: 'net::ERR_ABORTED', url: 'blob:https://example.test/1' },
    { kind: 'requestfailed', text: 'net::ERR_ABORTED', url: 'data:application/octet-stream,AA' },
    { kind: 'requestfailed', text: 'net::ERR_FAILED', url: 'https://example.test/broken.js' },
    { kind: 'error', text: 'Failed to load resource: 404', url: 'https://example.test/api' },
  ]
  const findings = consoleFindings(events)
  assert.equal(findings.length, 2, 'the two real failures remain')
  assert.ok(findings.every((finding) => {
    const url = String(finding.detail.url)
    return !url.startsWith('blob:') && !url.startsWith('data:')
  }))
})

test('focus: the walk stops as soon as a visited element recurs', () => {
  assert.equal(shouldStopFocusWalk([], 'a'), false)
  assert.equal(shouldStopFocusWalk(['a'], 'a'), true, 'a repeat means the ring has cycled')
  assert.equal(shouldStopFocusWalk(['a'], 'BODY'), false, 'BODY after a control is a normal wrap')
  assert.equal(shouldStopFocusWalk(['a', 'BODY'], 'a'), true, 'the control after BODY repeats')
  assert.equal(shouldStopFocusWalk(['a'], ''), false)
  assert.equal(shouldStopFocusWalk(['a', ''], ''), true, 'two empty reads in a row stop the walk')
})

test('focus: a legitimate cycle inside an open modal is not a keyboard trap', () => {
  assert.equal(isLegalModalFocusCycle(true, true), true)
  assert.equal(isLegalModalFocusCycle(true, false), false, 'a trap outside the modal is still a defect')
  assert.equal(isLegalModalFocusCycle(false, true), false, 'no modal means a real trap')
})

test('focus: the early-stop sequence still detects a single-element trap', () => {
  // With early stop the walk yields ['a','a'] instead of many repeats; the trap test must still see it.
  assert.deepEqual(detectTrap(['a', 'a'], 3), { selector: 'a', cycle: 1, focusable: 3 })
  assert.equal(detectTrap(['a', 'b'], 3), undefined, 'a proper two-control cycle is not a trap')
})

/** A fake page that returns one button of the given size to the touch-target script. */
function touchTargetPage(width: number, height: number) {
  const button = {
    tagName: 'BUTTON',
    textContent: 'Go',
    style: {},
    getAttribute: () => null,
    getBoundingClientRect: () => ({ x: 0, y: 0, width, height, top: 0, left: 0, right: width, bottom: height }),
  }
  const page = {
    async evaluate(script: (arg: unknown) => unknown, arg: unknown) {
      const globals = globalThis as unknown as { document?: unknown; getComputedStyle?: unknown }
      const previous = { document: globals.document, getComputedStyle: globals.getComputedStyle }
      globals.document = { querySelectorAll: () => [button] }
      globals.getComputedStyle = () => ({ visibility: 'visible', display: 'inline-block', opacity: '1' })
      try {
        return await script(arg)
      } finally {
        globals.document = previous.document
        globals.getComputedStyle = previous.getComputedStyle
      }
    },
  }
  return page as unknown as Parameters<typeof runTouchTargetProbe>[0]
}

test('touch-target: the 44px default flags a 40px control', async () => {
  const report = await runTouchTargetProbe(touchTargetPage(40, 40))
  assert.equal(report.findings.length, 1)
  assert.equal(report.findings[0]?.detail.min, 44)
})

test('touch-target: minTouchTargetCssPx overrides the default', async () => {
  const strict = await runTouchTargetProbe(touchTargetPage(40, 40), { minTouchTargetCssPx: 48 })
  assert.equal(strict.findings.length, 1)
  assert.equal(strict.findings[0]?.detail.min, 48)

  const loose = await runTouchTargetProbe(touchTargetPage(40, 40), { minTouchTargetCssPx: 32 })
  assert.equal(loose.findings.length, 0, 'a 40px control passes a 32px minimum')
})
