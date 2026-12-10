import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  basicAuthToken,
  buildGitEnv,
  createGitEngine,
  detectPushProtection,
  redactSecret,
  GitError,
  type GitEngine,
} from '../src/core/git-engine.ts'
import { resolveContainedPath } from '../src/core/safe-path.ts'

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
