import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createGitEngine, type GitEngine } from '../src/core/git-engine.ts'
import { computeBotIdentity, deriveRemoteSlug } from '../src/core/identity.ts'
import { LARGE_TEXT_THRESHOLD } from '../src/core/filter.ts'
import { computeContentHash } from '../src/core/local-store.ts'
import { loadQueue } from '../src/core/pending-queue.ts'
import { createSyncPlanner, type SyncPlanner } from '../src/core/sync-planner.ts'
import type { SyncConfig } from '../src/shared/types.ts'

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

test('the catalog merges by identity and keeps same-name Bots apart', async () => {
  const fixture = makeFixture(baseLocalBots())
  try {
    const slugs = await seedRemote(fixture)
    const planner = makePlanner(fixture)
    const job = await planner.refresh(false)
    assert.equal(job.status, 'done')
    const bots = job.result?.bots ?? []
    assert.equal(bots.length, 4, 'Reviewer, the second Reviewer, Writer and the remote-only Ghost')

    const reviewers = bots.filter((bot) => bot.name === 'Reviewer')
    assert.equal(reviewers.length, 2)
    const primary = reviewers.find((bot) => bot.description === 'Reviews pull requests for correctness.')
    assert.ok(primary)
    assert.equal(primary.presence, 'both')
    assert.equal(primary.remoteSlug, slugs.reviewer)
    assert.equal(primary.status, 'synced')

    const secondary = reviewers.find((bot) => bot.description === 'Writes release notes.')
    assert.ok(secondary)
    assert.equal(secondary.presence, 'both')
    assert.equal(secondary.remoteSlug, slugs.reviewerAlt)
    assert.notEqual(secondary.identityKey, primary.identityKey)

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
    assert.equal(overview.soul.hunks[0].touchesIdentityParagraph, false)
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

test('MCP headers, env and credential reach the repository in plain text and come back from it', async () => {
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
    assert.deepEqual(repoServer.credential, localCredential)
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
    assert.deepEqual(restored?.credential, localCredential)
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

test('an identity change needs an explicit confirmation', async () => {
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
    const identityHunk = overview.soul.hunks.find((entry) => entry.touchesIdentityParagraph)
    assert.ok(identityHunk, 'the line-wrap difference sits in the first paragraph')

    const refused = await planner.applySelection({
      identityKey: wrap.identityKey,
      soulChoices: { [identityHunk.id]: 'remote-to-local' },
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: {},
    })
    assert.equal(refused.status, 'failed')
    assert.equal(refused.error?.code, 'invalid_params')
    assert.match(refused.error?.message ?? '', /一句话定位/)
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

test('a first-paragraph local-to-remote selection renames the remote directory with git mv', async () => {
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
    const hunk = overview.soul.hunks.find((entry) => entry.touchesIdentityParagraph)
    assert.ok(hunk, 'the line-wrap difference sits in the first paragraph')

    const applied = await planner.applySelection({
      identityKey: wrap.identityKey,
      soulChoices: { [hunk.id]: 'local-to-remote' },
      fileChoices: {},
      metaChoices: SKIP_META,
      avatarChoice: 'skip',
      mcpChoices: {},
      confirmIdentityChange: true,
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
    assert.equal(extras.bots.length, 3)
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
