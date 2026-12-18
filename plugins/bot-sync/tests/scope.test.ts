import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_SYNC_DIRS,
  EMPTY_SYNC_SCOPE,
  ScopeError,
  isFullyInScopeDir,
  isPathInScope,
  mayContainScopedPath,
  normalizeScope,
  parseScope,
  scopeSummary,
  scopesEqual,
  topLevelOf,
  validateScopeEntry,
} from '../src/core/scope.ts'
import type { SyncScope } from '../src/shared/types.ts'

function scopeOf(include: string[], exclude: string[] = []): SyncScope {
  return { schemaVersion: 1, include, exclude }
}

test('the default whitelist syncs only skills/ and corpus/', () => {
  assert.deepEqual([...DEFAULT_SYNC_DIRS], ['skills', 'corpus'])
  assert.deepEqual(EMPTY_SYNC_SCOPE, { schemaVersion: 1, include: [], exclude: [] })

  for (const relPath of [
    'skills',
    'skills/review/SKILL.md',
    'corpus',
    'corpus/chapter.txt',
    'corpus/nested/deep/file.md',
  ]) {
    assert.equal(isPathInScope(relPath, EMPTY_SYNC_SCOPE), true, `${relPath} is in the default scope`)
  }
  for (const relPath of [
    'reports/2026/summary.html',
    'reports',
    'notes/n.md',
    'outputs/run.log',
    'draft.txt',
    'run.err',
    'run.out',
    'session.taskflow',
    'skills2/lookalike.md',
    'corpus-extra/x.md',
    '',
  ]) {
    assert.equal(isPathInScope(relPath, EMPTY_SYNC_SCOPE), false, `${relPath} stays unsynced`)
  }
})

test('include adds folders and exclude prefix wins over both include and defaults', () => {
  const scope = scopeOf(['reports', 'templates/sub', 'skills'], ['reports/tmp', 'skills/private', 'templates/sub/secret'])
  assert.equal(isPathInScope('reports/a.html', scope), true)
  assert.equal(isPathInScope('reports/tmp/a.html', scope), false, 'an exclude under an include wins')
  assert.equal(isPathInScope('reports/tmp', scope), false)
  assert.equal(isPathInScope('reports2/a.html', scope), false, 'prefix matching is on whole segments')
  assert.equal(isPathInScope('templates/sub/a.md', scope), true)
  assert.equal(isPathInScope('templates/sub/secret/a.md', scope), false)
  assert.equal(isPathInScope('templates/other/a.md', scope), false)
  assert.equal(isPathInScope('skills/review/SKILL.md', scope), true)
  assert.equal(isPathInScope('skills/private/key.txt', scope), false)
  assert.equal(isPathInScope('corpus/a.txt', scope), true)

  const excludedDefault = scopeOf([], ['skills'])
  assert.equal(isPathInScope('skills/review/SKILL.md', excludedDefault), false)
  assert.equal(isPathInScope('corpus/a.txt', excludedDefault), true)

  const nestedInclude = scopeOf(['reports/sub'])
  assert.equal(mayContainScopedPath('reports', nestedInclude), true, 'a deeper include keeps the parent walkable')
  assert.equal(isPathInScope('reports/other/a', nestedInclude), false)
  assert.equal(isPathInScope('reports/sub/a', nestedInclude), true)
  assert.equal(mayContainScopedPath('other', nestedInclude), false)

  assert.equal(isFullyInScopeDir('skills', EMPTY_SYNC_SCOPE), true)
  assert.equal(isFullyInScopeDir('skills', scope), false, 'an exclude below it means it must still be walked')
  assert.equal(isFullyInScopeDir('reports', scope), false)
})

test('normalizeScope validates, dedupes and sorts entries', () => {
  const normalized = normalizeScope({
    schemaVersion: 1,
    include: ['zebra', 'alpha', 'zebra', 'templates/sub'],
    exclude: ['zeta', 'beta', 'zeta'],
  })
  assert.deepEqual(normalized, {
    schemaVersion: 1,
    include: ['alpha', 'templates/sub', 'zebra'],
    exclude: ['beta', 'zeta'],
  })
  assert.equal(scopesEqual(normalized, scopeOf(['alpha', 'templates/sub', 'zebra'], ['beta', 'zeta'])), true)
  assert.equal(scopesEqual(normalized, scopeOf(['alpha'])), false)

  assert.throws(() => normalizeScope({ include: 'not-an-array' }), ScopeError)
  assert.throws(() => normalizeScope({ exclude: [42] }), ScopeError)
  assert.throws(() => normalizeScope('nope'), ScopeError)
})

test('red lines, dedicated channels, absolute and traversal entries are refused', () => {
  const illegal = [
    'MEMORY.md',
    'memory',
    'memory/topic.md',
    'AGENTS.md',
    'CLAUDE.md',
    'bot.json',
    '.agents/skills/review',
    '.claude/skills/review',
    '.orca',
    '.orca/bot-tools.json',
    '.git',
    'skills/.git/config',
    'node_modules',
    'skills/a/node_modules/pkg',
    'SOUL.md',
    'avatar.png',
    'skills/a/run.pyc',
    'corpus/draft.tmp',
    'skills/a/foo~',
    'skills/a/.#lock',
    '/etc/passwd',
    '../outside',
    'skills/../../outside',
    'skills\\review',
    'C:/windows',
    './skills',
    'skills/',
    '',
    '  ',
    'skills//review',
  ]
  for (const entry of illegal) {
    assert.equal(validateScopeEntry(entry).ok, false, `${JSON.stringify(entry)} must be refused`)
    assert.throws(() => normalizeScope({ include: [entry] }), ScopeError, `${entry} must not normalize`)
  }
  for (const entry of ['skills', 'corpus', 'reports', 'references/deep', '.gitignore', 'templates']) {
    assert.equal(validateScopeEntry(entry).ok, true, `${entry} is a legal scope entry`)
  }
})

test('parseScope tolerates corrupt stored values by dropping illegal entries', () => {
  assert.deepEqual(parseScope(undefined), EMPTY_SYNC_SCOPE)
  assert.deepEqual(parseScope('nonsense'), EMPTY_SYNC_SCOPE)
  assert.deepEqual(
    parseScope({ include: ['reports', '../bad', 'reports', 'MEMORY.md'], exclude: ['skills', 42] }),
    scopeOf(['reports'], ['skills']),
  )
})

test('topLevelOf and scopeSummary describe the rules for the panel', () => {
  assert.equal(topLevelOf('skills/review/SKILL.md'), 'skills')
  assert.equal(topLevelOf('run.err'), 'run.err')
  assert.equal(topLevelOf('reports/2026/a.html'), 'reports')
  assert.deepEqual(scopeSummary(scopeOf(['reports'], ['corpus/tmp'])), {
    defaultInclude: ['skills', 'corpus'],
    include: ['reports'],
    exclude: ['corpus/tmp'],
  })
})
