/**
 * Tailwind for the Novel Workbench workbench, built straight from the Stitch mockups.
 *
 * The mockups under `docs/design/` are the design source of truth and are
 * written in Tailwind, so the workbench speaks Tailwind too: a page is built by
 * copying the frame's own classes instead of re-deriving them from host tokens.
 *
 * Three settings carry the isolation, and each is load-bearing:
 *
 * - `important: '.dn-root'` scopes every generated rule under the workbench root,
 *   so the host's own stylesheets are untouchable and two workbench surfaces cannot
 *   leak into each other. It also lifts utilities above the `dn-*` rules the pages
 *   not yet migrated still use.
 * - `preflight: false` keeps Tailwind from resetting the host's DOM. The mockups
 *   carry their own base rules, so the reset buys the workbench nothing anyway.
 * - `content` scans the mockup HTML as well as the client fragments. The mockups
 *   are scanned on purpose: the generated CSS is then exactly the utility subset
 *   the frames use, which is what lets a view copy a frame's classes verbatim.
 *
 * Colour and geometry are NOT values here. Every name below resolves to a
 * `--dn-*` role variable, and the values live once in `styles.js`: one light
 * block and one dark block. A host theme that wants to style the workbench fills
 * the same roles through `--novel-workbench-theme-*` (see `styles.js`), which is why a class
 * copied from a frame keeps working after the user switches palettes.
 */

/**
 * One colour role. The alpha modifier (`bg-panel/60`) has to survive, and a role
 * may hold an `rgba()` or a hex value, so the modifier is applied with
 * `color-mix` rather than by splitting the value into RGB channels — that keeps
 * one variable per role, which is what a theme can fill.
 *
 * @param {string} name - the `--dn-*` variable holding the role's value.
 * @returns {string} a Tailwind colour value that honours `/<alpha>`.
 */
const role = (name) => `color-mix(in srgb, var(${name}) calc(<alpha-value> * 100%), transparent)`

/**
 * The roles the workbench declares, and the frame-facing names that spell the
 * same role. Both resolve to the same variable, so a frame that writes
 * `text-secondaryText` and a view that writes `text-ink-2` cannot drift apart.
 *
 * The frame spellings are kept verbatim because the mockups are scanned: a name
 * the frames use has to resolve here, or the class is dropped and the element
 * silently loses its colour.
 */
const colors = {
  // The workbench's own role vocabulary. Views use these.
  bg: role('--dn-surface'),
  panel: role('--dn-surface-1'),
  raised: role('--dn-surface-2'),
  hover: role('--dn-hover'),
  active: role('--dn-active'),
  line: role('--dn-line'),
  'line-soft': role('--dn-line-soft'),
  'line-strong': role('--dn-line-strong'),
  ink: role('--dn-ink'),
  'ink-2': role('--dn-ink-2'),
  'ink-3': role('--dn-ink-3'),
  'ink-4': role('--dn-ink-4'),
  accent: role('--dn-accent'),
  'accent-hover': role('--dn-accent-hover'),
  'accent-ink': role('--dn-accent-ink'),
  ok: role('--dn-ok'),
  warn: role('--dn-warn'),
  danger: role('--dn-danger'),
  'kind-character': role('--dn-kind-character'),
  'kind-location': role('--dn-kind-location'),
  violet: role('--dn-node-volume'),

  // Frame 01's role names.
  borderHairline: role('--dn-line'),
  primaryText: role('--dn-ink'),
  secondaryText: role('--dn-ink-2'),
  tertiaryText: role('--dn-ink-3'),
  // Frame 02's bare names.
  border: role('--dn-line'),
  primary: role('--dn-ink'),
  secondary: role('--dn-ink-2'),
  muted: role('--dn-ink-3'),
  teal: {
    DEFAULT: role('--dn-accent'),
    dark: role('--dn-accent-hover'),
    glow: role('--dn-accent-subtle'),
  },
  amber: role('--dn-warn'),
  emerald: role('--dn-ok'),
  red: role('--dn-danger'),
  // Frame 01/02/03/04/05/06 (the Orca-aligned mockups) speak Material-3 role
  // names. Each resolves to the same --dn-* role the workbench's own vocabulary
  // uses, so a frame's class can be copied verbatim and still follow the palette.
  // `primary` and `secondary` are deliberately left out: this file already binds
  // those two to the workbench's own meanings (ink, muted text), and the views
  // translate the frame's few uses of them by hand. `background` is added below as
  // a synonym for `surface` (both read --dn-surface).
  surface: role('--dn-surface'),
  background: role('--dn-surface'),
  'on-surface': role('--dn-ink'),
  'on-background': role('--dn-ink'),
  'on-surface-variant': role('--dn-ink-2'),
  'surface-container-lowest': role('--dn-surface-1'),
  'surface-container-low': role('--dn-surface-2'),
  'surface-container': role('--dn-active'),
  'surface-container-high': role('--dn-hover'),
  'surface-container-highest': role('--dn-active'),
  'inverse-surface': role('--dn-accent-hover'),
  'inverse-on-surface': role('--dn-accent-ink'),
  outline: role('--dn-ink-3'),
  'outline-variant': role('--dn-line'),
  'primary-container': role('--dn-accent'),
  'on-primary': role('--dn-accent-ink'),
  'secondary-container': role('--dn-ok'),
  error: role('--dn-danger'),
  'error-container': role('--dn-danger'),
  'on-error-container': role('--dn-danger'),

  // Frames 10/13's grouped names.
  workbench: {
    bg: role('--dn-surface'),
    panel: role('--dn-surface-1'),
    surface: role('--dn-surface-2'),
    raised: role('--dn-surface-2'),
    border: role('--dn-line'),
    line: role('--dn-line'),
    text: role('--dn-ink'),
    muted: role('--dn-ink-2'),
    dim: role('--dn-ink-3'),
    teal: role('--dn-accent'),
    primary: role('--dn-accent'),
    accent: role('--dn-accent'),
    amber: role('--dn-warn'),
    indigo: role('--dn-kind-character'),
    violet: role('--dn-node-volume'),
    emerald: role('--dn-ok'),
    rose: role('--dn-danger'),
  },
}

