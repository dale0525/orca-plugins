import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock, test } from 'node:test'
import {
  basicAuthToken,
  buildGitEnv,
  createGitEngine,
  defaultGitRunner,
  detectPushProtection,
  redactSecret,
  GitError,
  type GitEngine,
} from '../src/core/git-engine.ts'
import { resolveContainedPath } from '../src/core/safe-path.ts'
import { hashFile } from '../src/core/filter.ts'

type ProgressEntry = { phase: string; message: string; percent?: number }

const PAT = 'example-not-a-real-token-value'

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

interface Workspace {
  root: string
  remoteDir: string
  cleanup: () => void
}

function makeWorkspace(): Workspace {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-git-'))
  const remoteDir = join(root, 'remote.git')
  mkdirSync(remoteDir, { recursive: true })
  git(['init', '--bare', '--initial-branch=main'], remoteDir)
  return {
    root,
    remoteDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

function engineFor(workspace: Workspace, cacheName: string, pat: string | null = null): GitEngine {
  return createGitEngine({
    owner: 'example',
    repo: 'bots',
    branch: 'main',
    pat,
    cacheRoot: join(workspace.root, cacheName),
    remoteUrl: workspace.remoteDir,
  })
}

test('a first clone into an empty repository falls back to git init and pushes cleanly', async () => {
  const workspace = makeWorkspace()
  try {
    const a = engineFor(workspace, 'cache-a')
    const clone = await a.ensureClone()
    assert.equal(clone.head, null, 'an empty remote has no head yet')

    a.writeFile('bots/alpha/SOUL.md', '# Alpha\n\nFirst bot.\n')
    a.writeFile('bots/alpha/manifest.json', '{"schemaVersion":1}\n')
    const progress: ProgressEntry[] = []
    const pushed = await a.commitAndPush('bot-sync: seed', (entry) => progress.push(entry))
    assert.equal(pushed.pushed, true)
    assert.ok(pushed.sha)
    assert.ok(progress.some((entry) => entry.phase === 'pushing'))

    assert.equal(readFileSync(join(a.cacheDir, '.gitattributes'), 'utf8'), '* -text\n')
    assert.match(git(['log', '--oneline'], workspace.remoteDir), /bot-sync: seed/)

    const b = engineFor(workspace, 'cache-b')
    await b.ensureClone()
    assert.equal(b.readFile('bots/alpha/SOUL.md'), '# Alpha\n\nFirst bot.\n')
    assert.deepEqual(b.listFiles('bots'), ['bots/alpha/SOUL.md', 'bots/alpha/manifest.json'])
  } finally {
    workspace.cleanup()
  }
})

test('incremental pushes and pulls stay fast-forward on both sides', async () => {
  const workspace = makeWorkspace()
  try {
    const a = engineFor(workspace, 'cache-a')
    await a.ensureClone()
    a.writeFile('bots/alpha/SOUL.md', '# Alpha\n\nFirst bot.\n')
    await a.commitAndPush('seed')

    const b = engineFor(workspace, 'cache-b')
    await b.ensureClone()
    b.writeFile('bots/alpha/SOUL.md', '# Alpha\n\nFirst bot, edited on B.\n')
    await b.commitAndPush('edit from b')

    const pull = await a.syncPull()
    assert.equal(pull.status, 'fast-forwarded')
    assert.equal(a.readFile('bots/alpha/SOUL.md'), '# Alpha\n\nFirst bot, edited on B.\n')

    const noop = await a.syncPull()
    assert.equal(noop.status, 'up-to-date', 'already up to date is reported as up-to-date')
    assert.equal(await b.headSha(), await a.headSha())
  } finally {
    workspace.cleanup()
  }
})

test('multi-megabyte binary and text files survive an incremental push and pull', async () => {
  const workspace = makeWorkspace()
  try {
    const a = engineFor(workspace, 'cache-a')
    await a.ensureClone()
    const binary = Buffer.alloc(2 * 1024 * 1024 + 7)
    for (let index = 0; index < binary.length; index += 1) binary[index] = index % 251
    const text = Buffer.from('x'.repeat(2 * 1024 * 1024 + 3), 'utf8')
    a.writeFile('bots/alpha/files/corpus/blob.bin', binary)
    a.writeFile('bots/alpha/files/corpus/long.txt', text)
    await a.commitAndPush('big files')

    const b = engineFor(workspace, 'cache-b')
    await b.ensureClone()
    const pulledBinary = b.readFileBuffer('bots/alpha/files/corpus/blob.bin')
    assert.ok(pulledBinary)
    assert.equal(pulledBinary.length, binary.length)
    assert.deepEqual(pulledBinary, binary)
    assert.equal(b.readFileBuffer('bots/alpha/files/corpus/long.txt')?.length, text.length)
  } finally {
    workspace.cleanup()
  }
})

test('a slug change is recorded as a rename, not a delete plus an add', async () => {
  const workspace = makeWorkspace()
  try {
    const a = engineFor(workspace, 'cache-a')
    await a.ensureClone()
    const soul = `# Alpha\n\n${'A long and distinctive first paragraph. '.repeat(20)}\n`
    a.writeFile('bots/alpha-11111111/SOUL.md', soul)
    await a.commitAndPush('seed')

    await a.movePath('bots/alpha-11111111', 'bots/alpha-22222222')
    await a.commitAndPush('rename slug')

    const status = git(['log', '-1', '--diff-filter=R', '--name-status', '--format='], workspace.remoteDir)
    assert.match(status, /^R100\tbots\/alpha-11111111\/SOUL\.md\tbots\/alpha-22222222\/SOUL\.md/m)
  } finally {
    workspace.cleanup()
  }
})

test('the PAT never reaches .git/config, the command line or a log message', async () => {
  const workspace = makeWorkspace()
  try {
    const a = engineFor(workspace, 'cache-a', PAT)
    await a.ensureClone()
    a.writeFile('bots/alpha/SOUL.md', '# Alpha\n\nA bot.\n')
    const messages: string[] = []
    await a.commitAndPush('seed', (entry) => messages.push(entry.message))

    const config = readFileSync(join(a.cacheDir, '.git', 'config'), 'utf8')
    assert.ok(!config.includes(PAT), 'the token must not be written to .git/config')
    assert.ok(!config.includes(basicAuthToken(PAT)))
    assert.match(config, new RegExp(`url = ${workspace.remoteDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
    for (const message of messages) {
      assert.ok(!message.includes(PAT))
    }
  } finally {
    workspace.cleanup()
  }
})

test('the git environment clears credential.helper and scopes the header to github.com', () => {
  const env = buildGitEnv(PAT, { PATH: process.env.PATH ?? '' })
  assert.equal(env.GIT_TERMINAL_PROMPT, '0')
  assert.equal(env.GCM_INTERACTIVE, 'never')
  assert.equal(env.GIT_CONFIG_COUNT, '2')
  assert.equal(env.GIT_CONFIG_KEY_0, 'credential.helper')
  assert.equal(env.GIT_CONFIG_VALUE_0, '')
  assert.equal(env.GIT_CONFIG_KEY_1, 'http.https://github.com/.extraHeader')
  assert.equal(env.GIT_CONFIG_VALUE_1, `Authorization: Basic ${basicAuthToken(PAT)}`)

  const anonymous = buildGitEnv(null, { PATH: process.env.PATH ?? '' })
  assert.equal(anonymous.GIT_CONFIG_COUNT, '1')
  assert.equal(anonymous.GIT_CONFIG_KEY_1, undefined)
})

test('redactSecret removes the token and its basic-auth form', () => {
  const basic = basicAuthToken(PAT)
  const message = `fatal: could not read ${PAT} and ${basic}`
  const redacted = redactSecret(message, [PAT, basic])
  assert.ok(!redacted.includes(PAT))
  assert.ok(!redacted.includes(basic))
  assert.match(redacted, /\[REDACTED\]/)
  assert.equal(redactSecret('nothing to hide', [PAT]), 'nothing to hide')
})

test('a failed remote check is reported with a redacted message', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = createGitEngine({
      owner: 'example',
      repo: 'missing',
      branch: 'main',
      pat: PAT,
      cacheRoot: join(workspace.root, 'cache-missing'),
      remoteUrl: join(workspace.root, 'definitely-not-a-repository'),
    })
    const result = await engine.testRemote()
    assert.equal(result.ok, false)
    assert.ok(result.errorCode)
    assert.ok(!result.message.includes(PAT))
  } finally {
    workspace.cleanup()
  }
})

test('diverged branches are reported as a conflict and can be reset to the remote', async () => {
  const workspace = makeWorkspace()
  try {
    const a = engineFor(workspace, 'cache-a')
    await a.ensureClone()
    a.writeFile('bots/alpha/SOUL.md', '# Alpha\n\nA bot.\n')
    await a.commitAndPush('seed')

    const b = engineFor(workspace, 'cache-b')
    await b.ensureClone()

    // A commits locally without pushing, B pushes something else: the two histories diverge.
    a.writeFile('bots/alpha/local.txt', 'local work\n')
    git(['add', '-A'], a.cacheDir)
    git(['-c', 'user.name=bot-sync', '-c', 'user.email=bot-sync@orca.local', 'commit', '-m', 'local only'], a.cacheDir)

    b.writeFile('bots/alpha/remote.txt', 'remote work\n')
    await b.commitAndPush('remote only')

    const pull = await a.syncPull()
    assert.equal(pull.status, 'conflict')
    assert.ok(pull.message)

    const resolved = await a.resolveConflict('reset-to-remote')
    assert.equal(resolved.head, await b.headSha())
    assert.equal(a.readFile('bots/alpha/remote.txt'), 'remote work\n')
    assert.equal(a.readFile('bots/alpha/local.txt'), null)
  } finally {
    workspace.cleanup()
  }
})

test('concurrent callers are serialised instead of fighting over the index lock', async () => {
  const workspace = makeWorkspace()
  try {
    const a = engineFor(workspace, 'cache-a')
    await a.ensureClone()
    a.writeFile('bots/alpha/SOUL.md', '# Alpha\n\nA bot.\n')
    await a.commitAndPush('seed')

    a.writeFile('bots/alpha/one.txt', 'one\n')
    a.writeFile('bots/alpha/two.txt', 'two\n')
    const [first, second] = await Promise.all([a.commitAndPush('first'), a.commitAndPush('second')])
    assert.equal(first.pushed, true)
    assert.equal(second.pushed, true)

    const b = engineFor(workspace, 'cache-b')
    await b.ensureClone()
    assert.ok(existsSync(join(b.cacheDir, 'bots/alpha/one.txt')))
    assert.ok(existsSync(join(b.cacheDir, 'bots/alpha/two.txt')))
  } finally {
    workspace.cleanup()
  }
})

test('a dangling symlink in the cache never lets a write escape', () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace, 'cache-dangling')
    const outsideDir = join(workspace.root, 'outside')
    mkdirSync(outsideDir, { recursive: true })
    const outsideFile = join(outsideDir, 'planted.txt')
    mkdirSync(join(engine.cacheDir, 'bots'), { recursive: true })
    // The target does not exist, so `existsSync` reports the link itself as missing while the
    // parent directory outside the cache does exist: a write through it would land outside.
    symlinkSync(outsideFile, join(engine.cacheDir, 'bots', 'planted.txt'))

    assert.equal(resolveContainedPath(engine.cacheDir, 'bots/planted.txt'), null)
    assert.throws(() => engine.writeFile('bots/planted.txt', 'planted\n'), /outside the repository cache/)
    assert.equal(existsSync(outsideFile), false, 'nothing is created outside the cache')

    // A symlinked directory prefix would otherwise make `listFiles` read the outside tree.
    writeFileSync(join(outsideDir, 'secret.txt'), 'outside\n')
    symlinkSync(outsideDir, join(engine.cacheDir, 'bots', 'escape-dir'))
    assert.deepEqual(engine.listFiles('bots/escape-dir'), [], 'a symlinked prefix lists nothing')
  } finally {
    workspace.cleanup()
  }
})

test('the Git engine refuses an injected branch, a traversal repo or a bad owner', () => {
  const workspace = makeWorkspace()
  try {
    for (const config of [
      { owner: 'example', repo: 'bots', branch: '--upload-pack=evil' },
      { owner: 'example', repo: '..', branch: 'main' },
      { owner: 'bad owner!', repo: 'bots', branch: 'main' },
      { owner: 'example', repo: 'bots', branch: 'main..evil' },
    ]) {
      assert.throws(
        () =>
          createGitEngine({
            ...config,
            pat: null,
            cacheRoot: join(workspace.root, 'cache-refused'),
            remoteUrl: workspace.remoteDir,
          }),
        (error: unknown) => (error as { code?: string }).code === 'invalid_config',
      )
    }
  } finally {
    workspace.cleanup()
  }
})

test('every user-derived Git argument is separated from the options', async () => {
  const workspace = makeWorkspace()
  try {
    const calls: string[][] = []
    const engine = createGitEngine({
      owner: 'example',
      repo: 'bots',
      branch: 'feature/x',
      pat: null,
      cacheRoot: join(workspace.root, 'cache-args'),
      remoteUrl: workspace.remoteDir,
      run: async (args) => {
        calls.push(args)
        return { code: 1, stdout: '', stderr: 'not reachable' }
      },
    })
    await engine.testRemote()
    assert.deepEqual(calls[0], [
      'ls-remote',
      '--heads',
      '--',
      workspace.remoteDir,
      'refs/heads/feature/x',
    ])
  } finally {
    workspace.cleanup()
  }
})

const UNBLOCK_URL = 'https://github.com/example/bots/security/secret-scanning/unblock-secret/abc123'

function pushProtectionOutput(): string {
  return [
    'remote: error: GH013: Repository rule violations found for refs/heads/main.',
    'remote: - Push cannot contain secrets',
    `remote:   ${UNBLOCK_URL}`,
    ' ! [remote rejected] HEAD -> main (push declined due to repository rule violations)',
    `error: failed to push some refs to '${UNBLOCK_URL}'`,
  ].join('\n')
}

function rejectPushes(remoteDir: string): void {
  const hook = join(remoteDir, 'hooks', 'pre-receive')
  writeFileSync(
    hook,
    [
      '#!/bin/sh',
      'cat >/dev/null',
      'echo "remote: error: GH013: Repository rule violations found for refs/heads/main." >&2',
      'echo "remote: - Push cannot contain secrets" >&2',
      `echo "remote:   ${UNBLOCK_URL}" >&2`,
      'exit 1',
      '',
    ].join('\n'),
  )
  chmodSync(hook, 0o755)
}

test('Push Protection output is recognised and keeps its unblock link', () => {
  const info = detectPushProtection(pushProtectionOutput())
  assert.ok(info)
  assert.equal(info.unblockUrl, UNBLOCK_URL)
  assert.match(info.message, /Push Protection/)
  assert.ok(info.message.includes(`放行链接：${UNBLOCK_URL}`))
  assert.match(info.message, /明文凭据/)
  assert.match(info.message, /GitHub 原始输出/)
  assert.match(info.message, /GH013/, "GitHub's own output is kept verbatim")

  assert.equal(detectPushProtection('fatal: unable to access: Could not resolve host: github.com'), null)
  assert.equal(detectPushProtection(' ! [rejected] main -> main (non-fast-forward)'), null)

  const withSecret = detectPushProtection(`${pushProtectionOutput()}\n${PAT}`)
  assert.ok(withSecret)
  assert.ok(!redactSecret(withSecret.message, [PAT]).includes(PAT), 'the PAT is redacted from the message')
})

test('a GH013 repository rule that is not about secrets is an ordinary push failure', () => {
  const branchProtection = [
    'remote: error: GH013: Repository rule violations found for refs/heads/main.',
    'remote: - Required status check "ci" is expected.',
    'remote: - Commits must have verified signatures.',
    ' ! [remote rejected] HEAD -> main (push declined due to repository rule violations)',
    "error: failed to push some refs to 'https://github.com/example/bots.git'",
  ].join('\n')
  assert.equal(detectPushProtection(branchProtection), null)
})

test('a push blocked by Push Protection throws a named GitError with the unblock link', async () => {
  const workspace = makeWorkspace()
  try {
    rejectPushes(workspace.remoteDir)
    const engine = engineFor(workspace, 'cache-protected', PAT)
    await engine.ensureClone()
    engine.writeFile('bots/alpha/SOUL.md', '# Alpha\n\nA bot.\n')
    await assert.rejects(engine.commitAndPush('seed'), (error: unknown) => {
      assert.ok(error instanceof GitError)
      assert.equal(error.failureCode, 'push_protection')
      assert.ok(error.message.includes(UNBLOCK_URL))
      assert.match(error.message, /Push Protection/)
      assert.ok(!error.message.includes(PAT), 'the token never reaches the message')
      return true
    })
  } finally {
    workspace.cleanup()
  }
})

// --- duplicate resolution: read-only commit reference and atomic cleanup -------------------------

test('lastCommitOf names the newest commit that touched a directory and nothing else', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace, 'cache-a')
    await engine.ensureClone()
    assert.equal(await engine.lastCommitOf('bots/missing'), null, 'an unborn path has no commit')

    engine.writeFile('bots/alpha/SOUL.md', '# Alpha\n')
    await engine.commitAndPush('seed alpha')
    engine.writeFile('bots/beta/SOUL.md', '# Beta\n')
    await engine.commitAndPush('seed beta')

    const alpha = await engine.lastCommitOf('bots/alpha')
    assert.ok(alpha)
    assert.match(alpha.subject, /seed alpha/)
    assert.equal(Number.isNaN(Date.parse(alpha.iso)), false, 'the reference time is a real ISO timestamp')

    const beta = await engine.lastCommitOf('bots/beta')
    assert.ok(beta)
    assert.match(beta.subject, /seed beta/)

    // A path outside the cache is refused before Git ever runs.
    assert.equal(await engine.lastCommitOf('../outside'), null)
    assert.equal(await engine.lastCommitOf(''), null)
  } finally {
    workspace.cleanup()
  }
})

test('removePathsAndPush deletes every copy in one commit and one push', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace, 'cache-a')
    await engine.ensureClone()
    for (const slug of ['alpha', 'alpha-old', 'alpha-other']) {
      engine.writeFile(`bots/${slug}/SOUL.md`, `# Alpha ${slug}\n`)
    }
    await engine.commitAndPush('seed')
    const before = await engine.headSha()
    assert.ok(before)

    const progress: ProgressEntry[] = []
    const result = await engine.removePathsAndPush(
      ['bots/alpha-old', 'bots/alpha-other'],
      'bot-sync: remove duplicate copies',
      (entry) => progress.push(entry),
    )
    assert.deepEqual([...result.removed].sort(), ['bots/alpha-old', 'bots/alpha-other'])
    assert.equal(result.pushed, true)
    assert.ok(result.sha)
    assert.notEqual(result.sha, before)
    assert.equal(existsSync(join(engine.cacheDir, 'bots/alpha-old')), false)
    assert.equal(existsSync(join(engine.cacheDir, 'bots/alpha-other')), false)
    assert.ok(existsSync(join(engine.cacheDir, 'bots/alpha/SOUL.md')), 'the kept copy stays')
    assert.equal(git(['rev-list', '--count', `${before}..HEAD`], engine.cacheDir).trim(), '1')
    assert.ok(progress.some((entry) => entry.phase === 'pushing'))
    assert.ok(progress.some((entry) => entry.phase === 'committing'))

    const reader = engineFor(workspace, 'cache-b')
    await reader.ensureClone()
    assert.equal(reader.readFile('bots/alpha-old/SOUL.md'), null)
    assert.equal(reader.readFile('bots/alpha-other/SOUL.md'), null)
    assert.ok(reader.readFile('bots/alpha/SOUL.md'))
    assert.match(git(['log', '--oneline'], workspace.remoteDir), /remove duplicate copies/)
  } finally {
    workspace.cleanup()
  }
})

test('a rejected cleanup push rolls HEAD and every deleted directory back', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace, 'cache-a')
    await engine.ensureClone()
    for (const slug of ['alpha', 'alpha-old', 'alpha-other']) {
      engine.writeFile(`bots/${slug}/SOUL.md`, `# Alpha ${slug}\n`)
    }
    await engine.commitAndPush('seed')
    const before = await engine.headSha()
    assert.ok(before)

    rejectPushes(workspace.remoteDir)
    await assert.rejects(
      engine.removePathsAndPush(['bots/alpha-old', 'bots/alpha-other'], 'cleanup duplicates'),
      (error: unknown) => {
        assert.ok(error instanceof GitError)
        assert.equal(error.failureCode, 'push_protection')
        assert.equal(error.rolledBack, true, 'the caller is told the cache was restored')
        return true
      },
    )

    assert.equal(await engine.headSha(), before, 'HEAD never moves past the failed cleanup')
    assert.ok(existsSync(join(engine.cacheDir, 'bots/alpha-old/SOUL.md')))
    assert.ok(existsSync(join(engine.cacheDir, 'bots/alpha-other/SOUL.md')))
    assert.equal(
      git(['rev-list', '--count', 'origin/main..HEAD'], engine.cacheDir).trim(),
      '0',
      'no ahead commit is left to make a refresh show a phantom deletion',
    )
    assert.equal(git(['status', '--porcelain'], engine.cacheDir).trim(), '', 'the worktree is clean')

    const reader = engineFor(workspace, 'cache-b')
    await reader.ensureClone()
    assert.ok(reader.readFile('bots/alpha-old/SOUL.md'), 'the remote still holds every copy')
    assert.ok(reader.readFile('bots/alpha-other/SOUL.md'))
  } finally {
    workspace.cleanup()
  }
})

