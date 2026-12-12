// V3 styling contract: the classes the workbench renders must actually be styled.
//
// This exists because an unstyled flex child silently collapses a pane to 0px
// height: the DOM is present, the tree is built, and the screen is blank. Unit
// tests on the pure engine cannot see it, so the rendered class names are checked
// against the stylesheet here.

import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'


const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')

async function readSource(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true })
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => resolve(entry.parentPath, entry.name))
  const sources = await Promise.all(files.map((file) => readFile(file, 'utf8')))
  return sources.join('\n')
}

const source = await readSource(CLIENT_DIR)
const styles = await readFile(resolve(CLIENT_DIR, 'styles.js'), 'utf8')
const volumesSource = await readFile(resolve(CLIENT_DIR, 'views/volumes.js'), 'utf8')
// The built bundle, which carries the generated Tailwind sheet inlined by build.mjs.
// The source fragments still hold the placeholder, so the sheet is only readable here.
const BUNDLE = readFileSync(resolve(REPO_ROOT, '../../plugins/novel-workbench/runtime/server/dist/workbench-standalone.js'), 'utf8')

test('V3 every class the 卷与章 stage renders carries a stylesheet rule', () => {
  // The same failure the canvas had, on the page that replaced it: the stage is a
  // flex child, so an unstyled .dn-volumes-stage collapses the whole page to 0px
  // and the DOM looks complete while the screen is blank. The timeline markers are
  // absolutely positioned by inline `left`, so without a `position: relative` axis
  // they all stack in the corner instead.
  // The stage's own vocabulary has migrated to Tailwind, so what remains here is the
  // part with no frame to copy — the delete-confirm dialog and the continuity panel
  // body. The Tailwind half is covered by "a migrated stage renders only classes the
  // Tailwind build generated" below; this half still has to resolve in styles.js.
  const classes = new Set()
  for (const match of volumesSource.matchAll(/'dn-([a-z][a-z0-9-]*)/g)) {
    classes.add('dn-' + match[1])
  }
  assert.ok(classes.size > 5, 'the stage renders a real set of classes')
  for (const className of classes) {
    assert.ok(
      new RegExp('\\.' + className + '[\\s,{:.]').test(styles),
      'the stylesheet must define .' + className,
    )
  }
})

// The layout spine shared by the stages that still render: if any of these loses
// its rule the pane has no height and renders nothing, even though the React tree
// is complete.
test('V3 every colour role is declared in both palettes and stays theme-fillable', () => {
  // The workbench owns its structure and declares every value it paints with as a
  // role. A host theme fills a role by setting `--novel-workbench-theme-<role>`; the workbench's
  // own value is the fallback, so it still renders standalone. Two palettes, because
  // the fallbacks differ per scheme — and the dark one is keyed to the host's own
  // `data-ds-dark-theme` attribute so the workbench flips with the window.
  const darkAt = styles.indexOf('body[data-ds-dark-theme] .dn-root')
  assert.ok(darkAt > 0, 'the dark palette needs its own block, not an inverted light one')
  const light = styles.slice(0, darkAt)
  const dark = styles.slice(darkAt, styles.indexOf('/* The root itself is included', darkAt))

  const roles = [
    'line', 'line-soft', 'line-strong', 'surface', 'surface-1', 'surface-2',
    'ink', 'ink-2', 'ink-3', 'ink-4', 'accent', 'accent-hover', 'accent-ink',
    'ok', 'warn', 'danger', 'kind-character', 'kind-location',
    'node-canon', 'node-chapter', 'node-volume', 'node-screenplay',
    'node-shot', 'node-video', 'canvas-bg', 'canvas-dot', 'wire', 'hover', 'active',
    'scrim', 'shadow-overlay', 'shadow-float',
  ]
  for (const role of roles) {
    // Both layers: the theme-fillable middle variable AND the role that reads it.
    // Collapsing them into one declaration breaks the fallback — a CSS variable is
    // substituted text, so an unsupported keyword in the default poisons every
    // `var(--dn-line)` downstream.
    for (const [palette, block] of [['light', light], ['dark', dark]]) {
      assert.match(
        block,
        new RegExp(`--dn-${role}: var\\(--novel-workbench-theme-${role}, [^)]+\\)`),
        `${role} must be declared in the ${palette} palette and fillable by a theme`,
      )
    }
  }
  // The radius ladder is a value too: a theme with a rounder language moves all of
  // the `rounded*` classes at once.
  for (const step of ['xs', 'sm', 'md', 'lg']) {
    assert.match(light, new RegExp(`--dn-radius-${step}: var\\(--novel-workbench-theme-radius-${step}, \\d+px\\)`))
  }
  // The host aliases stay out: in this deployment `--dsw-alias-brand-primary`
  // resolves to a near-white neutral, so every accent surface painted the same
  // colour as the label on it. The theme reaches the workbench through the roles
  // above, not through the host's alias layer.
  assert.doesNotMatch(styles, /var\(--dsw-alias-/)
})

test('V3 the dark palette tertiary ink clears WCAG AA on every dark surface', () => {
  // The dark block used to keep the light palette's #64748B. Measured on the
  // dark card and table-header surfaces that painted 10-11px labels, it came out
  // at 3.73:1 on #111827 and 3.18:1 on #1E2636 — below the 4.5:1 AA floor.
  const darkAt = styles.indexOf('body[data-ds-dark-theme] .dn-root')
  const dark = styles.slice(darkAt, styles.indexOf('/* The root itself is included', darkAt))
  // The dark ink-3 may route through the Orca host fallback
  // var(--orca-muted-foreground, #HEX); the regex reads the hex either way.
  const fallback = /--novel-workbench-theme-ink-3,\s*(?:var\(--orca-[a-z-]+,\s*)?(#[0-9A-Fa-f]{6})/.exec(dark)
  assert.ok(fallback, 'the dark palette must declare an ink-3 fallback')

  const luminance = (hex) => {
    const value = hex.replace('#', '')
    const channels = [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16) / 255)
    const linear = channels.map((channel) => (
      channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    ))
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
  }
  const contrast = (a, b) => {
    const [light, darkValue] = [luminance(a), luminance(b)].sort((left, right) => right - left)
    return (light + 0.05) / (darkValue + 0.05)
  }
  const ink = fallback[1]
  // The lightest surfaces the audit measured behind these labels. 5.0 is the
  // target rather than the bare 4.5 floor: 10px text needs margin.
  // The real dark surfaces this palette paints 10-11px labels on (#171717 card,
  // #262626 raised) plus the two the earlier audit measured.
  for (const surface of ['#0A0A0A', '#171717', '#262626']) {
    assert.ok(contrast(ink, surface) >= 5.0,
      `dark ink-3 ${ink} must reach 5.0:1 on ${surface}, got ${contrast(ink, surface).toFixed(2)}`)
  }
  // It must remain a step below ink-2, or the three ink levels collapse into one.
  const ink2 = /--novel-workbench-theme-ink-2,\s*(?:var\(--orca-[a-z-]+,\s*)?(#[0-9A-Fa-f]{6})/.exec(dark)
  assert.ok(ink2, 'the dark palette must declare ink-2')
  assert.ok(luminance(ink) < luminance(ink2[1]), 'ink-3 stays dimmer than ink-2')
})

test('V3 the composer entry paints no colour of its own', () => {
  // The entry is rendered into the host's composer tool row, outside .dn-root, so
  // the role layer does not reach it. Measured live: `border: 1px solid
  // var(--dn-line)` resolved to no colour, and a border with an invalid colour is
  // dropped whole — the chip had borderWidth 0px. The host theme already dresses
  // that slot as its own chip, so the rule must stay geometry-only.
  const entry = styles.slice(styles.indexOf('.dn-wb-entry {'), styles.indexOf('.dn-wb-entry-label {'))
  assert.ok(entry.length > 0, 'the composer entry needs a rule')
  assert.doesNotMatch(entry, /var\(--dn-/, 'the entry cannot read roles that only exist under .dn-root')
  assert.doesNotMatch(entry, /#[0-9a-fA-F]{3,8}/, 'and it must not import a literal colour either')
  assert.doesNotMatch(entry, /rgba?\(/, 'nor an rgba literal')
})

test('V3 the workbench respects reduced motion', () => {
  // The global reduced-motion rule must still cover the canvas subtree.
  const reduced = styles.slice(styles.indexOf('@media (prefers-reduced-motion: reduce)'))
  assert.match(reduced, /\.dn-root \*/)
})

test('V3 the square icon button cannot be shrunk by its flex row', () => {
  // `.dn-icon-btn` is drawn as a square glyph control (frame 06's red trash, the
  // panel chevrons). A fixed width is meaningless inside a flex row unless the item
  // is also forbidden to shrink: without `flex: none` the 28px box was being squeezed
  // to 25px in the narrower relation-card columns and read as an oval. Measured live
  // before and after the fix, hence the assertion on the declaration rather than on a
  // rendered box (the stylesheet test has no layout engine).
  const rule = /\.dn-icon-btn\s*\{([^}]*)\}/.exec(styles)
  assert.ok(rule, 'the base icon button rule must exist')
  assert.match(rule[1], /flex:\s*none/, 'the square control must not be flex-shrinkable')
  assert.match(rule[1], /width:\s*28px/, 'and it keeps its fixed 28px width')
  assert.match(rule[1], /height:\s*28px/, 'and its matching height, so it stays square')
})

test('V3 each entity kind colours its reference glyph from its own token', () => {
  // Frames 14/15/16 name the three glyph colours they draw: indigo for a person,
  // violet for a faction, emerald for a place. `ui.js` derives the class from the id's
  // own prefix, so a chip can only show the colour of the kind it actually points at —
  // but only if each class has a rule. A missing one leaves the chip on the neutral
  // base and silently misreports the kind.
  for (const [kind, token] of [
    ['is-character', '--dn-kind-character'],
    ['is-faction', '--dn-node-volume'],
    ['is-location', '--dn-kind-location'],
  ]) {
    const rule = new RegExp('\\.dn-entity-chip-glyph\\.' + kind + '\\s*\\{[^}]*var\\(' + token + '\\)').exec(styles)
    assert.ok(rule, 'the ' + kind + ' chip glyph must resolve ' + token)
  }
  // The kinds the frames do not draw keep the neutral base rather than borrowing a
  // colour that would claim a kind they are not.
  const base = /\.dn-entity-chip-glyph\s*\{([^}]*)\}/.exec(styles)
  assert.ok(base, 'the base chip glyph rule must exist')
  assert.match(base[1], /var\(--dn-ink-2\)/, 'an unknown kind falls back to neutral ink')
})

test('V3 the stacked card body is one full-width field per line, scoped to the card', () => {
  // The author overruled frame 06's split rule card: at their 1929px window it left
  // 法则陈述 a 548x58px box that scrolled on a two-row statement. A `cardLayout:
  // 'stacked'` body is a single full-width track, one field per line, with the label
  // above its control so the inline 8em label column cannot steal width from the box.
  const body = /\.dn-canon-collection-item\s+\.dn-chapter-meta-list\.is-stacked-rows\s*\{([^}]*)\}/.exec(styles)
  assert.ok(body, 'the stacked body grid must exist')
  assert.match(body[1], /grid-template-columns:\s*minmax\(0,\s*1fr\)/, 'and declare one full-width track')
  // Every rule for this marker must be scoped to the collection item: the plain
  // .dn-chapter-meta-list class is also the chapter-metadata grid and the nested-object
  // grid, and a bare rule would have restyled both.
  const stackedSelectors = [...styles.matchAll(/^([^{}\n]*\.dn-chapter-meta-list\.is-stacked-rows[^{}\n]*)\{/gm)]
    .map((match) => match[1])
  assert.ok(stackedSelectors.length >= 3, `the stacked body must carry its own rules, got ${stackedSelectors.length}`)
  for (const selector of stackedSelectors) {
    assert.match(selector, /\.dn-canon-collection-item[\s.:>]/, `the stacked rule is scoped to the card, got ${JSON.stringify(selector)}`)
  }

  const row = /\.dn-canon-collection-item\s+\.dn-chapter-meta-list\.is-stacked-rows\s+\.dn-chapter-meta-row\s*\{([^}]*)\}/.exec(styles)
  assert.ok(row, 'the stacked row must have a rule')
  assert.match(row[1], /flex-direction:\s*column/, 'the label sits above its control')
  const label = /\.dn-canon-collection-item\s+\.dn-chapter-meta-list\.is-stacked-rows\s+\.dn-chapter-meta-row\s+dt\s*\{([^}]*)\}/.exec(styles)
  assert.ok(label, 'the stacked label must have a rule')
  assert.match(label[1], /width:\s*auto/, 'and size to its own text, not the inline 8em slot')

  // The real rules run to 419 characters, so a fixed four-row box still clipped the
  // longest boundary. The field sizes to its value, capped so one pathological value
  // cannot push the panel off the drawer.
  const textarea = /\.dn-canon-collection-item\s+\.dn-chapter-meta-list\.is-stacked-rows\s+textarea\.dn-input\s*\{([^}]*)\}/.exec(styles)
  assert.ok(textarea, 'the stacked prose box must have a rule')
  assert.match(textarea[1], /field-sizing:\s*content/, 'and size to its own value')
  assert.match(textarea[1], /max-height:\s*260px/, 'with a cap')

  // A headless card's remove control moves to the card corner and, on a pointer device,
  // stays invisible until the card is hovered or a field focused — an always-on red
  // trash glyph on every one of ten cards is the clutter the author asked to remove.
  const remove = /\.dn-canon-item-remove\s*\{([^}]*)\}/.exec(styles)
  assert.ok(remove, 'the corner remove control must have a rule')
  assert.match(remove[1], /position:\s*absolute/, 'and be pinned to the card corner')
  const reveal = /@media\s*\(hover:\s*hover\)\s*\{([\s\S]*?)\n\}/.exec(styles)
  assert.ok(reveal, 'the hover reveal must be inside a hover-capable media query')
  assert.match(reveal[1], /\.dn-canon-item-remove\s*\{[^}]*opacity:\s*0/, 'hidden at rest')
  assert.match(reveal[1], /:hover\s*>\s*\.dn-canon-item-remove[\s\S]*?:focus-within\s*>\s*\.dn-canon-item-remove/, 'revealed on hover and on keyboard focus')
})

test('V3 a list row field is bordered at rest, as frames 06/16/20 draw it', () => {
  // The frames draw 读者承诺/别名/目标 as "a bordered multi-line box containing short
  // separate Chinese lines one per row" — each ROW is a bordered box. The input kept
  // a transparent border until hover, so a resting list read as bare text inside the
  // container instead of as the frame's row boxes.
  const rule = /\.dn-list-input\s*\{([^}]*)\}/.exec(styles)
  assert.ok(rule, 'the list input rule must exist')
  assert.match(
    rule[1],
    /border:\s*1px\s+solid\s+var\(--dn-line-soft\)/,
    'the resting input carries the frame\'s hairline box',
  )
  // Focus still promotes to the accent, which is the only state that should differ.
  const focus = /\.dn-list-input:focus\s*\{([^}]*)\}/.exec(styles)
  assert.ok(focus, 'the focus rule must exist')
  assert.match(focus[1], /var\(--dn-accent\)/, 'focus still promotes to the accent')
})

