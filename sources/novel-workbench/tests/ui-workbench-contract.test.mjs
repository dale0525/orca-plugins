// V2 workbench contract: the client must gate on the workspace, reserve space
// inside the host centre column instead of floating a fixed-width panel over it,
// and keep the data-* markers the rest of the suite and the Host rely on.
//
// Source text is read as one concatenated client (the same shape build.mjs
// produces) so the assertions describe the shipped bundle, not one fragment.

import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const CLIENT_DIR = new URL('../client/', import.meta.url)
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SHELL_ENTRY = resolve(REPO_ROOT, 'tests/support/client-shell-entry.js')

async function readClientSource() {
  const entries = await readdir(CLIENT_DIR, { withFileTypes: true, recursive: true })
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => resolve(REPO_ROOT, entry.parentPath, entry.name))
    .sort()
  files.push(SHELL_ENTRY)
  const sources = await Promise.all(files.map((file) => readFile(file, 'utf8')))
  return sources.join('\n')
}

/**
 * The same client, split by file. The palette test needs to say *which* file may
 * hold a literal colour, and a concatenated bundle cannot answer that.
 * @returns {Promise<Map<string, string>>} absolute path → source.
 */
async function readClientFiles() {
  const entries = await readdir(CLIENT_DIR, { withFileTypes: true, recursive: true })
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => resolve(REPO_ROOT, entry.parentPath, entry.name))
    .sort()
  files.push(SHELL_ENTRY)
  const sources = await Promise.all(files.map((file) => readFile(file, 'utf8')))
  return new Map(files.map((file, index) => [file, sources[index]]))
}

const clientSource = await readClientSource()

