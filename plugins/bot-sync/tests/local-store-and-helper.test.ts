import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import {
  computeContentHash,
  readBaselineCas,
  readLocalSnapshot,
  stagePendingCreate,
  writeHotLayer,
} from '../src/core/local-store.ts'
import {
  buildTargetBaselines,
  deriveRelaunchTarget,
  detectHelperRunner,
  enqueueOp,
  extractSyncFields,
  launchSafeRestartHelper,
  loadQueue,
  saveQueue,
  type ApplyJob,
} from '../src/core/pending-queue.ts'
import { computeIdentityKey } from '../src/core/identity.ts'
import type { PendingOp } from '../src/shared/types.ts'
import {
  applyAvatarPatch,
  applyMetaPatch,
  botFromCreateOp,
  buildRelaunchEnv,
  extractSyncFields as extractSyncFieldsFromHelper,
  findTargetConflict,
  quitOrca,
  relaunch,
  safeRelaunchTarget,
  sanitizeBotName,
} from '../src/helper/apply-helper.mjs'

const HELPER = fileURLToPath(new URL('../src/helper/apply-helper.mjs', import.meta.url))

const BOTS = [
  {
    id: 'bot-alpha',
    name: 'Alpha',
    hostId: 'local',
    folder: 'alpha-bot',
    folderWorkspaceId: 'ws-alpha',
    agent: 'pi',
    avatar: 'mascot:R3',
    avatarRevision: 2,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'chat-alpha',
    itemsSeen: 42,
    lookAround: { on: false, every: 'every-4h', weekdaysOnly: true, focus: '', since: 1234 },
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 'bot-beta',
    name: 'Beta',
    hostId: 'local',
    folder: 'beta-bot',
    folderWorkspaceId: 'ws-beta',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'chat-beta',
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 'bot-gamma',
    name: 'Gamma',
    hostId: 'local',
    folder: 'gamma-bot',
    folderWorkspaceId: 'ws-gamma',
    agent: 'pi',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'chat-gamma',
    createdAt: 1,
    updatedAt: 1,
  },
]

const FOLDER_WORKSPACES = BOTS.map((bot) => ({
  id: bot.folderWorkspaceId,
  projectGroupId: 'group-bots',
  name: bot.name,
  folderPath: '',
  connectionId: null,
  creatorProvenance: { kind: 'host' },
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 1,
  createdWithAgent: bot.agent,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1,
}))

interface Fixture {
  root: string
  botsRoot: string
  profileDir: string
  dbPath: string
  pluginDataDir: string
  queuePath: string
  resultPath: string
  cleanup: () => void
}

function makeFixture(settings?: unknown): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-helper-'))
  const botsRoot = join(root, 'bots')
  const profileDir = join(root, 'profiles', 'local-default')
  const pluginDataDir = join(root, 'plugins-data', 'test.bot-sync')
  mkdirSync(botsRoot, { recursive: true })
  mkdirSync(profileDir, { recursive: true })
  mkdirSync(pluginDataDir, { recursive: true })
  const dbPath = join(profileDir, 'profile-state.db')

  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('create table profile_state_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)')
  db.exec(
    'create table profile_state_documents (domain TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL, domain_version INTEGER NOT NULL, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, content_hash TEXT NOT NULL)',
  )
  const insertMeta = db.prepare('insert into profile_state_meta (key, value) values (?, ?)')
  insertMeta.run('profile_id', 'local-default')
  insertMeta.run('revision', '100')
  const insertDomain = db.prepare(
    'insert into profile_state_documents (domain, payload, domain_version, revision, updated_at, content_hash) values (?, ?, ?, ?, ?, ?)',
  )
  let revision = 100
  const write = (domain: string, payload: unknown): void => {
    revision += 1
    const text = JSON.stringify(payload)
    insertDomain.run(domain, text, 1, revision, Date.now(), computeContentHash(text))
  }
  write('projectGroups', [
    {
      id: 'group-bots',
      name: 'Bots',
      parentPath: botsRoot,
      connectionId: null,
      parentGroupId: null,
      createdFrom: 'manual',
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 1,
      updatedAt: 1,
    },
  ])
  write(
    'bots',
    BOTS,
  )
  write(
    'folderWorkspaces',
    FOLDER_WORKSPACES.map((workspace) => ({
      ...workspace,
      folderPath: join(botsRoot, BOTS.find((bot) => bot.folderWorkspaceId === workspace.id)?.folder ?? ''),
    })),
  )
  if (settings !== undefined) write('settings', settings)
  db.prepare("update profile_state_meta set value = ? where key = 'revision'").run(String(revision))
  db.close()

  for (const bot of BOTS) {
    const dir = join(botsRoot, bot.folder)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'SOUL.md'), `# ${bot.name}\n\n${bot.name} does a thing.\n`)
    writeFileSync(join(dir, 'bot.json'), `${JSON.stringify({ id: bot.id, name: bot.name }, null, 2)}\n`)
  }

  return {
    root,
    botsRoot,
    profileDir,
    dbPath,
    pluginDataDir,
    queuePath: join(pluginDataDir, 'pending-ops.json'),
    resultPath: join(pluginDataDir, 'last-apply-result.json'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

async function runHelper(jobPath: string): Promise<{ code: number; stderr: string }> {
  return await new Promise((resolvePromise, reject) => {
    execFile(process.execPath, [HELPER, jobPath], { timeout: 60_000 }, (error, _stdout, stderr) => {
      if (error && typeof error.code === 'string') {
        reject(new Error(`${error.message}\n${stderr}`))
        return
      }
      resolvePromise({ code: typeof error?.code === 'number' ? error.code : 0, stderr })
    })
  })
}

function buildOps(): PendingOp[] {
  return [
    {
      id: 'op-create',
      kind: 'create-bot',
      identityKey: 'a'.repeat(64),
      botName: 'Delta',
      targetFolder: 'delta-bot',
      summary: '创建 Delta',
      createdAt: Date.now(),
      fullCreateSpec: {
        meta: { agent: 'pi', itemsStale: 'never' },
        avatar: { kind: 'mascot', value: 'mascot:A1', color: '#b5e3d8', outfit: null, revision: 1 },
      },
    },
    {
      id: 'op-update',
      kind: 'update-bot',
      identityKey: 'b'.repeat(64),
      botName: 'Alpha',
      botId: 'bot-alpha',
      targetFolder: 'alpha-bot',
      summary: '更新 Alpha',
      createdAt: Date.now(),
      metaPatch: { agent: 'codex' },
      avatarPatch: { kind: 'mascot', value: 'mascot:S2', color: '#f4c4cf', outfit: 'detective', revision: 3 },
    },
    {
      id: 'op-delete',
      kind: 'delete-bot',
      identityKey: 'c'.repeat(64),
      botName: 'Gamma',
      botId: 'bot-gamma',
      folderWorkspaceId: 'ws-gamma',
      targetFolder: 'gamma-bot',
      summary: '删除 Gamma',
      createdAt: Date.now(),
    },
  ]
}

function writeJob(fixture: Fixture, orcaMainPid: number, overrides: Partial<ApplyJob> = {}): string {
  const snapshot = readLocalSnapshot(fixture.dbPath)
  const job: ApplyJob = {
    schemaVersion: 1,
    jobId: `job-${Math.random().toString(16).slice(2, 10)}`,
    platform: 'linux',
    orcaMainPid,
    relaunchTarget: join(fixture.root, 'Orca-never-launched'),
    profileDir: fixture.profileDir,
    dbPath: fixture.dbPath,
    botsRoot: fixture.botsRoot,
    pendingQueuePath: fixture.queuePath,
    resultPath: fixture.resultPath,
    logPath: join(fixture.pluginDataDir, 'logs', 'apply.log'),
    casBaseline: readBaselineCas(snapshot),
    ops: buildOps(),
    skipRelaunch: true,
    ...overrides,
  }
  const jobPath = join(fixture.pluginDataDir, 'apply-job.json')
  writeFileSync(jobPath, JSON.stringify(job, null, 2))
  return jobPath
}

async function spawnDummyOrca(): Promise<{ pid: number; exited: Promise<void> }> {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  const exited = new Promise<void>((resolvePromise) => child.on('exit', () => resolvePromise()))
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 150))
  return { pid: child.pid ?? 0, exited }
}

/**
 * A whole-domain rewrite the way Orca or a person outside bot-sync would leave it: new revision, new
 * content hash, and a bumped `meta.revision`.
 */
function rewriteDomain(
  fixture: Fixture,
  domain: string,
  mutate: (rows: Record<string, unknown>[]) => void,
): void {
  const db = new DatabaseSync(fixture.dbPath)
  try {
    const row = db
      .prepare('select payload, revision from profile_state_documents where domain = ?')
      .get(domain) as { payload: string; revision: number }
    const rows = JSON.parse(row.payload) as Record<string, unknown>[]
    mutate(rows)
    const payload = JSON.stringify(rows)
    db.prepare(
      'update profile_state_documents set payload = ?, revision = ?, content_hash = ?, updated_at = ? where domain = ?',
    ).run(payload, row.revision + 1, sha256(payload), Date.now(), domain)
    const meta = db.prepare("select value from profile_state_meta where key = 'revision'").get() as {
      value: string
    }
    db.prepare("update profile_state_meta set value = ? where key = 'revision'").run(
      String(Number(meta.value) + 1),
    )
  } finally {
    db.close()
  }
}

/**
 * Orca flushes its debounced `folderWorkspaces` queue while it shuts down: an unrelated workspace
 * gets a new `lastActivityAt` / `isUnread`, and both revisions plus the hash move with it.
 */
function flushUnrelatedWorkspace(fixture: Fixture, workspaceId = 'ws-beta'): void {
  rewriteDomain(fixture, 'folderWorkspaces', (rows) => {
    const target = rows.find((entry) => entry.id === workspaceId)
    assert.ok(target, `the fixture has a ${workspaceId} workspace`)
    target.lastActivityAt = 9_000_001
    target.isUnread = true
  })
}

/** An edit made outside bot-sync, which a semantic CAS must still refuse. */
function editBotOutsideBotSync(
  fixture: Fixture,
  botId: string,
  mutate: (bot: Record<string, unknown>) => void,
): void {
  rewriteDomain(fixture, 'bots', (rows) => {
    const target = rows.find((bot) => bot.id === botId)
    assert.ok(target, `the fixture has a ${botId} Bot`)
    mutate(target)
  })
}

