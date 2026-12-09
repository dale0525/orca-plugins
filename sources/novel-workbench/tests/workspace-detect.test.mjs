import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { isNovelWorksRoot } from '../../../plugins/novel-workbench/runtime/core/src/workspace-detect.mjs'

function withTempDir(run) {
  const root = mkdtempSync(join(tmpdir(), 'novel-detect-'))
  try {
    return run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('a works/ directory identifies a pure works repository', () => {
  withTempDir((root) => {
    mkdirSync(join(root, 'works'), { recursive: true })
    assert.equal(isNovelWorksRoot(root), true)
  })
})

test('a .novel-repo.json marker identifies a works repository without works/', () => {
  withTempDir((root) => {
    writeFileSync(join(root, '.novel-repo.json'), '{}')
    assert.equal(isNovelWorksRoot(root), true)
  })
})

test('a plain directory and a missing path are not works repositories', () => {
  withTempDir((root) => {
    assert.equal(isNovelWorksRoot(root), false)
    assert.equal(isNovelWorksRoot(join(root, 'missing')), false)
    assert.equal(isNovelWorksRoot(''), false)
  })
})

test('the workbench checkout itself is not mistaken for a works repository', () => {
  assert.equal(isNovelWorksRoot(join(import.meta.dirname, '..')), false)
})
