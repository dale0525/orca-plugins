import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { createGitEngine, GITIGNORE_BASELINE_LINES } from '../src/core/git-engine.ts'
import {
  MAX_GITIGNORE_BYTES,
  MAX_GITIGNORE_RULE_LENGTH,
  MAX_GITIGNORE_RULES,
  applicableLayers,
  isIgnoredPath,
  parseGitignore,
  readSafeGitignoreFile,
  shouldPruneIgnoredDir,
} from '../src/core/gitignore.ts'

function ignored(text: string, relPath: string, isDir = false): boolean {
  return isIgnoredPath([parseGitignore(text)], relPath, isDir)
}

test('comments, blank lines and escaped markers follow the gitignore rules', () => {
  const text = ['# a comment', '', '\\#literal.txt', '\\!bang.txt', 'notes.md'].join('\n')
  assert.equal(ignored(text, '#literal.txt'), true, 'an escaped hash is a literal name')
  assert.equal(ignored(text, '!bang.txt'), true, 'an escaped bang is a literal name, not a negation')
  assert.equal(ignored(text, 'notes.md'), true)
  assert.equal(ignored(text, 'other.md'), false)
  assert.equal(ignored('# a comment', '# a comment'), false, 'a comment is never a pattern')
})

test('a trailing slash only matches directories, and everything inside them', () => {
  const text = 'generated/'
  assert.equal(ignored(text, 'generated', true), true)
  assert.equal(ignored(text, 'generated', false), false, 'a file named generated is not a directory')
  assert.equal(ignored(text, 'a/b/generated', true), true, 'an unanchored directory rule matches at any depth')
  assert.equal(ignored(text, 'generated/out.txt'), true, 'what is inside an ignored directory is ignored')
})

test('a leading or inner slash anchors the rule to its own directory', () => {
  assert.equal(ignored('/root.txt', 'root.txt'), true)
  assert.equal(ignored('/root.txt', 'sub/root.txt'), false)
  assert.equal(ignored('a/b.txt', 'a/b.txt'), true)
  assert.equal(ignored('a/b.txt', 'x/a/b.txt'), false, 'an inner slash makes the rule anchored')
  assert.equal(ignored('b.txt', 'x/a/b.txt'), true, 'without a slash the name matches at any depth')
})

test('* ? [...] and ** behave like git without crossing a path separator', () => {
  assert.equal(ignored('*.log', 'a/b/c.log'), true)
  assert.equal(ignored('a/*.md', 'a/x.md'), true)
  assert.equal(ignored('a/*.md', 'a/b/x.md'), false, 'a single star never crosses a slash')
  assert.equal(ignored('file?.txt', 'file1.txt'), true)
  assert.equal(ignored('file?.txt', 'file12.txt'), false)
  assert.equal(ignored('file[0-9].txt', 'file3.txt'), true)
  assert.equal(ignored('file[0-9].txt', 'filex.txt'), false)
  assert.equal(ignored('file[!0-9].txt', 'filex.txt'), true)
  assert.equal(ignored('a/**/c.md', 'a/c.md'), true, '** also matches zero directories')
  assert.equal(ignored('a/**/c.md', 'a/b/d/c.md'), true)
  assert.equal(ignored('**/node_modules', 'x/y/node_modules'), true)
  assert.equal(ignored('docs/**', 'docs/a/b.md'), true)
})

test('a character class never matches a slash and an inner ** never crosses one', () => {
  assert.equal(ignored('a[x/y]b', 'axb'), true, 'the class still matches an ordinary member')
  assert.equal(ignored('a[x/y]b', 'a/b'), false, 'a slash inside a class is not a path separator')
  assert.equal(ignored('a[x/y]b', 'ayb'), true)
  assert.equal(ignored('a**b', 'ab'), true, 'an inner ** collapses to a single star')
  assert.equal(ignored('a**b', 'axxb'), true)
  assert.equal(ignored('a**b', 'a/b'), false, 'an inner ** does not cross a slash')
  assert.equal(ignored('a**b', 'a/x/b'), false)
})