test('removePathsAndPush refuses Git metadata paths even inside the cache', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace, 'cache-a')
    await engine.ensureClone()
    engine.writeFile('bots/alpha/SOUL.md', '# Alpha\n')
    await engine.commitAndPush('seed')
    const before = await engine.headSha()

    for (const dir of ['.git', 'bots/alpha/.git', '.git/hooks']) {
      await assert.rejects(engine.removePathsAndPush([dir], 'metadata'), /Git metadata/)
    }
    assert.equal(await engine.headSha(), before, 'no refusal touched the repository')
    assert.ok(existsSync(join(engine.cacheDir, '.git')), 'Git metadata still exists')
    assert.ok(existsSync(join(engine.cacheDir, 'bots/alpha/SOUL.md')))
  } finally {
    workspace.cleanup()
  }
})

test('removePathsAndPush refuses a dirty worktree instead of sweeping it into the cleanup', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace, 'cache-a')
    await engine.ensureClone()
    for (const slug of ['alpha', 'alpha-old']) engine.writeFile(`bots/${slug}/SOUL.md`, `# ${slug}\n`)
    await engine.commitAndPush('seed')
    const before = await engine.headSha()

    // An unrelated leftover from an earlier action: exactly what a blind `git add -A` would commit.
    engine.writeFile('bots/alpha/unrelated-leftover.txt', 'not part of this cleanup\n')
    await assert.rejects(
      engine.removePathsAndPush(['bots/alpha-old'], 'cleanup duplicates'),
      /dirty worktree/,
    )

    assert.equal(await engine.headSha(), before, 'nothing was committed')
    assert.equal(
      readFileSync(join(engine.cacheDir, 'bots/alpha/unrelated-leftover.txt'), 'utf8'),
      'not part of this cleanup\n',
      'the unrelated file is neither deleted nor committed',
    )
    assert.ok(existsSync(join(engine.cacheDir, 'bots/alpha-old/SOUL.md')), 'no directory was deleted')
    assert.match(git(['status', '--porcelain'], engine.cacheDir), /unrelated-leftover\.txt/)
  } finally {
    workspace.cleanup()
  }
})

