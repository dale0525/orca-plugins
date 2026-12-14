#!/usr/bin/env node
// Detached helper that applies queued Bot changes to `profile-state.db`.
//
// It runs outside Orca's process tree on purpose: the only safe moment to write Orca's WAL database is
// after Orca has exited. Pure ESM with no imports outside Node's standard library, so it needs no
// transpile step and no dependencies. Everything it needs arrives in one job JSON file.
//
// Six steps: lock -> wait for Orca to exit -> consistent backup -> CAS-checked transaction ->
// ownership-gated directory finalisation -> write the result and bring Orca back.
import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { backup, DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const QUIT_TIMEOUT_MS = 25_000
const TERM_GRACE_MS = 5_000
const POLL_MS = 250
/** After a refused `osascript` quit, only this long confirms Orca is really still there. */
const OSASCRIPT_FALLBACK_WAIT_MS = 1_000
const SQLITE_LOCK_TIMEOUT_MS = 5_000
const KEEP_BACKUPS = 5
const FOLDER_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g
const BOT_NAME_MAX_LENGTH = 64
/**
 * The authoritative Orca `BotSchema.agent` enumeration (Stage 1 §3.3). An unknown value would make
 * Orca reject the Bot record, so callers downgrade it to `pi` instead of failing the queue.
 */
const BOT_AGENTS = new Set([
  'claude',
  'codex',
  'antigravity',
  'grok',
  'opencode',
  'omp',
  'pi',
  'cursor',
  'hermes',
  'copilot',
  'opencode2',
  'kimi',
  'kiro',
  'aug',
  'goose',
  'kilo',
  'mimo-code',
  'gemini',
  'droid',
  'qwen-code',
  'cline',
  'devin',
  'codebuddy',
  'dsh',
  'qoder-cn',
])
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error && error.code === 'EPERM'
  }
}

async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true
    await sleep(POLL_MS)
  }
  return !isAlive(pid)
}

