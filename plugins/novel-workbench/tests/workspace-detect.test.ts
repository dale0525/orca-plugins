import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  classifyWorkspace,
  discoverNovelWorksRoot,
  isNovelWorksRoot,
  paneWorktreeSelector,
  resolveConfiguredWorksRoot,
  resolveCorpusDir,
  resolveWorksRoot,
} from '../src/workspace-detect.ts'

function withTempDir(run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'novel-plugin-detect-'))
  try {
    run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function worksRepo(root: string): string {
  const repo = join(root, 'novel-works')
  mkdirSync(join(repo, 'works'), { recursive: true })
  return repo
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ws-1',
    path: '/repo',
    hostId: 'local',
    kind: 'worktree',
    branch: 'main',
    name: 'repo',
    ...overrides,
  }
}

test('a works/ directory or .novel-repo.json identifies a works repository', () => {
  withTempDir((root) => {
    const repo = worksRepo(root)
    assert.equal(isNovelWorksRoot(repo), true)
    const marked = join(root, 'marked')
    mkdirSync(marked)
    writeFileSync(join(marked, '.novel-repo.json'), '{}')
    assert.equal(isNovelWorksRoot(marked), true)
    assert.equal(isNovelWorksRoot(join(root, 'plain')), false)
  })
})

test('a plain works-repository window is a workbench window addressed by path', () => {
  withTempDir((root) => {
    const repo = worksRepo(root)
    const info = classifyWorkspace(row({ path: repo }))
    assert.equal(info.isNovelWorksRoot, true)
    assert.equal(info.isLinkedBotWindow, false)
    assert.equal(info.isWorkbenchWindow, true)
    assert.equal(info.worksRoot, repo)
    assert.equal(info.paneWorktreeSelector, `path:${repo}`)
  })
})

test('a folder window named 白金网络作家 is a linked Bot window, not a works root', () => {
  withTempDir((root) => {
    const repo = worksRepo(root)
    const botHome = join(root, 'bot-demo')
    mkdirSync(botHome)
    const settings = { novelRepoPath: repo, linkedBotName: '白金网络作家' }
    const info = classifyWorkspace(row({
      id: 'folder:abc123',
      path: botHome,
      kind: 'folder',
      name: '白金网络作家',
    }), settings)
    assert.equal(info.isNovelWorksRoot, false)
    assert.equal(info.isLinkedBotWindow, true)
    assert.equal(info.isWorkbenchWindow, true)
    assert.equal(info.worksRoot, repo)
    assert.equal(info.paneWorktreeSelector, 'folder:abc123')
  })
})

test('bot.json supplies the linked name when the folder name is opaque', () => {
  withTempDir((root) => {
    const repo = worksRepo(root)
    const botHome = join(root, 'bot-demo')
    mkdirSync(botHome)
    writeFileSync(join(botHome, 'bot.json'), JSON.stringify({ name: '白金网络作家' }))
    const info = classifyWorkspace(row({
      id: 'folder:def456',
      path: botHome,
      kind: 'folder',
      name: 'bot-demo',
    }), { novelRepoPath: repo })
    assert.equal(info.isLinkedBotWindow, true)
    assert.equal(info.isWorkbenchWindow, true)
  })
})

test('an unrelated folder window is hidden from the workbench', () => {
  withTempDir((root) => {
    const repo = worksRepo(root)
    const other = join(root, 'other')
    mkdirSync(other)
    const info = classifyWorkspace(row({ id: 'folder:zzz', path: other, kind: 'folder', name: '其他' }), {
      novelRepoPath: repo,
    })
    assert.equal(info.isWorkbenchWindow, false)
    assert.equal(info.isLinkedBotWindow, false)
  })
})

test('a same-named folder workspace on a remote host is not a linked Bot window', () => {
  withTempDir((root) => {
    const repo = worksRepo(root)
    const remoteBot = join(root, 'remote-bot')
    mkdirSync(remoteBot)
    const info = classifyWorkspace(row({
      id: 'folder:remote',
      path: remoteBot,
      hostId: 'ssh:build-box',
      kind: 'folder',
      name: '白金网络作家',
    }), { novelRepoPath: repo, linkedBotName: '白金网络作家' })
    assert.equal(info.isLinkedBotWindow, false)
    assert.equal(info.isWorkbenchWindow, false)
  })
})