test('V2 client gates on the Novel Workbench workspace before any side effect', () => {
  assert.match(clientSource, /function decideActivation\(/)
  assert.match(clientSource, /function isWithinWorkspace\(/)
  assert.match(clientSource, /if \(!eligible\.active\) return null/)
  // The root is resolved per session: one Novel Workbench process serves every checkout, so
  // a caller that does not say which session it serves cannot be answered correctly.
  assert.match(clientSource, /fetchWorkspaceContext\(sessionId\)/)
  assert.match(clientSource, /const CONTEXT_URL = '\/api\/novel\/context'/)
  // Gating must precede the squeeze: the reservation is applied in an effect
  // that only runs while the workspace decision is active.
  assert.match(clientSource, /if \(!active \|\| !anchors\) return undefined/)
})

test('V2 client reserves space in the host centre column instead of floating over it', () => {
  assert.match(clientSource, /function resolveHostAnchors\(/)
  assert.match(clientSource, /const HOST_OVERLAY_SELECTOR = '\[data-shell-overlay\]'/)
  assert.match(clientSource, /const HOST_MAIN_SLOT_SELECTOR = '\[data-slot="main"\]'/)
  assert.match(clientSource, /function computeGeometry\(/)
  assert.match(clientSource, /function applySqueeze\(/)
  assert.match(clientSource, /function restoreSqueeze\(/)
  assert.match(clientSource, /boxSizing = 'border-box'/)
  assert.match(clientSource, /function centerIsClaimed\(/)
  // The conversation content width override must be scoped, not global.
  assert.match(clientSource, /\[data-dn-squeeze="true"\] \[data-phase\]/)
})

test('V2 client keeps the single registered overlay entry and its marker', () => {
  assert.match(clientSource, /ctx\.slots\.inject\('shell\.overlay'/)
  assert.match(clientSource, /id: 'novel-workbench'/)
  assert.match(clientSource, /'data-dn-workbench': 'true'/)
  assert.match(clientSource, /function NovelWorkbenchWorkbench\(/)
})

test('V3 client scopes storage to the V3 layout key', () => {
  assert.match(clientSource, /const NOVEL_WORKBENCH_LAYOUT_KEY = 'NOVEL_WORKBENCH_LAYOUT_V3'/)
  assert.match(clientSource, /layoutVersion !== 3/)
  assert.doesNotMatch(clientSource, /NOVEL_WORKBENCH_LAYOUT_V2/)
  assert.doesNotMatch(clientSource, /NOVEL_WORKBENCH_LAYOUT_V1/)
})

test('V2 client carries no fixed-width floating panel or ASCII icon rail', () => {
  assert.doesNotMatch(clientSource, /min\(720px, 52vw\)/)
  assert.doesNotMatch(clientSource, /position: 'fixed'/)
  assert.doesNotMatch(clientSource, /railLabel/)
  assert.doesNotMatch(clientSource, /[▦▤◫▶◉]/)
  // Two style sources for one surface is what V2 removed.
  assert.doesNotMatch(clientSource, /const styles = \{/)
  assert.match(clientSource, /const WORKBENCH_CSS = `/)
})

test('V2 client keeps one colour source, in two palettes, fillable by a theme', async () => {
  // The workbench declares its colours as roles in `styles.js` and nowhere else:
  // Tailwind resolves every utility name to one of those roles, so a class copied
  // from a frame and a `var(--dn-*)` in an inline style cannot drift apart.
  assert.match(clientSource, /const WORKBENCH_CSS = `/)
  assert.match(clientSource, /--dn-surface: var\(--novel-workbench-theme-surface, /)
  assert.match(clientSource, /--dn-accent: var\(--novel-workbench-theme-accent, /)
  // A theme fills the roles; the workbench's own value is the fallback. The host
  // aliases stay out: in this deployment `--dsw-alias-brand-primary` resolves to a
  // near-white neutral, so every accent surface painted the same colour as the
  // label on it.
  assert.doesNotMatch(clientSource, /var\(--dsw-alias-/)
  // Both palettes, and the dark one keyed to BOTH signals that can mean "dark
  // window": html.dark is the class Orca puts on the document element (the same
  // one its own dark palette hangs from), and body[data-ds-dark-theme] is what the
  // standalone preview page drives. Both selectors must be present, so the
  // workbench flips with the host window and still renders standalone.
  assert.match(clientSource, /body\[data-ds-dark-theme\] \.dn-root,\s*html\.dark \.dn-root \{/)
  // No view may paint a colour of its own. A literal in a view is a surface that
  // ignores the palette: it stays put when the user switches schemes and it cannot
  // be filled by a theme. Every value lives in `styles.js`, in its two palettes.
  for (const [file, source] of await readClientFiles()) {
    if (file.endsWith('/styles.js')) continue
    assert.doesNotMatch(source, /#[0-9A-Fa-f]{3,8}\b/, file + ' must name a role, not a colour')
  }
  // The old workbench hardcoded this navy surface.
  assert.doesNotMatch(clientSource, /#0f172a/)
  assert.doesNotMatch(clientSource, /#111c2e/)
  assert.doesNotMatch(clientSource, /#7dd3fc/)
})

test('V2 client preserves the data markers the Host contract and views expose', () => {
  assert.match(clientSource, /data-novel-voice-filter/)
  assert.match(clientSource, /data-novel-voice-empty/)
  assert.match(clientSource, /data-novel-voice-results/)
  assert.match(clientSource, /const CATALOG_URL = '\/api\/novel\/catalog'/)
  assert.match(clientSource, /const FILE_URL = '\/api\/novel\/file'/)
  assert.match(clientSource, /const VOICE_BINDINGS_URL = '\/api\/novel\/voice-bindings'/)
})

test('V2 client keeps authenticated same-origin transport', () => {
  assert.match(clientSource, /window\.location\.origin/)
  assert.match(clientSource, /cache: 'no-store'/)
  assert.match(clientSource, /credentials: options\.credentials \|\| 'include'/)
  assert.match(clientSource, /超时（12 秒）/)
})

test('V2 client commits styles, observers, and the reservation only while active', () => {
  assert.match(clientSource, /function installWorkbenchStyles\(\)/)
  assert.match(clientSource, /tag\.parentNode\.removeChild\(tag\)/)
  // One commit effect owns every side effect and releases it on cleanup: styles,
  // both observers, and the centre-column reservation.
  const commitEffect = clientSource.slice(
    clientSource.indexOf('// Commit effect:'),
    clientSource.indexOf('// One diagnosable line'),
  )
  assert.ok(commitEffect.length > 0, 'the commit effect must exist')
  assert.match(commitEffect, /installWorkbenchStyles\(\)/)
  assert.match(commitEffect, /applySqueeze\(/)
  assert.match(commitEffect, /styleObserver\.disconnect\(\)/)
  assert.match(commitEffect, /sizeObserver\.disconnect\(\)/)
  assert.match(commitEffect, /restoreSqueeze\(/)
  assert.match(commitEffect, /disposeStyles\(\)/)
})

test('V2 client installs no observer or stylesheet before confirming the workspace', () => {
  // Passive measurement must not create anything: a foreign workspace has to stay
  // byte-identical to stock DSH, so the observation effect only reads and reports.
  const measureEffect = clientSource.slice(
    clientSource.indexOf('// Passive measurement:'),
    clientSource.indexOf('// Commit effect:'),
  )
  assert.ok(measureEffect.length > 0, 'the passive measurement effect must exist')
  assert.doesNotMatch(measureEffect, /new ResizeObserver/)
  assert.doesNotMatch(measureEffect, /new MutationObserver/)
  assert.doesNotMatch(measureEffect, /installWorkbenchStyles/)
  assert.doesNotMatch(measureEffect, /applySqueeze/)
})

test('V2 client does not collapse the host sidebar or hijack a panel', () => {
  assert.doesNotMatch(clientSource, /toggleSidebar/)
  assert.doesNotMatch(clientSource, /selectPanel/)
  assert.doesNotMatch(clientSource, /openRightbar/)
})