function sha256(text) {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

export function identityKeyOf(name) {
  return sha256(JSON.stringify([String(name ?? '').trim().normalize('NFC')]))
}

function readJson(file, fallback = null) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function acquireLock(lockPath, log) {
  const release = () => {
    try {
      unlinkSync(lockPath)
    } catch {
      // already gone
    }
  }
  try {
    writeFileSync(lockPath, String(process.pid), { flag: 'wx' })
    return release
  } catch {
    let holder = NaN
    try {
      holder = Number(readFileSync(lockPath, 'utf8').trim())
    } catch {
      holder = NaN
    }
    if (Number.isFinite(holder) && holder > 0 && isAlive(holder)) {
      const error = new Error(`another apply-helper (pid ${holder}) is still running`)
      error.lockConflict = true
      throw error
    }
    log(`stale lock from pid ${holder}; taking it over`)
    // Remove and retry `wx` so two helpers racing for the same stale lock cannot both win.
    try {
      unlinkSync(lockPath)
    } catch {
      // another helper may have removed it first
    }
    writeFileSync(lockPath, String(process.pid), { flag: 'wx' })
    return release
  }
}

function pruneBackups(profileDir, log) {
  let entries = []
  try {
    entries = readdirSync(profileDir)
  } catch {
    return
  }
  const mine = entries
    .filter((name) => name.startsWith('profile-state.db.backup.') && name.includes('-bot-sync-'))
    .sort()
  const surplus = mine.slice(0, Math.max(0, mine.length - KEEP_BACKUPS))
  for (const name of surplus) {
    try {
      rmSync(join(profileDir, name), { force: true })
    } catch {
      log(`could not remove old backup ${name}`)
    }
  }
}

/** After Orca exits, its WAL connection can linger for a moment; wait for a real write lock. */
async function waitForSqliteLock(dbPath, log) {
  const deadline = Date.now() + SQLITE_LOCK_TIMEOUT_MS
  while (Date.now() < deadline) {
    let db = null
    try {
      db = new DatabaseSync(dbPath)
      db.exec('PRAGMA busy_timeout = 500')
      db.exec('BEGIN IMMEDIATE')
      db.exec('ROLLBACK')
      db.close()
      return true
    } catch {
      try {
        if (db) db.close()
      } catch {
        // ignore a close failure on the probe connection
      }
      await sleep(POLL_MS)
    }
  }
  log('the SQLite write lock is still held after the grace period')
  return false
}

/** The Bot fields bot-sync writes; a semantic CAS baseline watches exactly these. */
export const SYNC_FIELDS = [
  'name',
  'agent',
  'launch',
  'itemsStale',
  'lookAround',
  'avatar',
  'avatarColor',
  'avatarOutfit',
  'avatarRevision',
]

/** The `lookAround` sub-fields bot-sync syncs; `since` is local runtime state, never compared. */
const LOOK_AROUND_SYNC_FIELDS = ['on', 'every', 'weekdaysOnly', 'focus']

/**
 * The Bot fields a baseline compares, normalised the same way on both sides: `null` for absent, and
 * `lookAround` trimmed to its sync fields so a flushed `lookAround.since` cannot look like an edit.
 */
export function extractSyncFields(bot) {
  const fields = {}
  for (const field of SYNC_FIELDS) {
    fields[field] = bot && bot[field] !== undefined ? bot[field] : null
  }
  const lookAround = fields.lookAround
  if (lookAround && typeof lookAround === 'object' && !Array.isArray(lookAround)) {
    const normalized = {}
    for (const field of LOOK_AROUND_SYNC_FIELDS) {
      normalized[field] = lookAround[field] === undefined ? null : lookAround[field]
    }
    fields.lookAround = normalized
  }
  return fields
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const entries = Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
  return `{${entries.join(',')}}`
}

function describeOsascriptFailure(failure) {
  const code = typeof failure.code === 'number' ? `exit ${failure.code}` : String(failure.code ?? 'error')
  const stderr = failure.stderr ? String(failure.stderr).trim() : ''
  const message = failure.message ? String(failure.message).trim() : ''
  return [code, stderr, message].filter(Boolean).join(': ')
}

async function requestMacQuit(execFileImpl) {
  return await new Promise((done) => {
    try {
      execFileImpl(
        '/usr/bin/osascript',
        ['-e', 'quit app id "com.stablyai.orca"'],
        (error, _stdout, stderr) => {
          done(error ? { code: error.code, message: error.message, stderr: stderr ?? error.stderr } : null)
        },
      )
    } catch (error) {
      done({ code: error && error.code, message: error && error.message })
    }
  })
}

export async function quitOrca(job, log, deps = {}) {
  const platform = job.platform || process.platform
  const pid = job.orcaMainPid
  if (!Number.isInteger(pid) || pid <= 1) {
    throw new Error(`refusing to quit: orcaMainPid ${String(pid)} is not a usable process id`)
  }
  const execFileImpl = deps.execFile ?? execFile
  const isAliveImpl = deps.isAlive ?? isAlive
  const waitForExitImpl = deps.waitForExit ?? waitForExit
  const killImpl = deps.kill ?? ((target, signal) => process.kill(target, signal))
  const sleepImpl = deps.sleep ?? sleep

  if (!isAliveImpl(pid)) {
    log(`orca main pid ${pid} is already gone`)
    return true
  }
  if (platform === 'darwin') {
    log('asking macOS to quit Orca gracefully')
    const failure = await requestMacQuit(execFileImpl)
    if (failure) {
      // macOS Automation can be denied (-1743) or unreachable; waiting out the full quit timeout
      // would only delay the fallback, so confirm briefly and then ask politely with SIGTERM.
      log(`osascript could not quit Orca (${describeOsascriptFailure(failure)}); falling back to SIGTERM`)
      await sleepImpl(OSASCRIPT_FALLBACK_WAIT_MS)
      if (!isAliveImpl(pid)) return true
      log(`sending SIGTERM to pid ${pid}`)
      try {
        killImpl(pid, 'SIGTERM')
      } catch (error) {
        log(`SIGTERM failed: ${error && error.message}`)
      }
    }
  } else if (platform === 'win32') {
    // `/PID` only: `/IM Orca.exe` would also match this helper, and `/F`/`/T` are never used.
    log(`asking Windows to close pid ${pid}`)
    await new Promise((done) => {
      execFileImpl('taskkill', ['/PID', String(pid)], () => done())
    })
  } else {
    log(`sending SIGTERM to pid ${pid}`)
    try {
      killImpl(pid, 'SIGTERM')
    } catch (error) {
      log(`SIGTERM failed: ${error && error.message}`)
    }
  }
  if (await waitForExitImpl(pid, QUIT_TIMEOUT_MS)) return true
  if (platform !== 'win32') {
    log('still running; sending one SIGTERM')
    try {
      killImpl(pid, 'SIGTERM')
    } catch (error) {
      log(`SIGTERM failed: ${error && error.message}`)
    }
    if (await waitForExitImpl(pid, TERM_GRACE_MS)) return true
  } else {
    // Orca's children may still hold the file; wait for the write lock instead of guessing.
    const deadline = Date.now() + TERM_GRACE_MS
    while (Date.now() < deadline) {
      if (!isAliveImpl(pid)) return true
      await sleepImpl(POLL_MS)
    }
  }
  return !isAliveImpl(pid)
}

/**
 * A Bot that is not the queued target but already shares its `identityKey` (the same name), e.g.
 * because Orca gave an externally created duplicate the folder `<targetFolder>-2`. Identity is the
 * name alone, so no SOUL.md read is needed.
 */
function findIdentityDuplicate(bots, deletedBotIds, identityKey, targetFolder) {
  for (const bot of bots) {
    if (!bot || typeof bot.id !== 'string' || deletedBotIds.has(bot.id)) continue
    if (typeof bot.folder !== 'string' || !FOLDER_RE.test(bot.folder)) continue
    // The staged folder of the queued create carries the remote SOUL.md but no Bot record.
    if (bot.folder === targetFolder) continue
    if (identityKeyOf(bot.name) === identityKey) return bot
  }
  return null
}

/**
 * A whole-domain hash can never be the only gate: Orca flushes `lastActivityAt`, `isUnread` and other
 * unrelated rows while it shuts down. With per-target baselines a flush passes and only an edit to a
 * Bot this job actually touches is a conflict. Returns `null` when nothing conflicts.
 *
 * Ops are checked in queue order, so a `create-bot` may only take a folder (or an identity) that a
 * preceding `delete-bot` in the same batch released.
 */
export function findTargetConflict(ops, bots, baselines, botsRoot) {
  if (!baselines || typeof baselines !== 'object' || Array.isArray(baselines)) {
    return 'the job carries no usable target baselines'
  }
  const botById = new Map()
  for (const bot of bots) {
    if (bot && typeof bot.id === 'string') botById.set(bot.id, bot)
  }
  // Only a preceding delete-bot in this batch releases a Bot; anything else is an external owner.
  const deletedBotIds = new Set()
  const normalized = new Map()
  const fieldsOf = (bot) => {
    if (!normalized.has(bot)) normalized.set(bot, extractSyncFields(bot))
    return normalized.get(bot)
  }

  for (const op of ops) {
    if (!Object.hasOwn(baselines, op.id)) {
      return `no target baseline for the queued ${op.kind} of ${op.botName}`
    }
    const baseline = baselines[op.id]
    if (!baseline || typeof baseline !== 'object' || baseline.kind !== op.kind) {
      return `the target baseline of the queued ${op.kind} of ${op.botName} does not match`
    }
    if (op.kind === 'update-bot') {
      const bot = op.botId ? botById.get(op.botId) : undefined
      if (!bot) {
        if (!baseline.fields) continue
        return `Bot ${op.botId} was deleted outside bot-sync`
      }
      if (!baseline.fields) return `Bot ${op.botId} appeared outside bot-sync`
      const actual = fieldsOf(bot)
      for (const field of SYNC_FIELDS) {
        const expected = baseline.fields[field] === undefined ? null : baseline.fields[field]
        if (canonicalJson(actual[field]) !== canonicalJson(expected)) {
          return `${field} of Bot ${op.botId} changed outside bot-sync`
        }
      }
      continue
    }
    if (op.kind === 'create-bot') {
      const occupant = bots.find((bot) => bot && bot.folder === baseline.targetFolder)
      if (occupant && !deletedBotIds.has(occupant.id)) {
        return `folder ${baseline.targetFolder} is already used by another Bot`
      }
      const identityCandidates = [identityKeyOf(op.botName)]
      if (typeof baseline.identityKey === 'string' && baseline.identityKey) {
        identityCandidates.push(baseline.identityKey)
      }
      for (const identityKey of identityCandidates) {
        const duplicate = findIdentityDuplicate(bots, deletedBotIds, identityKey, baseline.targetFolder)
        if (duplicate) {
          return `Bot ${duplicate.id} already has the identity of the queued create of ${op.botName}`
        }
      }
      continue
    }
    const bot = op.botId ? botById.get(op.botId) : undefined
    if (!bot) {
      const occupant = bots.find(
        (entry) => entry && entry.folder === baseline.folder && !deletedBotIds.has(entry.id),
      )
      if (occupant) return `folder ${baseline.folder} of Bot ${op.botId} is now used by another Bot`
      continue
    }
    if (typeof baseline.folder === 'string' && bot.folder !== baseline.folder) {
      return `folder of Bot ${op.botId} changed outside bot-sync`
    }
    if (typeof op.botId === 'string') deletedBotIds.add(op.botId)
  }
  return null
}

export function ensureBotsGroup(projectGroups, job) {
  const existing = projectGroups.find(
    (group) => group && group.name === 'Bots' && group.parentPath === job.botsRoot,
  )
  if (existing) return { group: existing, created: false }
  const now = Date.now()
  const group = {
    id: randomUUID(),
    name: 'Bots',
    parentPath: job.botsRoot,
    connectionId: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: now,
    updatedAt: now,
  }
  projectGroups.push(group)
  return { group, created: true }
}

export function sanitizeBotName(value) {
  const raw = typeof value === 'string' ? value : ''
  const cleaned = raw.replace(CONTROL_CHARS_RE, ' ').trim().slice(0, BOT_NAME_MAX_LENGTH).trim()
  return cleaned || 'Bot'
}

export function botFromCreateOp(op, job, group, existingBots) {
  const now = Date.now()
  const meta = (op.fullCreateSpec && op.fullCreateSpec.meta) || {}
  const avatar = (op.fullCreateSpec && op.fullCreateSpec.avatar) || {}
  const folder = FOLDER_RE.test(op.targetFolder) ? op.targetFolder : null
  if (!folder) throw new Error(`create-bot target folder ${op.targetFolder} is not a valid folder name`)
  if (existingBots.some((bot) => bot && bot.folder === folder)) {
    throw new Error(`folder ${folder} is already used by another Bot`)
  }
  const name = sanitizeBotName(op.botName)
  if (
    existingBots.some(
      (bot) => bot && typeof bot.name === 'string' && identityKeyOf(bot.name) === identityKeyOf(name),
    )
  ) {
    throw new Error(`Bot「${name}」与已存在的 Bot 同名，无法创建重复身份`)
  }
  const agent = typeof meta.agent === 'string' && BOT_AGENTS.has(meta.agent) ? meta.agent : 'pi'
  const sidebarOrder = existingBots.reduce(
    (highest, bot) => Math.max(highest, Number(bot && bot.sidebarOrder) || 0),
    -1,
  )
  const bot = {
    id: randomUUID(),
    name,
    hostId: 'local',
    folder,
    folderWorkspaceId: randomUUID(),
    agent,
    avatar: avatar.value ?? null,
    avatarColor: avatar.color ?? null,
    avatarOutfit: avatar.outfit ?? null,
    avatarRevision: Math.max(1, Number(avatar.revision) || 1),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    lookAround: meta.lookAround ?? { on: false, every: 'every-4h', weekdaysOnly: true, focus: '' },
    itemsStale: meta.itemsStale ?? 5,
    sidebarOrder: sidebarOrder + 1,
    createdAt: now,
    updatedAt: now,
  }
  if (meta.launch) bot.launch = meta.launch
  const workspace = {
    id: bot.folderWorkspaceId,
    projectGroupId: group.id,
    name: bot.name,
    folderPath: join(job.botsRoot, folder),
    connectionId: null,
    creatorProvenance: { kind: 'host' },
    linkedTask: null,
    linkedTaskSourceContext: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: now,
    createdWithAgent: bot.agent,
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now,
  }
  return { bot, workspace }
}

export function applyMetaPatch(bot, patch) {
  if (!patch || typeof patch !== 'object') return
  const previousAgent = bot.agent
  if (typeof patch.agent === 'string' && BOT_AGENTS.has(patch.agent)) bot.agent = patch.agent
  // Orca drops a Bot's launch picks when its agent changes: the old agent's model and options do not
  // exist on the new one. Only an explicit `launch` in the same patch may keep or replace them.
  if (patch.launch === undefined && previousAgent !== bot.agent) delete bot.launch
  if (patch.launch === null) {
    delete bot.launch
  } else if (patch.launch && typeof patch.launch === 'object') {
    // A new agent starts from an empty base: only what this patch states may survive, never the old
    // agent's other half of `launch`.
    const launch = previousAgent === bot.agent ? { ...(bot.launch || {}) } : {}
    if (patch.launch.model === null) delete launch.model
    else if (patch.launch.model !== undefined) launch.model = patch.launch.model
    if (patch.launch.options === null) delete launch.options
    else if (patch.launch.options !== undefined) launch.options = patch.launch.options
    if (Object.keys(launch).length > 0) bot.launch = launch
    else delete bot.launch
  }
  if (patch.itemsStale === null) delete bot.itemsStale
  else if (patch.itemsStale !== undefined) bot.itemsStale = patch.itemsStale
  if (patch.lookAround === null) delete bot.lookAround
  else if (patch.lookAround && typeof patch.lookAround === 'object') {
    bot.lookAround = { ...(bot.lookAround || {}), ...patch.lookAround }
  }
}

export function applyAvatarPatch(bot, patch) {
  if (!patch || typeof patch !== 'object') return false
  let changed = false
  if (patch.value !== undefined && patch.value !== bot.avatar) {
    bot.avatar = patch.value
    changed = true
  }
  if (patch.color !== undefined && patch.color !== bot.avatarColor) {
    bot.avatarColor = patch.color
    changed = true
  }
  if (patch.outfit !== undefined && patch.outfit !== bot.avatarOutfit) {
    bot.avatarOutfit = patch.outfit
    changed = true
  }
  if (changed) bot.avatarRevision = (Number(bot.avatarRevision) || 0) + 1
  return changed
}

/**
 * Mirrors the avatar fields bot-sync just wrote to `profile-state.db` into the Bot's own `bot.json`, so
 * the folder record never drifts from the registry. Only `avatar` and `avatarRevision` are replaced;
 * every other key is preserved. Every path is validated against symlinks first, so a pre-placed or
 * dangling `bot.json` link can never redirect the write outside the Bot folder. A missing `bot.json`, a
 * file that is not a regular file, or a file that does not prove ownership by this Bot is left alone.
 * The write is atomic: a random same-directory temp file (exclusive, 0600) is renamed into place.
 */
function syncBotJsonAvatar(job, update, log) {
  const folder = update.targetFolder
  if (typeof folder !== 'string' || !FOLDER_RE.test(folder)) return
  const bot = update.bot
  // The queue entry and the Bot record must agree on the folder, or we would write the wrong file.
  if (!bot || bot.folder !== folder) {
    log(`update-bot ${update.botName}: target folder does not match the Bot folder; bot.json left untouched`)
    return
  }
  let realBotsRoot
  try {
    realBotsRoot = realpathSync(job.botsRoot)
  } catch {
    realBotsRoot = resolve(job.botsRoot)
  }
  const targetDir = join(job.botsRoot, folder)
  // Gate 1: the Bot folder must be a real directory (never a symlink) inside the Bot root.
  let dirStat
  try {
    dirStat = lstatSync(targetDir)
  } catch {
    return
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    log(`update-bot ${update.botName}: refused, the Bot folder is not a real directory`)
    return
  }
  let realTargetDir
  try {
    realTargetDir = realpathSync(targetDir)
  } catch (error) {
    log(`update-bot ${update.botName}: refused, cannot resolve the Bot folder: ${error && error.message}`)
    return
  }
  if (dirname(realTargetDir) !== realBotsRoot) {
    log(`update-bot ${update.botName}: refused, the Bot folder is outside the Bot root`)
    return
  }
  const file = join(targetDir, 'bot.json')
  // Gate 2: bot.json must exist as a regular file (never a symlink) that resolves inside the folder.
  let fileStat
  try {
    fileStat = lstatSync(file)
  } catch {
    return
  }
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    log(`update-bot ${update.botName}: refused, bot.json is not a regular file`)
    return
  }
  let realFile
  try {
    realFile = realpathSync(file)
  } catch (error) {
    log(`update-bot ${update.botName}: refused, cannot resolve bot.json: ${error && error.message}`)
    return
  }
  if (dirname(realFile) !== realTargetDir) {
    log(`update-bot ${update.botName}: refused, bot.json is outside the Bot folder`)
    return
  }
  // Gate 3: bot.json must carry a string id that proves this Bot owns it.
  const existing = readJson(realFile)
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return
  if (typeof existing.id !== 'string' || typeof bot.id !== 'string' || existing.id !== bot.id) {
    log(`update-bot ${update.botName}: bot.json cannot be proven to belong to this Bot; left untouched`)
    return
  }
  const next = { ...existing, avatar: bot.avatar, avatarRevision: bot.avatarRevision }
  const temp = `${file}.bot-sync-${randomBytes(6).toString('hex')}.tmp`
  try {
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    renameSync(temp, file)
    log(`update-bot ${update.botName}: synced bot.json avatar/avatarRevision`)
  } catch (error) {
    log(`update-bot ${update.botName}: could not sync bot.json: ${error && error.message}`)
  } finally {
    try {
      unlinkSync(temp)
    } catch {
      // the temp file was renamed into place or never created
    }
  }
}

