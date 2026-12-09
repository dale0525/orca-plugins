#!/usr/bin/env node
/**
 * Assemble `src/client/views/inception/templates.js` from the staged presets.
 *
 * Every template is authored as its own file under
 * `cli/inception-template-data/TEMPLATE_<id>.js` — one uniform runtime shape,
 * so a writer (human or agent) never merges their work into a 2000-line file and
 * two writers never collide. The build runs this script first; the assembled
 * fragment is still committed so the tree stays readable without a build.
 *
 * Run directly to regenerate, or with `--check` to fail when the fragment is
 * stale (used by the verifier).
 */

import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { TEMPLATE_PLAN } from './verify-inception-templates.mjs'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const STAGING_DIR = resolve(REPO_ROOT, '../../plugins/novel-workbench/runtime/cli/inception-template-data')
export const TEMPLATES_FRAGMENT = resolve(REPO_ROOT, 'client', 'views', 'inception', 'templates.js')

const HEADER = `// ── Inception catalogue · templates ────────────────────────────────
// GENERATED FILE — do not hand-edit. Every preset is authored as its own file
// under \`cli/inception-template-data/TEMPLATE_<id>.js\`; run
// \`node cli/scripts/assemble-inception-templates.mjs\` (or any build) to regenerate.
// The 36 presets are plain data in two depths: full (with the cast, the starter
// assets, and the volume plan) and contract (reader contract only).`

const FOOTER = `// Deterministic id → preset lookup for the wizard and the brief compiler.
const TEMPLATE_BY_ID = {}
for (const tpl of INCEPTION_TEMPLATES) TEMPLATE_BY_ID[tpl.id] = tpl
`

/** Read every staged preset, in plan order. */
export function readStagedSources() {
  const available = new Set(
    readdirSync(STAGING_DIR).filter((name) => /^TEMPLATE_[a-z0-9_]+\.js$/.test(name)),
  )
  const chunks = []
  for (const plan of TEMPLATE_PLAN) {
    const name = `TEMPLATE_${plan.id}.js`
    if (!available.has(name)) throw new Error(`assemble-inception-templates: missing staged preset ${name}`)
    chunks.push(readFileSync(join(STAGING_DIR, name), 'utf8').trim())
    available.delete(name)
  }
  if (available.size) {
    throw new Error(`assemble-inception-templates: staged presets not in the plan: ${[...available].join(', ')}`)
  }
  return chunks
}

/** The exact fragment text for the current staging directory. */
export function renderTemplatesFragment() {
  return `${HEADER}\n\nconst INCEPTION_TEMPLATES = []\n\n${readStagedSources().join('\n\n')}\n\n${FOOTER}`
}

function main() {
  const next = renderTemplatesFragment()
  if (process.argv.includes('--check')) {
    const current = readFileSync(TEMPLATES_FRAGMENT, 'utf8')
    if (current !== next) {
      console.error('templates.js is stale: run node cli/scripts/assemble-inception-templates.mjs')
      process.exit(1)
    }
    console.log('templates.js matches the staged presets')
    return
  }
  writeFileSync(TEMPLATES_FRAGMENT, next)
  console.log(`[inception] assembled ${TEMPLATE_PLAN.length} presets into templates.js`)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main()
