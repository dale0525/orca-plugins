#!/usr/bin/env node
/**
 * Assemble `src/client/views/craft-presets.js` from the staged preset families.
 *
 * Three families (character / world / progression) feed three
 * surfaces: the canon form's preset chips, the inception wizard, and the
 * web-novel-craft reference the dispatch brief quotes. Three copies of the same
 * pool would drift, so the pool is authored once under `cli/preset-data/`
 * and every surface reads this generated fragment or the export script.
 *
 * The generated fragment is committed so the tree stays readable without a
 * build, and the build regenerates it byte-for-byte.
 *
 * Usage:
 *   node cli/scripts/assemble-craft-presets.mjs           # regenerate
 *   node cli/scripts/assemble-craft-presets.mjs --check   # fail when stale
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const DATA_DIR = resolve(REPO_ROOT, '../../plugins/novel-workbench/runtime/cli/preset-data')
export const FRAGMENT_PATH = resolve(REPO_ROOT, 'client', 'views', 'craft-presets.js')

/** The three families, in the order the fragment declares them. */
export const FAMILIES = [
  { id: 'character', file: 'preset_character.js', exportName: 'PRESET_CHARACTER' },
  { id: 'world', file: 'preset_world.js', exportName: 'PRESET_WORLD' },
  { id: 'progression', file: 'preset_progression.js', exportName: 'PRESET_PROGRESSION' },
]

const HEADER = [
  '// ── Craft preset pools (character / world / progression) ─────────────────────',
  '// GENERATED FILE — do not hand-edit. Each family is authored as its own module',
  '// under `cli/preset-data/`; run `node cli/scripts/assemble-craft-presets.mjs`',
  '// (or any build) to regenerate. Sources are the reference corpus in `corpus/`.',
].join('\n')

const FOOTER = [
  '// Family lookup for the forms and the wizard: each descriptor that offers a',
  '// vocabulary reads its pool by family name, so adding a family is one entry in',
  '// the assembler rather than a new global per pool.',
  'const CRAFT_PRESET_BY_FAMILY = {}',
  'for (const preset of CRAFT_PRESETS) CRAFT_PRESET_BY_FAMILY[preset.family] = preset',
].join('\n')

/** Read one staged family module and return its exported preset object. */
async function readFamily(entry) {
  const mod = await import(join(DATA_DIR, entry.file))
  const preset = mod[entry.exportName]
  if (!preset) throw new Error('assemble-craft-presets: ' + entry.file + ' must export ' + entry.exportName)
  return preset
}

/** The exact fragment text for the current staging directory. */
export async function renderCraftPresetsFragment() {
  const chunks = []
  for (const entry of FAMILIES) {
    const preset = await readFamily(entry)
    const json = JSON.stringify(preset, null, 2)
    chunks.push('const ' + entry.exportName + ' = ' + json + '\n\nCRAFT_PRESETS.push(' + entry.exportName + ')')
  }
  return HEADER + '\n\nconst CRAFT_PRESETS = []\n\n' + chunks.join('\n\n') + '\n\n' + FOOTER + '\n'
}

async function main() {
  const next = await renderCraftPresetsFragment()
  if (process.argv.includes('--check')) {
    const current = readFileSync(FRAGMENT_PATH, 'utf8')
    if (current !== next) {
      console.error('craft-presets.js is stale: run node cli/scripts/assemble-craft-presets.mjs')
      process.exit(1)
    }
    console.log('craft-presets.js matches the staged families')
    return
  }
  writeFileSync(FRAGMENT_PATH, next)
  console.log('[presets] assembled ' + FAMILIES.length + ' families into craft-presets.js')
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main()
