import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'

export type WorkbenchDetectSettings = {
  novelRepoPath?: string
  corpusDir?: string
  linkedBotName?: string
  /** Root discovered by the async workspace scan; internal to classification. */
  resolvedWorksRoot?: string
}

export type WorkspaceInfo = {
  workspaceId: string
  /** The Orca workspace's own path (the Bot home for a linked Bot window). */
  path: string
  hostId: string | null
  kind: string
  branch: string | null
  /** The pure works repository this window reads and writes. */
  worksRoot: string
  worksRootValid: boolean
  isNovelWorksRoot: boolean
  isLinkedBotWindow: boolean
  isWorkbenchWindow: boolean
  /** Selector used to open the split tab in this window. */
  paneWorktreeSelector: string
  terminals: { id: string; title?: string }[]
}

export type ActiveProject = {
  project_id: string
  path: string
  title: string
  stage?: string
  file?: string
}

export type WorkspaceRow = {
  id: string
  path: string
  hostId: string | null
  kind: string
  name?: string
  branch: string | null
}

type HostCaller = {
  call: (...args: any[]) => Promise<any>
}

type WorkspaceContext = {
  workspaceId?: string
  branch: string
  displayName: string
  terminals: { id: string; title?: string }[]
} | null

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function expandHome(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/')) return join(homedir(), value.slice(2))
  return value
}

/** A pure works repository carries `works/` or an explicit `.novel-repo.json`. */
export function isNovelWorksRoot(path: string): boolean {
  if (!path) return false
  if (existsSync(join(path, '.novel-repo.json'))) return true
  return isDirectory(join(path, 'works'))
}

export function resolveConfiguredWorksRoot(settings: WorkbenchDetectSettings = {}): string {
  const configured = typeof settings.novelRepoPath === 'string' && settings.novelRepoPath.trim() !== ''
    ? settings.novelRepoPath.trim()
    : (process.env.NOVEL_WORKS_ROOT || '')
  return configured === '' ? '' : resolve(expandHome(configured))
}

export function linkedBotName(settings: WorkbenchDetectSettings = {}): string {
  return typeof settings.linkedBotName === 'string' && settings.linkedBotName.trim() !== ''
    ? settings.linkedBotName.trim()
    : '白金网络作家'
}

function readBotName(path: string): string | null {
  try {
    const value = JSON.parse(readFileSync(join(path, 'bot.json'), 'utf8')) as Record<string, unknown>
    return typeof value.name === 'string' && value.name !== '' ? value.name : null
  } catch {
    return null
  }
}

function isMainCheckout(path: string): boolean {
  try {
    return statSync(join(path, '.git')).isDirectory()
  } catch {
    return false
  }
}

function isNestedWorktree(path: string): boolean {
  if (path.split(sep).includes('.worktrees')) return true
  try {
    return statSync(join(path, '.git')).isFile()
  } catch {
    return false
  }
}

function worksRootScore(path: string): number {
  let score = 0
  if (existsSync(join(path, '.novel-repo.json'))) score += 100
  if (isMainCheckout(path)) score += 50
  if (!isNestedWorktree(path)) score += 40
  return score
}

export async function listWorkspaces(orca: { host: HostCaller }): Promise<WorkspaceRow[]> {
  const listed = (await orca.host.call('workspace.list')) as { workspaces?: WorkspaceRow[] } | undefined
  return Array.isArray(listed?.workspaces) ? listed.workspaces : []
}

/**
 * Find a local works repository without any explicit setting.
 *
 * Prefer a repository that declares `.novel-repo.json`, then a main checkout,
 * then a non-worktree path. A worktree remains eligible when it is the only one.
 */
export async function discoverNovelWorksRoot(orca: { host: HostCaller }): Promise<string | null> {
  const rows = await listWorkspaces(orca)
  const candidates = rows
    .filter((row) => row && isLocalHost(row.hostId) && isNovelWorksRoot(row.path))
    .sort((left, right) => {
      const delta = worksRootScore(right.path) - worksRootScore(left.path)
      if (delta !== 0) return delta
      return left.path.localeCompare(right.path)
    })
  return candidates[0]?.path ?? null
}

/** Explicit setting, then `NOVEL_WORKS_ROOT`, then the workspace scan. */
export async function resolveWorksRoot(
  orca: { host: HostCaller },
  settings: WorkbenchDetectSettings = {},
): Promise<string | null> {
  const configured = resolveConfiguredWorksRoot(settings)
  if (configured !== '') return configured
  return discoverNovelWorksRoot(orca)
}

/**
 * Resolve the root an MCP call should read, without an active window.
 *
 * Explicit configuration wins over the scan; an invalid configured path falls
 * through to the discovered root so a stale setting cannot disable the server.
 */
