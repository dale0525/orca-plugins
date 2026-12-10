#!/usr/bin/env node
/**
 * Extract the trimmed `playwright-core` runtime that `plugins/ux-audit` ships.
 *
 * The plugin must stay self-contained and install without a build step, so it vendors the
 * eleven runtime files of `playwright-core` instead of declaring it as a dependency. The
 * upstream package also carries UI bundles, type declarations, the WebP codec, CLI tools and
 * download scripts (about 20 MiB of it); none of them is loaded by `chromium.launch*`, and
 * shipping them would only bloat the plugin.
 *
 * Usage:
 *   node scripts/vendor-playwright.mjs                       # from the local install below
 *   node scripts/vendor-playwright.mjs /path/to/playwright-core
 *
 * The copy is verified: exactly the eleven whitelisted files, under 8 MiB in total, no
 * symlink, no native `.node` module, and `index.mjs` still imports and exposes `chromium`.
 */

import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** The only files `chromium.launchPersistentContext`/`connectOverCDP` reads at run time. */
const WHITELIST = [
  'package.json',
  'browsers.json',
  'index.js',
  'index.mjs',
  'LICENSE',
  'NOTICE',
  'ThirdPartyNotices.txt',
  'lib/bootstrap.js',
  'lib/coreBundle.js',
  'lib/utilsBundle.js',
  'lib/utilsBundle.js.LICENSE',
]

const MAX_TOTAL_BYTES = 8 * 1024 * 1024
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TARGET = join(ROOT, 'plugins', 'ux-audit', 'vendor', 'playwright-core')
const DEFAULT_SOURCE = join(homedir(), '.magpie-mcp', 'ux-audit', 'node_modules', 'playwright-core')

function fail(message) {
  console.error(`vendor-playwright: ${message}`)
  process.exit(1)
}

const source = resolve(process.argv[2] ?? DEFAULT_SOURCE)
if (!existsSync(join(source, 'package.json'))) fail(`no playwright-core package.json under ${source}`)
const version = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).version

rmSync(TARGET, { recursive: true, force: true })
let total = 0
for (const relative of WHITELIST) {
  const from = join(source, relative)
  if (!existsSync(from)) fail(`missing required file ${relative}`)
  const info = lstatSync(from)
  if (info.isSymbolicLink()) fail(`${relative} is a symlink`)
  if (!info.isFile()) fail(`${relative} is not a regular file`)
  if (relative.endsWith('.node')) fail(`${relative} is a native module`)
  total += info.size
  const to = join(TARGET, relative)
  mkdirSync(dirname(to), { recursive: true })
  copyFileSync(from, to)
}

if (WHITELIST.length !== 11) fail(`the whitelist must hold 11 files, it holds ${WHITELIST.length}`)
if (total >= MAX_TOTAL_BYTES) fail(`vendored bytes ${total} reach the 8 MiB limit`)

const loaded = await import(pathToFileURL(join(TARGET, 'index.mjs')).href)
if (typeof loaded.chromium?.launchPersistentContext !== 'function') {
  fail('index.mjs did not expose chromium.launchPersistentContext')
}

console.log(
  `vendor-playwright: ${WHITELIST.length} files, ${(total / 1024 / 1024).toFixed(2)} MiB, `
  + `version ${version} -> ${TARGET}`,
)
