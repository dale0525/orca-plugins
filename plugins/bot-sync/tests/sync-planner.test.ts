import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { mock, test } from 'node:test'
import { createGitEngine, type GitEngine } from '../src/core/git-engine.ts'
import { computeBotIdentity, deriveRemoteSlug } from '../src/core/identity.ts'
import { LARGE_TEXT_THRESHOLD, hashFile } from '../src/core/filter.ts'
import { computeContentHash } from '../src/core/local-store.ts'
import { readScopeEntry } from '../src/core/scope-store.ts'
import { parseCleanupLog, readCleanupAck } from '../src/core/cleanup-store.ts'
import { loadQueue } from '../src/core/pending-queue.ts'
import {
  readSyncHeadersForFolder,
  readSyncHeadersStore,
} from '../src/core/sync-headers-store.ts'
import { createSyncPlanner, type SyncPlanner } from '../src/core/sync-planner.ts'
import type { BotListItem, SyncConfig } from '../src/shared/types.ts'

const CONFIG: SyncConfig = { owner: 'example', repo: 'bots', branch: 'main', folder: '' }

interface Fixture {
  root: string
  botsRoot: string
  dbPath: string
  profileDir: string
  pluginDataDir: string
  queuePath: string
  remoteDir: string
  cleanup: () => void
}

interface LocalBotSeed {
  id: string
  name: string
  folder: string
  agent: string
  soul: string
  avatar: string | null
  avatarColor?: string | null
  files?: Record<string, string>
  mcp?: unknown
  avatarPng?: Buffer
  launch?: Record<string, unknown>
  lookAround?: Record<string, unknown>
}

function makeFixture(localBots: LocalBotSeed[], settings?: unknown): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-planner-'))
  const botsRoot = join(root, 'bots')
  const profileDir = join(root, 'profiles', 'local-default')
  const pluginDataDir = join(root, 'plugins-data', 'test.bot-sync')
  const remoteDir = join(root, 'remote.git')
  for (const dir of [botsRoot, profileDir, pluginDataDir, remoteDir]) mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init', '--bare', '--initial-branch=main'], { cwd: remoteDir })

  const dbPath = join(profileDir, 'profile-state.db')
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('create table profile_state_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)')
  db.exec(
    'create table profile_state_documents (domain TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL, domain_version INTEGER NOT NULL, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, content_hash TEXT NOT NULL)',
  )
  db.prepare('insert into profile_state_meta (key, value) values (?, ?)').run('revision', '50')

  const bots = localBots.map((seed) => ({
    id: seed.id,
    name: seed.name,
    hostId: 'local',
    folder: seed.folder,
    folderWorkspaceId: `ws-${seed.id}`,
    agent: seed.agent,
    avatar: seed.avatar,
    avatarColor: seed.avatarColor ?? null,
    avatarOutfit: null,
    avatarRevision: 1,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${seed.id}`,
    ...(seed.launch ? { launch: seed.launch } : {}),
    ...(seed.lookAround ? { lookAround: seed.lookAround } : {}),
    createdAt: 1,
    updatedAt: 1,
  }))
  const workspaces = bots.map((bot) => ({
    id: bot.folderWorkspaceId,
    projectGroupId: 'group-bots',
    name: bot.name,
    folderPath: join(botsRoot, bot.folder),
    connectionId: null,
    createdFrom: 'manual',
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 1,
    createdAt: 1,
    updatedAt: 1,
  }))
  const insertDomain = db.prepare(
    'insert into profile_state_documents (domain, payload, domain_version, revision, updated_at, content_hash) values (?, ?, ?, ?, ?, ?)',
  )
  const write = (domain: string, payload: unknown, revision: number): void => {
    const text = JSON.stringify(payload)
    insertDomain.run(domain, text, 1, revision, Date.now(), computeContentHash(text))
  }
  write(
    'projectGroups',
    [{ id: 'group-bots', name: 'Bots', parentPath: botsRoot, createdFrom: 'manual' }],
    51,
  )
  write('bots', bots, 52)
  write('folderWorkspaces', workspaces, 53)
  db.prepare("update profile_state_meta set value = ? where key = 'revision'").run('53')
  if (settings !== undefined) {
    write('settings', settings, 54)
    db.prepare("update profile_state_meta set value = ? where key = 'revision'").run('54')
  }
  db.close()

  for (const seed of localBots) {
    const botDir = join(botsRoot, seed.folder)
    mkdirSync(botDir, { recursive: true })
    writeFileSync(join(botDir, 'SOUL.md'), seed.soul)
    writeFileSync(join(botDir, 'bot.json'), `${JSON.stringify({ id: seed.id, name: seed.name })}\n`)
    for (const [relPath, content] of Object.entries(seed.files ?? {})) {
      const target = join(botDir, relPath)
      mkdirSync(join(target, '..'), { recursive: true })
      writeFileSync(target, content)
    }
    if (seed.mcp !== undefined) {
      mkdirSync(join(botDir, '.orca'), { recursive: true })
      writeFileSync(join(botDir, '.orca', 'bot-tools.json'), `${JSON.stringify(seed.mcp, null, 2)}\n`)
    }
    if (seed.avatarPng) writeFileSync(join(botDir, 'avatar.png'), seed.avatarPng)
  }

  return {
    root,
    botsRoot,
    dbPath,
    profileDir,
    pluginDataDir,
    queuePath: join(pluginDataDir, 'pending-ops.json'),
    remoteDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

function seedEngine(fixture: Fixture): GitEngine {
  return createGitEngine({
    owner: CONFIG.owner,
    repo: CONFIG.repo,
    branch: CONFIG.branch,
    pat: null,
    cacheRoot: join(fixture.root, 'seed-cache'),
    remoteUrl: fixture.remoteDir,
  })
}

interface RemoteBotSeed {
  name: string
  soul: string
  meta?: Record<string, unknown>
  avatar?: Record<string, unknown>
  files?: Record<string, string>
  mcp?: unknown
  avatarPng?: Buffer
  syncScope?: unknown
}

async function seedRemoteBot(engine: GitEngine, seed: RemoteBotSeed): Promise<string> {
  const identity = computeBotIdentity(seed.name, seed.soul)
  const slug = deriveRemoteSlug(seed.name, identity.identityKey)
  const dir = `bots/${slug}`
  engine.writeFile(`${dir}/SOUL.md`, seed.soul)
  engine.writeFile(
    `${dir}/manifest.json`,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        identity: {
          name: identity.name,
          description: identity.description,
          specialty: identity.specialty,
          identityKey: identity.identityKey,
        },
        meta: seed.meta ?? { agent: 'pi' },
        avatar: seed.avatar ?? { kind: 'none', value: null, color: null, outfit: null, revision: 0 },
        ...(seed.syncScope !== undefined ? { syncScope: seed.syncScope } : {}),
        updatedAt: new Date(0).toISOString(),
      },
      null,
      2,
    )}\n`,
  )
  for (const [relPath, content] of Object.entries(seed.files ?? {})) {
    engine.writeFile(`${dir}/files/${relPath}`, content)
  }
  if (seed.avatarPng) engine.writeFile(`${dir}/avatar.png`, seed.avatarPng)
  if (seed.mcp !== undefined) {
    engine.writeFile(`${dir}/bot-tools.sync.json`, `${JSON.stringify(seed.mcp, null, 2)}\n`)
  }
  return slug
}

function makePlanner(
  fixture: Fixture,
  magpieBaseUrl: string | null = null,
  pat: string | null = null,
): SyncPlanner {
  return createSyncPlanner({
    botsRoot: fixture.botsRoot,
    dbPath: fixture.dbPath,
    profileDir: fixture.profileDir,
    pluginDataDir: fixture.pluginDataDir,
    cacheRoot: join(fixture.root, 'planner-cache'),
    readConfig: () => CONFIG,
    getPat: async () => pat,
    remoteUrl: fixture.remoteDir,
    magpie: async () =>
      magpieBaseUrl
        ? { found: true, baseUrl: magpieBaseUrl, source: 'gateway-live' as const }
        : { found: false, baseUrl: null, source: 'none' as const },
    platform: 'linux',
    skipRelaunch: true,
  })
}

const REVIEWER_SOUL = '# Reviewer\n\nReviews pull requests for correctness.\n'
const REVIEWER_ALT_SOUL = '# Reviewer\n\nWrites release notes.\n'
const WRITER_LOCAL_SOUL = '# Writer\n\nWrites chapters.\n\n## Style\n\nPlain prose.\n'
const WRITER_REMOTE_SOUL = '# Writer\n\nWrites chapters.\n\n## Style\n\nOrnate prose.\n'

function baseLocalBots(): LocalBotSeed[] {
  return [
    {
      id: 'bot-reviewer',
      name: 'Reviewer',
      folder: 'reviewer',
      agent: 'pi',
      soul: REVIEWER_SOUL,
      avatar: 'mascot:A1',
    },
    {
      id: 'bot-reviewer-2',
      name: 'Reviewer',
      folder: 'reviewer-2',
      agent: 'pi',
      soul: REVIEWER_ALT_SOUL,
      avatar: 'mascot:A1',
    },
    {
      id: 'bot-writer',
      name: 'Writer',
      folder: 'writer',
      agent: 'pi',
      soul: WRITER_LOCAL_SOUL,
      avatar: 'mascot:A1',
      files: {
        'skills/writing/SKILL.md': '# writing\n\nLocal skill text.\n',
        'corpus/notes.txt': 'local notes\n',
      },
      mcp: {
        servers: [
          {
            id: 'local-mcp-id',
            name: 'magpie',
            url: 'http://127.0.0.1:43123/mcp/magpie/hub',
            transport: 'http',
            headers: { Authorization: 'Bearer local-example' },
          },
        ],
      },
    },
  ]
}

async function seedRemote(fixture: Fixture): Promise<Record<string, string>> {
  const engine = seedEngine(fixture)
  await engine.ensureClone()
  const slugs = {
    reviewer: await seedRemoteBot(engine, {
      name: 'Reviewer',
      soul: REVIEWER_SOUL,
      avatar: { kind: 'mascot', value: 'mascot:A1', color: null, outfit: null, revision: 1 },
    }),
    reviewerAlt: await seedRemoteBot(engine, {
      name: 'Reviewer',
      soul: REVIEWER_ALT_SOUL,
      avatar: { kind: 'mascot', value: 'mascot:A1', color: null, outfit: null, revision: 1 },
    }),
    ghost: await seedRemoteBot(engine, {
      name: 'Ghost',
      soul: '# Ghost\n\nOnly exists in the repository.\n',
      files: { 'skills/ghost/SKILL.md': '# ghost\n' },
    }),
    writer: await seedRemoteBot(engine, {
      name: 'Writer',
      soul: WRITER_REMOTE_SOUL,
      meta: { agent: 'claude', itemsStale: 'never' },
      avatar: { kind: 'mascot', value: 'mascot:B1', color: '#f4c4cf', outfit: null, revision: 2 },
      files: {
        'skills/writing/SKILL.md': '# writing\n\nRemote skill text.\n',
        'corpus/extra.txt': 'remote extra\n',
      },
      mcp: {
        schemaVersion: 1,
        servers: [
          { name: 'magpie', url: 'magpie://local/mcp/magpie/hub', transport: 'http' },
          { name: 'ux-audit', command: 'node', args: ['lib/mcp.js'] },
        ],
      },
    }),
  }
  await engine.commitAndPush('seed')
  return slugs
}

test('same-name Bots on both sides become one conflict entry instead of silently overwriting', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    await seedRemote(fixture)
    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    assert.equal(job.status, 'done')
    const bots = job.result?.bots ?? []
    // The two local Reviewers plus the remote Reviewer all share one name → a single conflict entry,
    // alongside Writer (both) and the remote-only Ghost.
    assert.equal(bots.length, 3)
    const reviewer = bots.find((bot) => bot.name === 'Reviewer')
    assert.ok(reviewer)
    assert.equal(reviewer.status, 'duplicate')
    assert.ok(reviewer.duplicate)
    assert.deepEqual([...reviewer.duplicate.localFolders].sort(), ['reviewer', 'reviewer-2'])
    assert.equal(reviewer.duplicate.remoteDirs.length, 1)
    await assert.rejects(
      () => planner.getDiffOverview({ identityKey: reviewer.identityKey }),
      /重名冲突/,
    )

    const writer = bots.find((bot) => bot.name === 'Writer')
    assert.ok(writer)
    assert.equal(writer.presence, 'both')
    assert.equal(writer.status, 'modified')
    assert.ok(writer.diffCounts.soulHunks >= 1)
    assert.equal(writer.diffCounts.filesChanged, 3)
    assert.equal(writer.diffCounts.metaFields, 2)
    assert.equal(writer.diffCounts.avatarChanged, true)

    const ghost = bots.find((bot) => bot.name === 'Ghost')
    assert.ok(ghost)
    assert.equal(ghost.presence, 'remote-only')
    assert.equal(ghost.enabledLocally, false)
    assert.equal(ghost.status, 'remote-only')
    assert.equal(ghost.specialty, 'Only exists in the repository.')
  } finally {
    fixture.cleanup()
  }
})

test('the diff overview, file pages and previews stay inside the response budget', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    await seedRemote(fixture)
    const planner = makePlanner(fixture, 'http://127.0.0.1:5555')
    const refreshed = await planner.refresh(false)
    const writer = (refreshed.result?.bots ?? []).find((bot) => bot.name === 'Writer')
    assert.ok(writer)

    const overview = await planner.getDiffOverview({ identityKey: writer.identityKey })
    assert.equal(overview.name, 'Writer')
    assert.equal(overview.soul.totalHunks, 1)
    assert.equal(overview.files.total, 3)
    assert.equal(overview.meta.items.length, 2)
    assert.equal(overview.avatar.changed, true)
    assert.equal(overview.avatar.remote.value, 'mascot:B1')
    assert.equal(overview.mcp.magpie.baseUrl, 'http://127.0.0.1:5555')
    assert.equal(overview.mcp.items.length, 2, 'the header difference and the remote-only server both show')
    assert.ok(Buffer.byteLength(JSON.stringify(overview)) < 512 * 1024)

    const skills = await planner.getFilePage({
      identityKey: writer.identityKey,
      offset: 0,
      limit: 10,
      category: 'skill',
    })
    assert.equal(skills.total, 1)
    assert.equal(skills.items[0].relPath, 'skills/writing/SKILL.md')
    assert.equal(skills.items[0].change, 'modified')

    const corpus = await planner.getFilePage({
      identityKey: writer.identityKey,
      offset: 0,
      limit: 10,
      category: 'corpus',
    })
    assert.deepEqual(
      corpus.items.map((item) => `${item.relPath}:${item.change}`),
      ['corpus/extra.txt:added-remote', 'corpus/notes.txt:added-local'],
    )

    const preview = await planner.getFilePreview({
      identityKey: writer.identityKey,
      relPath: 'skills/writing/SKILL.md',
    })
    assert.equal(preview.kind, 'text-diff')
    if (preview.kind === 'text-diff') {
      assert.equal(preview.totalHunks, 1)
      assert.ok(preview.hunks[0].lines.some((line) => line.text.includes('Local skill text.')))
    }

    const addedRemote = await planner.getFilePreview({
      identityKey: writer.identityKey,
      relPath: 'corpus/extra.txt',
    })
    assert.equal(addedRemote.kind, 'text-diff', 'an added-remote file never throws ENOENT')
    if (addedRemote.kind === 'text-diff') {
      assert.ok(addedRemote.hunks.some((hunk) => hunk.lines.some((line) => line.text.includes('remote extra'))))
    }
  } finally {
    fixture.cleanup()
  }
})

test('a mixed selection writes the hot layer, pushes the repository and queues the cold layer', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    await seedRemote(fixture)
    const planner = makePlanner(fixture, 'http://127.0.0.1:5555')
    const refreshed = await planner.refresh(false)
    const writer = (refreshed.result?.bots ?? []).find((bot) => bot.name === 'Writer')
    assert.ok(writer)
    const overview = await planner.getDiffOverview({ identityKey: writer.identityKey })
    const hunkId = overview.soul.hunks[0].id

    const applied = await planner.applySelection({
      identityKey: writer.identityKey,
      soulChoices: { [hunkId]: 'remote-to-local' },
      fileChoices: {
        'skills/writing/SKILL.md': 'remote-to-local',
        'corpus/notes.txt': 'local-to-remote',
      },
      metaChoices: {
        agent: 'remote-to-local',
        'launch.model': 'skip',
        'launch.options': 'skip',
        itemsStale: 'skip',
        lookAround: 'skip',
      },
      avatarChoice: 'remote-to-local',
      mcpChoices: { magpie: 'local-to-remote' },
      commitMessage: 'bot-sync: writer round trip',
    })
    assert.equal(applied.status, 'done')
    const result = applied.result
    assert.ok(result)
    assert.ok(result.hotAppliedCount > 0)
    assert.ok(result.remotePushedSha)
    assert.equal(result.queuedColdOpsCount, 1)
    assert.equal(result.pendingOps.length, 1)
    assert.equal(result.pendingOps[0].kind, 'update-bot')
    assert.equal(result.pendingOps[0].botId, 'bot-writer')

    const writerDir = join(fixture.botsRoot, 'writer')
    assert.equal(readFileSync(join(writerDir, 'SOUL.md'), 'utf8'), WRITER_REMOTE_SOUL)
    assert.equal(readFileSync(join(writerDir, 'skills/writing/SKILL.md'), 'utf8'), '# writing\n\nRemote skill text.\n')
    assert.equal(readFileSync(join(writerDir, 'corpus/notes.txt'), 'utf8'), 'local notes\n')

    const check = createGitEngine({
      owner: CONFIG.owner,
      repo: CONFIG.repo,
      branch: CONFIG.branch,
      pat: null,
      cacheRoot: join(fixture.root, 'check-cache'),
      remoteUrl: fixture.remoteDir,
    })
    await check.ensureClone()
    const writerSlug = deriveRemoteSlug('Writer', writer.identityKey)
    assert.equal(check.readFile(`bots/${writerSlug}/files/corpus/notes.txt`), 'local notes\n')
    assert.equal(check.readFile(`bots/${writerSlug}/files/skills/writing/SKILL.md`), '# writing\n\nRemote skill text.\n')
    const pushedManifest = JSON.parse(check.readFile(`bots/${writerSlug}/manifest.json`) ?? '{}') as {
      meta?: { agent?: string }
      identity?: { name?: string }
    }
    assert.equal(pushedManifest.meta?.agent, 'claude', 'the remote copy follows the same choice')
    assert.equal(pushedManifest.identity?.name, 'Writer')

    const pushedMcp = check.readFile(`bots/${writerSlug}/bot-tools.sync.json`) ?? ''
    assert.match(pushedMcp, /magpie:\/\/local\/mcp\/magpie\/hub/)
    assert.ok(pushedMcp.includes('Bearer local-example'), 'MCP headers now cross machines in plain text')

    assert.equal(loadQueue(fixture.queuePath).ops.length, 1)
  } finally {
    fixture.cleanup()
  }
})

test('MCP headers and env reach the repository in plain text and come back from it', async () => {
  const localHeaders = { Authorization: 'Bearer local-example', 'X-API-Key': 'api-key-example' }
  const localEnv = { GITHUB_TOKEN: 'ghp_example_github_token', API_KEY: 'api_key_example', DEBUG: '1' }
  const localCredential = { ref: 'keychain:ux-audit' }
  const { fixture, planner, bot, slug } = await makeWriterPair({
    localMcp: {
      servers: [
        {
          id: 'local-mcp-id',
          name: 'ux-audit',
          url: 'http://127.0.0.1:41740/mcp',
          transport: 'http',
          headers: localHeaders,
          env: localEnv,
          credential: localCredential,
        },
        {
          id: 'plugin-mcp-id',
          plugin: { key: 'example.novel-workbench', server: 'novel-workbench' },
          name: 'novel-workbench',
          url: 'http://127.0.0.1:41740/mcp',
          headers: { Authorization: 'Bearer plugin-example' },
        },
      ],
    },
  })
  try {
    const pushed = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: { 'ux-audit': 'local-to-remote' },
    })
    assert.equal(pushed.status, 'done')
    assert.ok(pushed.result?.remotePushedSha)

    const check = checkEngine(fixture)
    await check.ensureClone()
    const repoConfig = JSON.parse(check.readFile(`bots/${slug}/bot-tools.sync.json`) ?? '{}') as {
      servers: Record<string, unknown>[]
    }
    assert.deepEqual(
      repoConfig.servers.map((server) => server.name),
      ['ux-audit'],
      'a plugin-contributed server never enters the repository',
    )
    const repoServer = repoConfig.servers[0]
    assert.deepEqual(repoServer.headers, localHeaders)
    assert.deepEqual(repoServer.env, localEnv)
    assert.equal(repoServer.credential, undefined, 'a credential handle never enters the repository')
    assert.equal(repoServer.id, undefined, 'the machine-local id is not synced')

    // Another machine holds stale local values: on restore the repository wins and the id stays.
    writeFileSync(
      join(fixture.botsRoot, 'writer', '.orca', 'bot-tools.json'),
      `${JSON.stringify(
        {
          servers: [
            {
              id: 'local-mcp-id',
              name: 'ux-audit',
              url: 'http://127.0.0.1:41740/mcp',
              headers: { Authorization: 'Bearer stale-example' },
              env: { API_KEY: 'stale-env' },
              credential: { ref: 'keychain:stale' },
            },
            {
              id: 'plugin-mcp-id',
              plugin: { key: 'example.novel-workbench', server: 'novel-workbench' },
              name: 'novel-workbench',
              url: 'http://127.0.0.1:41740/mcp',
              headers: { Authorization: 'Bearer plugin-example' },
            },
          ],
        },
        null,
        2,
      )}\n`,
    )

    const pulled = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: { 'ux-audit': 'remote-to-local' },
    })
    assert.equal(pulled.status, 'done')
    const localConfig = JSON.parse(
      readFileSync(join(fixture.botsRoot, 'writer', '.orca', 'bot-tools.json'), 'utf8'),
    ) as { servers: Record<string, unknown>[] }
    const restored = localConfig.servers.find((server) => server.name === 'ux-audit')
    assert.equal(restored?.id, 'local-mcp-id')
    assert.deepEqual(restored?.headers, localHeaders)
    assert.deepEqual(restored?.env, localEnv)
    assert.equal(restored?.credential, undefined, 'remote headers arrive with no credential handle')
    const pluginServers = localConfig.servers.filter((server) => server.name === 'novel-workbench')
    assert.equal(pluginServers.length, 1, 'the plugin server is neither duplicated nor overwritten')
    assert.deepEqual(pluginServers[0].plugin, { key: 'example.novel-workbench', server: 'novel-workbench' })
    assert.deepEqual(pluginServers[0].headers, { Authorization: 'Bearer plugin-example' })
  } finally {
    fixture.cleanup()
  }
})

