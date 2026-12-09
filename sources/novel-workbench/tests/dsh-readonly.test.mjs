/**
 * Read-only compatibility check against the historical repository.
 *
 * The source repository is never written. When it is not mounted (another
 * machine, a clean checkout) the test skips rather than failing.
 */

import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { loadWork } from '../../../plugins/novel-workbench/runtime/core/src/story-index-v2.mjs'

const LEGACY_ROOT = '/tmp/legacy-novel'
const LEGACY_PREFIX = 'dsh-novel.'

function listFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === '.dsh' || entry.name === 'node_modules') continue
    const absolute = join(dir, entry.name)
    if (entry.isDirectory()) listFiles(absolute, out)
    else if (entry.isFile()) out.push(absolute)
  }
  return out
}

function legacySchemaFiles(worksDir) {
  const found = []
  for (const file of listFiles(worksDir)) {
    if (!/\.(md|markdown|yaml|yml)$/i.test(file)) continue
    const text = readFileSync(file, 'utf8')
    if (text.split('\n').some((line) => /^\s*schema:\s*dsh-novel\./.test(line))) found.push(file)
  }
  return found
}

test('historical repository loads every work with zero schema_id_invalid', async (t) => {
  const worksDir = join(LEGACY_ROOT, 'works')
  if (!existsSync(worksDir)) {
    t.skip('historical DSH-Novel checkout is not mounted')
    return
  }
  const works = readdirSync(worksDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .filter((entry) => statSync(join(worksDir, entry.name)).isDirectory())
    .filter((entry) => (
      existsSync(join(worksDir, entry.name, 'project.yaml'))
      || existsSync(join(worksDir, entry.name, 'canon', 'book.yaml'))
    ))
  assert.ok(works.length >= 5, `expected at least 5 active works, found ${works.length}`)

  const legacyFiles = legacySchemaFiles(worksDir)
  assert.ok(legacyFiles.length >= 284, `expected at least 284 legacy schema files, found ${legacyFiles.length}`)

  for (const entry of works) {
    const projectPath = `works/${entry.name}`
    const loaded = await loadWork({ absoluteProject: join(worksDir, entry.name), projectPath })
    const invalid = loaded.issues.filter((issue) => issue.code === 'schema_id_invalid')
    assert.deepEqual(invalid, [], `${projectPath} must not report schema_id_invalid`)
    assert.ok(loaded.snapshot.project, `${projectPath} must load its project.yaml`)
  }
})