test('a later negation undoes an earlier ignore, and a directory negation is not recursive', () => {
  const text = ['*.log', '!keep.log', 'generated/', '!generated/keep.txt'].join('\n')
  assert.equal(ignored(text, 'debug.log'), true)
  assert.equal(ignored(text, 'a/keep.log'), false)
  assert.equal(ignored(text, 'generated/drop.txt'), true)
  assert.equal(ignored(text, 'generated/keep.txt'), false, 'the negation re-includes the file')
  assert.equal(ignored(text, 'generated', true), true, 'the directory itself stays ignored')

  // The classic whitelist: `!dir/` re-includes the directory, never everything inside it.
  const whitelist = ['*', '!skills/', '!skills/a/', '!skills/a/SKILL.md'].join('\n')
  assert.equal(ignored(whitelist, 'skills', true), false)
  assert.equal(ignored(whitelist, 'skills/a', true), false)
  assert.equal(ignored(whitelist, 'skills/a/SKILL.md'), false)
  assert.equal(ignored(whitelist, 'skills/secret.txt'), true, 'a sibling file stays ignored')
  assert.equal(ignored(whitelist, 'skills/a/junk.tmp'), true, 'a nested file stays ignored')
})

test('deeper .gitignore layers override shallower ones', () => {
  const layers = [parseGitignore('*.log', ''), parseGitignore('!*.log', 'skills/a')]
  assert.equal(isIgnoredPath(layers, 'skills/b/x.log', false), true)
  assert.equal(isIgnoredPath(layers, 'skills/a/x.log', false), false, 'the deeper layer wins')
  assert.deepEqual(
    applicableLayers(layers, 'skills/a/x.log').map((layer) => layer.base),
    ['', 'skills/a'],
    'layers are applied shallowest first',
  )
})

test('Windows separators are normalised before matching', () => {
  assert.equal(ignored('generated/', 'skills\\a\\generated\\x.txt'), true)
  assert.equal(isIgnoredPath([parseGitignore('*.pyc', 'skills/a')], 'skills\\a\\run.pyc', false), true)
})

test('an ignored directory is only pruned when no negation can re-include something below', () => {
  assert.equal(shouldPruneIgnoredDir([parseGitignore('vendor/')], 'vendor'), true)
  assert.equal(
    shouldPruneIgnoredDir([parseGitignore(['vendor/', '!vendor/keep.txt'].join('\n'))], 'vendor'),
    false,
    'a deeper negation keeps the walk going',
  )
  assert.equal(
    shouldPruneIgnoredDir([parseGitignore(['vendor/', '!**/keep.txt'].join('\n'))], 'vendor'),
    false,
    'a ** negation can match below any directory',
  )
  assert.equal(
    shouldPruneIgnoredDir([parseGitignore(['vendor/', '!*/keep.txt'].join('\n'))], 'vendor'),
    false,
    'a wildcard segment negation can match below this directory name',
  )
  assert.equal(
    shouldPruneIgnoredDir([parseGitignore(['vendor/', '!v*/keep.txt'].join('\n'))], 'vendor'),
    false,
    'a prefix-wildcard segment matches this directory name',
  )
  assert.equal(
    shouldPruneIgnoredDir([parseGitignore(['vendor/', '!other/keep.txt'].join('\n'))], 'vendor'),
    true,
    'a negation about another directory does not open this one',
  )
  assert.equal(shouldPruneIgnoredDir([parseGitignore('vendor/')], 'other'), false)
})

test('a hostile pattern cannot make the matcher backtrack', () => {
  const started = Date.now()
  const repeated = parseGitignore(`${'a*'.repeat(25)}b`)
  assert.equal(isIgnoredPath([repeated], `${'a'.repeat(40)}c`, false), false)
  const nested = parseGitignore(`${'**/'.repeat(16)}b`)
  assert.equal(isIgnoredPath([nested], `${'a/'.repeat(24)}c`, false), false)
  const elapsed = Date.now() - started
  assert.ok(elapsed < 50, `matching two hostile patterns took ${elapsed}ms`)
})

test('an invalid or unterminated character class is read literally, never thrown', () => {
  const outOfOrder = parseGitignore('[z-a]')
  assert.equal(isIgnoredPath([outOfOrder], '[z-a]', false), true)
  assert.equal(isIgnoredPath([outOfOrder], 'z', false), false)
  const unterminated = parseGitignore('a[b')
  assert.equal(isIgnoredPath([unterminated], 'a[b', false), true)
  assert.doesNotThrow(() => parseGitignore('[z-a]\n[!]\n[\\'))
})

test('rule count and rule length are capped so one file cannot stall a scan', () => {
  const many = Array.from({ length: MAX_GITIGNORE_RULES + 25 }, (_, index) => `f${index}.txt`).join('\n')
  assert.equal(parseGitignore(many).rules.length, MAX_GITIGNORE_RULES)
  const long = 'x'.repeat(MAX_GITIGNORE_RULE_LENGTH + 1)
  assert.equal(parseGitignore(long).rules.length, 0)
  assert.equal(parseGitignore('ok.txt').rules.length, 1)
})