/**
 * The frames' radius ladder, mapped onto the workbench's four role steps.
 *
 * The default Tailwind ladder happens to sit on the same four values the
 * workbench already used (4 / 6 / 8 / 12px), so pointing each step at a role
 * changes nothing on screen — but it lets a host theme move the whole ladder at
 * once instead of leaving 137 `rounded*` classes at fixed pixels.
 */
const borderRadius = {
  DEFAULT: 'var(--dn-radius-xs)',
  sm: 'var(--dn-radius-xs)',
  md: 'var(--dn-radius-sm)',
  lg: 'var(--dn-radius-md)',
  xl: 'var(--dn-radius-lg)',
}

/**
 * The frames' type families.
 *
 * The mockups load Inter / Public Sans / JetBrains Mono from Google Fonts. The
 * plugin renders inside the host page and loads no remote font, so each stack keeps
 * the design's family name first and falls through to the platform's own equivalent
 * — the same faces the workbench already used.
 */
const systemSans = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
const systemMono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
/* The manuscript's face. The frames write 正文 as `font-serif`; Tailwind's stock
 * `serif` starts at Georgia, which has no Chinese and would set the prose in whatever
 * the browser picked for the fallback. This is the same stack as `--dn-font-serif` in
 * styles.js — the two must agree, because the views reach it by class and the CSS
 * reaches it by token. CJK-first, so the quotes and digits match the characters
 * beside them rather than coming out of a different face. 霞鹜文楷 leads it; see the
 * token in styles.js for why. */
const systemSerif = '"LXGW WenKai Mono", "LXGW WenKai", "Source Han Serif SC", "Noto Serif SC", "Songti SC", STSong, SimSun, serif'
const fontFamily = {
  headline: ['Geist', systemSans],
  display: ['"Public Sans"', systemSans],
  body: ['Geist', systemSans],
  label: ['Geist', systemSans],
  mono: ['"JetBrains Mono"', systemMono],
  sans: [systemSans],
  serif: [systemSerif],
  // The mockups name one family per type step (font-headline-lg, font-body-sm,
  // …). Each is the same two stacks; the split only exists so a frame's class can
  // be copied as written.
  'headline-lg': ['Geist', systemSans],
  'headline-md': ['Geist', systemSans],
  'headline-sm': ['Geist', systemSans],
  'body-lg': ['Geist', systemSans],
  'body-md': ['Geist', systemSans],
  'body-sm': ['Geist', systemSans],
  'label-md': ['Geist', systemSans],
  'label-sm': ['Geist', systemSans],
  'mono-md': ['"JetBrains Mono"', systemMono],
  'mono-sm': ['"JetBrains Mono"', systemMono],
}

/* The mockups' type scale, copied from the frames' own className sizes. A step
 * carries size, line height, tracking and weight together, which is why a view
 * that copies text-headline-sm gets the frame's exact type instead of Tailwind's
 * stock 15px with no line height. */
const fontSize = {
  'mono-sm': ['11px', { lineHeight: '16px', letterSpacing: '0em', fontWeight: '400' }],
  'body-md': ['13px', { lineHeight: '18px', letterSpacing: '0em', fontWeight: '400' }],
  'headline-md': ['18px', { lineHeight: '26px', letterSpacing: '-0.015em', fontWeight: '600' }],
  'label-sm': ['11px', { lineHeight: '16px', letterSpacing: '0.02em', fontWeight: '500' }],
  'body-sm': ['12px', { lineHeight: '16px', letterSpacing: '0em', fontWeight: '400' }],
  'headline-lg': ['24px', { lineHeight: '32px', letterSpacing: '-0.02em', fontWeight: '600' }],
  'mono-md': ['13px', { lineHeight: '18px', letterSpacing: '0em', fontWeight: '400' }],
  'label-md': ['13px', { lineHeight: '18px', letterSpacing: '0em', fontWeight: '500' }],
  'body-lg': ['14px', { lineHeight: '20px', letterSpacing: '0em', fontWeight: '400' }],
  'headline-sm': ['15px', { lineHeight: '22px', letterSpacing: '-0.01em', fontWeight: '600' }],
}

module.exports = {
  important: '.dn-root',
  corePlugins: { preflight: false },
  content: [
    require('node:path').join(__dirname, 'client/**/*.js'),
  ],
  theme: { extend: { colors, borderRadius, fontFamily, fontSize } },
}