test('resolveConfiguredWorksRoot expands ~ and falls back to the default path', () => {
  assert.equal(resolveConfiguredWorksRoot({ novelRepoPath: '/tmp/novel-works' }), '/tmp/novel-works')
  const previous = process.env.NOVEL_WORKS_ROOT
  delete process.env.NOVEL_WORKS_ROOT
  try {
    assert.equal(resolveConfiguredWorksRoot({}), '')
  } finally {
    if (previous === undefined) delete process.env.NOVEL_WORKS_ROOT
    else process.env.NOVEL_WORKS_ROOT = previous
  }
  assert.equal(paneWorktreeSelector({ id: 'folder:x', kind: 'folder', path: '/x' }), 'folder:x')
})

function hostWith(rows: Record<string, unknown>[]) {
  return {
    host: {
      async call(method: string) {
        if (method === 'workspace.list') return { workspaces: rows }
        throw new Error(`unexpected host call ${method}`)
      },
    },
  }
}

function worksRow(path: string, id: string, kind = 'worktree') {
  return { id, path, hostId: 'local', kind, name: id, branch: 'main' }
}

test('explicit novelRepoPath wins over the environment and the workspace scan', async () => {
  const previous = process.env.NOVEL_WORKS_ROOT
  process.env.NOVEL_WORKS_ROOT = '/tmp/env-works'
  try {
    const orca = hostWith([worksRow('/tmp/scanned-works', 'ws-scan')])
    assert.equal(await resolveWorksRoot(orca, { novelRepoPath: '/tmp/explicit-works' }), '/tmp/explicit-works')
  } finally {
    if (previous === undefined) delete process.env.NOVEL_WORKS_ROOT
    else process.env.NOVEL_WORKS_ROOT = previous
  }
})

test('NOVEL_WORKS_ROOT is used before scanning when no setting is present', async () => {
  const previous = process.env.NOVEL_WORKS_ROOT
  process.env.NOVEL_WORKS_ROOT = '/tmp/env-works'
  try {
    const orca = hostWith([worksRow('/tmp/scanned-works', 'ws-scan')])
    assert.equal(await resolveWorksRoot(orca, {}), '/tmp/env-works')
  } finally {
    if (previous === undefined) delete process.env.NOVEL_WORKS_ROOT
    else process.env.NOVEL_WORKS_ROOT = previous
  }
})

test('an empty novelRepoPath discovers the marked main checkout, not a nested worktree', async () => {
  const previous = process.env.NOVEL_WORKS_ROOT
  delete process.env.NOVEL_WORKS_ROOT
  const root = mkdtempSync(join(tmpdir(), 'novel-plugin-discovery-'))
  try {
    const plain = worksRepo(root)
    const marked = join(root, 'marked-works')
    mkdirSync(join(marked, 'works'), { recursive: true })
    writeFileSync(join(marked, '.novel-repo.json'), '{}')
    const worktree = join(root, '.worktrees', 'branch-a')
    mkdirSync(join(worktree, 'works'), { recursive: true })
    writeFileSync(join(worktree, '.git'), 'gitdir: /elsewhere\n')
    const orca = hostWith([
      worksRow(worktree, 'ws-worktree'),
      worksRow(plain, 'ws-plain'),
      worksRow(marked, 'ws-marked'),
      worksRow(join(root, 'not-a-works-repo'), 'ws-other'),
    ])
    assert.equal(await discoverNovelWorksRoot(orca), marked)
  } finally {
    rmSync(root, { recursive: true, force: true })
    if (previous === undefined) delete process.env.NOVEL_WORKS_ROOT
    else process.env.NOVEL_WORKS_ROOT = previous
  }
})

test('corpusDir is explicit first, then NOVEL_CORPUS_DIR, then the linked Bot corpus', async () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-plugin-corpus-'))
  try {
    const botHome = join(root, 'bot-home')
    mkdirSync(join(botHome, 'corpus'), { recursive: true })
    writeFileSync(join(botHome, 'bot.json'), JSON.stringify({ name: '白金网络作家' }))
    const otherBot = join(root, 'other-bot')
    mkdirSync(join(otherBot, 'corpus'), { recursive: true })
    const orca = hostWith([
      worksRow(otherBot, 'folder:other', 'folder'),
      worksRow(botHome, 'folder:linked', 'folder'),
    ])
    const previous = process.env.NOVEL_CORPUS_DIR
    delete process.env.NOVEL_CORPUS_DIR
    try {
      assert.equal(await resolveCorpusDir(orca, {}), join(botHome, 'corpus'))
      assert.equal(await resolveCorpusDir(orca, { corpusDir: '/tmp/explicit-corpus' }), '/tmp/explicit-corpus')
      process.env.NOVEL_CORPUS_DIR = '/tmp/env-corpus'
      assert.equal(await resolveCorpusDir(orca, {}), '/tmp/env-corpus')
    } finally {
      if (previous === undefined) delete process.env.NOVEL_CORPUS_DIR
      else process.env.NOVEL_CORPUS_DIR = previous
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