test('a symlinked or oversized .gitignore is never read', () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-gitignore-read-'))
  try {
    const outside = join(root, 'outside-rules')
    writeFileSync(outside, 'secret.txt\n')
    const linkFile = join(root, 'link', '.gitignore')
    mkdirSync(dirname(linkFile), { recursive: true })
    symlinkSync(outside, linkFile)
    assert.equal(readSafeGitignoreFile(linkFile), null, 'a symlink is never followed')

    const bigFile = join(root, 'big', '.gitignore')
    mkdirSync(dirname(bigFile), { recursive: true })
    writeFileSync(bigFile, 'a'.repeat(MAX_GITIGNORE_BYTES + 1))
    assert.equal(readSafeGitignoreFile(bigFile), null, 'an oversized file is skipped')

    const plain = join(root, 'plain', '.gitignore')
    mkdirSync(dirname(plain), { recursive: true })
    writeFileSync(plain, '*.log\n')
    assert.equal(readSafeGitignoreFile(plain), '*.log\n')
    assert.equal(readSafeGitignoreFile(join(root, 'missing', '.gitignore')), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------- ensureGitignore

interface Workspace {
  root: string
  remoteDir: string
  cleanup: () => void
}

function makeWorkspace(): Workspace {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-gitignore-'))
  const remoteDir = join(root, 'remote.git')
  mkdirSync(remoteDir, { recursive: true })
  execFileSync('git', ['init', '--bare', '--initial-branch=main'], { cwd: remoteDir })
  return { root, remoteDir, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

function engineFor(workspace: Workspace) {
  return createGitEngine({
    owner: 'example',
    repo: 'bots',
    branch: 'main',
    pat: null,
    cacheRoot: join(workspace.root, 'cache'),
    remoteUrl: workspace.remoteDir,
  })
}

test('ensureGitignore writes the baseline block once and keeps every custom line', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace)
    await engine.ensureClone()
    const file = join(engine.cacheDir, '.gitignore')
    assert.ok(existsSync(file), 'a clone always carries the baseline')
    const first = readFileSync(file, 'utf8')
    for (const line of GITIGNORE_BASELINE_LINES) assert.ok(first.includes(`${line}\n`), `${line} is present`)

    engine.ensureGitignore()
    assert.equal(readFileSync(file, 'utf8'), first, 'a second run changes nothing')

    writeFileSync(file, `# mine\n${first}custom-thing/\n`)
    engine.ensureGitignore()
    const third = readFileSync(file, 'utf8')
    assert.ok(third.startsWith('# mine\n'))
    assert.ok(third.includes('custom-thing/\n'))
    assert.equal(third.split('__pycache__/').length - 1, 1, 'the baseline is never duplicated')
  } finally {
    workspace.cleanup()
  }
})

test('ensureGitignore fills in only the lines a hand-written file is missing', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace)
    await engine.ensureClone()
    const file = join(engine.cacheDir, '.gitignore')
    writeFileSync(file, '# mine\n__pycache__/\n')
    engine.ensureGitignore()
    const text = readFileSync(file, 'utf8')
    assert.ok(text.startsWith('# mine\n__pycache__/\n'), 'the custom header and existing line stay first')
    assert.ok(text.includes('*.py[cod]\n'))
    assert.equal(text.split('__pycache__/').length - 1, 1)
  } finally {
    workspace.cleanup()
  }
})

test('ensureGitignore never writes through a symlinked .gitignore', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace)
    await engine.ensureClone()
    const file = join(engine.cacheDir, '.gitignore')
    const outside = join(workspace.root, 'outside-rules')
    writeFileSync(outside, 'mine\n')
    rmSync(file)
    symlinkSync(outside, file)

    engine.ensureGitignore()
    assert.equal(readFileSync(outside, 'utf8'), 'mine\n', 'the target outside the repository is untouched')
    assert.equal(engine.readGitignore(), null, 'a symlinked rule file is not read either')
  } finally {
    workspace.cleanup()
  }
})

test('readGitignore returns the repository rules and refuses an oversized file', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace)
    await engine.ensureClone()
    const file = join(engine.cacheDir, '.gitignore')
    writeFileSync(file, '# mine\n*.log\n')
    assert.equal(engine.readGitignore(), '# mine\n*.log\n')

    writeFileSync(file, '#'.repeat(MAX_GITIGNORE_BYTES + 1))
    assert.equal(engine.readGitignore(), null)
  } finally {
    workspace.cleanup()
  }
})