test('readLocalSnapshot and readBaselineCas read Orca schema rows', () => {
  const fixture = makeFixture()
  try {
    const snapshot = readLocalSnapshot(fixture.dbPath)
    assert.equal(snapshot.bots.length, 3)
    assert.equal(snapshot.folderWorkspaces.length, 3)
    assert.equal(snapshot.projectGroups.length, 1)
    assert.equal(snapshot.bots[0].chatSessionId, 'chat-alpha')
    assert.equal(snapshot.metaRevision, 103)
    assert.equal(snapshot.domains.bots.contentHash, sha256(snapshot.domains.bots.payload))

    const cas = readBaselineCas(snapshot)
    assert.equal(cas.metaRevision, 103)
    assert.equal(cas.bots.revision, snapshot.domains.bots.revision)
    assert.equal(cas.bots.contentHash, snapshot.domains.bots.contentHash)
    assert.equal(cas.folderWorkspaces.revision, snapshot.domains.folderWorkspaces.revision)
  } finally {
    fixture.cleanup()
  }
})

test('writeHotLayer writes files atomically and stagePendingCreate marks the folder', () => {
  const fixture = makeFixture()
  try {
    const botDir = join(fixture.botsRoot, 'alpha-bot')
    writeHotLayer(botDir, {
      'SOUL.md': '# Alpha\n\nRewritten.\n',
      'skills/review/SKILL.md': '# review\n',
      'corpus/blob.bin': Buffer.from([0, 1, 2]),
    })
    assert.equal(readFileSync(join(botDir, 'SOUL.md'), 'utf8'), '# Alpha\n\nRewritten.\n')
    assert.equal(readFileSync(join(botDir, 'skills/review/SKILL.md'), 'utf8'), '# review\n')
    assert.deepEqual([...readFileSync(join(botDir, 'corpus/blob.bin'))], [0, 1, 2])
    assert.ok(!existsSync(join(botDir, 'SOUL.md.bot-sync.tmp')))

    const staged = join(fixture.botsRoot, 'delta-bot')
    stagePendingCreate(staged, 'Delta')
    assert.ok(existsSync(join(staged, '.bot-sync-pending-create')))
  } finally {
    fixture.cleanup()
  }
})

test('the helper applies create, update and delete in one transaction', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const stagedDelta = join(fixture.botsRoot, 'delta-bot')
    stagePendingCreate(stagedDelta, 'Delta')
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops: buildOps() })
    for (const epoch of [1, 2, 3, 4, 5, 6, 7]) {
      writeFileSync(
        join(fixture.profileDir, `profile-state.db.backup.${1_000_000_000_000 + epoch}-bot-sync-old${epoch}.db`),
        'x',
      )
    }

    const jobPath = writeJob(fixture, orca.pid)
    await runHelper(jobPath)
    await orca.exited

    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as {
      status: string
      appliedCount: number
      appliedSummaries: string[]
      backupPath?: string
    }
    assert.equal(result.status, 'succeeded')
    assert.equal(result.appliedCount, 3)
    assert.equal(result.appliedSummaries.length, 3)

    assert.ok(result.backupPath && existsSync(result.backupPath))
    const backup = new DatabaseSync(result.backupPath, { readOnly: true })
    try {
      assert.equal(
        (backup.prepare('pragma journal_mode').get() as { journal_mode: string }).journal_mode,
        'delete',
        'a backup is only self-contained once it is not in WAL mode',
      )
      const verdict = backup.prepare('pragma integrity_check').get() as Record<string, string>
      assert.equal(Object.values(verdict)[0], 'ok')
    } finally {
      backup.close()
    }
    const backups = readdirSync(fixture.profileDir).filter(
      (name) => name.includes('-bot-sync-') && name.startsWith('profile-state.db.backup.'),
    )
    assert.equal(backups.length, 5, 'only the five newest bot-sync backups are kept')

    const snapshot = readLocalSnapshot(fixture.dbPath)
    const bots = snapshot.bots
    assert.equal(bots.length, 3)
    assert.equal(bots.some((bot) => bot.id === 'bot-gamma'), false, 'the deleted Bot is gone')
    const alpha = bots.find((bot) => bot.id === 'bot-alpha')
    assert.ok(alpha)
    assert.equal(alpha.agent, 'codex')
    assert.equal(alpha.avatar, 'mascot:S2')
    assert.equal(alpha.avatarColor, '#f4c4cf')
    assert.equal(alpha.avatarOutfit, 'detective')
    assert.equal(alpha.avatarRevision, 3)
    assert.equal(alpha.chatSessionId, 'chat-alpha', 'local-only fields are preserved')
    assert.equal(alpha.itemsSeen, 42)
    assert.equal((alpha.lookAround as { since: number }).since, 1234)

    const delta = bots.find((bot) => bot.name === 'Delta')
    assert.ok(delta)
    assert.equal(delta.folder, 'delta-bot')
    assert.equal(delta.hostId, 'local')
    assert.match(delta.folder, /^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    assert.equal(delta.avatar, 'mascot:A1')
    assert.equal(delta.itemsStale, 'never')
    const deltaWorkspace = snapshot.folderWorkspaces.find((entry) => entry.id === delta.folderWorkspaceId)
    assert.ok(deltaWorkspace, 'a created Bot always gets a folder workspace')
    assert.equal(deltaWorkspace.folderPath, join(fixture.botsRoot, 'delta-bot'))
    assert.equal(deltaWorkspace.projectGroupId, 'group-bots')

    assert.equal(
      snapshot.folderWorkspaces.some((entry) => entry.id === 'ws-gamma'),
      false,
      'the deleted Bot folder workspace is gone',
    )

    const group = snapshot.projectGroups.find((entry) => entry.name === 'Bots')
    assert.ok(group)
    assert.equal(group.parentPath, fixture.botsRoot)

    assert.ok(snapshot.metaRevision > 103)
    for (const domain of ['bots', 'folderWorkspaces', 'projectGroups']) {
      const row = snapshot.domains[domain]
      assert.ok(row)
      assert.equal(row.contentHash, sha256(row.payload), `${domain} keeps sha256(utf8(payload))`)
      assert.ok(row.revision >= 1 && row.revision <= snapshot.metaRevision)
    }

    assert.equal(existsSync(join(stagedDelta, '.bot-sync-pending-create')), false)
    assert.equal(existsSync(join(fixture.botsRoot, 'gamma-bot')), false, 'the deleted Bot folder is removed')
    assert.equal(existsSync(fixture.queuePath), false, 'the queue is cleared after a successful apply')
    assert.deepEqual(loadQueue(fixture.queuePath).ops, [])
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('an upload avatar patch keeps profile-state.db, avatar.png and bot.json in sync', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const botDir = join(fixture.botsRoot, 'alpha-bot')
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    writeFileSync(join(botDir, 'avatar.png'), png)
    const uploadValue = `upload:${createHash('sha256').update(png).digest('hex').slice(0, 16)}`
    writeFileSync(
      join(botDir, 'bot.json'),
      `${JSON.stringify(
        { id: 'bot-alpha', name: 'Alpha', specialty: '写代码', pinned: true, avatar: 'mascot:R3', avatarRevision: 2 },
        null,
        2,
      )}\n`,
    )

    const op: PendingOp = {
      id: 'op-avatar-upload',
      kind: 'update-bot',
      identityKey: 'b'.repeat(64),
      botName: 'Alpha',
      botId: 'bot-alpha',
      targetFolder: 'alpha-bot',
      summary: '更新 Alpha 头像',
      createdAt: Date.now(),
      avatarPatch: { value: uploadValue },
    }
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops: [op] })
    const jobPath = writeJob(fixture, orca.pid, { ops: [op] })

    await runHelper(jobPath)
    await orca.exited

    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as { status: string }
    assert.equal(result.status, 'succeeded')

    const alpha = readLocalSnapshot(fixture.dbPath).bots.find((bot) => bot.id === 'bot-alpha')
    assert.ok(alpha)
    assert.equal(alpha.avatar, uploadValue, 'the database carries the upload avatar')
    assert.equal(alpha.avatarRevision, 3, 'the avatar revision is bumped once')

    const onDisk = JSON.parse(readFileSync(join(botDir, 'bot.json'), 'utf8')) as Record<string, unknown>
    assert.equal(onDisk.avatar, uploadValue, 'bot.json mirrors the database avatar')
    assert.equal(onDisk.avatarRevision, 3, 'bot.json mirrors the database avatarRevision')
    assert.equal(onDisk.id, 'bot-alpha', 'the id is preserved')
    assert.equal(onDisk.name, 'Alpha', 'the name is preserved')
    assert.equal(onDisk.specialty, '写代码', 'an unrelated bot.json field survives')
    assert.equal(onDisk.pinned, true, 'an unrelated bot.json field survives')

    assert.deepEqual(readFileSync(join(botDir, 'avatar.png')), png, 'the upload png is intact')
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('switching an avatar back to a mascot updates bot.json too', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const botDir = join(fixture.botsRoot, 'alpha-bot')
    writeFileSync(
      join(botDir, 'bot.json'),
      `${JSON.stringify(
        { id: 'bot-alpha', name: 'Alpha', specialty: '写代码', avatar: 'upload:0011aabbccdd22ee', avatarRevision: 5 },
        null,
        2,
      )}\n`,
    )
    const op: PendingOp = {
      id: 'op-avatar-mascot',
      kind: 'update-bot',
      identityKey: 'b'.repeat(64),
      botName: 'Alpha',
      botId: 'bot-alpha',
      targetFolder: 'alpha-bot',
      summary: '更新 Alpha 头像',
      createdAt: Date.now(),
      avatarPatch: { value: 'mascot:D4', color: '#123456', outfit: 'detective' },
    }
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops: [op] })
    const jobPath = writeJob(fixture, orca.pid, { ops: [op] })

    await runHelper(jobPath)
    await orca.exited

    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as { status: string }
    assert.equal(result.status, 'succeeded')

    const alpha = readLocalSnapshot(fixture.dbPath).bots.find((bot) => bot.id === 'bot-alpha')
    assert.ok(alpha)
    assert.equal(alpha.avatar, 'mascot:D4')

    const onDisk = JSON.parse(readFileSync(join(botDir, 'bot.json'), 'utf8')) as Record<string, unknown>
    assert.equal(onDisk.avatar, 'mascot:D4', 'bot.json follows the switch back to a mascot')
    assert.equal(onDisk.avatarRevision, alpha.avatarRevision, 'bot.json revision matches the database')
    assert.equal(onDisk.specialty, '写代码', 'an unrelated bot.json field survives')
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

function avatarUpdateOp(botId: string, value: string, overrides: Partial<PendingOp> = {}): PendingOp {
  return {
    id: `op-avatar-${Math.random().toString(16).slice(2, 10)}`,
    kind: 'update-bot',
    identityKey: 'b'.repeat(64),
    botName: 'Alpha',
    botId,
    targetFolder: 'alpha-bot',
    summary: '更新 Alpha 头像',
    createdAt: Date.now(),
    avatarPatch: { value },
    ...overrides,
  }
}

