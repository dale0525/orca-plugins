// The panel's state machine: pure data in, pure data out, no DOM. `render.ts` turns this into HTML
// and `panel.ts` binds it to the Orca frame, so the whole interaction flow is testable in Node.
import type { PluginRequestOutput } from 'orca'
import {
  HEADER_NAME_RE,
  MAX_SYNC_HEADERS,
  MAX_SYNC_HEADER_NAME,
  MAX_SYNC_HEADER_VALUE,
  emptyKeyedObject,
  setOwnKey,
  validateSyncHeaders,
} from '../shared/sync-headers-validation.ts'
import type {
  ApplyHelperResult,
  AvatarDescriptor,
  BotListItem,
  CleanupPrompt,
  DuplicateCompare,
  DuplicateCopySummary,
  DuplicateResolveResult,
  FileDiffItem,
  LocalHttpMcpHeaderInfo,
  MagpieProbeResult,
  McpServerDiff,
  MetaFieldDiff,
  PendingOp,
  ResidueGroup,
  ScopeSummary,
  SoulHunk,
  SyncConfig,
  SyncDirection,
  SyncScope,
  UnsyncedGroup,
} from '../shared/types.ts'

export type Bootstrap = PluginRequestOutput<'sync.getBootstrap'>
export type DiffOverview = PluginRequestOutput<'diff.getOverview'>
export type FilePage = PluginRequestOutput<'diff.getFilePage'>
export type FilePreview = PluginRequestOutput<'diff.getFilePreview'>
export type TestConnectionResult = PluginRequestOutput<'config.testConnection'>
export type DuplicateOverviewPayload = PluginRequestOutput<'duplicate.getOverview'>
export type DuplicateComparePayload = DuplicateCompare
export type DuplicateResolvePayload = DuplicateResolveResult
export type ScopeSetPayload = PluginRequestOutput<'scope.set'>
export type UnsyncedPagePayload = PluginRequestOutput<'scope.getUnsyncedPage'>
export type ResidueIncludePayload = PluginRequestOutput<'residue.include'>
export type ResidueCleanPayload = PluginRequestOutput<'residue.clean'>
export type CleanupCleanLocalPayload = PluginRequestOutput<'cleanup.cleanLocal'>
export type CleanupKeepLocalPayload = PluginRequestOutput<'cleanup.keepLocal'>

export type PanelView = 'onboarding' | 'list' | 'diff' | 'duplicate'
export type BotFilter = 'all' | 'diff' | 'remote-only' | 'local-only' | 'pending'
export type DiffTab = 'soul' | 'files' | 'meta' | 'mcp'
export type FileCategory = 'all' | 'skill' | 'corpus' | 'other'
export type DirectionScope = 'soul' | 'file' | 'mcp'
export type Tone = 'info' | 'success' | 'warning' | 'danger'

export const BOT_FILTERS: readonly BotFilter[] = ['all', 'diff', 'remote-only', 'local-only', 'pending']
export const DIFF_TABS: readonly DiffTab[] = ['soul', 'files', 'meta', 'mcp']
export const FILE_CATEGORIES: readonly FileCategory[] = ['all', 'skill', 'corpus', 'other']
export const FILE_PAGE_SIZE = 50
export const SOUL_PAGE_SIZE = 20
export const UNSYNCED_PAGE_SIZE = 20
// The header limits come from the one shared declaration the worker uses too.
export { MAX_SYNC_HEADERS, MAX_SYNC_HEADER_VALUE } from '../shared/sync-headers-validation.ts'

export interface Notice {
  tone: Tone
  /** Overrides the callout title, e.g. a token clear is not a save. */
  title?: string
  text: string
}

export interface PanelError {
  code?: string
  message: string
  hint?: string
  retry?: 'bootstrap' | 'refresh' | 'diff'
}

export interface JobView {
  jobId: string
  status: 'running' | 'done' | 'failed'
  phase?: string
  percent?: number
  message?: string
}

export interface ConfigForm {
  owner: string
  repo: string
  branch: string
  folder: string
  token: string
}

export interface FormErrors {
  owner: string | null
  repo: string | null
  branch: string | null
  folder: string | null
}

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/
const BRANCH_FORBIDDEN = ['..', '@{', '\\', '~', '^', ':', '?', '*', '[', '//', '/.']
const FOLDER_FORBIDDEN_RE = /[*:?"<>|\\]/

export interface PreviewEntry {
  status: 'loading' | 'ready' | 'error'
  preview?: FilePreview
  message?: string
}

export interface SoulState {
  identical: boolean
  eolOnlyDifference: boolean
  hasBareCrWarning: boolean
  totalHunks: number
  hunks: SoulHunk[]
  choices: Record<string, SyncDirection>
  loadingMore: boolean
  truncatedByByteBudget: boolean
}

export interface FilesState {
  total: number
  offset: number
  limit: number
  items: FileDiffItem[]
  category: FileCategory
  query: string
  loading: boolean
  previews: Record<string, PreviewEntry>
  expanded: Record<string, boolean>
}

export interface MetaState {
  items: MetaFieldDiff[]
  choices: Record<string, SyncDirection>
}

export interface McpState {
  items: McpServerDiff[]
  magpie: MagpieProbeResult
  /** Every local non-plugin HTTP MCP server, whether or not it has a diff. */
  localHttpServers: LocalHttpMcpHeaderInfo[]
  choices: Record<string, SyncDirection>
  manualPort: string
}

export interface AvatarState {
  changed: boolean
  local: AvatarDescriptor
  remote: AvatarDescriptor
  choice: SyncDirection
  loading: { local: boolean; remote: boolean }
  /** Object URLs owned by `panel.ts`; rendered as `<img src>` when present. */
  urls: { local: string | null; remote: string | null }
  errors: { local: string | null; remote: string | null }
}

/** The sync-scope summary, its local/remote rule diff and the "管理同步范围" editor state. */
export interface ScopeState {
  available: boolean
  defaultInclude: string[]
  include: string[]
  exclude: string[]
  changed: boolean
  conflict: boolean
  defaultDirection: SyncDirection
  direction: SyncDirection
  expanded: boolean
  draft: string
  draftError: string | null
  saving: boolean
  error: string | null
  /** Snapshot of the rules before an optimistic edit, used to roll back a refused change. */
  rollback: { include: string[]; exclude: string[] } | null
}

export interface UnsyncedDetailItem {
  relPath: string
  size: number
}

export interface UnsyncedDetailState {
  path: string
  loading: boolean
  offset: number
  limit: number
  total: number
  items: UnsyncedDetailItem[]
  error: string | null
}

export interface UnsyncedState {
  available: boolean
  total: number
  groups: UnsyncedGroup[]
  expanded: boolean
  detail: UnsyncedDetailState | null
}

export interface ResidueErrorState {
  message: string
  rolledBack: boolean
  retryPaths: string[]
}

export interface ResidueState {
  available: boolean
  total: number
  groups: ResidueGroup[]
  /** The paths the open second-confirmation box would clean; null when no box is open. */
  confirmPaths: string[] | null
  confirmed: boolean
  submitting: boolean
  error: ResidueErrorState | null
  including: Record<string, boolean>
  includeError: string | null
}

export interface CleanupItemState {
  prompt: CleanupPrompt
  confirming: boolean
  confirmed: boolean
  submitting: boolean
  error: string | null
}

export interface CleanupState {
  available: boolean
  items: CleanupItemState[]
}

export interface DiffState {
  identityKey: string
  name: string
  specialty: string | null
  loading: boolean
  error: string | null
  tab: DiffTab
  soul: SoulState
  files: FilesState
  fileChoices: Record<string, SyncDirection>
  meta: MetaState
  avatar: AvatarState
  mcp: McpState
  scope: ScopeState
  unsynced: UnsyncedState
  residue: ResidueState
  cleanup: CleanupState
  submitting: boolean
}

export interface RestartState {
  open: boolean
  confirmed: boolean
  launching: boolean
  message: string | null
}

export type DuplicateTab = 'soul' | 'files'

/**
 * The duplicate-resolution view: one selection of the copy to keep, one read-only comparison of any
 * two copies, and the bottom confirmation for the atomic remote cleanup.
 */
export interface DuplicateState {
  identityKey: string
  name: string
  loading: boolean
  /** The overview could not be read; the view shows this instead of the copy list. */
  loadError: string | null
  localCount: number
  remoteCount: number
  copies: DuplicateCopySummary[]
  selectedKeepId: string
  expandedCopyIds: Record<string, boolean>
  leftCopyId: string
  rightCopyId: string
  activeTab: DuplicateTab
  compareLoading: boolean
  compare: DuplicateComparePayload | null
  compareError: string | null
  confirmed: boolean
  submitting: boolean
  /** The last remote cleanup failed; the bottom bar says so and retry is offered again. */
  error: string | null
  /**
   * Whether the failed cleanup itself confirmed the local commit was rolled back. Only then may the
   * panel promise that the remote repository is untouched; an unknown rollback must ask to verify.
   */
  errorRolledBack: boolean
}

/** One editable row of the sync-header editor; the value is masked until revealed. */
export interface HeaderRow {
  key: string
  value: string
  reveal: boolean
}

export interface SyncHeadersState {
  open: boolean
  loading: boolean
  identityKey: string
  botName: string
  servers: LocalHttpMcpHeaderInfo[]
  /** The server whose rows are being edited. */
  activeServer: string
  rows: HeaderRow[]
  saving: boolean
  message: string | null
}

export interface HeaderRowError {
  key: string | null
  value: string | null
}

export interface HeaderRowsValidation {
  errors: HeaderRowError[]
  /** A problem with the whole set, not with one row. */
  formError: string | null
  headers: Record<string, string>
  valid: boolean
}

export interface PanelState {
  phase: 'loading' | 'ready' | 'failed'
  fatal: string | null
  view: PanelView
  configured: boolean
  config: SyncConfig
  tokenConfigured: boolean
  secretProtection: 'os-keyring' | 'unavailable'
  git: { available: boolean; version: string | null }
  magpie: MagpieProbeResult
  lastSyncAt: number | null
  repoHeadSha: string | null
  bots: BotListItem[]
  pendingOps: PendingOp[]
  lastApplyResult: ApplyHelperResult | null
  dismissedResultJobId: string | null
  conflict: { active: boolean; message?: string }
  job: JobView | null
  /** True while a request is in flight: the worker's job id is not known yet, so progress that
   *  carries any job id belongs to this request. */
  jobAwaitingRequest: boolean
  notice: Notice | null
  error: PanelError | null
  form: ConfigForm
  formErrors: FormErrors
  formDirty: boolean
  formSaving: boolean
  formNotice: Notice | null
  testing: boolean
  testResult: TestConnectionResult | null
  filter: BotFilter
  query: string
  deleteConfirm: string | null
  remoteDeleteConfirm: string | null
  restart: RestartState
  syncHeaders: SyncHeadersState
  diff: DiffState | null
  duplicate: DuplicateState | null
  /**
   * List avatars, keyed by content (`mascot:<id>:<color>` / `upload:<identityKey>:<side>:<sha256>`)
   * rather than by Bot, so one Mascot SVG serves every Bot that wears it. Object URLs are owned by
   * `panel.ts`; the diff view keeps its own cache and never touches this one.
   */
  listAvatarUrls: Record<string, string>
}

const EMPTY_AVATAR: AvatarDescriptor = {
  kind: 'none',
  value: null,
  color: null,
  outfit: null,
  revision: 0,
}

const EMPTY_CONFIG: SyncConfig = { owner: '', repo: '', branch: 'main', folder: '' }

const EMPTY_FORM_ERRORS: FormErrors = { owner: null, repo: null, branch: null, folder: null }

function emptyScopeState(): ScopeState {
  return {
    available: false,
    defaultInclude: [],
    include: [],
    exclude: [],
    changed: false,
    conflict: false,
    defaultDirection: 'skip',
    direction: 'skip',
    expanded: false,
    draft: '',
    draftError: null,
    saving: false,
    error: null,
    rollback: null,
  }
}

function emptyUnsyncedState(): UnsyncedState {
  return { available: false, total: 0, groups: [], expanded: false, detail: null }
}

function emptyResidueState(): ResidueState {
  return {
    available: false,
    total: 0,
    groups: [],
    confirmPaths: null,
    confirmed: false,
    submitting: false,
    error: null,
    including: {},
    includeError: null,
  }
}

function emptyCleanupState(): CleanupState {
  return { available: false, items: [] }
}

/** Top-level names bot-sync owns through its own channels and never syncs as ordinary files. */
const SCOPE_RED_LINE: ReadonlySet<string> = new Set([
  'SOUL.md',
  'avatar.png',
  'bot.json',
  'MEMORY.md',
  'memory',
  'AGENTS.md',
  'CLAUDE.md',
  '.git',
  '.agents',
  '.claude',
  '.orca',
  '.bot-sync-pending-create',
])

export interface ScopePathCheck {
  ok: boolean
  path: string
  error: string | null
}

/** Trim and drop a trailing slash so `skills/` and `skills` are the same rule. */
export function normalizeScopePath(raw: string): string {
  return raw.trim().replace(/\/+$/g, '')
}

/** Mirrors the worker's path rules closely enough to refuse obvious bad input before any request. */
export function validateScopePath(raw: string): ScopePathCheck {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return { ok: false, path: '', error: '请填写要纳入同步的目录或文件' }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, path: '', error: '路径不能包含控制字符' }
  }
  if (trimmed.includes('\\')) return { ok: false, path: '', error: '请使用 / 分隔路径，不能包含反斜杠' }
  if (/^[A-Za-z]:/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('~')) {
    return { ok: false, path: '', error: '只能填写 Bot 目录内的相对路径（不能使用绝对路径或 ~）' }
  }
  const normalized = normalizeScopePath(trimmed)
  if (normalized.length === 0) {
    return { ok: false, path: '', error: '只能填写 Bot 目录内的相对路径（不能使用绝对路径或 ~）' }
  }
  const segments = normalized.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return { ok: false, path: '', error: '路径不能包含 . 或 .. 片段（越界引用）' }
  }
  const top = segments[0]
  if (SCOPE_RED_LINE.has(top)) {
    return { ok: false, path: '', error: `「${top}」由 bot-sync 专用通道管理，不能纳入同步范围` }
  }
  return { ok: true, path: normalized, error: null }
}

function uniquePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of paths) {
    const path = normalizeScopePath(raw)
    if (path.length === 0 || seen.has(path)) continue
    seen.add(path)
    out.push(path)
  }
  return out
}

/** Whether a path is currently inside the effective sync scope. */
export function scopeIncludesPath(
  scope: Pick<ScopeState, 'defaultInclude' | 'include' | 'exclude'>,
  path: string,
): boolean {
  const normalized = normalizeScopePath(path)
  if (scope.exclude.includes(normalized)) return false
  return scope.defaultInclude.includes(normalized) || scope.include.includes(normalized)
}

/** Revision clause 3: removing `skills` needs a clear inline warning, but is still allowed. */
export function selectScopeSkillsExcluded(scope: ScopeState): boolean {
  return scope.exclude.includes('skills')
}

function emptySyncHeadersState(): SyncHeadersState {
  return {
    open: false,
    loading: false,
    identityKey: '',
    botName: '',
    servers: [],
    activeServer: '',
    rows: [],
    saving: false,
    message: null,
  }
}

function rowsOf(headers: Record<string, string>): HeaderRow[] {
  return Object.entries(headers).map(([key, value]) => ({ key, value, reveal: false }))
}

/**
 * The same rules the worker applies before it writes `sync-headers.json`, so the panel never sends a
 * request it already knows will be refused. A row with neither a name nor a value is an unused row:
 * it is dropped silently instead of blocking the save.
 */
export function validateHeaderRows(rows: readonly HeaderRow[]): HeaderRowsValidation {
  const errors: HeaderRowError[] = rows.map(() => ({ key: null, value: null }))
  const headers = emptyKeyedObject<string>()
  const seen = new Map<string, number>()
  let formError: string | null = null
  let used = 0
  rows.forEach((row, index) => {
    const key = row.key.trim()
    if (key.length === 0 && row.value.length === 0) return
    used += 1
    let keyError: string | null = null
    if (key.length === 0) keyError = '请填写请求头名称'
    else if (key.length > MAX_SYNC_HEADER_NAME) keyError = `名称超过 ${MAX_SYNC_HEADER_NAME} 个字符`
    else if (!HEADER_NAME_RE.test(key)) keyError = '只能使用字母、数字和 !#$%&\'*+.^_`|~-'
    if (keyError === null) {
      const previous = seen.get(key.toLowerCase())
      if (previous !== undefined) keyError = `与第 ${previous + 1} 行重复（名称不区分大小写）`
      else seen.set(key.toLowerCase(), index)
    }
    errors[index].key = keyError
    if (row.value.length > MAX_SYNC_HEADER_VALUE) {
      errors[index].value = `超过 ${MAX_SYNC_HEADER_VALUE} 个字符`
    } else if (/[\0\r\n]/.test(row.value)) {
      errors[index].value = '不能包含换行符或空字节'
    }
    if (keyError === null && errors[index].value === null) setOwnKey(headers, key, row.value)
  })
  if (used > MAX_SYNC_HEADERS) formError = `最多只能有 ${MAX_SYNC_HEADERS} 条请求头`
  // The worker's own validator has the last word, so the panel cannot accept a set it would refuse.
  const whole = validateSyncHeaders(headers)
  if (formError === null && !whole.ok) formError = whole.message
  const valid =
    formError === null && errors.every((error) => error.key === null && error.value === null)
  return { errors, formError, headers, valid }
}

/** Whether the editor holds edits the user would lose by switching server or closing. */
export function selectHeadersDirty(state: PanelState): boolean {
  const sync = state.syncHeaders
  if (!sync.open) return false
  const saved = sync.servers.find((server) => server.serverName === sync.activeServer)?.headers ?? {}
  const current = validateHeaderRows(sync.rows).headers
  return JSON.stringify(sortedEntries(current)) !== JSON.stringify(sortedEntries(saved))
}