test('V3 the card-row container is declared where both entry paths can match it', () => {
  // Frame 06's three-across card row falls back to a single column below 760px. A
  // container query only matches an ANCESTOR container, and the row has two entry
  // paths: the 设定 stage and the Focus Drawer, the latter mounting CanonEntityView
  // under `.dn-focus-drawer` / `.dn-focus-body`, neither of which declares one.
  // Declaring the container on an outer column left the fallback dead in the drawer,
  // which drew three ~109px cards at its narrowest.
  const form = /\.dn-canon-form\s*\{([^}]*)\}/.exec(styles)
  assert.ok(form, 'the canon form rule must exist')
  assert.match(form[1], /container-type:\s*inline-size/, 'the form itself must be the query container')
  assert.match(form[1], /container-name:\s*dn-canon/, 'and carry the name the fallback query asks for')
  // The overview column must NOT be a second container of the same name: a query
  // resolves against the nearest ancestor, so keeping both would make the fallback
  // depend on which path rendered the cards.
  // The settings column that used to be a second candidate container is gone with the
  // overview's canon stack, so the form is now the only container of this name.
  assert.ok(!/\.dn-canon-stack\s*\{/.test(styles), 'no second container of the same name may come back')
  // And the fallback still asks for that name, or the container above is inert.
  const query = /@container\s+dn-canon\s*\(max-width:\s*760px\)\s*\{([\s\S]*?)\n\}/.exec(styles)
  assert.ok(query, 'the narrow-width fallback must still exist')
  assert.match(query[1], /\.dn-canon-card-row\s*\{\s*grid-template-columns:\s*1fr/, 'and still collapse the row to one column')
})

test('V3 the card row honours the collection\'s declared column count', () => {
  // `columns: N` is documented as "a collection's cards pack N across", but the grid
  // hardcoded `repeat(3, ...)` and the render site only tested truthiness, so the
  // documented count was decorative. The count now travels as a custom property, which
  // keeps this one rule the owner of the track list.
  const row = /\.dn-canon-card-row\s*\{([^}]*)\}/.exec(styles)
  assert.ok(row, 'the card row rule must exist')
  assert.match(
    row[1],
    /repeat\(var\(--dn-card-columns,\s*3\),\s*minmax\(0,\s*1fr\)\)/,
    'the track count comes from the declared count, defaulting to the frame\'s three',
  )
  assert.doesNotMatch(row[1], /repeat\(\s*\d+\s*,/, 'and is not hardcoded to a literal count')
})
test('V3 the 成长阶梯 table declares its columns and frees the rank digit', () => {
  // At the user's 1929x1080 with the chat column open the Focus Drawer leaves this
  // table 493px. An auto-layout table then sizes every column off its own content, and
  // 阶次 was handed 48px while its control pinned itself to 3.2em — 35px at the field's
  // 11px font. The control's own 9px side padding plus the native number spinner left a
  // 33px content box holding 40px of content (measured clientWidth 33 against
  // scrollWidth 40), so the ordinal was clipped to an unreadable sliver. Declaring the
  // tracks keeps 阶次 exactly as wide as its control needs and hands the rest to the
  // two prose columns; suppressing the spinner and trimming the padding is what
  // actually frees the digit.
  const table = /\.dn-collection-table\s*\{([^}]*)\}/.exec(styles)
  assert.ok(table, 'the collection table rule must exist')
  assert.match(table[1], /table-layout:\s*fixed/, 'the columns are declared, not inferred from content')
  const rankTrack = /\.dn-collection-table\s+(?:th|td):first-child[^{]*\{([^}]*)\}/.exec(styles)
  assert.ok(rankTrack, 'the 阶次 track must declare its own width')
  assert.match(rankTrack[1], /width:\s*\d+px/, 'and that width is an explicit track, not a guess')
  // The remove control is one 24px icon plus the cell's own padding. Auto layout read
  // `width: 1%` as "as narrow as possible"; fixed layout would take it literally.
  const actions = /\.dn-collection-table-actions\s*\{([^}]*)\}/.exec(styles)
  assert.ok(actions, 'the actions track rule must exist')
  assert.match(actions[1], /width:\s*\d+px/, 'the actions track is spelled out for fixed layout')
  const rankInput = /\.dn-collection-table td:first-child input\s*\{([^}]*)\}/.exec(styles)
  assert.ok(rankInput, 'the rank control rule must exist')
  assert.match(rankInput[1], /appearance:\s*textfield/, 'the native number spinner is suppressed')
  assert.match(rankInput[1], /width:\s*100%/, 'and the control fills the track it was given')
  assert.doesNotMatch(rankInput[1], /width:\s*3\.2em/, 'no longer pinned to a box too small for its digits')
  assert.match(
    styles,
    /\.dn-collection-table td:first-child input::-webkit-inner-spin-button/,
    'the WebKit spinner is hidden as well',
  )
  // The two prose columns carry up to 45 characters (the eighth stage's 解锁能力 runs
  // '【卷八】一个不依赖他记忆也能运转的组织（卷七不推进而是失守：暴雷与监管把他打回阶五的位置）').
  // Against the real world.yaml four of the eight rows held their text behind an inner
  // scrollbar, worst measured 138px of content inside a 57px box, so half the prose was
  // invisible until the writer scrolled a 137px field.
  const prose = /\.dn-collection-table td textarea\.dn-input\s*\{([^}]*)\}/.exec(styles)
  assert.ok(prose, 'the prose cells must declare their own sizing')
  assert.match(prose[1], /field-sizing:\s*content/, 'the prose shows its whole value instead of hiding it')
  assert.match(prose[1], /max-height:\s*\d/, 'with a cap so one pathological value cannot own the drawer')
})

