import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// #44 双端多级缩进: the desktop board (editor.ts/styles.css) and the mobile PWA (app.js/app.css) both
// consume the optional `CardParticipant.depth` from the T0 contract. Old snapshots omit it, so a
// missing value must read as level 1; levels above the cap collapse onto the deepest indent. These
// are static source/render contracts — the same seam the other front-end tests use (no DOM needed).
const editor = readFileSync(new URL('../src/editor/editor.ts', import.meta.url), 'utf8')
const editorCss = readFileSync(new URL('../src/editor/styles.css', import.meta.url), 'utf8')
const mobile = readFileSync(new URL('../src/mobile/app.js', import.meta.url), 'utf8')
const mobileCss = readFileSync(new URL('../src/mobile/app.css', import.meta.url), 'utf8')
const desktopMock = readFileSync(new URL('../../../sources/task-flow/preview/mock.js', import.meta.url), 'utf8')
const mobileMock = readFileSync(new URL('../../../sources/task-flow/preview/mobile-mock.js', import.meta.url), 'utf8')

/** Pulls the `multilevel-delegation` scenario block so its depth fixtures are provably inside it. */
function scenarioBlock(source: string): string {
  const at = source.indexOf("scenario === 'multilevel-delegation'")
  assert.ok(at >= 0, 'the multilevel-delegation preview scenario exists')
  return source.slice(at, at + 4000)
}

test('#44 desktop branch row tags depth and clamps at CAP_DESKTOP (missing depth -> level 1)', () => {
  assert.match(editor, /const CAP_DESKTOP = 3/, 'desktop caps nesting at three levels')
  assert.match(
    editor,
    /const depth = Math\.min\(participant\.depth \?\? 1, CAP_DESKTOP\)/,
    'a missing depth defaults to 1 and deeper levels clamp to the cap (depth=4 -> 3)',
  )
  assert.match(
    editor,
    /const depthClass = depth > 1 \? ` tf-branch--d\$\{depth\}` : ''/,
    'level 1 gets no indent class; level 2/3 get tf-branch--d2 / tf-branch--d3',
  )
  assert.match(editor, /class="tf-branch\$\{depthClass\}\$\{participant\.isActiveFocus/, 'the depth class is applied to the branch row')
  assert.match(editor, /data-depth="\$\{depth\}"/, 'the rendered branch row exposes the clamped depth')
  // PlainText contract: names/activity stay escaped, never injected as markup.
  assert.match(editor, /escapeHtml\(participant\.botName\)/, 'branch name stays escaped plain text')
})

test('#44 desktop CSS: second level on indents 15px/level with a soft guide line, capped and non-shrinking', () => {
  assert.match(editorCss, /\.tf-branch--d2 \{\s*--tf-depth: 2;/)
  assert.match(editorCss, /\.tf-branch--d3 \{\s*--tf-depth: 3;/)
  assert.match(
    editorCss,
    /\.tf-branch--d2,\s*\.tf-branch--d3 \{\s*margin-left: calc\(\(min\(var\(--tf-depth\), 3\) - 1\) \* 15px\);/,
    'indent is (min(depth,3) - 1) * 15px, so level 1 keeps the flat layout and the cap holds',
  )
  assert.match(
    editorCss,
    /\.tf-branch--d2::before,\s*\.tf-branch--d3::before \{[\s\S]*?width: 2px;[\s\S]*?background: var\(--tf-guide-line\);/,
    'deeper rows draw a 2px soft guide line on the left',
  )
  assert.match(editorCss, /:root \{\s*--tf-guide-line: color-mix\(in srgb, var\(--tf-line-static\) 36%, transparent\);/, 'light guide line is a soft mix, never pure black/white')
  assert.match(editorCss, /html\.dark \{\s*--tf-guide-line: color-mix\(in srgb, var\(--tf-line-static\) 52%, transparent\);/, 'dark guide line gets its own soft mixing level')
  assert.match(editorCss, /\.tf-branch \{\s*position: relative;\s*min-width: 0;/, 'the indented branch can shrink inside the five-lane grid')
  assert.match(editorCss, /\.tf-branch__row \{[\s\S]*?min-width: 0;/, 'the row keeps min-width:0 so the status badge and Worker pill are never squeezed')
})

test('#44 mobile bot row tags depth and clamps at CAP_MOBILE (missing depth -> level 1)', () => {
  assert.match(mobile, /const CAP_MOBILE = 3/, 'mobile caps nesting at three levels')
  assert.match(
    mobile,
    /const depth = Math\.min\(participant\.depth \?\? 1, CAP_MOBILE\)/,
    'a missing depth defaults to 1 and deeper levels clamp to the cap (depth=4 -> 3)',
  )
  assert.match(
    mobile,
    /const depthClass = depth > 1 \? ` tf-m-depth-\$\{depth\}` : ''/,
    'level 1 gets no indent class; level 2/3 get tf-m-depth-2 / tf-m-depth-3',
  )
  assert.match(mobile, /class="bot-branch\$\{depthClass\}" data-depth="\$\{depth\}"/, 'the rendered bot row carries the depth class and data-depth')
  // PlainText contract: bot names stay escaped.
  assert.match(mobile, /esc\(participant\.botName \|\| '下游 Bot'\)/, 'bot name stays escaped plain text')
})

test('#44 mobile CSS: second level on indents 12px/level with a soft guide line, 44px hot area intact', () => {
  assert.match(mobileCss, /\.tf-m-depth-2 \{\s*--tf-depth: 2;/)
  assert.match(mobileCss, /\.tf-m-depth-3 \{\s*--tf-depth: 3;/)
  assert.match(
    mobileCss,
    /\.tf-m-depth-2,\s*\.tf-m-depth-3 \{\s*margin-left: calc\(\(min\(var\(--tf-depth\), 3\) - 1\) \* 12px\);/,
    'indent is (min(depth,3) - 1) * 12px so a runaway chain never overflows 390px',
  )
  assert.match(
    mobileCss,
    /\.tf-m-depth-2::before,\s*\.tf-m-depth-3::before \{[\s\S]*?width: 1\.5px;[\s\S]*?background: var\(--tf-guide-line\);/,
    'deeper rows draw a soft 1.5px guide line on the left',
  )
  assert.match(mobileCss, /\.bot-branch \{\s*position: relative;\s*min-width: 0;/, 'the indented bot branch can shrink inside the card')
  assert.match(mobileCss, /\.bot-row \{[\s\S]*?min-height: 44px;/, 'the >=44px touch target is preserved on indented rows')
})

test('#44 preview mocks ship a Root->L1->L2->L3 fixture exercising depth 1/2/3/4 (4 clamps to 3)', () => {
  for (const [label, source] of [
    ['desktop mock.js', desktopMock],
    ['mobile mobile-mock.js', mobileMock],
  ] as const) {
    const block = scenarioBlock(source)
    assert.match(block, /depth: 1\b/, `${label} has a level-1 participant`)
    assert.match(block, /depth: 2\b/, `${label} has a level-2 participant`)
    assert.match(block, /depth: 3\b/, `${label} has a level-3 participant`)
    assert.match(block, /depth: 4\b/, `${label} has a level-4 participant to prove the cap renders it as 3`)
    assert.match(block, /封顶/, `${label} documents that depth 4 renders as level 3`)
  }
})