test('removePathsAndPush tolerates the baseline files ensureClone writes into an old repository', async () => {
  const workspace = makeWorkspace()
  try {
    // Build the repository with plain git: the engine would add its baseline files to the seed commit,
    // and this regression is about an existing repository that never had them.
    const seed = join(workspace.root, 'seed-worktree')
    git(['clone', '--', workspace.remoteDir, seed], workspace.root)
    git(['config', 'user.email', 'seed@example.test'], seed)
    git(['config', 'user.name', 'Seed'], seed)
    for (const slug of ['alpha', 'alpha-old', 'alpha-other']) {
      mkdirSync(join(seed, 'bots', slug), { recursive: true })
      writeFileSync(join(seed, 'bots', slug, 'SOUL.md'), `# Alpha ${slug}\n`)
    }
    git(['add', '-A'], seed)
    git(['commit', '-m', 'seed the old repository'], seed)
    git(['push', 'origin', 'HEAD:refs/heads/main'], seed)

    const engine = engineFor(workspace, 'cache-a')
    await engine.ensureClone()
    const before = await engine.headSha()
    assert.ok(before)
    assert.ok(existsSync(join(engine.cacheDir, '.gitignore')), 'ensureClone created the baseline .gitignore')
    assert.ok(existsSync(join(engine.cacheDir, '.gitattributes')), 'ensureClone created the baseline .gitattributes')
    const beforeStatus = git(['status', '--porcelain'], engine.cacheDir)
    assert.match(beforeStatus, /^\?\? \.gitignore$/m)
    assert.match(beforeStatus, /^\?\? \.gitattributes$/m)

    const result = await engine.removePathsAndPush(['bots/alpha-old', 'bots/alpha-other'], 'cleanup duplicates')
    assert.equal(result.pushed, true)
    const committed = git(['show', '--name-status', '--format=', 'HEAD'], engine.cacheDir)
      .split('\n')
      .filter((line) => line.length > 0)
      .sort()
    assert.deepEqual(
      committed,
      ['D\tbots/alpha-old/SOUL.md', 'D\tbots/alpha-other/SOUL.md'],
      'the cleanup commit contains only the requested deletions, never the engine baseline files',
    )
    assert.doesNotMatch(committed.join('\n'), /\.git(ignore|attributes)/)
    assert.equal(git(['rev-list', '--count', `${before}..HEAD`], engine.cacheDir).trim(), '1')

    // The tolerated files are still engine-owned worktree state, not part of this commit or the remote.
    const afterStatus = git(['status', '--porcelain'], engine.cacheDir)
    assert.match(afterStatus, /^\?\? \.gitignore$/m)
    assert.match(afterStatus, /^\?\? \.gitattributes$/m)
    assert.doesNotMatch(git(['ls-tree', '--name-only', 'HEAD'], workspace.remoteDir), /\.git(ignore|attributes)/)
  } finally {
    workspace.cleanup()
  }
})