test('V3 the Markdown reader reserves its own horizontal gutter', () => {
  // The reader leaned on `.dn-md { max-width: 40em; margin: 0 auto }` for its side space.
  // That is a side effect, not a guarantee: the moment the panel is narrower than 40em the
  // centring contributes nothing and the prose touches both edges. An explicit padding is
  // what holds the gutter at any width, and it matches `.dn-editor-scroll` so switching
  // between 编辑 and 预览 does not slide the text sideways.
  const rule = /\.dn-reader-md\s*\{([^}]*)\}/.exec(styles)
  assert.ok(rule, 'the reader container must be styled')
  const padding = /padding:\s*([^;]+);/.exec(rule[1])
  assert.ok(padding, 'the reader must declare its padding')
  const parts = padding[1].trim().split(/\s+/)
  assert.equal(parts.length, 3, 'top, sides, bottom')
  assert.equal(parts[1], parts[2], 'the left and right padding are equal')
  assert.equal(parts[1], 'var(--dn-gap-xl)', 'the gutter matches the editor')
})

test('V3 an event body read-only is set in the same type as the editor', () => {
  // The reader shows the same manuscript the writing surface does, so toggling 编辑/预览
  // must change the affordances and not the type. Scoped by the event marker: the
  // screenplay preview wears .dn-reader-md too, and its body is a different surface.
  const rule = /\.dn-reader-md\[data-dn-unit-event-body\]\s+\.dn-md\s*\{([^}]*)\}/.exec(styles)
  assert.ok(rule, 'the read-only event body must carry its own type rule')
  assert.match(rule[1], /font-family:\s*var\(--dn-font-serif\)/, 'it uses the manuscript face')
  assert.match(rule[1], /font-weight:\s*300/, 'and the same weight the editor sets')
})

