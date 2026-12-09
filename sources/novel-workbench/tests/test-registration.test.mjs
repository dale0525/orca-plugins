/**
 * Test-registration contract (blocking).
 *
 * Every `tests/**\/*.test.mjs` file must be named by `package.json`'s `test` or
 * `test:ui` script, otherwise it is dead code that no run ever executes. This
 * file is the standing guard: it diffs the directory listing against the
 * scripts, so a new test cannot be added without being registered.
 */

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const TESTS_DIR = join(REPO_ROOT, 'tests')

/**
 * Collect every `*.test.mjs` basename under `tests/`, recursively.
 * @returns {string[]} sorted basenames.
 */
function collectTestFiles() {
  const found = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === '__pycache__') continue
        walk(full)
      } else if (entry.isFile() && entry.name.endsWith('.test.mjs')) {
        found.push(entry.name)
      }
    }
  }
  walk(TESTS_DIR)
  return found.sort()
}

const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))

/**
 * Whether a script runs the whole tests directory (which registers every file).
 * @param {string} script - an npm script body.
 * @returns {boolean} true when the script delegates discovery to the runner.
 */
function runsWholeDirectory(script) {
  return /--test\s+(\.\/)?tests\/?(\s|$)/.test(script)
}

test('every test file is registered by the test or test:ui script', () => {
  const scripts = [pkg.scripts.test, pkg.scripts['test:ui']].filter((value) => typeof value === 'string')
  assert.ok(scripts.length === 2, 'package.json must define both "test" and "test:ui"')
  if (scripts.some(runsWholeDirectory)) return

  const registered = new Set()
  for (const script of scripts) {
    for (const match of script.matchAll(/tests\/([A-Za-z0-9._/-]+\.test\.mjs)/g)) {
      registered.add(match[1].split('/').pop())
    }
  }

  const unregistered = collectTestFiles().filter((name) => !registered.has(name))
  assert.deepEqual(
    unregistered,
    [],
    `unregistered test files (add them to package.json "test" or "test:ui"): ${unregistered.join(', ')}`,
  )
})

test('every file named by a test script actually exists', () => {
  const scripts = [pkg.scripts.test, pkg.scripts['test:ui']].filter((value) => typeof value === 'string')
  if (scripts.some(runsWholeDirectory)) return
  const present = new Set(collectTestFiles())
  const missing = []
  for (const script of scripts) {
    for (const match of script.matchAll(/tests\/([A-Za-z0-9._/-]+\.test\.mjs)/g)) {
      const name = match[1].split('/').pop()
      if (!present.has(name)) missing.push(match[1])
    }
  }
  assert.deepEqual(missing, [], `test scripts reference files that do not exist: ${missing.join(', ')}`)
})