function finaliseDirectories(job, ops, log) {
  const botsRoot = job.botsRoot
  let realBotsRoot = null
  try {
    realBotsRoot = realpathSync(botsRoot)
  } catch {
    realBotsRoot = resolve(botsRoot)
  }
  for (const op of ops) {
    const targetDir = join(botsRoot, op.targetFolder)
    if (op.kind === 'create-bot') {
      const marker = join(targetDir, '.bot-sync-pending-create')
      if (existsSync(marker)) {
        try {
          unlinkSync(marker)
          log(`create-bot ${op.botName}: cleared the pending marker`)
        } catch (error) {
          log(`create-bot ${op.botName}: could not clear the marker: ${error && error.message}`)
        }
      }
      continue
    }
    if (op.kind !== 'delete-bot') continue
    // Four gates, in order. Any failure leaves the folder alone.
    if (!FOLDER_RE.test(op.targetFolder)) {
      log(`delete-bot ${op.botName}: refused, folder name is not portable`)
      continue
    }
    let stat
    try {
      stat = lstatSync(targetDir)
    } catch {
      log(`delete-bot ${op.botName}: folder is already gone`)
      continue
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      log(`delete-bot ${op.botName}: refused, target is not a real directory`)
      continue
    }
    let realTarget = null
    try {
      realTarget = realpathSync(targetDir)
    } catch (error) {
      log(`delete-bot ${op.botName}: refused, cannot resolve the folder: ${error && error.message}`)
      continue
    }
    if (dirname(realTarget) !== realBotsRoot) {
      log(`delete-bot ${op.botName}: refused, folder is outside the Bot root`)
      continue
    }
    const botJsonPath = join(targetDir, 'bot.json')
    // Gate 3: a valid, regular bot.json inside the folder whose id equals the queued Bot id is the
    // ONLY proof of ownership. A missing bot.json is refused outright (there is no fallback); a
    // symlinked, directory or invalid-JSON bot.json is refused instead of being trusted.
    let botJsonStat
    try {
      botJsonStat = lstatSync(botJsonPath)
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        log(`delete-bot ${op.botName}: refused, bot.json is missing so the folder cannot be proven to belong to this Bot`)
      } else {
        log(`delete-bot ${op.botName}: refused, cannot stat bot.json: ${error && error.message}`)
      }
      continue
    }
    if (botJsonStat.isSymbolicLink() || !botJsonStat.isFile()) {
      log(`delete-bot ${op.botName}: refused, bot.json is not a regular file`)
      continue
    }
    let realBotJson
    try {
      realBotJson = realpathSync(botJsonPath)
    } catch (error) {
      log(`delete-bot ${op.botName}: refused, cannot resolve bot.json: ${error && error.message}`)
      continue
    }
    if (dirname(realBotJson) !== realTarget) {
      log(`delete-bot ${op.botName}: refused, bot.json is outside the Bot folder`)
      continue
    }
    const botJson = readJson(realBotJson)
    if (!botJson || typeof botJson !== 'object' || Array.isArray(botJson)) {
      log(`delete-bot ${op.botName}: refused, bot.json is not a valid object`)
      continue
    }
    if (typeof botJson.id !== 'string' || op.botId === undefined || botJson.id !== op.botId) {
      log(`delete-bot ${op.botName}: refused, the folder cannot be proven to belong to this Bot`)
      continue
    }
    rmSync(targetDir, { recursive: true, force: true })
    log(`delete-bot ${op.botName}: removed ${targetDir}`)
  }
}