test('V3 a migrated stage renders only classes the Tailwind build generated', async () => {
  // The migrated stages no longer draw on styles.js at all: every class they render is a
  // Tailwind utility, and the build generates exactly the subset the frames and the views
  // use. A class the build did not see is emitted nowhere, so the element silently falls
  // back to block flow — the same failure the dn-* class check used to catch, one layer
  // down. This reads the generated sheet out of the built bundle and asserts each class a
  // migrated view renders is in it.
  //
  // This replaces the earlier check that every `dn-*` class a view rendered had a rule in
  // styles.js. That vocabulary is gone from these two views; it survives only in the
  // stages not yet migrated, which the Tailwind sheet says nothing about.
  const MIGRATED = ['views/library.js', 'views/overview.js']
  // The bundle carries the generated sheet in the WORKBENCH_TAILWIND_CSS literal.
  const marker = 'const WORKBENCH_TAILWIND_CSS = '
  const at = BUNDLE.indexOf(marker)
  assert.ok(at >= 0, 'the bundle must carry the generated Tailwind sheet')
  const from = at + marker.length
  let to = from + 1
  while (BUNDLE[to] !== '"' || BUNDLE[to - 1] === '\\') to += 1
  const sheet = JSON.parse(BUNDLE.slice(from, to + 1))
  assert.ok(sheet.length > 10000, 'the generated sheet is the whole utility subset')

  for (const view of MIGRATED) {
    const text = await readFile(resolve(CLIENT_DIR, view), 'utf8')
    const classes = new Set()
    for (const m of text.matchAll(/className:\s*'([^']*)'/g)) {
      for (const token of m[1].split(/\s+/)) if (token) classes.add(token)
    }
    assert.ok(classes.size > 20, view + ' renders classes')
    // Tailwind escapes a class's punctuation in the selector, so the sheet is searched
    // for the class as written and then checked against its escaped form.
    const missing = [...classes].filter((c) => {
      if (/[\s]/.test(c)) return false
      const escaped = '.' + c.replace(/[.:/[\]()%#,+*~=&>|^$@!]/g, (ch) => '\\' + ch)
      return !sheet.includes(escaped)
    }).sort()
    assert.deepEqual(missing, [], view + ' must not render a class the build did not generate')
  }
})

test('V3 the overview scrolls inside its own gutters', () => {
  // Every other stage mounts inside a scroll container that owns the page padding.
  // The overview was returned straight into .dn-main, so it had neither: the page
  // clipped at the fold and the content ran edge to edge. The container belongs on
  // the view's own root because index.js mounts it with no wrapper.
  const view = readFileSync(resolve(CLIENT_DIR, 'views/overview.js'), 'utf8')
  // Frame 02 draws the page inside a centred 1120px measure with its own padding, so
  // the view's root is the scroll container and an inner column owns the gutters.
  assert.match(view, /className: 'flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain'/, 'the overview root is the scroll container')
  assert.match(view, /className: 'w-full max-w-\[1120px\] mx-auto px-6 pt-8 pb-14 space-y-6'/, 'and the frame measure owns the page gutters')
})

test('V3 the base layer clears the platform button fill', () => {
  // appearance:none clears the widget, not its fill. Chrome still paints
  // background-color: ButtonFace on a button, which under color-scheme:dark resolves
  // to #6B6B6B - every button that copies a frame div kept a grey slab behind it.
  // The rule must stay at zero specificity, or it outranks .dn-btn-primary,
  // .dn-hud-filter.is-active and every Tailwind bg-* utility.
  assert.match(styles, /:where\(\.dn-root\) :where\(button, select\) \{ background-color: transparent; \}/, 'the reset is scoped to the workbench root and clears the fill')
})

test('V3 the preview scrolls on the canvas, not on a nested reader', () => {
  // The frame draws exactly one scroller for the chapter body: the canvas. Declared
  // as a second one, the reader measured taller than that canvas and had no range of
  // its own, while overscroll-behavior: contain forbade the wheel from reaching the
  // canvas - so the preview could not be scrolled by mouse at all.
  const rule = /\.dn-reader-md\s*\{([^}]*)\}/.exec(styles)
  assert.ok(rule, 'the reader container must be styled')
  assert.doesNotMatch(rule[1], /overflow-y:\s*auto/, 'the reader must not be a second scroll container')
  assert.doesNotMatch(rule[1], /overscroll-behavior/, 'and must not block the wheel from chaining to the canvas')
})