test('a plugin-contributed MCP server is never overwritten by a remote entry', async () => {
  const { fixture, planner, bot } = await makeWriterPair({
    localMcp: {
      servers: [
        {
          id: 'plugin-mcp-id',
          plugin: { key: 'example.novel-workbench', server: 'novel-workbench' },
          name: 'novel-workbench',
          url: 'http://127.0.0.1:41740/mcp',
        },
      ],
    },
    remoteMcp: {
      schemaVersion: 1,
      servers: [
        {
          name: 'novel-workbench',
          url: 'http://127.0.0.1:41740/mcp',
          headers: { Authorization: 'Bearer remote-example' },
        },
      ],
    },
  })
  try {
    const localMcpFile = join(fixture.botsRoot, 'writer', '.orca', 'bot-tools.json')
    const before = readFileSync(localMcpFile, 'utf8')
    const applied = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: { 'novel-workbench': 'remote-to-local' },
    })
    assert.equal(applied.status, 'done')
    assert.equal(readFileSync(localMcpFile, 'utf8'), before, 'the plugin server keeps its own configuration')
  } finally {
    fixture.cleanup()
  }
})

test('a push rejected by GitHub Push Protection reports push_protection and the unblock link', async () => {
  const pat = 'ghp_example_pat_that_must_never_leak'
  const fixture = makeFixture([
    {
      id: 'bot-writer',
      name: 'Writer',
      folder: 'writer',
      agent: 'pi',
      soul: WRITER_LOCAL_SOUL,
      avatar: 'mascot:A1',
      mcp: {
        servers: [
          {
            name: 'ux-audit',
            url: 'http://127.0.0.1:41740/mcp',
            headers: { Authorization: 'Bearer example' },
          },
        ],
      },
    },
  ])
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    await seedRemoteBot(engine, {
      name: 'Writer',
      soul: WRITER_LOCAL_SOUL,
      meta: { agent: 'pi' },
      avatar: { kind: 'mascot', value: 'mascot:A1', color: null, outfit: null, revision: 1 },
    })
    await engine.commitAndPush('seed writer')

    const unblockUrl =
      'https://github.com/example/bots/security/secret-scanning/unblock-secret/abc123'
    const hook = join(fixture.remoteDir, 'hooks', 'pre-receive')
    writeFileSync(
      hook,
      [
        '#!/bin/sh',
        'cat >/dev/null',
        'echo "remote: error: GH013: Repository rule violations found for refs/heads/main." >&2',
        'echo "remote: - Push cannot contain secrets" >&2',
        `echo "remote:   ${unblockUrl}" >&2`,
        'exit 1',
        '',
      ].join('\n'),
    )
    chmodSync(hook, 0o755)

    const planner = makePlanner(fixture, null, pat)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Writer')
    assert.ok(bot)
    const applied = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: { 'ux-audit': 'local-to-remote' },
    })
    assert.equal(applied.status, 'failed')
    assert.equal(applied.error?.code, 'push_protection')
    const message = applied.error?.message ?? ''
    assert.match(message, /Push Protection/)
    assert.ok(message.includes(unblockUrl), 'the unblock link survives so it can be opened')
    assert.ok(!message.includes(pat), 'the bot-sync PAT never reaches the panel')
  } finally {
    fixture.cleanup()
  }
})

test('changing the first paragraph is an ordinary change, never blocked as an identity edit', async () => {
  const localSoul = '# Wrap\n\nA description that\nwraps here.\n'
  const remoteSoul = '# Wrap\n\nA description\nthat wraps here.\n'
  const fixture = makeFixture([
    { id: 'bot-wrap', name: 'Wrap', folder: 'wrap', agent: 'pi', soul: localSoul, avatar: 'mascot:A1' },
  ])
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    await seedRemoteBot(engine, { name: 'Wrap', soul: remoteSoul })
    await engine.commitAndPush('seed wrap')

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const wrap = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Wrap')
    assert.ok(wrap)
    const overview = await planner.getDiffOverview({ identityKey: wrap.identityKey })
    assert.ok(overview.soul.hunks.length >= 1, 'the line-wrap difference is a normal SOUL hunk')

    const applied = await planner.applySelection({
      identityKey: wrap.identityKey,
      soulChoices: { [overview.soul.hunks[0].id]: 'remote-to-local' },
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: {},
    })
    assert.equal(applied.status, 'done')
    assert.equal(readFileSync(join(fixture.botsRoot, 'wrap', 'SOUL.md'), 'utf8'), remoteSoul)
  } finally {
    fixture.cleanup()
  }
})

test('enabling a remote-only Bot stages its files and queues a create', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    await seedRemote(fixture)
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const ghost = (refreshed.result?.bots ?? []).find((bot) => bot.name === 'Ghost')
    assert.ok(ghost)

    const result = await planner.setBotEnabled({ identityKey: ghost.identityKey, enabled: true })
    assert.equal(result.ok, true)
    assert.equal(result.pendingOps.length, 1)
    const op = result.pendingOps[0]
    assert.equal(op.kind, 'create-bot')
    assert.equal(op.botName, 'Ghost')
    assert.match(op.targetFolder, /^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    assert.ok(op.fullCreateSpec)

    const staged = join(fixture.botsRoot, op.targetFolder)
    assert.ok(existsSync(join(staged, '.bot-sync-pending-create')))
    assert.equal(readFileSync(join(staged, 'SOUL.md'), 'utf8'), '# Ghost\n\nOnly exists in the repository.\n')
    assert.equal(readFileSync(join(staged, 'skills/ghost/SKILL.md'), 'utf8'), '# ghost\n')

    const after = await planner.getDiffOverview({ identityKey: ghost.identityKey })
    assert.equal(after.soul.totalHunks, 0, 'a remote-only Bot has no local SOUL to diff against')
    assert.ok(after.files.items.every((item) => item.change === 'added-remote'))
  } finally {
    fixture.cleanup()
  }
})

test('disabling a local Bot queues a delete and leaves the repository alone', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    await seedRemote(fixture)
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const writer = (refreshed.result?.bots ?? []).find((bot) => bot.name === 'Writer')
    assert.ok(writer)

    await assert.rejects(
      () => planner.setBotEnabled({ identityKey: writer.identityKey, enabled: false }),
      /二次确认/,
    )

    const result = await planner.setBotEnabled({
      identityKey: writer.identityKey,
      enabled: false,
      confirmDelete: true,
    })
    assert.equal(result.pendingOps.length, 1)
    const op = result.pendingOps[0]
    assert.equal(op.kind, 'delete-bot')
    assert.equal(op.botId, 'bot-writer')
    assert.equal(op.folderWorkspaceId, 'ws-bot-writer')

    const check = createGitEngine({
      owner: CONFIG.owner,
      repo: CONFIG.repo,
      branch: CONFIG.branch,
      pat: null,
      cacheRoot: join(fixture.root, 'check-cache'),
      remoteUrl: fixture.remoteDir,
    })
    await check.ensureClone()
    const writerSlug = deriveRemoteSlug('Writer', writer.identityKey)
    assert.ok(check.readFile(`bots/${writerSlug}/SOUL.md`), 'the repository keeps the Bot')
  } finally {
    fixture.cleanup()
  }
})

test('a large avatar is served in chunks of at most 300 KiB', async () => {
  const avatar = Buffer.alloc(700_000)
  for (let index = 0; index < avatar.length; index += 1) avatar[index] = index % 251
  const bots = baseLocalBots()
  bots[2] = { ...bots[2], avatar: 'upload:0123456789abcdef', avatarPng: avatar }
  const fixture = makeFixture(bots)
  try {
    await seedRemote(fixture)
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const writer = (refreshed.result?.bots ?? []).find((bot) => bot.name === 'Writer')
    assert.ok(writer)

    const first = await planner.getAvatarChunk({
      identityKey: writer.identityKey,
      side: 'local',
      chunkIndex: 0,
    })
    assert.equal(first.available, true)
    assert.equal(first.mimeType, 'image/png')
    assert.equal(first.totalBytes, avatar.length)
    assert.equal(first.totalChunks, 3)

    const pieces: Buffer[] = []
    for (let index = 0; index < (first.totalChunks ?? 0); index += 1) {
      const chunk = await planner.getAvatarChunk({
        identityKey: writer.identityKey,
        side: 'local',
        chunkIndex: index,
      })
      const raw = Buffer.from(chunk.base64Chunk ?? '', 'base64')
      assert.ok(raw.length <= 300_000, 'each chunk stays at or under 300 KiB of raw bytes')
      assert.ok(Buffer.byteLength(chunk.base64Chunk ?? '') < 512 * 1024, 'and under the response budget')
      pieces.push(raw)
    }
    const reassembled = Buffer.concat(pieces)
    assert.equal(reassembled.length, avatar.length)
    assert.equal(
      createHash('sha256').update(reassembled).digest('hex'),
      createHash('sha256').update(avatar).digest('hex'),
    )

    const remote = await planner.getAvatarChunk({
      identityKey: writer.identityKey,
      side: 'remote',
      chunkIndex: 0,
    })
    assert.equal(remote.available, false, 'the remote Bot has no uploaded avatar')
  } finally {
    fixture.cleanup()
  }
})

test('a single hunk can be pushed to the repository without changing the local file', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    await seedRemote(fixture)
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const writer = (refreshed.result?.bots ?? []).find((bot) => bot.name === 'Writer')
    assert.ok(writer)
    const overview = await planner.getDiffOverview({ identityKey: writer.identityKey })
    const hunkId = overview.soul.hunks[0].id

    const applied = await planner.applySelection({
      identityKey: writer.identityKey,
      soulChoices: { [hunkId]: 'local-to-remote' },
      fileChoices: {},
      metaChoices: {
        agent: 'skip',
        'launch.model': 'skip',
        'launch.options': 'skip',
        itemsStale: 'skip',
        lookAround: 'skip',
      },
      avatarChoice: 'skip',
      mcpChoices: {},
    })
    assert.equal(applied.status, 'done')
    assert.equal(readFileSync(join(fixture.botsRoot, 'writer', 'SOUL.md'), 'utf8'), WRITER_LOCAL_SOUL)

    const check = createGitEngine({
      owner: CONFIG.owner,
      repo: CONFIG.repo,
      branch: CONFIG.branch,
      pat: null,
      cacheRoot: join(fixture.root, 'check-cache'),
      remoteUrl: fixture.remoteDir,
    })
    await check.ensureClone()
    const writerSlug = deriveRemoteSlug('Writer', writer.identityKey)
    assert.equal(check.readFile(`bots/${writerSlug}/SOUL.md`), WRITER_LOCAL_SOUL)
  } finally {
    fixture.cleanup()
  }
})

test('publishing a local-only Bot creates its repository folder', async () => {
  const bots = baseLocalBots()
  bots.push({
    id: 'bot-solo',
    name: 'Solo',
    folder: 'solo',
    agent: 'pi',
    soul: '# Solo\n\nLives only here.\n',
    avatar: 'mascot:A1',
    files: { 'skills/solo/SKILL.md': '# solo\n' },
  })
  const fixture = makeFixture(bots)
  try {
    await seedRemote(fixture)
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const solo = (refreshed.result?.bots ?? []).find((bot) => bot.name === 'Solo')
    assert.ok(solo)
    assert.equal(solo.presence, 'local-only')

    const published = await planner.publishLocalBot({ identityKey: solo.identityKey })
    assert.equal(published.status, 'done')
    assert.ok(published.result?.pushedSha)
    assert.equal(published.result?.remoteSlug, deriveRemoteSlug('Solo', solo.identityKey))

    const check = createGitEngine({
      owner: CONFIG.owner,
      repo: CONFIG.repo,
      branch: CONFIG.branch,
      pat: null,
      cacheRoot: join(fixture.root, 'check-cache'),
      remoteUrl: fixture.remoteDir,
    })
    await check.ensureClone()
    assert.ok(check.readFile(`bots/${published.result?.remoteSlug}/SOUL.md`))
    assert.equal(check.readFile(`bots/${published.result?.remoteSlug}/files/skills/solo/SKILL.md`), '# solo\n')

    const after = await planner.refresh(false)
    const soloAfter = (after.result?.bots ?? []).find((bot) => bot.name === 'Solo')
    assert.equal(soloAfter?.presence, 'both')
    assert.equal(soloAfter?.status, 'synced')
  } finally {
    fixture.cleanup()
  }
})

// ---------------------------------------------------------------- rework round 1 regressions

const LOCAL_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
const REMOTE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6])
const SKIP_META = {
  agent: 'skip' as const,
  'launch.model': 'skip' as const,
  'launch.options': 'skip' as const,
  itemsStale: 'skip' as const,
  lookAround: 'skip' as const,
}

function remoteHead(fixture: Fixture): string {
  return execFileSync('git', ['rev-parse', 'main'], { cwd: fixture.remoteDir, encoding: 'utf8' }).trim()
}

function checkEngine(fixture: Fixture): GitEngine {
  return createGitEngine({
    owner: CONFIG.owner,
    repo: CONFIG.repo,
    branch: CONFIG.branch,
    pat: null,
    cacheRoot: join(fixture.root, `check-${Math.random().toString(16).slice(2)}`),
    remoteUrl: fixture.remoteDir,
  })
}

interface WriterPairOptions {
  localFiles?: Record<string, string>
  remoteFiles?: Record<string, string>
  localMcp?: unknown
  remoteMcp?: unknown
  localAvatar?: string | null
  localAvatarPng?: Buffer
  remoteAvatar?: Record<string, unknown>
  remoteAvatarPng?: Buffer
  localSoul?: string
  remoteSoul?: string
  localAgent?: string
  remoteAgent?: string
}

async function makeWriterPair(options: WriterPairOptions = {}): Promise<{
  fixture: Fixture
  planner: SyncPlanner
  bot: { identityKey: string; name: string }
  slug: string
}> {
  const fixture = makeFixture([
    {
      id: 'bot-writer',
      name: 'Writer',
      folder: 'writer',
      agent: options.localAgent ?? 'pi',
      soul: options.localSoul ?? WRITER_LOCAL_SOUL,
      avatar: options.localAvatar === undefined ? 'mascot:A1' : options.localAvatar,
      ...(options.localFiles ? { files: options.localFiles } : {}),
      ...(options.localMcp !== undefined ? { mcp: options.localMcp } : {}),
      ...(options.localAvatarPng ? { avatarPng: options.localAvatarPng } : {}),
    },
  ])
  const engine = seedEngine(fixture)
  await engine.ensureClone()
  const slug = await seedRemoteBot(engine, {
    name: 'Writer',
    soul: options.remoteSoul ?? WRITER_REMOTE_SOUL,
    meta: { agent: options.remoteAgent ?? 'claude' },
    avatar: options.remoteAvatar ?? {
      kind: 'mascot',
      value: 'mascot:B1',
      color: '#f4c4cf',
      outfit: null,
      revision: 2,
    },
    ...(options.remoteFiles ? { files: options.remoteFiles } : {}),
    ...(options.remoteMcp !== undefined ? { mcp: options.remoteMcp } : {}),
    ...(options.remoteAvatarPng ? { avatarPng: options.remoteAvatarPng } : {}),
  })
  await engine.commitAndPush('seed writer')
  const planner = makePlanner(fixture, 'http://127.0.0.1:5555')
  const refreshed = await planner.refresh(false)
  const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Writer')
  assert.ok(bot)
  return { fixture, planner, bot, slug }
}

test('skip and remote-to-local never rewrite the remote manifest or delete its avatar', async () => {
  const { fixture, planner, bot, slug } = await makeWriterPair({
    localAvatar: 'upload:0123456789abcdef',
    localAvatarPng: LOCAL_PNG,
    remoteAvatar: {
      kind: 'upload',
      value: 'upload:fedcba9876543210',
      color: '#fbbf24',
      outfit: null,
      revision: 4,
      sha256: createHash('sha256').update(REMOTE_PNG).digest('hex'),
    },
    remoteAvatarPng: REMOTE_PNG,
    remoteFiles: { 'corpus/remote.txt': 'remote only\n' },
  })
  try {
    const before = remoteHead(fixture)
    const pulled = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: { 'corpus/remote.txt': 'remote-to-local' },
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: {},
    })
    assert.equal(pulled.status, 'done')
    assert.equal(pulled.result?.remotePushedSha, null)
    assert.equal(remoteHead(fixture), before, 'the repository is untouched')
    assert.equal(readFileSync(join(fixture.botsRoot, 'writer', 'corpus', 'remote.txt'), 'utf8'), 'remote only\n')

    const noop = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: {},
    })
    assert.equal(noop.status, 'done')
    assert.equal(noop.result?.remotePushedSha, null)
    assert.equal(remoteHead(fixture), before)

    const check = checkEngine(fixture)
    await check.ensureClone()
    assert.deepEqual(check.readFileBuffer(`bots/${slug}/avatar.png`), REMOTE_PNG, 'the remote avatar survives')
  } finally {
    fixture.cleanup()
  }
})

test('a local-to-remote selection pushes metadata and uploads the avatar', async () => {
  const { fixture, planner, bot, slug } = await makeWriterPair({
    localAvatar: 'upload:0123456789abcdef',
    localAvatarPng: LOCAL_PNG,
  })
  try {
    const applied = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: {},
      metaChoices: { ...SKIP_META, agent: 'local-to-remote' },
      avatarChoice: 'local-to-remote',
      mcpChoices: {},
    })
    assert.equal(applied.status, 'done')
    assert.ok(applied.result?.remotePushedSha)

    const check = checkEngine(fixture)
    await check.ensureClone()
    const manifest = JSON.parse(check.readFile(`bots/${slug}/manifest.json`) ?? '{}') as {
      meta?: { agent?: string }
      avatar?: { kind?: string; sha256?: string }
    }
    assert.equal(manifest.meta?.agent, 'pi')
    assert.equal(manifest.avatar?.kind, 'upload')
    assert.equal(manifest.avatar?.sha256, createHash('sha256').update(LOCAL_PNG).digest('hex'))
    assert.deepEqual(check.readFileBuffer(`bots/${slug}/avatar.png`), LOCAL_PNG)
  } finally {
    fixture.cleanup()
  }
})

test('a stale old-slug remote directory is migrated to the new name-only slug on push', async () => {
  const localSoul = '# Wrap\n\nA description that\nwraps here.\n'
  const remoteSoul = '# Wrap\n\nA description\nthat wraps here.\n'
  const fixture = makeFixture([
    { id: 'bot-wrap', name: 'Wrap', folder: 'wrap', agent: 'pi', soul: localSoul, avatar: 'mascot:A1' },
  ])
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    const slug = await seedRemoteBot(engine, { name: 'Wrap', soul: remoteSoul })
    await engine.commitAndPush('seed wrap')
    await engine.syncPull()
    await engine.movePath(`bots/${slug}`, 'bots/wrap-stale')
    await engine.commitAndPush('stale directory')

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const wrap = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Wrap')
    assert.ok(wrap)
    const overview = await planner.getDiffOverview({ identityKey: wrap.identityKey })
    const hunk = overview.soul.hunks[0]
    assert.ok(hunk)

    const applied = await planner.applySelection({
      identityKey: wrap.identityKey,
      soulChoices: { [hunk.id]: 'local-to-remote' },
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: {},
    })
    assert.equal(applied.status, 'done')
    assert.ok(applied.result?.remotePushedSha)

    const nextSlug = deriveRemoteSlug('Wrap', computeBotIdentity('Wrap', localSoul).identityKey)
    const status = execFileSync(
      'git',
      ['log', '-1', '--diff-filter=R', '--name-status', '--format='],
      { cwd: fixture.remoteDir, encoding: 'utf8' },
    )
    assert.match(status, new RegExp(`R\\d+\\tbots/wrap-stale/(?:SOUL\\.md|manifest\\.json)\\tbots/${nextSlug}/`))
  } finally {
    fixture.cleanup()
  }
})

test('an added-remote file chosen local-to-remote is removed without ENOENT', async () => {
  const { fixture, planner, bot, slug } = await makeWriterPair({
    remoteFiles: { 'corpus/remote.txt': 'remote only\n' },
  })
  try {
    const applied = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: { 'corpus/remote.txt': 'local-to-remote' },
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: {},
    })
    assert.equal(applied.status, 'done')
    assert.ok(applied.result?.remotePushedSha)
    const check = checkEngine(fixture)
    await check.ensureClone()
    assert.equal(check.readFile(`bots/${slug}/files/corpus/remote.txt`), null)
  } finally {
    fixture.cleanup()
  }
})

test('two MCP servers pushed in one selection do not overwrite each other', async () => {
  const { fixture, planner, bot, slug } = await makeWriterPair({
    localMcp: {
      servers: [
        { id: 'l1', name: 'alpha', command: 'node', args: ['a.js'] },
        { id: 'l2', name: 'beta', command: 'node', args: ['b.js'] },
      ],
    },
    remoteMcp: {
      schemaVersion: 1,
      servers: [
        { name: 'alpha', command: 'node', args: ['old-a.js'] },
        { name: 'beta', command: 'node', args: ['old-b.js'] },
      ],
    },
  })
  try {
    const applied = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: { alpha: 'local-to-remote', beta: 'local-to-remote' },
    })
    assert.equal(applied.status, 'done')
    const check = checkEngine(fixture)
    await check.ensureClone()
    const config = JSON.parse(check.readFile(`bots/${slug}/bot-tools.sync.json`) ?? '{}') as {
      servers: { name: string; args?: string[] }[]
    }
    assert.deepEqual(
      config.servers.map((server) => `${server.name}:${server.args?.[0]}`),
      ['alpha:a.js', 'beta:b.js'],
    )
  } finally {
    fixture.cleanup()
  }
})

test('file choices outside the Bot folder or in the exclusion list are refused', async () => {
  const { fixture, planner, bot } = await makeWriterPair()
  try {
    for (const relPath of ['../../etc/passwd', 'MEMORY.md', 'a\\..\\b']) {
      const job = await planner.applySelection({
        identityKey: bot.identityKey,
        soulChoices: {},
        fileChoices: { [relPath]: 'local-to-remote' },
        metaChoices: SKIP_META,
        avatarChoice: 'skip',
        mcpChoices: {},
      })
      assert.equal(job.status, 'failed', `${relPath} must be refused`)
      assert.equal(job.error?.code, 'invalid_params')
    }
  } finally {
    fixture.cleanup()
  }
})

test('a committed symlink in the repository is never read or listed', async () => {
  const { fixture, planner, bot, slug } = await makeWriterPair({
    remoteFiles: { 'corpus/keep.txt': 'keep\n' },
  })
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    symlinkSync('/etc/passwd', join(engine.cacheDir, 'bots', slug, 'files', 'evil-link'))
    await engine.commitAndPush('add a symlink')

    const refreshed = await planner.refresh(false)
    const writer = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Writer')
    assert.ok(writer)
    const page = await planner.getFilePage({ identityKey: writer.identityKey, offset: 0, limit: 50 })
    assert.equal(page.items.some((item) => item.relPath === 'evil-link'), false)
    assert.ok(page.items.some((item) => item.relPath === 'corpus/keep.txt'))
    assert.ok(bot)
  } finally {
    fixture.cleanup()
  }
})