async function applyAvatarOp(fixture: Fixture, op: PendingOp): Promise<string> {
  const orca = await spawnDummyOrca()
  try {
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops: [op] })
    const jobPath = writeJob(fixture, orca.pid, { ops: [op] })
    await runHelper(jobPath)
    await orca.exited
    return (JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as { status: string }).status
  } finally {
    orca.exited.catch(() => undefined)
  }
}

test('a bot.json owned by another Bot id is never rewritten', async () => {
  const fixture = makeFixture()
  try {
    const botDir = join(fixture.botsRoot, 'alpha-bot')
    const original = `${JSON.stringify(
      { id: 'some-other-bot', name: 'Alpha', specialty: '保留', avatar: 'mascot:R3', avatarRevision: 2 },
      null,
      2,
    )}\n`
    writeFileSync(join(botDir, 'bot.json'), original)

    const status = await applyAvatarOp(fixture, avatarUpdateOp('bot-alpha', 'upload:0011223344556677'))
    assert.equal(status, 'succeeded')

    const alpha = readLocalSnapshot(fixture.dbPath).bots.find((bot) => bot.id === 'bot-alpha')
    assert.ok(alpha)
    assert.equal(alpha.avatar, 'upload:0011223344556677', 'the database still applies the avatar')
    assert.equal(readFileSync(join(botDir, 'bot.json'), 'utf8'), original, 'a foreign bot.json is untouched')
  } finally {
    fixture.cleanup()
  }
})

test('a bot.json without an id is never rewritten', async () => {
  const fixture = makeFixture()
  try {
    const botDir = join(fixture.botsRoot, 'alpha-bot')
    const original = `${JSON.stringify({ name: 'Alpha', specialty: '保留', avatar: 'mascot:R3', avatarRevision: 2 }, null, 2)}\n`
    writeFileSync(join(botDir, 'bot.json'), original)

    const status = await applyAvatarOp(fixture, avatarUpdateOp('bot-alpha', 'upload:0011223344556677'))
    assert.equal(status, 'succeeded')

    const alpha = readLocalSnapshot(fixture.dbPath).bots.find((bot) => bot.id === 'bot-alpha')
    assert.ok(alpha)
    assert.equal(alpha.avatar, 'upload:0011223344556677', 'the database still applies the avatar')
    assert.equal(readFileSync(join(botDir, 'bot.json'), 'utf8'), original, 'an id-less bot.json is untouched')
  } finally {
    fixture.cleanup()
  }
})

test('a missing bot.json is skipped without creating one', async () => {
  const fixture = makeFixture()
  try {
    const botDir = join(fixture.botsRoot, 'alpha-bot')
    unlinkSync(join(botDir, 'bot.json'))

    const status = await applyAvatarOp(fixture, avatarUpdateOp('bot-alpha', 'upload:0011223344556677'))
    assert.equal(status, 'succeeded')

    const alpha = readLocalSnapshot(fixture.dbPath).bots.find((bot) => bot.id === 'bot-alpha')
    assert.ok(alpha)
    assert.equal(alpha.avatar, 'upload:0011223344556677', 'the database still applies the avatar')
    assert.equal(existsSync(join(botDir, 'bot.json')), false, 'no bot.json is created from nothing')
  } finally {
    fixture.cleanup()
  }
})

test('a symlinked bot.json is refused and its target is never modified', async () => {
  const fixture = makeFixture()
  try {
    const botDir = join(fixture.botsRoot, 'alpha-bot')
    const targetFile = join(fixture.root, 'symlink-target.json')
    const targetContent = `${JSON.stringify(
      { id: 'bot-alpha', name: 'Alpha', avatar: 'mascot:R3', avatarRevision: 2 },
      null,
      2,
    )}\n`
    writeFileSync(targetFile, targetContent)
    const linkPath = join(botDir, 'bot.json')
    unlinkSync(linkPath)
    symlinkSync(targetFile, linkPath)

    const status = await applyAvatarOp(fixture, avatarUpdateOp('bot-alpha', 'upload:0011223344556677'))
    assert.equal(status, 'succeeded')

    const alpha = readLocalSnapshot(fixture.dbPath).bots.find((bot) => bot.id === 'bot-alpha')
    assert.ok(alpha)
    assert.equal(alpha.avatar, 'upload:0011223344556677', 'the database still applies the avatar')
    assert.equal(lstatSync(linkPath).isSymbolicLink(), true, 'the bot.json symlink is left in place')
    assert.equal(readFileSync(targetFile, 'utf8'), targetContent, 'the symlink target is never written through')
  } finally {
    fixture.cleanup()
  }
})

test('a job without target baselines keeps the strict whole-domain CAS', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    // Older versions wrote no semantic baselines; the helper must then never relax the CAS.
    const jobPath = writeJob(fixture, orca.pid, { targetBaselines: undefined })
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops: buildOps() })

    const db = new DatabaseSync(fixture.dbPath)
    const row = db.prepare("select payload, revision from profile_state_documents where domain = 'bots'").get() as {
      payload: string
      revision: number
    }
    const mutated = JSON.stringify([...(JSON.parse(row.payload) as unknown[]), { id: 'someone-else' }])
    db.prepare(
      "update profile_state_documents set payload = ?, revision = ?, content_hash = ? where domain = 'bots'",
    ).run(mutated, row.revision + 1, sha256(mutated))
    db.close()

    await runHelper(jobPath)
    await orca.exited

    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as {
      status: string
      appliedCount: number
      errorMessage?: string
    }
    assert.equal(result.status, 'cas_conflict')
    assert.equal(result.appliedCount, 0)
    assert.match(result.errorMessage ?? '', /bots/)

    const snapshot = readLocalSnapshot(fixture.dbPath)
    assert.equal(snapshot.bots.length, 4, 'nothing was written')
    assert.equal(loadQueue(fixture.queuePath).ops.length, 3, 'the queue survives a CAS conflict')
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('an unrelated workspace flush during shutdown is applied, not reported as a CAS conflict', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const ops = buildOps().filter((op) => op.kind === 'update-bot' || op.kind === 'delete-bot')
    const snapshot = readLocalSnapshot(fixture.dbPath)
    const jobPath = writeJob(fixture, orca.pid, {
      ops,
      targetBaselines: buildTargetBaselines(snapshot, ops),
    })
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops })
    const baselineWorkspaces = snapshot.domains.folderWorkspaces
    const baselineMetaRevision = snapshot.metaRevision

    flushUnrelatedWorkspace(fixture)

    await runHelper(jobPath)
    await orca.exited

    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as {
      status: string
      appliedCount: number
      errorMessage?: string
    }
    assert.equal(result.status, 'succeeded', result.errorMessage)
    assert.equal(result.appliedCount, 2)

    const after = readLocalSnapshot(fixture.dbPath)
    const betaWorkspace = after.folderWorkspaces.find((entry) => entry.id === 'ws-beta')
    assert.ok(betaWorkspace)
    assert.equal(betaWorkspace.lastActivityAt, 9_000_001, 'the shutdown flush is preserved verbatim')
    assert.equal(betaWorkspace.isUnread, true, 'the shutdown flush is preserved verbatim')

    assert.equal(after.bots.find((bot) => bot.id === 'bot-alpha')?.agent, 'codex')
    assert.equal(after.bots.some((bot) => bot.id === 'bot-gamma'), false)
    assert.equal(after.folderWorkspaces.some((entry) => entry.id === 'ws-gamma'), false)

    const row = after.domains.folderWorkspaces
    assert.ok(row.revision > baselineWorkspaces.revision, 'the changed domain is re-revisioned')
    assert.equal(row.contentHash, sha256(row.payload), 'content_hash stays sha256(utf8(payload))')
    assert.equal(after.domains.bots.contentHash, sha256(after.domains.bots.payload))
    assert.ok(after.metaRevision > baselineMetaRevision, 'the helper still bumps meta.revision')
    assert.equal(existsSync(fixture.queuePath), false)
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('an external edit to the same target Bot is still a CAS conflict', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const ops = buildOps().filter((op) => op.kind === 'update-bot')
    const snapshot = readLocalSnapshot(fixture.dbPath)
    const jobPath = writeJob(fixture, orca.pid, {
      ops,
      targetBaselines: buildTargetBaselines(snapshot, ops),
    })
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops })

    editBotOutsideBotSync(fixture, 'bot-alpha', (bot) => {
      bot.agent = 'gemini'
    })

    await runHelper(jobPath)
    await orca.exited

    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as {
      status: string
      appliedCount: number
      errorMessage?: string
    }
    assert.equal(result.status, 'cas_conflict')
    assert.equal(result.appliedCount, 0)
    assert.match(result.errorMessage ?? '', /agent of Bot bot-alpha changed outside bot-sync/)

    const after = readLocalSnapshot(fixture.dbPath)
    const alpha = after.bots.find((bot) => bot.id === 'bot-alpha')
    assert.ok(alpha)
    assert.equal(alpha.agent, 'gemini', 'the external edit is never overwritten')
    assert.equal(alpha.avatar, 'mascot:R3', 'no queued field was written')
    assert.equal(alpha.avatarColor, undefined)
    assert.equal(loadQueue(fixture.queuePath).ops.length, 1, 'the queue survives a CAS conflict')
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('a semantic baseline only relaxes the CAS, never the invariants it guards', async () => {
  const fixture = makeFixture()
  try {
    const ops = buildOps()
    const baselines = buildTargetBaselines(readLocalSnapshot(fixture.dbPath), ops)
    const bots = readLocalSnapshot(fixture.dbPath).bots as unknown as Record<string, unknown>[]

    assert.equal(findTargetConflict(ops, bots, baselines), null, 'an untouched database has no conflict')

    const occupied = bots.map((bot) =>
      bot.id === 'bot-alpha' ? { ...bot, folder: 'delta-bot' } : bot,
    )
    assert.match(
      String(findTargetConflict(ops, occupied, baselines)),
      /folder delta-bot is already used by another Bot/,
    )

    const deleted = bots.filter((bot) => bot.id !== 'bot-alpha')
    assert.match(
      String(findTargetConflict(ops, deleted, baselines)),
      /Bot bot-alpha was deleted outside bot-sync/,
    )

    const moved = bots.map((bot) =>
      bot.id === 'bot-gamma' ? { ...bot, folder: 'somewhere-else' } : bot,
    )
    assert.match(
      String(findTargetConflict(ops, moved, baselines)),
      /folder of Bot bot-gamma changed outside bot-sync/,
    )

    assert.match(
      String(findTargetConflict(ops, bots, {})),
      /no target baseline for the queued create-bot of Delta/,
    )

    const runtimeOnly = bots.map((bot) => ({ ...bot, itemsSeen: 7, chatSessionId: 'other' }))
    assert.equal(
      findTargetConflict(ops, runtimeOnly, baselines),
      null,
      'runtime-only fields never count as an external edit',
    )

    const missingKind = { ...baselines, 'op-update': { ...baselines['op-update'], kind: 'create-bot' } }
    assert.match(
      String(findTargetConflict(ops, bots, missingKind)),
      /the target baseline of the queued update-bot of Alpha does not match/,
    )
    assert.match(
      String(findTargetConflict(ops, bots, [] as unknown as Record<string, unknown>)),
      /the job carries no usable target baselines/,
    )
    const inherited = Object.create(baselines) as Record<string, unknown>
    assert.match(
      String(findTargetConflict(ops, bots, inherited)),
      /no target baseline for the queued create-bot of Delta/,
      'an inherited key is never trusted',
    )

    const absentBaseline = {
      ...baselines,
      'op-update': { kind: 'update-bot', botId: 'bot-alpha', fields: null },
    }
    assert.match(
      String(findTargetConflict(ops, bots, absentBaseline)),
      /Bot bot-alpha appeared outside bot-sync/,
    )
  } finally {
    fixture.cleanup()
  }
})