test('a failed cleanup rollback also removes untracked residue from the attempt', async () => {
  const workspace = makeWorkspace()
  try {
    let engine: GitEngine
    let injectResidue = false
    engine = createGitEngine({
      owner: 'example',
      repo: 'bots',
      branch: 'main',
      pat: null,
      cacheRoot: join(workspace.root, 'cache-a'),
      remoteUrl: workspace.remoteDir,
      // Simulate a tool leaving a file behind between the clean check and the push failure: only the
      // rollback's `git clean -fd` can take it back out.
      run: async (args, options) => {
        if (injectResidue && args[0] === 'push') {
          writeFileSync(join(engine.cacheDir, 'bots/alpha-old/leftover.tmp'), 'residue\n')
        }
        return defaultGitRunner(args, options)
      },
    })
    await engine.ensureClone()
    for (const slug of ['alpha', 'alpha-old']) engine.writeFile(`bots/${slug}/SOUL.md`, `# ${slug}\n`)
    await engine.commitAndPush('seed')
    const before = await engine.headSha()
    injectResidue = true

    rejectPushes(workspace.remoteDir)
    await assert.rejects(
      engine.removePathsAndPush(['bots/alpha-old'], 'cleanup duplicates'),
      (error: unknown) => {
        assert.ok(error instanceof GitError)
        assert.equal(error.rolledBack, true)
        return true
      },
    )

    assert.equal(await engine.headSha(), before)
    assert.ok(existsSync(join(engine.cacheDir, 'bots/alpha-old/SOUL.md')))
    assert.equal(existsSync(join(engine.cacheDir, 'bots/alpha-old/leftover.tmp')), false)
    assert.equal(git(['status', '--porcelain'], engine.cacheDir).trim(), '')
  } finally {
    workspace.cleanup()
  }
})