export function safeRelaunchTarget(target, platform) {
  if (typeof target !== 'string' || target.length === 0) return false
  if (!isAbsolute(target)) return false
  if (target.startsWith('-')) return false
  if (!existsSync(target)) return false
  if (platform === 'darwin' && !target.endsWith('.app')) return false
  if (platform === 'win32' && !/\.exe$/i.test(target)) return false
  return true
}

/**
 * Orca runs its plugin host with `ELECTRON_RUN_AS_NODE=1` and its own IPC channel variables. Handing
 * those to the relaunched app makes Electron start as a headless Node script that exits at once, so
 * every relaunch path builds its environment from here instead of inheriting `process.env`.
 * Windows environment keys are case insensitive, so the match is too.
 */
export function buildRelaunchEnv(base = process.env) {
  const env = { ...base }
  for (const key of Object.keys(env)) {
    if (RELAUNCH_ENV_DROP.has(key.toUpperCase())) delete env[key]
  }
  return env
}

const RELAUNCH_ENV_DROP = new Set([
  'ELECTRON_RUN_AS_NODE',
  'NODE_CHANNEL_FD',
  'NODE_CHANNEL_SERIALIZATION_MODE',
  'NODE_OPTIONS',
  'ELECTRON_NO_ATTACH_CONSOLE',
])