test('a create-bot may only take a folder a preceding delete-bot released', () => {
  const fixture = makeFixture()
  try {
    const snapshot = readLocalSnapshot(fixture.dbPath)
    const createOp: PendingOp = {
      id: 'op-create-gamma',
      kind: 'create-bot',
      identityKey: 'e'.repeat(64),
      botName: 'Gamma Again',
      targetFolder: 'gamma-bot',
      summary: 'recreate Gamma',
      createdAt: 0,
    }
    const deleteOp: PendingOp = {
      id: 'op-delete-gamma',
      kind: 'delete-bot',
      identityKey: 'c'.repeat(64),
      botName: 'Gamma',
      botId: 'bot-gamma',
      folderWorkspaceId: 'ws-gamma',
      targetFolder: 'gamma-bot',
      summary: 'delete Gamma',
      createdAt: 0,
    }
    const bots = snapshot.bots as unknown as Record<string, unknown>[]

    const deleteThenCreate = [deleteOp, createOp]
    assert.equal(
      findTargetConflict(deleteThenCreate, bots, buildTargetBaselines(snapshot, deleteThenCreate)),
      null,
      'the delete runs first, so the create may take the folder it freed',
    )

    const createThenDelete = [createOp, deleteOp]
    assert.match(
      String(findTargetConflict(createThenDelete, bots, buildTargetBaselines(snapshot, createThenDelete))),
      /folder gamma-bot is already used by another Bot/,
      'a create that runs before the delete may not assume the folder is free',
    )

    const intruder = bots
      .filter((bot) => bot.id !== 'bot-gamma')
      .concat({ id: 'bot-intruder', name: 'Intruder', folder: 'gamma-bot', agent: 'pi' })
    assert.match(
      String(findTargetConflict(deleteThenCreate, intruder, buildTargetBaselines(snapshot, deleteThenCreate))),
      /folder gamma-bot of Bot bot-gamma is now used by another Bot/,
      'an externally created Bot in the freed folder is a real conflict',
    )
  } finally {
    fixture.cleanup()
  }
})

test('a create-bot whose identityKey already exists on disk is a CAS conflict', () => {
  const fixture = makeFixture()
  try {
    const alphaSoul = '# Alpha\n\nAlpha does a thing.\n'
    assert.equal(readFileSync(join(fixture.botsRoot, 'alpha-bot', 'SOUL.md'), 'utf8'), alphaSoul)
    const identityKey = computeIdentityKey('Alpha')
    const snapshot = readLocalSnapshot(fixture.dbPath)
    const ops: PendingOp[] = [
      {
        id: 'op-create-alpha',
        kind: 'create-bot',
        identityKey,
        botName: 'Alpha',
        targetFolder: 'delta-bot',
        summary: 'create a second Alpha',
        createdAt: 0,
      },
    ]
    const baselines = buildTargetBaselines(snapshot, ops)
    const bots = snapshot.bots as unknown as Record<string, unknown>[]

    assert.match(
      String(findTargetConflict(ops, bots, baselines, fixture.botsRoot)),
      /Bot bot-alpha already has the identity of the queued create of Alpha/,
    )
    assert.match(
      String(findTargetConflict(ops, bots, baselines)),
      /Bot bot-alpha already has the identity of the queued create of Alpha/,
      'the name-only identity scan no longer needs a Bot root',
    )

    // The case the folder check cannot see: the duplicate lives in a suffixed folder.
    const suffixedDir = join(fixture.botsRoot, 'delta-bot-2')
    mkdirSync(suffixedDir, { recursive: true })
    writeFileSync(join(suffixedDir, 'SOUL.md'), alphaSoul)
    const suffixed = bots.map((bot) =>
      bot.id === 'bot-alpha' ? { ...bot, folder: 'delta-bot-2' } : bot,
    )
    assert.match(
      String(findTargetConflict(ops, suffixed, baselines, fixture.botsRoot)),
      /already has the identity of the queued create of Alpha/,
    )

    // A preceding delete of that same Bot releases its identity again.
    const deleteOp: PendingOp = {
      id: 'op-delete-alpha',
      kind: 'delete-bot',
      identityKey,
      botName: 'Alpha',
      botId: 'bot-alpha',
      folderWorkspaceId: 'ws-alpha',
      targetFolder: 'alpha-bot',
      summary: 'delete Alpha',
      createdAt: 0,
    }
    const deleteThenCreate = [deleteOp, ...ops]
    assert.equal(
      findTargetConflict(deleteThenCreate, bots, buildTargetBaselines(snapshot, deleteThenCreate), fixture.botsRoot),
      null,
      'the queued delete of the same Bot releases its identity',
    )
  } finally {
    fixture.cleanup()
  }
})