test('removePathsAndPush refuses an empty set, escapes and symlinked targets', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace, 'cache-a')
    await engine.ensureClone()
    engine.writeFile('bots/alpha/SOUL.md', '# Alpha\n')
    await engine.commitAndPush('seed')

    await assert.rejects(engine.removePathsAndPush([], 'nothing'), /empty set of paths/)
    await assert.rejects(engine.removePathsAndPush(['../outside'], 'escape'), /outside the repository cache/)
    await assert.rejects(
      engine.removePathsAndPush(['bots/../../outside'], 'traversal'),
      /outside the repository cache/,
    )

    const outside = join(workspace.root, 'outside-target')
    mkdirSync(outside, { recursive: true })
    symlinkSync(outside, join(engine.cacheDir, 'bots', 'linked'))
    await assert.rejects(
      engine.removePathsAndPush(['bots/linked/file.txt'], 'symlink'),
      /outside the repository cache/,
    )

    assert.ok(existsSync(join(engine.cacheDir, 'bots/alpha/SOUL.md')), 'no refusal deleted anything')
    assert.ok(existsSync(outside), 'nothing outside the cache was touched')
  } finally {
    workspace.cleanup()
  }
})

// ---------------------------------------------------------------- atomic remote cleanup (Issue #9)

test('applyRemoteCleanupAndPush deletes exact residue files and writes metadata in one commit', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace, 'cache-a')
    await engine.ensureClone()
    engine.writeFile('bots/alpha/SOUL.md', '# Alpha\n\nKept.\n')
    engine.writeFile('bots/alpha/manifest.json', '{"schemaVersion":1,"meta":{"agent":"pi"}}\n')
    engine.writeFile('bots/alpha/files/reports/a.txt', 'a\n')
    engine.writeFile('bots/alpha/files/reports/b.txt', 'b\n')
    engine.writeFile('bots/alpha/files/skills/keep/SKILL.md', '# keep\n')
    await engine.commitAndPush('seed')
    const before = await engine.headSha()
    assert.ok(before)

    const nextManifest = `${JSON.stringify(
      {
        schemaVersion: 1,
        meta: { agent: 'pi' },
        syncScope: { schemaVersion: 1, include: [], exclude: [] },
      },
      null,
      2,
    )}\n`
    const cleanupLog = `${JSON.stringify(
      {
        schemaVersion: 1,
        events: {
          reports: {
            cleanupId: 'cleanup-1',
            cleanedAt: '2026-01-01T00:00:00.000Z',
            path: 'reports',
            fileCount: 2,
            totalBytes: 4,
            files: [],
            coarse: true,
          },
        },
      },
      null,
      2,
    )}\n`
    const progress: ProgressEntry[] = []
    const result = await engine.applyRemoteCleanupAndPush(
      {
        botDir: 'bots/alpha',
        removePaths: ['bots/alpha/files/reports/a.txt', 'bots/alpha/files/reports/b.txt'],
        writeFiles: {
          'bots/alpha/manifest.json': nextManifest,
          'bots/alpha/cleanup.json': cleanupLog,
        },
        message: 'bot-sync: clean residue',
      },
      (entry) => progress.push(entry),
    )
    assert.deepEqual(result.removed, ['bots/alpha/files/reports/a.txt', 'bots/alpha/files/reports/b.txt'])
    assert.equal(result.pushed, true)
    assert.notEqual(result.sha, before)
    assert.equal(git(['rev-list', '--count', `${before}..HEAD`], engine.cacheDir).trim(), '1')
    assert.ok(progress.some((entry) => entry.phase === 'pushing'))

    assert.equal(existsSync(join(engine.cacheDir, 'bots/alpha/files/reports/a.txt')), false)
    assert.equal(existsSync(join(engine.cacheDir, 'bots/alpha/files/reports/b.txt')), false)
    assert.equal(engine.readFile('bots/alpha/files/skills/keep/SKILL.md'), '# keep\n')
    assert.equal(engine.readFile('bots/alpha/SOUL.md'), '# Alpha\n\nKept.\n')
    assert.equal(engine.readFile('bots/alpha/cleanup.json'), cleanupLog)
    assert.equal(engine.readFile('bots/alpha/manifest.json'), nextManifest)

    const reader = engineFor(workspace, 'cache-b')
    await reader.ensureClone()
    assert.equal(reader.readFile('bots/alpha/files/reports/a.txt'), null)
    assert.equal(reader.readFile('bots/alpha/files/reports/b.txt'), null)
    assert.equal(reader.readFile('bots/alpha/cleanup.json'), cleanupLog)
  } finally {
    workspace.cleanup()
  }
})

