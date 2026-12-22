// Novel Workbench workbench V2 — the single source of truth for workbench styling.
//
// Everything is expressed with host theme tokens, so the workbench follows the
// deployment's light/dark and community themes instead of hardcoding a palette.
// Class names are dn-prefixed and only ever applied inside the workbench root.

const WORKBENCH_STYLE_ID = 'novel-workbench-v2'

// The Tailwind utility sheet, generated from tailwind.config.cjs and injected
// into this exact slot by build-standalone.mjs.
//
// It stays a placeholder in the committed source so the tree reads without a build
// and the structural tests can parse this file directly; the built bundle carries
// the real CSS. One sheet is what keeps the workbench a single style source instead
// of two competing ones: the utilities land in the same <style> tag as the rules
// below, so nothing depends on which stylesheet the browser happened to apply first.
const WORKBENCH_TAILWIND_CSS = '/*__NW_TAILWIND_CSS__*/'

const WORKBENCH_CSS = `
/* ── The value contract ──────────────────────────────────────────────────────
   The workbench owns its structure — which element, which layout, how much
   spacing — and declares every *value* it paints with as a role below. A host
   theme may fill any role by setting --novel-workbench-theme-* on body; the
   workbench's own value is the fallback, so the plugin still renders standalone.

   The palette is Orca's own: a flat neutral ladder (surface / card / muted /
   border) plus one high-contrast monochrome action colour, with colour kept for
   semantics only (ok / warn / danger / entity kinds). No teal, no slate: the
   earlier DSH palette was a second design language inside the host window.

   Two blocks, not one: the fallbacks differ per colour scheme. The dark block
   keys off html.dark — the class Orca puts on the document element, and the same
   one its own dark palette hangs from — so the workbench flips with the rest of
   the window rather than on a query of its own. body[data-ds-dark-theme] stays in
   the selector list because the standalone preview page drives that attribute.

   Why roles rather than host tokens directly: a role is what the workbench says
   it paints, and the value behind it is a value. Every role reads
   var(--novel-workbench-theme-<role>, <default>), where the default is the Orca
   value for that scheme (see --orca-* in the host theme), so a theme fills the
   workbench by naming roles and nothing here has to move. */
.dn-root {
  /* The radius ladder, four steps from a pill-adjacent chip to a panel. Theme-
     fillable because it is a value, not a layout decision: a host theme with a
     rounder or squarer language moves all 137 rounded* classes at once. The
     spacing steps below stay literal — how much room a row needs is structure.
     The top step is 10px, which is Orca's own --radius (0.625rem). */
  --dn-radius-xs: var(--novel-workbench-theme-radius-xs, 4px);
  --dn-radius-sm: var(--novel-workbench-theme-radius-sm, 6px);
  --dn-radius-md: var(--novel-workbench-theme-radius-md, 8px);
  --dn-radius-lg: var(--novel-workbench-theme-radius-lg, 10px);
  --dn-gap-xs: 4px;
  --dn-gap-sm: 8px;
  --dn-gap-md: 12px;
  --dn-gap-lg: 16px;
  --dn-gap-xl: 24px;

  /* The light palette: Orca light. Surfaces are white on white with a hairline
     between them, so depth comes from the 1px line rather than from a tint. */
  --dn-line: var(--novel-workbench-theme-line, var(--orca-border, #E5E5E5));
  --dn-line-soft: var(--novel-workbench-theme-line-soft, #F0F0F0);
  --dn-line-strong: var(--novel-workbench-theme-line-strong, var(--orca-input, #D4D4D4));
  --dn-surface: var(--novel-workbench-theme-surface, var(--orca-background, #FFFFFF));
  --dn-surface-1: var(--novel-workbench-theme-surface-1, var(--orca-card, #FFFFFF));
  --dn-surface-2: var(--novel-workbench-theme-surface-2, var(--orca-muted, #F5F5F5));
  --dn-ink: var(--novel-workbench-theme-ink, var(--orca-foreground, #0A0A0A));
  --dn-ink-2: var(--novel-workbench-theme-ink-2, #404040);
  --dn-ink-3: var(--novel-workbench-theme-ink-3, var(--orca-muted-foreground, #525252));
  --dn-ink-4: var(--novel-workbench-theme-ink-4, #A3A3A3);
  /* The action colour is the page's own ink: Orca's primary is a near-black
     fill with a near-white label, and it inverts in the dark scheme. There is no
     brand hue to paint a button with, which is what keeps one emphasised control
     per screen reading as the only emphasised control. */
  --dn-accent: var(--novel-workbench-theme-accent, var(--orca-primary, #171717));
  --dn-accent-hover: var(--novel-workbench-theme-accent-hover, #404040);
  --dn-accent-ink: var(--novel-workbench-theme-accent-ink, var(--orca-primary-foreground, #FAFAFA));
  --dn-ok: var(--novel-workbench-theme-ok, #166534);
  --dn-warn: var(--novel-workbench-theme-warn, #854D0E);
  --dn-danger: var(--novel-workbench-theme-danger, var(--orca-destructive, #B91C1C));
  /* Entity kinds keep one hue each: a chip must say which kind it points at. */
  --dn-kind-character: var(--novel-workbench-theme-kind-character, #1D4ED8);
  --dn-kind-location: var(--novel-workbench-theme-kind-location, #047857);
  --dn-node-canon: var(--novel-workbench-theme-node-canon, #404040);
  --dn-node-chapter: var(--novel-workbench-theme-node-chapter, #1D4ED8);
  --dn-node-volume: var(--novel-workbench-theme-node-volume, #6D28D9);
  --dn-node-screenplay: var(--novel-workbench-theme-node-screenplay, #7C3AED);
  --dn-node-shot: var(--novel-workbench-theme-node-shot, #854D0E);
  --dn-node-video: var(--novel-workbench-theme-node-video, #047857);
  --dn-canvas-bg: var(--novel-workbench-theme-canvas-bg, #FAFAFA);
  --dn-canvas-dot: var(--novel-workbench-theme-canvas-dot, #E5E5E5);
  --dn-wire: var(--novel-workbench-theme-wire, #D4D4D4);
  --dn-hover: var(--novel-workbench-theme-hover, var(--orca-accent, #F5F5F5));
  --dn-active: var(--novel-workbench-theme-active, #EBEBEB);
  /* The two things a shadow can mean here. A scrim darkens what is behind an
     overlay; an overlay shadow lifts the overlay off the page. Both are roles
     because a light palette cannot borrow a dark one's: black at 55% over a white
     panel reads as a hole, not as depth. */
  --dn-scrim: var(--novel-workbench-theme-scrim, rgba(10, 10, 10, 0.42));
  --dn-shadow-overlay: var(--novel-workbench-theme-shadow-overlay, 0 18px 48px rgba(10, 10, 10, 0.12));
  --dn-shadow-float: var(--novel-workbench-theme-shadow-float, 0 8px 24px rgba(10, 10, 10, 0.10));
  /* Tints derived from the roles above rather than from a literal, so a theme
     that moves the accent moves the wash with it. */
  --dn-accent-subtle: var(--novel-workbench-theme-accent-subtle, color-mix(in srgb, var(--dn-accent) 10%, transparent));
  --dn-accent-ring: var(--novel-workbench-theme-accent-ring, color-mix(in srgb, var(--dn-accent) 25%, transparent));
  /* The two states an AI-detection highlight can be in.
     dn-flag is a current verdict from the detector and has to be visible enough to
     find while reading; dn-flag-past is the same span after the writer edited it — still
     marked, deliberately quieter, because it no longer says "this is AI" but only
     "this used to be". Both are derived from --dn-danger so a theme that moves the
     danger colour moves them, and both are washed rather than solid: a solid fill
     behind 17px serif prose is unreadable. */
  --dn-flag: var(--novel-workbench-theme-flag, color-mix(in srgb, var(--dn-danger) 12%, transparent));
  --dn-flag-line: var(--novel-workbench-theme-flag-line, color-mix(in srgb, var(--dn-danger) 40%, transparent));
  --dn-flag-past: var(--novel-workbench-theme-flag-past, color-mix(in srgb, var(--dn-ink-3) 18%, transparent));
  --dn-flag-past-line: var(--novel-workbench-theme-flag-past-line, color-mix(in srgb, var(--dn-ink-3) 45%, transparent));
  --dn-warn-subtle: var(--novel-workbench-theme-warn-subtle, color-mix(in srgb, var(--dn-warn) 12%, transparent));
  /* The canon sections' own accent. Frame 05 heads each form section the same way
     the rest of the workbench heads a panel: the ink colour, not a hue. */
  --dn-canon-accent: var(--novel-workbench-theme-canon-accent, var(--dn-accent));
  /* Semantic aliases the views reach for by intent rather than by layer number:
     --dn-fg (radar axis labels) and --dn-border / --dn-bg-subtle / --dn-bg-surface
     (the inception preview block). Without them those inline styles resolved to
     nothing and the elements fell back to inherited colour and transparent fill. */
  --dn-fg: var(--dn-ink);
  --dn-border: var(--dn-line-soft);
  --dn-bg-subtle: var(--dn-surface-1);
  --dn-bg-surface: var(--dn-surface);
  --dn-font: var(--orca-font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif);
  /* The manuscript's face, and only the manuscript's. Chinese prose is dense in
     horizontal strokes, and a serif's thin-horizontal / thick-vertical contrast keeps
     the interior of each character open, which is what makes a long paragraph readable;
     a uniform-weight sans (PingFang) packs 17px lines into a grey block. It also
     separates the page from the chrome around it — every control stays sans, so a line
     of type reads as the manuscript rather than as another widget.
     Declared CJK-first: a Latin-first serif would set the Chinese with its fallback
     while the quotes and digits came out of a face that does not match them. Declared
     once, not per colour scheme: a face does not change with the theme.
     Leads with 霞鹜文楷 (LXGW WenKai). Measured on the event body at 17px, its strokes are
     the thinnest of the faces this machine can set: median horizontal run 7px against
     Noto's 10px at weight 300 and 9px at 400, and 236 strokes per line against 130 — a
     brush face keeps its hairlines where a 宋体 thickens the verticals. Both cuts come
     from the host theme package, which ships the Mono cut and declares the family; the
     proportional cut is listed second so a machine that installed only that one still
     gets it, and the 宋体 stack behind them keeps the page readable where neither is
     present. */
  --dn-font-serif: "LXGW WenKai Mono", "LXGW WenKai", "Source Han Serif SC", "Noto Serif SC", "Songti SC", STSong, SimSun, serif;
  --dn-mono: var(--orca-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);

  position: absolute;
  z-index: 20;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--dn-line);
  border-radius: var(--dn-radius-lg);
  background: var(--dn-surface);
  color: var(--dn-ink);
  font-family: var(--dn-font);
  font-size: 13px;
  line-height: 1.5;
  pointer-events: auto;
  /* The chapter page's two columns are decided by THIS panel's width, not the
     viewport's — see .dn-chapter-split. Naming the container here gives every stage
     inside the workbench one width to query. */
  container-type: inline-size;
  container-name: dn-workbench;
}
/* The dark palette. Same roles, different values: this is not the light block
   inverted, it is the same neutral ladder resolved for a dark window. Surfaces go
   deepest-to-lifted (#0A0A0A page, #171717 card, #262626 raised), the hairline
   becomes white at 8% instead of a grey, and the action colour inverts to the
   near-white fill with a near-black label. */
body[data-ds-dark-theme] .dn-root,
html.dark .dn-root {
  --dn-line: var(--novel-workbench-theme-line, var(--orca-border, rgba(255, 255, 255, 0.08)));
  --dn-line-soft: var(--novel-workbench-theme-line-soft, rgba(255, 255, 255, 0.05));
  --dn-line-strong: var(--novel-workbench-theme-line-strong, var(--orca-input, rgba(255, 255, 255, 0.15)));
  --dn-surface: var(--novel-workbench-theme-surface, var(--orca-background, #0A0A0A));
  --dn-surface-1: var(--novel-workbench-theme-surface-1, var(--orca-card, #171717));
  --dn-surface-2: var(--novel-workbench-theme-surface-2, var(--orca-muted, #262626));
  --dn-ink: var(--novel-workbench-theme-ink, var(--orca-foreground, #F0F0F0));
  --dn-ink-2: var(--novel-workbench-theme-ink-2, #D4D4D4);
  /* #ACACAC measures 6.7:1 on #262626 and 7.6:1 on #171717, which is the margin
     10-11px labels need, while staying a step below --dn-ink-2 (#D4D4D4) so the
     three ink levels still read as a hierarchy. */
  --dn-ink-3: var(--novel-workbench-theme-ink-3, var(--orca-muted-foreground, #ACACAC));
  --dn-ink-4: var(--novel-workbench-theme-ink-4, #737373);
  --dn-accent: var(--novel-workbench-theme-accent, var(--orca-primary, #E5E5E5));
  --dn-accent-hover: var(--novel-workbench-theme-accent-hover, #F5F5F5);
  --dn-accent-ink: var(--novel-workbench-theme-accent-ink, var(--orca-primary-foreground, #171717));
  --dn-ok: var(--novel-workbench-theme-ok, #4ADE80);
  --dn-warn: var(--novel-workbench-theme-warn, #FBBF24);
  --dn-danger: var(--novel-workbench-theme-danger, var(--orca-destructive, #F87171));
  --dn-kind-character: var(--novel-workbench-theme-kind-character, #60A5FA);
  --dn-kind-location: var(--novel-workbench-theme-kind-location, #34D399);
  --dn-node-canon: var(--novel-workbench-theme-node-canon, #D4D4D4);
  --dn-node-chapter: var(--novel-workbench-theme-node-chapter, #60A5FA);
  --dn-node-volume: var(--novel-workbench-theme-node-volume, #A78BFA);
  --dn-node-screenplay: var(--novel-workbench-theme-node-screenplay, #C4B5FD);
  --dn-node-shot: var(--novel-workbench-theme-node-shot, #FBBF24);
  --dn-node-video: var(--novel-workbench-theme-node-video, #34D399);
  --dn-canvas-bg: var(--novel-workbench-theme-canvas-bg, #0A0A0A);
  --dn-canvas-dot: var(--novel-workbench-theme-canvas-dot, #262626);
  --dn-wire: var(--novel-workbench-theme-wire, #404040);
  --dn-hover: var(--novel-workbench-theme-hover, var(--orca-accent, #404040));
  --dn-active: var(--novel-workbench-theme-active, #333333);
  --dn-scrim: var(--novel-workbench-theme-scrim, rgba(0, 0, 0, 0.65));
  --dn-shadow-overlay: var(--novel-workbench-theme-shadow-overlay, 0 18px 48px rgba(0, 0, 0, 0.6));
  --dn-shadow-float: var(--novel-workbench-theme-shadow-float, 0 8px 24px rgba(0, 0, 0, 0.45));
}

/* The root itself is included: excluding it leaves the root's own 1px border
   outside the inline width, so the workbench renders 2px wider than reserved. */
.dn-root, .dn-root *, .dn-root *::before, .dn-root *::after { box-sizing: border-box; }
/* The mobile form is the whole screen: no floating card, so the frame's border,
   radius and drop shadow are all dropped rather than shrunk. Measured at 390px
   before this rule, the card form spent 16px of a 372px column on the inset and
   then painted a rounded border against the host's own edge. */
.dn-root.is-mobile {
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
/* The form-control reset must contribute ZERO specificity, hence :where(). Written
   as a plain .dn-root button rule it scores 0-1-1 and silently outranks every
   single-class colour rule below it (.dn-btn-primary, .dn-btn-danger, .dn-icon-btn,
   ...), which is how the active lens toggle ended up painting its label the same
   colour as its own fill. */
:where(.dn-root) :where(button, input, textarea, select) { font: inherit; color: inherit; }
/* appearance:none clears the platform widget, not its fill: Chrome still paints
   background-color: ButtonFace on a button, which under color-scheme:dark resolves
   to #6B6B6B. Every button that copies a design-frame div therefore kept a grey
   slab behind it. Zero specificity again, so .dn-btn-primary / .dn-hud-filter.is-active
   / every Tailwind bg-* utility still wins. */
:where(.dn-root) :where(button, select) { background-color: transparent; }
.dn-root :focus-visible { outline: 2px solid var(--dn-accent); outline-offset: 2px; }
.dn-root ::-webkit-scrollbar { width: 10px; height: 10px; }
.dn-root ::-webkit-scrollbar-track { background: transparent; }
.dn-root ::-webkit-scrollbar-thumb {
  background: var(--dn-line);
  border: 3px solid transparent;
  border-radius: 999px;
  background-clip: content-box;
}
.dn-root ::-webkit-scrollbar-thumb:hover { background: var(--dn-ink-3); background-clip: content-box; }

/* ── Composer entry ──────────────────────────────────────────────────────── */
/* The workbench's single entry, rendered into the host's composer tool row
   (conversation.input.left). It lives OUTSIDE .dn-root, so the role layer does
   not reach it: every var(--dn-*) here resolves to nothing, and a border whose
   colour resolves to nothing is dropped whole — measured on the live chip,
   borderWidth 0px and no outline at all. The host theme already dresses whatever
   sits in that slot as its own chip (28px tall, 8px radius, horizontal padding,
   13px/500 type, both palettes' fills), so this rule paints no colour of its own
   and only adds what a chip cannot inherit: the icon/label pair — the 4px gap and
   18px line box the theme's own dropdowns use, and the zero vertical padding that
   keeps the text on the chip's optical centre instead of the platform's 1px inset.
   Open and closed are told apart by the label (小说工作台 vs 展开工作台) and by
   aria-expanded, not by a weight of its own: the row's other chips are 500, and a
   600 label read as a different kind of chip. */
.dn-wb-entry {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding-block: 0;
  max-width: 200px;
  min-width: 0;
  line-height: 18px;
  /* The theme dresses the slot's buttons, but it does not reset them: the host's
     chips carry their own class with a zero border, while a bare button element
     keeps the platform's 2px outset, which drew a white ring around this chip and
     only this chip (measured live: borderWidth 2px, borderStyle outset). */
  border: 0;
  cursor: pointer;
  pointer-events: auto;
  user-select: none;
}
.dn-wb-entry-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Phone: the row is narrower than the chips want to be, and the label is the only
   part that can go without losing the control. This is the theme's own phone
   treatment for the chips beside it (28px wide, centred, no horizontal padding, no
   gap) applied at the theme's own breakpoint, so the row stays one rhythm of
   squares. The slot anchor is needed only to outrank the theme's horizontal
   padding, which is written for the slot's buttons rather than for this class. */
@media (max-width: 900px) {
  body [data-composer-card] [data-slot="conversation.input.left"] .dn-wb-entry {
    width: 28px;
    padding-left: 0;
    padding-right: 0;
    gap: 0;
    justify-content: center;
  }
  .dn-wb-entry-label { display: none; }
}



/* Narrow the conversation content to the squeezed chat column. This must win over
   the conversation root's own inline custom property, hence !important. */
[data-dn-squeeze="true"] [data-phase] {
  --dsh-chat-content-width: var(--dn-chat-content-width) !important;
}

/* ── Shell ───────────────────────────────────────────────────────────────── */

.dn-topbar {
  display: flex;
  align-items: center;
  gap: var(--dn-gap-md);
  flex: 0 0 48px;
  min-height: 48px;
  padding: 0 var(--dn-gap-xl);
  border-bottom: 1px solid var(--dn-line-soft);
  background: var(--dn-surface-1);
}
.dn-brand { display: flex; align-items: center; gap: var(--dn-gap-md); flex: none; }
/* The mark is an outlined square carrying the brand glyph rather than a solid fill:
   at this size a filled block reads as a button and competes with the primary action
   in the page head, while the outline reads as identity. The tint is derived from the
   accent token, so the deployment's own brand colour decides the hue. */
.dn-brand-mark {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  border: 1px solid color-mix(in srgb, var(--dn-accent) 40%, transparent);
  border-radius: var(--dn-radius-xs);
  background: var(--dn-accent-subtle);
  color: var(--dn-accent);
  font-family: var(--dn-mono);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: .06em;
}
/* The hairline that separates the identity mark from the navigation chain. */
.dn-brand-sep { flex: none; width: 1px; height: 16px; background: var(--dn-line-soft); }
.dn-crumbs { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; }
/* The chain is the workbench's only navigation now, so a crumb is a control rather
   than a label: it carries the button reset the top bar's other controls have, and
   states its own hover so an ancestor reads as clickable and the current page does
   not. */
.dn-crumb {
  min-width: 0;
  max-width: 24em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 6px;
  border: 1px solid transparent;
  border-radius: var(--dn-radius-sm);
  background: transparent;
  font: inherit;
  font-size: 12px;
  color: var(--dn-ink-2);
  text-align: left;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}
button.dn-crumb:hover { background: var(--dn-hover); color: var(--dn-ink); }
.dn-crumb.is-current { color: var(--dn-ink); font-weight: 600; cursor: default; }
.dn-crumb-sep { flex: none; color: var(--dn-ink-3); font-size: 11px; }
.dn-actions { display: flex; align-items: center; gap: var(--dn-gap-sm); flex: none; margin-left: auto; }
/* Frame 01 draws the top bar's status as a teal capsule with a leading dot and a
   short label, distinct from the neutral dn-chip used for metadata. The accent is
   the success token rather than the brand alias: the brand alias resolves to the
   label colour in this deployment (#f9fafb), which would paint the capsule text
   the same near-white as the breadcrumb beside it and lose the state entirely. */
.dn-status-capsule {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  height: 22px;
  padding: 0 10px;
  border: 1px solid color-mix(in srgb, var(--dn-ok) 40%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--dn-ok) 15%, transparent);
  color: var(--dn-ok);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}
.dn-status-capsule-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.dn-status-capsule.is-warn {
  border-color: color-mix(in srgb, var(--dn-warn) 40%, transparent);
  background: var(--dn-warn-subtle);
  color: var(--dn-warn);
}
.dn-status-capsule.is-danger {
  border-color: color-mix(in srgb, var(--dn-danger) 40%, transparent);
  background: color-mix(in srgb, var(--dn-danger) 15%, transparent);
  color: var(--dn-danger);
}

/* ── Controls ────────────────────────────────────────────────────────────── */

.dn-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--dn-line);
  border-radius: var(--dn-radius-sm);
  background: transparent;
  color: var(--dn-ink);
  font-size: 12px;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}
.dn-btn:hover:not(.is-disabled) { background: var(--dn-hover); }
.dn-btn.is-disabled, .dn-btn:disabled { opacity: .5; cursor: not-allowed; }
/* ── LAN access chip (top bar) ────────────────────────────────────────────────
   A compact link chip beside the read-only badge. Neutral by default; the "not
   ready" state borrows the warn tone so it is noticed without shouting. */
.dn-lan-chip {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  max-width: 280px;
  padding: 0 8px;
  border: 1px solid var(--dn-line);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-2);
  color: var(--dn-ink-2);
  font-size: 11px;
}
.dn-lan-chip.is-pending {
  cursor: pointer;
  color: var(--dn-warn);
  border-color: color-mix(in srgb, var(--dn-warn) 35%, transparent);
  background: color-mix(in srgb, var(--dn-warn) 10%, transparent);
}
.dn-lan-chip-label { flex: none; color: var(--dn-ink-3); }
.dn-lan-chip-url {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: text;
  -webkit-user-select: text;
  color: var(--dn-ink);
  font-family: var(--dn-mono);
}
.dn-lan-chip-btn {
  flex: none;
  padding: 2px 4px;
  border: 0;
  border-radius: var(--dn-radius-xs);
  background: transparent;
  color: var(--dn-accent);
  font-size: 11px;
  cursor: pointer;
}
.dn-lan-chip-btn:hover { background: var(--dn-hover); }
.dn-lan-chip-list {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 220px;
  padding: 6px;
  border: 1px solid var(--dn-line-strong);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-2);
  box-shadow: 0 6px 20px rgba(0, 0, 0, .18);
}
.dn-lan-chip-row { display: flex; align-items: center; gap: 6px; }
.dn-lan-chip-row .dn-lan-chip-url { flex: 1 1 auto; }
/* Frame 06 draws the collection add row as a dashed outline — the same affordance
   the canvas already uses for a not-yet-filled slot, so it reads as "add here"
   rather than as one more solid button among the card controls. */
.dn-btn.is-dashed {
  width: 100%;
  border-style: dashed;
  color: var(--dn-ink-2);
}
.dn-btn.is-dashed:hover {
  border-color: var(--dn-accent);
  color: var(--dn-ink);
}
.dn-btn-primary {
  border-color: transparent;
  background: var(--dn-accent);
  color: var(--dn-accent-ink);
  font-weight: 600;
}
.dn-btn-primary:hover:not(.is-disabled) { background: var(--dn-accent-hover); }
/* A primary button paints its own text in the accent ink, but a dn-meta child
   brings its own grey and wins: on the blue selected row in the relations
   evolution list the secondary line was unreadable. Inside a primary button the
   child has to borrow the button's ink instead of overriding it. */
.dn-btn-primary .dn-meta { color: inherit; opacity: 0.85; }
.dn-btn-danger { border-color: var(--dn-danger); color: var(--dn-danger); }
.dn-icon-btn {
  display: inline-grid;
  place-items: center;
  /* A square glyph control: the fixed size is the whole point, so it must not be
     shrunk by the flex row it sits in. Without this the 28px box was being squeezed
     to 25px in the narrower card columns, which made the trash look oval. */
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--dn-radius-sm);
  background: transparent;
  color: var(--dn-ink-2);
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}
.dn-icon-btn:hover { background: var(--dn-hover); color: var(--dn-ink); }
.dn-icon-btn.is-active { background: var(--dn-active); color: var(--dn-ink); }
/* Frame 06 draws each rule card's and relation card's remove control as a red trash
   glyph. The colour needs its own class rather than an inline style: the SVG child
   inherits the class rule on the button, so an inline colour on the button never
   reaches it. */
.dn-icon-btn.is-danger { color: var(--dn-danger); }
.dn-icon-btn.is-danger:hover { color: var(--dn-danger); background: color-mix(in srgb, var(--dn-danger) 14%, transparent); }
/* The top bar's glyph controls are outlined chips rather than bare glyphs. Scoped to
   the top bar because .dn-icon-btn is shared with five stage views, where a border
   would box in every inline remove/zoom control. Declared after the base rule so the
   base rule stays the first .dn-icon-btn block in the sheet. */
.dn-topbar .dn-icon-btn {
  border-color: var(--dn-line-soft);
  background: var(--dn-surface-2);
}
.dn-topbar .dn-icon-btn:hover { border-color: var(--dn-line); background: var(--dn-hover); }

.dn-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  padding: 2px 7px;
  border: 1px solid var(--dn-line-soft);
  border-radius: 999px;
  color: var(--dn-ink-2);
  font-size: 11px;
  white-space: nowrap;
}
.dn-chip.is-ok { border-color: var(--dn-ok); color: var(--dn-ok); }
.dn-chip.is-warn { border-color: var(--dn-warn); color: var(--dn-warn); }
.dn-chip.is-danger { border-color: var(--dn-danger); color: var(--dn-danger); }

/* The preset chips a lines field offers above its rows. Dashed rather than solid so
   an offered word cannot be mistaken for a value the record already holds. */
.dn-preset-groups { display: flex; flex-direction: column; gap: 4px; margin-bottom: 6px; }
.dn-preset-group { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.dn-preset-group-label { flex: none; color: var(--dn-ink-3); font-size: 11px; }
.dn-preset-chip {
  display: inline-flex;
  align-items: center;
  flex: none;
  padding: 2px 7px;
  border: 1px dashed var(--dn-line-soft);
  border-radius: 999px;
  background: transparent;
  color: var(--dn-ink-2);
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
}
.dn-preset-chip:hover { background: var(--dn-hover); }
.dn-preset-chip.is-used { cursor: default; opacity: 0.45; }

/* ── Body: main + inspector ──────────────────────────────────────────────── */

.dn-body { display: flex; flex: 1 1 auto; min-height: 0; min-width: 0; }
/* The row primitive shared by the canvas index, the story dock and the Canon
   directory listing. It used to double as the left navigation's stage row; that
   column is gone, and what is left is the plain list row the three surfaces draw. */
.dn-nav-item {
  display: flex;
  align-items: center;
  gap: var(--dn-gap-sm);
  width: 100%;
  min-width: 0;
  padding: 6px var(--dn-gap-sm);
  border: 1px solid transparent;
  border-radius: var(--dn-radius-sm);
  background: transparent;
  color: var(--dn-ink-2);
  text-align: left;
  font-size: 12px;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}
.dn-nav-item:hover { background: var(--dn-hover); color: var(--dn-ink); }
.dn-nav-item.is-active {
  background: var(--dn-active);
  color: var(--dn-ink);
  font-weight: 600;
}
.dn-nav-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 10-canvas-index-and-story-dock.html prints the node's contract id in monospace
   between the title and the kind label. It ellipsises rather than wrapping: the
   id is a fixed token, so half of one is still recognisable, and the row's height
   must stay constant in a long index. */
.dn-nav-id {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dn-ink-3);
  font-family: var(--dn-mono);
  font-size: 10px;
}
.dn-nav-arrow { flex: none; display: inline-flex; align-items: center; color: var(--dn-ink-3); }
.dn-nav-meta { flex: none; margin-left: auto; color: var(--dn-ink-3); font-size: 11px; }
.dn-nav-item.is-active .dn-nav-meta { color: var(--dn-ink-2); }

/* 设定目录 row — the design draws each entry as a card: a square glyph tile, the
   title with its one-line digest stacked beside it, and a trailing chevron. The
   base .dn-nav-item stays the plain list row other surfaces use, so the card is
   layered on rather than replacing it. */
.dn-canon-row {
  gap: var(--dn-gap-sm);
  padding: 12px 14px;
  border: 1px solid var(--dn-line);
  border-radius: 8px;
  background: var(--dn-surface-1);
  color: var(--dn-ink);
  font-size: 13px;
}
.dn-canon-row:hover { background: var(--dn-surface-2); }
.dn-canon-row-icon {
  flex: 0 0 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 1px solid var(--dn-line);
  border-radius: 8px;
  background: var(--dn-surface-2);
  color: var(--dn-canon-accent);
}
.dn-canon-row-body { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1 1 auto; }
.dn-canon-row-title { color: var(--dn-ink); font-size: 13px; font-weight: 600; }
.dn-canon-row-sub { color: var(--dn-ink-2); font-size: 12px; line-height: 1.45; }
.dn-canon-row-probe { flex: 0 0 auto; font-size: 11px; padding: 2px 8px; }
.dn-canon-row-chevron { flex: 0 0 auto; color: var(--dn-ink-3); font-size: 16px; line-height: 1; }

/* The 设定 stage fills the workbench body and scrolls inside its own panes. Every
   level of that chain must be a bounded flex item: a flex child defaults to an
   automatic minimum height, so without this the pane grows past the stage and the
   overflow is clipped rather than scrolled. */
.dn-canon-stage { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }

/* 分类目录 heading block above the 设定目录 list, and the 共 N 个条目 tally under it. */
/* 设定目录 drawer head — 目录 chip + the drawer title + its path, tally right. */
.dn-canon-dir-bar {
  display: flex;
  align-items: center;
  gap: var(--dn-gap-sm);
  padding: 10px 16px;
  border-bottom: 1px solid var(--dn-line-soft);
}
.dn-canon-dir-bar-chip {
  flex: none;
  padding: 2px 8px;
  border: 1px solid var(--dn-line);
  border-radius: 6px;
  background: var(--dn-surface-2);
  color: var(--dn-ink-2);
  font-size: 11px;
}
.dn-canon-dir-bar-title { color: var(--dn-ink); font-size: 14px; font-weight: 600; }
.dn-canon-dir-bar-path { color: var(--dn-ink-3); font-family: var(--dn-mono); font-size: 12px; }
/* 筛选条目 sits to the left of the field, not above it. */
.dn-canon-filter {
  display: flex;
  align-items: center;
  gap: var(--dn-gap-sm);
  padding: 10px 16px;
  border-bottom: 1px solid var(--dn-line-soft);
}
.dn-canon-filter-label { flex: none; color: var(--dn-ink-2); font-size: 12px; }
/* The open record's own name, under the back bar (世界规则 / 境界阶段 / 角色档案). */
.dn-canon-record-title-row {
  display: flex;
  align-items: baseline;
  gap: var(--dn-gap-sm);
  padding: var(--dn-gap-md) 16px 0;
}
.dn-canon-record-title {
  margin: 0;
  color: var(--dn-ink);
  font-size: 18px;
  font-weight: 700;
  line-height: 1.3;
}
/* A collection block's head: the file it lives in, its name, and its tally. */
.dn-collection-head { display: flex; flex-direction: column; gap: 3px; }
.dn-collection-head-path { color: var(--dn-ink-3); font-family: var(--dn-mono); font-size: 11px; }
.dn-collection-head-label { color: var(--dn-ink); font-size: 13px; font-weight: 600; }
.dn-collection-head-count { color: var(--dn-ink-3); font-size: 12px; }
.dn-canon-dir-head { padding: var(--dn-gap-md) 16px 0; }
.dn-canon-dir-title { color: var(--dn-ink); font-size: 13px; font-weight: 600; }
.dn-canon-dir-path { margin-top: 2px; color: var(--dn-ink-3); font-family: var(--dn-mono); font-size: 11px; }
.dn-canon-dir-foot { padding: 12px 16px; color: var(--dn-ink-3); font-size: 12px; }

.dn-main { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; background: var(--dn-surface); }

/* Frame 01 band 3 draws the status line as one left-aligned monospace run led by
   a green state dot and joined by interpuncts. */
.dn-status {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 28px;
  min-height: 28px;
  padding: 0 var(--dn-gap-md);
  border-top: 1px solid var(--dn-line-soft);
  background: var(--dn-surface-1);
  color: var(--dn-ink-2);
  font-family: var(--dn-mono);
  font-size: 11px;
}
.dn-status-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--dn-ok); }
.dn-status-sep { color: var(--dn-ink-3); }

/* ── Panes ───────────────────────────────────────────────────────────────── */

.dn-pane { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; }
.dn-pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--dn-gap-md);
  flex: none;
  min-height: 44px;
  padding: var(--dn-gap-sm) var(--dn-gap-lg);
  border-bottom: 1px solid var(--dn-line-soft);
  background: var(--dn-surface);
}
.dn-pane-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 600; }
.dn-pane-sub { margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: var(--dn-ink-3); }
.dn-pane-body { flex: 1 1 auto; min-width: 0; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: var(--dn-gap-lg); }
/* Flush bodies host their own scroller (editor, split layouts), so they must be
   a flex column: without this the child's flex: 1 1 auto cannot fill the pane.
   A relative position makes the pane the containing block for any overlay a view
   anchors to it rather than to the viewport. */
.dn-pane-body.is-flush { padding: 0; display: flex; flex-direction: column; overflow: hidden; position: relative; }
.dn-pane-body.is-narrow { padding: var(--dn-gap-md); }
.dn-scroll { min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; }

/* ── Cards, blocks, notes ────────────────────────────────────────────────── */

/* The landing page is a scrolling document inside the workbench column rather than
   a fixed pane: the gallery plus the 最近编辑 panel are taller than one viewport at
   the narrow widths the workbench actually runs at. */
.dn-library { min-width: 0; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: var(--dn-gap-xl); }
.dn-library-inner { display: flex; flex-direction: column; gap: var(--dn-gap-xl); min-width: 0; max-width: 1180px; margin: 0 auto; }
/* The page head: the stage's own heading at the left, its controls at the right,
   closing with the hairline that separates the head from the gallery. */
.dn-page-head { display: flex; align-items: flex-end; justify-content: space-between; gap: var(--dn-gap-lg); flex-wrap: wrap; padding-bottom: var(--dn-gap-md); border-bottom: 1px solid var(--dn-line-soft); }
.dn-page-head-text { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.dn-page-title { margin: 0; color: var(--dn-ink); font-size: 22px; font-weight: 700; letter-spacing: .01em; }
.dn-page-sub { color: var(--dn-ink-2); font-size: 12px; line-height: 1.7; }
.dn-page-actions { display: flex; align-items: center; gap: var(--dn-gap-sm); flex: none; }

.dn-grid-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: var(--dn-gap-lg); }
/* The 最近编辑 panel sits directly beneath the card grid, filling the rest of the
   column: a titled panel whose table rows run edge to edge under the panel head. */
.dn-recent-edits { border: 1px solid var(--dn-line-soft); border-radius: var(--dn-radius-md); background: var(--dn-surface-1); overflow: hidden; }
.dn-recent-head { padding: 10px var(--dn-gap-lg); border-bottom: 1px solid var(--dn-line-soft); }
.dn-recent-head .dn-card-title { font-size: 12px; letter-spacing: .02em; }
.dn-recent-table { width: 100%; border-collapse: collapse; text-align: left; font-size: 12px; }
.dn-recent-table thead tr { border-bottom: 1px solid var(--dn-line-soft); color: var(--dn-ink-3); }
.dn-recent-table th { padding: 8px var(--dn-gap-lg); font-weight: 400; font-size: 11px; }
.dn-recent-table th.is-right { text-align: right; }
.dn-recent-table td { padding: 9px var(--dn-gap-lg); border-bottom: 1px solid var(--dn-line-soft); }
.dn-recent-table tbody tr:last-child td { border-bottom: none; }
.dn-recent-table tbody tr:hover { background: var(--dn-hover); }
/* The name cell leads with the file glyph and trails with the path, so it is the
   one cell that needs its own flex row rather than a bare text node. */
.dn-recent-cell { display: flex; align-items: center; gap: var(--dn-gap-sm); min-width: 0; }
/* The right cell is a flex row, so the header's text-align cannot reach it: the
   stamp and its stage chip have to be pushed to the edge themselves. */
.dn-recent-table td.is-right .dn-recent-cell { justify-content: flex-end; }
.dn-recent-cell .dn-meta-mono { word-break: normal; }
/* No flex on the row: it is a <tr>, and making it a flex container turns its cells
   into flex items that shrink to their content, which tore the 更新时间 column
   away from its header. Row separation is the border below. */
.dn-recent-row { border-bottom: 1px solid var(--dn-line-soft); }
.dn-recent-row:last-child { border-bottom: none; }
.dn-recent-row td { vertical-align: middle; }
.dn-recent-name { font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dn-card {
  display: flex;
  flex-direction: column;
  gap: var(--dn-gap-sm);
  padding: var(--dn-gap-md);
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-md);
  background: var(--dn-surface-1);
  transition: border-color 140ms ease, background-color 140ms ease;
}
.dn-card.is-interactive { cursor: pointer; text-align: left; }
.dn-card.is-interactive:hover { border-color: var(--dn-line); background: var(--dn-surface-2); }
.dn-card.is-interactive:hover .dn-card-enter { opacity: 0.75; }
.dn-card.is-selected { border-color: var(--dn-accent); }
.dn-card-title { font-size: 13px; font-weight: 600; color: var(--dn-ink); }
.dn-card-btn { display: block; width: 100%; padding: 0; border: 0; background: transparent; color: inherit; text-align: left; cursor: pointer; }
/* A work card is the work's whole representation on the landing page, so it stacks
   its own facts: name + kind, how much exists, the premise, and when it was last
   touched. The premise is clamped rather than wrapped so a long one cannot make one
   card taller than the grid row it sits in. */
.dn-card-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--dn-gap-sm); min-width: 0; }
.dn-card-title-lg { font-size: 16px; font-weight: 700; letter-spacing: .01em; }
/* The card's own body stacks the work's facts; the canon strip and the foot row are
   separated from them by the card's one hairline so the tallies read as a summary
   rather than as more prose. */
.dn-card-body { display: flex; flex-direction: column; gap: var(--dn-gap-sm); min-width: 0; }
.dn-card-meta { font-family: var(--dn-mono); font-size: 11px; color: var(--dn-ink-2); }
.dn-card-audience {
  color: var(--dn-ink-2);
  font-size: 12px;
  line-height: 1.7;
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.dn-card-foot-block { display: flex; flex-direction: column; gap: var(--dn-gap-sm); margin-top: var(--dn-gap-sm); padding-top: var(--dn-gap-md); border-top: 1px solid var(--dn-line-soft); }
.dn-card-canon { font-family: var(--dn-mono); font-size: 11px; color: var(--dn-ink-3); }
.dn-card-head .dn-card-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The kind/audience chip is a whole sentence sharing the head row with the title.
   Left at the chip's default (flex: none, white-space: nowrap) it cannot shrink, so
   it painted up to 579px past the card's own border; here it shrinks and ellipsises
   like the title beside it. The chip's text gets its own element because a flex
   container's anonymous item cannot be reached by text-overflow. */
.dn-card-head .dn-chip { min-width: 0; flex: 0 1 auto; overflow: hidden; }
.dn-card-premise {
  margin-top: var(--dn-gap-sm);
  padding: 10px 12px;
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-2);
  overflow: hidden;
}
/* The clamp lives on the inner span rather than on the padded box: on the box the
   2-line limit is measured against the content box while overflow clips at the
   padding box, so a third line bled into the bottom padding. */
.dn-card-premise-text {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--dn-ink);
  font-size: 12px;
  line-height: 1.7;
}
.dn-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--dn-gap-sm);
  margin-top: var(--dn-gap-sm);
}
/* The card's one call to action, so it carries the accent at rest — the hover
   rule below only deepens it. */
.dn-card-enter { flex: none; color: var(--dn-accent); font-size: 11px; transition: opacity 140ms ease; }
.dn-block { padding: var(--dn-gap-md); border: 1px solid var(--dn-line-soft); border-radius: var(--dn-radius-md); background: var(--dn-surface-1); }
.dn-meta { font-size: 11px; color: var(--dn-ink-2); line-height: 1.6; }
.dn-meta-mono { font-family: var(--dn-mono); font-size: 11px; color: var(--dn-ink-3); word-break: break-all; }
/* Record ids, source paths and confirm tokens are marked monospace. The class carried
   no rule, so those ids rendered in the inherited font. */
.dn-mono { font-family: var(--dn-mono); }
.dn-note {
  display: flex;
  align-items: flex-start;
  gap: var(--dn-gap-sm);
  padding: var(--dn-gap-md);
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-md);
  background: var(--dn-surface-1);
  color: var(--dn-ink-2);
  font-size: 12px;
  line-height: 1.6;
}
.dn-note.is-danger { border-color: var(--dn-danger); background: color-mix(in srgb, var(--dn-danger) 10%, transparent); color: var(--dn-ink); }
.dn-note.is-warn { border-color: var(--dn-warn); background: color-mix(in srgb, var(--dn-warn) 10%, transparent); color: var(--dn-ink); }
.dn-note.is-ok { border-color: var(--dn-ok); background: color-mix(in srgb, var(--dn-ok) 10%, transparent); color: var(--dn-ink); }
.dn-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--dn-gap-sm);
  min-height: 160px;
  padding: var(--dn-gap-xl);
  color: var(--dn-ink-3);
  font-size: 12px;
  text-align: center;
}
.dn-row { display: flex; align-items: center; gap: var(--dn-gap-sm); min-width: 0; }
.dn-spacer { flex: 1 1 auto; }
.dn-stack { display: flex; flex-direction: column; gap: var(--dn-gap-md); min-width: 0; }
.dn-section-label {
  color: var(--dn-ink-3);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: .08em;
  text-transform: uppercase;
}

/* ── Editor ──────────────────────────────────────────────────────────────── */

.dn-editor { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; }
.dn-editor-head {
  display: flex;
  align-items: center;
  gap: var(--dn-gap-md);
  flex: none;
  padding: var(--dn-gap-sm) var(--dn-gap-lg);
  border-bottom: 1px solid var(--dn-line-soft);
}
.dn-editor-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--dn-ink-2); }
.dn-textarea {
  display: block;
  flex: 1 1 auto;
  width: 100%;
  min-height: 0;
  padding: var(--dn-gap-lg) 0;
  border: 0;
  background: transparent;
  color: var(--dn-ink);
  font-family: var(--dn-font);
  font-size: 15px;
  line-height: 1.9;
  resize: none;
  tab-size: 2;
}
/* The scroll wrapper and the measure column must both be flex columns, or the
   textarea's flex sizing has no effect and it falls back to its default 2 rows. */
/* The manuscript block is the design's max-w-3xl: a readable measure centred in the
   column, with the pane's extra width becoming margin rather than line length. It
   carried 34em, which resolved against the 13px this column inherits from the
   workbench rather than the 15px the textarea draws at, so the writing surface froze
   at 442px and a maximised window left most of the pane empty. */
.dn-prose { width: 100%; max-width: 35rem; margin: 0 auto; flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
/* The chapter page is one column: the manuscript, full width.
   It used to be two — the manuscript and a reference sidebar. The sidebar is gone, so
   the column no longer competes for width and the container query that chose the row
   direction has nothing left to switch. */
.dn-chapter-split {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.dn-chapter-prose {
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--dn-surface);
  border-bottom: 1px solid var(--dn-line);
}
.dn-prose-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: var(--dn-gap-xl) var(--dn-gap-lg);
  display: flex;
  flex-direction: column;
}
@container dn-workbench (min-width: 860px) {
  .dn-prose-scroll { padding: 40px 48px; }
}
@container dn-workbench (min-width: 1180px) {
  .dn-prose-scroll { padding: 40px 64px; }
}
/* The event's identity, at the head of the scrolling column.
   The outline sentence is the heading and it is a whole paragraph — 109 characters in
   the first event of 示例作品. Pinned above the scroller it took the entire phone and
   left the manuscript a 245px window; as the first block inside the scroller it costs
   nothing once the writer scrolls, which is what both frames draw. */
.dn-event-identity {
  flex: none;
  padding: 0 0 14px;
  margin-bottom: 18px;
  border-bottom: 1px solid var(--dn-line-soft);
}
.dn-event-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.dn-event-chip {
  padding: 2px 8px;
  border-radius: 4px;
  border-width: 1px;
  border-style: solid;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  white-space: nowrap;
}
/* A sentence used as a heading is still a sentence: it wraps at reading size rather
   than as a display headline, and it is never truncated — the sentence IS the event. */
.dn-event-title {
  font-size: 18px;
  line-height: 1.5;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--dn-ink);
  min-width: 0;
}
.dn-event-title > span {
  display: block;
}
/* The one-line description under a short event title. Interface type, not prose: it
   is the outline's sentence about this event, not part of the manuscript. */
.dn-event-summary {
  margin-top: 6px;
  font-family: var(--dn-font);
  font-size: 12px;
  line-height: 1.65;
  color: var(--dn-ink-2);
}
/* The AI detection band, directly under the event's identity and above the prose.
   Geometry follows frame 24: one bordered panel, the controls on the left, the
   three-way bar and its legend on the right, and the whole thing wrapping to two rows
   below 720px rather than letting the bar squeeze the buttons. */
.dn-zhuque {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid var(--dn-line);
  border-radius: var(--dn-radius-md);
  background: var(--dn-surface-1);
  font-family: var(--dn-font);
}
.dn-zhuque-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.dn-zhuque-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--dn-ink);
}
.dn-zhuque-btn {
  padding: 4px 10px;
  border: 1px solid var(--dn-line);
  border-radius: var(--dn-radius-xs);
  background: var(--dn-surface-2);
  color: var(--dn-ink);
  font-family: var(--dn-font);
  font-size: 12px;
  line-height: 1.6;
  cursor: pointer;
}
.dn-zhuque-btn:hover:not(:disabled) { border-color: var(--dn-line-strong); }
.dn-zhuque-btn-primary {
  border-color: var(--dn-accent);
  background: var(--dn-accent);
  color: var(--dn-accent-ink);
  font-weight: 600;
}
/* A dead button has to look dead: these two go dark precisely when re-running them
   could not produce a different answer, and a writer who cannot tell the difference
   will keep pressing one of them. */
.dn-zhuque-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
/* The jump pair reads as navigation, not as a third action: no fill, and a left border
   that separates them from the two detection buttons they follow. */
.dn-zhuque-jump {
  /* Icon-only, so the horizontal padding that suits a word button would leave the
     glyph floating in a wide box; the pair is meant to read as one narrow control. */
  padding: 4px 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  color: var(--dn-ink-2);
}
.dn-zhuque-count {
  font-family: var(--dn-font);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--dn-ink-3);
  white-space: nowrap;
}
.dn-zhuque-quota {
  font-size: 11px;
  color: var(--dn-ink-3);
  white-space: nowrap;
}
.dn-zhuque-quota strong {
  color: var(--dn-accent);
  font-weight: 600;
}
.dn-zhuque-notice {
  margin: 6px 0 0;
  font-family: var(--dn-font);
  font-size: 11px;
  line-height: 1.6;
  color: var(--dn-warn);
}
.dn-zhuque-readout {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.dn-zhuque-bar {
  display: flex;
  width: 200px;
  height: 8px;
  border: 1px solid var(--dn-line);
  border-radius: 999px;
  overflow: hidden;
  background: var(--dn-surface);
}
.dn-zhuque-seg { height: 100%; }
.dn-zhuque-legend {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  font-family: var(--dn-font-mono, var(--dn-font));
}
.dn-zhuque-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--dn-ink-2);
}
.dn-zhuque-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
}
/* The three verdict colours. Human reuses the ok role because "not AI" is the good
   outcome; the other two are warnings, escalating from suspected to certain. */
.dn-flag-human { background: var(--dn-ok); }
.dn-flag-suspected { background: var(--dn-warn); }
.dn-flag-ai { background: var(--dn-danger); }
@container dn-workbench (max-width: 720px) {
  .dn-zhuque { flex-direction: column; align-items: stretch; }
  .dn-zhuque-bar { width: 100%; }
}
/* The event identity band: the outline sentence is the heading, and that sentence
   runs to a hundred-odd characters. Beside the word count and three actions it was
   squeezed to a third of the band and stood 168px tall — on a phone that alone left
   the prose a 245px window, so the writer could not scroll the manuscript. The two
   stack by default and only share a row once the panel is wide enough to hold them. */
.dn-event-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dn-event-head-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
}
@container dn-workbench (min-width: 860px) {
  .dn-event-head {
    flex-direction: row;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }
  .dn-event-head-actions {
    justify-content: flex-end;
  }
}

.dn-textarea:focus { outline: none; }
/* The prose surface. It is the chapter's one and only writing surface: the body is
   prose, not Markdown, so there is nothing a preview could render that this does not
   already show. Type size, line height, tracking and the two-character indent are the
   frames' own novel-text rule (frame 24), stated in rem/em so they follow the reader's
   font size. white-space: pre-wrap keeps a soft break inside one block — five
   machine-boot lines in one corpus chapter — on its own line. */
.dn-prose-edit {
  flex: 1 1 auto;
  min-height: 0;
  padding: var(--dn-gap-lg) 0 var(--dn-gap-xl);
  color: var(--dn-ink);
  font-family: var(--dn-font-serif);
  /* 霞鹜文楷 ships Regular and Medium only, so this asks for a cut below 400 that no
     face provides: the browser resolves it to the Regular it has and synthesizes
     nothing, which is the weight this face should be set at. The declaration earns its
     place on the fallback path — a machine without the theme's font falls through to
     Noto Serif SC, whose variable axis does reach an ExtraLight, so the prose stays
     light there too instead of jumping back to regular. */
  font-weight: 300;
  font-size: 1.0625rem;
  line-height: 2.15;
  letter-spacing: 0.02em;
  white-space: pre-wrap;
  outline: none;
  tab-size: 2;
}
/* The region is a page of prose, not a control: a focus ring around the whole chapter
   reads as a selected box, and the caret is already the affordance. The base rule
   the base .dn-root :focus-visible rule (styles.js:192) sets a 2px accent outline at equal
   specificity, so the pseudo-class has to be restated here to win on source order. */
.dn-prose-edit:focus,
.dn-prose-edit:focus-visible { outline: none; }
/* Blocks are the region's element children, one paragraph per block. The spacing is
   the blank line the source file writes between them, so what the writer sees is what
   the file will hold. */
.dn-prose-edit > * { margin: 0 0 1.5em; text-indent: 2em; }
.dn-prose-edit > *:last-child { margin-bottom: 0; }
.dn-prose-edit > p:empty::after { content: "\\200B"; }
/* A scene break is a block whose whole content is three asterisks. Drawn rather than
   typed: the asterisks live in a a content declaration, so they are never in a text
   node and can never be serialised back as prose. */
.dn-prose-edit > [data-dn-block="break"] {
  margin: 2em 0;
  text-indent: 0;
  text-align: center;
  color: var(--dn-ink-3);
  letter-spacing: 0.6em;
  user-select: none;
}
.dn-prose-edit > [data-dn-block="break"]::before { content: "***"; }
/* An inline setting marker. The chip is a pointer, not a copy: its name is drawn from
   data-dn-anchor-label through ::before rather than held as a text node, so
   selecting and dragging a chip cannot leave the name behind as prose. Geometry is
   frame 24's chip — px-1.5 py-0.5 rounded, baseline-aligned, a touch smaller than
   the prose so it reads as a label inside the sentence. */
.dn-prose-anchor {
  display: inline-flex;
  align-items: baseline;
  gap: 0.25em;
  margin: 0 0.25em;
  padding: 0.125em 0.375em;
  border: 1px solid var(--dn-accent);
  border-radius: var(--dn-radius-xs);
  background: var(--dn-accent-subtle);
  color: var(--dn-accent);
  font-family: var(--dn-font);
  /* The prose is set light, and a chip is not prose: it states its own regular so the
     label inside the sentence does not go thin with the text around it. */
  font-weight: 400;
  font-size: 0.8em;
  letter-spacing: 0;
  line-height: 1.6;
  text-indent: 0;
  white-space: nowrap;
  vertical-align: baseline;
  cursor: default;
  user-select: none;
}
.dn-prose-anchor::before { content: attr(data-dn-anchor-label); }
/* An AI-detection highlight over a span of prose.
   A wash plus a rule under the baseline, never a solid fill: at 17px serif a filled
   block of a hundred characters stops reading as prose. The underline is what makes it
   legible as a mark; the wash is what makes it findable while scrolling.
   The span stays fully editable — no contenteditable="false" (that is the chip's
   mechanism, and it would stop the caret entering the span). box-decoration-break
   is what keeps the rule continuous when the span wraps across lines. */
.dn-prose-highlight {
  background: var(--dn-flag);
  box-shadow: inset 0 -1px 0 var(--dn-flag-line);
  border-radius: var(--dn-radius-xs);
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}
/* The same span after the writer edited it. Still marked, deliberately quieter: the
   verdict it carries is historical, and drawing it as loudly as a live one would tell
   the writer their edited sentence is still flagged as AI. */
.dn-prose-highlight[data-dn-highlight-revised="true"] {
  background: var(--dn-flag-past);
  box-shadow: inset 0 -1px 0 var(--dn-flag-past-line);
}
/* The label that names a highlighted span. Same shape as a chip because it is the same
   kind of object — a note inside the sentence — but tinted by the flag role so it is
   not mistaken for a canon marker. It is NOT part of the prose: it carries
   data-dn-anchor, which is how readProse knows to skip it. */
.dn-prose-flag-label {
  display: inline-flex;
  align-items: baseline;
  gap: 0.25em;
  margin: 0 0.25em;
  padding: 0.125em 0.375em;
  border: 1px solid var(--dn-flag-line);
  border-radius: var(--dn-radius-xs);
  background: var(--dn-flag);
  color: var(--dn-danger);
  font-family: var(--dn-font);
  font-weight: 400;
  font-size: 0.75em;
  letter-spacing: 0;
  line-height: 1.6;
  text-indent: 0;
  white-space: nowrap;
  vertical-align: baseline;
  cursor: default;
  user-select: none;
}
.dn-prose-flag-label::before { content: attr(data-dn-highlight-label); }
.dn-prose-flag-label[data-dn-highlight-revised="true"] {
  border-color: var(--dn-flag-past-line);
  background: var(--dn-flag-past);
  color: var(--dn-ink-2);
}
/* The paragraph the voice is reading. The same mark the reader used: a tinted slab
   plus a rule down the leading edge, drawn as an inset shadow because a border would
   widen the box and re-wrap the paragraph the moment the voice reached it. */
.dn-prose-edit [data-dn-speaking="true"] {
  background: var(--dn-accent-subtle);
  box-shadow: inset 2px 0 0 var(--dn-accent);
  border-radius: var(--dn-radius-xs);
  transition: background 0.2s, box-shadow 0.2s;
}
/* The wrapper is shared by two shapes: the prose surface, where the textarea is the
   scroller and this box must never clip, and plain vertical stacks (the canon directory's
   list and topology branches) that have no inner scroller at all. Clipping here makes the
   second shape a dead end: everything past the first screenful is unreachable. */
.dn-editor-scroll { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; padding: 0 var(--dn-gap-xl); }
.dn-field {
  box-sizing: border-box;
  width: 100%;
  margin-top: var(--dn-gap-sm);
  padding: 7px 9px;
  border: 1px solid var(--dn-line);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface);
  color: var(--dn-ink);
  font-family: var(--dn-mono);
  font-size: 11px;
  line-height: 1.5;
}
.dn-field:focus { border-color: var(--dn-accent); outline: none; }
/* A stacked cell in the narrow grid gives its control the whole cell, and the
   control tightens its own box to match. Frame 06 packs four cells across a card, so
   each is ~53px wide; the field's default 9px side padding plus the native dropdown
   arrow left room for barely one Chinese character and clipped the option text. The
   padding is trimmed here rather than widening the cell, because the four-across row
   is what the frame draws. */
.dn-chapter-meta-row.is-stacked dd > .dn-field {
  flex: 1 1 auto;
  min-width: 0;
  width: 100%;
  padding-left: 5px;
  padding-right: 3px;
}
/* dn-input / dn-input-list are the long-form vocabulary the wizard and the
   chapter editor use for prose-sized fields. They are a separate name from
   .dn-field (the compact mono control the panels use) but share the same box,
   so the two never drift apart visually. */
.dn-input,
.dn-input-list {
  box-sizing: border-box;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--dn-line);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface);
  color: var(--dn-ink);
  font-family: var(--dn-font);
  font-size: 12px;
  line-height: 1.7;
}
.dn-input:focus,
.dn-input-list:focus { border-color: var(--dn-accent); outline: none; }
.dn-input:disabled,
.dn-input-list:disabled { opacity: .6; cursor: not-allowed; }
/* Multi-line fields grow with their own content instead of collapsing to the UA
   default 2 rows, and stay writer-resizable. */
textarea.dn-input { min-height: 3.5em; resize: vertical; }
textarea.dn-input-list { min-height: 6em; resize: vertical; }
/* A block wrapper for a label + control + hint. It deliberately carries no
   border, background or padding: the box belongs to the control. Drawing it on an
   inline label element whose child is block-level fragments the border, which is
   what made the wrapped fields look like a broken half-drawn box. */
.dn-field-block { display: block; margin-top: var(--dn-gap-sm); }
.dn-field-block > .dn-meta { display: block; margin-bottom: 4px; }
.dn-field-block > .dn-row { margin-bottom: 4px; }
.dn-field-block > .dn-input,
.dn-field-block > .dn-input-list { margin-top: 0; }
.dn-action-row { display: flex; align-items: center; gap: var(--dn-gap-sm); flex-wrap: wrap; margin-top: var(--dn-gap-sm); }

/* ── Split layouts (screenplay / production) ─────────────────────────────── */

.dn-split { display: grid; gap: var(--dn-gap-md); flex: 1 1 auto; min-width: 0; min-height: 0; }
.dn-split-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
.dn-ref { display: flex; flex-direction: column; min-width: 0; min-height: 0; border: 1px solid var(--dn-line-soft); border-radius: var(--dn-radius-md); background: var(--dn-surface-1); overflow: hidden; }
.dn-ref-body { flex: 1 1 auto; min-width: 0; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: var(--dn-gap-md); }
.dn-ref-hit { display: block; width: 100%; padding: 6px var(--dn-gap-sm); border: 0; border-radius: var(--dn-radius-sm); background: transparent; color: var(--dn-ink-2); text-align: left; font-family: var(--dn-mono); font-size: 11px; line-height: 1.6; cursor: pointer; }
.dn-ref-hit:hover { background: var(--dn-hover); color: var(--dn-ink); }
.dn-ref-hit.is-active { background: var(--dn-active); color: var(--dn-ink); }
.dn-pre {
  margin: 0;
  padding: var(--dn-gap-md);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface);
  color: var(--dn-ink-2);
  font-family: var(--dn-mono);
  font-size: 11px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
}
.dn-pre.is-scroll { max-height: 220px; overflow: auto; }

/* ── Work overview: hero, facts, stage entries, settings entries ─────────── */

/* The overview is a reading page, not a reader: a full-width hero over two paired
   columns of short lists. It used to be the two-pane document shell that hosted the
   canon editors, and every class this stage now emits was unstyled, so the browser
   fell back to block flow — the hero collapsed to a 300px column and the eight
   digest tallies each took a line, pushing 进入创作 and 设定目录 off the screen. */
/* auto-fit rather than two fixed tracks: the workbench is a resizable column, so at
   200% zoom the host is only ~420px and two 300px tracks would crush the lists. */
.dn-overview { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: var(--dn-gap-xl); align-content: start; min-width: 0; padding: var(--dn-gap-xl); overflow-y: auto; overscroll-behavior: contain; }
/* A panel head that carries an action beside its label: the label keeps its own
   row when no action is offered, so the head is a row only when there is one. */
.dn-overview-panel-head { display: flex; align-items: center; justify-content: space-between; gap: var(--dn-gap-sm); }
.dn-overview-panel-head .dn-section-label { margin-bottom: 0; }
.dn-overview-hero { grid-column: 1 / -1; min-width: 0; padding: var(--dn-gap-lg); border: 1px solid var(--dn-line-soft); border-radius: var(--dn-radius-md); background: var(--dn-surface-1); }
/* A titled panel: every lower region on the page shares one frame so the page reads
   as three bands rather than three unrelated widgets. */
.dn-overview-panel { grid-column: 1 / -1; min-width: 0; padding: var(--dn-gap-lg); border: 1px solid var(--dn-line-soft); border-radius: var(--dn-radius-md); background: var(--dn-surface-1); }
.dn-overview-panel > .dn-section-label { margin-bottom: var(--dn-gap-md); }
/* Inside the paired row a panel is one column, not a full-width band: the span
   above belongs to the page grid, and inheriting it here stacked 作品信息 and
   设定进度 into two rows instead of the design's two columns. */
.dn-overview-columns > .dn-overview-panel { grid-column: auto; }
.dn-overview-title-row { display: flex; align-items: baseline; gap: var(--dn-gap-sm); flex-wrap: wrap; min-width: 0; }
/* Genre and audience are whole phrases; at the narrowest host they are wider than the
   row, so they shrink and ellipsise rather than paint past the hero's edge. */
.dn-overview-title-row .dn-chip { min-width: 0; flex: 0 1 auto; overflow: hidden; }
.dn-overview-title { margin: 0; color: var(--dn-ink); font-size: 20px; font-weight: 700; letter-spacing: .01em; }
.dn-overview-premise { max-width: 78ch; margin: var(--dn-gap-sm) 0 0; color: var(--dn-ink-2); font-size: 12px; line-height: 1.8; }
/* The counts the Host already computed, as one row per measured category: name,
   count, and a bar whose length is that count relative to the largest one shown.
   The bar is a real proportion of what was measured, never an invented completion
   percentage — a category the Host did not measure is not drawn at all. */
.dn-overview-digest { display: flex; flex-direction: column; gap: var(--dn-gap-sm); margin: 0; }
.dn-overview-stat { display: grid; grid-template-columns: 6.5em 1fr auto; align-items: center; gap: var(--dn-gap-md); padding: 7px 0; border-top: 1px solid var(--dn-line-soft); }
.dn-overview-stat:first-child { border-top: 0; padding-top: 0; }
.dn-overview-stat:last-child { padding-bottom: 0; }
.dn-overview-stat dt { color: var(--dn-ink-2); font-size: 12px; }
/* The share of the largest measured category, beside the bar that draws it. */
.dn-overview-stat-pct { min-width: 3.4em; color: var(--dn-ink-3); font-size: 11px; font-family: var(--dn-mono); text-align: right; white-space: nowrap; }
.dn-overview-stat dd { margin: 0; color: var(--dn-ink); font-size: 12px; text-align: right; font-family: var(--dn-mono); white-space: nowrap; }
/* The 伏笔资产 row's own split — 已回收 / 推进中 — sits beside its count rather than in
   the bar, which is a proportion and cannot show two states at once. */
.dn-overview-stat-tail { display: inline-flex; align-items: baseline; justify-content: flex-end; gap: var(--dn-gap-sm); }
.dn-overview-stat-note { color: var(--dn-ink-3); font-size: 11px; white-space: nowrap; }
.dn-overview-bar { height: 6px; border-radius: 999px; background: var(--dn-surface-2); overflow: hidden; }
.dn-overview-bar-fill { display: block; height: 100%; border-radius: 999px; background: var(--dn-accent); }
/* The paired short lists: 作品信息 beside 最近编辑, then 进入创作 beside 设定目录. */
.dn-overview-columns { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: var(--dn-gap-lg); min-width: 0; }
.dn-overview-facts-block,
.dn-overview-edits-block,
.dn-overview-stages,
.dn-overview-canon { min-width: 0; }
.dn-overview-edits { display: flex; flex-direction: column; margin-top: var(--dn-gap-sm); }
.dn-overview-edit-row { display: flex; align-items: center; gap: var(--dn-gap-sm); min-width: 0; padding: 5px 0; border-bottom: 1px solid var(--dn-line-soft); }
.dn-overview-edit-row:last-child { border-bottom: none; }
.dn-overview-edit-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
/* The stamp and the stage chip are short fixed strings. The row gives its slack to
   the name, so neither of these may wrap mid-phrase. */
.dn-overview-edit-row .dn-meta,
.dn-overview-edit-row .dn-chip { white-space: nowrap; }
/* The design's own 4-up grid: eight stages land as two rows of four. */
.dn-stage-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--dn-gap-sm); margin-top: var(--dn-gap-sm); }
/* The settings record's editor heads its own form with a small coloured outline
   glyph. The frame draws every kind's glyph in the same brand teal, so one accent
   colour covers all of them and no per-kind override is declared. */
.dn-canon-section-icon { flex: none; display: inline-flex; align-items: center; color: var(--dn-canon-accent); }

/* 创作契约: the four authored contract lists, folded so the panel is a summary
   rather than a wall of prose. The native disclosure triangle is suppressed in
   favour of the row's own chevron, which keeps the marker inside the row grid. */
.dn-contract-row { border-bottom: 1px solid var(--dn-line-soft); }
.dn-contract-row:last-child { border-bottom: none; }
.dn-contract-head { display: flex; align-items: center; gap: var(--dn-gap-sm); padding: 9px 0; cursor: pointer; list-style: none; }
.dn-contract-head::-webkit-details-marker { display: none; }
.dn-contract-head:hover .dn-contract-title { color: var(--dn-ink); }
.dn-contract-title { color: var(--dn-ink-2); font-size: 12px; }
/* The open row is the one being read, so it carries the accent — the chevron and
   the title together. The count stays a neutral chip either way. */
.dn-contract-row[open] .dn-contract-title { color: var(--dn-accent); font-weight: 600; }
.dn-contract-row[open] .dn-contract-head > svg { color: var(--dn-accent); }
.dn-contract-count { flex: none; padding: 1px 8px; border: 1px solid var(--dn-line-soft); border-radius: 999px; color: var(--dn-ink-3); font-family: var(--dn-mono); font-size: 11px; }
.dn-contract-list { display: flex; flex-direction: column; gap: 8px; margin: 0 0 var(--dn-gap-md); padding: 0; list-style: none; }
.dn-contract-item { position: relative; padding-left: var(--dn-gap-lg); color: var(--dn-ink-2); font-size: 12px; line-height: 1.7; }
.dn-contract-item::before { content: ''; position: absolute; top: 0.62em; left: 4px; width: 5px; height: 5px; border-radius: 50%; background: var(--dn-accent); }

.dn-facts { display: flex; flex-direction: column; margin: var(--dn-gap-md) 0 0; }
/* Each fact is one row with the value against the panel's right edge, separated
   by a hairline — the design's table shape rather than a ragged label/value list. */
.dn-fact { display: flex; align-items: baseline; justify-content: space-between; gap: var(--dn-gap-md); min-width: 0; padding: 7px 0; border-top: 1px solid var(--dn-line-soft); }
.dn-fact:first-child { border-top: 0; padding-top: 0; }
.dn-fact:last-child { padding-bottom: 0; }
.dn-fact dt { flex: none; color: var(--dn-ink-3); font-size: 11px; }
.dn-fact dd { min-width: 0; margin: 0; color: var(--dn-ink); font-size: 12px; text-align: right; overflow-wrap: anywhere; }
.dn-fact-path { font-family: var(--dn-mono); font-size: 11px; color: var(--dn-ink-2); }

.dn-doc-tabs { display: flex; align-items: center; gap: 2px; flex: none; flex-wrap: wrap; padding-bottom: var(--dn-gap-sm); border-bottom: 1px solid var(--dn-line-soft); }
.dn-doc-tab {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  max-width: 260px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: var(--dn-radius-sm);
  background: transparent;
  color: var(--dn-ink-2);
  font-size: 12px;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}
.dn-doc-tab:hover { background: var(--dn-hover); color: var(--dn-ink); }
.dn-doc-tab.is-active { background: var(--dn-active); color: var(--dn-ink); font-weight: 600; }
.dn-doc-kind { flex: none; color: var(--dn-ink-3); font-size: 10px; }
.dn-doc-tab.is-active .dn-doc-kind { color: var(--dn-ink-2); }
.dn-doc-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* Reading surface for long planning documents: generous measure, comfortable
   line height, and its own scroll region. */

/* ── Chapter metadata: kept out of the writing surface ───────────────────── */

.dn-chapter-meta { flex: none; border-bottom: 1px solid var(--dn-line-soft); background: var(--dn-surface-1); }
.dn-chapter-meta > summary {
  display: flex;
  align-items: center;
  gap: var(--dn-gap-sm);
  padding: 6px var(--dn-gap-lg);
  color: var(--dn-ink-2);
  font-size: 11px;
  cursor: pointer;
  list-style: none;
}
/* In the sidebar the disclosure is a card in a narrow column, not a full-width
   bar: the bar's horizontal padding would leave the label and its badges no room,
   and the flex row would then wrap 结构化事件 one character per line. */
/* The sidebar is the only scroller, as the design draws it: its aside scrolls and the
   panels inside it do not. A capped panel body put a second scrollbar inside the first,
   so opening 章节属性 showed a scroll box rather than the properties. */
.dn-chapter-meta > summary::-webkit-details-marker { display: none; }
.dn-chapter-meta > summary:hover { color: var(--dn-ink); }
.dn-chapter-meta-body { padding: 0 var(--dn-gap-lg) var(--dn-gap-md); max-height: 240px; overflow-y: auto; }
.dn-chapter-meta-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; margin: 0; }
.dn-chapter-meta-row { display: flex; align-items: baseline; gap: var(--dn-gap-sm); min-width: 0; grid-column: 1 / -1; }
/* Field packing follows frame 06, which packs cells by how much of the ROW they take
   rather than by a fixed column count: 书名 takes half a row, 题材 a quarter of one.
   Two markers carry that — half / quarter for the width, and stacked for where the
   label goes. They are deliberately independent: the frame draws 前提 with its
   label inline at half width, and 题材 stacked at quarter width, so one marker cannot
   imply the other. Widths are declared per grid below, since half a row is 1 of 2
   columns in the default grid and 2 of 4 in frame 06's four-column one. */
.dn-chapter-meta-row.is-half { grid-column: span 1; }
.dn-chapter-meta-row.is-quarter { grid-column: span 1; }
/* A stacked cell puts the label above the control: the column is too narrow for the
   8em label column the inline rows use, and the label would otherwise clip it. */
.dn-chapter-meta-row.is-stacked { flex-direction: column; align-items: stretch; gap: 2px; }
.dn-chapter-meta-row.is-stacked dt { width: auto; }
/* A block that owns its own sub-grid (a nested object, a collection) spans the
   parent grid rather than sitting in one of its columns. */
.dn-span-all { grid-column: 1 / -1; }
.dn-chapter-meta-row dt { flex: none; width: 8em; color: var(--dn-ink-3); font-family: var(--dn-mono); font-size: 11px; }
.dn-chapter-meta-row dd { flex: 1 1 auto; min-width: 0; margin: 0; color: var(--dn-ink-2); font-size: 11px; line-height: 1.7; overflow-wrap: anywhere; }
/* Frame 06's 作品信息 panel packs four cells to a row: 书名 beside 副标题, then 前提
   beside 题材 and 受众. The relation card uses the same four-column grid for its four
   descriptors and the two field pairs under them, so one grid class serves both. */
.dn-chapter-meta-list.is-cols-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.dn-chapter-meta-list.is-cols-4 .dn-chapter-meta-row.is-half { grid-column: span 2; }
.dn-chapter-meta-list.is-cols-4 .dn-chapter-meta-row.is-quarter { grid-column: span 1; }
/* A cardLayout: 'stacked' card body gives every field the card's full width, one per
   line. The author asked for this over the mockup's two-column rule card: measured at
   their 1929px window, the split body left 法则陈述 a 548px box only 58px tall — a
   two-row statement already scrolled behind its own scrollbar — and put 边界与例外 in a
   400px column. Scoped to the collection item, because the plain .dn-chapter-meta-list
   class is also the chapter-metadata grid and the nested-object grid. */
.dn-canon-collection-item .dn-chapter-meta-list.is-stacked-rows { grid-template-columns: minmax(0, 1fr); gap: 10px; }
/* The label sits above its control: the row is the card's full width now, and the
   inline 8em label column would only steal width from the box being written in. */
.dn-canon-collection-item .dn-chapter-meta-list.is-stacked-rows .dn-chapter-meta-row { flex-direction: column; align-items: stretch; gap: 2px; }
.dn-canon-collection-item .dn-chapter-meta-list.is-stacked-rows .dn-chapter-meta-row dt { width: auto; }
/* The real rules run to 419 characters, so a four-row box still clipped the longest
   boundary at 57px of content height. The field sizes to its own value instead — exact
   regardless of font metrics — with a cap so one pathological value cannot push the
   panel off the drawer. Same treatment the 成长阶梯 table cells already use. */
.dn-canon-collection-item .dn-chapter-meta-list.is-stacked-rows textarea.dn-input { field-sizing: content; max-height: 260px; }
/* A headless card's remove control moves to the card's own corner. On a pointer device
   it stays out of the way until the card is hovered or one of its fields has focus; a
   touch device has no hover, so there it is simply always visible. While hidden it takes
   no pointer events — an invisible delete button over a text box is a hazard. */
.dn-canon-item-remove { position: absolute; top: 6px; right: 6px; }
@media (hover: hover) {
  .dn-canon-item-remove { opacity: 0; pointer-events: none; transition: opacity 140ms ease; }
  .dn-canon-collection-item:hover > .dn-canon-item-remove,
  .dn-canon-collection-item:focus-within > .dn-canon-item-remove { opacity: 1; pointer-events: auto; }
}
/* Frame 06 draws the relation cards as three side-by-side columns. The host is a grid
   so the three stay equal; the container query below falls back to the stacked
   treatment when the panel is too narrow to hold three cards legibly. */
.dn-canon-card-row { display: grid; grid-template-columns: repeat(var(--dn-card-columns, 3), minmax(0, 1fr)); gap: 10px; align-items: start; }
.dn-canon-card-row > .dn-canon-collection-item { margin: 0; }
/* Frame 06 closes a block with a full-width dashed add row ("below the cards a
   dashed add row labelled 新增法则"), rather than a control tucked into the heading
   line beside the label. */
.dn-collection-add-row { display: flex; margin-top: 8px; }
.dn-collection-add-row > .dn-btn { flex: 1 1 auto; }
/* Three cards need roughly 240px each to keep the four-cell descriptor row legible.
   Below that the frame's own stacked treatment is the readable one. */
@container dn-canon (max-width: 760px) {
  .dn-canon-card-row { grid-template-columns: 1fr; }
  .dn-canon-card-row > .dn-canon-collection-item { margin: 8px 0; }
  .dn-chapter-meta-list.is-cols-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
/* ── Rendered Markdown ───────────────────────────────────────────────────── */

.dn-md { color: var(--dn-ink); font-size: 14px; line-height: 1.9; }
.dn-md > *:first-child { margin-top: 0; }
.dn-md > *:last-child { margin-bottom: 0; }
.dn-md-p { margin: 0 0 1em; }
.dn-md-h { margin: 1.6em 0 .6em; line-height: 1.4; font-weight: 650; color: var(--dn-ink); }
.dn-md-h1 { font-size: 20px; padding-bottom: .3em; border-bottom: 1px solid var(--dn-line-soft); }
.dn-md-h2 { font-size: 17px; padding-bottom: .25em; border-bottom: 1px solid var(--dn-line-soft); }
.dn-md-h3 { font-size: 15px; }
.dn-md-h4, .dn-md-h5, .dn-md-h6 { font-size: 14px; color: var(--dn-ink-2); }
.dn-md-list { margin: 0 0 1em; padding-left: 1.5em; }
.dn-md-list .dn-md-list { margin: .25em 0 .25em; }
.dn-md-list li { margin: .25em 0; }
.dn-md-quote {
  margin: 0 0 1em;
  padding: .2em 0 .2em 1em;
  border-left: 3px solid var(--dn-line);
  color: var(--dn-ink-2);
}
.dn-md-quote > *:last-child { margin-bottom: 0; }
.dn-md-hr { height: 1px; margin: 1.6em 0; border: 0; background: var(--dn-line-soft); }
.dn-md-code {
  padding: .15em .4em;
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-2);
  font-family: var(--dn-mono);
  font-size: .9em;
}
.dn-md-pre {
  margin: 0 0 1em;
  padding: var(--dn-gap-md);
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-md);
  background: var(--dn-surface-1);
  overflow-x: auto;
}
.dn-md-pre .dn-md-code { padding: 0; background: transparent; font-size: 12px; line-height: 1.7; }
.dn-md strong { font-weight: 700; color: var(--dn-ink); }
.dn-md em { font-style: italic; }

/* Reading column for rendered documents and for chapter preview. */
/* The reader's side gutter is an explicit padding, not a side effect of the inner
   .dn-md max-width: 40em centring: once the panel is narrower than 40em that centring
   collapses to zero and the prose runs edge to edge. The value matches .dn-editor-scroll
   above so toggling 编辑/预览 does not shift the text sideways. */
/* The reader is NOT a scroll container: the frame draws exactly one, the canvas that
   wraps it (16-chapter-detail.html line 214). Declared here as a second one, the reader
   measured taller than the canvas and had no range of its own, while overscroll-behavior:
   contain forbade the wheel from reaching the canvas - so the preview could not be
   scrolled at all. One scroller, and it is the outer one. */
.dn-reader-md { padding: var(--dn-gap-md) var(--dn-gap-xl) var(--dn-gap-xl); }
/* 35rem is the same 560px as the 40em it replaces (.dn-md draws at 14px), stated in
   rem so it can be compared with .dn-prose at a glance. The two must agree: the margin
   either side of the text is (pane - this) / 2, so a wider block in one mode is a
   smaller margin in that mode and toggling 编辑/预览 slides the prose sideways. */
.dn-reader-md .dn-md { max-width: 35rem; margin: 0 auto; }
/* An event body read-only is the same manuscript the editor sets, so it takes the same
   face and weight: switching 编辑/预览 must change the affordances, not the type. Scoped
   by the event marker rather than by .dn-reader-md, because the screenplay preview wears
   that class too and its body is a textarea surface, not this one. */
.dn-reader-md[data-dn-unit-event-body] .dn-md {
  font-family: var(--dn-font-serif);
  font-weight: 300;
}

/* The paragraph being read aloud. The writer is listening rather than reading and
   looks away, so the mark has to be findable in peripheral vision without competing
   with the prose: a tinted slab plus a rule down the leading edge, both in the
   workbench accent. The rule is an inset shadow rather than a border, because a
   border would widen the box and re-wrap the paragraph the moment the voice reached
   it; a shadow paints inside the box and moves nothing. */
.dn-reader-md [data-dn-speaking="true"]:not(.dn-md-quote) {
  background: var(--dn-accent-subtle);
  box-shadow: inset 2px 0 0 var(--dn-accent);
  border-radius: var(--dn-radius-xs);
  transition: background 0.2s, box-shadow 0.2s;
}
/* A quote already draws a rule down its leading edge and indents its text by 1em. A
   second rule beside the first would read as nested quotes, so it keeps its own
   geometry and only the colour of that rule changes. */
.dn-reader-md .dn-md-quote[data-dn-speaking="true"] {
  background: var(--dn-accent-subtle);
  border-left-color: var(--dn-accent);
  transition: background 0.2s, border-color 0.2s;
}

/* Editor / preview switch above the writing surface. */
.dn-seg { display: inline-flex; align-items: center; padding: 1px; border: 1px solid var(--dn-line); border-radius: var(--dn-radius-sm); }
.dn-seg-btn {
  padding: 3px 10px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--dn-ink-2);
  font-size: 11px;
  cursor: pointer;
}
.dn-seg-btn:hover { color: var(--dn-ink); }
.dn-seg-btn.is-active { background: var(--dn-active); color: var(--dn-ink); font-weight: 600; }

/* ── Production: shot cards + contact sheet ──────────────────────────────── */

.dn-shots { display: grid; grid-template-columns: minmax(0, 1fr) minmax(280px, 32%); gap: var(--dn-gap-md); flex: 1 1 auto; min-width: 0; min-height: 0; }
.dn-shots-main, .dn-shots-side {
  display: flex;
  flex-direction: column;
  gap: var(--dn-gap-md);
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.dn-shot { display: flex; flex-direction: column; gap: var(--dn-gap-sm); padding: var(--dn-gap-md); border: 1px solid var(--dn-line-soft); border-radius: var(--dn-radius-md); background: var(--dn-surface-1); }
.dn-shot.is-selected { border-color: var(--dn-accent); }
.dn-shot-head { display: flex; align-items: center; gap: var(--dn-gap-sm); }
.dn-shot-id { font-family: var(--dn-mono); font-size: 11px; color: var(--dn-ink-3); }
.dn-contact { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: var(--dn-gap-sm); }
.dn-contact-tile { min-width: 0; padding: var(--dn-gap-sm); border: 1px solid var(--dn-line-soft); border-radius: var(--dn-radius-md); background: var(--dn-surface-1); }
.dn-contact-video { display: block; width: 100%; border-radius: var(--dn-radius-sm); background: rgba(0, 0, 0, 0.6); }
.dn-contact-error {
  display: grid;
  place-items: center;
  min-height: 96px;
  padding: var(--dn-gap-sm);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface);
  color: var(--dn-ink-3);
  font-size: 11px;
  text-align: center;
}
.dn-filter { display: flex; align-items: center; gap: var(--dn-gap-sm); flex-wrap: wrap; margin-bottom: var(--dn-gap-md); }
.dn-details { border: 1px solid var(--dn-line-soft); border-radius: var(--dn-radius-md); background: var(--dn-surface-1); }
.dn-details > summary { padding: var(--dn-gap-sm) var(--dn-gap-md); color: var(--dn-ink-2); font-size: 11px; font-weight: 600; cursor: pointer; }
.dn-details[open] > summary { border-bottom: 1px solid var(--dn-line-soft); }
.dn-details-body { padding: var(--dn-gap-md); }

@media (max-width: 1120px) {
  .dn-shots { grid-template-columns: minmax(0, 1fr); overflow-y: auto; }
}
/* ── V3 infinite canvas ─────────────────────────────────────────────────────
   The canvas replaces the multi-stage form layout with one continuous surface.
   Node accents are semantic per kind so a writer can read the pipeline shape
   from colour alone, while every surface, border, and label stays on a role
   declared in the value contract at the top of this file. */
@keyframes dnFlow {
  from { stroke-dashoffset: 10; }
  to { stroke-dashoffset: 0; }
}

.dn-canvas-world {
  position: absolute;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  will-change: transform;
}
/* The chip is a flex container, so its text is an anonymous flex item and the
   chip's own text-overflow cannot reach it: the sentence that has to be cut
   short gets an element of its own to ellipsise in. */
.dn-chip-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── Volume group boxes ──────────────────────────────────────────────────── */
.dn-group {
  position: absolute;
  border: 1px dashed var(--dn-line);
  border-radius: var(--dn-radius-lg);
  background: color-mix(in srgb, var(--dn-surface-2) 35%, transparent);
  pointer-events: none;
}
/* The header is a bounded band, not a block that grows with its text: the volume
   goal and hook are long enough to wrap into three rows, and every extra row used
   to push the band down over the first chapter card. The band is pinned to the
   height the layout reserved above the column (--dn-group-head-h), so it can never
   reach the cards below it. */
.dn-group-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
  box-sizing: border-box;
  /* nodes.js publishes the band the layout reserved as --dn-group-head-h, and this
     fallback has to agree with what a volume header asks for (layout.js
     VOLUME_HEAD_BAR = 90). It used to read 54 — the one-row value replaced —
     so any context that did not receive the inline variable clipped the three
     narrative rows away again. A canon header publishes its own, smaller band, so
     this number is never the one a canon group draws. */
  height: var(--dn-group-head-h, 90px);
  overflow: hidden;
  padding: 6px 10px;
  border-bottom: 1px dashed var(--dn-line-soft);
  /* The box is a backdrop, so only the header opts back into pointer events: a
     click meant for the canvas must not land on the box under it. */
  pointer-events: auto;
  cursor: grab;
}
.dn-group-head:active,
.dn-group.is-dragging .dn-group-head {
  cursor: grabbing;
}
/* The collapse control. The layout engine and persistence always supported volume
   folding, but until this existed there was no way to reach it from the canvas. */
.dn-group-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  align-self: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--dn-radius-sm);
  background: transparent;
  color: var(--dn-ink-2);
  cursor: pointer;
}
.dn-group-toggle:hover { background: var(--dn-hover); color: var(--dn-ink); border-color: var(--dn-line-soft); }
.dn-group-toggle:focus-visible { outline: 2px solid var(--dn-accent); outline-offset: 1px; }
.dn-group-title { font-size: 12px; font-weight: 600; color: var(--dn-ink-2); }
.dn-group-sub { font-size: 11px; color: var(--dn-ink-3); }
.dn-group-canon {
  border-color: color-mix(in srgb, var(--dn-node-canon) 30%, var(--dn-line));
  background: color-mix(in srgb, var(--dn-node-canon) 4%, var(--dn-surface-2));
}
.dn-group-volume {
  border-color: color-mix(in srgb, var(--dn-node-volume) 25%, var(--dn-line));
}
/* 06-canvas-volume-states.html draws the unassigned-volume staging container with a
   DASHED red outline so it reads as an anomaly rather than as one more volume. The
   layout already flagged it with its own warning field; only the border was missing,
   so this costs no geometry — a dashed border occupies the same box as a solid one. */
.dn-group-volume.is-warning {
  border-style: dashed;
  border-color: color-mix(in srgb, var(--dn-danger) 60%, transparent);
}
/* 06-canvas-volume-states.html draws a red alert strip directly above the dashed staging
   container, naming the fault the writer has to clear. It is positioned against the
   container's top edge (bottom: 100%) so it annotates the box without stealing any of the
   band the header and the cards already divide between them. */
.dn-group-alert {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 100%;
  margin-bottom: 6px;
  display: flex;
  align-items: center;
  gap: var(--dn-gap-xs);
  padding: 6px 10px;
  border: 1px solid color-mix(in srgb, var(--dn-danger) 40%, transparent);
  border-radius: var(--dn-radius-sm);
  background: color-mix(in srgb, var(--dn-danger) 10%, transparent);
  color: var(--dn-danger);
  font-size: 11px;
  pointer-events: auto;
}
.dn-group-alert-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The volume goal, ending hook and climax promise each take a full-width row.
   Sharing one clipped row left two or three characters visible per field,
   so the writer could see that three fields existed and read none of them. Three
   rows of 16px plus the 4px gaps is what the 90px bar the layout reserves buys
   (layout.js VOLUME_HEAD_BAR); where a row still cannot hold the sentence, the
   full text stays reachable through that item's own title tooltip. */
.dn-group-narrative {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  min-width: 0;
  overflow: hidden;
}
.dn-group-narrative-item {
  display: block;
  width: 100%;
  box-sizing: border-box;
  font-size: 11px;
  line-height: 16px;
  color: var(--dn-ink-2);
  background: var(--dn-surface-1);
  padding: 0 6px;
  border-radius: var(--dn-radius-xs);
  border: 1px solid var(--dn-line-soft);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dn-btn-quick-slot-mini {
  display: inline-flex;
  align-items: center;
  padding: 1px 5px;
  font-size: 10px;
  border: 1px dashed var(--dn-line);
  border-radius: var(--dn-radius-xs);
  background: transparent;
  color: var(--dn-ink-2);
  cursor: pointer;
  transition: all 120ms ease;
}
.dn-btn-quick-slot-mini:hover {
  border-color: var(--dn-accent);
  color: var(--dn-ink);
  background: var(--dn-hover);
}
.dn-quick-summon-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.dn-btn-quick-slot {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border: 1px dashed var(--dn-accent);
  border-radius: var(--dn-radius-sm);
  background: color-mix(in srgb, var(--dn-accent) 6%, transparent);
  color: var(--dn-ink);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: all 120ms ease;
}
.dn-btn-quick-slot:hover {
  background: color-mix(in srgb, var(--dn-accent) 15%, transparent);
  border-color: var(--dn-accent);
}
.dn-group-foot {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px 10px;
  border-top: 1px dashed var(--dn-line-soft);
  pointer-events: auto;
}
.dn-btn-add-chapter {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 500;
  color: var(--dn-ink-2);
  background: var(--dn-surface-1);
  border: 1px dashed var(--dn-line);
  border-radius: var(--dn-radius-sm);
  cursor: pointer;
  transition: all 120ms ease;
}
.dn-btn-add-chapter:hover:not(:disabled) {
  color: var(--dn-accent);
  border-color: var(--dn-accent);
  background: var(--dn-hover);
}
.dn-btn-add-chapter.is-inert,
.dn-btn-add-chapter:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.dn-placeholder-title {
  font-size: 11px;
  font-weight: 600;
  line-height: 1.3;
  writing-mode: vertical-rl;
  letter-spacing: 1px;
}
.dn-placeholder-sub {
  display: none;
}
/* 06-canvas-volume-states.html closes the collapsed stage card with the readiness
   word in muted monospace under the vertical title. The card's height is the layout's
   (48px wide, NODE_MIN_HEIGHT tall), so this shares the column with the title rather
   than adding a row. */
.dn-placeholder-status {
  margin-top: 6px;
  font-family: var(--dn-mono);
  font-size: 9px;
  color: var(--dn-ink-3);
  writing-mode: horizontal-tb;
}
.dn-btn-split-volumes {
  flex: none;
  padding: 2px 8px;
  border: 1px dashed var(--dn-line);
  border-radius: var(--dn-radius-sm);
  background: transparent;
  color: var(--dn-ink-3);
  font: inherit;
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
  transition: color 140ms ease, border-color 140ms ease;
}
.dn-btn-split-volumes:hover { color: var(--dn-accent); border-color: var(--dn-accent); }
.dn-hud-filter {
  padding: 4px 10px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--dn-ink-2);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}
.dn-hud-filter:hover { background: var(--dn-hover); color: var(--dn-ink); }
.dn-hud-filter.is-active {
  border-color: var(--dn-accent);
  background: var(--dn-active);
  color: var(--dn-ink);
}

.dn-btn.is-small { padding: 3px 8px; font-size: 12px; }
.dn-icon-btn.is-small { width: 24px; height: 24px; }
@container dn-canvas-shell (max-width: 860px) {
  .dn-hud-filter { padding: 4px 8px; }
}

.dn-track-layer {
  position: absolute;
  z-index: 1;
  pointer-events: none;
}
.dn-track-band-label {
  position: absolute;
  top: -18px;
  left: 0;
  color: var(--dn-ink-3);
  font-size: 11px;
  letter-spacing: 0.04em;
}
.dn-track-svg { overflow: visible; display: block; }
.dn-track { pointer-events: auto; cursor: pointer; }
.dn-track:focus-visible { outline: 2px solid var(--dn-accent); outline-offset: 2px; }
.dn-track-segment { fill: var(--dn-ink-3); opacity: 0.45; }
.dn-track-marker-add { fill: none; stroke: var(--dn-ink-2); stroke-width: 1.6; }
.dn-track-marker-advance { fill: var(--dn-accent); stroke: none; }
.dn-track-marker-resolve { fill: var(--dn-ok); stroke: none; }
.dn-track.is-high .dn-track-segment { fill: var(--dn-danger); opacity: 0.55; }
.dn-track.is-medium .dn-track-segment { fill: var(--dn-warn); opacity: 0.5; }
.dn-track.is-overdue .dn-track-marker-resolve,
.dn-track.is-overdue .dn-track-marker-advance { stroke: var(--dn-danger); stroke-width: 2; }
.dn-track.is-solo .dn-track-segment { opacity: 0.95; }
.dn-track.is-dimmed { opacity: 0.15; }

.dn-track-legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--dn-gap-sm);
  padding-top: var(--dn-gap-xs);
  color: var(--dn-ink-2);
  font-size: 12px;
}
.dn-track-legend-item { display: inline-flex; align-items: center; gap: 4px; }
.dn-track-legend-mark { font-size: 14px; line-height: 1; }
.dn-story-switches { display: flex; flex-wrap: wrap; gap: var(--dn-gap-xs); }

/* 10-canvas-index-and-story-dock.html draws the radar's totals as four equal labelled
   capsules in a grid, so 已回收 1 / 共 3 (a ratio), 未回收 2 (a backlog), 超期 1 (an alarm)
   and the threshold it is measured against each read as their own fact. */
.dn-radar-summary {
  display: grid;
  /* auto-fit rather than a fixed four columns: the dock is min(420px, 46%) wide, so at
     a narrow canvas the four capsules wrap to two rows on their own instead of each
     being squeezed below the width of the value it carries. */
  grid-template-columns: repeat(auto-fit, minmax(5.5em, 1fr));
  gap: var(--dn-gap-xs);
  width: 100%;
}
.dn-radar-capsule {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: 0;
  padding: 4px 6px;
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-1);
}
.dn-radar-capsule-label { color: var(--dn-ink-3); font-size: 9px; white-space: nowrap; }
.dn-radar-capsule-value {
  color: var(--dn-ink);
  font-family: var(--dn-mono);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.dn-radar-capsule-value.is-ok { color: var(--dn-ok); }
.dn-radar-capsule-value.is-warn { color: var(--dn-warn); }
.dn-radar-capsule-value.is-danger { color: var(--dn-danger); }
.dn-radar-capsule-input {
  width: 100%;
  min-width: 0;
  padding: 1px 4px;
  text-align: center;
  font-family: var(--dn-mono);
  font-size: 12px;
}

.dn-field-label { color: var(--dn-ink-2); font-size: 12px; }
.dn-radar-list, .dn-radar-unregistered, .dn-ripple-results {
  display: flex;
  flex-direction: column;
  gap: var(--dn-gap-xs);
}
.dn-radar-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  padding: var(--dn-gap-sm);
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-2);
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.dn-radar-item:hover { background: var(--dn-hover); }
.dn-radar-item.is-active { border-color: var(--dn-accent); }
.dn-radar-item.is-high { border-left: 3px solid var(--dn-danger); }
.dn-radar-item.is-medium { border-left: 3px solid var(--dn-warn); }
.dn-radar-item-head { display: flex; flex-wrap: wrap; gap: var(--dn-gap-xs); align-items: center; }
.dn-radar-item-text { color: var(--dn-ink); font-size: 13px; line-height: 1.5; }

.dn-lint-unavailable {
  display: flex;
  flex-direction: column;
  gap: var(--dn-gap-xs);
  padding: var(--dn-gap-sm);
  border: 1px dashed var(--dn-line);
  border-radius: var(--dn-radius-sm);
}
.dn-lint-unavailable-row { display: flex; align-items: center; gap: var(--dn-gap-xs); }
.dn-lint-code { color: var(--dn-ink); font-size: 13px; }
.dn-lint-group { display: flex; flex-direction: column; gap: var(--dn-gap-xs); }
.dn-lint-group-head { display: flex; align-items: center; gap: var(--dn-gap-xs); }
.dn-lint-finding {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: var(--dn-gap-sm);
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-2);
}
.dn-lint-finding.is-high { border-left: 3px solid var(--dn-danger); }
.dn-lint-finding.is-medium { border-left: 3px solid var(--dn-warn); }
.dn-lint-finding-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--dn-gap-xs); }
.dn-lint-finding-message { color: var(--dn-ink); font-size: 13px; line-height: 1.5; }
.dn-lint-evidence { display: flex; flex-direction: column; gap: 2px; }
.dn-lint-evidence-item {
  font-family: var(--dn-mono);
  font-size: 11px;
  color: var(--dn-ink-2);
  overflow-wrap: anywhere;
}

.dn-ripple-detail { display: flex; flex-direction: column; gap: var(--dn-gap-sm); }
.dn-ripple-summary { display: flex; flex-wrap: wrap; align-items: center; gap: var(--dn-gap-xs); }
.dn-ripple-entity-name { color: var(--dn-ink); font-size: 15px; font-weight: 600; }
.dn-ripple-entity-summary { color: var(--dn-ink-2); font-size: 12px; line-height: 1.6; }
.dn-ripple-neighbors { display: flex; flex-direction: column; gap: var(--dn-gap-xs); }
.dn-ripple-neighbor { display: flex; flex-wrap: wrap; align-items: center; gap: var(--dn-gap-xs); }
.dn-ripple-neighbor-name { color: var(--dn-ink); font-size: 13px; }
.dn-ripple-chapters { display: flex; flex-wrap: wrap; gap: var(--dn-gap-xs); }
.dn-ripple-chapters .dn-chip { cursor: pointer; }
.dn-ripple-thread {
  display: flex;
  align-items: flex-start;
  gap: var(--dn-gap-xs);
  padding: var(--dn-gap-xs);
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.dn-ripple-thread:hover { background: var(--dn-hover); }
.dn-ripple-thread-text { font-size: 12px; line-height: 1.5; }

.dn-routing-tiers { display: flex; gap: var(--dn-gap-xs); }
.dn-field-grid { display: flex; flex-wrap: wrap; gap: var(--dn-gap-sm); }
.dn-routing-preview { display: flex; flex-direction: column; gap: var(--dn-gap-sm); }
.dn-routing-payload {
  max-height: 200px;
  margin: 0;
  padding: var(--dn-gap-sm);
  overflow: auto;
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-2);
  font-family: var(--dn-mono);
  font-size: 11px;
}
.dn-link {
  padding: 0;
  border: none;
  background: none;
  color: var(--dn-accent);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
}

.dn-bible { display: flex; flex-direction: column; gap: var(--dn-gap-md); }
.dn-bible-premise { margin: 0; color: var(--dn-ink-2); font-size: 13px; line-height: 1.7; }
.dn-bible-list { margin: 0; padding-left: 20px; color: var(--dn-ink-2); font-size: 13px; line-height: 1.7; }
.dn-bible-table { display: flex; flex-direction: column; gap: var(--dn-gap-xs); }
.dn-bible-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--dn-gap-xs);
  padding: var(--dn-gap-xs) 0;
  border-bottom: 1px solid var(--dn-line-soft);
}
.dn-bible-row-text { flex: 1 1 240px; min-width: 0; font-size: 12px; line-height: 1.5; }
.dn-bible-entities { display: flex; flex-wrap: wrap; gap: var(--dn-gap-xs); }


/* ── Focus Drawer Two-Column Layout ────────────────────────────────── */
.dn-canon-two-column {
  display: flex;
  /* The lifecycle panel keeps its own min-width, so on a narrow drawer the pair used
     to squeeze the form down to a sliver — measured 182px, which wrapped the priority
     radios onto three lines. Wrapping lets the panel drop under the fields instead,
     which is the layout the design draws at this width. */
  flex-wrap: wrap;
  min-height: 100%;
  width: 100%;
}
.dn-canon-col-form {
  flex: 1 1 55%;
  min-width: 380px;
  padding: 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.dn-canon-form {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 16px;
  /* Frame 06 packs the relation cards three across, which stops fitting once the form
     narrows. The query container is the form itself — the element that actually holds
     the cards — rather than a scrolling column around it: the Focus Drawer mounts
     CanonEntityView under .dn-focus-drawer / .dn-focus-body, which carry no container,
     so declaring it on an outer column left the fallback dead there and drew three
     ~109px cards at the drawer's narrowest. */
  container-type: inline-size;
  container-name: dn-canon;
}
[data-dn-volume-item].is-focused {
  border-color: var(--dn-accent);
  box-shadow: 0 0 0 2px var(--dn-accent-subtle);
  background: var(--dn-accent-subtle);
  transition: border-color 0.2s, box-shadow 0.2s, background 0.2s;
}
.dn-canon-col-relations {
  flex: 1 1 45%;
  min-width: 240px;
  padding: 16px;
  border-left: 1px solid var(--dn-line-soft);
  background: var(--dn-surface-1);
  overflow-y: auto;
}
/* The bounded 1-5 scale frame 06 draws as five segmented bars. Kept beside the
   meta rows it replaces, since it renders in the same dt/dd slot. */
.dn-rating { display: flex; align-items: center; gap: 3px; min-width: 0; }
/* The bars share whatever width the cell has rather than pinning 14px each: frame 06
   draws the five bars filling the 强度 column, and a fixed width overflowed the
   quarter-width cell the same frame packs it into (measured 53px available against
   5x14px + gaps). */
.dn-rating-seg {
  flex: 1 1 0;
  min-width: 6px;
  max-width: 22px;
  height: 8px;
  padding: 0;
  border: 1px solid var(--dn-line);
  border-radius: 2px;
  background: transparent;
  cursor: pointer;
}
.dn-rating-seg:hover { border-color: var(--dn-rating-tone, var(--dn-accent)); }
/* Frame 06 paints each card's five bars in the colour of that card's 情感倾向 —
   teal for 相互/正面, amber for 混合, red for 冲突/不稳定. The tone arrives as an
   inline custom property from the same SENTIMENT_COLORS map the relation network
   draws its edges with, so the card and the graph can never disagree. Falls back to
   the brand accent where no sentiment applies. */
.dn-rating-seg.is-on {
  background: var(--dn-rating-tone, var(--dn-accent));
  border-color: var(--dn-rating-tone, var(--dn-accent));
}

/* Frames 06/16/20 draw a list of short lines as a bordered box of separate rows,
   each row carrying a drag-handle glyph at its left, closed by a dashed add row.
   The handle is a marker rather than a drag surface: reordering uses the up/down
   buttons, which are keyboard reachable. */
.dn-list-rows {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-1);
}
.dn-list-row { display: flex; align-items: center; gap: 4px; min-width: 0; }
.dn-list-grip {
  flex: none;
  color: var(--dn-ink-3);
  font-size: 11px;
  cursor: grab;
  user-select: none;
}
.dn-list-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 3px 6px;
  /* Frames 06/16/20 draw each list row as its own bordered box ("a bordered
     multi-line box containing 3 short separate Chinese lines one per row"). A
     transparent resting border made the row read as bare text inside the container
     rather than as the box the frame draws. */
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-xs);
  background: transparent;
  color: var(--dn-ink);
  font: inherit;
  font-size: 12px;
}
.dn-list-input:hover { border-color: var(--dn-line); }
.dn-list-input:focus { border-color: var(--dn-accent); outline: none; }
.dn-list-row-btn {
  flex: none;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: var(--dn-radius-xs);
  background: transparent;
  color: var(--dn-ink-2);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}
.dn-list-row-btn:hover:not(:disabled) { background: var(--dn-hover); color: var(--dn-ink); }
.dn-list-row-btn:disabled { opacity: .3; cursor: default; }
.dn-list-add { margin-top: 2px; font-size: 11px; padding: 2px 8px; }

/* Frame 06's 成长阶梯: "a compact editable table with ... table rows of four columns
   headed 阶次, 阶段名称, 解锁能力, 突破代价". The rank cell keeps the rounded-square
   treatment the mockup gives small ordinals. */
.dn-collection-table {
  width: 100%;
  /* The columns are declared below rather than inferred from content. Auto layout
     sized each track off its own widest cell, which handed 阶次 48px and then let the
     control's 3.2em box overflow it; the two prose columns came out equal-ish at 135px
     while carrying 30-character values. Fixed layout makes the declared widths the
     contract, so the rank column is exactly as wide as its control and 阶段名称 gets
     the space the prose actually needs. */
  table-layout: fixed;
  border-collapse: collapse;
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  font-size: 12px;
}
/* 阶次 holds one- and two-digit ordinals at 12px mono plus the control's own padding:
   a 3ch digit run is ~22px, and the track keeps 4px of breathing room either side. */
.dn-collection-table th:first-child,
.dn-collection-table td:first-child { width: 64px; }
/* 阶段名称 carries a short name (一枚币..时间之后) and 解锁能力/突破代价 carry the long
   prose. The name column is sized to the longest name at 12px rather than to the
   header, which is what auto layout used. */
.dn-collection-table th:nth-child(2),
.dn-collection-table td:nth-child(2) { width: 96px; }
.dn-collection-table th {
  padding: 5px 8px;
  border-bottom: 1px solid var(--dn-line-soft);
  background: var(--dn-surface-1);
  color: var(--dn-ink-2);
  font-size: 11px;
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
}
.dn-collection-table td {
  padding: 4px 6px;
  border-bottom: 1px solid var(--dn-line-soft);
  vertical-align: top;
  min-width: 0;
}
.dn-collection-table tr:last-child td { border-bottom: none; }
/* The remove cell is one 24px icon button plus the cell's 6px side padding. Auto
   layout read width: 1% as "shrink to fit"; under fixed layout that would collapse
   the track to nothing, so the width is spelled out instead. */
.dn-collection-table-actions { width: 36px; white-space: nowrap; text-align: right; }
/* Inside a table cell the field row is just the control: the column header already
   names it, so repeating the label per cell would print it twice. */
.dn-collection-table td .dn-chapter-meta-row { display: block; }
.dn-collection-table td .dn-chapter-meta-row dt { display: none; }
.dn-collection-table td .dn-chapter-meta-row dd { width: 100%; }
/* Frame 06: "the 阶次 column showing small numbers in rounded squares". The control
   fills the track it was given rather than pinning itself to a box narrower than its
   own content: at 3.2em (35px) the field's 9px side padding plus the native number
   spinner left a 33px content box holding 40px, so the digit was clipped away. */
.dn-collection-table td:first-child input {
  width: 100%;
  padding: 7px 4px;
  text-align: center;
  border: 1px solid var(--dn-line);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-1);
  color: var(--dn-ink);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  /* The spinner is the actual thief: it is drawn inside the field's content box and
     takes most of a narrow column. Chrome/Edge honour the textfield appearance; the
     WebKit pseudo-elements cover the older rendering path. */
  appearance: textfield;
  -moz-appearance: textfield;
}
.dn-collection-table td:first-child input::-webkit-outer-spin-button,
.dn-collection-table td:first-child input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
.dn-collection-table td:first-child input:focus { border-color: var(--dn-accent); }
/* The two prose columns carry up to 45 characters against a 137px track, so a fixed
   two-row box put the tail of every long value behind the field's own scrollbar: with
   the real world.yaml four of the eight rows clipped, the worst holding 138px of content
   in a 57px box. The field sizes to its value instead, which is exact regardless of font
   metrics. The cap keeps one pathological value from pushing the whole table off the
   drawer; the base textarea rule already makes the field writer-resizable. */
.dn-collection-table td textarea.dn-input {
  field-sizing: content;
  max-height: 220px;
}

/* Frame 15's containment bracket: a thin teal rail spanning a parent's children with a
   small caption naming the relation, drawn only on the node that declares one. */
.dn-tree-bracket {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 10px;
  padding-left: calc(24px + var(--dn-tree-depth, 0) * 16px);
  pointer-events: none;
}
.dn-tree-bracket-rail {
  flex: none;
  width: 2px;
  align-self: stretch;
  margin: 1px 0;
  border-radius: 1px;
  background: var(--dn-canon-accent);
}
.dn-tree-bracket-caption {
  color: var(--dn-canon-accent);
  font-size: 10px;
  letter-spacing: 0.02em;
}


/* The muted rule line the 伏笔 form closes with. It states something the controls
   cannot show — what the thread id must MEAN — so it sits below the fields, quiet
   enough not to compete with them. */
.dn-form-footer {
  margin-top: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--dn-line-soft);
  color: var(--dn-ink-3);
  font-size: 11px;
  line-height: 1.5;
}


/* Frame 16's amber inline completion strip: "a thin amber inline strip ... one short
   Chinese completion hint". It names a field the counter found empty. */
.dn-completion-hint {
  margin-top: 10px;
  padding: 6px 10px;
  border: 1px solid var(--dn-warn);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-warn-subtle);
  color: var(--dn-warn);
  font-size: 12px;
}

/* Frames 16/20 draw a reference field as a chip: kind glyph + Chinese name + muted
   Chinese name + a clear glyph. The small input beside the name keeps the raw value
   editable so a reference the work does not define can still be corrected. */
.dn-entity-chip-list { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; width: 100%; }
.dn-entity-chip-field { display: flex; flex-direction: column; gap: 4px; width: 100%; min-width: 0; }
.dn-entity-chip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 6px;
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-1);
  min-width: 0;
}
.dn-entity-chip-glyph { flex: none; display: inline-flex; color: var(--dn-ink-2); }
/* Frame 16: the reference glyph is coloured by the kind it points at, so the pickers
   are distinguishable at a glance — indigo for a person, violet for a faction,
   emerald for a place. Frames 14/15/16 name all three. Kinds the frames do not draw
   (item, technique) keep the neutral base rather than borrowing a colour that would
   claim a kind they are not. */
.dn-entity-chip-glyph.is-character { color: var(--dn-kind-character); }
.dn-entity-chip-glyph.is-faction { color: var(--dn-node-volume); }
.dn-entity-chip-glyph.is-location { color: var(--dn-kind-location); }
/* The name is the chip's primary text and must never be the item that yields. It
   stays at its own width, ellipsised only past 12em, while the narrow replacement
   field beside it holds its fixed width. */
.dn-entity-chip-name { flex: 0 0 auto; max-width: 12em; font-size: 12px; color: var(--dn-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The replacement input sits inside the chip as a small quiet field. It no longer
   displays the id — the chip prints the Chinese name and nothing else — so it is a
   fixed narrow control whose placeholder offers the swap, not a field sized to the
   identifier's own length. */
.dn-entity-chip-id {
  flex: 0 0 auto;
  width: 4.5em;
  padding: 0 2px;
  border: 1px solid transparent;
  border-radius: var(--dn-radius-xs);
  background: transparent;
  font-size: 11px;
  color: var(--dn-ink-3);
}
.dn-entity-chip-id:hover { border-color: var(--dn-line-soft); }
.dn-entity-chip-id:focus { border-color: var(--dn-accent); background: var(--dn-surface); color: var(--dn-ink); outline: none; }
.dn-entity-chip-clear {
  flex: none;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: var(--dn-radius-xs);
  background: transparent;
  color: var(--dn-ink-2);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}
.dn-entity-chip-clear:hover { background: var(--dn-hover); color: var(--dn-ink); }
.dn-entity-input { font-size: 12px; padding: 3px 6px; }

/* Frame 16 draws 层级 and 世界归属 as three-value segmented controls, not dropdowns:
   every option is visible and the active one is filled. */
.dn-segmented {
  display: inline-flex;
  width: 100%;
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  overflow: hidden;
}
.dn-segmented-opt {
  flex: 1 1 0;
  padding: 4px 8px;
  border: none;
  border-right: 1px solid var(--dn-line-soft);
  background: transparent;
  color: var(--dn-ink-2);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.dn-segmented-opt:last-child { border-right: none; }
.dn-segmented-opt:hover { background: var(--dn-hover); }
.dn-segmented-opt.is-on { background: var(--dn-accent); color: var(--dn-accent-ink); }

/* ── Modal / Progress / Tree / Table ───────────────────────────────────
   The four primitives the mockups ask for that had no carrier. Every colour is a
   host theme alias, matching the rest of the workbench; the geometry this block
   fixes is the hairline border and the 8px radius. */

.dn-modal-layer { position: absolute; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center; padding: var(--dn-gap-lg); }
.dn-modal-scrim { position: absolute; inset: 0; background: var(--dn-scrim); }
.dn-modal {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  max-width: 100%;
  max-height: 100%;
  min-height: 0;
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-md);
  background: var(--dn-surface);
  color: var(--dn-ink);
  box-shadow: var(--dn-shadow-overlay);
  outline: none;
}
.dn-modal-head { display: flex; align-items: center; gap: var(--dn-gap-sm); flex: none; padding: var(--dn-gap-md) var(--dn-gap-lg); border-bottom: 1px solid var(--dn-line-soft); }
.dn-modal-title { flex: 1 1 auto; min-width: 0; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
.dn-modal-close { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0; border: 1px solid transparent; border-radius: var(--dn-radius-sm); background: transparent; color: var(--dn-ink-2); cursor: pointer; transform: rotate(45deg); }
.dn-modal-close:hover { background: var(--dn-hover); color: var(--dn-ink); }
.dn-modal-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: var(--dn-gap-lg); }
.dn-modal-foot { display: flex; align-items: center; justify-content: flex-end; gap: var(--dn-gap-sm); flex: none; padding: var(--dn-gap-md) var(--dn-gap-lg); border-top: 1px solid var(--dn-line-soft); background: var(--dn-surface-1); }
/* 09-canvas-flat-and-chapter-ops.html groups the delete dialog's body into named
   sections, each with a monospace tag at its trailing edge. The tag is a label,
   not a colour-only signal: the two sections are distinguished by their titles
   first, so the accent on the batch tag is decoration rather than the meaning. */
.dn-dialog-section {
  display: flex;
  flex-direction: column;
  gap: var(--dn-gap-sm);
  padding: 10px;
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: color-mix(in srgb, var(--dn-surface-1) 60%, transparent);
}
.dn-dialog-section-head { display: flex; align-items: center; justify-content: space-between; gap: var(--dn-gap-sm); }
.dn-dialog-section-title { font-size: 11px; font-weight: 600; color: var(--dn-ink-2); }
.dn-dialog-section-tag { flex: none; color: var(--dn-ink-3); font-family: var(--dn-mono); font-size: 10px; }
.dn-dialog-section-tag.is-accent { color: var(--dn-node-canon); }
/* 09-canvas-flat-and-chapter-ops.html draws the reference list as stacked rows rather
   than as a table: a kind chip, the sentence naming what references the chapter, and a
   需先处理 badge. A blocking row is outlined in amber so the one thing standing between
   the writer and the delete is visible before the token field. */
.dn-dialog-ref {
  display: flex;
  align-items: flex-start;
  gap: var(--dn-gap-xs);
  padding: 6px 8px;
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-1);
  font-size: 11px;
}
.dn-dialog-ref.is-blocking { border-color: var(--dn-warn); }
.dn-dialog-ref-chip {
  flex: none;
  margin-top: 1px;
  padding: 0 4px;
  border-radius: var(--dn-radius-sm);
  background: color-mix(in srgb, var(--dn-node-chapter) 20%, transparent);
  color: var(--dn-node-chapter);
  font-family: var(--dn-mono);
  font-size: 10px;
}
.dn-dialog-ref.is-blocking .dn-dialog-ref-chip {
  background: color-mix(in srgb, var(--dn-warn) 20%, transparent);
  color: var(--dn-warn);
}
.dn-dialog-ref-text { min-width: 0; color: var(--dn-ink); line-height: 1.6; }
.dn-dialog-ref-flag {
  flex: none;
  padding: 0 6px;
  border-radius: var(--dn-radius-sm);
  background: var(--dn-warn);
  /* The badge is filled with the warn colour, so its label takes the inverted label
     token the accent-filled chips already use. */
  color: var(--dn-accent-ink);
  font-size: 10px;
  font-weight: 600;
}

.dn-progress { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.dn-progress-label { font-size: 11px; color: var(--dn-ink-3); }
.dn-progress-track { height: 6px; border-radius: 999px; background: var(--dn-active); overflow: hidden; }
.dn-progress-fill { height: 100%; border-radius: 999px; background: var(--dn-accent); transition: width 140ms ease; }
.dn-progress-fill.is-ok { background: var(--dn-ok); }
.dn-progress-fill.is-warn { background: var(--dn-warn); }
.dn-progress-fill.is-danger { background: var(--dn-danger); }

.dn-tree { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.dn-tree-row { position: relative; display: flex; align-items: center; gap: 6px; min-width: 0; padding: 4px 8px; border: 1px solid transparent; border-radius: var(--dn-radius-sm); cursor: pointer; }
.dn-tree-row:hover { background: var(--dn-hover); }
.dn-tree-row.is-selected { background: var(--dn-active); border-color: var(--dn-line-soft); }
.dn-tree-row.is-warn .dn-tree-label { color: var(--dn-warn); }
.dn-tree-row.is-danger .dn-tree-label { color: var(--dn-danger); }
.dn-tree-toggle { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; padding: 0; border: 0; background: transparent; color: var(--dn-ink-3); cursor: pointer; }
.dn-tree-toggle.is-leaf { cursor: default; }
.dn-tree-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The connector layer (「缩进 + 折叠 + 连接线」). One box per non-root row:
   the rail box is as many columns wide as the node is deep, so a repeating gradient paints one
   vertical rail per ancestor level, and the pseudo-element draws the elbow from
   the nearest rail into this node's own indent column. */
.dn-tree-guide { position: absolute; left: 8px; top: 0; bottom: 0; width: calc(var(--dn-tree-depth, 0) * 16px); pointer-events: none; background-image: repeating-linear-gradient(to right, var(--dn-line-soft) 0 1px, transparent 1px 16px); }
.dn-tree-guide::after { content: ''; position: absolute; left: calc((var(--dn-tree-depth, 1) - 1) * 16px); top: 50%; width: 16px; height: 1px; background: var(--dn-line-soft); }

.dn-table { display: flex; flex-direction: column; min-width: 0; border: 1px solid var(--dn-line-soft); border-radius: var(--dn-radius-md); overflow: hidden; }
.dn-table-head, .dn-table-row { display: flex; align-items: baseline; gap: var(--dn-gap-sm); padding: 6px var(--dn-gap-md); min-width: 0; }
.dn-table-head { background: var(--dn-surface-1); border-bottom: 1px solid var(--dn-line-soft); }
.dn-table-row + .dn-table-row { border-top: 1px solid var(--dn-line-soft); }
.dn-table-cell { flex: 1 1 0; min-width: 0; overflow-wrap: anywhere; }
.dn-table-cell.is-head { color: var(--dn-ink-3); font-size: 11px; font-weight: 600; }
.dn-table-cell.is-right { text-align: right; }
.dn-table-cell.is-mono { font-family: var(--dn-mono); font-size: 11px; }
/* Frame 15's belonging chain: the cells read left to right as a sequence, so a small
   muted chevron sits between them. It is a flex sibling rather than a pseudo-element so
   the header row — which draws no chevrons — shares one rule. */
.dn-table-sep { flex: none; align-self: center; color: var(--dn-ink-3); font-size: 11px; }
.dn-table-empty { padding: var(--dn-gap-md); color: var(--dn-ink-3); font-size: 12px; }

/* Setting-influence matrix (P14 / U5). The tier colours are the semantic
   aliases for teal / amber / red; tier 0 is a hollow outline, as the mockup draws
   it. No hex. */
.dn-matrix { display: flex; flex-direction: column; gap: var(--dn-gap-xs); min-width: 0; }
.dn-matrix-head { display: flex; align-items: baseline; gap: var(--dn-gap-sm); }
.dn-matrix-scroll { overflow-x: auto; min-width: 0; }
.dn-matrix-svg { display: block; }
.dn-matrix-head-cell { fill: var(--dn-ink-3); font-size: 10px; font-family: var(--dn-mono); }
.dn-matrix-row-label { fill: var(--dn-ink-2); font-size: 11px; }
.dn-matrix-row-label.is-selected { fill: var(--dn-ink); font-weight: 600; }
.dn-matrix-cell { stroke: var(--dn-line-soft); stroke-width: 1; fill: transparent; }
.dn-matrix-cell.is-present { fill: var(--dn-accent); stroke: var(--dn-accent); }
.dn-matrix-cell.is-state { fill: var(--dn-warn); stroke: var(--dn-warn); }
.dn-matrix-cell.is-relation { fill: var(--dn-danger); stroke: var(--dn-danger); }
.dn-matrix-legend { display: flex; flex-wrap: wrap; align-items: center; gap: var(--dn-gap-sm); }
.dn-matrix-legend-item { display: inline-flex; align-items: center; gap: 4px; }
.dn-matrix-swatch { display: inline-block; width: 10px; height: 10px; border: 1px solid var(--dn-line-soft); border-radius: 2px; }
.dn-matrix-swatch.is-present { background: var(--dn-accent); border-color: var(--dn-accent); }
.dn-matrix-swatch.is-state { background: var(--dn-warn); border-color: var(--dn-warn); }
.dn-matrix-swatch.is-relation { background: var(--dn-danger); border-color: var(--dn-danger); }

/* ── Summary batch review (frame 08) ────────────────────────────────────
   The 小说 stage's two modes and the review queue itself. As everywhere else,
   only host theme aliases: the amber 待审 and green 已审阅 tones are the existing
   --dn-warn / --dn-ok chips, so this block introduces no new colour. */

.dn-novel-stage { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; }
.dn-novel-stage-bar { display: flex; align-items: center; gap: var(--dn-gap-sm); flex: none; padding: 6px var(--dn-gap-lg); border-bottom: 1px solid var(--dn-line-soft); }
.dn-novel-stage-body { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; }

.dn-review-toolbar { display: flex; align-items: center; gap: var(--dn-gap-sm); flex-wrap: wrap; margin-bottom: var(--dn-gap-md); }
.dn-review-footer { position: sticky; bottom: 0; display: flex; align-items: center; gap: var(--dn-gap-sm); flex-wrap: wrap; padding: var(--dn-gap-sm) var(--dn-gap-md); margin-top: var(--dn-gap-lg); border-top: 1px solid var(--dn-line-soft); background: var(--dn-surface); }
.dn-review-progress { width: 200px; }
.dn-review-batch { margin-bottom: var(--dn-gap-lg); }
.dn-review-batch-head { display: flex; align-items: baseline; gap: var(--dn-gap-sm); padding-bottom: 6px; border-bottom: 1px solid var(--dn-line-soft); }
.dn-review-batch-title { font-weight: 600; }
.dn-review-row { display: flex; flex-direction: column; gap: 6px; padding: var(--dn-gap-md); margin-top: var(--dn-gap-sm); border: 1px solid var(--dn-line-soft); border-radius: var(--dn-radius-md); background: var(--dn-surface); }
.dn-review-row-head { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
.dn-review-row-title { min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dn-review-summary { min-width: 0; }
.dn-review-summary p { margin: 0; overflow-wrap: anywhere; }
.dn-review-excerpt > summary { cursor: pointer; color: var(--dn-ink-2); font-size: 11px; }
.dn-review-excerpt p { margin: 4px 0 0; color: var(--dn-ink-2); font-size: 12px; overflow-wrap: anywhere; }
.dn-review-issues { margin: 0; padding-left: 18px; color: var(--dn-ink-2); font-size: 11px; }
.dn-review-issue.is-error { color: var(--dn-danger); }
.dn-review-issue.is-warning { color: var(--dn-warn); }
.dn-review-actions, .dn-review-edit-foot { display: flex; align-items: center; gap: var(--dn-gap-sm); flex-wrap: wrap; }
.dn-review-edit { display: flex; flex-direction: column; gap: 6px; }
.dn-review-issue.is-info { color: var(--dn-ink-3); }
@media (prefers-reduced-motion: reduce) {
  .dn-root *, .dn-root *::before, .dn-root *::after {
    transition: none !important;
    animation: none !important;
    scroll-behavior: auto !important;
  }
}

/* Intersection pathfinding floating overlay panel (U10 / Frame 03) */
.dn-intersection-panel {
  position: absolute;
  top: var(--dn-gap-lg);
  right: var(--dn-gap-lg);
  width: 320px;
  max-width: calc(100% - 32px);
  background: color-mix(in srgb, var(--dn-surface-card, var(--dn-surface-1)) 94%, transparent);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid var(--dn-accent);
  border-radius: var(--dn-radius-lg);
  box-shadow: var(--dn-shadow-float);
  z-index: 5;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  pointer-events: auto;
}
.dn-intersection-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: color-mix(in srgb, var(--dn-surface-2) 80%, transparent);
  border-bottom: 1px solid var(--dn-line-soft);
}
.dn-intersection-title {
  font-weight: 600;
  font-size: 12px;
  color: var(--dn-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 07-canvas-probe.html closes the intersection panel with the gesture that deepens it.
   Muted and separated by a hairline: it is a hint, not a control. */
.dn-intersection-foot {
  padding: 6px 10px;
  border-top: 1px solid var(--dn-line-soft);
  color: var(--dn-ink-3);
  font-size: 10px;
  line-height: 1.6;
}
.dn-intersection-body {
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
}
.dn-intersection-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.dn-intersection-value {
  color: var(--dn-ink);
  font-size: 12px;
  font-weight: 500;
}
.dn-intersection-relations {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.dn-intersection-rel-item {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  background: var(--dn-accent-subtle);
  border: 1px solid color-mix(in srgb, var(--dn-accent) 30%, transparent);
  border-radius: var(--dn-radius-sm);
  font-size: 11px;
  color: var(--dn-ink);
}

/* ── Relations network graph (frame 14) ─────────────────────────────────────── */
/* These four classes were styling hooks with no rule behind them, so the graph's
   container, layers and nodes had no layout of their own. No hex: the shapes use
   the theme tokens the rest of the workbench uses. */
.dn-relations-graph-container {
  width: 100%;
  overflow: auto;
}
/* The floating context card is positioned against this shell rather than the scroller
   above, so it stays pinned to the visible pane while the graph scrolls. */
.dn-relations-graph-shell {
  position: relative;
  width: 100%;
  height: 100%;
}
.dn-graph-edges {
  pointer-events: none;
}
.dn-graph-node {
  transition: opacity 140ms ease;
}
.dn-graph-node.is-selected text {
  font-weight: 600;
}
.dn-graph-node.is-dimmed {
  pointer-events: auto;
}


/* ── The two relation-shaped canvases (plan D6/D10) ─────────────────────────── */
/* The foreshadowing canvas and the relations canvas are stages of their own, so
   each fills the main pane and scrolls its own world. Both reuse the track layer
   and the graph container above; only the frames and the chapter axis are new. */
.dn-foreshadow-canvas {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.dn-foreshadow-head {
  display: flex;
  align-items: center;
  gap: var(--dn-gap-md);
  padding: var(--dn-gap-md) var(--dn-gap-lg);
  border-bottom: 1px solid var(--dn-line);
  background: var(--dn-surface);
}
.dn-foreshadow-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--dn-ink);
}
.dn-foreshadow-legend-row {
  padding: var(--dn-gap-sm) var(--dn-gap-lg);
  border-bottom: 1px solid var(--dn-line);
}
.dn-foreshadow-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: var(--dn-gap-lg);
}
/* Absolute, not static: the ticks share the world's coordinate space with the
   track layer, so both are positioned from the same origin. */
.dn-foreshadow-world {
  position: relative;
}
.dn-foreshadow-tick {
  position: absolute;
  top: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  background: none;
  color: var(--dn-ink-3);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dn-foreshadow-tick:hover { color: var(--dn-accent); }
.dn-foreshadow-tick:focus-visible { outline: 2px solid var(--dn-accent); outline-offset: 2px; }
.dn-foreshadow-tick-label { white-space: nowrap; }
.dn-foreshadow-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--dn-gap-lg);
  padding: var(--dn-gap-xl) var(--dn-gap-lg);
}
.dn-foreshadow-pending-list {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--dn-gap-sm);
  max-width: 52em;
}
.dn-foreshadow-pending-item {
  padding: 2px 8px;
  border: 1px solid var(--dn-line);
  border-radius: 999px;
  background: var(--dn-surface-1);
  color: var(--dn-ink-2);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dn-foreshadow-pending-item:hover {
  border-color: var(--dn-line-strong);
  background: var(--dn-hover);
  color: var(--dn-ink);
}
.dn-foreshadow-pending-item.is-selected {
  border-color: var(--dn-accent);
  background: var(--dn-accent-subtle);
  color: var(--dn-accent);
}
.dn-foreshadow-pending-item:focus-visible {
  outline: 2px solid var(--dn-accent);
  outline-offset: 2px;
}
.dn-foreshadow-detail {
  display: flex;
  flex-direction: column;
  gap: var(--dn-gap-sm);
  width: 100%;
  max-width: 52em;
  padding: var(--dn-gap-md) var(--dn-gap-lg);
  border: 1px solid var(--dn-line);
  border-radius: var(--dn-radius-md);
  background: var(--dn-surface-1);
  text-align: left;
}
.dn-foreshadow-detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--dn-gap-md);
}
.dn-foreshadow-detail-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dn-ink);
}
.dn-foreshadow-detail-meta {
  font-size: 11px;
  color: var(--dn-ink-2);
}
.dn-foreshadow-detail-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--dn-ink);
}

.dn-relations-canvas-stage {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.dn-relations-canvas-head {
  display: flex;
  align-items: center;
  gap: var(--dn-gap-md);
  padding: var(--dn-gap-md) var(--dn-gap-lg);
  border-bottom: 1px solid var(--dn-line);
  background: var(--dn-surface);
}

/* ── 17-overview-and-bible.html ─────────────────────────────────────────────── */

/* Each stage is a tile: its glyph and its doorway arrow on the top row, its name and
   what it opens on the bottom. The tile stacks rather than running left-to-right so
   the eight entries stay legible at the ~420px host a 200% interface zoom produces. */
.dn-stage-action {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: var(--dn-gap-md);
  width: 100%;
  min-height: 92px;
  padding: var(--dn-gap-md);
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-1);
  color: var(--dn-ink);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}
.dn-stage-action:hover { background: var(--dn-hover); border-color: var(--dn-line); }
.dn-stage-action-head { display: flex; align-items: center; justify-content: space-between; gap: var(--dn-gap-sm); }
.dn-stage-action-icon { display: inline-flex; color: var(--dn-accent); }
.dn-stage-action-go { color: var(--dn-ink-3); }
.dn-stage-action:hover .dn-stage-action-go { color: var(--dn-accent); }
.dn-stage-action-label { display: block; min-width: 0; font-size: 13px; font-weight: 500; }
.dn-stage-action-desc { margin-top: 2px; color: var(--dn-ink-3); font-size: 11px; line-height: 1.5; }


/* Frame 17 draws 统计摘要 as metric cells rather than a label/value list, so
   eleven counts stay scannable inside the narrow document column. */
.dn-bible-metrics { display: grid; grid-template-columns: repeat(auto-fill, minmax(9em, 1fr)); gap: var(--dn-gap-sm); margin: var(--dn-gap-sm) 0 0; }
.dn-bible-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding: 6px 8px;
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-1);
}
.dn-bible-metric dt { color: var(--dn-ink-3); font-size: 10px; }
.dn-bible-metric dd { margin: 0; color: var(--dn-ink); font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }

/* Frame 17 replaces the world-rule list marker with an index badge, so each rule
   card starts flush at the left edge and the numbers align as a column. */
.dn-bible-rules { display: flex; flex-direction: column; gap: var(--dn-gap-xs); margin: var(--dn-gap-sm) 0 0; padding: 0; list-style: none; }
.dn-bible-rule {
  display: flex;
  align-items: flex-start;
  gap: var(--dn-gap-sm);
  padding: var(--dn-gap-sm);
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-1);
}
.dn-bible-rule .dn-chip { font-family: var(--dn-mono); }
.dn-bible-rule-text { min-width: 0; color: var(--dn-ink-2); font-size: 12px; line-height: 1.7; }

/* ── 18-novel-editor.html / 24-story-events.html ────────────────────────────── */

/* Frame 24's amber strip states the closed key set as a standing schema rule. It is
   deliberately not a .dn-note: that class means "this load went wrong", and a rule
   true of every chapter would make a clean load read as a warning. */
.dn-story-events-rule {
  display: flex;
  align-items: flex-start;
  gap: var(--dn-gap-sm);
  margin: var(--dn-gap-sm) 0 0;
  padding: var(--dn-gap-sm) var(--dn-gap-md);
  border: 1px solid color-mix(in srgb, var(--dn-warn) 30%, transparent);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-warn-subtle);
  color: var(--dn-warn);
  font-size: 11px;
  line-height: 1.6;
}
.dn-story-events-rule > svg { flex: none; margin-top: 1px; }
.dn-story-events-body {
  padding: 0 var(--dn-gap-lg) var(--dn-gap-md);
}

/* Frame 03 splits the mode-A body into a 7/5 grid: the single premise input on the
   left, the mode comparison and the contract invariant on the right. The right
   column carries what the left one structurally cannot — which of the three
   starting modes is active, and what mode A deliberately withholds from the Agent. */
.dn-inception-split {
  display: grid;
  grid-template-columns: 7fr 5fr;
  gap: var(--dn-gap-lg);
  align-items: start;
  margin-bottom: var(--dn-gap-md);
}
.dn-inception-side { display: flex; flex-direction: column; gap: var(--dn-gap-md); }
/* Below the two-column width the right column would squeeze the premise input
   under its own min-content, so the frame's stacked reading order takes over. */
@container dn-main (max-width: 880px) {
  .dn-inception-split { grid-template-columns: 1fr; }
}
.dn-mode-compare { display: flex; flex-direction: column; gap: 10px; }
.dn-mode-compare-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px;
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-1);
}
.dn-mode-compare-card.is-active { border-color: var(--dn-accent); background: var(--dn-active); }
.dn-mode-compare-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dn-mode-compare-title { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 700; }
.dn-mode-compare-dot { flex: none; width: 8px; height: 8px; border-radius: 999px; }
.dn-mode-compare-note { padding-left: 16px; font-size: 12px; line-height: 1.6; color: var(--dn-ink-2); }
/* Frame 03 heads the premise card with a 「零门槛自治」 capsule. The class was
   already used by the template catalogue but never defined, so those three
   badges rendered as bare inline text. */
.dn-badge {
  display: inline-flex;
  align-items: center;
  flex: none;
  padding: 1px 6px;
  border: 1px solid var(--dn-line-soft);
  border-radius: var(--dn-radius-xs);
  background: var(--dn-surface-2);
  color: var(--dn-ink-2);
  font-family: var(--dn-mono);
  font-size: 10px;
  white-space: nowrap;
}
/* Frame 03 draws the three mode switches as fully rounded segmented pills, not as
   the squared-off action buttons the rest of the workbench uses. */
.dn-btn.is-pill { border-radius: 999px; padding: 0 14px; }
.dn-inception-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--dn-gap-sm);
  margin-top: var(--dn-gap-md);
  padding-top: var(--dn-gap-sm);
  border-top: 1px solid var(--dn-line-soft);
  font-family: var(--dn-mono);
  font-size: 11px;
  color: var(--dn-ink-3);
}
.dn-inception-foot-state { display: inline-flex; align-items: center; gap: 6px; }
.dn-inception-foot-dot { flex: none; width: 6px; height: 6px; border-radius: 999px; background: var(--dn-ok); }

/* ── 卷纲编辑：表单在上，本卷章节一览在下 ────────────────────────────────────
   The chapter list is reference, so it sits under the form and never takes the
   width the form's text areas need. */
.dn-outline-stage {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}
.dn-outline-body {
  display: flex;
  flex-direction: column;
  gap: var(--dn-gap-lg);
  padding: var(--dn-gap-lg);
}
.dn-outline-form { min-width: 0; }
.dn-outline-chapters { display: flex; flex-direction: column; gap: var(--dn-gap-sm); }
.dn-outline-chapters-head {
  display: flex;
  align-items: center;
  gap: var(--dn-gap-sm);
  padding-bottom: var(--dn-gap-sm);
  border-bottom: 1px solid var(--dn-line-soft);
}
.dn-outline-chapter-list {
  display: flex;
  flex-direction: column;
  gap: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}
.dn-outline-chapter {
  display: flex;
  align-items: center;
  gap: var(--dn-gap-sm);
  padding: 8px var(--dn-gap-sm);
  border-bottom: 1px solid var(--dn-line-soft);
}
.dn-outline-chapter:last-child { border-bottom: 0; }
.dn-outline-chapter-ordinal { flex: none; width: 74px; color: var(--dn-ink-3); }
.dn-outline-chapter-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ── 卷与章 (the stage that replaced the canvas) ─────────────────────────────
   The page is a flex child of the workbench's centre column, so it must pass the
   parent's height through: without an explicit min-height: 0 the whole chain
   collapses to zero and the page renders nothing. */
.dn-volumes-stage {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  background: var(--dn-surface);
}
.dn-volumes-head {
  display: flex;
  align-items: center;
  gap: var(--dn-gap-md);
  flex: none;
  padding: var(--dn-gap-md) var(--dn-gap-lg);
  border-bottom: 1px solid var(--dn-line-soft);
}
.dn-volumes-headline { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dn-volumes-title { margin: 0; font-size: 20px; font-weight: 650; color: var(--dn-ink); }
.dn-volumes-summary { font-size: 11px; color: var(--dn-ink-3); }
.dn-volumes-body {
  display: flex;
  flex-direction: column;
  gap: var(--dn-gap-sm);
  flex: none;
  padding: var(--dn-gap-md) var(--dn-gap-lg);
}

/* A volume is a bounded block: its head states the volume, its body lists the
   chapters. */
.dn-volume-block {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--dn-line);
  border-radius: var(--dn-radius-lg);
  background: var(--dn-surface-1);
  overflow: hidden;
}
.dn-volume-block.is-staging { border-style: dashed; }
.dn-volume-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px var(--dn-gap-md);
  border-bottom: 1px solid var(--dn-line-soft);
  background: var(--dn-surface-2);
  color: var(--dn-ink);
}
.dn-volume-title { font-size: 13px; font-weight: 600; color: var(--dn-ink); }
.dn-volume-status {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--dn-radius-sm);
  border: 1px solid var(--dn-line);
  font-size: 10px;
  color: var(--dn-ink-2);
}
.dn-volume-chapters { display: flex; flex-direction: column; }

/* One chapter row: grip, ordinal, title, spacer, words, status, actions. */
.dn-volume-chapter {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px var(--dn-gap-md);
  border-bottom: 1px solid var(--dn-line-soft);
  cursor: pointer;
  color: var(--dn-ink);
}
.dn-volume-chapter:last-child { border-bottom: 0; }
.dn-volume-chapter:hover { background: var(--dn-hover); }
.dn-volume-chapter.is-active { background: var(--dn-accent-subtle); }
.dn-volume-chapter-grip { flex: none; display: inline-flex; color: var(--dn-ink-3); cursor: grab; }
.dn-volume-chapter-ordinal { flex: none; width: 52px; font-size: 11px; color: var(--dn-ink-3); }
.dn-volume-chapter-title {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}
.dn-volume-chapter-current {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--dn-radius-sm);
  border: 1px solid var(--dn-accent);
  background: var(--dn-accent-subtle);
  font-family: var(--dn-mono);
  font-size: 10px;
  color: var(--dn-accent);
}
.dn-volume-chapter-words { flex: none; font-size: 11px; color: var(--dn-ink-2); }
.dn-volume-chapter-status {
  flex: none;
  min-width: 44px;
  padding: 1px 6px;
  border-radius: var(--dn-radius-sm);
  border: 1px solid var(--dn-line);
  font-size: 10px;
  text-align: center;
  color: var(--dn-ink-2);
}
.dn-volume-chapter-actions { flex: none; display: inline-flex; gap: 2px; opacity: 0; }
.dn-volume-chapter:hover .dn-volume-chapter-actions,
.dn-volume-chapter:focus-within .dn-volume-chapter-actions { opacity: 1; }

/* The dashed add-volume row closes the book. */
.dn-volumes-add-volume {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 10px;
  border: 1px dashed var(--dn-line);
  border-radius: var(--dn-radius-lg);
  font-size: 12px;
  color: var(--dn-ink-3);
  cursor: pointer;
}
.dn-volumes-add-volume:hover { border-color: var(--dn-accent); color: var(--dn-accent); }

/* ── 关系与伏笔时间线 ───────────────────────────────────────────────────────── */
.dn-timeline {
  display: flex;
  flex-direction: column;
  flex: none;
  margin: 0 var(--dn-gap-lg) var(--dn-gap-lg);
  border: 1px solid var(--dn-line);
  border-radius: var(--dn-radius-lg);
  background: var(--dn-surface-1);
  overflow: hidden;
}
.dn-timeline-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px var(--dn-gap-md);
  border-bottom: 1px solid var(--dn-line-soft);
  background: var(--dn-surface-2);
}
.dn-timeline-title { font-size: 13px; font-weight: 600; color: var(--dn-ink); }
.dn-timeline-filters { display: inline-flex; gap: 4px; }
.dn-timeline-body { display: flex; flex-direction: column; gap: var(--dn-gap-sm); padding: var(--dn-gap-md); }

/* The axis is the one source of "where chapter N is": both marker rows are placed
   against it, so a marker can never sit under a different chapter. */
.dn-timeline-axis { position: relative; height: 30px; }
.dn-timeline-relations,
.dn-timeline-threads { position: relative; min-height: 34px; }
.dn-timeline-tick {
  position: absolute;
  top: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  transform: translateX(-50%);
  font-family: var(--dn-mono);
  font-size: 10px;
  color: var(--dn-ink-3);
  pointer-events: none;
}
.dn-timeline-tick-label { font-size: 10px; }
.dn-timeline-marker {
  position: absolute;
  top: 0;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 220px;
  padding: 1px 6px;
  border: 1px solid var(--dn-line);
  border-radius: var(--dn-radius-sm);
  background: var(--dn-surface-2);
  font-size: 10px;
  color: var(--dn-ink-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.dn-timeline-marker.is-relation { border-color: color-mix(in srgb, var(--dn-accent) 35%, var(--dn-line)); }
.dn-timeline-marker-glyph { flex: none; font-family: var(--dn-mono); color: var(--dn-accent); }
.dn-timeline-marker-label { font-weight: 600; color: var(--dn-ink); }
.dn-timeline-marker-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.dn-timeline-thread { position: relative; }
.dn-timeline-legend {
  display: flex;
  align-items: center;
  gap: var(--dn-gap-md);
  flex-wrap: wrap;
  padding-top: var(--dn-gap-sm);
  border-top: 1px solid var(--dn-line-soft);
  font-size: 10px;
  color: var(--dn-ink-3);
}

/* ── 故事连续性 panels (moved off the canvas) ───────────────────────────────── */
.dn-volumes-panels {
  display: flex;
  flex-direction: column;
  flex: none;
  margin: 0 var(--dn-gap-lg) var(--dn-gap-lg);
  border: 1px solid var(--dn-line);
  border-radius: var(--dn-radius-lg);
  background: var(--dn-surface-1);
  overflow: hidden;
}
.dn-volumes-panels-head {
  display: flex;
  align-items: center;
  gap: var(--dn-gap-sm);
  padding: 10px var(--dn-gap-md);
}
.dn-volumes-panels-body {
  display: flex;
  flex-direction: column;
  gap: var(--dn-gap-sm);
  padding: 0 var(--dn-gap-md) var(--dn-gap-md);
  border-top: 1px solid var(--dn-line-soft);
}
`