test('a flushed lookAround.since is not an external edit', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const ops = buildOps().filter((op) => op.kind === 'update-bot')
    const snapshot = readLocalSnapshot(fixture.dbPath)
    const baselines = buildTargetBaselines(snapshot, ops)
    const jobPath = writeJob(fixture, orca.pid, { ops, targetBaselines: baselines })
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops })

    const bots = snapshot.bots as unknown as Record<string, unknown>[]
    const lookAroundOf = (bot: Record<string, unknown>) => bot.lookAround as Record<string, unknown>
    assert.deepEqual(
      Object.keys(extractSyncFields(bots[0]).lookAround as object).sort(),
      ['every', 'focus', 'on', 'weekdaysOnly'],
      'only the synced lookAround fields are compared',
    )
    assert.deepEqual(
      extractSyncFields(bots[0]),
      extractSyncFieldsFromHelper(bots[0]),
      'both sides normalise a Bot record the same way',
    )

    const flushed = bots.map((bot) =>
      bot.id === 'bot-alpha' ? { ...bot, lookAround: { ...lookAroundOf(bot), since: 987_654 } } : bot,
    )
    assert.equal(
      findTargetConflict(ops, flushed, baselines),
      null,
      'a flushed lookAround.since is runtime state, not an external edit',
    )

    const edited = bots.map((bot) =>
      bot.id === 'bot-alpha' ? { ...bot, lookAround: { ...lookAroundOf(bot), on: true } } : bot,
    )
    assert.match(
      String(findTargetConflict(ops, edited, baselines)),
      /lookAround of Bot bot-alpha changed outside bot-sync/,
      'a real lookAround edit is still a conflict',
    )

    editBotOutsideBotSync(fixture, 'bot-alpha', (bot) => {
      bot.lookAround = { ...lookAroundOf(bot), since: 987_654 }
    })

    await runHelper(jobPath)
    await orca.exited

    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as {
      status: string
      appliedCount: number
      errorMessage?: string
    }
    assert.equal(result.status, 'succeeded', result.errorMessage)
    assert.equal(result.appliedCount, 1)

    const alpha = readLocalSnapshot(fixture.dbPath).bots.find((bot) => bot.id === 'bot-alpha')
    assert.ok(alpha)
    assert.equal(alpha.agent, 'codex', 'the queued patch still applies')
    assert.equal(
      (alpha.lookAround as { since: number }).since,
      987_654,
      'the flushed runtime field is preserved verbatim',
    )
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('a delete-bot whose folder was reused by another Bot is a CAS conflict', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const ops = buildOps().filter((op) => op.kind === 'delete-bot')
    const snapshot = readLocalSnapshot(fixture.dbPath)
    const jobPath = writeJob(fixture, orca.pid, {
      ops,
      targetBaselines: buildTargetBaselines(snapshot, ops),
    })
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops })

    // Outside bot-sync: bot-gamma is deleted and a new Bot takes the freed folder.
    rewriteDomain(fixture, 'bots', (rows) => {
      const index = rows.findIndex((bot) => bot.id === 'bot-gamma')
      assert.ok(index >= 0)
      rows.splice(index, 1)
      rows.push({
        id: 'bot-intruder',
        name: 'Intruder',
        hostId: 'local',
        folder: 'gamma-bot',
        folderWorkspaceId: 'ws-intruder',
        agent: 'pi',
        createdAt: 1,
        updatedAt: 1,
      })
    })
    rewriteDomain(fixture, 'folderWorkspaces', (rows) => {
      const index = rows.findIndex((entry) => entry.id === 'ws-gamma')
      assert.ok(index >= 0)
      rows.splice(index, 1)
      rows.push({
        id: 'ws-intruder',
        projectGroupId: 'group-bots',
        name: 'Intruder',
        folderPath: join(fixture.botsRoot, 'gamma-bot'),
        isUnread: false,
        lastActivityAt: 1,
        createdAt: 1,
        updatedAt: 1,
      })
    })

    await runHelper(jobPath)
    await orca.exited

    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as {
      status: string
      appliedCount: number
      errorMessage?: string
    }
    assert.equal(result.status, 'cas_conflict')
    assert.equal(result.appliedCount, 0)
    assert.match(
      result.errorMessage ?? '',
      /folder gamma-bot of Bot bot-gamma is now used by another Bot/,
    )

    const after = readLocalSnapshot(fixture.dbPath)
    assert.ok(after.bots.some((bot) => bot.id === 'bot-intruder'), 'the external Bot is untouched')
    assert.ok(
      after.folderWorkspaces.some((entry) => entry.id === 'ws-intruder'),
      'the external Bot keeps its folder workspace',
    )
    assert.equal(loadQueue(fixture.queuePath).ops.length, 1, 'the queue survives')
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('the transaction never removes a folder workspace that another Bot took over', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    // The reuse happened before the queue was built, so the whole-domain CAS matches and the
    // transaction itself has to refuse the folderPath fallback.
    rewriteDomain(fixture, 'bots', (rows) => {
      const index = rows.findIndex((bot) => bot.id === 'bot-gamma')
      assert.ok(index >= 0)
      rows.splice(index, 1)
      rows.push({
        id: 'bot-intruder',
        name: 'Intruder',
        hostId: 'local',
        folder: 'gamma-bot',
        folderWorkspaceId: 'ws-intruder',
        agent: 'pi',
        createdAt: 1,
        updatedAt: 1,
      })
    })
    rewriteDomain(fixture, 'folderWorkspaces', (rows) => {
      const index = rows.findIndex((entry) => entry.id === 'ws-gamma')
      assert.ok(index >= 0)
      rows.splice(index, 1)
      rows.push({
        id: 'ws-intruder',
        projectGroupId: 'group-bots',
        name: 'Intruder',
        folderPath: join(fixture.botsRoot, 'gamma-bot'),
        isUnread: false,
        lastActivityAt: 1,
        createdAt: 1,
        updatedAt: 1,
      })
    })

    const ops = buildOps().filter((op) => op.kind === 'delete-bot')
    const snapshot = readLocalSnapshot(fixture.dbPath)
    const jobPath = writeJob(fixture, orca.pid, {
      ops,
      targetBaselines: buildTargetBaselines(snapshot, ops),
    })
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops })

    await runHelper(jobPath)
    await orca.exited

    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as {
      status: string
      appliedCount: number
    }
    assert.equal(result.status, 'succeeded')
    assert.equal(result.appliedCount, 0, 'the target Bot was already gone')

    const after = readLocalSnapshot(fixture.dbPath)
    assert.ok(after.bots.some((bot) => bot.id === 'bot-intruder'))
    assert.ok(
      after.folderWorkspaces.some((entry) => entry.id === 'ws-intruder'),
      'the folder workspace of the Bot that took the folder is never deleted',
    )
    assert.equal(after.folderWorkspaces.length, 3)
    assert.equal(after.folderWorkspaces.some((entry) => entry.id === 'ws-gamma'), false)
    const log = readFileSync(join(fixture.pluginDataDir, 'logs', 'apply.log'), 'utf8')
    assert.match(log, /folder gamma-bot now belongs to another Bot; keeping its folder workspace/)
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('a refused macOS Automation quit falls back to SIGTERM instead of waiting out the timeout', async () => {
  const logs: string[] = []
  const log = (line: string) => logs.push(line)

  const refusedKills: string[] = []
  const refusedSleeps: number[] = []
  let refusedAlive = true
  const refused = await quitOrca(
    { platform: 'darwin', orcaMainPid: 4242 },
    log,
    {
      execFile: (
        _file: string,
        _args: string[],
        callback: (error: unknown, _stdout?: string, _stderr?: string) => void,
      ) => {
        callback({
          code: 1,
          message: 'Command failed: osascript',
          stderr: 'execution error: Not authorized to send Apple events to Orca. (-1743)',
        })
      },
      isAlive: () => refusedAlive,
      waitForExit: async () => {
        refusedAlive = false
        return true
      },
      kill: (_pid: number, signal: string) => {
        refusedKills.push(signal)
      },
      sleep: async (ms: number) => {
        refusedSleeps.push(ms)
      },
    },
  )
  assert.equal(refused, true)
  assert.deepEqual(refusedSleeps, [1_000], 'only the 1 s confirmation, never the 25 s quit timeout')
  assert.deepEqual(refusedKills, ['SIGTERM'], 'exactly one graceful SIGTERM, never SIGKILL')
  assert.ok(logs.some((line) => line.includes('-1743')), 'the Automation refusal is logged')
  assert.ok(logs.some((line) => line.includes('falling back to SIGTERM')))

  const acceptedKills: string[] = []
  const acceptedSleeps: number[] = []
  let acceptedAlive = true
  const accepted = await quitOrca(
    { platform: 'darwin', orcaMainPid: 4242 },
    log,
    {
      execFile: (
        _file: string,
        _args: string[],
        callback: (error: unknown, _stdout?: string, _stderr?: string) => void,
      ) => {
        callback(null)
      },
      isAlive: () => acceptedAlive,
      waitForExit: async () => {
        acceptedAlive = false
        return true
      },
      kill: (_pid: number, signal: string) => {
        acceptedKills.push(signal)
      },
      sleep: async (ms: number) => {
        acceptedSleeps.push(ms)
      },
    },
  )
  assert.equal(accepted, true)
  assert.deepEqual(acceptedKills, [], 'a successful osascript quit never needs SIGTERM')
  assert.deepEqual(acceptedSleeps, [])
})

test('the helper refuses to delete a folder it cannot prove belongs to the Bot', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const gammaDir = join(fixture.botsRoot, 'gamma-bot')
    writeFileSync(join(gammaDir, 'bot.json'), `${JSON.stringify({ id: 'some-other-bot' })}\n`)

    const ops = buildOps().filter((op) => op.kind === 'delete-bot')
    const jobPath = writeJob(fixture, orca.pid, { ops })
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops })

    await runHelper(jobPath)
    await orca.exited

    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as { status: string }
    assert.equal(result.status, 'succeeded')
    assert.ok(existsSync(gammaDir), 'the folder stays when bot.json belongs to another Bot')
    const log = readFileSync(join(fixture.pluginDataDir, 'logs', 'apply.log'), 'utf8')
    assert.match(log, /refused, the folder cannot be proven to belong to this Bot/)
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('the helper refuses to delete a folder whose bot.json is missing', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const gammaDir = join(fixture.botsRoot, 'gamma-bot')
    unlinkSync(join(gammaDir, 'bot.json'))
    const deleteOp: PendingOp = {
      id: 'op-delete-gamma',
      kind: 'delete-bot',
      identityKey: computeIdentityKey('Gamma'),
      botName: 'Gamma',
      botId: 'bot-gamma',
      folderWorkspaceId: 'ws-gamma',
      targetFolder: 'gamma-bot',
      summary: '删除 Gamma',
      createdAt: 0,
    }
    const jobPath = writeJob(fixture, orca.pid, { ops: [deleteOp] })
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops: [deleteOp] })
    await runHelper(jobPath)
    await orca.exited
    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as { status: string }
    assert.equal(result.status, 'succeeded')
    assert.ok(existsSync(gammaDir), 'a folder without bot.json is never deleted')
    const log = readFileSync(join(fixture.pluginDataDir, 'logs', 'apply.log'), 'utf8')
    assert.match(log, /bot\.json is missing so the folder cannot be proven/)
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('the helper refuses to delete a folder whose bot.json is a symlink', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const gammaDir = join(fixture.botsRoot, 'gamma-bot')
    const botJson = join(gammaDir, 'bot.json')
    unlinkSync(botJson)
    symlinkSync(join(gammaDir, 'SOUL.md'), botJson)
    const deleteOp: PendingOp = {
      id: 'op-delete-gamma',
      kind: 'delete-bot',
      identityKey: computeIdentityKey('Gamma'),
      botName: 'Gamma',
      botId: 'bot-gamma',
      folderWorkspaceId: 'ws-gamma',
      targetFolder: 'gamma-bot',
      summary: '删除 Gamma',
      createdAt: 0,
    }
    const jobPath = writeJob(fixture, orca.pid, { ops: [deleteOp] })
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops: [deleteOp] })
    await runHelper(jobPath)
    await orca.exited
    assert.ok(existsSync(gammaDir), 'a symlinked bot.json never authorises deletion')
    const log = readFileSync(join(fixture.pluginDataDir, 'logs', 'apply.log'), 'utf8')
    assert.match(log, /bot\.json is not a regular file/)
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('the helper refuses to delete a folder whose bot.json is corrupt JSON', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const gammaDir = join(fixture.botsRoot, 'gamma-bot')
    writeFileSync(join(gammaDir, 'bot.json'), '{ not valid json')
    const deleteOp: PendingOp = {
      id: 'op-delete-gamma',
      kind: 'delete-bot',
      identityKey: computeIdentityKey('Gamma'),
      botName: 'Gamma',
      botId: 'bot-gamma',
      folderWorkspaceId: 'ws-gamma',
      targetFolder: 'gamma-bot',
      summary: '删除 Gamma',
      createdAt: 0,
    }
    const jobPath = writeJob(fixture, orca.pid, { ops: [deleteOp] })
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops: [deleteOp] })
    await runHelper(jobPath)
    await orca.exited
    assert.ok(existsSync(gammaDir), 'corrupt bot.json never authorises deletion')
    const log = readFileSync(join(fixture.pluginDataDir, 'logs', 'apply.log'), 'utf8')
    assert.match(log, /bot\.json is not a valid object/)
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('the helper deletes a folder only when a regular bot.json id matches the queued Bot', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const gammaDir = join(fixture.botsRoot, 'gamma-bot')
    const deleteOp: PendingOp = {
      id: 'op-delete-gamma',
      kind: 'delete-bot',
      identityKey: computeIdentityKey('Gamma'),
      botName: 'Gamma',
      botId: 'bot-gamma',
      folderWorkspaceId: 'ws-gamma',
      targetFolder: 'gamma-bot',
      summary: '删除 Gamma',
      createdAt: 0,
    }
    const jobPath = writeJob(fixture, orca.pid, { ops: [deleteOp] })
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops: [deleteOp] })
    await runHelper(jobPath)
    await orca.exited
    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as { status: string }
    assert.equal(result.status, 'succeeded')
    assert.equal(existsSync(gammaDir), false, 'a valid bot.json whose id matches authorises deletion')
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('launchSafeRestartHelper detaches the helper and the result lands on disk', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const ops = buildOps().filter((op) => op.kind === 'update-bot')
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops })
    const snapshot = readLocalSnapshot(fixture.dbPath)

    const launched = launchSafeRestartHelper({
      pluginDataDir: fixture.pluginDataDir,
      profileDir: fixture.profileDir,
      dbPath: fixture.dbPath,
      botsRoot: fixture.botsRoot,
      queuePath: fixture.queuePath,
      resultPath: fixture.resultPath,
      ops,
      casBaseline: readBaselineCas(snapshot),
      targetBaselines: buildTargetBaselines(snapshot, ops),
      platform: 'linux',
      relaunchTarget: join(fixture.root, 'Orca-never-launched'),
      orcaMainPid: orca.pid,
      skipRelaunch: true,
    })
    assert.equal(launched.launched, true)
    assert.equal(launched.opCount, 1)
    assert.ok(launched.jobId)

    const deadline = Date.now() + 30_000
    while (!existsSync(fixture.resultPath) && Date.now() < deadline) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
    }
    await orca.exited

    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as {
      jobId: string
      status: string
      appliedCount: number
    }
    assert.equal(result.jobId, launched.jobId)
    assert.equal(result.status, 'succeeded')
    assert.equal(result.appliedCount, 1)

    const job = JSON.parse(readFileSync(join(fixture.pluginDataDir, 'apply-job.json'), 'utf8')) as ApplyJob
    assert.equal(job.skipRelaunch, true)
    assert.equal(job.ops.length, 1)
    assert.equal(job.targetBaselines?.['op-update']?.kind, 'update-bot', 'the job carries semantic baselines')
    assert.ok(!job.relaunchTarget.includes('Orca.app') || job.relaunchTarget.length > 0)
    assert.ok(existsSync(join(fixture.pluginDataDir, 'logs', `apply-helper-${launched.jobId}.log`)))
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('the helper runner and relaunch target are derived per platform', () => {
  const runner = detectHelperRunner()
  assert.ok(runner.command === 'node' || runner.env.ELECTRON_RUN_AS_NODE === '1')
  assert.deepEqual(runner.args, [])

  assert.equal(
    deriveRelaunchTarget('darwin', '/Applications/Orca.app/Contents/MacOS/Orca'),
    '/Applications/Orca.app',
  )
  assert.equal(deriveRelaunchTarget('darwin', '/usr/local/bin/whatever'), '/Applications/Orca.app')
  assert.equal(deriveRelaunchTarget('win32', 'C:\\Programs\\Orca\\Orca.exe'), 'C:\\Programs\\Orca\\Orca.exe')
  assert.equal(deriveRelaunchTarget('linux', '/usr/bin/orca', { APPIMAGE: '/tmp/Orca.AppImage' }), '/tmp/Orca.AppImage')
  assert.equal(deriveRelaunchTarget('linux', '/usr/bin/orca', {}), '/usr/bin/orca')
})