test('V3 the prose surface fills its canvas', () => {
  // .dn-prose declares flex: 1 1 auto, but inside a height:auto block parent that
  // does nothing, so the editable region would fall back to its content height and
  // leave the rest of the canvas empty. The wrapper is a definite-height flex column
  // and the region fills it.
  const view = readFileSync(resolve(CLIENT_DIR, 'views/novel.js'), 'utf8')
  assert.match(view, /className: 'w-full h-full flex flex-col'/, 'the prose wrapper is a definite-height flex column')
  assert.match(view, /className: 'dn-prose-edit/, 'the editable region is the writing surface')
  assert.doesNotMatch(view, /min-h-\[62vh\]/, 'the old fixed floor is gone')
  assert.doesNotMatch(view, /dn-textarea/, 'and the textarea it belonged to is gone')

  // Measured in Chrome: the base rule `.dn-root :focus-visible` set a 2px accent
  // outline at equal specificity, so `outline: none` on the class alone lost and the
  // whole chapter was ringed the moment the writer clicked into it.
  const rule = /\.dn-prose-edit:focus,\s*\n?\.dn-prose-edit:focus-visible\s*\{([^}]*)\}/.exec(styles)
  assert.ok(rule, 'the focused region must be styled')
  assert.match(rule[1], /outline:\s*none/, 'and must not draw a ring around the chapter')
})
test('V3 the phone reflow of 卷与章 and the chapter page is backed by generated CSS', () => {
  // volumes.js and novel.js still carry the dn-* vocabulary, so they cannot join the
  // MIGRATED list above. Their new phone layout is Tailwind all the same, and a class
  // the build never saw is emitted nowhere: the row would keep its desktop flow and
  // the phone defect would come straight back. Only the classes the reflow added are
  // checked here.
  const marker = 'const WORKBENCH_TAILWIND_CSS = '
  const at = BUNDLE.indexOf(marker)
  assert.ok(at >= 0, 'the bundle must carry the generated Tailwind sheet')
  const from = at + marker.length
  let to = from + 1
  while (BUNDLE[to] !== '"' || BUNDLE[to - 1] === '\\') to += 1
  const sheet = JSON.parse(BUNDLE.slice(from, to + 1))
  // The chapter split left this list: its columns are container-query classes in
  // styles.js now, not Tailwind breakpoints (see the stacking test below).
  const REQUIRED = [
    'md:flex-row', 'md:items-center', 'md:justify-between',
    'md:flex-none', 'md:pl-0', 'md:px-6',
    // The overview's frame-02 folds (设定资产摘要 six-up, 其他工作区 seven-up, the
    // 12-column info row) and the phone stacks that go with them.
    'sm:grid-cols-3', 'sm:grid-cols-4', 'lg:grid-cols-7', 'lg:grid-cols-12',
  ]
  // Tailwind escapes a class's punctuation in the selector, so the sheet is searched
  // for the escaped form rather than the class as written.
  const missing = REQUIRED.filter((c) => !sheet.includes('.' + c.replace(/[.:/[\]()%#,+*~=&>|^$@!]/g, (ch) => '\\' + ch)))
  assert.deepEqual(missing, [], 'every class the phone reflow added must be in the generated sheet')
})

test('V3 the chapter page is one column, so nothing squeezes the prose on a phone', () => {
  // This page used to be two columns, and the sidebar's 340px floor was wider than
  // the whole phone workbench (318px at 390 CSS px): side by side the manuscript was
  // squeezed to 48px and the prose ran one character per line. The sidebar is gone,
  // so the column cannot be squeezed by it at any width.
  const view = readFileSync(resolve(CLIENT_DIR, 'views/novel.js'), 'utf8')
  assert.match(view, /className: 'dn-chapter-split'/, 'the editor main is still the split container')
  assert.match(view, /className: 'dn-chapter-prose'/, 'and the manuscript is its own column')
  assert.doesNotMatch(view, /className: 'dn-chapter-side'/, 'the sidebar column is gone')
  assert.doesNotMatch(view, /md:flex-\[7\]|md:flex-\[3\]/, 'the viewport split that squeezed the prose is gone')
  const styles = readFileSync(resolve(CLIENT_DIR, 'styles.js'), 'utf8')
  assert.match(styles, /\.dn-chapter-split \{[^}]*flex-direction: column/, 'stacked is the only form')
  assert.doesNotMatch(styles, /\.dn-chapter-side/, 'no sidebar rule survives')
  assert.doesNotMatch(styles, /min-width: 340px/, 'and neither does its width floor')
  assert.match(styles, /container-name: dn-workbench/, 'the panel still names the container the padding query reads')
})

test('V3 the 卷与章 stage folds its rows on a phone', () => {
  // Every fact in a volume or chapter row is flex-none, so at phone width the row
  // could not shrink and its groups ran into each other: the word count was painted
  // over the title and the timeline's empty-state text broke one character per line.
  const view = readFileSync(resolve(CLIENT_DIR, 'views/volumes.js'), 'utf8')
  assert.match(view, /className: 'flex flex-col gap-1 md:flex-row md:items-center md:justify-between px-4 py-1.5 bg-raised/, 'the volume header stacks on a phone and keeps the frame row on the desktop')
  assert.match(view, /'group flex flex-col gap-0.5 md:flex-row md:items-center md:justify-between px-4 py-1/, 'the chapter row stacks on a phone')
  assert.match(view, /className: 'flex flex-wrap items-center justify-between gap-2 border-b border-line pb-1.5'/, 'the timeline head wraps instead of squeezing its title')
  assert.doesNotMatch(view, /className: 'flex items-center justify-between border-b border-line pb-1.5'/, 'the unwrapped timeline head is what broke the title one character per line')
})

test('V3 the overview states the frame 02 palette rather than the host theme', () => {
  // The overview was the last stage still drawing its shell from --dn-* tokens. It now
  // copies frame 02's classes, whose colours are declared in tailwind.config.cjs.
  const view = readFileSync(resolve(CLIENT_DIR, 'views/overview.js'), 'utf8')
  // Frame 02 opens with the work's title and premise as plain type (no bordered hero
  // panel), so the palette lands through the type roles, not a frame surface.
  assert.match(view, /font-headline-lg text-headline-lg text-on-surface/, 'the title uses the frame type')
  assert.match(view, /font-body-lg text-body-lg text-on-surface-variant leading-relaxed line-clamp-4 md:line-clamp-none/, 'the premise is the frame body, clamped on a phone and open on the desktop')
  // 卷与章 is the page's single main entry; the other stages are the row beneath it.
  assert.match(view, /'data-dn-main-entry': 'true'/, '卷与章 is the overview’s main entry')
  assert.match(view, /grid grid-cols-2 lg:grid-cols-4 border-t border-outline-variant/, 'the main entry states its four metrics')
  assert.match(view, /grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3/, '其他工作区 is the frame seven-up row, folded on a phone')
  assert.match(view, /grid grid-cols-1 lg:grid-cols-12 gap-4/, '设定资产摘要 and 最近编辑 share the frame two-column row, stacked on a phone')
})


test('the build refuses to emit a client bundle that does not parse', () => {
  // Measured: a backtick inside a CSS comment in styles.js (a template literal)
  // terminated the string, and build.mjs still printed "Build completed
  // successfully" — the browser then failed the plugin import with a bare
  // `Unexpected token` and the whole workbench never mounted. The gate is what makes
  // that a build failure instead of a silent bad artifact.
  const build = readFileSync(resolve(REPO_ROOT, 'scripts/build-standalone.mjs'), 'utf8')
  assert.match(build, /new Function\(bundle\)/, 'the emitted bundle is parsed before it is written')
  assert.match(build, /\[build-standalone\]/, 'and a failure names the problem')
})