function sortedEntries(headers: Record<string, string>): [string, string][] {
  return Object.entries(headers).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

export function selectActiveHeaderServer(state: PanelState): LocalHttpMcpHeaderInfo | null {
  const sync = state.syncHeaders
  return sync.servers.find((server) => server.serverName === sync.activeServer) ?? null
}

/** Mirrors the worker's `validateSyncConfig`; the panel refuses to send a request it knows is bad. */
export function validateConfigForm(form: ConfigForm): FormErrors {
  const owner = form.owner.trim()
  const repo = form.repo.trim()
  const branch = form.branch.trim() || 'main'
  const folder = form.folder.trim().replace(/^\/+|\/+$/g, '')
  const errors: FormErrors = { owner: null, repo: null, branch: null, folder: null }
  if (!OWNER_RE.test(owner)) errors.owner = '请填写合法的 GitHub 用户名或组织名'
  if (!REPO_RE.test(repo) || repo === '.' || repo === '..' || repo.includes('..')) {
    errors.repo = '请填写合法的仓库名'
  }
  if (
    !BRANCH_RE.test(branch) ||
    branch.startsWith('-') ||
    BRANCH_FORBIDDEN.some((fragment) => branch.includes(fragment)) ||
    branch.endsWith('.lock')
  ) {
    errors.branch = '请填写合法的分支名'
  }
  if (folder !== '') {
    const segments = folder.split('/')
    const invalid =
      folder.startsWith('-') ||
      FOLDER_FORBIDDEN_RE.test(folder) ||
      /[\u0000-\u001f\u007f]/.test(folder) ||
      segments.some((segment) => segment === '' || segment === '.' || segment === '..') ||
      segments.some((segment) => segment.endsWith('.') || segment.endsWith(' '))
    if (invalid) errors.folder = '请填写合法的子目录（不能包含 .. 或非法字符）'
  }
  return errors
}

export function hasFormErrors(errors: FormErrors): boolean {
  return errors.owner !== null || errors.repo !== null || errors.branch !== null || errors.folder !== null
}

export function createInitialState(): PanelState {
  return {
    phase: 'loading',
    fatal: null,
    view: 'onboarding',
    configured: false,
    config: EMPTY_CONFIG,
    tokenConfigured: false,
    secretProtection: 'os-keyring',
    git: { available: true, version: null },
    magpie: { found: false, baseUrl: null, source: 'none' },
    lastSyncAt: null,
    repoHeadSha: null,
    bots: [],
    pendingOps: [],
    lastApplyResult: null,
    dismissedResultJobId: null,
    conflict: { active: false },
    job: null,
    jobAwaitingRequest: false,
    notice: null,
    error: null,
    form: { owner: '', repo: '', branch: 'main', folder: '', token: '' },
    formErrors: { ...EMPTY_FORM_ERRORS },
    formDirty: false,
    formSaving: false,
    formNotice: null,
    testing: false,
    testResult: null,
    filter: 'all',
    query: '',
    deleteConfirm: null,
    remoteDeleteConfirm: null,
    restart: { open: false, confirmed: false, launching: false, message: null },
    syncHeaders: emptySyncHeadersState(),
    diff: null,
    duplicate: null,
    listAvatarUrls: {},
  }
}

export function createDiffState(input: {
  identityKey: string
  name: string
  specialty: string | null
}): DiffState {
  return {
    identityKey: input.identityKey,
    name: input.name,
    specialty: input.specialty,
    loading: true,
    error: null,
    tab: 'soul',
    soul: {
      identical: true,
      eolOnlyDifference: false,
      hasBareCrWarning: false,
      totalHunks: 0,
      hunks: [],
      choices: {},
      loadingMore: false,
      truncatedByByteBudget: false,
    },
    files: {
      total: 0,
      offset: 0,
      limit: FILE_PAGE_SIZE,
      items: [],
      category: 'all',
      query: '',
      loading: false,
      previews: {},
      expanded: {},
    },
    fileChoices: {},
    meta: { items: [], choices: {} },
    avatar: {
      changed: false,
      local: EMPTY_AVATAR,
      remote: EMPTY_AVATAR,
      choice: 'skip',
      loading: { local: false, remote: false },
      urls: { local: null, remote: null },
      errors: { local: null, remote: null },
    },
    mcp: {
      items: [],
      magpie: { found: false, baseUrl: null, source: 'none' },
      localHttpServers: [],
      choices: {},
      manualPort: '',
    },
    scope: emptyScopeState(),
    unsynced: emptyUnsyncedState(),
    residue: emptyResidueState(),
    cleanup: emptyCleanupState(),
    submitting: false,
  }
}

export function createDuplicateState(input: { identityKey: string; name: string }): DuplicateState {
  return {
    identityKey: input.identityKey,
    name: input.name,
    loading: true,
    loadError: null,
    localCount: 0,
    remoteCount: 0,
    copies: [],
    selectedKeepId: '',
    expandedCopyIds: {},
    leftCopyId: '',
    rightCopyId: '',
    activeTab: 'soul',
    compareLoading: false,
    compare: null,
    compareError: null,
    confirmed: false,
    submitting: false,
    error: null,
    errorRolledBack: false,
  }
}

function duplicateCopyOf(
  copies: readonly DuplicateCopySummary[],
  copyId: string,
): DuplicateCopySummary | null {
  return copies.find((copy) => copy.copyId === copyId) ?? null
}

export type PanelAction =
  | { type: 'bootstrap/loading' }
  | { type: 'bootstrap/loaded'; bootstrap: Bootstrap }
  | { type: 'bootstrap/failed'; message: string }
  | { type: 'form/field'; field: keyof ConfigForm; value: string }
  | { type: 'form/errors'; errors: FormErrors }
  | { type: 'form/saving'; saving: boolean }
  | { type: 'form/saved'; config: SyncConfig; tokenConfigured: boolean }
  | { type: 'form/notice'; notice: Notice | null }
  | { type: 'connection/testing'; testing: boolean }
  | { type: 'connection/result'; result: TestConnectionResult }
  | { type: 'view/open'; view: PanelView }
  | { type: 'notice'; notice: Notice | null }
  | { type: 'error'; error: PanelError | null }
  | { type: 'conflict/dismiss' }
  | { type: 'filter'; filter: BotFilter }
  | { type: 'query'; query: string }
  | {
      type: 'bots/replaced'
      bots: BotListItem[]
      pendingOps?: PendingOp[]
      repoHeadSha?: string | null
      lastSyncAt?: number | null
      conflict?: { active: boolean; message?: string }
    }
  | { type: 'pending/replaced'; pendingOps: PendingOp[]; bots?: BotListItem[] }
  | { type: 'result/replaced'; result: ApplyHelperResult | null }
  | { type: 'result/dismissed' }
  | { type: 'delete/expand'; identityKey: string | null }
  | { type: 'remote-delete/expand'; identityKey: string | null }
  | { type: 'restart/open' }
  | { type: 'restart/close' }
  | { type: 'headers/loading'; identityKey: string }
  | {
      type: 'headers/open'
      identityKey: string
      botName: string
      servers: LocalHttpMcpHeaderInfo[]
      activeServer?: string
    }
  | { type: 'headers/close' }
  | { type: 'headers/select'; serverName: string }
  | { type: 'headers/key'; index: number; value: string }
  | { type: 'headers/value'; index: number; value: string }
  | { type: 'headers/reveal'; index: number; reveal: boolean }
  | { type: 'headers/remove'; index: number }
  | { type: 'headers/add' }
  | { type: 'headers/saving'; saving: boolean }
  | { type: 'headers/error'; message: string | null }
  | { type: 'headers/saved'; headers: Record<string, string>; bots: BotListItem[] }
  | { type: 'restart/confirmed'; confirmed: boolean }
  | { type: 'restart/launching'; launching: boolean; message?: string | null }
  | { type: 'job/started'; job: JobView; awaiting?: boolean }
  | { type: 'job/progress'; jobId: string; phase?: string; percent?: number; message?: string }
  | { type: 'job/finished'; jobId: string; status: 'done' | 'failed'; message?: string }
  | { type: 'state/changed'; lastSyncAt: number | null }
  | { type: 'diff/open'; identityKey: string; name: string; specialty: string | null }
  | { type: 'diff/close' }
  | { type: 'diff/loading'; loading: boolean }
  | { type: 'diff/failed'; message: string }
  | { type: 'diff/overview'; overview: DiffOverview }
  | { type: 'diff/tab'; tab: DiffTab }
  | { type: 'diff/direction'; scope: DirectionScope; id: string; direction: SyncDirection }
  | { type: 'diff/meta-direction'; field: MetaFieldDiff['field']; direction: SyncDirection }
  | { type: 'diff/avatar-direction'; direction: SyncDirection }
  | { type: 'diff/preset'; preset: SyncDirection }
  | { type: 'diff/manual-port'; value: string }
  | { type: 'diff/file-filter'; category?: FileCategory; query?: string }
  | { type: 'diff/file-page-loading'; loading: boolean }
  | { type: 'diff/file-page'; page: FilePage }
  | { type: 'diff/preview-loading'; relPath: string }
  | { type: 'diff/preview'; relPath: string; preview: FilePreview }
  | { type: 'diff/preview-failed'; relPath: string; message: string }
  | { type: 'diff/preview-toggle'; relPath: string }
  | { type: 'diff/soul-page'; offset: number; hunks: SoulHunk[]; totalHunks: number }
  | { type: 'diff/soul-more'; loading: boolean }
  | { type: 'diff/submitting'; submitting: boolean }
  | { type: 'diff/avatar-url'; side: 'local' | 'remote'; url: string | null }
  | { type: 'diff/avatar-loading'; side: 'local' | 'remote'; loading: boolean; error?: string | null }
  | { type: 'scope/toggle' }
  | { type: 'scope/draft'; value: string }
  | { type: 'scope/include'; path: string }
  | { type: 'scope/exclude'; path: string }
  | { type: 'scope/reset'; path: string }
  | { type: 'scope/direction'; direction: SyncDirection }
  | { type: 'scope/saved'; scope: SyncScope; summary: ScopeSummary; bots?: BotListItem[] }
  | { type: 'scope/failed'; message: string }
  | { type: 'unsynced/toggle' }
  | { type: 'unsynced/detail-loading'; path: string; offset: number }
  | { type: 'unsynced/detail-page'; path: string; page: UnsyncedPagePayload }
  | { type: 'unsynced/detail-failed'; path: string; message: string }
  | { type: 'unsynced/detail-close' }
  | { type: 'residue/confirm-open'; paths: string[] }
  | { type: 'residue/confirm-close' }
  | { type: 'residue/confirmed'; confirmed: boolean }
  | { type: 'residue/submitting'; submitting: boolean; paths?: string[] }
  | { type: 'residue/cleaned'; removed: string[]; bots?: BotListItem[] }
  | { type: 'residue/clean-failed'; message: string; rolledBack?: boolean }
  | { type: 'residue/including'; path: string; including: boolean }
  | {
      type: 'residue/included'
      path: string
      scope: SyncScope
      summary: ScopeSummary
      bots?: BotListItem[]
    }
  | { type: 'residue/include-failed'; path: string; message: string }
  | { type: 'cleanup/confirm-open'; path: string }
  | { type: 'cleanup/confirm-close'; path: string }
  | { type: 'cleanup/confirmed'; path: string; confirmed: boolean }
  | { type: 'cleanup/submitting'; path: string; submitting: boolean }
  | { type: 'cleanup/cleaned'; path: string; removed: boolean; bots?: BotListItem[] }
  | { type: 'cleanup/kept'; path: string; bots?: BotListItem[] }
  | { type: 'cleanup/failed'; path: string; message: string }
  | { type: 'avatar/list-urls'; urls: Record<string, string> }
  | { type: 'duplicate/open'; identityKey: string; name: string }
  | { type: 'duplicate/close' }
  | { type: 'duplicate/loading'; loading: boolean }
  | { type: 'duplicate/failed'; message: string }
  | { type: 'duplicate/overview'; overview: DuplicateOverviewPayload }
  | { type: 'duplicate/keep'; copyId: string }
  | { type: 'duplicate/expand'; copyId: string; expanded: boolean }
  | { type: 'duplicate/compare-select'; side: 'left' | 'right'; copyId: string }
  | { type: 'duplicate/compare-loading'; loading: boolean }
  | { type: 'duplicate/compare'; compare: DuplicateComparePayload }
  | { type: 'duplicate/compare-failed'; message: string }
  | { type: 'duplicate/tab'; tab: DuplicateTab }
  | { type: 'duplicate/confirmed'; confirmed: boolean }
  | { type: 'duplicate/submitting'; submitting: boolean }
  | { type: 'duplicate/error'; message: string | null; rolledBack?: boolean }

function withDiff(state: PanelState, patch: (diff: DiffState) => DiffState): PanelState {
  if (!state.diff) return state
  return { ...state, diff: patch(state.diff) }
}

function setDirection(
  choices: Record<string, SyncDirection>,
  id: string,
  direction: SyncDirection,
): Record<string, SyncDirection> {
  return { ...choices, [id]: direction }
}

function assignAll(ids: readonly string[], direction: SyncDirection): Record<string, SyncDirection> {
  const next: Record<string, SyncDirection> = {}
  for (const id of ids) next[id] = direction
  return next
}

/** The choices that still name a live item, so a reload cannot carry a stale direction forward. */
function keepKnownChoices(
  choices: Record<string, SyncDirection>,
  liveIds: readonly string[],
): Record<string, SyncDirection> {
  const live = new Set(liveIds)
  const kept: Record<string, SyncDirection> = {}
  for (const [id, direction] of Object.entries(choices)) {
    if (live.has(id)) kept[id] = direction
  }
  return kept
}

function patchHeaderRow(
  state: PanelState,
  index: number,
  patch: (row: HeaderRow) => HeaderRow,
): PanelState {
  const rows = state.syncHeaders.rows.map((row, position) => (position === index ? patch(row) : row))
  return { ...state, syncHeaders: { ...state.syncHeaders, rows, message: null } }
}

function headersForServer(servers: LocalHttpMcpHeaderInfo[], serverName: string): Record<string, string> {
  return servers.find((server) => server.serverName === serverName)?.headers ?? {}
}

function overviewScopeState(previous: ScopeState, scope: DiffOverview['scope']): ScopeState {
  if (!scope) return { ...emptyScopeState(), expanded: previous.expanded }
  const defaultInclude = uniquePaths(scope.summary.defaultInclude)
  const include = uniquePaths(scope.summary.include)
  const exclude = uniquePaths(scope.summary.exclude)
  const defaultDirection = scope.diff.defaultDirection ?? 'skip'
  // Revision clause 1: the backend default is the preselected direction (local-only change →
  // `local-to-remote`, both-side conflict → `skip`); a reload keeps a direction the user already
  // chose while the scope still differs.
  const keepDirection =
    previous.available && previous.changed && scope.diff.changed ? previous.direction : defaultDirection
  return {
    available: true,
    defaultInclude,
    include,
    exclude,
    changed: scope.diff.changed,
    conflict: scope.diff.conflict,
    defaultDirection,
    direction: keepDirection,
    expanded: previous.expanded,
    draft: '',
    draftError: null,
    saving: false,
    error: null,
    rollback: null,
  }
}

function overviewUnsyncedState(
  previous: UnsyncedState,
  unsynced: DiffOverview['unsynced'],
): UnsyncedState {
  if (!unsynced) {
    return { available: false, total: 0, groups: [], expanded: previous.expanded, detail: null }
  }
  const groups = unsynced.groups ?? []
  const total = unsynced.total ?? groups.reduce((sum, group) => sum + group.fileCount, 0)
  const detail =
    previous.detail && groups.some((group) => group.path === previous.detail?.path)
      ? previous.detail
      : null
  return { available: true, total, groups, expanded: previous.expanded, detail }
}

function overviewResidueState(previous: ResidueState, residue: DiffOverview['residue']): ResidueState {
  if (!residue) return emptyResidueState()
  const groups = residue.groups ?? []
  const total = residue.total ?? groups.reduce((sum, group) => sum + group.fileCount, 0)
  const live = new Set(groups.map((group) => group.path))
  const keptPaths = previous.confirmPaths ? previous.confirmPaths.filter((path) => live.has(path)) : []
  const keepError =
    previous.error && previous.error.retryPaths.some((path) => live.has(path)) ? previous.error : null
  return {
    available: true,
    total,
    groups,
    confirmPaths: keptPaths.length > 0 ? keptPaths : null,
    confirmed: keptPaths.length > 0 ? previous.confirmed : false,
    submitting: false,
    error: keepError,
    including: {},
    includeError: null,
  }
}

function overviewCleanupState(
  previous: CleanupState,
  prompts: DiffOverview['cleanupPrompts'],
): CleanupState {
  const list = prompts ?? []
  if (list.length === 0) return emptyCleanupState()
  const previousByPath = new Map(previous.items.map((item) => [item.prompt.path, item]))
  const items = list.map((prompt) => {
    const before = previousByPath.get(prompt.path)
    const keep = before && before.prompt.cleanupId === prompt.cleanupId ? before : null
    return {
      prompt,
      confirming: keep ? keep.confirming : false,
      confirmed: keep ? keep.confirmed : false,
      submitting: false,
      error: keep ? keep.error : null,
    }
  })
  return { available: true, items }
}

export function reduce(state: PanelState, action: PanelAction): PanelState {
  switch (action.type) {
    case 'bootstrap/loading':
      return { ...state, phase: 'loading', fatal: null, error: null }

    case 'bootstrap/loaded': {
      const boot = action.bootstrap
      // A job that is still running in the worker keeps its progress bar across panel reloads.
      const running = boot.activeJob && boot.activeJob.status === 'running' ? boot.activeJob : null
      const next: PanelState = {
        ...state,
        phase: 'ready',
        fatal: null,
        configured: boot.configured,
        config: boot.config,
        tokenConfigured: boot.tokenConfigured,
        secretProtection: boot.secretProtection,
        git: boot.git,
        magpie: boot.magpie,
        lastSyncAt: boot.lastSyncAt,
        repoHeadSha: boot.repoHeadSha,
        bots: boot.bots,
        pendingOps: boot.pendingOps,
        lastApplyResult: boot.lastApplyResult,
        conflict: boot.conflict,
        ...(running
          ? {
              job: {
                jobId: running.jobId,
                status: 'running' as const,
                ...(running.phase ? { phase: running.phase } : {}),
                ...(running.percent !== undefined ? { percent: running.percent } : {}),
                ...(running.message ? { message: running.message } : {}),
              },
              jobAwaitingRequest: false,
            }
          : {}),
        form: state.formDirty
          ? state.form
          : {
              owner: boot.config.owner,
              repo: boot.config.repo,
              branch: boot.config.branch,
              folder: boot.config.folder,
              token: '',
            },
      }
      if (!boot.configured) return { ...next, view: 'onboarding', diff: null, duplicate: null }
      const wanted: PanelView = state.view === 'onboarding' ? 'list' : state.view
      const keepDiff =
        wanted === 'diff' &&
        state.diff !== null &&
        boot.bots.some((bot) => bot.identityKey === state.diff?.identityKey)
      if (keepDiff) return { ...next, view: 'diff' }
      const keepDuplicate =
        wanted === 'duplicate' &&
        state.duplicate !== null &&
        boot.bots.some((bot) => bot.identityKey === state.duplicate?.identityKey)
      if (keepDuplicate) return { ...next, view: 'duplicate' }
      return {
        ...next,
        view: wanted === 'diff' || wanted === 'duplicate' ? 'list' : wanted,
        diff: wanted === 'diff' ? null : state.diff,
        duplicate: wanted === 'duplicate' ? null : state.duplicate,
      }
    }

    case 'bootstrap/failed':
      return { ...state, phase: 'failed', fatal: action.message }

    case 'form/field':
      return {
        ...state,
        formDirty: true,
        formErrors: { ...state.formErrors, [action.field]: null },
        form: { ...state.form, [action.field]: action.value },
      }

    case 'form/errors':
      return { ...state, formErrors: action.errors }

    case 'form/saving':
      return { ...state, formSaving: action.saving }

    case 'form/saved':
      return {
        ...state,
        configured: action.config.owner.length > 0 && action.config.repo.length > 0,
        config: action.config,
        tokenConfigured: action.tokenConfigured,
        formDirty: false,
        formErrors: { ...EMPTY_FORM_ERRORS },
        form: { ...state.form, token: '' },
      }

    case 'form/notice':
      return { ...state, formNotice: action.notice }

    case 'connection/testing':
      return { ...state, testing: action.testing, testResult: action.testing ? null : state.testResult }

    case 'connection/result':
      return { ...state, testing: false, testResult: action.result }

    case 'view/open':
      return {
        ...state,
        view: action.view,
        ...(action.view === 'duplicate' ? {} : { duplicate: null }),
      }

    case 'notice':
      return { ...state, notice: action.notice }

    case 'error':
      return { ...state, error: action.error }

    case 'conflict/dismiss':
      return { ...state, conflict: { active: false } }

    case 'filter':
      return { ...state, filter: action.filter }

    case 'query':
      return { ...state, query: action.query }

    case 'bots/replaced': {
      const next: PanelState = { ...state, bots: action.bots }
      if (action.pendingOps) next.pendingOps = action.pendingOps
      if (action.repoHeadSha !== undefined) next.repoHeadSha = action.repoHeadSha
      if (action.lastSyncAt !== undefined) next.lastSyncAt = action.lastSyncAt
      if (action.conflict) next.conflict = action.conflict
      const diff = next.diff
      const duplicate = next.duplicate
      const diffGone = Boolean(diff && !action.bots.some((bot) => bot.identityKey === diff.identityKey))
      const duplicateGone = Boolean(
        duplicate && !action.bots.some((bot) => bot.identityKey === duplicate.identityKey),
      )
      if (diffGone || duplicateGone) {
        return {
          ...next,
          ...(diffGone ? { view: 'list' as const, diff: null } : {}),
          ...(duplicateGone ? { view: 'list' as const, duplicate: null } : {}),
        }
      }
      return next
    }

    case 'pending/replaced': {
      const next: PanelState = { ...state, pendingOps: action.pendingOps }
      if (action.bots) next.bots = action.bots
      if (action.pendingOps.length === 0) {
        next.restart = { ...next.restart, open: false, confirmed: false }
      }
      return next
    }

    case 'result/replaced':
      return { ...state, lastApplyResult: action.result }

    case 'result/dismissed':
      return {
        ...state,
        dismissedResultJobId: state.lastApplyResult?.jobId ?? null,
      }

    case 'delete/expand':
      return { ...state, deleteConfirm: action.identityKey, remoteDeleteConfirm: null }

    case 'remote-delete/expand':
      return { ...state, remoteDeleteConfirm: action.identityKey, deleteConfirm: null }

    case 'restart/open':
      if (state.pendingOps.length === 0) return state
      return { ...state, restart: { open: true, confirmed: false, launching: false, message: null } }

    case 'restart/close':
      return { ...state, restart: { open: false, confirmed: false, launching: false, message: null } }

    case 'headers/loading':
      return {
        ...state,
        syncHeaders: { ...emptySyncHeadersState(), open: true, loading: true, identityKey: action.identityKey },
      }

    case 'headers/open': {
      const activeServer =
        action.activeServer && action.servers.some((server) => server.serverName === action.activeServer)
          ? action.activeServer
          : (action.servers[0]?.serverName ?? '')
      return {
        ...state,
        syncHeaders: {
          open: true,
          loading: false,
          identityKey: action.identityKey,
          botName: action.botName,
          servers: action.servers,
          activeServer,
          rows: rowsOf(headersForServer(action.servers, activeServer)),
          saving: false,
          message: null,
        },
      }
    }

    case 'headers/close':
      return { ...state, syncHeaders: emptySyncHeadersState() }

    case 'headers/select': {
      const server = state.syncHeaders.servers.find((entry) => entry.serverName === action.serverName)
      if (!server) return state
      // Switching drops unsaved edits rather than asking a question this panel cannot ask; the modal
      // says so next to the server chips.
      return {
        ...state,
        syncHeaders: {
          ...state.syncHeaders,
          activeServer: server.serverName,
          rows: rowsOf(server.headers),
          message: null,
        },
      }
    }

    case 'headers/key':
      return patchHeaderRow(state, action.index, (row) => ({ ...row, key: action.value }))

    case 'headers/value':
      return patchHeaderRow(state, action.index, (row) => ({ ...row, value: action.value }))

    case 'headers/reveal':
      return patchHeaderRow(state, action.index, (row) => ({ ...row, reveal: action.reveal }))

    case 'headers/remove':
      return {
        ...state,
        syncHeaders: {
          ...state.syncHeaders,
          rows: state.syncHeaders.rows.filter((_, position) => position !== action.index),
          message: null,
        },
      }

    case 'headers/add':
      if (state.syncHeaders.rows.length >= MAX_SYNC_HEADERS) {
        return {
          ...state,
          syncHeaders: { ...state.syncHeaders, message: `最多只能有 ${MAX_SYNC_HEADERS} 条请求头` },
        }
      }
      return {
        ...state,
        syncHeaders: {
          ...state.syncHeaders,
          rows: [...state.syncHeaders.rows, { key: '', value: '', reveal: false }],
          message: null,
        },
      }

    case 'headers/saving':
      return { ...state, syncHeaders: { ...state.syncHeaders, saving: action.saving } }

    case 'headers/error':
      return { ...state, syncHeaders: { ...state.syncHeaders, saving: false, message: action.message } }

    case 'headers/saved':
      // The modal is gone for good: keeping its server list around would only go stale.
      return { ...state, bots: action.bots, syncHeaders: emptySyncHeadersState() }

    case 'restart/confirmed':
      return { ...state, restart: { ...state.restart, confirmed: action.confirmed } }

    case 'restart/launching':
      return {
        ...state,
        restart: {
          ...state.restart,
          launching: action.launching,
          message: action.message === undefined ? state.restart.message : action.message,
        },
      }

    case 'job/started':
      return { ...state, job: action.job, jobAwaitingRequest: action.awaiting === true, error: null }

    case 'job/progress': {
      const current = state.job
      if (!current) return state
      if (!state.jobAwaitingRequest && current.jobId !== action.jobId) return state
      return {
        ...state,
        job: {
          ...current,
          jobId: action.jobId,
          status: 'running',
          ...(action.phase ? { phase: action.phase } : {}),
          ...(action.percent !== undefined ? { percent: action.percent } : {}),
          ...(action.message ? { message: action.message } : {}),
        },
      }
    }

    case 'job/finished':
      if (!state.job || state.job.jobId !== action.jobId) return state
      return {
        ...state,
        job: { ...state.job, status: action.status, ...(action.message ? { message: action.message } : {}) },
        jobAwaitingRequest: false,
      }

    case 'state/changed':
      return { ...state, lastSyncAt: action.lastSyncAt ?? state.lastSyncAt }

    case 'diff/open':
      return {
        ...state,
        view: 'diff',
        notice: null,
        deleteConfirm: null,
        remoteDeleteConfirm: null,
        duplicate: null,
        diff: createDiffState(action),
      }

    case 'diff/close':
      return { ...state, view: 'list', diff: null }

    case 'diff/loading':
      return withDiff(state, (diff) => ({ ...diff, loading: action.loading, error: null }))

    case 'diff/failed':
      return withDiff(state, (diff) => ({ ...diff, loading: false, error: action.message }))

    case 'diff/overview':
      return withDiff(state, (diff) => {
        const overview = action.overview
        return {
          ...diff,
          loading: false,
          error: null,
          name: overview.name || diff.name,
          soul: {
            ...diff.soul,
            identical: overview.soul.identical,
            eolOnlyDifference: overview.soul.eolOnlyDifference,
            hasBareCrWarning: overview.soul.hasBareCrWarning,
            totalHunks: overview.soul.totalHunks,
            hunks: overview.soul.hunks,
            truncatedByByteBudget: overview.soul.truncatedByByteBudget ?? false,
            choices: { ...assignAll(overview.soul.hunks.map((hunk) => hunk.id), 'skip'), ...diff.soul.choices },
          },
          files: {
            ...diff.files,
            total: overview.files.total,
            offset: overview.files.offset,
            limit: overview.files.limit,
            items: overview.files.items,
          },
          fileChoices: {
            ...diff.fileChoices,
            ...assignAll(overview.files.items.map((item) => item.relPath), 'skip'),
          },
          meta: {
            items: overview.meta.items,
            choices: { ...assignAll(overview.meta.items.map((item) => item.field), 'skip'), ...diff.meta.choices },
          },
          avatar: {
            ...diff.avatar,
            changed: overview.avatar.changed,
            local: overview.avatar.local,
            remote: overview.avatar.remote,
          },
          mcp: {
            ...diff.mcp,
            items: overview.mcp.items,
            magpie: overview.mcp.magpie,
            localHttpServers: overview.mcp.localHttpServers,
            // A choice for a server that no longer differs (e.g. just synced from the header editor)
            // would be sent as a direction for nothing; drop it instead of carrying it forward.
            choices: {
              ...assignAll(
                overview.mcp.items.map((item) => item.serverName),
                'skip',
              ),
              ...keepKnownChoices(
                diff.mcp.choices,
                overview.mcp.items.map((item) => item.serverName),
              ),
            },
          },
          scope: overviewScopeState(diff.scope, overview.scope),
          unsynced: overviewUnsyncedState(diff.unsynced, overview.unsynced),
          residue: overviewResidueState(diff.residue, overview.residue),
          cleanup: overviewCleanupState(diff.cleanup, overview.cleanupPrompts),
        }
      })

    case 'diff/tab':
      return withDiff(state, (diff) => ({ ...diff, tab: action.tab }))

    case 'diff/direction':
      return withDiff(state, (diff) => {
        if (action.scope === 'soul') {
          return { ...diff, soul: { ...diff.soul, choices: setDirection(diff.soul.choices, action.id, action.direction) } }
        }
        if (action.scope === 'file') {
          return { ...diff, fileChoices: setDirection(diff.fileChoices, action.id, action.direction) }
        }
        return { ...diff, mcp: { ...diff.mcp, choices: setDirection(diff.mcp.choices, action.id, action.direction) } }
      })

    case 'diff/meta-direction':
      return withDiff(state, (diff) => ({
        ...diff,
        meta: { ...diff.meta, choices: setDirection(diff.meta.choices, action.field, action.direction) },
      }))

    case 'diff/avatar-direction':
      return withDiff(state, (diff) => ({ ...diff, avatar: { ...diff.avatar, choice: action.direction } }))

    case 'diff/preset':
      return withDiff(state, (diff) => ({
        ...diff,
        soul: { ...diff.soul, choices: assignAll(diff.soul.hunks.map((hunk) => hunk.id), action.preset) },
        fileChoices: assignAll(diff.files.items.map((item) => item.relPath), action.preset),
        meta: { ...diff.meta, choices: assignAll(diff.meta.items.map((item) => item.field), action.preset) },
        mcp: { ...diff.mcp, choices: assignAll(diff.mcp.items.map((item) => item.serverName), action.preset) },
        avatar: { ...diff.avatar, choice: action.preset },
      }))

    case 'diff/manual-port':
      return withDiff(state, (diff) => ({ ...diff, mcp: { ...diff.mcp, manualPort: action.value } }))

    case 'diff/file-filter':
      return withDiff(state, (diff) => ({
        ...diff,
        files: {
          ...diff.files,
          category: action.category ?? diff.files.category,
          query: action.query === undefined ? diff.files.query : action.query,
        },
      }))

    case 'diff/file-page-loading':
      return withDiff(state, (diff) => ({ ...diff, files: { ...diff.files, loading: action.loading } }))

    case 'diff/file-page':
      return withDiff(state, (diff) => ({
        ...diff,
        files: {
          ...diff.files,
          loading: false,
          total: action.page.total,
          offset: action.page.offset,
          limit: action.page.limit,
          items: action.page.items,
        },
        fileChoices: {
          ...assignAll(action.page.items.map((item) => item.relPath), 'skip'),
          ...diff.fileChoices,
        },
      }))

    case 'diff/preview-loading':
      return withDiff(state, (diff) => ({
        ...diff,
        files: {
          ...diff.files,
          previews: { ...diff.files.previews, [action.relPath]: { status: 'loading' } },
          expanded: { ...diff.files.expanded, [action.relPath]: true },
        },
      }))

    case 'diff/preview':
      return withDiff(state, (diff) => ({
        ...diff,
        files: {
          ...diff.files,
          previews: { ...diff.files.previews, [action.relPath]: { status: 'ready', preview: action.preview } },
          expanded: { ...diff.files.expanded, [action.relPath]: true },
        },
      }))

    case 'diff/preview-failed':
      return withDiff(state, (diff) => ({
        ...diff,
        files: {
          ...diff.files,
          previews: { ...diff.files.previews, [action.relPath]: { status: 'error', message: action.message } },
        },
      }))

    case 'diff/preview-toggle':
      return withDiff(state, (diff) => ({
        ...diff,
        files: {
          ...diff.files,
          expanded: { ...diff.files.expanded, [action.relPath]: !diff.files.expanded[action.relPath] },
        },
      }))

    case 'diff/soul-page':
      return withDiff(state, (diff) => {
        const hunks = action.offset === 0 ? action.hunks : [...diff.soul.hunks, ...action.hunks]
        return {
          ...diff,
          soul: {
            ...diff.soul,
            totalHunks: action.totalHunks,
            hunks,
            loadingMore: false,
            choices: {
              ...assignAll(action.hunks.map((hunk) => hunk.id), 'skip'),
              ...diff.soul.choices,
            },
          },
        }
      })

    case 'diff/soul-more':
      return withDiff(state, (diff) => ({ ...diff, soul: { ...diff.soul, loadingMore: action.loading } }))

    case 'diff/submitting':
      return withDiff(state, (diff) => ({ ...diff, submitting: action.submitting }))

    case 'diff/avatar-url':
      return withDiff(state, (diff) => ({
        ...diff,
        avatar: {
          ...diff.avatar,
          urls: { ...diff.avatar.urls, [action.side]: action.url },
          loading: { ...diff.avatar.loading, [action.side]: false },
        },
      }))

    case 'diff/avatar-loading':
      return withDiff(state, (diff) => ({
        ...diff,
        avatar: {
          ...diff.avatar,
          loading: { ...diff.avatar.loading, [action.side]: action.loading },
          errors: { ...diff.avatar.errors, [action.side]: action.error ?? null },
        },
      }))

    case 'avatar/list-urls':
      return { ...state, listAvatarUrls: action.urls }

    case 'duplicate/open':
      return {
        ...state,
        view: 'duplicate',
        notice: null,
        deleteConfirm: null,
        remoteDeleteConfirm: null,
        duplicate: createDuplicateState(action),
      }

    case 'duplicate/close':
      return { ...state, view: 'list', duplicate: null }

    case 'duplicate/loading':
      return withDuplicate(state, (duplicate) => ({
        ...duplicate,
        loading: action.loading,
        loadError: null,
      }))

    case 'duplicate/failed':
      return withDuplicate(state, (duplicate) => ({
        ...duplicate,
        loading: false,
        loadError: action.message,
      }))

    case 'duplicate/overview':
      return withDuplicate(state, (duplicate) => {
        const copies = action.overview.copies
        const firstLocal = copies.find((copy) => copy.side === 'local') ?? null
        const keepCopyId = firstLocal?.copyId ?? copies[0]?.copyId ?? ''
        return {
          ...duplicate,
          name: action.overview.name || duplicate.name,
          loading: false,
          loadError: null,
          localCount: action.overview.localCount,
          remoteCount: action.overview.remoteCount,
          copies,
          selectedKeepId: keepCopyId,
          expandedCopyIds: {},
          ...defaultDuplicateCompare(copies, keepCopyId),
          activeTab: 'soul',
          compareLoading: false,
          compare: null,
          compareError: null,
          confirmed: false,
          submitting: false,
          error: null,
        }
      })

    case 'duplicate/keep':
      return withDuplicate(state, (duplicate) => {
        if (!duplicateCopyOf(duplicate.copies, action.copyId)) return duplicate
        return {
          ...duplicate,
          selectedKeepId: action.copyId,
          ...defaultDuplicateCompare(duplicate.copies, action.copyId),
          compare: null,
          compareError: null,
          confirmed: false,
          error: null,
        }
      })

    case 'duplicate/expand':
      return withDuplicate(state, (duplicate) => ({
        ...duplicate,
        expandedCopyIds: { ...duplicate.expandedCopyIds, [action.copyId]: action.expanded },
      }))

    case 'duplicate/compare-select':
      return withDuplicate(state, (duplicate) => {
        if (!duplicateCopyOf(duplicate.copies, action.copyId)) return duplicate
        return {
          ...duplicate,
          ...(action.side === 'left'
            ? { leftCopyId: action.copyId }
            : { rightCopyId: action.copyId }),
          compare: null,
          compareError: null,
        }
      })

    case 'duplicate/compare-loading':
      return withDuplicate(state, (duplicate) => ({
        ...duplicate,
        compareLoading: action.loading,
        ...(action.loading ? { compareError: null } : {}),
      }))

    case 'duplicate/compare':
      return withDuplicate(state, (duplicate) => ({
        ...duplicate,
        compareLoading: false,
        compare: action.compare,
        compareError: null,
      }))

    case 'duplicate/compare-failed':
      return withDuplicate(state, (duplicate) => ({
        ...duplicate,
        compareLoading: false,
        compare: null,
        compareError: action.message,
      }))

    case 'duplicate/tab':
      return withDuplicate(state, (duplicate) => ({ ...duplicate, activeTab: action.tab }))

    case 'duplicate/confirmed':
      return withDuplicate(state, (duplicate) => ({ ...duplicate, confirmed: action.confirmed }))

    case 'duplicate/submitting':
      return withDuplicate(state, (duplicate) => ({
        ...duplicate,
        submitting: action.submitting,
        ...(action.submitting ? { error: null, errorRolledBack: false } : {}),
      }))

    case 'duplicate/error': {
      const failed = withDuplicate(state, (duplicate) => ({
        ...duplicate,
        submitting: false,
        error: action.message,
        errorRolledBack: action.message !== null && action.rolledBack === true,
      }))
      // The cleanup request is over, however it failed: a progress bar left running would keep every
      // control disabled and make the promised retry impossible.
      if (failed.job && failed.job.status === 'running') {
        return { ...failed, job: { ...failed.job, status: 'failed' }, jobAwaitingRequest: false }
      }
      return failed
    }

    case 'scope/toggle':
      return withDiff(state, (diff) => ({
        ...diff,
        scope: { ...diff.scope, expanded: !diff.scope.expanded },
      }))

    case 'scope/draft':
      return withDiff(state, (diff) => ({
        ...diff,
        scope: { ...diff.scope, draft: action.value, draftError: null },
      }))

    case 'scope/include':
      return withDiff(state, (diff) => {
        const scope = diff.scope
        if (!scope.available) return diff
        const check = validateScopePath(action.path)
        if (!check.ok) {
          return { ...diff, scope: { ...scope, draftError: check.error, error: null } }
        }
        const path = check.path
        const alreadyIncluded =
          (scope.defaultInclude.includes(path) || scope.include.includes(path)) &&
          !scope.exclude.includes(path)
        const include = uniquePaths([...scope.include, path]).filter(
          (entry) => !scope.defaultInclude.includes(entry),
        )
        const exclude = scope.exclude.filter((entry) => entry !== path)
        const clearDraft = normalizeScopePath(scope.draft) === path
        const draft = clearDraft ? '' : scope.draft
        if (alreadyIncluded) {
          return { ...diff, scope: { ...scope, draft, draftError: null, error: null } }
        }
        return {
          ...diff,
          scope: {
            ...scope,
            include,
            exclude,
            rollback: scope.rollback ?? { include: [...scope.include], exclude: [...scope.exclude] },
            saving: true,
            draft,
            draftError: null,
            error: null,
          },
        }
      })

    case 'scope/exclude':
      return withDiff(state, (diff) => {
        const scope = diff.scope
        if (!scope.available) return diff
        const check = validateScopePath(action.path)
        if (!check.ok) {
          return { ...diff, scope: { ...scope, draftError: check.error, error: null } }
        }
        const path = check.path
        const exclude = uniquePaths([...scope.exclude, path])
        const include = scope.include.filter((entry) => entry !== path)
        if (
          JSON.stringify(exclude) === JSON.stringify(scope.exclude) &&
          JSON.stringify(include) === JSON.stringify(scope.include)
        ) {
          return { ...diff, scope: { ...scope, draftError: null, error: null } }
        }
        return {
          ...diff,
          scope: {
            ...scope,
            include,
            exclude,
            rollback: scope.rollback ?? { include: [...scope.include], exclude: [...scope.exclude] },
            saving: true,
            draftError: null,
            error: null,
          },
        }
      })

    case 'scope/reset':
      return withDiff(state, (diff) => {
        const scope = diff.scope
        if (!scope.available) return diff
        const path = normalizeScopePath(action.path)
        if (path.length === 0) return diff
        const include = scope.include.filter((entry) => entry !== path)
        const exclude = scope.exclude.filter((entry) => entry !== path)
        if (
          JSON.stringify(include) === JSON.stringify(scope.include) &&
          JSON.stringify(exclude) === JSON.stringify(scope.exclude)
        ) {
          return { ...diff, scope: { ...scope, error: null } }
        }
        return {
          ...diff,
          scope: {
            ...scope,
            include,
            exclude,
            rollback: scope.rollback ?? { include: [...scope.include], exclude: [...scope.exclude] },
            saving: true,
            error: null,
          },
        }
      })

    case 'scope/direction':
      return withDiff(state, (diff) => ({
        ...diff,
        scope: { ...diff.scope, direction: action.direction },
      }))

    case 'scope/saved': {
      const defaultInclude = uniquePaths(action.summary.defaultInclude)
      const include = uniquePaths(action.summary.include)
      const exclude = uniquePaths(action.summary.exclude)
      const next = withDiff(state, (diff) => {
        const groups = diff.unsynced.groups.filter(
          (group) => !scopeIncludesPath({ defaultInclude, include, exclude }, group.path),
        )
        const unsyncedTotal = groups.reduce((sum, group) => sum + group.fileCount, 0)
        return {
          ...diff,
          scope: {
            ...diff.scope,
            available: true,
            defaultInclude,
            include,
            exclude,
            saving: false,
            draftError: null,
            error: null,
            rollback: null,
          },
          unsynced: {
            ...diff.unsynced,
            groups,
            total: unsyncedTotal,
            detail:
              diff.unsynced.detail && groups.some((group) => group.path === diff.unsynced.detail?.path)
                ? diff.unsynced.detail
                : null,
          },
        }
      })
      return action.bots ? { ...next, bots: action.bots } : next
    }

    case 'scope/failed':
      return withDiff(state, (diff) => {
        const scope = diff.scope
        const rollback = scope.rollback
        return {
          ...diff,
          scope: {
            ...scope,
            include: rollback ? rollback.include : scope.include,
            exclude: rollback ? rollback.exclude : scope.exclude,
            rollback: null,
            saving: false,
            draftError: null,
            error: action.message,
          },
        }
      })

    case 'unsynced/toggle':
      return withDiff(state, (diff) => ({
        ...diff,
        unsynced: { ...diff.unsynced, expanded: !diff.unsynced.expanded },
      }))

    case 'unsynced/detail-loading':
      return withDiff(state, (diff) => {
        const previous = diff.unsynced.detail
        const same = previous && previous.path === action.path
        return {
          ...diff,
          unsynced: {
            ...diff.unsynced,
            detail: {
              path: action.path,
              loading: true,
              offset: action.offset,
              limit: previous?.limit ?? UNSYNCED_PAGE_SIZE,
              total: same ? previous.total : 0,
              items: same ? previous.items : [],
              error: null,
            },
          },
        }
      })

    case 'unsynced/detail-page':
      return withDiff(state, (diff) => ({
        ...diff,
        unsynced: {
          ...diff.unsynced,
          detail: {
            path: action.path,
            loading: false,
            offset: action.page.offset,
            limit: action.page.limit,
            total: action.page.total,
            items: action.page.items,
            error: null,
          },
        },
      }))

    case 'unsynced/detail-failed':
      return withDiff(state, (diff) => {
        const previous = diff.unsynced.detail
        const base =
          previous && previous.path === action.path
            ? previous
            : {
                path: action.path,
                loading: false,
                offset: 0,
                limit: UNSYNCED_PAGE_SIZE,
                total: 0,
                items: [],
                error: null,
              }
        return {
          ...diff,
          unsynced: {
            ...diff.unsynced,
            detail: { ...base, loading: false, error: action.message },
          },
        }
      })

    case 'unsynced/detail-close':
      return withDiff(state, (diff) => ({
        ...diff,
        unsynced: { ...diff.unsynced, detail: null },
      }))

    case 'residue/confirm-open':
      return withDiff(state, (diff) => {
        const live = new Set(action.paths)
        const paths = diff.residue.groups
          .map((group) => group.path)
          .filter((path) => live.has(path))
        if (paths.length === 0) return diff
        return {
          ...diff,
          residue: { ...diff.residue, confirmPaths: paths, confirmed: false, error: null },
        }
      })

    case 'residue/confirm-close':
      return withDiff(state, (diff) => ({
        ...diff,
        residue: { ...diff.residue, confirmPaths: null, confirmed: false },
      }))

    case 'residue/confirmed':
      return withDiff(state, (diff) => ({
        ...diff,
        residue: { ...diff.residue, confirmed: action.confirmed },
      }))

    case 'residue/submitting':
      return withDiff(state, (diff) => {
        const residue = diff.residue
        if (!action.submitting) {
          return { ...diff, residue: { ...residue, submitting: false } }
        }
        const paths = action.paths ?? residue.confirmPaths
        return {
          ...diff,
          residue: {
            ...residue,
            submitting: true,
            error: null,
            confirmPaths: paths && paths.length > 0 ? paths : null,
            confirmed: true,
          },
        }
      })

    case 'residue/cleaned': {
      const removed = new Set(action.removed)
      const next = withDiff(state, (diff) => {
        const groups = diff.residue.groups.filter((group) => !removed.has(group.path))
        const total = groups.reduce((sum, group) => sum + group.fileCount, 0)
        return {
          ...diff,
          residue: {
            ...diff.residue,
            groups,
            total,
            confirmPaths: null,
            confirmed: false,
            submitting: false,
            error: null,
            including: {},
            includeError: null,
          },
        }
      })
      return action.bots ? { ...next, bots: action.bots } : next
    }

    case 'residue/clean-failed':
      return withDiff(state, (diff) => {
        const residue = diff.residue
        return {
          ...diff,
          residue: {
            ...residue,
            submitting: false,
            confirmed: false,
            confirmPaths: null,
            error: {
              message: action.message,
              rolledBack: action.rolledBack === true,
              retryPaths: residue.confirmPaths ?? [],
            },
          },
        }
      })

    case 'residue/including':
      return withDiff(state, (diff) => ({
        ...diff,
        residue: {
          ...diff.residue,
          including: { ...diff.residue.including, [action.path]: action.including },
          includeError: action.including ? null : diff.residue.includeError,
        },
      }))

    case 'residue/included': {
      const defaultInclude = uniquePaths(action.summary.defaultInclude)
      const include = uniquePaths(action.summary.include)
      const exclude = uniquePaths(action.summary.exclude)
      const next = withDiff(state, (diff) => {
        const groups = diff.residue.groups.filter((group) => group.path !== action.path)
        const total = groups.reduce((sum, group) => sum + group.fileCount, 0)
        const including = { ...diff.residue.including }
        delete including[action.path]
        return {
          ...diff,
          scope: {
            ...diff.scope,
            available: true,
            defaultInclude,
            include,
            exclude,
          },
          residue: {
            ...diff.residue,
            groups,
            total,
            including,
            includeError: null,
          },
        }
      })
      return action.bots ? { ...next, bots: action.bots } : next
    }

    case 'residue/include-failed':
      return withDiff(state, (diff) => {
        const including = { ...diff.residue.including }
        delete including[action.path]
        return {
          ...diff,
          residue: { ...diff.residue, including, includeError: action.message },
        }
      })

    case 'cleanup/confirm-open':
      return withDiff(state, (diff) => ({
        ...diff,
        cleanup: {
          ...diff.cleanup,
          items: diff.cleanup.items.map((item) =>
            item.prompt.path === action.path
              ? { ...item, confirming: true, confirmed: false, error: null }
              : item,
          ),
        },
      }))

    case 'cleanup/confirm-close':
      return withDiff(state, (diff) => ({
        ...diff,
        cleanup: {
          ...diff.cleanup,
          items: diff.cleanup.items.map((item) =>
            item.prompt.path === action.path
              ? { ...item, confirming: false, confirmed: false }
              : item,
          ),
        },
      }))

    case 'cleanup/confirmed':
      return withDiff(state, (diff) => ({
        ...diff,
        cleanup: {
          ...diff.cleanup,
          items: diff.cleanup.items.map((item) =>
            item.prompt.path === action.path ? { ...item, confirmed: action.confirmed } : item,
          ),
        },
      }))

    case 'cleanup/submitting':
      return withDiff(state, (diff) => ({
        ...diff,
        cleanup: {
          ...diff.cleanup,
          items: diff.cleanup.items.map((item) =>
            item.prompt.path === action.path
              ? {
                  ...item,
                  submitting: action.submitting,
                  ...(action.submitting ? { error: null } : {}),
                }
              : item,
          ),
        },
      }))

    case 'cleanup/cleaned': {
      const next = withDiff(state, (diff) => ({
        ...diff,
        cleanup: {
          ...diff.cleanup,
          items: diff.cleanup.items.filter((item) => item.prompt.path !== action.path),
        },
      }))
      return action.bots ? { ...next, bots: action.bots } : next
    }

    case 'cleanup/kept': {
      const next = withDiff(state, (diff) => ({
        ...diff,
        cleanup: {
          ...diff.cleanup,
          items: diff.cleanup.items.filter((item) => item.prompt.path !== action.path),
        },
      }))
      return action.bots ? { ...next, bots: action.bots } : next
    }

    case 'cleanup/failed':
      return withDiff(state, (diff) => ({
        ...diff,
        cleanup: {
          ...diff.cleanup,
          items: diff.cleanup.items.map((item) =>
            item.prompt.path === action.path
              ? {
                  ...item,
                  submitting: false,
                  confirming: false,
                  confirmed: false,
                  error: action.message,
                }
              : item,
          ),
        },
      }))

    default:
      return state
  }
}

function withDuplicate(
  state: PanelState,
  patch: (duplicate: DuplicateState) => DuplicateState,
): PanelState {
  if (!state.duplicate) return state
  return { ...state, duplicate: patch(state.duplicate) }
}

/**
 * The comparison selects follow the selection: the kept copy on the left, the first copy about to be
 * removed on the right — so the default view is the decision being made. With no removable copy, any
 * other copy is still a more useful default than the same one on both sides.
 */
function defaultDuplicateCompare(
  copies: readonly DuplicateCopySummary[],
  keepCopyId: string,
): { leftCopyId: string; rightCopyId: string } {
  const keep = duplicateCopyOf(copies, keepCopyId)
  const firstRemove = keep
    ? copies.find((copy) => copy.side === 'remote' && copy.copyId !== keep.copyId)
    : undefined
  const firstOther = copies.find((copy) => copy.copyId !== keepCopyId)
  return {
    leftCopyId: keepCopyId,
    rightCopyId: firstRemove?.copyId ?? firstOther?.copyId ?? keepCopyId,
  }
}

/**
 * The list avatar cache key: the content, not the Bot, so two Bots wearing the same Mascot share one
 * object URL. `null` means "no image": the card keeps its text badge.
 */
export function listAvatarKey(
  identityKey: string,
  presence: BotListItem['presence'],
  avatar: AvatarDescriptor,
): string | null {
  if (avatar.kind === 'mascot') {
    const raw = avatar.value ?? ''
    const id = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : raw
    return id ? `mascot:${id}:${avatar.color ?? ''}` : null
  }
  if (avatar.kind === 'upload') {
    const side = presence === 'remote-only' ? 'remote' : 'local'
    return `upload:${identityKey}:${side}:${avatar.sha256 ?? ''}`
  }
  return null
}

function matchesFilter(bot: BotListItem, filter: BotFilter): boolean {
  switch (filter) {
    case 'diff':
      return bot.status === 'modified' || bot.status === 'conflict' || bot.status === 'duplicate'
    case 'remote-only':
      return bot.presence === 'remote-only'
    case 'local-only':
      return bot.presence === 'local-only'
    case 'pending':
      return bot.status.startsWith('pending') || bot.pendingOpId !== undefined
    default:
      return true
  }
}

export function selectVisibleBots(state: PanelState): BotListItem[] {
  const query = state.query.trim().toLowerCase()
  return state.bots.filter((bot) => {
    if (!matchesFilter(bot, state.filter)) return false
    if (!query) return true
    const haystack = [
      bot.name,
      bot.description ?? '',
      bot.specialty ?? '',
      bot.localFolder ?? '',
      bot.remoteSlug ?? '',
      ...(bot.duplicate?.localFolders ?? []),
      ...(bot.duplicate?.remoteDirs ?? []),
    ]
    return haystack.some((value) => value.toLowerCase().includes(query))
  })
}

export function selectFilterCounts(state: PanelState): Record<BotFilter, number> {
  const counts = { all: 0, diff: 0, 'remote-only': 0, 'local-only': 0, pending: 0 } as Record<BotFilter, number>
  for (const bot of state.bots) {
    for (const filter of BOT_FILTERS) if (matchesFilter(bot, filter)) counts[filter] += 1
  }
  return counts
}

export function selectVisibleResult(state: PanelState): ApplyHelperResult | null {
  const result = state.lastApplyResult
  if (!result) return null
  if (result.dismissed) return null
  if (state.dismissedResultJobId === result.jobId) return null
  return result
}

export function selectDiffTabCounts(diff: DiffState): Record<DiffTab, number> {
  return {
    soul: diff.soul.totalHunks,
    files: diff.files.total,
    meta: diff.meta.items.length + (diff.avatar.changed ? 1 : 0),
    mcp: diff.mcp.items.length,
  }
}

function countDirections(choices: Record<string, SyncDirection>, direction: SyncDirection): number {
  let total = 0
  for (const value of Object.values(choices)) if (value === direction) total += 1
  return total
}

export interface SelectionSummary {
  hot: number
  push: number
  cold: number
  selected: number
}

export function selectSelectionSummary(diff: DiffState): SelectionSummary {
  const soulRemote = countDirections(diff.soul.choices, 'remote-to-local')
  const soulLocal = countDirections(diff.soul.choices, 'local-to-remote')
  const fileRemote = countDirections(diff.fileChoices, 'remote-to-local')
  const fileLocal = countDirections(diff.fileChoices, 'local-to-remote')
  const metaRemote = countDirections(diff.meta.choices, 'remote-to-local')
  const metaLocal = countDirections(diff.meta.choices, 'local-to-remote')
  const mcpRemote = countDirections(diff.mcp.choices, 'remote-to-local')
  const mcpLocal = countDirections(diff.mcp.choices, 'local-to-remote')
  const avatarRemote = diff.avatar.changed && diff.avatar.choice === 'remote-to-local' ? 1 : 0
  const avatarLocal = diff.avatar.changed && diff.avatar.choice === 'local-to-remote' ? 1 : 0
  const scopeActive = diff.scope.available && diff.scope.changed && diff.scope.direction !== 'skip'
  const scopeRemote = scopeActive && diff.scope.direction === 'remote-to-local' ? 1 : 0
  const scopeLocal = scopeActive && diff.scope.direction === 'local-to-remote' ? 1 : 0
  const hot = (soulRemote > 0 ? 1 : 0) + fileRemote + avatarRemote + mcpRemote + scopeRemote
  const push = soulLocal + fileLocal + metaLocal + avatarLocal + mcpLocal + scopeLocal
  const cold = (metaRemote > 0 ? 1 : 0) + avatarRemote
  const selected =
    soulRemote +
    soulLocal +
    fileRemote +
    fileLocal +
    metaRemote +
    metaLocal +
    mcpRemote +
    mcpLocal +
    avatarRemote +
    avatarLocal +
    scopeRemote +
    scopeLocal
  return { hot, push, cold, selected }
}

/** The residue groups the open second-confirmation box would delete. */
export function selectResidueConfirmGroups(state: PanelState): ResidueGroup[] {
  const residue = state.diff?.residue
  if (!residue || !residue.confirmPaths) return []
  const wanted = new Set(residue.confirmPaths)
  return residue.groups.filter((group) => wanted.has(group.path))
}

export function selectResidueCleanGate(state: PanelState): SubmitGate {
  const diff = state.diff
  if (!diff) return { ok: false, reason: '尚未打开差异审查' }
  const residue = diff.residue
  if (!residue.confirmPaths || residue.confirmPaths.length === 0) {
    return { ok: false, reason: '请选择要清理的云端旧副本' }
  }
  if (residue.submitting || state.job?.status === 'running') {
    return { ok: false, reason: '正在清理云端旧副本，请等待完成' }
  }
  if (!residue.confirmed) return { ok: false, reason: '请勾选确认清理云端旧副本' }
  return { ok: true, reason: null }
}

/** The toast after a successful cloud-residue cleanup: only cloud copies were removed. */
export function selectResidueCleanedNotice(removedCount: number): { tone: 'success'; text: string } {
  return {
    tone: 'success',
    text: `云端旧副本已清理，本机文件已保留（${removedCount} 项）。`,
  }
}

export function selectCleanupGate(state: PanelState, path: string): SubmitGate {
  const diff = state.diff
  if (!diff) return { ok: false, reason: '尚未打开差异审查' }
  const item = diff.cleanup.items.find((entry) => entry.prompt.path === path)
  if (!item) return { ok: false, reason: '该路径没有待清理的本机旧副本' }
  if (item.submitting || state.job?.status === 'running') {
    return { ok: false, reason: '正在清理本机旧副本，请等待完成' }
  }
  if (!item.confirming) return { ok: false, reason: '请先打开确认区' }
  if (!item.confirmed) return { ok: false, reason: '请勾选确认清理本机旧副本' }
  return { ok: true, reason: null }
}

export interface SubmitGate {
  ok: boolean
  reason: string | null
}

export function selectSubmitGate(state: PanelState): SubmitGate {
  const diff = state.diff
  if (!diff) return { ok: false, reason: '尚未选择要审查的 Bot' }
  if (diff.loading) return { ok: false, reason: '差异仍在加载' }
  if (diff.error) return { ok: false, reason: '差异加载失败，请重试' }
  if (state.job?.status === 'running') return { ok: false, reason: '另一个同步任务正在进行，请等待其完成' }
  if (diff.submitting) return { ok: false, reason: '正在提交所选变更…' }
  if (selectSelectionSummary(diff).selected === 0) return { ok: false, reason: '请至少选择一项变更方向' }
  return { ok: true, reason: null }
}

export function selectCanTriggerRestart(state: PanelState): boolean {
  return state.pendingOps.length > 0 && state.job?.status !== 'running' && !state.restart.launching
}

export function selectManualPort(state: PanelState): number | null {
  const raw = state.diff?.mcp.manualPort.trim() ?? ''
  if (!/^\d{1,5}$/.test(raw)) return null
  const port = Number(raw)
  return port >= 1 && port <= 65535 ? port : null
}

export function selectDuplicateCopy(
  state: PanelState,
  copyId: string | null | undefined,
): DuplicateCopySummary | null {
  if (!copyId) return null
  return duplicateCopyOf(state.duplicate?.copies ?? [], copyId)
}

/** Every remote copy that the current selection would delete, in the list's own stable order. */
export function selectDuplicateRemoveDirs(state: PanelState): string[] {
  const duplicate = state.duplicate
  if (!duplicate) return []
  const keep = duplicateCopyOf(duplicate.copies, duplicate.selectedKeepId)
  if (!keep) return []
  return duplicate.copies
    .filter((copy) => copy.side === 'remote' && copy.copyId !== keep.copyId)
    .map((copy) => copy.path)
}

export type DuplicateSummaryKind =
  | 'no-keep'
  | 'keep-local'
  | 'keep-remote'
  | 'keep-remote-cloud-only'
  | 'keep-remote-multi-local'
  | 'no-remotes'

/**
 * What the bottom bar says, as data: `render.ts` only chooses the wording. Keeping the decision here
 * means the summary, the enabled button and the removal list can never disagree.
 */
export interface DuplicateActionSummary {
  kind: DuplicateSummaryKind
  keepCopyId: string | null
  keepPath: string | null
  keepSide: 'local' | 'remote' | null
  removeRemoteDirs: string[]
  removableCount: number
  localCount: number
  remoteCount: number
}

export function selectDuplicateActionSummary(state: PanelState): DuplicateActionSummary {
  const duplicate = state.duplicate
  const empty: DuplicateActionSummary = {
    kind: 'no-keep',
    keepCopyId: null,
    keepPath: null,
    keepSide: null,
    removeRemoteDirs: [],
    removableCount: 0,
    localCount: duplicate?.localCount ?? 0,
    remoteCount: duplicate?.remoteCount ?? 0,
  }
  if (!duplicate) return empty
  const keep = duplicateCopyOf(duplicate.copies, duplicate.selectedKeepId)
  if (!keep) return empty
  const removeRemoteDirs = selectDuplicateRemoveDirs(state)
  const kind: DuplicateSummaryKind =
    removeRemoteDirs.length === 0
      ? 'no-remotes'
      : keep.side === 'remote'
        ? duplicate.localCount === 0
          ? 'keep-remote-cloud-only'
          : duplicate.localCount > 1
            ? 'keep-remote-multi-local'
            : 'keep-remote'
        : 'keep-local'
  return {
    kind,
    keepCopyId: keep.copyId,
    keepPath: keep.path,
    keepSide: keep.side,
    removeRemoteDirs,
    removableCount: removeRemoteDirs.length,
    localCount: duplicate.localCount,
    remoteCount: duplicate.remoteCount,
  }
}

/**
 * The toast after a successful remote cleanup. A cleanup that leaves several local copies has *not*
 * lifted the duplicate lock, so it must never claim it did.
 */
export function selectDuplicateResolvedNotice(
  removedCount: number,
  remainingLocalDuplicates: number,
): { tone: 'success' | 'warning'; text: string } {
  if (remainingLocalDuplicates > 0) {
    return {
      tone: 'warning',
      text: `已清理 ${removedCount} 个多余云端副本；本机仍存在 ${remainingLocalDuplicates} 个同名副本，仍处于重名冲突，请先清理本机重复项。`,
    }
  }
  return { tone: 'success', text: `已清理 ${removedCount} 个多余云端副本，已解除重名锁定。` }
}

/** True while the cleanup request is in flight: every control that could race with it is disabled. */
export function selectDuplicateBusy(state: PanelState): boolean {
  return Boolean(state.duplicate?.submitting || state.job?.status === 'running')
}

export function selectDuplicateSubmitGate(state: PanelState): SubmitGate {
  const duplicate = state.duplicate
  if (!duplicate) return { ok: false, reason: '尚未打开重名处理' }
  if (duplicate.loading) return { ok: false, reason: '冲突详情仍在加载' }
  if (duplicate.loadError) return { ok: false, reason: '冲突详情加载失败，请返回列表重试' }
  const summary = selectDuplicateActionSummary(state)
  if (!summary.keepCopyId) return { ok: false, reason: '请先选择要保留的副本' }
  if (summary.removableCount === 0) return { ok: false, reason: '当前没有多余云端副本可清理' }
  if (selectDuplicateBusy(state)) return { ok: false, reason: '正在清理多余云端副本，请等待完成' }
  if (!duplicate.confirmed) return { ok: false, reason: '请勾选确认保留项与待清理云端副本' }
  return { ok: true, reason: null }
}
