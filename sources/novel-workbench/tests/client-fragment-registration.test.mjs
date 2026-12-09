/**
 * Client-fragment registration contract.
 *
 * The build concatenates an explicit list of client fragments into one factory
 * scope. A fragment the list does not name is not an error — it is simply absent
 * from the bundle, so any code referencing it throws in the browser while the
 * build reports success. That is precisely the failure this guard exists for.
 */

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'

import { CLIENT_FRAGMENT_NAMES } from '../../../plugins/novel-workbench/runtime/cli/lib/client-build.mjs'
import { FRAGMENT_ORDER } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')
const BUNDLE = resolve(REPO_ROOT, '../../plugins/novel-workbench/runtime/server/dist/workbench-standalone.js')

const bundleSource = readFileSync(BUNDLE, 'utf8')

function clientSourceFiles() {
  const found = []
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        // `web/` is the standalone shell wrapper (prelude/entry/index.html), the
        // same role `tests/support/client-shell-*` plays for the harness; it is
        // not a shared fragment and is spliced in separately by the build.
        if (entry.name === 'web') continue
        visit(full)
        continue
      }
      if (entry.isFile() && entry.name.endsWith('.js')) {
        found.push(relative(CLIENT_DIR, full).replaceAll('\\', '/'))
      }
    }
  }
  visit(CLIENT_DIR)
  return found.sort()
}

const SOURCES = clientSourceFiles()

test('the fragment list is non-trivial and ordered', () => {
  assert.ok(CLIENT_FRAGMENT_NAMES.length >= 40, `expected the shared fragment list, saw ${CLIENT_FRAGMENT_NAMES.length}`)
  assert.ok(SOURCES.length >= 40, `expected real client sources, saw ${SOURCES.length}`)
  assert.equal(CLIENT_FRAGMENT_NAMES[0], 'constants.js')
  assert.equal(new Set(CLIENT_FRAGMENT_NAMES).size, CLIENT_FRAGMENT_NAMES.length, 'no fragment may be listed twice')
})

test('the test harness concatenates the same order the build ships', () => {
  assert.deepEqual(FRAGMENT_ORDER, ['prelude.js', ...CLIENT_FRAGMENT_NAMES, 'index.js'])
})

test('every client source file is registered as a fragment', () => {
  const registered = new Set(CLIENT_FRAGMENT_NAMES)
  const unregistered = SOURCES.filter((file) => !registered.has(file))
  assert.deepEqual(
    unregistered,
    [],
    `client sources not in the fragment list (they will never reach the bundle): ${unregistered.join(', ')}`,
  )
})

test('every registered fragment exists on disk', () => {
  const present = new Set(SOURCES)
  const missing = CLIENT_FRAGMENT_NAMES.filter((file) => !present.has(file))
  assert.deepEqual(missing, [], `the build names fragments that do not exist: ${missing.join(', ')}`)
})

test('fragments are registered in dependency order', () => {
  const indexOf = (name) => FRAGMENT_ORDER.indexOf(name)
  const orderings = [
    ['prelude.js', 'constants.js'],
    ['ui.js', 'views/volumes.js'],
    ['shell.js', 'views/volumes.js'],
    ['canvas/geometry.js', 'canvas/layout.js'],
    ['story/panel.js', 'views/volumes.js'],
    ['story/timeline.js', 'views/volumes.js'],
    ['views/volumes.js', 'index.js'],
  ]
  for (const [earlier, later] of orderings) {
    assert.ok(indexOf(earlier) !== -1, `${earlier} must be registered`)
    assert.ok(indexOf(later) !== -1, `${later} must be registered`)
    assert.ok(
      indexOf(earlier) < indexOf(later),
      `${earlier} must be registered before ${later} (dependency order)`,
    )
  }
})

test('every Drawer view reached the built bundle', () => {
  const drawerViews = ['NovelView', 'CanonEntityView', 'CanonDirectoryView', 'ScreenplaySceneView']
  for (const name of drawerViews) {
    assert.ok(
      bundleSource.includes(`function ${name}(`),
      `${name} must be defined in the built bundle; a Drawer route to it would throw at runtime`,
    )
  }
})