test('the helper refuses to run with an unusable Orca process id', async () => {
  const fixture = makeFixture()
  try {
    const jobPath = writeJob(fixture, 0)
    const run = await runHelper(jobPath)
    assert.equal(run.code, 1, 'a refused job exits non-zero')
    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as {
      status: string
      errorMessage?: string
    }
    assert.equal(result.status, 'failed')
    assert.match(result.errorMessage ?? '', /orcaMainPid/)
    assert.equal(readLocalSnapshot(fixture.dbPath).bots.length, 3, 'the database is untouched')
  } finally {
    fixture.cleanup()
  }
})

test('a symlinked Bot folder is never deleted', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const gammaDir = join(fixture.botsRoot, 'gamma-bot')
    const realDir = join(fixture.root, 'elsewhere')
    mkdirSync(realDir, { recursive: true })
    writeFileSync(join(realDir, 'bot.json'), `${JSON.stringify({ id: 'bot-gamma' })}\n`)
    rmSync(gammaDir, { recursive: true, force: true })
    const { symlinkSync } = await import('node:fs')
    symlinkSync(realDir, gammaDir)

    const ops = buildOps().filter((op) => op.kind === 'delete-bot')
    const jobPath = writeJob(fixture, orca.pid, { ops })
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops })

    await runHelper(jobPath)
    await orca.exited

    assert.ok(existsSync(join(realDir, 'bot.json')), 'the symlink target is untouched')
    const log = readFileSync(join(fixture.pluginDataDir, 'logs', 'apply.log'), 'utf8')
    assert.match(log, /refused, target is not a real directory/)
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})


const POLLUTED_RELAUNCH_ENV: Record<string, string> = {
  ELECTRON_RUN_AS_NODE: '1',
  NODE_CHANNEL_FD: '3',
  NODE_CHANNEL_SERIALIZATION_MODE: 'advanced',
  NODE_OPTIONS: '--require ./polluted.js',
  ELECTRON_NO_ATTACH_CONSOLE: '1',
}