test('a rejected atomic cleanup rolls the files and metadata back and leaves the worktree clean', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace, 'cache-a')
    await engine.ensureClone()
    engine.writeFile('bots/alpha/SOUL.md', '# Alpha\n')
    engine.writeFile('bots/alpha/manifest.json', '{"schemaVersion":1}\n')
    engine.writeFile('bots/alpha/files/reports/a.txt', 'a\n')
    await engine.commitAndPush('seed')
    const before = await engine.headSha()
    assert.ok(before)

    rejectPushes(workspace.remoteDir)
    await assert.rejects(
      engine.applyRemoteCleanupAndPush({
        botDir: 'bots/alpha',
        removePaths: ['bots/alpha/files/reports/a.txt'],
        writeFiles: {
          'bots/alpha/manifest.json': '{"schemaVersion":1,"syncScope":{"schemaVersion":1,"include":[],"exclude":[]}}\n',
          'bots/alpha/cleanup.json': '{"schemaVersion":1,"events":{}}\n',
        },
        message: 'bot-sync: clean residue',
      }),
      (error: unknown) => {
        assert.ok(error instanceof GitError)
        assert.equal(error.failureCode, 'push_protection')
        assert.equal(error.rolledBack, true)
        return true
      },
    )
    assert.equal(await engine.headSha(), before)
    assert.equal(engine.readFile('bots/alpha/manifest.json'), '{"schemaVersion":1}\n')
    assert.equal(engine.readFile('bots/alpha/cleanup.json'), null, 'the new tombstone file is rolled back')
    assert.ok(existsSync(join(engine.cacheDir, 'bots/alpha/files/reports/a.txt')))
    assert.equal(git(['status', '--porcelain'], engine.cacheDir).trim(), '')
    assert.equal(git(['rev-list', '--count', 'origin/main..HEAD'], engine.cacheDir).trim(), '0')
  } finally {
    workspace.cleanup()
  }
})