test('enabling a remote Bot also pulls its avatar and MCP configuration', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 7, 7, 7])
  const fixture = makeFixture(baseLocalBots())
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    await seedRemoteBot(engine, {
      name: 'Ghost',
      soul: '# Ghost\n\nOnly exists in the repository.\n',
      files: { 'skills/ghost/SKILL.md': '# ghost\n' },
      avatar: {
        kind: 'upload',
        value: 'upload:0123456789abcdef',
        color: null,
        outfit: null,
        revision: 2,
        sha256: createHash('sha256').update(png).digest('hex'),
      },
      avatarPng: png,
      mcp: {
        schemaVersion: 1,
        servers: [{ name: 'magpie', url: 'magpie://local/mcp/magpie/hub', transport: 'http' }],
      },
    })
    await engine.commitAndPush('seed ghost')

    const planner = makePlanner(fixture, 'http://127.0.0.1:5555')
    const refreshed = await planner.refresh(false)
    const ghost = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Ghost')
    assert.ok(ghost)
    const result = await planner.setBotEnabled({ identityKey: ghost.identityKey, enabled: true })
    assert.deepEqual(result.warnings, [])
    const op = result.pendingOps[0]
    assert.equal(op.kind, 'create-bot')
    const staged = join(fixture.botsRoot, op.targetFolder)
    assert.deepEqual(readFileSync(join(staged, 'avatar.png')), png)
    const tools = JSON.parse(readFileSync(join(staged, '.orca', 'bot-tools.json'), 'utf8')) as {
      servers: { url?: string }[]
    }
    assert.equal(tools.servers[0].url, 'http://127.0.0.1:5555/mcp/magpie/hub')
  } finally {
    fixture.cleanup()
  }
})

test('a single hunk larger than the response budget degrades to a summary', async () => {
  const localText = `${Array.from({ length: 30_000 }, (_, index) => `local line ${index}`).join('\n')}\n`
  const remoteText = `${Array.from({ length: 30_000 }, (_, index) => `remote line ${index}`).join('\n')}\n`
  const { fixture, planner, bot } = await makeWriterPair({
    localFiles: { 'corpus/huge.txt': localText },
    remoteFiles: { 'corpus/huge.txt': remoteText },
  })
  try {
    const preview = await planner.getFilePreview({
      identityKey: bot.identityKey,
      relPath: 'corpus/huge.txt',
    })
    assert.equal(preview.kind, 'large-summary')
    assert.ok(Buffer.byteLength(JSON.stringify(preview)) < 512 * 1024)
  } finally {
    fixture.cleanup()
  }
})

test('the Git probe ignores dirty saved settings', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    const planner = createSyncPlanner({
      botsRoot: fixture.botsRoot,
      dbPath: fixture.dbPath,
      profileDir: fixture.profileDir,
      pluginDataDir: fixture.pluginDataDir,
      cacheRoot: join(fixture.root, 'planner-cache'),
      readConfig: () => ({ owner: 'bad owner!', repo: '..', branch: 'main..evil', folder: '' }),
      getPat: async () => null,
      remoteUrl: fixture.remoteDir,
      platform: 'linux',
      skipRelaunch: true,
    })
    const git = await planner.checkGit()
    assert.equal(git.available, true, 'a half-typed configuration must not break the probe')
    assert.ok(git.version)
  } finally {
    fixture.cleanup()
  }
})

test('bootstrap reads local state without starting a network clone', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    const planner = makePlanner(fixture)
    const extras = await planner.getBootstrapExtras()
    assert.equal(extras.bots.length, 2)
    assert.equal(extras.activeJob, null)
    assert.equal(existsSync(join(fixture.root, 'planner-cache')), false)
  } finally {
    fixture.cleanup()
  }
})

// --- line endings are not content ---------------------------------------------------------------

const EOL_SKILL_LOCAL = '# example\n\nBody.\n'
const EOL_SKILL_REMOTE = '# example\n\nBody.'

function eolFixture(localSkill: string, remoteSkill: string): Fixture {
  return makeFixture([
    {
      id: 'bot-editor',
      name: 'Editor',
      folder: 'editor',
      agent: 'pi',
      soul: '# Editor\n\nEdits text.\n',
      avatar: 'mascot:A1',
      files: { 'skills/example/SKILL.md': localSkill },
    },
  ])
}

async function eolPlanner(fixture: Fixture, remoteSkill: string): Promise<SyncPlanner> {
  const engine = seedEngine(fixture)
  await engine.ensureClone()
  await seedRemoteBot(engine, {
    name: 'Editor',
    soul: '# Editor\n\nEdits text.\n',
    avatar: { kind: 'mascot', value: 'mascot:A1', color: null, outfit: null, revision: 1 },
    files: { 'skills/example/SKILL.md': remoteSkill },
  })
  await engine.commitAndPush('eol seed')
  return makePlanner(fixture)
}

test('a file that differs only in its trailing newline is not a change', async () => {
  const fixture = eolFixture(EOL_SKILL_LOCAL, EOL_SKILL_REMOTE)
  try {
    const planner = await eolPlanner(fixture, EOL_SKILL_REMOTE)
    const job = await planner.refresh(false)
    const editor = (job.result?.bots ?? []).find((bot) => bot.name === 'Editor')
    assert.ok(editor)
    assert.equal(editor.diffCounts.filesChanged, 0, 'skills/example/SKILL.md reads identically')
    assert.equal(editor.status, 'synced')

    const preview = await planner.getFilePreview({
      identityKey: editor.identityKey,
      relPath: 'skills/example/SKILL.md',
    })
    assert.equal(preview.kind, 'text-diff')
    if (preview.kind !== 'text-diff') return
    assert.equal(preview.totalHunks, 0)
    assert.equal(preview.eolOnlyDifference, true)
    assert.equal(preview.localEol, 'LF')
    assert.equal(preview.remoteEol, 'LF')
    assert.equal(preview.localTrailingNewline, true)
    assert.equal(preview.remoteTrailingNewline, false)
    assert.equal(preview.localHasBom, false)
    assert.equal(preview.remoteHasBom, false)
  } finally {
    fixture.cleanup()
  }
})

test('a file that differs only in CRLF vs LF is not a change either', async () => {
  const fixture = eolFixture('# example\r\n\r\nBody.\r\n', EOL_SKILL_LOCAL)
  try {
    const planner = await eolPlanner(fixture, EOL_SKILL_LOCAL)
    const job = await planner.refresh(false)
    const editor = (job.result?.bots ?? []).find((bot) => bot.name === 'Editor')
    assert.ok(editor)
    assert.equal(editor.diffCounts.filesChanged, 0)
    assert.equal(editor.status, 'synced')

    const preview = await planner.getFilePreview({
      identityKey: editor.identityKey,
      relPath: 'skills/example/SKILL.md',
    })
    assert.equal(preview.kind, 'text-diff')
    if (preview.kind !== 'text-diff') return
    assert.equal(preview.totalHunks, 0)
    assert.equal(preview.eolOnlyDifference, true)
    assert.equal(preview.localEol, 'CRLF')
    assert.equal(preview.remoteEol, 'LF')
    assert.equal(preview.localTrailingNewline, true)
    assert.equal(preview.remoteTrailingNewline, true)
  } finally {
    fixture.cleanup()
  }
})

test('a UTF-8 BOM difference is a real diff and says so', async () => {
  const local = `\uFEFF${EOL_SKILL_LOCAL}`
  const fixture = eolFixture(local, EOL_SKILL_LOCAL)
  try {
    const planner = await eolPlanner(fixture, EOL_SKILL_LOCAL)
    const job = await planner.refresh(false)
    const editor = (job.result?.bots ?? []).find((bot) => bot.name === 'Editor')
    assert.ok(editor)
    assert.equal(editor.diffCounts.filesChanged, 1, 'a BOM changes the first line, so it is a diff')

    const preview = await planner.getFilePreview({
      identityKey: editor.identityKey,
      relPath: 'skills/example/SKILL.md',
    })
    assert.equal(preview.kind, 'text-diff')
    if (preview.kind !== 'text-diff') return
    assert.ok(preview.totalHunks >= 1)
    assert.equal(preview.localHasBom, true)
    assert.equal(preview.remoteHasBom, false)
  } finally {
    fixture.cleanup()
  }
})

test('an extra blank line is still a change', async () => {
  const fixture = eolFixture('# example\n\nBody.\n\n', EOL_SKILL_REMOTE)
  try {
    const planner = await eolPlanner(fixture, EOL_SKILL_REMOTE)
    const job = await planner.refresh(false)
    const editor = (job.result?.bots ?? []).find((bot) => bot.name === 'Editor')
    assert.ok(editor)
    assert.equal(editor.diffCounts.filesChanged, 1, 'only ONE trailing newline is ignored')
    assert.equal(editor.status, 'modified')
  } finally {
    fixture.cleanup()
  }
})

// --- large and binary previews never read the file body ------------------------------------------

const BIG_TEXT = 'a'.repeat(LARGE_TEXT_THRESHOLD + 1024)
const BINARY_TEXT = 'bin\u0000ary'

function largeBinaryFixture(remoteBig: string, remoteBinary: string): Fixture {
  return makeFixture([
    {
      id: 'bot-bulky',
      name: 'Bulky',
      folder: 'bulky',
      agent: 'pi',
      soul: '# Bulky\n\nCarries large files.\n',
      avatar: 'mascot:A1',
      files: { 'corpus/big.txt': BIG_TEXT, 'corpus/blob.bin': BINARY_TEXT },
    },
  ])
}

async function seedLargeBinary(fixture: Fixture, big: string, binary: string): Promise<SyncPlanner> {
  const engine = seedEngine(fixture)
  await engine.ensureClone()
  await seedRemoteBot(engine, {
    name: 'Bulky',
    soul: '# Bulky\n\nCarries large files.\n',
    avatar: { kind: 'mascot', value: 'mascot:A1', color: null, outfit: null, revision: 1 },
    files: { 'corpus/big.txt': big, 'corpus/blob.bin': binary },
  })
  await engine.commitAndPush('bulky seed')
  return makePlanner(fixture)
}

/** Makes the local copies unreadable, so any attempt to open them fails loudly. */
function sealLocalFiles(fixture: Fixture): () => void {
  const paths = [join(fixture.botsRoot, 'bulky', 'corpus', 'big.txt'), join(fixture.botsRoot, 'bulky', 'corpus', 'blob.bin')]
  for (const path of paths) chmodSync(path, 0o000)
  return () => {
    for (const path of paths) chmodSync(path, 0o644)
  }
}

test('a modified large or binary file is described without opening it', async () => {
  const fixture = largeBinaryFixture(`${BIG_TEXT}x`, 'remote\u0000blob')
  try {
    const planner = await seedLargeBinary(fixture, `${BIG_TEXT}x`, 'remote\u0000blob')
    const job = await planner.refresh(false)
    const bulky = (job.result?.bots ?? []).find((bot) => bot.name === 'Bulky')
    assert.ok(bulky)
    assert.equal(bulky.diffCounts.filesChanged, 2)

    const unseal = sealLocalFiles(fixture)
    try {
      const big = await planner.getFilePreview({ identityKey: bulky.identityKey, relPath: 'corpus/big.txt' })
      assert.equal(big.kind, 'large-summary')
      if (big.kind === 'large-summary') {
        assert.ok((big.localSize ?? 0) > LARGE_TEXT_THRESHOLD)
        assert.match(big.note, /只比较摘要/)
      }

      const blob = await planner.getFilePreview({ identityKey: bulky.identityKey, relPath: 'corpus/blob.bin' })
      assert.equal(blob.kind, 'binary')
    } finally {
      unseal()
    }
  } finally {
    fixture.cleanup()
  }
})

test('an identical large or binary file is summarised from metadata instead of throwing', async () => {
  const fixture = largeBinaryFixture(BIG_TEXT, BINARY_TEXT)
  try {
    const planner = await seedLargeBinary(fixture, BIG_TEXT, BINARY_TEXT)
    const job = await planner.refresh(false)
    const bulky = (job.result?.bots ?? []).find((bot) => bot.name === 'Bulky')
    assert.ok(bulky)
    assert.equal(bulky.diffCounts.filesChanged, 0, 'identical bytes are never a diff')

    const unseal = sealLocalFiles(fixture)
    try {
      const big = await planner.getFilePreview({ identityKey: bulky.identityKey, relPath: 'corpus/big.txt' })
      assert.equal(big.kind, 'large-summary', 'the size metadata is enough; the body is never read')

      const blob = await planner.getFilePreview({ identityKey: bulky.identityKey, relPath: 'corpus/blob.bin' })
      assert.equal(blob.kind, 'binary')

      await assert.rejects(
        () => planner.getFilePreview({ identityKey: bulky.identityKey, relPath: 'corpus/missing.txt' }),
        (error: unknown) => {
          assert.equal((error as { code?: string }).code, 'invalid_params')
          return true
        },
      )
    } finally {
      unseal()
    }
  } finally {
    fixture.cleanup()
  }
})

// ---------------------------------------------------------------- 0.1.3: caches and launch inheritance

test('a repository that once committed run-time caches never shows them as a diff', async () => {
  const { fixture, planner, bot } = await makeWriterPair({
    remoteFiles: {
      'skills/writing/SKILL.md': '# writing\n\nRemote skill text.\n',
      'skills/writing/scripts/__pycache__/run.cpython-314.pyc': 'byte code stand-in',
      'skills/writing/.pytest_cache/v/cache/lastfailed': '{}\n',
      'skills/writing/notes.swp': 'swap',
    },
  })
  try {
    const page = await planner.getFilePage({ identityKey: bot.identityKey, offset: 0, limit: 100 })
    assert.deepEqual(
      page.items.map((item) => item.relPath),
      ['skills/writing/SKILL.md'],
      'the historical cache files are filtered before they become added-remote noise',
    )
    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.ok(!overview.files.items.some((item) => item.relPath.includes('__pycache__')))
  } finally {
    fixture.cleanup()
  }
})

test('a .gitignore committed in the repository governs the remote scan', async () => {
  const { fixture, planner, bot } = await makeWriterPair({
    remoteFiles: {
      'skills/writing/SKILL.md': '# writing\n',
      'skills/writing/.gitignore': '*.log\n!keep.log\n',
      'skills/writing/debug.log': 'noise\n',
      'skills/writing/keep.log': 'kept\n',
    },
  })
  try {
    const page = await planner.getFilePage({ identityKey: bot.identityKey, offset: 0, limit: 100 })
    assert.deepEqual(page.items.map((item) => item.relPath), [
      'skills/writing/.gitignore',
      'skills/writing/SKILL.md',
      'skills/writing/keep.log',
    ])
  } finally {
    fixture.cleanup()
  }
})

const INHERIT_SOUL = '# Inherit\n\nRuns on the Agent default.\n'

test('the inherited Agent default model is compared, pushed and queued like a real value', async () => {
  const fixture = makeFixture(
    [
      {
        id: 'bot-inherit',
        name: 'Inherit',
        folder: 'inherit',
        agent: 'pi',
        soul: INHERIT_SOUL,
        avatar: 'mascot:A1',
        launch: { options: { effort: 'high' } },
      },
    ],
    { agentLaunchChoices: { pi: { model: 'm1', options: { effort: 'high' } } } },
  )
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    const slug = await seedRemoteBot(engine, {
      name: 'Inherit',
      soul: INHERIT_SOUL,
      meta: { agent: 'pi', launch: { model: 'm1', options: { effort: 'high' } } },
    })
    await engine.commitAndPush('seed inherit')

    const planner = makePlanner(fixture)
    let refreshed = await planner.refresh(false)
    let bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Inherit')
    assert.ok(bot)
    let overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.deepEqual(overview.meta.items, [], 'the inherited default equals the remote model: no fake diff')

    const manifestPath = `bots/${slug}/manifest.json`
    const moveRemote = async (model: string, message: string): Promise<void> => {
      await engine.syncPull()
      const manifest = JSON.parse(engine.readFile(manifestPath) ?? '{}') as {
        meta?: { launch?: Record<string, unknown> }
      }
      manifest.meta = { ...(manifest.meta ?? {}), launch: { ...(manifest.meta?.launch ?? {}), model } }
      engine.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
      await engine.commitAndPush(message)
    }

    await moveRemote('m2', 'remote moves to m2')
    refreshed = await planner.refresh(false)
    bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Inherit')
    assert.ok(bot)
    overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    const modelDiff = overview.meta.items.find((item) => item.field === 'launch.model')
    assert.ok(modelDiff)
    assert.equal(modelDiff.localValue, 'm1')
    assert.equal(modelDiff.remoteValue, 'm2')
    assert.equal(modelDiff.localSource, 'agent-default')
    assert.equal(modelDiff.localAgent, 'pi')

    const pushed = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: {},
      metaChoices: { ...SKIP_META, 'launch.model': 'local-to-remote' },
      avatarChoice: 'skip',
      mcpChoices: {},
    })
    assert.equal(pushed.status, 'done')
    assert.ok(pushed.result?.remotePushedSha)
    const check = checkEngine(fixture)
    await check.ensureClone()
    const pushedManifest = JSON.parse(check.readFile(`bots/${slug}/manifest.json`) ?? '{}') as {
      meta?: { launch?: { model?: string } }
    }
    assert.equal(pushedManifest.meta?.launch?.model, 'm1', 'the effective model reaches the other machine')

    await moveRemote('m2', 'remote moves back to m2')
    refreshed = await planner.refresh(false)
    bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Inherit')
    assert.ok(bot)
    const pulled = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: {},
      metaChoices: { ...SKIP_META, 'launch.model': 'remote-to-local' },
      avatarChoice: 'skip',
      mcpChoices: {},
    })
    assert.equal(pulled.status, 'done')
    assert.equal(pulled.result?.queuedColdOpsCount, 1)
    const op = loadQueue(fixture.queuePath).ops[0]
    assert.deepEqual(op.metaPatch?.launch, { model: 'm2' })
  } finally {
    fixture.cleanup()
  }
})

test('an explicit bot.launch.model beats the Agent default', async () => {
  const fixture = makeFixture(
    [
      {
        id: 'bot-explicit',
        name: 'Explicit',
        folder: 'explicit',
        agent: 'pi',
        soul: INHERIT_SOUL,
        avatar: 'mascot:A1',
        launch: { model: 'm-explicit' },
      },
    ],
    { agentLaunchChoices: { pi: { model: 'm1' } } },
  )
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    await seedRemoteBot(engine, {
      name: 'Explicit',
      soul: INHERIT_SOUL,
      meta: { agent: 'pi', launch: { model: 'm1' } },
    })
    await engine.commitAndPush('seed explicit')
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Explicit')
    assert.ok(bot)
    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    const modelDiff = overview.meta.items.find((item) => item.field === 'launch.model')
    assert.ok(modelDiff)
    assert.equal(modelDiff.localValue, 'm-explicit')
    assert.equal(modelDiff.localSource, 'bot')
    assert.equal(modelDiff.localAgent, undefined)
  } finally {
    fixture.cleanup()
  }
})

test('publishing a Bot writes the effective model into the manifest', async () => {
  const fixture = makeFixture(
    [
      {
        id: 'bot-publish',
        name: 'Publisher',
        folder: 'publisher',
        agent: 'pi',
        soul: '# Publisher\n\nLives only here.\n',
        avatar: 'mascot:A1',
        launch: { options: { effort: 'high' } },
      },
    ],
    { agentLaunchChoices: { pi: { model: 'm1', options: { effort: 'high' } } } },
  )
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    await seedRemoteBot(engine, { name: 'Ghost', soul: '# Ghost\n\nOnly in the repository.\n' })
    await engine.commitAndPush('seed ghost')
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Publisher')
    assert.ok(bot)
    const published = await planner.publishLocalBot({ identityKey: bot.identityKey })
    assert.equal(published.status, 'done')
    const check = checkEngine(fixture)
    await check.ensureClone()
    const manifest = JSON.parse(check.readFile(`bots/${published.result?.remoteSlug}/manifest.json`) ?? '{}') as {
      meta?: { launch?: { model?: string; options?: Record<string, string> } }
    }
    assert.equal(manifest.meta?.launch?.model, 'm1')
    assert.deepEqual(manifest.meta?.launch?.options, { effort: 'high' })
  } finally {
    fixture.cleanup()
  }
})

// ---------------------------------------------------------------- 0.1.3 review round 2

test('the repository .gitignore is judged in the same frame on both sides', async () => {
  const soul = '# Frames\n\nSame frame on both sides.\n'
  const fixture = makeFixture([
    {
      id: 'bot-frames',
      name: 'Frames',
      folder: 'frames',
      agent: 'pi',
      soul,
      avatar: 'mascot:A1',
      files: {
        'draft.txt': 'only here\n',
        'corpus/keep.md': 'keep\n',
        'corpus/tmp/local.md': 'inside an ignored folder\n',
        'corpus/local-only.md': 'local only\n',
      },
    },
  ])
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    engine.writeFile('.gitignore', '/draft.txt\ncorpus/tmp/\n')
    const slug = await seedRemoteBot(engine, {
      name: 'Frames',
      soul,
      files: {
        'corpus/keep.md': 'keep\n',
        'corpus/tmp/remote.md': 'inside an ignored folder\n',
        'corpus/remote-only.md': 'remote only\n',
      },
    })
    await engine.commitAndPush('seed frames')
    assert.ok(slug)

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Frames')
    assert.ok(bot)
    const page = await planner.getFilePage({ identityKey: bot.identityKey, offset: 0, limit: 100 })
    assert.deepEqual(
      page.items.map((item) => `${item.relPath}:${item.change}`),
      ['corpus/local-only.md:added-local', 'corpus/remote-only.md:added-remote'],
      'the anchored /draft.txt and corpus/tmp/ rules drop the same paths locally and remotely',
    )
  } finally {
    fixture.cleanup()
  }
})

test('a metadata object is compared by content, not by key order', async () => {
  const soul = '# Ordered\n\nSame content, different key order.\n'
  const fixture = makeFixture([
    {
      id: 'bot-ordered',
      name: 'Ordered',
      folder: 'ordered',
      agent: 'pi',
      soul,
      avatar: 'mascot:A1',
      launch: { model: 'm1', options: { effort: 'high', temperature: '0.2' } },
      lookAround: { on: true, every: 'every-4h', weekdaysOnly: false, focus: 'log' },
    },
  ])
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    await seedRemoteBot(engine, {
      name: 'Ordered',
      soul,
      meta: {
        agent: 'pi',
        launch: { model: 'm1', options: { temperature: '0.2', effort: 'high' } },
        lookAround: { focus: 'log', weekdaysOnly: false, on: true, every: 'every-4h' },
      },
    })
    await engine.commitAndPush('seed ordered')

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Ordered')
    assert.ok(bot)
    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.deepEqual(overview.meta.items, [], 'the same options in another insertion order are not a change')
  } finally {
    fixture.cleanup()
  }
})

// ------------------------------------------------- route B: self-managed plaintext sync headers

/**
 * A second machine. It shares the Bot folder and the repository with the fixture — a test can only
 * hold one machine's files at a time and rewrites them when it switches sides — but it has its own
 * plugin data, and therefore its own `sync-headers.json`, which is the boundary under test.
 */