const RELAUNCH_BACKOFF_MS = 500
const OPEN_TIMEOUT_MS = 10_000
const OPEN_RETRY_DELAY_MS = 1_000

/** `/usr/bin/open` is awaited so its exit status can be reported instead of assumed. */
function openOnce(execFileImpl, args, env) {
  return new Promise((resolvePromise) => {
    try {
      execFileImpl('/usr/bin/open', args, { env, timeout: OPEN_TIMEOUT_MS }, (error, stdout, stderr) => {
        if (!error) {
          resolvePromise({ ok: true, detail: '' })
          return
        }
        const detail = [error.message, typeof stderr === 'string' ? stderr.trim() : '']
          .filter(Boolean)
          .join('; ')
        resolvePromise({ ok: false, detail })
      })
    } catch (error) {
      resolvePromise({ ok: false, detail: error && error.message ? error.message : String(error) })
    }
  })
}

/**
 * `spawn` with `shell: false` on every platform. Windows gets the executable directly instead of
 * `cmd.exe /c start`, whose command interpreter would split a path such as `C:\\Users\\R&D\\...`.
 * macOS waits for `open` and retries once with `-n`, because the old instance may still be releasing
 * its LaunchServices registration when the relaunch is attempted.
 */
export async function relaunch(job, log, deps = {}) {
  const platform = job.platform || process.platform
  if (!safeRelaunchTarget(job.relaunchTarget, platform)) {
    log(`refused to relaunch an invalid target: ${String(job.relaunchTarget)}`)
    return false
  }
  const execFileImpl = deps.execFileImpl ?? execFile
  const spawnImpl = deps.spawnImpl ?? spawn
  const sleepImpl = deps.sleepImpl ?? sleep
  const env = buildRelaunchEnv()
  try {
    if (platform === 'darwin') {
      const first = await openOnce(execFileImpl, ['-a', job.relaunchTarget], env)
      if (first.ok) {
        log(`relaunched ${job.relaunchTarget}`)
        return true
      }
      log(`open -a failed (${first.detail}); retrying with -n in ${OPEN_RETRY_DELAY_MS} ms`)
      await sleepImpl(OPEN_RETRY_DELAY_MS)
      const second = await openOnce(execFileImpl, ['-n', '-a', job.relaunchTarget], env)
      if (second.ok) {
        log(`relaunched ${job.relaunchTarget} with -n`)
        return true
      }
      log(`relaunch failed: open -n -a ${job.relaunchTarget}: ${second.detail}`)
      return false
    }
    if (platform === 'win32') {
      // Never `windowsHide: true` here: on Win32 that maps to SW_HIDE and hides Orca's own window.
      const child = spawnImpl(job.relaunchTarget, [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        shell: false,
        env,
      })
      // A detached child cannot report through the parent's exit code; log its spawn failure instead.
      child.on?.('error', (error) => {
        log(`relaunch failed: ${job.relaunchTarget}: ${error && error.message ? error.message : String(error)}`)
      })
      child.unref()
    } else {
      const child = spawnImpl(job.relaunchTarget, [], { detached: true, stdio: 'ignore', env })
      child.on?.('error', (error) => {
        log(`relaunch failed: ${job.relaunchTarget}: ${error && error.message ? error.message : String(error)}`)
      })
      child.unref()
    }
    log(`relaunched ${job.relaunchTarget}`)
    return true
  } catch (error) {
    log(`relaunch failed: ${error && error.message}`)
    return false
  }
}

