/**
 * Shared client-build seams.
 *
 * The shared workbench is 40 ordered fragments. Two Host rules are spliced into
 * those fragments at build time because the browser bundle cannot import a Node
 * module: the canonical word-count expression and the inline-anchor grammar.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { WORD_COUNT_PATTERN } from '../../core/src/word-count.mjs'
import { PROSE_ANCHOR_KINDS, PROSE_ANCHOR_PATTERN } from '../../core/src/prose-anchors.mjs'

export const WORD_COUNT_SLOT = '/*__NW_WORD_COUNT_PATTERN__*/ null'
export const PROSE_ANCHOR_SLOT = '/*__NW_PROSE_ANCHOR_GRAMMAR__*/ null'
export const TAILWIND_SLOT = "'/*__NW_TAILWIND_CSS__*/'"

export const CLIENT_FRAGMENT_NAMES = [
  'constants.js',
  'dom-anchor.js',
  'gating.js',
  'document.js',
  'markdown.js',
  'prose-surface.js',
  'runtime.js',
  'canvas/geometry.js',
  'canvas/layout.js',
  'canvas/model.js',
  'story/radar.js',
  'story/tracks.js',
  'story/timeline.js',
  'story/ripple.js',
  'story/bible.js',
  'story/relations-graph.js',
  'story/canon-topology.js',
  'story/panel.js',
  'styles.js',
  'ui.js',
  'shell.js',
  'views/craft-presets.js',
  'views/inception/genres.js',
  'views/inception/templates.js',
  'views/inception/scales.js',
  'views/inception/prompt.js',
  'views/inception-wizard.js',
  'views/library.js',
  'views/overview.js',
  'views/novel.js',
  'views/zhuque-panel.js',
  'views/screenplay.js',
  'views/production.js',
  'views/voices.js',
  'views/relations-canvas.js',
  'views/foreshadowing-canvas.js',
  'views/canon-entity.js',
  'views/screenplay-scene.js',
  'views/review.js',
  'views/volumes.js',
]

export function spliceWordCountRule(source) {
  if (!source.includes(WORD_COUNT_SLOT)) {
    throw new Error('[client-build] document.js must declare the WORD_COUNT_PATTERN slot')
  }
  return source.replace(WORD_COUNT_SLOT, String(WORD_COUNT_PATTERN))
}

export function spliceProseAnchorGrammar(source) {
  if (!source.includes(PROSE_ANCHOR_SLOT)) return source
  return source.replace(PROSE_ANCHOR_SLOT, JSON.stringify({
    pattern: { source: PROSE_ANCHOR_PATTERN.source, flags: PROSE_ANCHOR_PATTERN.flags },
    kinds: PROSE_ANCHOR_KINDS,
  }))
}

/**
 * Render the workbench's Tailwind utilities from the repository config.
 * @param {string} rootDir - repository root.
 * @returns {?string} generated CSS, or null when this root has no Tailwind setup.
 */
export function buildTailwindCss(rootDir) {
  const configPath = join(rootDir, 'tailwind.config.cjs')
  if (!existsSync(configPath)) return null
  const entryPath = join(rootDir, 'tailwind.css')
  if (!existsSync(entryPath)) {
    throw new Error('[client-build] tailwind.config.cjs exists but tailwind.css is missing')
  }
  const cliPath = join(rootDir, 'node_modules', 'tailwindcss', 'lib', 'cli.js')
  if (!existsSync(cliPath)) {
    throw new Error('[client-build] tailwindcss CLI is missing; run `pnpm install`')
  }
  const scratchDir = mkdtempSync(join(tmpdir(), 'novel-workbench-tailwind-'))
  const outPath = join(scratchDir, 'workbench.css')
  try {
    execFileSync(process.execPath, [
      cliPath,
      '-c', configPath,
      '-i', entryPath,
      '-o', outPath,
      '--minify',
    ], { stdio: 'pipe' })
    return readFileSync(outPath, 'utf8')
  } finally {
    rmSync(scratchDir, { recursive: true, force: true })
  }
}

export function repoRootFrom(importMetaUrl) {
  return resolve(fileURLToPath(importMetaUrl), '../..')
}