function makePeerPlanner(fixture: Fixture): SyncPlanner {
  return createSyncPlanner({
    botsRoot: fixture.botsRoot,
    dbPath: fixture.dbPath,
    profileDir: fixture.profileDir,
    pluginDataDir: join(fixture.root, 'peer-plugin-data'),
    cacheRoot: join(fixture.root, 'peer-cache'),
    readConfig: () => CONFIG,
    getPat: async () => null,
    remoteUrl: fixture.remoteDir,
    magpie: async () => ({ found: true, baseUrl: 'http://127.0.0.1:5555', source: 'gateway-live' as const }),
    platform: 'linux',
    skipRelaunch: true,
  })
}

/**
 * The plugin's header maps and store maps are prototype-free on purpose, so a folder, server or
 * header named `__proto__` stays an ordinary key. `deepEqual` compares prototypes; content is
 * compared through JSON instead.
 */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

function storeFileOf(fixture: Fixture, peer = false): string {
  return join(peer ? join(fixture.root, 'peer-plugin-data') : fixture.pluginDataDir, 'sync-headers.json')
}

function writerToolsFile(fixture: Fixture): string {
  return join(fixture.botsRoot, 'writer', '.orca', 'bot-tools.json')
}

function readWriterTools(fixture: Fixture): Record<string, unknown>[] {
  const parsed = JSON.parse(readFileSync(writerToolsFile(fixture), 'utf8')) as {
    servers: Record<string, unknown>[]
  }
  return parsed.servers
}

function writeWriterTools(fixture: Fixture, servers: unknown[]): void {
  mkdirSync(join(fixture.botsRoot, 'writer', '.orca'), { recursive: true })
  writeFileSync(writerToolsFile(fixture), `${JSON.stringify({ servers }, null, 2)}\n`)
}

/** What Orca leaves behind after it imports a plaintext header block into its own credential store. */
function simulateOrcaImport(fixture: Fixture, credential: string): void {
  writeWriterTools(
    fixture,
    readWriterTools(fixture).map((server) => {
      const next: Record<string, unknown> = { ...server }
      delete next.headers
      next.credential = credential
      return next
    }),
  )
}

const UX_AUDIT_LOCAL = {
  id: 'local-mcp-id',
  name: 'ux-audit',
  url: 'http://127.0.0.1:41740/mcp',
  transport: 'http',
}

const HEADERS_ONE = { Authorization: 'Bearer first-example', 'X-API-Key': 'first-key-example' }
const HEADERS_TWO = { Authorization: 'Bearer second-example' }

async function writerBot(planner: SyncPlanner): Promise<BotListItem> {
  const refreshed = await planner.refresh(false)
  const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Writer')
  assert.ok(bot)
  return bot
}

async function pushHeaders(
  planner: SyncPlanner,
  identityKey: string,
  serverName = 'ux-audit',
): Promise<void> {
  const pushed = await planner.applySelection({
    identityKey,
    soulChoices: {},
    fileChoices: {},
    metaChoices: SKIP_META,
    avatarChoice: 'skip',
    mcpChoices: { [serverName]: 'local-to-remote' },
  })
  assert.equal(pushed.status, 'done')
}

async function pullHeaders(
  planner: SyncPlanner,
  identityKey: string,
  serverName = 'ux-audit',
): Promise<void> {
  const pulled = await planner.applySelection({
    identityKey,
    soulChoices: {},
    fileChoices: {},
    metaChoices: SKIP_META,
    avatarChoice: 'skip',
    mcpChoices: { [serverName]: 'remote-to-local' },
  })
  assert.equal(pulled.status, 'done')
}

test('a managed header set round-trips between two machines with no false diff', async () => {
  const { fixture, planner, bot, slug } = await makeWriterPair({
    localMcp: { servers: [{ ...UX_AUDIT_LOCAL, credential: { ref: 'keychain:stale' } }] },
  })
  const peer = makePeerPlanner(fixture)
  try {
    const saved = await planner.saveLocalHttpMcpHeaders({
      identityKey: bot.identityKey,
      serverName: 'ux-audit',
      headers: HEADERS_ONE,
    })
    assert.equal(saved.ok, true)
    assert.deepEqual(plain(saved.headers), plain(HEADERS_ONE))
    assert.deepEqual(plain(readSyncHeadersForFolder(storeFileOf(fixture), 'writer')), { 'ux-audit': plain(HEADERS_ONE) })

    const afterSave = readWriterTools(fixture)[0]
    assert.deepEqual(afterSave.headers, HEADERS_ONE, 'the local file hands the headers over to Orca')
    assert.equal(afterSave.credential, undefined, 'a stale credential is removed, not left beside headers')
    assert.equal(afterSave.id, 'local-mcp-id', 'the machine-local id survives')

    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.deepEqual(
      overview.mcp.items.map((item) => `${item.serverName}:${item.change}`),
      ['ux-audit:added-local'],
    )
    assert.deepEqual(
      overview.mcp.localHttpServers.map((server) => server.serverName),
      ['ux-audit'],
      'the header editor lists every local HTTP server, diff or not',
    )
    assert.equal(overview.mcp.localHttpServers[0].hasLocalCredential, false)
    assert.equal(overview.mcp.localHttpServers[0].url, 'http://127.0.0.1:41740/mcp')

    await pushHeaders(planner, bot.identityKey)
    const check = checkEngine(fixture)
    await check.ensureClone()
    const repoConfig = JSON.parse(check.readFile(`bots/${slug}/bot-tools.sync.json`) ?? '{}') as {
      servers: Record<string, unknown>[]
    }
    assert.deepEqual(repoConfig.servers[0].headers, HEADERS_ONE, 'the repository carries the plaintext headers')
    assert.equal(repoConfig.servers[0].credential, undefined, 'never a credential handle')

    // The other machine has no such server and an empty store of its own.
    writeWriterTools(fixture, [])
    const onB = await writerBot(peer)
    const beforePull = await peer.getDiffOverview({ identityKey: onB.identityKey })
    assert.deepEqual(
      beforePull.mcp.items.map((item) => `${item.serverName}:${item.change}`),
      ['ux-audit:added-remote'],
    )
    await pullHeaders(peer, onB.identityKey)
    const pulledServer = readWriterTools(fixture)[0]
    assert.deepEqual(pulledServer.headers, HEADERS_ONE)
    assert.equal(pulledServer.credential, undefined, 'no remote credential handle is written locally')
    assert.deepEqual(plain(readSyncHeadersForFolder(storeFileOf(fixture, true), 'writer')), {
      'ux-audit': plain(HEADERS_ONE),
    })

    // Orca now imports the plaintext block and erases it.
    simulateOrcaImport(fixture, 'imported-handle')
    const afterImport = await writerBot(peer)
    assert.equal(afterImport.diffCounts.mcpServers, 0, 'no false change once Orca erased the plaintext copy')
    const afterOverview = await peer.getDiffOverview({ identityKey: afterImport.identityKey })
    assert.deepEqual(afterOverview.mcp.items, [])
    assert.deepEqual(
      afterOverview.mcp.localHttpServers.map((server) => [server.serverName, server.hasLocalCredential]),
      [['ux-audit', true]],
    )
  } finally {
    fixture.cleanup()
  }
})

test('a header change pushed from one machine is picked up exactly once on the other', async () => {
  const { fixture, planner, bot } = await makeWriterPair({ localMcp: { servers: [UX_AUDIT_LOCAL] } })
  const peer = makePeerPlanner(fixture)
  try {
    await planner.saveLocalHttpMcpHeaders({
      identityKey: bot.identityKey,
      serverName: 'ux-audit',
      headers: HEADERS_ONE,
    })
    await pushHeaders(planner, bot.identityKey)

    // The other machine pulls the first set and Orca imports it.
    writeWriterTools(fixture, [])
    const onB = await writerBot(peer)
    await pullHeaders(peer, onB.identityKey)
    simulateOrcaImport(fixture, 'imported-handle')
    assert.equal((await writerBot(peer)).diffCounts.mcpServers, 0)

    // The first machine edits its headers and pushes again.
    await planner.saveLocalHttpMcpHeaders({
      identityKey: bot.identityKey,
      serverName: 'ux-audit',
      headers: HEADERS_TWO,
    })
    await pushHeaders(planner, bot.identityKey)
    // The push wrote the first machine's own file; put the second machine's file back.
    writeWriterTools(fixture, [{ ...UX_AUDIT_LOCAL, credential: 'imported-handle' }])

    const changed = await writerBot(peer)
    assert.equal(changed.diffCounts.mcpServers, 1, 'a real remote change is still visible')
    await pullHeaders(peer, changed.identityKey)
    const restored = readWriterTools(fixture)[0]
    assert.deepEqual(restored.headers, HEADERS_TWO)
    assert.equal(restored.credential, undefined, 'the previous credential handle is gone')
    assert.equal(restored.id, 'local-mcp-id')
    assert.deepEqual(plain(readSyncHeadersForFolder(storeFileOf(fixture, true), 'writer')), {
      'ux-audit': plain(HEADERS_TWO),
    })

    simulateOrcaImport(fixture, 'second-imported-handle')
    assert.equal((await writerBot(peer)).diffCounts.mcpServers, 0, 'the second round trip settles with no diff')
  } finally {
    fixture.cleanup()
  }
})

test('clearing the headers on one machine stops the other machine sending them', async () => {
  const { fixture, planner, bot } = await makeWriterPair({ localMcp: { servers: [UX_AUDIT_LOCAL] } })
  const peer = makePeerPlanner(fixture)
  try {
    await planner.saveLocalHttpMcpHeaders({
      identityKey: bot.identityKey,
      serverName: 'ux-audit',
      headers: HEADERS_ONE,
    })
    await pushHeaders(planner, bot.identityKey)
    writeWriterTools(fixture, [])
    const onB = await writerBot(peer)
    await pullHeaders(peer, onB.identityKey)
    simulateOrcaImport(fixture, 'imported-handle')

    // The first machine clears every header and pushes the empty result.
    const cleared = await planner.saveLocalHttpMcpHeaders({
      identityKey: bot.identityKey,
      serverName: 'ux-audit',
      headers: {},
    })
    assert.deepEqual(plain(cleared.headers), {})
    const localAfterClear = readWriterTools(fixture)[0]
    assert.equal(localAfterClear.headers, undefined)
    assert.equal(localAfterClear.credential, undefined, 'the stale handle goes with the headers')
    assert.deepEqual(plain(readSyncHeadersForFolder(storeFileOf(fixture), 'writer')), {})
    await pushHeaders(planner, bot.identityKey)
    writeWriterTools(fixture, [{ ...UX_AUDIT_LOCAL, credential: 'imported-handle' }])

    // The other machine still holds the store entry and the imported credential.
    const changed = await writerBot(peer)
    assert.equal(changed.diffCounts.mcpServers, 1)
    await pullHeaders(peer, changed.identityKey)
    const restored = readWriterTools(fixture)[0]
    assert.equal(restored.headers, undefined)
    assert.equal(restored.credential, undefined, 'a cleared header set never leaves a credential sending them')
    assert.deepEqual(plain(readSyncHeadersForFolder(storeFileOf(fixture, true), 'writer')), {})

    assert.equal((await writerBot(peer)).diffCounts.mcpServers, 0)
  } finally {
    fixture.cleanup()
  }
})

test('a server with only a native credential is never pushed, cleared or overwritten', async () => {
  const native = { ...UX_AUDIT_LOCAL, credential: { ref: 'keychain:native' } }
  const { fixture, planner, bot, slug } = await makeWriterPair({
    localMcp: { servers: [native] },
    remoteMcp: {
      schemaVersion: 1,
      servers: [{ name: 'ux-audit', url: 'http://127.0.0.1:41740/mcp', transport: 'http' }],
    },
  })
  try {
    const refreshed = await writerBot(planner)
    assert.equal(refreshed.diffCounts.mcpServers, 0, 'a native credential is not a difference')

    // Saving an untouched, empty header set must not delete a sign-in this plugin never managed.
    const saved = await planner.saveLocalHttpMcpHeaders({
      identityKey: bot.identityKey,
      serverName: 'ux-audit',
      headers: {},
    })
    assert.deepEqual(plain(saved.headers), {})
    assert.deepEqual(readWriterTools(fixture)[0].credential, { ref: 'keychain:native' })
    assert.deepEqual(plain(readSyncHeadersForFolder(storeFileOf(fixture), 'writer')), {})

    // A pull that brings no headers leaves it alone as well.
    await pullHeaders(planner, bot.identityKey)
    assert.deepEqual(readWriterTools(fixture)[0].credential, { ref: 'keychain:native' })

    // And a push never writes it into the repository.
    await pushHeaders(planner, bot.identityKey)
    const check = checkEngine(fixture)
    await check.ensureClone()
    const repoConfig = JSON.parse(check.readFile(`bots/${slug}/bot-tools.sync.json`) ?? '{}') as {
      servers: Record<string, unknown>[]
    }
    assert.equal(repoConfig.servers[0].credential, undefined)
    assert.equal(repoConfig.servers[0].headers, undefined)
  } finally {
    fixture.cleanup()
  }
})

test('headers still left in the local file are pushed and backfilled into the store', async () => {
  const { fixture, planner, bot } = await makeWriterPair({
    localMcp: { servers: [{ ...UX_AUDIT_LOCAL, headers: HEADERS_ONE }] },
  })
  try {
    const refreshed = await writerBot(planner)
    assert.equal(refreshed.localHttpMcpCount, 1)
    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.deepEqual(
      overview.mcp.items.map((item) => `${item.serverName}:${item.change}`),
      ['ux-audit:added-local'],
    )
    assert.deepEqual(
      plain(overview.mcp.localHttpServers[0].headers),
      plain(HEADERS_ONE),
      'the file is read until Orca erases it',
    )

    await pushHeaders(planner, bot.identityKey)
    assert.deepEqual(
      plain(readSyncHeadersForFolder(storeFileOf(fixture), 'writer')),
      { 'ux-audit': plain(HEADERS_ONE) },
      'the push backfills the store so the next diff cannot report a phantom deletion',
    )
    simulateOrcaImport(fixture, 'imported-handle')
    assert.equal((await writerBot(planner)).diffCounts.mcpServers, 0)
  } finally {
    fixture.cleanup()
  }
})

test('creating a remote Bot seeds the header store, and cancelling the create clears it', async () => {
  const headers = { Authorization: 'Bearer ghost-example' }
  const fixture = makeFixture(baseLocalBots())
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    await seedRemoteBot(engine, {
      name: 'Ghost',
      soul: '# Ghost\n\nOnly exists in the repository.\n',
      mcp: {
        schemaVersion: 1,
        servers: [
          { name: 'ghost-tools', url: 'http://127.0.0.1:41741/mcp', transport: 'http', headers },
          { name: 'ghost-shell', command: 'node', args: ['mcp.js'] },
        ],
      },
    })
    await engine.commitAndPush('seed ghost')

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const ghost = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Ghost')
    assert.ok(ghost)
    const storeFile = storeFileOf(fixture)

    const first = await planner.setBotEnabled({ identityKey: ghost.identityKey, enabled: true })
    const firstOp = first.pendingOps[0]
    assert.equal(firstOp.kind, 'create-bot')
    assert.deepEqual(plain(readSyncHeadersForFolder(storeFile, firstOp.targetFolder)), { 'ghost-tools': plain(headers) })
    const stagedTools = () =>
      JSON.parse(readFileSync(join(fixture.botsRoot, firstOp.targetFolder, '.orca', 'bot-tools.json'), 'utf8')) as {
        servers: Record<string, unknown>[]
      }
    assert.deepEqual(stagedTools().servers.find((server) => server.name === 'ghost-tools')?.headers, headers)
    assert.equal(
      stagedTools().servers.find((server) => server.name === 'ghost-tools')?.credential,
      undefined,
      'the staged file hands the headers to Orca with no credential',
    )

    // Cancelling the create must not leave headers behind for a folder that never became a Bot.
    const cancelled = await planner.cancelPending(firstOp.id)
    assert.deepEqual(cancelled.pendingOps, [])
    assert.equal(existsSync(join(fixture.botsRoot, firstOp.targetFolder)), false)
    assert.deepEqual(plain(readSyncHeadersStore(storeFile).bots), {})

    // Enable it again and let the restart happen: Orca imports the headers and erases them.
    const second = await planner.setBotEnabled({ identityKey: ghost.identityKey, enabled: true })
    const op = second.pendingOps[0]
    assert.deepEqual(plain(readSyncHeadersForFolder(storeFile, op.targetFolder)), { 'ghost-tools': plain(headers) })
    const stagedFile = join(fixture.botsRoot, op.targetFolder, '.orca', 'bot-tools.json')
    const stagedServers = (
      JSON.parse(readFileSync(stagedFile, 'utf8')) as { servers: Record<string, unknown>[] }
    ).servers.map((server) => {
      const next: Record<string, unknown> = { ...server }
      delete next.headers
      next.credential = 'imported-handle'
      return next
    })
    writeFileSync(stagedFile, `${JSON.stringify({ servers: stagedServers }, null, 2)}\n`)
    // The helper registers the new Bot and drops the staged marker.
    simulateCreateApplied(fixture, op, 'Ghost')
    rmSync(join(fixture.botsRoot, op.targetFolder, '.bot-sync-pending-create'), { force: true })

    const afterCreate = await planner.refresh(false)
    const ghostAfter = afterCreate.result?.bots.find((entry) => entry.name === 'Ghost')
    assert.ok(ghostAfter)
    assert.equal(ghostAfter.presence, 'both')
    assert.equal(ghostAfter.diffCounts.mcpServers, 0, 'no false MCP diff after the import')
    assert.equal(ghostAfter.localHttpMcpCount, 1)
  } finally {
    fixture.cleanup()
  }
})

/** Registers a staged create the way `apply-helper.mjs` does, so a restart can be simulated. */
function simulateCreateApplied(fixture: Fixture, op: { targetFolder: string }, name: string): void {
  const db = new DatabaseSync(fixture.dbPath)
  try {
    const row = db
      .prepare("select payload, revision from profile_state_documents where domain = 'bots'")
      .get() as { payload: string; revision: number }
    const bots = JSON.parse(row.payload) as Record<string, unknown>[]
    bots.push({
      id: 'bot-created',
      name,
      hostId: 'local',
      folder: op.targetFolder,
      folderWorkspaceId: 'ws-bot-created',
      agent: 'pi',
      avatar: null,
      avatarColor: null,
      avatarOutfit: null,
      avatarRevision: 1,
      paused: false,
      members: [],
      createdAt: 1,
      updatedAt: 1,
    })
    const text = JSON.stringify(bots)
    const revision = row.revision + 1
    db.prepare(
      "update profile_state_documents set payload = ?, revision = ?, content_hash = ?, updated_at = ? where domain = 'bots'",
    ).run(text, revision, computeContentHash(text), Date.now())
    db.prepare("update profile_state_meta set value = ? where key = 'revision'").run(String(revision))
  } finally {
    db.close()
  }
}

test('the header editor refuses a server or a header it cannot manage', async () => {
  const { fixture, planner, bot } = await makeWriterPair({
    localMcp: {
      servers: [
        UX_AUDIT_LOCAL,
        {
          id: 'plugin-id',
          plugin: { key: 'example.novel-workbench', server: 'novel-workbench' },
          name: 'novel-workbench',
          url: 'http://127.0.0.1:41740/mcp',
        },
        { id: 'shell-id', name: 'shell', command: 'node', args: ['mcp.js'] },
      ],
    },
  })
  try {
    const list = await planner.getLocalHttpMcpHeaders({ identityKey: bot.identityKey })
    assert.deepEqual(
      list.servers.map((server) => server.serverName),
      ['ux-audit'],
      'a plugin-contributed server and a command server are not header targets',
    )
    assert.equal(list.botName, 'Writer')

    for (const serverName of ['novel-workbench', 'shell', 'missing']) {
      await assert.rejects(
        () =>
          planner.saveLocalHttpMcpHeaders({
            identityKey: bot.identityKey,
            serverName,
            headers: { Authorization: 'Bearer example' },
          }),
        new RegExp(`本机没有名为「${serverName}」的 HTTP MCP Server`),
      )
    }
    await assert.rejects(
      () =>
        planner.saveLocalHttpMcpHeaders({
          identityKey: bot.identityKey,
          serverName: 'ux-audit',
          headers: { 'Bad Name': 'example' },
        }),
      /非法字符/,
    )
    await assert.rejects(
      () =>
        planner.saveLocalHttpMcpHeaders({
          identityKey: bot.identityKey,
          serverName: 'ux-audit',
          headers: { Authorization: 'a\nb' },
        }),
      /换行符或空字节/,
    )
    assert.equal(
      readWriterTools(fixture).find((server) => server.name === 'ux-audit')?.headers,
      undefined,
      'a refused save writes neither the file nor the store',
    )
    assert.deepEqual(plain(readSyncHeadersForFolder(storeFileOf(fixture), 'writer')), {})
  } finally {
    fixture.cleanup()
  }
})

// ---------------------------------------- route B rework: failure ordering, validation, prototypes

test('a refused push leaves the header store untouched', async () => {
  const headers = { Authorization: 'Bearer example' }
  const fixture = makeFixture([
    {
      id: 'bot-writer',
      name: 'Writer',
      folder: 'writer',
      agent: 'pi',
      soul: WRITER_LOCAL_SOUL,
      avatar: 'mascot:A1',
      mcp: {
        servers: [{ id: 'local-mcp-id', name: 'ux-audit', url: 'http://127.0.0.1:41740/mcp', transport: 'http', headers }],
      },
    },
  ])
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    await seedRemoteBot(engine, {
      name: 'Writer',
      soul: WRITER_LOCAL_SOUL,
      meta: { agent: 'pi' },
      avatar: { kind: 'mascot', value: 'mascot:A1', color: null, outfit: null, revision: 1 },
    })
    await engine.commitAndPush('seed writer')

    const hook = join(fixture.remoteDir, 'hooks', 'pre-receive')
    writeFileSync(
      hook,
      [
        '#!/bin/sh',
        'cat >/dev/null',
        'echo "remote: error: GH013: Repository rule violations found for refs/heads/main." >&2',
        'exit 1',
        '',
      ].join('\n'),
    )
    chmodSync(hook, 0o755)

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Writer')
    assert.ok(bot)
    const pushed = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: { 'ux-audit': 'local-to-remote' },
    })
    assert.equal(pushed.status, 'failed')
    assert.deepEqual(
      plain(readSyncHeadersForFolder(storeFileOf(fixture), 'writer')),
      {},
      'a push that never landed must not claim its headers locally',
    )
  } finally {
    fixture.cleanup()
  }
})