test('applyRemoteCleanupAndPush only allows removing files under <botDir>/files/', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace, 'cache-a')
    await engine.ensureClone()
    engine.writeFile('bots/alpha/SOUL.md', '# Alpha\n')
    engine.writeFile('bots/alpha/files/corpus/a.txt', 'a\n')
    engine.writeFile('bots/beta/files/corpus/b.txt', 'b\n')
    await engine.commitAndPush('seed')
    const before = await engine.headSha()

    for (const removePath of [
      'bots/alpha/SOUL.md',
      'bots/alpha/manifest.json',
      'bots/beta/files/corpus/b.txt',
      'bots/alpha/files/../SOUL.md',
      'bots/alpha/files/corpus/../../SOUL.md',
      'bots/alpha/files/.git/config',
      '../outside',
    ]) {
      await assert.rejects(
        engine.applyRemoteCleanupAndPush({
          botDir: 'bots/alpha',
          removePaths: [removePath],
          message: 'bad cleanup',
        }),
        /refusing|outside/,
        `${removePath} must be refused`,
      )
    }
    await assert.rejects(
      engine.applyRemoteCleanupAndPush({
        botDir: 'bots/alpha',
        removePaths: [],
        writeFiles: { 'bots/alpha/files/corpus/a.txt': 'rewritten\n' },
        message: 'metadata inside files',
      }),
      /metadata outside/,
    )
    await assert.rejects(
      engine.applyRemoteCleanupAndPush({
        botDir: 'bots/alpha',
        removePaths: [],
        writeFiles: { 'bots/beta/manifest.json': '{}\n' },
        message: 'metadata outside bot',
      }),
      /metadata outside/,
    )
    await assert.rejects(
      engine.applyRemoteCleanupAndPush({ botDir: 'bots/alpha', removePaths: [], message: 'empty' }),
      /empty remote cleanup/,
    )
    assert.equal(await engine.headSha(), before)
    assert.ok(existsSync(join(engine.cacheDir, 'bots/alpha/files/corpus/a.txt')))
    assert.ok(existsSync(join(engine.cacheDir, 'bots/beta/files/corpus/b.txt')))
  } finally {
    workspace.cleanup()
  }
})

test('applyRemoteCleanupAndPush refuses a symlinked cleanup target and leaves the outside file intact', async () => {
  const workspace = makeWorkspace()
  try {
    const engine = engineFor(workspace, 'cache-a')
    await engine.ensureClone()
    const outsideFile = join(workspace.root, 'outside-secret.txt')
    writeFileSync(outsideFile, 'secret\n')
    mkdirSync(join(engine.cacheDir, 'bots', 'alpha', 'files', 'reports'), { recursive: true })
    engine.writeFile('bots/alpha/files/reports/a.txt', 'a\n')
    symlinkSync(outsideFile, join(engine.cacheDir, 'bots', 'alpha', 'files', 'reports', 'link.txt'))
    await engine.commitAndPush('seed with a committed symlink')
    const before = await engine.headSha()
    assert.ok(before)

    await assert.rejects(
      engine.applyRemoteCleanupAndPush({
        botDir: 'bots/alpha',
        removePaths: ['bots/alpha/files/reports/link.txt'],
        message: 'bot-sync: clean residue',
      }),
      (error: unknown) => {
        assert.ok(error instanceof GitError)
        assert.match(error.message, /symlink|refusing/)
        return true
      },
    )
    assert.equal(readFileSync(outsideFile, 'utf8'), 'secret\n', 'the symlink target outside the repo is untouched')
    assert.equal(await engine.headSha(), before)
    assert.equal(git(['status', '--porcelain'], engine.cacheDir).trim(), '')
  } finally {
    workspace.cleanup()
  }
})

test('ensureClone configures an existing clone only once per engine until the cache is rebuilt', async () => {
  const workspace = makeWorkspace()
  let configCommands = 0
  try {
    const seed = engineFor(workspace, 'cache-seed')
    await seed.ensureClone()
    const engine = createGitEngine({
      owner: 'example',
      repo: 'bots',
      branch: 'main',
      pat: null,
      cacheRoot: join(workspace.root, 'cache-a'),
      remoteUrl: workspace.remoteDir,
      run: async (args, options) => {
        if (args[0] === 'config') configCommands += 1
        return defaultGitRunner(args, options)
      },
    })
    await engine.ensureClone()
    assert.equal(configCommands, 3)
    await engine.ensureClone()
    await engine.ensureClone()
    assert.equal(configCommands, 3, 'repeat ensureClone calls must not re-run git config')
    rmSync(join(engine.cacheDir, '.git'), { recursive: true, force: true })
    await engine.ensureClone()
    assert.equal(configCommands, 6, 'rebuilding a missing .git configures the new repository once')
  } finally {
    workspace.cleanup()
  }
})

