#!/usr/bin/env node
/**
 * Refresh or verify `orca-catalog.json` for every plugin under `plugins/`.
 *
 * The release entry is printed by Orca itself (`orca plugin release-entry`), so
 * this script never hand-authors hashes. The commit is taken from the last
 * commit that touched the plugin directory: the catalog-only commit cannot name
 * itself, and the plugin bytes are identical at both commits.
 *
 * Usage:
 *   node scripts/sync-catalog.mjs --write
 *   node scripts/sync-catalog.mjs --check
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CATALOG_PATH = join(ROOT, 'orca-catalog.json')
const PLUGINS_DIR = join(ROOT, 'plugins')
const REPOSITORY_URL = 'https://github.com/dale0525/orca-plugins.git'
const REF = 'main'

const mode = process.argv.includes('--write') ? 'write' : process.argv.includes('--check') ? 'check' : null
if (!mode) {
  console.error('usage: node scripts/sync-catalog.mjs --write|--check')
  process.exit(2)
}

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function pluginDirs() {
  if (!existsSync(PLUGINS_DIR)) return []
  return readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `plugins/${entry.name}`)
    .sort()
}

function releaseEntry(sourcePath) {
  const output = execFileSync('orca', ['plugin', 'release-entry', sourcePath, '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const parsed = JSON.parse(output)
  if (parsed?.ok !== true || !parsed.result?.entry) {
    throw new Error(`${sourcePath}: release-entry did not return an entry`)
  }
  const entry = { ...parsed.result.entry }
  const commit = git('log', '-1', '--format=%H', 'HEAD', '--', sourcePath)
  if (commit === '') {
    throw new Error(`${sourcePath}: no commit found; commit the plugin directory before syncing the catalog`)
  }
  entry.commit = commit
  const manifest = readJson(join(ROOT, sourcePath, 'orca-plugin.json'))
  if (typeof manifest.license === 'string' && manifest.license !== '') entry.license = manifest.license
  return entry
}

function catalogEntryFor(catalog, sourcePath, manifest) {
  const found = (catalog.plugins ?? []).find((entry) => entry?.source?.path === sourcePath)
  if (found) return found
  const publisher = typeof manifest.publisher === 'string' && manifest.publisher !== '' ? manifest.publisher : 'local'
  const id = `${publisher}.${manifest.id}`
  return {
    id,
    source: { kind: 'git', url: REPOSITORY_URL, ref: REF, path: sourcePath },
    description: typeof manifest.description === 'string' ? manifest.description : manifest.name ?? id,
    categories: ['community'],
    releases: [],
  }
}

const catalog = existsSync(CATALOG_PATH)
  ? readJson(CATALOG_PATH)
  : {
      $schema: 'https://raw.githubusercontent.com/stablyai/orca/main/docs/schemas/plugins/orca-catalog.v2.schema.json',
      catalogVersion: 2,
      name: "Dale's Orca Plugins",
      owner: 'dale0525',
      plugins: [],
    }

const errors = []
const seen = new Set()
const nextPlugins = []

for (const sourcePath of pluginDirs()) {
  const manifest = readJson(join(ROOT, sourcePath, 'orca-plugin.json'))
  const entry = catalogEntryFor(catalog, sourcePath, manifest)
  seen.add(entry.id)
  let printed
  try {
    printed = releaseEntry(sourcePath)
  } catch (error) {
    errors.push(`${sourcePath}: ${String(error?.stderr || error?.message || error).trim()}`)
    nextPlugins.push(entry)
    continue
  }
  const releases = Array.isArray(entry.releases) ? entry.releases : []
  const newest = releases[0]
  if (mode === 'write') {
    if (newest?.version === printed.version) {
      releases[0] = { ...newest, ...printed }
    } else {
      releases.unshift(printed)
    }
    entry.releases = releases
    console.log(`${entry.id}: ${newest?.version === printed.version ? 'updated' : 'added'} release ${printed.version} (${printed.commit})`)
  } else if (newest?.version === printed.version) {
    const stale = Object.keys(printed).filter((key) => !isDeepStrictEqual(newest[key], printed[key]))
    if (stale.length > 0) errors.push(`${entry.id}: release ${printed.version} is stale (${stale.join(', ')})`)
    else console.log(`${entry.id}: release ${printed.version} is current (${printed.commit})`)
  } else {
    errors.push(`${entry.id}: plugin is ${printed.version} but the catalog has ${newest?.version ?? 'no release'}`)
  }
  nextPlugins.push(entry)
}

for (const entry of catalog.plugins ?? []) {
  if (entry?.source?.url === REPOSITORY_URL && !seen.has(entry.id)) {
    errors.push(`${entry.id}: source.path ${entry.source.path} is not a directory under plugins/`)
  }
}

catalog.plugins = nextPlugins
if (mode === 'write' && errors.length === 0) {
  writeFileSync(CATALOG_PATH, `${JSON.stringify(catalog, null, 2)}\n`)
  console.log(`wrote ${CATALOG_PATH}`)
}
if (errors.length > 0) {
  for (const error of errors) console.error(`error: ${error}`)
  process.exit(1)
}
console.log(mode === 'write' ? 'catalog: ok' : 'catalog entries: ok')