test('saving headers never starts a clone', async () => {
  const { fixture, planner, bot } = await makeWriterPair({ localMcp: { servers: [UX_AUDIT_LOCAL] } })
  try {
    // A clone would (re)create the cache folder; a purely local save must leave it absent.
    const cacheDir = join(fixture.root, 'planner-cache')
    rmSync(cacheDir, { recursive: true, force: true })

    const saved = await planner.saveLocalHttpMcpHeaders({
      identityKey: bot.identityKey,
      serverName: 'ux-audit',
      headers: HEADERS_ONE,
    })
    assert.equal(saved.ok, true)
    assert.equal(existsSync(cacheDir), false, 'a local save never clones the repository')
    assert.deepEqual(plain(saved.headers), plain(HEADERS_ONE))
    assert.ok(saved.bots.some((entry) => entry.name === 'Writer'))
    assert.deepEqual(plain(readSyncHeadersForFolder(storeFileOf(fixture), 'writer')), {
      'ux-audit': plain(HEADERS_ONE),
    })
  } finally {
    fixture.cleanup()
  }
})

test('a remote header set Orca would reject is refused instead of written', async () => {
  const invalid = { 'Bad Name': 'x' }
  const { fixture, planner, bot } = await makeWriterPair({
    localMcp: { servers: [UX_AUDIT_LOCAL] },
    remoteMcp: {
      schemaVersion: 1,
      servers: [
        { name: 'ux-audit', url: 'http://127.0.0.1:41740/mcp', transport: 'http', headers: invalid },
      ],
    },
  })
  try {
    const before = readFileSync(writerToolsFile(fixture), 'utf8')
    const pulled = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: { 'ux-audit': 'remote-to-local' },
    })
    assert.equal(pulled.status, 'failed')
    assert.equal(pulled.error?.code, 'invalid_params')
    assert.match(pulled.error?.message ?? '', /请求头不合法/)
    assert.equal(readFileSync(writerToolsFile(fixture), 'utf8'), before, 'the tools file is untouched')
    assert.deepEqual(plain(readSyncHeadersForFolder(storeFileOf(fixture), 'writer')), {})
  } finally {
    fixture.cleanup()
  }
})

test('a remote Bot with illegal headers is never created locally', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    await seedRemoteBot(engine, {
      name: 'Ghost',
      soul: '# Ghost\n\nOnly exists in the repository.\n',
      mcp: {
        schemaVersion: 1,
        servers: [
          {
            name: 'ghost-tools',
            url: 'http://127.0.0.1:41741/mcp',
            transport: 'http',
            headers: { 'X-Bad': 'a\r\nb' },
          },
        ],
      },
    })
    await engine.commitAndPush('seed ghost')

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const ghost = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Ghost')
    assert.ok(ghost)
    await assert.rejects(
      () => planner.setBotEnabled({ identityKey: ghost.identityKey, enabled: true }),
      /请求头不合法/,
    )
    assert.deepEqual(loadQueue(fixture.queuePath).ops, [], 'a refused create queues nothing')
    assert.deepEqual(
      plain(readSyncHeadersStore(storeFileOf(fixture)).bots),
      {},
      'nothing is recorded for a folder that was never created',
    )
  } finally {
    fixture.cleanup()
  }
})

test('a server named toString is an ordinary header target, never a prototype member', async () => {
  const { fixture, planner, bot } = await makeWriterPair({
    localMcp: {
      servers: [
        {
          id: 'native-id',
          name: 'toString',
          url: 'http://127.0.0.1:41740/mcp',
          transport: 'http',
          credential: { ref: 'keychain:native' },
        },
      ],
    },
    remoteMcp: {
      schemaVersion: 1,
      servers: [{ name: 'toString', url: 'http://127.0.0.1:41740/mcp', transport: 'http' }],
    },
  })
  try {
    const list = await planner.getLocalHttpMcpHeaders({ identityKey: bot.identityKey })
    assert.deepEqual(list.servers.map((server) => server.serverName), ['toString'])
    assert.deepEqual(plain(list.servers[0].headers), {}, 'no Function leaks out of Object.prototype')
    assert.equal(list.servers[0].hasLocalCredential, true)
    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.deepEqual(plain(overview.mcp.localHttpServers[0].headers), {})

    // Saving an empty set must not treat the prototype as a managed entry and delete the sign-in.
    const saved = await planner.saveLocalHttpMcpHeaders({
      identityKey: bot.identityKey,
      serverName: 'toString',
      headers: {},
    })
    assert.equal(saved.ok, true)
    assert.deepEqual(plain(saved.headers), {})
    assert.deepEqual(readWriterTools(fixture)[0].credential, { ref: 'keychain:native' })
    assert.deepEqual(plain(readSyncHeadersForFolder(storeFileOf(fixture), 'writer')), {})

    await planner.saveLocalHttpMcpHeaders({
      identityKey: bot.identityKey,
      serverName: 'toString',
      headers: HEADERS_ONE,
    })
    const store = readSyncHeadersForFolder(storeFileOf(fixture), 'writer')
    assert.equal(Object.hasOwn(store, 'toString'), true, 'the server name is an own key in the store')
    assert.deepEqual(plain(store.toString), plain(HEADERS_ONE))
  } finally {
    fixture.cleanup()
  }
})

test('a server without a usable url is never offered as a header target', async () => {
  const { fixture, planner, bot } = await makeWriterPair({
    localMcp: {
      servers: [
        { id: 'no-url', name: 'no-url', url: '', transport: 'http' },
        { id: 'blank-url', name: 'blank-url', url: '   ', transport: 'http' },
        { ...UX_AUDIT_LOCAL },
      ],
    },
  })
  try {
    const list = await planner.getLocalHttpMcpHeaders({ identityKey: bot.identityKey })
    assert.deepEqual(
      list.servers.map((server) => server.serverName),
      ['ux-audit'],
      'a server Orca cannot reach has no headers to manage',
    )
    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.deepEqual(
      overview.mcp.localHttpServers.map((server) => server.serverName),
      ['ux-audit'],
    )
  } finally {
    fixture.cleanup()
  }
})

// --- name-only identity: same-name pairing, duplicate conflicts and slug guards ------------------

test('a local and remote Bot sharing a name but not a first paragraph is one Bot that syncs', async () => {
  const fixture = makeFixture([
    { id: 'bot-xray', name: 'Xray', folder: 'xray', agent: 'pi', soul: '# Xray\n\nLocal one-liner.\n', avatar: 'mascot:A1' },
  ])
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    await seedRemoteBot(engine, { name: 'Xray', soul: '# Xray\n\nRemote one-liner.\n' })
    await engine.commitAndPush('seed xray')

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bots = refreshed.result?.bots ?? []
    assert.equal(bots.length, 1, 'the same name is one Bot despite different first paragraphs')
    assert.equal(bots[0].name, 'Xray')
    assert.equal(bots[0].presence, 'both')
    assert.equal(bots[0].status, 'modified')
    const overview = await planner.getDiffOverview({ identityKey: bots[0].identityKey })
    assert.ok(overview.soul.hunks.length >= 1, 'the first-paragraph difference is an ordinary hunk')
  } finally {
    fixture.cleanup()
  }
})

test('two local Bots with the same name become one blocked conflict entry while other Bots stay usable', async () => {
  const fixture = makeFixture([
    { id: 'bot-twin-a', name: 'Twin', folder: 'twin-a', agent: 'pi', soul: '# Twin\n\nFirst.\n', avatar: 'mascot:A1' },
    { id: 'bot-twin-b', name: 'Twin', folder: 'twin-b', agent: 'pi', soul: '# Twin\n\nSecond.\n', avatar: 'mascot:A1' },
    { id: 'bot-okay', name: 'Okay', folder: 'okay', agent: 'pi', soul: '# Okay\n\nFine.\n', avatar: 'mascot:A1' },
  ])
  try {
    const planner = makePlanner(fixture)
    const extras = await planner.getBootstrapExtras()
    const bots = extras.bots
    const twin = bots.find((bot) => bot.name === 'Twin')
    assert.ok(twin)
    assert.equal(twin.status, 'duplicate')
    assert.deepEqual([...(twin.duplicate?.localFolders ?? [])].sort(), ['twin-a', 'twin-b'])
    assert.equal(twin.duplicate?.remoteDirs.length, 0)
    await assert.rejects(() => planner.getDiffOverview({ identityKey: twin.identityKey }), /重名冲突/)
    await assert.rejects(
      () => planner.setBotEnabled({ identityKey: twin.identityKey, enabled: true }),
      /重名冲突/,
    )
    const okay = bots.find((bot) => bot.name === 'Okay')
    assert.ok(okay)
    assert.equal(okay.status, 'local-only', 'an unrelated Bot still loads normally')
  } finally {
    fixture.cleanup()
  }
})

test('two remote directories with the same manifest name become one blocked conflict entry', async () => {
  const fixture = makeFixture([])
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    const mk = (dir: string, soul: string): void => {
      engine.writeFile(`bots/${dir}/SOUL.md`, soul)
      const identity = computeBotIdentity('Twin', soul)
      engine.writeFile(
        `bots/${dir}/manifest.json`,
        `${JSON.stringify(
          {
            schemaVersion: 1,
            identity: {
              name: 'Twin',
              description: identity.description,
              specialty: identity.specialty,
              identityKey: identity.identityKey,
            },
            meta: { agent: 'pi' },
            avatar: { kind: 'none', value: null, color: null, outfit: null, revision: 0 },
            updatedAt: new Date(0).toISOString(),
          },
          null,
          2,
        )}\n`,
      )
    }
    mk('twin-old-a', '# Twin\n\nAlpha copy.\n')
    mk('twin-old-b', '# Twin\n\nBeta copy.\n')
    await engine.commitAndPush('seed twins')

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const twin = (refreshed.result?.bots ?? []).find((bot) => bot.name === 'Twin')
    assert.ok(twin)
    assert.equal(twin.status, 'duplicate')
    assert.deepEqual([...(twin.duplicate?.remoteDirs ?? [])].sort(), ['bots/twin-old-a', 'bots/twin-old-b'])
    await assert.rejects(
      () => planner.setBotEnabled({ identityKey: twin.identityKey, enabled: true }),
      /重名冲突/,
    )
  } finally {
    fixture.cleanup()
  }
})

test('publishing a local Bot refuses to overwrite another Bot already at the same slug', async () => {
  const bots = baseLocalBots()
  const soloSoul = '# Solo\n\nSolo only.\n'
  bots.push({ id: 'bot-solo', name: 'Solo', folder: 'solo', agent: 'pi', soul: soloSoul, avatar: 'mascot:A1' })
  const fixture = makeFixture(bots)
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    const soloSlug = deriveRemoteSlug('Solo', computeBotIdentity('Solo', soloSoul).identityKey)
    const intruderSoul = '# Intruder\n\nNot Solo.\n'
    const intruder = computeBotIdentity('Intruder', intruderSoul)
    engine.writeFile(`bots/${soloSlug}/SOUL.md`, intruderSoul)
    engine.writeFile(
      `bots/${soloSlug}/manifest.json`,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          identity: {
            name: 'Intruder',
            description: intruder.description,
            specialty: intruder.specialty,
            identityKey: intruder.identityKey,
          },
          meta: { agent: 'pi' },
          avatar: { kind: 'none', value: null, color: null, outfit: null, revision: 0 },
          updatedAt: new Date(0).toISOString(),
        },
        null,
        2,
      )}\n`,
    )
    await engine.commitAndPush('plant intruder')

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const solo = (refreshed.result?.bots ?? []).find((bot) => bot.name === 'Solo')
    assert.ok(solo)
    assert.equal(solo.presence, 'local-only')
    const result = await planner.publishLocalBot({ identityKey: solo.identityKey })
    assert.equal(result.status, 'failed')
    assert.equal(result.error?.code, 'duplicate_conflict')
  } finally {
    fixture.cleanup()
  }
})

test('a rename push refuses to overwrite a remote directory that already belongs to another Bot', async () => {
  const localSoul = '# Wrap\n\nA description that\nwraps here.\n'
  const remoteSoul = '# Wrap\n\nA description\nthat wraps here.\n'
  const fixture = makeFixture([
    { id: 'bot-wrap', name: 'Wrap', folder: 'wrap', agent: 'pi', soul: localSoul, avatar: 'mascot:A1' },
  ])
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    const slug = await seedRemoteBot(engine, { name: 'Wrap', soul: remoteSoul })
    await engine.commitAndPush('seed wrap')
    await engine.syncPull()
    await engine.movePath(`bots/${slug}`, 'bots/wrap-stale')
    const nextSlug = deriveRemoteSlug('Wrap', computeBotIdentity('Wrap', localSoul).identityKey)
    const otherSoul = '# Other\n\nOther bot.\n'
    const other = computeBotIdentity('Other', otherSoul)
    engine.writeFile(`bots/${nextSlug}/SOUL.md`, otherSoul)
    engine.writeFile(
      `bots/${nextSlug}/manifest.json`,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          identity: {
            name: 'Other',
            description: other.description,
            specialty: other.specialty,
            identityKey: other.identityKey,
          },
          meta: { agent: 'pi' },
          avatar: { kind: 'none', value: null, color: null, outfit: null, revision: 0 },
          updatedAt: new Date(0).toISOString(),
        },
        null,
        2,
      )}\n`,
    )
    await engine.commitAndPush('plant other')

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const wrap = (refreshed.result?.bots ?? []).find((bot) => bot.name === 'Wrap')
    assert.ok(wrap)
    const overview = await planner.getDiffOverview({ identityKey: wrap.identityKey })
    const result = await planner.applySelection({
      identityKey: wrap.identityKey,
      soulChoices: { [overview.soul.hunks[0].id]: 'local-to-remote' },
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: {},
    })
    assert.equal(result.status, 'failed')
    assert.equal(result.error?.code, 'duplicate_conflict')
  } finally {
    fixture.cleanup()
  }
})

// --- review round 1: duplicate entry-point guards, dirty-dir/symlink write guards, refresh warnings --

test('every read/write entry refuses a duplicate identity except the avatar thumbnail', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    await seedRemote(fixture)
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const dup = (refreshed.result?.bots ?? []).find((bot) => bot.name === 'Reviewer')
    assert.ok(dup)
    assert.equal(dup.status, 'duplicate')
    const key = dup.identityKey

    await assert.rejects(() => planner.getFilePage({ identityKey: key, offset: 0, limit: 10 }), /重名冲突/)
    await assert.rejects(() => planner.getFilePreview({ identityKey: key, relPath: 'SOUL.md' }), /重名冲突/)
    await assert.rejects(() => planner.getLocalHttpMcpHeaders({ identityKey: key }), /重名冲突/)
    await assert.rejects(
      () => planner.saveLocalHttpMcpHeaders({ identityKey: key, serverName: 'x', headers: {} }),
      /重名冲突/,
    )

    const applied = await planner.applySelection({
      identityKey: key,
      soulChoices: {},
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: {},
    })
    assert.equal(applied.status, 'failed')
    assert.equal(applied.error?.code, 'duplicate_conflict')

    const published = await planner.publishLocalBot({ identityKey: key })
    assert.equal(published.status, 'failed')
    assert.equal(published.error?.code, 'duplicate_conflict')

    const deleted = await planner.deleteRemoteBot({ identityKey: key, confirmDeleteRemote: true })
    assert.equal(deleted.status, 'failed')
    assert.equal(deleted.error?.code, 'duplicate_conflict')

    // The list still needs a thumbnail: getAvatarChunk is the one allowed duplicate read.
    const chunk = await planner.getAvatarChunk({ identityKey: key, side: 'local', chunkIndex: 0 })
    assert.equal(chunk.available, false, 'a mascot Reviewer has no uploaded avatar file, but the read is allowed')
  } finally {
    fixture.cleanup()
  }
})

test('refresh surfaces the duplicate-name warning', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    await seedRemote(fixture)
    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    assert.equal(job.status, 'done')
    const warnings = job.result?.warnings ?? []
    assert.ok(
      warnings.some((warning) => warning.includes('重名冲突')),
      'refresh must carry the duplicate-name warning instead of dropping it',
    )
  } finally {
    fixture.cleanup()
  }
})

async function seedWrapStale(
  fixture: Fixture,
  localSoul: string,
  remoteSoul: string,
): Promise<{ nextSlug: string }> {
  const engine = seedEngine(fixture)
  await engine.ensureClone()
  const slug = await seedRemoteBot(engine, { name: 'Wrap', soul: remoteSoul })
  await engine.commitAndPush('seed wrap')
  await engine.syncPull()
  await engine.movePath(`bots/${slug}`, 'bots/wrap-stale')
  const nextSlug = deriveRemoteSlug('Wrap', computeBotIdentity('Wrap', localSoul).identityKey)
  return { nextSlug }
}

test('a rename push refuses a dirty target directory without a manifest instead of nesting into it', async () => {
  const localSoul = '# Wrap\n\nA description that\nwraps here.\n'
  const remoteSoul = '# Wrap\n\nA description\nthat wraps here.\n'
  const fixture = makeFixture([
    { id: 'bot-wrap', name: 'Wrap', folder: 'wrap', agent: 'pi', soul: localSoul, avatar: 'mascot:A1' },
  ])
  try {
    const { nextSlug } = await seedWrapStale(fixture, localSoul, remoteSoul)
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    engine.writeFile(`bots/${nextSlug}/stray.txt`, 'stray\n')
    await engine.commitAndPush('plant a dirty directory without a manifest')

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const wrap = (refreshed.result?.bots ?? []).find((bot) => bot.name === 'Wrap')
    assert.ok(wrap)
    const overview = await planner.getDiffOverview({ identityKey: wrap.identityKey })
    const result = await planner.applySelection({
      identityKey: wrap.identityKey,
      soulChoices: { [overview.soul.hunks[0].id]: 'local-to-remote' },
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: {},
    })
    assert.equal(result.status, 'failed')
    assert.equal(result.error?.code, 'duplicate_conflict')

    const check = checkEngine(fixture)
    await check.ensureClone()
    assert.equal(check.readFile(`bots/${nextSlug}/stray.txt`), 'stray\n', 'the dirty directory is left untouched')
    assert.equal(check.readFile(`bots/${nextSlug}/wrap-stale/SOUL.md`), null, 'nothing was nested into the dirty dir')
    assert.ok(check.readFile('bots/wrap-stale/SOUL.md'), 'the source directory still exists')
  } finally {
    fixture.cleanup()
  }
})

test('a rename push refuses when the target slug path is a committed symlink', async () => {
  const localSoul = '# Wrap\n\nA description that\nwraps here.\n'
  const remoteSoul = '# Wrap\n\nA description\nthat wraps here.\n'
  const fixture = makeFixture([
    { id: 'bot-wrap', name: 'Wrap', folder: 'wrap', agent: 'pi', soul: localSoul, avatar: 'mascot:A1' },
  ])
  try {
    const { nextSlug } = await seedWrapStale(fixture, localSoul, remoteSoul)
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    symlinkSync('wrap-stale', join(engine.cacheDir, 'bots', nextSlug))
    await engine.commitAndPush('plant a symlink at the target slug')

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const wrap = (refreshed.result?.bots ?? []).find((bot) => bot.name === 'Wrap')
    assert.ok(wrap)
    const overview = await planner.getDiffOverview({ identityKey: wrap.identityKey })
    const result = await planner.applySelection({
      identityKey: wrap.identityKey,
      soulChoices: { [overview.soul.hunks[0].id]: 'local-to-remote' },
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: {},
    })
    assert.equal(result.status, 'failed')
    assert.equal(result.error?.code, 'duplicate_conflict')

    const check = checkEngine(fixture)
    await check.ensureClone()
    assert.ok(check.readFile('bots/wrap-stale/SOUL.md'), 'the source directory still exists')
    assert.equal(check.readFile(`bots/${nextSlug}/SOUL.md`), null, 'the symlinked target is never written through')
  } finally {
    fixture.cleanup()
  }
})

// --- duplicate resolution: every copy kept, any pair comparable, atomic remote cleanup ----------

const ALPHA_LOCAL_SOUL = '# Alpha\n\nA local alpha.\n'
const ALPHA_LOCAL_SECOND_SOUL = '# Alpha\n\nAnother local alpha copy.\n'
const ALPHA_REMOTE_SOUL = '# Alpha\n\nA remote alpha.\n'

function alphaLocalSeeds(): LocalBotSeed[] {
  return [
    {
      id: 'bot-alpha',
      name: 'Alpha',
      folder: 'alpha',
      agent: 'pi',
      soul: ALPHA_LOCAL_SOUL,
      avatar: 'mascot:A1',
      files: { 'skills/notes/common.md': 'shared local\n', 'skills/notes/left.md': 'left only\n' },
    },
    {
      id: 'bot-alpha-2',
      name: 'Alpha',
      folder: 'alpha-2',
      agent: 'pi',
      soul: ALPHA_LOCAL_SECOND_SOUL,
      avatar: 'mascot:A1',
    },
  ]
}

async function seedTwoAlphaRemotes(engine: GitEngine): Promise<{ archived: string; current: string }> {
  await engine.ensureClone()
  const firstSlug = await seedRemoteBot(engine, {
    name: 'Alpha',
    soul: ALPHA_REMOTE_SOUL,
    avatar: { kind: 'mascot', value: 'mascot:B2', color: '#f4c4cf', outfit: null, revision: 2 },
    files: { 'skills/notes/common.md': 'shared remote\n', 'skills/notes/right.md': 'right only\n' },
    mcp: {
      schemaVersion: 1,
      servers: [
        { name: 'magpie', url: 'http://127.0.0.1:43123/mcp', transport: 'http' },
        { name: 'ux-audit', command: 'node', args: ['lib/mcp.js'] },
      ],
    },
  })
  await engine.commitAndPush('seed the first alpha copy')
  const archived = 'bots/alpha-0000aaaa'
  await engine.movePath(`bots/${firstSlug}`, archived)
  await engine.commitAndPush('archive the first alpha copy')
  const currentSlug = await seedRemoteBot(engine, {
    name: 'Alpha',
    soul: '# Alpha\n\nA second remote alpha.\n',
    avatar: { kind: 'mascot', value: 'mascot:C3', color: null, outfit: null, revision: 1 },
    files: { 'skills/notes/common.md': 'shared remote two\n' },
  })
  await engine.commitAndPush('seed the second alpha copy')
  return { archived, current: `bots/${currentSlug}` }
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
      'exit 1',
      '',
    ].join('\n'),
  )
  chmodSync(hook, 0o755)
}