export function pickWorkspaceRoot(input: {
  active?: { worksRoot: string; worksRootValid: boolean } | null
  configured?: string
  discovered?: string | null
}): string | null {
  const active = input.active
  if (active?.worksRootValid && typeof active.worksRoot === 'string' && active.worksRoot !== '') {
    return active.worksRoot
  }
  const configured = typeof input.configured === 'string' ? input.configured : ''
  if (configured !== '' && isNovelWorksRoot(configured)) return configured
  const discovered = typeof input.discovered === 'string' ? input.discovered : ''
  if (discovered !== '' && isNovelWorksRoot(discovered)) return discovered
  return null
}

/** Explicit setting, then `NOVEL_CORPUS_DIR`, then the linked Bot's `corpus/`. */
export async function resolveCorpusDir(
  orca: { host: HostCaller },
  settings: WorkbenchDetectSettings = {},
): Promise<string> {
  const explicit = typeof settings.corpusDir === 'string' && settings.corpusDir.trim() !== ''
    ? settings.corpusDir.trim()
    : (process.env.NOVEL_CORPUS_DIR || '')
  if (explicit !== '') return resolve(expandHome(explicit))
  const botName = linkedBotName(settings)
  const rows = await listWorkspaces(orca)
  for (const row of rows) {
    if (!row || !isLocalHost(row.hostId) || row.kind !== 'folder') continue
    const match = row.name === botName || readBotName(row.path) === botName
    if (!match) continue
    const candidate = join(row.path, 'corpus')
    if (isDirectory(candidate)) return candidate
  }
  return ''
}

/**
 * Selector that resolves the window's own workspace for `orca tab create`.
 *
 * Folder (Bot) windows are addressed by `folder:<uuid>`; git worktrees by
 * `path:<absolute>`. Both were verified against `orca tab list --worktree`.
 */
export function paneWorktreeSelector(row: Pick<WorkspaceRow, 'id' | 'kind' | 'path'>): string {
  if (row.kind === 'folder') {
    const id = row.id.startsWith('folder:') ? row.id.slice('folder:'.length) : row.id
    return `folder:${id}`
  }
  return `path:${row.path}`
}

export function isLocalHost(hostId: string | null | undefined): boolean {
  return !hostId || hostId === 'local'
}

export function normalizeActiveProject(value: unknown): ActiveProject | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (typeof record.project_id !== 'string' || typeof record.path !== 'string' || typeof record.title !== 'string') {
    return null
  }
  const active: ActiveProject = {
    project_id: record.project_id,
    path: record.path,
    title: record.title,
  }
  if (typeof record.stage === 'string') active.stage = record.stage
  if (typeof record.file === 'string') active.file = record.file
  return active
}

export function readActiveWork(root: string): ActiveProject | null {
  try {
    return normalizeActiveProject(JSON.parse(readFileSync(join(root, '.novel-workbench', 'active-work.json'), 'utf8')))
  } catch {
    return null
  }
}

export async function findWorkspaceRow(
  orca: { host: HostCaller },
  workspaceId: string | undefined,
): Promise<WorkspaceRow | null> {
  if (!workspaceId) return null
  const rows = await listWorkspaces(orca)
  return rows.find((row) => row && row.id === workspaceId) ?? null
}

export function classifyWorkspace(
  row: WorkspaceRow,
  settings: WorkbenchDetectSettings = {},
  terminals: { id: string; title?: string }[] = [],
): WorkspaceInfo {
  const local = isLocalHost(row.hostId)
  const pathIsWorks = local && isNovelWorksRoot(row.path)
  const botName = linkedBotName(settings)
  const isFolder = row.kind === 'folder'
  const botMatch = local && isFolder && (
    row.name === botName
    || readBotName(row.path) === botName
  )
  const worksRoot = pathIsWorks
    ? row.path
    : (resolveConfiguredWorksRoot(settings) || settings.resolvedWorksRoot || '')
  return {
    workspaceId: row.id,
    path: row.path,
    hostId: row.hostId ?? null,
    kind: row.kind,
    branch: row.branch ?? null,
    worksRoot,
    worksRootValid: isNovelWorksRoot(worksRoot),
    isNovelWorksRoot: pathIsWorks,
    isLinkedBotWindow: !pathIsWorks && botMatch,
    isWorkbenchWindow: pathIsWorks || botMatch,
    paneWorktreeSelector: paneWorktreeSelector(row),
    terminals,
  }
}

export async function resolveWorkspace(
  orca: { host: HostCaller },
  context?: WorkspaceContext,
  settings: WorkbenchDetectSettings = {},
): Promise<WorkspaceInfo | null> {
  const current = context === undefined
    ? ((await orca.host.call('workspace.readContext')) as WorkspaceContext)
    : context
  if (!current) return null
  const row = await findWorkspaceRow(orca, current.workspaceId)
  if (!row) return null
  const discovered = await resolveWorksRoot(orca, settings)
  return classifyWorkspace(
    row,
    { ...settings, resolvedWorksRoot: discovered ?? '' },
    Array.isArray(current.terminals) ? current.terminals : [],
  )
}
