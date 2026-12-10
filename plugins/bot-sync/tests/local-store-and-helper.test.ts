import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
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
  deriveRelaunchTarget,
  detectHelperRunner,
  launchSafeRestartHelper,
  loadQueue,
  saveQueue,
  type ApplyJob,
} from '../src/core/pending-queue.ts'
import type { PendingOp } from '../src/shared/types.ts'
import {
  applyAvatarPatch,
  applyMetaPatch,
  botFromCreateOp,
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

function makeFixture(): Fixture {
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

test('the helper refuses to apply when the database changed since the queue was built', async () => {
  const fixture = makeFixture()
  const orca = await spawnDummyOrca()
  try {
    const jobPath = writeJob(fixture, orca.pid)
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


test('the helper relaunches Windows directly and never through cmd.exe', () => {
  const calls: { command: string; args: string[]; options: Record<string, unknown> }[] = []
  const fakeSpawn = (command: string, args: string[], options: Record<string, unknown>) => {
    calls.push({ command, args, options })
    return { unref: () => undefined }
  }
  const logs: string[] = []
  const target = process.execPath

  assert.equal(relaunch({ platform: 'win32', relaunchTarget: target }, (m) => logs.push(m), fakeSpawn), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, target)
  assert.deepEqual(calls[0].args, [])
  assert.equal(calls[0].options.shell, false)
  assert.ok(!calls.some((call) => call.command.toLowerCase().includes('cmd.exe')))

  const refused = relaunch(
    { platform: 'win32', relaunchTarget: 'relative/Orca.exe' },
    (m) => logs.push(m),
    fakeSpawn,
  )
  assert.equal(refused, false)
  assert.equal(calls.length, 1, 'an invalid target never reaches spawn')
  assert.ok(logs.some((line) => line.includes('refused to relaunch')))

  assert.equal(safeRelaunchTarget(target, 'linux'), true)
  assert.equal(safeRelaunchTarget('relative/Orca', 'linux'), false)
  assert.equal(safeRelaunchTarget(`-${target}`, 'linux'), false)
  assert.equal(safeRelaunchTarget('/definitely/missing/Orca', 'linux'), false)
  assert.equal(safeRelaunchTarget(target, 'darwin'), false, 'macOS needs a real .app bundle')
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