test('syncPull and resolveConflict hard resets invalidate cached file hashes', async () => {
  const workspace = makeWorkspace()
  try {
    const a = engineFor(workspace, 'cache-a')
    await a.ensureClone()
    a.writeFile('bots/alpha/files/skills/a.md', 'one\n')
    await a.commitAndPush('seed')
    const b = engineFor(workspace, 'cache-b')
    await b.ensureClone()
    await b.syncPull()

    const sentinel = join(b.cacheDir, '.git', 'hash-sentinel.txt')
    writeFileSync(sentinel, 'sentinel\n')
    await hashFile(sentinel)
    let opens = 0
    const original = fs.createReadStream
    mock.method(fs, 'createReadStream', (...args: Parameters<typeof fs.createReadStream>) => {
      if (String(args[0]) === sentinel) opens += 1
      return original(...args)
    })
    syncBuiltinESMExports()
    try {
      a.writeFile('bots/alpha/files/skills/a.md', 'two\n')
      await a.commitAndPush('edit')
      await b.syncPull()
      await hashFile(sentinel)
      assert.equal(opens, 1, 'syncPull reset --hard must invalidate cached hashes under cacheDir')

      await b.resolveConflict('abort')
      await hashFile(sentinel)
      assert.equal(opens, 2, 'resolveConflict abort reset --hard must invalidate cached hashes')

      a.writeFile('bots/alpha/files/skills/a.md', 'three\n')
      await a.commitAndPush('edit again')
      await b.resolveConflict('reset-to-remote')
      await hashFile(sentinel)
      assert.equal(opens, 3, 'resolveConflict reset-to-remote must invalidate cached hashes')
    } finally {
      mock.restoreAll()
      syncBuiltinESMExports()
    }
  } finally {
    workspace.cleanup()
  }
})

test('failed rollback and successful cleanup pushes invalidate cached file hashes', async () => {
  const workspace = makeWorkspace()
  try {
    const a = engineFor(workspace, 'cache-a')
    await a.ensureClone()
    a.writeFile('bots/alpha/files/skills/a.md', 'original skill\n')
    a.writeFile('bots/alpha/manifest.json', '{"schemaVersion":1}\n')
    await a.commitAndPush('seed')
    const b = engineFor(workspace, 'cache-b')
    await b.ensureClone()

    const hook = join(workspace.remoteDir, 'hooks', 'pre-receive')
    writeFileSync(hook, '#!/bin/sh\nexit 1\n')
    chmodSync(hook, 0o755)

    const sentinel = join(b.cacheDir, '.git', 'hash-sentinel.txt')
    writeFileSync(sentinel, 'sentinel\n')
    await hashFile(sentinel)
    let opens = 0
    const original = fs.createReadStream
    mock.method(fs, 'createReadStream', (...args: Parameters<typeof fs.createReadStream>) => {
      if (String(args[0]) === sentinel) opens += 1
      return original(...args)
    })
    syncBuiltinESMExports()
    try {
      await assert.rejects(
        () => b.removePathsAndPush(['bots/alpha'], 'cleanup'),
        (error: unknown) => (error as GitError).rolledBack === true,
      )
      await hashFile(sentinel)
      assert.equal(opens, 1, 'removePathsAndPush rollback must invalidate cached hashes')
      assert.equal(b.readFile('bots/alpha/files/skills/a.md'), 'original skill\n')

      await assert.rejects(
        () => b.applyRemoteCleanupAndPush({
          botDir: 'bots/alpha',
          removePaths: ['bots/alpha/files/skills/a.md'],
          writeFiles: { 'bots/alpha/manifest.json': '{"changed":true}\n' },
          message: 'cleanup',
        }),
        (error: unknown) => (error as GitError).rolledBack === true,
      )
      await hashFile(sentinel)
      assert.equal(opens, 2, 'applyRemoteCleanupAndPush rollback must invalidate cached hashes')
      assert.equal(b.readFile('bots/alpha/files/skills/a.md'), 'original skill\n')
      assert.equal(b.readFile('bots/alpha/manifest.json'), '{"schemaVersion":1}\n')

      rmSync(hook, { force: true })
      await b.applyRemoteCleanupAndPush({
        botDir: 'bots/alpha',
        removePaths: ['bots/alpha/files/skills/a.md'],
        writeFiles: { 'bots/alpha/manifest.json': '{"changed":true}\n' },
        message: 'cleanup success',
      })
      await hashFile(sentinel)
      assert.equal(opens, 3, 'applyRemoteCleanupAndPush writes must invalidate cached hashes')
      assert.equal(b.readFile('bots/alpha/manifest.json'), '{"changed":true}\n')
    } finally {
      mock.restoreAll()
      syncBuiltinESMExports()
    }
  } finally {
    workspace.cleanup()
  }
})

test('configureRepo retries after a non-zero git config exit', async () => {
  const workspace = makeWorkspace()
  try {
    const seed = engineFor(workspace, 'cache-seed')
    await seed.ensureClone()
    let configCommands = 0
    let failOnce = true
    const engine = createGitEngine({
      owner: 'example',
      repo: 'bots',
      branch: 'main',
      pat: null,
      cacheRoot: join(workspace.root, 'cache-a'),
      remoteUrl: workspace.remoteDir,
      run: async (args, options) => {
        if (args[0] === 'config') {
          configCommands += 1
          if (failOnce && args[1] === 'core.autocrlf') {
            failOnce = false
            return { code: 1, stdout: '', stderr: 'transient config lock' }
          }
        }
        return defaultGitRunner(args, options)
      },
    })
    await engine.ensureClone()
    assert.equal(configCommands, 3, 'the failed configure pass still attempted all three keys')
    await engine.ensureClone()
    assert.equal(configCommands, 6, 'a non-zero config exit must not mark the repository configured')
    await engine.ensureClone()
    assert.equal(configCommands, 6, 'a successful retry is remembered')
  } finally {
    workspace.cleanup()
  }
})