let workbenchStyleRefCount = 0
let activeWorkbenchStyleTag = null

/**
 * Install the workbench stylesheet once per document, reference-counted across
 * mounted plugin components.
 * @returns {() => void} disposer decrementing reference count and removing the
 *   sheet when the count reaches zero.
 */
function installWorkbenchStyles() {
  if (typeof document === 'undefined') return () => {}
  workbenchStyleRefCount += 1
  if (!activeWorkbenchStyleTag) {
    const existing = document.querySelector('style[data-dn-style="' + WORKBENCH_STYLE_ID + '"]')
    if (existing) {
      activeWorkbenchStyleTag = existing
    } else {
      const tag = document.createElement('style')
      tag.dataset.dnStyle = WORKBENCH_STYLE_ID
      // One <style> tag is what keeps the workbench a single style source instead
      // of two competing ones.
      tag.textContent = WORKBENCH_TAILWIND_CSS + WORKBENCH_CSS
      document.head.appendChild(tag)
      activeWorkbenchStyleTag = tag
    }
  }
  return () => {
    workbenchStyleRefCount = Math.max(0, workbenchStyleRefCount - 1)
    if (workbenchStyleRefCount === 0 && activeWorkbenchStyleTag) {
      const tag = activeWorkbenchStyleTag
      if (tag.parentNode) tag.parentNode.removeChild(tag)
      activeWorkbenchStyleTag = null
    }
  }
}