test('the duplicate overview keeps every copy with its own copyId and read-only metadata', async () => {
  const fixture = makeFixture(alphaLocalSeeds())
  try {
    const referenceTime = new Date('2026-01-02T03:04:05.000Z')
    for (const relPath of ['SOUL.md', 'skills/notes/common.md', 'skills/notes/left.md']) {
      utimesSync(join(fixture.botsRoot, 'alpha', relPath), referenceTime, referenceTime)
    }
    const engine = seedEngine(fixture)
    const dirs = await seedTwoAlphaRemotes(engine)
    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    assert.equal(job.status, 'done')
    const alpha = (job.result?.bots ?? []).find((bot) => bot.name === 'Alpha')
    assert.ok(alpha?.duplicate)
    assert.equal(alpha.duplicate.localFolders.length, 2)
    assert.equal(alpha.duplicate.remoteDirs.length, 2)

    const overview = await planner.getDuplicateOverview({ identityKey: alpha.identityKey })
    assert.equal(overview.name, 'Alpha')
    assert.equal(overview.localCount, 2)
    assert.equal(overview.remoteCount, 2)
    assert.equal(overview.copies.length, 4)
    assert.deepEqual(
      overview.copies.filter((copy) => copy.side === 'local').map((copy) => copy.copyId).sort(),
      ['local:alpha', 'local:alpha-2'],
    )
    assert.deepEqual(
      overview.copies.filter((copy) => copy.side === 'remote').map((copy) => copy.copyId).sort(),
      [`remote:${dirs.archived}`, `remote:${dirs.current}`].sort(),
    )

    const localAlpha = overview.copies.find((copy) => copy.copyId === 'local:alpha')
    assert.ok(localAlpha)
    assert.equal(localAlpha.fileCount, 3, 'two ordinary files plus SOUL.md')
    assert.ok(localAlpha.totalBytes > 0)
    assert.equal(localAlpha.mcpSummary, 'MCP: 无')
    assert.equal(localAlpha.metadataMissing, false)
    // The reference time is the newest sync-file mtime, not the moment of the scan.
    assert.equal(localAlpha.updatedAt, referenceTime.toISOString())

    const archived = overview.copies.find((copy) => copy.copyId === `remote:${dirs.archived}`)
    assert.ok(archived)
    assert.equal(archived.fileCount, 3, 'two ordinary files plus SOUL.md')
    assert.equal(archived.mcpSummary, 'MCP: magpie、ux-audit (2)')
    assert.equal(archived.mcpServerCount, 2)
    assert.equal(archived.commitSubject, 'archive the first alpha copy')
    assert.equal(Number.isNaN(Date.parse(archived.updatedAt ?? '')), false)
    assert.equal(archived.metadataMissing, undefined, 'only a local folder can be metadata-missing')
  } finally {
    fixture.cleanup()
  }
})

test('a local copy is metadata-missing exactly when apply-helper could not delete it', async () => {
  const seeds: LocalBotSeed[] = [
    { id: 'bot-alpha-ok', name: 'Alpha', folder: 'alpha-ok', agent: 'pi', soul: ALPHA_LOCAL_SOUL, avatar: null },
    { id: 'bot-alpha-none', name: 'Alpha', folder: 'alpha-none', agent: 'pi', soul: ALPHA_LOCAL_SOUL, avatar: null },
    { id: 'bot-alpha-linked', name: 'Alpha', folder: 'alpha-linked', agent: 'pi', soul: ALPHA_LOCAL_SOUL, avatar: null },
    { id: 'bot-alpha-json-link', name: 'Alpha', folder: 'alpha-json-link', agent: 'pi', soul: ALPHA_LOCAL_SOUL, avatar: null },
    { id: 'bot-alpha-bad-json', name: 'Alpha', folder: 'alpha-bad-json', agent: 'pi', soul: ALPHA_LOCAL_SOUL, avatar: null },
    { id: 'bot-alpha-wrong-id', name: 'Alpha', folder: 'alpha-wrong-id', agent: 'pi', soul: ALPHA_LOCAL_SOUL, avatar: null },
  ]
  const fixture = makeFixture(seeds)
  try {
    const dir = (folder: string): string => join(fixture.botsRoot, folder)
    // A missing bot.json.
    rmSync(join(dir('alpha-none'), 'bot.json'))
    // The folder itself is a symlink to a directory outside the managed Bot root.
    const elsewhere = join(fixture.root, 'elsewhere')
    mkdirSync(elsewhere, { recursive: true })
    writeFileSync(join(elsewhere, 'SOUL.md'), ALPHA_LOCAL_SOUL)
    writeFileSync(join(elsewhere, 'bot.json'), JSON.stringify({ id: 'bot-alpha-linked', name: 'Alpha' }))
    rmSync(dir('alpha-linked'), { recursive: true, force: true })
    symlinkSync(elsewhere, dir('alpha-linked'))
    // A bot.json that is a symlink, even to a valid sibling manifest.
    rmSync(join(dir('alpha-json-link'), 'bot.json'))
    symlinkSync(join(dir('alpha-ok'), 'bot.json'), join(dir('alpha-json-link'), 'bot.json'))
    // Invalid JSON and a valid manifest naming another Bot.
    writeFileSync(join(dir('alpha-bad-json'), 'bot.json'), '{ this is not json')
    writeFileSync(
      join(dir('alpha-wrong-id'), 'bot.json'),
      `${JSON.stringify({ id: 'bot-someone-else', name: 'Alpha' })}\n`,
    )

    const engine = seedEngine(fixture)
    await engine.ensureClone()
    engine.writeFile('README.md', 'the remote must not be empty for a refresh\n')
    await engine.commitAndPush('seed the remote')

    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    assert.equal(job.status, 'done', job.error?.message)
    const alpha = (job.result?.bots ?? []).find((bot) => bot.name === 'Alpha')
    assert.ok(alpha?.duplicate)
    assert.equal(alpha.duplicate.localFolders.length, seeds.length)

    const overview = await planner.getDuplicateOverview({ identityKey: alpha.identityKey })
    const flags = Object.fromEntries(
      overview.copies.map((copy) => [copy.copyId, copy.metadataMissing === true]),
    )
    assert.equal(flags['local:alpha-ok'], false, 'a real directory with an owned manifest is deletable')
    assert.equal(flags['local:alpha-none'], true, 'no bot.json means it cannot be deleted automatically')
    assert.equal(flags['local:alpha-linked'], true, 'a symlinked Bot folder may not be deleted')
    assert.equal(flags['local:alpha-json-link'], true, 'a symlinked bot.json may not be deleted')
    assert.equal(flags['local:alpha-bad-json'], true, 'invalid JSON may not be deleted')
    assert.equal(flags['local:alpha-wrong-id'], true, 'a manifest for another Bot may not be deleted')
  } finally {
    fixture.cleanup()
  }
})

test('remote upload avatars contribute their real file size to the copy totals', async () => {
  const fixture = makeFixture(alphaLocalSeeds())
  try {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5])
    const soul = '# Alpha\n\nA remote alpha with an uploaded avatar.\n'
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    const slug = await seedRemoteBot(engine, {
      name: 'Alpha',
      soul,
      avatar: { kind: 'upload', value: 'a'.repeat(64), color: null, outfit: null, revision: 1 },
      avatarPng: png,
      files: { 'skills/notes/one.md': 'one\n' },
    })
    await engine.commitAndPush('seed the avatar copy')

    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    const alpha = (job.result?.bots ?? []).find((bot) => bot.name === 'Alpha')
    assert.ok(alpha)
    const overview = await planner.getDuplicateOverview({ identityKey: alpha.identityKey })
    const copy = overview.copies.find((entry) => entry.copyId === `remote:bots/${slug}`)
    assert.ok(copy)
    assert.equal(copy.fileCount, 3, 'SOUL.md, one ordinary file and avatar.png')
    assert.equal(
      copy.totalBytes,
      Buffer.byteLength(soul, 'utf8') + Buffer.byteLength('one\n', 'utf8') + png.length,
      'the upload byte count comes from the checked-out avatar.png',
    )
  } finally {
    fixture.cleanup()
  }
})

test('a duplicate comparison answer is trimmed under the IPC response budget', async () => {
  const hugeA = `# Huge\n\n${'a'.repeat(600 * 1024)}A\n`
  const hugeB = `# Huge\n\n${'a'.repeat(600 * 1024)}B\n`
  const fixture = makeFixture([
    { id: 'bot-huge-a', name: 'Huge', folder: 'huge-a', agent: 'pi', soul: hugeA, avatar: null },
    { id: 'bot-huge-b', name: 'Huge', folder: 'huge-b', agent: 'pi', soul: hugeB, avatar: null },
  ])
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    engine.writeFile('README.md', 'seed\n')
    await engine.commitAndPush('seed the remote')

    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    const huge = (job.result?.bots ?? []).find((bot) => bot.name === 'Huge')
    assert.ok(huge?.duplicate)
    const overview = await planner.getDuplicateOverview({ identityKey: huge.identityKey })
    const compare = await planner.compareDuplicateCopies({
      identityKey: huge.identityKey,
      leftCopyId: overview.copies[0].copyId,
      rightCopyId: overview.copies[1].copyId,
    })
    assert.ok(
      Buffer.byteLength(JSON.stringify(compare)) < 500 * 1024,
      'the trimmed comparison must fit the response budget',
    )
    assert.ok(compare.soulHunks.length >= 1, 'the user still receives a tail to inspect')
  } finally {
    fixture.cleanup()
  }
})

test('any two duplicate copies can be compared, including cloud-to-cloud and the same copy', async () => {
  const fixture = makeFixture(alphaLocalSeeds())
  try {
    const engine = seedEngine(fixture)
    const dirs = await seedTwoAlphaRemotes(engine)
    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    const alpha = (job.result?.bots ?? []).find((bot) => bot.name === 'Alpha')
    assert.ok(alpha)
    const overview = await planner.getDuplicateOverview({ identityKey: alpha.identityKey })
    const localA = overview.copies.find((copy) => copy.copyId === 'local:alpha')
    const localB = overview.copies.find((copy) => copy.copyId === 'local:alpha-2')
    const archived = overview.copies.find((copy) => copy.copyId === `remote:${dirs.archived}`)
    const current = overview.copies.find((copy) => copy.copyId === `remote:${dirs.current}`)
    assert.ok(localA && localB && archived && current)

    const same = await planner.compareDuplicateCopies({
      identityKey: alpha.identityKey,
      leftCopyId: localA.copyId,
      rightCopyId: localA.copyId,
    })
    assert.equal(same.sameCopy, true)
    assert.deepEqual(same.soulHunks, [])
    assert.deepEqual(same.fileDiffs, [])

    const localVsLocal = await planner.compareDuplicateCopies({
      identityKey: alpha.identityKey,
      leftCopyId: localA.copyId,
      rightCopyId: localB.copyId,
    })
    assert.equal(localVsLocal.sameCopy, false)
    assert.ok(localVsLocal.soulHunks.length >= 1, 'two local copies with different SOUL.md differ')
    assert.equal(localVsLocal.avatarDiff.changed, false)

    const cloudVsCloud = await planner.compareDuplicateCopies({
      identityKey: alpha.identityKey,
      leftCopyId: archived.copyId,
      rightCopyId: current.copyId,
    })
    assert.equal(cloudVsCloud.sameCopy, false)
    assert.ok(cloudVsCloud.soulHunks.length >= 1)
    assert.equal(cloudVsCloud.avatarDiff.changed, true)
    assert.deepEqual(
      cloudVsCloud.fileDiffs.map((item) => [item.relPath, item.status]).sort(),
      [
        ['skills/notes/common.md', 'modified'],
        ['skills/notes/right.md', 'only-left'],
      ].sort(),
    )

    const localVsCloud = await planner.compareDuplicateCopies({
      identityKey: alpha.identityKey,
      leftCopyId: localA.copyId,
      rightCopyId: archived.copyId,
    })
    assert.equal(localVsCloud.sameCopy, false)
    assert.equal(localVsCloud.avatarDiff.changed, true)
    assert.deepEqual(
      localVsCloud.fileDiffs.map((item) => [item.relPath, item.status]).sort(),
      [
        ['skills/notes/common.md', 'modified'],
        ['skills/notes/left.md', 'only-left'],
        ['skills/notes/right.md', 'only-right'],
      ].sort(),
    )

    await assert.rejects(
      () =>
        planner.compareDuplicateCopies({
          identityKey: alpha.identityKey,
          leftCopyId: 'local:not-a-copy',
          rightCopyId: archived.copyId,
        }),
      /不属于当前重名冲突/,
    )
  } finally {
    fixture.cleanup()
  }
})

test('keeping a remote copy cleans the other cloud copies and routes straight to the diff', async () => {
  const fixture = makeFixture(alphaLocalSeeds().filter((seed) => seed.folder === 'alpha'))
  try {
    const engine = seedEngine(fixture)
    const dirs = await seedTwoAlphaRemotes(engine)
    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    const alpha = (job.result?.bots ?? []).find((bot) => bot.name === 'Alpha')
    assert.ok(alpha)
    const overview = await planner.getDuplicateOverview({ identityKey: alpha.identityKey })
    const keep = overview.copies.find((copy) => copy.copyId === `remote:${dirs.archived}`)
    assert.ok(keep)

    const resolveJob = await planner.resolveRemoteDuplicates({
      identityKey: alpha.identityKey,
      keepCopyId: keep.copyId,
      removeRemoteDirs: [dirs.current],
    })
    assert.equal(resolveJob.status, 'done')
    const result = resolveJob.result
    assert.ok(result)
    assert.deepEqual(result.removedDirs, [dirs.current])
    assert.equal(result.nextView, 'diff', 'one local and one remote copy remain')
    assert.equal(result.remainingLocalDuplicates, 0)
    const next = result.bots.find((bot) => bot.identityKey === alpha.identityKey)
    assert.ok(next)
    assert.equal(next.duplicate, undefined)
    assert.equal(next.status, 'modified')
    assert.equal(next.presence, 'both')
    assert.ok(existsSync(join(fixture.botsRoot, 'alpha')), 'the local Bot folder is never touched')
    await assert.rejects(
      () => planner.getDuplicateOverview({ identityKey: alpha.identityKey }),
      /没有重名冲突/,
    )

    const reader = createGitEngine({
      owner: CONFIG.owner,
      repo: CONFIG.repo,
      branch: CONFIG.branch,
      pat: null,
      cacheRoot: join(fixture.root, 'reader-cache'),
      remoteUrl: fixture.remoteDir,
    })
    await reader.ensureClone()
    assert.ok(reader.readFile(`${dirs.archived}/SOUL.md`))
    assert.equal(reader.readFile(`${dirs.current}/SOUL.md`), null)
  } finally {
    fixture.cleanup()
  }
})

test('keeping a local copy cleans every cloud copy and returns to the list', async () => {
  const fixture = makeFixture(alphaLocalSeeds().filter((seed) => seed.folder === 'alpha'))
  try {
    const engine = seedEngine(fixture)
    const dirs = await seedTwoAlphaRemotes(engine)
    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    const alpha = (job.result?.bots ?? []).find((bot) => bot.name === 'Alpha')
    assert.ok(alpha)

    const resolveJob = await planner.resolveRemoteDuplicates({
      identityKey: alpha.identityKey,
      keepCopyId: 'local:alpha',
      removeRemoteDirs: [dirs.archived, dirs.current],
    })
    assert.equal(resolveJob.status, 'done')
    const result = resolveJob.result
    assert.ok(result)
    assert.deepEqual([...result.removedDirs].sort(), [dirs.archived, dirs.current].sort())
    assert.equal(result.nextView, 'list', 'no remote copy remains, so there is nothing to diff')
    assert.equal(result.remainingLocalDuplicates, 0)
    const next = result.bots.find((bot) => bot.identityKey === alpha.identityKey)
    assert.ok(next)
    assert.equal(next.status, 'local-only')
    assert.equal(next.presence, 'local-only')
  } finally {
    fixture.cleanup()
  }
})

test('multi-local duplicates keep the list route and report the copies that remain', async () => {
  const fixture = makeFixture(alphaLocalSeeds())
  try {
    const engine = seedEngine(fixture)
    const dirs = await seedTwoAlphaRemotes(engine)
    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    const alpha = (job.result?.bots ?? []).find((bot) => bot.name === 'Alpha')
    assert.ok(alpha)

    const resolveJob = await planner.resolveRemoteDuplicates({
      identityKey: alpha.identityKey,
      keepCopyId: `remote:${dirs.archived}`,
      removeRemoteDirs: [dirs.current],
    })
    assert.equal(resolveJob.status, 'done')
    const result = resolveJob.result
    assert.ok(result)
    assert.equal(result.nextView, 'list')
    assert.equal(result.remainingLocalDuplicates, 2)
    const next = result.bots.find((bot) => bot.identityKey === alpha.identityKey)
    assert.ok(next)
    assert.equal(next.status, 'duplicate')
    assert.deepEqual([...(next.duplicate?.localFolders ?? [])].sort(), ['alpha', 'alpha-2'])
  } finally {
    fixture.cleanup()
  }
})

test('a cloud-only duplicate keeps the best copy and returns to the list', async () => {
  const fixture = makeFixture([])
  try {
    const engine = seedEngine(fixture)
    const dirs = await seedTwoAlphaRemotes(engine)
    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    const alpha = (job.result?.bots ?? []).find((bot) => bot.name === 'Alpha')
    assert.ok(alpha)
    const overview = await planner.getDuplicateOverview({ identityKey: alpha.identityKey })
    assert.equal(overview.localCount, 0)
    assert.equal(overview.remoteCount, 2)

    const keep = overview.copies.find((copy) => copy.copyId === `remote:${dirs.archived}`)
    assert.ok(keep)
    const resolveJob = await planner.resolveRemoteDuplicates({
      identityKey: alpha.identityKey,
      keepCopyId: keep.copyId,
      removeRemoteDirs: [dirs.current],
    })
    assert.ok(resolveJob.result)
    assert.equal(resolveJob.result.nextView, 'list')
    assert.equal(resolveJob.result.remainingLocalDuplicates, 0)
    const next = resolveJob.result.bots.find((bot) => bot.identityKey === alpha.identityKey)
    assert.ok(next)
    assert.equal(next.status, 'remote-only')
    assert.equal(next.duplicate, undefined)
  } finally {
    fixture.cleanup()
  }
})

test('the cleanup refuses a keep copy outside the conflict, a partial set and any traversal', async () => {
  const fixture = makeFixture(alphaLocalSeeds())
  try {
    const engine = seedEngine(fixture)
    const dirs = await seedTwoAlphaRemotes(engine)
    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    const alpha = (job.result?.bots ?? []).find((bot) => bot.name === 'Alpha')
    assert.ok(alpha)

    // Every refusal arrives as a failed job envelope (the worker never throws into the frame).
    const refused = async (
      input: { identityKey: string; keepCopyId: string; removeRemoteDirs: string[] },
      pattern: RegExp,
    ): Promise<void> => {
      const refusedJob = await planner.resolveRemoteDuplicates(input)
      assert.equal(refusedJob.status, 'failed', `expected a refusal for ${JSON.stringify(input)}`)
      assert.match(refusedJob.error?.message ?? '', pattern)
    }

    await refused(
      {
        identityKey: alpha.identityKey,
        keepCopyId: 'local:not-a-copy',
        removeRemoteDirs: [dirs.archived, dirs.current],
      },
      /不属于当前重名冲突/,
    )
    await refused(
      { identityKey: alpha.identityKey, keepCopyId: 'local:alpha', removeRemoteDirs: [] },
      /没有指定要清理的云端副本/,
    )
    await refused(
      { identityKey: alpha.identityKey, keepCopyId: 'local:alpha', removeRemoteDirs: [dirs.archived] },
      /必须正好是/,
    )
    await refused(
      {
        identityKey: alpha.identityKey,
        keepCopyId: `remote:${dirs.archived}`,
        removeRemoteDirs: [dirs.archived, dirs.current],
      },
      /不能删除要保留的云端副本/,
    )
    await refused(
      {
        identityKey: alpha.identityKey,
        keepCopyId: 'local:alpha',
        removeRemoteDirs: ['../../etc', dirs.current],
      },
      /必须正好是/,
    )
    await refused(
      {
        identityKey: alpha.identityKey,
        keepCopyId: 'local:alpha',
        removeRemoteDirs: [dirs.archived, 42 as unknown as string],
      },
      /待清理的云端目录不合法/,
    )

    // All those refusals deleted nothing.
    const overview = await planner.getDuplicateOverview({ identityKey: alpha.identityKey })
    assert.equal(overview.copies.length, 4)
    assert.ok(existsSync(join(fixture.botsRoot, 'alpha')))
    assert.ok(existsSync(join(fixture.botsRoot, 'alpha-2')))
  } finally {
    fixture.cleanup()
  }
})

test('a rejected cleanup push reports the rollback and leaves the repository untouched', async () => {
  const fixture = makeFixture(alphaLocalSeeds())
  try {
    const engine = seedEngine(fixture)
    const dirs = await seedTwoAlphaRemotes(engine)
    rejectPushes(fixture.remoteDir)
    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    const alpha = (job.result?.bots ?? []).find((bot) => bot.name === 'Alpha')
    assert.ok(alpha)

    const resolveJob = await planner.resolveRemoteDuplicates({
      identityKey: alpha.identityKey,
      keepCopyId: `remote:${dirs.archived}`,
      removeRemoteDirs: [dirs.current],
    })
    assert.equal(resolveJob.status, 'failed')
    assert.equal(resolveJob.error?.code, 'push_protection')
    assert.equal(resolveJob.error?.rolledBack, true)

    // The cache still sees all four copies: a failed cleanup never looks like a successful delete.
    const overview = await planner.getDuplicateOverview({ identityKey: alpha.identityKey })
    assert.equal(overview.copies.length, 4)

    const reader = createGitEngine({
      owner: CONFIG.owner,
      repo: CONFIG.repo,
      branch: CONFIG.branch,
      pat: null,
      cacheRoot: join(fixture.root, 'reader-cache'),
      remoteUrl: fixture.remoteDir,
    })
    await reader.ensureClone()
    assert.ok(reader.readFile(`${dirs.archived}/SOUL.md`))
    assert.ok(reader.readFile(`${dirs.current}/SOUL.md`))
  } finally {
    fixture.cleanup()
  }
})

// ---------------------------------------------------------------- Issue #9: scope, residue, 2A cleanup

const SCOPED_SOUL = '# Scoped\n\nA bot with a scope.\n'
const EMPTY_SCOPE = { schemaVersion: 1, include: [], exclude: [] }

function scopedLocalSeed(files: Record<string, string>): LocalBotSeed {
  return {
    id: 'bot-scoped',
    name: 'Scoped',
    folder: 'scoped',
    agent: 'pi',
    soul: SCOPED_SOUL,
    avatar: null,
    files,
  }
}

async function seedScopedRemote(fixture: Fixture, seed: Partial<RemoteBotSeed> = {}): Promise<string> {
  const engine = seedEngine(fixture)
  await engine.ensureClone()
  const slug = await seedRemoteBot(engine, {
    name: 'Scoped',
    soul: SCOPED_SOUL,
    files: { 'skills/a/SKILL.md': '# a\n' },
    ...seed,
  })
  await engine.commitAndPush('seed scoped bot')
  return slug
}

function scopeStorePath(fixture: Fixture): string {
  return join(fixture.pluginDataDir, 'sync-scope.json')
}

function cleanupAckPath(fixture: Fixture): string {
  return join(fixture.pluginDataDir, 'cleanup-acks.json')
}

