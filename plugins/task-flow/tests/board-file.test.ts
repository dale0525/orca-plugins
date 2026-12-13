import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { sameFolderPath } from '../src/board-file.ts'
import { normalizeProjectId } from '../src/runtime.ts'

const ROOT = mkdtempSync(join(tmpdir(), 'task-flow-path-test-'))
after(() => rmSync(ROOT, { recursive: true, force: true }))

test('normalizeProjectId trims, rejects empty, and defensively rejects the CLI repo: form', () => {
  assert.equal(normalizeProjectId('  346a7f4c-d7df  '), '346a7f4c-d7df', 'trims surrounding whitespace')
  assert.equal(normalizeProjectId(''), null, 'empty is not a project id')
  assert.equal(normalizeProjectId('   '), null, 'blank is not a project id')
  assert.equal(normalizeProjectId(undefined), null)
  assert.equal(normalizeProjectId(null), null)
  assert.equal(normalizeProjectId('repo:346a7f4c-d7df'), null, 'the CLI repo:<uuid> form is never a projectId')
  assert.equal(normalizeProjectId('REPO:346a7f4c-d7df'), null, 'the repo: prefix is rejected case-insensitively')
  assert.equal(normalizeProjectId('  repo:346a7f4c-d7df  '), null, 'trim happens before the repo: check')
  assert.equal(normalizeProjectId('repoish-id'), 'repoish-id', 'a bare id that only starts with "repo" is fine')
})

test('sameFolderPath folds separators, a trailing slash, platform case, and symlinks', () => {
  assert.equal(sameFolderPath('/a/b/', '/a/b', 'linux'), true, 'a trailing separator does not matter')
  assert.equal(
    sameFolderPath('C:\\Users\\me\\Task Flow', 'C:/Users/me/Task Flow', 'win32'),
    true,
    'backslashes fold to forward slashes on Windows',
  )
  assert.equal(sameFolderPath('/A/B', '/a/b', 'darwin'), true, 'macOS is case-insensitive')
  assert.equal(sameFolderPath('/A/B', '/a/b', 'win32'), true, 'Windows is case-insensitive')
  assert.equal(sameFolderPath('/A/B', '/a/b', 'linux'), false, 'Linux stays case-sensitive')

  // A symlinked prefix resolves to the same real path, so the board folder matches either spelling.
  const real = join(ROOT, 'real-target')
  mkdirSync(real)
  const link = join(ROOT, 'link-target')
  symlinkSync(real, link)
  assert.equal(sameFolderPath(real, link, 'darwin'), true, 'a symlinked path equals its target')
  assert.equal(sameFolderPath(link, real, 'linux'), true, 'symlink resolution is bidirectional')
})
