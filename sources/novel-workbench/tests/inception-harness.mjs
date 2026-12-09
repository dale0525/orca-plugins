/**
 * Dedicated loader for the inception catalogue fragments.
 *
 * The four presets that back the inception wizard live in their own fragments
 * under `src/client/views/inception/`. They are plain data and pure functions,
 * so they can be concatenated and evaluated without React, without the rest of
 * the bundle, and without a DOM. This harness does exactly that and returns the
 * top-level bindings, which is how the catalogue tests assert against the real
 * shipped source instead of a restated copy.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const INCEPTION_DIR = resolve(REPO_ROOT, 'client', 'views', 'inception')

/** Concatenation order used by build.mjs for the inception presets. */
export const INCEPTION_FRAGMENT_ORDER = [
  'genres.js',
  'templates.js',
  'scales.js',
  'prompt.js',
]

/** Names the harness returns; each must be declared by exactly one fragment. */
export const INCEPTION_EXPORTS = [
  'MAIN_GENRES',
  'GENRE_SUBGENRES',
  'GENRE_TAG_POOLS',
  'GLOBAL_TAG_POOLS',
  'SKILL_ROUTE_BY_GENRE',
  'resolveSkillRoute',
  'tagsForMainGenre',
  'toggleTag',
  'asText',
  'normalizeTagList',
  'INCEPTION_TEMPLATES',
  'TEMPLATE_BY_ID',
  'SCALE_SUGGESTIONS',
  'SCALES_BY_ID',
  'scaleById',
  'scaleNoteFor',
  'volumesRangeFor',
  'INCEPTION_PROMPT_TITLE',
  'SCAFFOLD_CLI_COMMAND',
  'readKnownFields',
  'renderKnownFields',
  'compileInceptionPrompt',
]

/** Read one fragment's source. */
export function readInceptionFragment(name) {
  return readFileSync(resolve(INCEPTION_DIR, name), 'utf8')
}

/** Read the four fragments exactly as build.mjs concatenates them. */
export function loadInceptionSource() {
  return INCEPTION_FRAGMENT_ORDER.map((name) => readInceptionFragment(name)).join('\n')
}

/**
 * Evaluate the inception fragments and return their top-level bindings.
 *
 * The fragments are concatenated into one function scope — the same shape the
 * real bundle uses — so a name declared twice would be a syntax error, and a
 * name missing from `INCEPTION_EXPORTS` is reported rather than silently
 * undefined. Evaluation happens in THIS realm (the fragments are pure data and
 * pure functions with no imports), so `assert.deepEqual` compares plain arrays
 * rather than objects from another vm context.
 * @returns {object} the catalogue bindings.
 */
export function loadInceptionCatalogue() {
  const source = loadInceptionSource()
  const body = `${source}\nreturn { ${INCEPTION_EXPORTS.join(', ')} };`
  const run = vm.runInThisContext(`(function () {\n${body}\n})()`, {
    filename: 'inception-fragments.js',
  })
  for (const name of INCEPTION_EXPORTS) {
    if (!(name in run)) throw new Error(`inception harness: ${name} was not declared by any fragment`)
  }
  return run
}