test('a local-only scope change defaults to local-to-remote and pushes the rule in the same commit', async () => {
  const fixture = makeFixture([
    scopedLocalSeed({
      'skills/a/SKILL.md': '# a\n',
      'reports/r1.txt': 'r1\n',
      'reports/r2.txt': 'r2\n',
    }),
  ])
  try {
    const slug = await seedScopedRemote(fixture)
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)
    assert.equal(bot.unsyncedCount, 2)
    assert.equal(bot.residueCount, 0)
    assert.equal(bot.localOldCopyCount, 0)

    const initial = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.deepEqual(initial.scope?.summary, {
      defaultInclude: ['skills', 'corpus'],
      include: [],
      exclude: [],
    })
    assert.equal(initial.scope?.diff.changed, false)
    assert.equal(initial.unsynced?.total, 2)
    assert.deepEqual(initial.unsynced?.groups, [
      { path: 'reports', kind: 'dir', fileCount: 2, totalBytes: 6 },
    ])
    assert.equal(initial.residue?.total, 0)

    const saved = await planner.setScope({ identityKey: bot.identityKey, include: ['reports'] })
    assert.deepEqual(saved.scope.include, ['reports'])
    assert.deepEqual(saved.summary.include, ['reports'])
    assert.equal(saved.bots.find((entry) => entry.identityKey === bot.identityKey)?.unsyncedCount, 0)

    const afterScope = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.equal(afterScope.scope?.diff.changed, true)
    assert.equal(afterScope.scope?.diff.conflict, false)
    assert.equal(afterScope.scope?.diff.defaultDirection, 'local-to-remote')
    assert.deepEqual(
      afterScope.files.items.map((item) => `${item.relPath}:${item.change}`),
      ['reports/r1.txt:added-local', 'reports/r2.txt:added-local'],
    )

    const applied = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: {},
      scopeChoices: 'local-to-remote',
    })
    assert.equal(applied.status, 'done', applied.error?.message)
    assert.ok(applied.result?.remotePushedSha, 'a rule change alone triggers a commit and push')

    const check = checkEngine(fixture)
    await check.ensureClone()
    const manifest = JSON.parse(check.readFile(`bots/${slug}/manifest.json`) ?? '{}') as {
      syncScope?: { include?: string[]; exclude?: string[] }
    }
    assert.deepEqual(manifest.syncScope?.include, ['reports'])
    assert.deepEqual(manifest.syncScope?.exclude, [])

    const entry = readScopeEntry(scopeStorePath(fixture), bot.identityKey)
    assert.deepEqual(entry.local.include, ['reports'])
    assert.deepEqual(entry.baseline.include, ['reports'])
    assert.equal(statSync(scopeStorePath(fixture)).mode & 0o777, 0o600, 'the scope store is owner-only')

    const afterRefresh = await planner.refresh(false)
    const nextBot = (afterRefresh.result?.bots ?? []).find((entry) => entry.identityKey === bot.identityKey)
    assert.ok(nextBot)
    const finalOverview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.equal(finalOverview.scope?.diff.changed, false)
    assert.equal(finalOverview.files.total, 2, 'only the two local report files still need a file push')
  } finally {
    fixture.cleanup()
  }
})

test('a remote-only scope change is adopted automatically on refresh', async () => {
  const fixture = makeFixture([
    scopedLocalSeed({
      'skills/a/SKILL.md': '# a\n',
      'reports/r.txt': 'r\n',
    }),
  ])
  try {
    await seedScopedRemote(fixture, {
      syncScope: { schemaVersion: 1, include: ['reports'], exclude: [] },
      files: { 'skills/a/SKILL.md': '# a\n', 'reports/r.txt': 'r\n' },
    })
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)

    const entry = readScopeEntry(scopeStorePath(fixture), bot.identityKey)
    assert.deepEqual(entry.local.include, ['reports'])
    assert.deepEqual(entry.baseline.include, ['reports'])

    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.equal(overview.scope?.diff.changed, false)
    assert.deepEqual(overview.scope?.summary.include, ['reports'])
    assert.equal(overview.unsynced?.total, 0, 'the adopted rule makes reports/ a synced folder')
    assert.equal(overview.files.total, 0, 'identical files mean no diff after adopting the rule')
  } finally {
    fixture.cleanup()
  }
})

test('a two-sided scope conflict defaults to skip and residue.clean refuses until it is resolved', async () => {
  const fixture = makeFixture([
    scopedLocalSeed({
      'skills/a/SKILL.md': '# a\n',
      'reports/old.txt': 'old\n',
    }),
  ])
  try {
    const slug = await seedScopedRemote(fixture, {
      files: { 'skills/a/SKILL.md': '# a\n', 'reports/old.txt': 'old\n' },
    })
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)

    // Establish a baseline both machines agree on.
    await planner.setScope({ identityKey: bot.identityKey, include: ['alpha'] })
    const pushed = await planner.applySelection({
      identityKey: bot.identityKey,
      soulChoices: {},
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: {},
      scopeChoices: 'local-to-remote',
    })
    assert.equal(pushed.status, 'done', pushed.error?.message)

    // The remote side changes the rule independently.
    const remoteWriter = checkEngine(fixture)
    await remoteWriter.ensureClone()
    const manifestPath = `bots/${slug}/manifest.json`
    const manifest = JSON.parse(remoteWriter.readFile(manifestPath) ?? '{}') as Record<string, unknown>
    manifest.syncScope = { schemaVersion: 1, include: ['beta'], exclude: [] }
    remoteWriter.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
    await remoteWriter.commitAndPush('remote rule change')

    // This machine changes it too.
    await planner.setScope({ identityKey: bot.identityKey, include: ['gamma'] })
    await planner.refresh(false)
    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.equal(overview.scope?.diff.changed, true)
    assert.equal(overview.scope?.diff.conflict, true)
    assert.equal(overview.scope?.diff.defaultDirection, 'skip')
    assert.deepEqual(overview.scope?.diff.local.include, ['gamma'])
    assert.deepEqual(overview.scope?.diff.remote.include, ['beta'])
    assert.equal(overview.residue?.total, 1)

    const refused = await planner.cleanResidue({
      identityKey: bot.identityKey,
      paths: ['reports'],
      confirm: true,
    })
    assert.equal(refused.status, 'failed')
    assert.equal(refused.error?.code, 'invalid_params')
    assert.match(refused.error?.message ?? '', /请先解决规则冲突/)
  } finally {
    fixture.cleanup()
  }
})

test('scope.set and residue.include refuse red lines and allow explicitly excluding skills/', async () => {
  const fixture = makeFixture([
    scopedLocalSeed({ 'skills/a/SKILL.md': '# a\n', 'reports/r.txt': 'r\n' }),
  ])
  try {
    await seedScopedRemote(fixture)
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)

    for (const bad of ['MEMORY.md', 'memory/topic.md', '.orca/bot-tools.json', 'SOUL.md', 'avatar.png', '../outside', '/etc/passwd', '.git']) {
      await assert.rejects(
        () => planner.setScope({ identityKey: bot.identityKey, include: [bad] }),
        (error: unknown) => {
          assert.equal((error as { code?: string }).code, 'invalid_params', bad)
          return true
        },
      )
      await assert.rejects(
        () => planner.includeResidue({ identityKey: bot.identityKey, paths: [bad] }),
        (error: unknown) => {
          assert.equal((error as { code?: string }).code, 'invalid_params', bad)
          return true
        },
      )
    }

    const excluded = await planner.setScope({ identityKey: bot.identityKey, exclude: ['skills'] })
    assert.deepEqual(excluded.scope.exclude, ['skills'])
    assert.deepEqual(excluded.summary.defaultInclude, ['skills', 'corpus'])
    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.equal(overview.unsynced?.total, 2, 'skills/a/SKILL.md and reports/r.txt are both unsynced')
    assert.deepEqual(
      overview.unsynced?.groups.map((group) => group.path),
      ['reports', 'skills'],
    )
  } finally {
    fixture.cleanup()
  }
})

test('residue groups aggregate by top-level path and the overview stays under the 512 KiB budget', async () => {
  const longName = (index: number): string => `f${String(index).padStart(4, '0')}-${'x'.repeat(220)}.log`
  const remoteFiles: Record<string, string> = { 'skills/a/SKILL.md': '# a\n' }
  for (let index = 0; index < 2000; index += 1) remoteFiles[longName(index)] = 'x\n'
  remoteFiles['reports/r1.txt'] = 'r1\n'
  remoteFiles['reports/r2.txt'] = 'r2\n'
  const fixture = makeFixture([scopedLocalSeed({ 'skills/a/SKILL.md': '# a\n' })])
  try {
    await seedScopedRemote(fixture, { files: remoteFiles })
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)
    assert.equal(bot.residueCount, 2002)

    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.equal(overview.residue?.total, 2002)
    assert.ok((overview.residue?.groups.length ?? 0) > 0)
    assert.ok((overview.residue?.groups.length ?? 0) < 2002, 'groups are trimmed to fit the budget')
    assert.ok(
      Buffer.byteLength(JSON.stringify(overview)) < 512 * 1024,
      'the trimmed overview stays under the IPC response budget',
    )
    assert.ok(
      overview.residue?.groups.every((group) => group.kind === 'file' && group.fileCount === 1),
      'the trimmed groups keep their aggregate shape',
    )
  } finally {
    fixture.cleanup()
  }
})

test('scope.getUnsyncedPage paginates local unsynced files with a hard limit of 100', async () => {
  const files: Record<string, string> = { 'skills/a/SKILL.md': '# a\n', 'build.log': 'log\n' }
  for (let index = 0; index < 150; index += 1) {
    files[`reports/r${String(index).padStart(3, '0')}.txt`] = `report ${index}\n`
  }
  const fixture = makeFixture([scopedLocalSeed(files)])
  try {
    await seedScopedRemote(fixture)
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)
    assert.equal(bot.unsyncedCount, 151)

    const first = await planner.getUnsyncedPage({
      identityKey: bot.identityKey,
      path: 'reports',
      offset: 0,
      limit: 500,
    })
    assert.equal(first.limit, 100, 'the page limit is clamped to 100')
    assert.equal(first.total, 150)
    assert.equal(first.items.length, 100)
    assert.equal(first.items[0].relPath, 'reports/r000.txt')
    assert.equal(first.items[0].size, Buffer.byteLength('report 0\n'))

    const second = await planner.getUnsyncedPage({
      identityKey: bot.identityKey,
      path: 'reports',
      offset: 100,
      limit: 100,
    })
    assert.equal(second.total, 150)
    assert.equal(second.items.length, 50)
    assert.equal(second.items[49].relPath, 'reports/r149.txt')

    const all = await planner.getUnsyncedPage({ identityKey: bot.identityKey, offset: 0, limit: 10 })
    assert.equal(all.total, 151)
    assert.equal(all.items[0].relPath, 'build.log')

    const missing = await planner.getUnsyncedPage({
      identityKey: bot.identityKey,
      path: 'no-such-dir',
      offset: 0,
      limit: 10,
    })
    assert.equal(missing.total, 0)
    assert.deepEqual(missing.items, [])
  } finally {
    fixture.cleanup()
  }
})

test('residue.clean atomically deletes remote residue, writes manifest.syncScope and cleanup.json, and acks the initiator', async () => {
  const fixture = makeFixture([
    scopedLocalSeed({
      'skills/a/SKILL.md': '# a\n',
      'reports/old1.txt': 'old one\n',
      'reports/old2.txt': 'old two\n',
    }),
  ])
  try {
    const slug = await seedScopedRemote(fixture, {
      files: {
        'skills/a/SKILL.md': '# a\n',
        'reports/old1.txt': 'old one\n',
        'reports/old2.txt': 'old two\n',
      },
    })
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)

    // A local-only rule change (no conflict): the cleanup commit must also publish this scope.
    await planner.setScope({ identityKey: bot.identityKey, exclude: ['corpus/tmp'] })
    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.equal(overview.scope?.diff.defaultDirection, 'local-to-remote')
    assert.equal(overview.residue?.total, 2)
    assert.deepEqual(overview.residue?.groups, [
      { path: 'reports', kind: 'dir', fileCount: 2, totalBytes: 16 },
    ])

    const job = await planner.cleanResidue({
      identityKey: bot.identityKey,
      paths: ['reports'],
      confirm: true,
    })
    assert.equal(job.status, 'done', job.error?.message)
    const result = job.result
    assert.ok(result)
    assert.deepEqual(result.removed, ['reports'])
    assert.ok(result.cleanupIds.reports)
    assert.equal(result.bots.find((entry) => entry.identityKey === bot.identityKey)?.residueCount, 0)

    // Local files are never touched by a cloud cleanup.
    assert.equal(readFileSync(join(fixture.botsRoot, 'scoped', 'reports', 'old1.txt'), 'utf8'), 'old one\n')
    assert.equal(readFileSync(join(fixture.botsRoot, 'scoped', 'reports', 'old2.txt'), 'utf8'), 'old two\n')

    const check = checkEngine(fixture)
    await check.ensureClone()
    assert.equal(check.readFile(`bots/${slug}/files/reports/old1.txt`), null)
    assert.equal(check.readFile(`bots/${slug}/files/reports/old2.txt`), null)
    assert.equal(check.readFile(`bots/${slug}/files/skills/a/SKILL.md`), '# a\n')
    const manifest = JSON.parse(check.readFile(`bots/${slug}/manifest.json`) ?? '{}') as {
      syncScope?: { exclude?: string[] }
    }
    assert.deepEqual(manifest.syncScope?.exclude, ['corpus/tmp'], 'the local rule is published in the same commit')
    const log = parseCleanupLog(check.readFile(`bots/${slug}/cleanup.json`))
    const event = log.events.reports
    assert.ok(event)
    assert.equal(event.cleanupId, result.cleanupIds.reports)
    assert.equal(event.path, 'reports')
    assert.equal(event.fileCount, 2)
    assert.equal(event.totalBytes, 16)
    assert.deepEqual(
      event.files.map((file) => [file.relPath, file.sha256]),
      [
        ['reports/old1.txt', createHash('sha256').update('old one\n').digest('hex')],
        ['reports/old2.txt', createHash('sha256').update('old two\n').digest('hex')],
      ],
    )

    const entry = readScopeEntry(scopeStorePath(fixture), bot.identityKey)
    assert.deepEqual(entry.local.exclude, ['corpus/tmp'])
    assert.deepEqual(entry.baseline.exclude, ['corpus/tmp'])
    assert.equal(readCleanupAck(cleanupAckPath(fixture), bot.identityKey, 'reports'), event.cleanupId)
    assert.equal(statSync(cleanupAckPath(fixture)).mode & 0o777, 0o600)

    const after = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.equal(after.residue?.total, 0)
    assert.equal(after.cleanupPrompts?.length, 0, 'the initiating machine is never prompted about its own cleanup')
  } finally {
    fixture.cleanup()
  }
})

test('a failed residue.clean push rolls back and can be retried successfully', async () => {
  const fixture = makeFixture([
    scopedLocalSeed({ 'skills/a/SKILL.md': '# a\n', 'reports/old.txt': 'old\n' }),
  ])
  try {
    const slug = await seedScopedRemote(fixture, {
      files: { 'skills/a/SKILL.md': '# a\n', 'reports/old.txt': 'old\n' },
    })
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)

    const hook = join(fixture.remoteDir, 'hooks', 'pre-receive')
    rejectPushes(fixture.remoteDir)
    const failed = await planner.cleanResidue({
      identityKey: bot.identityKey,
      paths: ['reports'],
      confirm: true,
    })
    assert.equal(failed.status, 'failed')
    assert.equal(failed.error?.rolledBack, true)
    assert.equal(failed.error?.code, 'push_protection')

    const check = checkEngine(fixture)
    await check.ensureClone()
    assert.ok(check.readFile(`bots/${slug}/files/reports/old.txt`), 'the remote file survives the failed push')
    assert.equal(check.readFile(`bots/${slug}/cleanup.json`), null)
    assert.equal(readCleanupAck(cleanupAckPath(fixture), bot.identityKey, 'reports'), null)
    assert.deepEqual(readScopeEntry(scopeStorePath(fixture), bot.identityKey).baseline.include, [])

    rmSync(hook)
    const retried = await planner.cleanResidue({
      identityKey: bot.identityKey,
      paths: ['reports'],
      confirm: true,
    })
    assert.equal(retried.status, 'done', retried.error?.message)
    assert.deepEqual(retried.result?.removed, ['reports'])

    const after = checkEngine(fixture)
    await after.ensureClone()
    assert.equal(after.readFile(`bots/${slug}/files/reports/old.txt`), null)
    assert.ok(parseCleanupLog(after.readFile(`bots/${slug}/cleanup.json`)).events.reports)
  } finally {
    fixture.cleanup()
  }
})

test('2A prompts grade pure old copies versus local additions or changes, and keepLocal persists', async () => {
  const fixture = makeFixture([
    scopedLocalSeed({
      'skills/a/SKILL.md': '# a\n',
      'reports/old1.txt': 'old one\n',
      'reports/old2.txt': 'old two\n',
    }),
  ])
  try {
    const slug = await seedScopedRemote(fixture, {
      files: {
        'skills/a/SKILL.md': '# a\n',
        'reports/old1.txt': 'old one\n',
        'reports/old2.txt': 'old two\n',
      },
    })
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)

    const job = await planner.cleanResidue({ identityKey: bot.identityKey, paths: ['reports'], confirm: true })
    assert.equal(job.status, 'done', job.error?.message)
    const cleanupId = job.result?.cleanupIds.reports
    assert.ok(cleanupId)

    // Another machine has no local ack yet: it sees the tombstone and compares its local files.
    rmSync(cleanupAckPath(fixture), { force: true })
    await planner.refresh(false)
    const pure = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.equal(pure.cleanupPrompts?.length, 1)
    const purePrompt = pure.cleanupPrompts?.[0]
    assert.ok(purePrompt)
    assert.equal(purePrompt.path, 'reports')
    assert.equal(purePrompt.cleanupId, cleanupId)
    assert.equal(purePrompt.localFileCount, 2)
    assert.equal(purePrompt.newOrModifiedCount, 0)
    assert.equal(purePrompt.safe, true)
    assert.equal(purePrompt.coarse, false)
    assert.equal(
      pure.cleanupPrompts?.some((prompt) => JSON.stringify(prompt).includes('old one')),
      false,
      'prompts never carry file contents',
    )

    // One file changed and one file added locally: the prompt must warn.
    writeFileSync(join(fixture.botsRoot, 'scoped', 'reports', 'old1.txt'), 'changed locally\n')
    writeFileSync(join(fixture.botsRoot, 'scoped', 'reports', 'new.txt'), 'new locally\n')
    const risky = await planner.getDiffOverview({ identityKey: bot.identityKey })
    const riskyPrompt = risky.cleanupPrompts?.[0]
    assert.ok(riskyPrompt)
    assert.equal(riskyPrompt.localFileCount, 3)
    assert.equal(riskyPrompt.newOrModifiedCount, 2)
    assert.equal(riskyPrompt.safe, false)

    const kept = await planner.keepLocalOldCopy({
      identityKey: bot.identityKey,
      path: 'reports',
      cleanupId,
    })
    assert.equal(kept.ok, true)
    assert.equal(readCleanupAck(cleanupAckPath(fixture), bot.identityKey, 'reports'), cleanupId)
    assert.equal((await planner.getDiffOverview({ identityKey: bot.identityKey })).cleanupPrompts?.length, 0)

    // A fresh planner instance reads the same persisted ack.
    const secondPlanner = makePlanner(fixture)
    await secondPlanner.refresh(false)
    assert.equal((await secondPlanner.getDiffOverview({ identityKey: bot.identityKey })).cleanupPrompts?.length, 0)

    // A later cleanup on the remote creates a new cleanupId: the old ack must not suppress it.
    const writer = checkEngine(fixture)
    await writer.ensureClone()
    writer.writeFile(`bots/${slug}/files/reports/old2.txt`, 'old two\n')
    await writer.commitAndPush('put reports back on the remote')
    await planner.refresh(false)
    const secondJob = await planner.cleanResidue({
      identityKey: bot.identityKey,
      paths: ['reports'],
      confirm: true,
    })
    assert.equal(secondJob.status, 'done', secondJob.error?.message)
    const secondCleanupId = secondJob.result?.cleanupIds.reports
    assert.ok(secondCleanupId)
    assert.notEqual(secondCleanupId, cleanupId)

    // Simulate a third machine (no ack for the new event): the prompt returns with the new id.
    rmSync(cleanupAckPath(fixture), { force: true })
    await planner.refresh(false)
    const again = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.equal(again.cleanupPrompts?.length, 1)
    assert.equal(again.cleanupPrompts?.[0].cleanupId, secondCleanupId)

    // Re-adding the path to sync retires the old prompt without needing an ack.
    await planner.includeResidue({ identityKey: bot.identityKey, paths: ['reports'] })
    assert.equal((await planner.getDiffOverview({ identityKey: bot.identityKey })).cleanupPrompts?.length, 0)
    const inScope = await planner.setScope({ identityKey: bot.identityKey, include: ['reports'] })
    assert.deepEqual(inScope.scope.include, ['reports'])
  } finally {
    fixture.cleanup()
  }
})