/** Runs `body` with the flags Orca's plugin host leaks, then puts the real environment back. */
async function withPollutedEnv(body: () => Promise<void>): Promise<void> {
  const saved = new Map<string, string | undefined>()
  for (const [name, value] of Object.entries(POLLUTED_RELAUNCH_ENV)) {
    saved.set(name, process.env[name])
    process.env[name] = value
  }
  try {
    await body()
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

function assertCleanRelaunchEnv(env: Record<string, string | undefined> | undefined): void {
  assert.ok(env, 'the relaunch must pass an explicit environment')
  for (const name of Object.keys(POLLUTED_RELAUNCH_ENV)) {
    assert.equal(env?.[name], undefined, `${name} must never reach the relaunched Orca`)
  }
}

test('buildRelaunchEnv strips every flag Orca leaks into its plugin host', () => {
  const env = buildRelaunchEnv({
    PATH: '/usr/bin',
    HOME: '/tmp/home',
    ...POLLUTED_RELAUNCH_ENV,
  })
  assertCleanRelaunchEnv(env)
  assert.equal(env.PATH, '/usr/bin', 'everything else is inherited untouched')
  assert.equal(env.HOME, '/tmp/home')
})

test('the helper relaunches macOS by waiting for open and retrying once with -n', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-relaunch-'))
  const target = join(root, 'Orca.app')
  mkdirSync(target)
  try {
    await withPollutedEnv(async () => {
      const calls: { file: string; args: string[]; options: Record<string, unknown> }[] = []
      const sleeps: number[] = []
      const logs: string[] = []
      let attempt = 0
      const fakeExecFile = (
        file: string,
        args: string[],
        options: Record<string, unknown>,
        callback: (error: unknown, stdout?: string, stderr?: string) => void,
      ) => {
        calls.push({ file, args, options })
        attempt += 1
        if (attempt === 1) callback(Object.assign(new Error('exit 1'), {}), '', 'LaunchServices refused')
        else callback(null, '', '')
      }

      const relaunched = await relaunch(
        { platform: 'darwin', relaunchTarget: target },
        (line) => logs.push(line),
        {
          execFileImpl: fakeExecFile,
          sleepImpl: async (ms: number) => {
            sleeps.push(ms)
          },
        },
      )

      assert.equal(relaunched, true)
      assert.equal(calls.length, 2, 'a failed open is retried exactly once')
      assert.equal(calls[0].file, '/usr/bin/open')
      assert.deepEqual(calls[0].args, ['-a', target])
      assert.deepEqual(calls[1].args, ['-n', '-a', target])
      assert.equal(calls[0].options.timeout, 10_000)
      for (const call of calls) assertCleanRelaunchEnv(call.options.env as Record<string, string | undefined>)
      assert.deepEqual(sleeps, [1000], 'the retry waits for the old instance to release LaunchServices')
      assert.ok(logs.some((line) => line.includes('retrying with -n')))
      assert.ok(logs.some((line) => line.includes(`relaunched ${target} with -n`)))
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the helper reports a macOS relaunch that fails twice instead of claiming success', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-relaunch-fail-'))
  const target = join(root, 'Orca.app')
  mkdirSync(target)
  try {
    await withPollutedEnv(async () => {
      const logs: string[] = []
      const relaunched = await relaunch(
        { platform: 'darwin', relaunchTarget: target },
        (line) => logs.push(line),
        {
          execFileImpl: (_file, _args, _options, callback) => {
            callback(new Error('nope'), '', 'not registered')
          },
          sleepImpl: async () => undefined,
        },
      )
      assert.equal(relaunched, false)
      assert.ok(logs.some((line) => line.includes('relaunch failed')))
      assert.ok(!logs.some((line) => line === `relaunched ${target}`), 'never logs a success it did not get')
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the helper relaunches Windows directly, never through cmd.exe, and never hides the window', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-relaunch-win-'))
  const target = join(root, 'Orca.exe')
  writeFileSync(target, '')
  // A real file that simply is not an .exe: `process.execPath` is `node.exe` on Windows, so it
  // cannot prove the extension check on every platform.
  const notExe = join(root, 'Orca.cmd')
  writeFileSync(notExe, '')
  try {
    await withPollutedEnv(async () => {
      const calls: { command: string; args: string[]; options: Record<string, unknown> }[] = []
      const spawnErrors: ((error: unknown) => void)[] = []
      const fakeSpawn = (command: string, args: string[], options: Record<string, unknown>) => {
        calls.push({ command, args, options })
        return {
          unref: () => undefined,
          on: (event: string, handler: (error: unknown) => void) => {
            if (event === 'error') spawnErrors.push(handler)
          },
        }
      }
      const logs: string[] = []

      assert.equal(
        await relaunch({ platform: 'win32', relaunchTarget: target }, (m) => logs.push(m), {
          spawnImpl: fakeSpawn,
        }),
        true,
      )
      assert.equal(spawnErrors.length, 1, 'a detached spawn failure must be observable')
      spawnErrors[0](new Error('EACCES'))
      assert.ok(logs.some((line) => line.includes('relaunch failed') && line.includes('EACCES')))
      assert.equal(calls.length, 1)
      assert.equal(calls[0].command, target)
      assert.deepEqual(calls[0].args, [])
      assert.equal(calls[0].options.shell, false)
      assert.notEqual(calls[0].options.windowsHide, true, 'SW_HIDE would hide Orca itself')
      assertCleanRelaunchEnv(calls[0].options.env as Record<string, string | undefined>)
      assert.ok(!calls.some((call) => call.command.toLowerCase().includes('cmd.exe')))

      const refused = await relaunch(
        { platform: 'win32', relaunchTarget: 'relative/Orca.exe' },
        (m) => logs.push(m),
        { spawnImpl: fakeSpawn },
      )
      assert.equal(refused, false)
      assert.equal(calls.length, 1, 'an invalid target never reaches spawn')
      assert.ok(logs.some((line) => line.includes('refused to relaunch')))

      const notAnExe = await relaunch(
        { platform: 'win32', relaunchTarget: notExe },
        (m) => logs.push(m),
        { spawnImpl: fakeSpawn },
      )
      assert.equal(notAnExe, false, 'Windows only relaunches an .exe')
      assert.equal(calls.length, 1)
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the helper relaunches Linux with a clean environment', async () => {
  await withPollutedEnv(async () => {
    const calls: { command: string; args: string[]; options: Record<string, unknown> }[] = []
    const logs: string[] = []
    const spawnErrors: ((error: unknown) => void)[] = []
    const target = process.execPath
    const relaunched = await relaunch({ platform: 'linux', relaunchTarget: target }, (m) => logs.push(m), {
      spawnImpl: (command, args, options) => {
        calls.push({ command, args, options })
        return {
          unref: () => undefined,
          on: (event: string, handler: (error: unknown) => void) => {
            if (event === 'error') spawnErrors.push(handler)
          },
        }
      },
    })
    assert.equal(relaunched, true)
    assert.equal(spawnErrors.length, 1, 'a detached spawn failure must be observable')
    spawnErrors[0](new Error('ENOENT'))
    assert.ok(logs.some((line) => line.includes('relaunch failed') && line.includes('ENOENT')))
    assert.equal(calls.length, 1)
    assert.equal(calls[0].command, target)
    assert.deepEqual(calls[0].args, [])
    assert.equal(calls[0].options.detached, true)
    assertCleanRelaunchEnv(calls[0].options.env as Record<string, string | undefined>)
  })

  const target = process.execPath
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-relaunch-linux-'))
  const notExe = join(root, 'Orca.cmd')
  writeFileSync(notExe, '')
  try {
    assert.equal(safeRelaunchTarget(target, 'linux'), true)
    assert.equal(safeRelaunchTarget('relative/Orca', 'linux'), false)
    assert.equal(safeRelaunchTarget(`-${target}`, 'linux'), false)
    assert.equal(safeRelaunchTarget('/definitely/missing/Orca', 'linux'), false)
    assert.equal(safeRelaunchTarget(target, 'darwin'), false, 'macOS needs a real .app bundle')
    assert.equal(safeRelaunchTarget(notExe, 'win32'), false, 'Windows needs an .exe')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the relaunch environment is cleaned case-insensitively', () => {
  const env = buildRelaunchEnv({
    PATH: '/usr/bin',
    electron_run_as_node: '1',
    Node_Channel_Fd: '3',
    node_channel_serialization_mode: 'advanced',
    node_options: '--require ./polluted.js',
    Electron_No_Attach_Console: '1',
  })
  assert.deepEqual(Object.keys(env), ['PATH'], 'Windows env keys are case insensitive')
})

test('the helper runner strips mixed-case IPC variables too', async () => {
  const saved: Record<string, string | undefined> = {
    Node_Channel_FD: process.env.Node_Channel_FD,
    electron_run_as_node: process.env.electron_run_as_node,
  }
  process.env.Node_Channel_FD = '3'
  process.env.electron_run_as_node = '1'
  try {
    const runner = detectHelperRunner(() => ({ status: 0, error: undefined }) as never)
    assert.equal(runner.command, 'node')
    assert.ok(!Object.keys(runner.env).some((key) => key.toUpperCase() === 'NODE_CHANNEL_FD'))
    assert.ok(!Object.keys(runner.env).some((key) => key.toUpperCase() === 'ELECTRON_RUN_AS_NODE'))
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test('the helper runner never inherits the Orca IPC channel', async () => {
  await withPollutedEnv(async () => {
    const runner = detectHelperRunner(() => ({ status: 0, error: undefined }) as never)
    assert.equal(runner.command, 'node')
    assert.equal(runner.env.ELECTRON_RUN_AS_NODE, undefined, 'a system node needs no Electron flag')
    assert.equal(runner.env.NODE_CHANNEL_FD, undefined, 'the IPC descriptor belongs to Orca')
    assert.equal(runner.env.NODE_CHANNEL_SERIALIZATION_MODE, undefined)

    const fallback = detectHelperRunner(() => ({ status: 1, error: undefined }) as never)
    assert.equal(fallback.env.ELECTRON_RUN_AS_NODE, '1', 'the Electron fallback still needs Node mode')
    assert.equal(fallback.env.NODE_CHANNEL_FD, undefined)
    assert.equal(fallback.env.NODE_CHANNEL_SERIALIZATION_MODE, undefined)
  })
})

test('changing only the avatar colour still increments avatarRevision', () => {
  const bot: Record<string, unknown> = {
    avatar: 'mascot:A1',
    avatarColor: '#111111',
    avatarOutfit: null,
    avatarRevision: 2,
  }
  assert.equal(applyAvatarPatch(bot, { color: '#222222' }), true)
  assert.equal(bot.avatarColor, '#222222')
  assert.equal(bot.avatarRevision, 3)

  assert.equal(applyAvatarPatch(bot, { color: '#222222' }), false)
  assert.equal(bot.avatarRevision, 3, 'no change means no revision bump')

  assert.equal(applyAvatarPatch(bot, { outfit: 'detective' }), true)
  assert.equal(bot.avatarRevision, 4)
})

test('a partial meta patch merges into the Bot without writing null', () => {
  const bot: Record<string, unknown> = {
    agent: 'pi',
    launch: { model: 'model-a', options: { effort: 'medium' } },
    itemsStale: 5,
    lookAround: { on: false, every: 'every-4h', weekdaysOnly: true, focus: '', since: 1234 },
  }
  applyMetaPatch(bot, { itemsStale: 7 })
  assert.deepEqual(bot.launch, { model: 'model-a', options: { effort: 'medium' } })
  assert.equal(bot.itemsStale, 7)
  assert.equal((bot.lookAround as { since?: number }).since, 1234, 'local-only fields survive')

  applyMetaPatch(bot, { launch: { model: null } })
  assert.deepEqual(bot.launch, { options: { effort: 'medium' } })
  assert.equal((bot.launch as { model?: string }).model, undefined)

  applyMetaPatch(bot, { itemsStale: null })
  assert.equal('itemsStale' in bot, false)
  assert.ok(!JSON.stringify(bot).includes('null'))
})

test('only the authoritative agent enumeration is accepted', () => {
  const fixture = makeFixture()
  try {
    const create = (agent: string) =>
      botFromCreateOp(
        {
          kind: 'create-bot',
          botName: 'Agent Bot',
          targetFolder: 'agent-bot',
          fullCreateSpec: { meta: { agent }, avatar: {} },
        },
        { botsRoot: fixture.botsRoot },
        { id: 'group-bots' },
        [],
      )
    for (const agent of ['claude', 'aug', 'goose', 'kilo', 'cline', 'qoder-cn', 'opencode2', 'mimo-code']) {
      assert.equal(create(agent).bot.agent, agent, `${agent} is a valid Orca agent`)
    }
    for (const agent of ['qoder', 'prime-agent', 'muse', 'zcode', 'jcode', 'not-an-agent']) {
      assert.equal(create(agent).bot.agent, 'pi', `${agent} falls back to pi`)
    }

    const bot: Record<string, unknown> = { agent: 'pi' }
    applyMetaPatch(bot, { agent: 'cline' })
    assert.equal(bot.agent, 'cline')
    applyMetaPatch(bot, { agent: 'zcode' })
    assert.equal(bot.agent, 'cline', 'an illegal agent is never written by a meta patch')
  } finally {
    fixture.cleanup()
  }
})

test('a created Bot gets a cleaned name and a valid agent', () => {
  const fixture = makeFixture()
  try {
    const created = botFromCreateOp(
      {
        kind: 'create-bot',
        botName: '  Bad\u0001Name  ',
        targetFolder: 'delta-bot',
        fullCreateSpec: { meta: { agent: 'not-an-agent' }, avatar: {} },
      },
      { botsRoot: fixture.botsRoot },
      { id: 'group-bots' },
      [],
    )
    assert.equal(created.bot.name, 'Bad Name')
    assert.equal(created.bot.agent, 'pi')
    assert.ok(String(created.bot.name).length <= 64)

    const long = botFromCreateOp(
      {
        kind: 'create-bot',
        botName: 'x'.repeat(200),
        targetFolder: 'long-bot',
        fullCreateSpec: { meta: { agent: 'claude' }, avatar: {} },
      },
      { botsRoot: fixture.botsRoot },
      { id: 'group-bots' },
      [],
    )
    assert.equal(String(long.bot.name).length, 64)
    assert.equal(long.bot.agent, 'claude')
    assert.equal(sanitizeBotName('\u0000\u0001'), 'Bot')
  } finally {
    fixture.cleanup()
  }
})

test('a successful transaction drains the queue even when nothing was applied', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const ops: PendingOp[] = [
      {
        id: 'op-noop',
        kind: 'update-bot',
        identityKey: 'd'.repeat(64),
        botName: 'Missing',
        botId: 'bot-missing',
        targetFolder: 'missing-bot',
        summary: 'no-op update',
        createdAt: Date.now(),
      },
    ]
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops })
    const jobPath = writeJob(fixture, orca.pid, { ops })
    await runHelper(jobPath)
    await orca.exited

    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as {
      status: string
      appliedCount: number
    }
    assert.equal(result.status, 'succeeded')
    assert.equal(result.appliedCount, 0)
    assert.equal(existsSync(fixture.queuePath), false, 'an empty application still clears the queue')
  } finally {
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

test('a live lock makes the helper leave the running helper result alone', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const ops = buildOps().filter((op) => op.kind === 'update-bot')
    saveQueue(fixture.queuePath, { schemaVersion: 1, ops })
    const jobPath = writeJob(fixture, orca.pid, { ops })
    writeFileSync(join(fixture.pluginDataDir, 'apply-helper.lock'), String(process.pid))
    const existing = {
      jobId: 'running-helper',
      status: 'succeeded',
      appliedCount: 9,
      appliedSummaries: [],
      finishedAt: 1,
    }
    writeFileSync(fixture.resultPath, JSON.stringify(existing, null, 2))

    const run = await runHelper(jobPath)
    assert.equal(run.code, 1)
    const result = JSON.parse(readFileSync(fixture.resultPath, 'utf8')) as { jobId: string; appliedCount: number }
    assert.equal(result.jobId, 'running-helper')
    assert.equal(result.appliedCount, 9, 'a lock conflict never overwrites a running helper result')
  } finally {
    try {
      process.kill(orca.pid, 'SIGKILL')
    } catch {
      // the dummy may already be gone
    }
    orca.exited.catch(() => undefined)
    fixture.cleanup()
  }
})

// ---------------------------------------------------------------- 0.1.3: Agent launch defaults

test('readLocalSnapshot reads settings.agentLaunchChoices and keeps only well-formed values', () => {
  const fixture = makeFixture({
    agentLaunchChoices: {
      pi: { model: 'm1', options: { effort: 'high', bogus: 5 } },
      claude: { model: 7 },
      codex: { options: {} },
      goose: 'not-an-object',
    },
    theme: 'dark',
  })
  try {
    const snapshot = readLocalSnapshot(fixture.dbPath)
    assert.deepEqual(JSON.parse(JSON.stringify(snapshot.agentLaunchChoices)), {
      pi: { model: 'm1', options: { effort: 'high' } },
    })
    assert.equal(Object.getPrototypeOf(snapshot.agentLaunchChoices), null, 'the map has no prototype')
    assert.equal(snapshot.agentLaunchChoices['constructor'], undefined)
  } finally {
    fixture.cleanup()
  }
})

test('an agentLaunchChoices payload cannot pollute the prototype chain', () => {
  const fixture = makeFixture({
    agentLaunchChoices: JSON.parse(
      '{"__proto__":{"model":"evil"},"constructor":{"model":"evil"},"pi":{"model":"m1"}}',
    ),
  })
  try {
    const snapshot = readLocalSnapshot(fixture.dbPath)
    assert.equal(Object.getPrototypeOf(snapshot.agentLaunchChoices), null)
    assert.deepEqual(
      snapshot.agentLaunchChoices['constructor'],
      { model: 'evil' },
      'a payload key named constructor stays plain data, never Object.prototype.constructor',
    )
    assert.equal(snapshot.agentLaunchChoices['toString'], undefined, 'inherited names are not resolvable')
    assert.equal(({} as Record<string, unknown>).model, undefined, 'Object.prototype stays untouched')
    assert.deepEqual(Object.keys(snapshot.agentLaunchChoices), ['__proto__', 'constructor', 'pi'])
  } finally {
    fixture.cleanup()
  }
})

test('a missing or corrupt settings payload is an empty launch map', () => {
  const fixture = makeFixture()
  try {
    assert.deepEqual(readLocalSnapshot(fixture.dbPath).agentLaunchChoices, {})
    const db = new DatabaseSync(fixture.dbPath)
    const payload = '{not json'
    db.prepare(
      'insert into profile_state_documents (domain, payload, domain_version, revision, updated_at, content_hash) values (?, ?, ?, ?, ?, ?)',
    ).run('settings', payload, 1, 999, Date.now(), computeContentHash(payload))
    db.close()
    assert.deepEqual(readLocalSnapshot(fixture.dbPath).agentLaunchChoices, {})
  } finally {
    fixture.cleanup()
  }
})

test('switching the agent drops the other half of the launch picks too', () => {
  const bot: Record<string, unknown> = { agent: 'pi', launch: { model: 'pi-model', options: { piOnly: '1' } } }
  applyMetaPatch(bot, { agent: 'claude', launch: { model: 'claude-sonnet' } })
  assert.deepEqual(bot.launch, { model: 'claude-sonnet' }, 'the pi options do not follow the Bot to claude')

  const optionsOnly: Record<string, unknown> = {
    agent: 'pi',
    launch: { model: 'pi-model', options: { piOnly: '1' } },
  }
  applyMetaPatch(optionsOnly, { agent: 'claude', launch: { options: { effort: 'high' } } })
  assert.deepEqual(optionsOnly.launch, { options: { effort: 'high' } })

  const sameAgent: Record<string, unknown> = {
    agent: 'pi',
    launch: { model: 'pi-model', options: { piOnly: '1' } },
  }
  applyMetaPatch(sameAgent, { launch: { model: 'pi-model-2' } })
  assert.deepEqual(
    sameAgent.launch,
    { model: 'pi-model-2', options: { piOnly: '1' } },
    'the same agent keeps its other field',
  )
})

test('a queued agent switch never carries the previous launch into the new agent', () => {
  const update = (id: string, metaPatch: PendingOp['metaPatch']): PendingOp => ({
    id,
    kind: 'update-bot',
    identityKey: 'k'.repeat(64),
    botName: 'Alpha',
    targetFolder: 'alpha-bot',
    summary: 'update',
    createdAt: 1,
    ...(metaPatch ? { metaPatch } : {}),
  })
  const switched = enqueueOp(
    { schemaVersion: 1, ops: [update('op-1', { launch: { model: 'pi-model', options: { piOnly: '1' } } })] },
    update('op-2', { agent: 'claude', launch: { model: 'claude-sonnet' } }),
  )
  assert.equal(switched.ops.length, 1, 'the two updates merge into one queued op')
  assert.deepEqual(switched.ops[0].metaPatch, { agent: 'claude', launch: { model: 'claude-sonnet' } })

  const dropped = enqueueOp(
    { schemaVersion: 1, ops: [update('op-1', { launch: { model: 'pi-model' } })] },
    update('op-2', { agent: 'claude' }),
  )
  assert.deepEqual(dropped.ops[0].metaPatch, { agent: 'claude' }, 'an agent switch without a launch drops it')

  const merged = enqueueOp(
    { schemaVersion: 1, ops: [update('op-1', { launch: { model: 'a' } })] },
    update('op-2', { launch: { options: { effort: 'high' } } }),
  )
  assert.deepEqual(merged.ops[0].metaPatch, { launch: { model: 'a', options: { effort: 'high' } } })
})

test('two legacy update-bot ops with the same name but different botId are never merged across ids', () => {
  const update = (id: string, botId: string, metaPatch: PendingOp['metaPatch']): PendingOp => ({
    id,
    kind: 'update-bot',
    identityKey: 'k'.repeat(64),
    botName: 'Alpha',
    botId,
    targetFolder: 'alpha-bot',
    summary: 'update',
    createdAt: 1,
    ...(metaPatch ? { metaPatch } : {}),
  })
  const kept = enqueueOp(
    { schemaVersion: 1, ops: [update('op-1', 'bot-a', { itemsStale: 3 })] },
    update('op-2', 'bot-b', { itemsStale: 7 }),
  )
  assert.equal(kept.ops.length, 2, 'different botId entries stay independent, never merged across ids')
  assert.deepEqual(kept.ops.map((op) => op.botId).sort(), ['bot-a', 'bot-b'])
  assert.deepEqual(kept.ops.find((op) => op.botId === 'bot-a')?.metaPatch, { itemsStale: 3 })
  assert.deepEqual(kept.ops.find((op) => op.botId === 'bot-b')?.metaPatch, { itemsStale: 7 })

  const merged = enqueueOp(
    { schemaVersion: 1, ops: [update('op-1', 'bot-a', { itemsStale: 3 })] },
    update('op-2', 'bot-a', { itemsStale: 7 }),
  )
  assert.equal(merged.ops.length, 1, 'the same botId still merges into one queued op')
  assert.deepEqual(merged.ops[0].metaPatch, { itemsStale: 7 })
})

test('switching the agent without a launch patch clears the old launch picks', () => {
  const switched: Record<string, unknown> = { agent: 'pi', launch: { model: 'm1', options: { effort: 'high' } } }
  applyMetaPatch(switched, { agent: 'claude' })
  assert.equal(switched.agent, 'claude')
  assert.equal('launch' in switched, false, "the old agent's model never follows the Bot to a new agent")

  const kept: Record<string, unknown> = { agent: 'pi', launch: { model: 'm1' } }
  applyMetaPatch(kept, { agent: 'claude', launch: { model: 'm2' } })
  assert.deepEqual(kept.launch, { model: 'm2' }, 'an explicit launch in the same patch wins')

  const untouched: Record<string, unknown> = { agent: 'pi', launch: { model: 'm1' } }
  applyMetaPatch(untouched, { itemsStale: 7 })
  assert.deepEqual(untouched.launch, { model: 'm1' }, 'an unchanged agent keeps its launch')
})

// --- 0.3.1 → 0.4.0 legacy queue & transaction defence ------------------------------------------

test('loadQueue migrates legacy name+description identity keys and dedupes collapsed ops', () => {
  const fixture = makeFixture()
  try {
    const legacyKey = (name: string, desc: string): string => sha256(JSON.stringify([name, desc]))
    const legacy = {
      schemaVersion: 1,
      ops: [
        { id: 'op-a', kind: 'create-bot', identityKey: legacyKey('Foo', 'Old desc'), botName: 'Foo', targetFolder: 'foo-bot', summary: 'create Foo', createdAt: 1 },
        { id: 'op-b', kind: 'create-bot', identityKey: legacyKey('Foo', 'New desc'), botName: 'Foo', targetFolder: 'foo-bot', summary: 'create Foo again', createdAt: 2 },
        { id: 'op-c', kind: 'delete-bot', identityKey: legacyKey('Bar', 'x'), botName: 'Bar', botId: 'bot-beta', folderWorkspaceId: 'ws-beta', targetFolder: 'beta-bot', summary: 'delete Bar', createdAt: 3 },
      ],
    }
    writeFileSync(fixture.queuePath, JSON.stringify(legacy))
    const queue = loadQueue(fixture.queuePath)
    const fooOps = queue.ops.filter((op) => op.botName === 'Foo')
    assert.equal(fooOps.length, 1, 'two legacy Foo creates collapse into a single create')
    assert.equal(fooOps[0].identityKey, computeIdentityKey('Foo'), 'the legacy key is re-derived from the name')
    assert.equal(queue.ops.find((op) => op.botName === 'Bar')?.identityKey, computeIdentityKey('Bar'))
    assert.equal(queue.ops.length, 2, 'Foo (once) and Bar survive; no duplicate create remains')
  } finally {
    fixture.cleanup()
  }
})

test('findTargetConflict blocks a create whose botName matches an existing Bot even if the baseline key is stale', () => {
  const fixture = makeFixture()
  try {
    const snapshot = readLocalSnapshot(fixture.dbPath)
    const bots = snapshot.bots as unknown as Record<string, unknown>[]
    const staleKey = sha256(JSON.stringify(['Alpha', 'old description']))
    const ops: PendingOp[] = [
      {
        id: 'op-create-alpha',
        kind: 'create-bot',
        identityKey: staleKey,
        botName: 'Alpha',
        targetFolder: 'delta-bot',
        summary: 'create Alpha again',
        createdAt: 0,
      },
    ]
    const baselines = buildTargetBaselines(snapshot, ops)
    assert.match(
      String(findTargetConflict(ops, bots, baselines, fixture.botsRoot)),
      /Bot bot-alpha already has the identity of the queued create of Alpha/,
      'op.botName is checked through the name-only formula even when the baseline key is a stale 0.3.1 hash',
    )
  } finally {
    fixture.cleanup()
  }
})

test('botFromCreateOp refuses to create a second Bot with an existing name', () => {
  const fixture = makeFixture()
  try {
    const existing = [{ id: 'bot-alpha', name: 'Alpha', folder: 'alpha-bot' }]
    assert.throws(
      () =>
        botFromCreateOp(
          {
            kind: 'create-bot',
            botName: 'Alpha',
            targetFolder: 'alpha-2',
            fullCreateSpec: { meta: { agent: 'pi' }, avatar: {} },
          },
          { botsRoot: fixture.botsRoot },
          { id: 'group-bots' },
          existing,
        ),
      /同名/,
    )
  } finally {
    fixture.cleanup()
  }
})