async function main() {
  const jobPath = process.argv[2]
  if (!jobPath) throw new Error('usage: apply-helper.mjs <job.json>')
  const job = JSON.parse(readFileSync(jobPath, 'utf8'))
  const jobDir = dirname(resolve(jobPath))
  mkdirSync(dirname(job.logPath), { recursive: true })
  const log = (message) => {
    try {
      appendFileSync(job.logPath, `${new Date().toISOString()} ${message}\n`)
    } catch {
      // logging must never abort the transaction
    }
  }
  const writeResult = (result) => {
    writeFileSync(job.resultPath, JSON.stringify(result, null, 2), 'utf8')
  }
  const finish = async (status, applied, summaries, extra = {}) => {
    writeResult({
      jobId: job.jobId,
      status,
      appliedCount: applied,
      appliedSummaries: summaries,
      finishedAt: Date.now(),
      ...extra,
    })
    if (job.skipRelaunch) return
    // Give LaunchServices (macOS) and Chromium's single-instance lock (Windows) time to clear: a
    // relaunch that races the old instance dies before it can show a window.
    const configured = Number(job.relaunchDelayMs)
    const delayMs = Number.isFinite(configured) ? Math.max(0, configured) : RELAUNCH_BACKOFF_MS
    if (delayMs > 0) await sleep(delayMs)
    await relaunch(job, log)
  }

  const releaseLock = acquireLock(join(jobDir, 'apply-helper.lock'), log)
  log(`job ${job.jobId} starting with ${job.ops.length} op(s)`)

  try {
    const quit = await quitOrca(job, log)
    if (!quit) {
      log('Orca did not exit; nothing was written')
      await finish('aborted_orca_still_running', 0, [], {
        errorMessage: 'Orca was still running after 30 seconds; the database was left untouched',
      })
      return
    }

    const profileDir = dirname(job.dbPath)
    if (!(await waitForSqliteLock(job.dbPath, log))) {
      await finish('aborted_orca_still_running', 0, [], {
        errorMessage: 'profile-state.db is still locked after Orca exited; the database was left untouched',
      })
      return
    }
    const db = new DatabaseSync(job.dbPath)
    try {
      db.exec('PRAGMA busy_timeout = 5000')
    } catch {
      // an older SQLite without the pragma is still usable with the lock wait above
    }
    let backupPath
    try {
      const stagingPath = join(profileDir, `profile-state.db.botsync-staging-${job.jobId}.db`)
      await backup(db, stagingPath)
      const verification = new DatabaseSync(stagingPath)
      try {
        verification.exec('PRAGMA journal_mode = DELETE')
        const check = verification.prepare('PRAGMA integrity_check').get()
        const verdict = check ? Object.values(check)[0] : null
        if (verdict !== 'ok') throw new Error(`backup integrity check failed: ${String(verdict)}`)
      } finally {
        verification.close()
      }
      backupPath = join(profileDir, `profile-state.db.backup.${Date.now()}-bot-sync-${job.jobId}.db`)
      renameSync(stagingPath, backupPath)
      pruneBackups(profileDir, log)
      log(`backup written to ${backupPath}`)
    } catch (error) {
      db.close()
      log(`backup failed: ${error && error.message}`)
      await finish('failed', 0, [], { errorMessage: `backup failed: ${error && error.message}` })
      return
    }

    let applied = 0
    const summaries = []
    const botJsonUpdates = []
    try {
      db.exec('BEGIN IMMEDIATE')
      const readDomain = (domain) =>
        db
          .prepare(
            'select payload, domain_version, revision, content_hash from profile_state_documents where domain = ?',
          )
          .get(domain)
      const botsRow = readDomain('bots')
      const workspacesRow = readDomain('folderWorkspaces')
      const groupsRow = readDomain('projectGroups')
      const bots = botsRow ? JSON.parse(botsRow.payload) : []
      const workspaces = workspacesRow ? JSON.parse(workspacesRow.payload) : []
      const groups = groupsRow ? JSON.parse(groupsRow.payload) : []

      const cas = job.casBaseline || {}
      const drifted = []
      for (const domain of ['bots', 'folderWorkspaces']) {
        const row = domain === 'bots' ? botsRow : workspacesRow
        const expected = cas[domain] || { revision: 0, contentHash: '' }
        const actualRevision = row ? Number(row.revision) : 0
        const actualHash = row ? String(row.content_hash) : ''
        if (actualRevision !== Number(expected.revision) || actualHash !== String(expected.contentHash)) {
          drifted.push({ domain, expectedRevision: expected.revision, expectedHash: expected.contentHash, actualRevision, actualHash })
        }
      }
      if (drifted.length > 0) {
        const baselines = job.targetBaselines
        const semantic = Boolean(baselines) && typeof baselines === 'object' && Object.keys(baselines).length > 0
        const conflict = semantic
          ? findTargetConflict(job.ops, bots, baselines, job.botsRoot)
          : 'the job carries no target baselines'
        if (conflict) {
          db.exec('ROLLBACK')
          log(
            `CAS mismatch on ${drifted.map((entry) => entry.domain).join(', ')}: ${conflict}; expected ${drifted
              .map((entry) => `${entry.domain} ${entry.expectedRevision}/${entry.expectedHash}`)
              .join(', ')}, found ${drifted
              .map((entry) => `${entry.domain} ${entry.actualRevision}/${entry.actualHash}`)
              .join(', ')}`,
          )
          db.close()
          await finish('cas_conflict', 0, [], {
            backupPath,
            errorMessage: `profile-state.db changed since the queue was built (${drifted
              .map((entry) => entry.domain)
              .join(', ')}: ${conflict}); the queue is kept`,
          })
          return
        }
        log(
          `whole-domain CAS drifted on ${drifted.map((entry) => entry.domain).join(', ')} but no queued target changed; applying semantically`,
        )
      }

      const botsVersion = botsRow ? Number(botsRow.domain_version) : 1
      const workspacesVersion = workspacesRow ? Number(workspacesRow.domain_version) : 1
      const groupsVersion = groupsRow ? Number(groupsRow.domain_version) : 1

      const metaRow = db.prepare("select value from profile_state_meta where key = 'revision'").get()
      let revision = metaRow ? Number(metaRow.value) : 0

      let botsChanged = false
      let workspacesChanged = false
      let groupsChanged = false

      for (const op of job.ops) {
        if (op.kind === 'create-bot') {
          const ensured = ensureBotsGroup(groups, job)
          if (ensured.created) groupsChanged = true
          const created = botFromCreateOp(op, job, ensured.group, bots)
          bots.push(created.bot)
          workspaces.push(created.workspace)
          botsChanged = true
          workspacesChanged = true
          summaries.push(`创建 Bot「${op.botName}」→ ${created.bot.folder}`)
          applied += 1
          continue
        }
        if (op.kind === 'update-bot') {
          const bot = bots.find((entry) => entry && entry.id === op.botId)
          if (!bot) {
            log(`update-bot ${op.botName}: no Bot with id ${op.botId}; skipped`)
            continue
          }
          applyMetaPatch(bot, op.metaPatch)
          if (applyAvatarPatch(bot, op.avatarPatch)) {
            botJsonUpdates.push({ targetFolder: op.targetFolder, botName: op.botName, bot })
          }
          bot.updatedAt = Date.now()
          botsChanged = true
          summaries.push(`更新 Bot「${op.botName}」`)
          applied += 1
          continue
        }
        if (op.kind === 'delete-bot') {
          const index = bots.findIndex((entry) => entry && entry.id === op.botId)
          if (index >= 0) {
            bots.splice(index, 1)
            botsChanged = true
          }
          // Defence in depth: when the target Bot is already gone but another Bot took its folder, the
          // folder workspace belongs to that other Bot. Never delete it through the folderPath fallback.
          if (index < 0 && bots.some((entry) => entry && entry.folder === op.targetFolder)) {
            log(
              `delete-bot ${op.botName}: folder ${op.targetFolder} now belongs to another Bot; keeping its folder workspace`,
            )
            continue
          }
          const workspaceIndex = workspaces.findIndex(
            (entry) => entry && (entry.id === op.folderWorkspaceId || entry.folderPath === join(job.botsRoot, op.targetFolder)),
          )
          if (workspaceIndex >= 0) {
            workspaces.splice(workspaceIndex, 1)
            workspacesChanged = true
          }
          if (index >= 0 || workspaceIndex >= 0) {
            summaries.push(`删除 Bot「${op.botName}」`)
            applied += 1
          }
          continue
        }
      }

      const upsert = db.prepare(
        'insert into profile_state_documents (domain, payload, domain_version, revision, updated_at, content_hash) values (?, ?, ?, ?, ?, ?) on conflict(domain) do update set payload = excluded.payload, domain_version = excluded.domain_version, revision = excluded.revision, updated_at = excluded.updated_at, content_hash = excluded.content_hash',
      )
      const writeDomain = (domain, payload, version) => {
        revision += 1
        const text = JSON.stringify(payload)
        upsert.run(domain, text, version, revision, Date.now(), sha256(text))
      }
      if (groupsChanged) writeDomain('projectGroups', groups, groupsVersion)
      if (botsChanged) writeDomain('bots', bots, botsVersion)
      if (workspacesChanged) writeDomain('folderWorkspaces', workspaces, workspacesVersion)
      db.prepare(
        "insert into profile_state_meta (key, value) values ('revision', ?) on conflict(key) do update set value = excluded.value",
      ).run(String(revision))
      db.exec('COMMIT')
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      log(`committed ${applied} op(s) at revision ${revision}`)
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // the transaction may already be closed
      }
      db.close()
      log(`transaction failed: ${error && error.message}`)
      await finish('failed', 0, [], {
        backupPath,
        errorMessage: `transaction failed: ${error && error.message}`,
      })
      return
    }
    db.close()

    for (const update of botJsonUpdates) {
      try {
        syncBotJsonAvatar(job, update, log)
      } catch (error) {
        // A non-fatal bot.json write must never block folder cleanup, queue draining or relaunch.
        log(`update-bot ${update.botName}: bot.json sync threw: ${error && error.message}`)
      }
    }
    finaliseDirectories(job, job.ops, log)
    // A successful transaction always drains the queue, even when every op was already applied.
    rmSync(job.pendingQueuePath, { force: true })
    await finish('succeeded', applied, summaries, { backupPath })
  } finally {
    releaseLock()
  }
}

const invokedDirectly =
  typeof process.argv[1] === 'string' && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  main().catch((error) => {
    const message = error && error.message ? error.message : String(error)
    if (error && error.lockConflict) {
      // Never overwrite the result of the helper that is still running.
      process.exitCode = 1
      return
    }
    try {
      const jobPath = process.argv[2]
      if (jobPath) {
        const job = JSON.parse(readFileSync(jobPath, 'utf8'))
        mkdirSync(dirname(job.logPath), { recursive: true })
        appendFileSync(job.logPath, `${new Date().toISOString()} fatal: ${message}\n`)
        writeFileSync(
          job.resultPath,
          JSON.stringify(
            {
              jobId: job.jobId,
              status: 'failed',
              appliedCount: 0,
              appliedSummaries: [],
              errorMessage: message,
              finishedAt: Date.now(),
            },
            null,
            2,
          ),
          'utf8',
        )
      }
    } catch {
      // nothing else can be done
    }
    process.exitCode = 1
  })
}