test('a coarse tombstone prompt is always unsafe and counts every local file as unverifiable', async () => {
  const fixture = makeFixture([
    scopedLocalSeed({ 'skills/a/SKILL.md': '# a\n', 'reports/a.txt': 'a\n', 'reports/b.txt': 'b\n' }),
  ])
  try {
    const slug = await seedScopedRemote(fixture, { files: { 'skills/a/SKILL.md': '# a\n' } })
    const engine = checkEngine(fixture)
    await engine.ensureClone()
    engine.writeFile(
      `bots/${slug}/cleanup.json`,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          events: {
            reports: {
              cleanupId: 'coarse-event',
              cleanedAt: '2026-01-01T00:00:00.000Z',
              path: 'reports',
              fileCount: 2500,
              totalBytes: 1024,
              files: [],
              coarse: true,
            },
          },
        },
        null,
        2,
      )}\n`,
    )
    await engine.commitAndPush('seed coarse tombstone')

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)
    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    const prompt = overview.cleanupPrompts?.[0]
    assert.ok(prompt)
    assert.equal(prompt.coarse, true)
    assert.equal(prompt.safe, false)
    assert.equal(prompt.localFileCount, 2)
    assert.equal(prompt.newOrModifiedCount, 2)
  } finally {
    fixture.cleanup()
  }
})

test('cleanup.cleanLocal deletes a local old copy safely, is idempotent, and refuses unsafe targets', async () => {
  const fixture = makeFixture([
    scopedLocalSeed({
      'skills/a/SKILL.md': '# a\n',
      'reports/old.txt': 'old\n',
      'MEMORY.md': '- fact\n',
    }),
  ])
  try {
    await seedScopedRemote(fixture, {
      files: { 'skills/a/SKILL.md': '# a\n', 'reports/old.txt': 'old\n' },
    })
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)
    const job = await planner.cleanResidue({ identityKey: bot.identityKey, paths: ['reports'], confirm: true })
    assert.equal(job.status, 'done', job.error?.message)
    const cleanupId = job.result?.cleanupIds.reports
    assert.ok(cleanupId)

    // Simulate a second machine with the same local folder but no ack.
    rmSync(cleanupAckPath(fixture), { force: true })
    await planner.refresh(false)
    assert.equal((await planner.getDiffOverview({ identityKey: bot.identityKey })).cleanupPrompts?.length, 1)

    const cleaned = await planner.cleanLocalOldCopy({
      identityKey: bot.identityKey,
      path: 'reports',
      confirm: true,
    })
    assert.equal(cleaned.ok, true)
    assert.equal(cleaned.removed, true)
    assert.equal(cleaned.path, 'reports')
    assert.equal(existsSync(join(fixture.botsRoot, 'scoped', 'reports')), false)
    assert.equal(readCleanupAck(cleanupAckPath(fixture), bot.identityKey, 'reports'), cleanupId)
    assert.equal((await planner.getDiffOverview({ identityKey: bot.identityKey })).cleanupPrompts?.length, 0)

    const idempotent = await planner.cleanLocalOldCopy({
      identityKey: bot.identityKey,
      path: 'reports',
      confirm: true,
    })
    assert.equal(idempotent.ok, true)
    assert.equal(idempotent.removed, false, 'a missing path converges idempotently')

    const outside = join(fixture.root, 'outside-dir')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'keep.txt'), 'keep\n')
    symlinkSync(outside, join(fixture.botsRoot, 'scoped', 'linked-reports'))

    const cases: [string, string][] = [
      ['linked-reports', '符号链接'],
      ['../outside-dir', '合法'],
      ['skills/a/SKILL.md', '同步范围'],
      ['MEMORY.md', '红线'],
    ]
    for (const [path, pattern] of cases) {
      await assert.rejects(
        () => planner.cleanLocalOldCopy({ identityKey: bot.identityKey, path, confirm: true }),
        (error: unknown) => {
          assert.equal((error as { code?: string }).code, 'invalid_params', path)
          assert.match((error as { message?: string }).message ?? '', new RegExp(pattern))
          return true
        },
      )
    }
    await assert.rejects(
      () => planner.cleanLocalOldCopy({ identityKey: bot.identityKey, path: 'reports', confirm: false as never }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'invalid_params')
        return true
      },
    )
    assert.ok(existsSync(join(outside, 'keep.txt')), 'a symlinked target is never followed or deleted')
    assert.ok(existsSync(join(fixture.botsRoot, 'scoped', 'skills/a/SKILL.md')), 'in-scope files are never deleted')
  } finally {
    fixture.cleanup()
  }
})

test('deleting a Bot cleans its scope store and cleanup acks idempotently', async () => {
  const fixture = makeFixture([
    scopedLocalSeed({ 'skills/a/SKILL.md': '# a\n', 'reports/r.txt': 'r\n' }),
  ])
  try {
    await seedScopedRemote(fixture, { files: { 'skills/a/SKILL.md': '# a\n' } })
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)

    await planner.setScope({ identityKey: bot.identityKey, include: ['reports'] })
    await planner.keepLocalOldCopy({ identityKey: bot.identityKey, path: 'reports', cleanupId: 'event-1' })
    assert.deepEqual(readScopeEntry(scopeStorePath(fixture), bot.identityKey).local.include, ['reports'])
    assert.equal(readCleanupAck(cleanupAckPath(fixture), bot.identityKey, 'reports'), 'event-1')

    const deletedRemote = await planner.deleteRemoteBot({
      identityKey: bot.identityKey,
      confirmDeleteRemote: true,
    })
    assert.equal(deletedRemote.status, 'done', deletedRemote.error?.message)
    assert.deepEqual(readScopeEntry(scopeStorePath(fixture), bot.identityKey).local.include, [])
    assert.equal(readCleanupAck(cleanupAckPath(fixture), bot.identityKey, 'reports'), null)

    // Deleting the local Bot (queued pending op) also clears the stores; repeating is harmless.
    await planner.setScope({ identityKey: bot.identityKey, include: ['reports'] })
    await planner.keepLocalOldCopy({ identityKey: bot.identityKey, path: 'reports', cleanupId: 'event-2' })
    const disabled = await planner.setBotEnabled({
      identityKey: bot.identityKey,
      enabled: false,
      confirmDelete: true,
    })
    assert.equal(disabled.ok, true)
    assert.deepEqual(readScopeEntry(scopeStorePath(fixture), bot.identityKey).local.include, [])
    assert.equal(readCleanupAck(cleanupAckPath(fixture), bot.identityKey, 'reports'), null)
  } finally {
    fixture.cleanup()
  }
})

// ---------------------------------------------------------------- fix round 1 regressions

test('a local unpushed exclude classifies remote files in that folder as residue, not a file diff', async () => {
  const fixture = makeFixture([
    scopedLocalSeed({ 'skills/a/SKILL.md': '# a\n', 'corpus/keep.txt': 'keep\n' }),
  ])
  try {
    await seedScopedRemote(fixture, {
      files: { 'skills/a/SKILL.md': '# a\n', 'corpus/keep.txt': 'keep\n' },
    })
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)

    await planner.setScope({ identityKey: bot.identityKey, exclude: ['corpus'] })
    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.equal(overview.scope?.diff.defaultDirection, 'local-to-remote')
    assert.equal(
      overview.files.items.some((item) => item.relPath.startsWith('corpus/')),
      false,
      'a local exclude not yet pushed must not keep the remote folder in the normal file diff',
    )
    assert.equal(overview.residue?.total, 1)
    assert.deepEqual(overview.residue?.groups, [
      { path: 'corpus', kind: 'dir', fileCount: 1, totalBytes: 5 },
    ])
  } finally {
    fixture.cleanup()
  }
})

test('a local unpushed include classifies existing remote files as ordinary diffs with no residue banner', async () => {
  const fixture = makeFixture([
    scopedLocalSeed({ 'skills/a/SKILL.md': '# a\n', 'reports/r1.txt': 'local\n' }),
  ])
  try {
    await seedScopedRemote(fixture, {
      files: {
        'skills/a/SKILL.md': '# a\n',
        'reports/r1.txt': 'remote\n',
        'reports/r2.txt': 'r2\n',
      },
    })
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)
    const before = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.equal(before.residue?.total, 2, 'before the local include, remote reports files are residue')

    await planner.setScope({ identityKey: bot.identityKey, include: ['reports'] })
    const overview = await planner.getDiffOverview({ identityKey: bot.identityKey })
    assert.equal(overview.scope?.diff.defaultDirection, 'local-to-remote')
    assert.equal(overview.residue?.total, 0, 'a local include not yet pushed is not a residue banner')
    assert.deepEqual(overview.residue?.groups, [])
    assert.deepEqual(
      overview.files.items.map((item) => `${item.relPath}:${item.change}`),
      ['reports/r1.txt:modified', 'reports/r2.txt:added-remote'],
    )
  } finally {
    fixture.cleanup()
  }
})

test('cleanup.cleanLocal refuses a parent folder that still contains an included nested path', async () => {
  const fixture = makeFixture([
    scopedLocalSeed({
      'skills/a/SKILL.md': '# a\n',
      'reports/keep/a.txt': 'keep\n',
      'reports/old/b.txt': 'old\n',
    }),
  ])
  try {
    await seedScopedRemote(fixture, { files: { 'skills/a/SKILL.md': '# a\n' } })
    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    const bot = (refreshed.result?.bots ?? []).find((entry) => entry.name === 'Scoped')
    assert.ok(bot)

    await planner.setScope({ identityKey: bot.identityKey, include: ['reports/keep'] })
    await assert.rejects(
      () =>
        planner.cleanLocalOldCopy({
          identityKey: bot.identityKey,
          path: 'reports',
          confirm: true,
        }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'invalid_params')
        assert.match((error as { message?: string }).message ?? '', /同步范围/)
        return true
      },
    )
    assert.ok(
      existsSync(join(fixture.botsRoot, 'scoped', 'reports', 'keep', 'a.txt')),
      'the nested in-scope file survives the refused cleanup',
    )
    assert.ok(existsSync(join(fixture.botsRoot, 'scoped', 'reports', 'old', 'b.txt')))

    await planner.setScope({ identityKey: bot.identityKey, include: [] })
    const cleaned = await planner.cleanLocalOldCopy({
      identityKey: bot.identityKey,
      path: 'reports',
      confirm: true,
    })
    assert.equal(cleaned.ok, true)
    assert.equal(cleaned.removed, true)
    assert.equal(existsSync(join(fixture.botsRoot, 'scoped', 'reports')), false)
  } finally {
    fixture.cleanup()
  }
})

test('concurrent getState calls share one in-flight load', async () => {
  const fixture = makeFixture([
    {
      id: 'bot-singleflight',
      name: 'Singleflight',
      folder: 'singleflight',
      agent: 'pi',
      soul: '# Singleflight\n',
      avatar: null,
      files: { 'skills/a/SKILL.md': 'single flight body\n' },
    },
  ])
  try {
    const planner = makePlanner(fixture)
    const localFile = join(fixture.botsRoot, 'singleflight', 'skills', 'a', 'SKILL.md')
    let opens = 0
    const original = fs.createReadStream
    mock.method(fs, 'createReadStream', (...args: Parameters<typeof fs.createReadStream>) => {
      if (String(args[0]) === localFile) opens += 1
      return original(...args)
    })
    syncBuiltinESMExports()
    try {
      const [a, b, c] = await Promise.all([
        planner.getState(),
        planner.getState(),
        planner.getState(),
      ])
      assert.equal(a, b)
      assert.equal(b, c)
      assert.equal(opens, 1, 'the local skill must be streamed once across three concurrent callers')
    } finally {
      mock.restoreAll()
      syncBuiltinESMExports()
    }
  } finally {
    fixture.cleanup()
  }
})

test('an older loadState finishing after invalidate never overwrites the newer cachedState', async () => {
  const fixture = makeFixture([
    {
      id: 'bot-epoch',
      name: 'Epoch',
      folder: 'epoch',
      agent: 'pi',
      soul: '# Epoch\n',
      avatar: null,
      files: { 'skills/a/SKILL.md': 'version one\n' },
    },
  ])
  let held: PassThrough | null = null
  let blockNext = true
  try {
    const seed = seedEngine(fixture)
    await seed.ensureClone()
    seed.writeFile('seed.txt', 'seed\n')
    await seed.commitAndPush('seed')
    const planner = makePlanner(fixture)
    const localFile = join(fixture.botsRoot, 'epoch', 'skills', 'a', 'SKILL.md')
    let signalStarted!: () => void
    const started = new Promise<void>((resolve) => { signalStarted = resolve })
    const original = fs.createReadStream
    mock.method(fs, 'createReadStream', (...args: Parameters<typeof fs.createReadStream>) => {
      if (blockNext && String(args[0]) === localFile) {
        blockNext = false
        const stream = new PassThrough()
        held = stream
        signalStarted()
        return stream as unknown as ReturnType<typeof fs.createReadStream>
      }
      return original(...args)
    })
    syncBuiltinESMExports()
    try {
      const internal = planner as unknown as {
        getState(clone?: boolean): Promise<Awaited<ReturnType<SyncPlanner['getState']>>>
      }
      const oldLoad = internal.getState(false)
      await started
      writeFileSync(localFile, 'version two\n')
      const refreshed = await planner.refresh(false)
      assert.equal(refreshed.status, 'done', JSON.stringify(refreshed.error))
      held?.end(Buffer.from('version one\n'))
      await oldLoad

      const expectedSha = createHash('sha256').update('version two\n').digest('hex')
      const after = await internal.getState(false)
      const skill = after.pairs
        .flatMap((pair) => pair.local?.files ?? [])
        .find((file) => file.relPath === 'skills/a/SKILL.md')
      assert.equal(skill?.sha256, expectedSha, 'stale in-flight state must not repopulate cachedState')
    } finally {
      held?.destroy()
      mock.restoreAll()
      syncBuiltinESMExports()
    }
  } finally {
    fixture.cleanup()
  }
})

test('read-only diff queries still clone on first open when no repo cache exists', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    await seedRemote(fixture)
    const planner = makePlanner(fixture, 'http://127.0.0.1:5555')
    const writerKey = computeBotIdentity('Writer', baseLocalBots()[1].soul).identityKey
    const overview = await planner.getDiffOverview({ identityKey: writerKey })
    assert.equal(overview.name, 'Writer')
    assert.ok(overview.soul.totalHunks > 0, 'an uncloned read-only diff must clone before scanning remote state')
  } finally {
    fixture.cleanup()
  }
})

test('readRemoteBots rejects symlinked Bot directories as well as symlinked files', async () => {
  const fixture = makeFixture([
    {
      id: 'bot-symlink',
      name: 'Solo',
      folder: 'solo',
      agent: 'pi',
      soul: '# Solo\n',
      avatar: null,
      files: { 'skills/solo/SKILL.md': 'local skill\n' },
    },
  ])
  try {
    const engine = seedEngine(fixture)
    await engine.ensureClone()
    const slug = await seedRemoteBot(engine, {
      name: 'Solo',
      soul: '# Solo\n',
      files: { 'skills/solo/SKILL.md': 'remote skill\n' },
    })
    await engine.commitAndPush('seed solo')
    symlinkSync(slug, join(engine.cacheDir, 'bots', 'linked-solo'))
    await engine.commitAndPush('add symlinked bot dir')

    const planner = makePlanner(fixture)
    const refreshed = await planner.refresh(false)
    assert.equal(refreshed.status, 'done')
    assert.equal(refreshed.result?.bots.length, 1, 'a symlinked remote Bot directory must not be listed')
    assert.notEqual(refreshed.result?.bots[0]?.status, 'duplicate')
  } finally {
    fixture.cleanup()
  }
})

test('uncloned getState(false) in flight does not let getState(true) skip ensureClone', async () => {
  const fixture = makeFixture(baseLocalBots())
  let held: PassThrough | null = null
  try {
    await seedRemote(fixture)
    const planner = makePlanner(fixture)
    const localFile = join(fixture.botsRoot, 'writer', 'skills', 'writing', 'SKILL.md')
    let signalStarted!: () => void
    const started = new Promise<void>((resolve) => { signalStarted = resolve })
    let blockNext = true
    const original = fs.createReadStream
    mock.method(fs, 'createReadStream', (...args: Parameters<typeof fs.createReadStream>) => {
      if (blockNext && String(args[0]) === localFile) {
        blockNext = false
        const stream = new PassThrough()
        held = stream
        signalStarted()
        return stream as unknown as ReturnType<typeof fs.createReadStream>
      }
      return original(...args)
    })
    syncBuiltinESMExports()
    try {
      const internal = planner as unknown as {
        getState(clone?: boolean): Promise<Awaited<ReturnType<SyncPlanner['getState']>>>
      }
      const oldLoad = internal.getState(false)
      await started
      const cloned = await planner.getState()
      const writerKey = computeBotIdentity('Writer', WRITER_LOCAL_SOUL).identityKey
      assert.ok(
        cloned.pairs.find((pair) => pair.identityKey === writerKey)?.remote,
        'the concurrent clone-required caller must rebuild with remote state',
      )
      const probe = createGitEngine({
        owner: 'example',
        repo: 'bots',
        branch: 'main',
        pat: null,
        cacheRoot: join(fixture.root, 'planner-cache'),
        remoteUrl: fixture.remoteDir,
      })
      assert.equal(existsSync(join(probe.cacheDir, '.git')), true)

      held?.end(Buffer.from('# writing\n\nLocal skill text.\n'))
      await oldLoad
      const after = await internal.getState(false)
      assert.ok(
        after.pairs.find((pair) => pair.identityKey === writerKey)?.remote,
        'the stale non-clone load must not overwrite the cloned cache',
      )
    } finally {
      held?.destroy()
      mock.restoreAll()
      syncBuiltinESMExports()
    }
  } finally {
    fixture.cleanup()
  }
})

test('uncloned getState(false) in flight does not let getDiffOverview skip ensureClone', async () => {
  const fixture = makeFixture(baseLocalBots())
  let held: PassThrough | null = null
  try {
    await seedRemote(fixture)
    const planner = makePlanner(fixture, 'http://127.0.0.1:5555')
    const localFile = join(fixture.botsRoot, 'writer', 'skills', 'writing', 'SKILL.md')
    let signalStarted!: () => void
    const started = new Promise<void>((resolve) => { signalStarted = resolve })
    let blockNext = true
    const original = fs.createReadStream
    mock.method(fs, 'createReadStream', (...args: Parameters<typeof fs.createReadStream>) => {
      if (blockNext && String(args[0]) === localFile) {
        blockNext = false
        const stream = new PassThrough()
        held = stream
        signalStarted()
        return stream as unknown as ReturnType<typeof fs.createReadStream>
      }
      return original(...args)
    })
    syncBuiltinESMExports()
    try {
      const internal = planner as unknown as {
        getState(clone?: boolean): Promise<Awaited<ReturnType<SyncPlanner['getState']>>>
      }
      const oldLoad = internal.getState(false)
      await started
      const writerKey = computeBotIdentity('Writer', WRITER_LOCAL_SOUL).identityKey
      const overview = await planner.getDiffOverview({ identityKey: writerKey })
      assert.ok(overview.soul.totalHunks > 0, 'getDiffOverview must clone rather than reuse an uncloned in-flight load')
      const probe = createGitEngine({
        owner: 'example',
        repo: 'bots',
        branch: 'main',
        pat: null,
        cacheRoot: join(fixture.root, 'planner-cache'),
        remoteUrl: fixture.remoteDir,
      })
      assert.equal(existsSync(join(probe.cacheDir, '.git')), true)
      held?.end(Buffer.from('# writing\n\nLocal skill text.\n'))
      await oldLoad
    } finally {
      held?.destroy()
      mock.restoreAll()
      syncBuiltinESMExports()
    }
  } finally {
    fixture.cleanup()
  }
})

test('a rejected getState load clears inFlightLoad so the next call retries', async () => {
  const fixture = makeFixture([
    {
      id: 'bot-retry',
      name: 'Retry',
      folder: 'retry',
      agent: 'pi',
      soul: '# Retry\n',
      avatar: null,
    },
  ])
  try {
    let failPat = true
    const planner = createSyncPlanner({
      botsRoot: fixture.botsRoot,
      dbPath: fixture.dbPath,
      profileDir: fixture.profileDir,
      pluginDataDir: fixture.pluginDataDir,
      cacheRoot: join(fixture.root, 'planner-cache'),
      readConfig: () => CONFIG,
      getPat: async () => {
        if (failPat) {
          failPat = false
          throw new Error('pat store unavailable')
        }
        return null
      },
      remoteUrl: fixture.remoteDir,
      magpie: async () => ({ found: false, baseUrl: null, source: 'none' as const }),
      platform: 'linux',
      skipRelaunch: true,
    })
    await assert.rejects(() => planner.getState(), /pat store unavailable/)
    const state = await planner.getState()
    assert.equal(state.pairs.length, 1)
    assert.equal(state.pairs[0]?.local?.name, 'Retry')
  } finally {
    fixture.cleanup()
  }
})

test('read-only getDiffOverview with an existing .git never re-runs ensureClone', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    await seedRemote(fixture)
    const plannerCacheRoot = join(fixture.root, 'planner-cache')
    const seed = createGitEngine({
      owner: 'example',
      repo: 'bots',
      branch: 'main',
      pat: null,
      cacheRoot: plannerCacheRoot,
      remoteUrl: fixture.remoteDir,
    })
    await seed.ensureClone()
    await seedRemoteBot(seed, {
      name: 'Writer',
      soul: WRITER_REMOTE_SOUL,
      avatar: { kind: 'mascot', value: 'mascot:A1', color: null, outfit: null, revision: 1 },
    })
    await seed.commitAndPush('seed writer')
    rmSync(join(seed.cacheDir, '.gitignore'), { force: true })
    rmSync(join(seed.cacheDir, '.gitattributes'), { force: true })

    const planner = makePlanner(fixture, 'http://127.0.0.1:5555')
    const writerKey = computeBotIdentity('Writer', WRITER_LOCAL_SOUL).identityKey
    const overview = await planner.getDiffOverview({ identityKey: writerKey })
    assert.ok(overview.soul.totalHunks > 0)
    assert.equal(existsSync(join(seed.cacheDir, '.gitignore')), false, 'read-only overview must not call ensureClone')
    assert.equal(existsSync(join(seed.cacheDir, '.gitattributes')), false, 'read-only overview must not call ensureClone')
  } finally {
    fixture.cleanup()
  }
})

test('single-file remote-to-local pull keeps untouched local hash cache entries and refreshes the changed one', async () => {
  const fixture = makeFixture([
    {
      id: 'bot-cache-pull',
      name: 'CachePull',
      folder: 'cachepull',
      agent: 'pi',
      soul: '# CachePull\n',
      avatar: null,
      files: {
        'skills/changed/SKILL.md': 'local skill v1\n',
        'skills/stable/SKILL.md': 'stable skill body\n',
      },
    },
  ])
  try {
    const seed = seedEngine(fixture)
    await seed.ensureClone()
    await seedRemoteBot(seed, {
      name: 'CachePull',
      soul: '# CachePull\n',
      files: {
        'skills/changed/SKILL.md': 'remote skill v2\n',
        'skills/stable/SKILL.md': 'stable skill body\n',
      },
    })
    await seed.commitAndPush('seed cache pull')

    const changedLocal = join(fixture.botsRoot, 'cachepull', 'skills', 'changed', 'SKILL.md')
    const stableLocal = join(fixture.botsRoot, 'cachepull', 'skills', 'stable', 'SKILL.md')
    await hashFile(changedLocal)
    await hashFile(stableLocal)

    let stableStreams = 0
    let changedStreams = 0
    const original = fs.createReadStream
    mock.method(fs, 'createReadStream', (...args: Parameters<typeof fs.createReadStream>) => {
      const target = String(args[0])
      if (target === stableLocal) stableStreams += 1
      if (target === changedLocal) changedStreams += 1
      return original(...args)
    })
    syncBuiltinESMExports()
    try {
      const planner = makePlanner(fixture)
      const bot = { identityKey: computeBotIdentity('CachePull', '# CachePull\n').identityKey }
      const pulled = await planner.applySelection({
        identityKey: bot.identityKey,
        soulChoices: {},
        fileChoices: { 'skills/changed/SKILL.md': 'remote-to-local' },
        metaChoices: SKIP_META,
        avatarChoice: 'skip',
        mcpChoices: {},
      })
      assert.equal(pulled.status, 'done', JSON.stringify(pulled.error))
      assert.equal(readFileSync(changedLocal, 'utf8'), 'remote skill v2\n')
      await hashFile(stableLocal)
      assert.equal(stableStreams, 0, 'an untouched local file must keep its cached digest')

      const changedDigest = await hashFile(changedLocal)
      assert.equal(changedDigest.sha256, createHash('sha256').update('remote skill v2\n').digest('hex'))
      const changedAfterRefresh = changedStreams
      await hashFile(changedLocal)
      assert.equal(changedStreams, changedAfterRefresh, 'the refreshed digest for the changed file is cached')
    } finally {
      mock.restoreAll()
      syncBuiltinESMExports()
    }
  } finally {
    fixture.cleanup()
  }
})
