// Reading Orca's `profile-state.db` and writing the Bot folder files. The database is opened read-only
// and only ever read: the cold layer that changes it lives in `apply-helper.mjs`, which runs with Orca
// stopped.
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { resolveContainedPath } from './safe-path.ts'

export interface DomainRow {
  domain: string
  payload: string
  domainVersion: number
  revision: number
  updatedAt: number
  contentHash: string
}

export interface BotRecord {
  id: string
  name: string
  folder: string
  folderWorkspaceId: string
  agent: string
  avatar?: string | null
  avatarColor?: string | null
  avatarOutfit?: string | null
  avatarRevision?: number
  [key: string]: unknown
}

export interface FolderWorkspaceRecord {
  id: string
  projectGroupId?: string
  name: string
  folderPath: string
  [key: string]: unknown
}

export interface ProjectGroupRecord {
  id: string
  name: string
  parentPath?: string
  [key: string]: unknown
}

export interface LocalSnapshot {
  metaRevision: number
  domains: Record<string, DomainRow>
  bots: BotRecord[]
  folderWorkspaces: FolderWorkspaceRecord[]
  projectGroups: ProjectGroupRecord[]
  /**
   * `settings.agentLaunchChoices`: the per-Agent default model and session options Orca falls back
   * to when a Bot has no explicit `bot.launch.model`. Read-only; never written back by this plugin.
   */
  agentLaunchChoices: Record<string, AgentLaunchChoice>
}

export interface AgentLaunchChoice {
  model?: string
  options?: Record<string, string>
}

export interface CasBaseline {
  metaRevision: number
  bots: { revision: number; contentHash: string }
  folderWorkspaces: { revision: number; contentHash: string }
}

/** Orca stores `content_hash = sha256(utf8(payload))`, lowercase hex. */
export function computeContentHash(payload: string): string {
  return createHash('sha256').update(Buffer.from(payload, 'utf8')).digest('hex')
}

function parsePayload<T>(payload: string): T[] {
  try {
    const parsed = JSON.parse(payload) as unknown
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The second layer of Orca's launch model: a Bot without `launch.model` runs on the default of its
 * Agent, which lives in `settings.agentLaunchChoices`. Only well-formed strings are kept, and a
 * missing or corrupt payload is silently an empty map: the panel then simply shows no default.
 */
export function parseAgentLaunchChoices(payload: string | undefined): Record<string, AgentLaunchChoice> {
  if (!payload) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(payload) as unknown
  } catch {
    return {}
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.agentLaunchChoices)) return {}
  // A prototype-less map: a Bot whose agent is named `constructor` or `__proto__` must not resolve to
  // something on `Object.prototype`.
  const choices: Record<string, AgentLaunchChoice> = Object.create(null)
  for (const [agent, raw] of Object.entries(parsed.agentLaunchChoices)) {
    if (!isPlainObject(raw)) continue
    const choice: AgentLaunchChoice = {}
    if (typeof raw.model === 'string' && raw.model) choice.model = raw.model
    if (isPlainObject(raw.options)) {
      const options: Record<string, string> = Object.create(null)
      for (const [key, value] of Object.entries(raw.options)) {
        if (typeof value === 'string') options[key] = value
      }
      if (Object.keys(options).length > 0) choice.options = options
    }
    if (Object.keys(choice).length > 0) choices[agent] = choice
  }
  return choices
}

export function readLocalSnapshot(dbPath: string): LocalSnapshot {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const domains: Record<string, DomainRow> = {}
    const rows = db
      .prepare(
        'select domain, payload, domain_version, revision, updated_at, content_hash from profile_state_documents',
      )
      .all() as {
      domain: string
      payload: string
      domain_version: number
      revision: number
      updated_at: number
      content_hash: string
    }[]
    for (const row of rows) {
      domains[row.domain] = {
        domain: row.domain,
        payload: row.payload,
        domainVersion: row.domain_version,
        revision: row.revision,
        updatedAt: row.updated_at,
        contentHash: row.content_hash,
      }
    }
    let metaRevision = 0
    try {
      const meta = db
        .prepare("select value from profile_state_meta where key = 'revision'")
        .get() as { value: string } | undefined
      if (meta) metaRevision = Number(meta.value)
    } catch {
      metaRevision = 0
    }
    return {
      metaRevision,
      domains,
      bots: domains.bots ? parsePayload<BotRecord>(domains.bots.payload) : [],
      folderWorkspaces: domains.folderWorkspaces
        ? parsePayload<FolderWorkspaceRecord>(domains.folderWorkspaces.payload)
        : [],
      projectGroups: domains.projectGroups
        ? parsePayload<ProjectGroupRecord>(domains.projectGroups.payload)
        : [],
      agentLaunchChoices: parseAgentLaunchChoices(domains.settings?.payload),
    }
  } finally {
    db.close()
  }
}

export function readBaselineCas(snapshot: LocalSnapshot): CasBaseline {
  return {
    metaRevision: snapshot.metaRevision,
    bots: {
      revision: snapshot.domains.bots?.revision ?? 0,
      contentHash: snapshot.domains.bots?.contentHash ?? '',
    },
    folderWorkspaces: {
      revision: snapshot.domains.folderWorkspaces?.revision ?? 0,
      contentHash: snapshot.domains.folderWorkspaces?.contentHash ?? '',
    },
  }
}

/**
 * Files that take effect the moment they land, without restarting Orca. Written through a temporary
 * file so a crash never leaves a half-written `SOUL.md`.
 */
export function writeHotLayer(
  botDir: string,
  files: Record<string, string | Uint8Array>,
): void {
  for (const [relPath, content] of Object.entries(files)) {
    const target = resolveContainedPath(botDir, relPath)
    if (!target) throw new Error(`refusing to write ${relPath} outside the Bot folder`)
    mkdirSync(dirname(target), { recursive: true })
    const temp = `${target}.bot-sync.tmp`
    writeFileSync(temp, content)
    renameSync(temp, target)
  }
}

/**
 * Copies a file that already exists on disk (a remote avatar or corpus file) into the Bot folder
 * without ever holding it in memory, through a same-directory temporary file and `rename`.
 */
export function copyIntoBotDir(botDir: string, relPath: string, sourcePath: string): void {
  const target = resolveContainedPath(botDir, relPath)
  if (!target) throw new Error(`refusing to copy ${relPath} outside the Bot folder`)
  mkdirSync(dirname(target), { recursive: true })
  const temp = `${target}.bot-sync.tmp`
  copyFileSync(sourcePath, temp)
  renameSync(temp, target)
}

/**
 * Marks a folder as staged by the pending queue. The Bot's files are written immediately so the
 * eventual restart never has to move a 846 MB `corpus/` across file systems.
 */
export function stagePendingCreate(botDir: string, botName: string): void {
  mkdirSync(botDir, { recursive: true })
  writeFileSync(
    join(botDir, '.bot-sync-pending-create'),
    JSON.stringify({ schemaVersion: 1, name: botName, createdAt: Date.now() }),
    'utf8',
  )
}

export function readBotJson(botDir: string): Record<string, unknown> | null {
  const file = join(botDir, 'bot.json')
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}
