// GitHub Issues (view E): repo discovery from Orca's registered Git repos, an on-demand `gh` client
// (never part of the 15s board poll), Chinese error classification, the issueLinks dedup state machine
// and the structured dispatch body the orchestrator receives. Every `gh` call is an argument array —
// never a shell string — with a bounded timeout, bounded output and a small whitelist environment.
import { NO_REPLY_HINT, type AuthorRelation, type GhError, type GhIssueRow, type IssueLink, type RawBot, type RawRepo } from './protocol.ts'
import type { ExecFileFn, ExecFileResult } from './orca-cli.ts'

const GH_TIMEOUT_MS = 9_000
const GH_MAX_BUFFER = 2 * 1024 * 1024
const LIST_CACHE_TTL_MS = 60_000
const VIEWER_CACHE_TTL_MS = 5 * 60_000
const MAX_ISSUE_BODY_CHARS = 1200
const MAX_ISSUE_LINKS = 200
const DEFAULT_ISSUE_LIMIT = 30
const MAX_ISSUE_LIMIT = 100
const REPO_LIST_CONCURRENCY = 2

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_NAME_PATTERN = /^[A-Za-z0-9_.-]+$/

/** Only http/https URLs may ever be opened or persisted as an Issue link. */
export function isSafeHttpUrl(value: string | null | undefined): boolean {
  const text = (value ?? '').trim()
  if (text.length === 0) return false
  try {
    const parsed = new URL(text)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/** The canonical fallback URL for one Issue, used when an external URL fails the whitelist. */
export function canonicalIssueUrl(repo: string, number: number): string {
  return `https://github.com/${repo}/issues/${number}`
}

/** The `gh` environment whitelist: auth/config/proxy/PATH only, never the whole process env. */
const GH_ENV_KEYS = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'GH_CONFIG_DIR',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_HOST',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'all_proxy',
  'no_proxy',
  'SystemRoot',
  'ComSpec',
  'PATHEXT',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
]

export function ghEnv(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const key of GH_ENV_KEYS) {
    if (env[key] !== undefined) out[key] = env[key]
  }
  return out
}

/**
 * Parses `gitRemoteIdentity.canonicalKey` (e.g. `github.com/owner/repo`) into `owner/repo`.
 * Non-GitHub hosts (GitLab, Bitbucket, local paths) are ignored (`null`).
 */
export function parseGithubCanonicalKey(canonicalKey: string | null | undefined): string | null {
  let value = (canonicalKey ?? '').trim()
  if (value.length === 0) return null
  value = value.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '').replace(/^ssh:\/\//, '')
  // A SCP-like remote (`git@github.com:owner/repo.git`) is also accepted.
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):([^/\s]+\/[^/\s]+?)(?:\.git)?$/.exec(value)
  if (scp && !value.includes('://')) {
    value = `${scp[1]}/${scp[2]}`
  }
  const parts = value.replace(/^\/+/, '').split('/').filter((part) => part.length > 0)
  if (parts.length < 3) return null
  const host = parts[0]!.toLowerCase().replace(/^www\./, '')
  if (host !== 'github.com') return null
  const owner = parts[1]!.trim()
  const repo = parts[2]!.trim().replace(/\.git$/i, '')
  if (!owner || !repo) return null
  const key = `${owner}/${repo}`
  return isValidRepo(key) ? key : null
}

/** The GitHub repos discovered from `orca repo list --json` (hidden and non-GitHub rows ignored). */
export function discoverGithubRepos(repos: readonly RawRepo[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const repo of repos) {
    if (!repo || repo.hiddenAt != null) continue
    const key = parseGithubCanonicalKey(repo.gitRemoteIdentity?.canonicalKey)
    if (!key) continue
    const folded = key.toLowerCase()
    if (seen.has(folded)) continue
    seen.add(folded)
    out.push(key)
  }
  return out.sort((left, right) => left.toLowerCase().localeCompare(right.toLowerCase()))
}

/** Parses a comma/whitespace separated `owner/repo` setting, dropping malformed tokens. */
export function parseRepoListSetting(raw: string | null | undefined): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const token of (raw ?? '').split(/[\s,，;；]+/)) {
    const value = token.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '')
    if (!isValidRepo(value)) continue
    const folded = value.toLowerCase()
    if (seen.has(folded)) continue
    seen.add(folded)
    out.push(value)
  }
  return out
}

/** Deduplicates repo lists case-insensitively, preserving the first spelling. */
export function mergeRepoLists(...lists: readonly (readonly string[])[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const list of lists) {
    for (const raw of list) {
      const value = raw.trim()
      if (!isValidRepo(value)) continue
      const folded = value.toLowerCase()
      if (seen.has(folded)) continue
      seen.add(folded)
      out.push(value)
    }
  }
  return out
}

/** The repos the Issues drawer actually queries: (discovered ∪ extra) − excluded. */
export function enabledGithubRepos(input: {
  discovered: readonly string[]
  extra: readonly string[]
  excluded: readonly string[]
}): string[] {
  const excludedFolded = new Set(input.excluded.map((repo) => repo.trim().toLowerCase()))
  return mergeRepoLists(input.discovered, input.extra).filter(
    (repo) => !excludedFolded.has(repo.toLowerCase()),
  )
}

export function issueKeyOf(repo: string, number: number): string {
  return `${repo.trim()}#${number}`
}

/**
 * Whether a raw string is a well-formed `owner/repo` identifier. The owner must start with an
 * alphanumeric (so `-foo/bar` and `--flag/repo` are refused) and the repo name must not be `.`,
 * `..`, or start with `-` (so path traversal and option injection never reach `gh --repo`).
 */
export function isValidRepo(value: string): boolean {
  const text = value.trim()
  const slash = text.indexOf('/')
  if (slash <= 0 || slash !== text.lastIndexOf('/') || slash === text.length - 1) return false
  const owner = text.slice(0, slash)
  const repo = text.slice(slash + 1)
  if (!OWNER_PATTERN.test(owner)) return false
  if (!REPO_NAME_PATTERN.test(repo)) return false
  if (repo === '.' || repo === '..' || repo.startsWith('-')) return false
  return repo.length <= 100
}

/** `owner/repo#123` → `{ repo, number }`, or `null` when malformed. */
export function parseIssueKey(issueKey: string): { repo: string; number: number } | null {
  const text = issueKey.trim()
  const hash = text.lastIndexOf('#')
  if (hash <= 0) return null
  const repo = text.slice(0, hash)
  const rawNumber = text.slice(hash + 1)
  if (!/^\d+$/.test(rawNumber)) return null
  if (!isValidRepo(repo)) return null
  const number = Number(rawNumber)
  if (!Number.isInteger(number) || number <= 0) return null
  return { repo, number }
}

/**
 * Validates the optional first-round Bot a dispatcher picked: no control characters/newlines, must
 * be a known Bot from `orca bot list`, and must never be the orchestrator Bot itself.
 */
export function validateDispatchTargetBot(input: {
  raw: string | null | undefined
  bots: readonly RawBot[]
  orchestrator: string
}): { ok: true; targetBot: string } | { ok: false; message: string } {
  const original = input.raw ?? ''
  if (/[\u0000-\u001f\u007f]/.test(original)) {
    return { ok: false, message: '指定的首轮 Bot 名称包含非法字符' }
  }
  const text = original.trim()
  if (text.length === 0) return { ok: true, targetBot: '' }
  if (text.length > 64) return { ok: false, message: '指定的首轮 Bot 名称过长' }
  const matchBot = (selector: string): RawBot | null => {
    const needle = selector.trim()
    if (!needle) return null
    return (
      input.bots.find((bot) => bot.id === needle) ??
      input.bots.find((bot) => bot.name === needle) ??
      input.bots.find((bot) => bot.name.toLowerCase() === needle.toLowerCase()) ??
      null
    )
  }
  const target = matchBot(text)
  if (!target) return { ok: false, message: `未找到指定的首轮 Bot：${text}` }
  const orchestrator = matchBot(input.orchestrator)
  if (
    target.name === input.orchestrator.trim() ||
    target.id === input.orchestrator.trim() ||
    (orchestrator && target.id === orchestrator.id)
  ) {
    return { ok: false, message: '首轮 Bot 不能是编排 Bot 自身，请选择其他 Bot 或留空自动路由' }
  }
  return { ok: true, targetBot: target.name }
}

/** Keeps only well-shaped persisted Issue links (deduped by issueKey, newest wins). */
export function sanitizeIssueLinks(raw: unknown): IssueLink[] {
  if (!Array.isArray(raw)) return []
  const byKey = new Map<string, IssueLink>()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    const issueKey = typeof record.issueKey === 'string' ? record.issueKey.trim().slice(0, 256) : ''
    const parsed = parseIssueKey(issueKey)
    if (!parsed) continue
    const rawUrl = typeof record.url === 'string' ? record.url.trim().slice(0, 1024) : ''
    const orchestratorChatId =
      typeof record.orchestratorChatId === 'string' ? record.orchestratorChatId.trim().slice(0, 128) : ''
    const bot = typeof record.bot === 'string' ? record.bot.trim().slice(0, 128) : ''
    if (!rawUrl || !orchestratorChatId || !bot) continue
    const url = isSafeHttpUrl(rawUrl) ? rawUrl : canonicalIssueUrl(parsed.repo, parsed.number)
    const createdAt =
      typeof record.createdAt === 'number' && Number.isFinite(record.createdAt) ? record.createdAt : 0
    const link: IssueLink = {
      issueKey: issueKeyOf(parsed.repo, parsed.number),
      url,
      orchestratorChatId,
      bot,
      createdAt,
    }
    const folded = link.issueKey.toLowerCase()
    const existing = byKey.get(folded)
    if (!existing || link.createdAt >= existing.createdAt) byKey.set(folded, link)
  }
  return [...byKey.values()]
}

/** Keeps the newest {@link MAX_ISSUE_LINKS} links. */
export function trimIssueLinks(links: readonly IssueLink[]): IssueLink[] {
  return [...links].sort((left, right) => right.createdAt - left.createdAt).slice(0, MAX_ISSUE_LINKS)
}

/** Inserts or replaces the link for its issueKey (one live link per Issue). */
export function upsertIssueLink(links: readonly IssueLink[], link: IssueLink): IssueLink[] {
  const folded = link.issueKey.toLowerCase()
  const rest = links.filter((entry) => entry.issueKey.toLowerCase() !== folded)
  return trimIssueLinks([link, ...rest])
}

/**
 * The link that still blocks a duplicate dispatch: its orchestrator chat is not known closed.
 * A closed chat's link is kept for history but no longer blocks a fresh dispatch.
 */
export function activeIssueLink(
  links: readonly IssueLink[],
  issueKey: string,
  isChatClosed: (chatId: string) => boolean,
): IssueLink | null {
  const folded = issueKey.trim().toLowerCase()
  const candidates = links
    .filter((entry) => entry.issueKey.toLowerCase() === folded)
    .sort((left, right) => right.createdAt - left.createdAt)
  for (const link of candidates) {
    if (!link.orchestratorChatId) continue
    if (!isChatClosed(link.orchestratorChatId)) return link
  }
  return null
}

/** Classifies a failed `gh` run into one actionable Chinese message. */
export function classifyGhFailure(input: {
  code?: number
  stdout?: string
  stderr?: string
  timedOut?: boolean
  error?: string | Error
}): GhError {
  const detail = [
    input.stderr ?? '',
    input.stdout ?? '',
    typeof input.error === 'string' ? input.error : input.error ? String(input.error.message ?? '') : '',
  ]
    .join('\n')
    .trim()
  const text = detail.toLowerCase()
  const trimmedDetail = detail.slice(0, 400)
  const base = (kind: GhError['kind'], message: string): GhError => ({
    kind,
    message,
    retryable: true,
    ...(trimmedDetail ? { detail: trimmedDetail } : {}),
  })
  if (input.timedOut === true || /timed?\s*out|timeout|etimedout|esockettimedout|sigterm/.test(text)) {
    return base('timeout', '访问 GitHub 超时，请检查网络后重试')
  }
  if (/enoent|command not found|no such file|not recognized|不是内部或外部命令/.test(text) || input.code === 127) {
    return base(
      'not_installed',
      '未安装 GitHub CLI（gh）。请先安装 gh（macOS 可用 brew install gh，Windows 可用 winget install GitHub.cli），完成后重试',
    )
  }
  if (
    /not logged|auth login|authentication|not authenticated|http 401|bad credentials|requires authentication|gh_token|no oauth/.test(
      text,
    )
  ) {
    return base('not_logged_in', 'GitHub CLI（gh）未登录，请先执行 gh auth login 后重试')
  }
  if (/rate limit|too many requests|api rate limit|abuse detection|\b403\b/.test(text)) {
    return base('rate_limited', 'GitHub API 触发限流，请稍后重试')
  }
  if (/enotfound|econnrefused|econnreset|eai_again|getaddrinfo|network|socket hang up/.test(text)) {
    return base('network', '无法连接 GitHub，请检查网络后重试')
  }
  const reason = trimmedDetail || `退出码 ${input.code ?? 1}`
  return base('unknown', `拉取 GitHub Issue 失败：${reason}`)
}

/** Truncates an Issue body to the dispatch summary limit (default 1200 chars). */
export function truncateIssueBody(body: string | null | undefined, max = MAX_ISSUE_BODY_CHARS): string {
  const text = (body ?? '').trim()
  if (text.length <= max) return text
  return `${text.slice(0, max)}…`
}

const RELATION_TEXT: Record<AuthorRelation, string> = {
  owner: '当前登录用户本人提出',
  external: '外部用户提出（非仓库 owner）',
  unknown: '无法确认作者归属（gh 当前用户未知）',
}

/** The structured handoff subject/body for a dispatched Issue (author relation included). */
export function buildIssueDispatch(input: {
  repo: string
  number: number
  title: string
  url: string
  labels: readonly string[]
  author: string
  authorRelation: AuthorRelation
  body: string
  targetBot?: string
}): { subject: string; body: string } {
  const title = input.title.trim().slice(0, 200)
  const labels = input.labels.map((label) => label.trim()).filter((label) => label.length > 0)
  const author = input.author.trim() || 'unknown'
  const lines = [
    '请处理以下 GitHub Issue：',
    '',
    `仓库：${input.repo}`,
    `Issue：#${input.number}`,
    `URL：${input.url}`,
    `标题：${title}`,
    `标签：${labels.length > 0 ? labels.join('、') : '无'}`,
    `作者：@${author}（${RELATION_TEXT[input.authorRelation]}）`,
  ]
  if (input.authorRelation === 'external') {
    lines.push(
      '边界：这是外部用户提出的 Issue，请严格遵守外部 Issue 协作边界：不要直接修改原 Issue 正文，涉及原 Issue 的改动先请 owner 确认。',
    )
  }
  lines.push('', '正文摘要：', truncateIssueBody(input.body) || '（正文为空）')
  let body = lines.join('\n')
  const targetBot = (input.targetBot ?? '').trim()
  if (targetBot) body = `请交给 ${targetBot} 处理：\n${body}`
  return {
    subject: `[GitHub Issue] ${input.repo}#${input.number} ${title}`.slice(0, 240),
    body: `${body}\n\n${NO_REPLY_HINT}`,
  }
}

function normalizeLabels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const labels: string[] = []
  for (const entry of raw) {
    if (typeof entry === 'string' && entry.trim()) labels.push(entry.trim())
    else if (entry && typeof entry === 'object') {
      const name = (entry as Record<string, unknown>).name
      if (typeof name === 'string' && name.trim()) labels.push(name.trim())
    }
  }
  return labels
}

function authorLogin(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim()
  if (raw && typeof raw === 'object') {
    const login = (raw as Record<string, unknown>).login
    if (typeof login === 'string') return login.trim()
  }
  return ''
}

type RawGhIssueListRow = {
  number?: unknown
  title?: unknown
  author?: unknown
  labels?: unknown
  updatedAt?: unknown
  url?: unknown
}

export type GhIssueListRow = {
  repo: string
  number: number
  title: string
  author: string
  labels: string[]
  updatedAt: string
  url: string
  issueKey: string
}

export type GhIssueView = GhIssueListRow & { body: string }

export type GhListResult =
  | { ok: true; rows: GhIssueListRow[]; fromCache: boolean }
  | { ok: false; error: GhError }

export type GhViewResult = { ok: true; issue: GhIssueView } | { ok: false; error: GhError }

export type GhClient = {
  viewerLogin(refresh?: boolean): Promise<string | null>
  listIssues(repo: string, options?: { limit?: number; refresh?: boolean }): Promise<GhListResult>
  issueView(repo: string, number: number): Promise<GhViewResult>
  listIssuesForRepos(
    repos: readonly string[],
    options?: { limit?: number; refresh?: boolean },
  ): Promise<{
    rows: GhIssueListRow[]
    errors: { repo: string; error: GhError }[]
    fromCache: boolean
    viewerLogin: string | null
  }>
  clearCache(): void
}

export type GhClientOptions = {
  execFile: ExecFileFn
  env?: Record<string, string | undefined>
  now?: () => number
  timeoutMs?: number
  maxBodyChars?: number
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next++
      out[index] = await task(items[index]!)
    }
  })
  await Promise.all(workers)
  return out
}

export function clampIssueLimit(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return DEFAULT_ISSUE_LIMIT
  return Math.min(MAX_ISSUE_LIMIT, Math.max(1, Math.round(parsed)))
}

export function createGhClient(options: GhClientOptions): GhClient {
  const execFile = options.execFile
  const env = ghEnv(options.env ?? process.env)
  const now = options.now ?? (() => Date.now())
  const timeoutMs = options.timeoutMs ?? GH_TIMEOUT_MS
  const maxBodyChars = options.maxBodyChars ?? MAX_ISSUE_BODY_CHARS
  const listCache = new Map<string, { at: number; rows: GhIssueListRow[] }>()
  let viewerCache: { at: number; login: string | null } | null = null

  const runGh = async (args: string[]): Promise<ExecFileResult> => {
    try {
      return await execFile('gh', args, { timeoutMs, maxBuffer: GH_MAX_BUFFER, env })
    } catch (error) {
      return { stdout: '', stderr: error instanceof Error ? error.message : String(error), code: 1 }
    }
  }

  const parseRows = (repo: string, stdout: string): GhIssueListRow[] | null => {
    let parsed: unknown
    try {
      parsed = JSON.parse(stdout)
    } catch {
      return null
    }
    if (!Array.isArray(parsed)) return null
    const rows: GhIssueListRow[] = []
    for (const raw of parsed as RawGhIssueListRow[]) {
      if (!raw || typeof raw !== 'object') continue
      const number = Number(raw.number)
      if (!Number.isInteger(number) || number <= 0) continue
      const title = typeof raw.title === 'string' ? raw.title.trim() : ''
      const rawUrl = typeof raw.url === 'string' ? raw.url.trim() : ''
      const url = isSafeHttpUrl(rawUrl) ? rawUrl : canonicalIssueUrl(repo, number)
      rows.push({
        repo,
        number,
        title,
        author: authorLogin(raw.author),
        labels: normalizeLabels(raw.labels),
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
        url,
        issueKey: issueKeyOf(repo, number),
      })
    }
    return rows
  }

  const viewerLogin = async (refresh = false): Promise<string | null> => {
    if (!refresh && viewerCache && now() - viewerCache.at < VIEWER_CACHE_TTL_MS) return viewerCache.login
    const result = await runGh(['api', 'user'])
    let login: string | null = null
    if (result.code === 0) {
      try {
        const parsed = JSON.parse(result.stdout) as { login?: unknown }
        login = typeof parsed.login === 'string' && parsed.login.trim() ? parsed.login.trim() : null
      } catch {
        login = null
      }
    }
    // Only a real non-empty login is cached; a failed/empty probe must retry next time.
    if (login) viewerCache = { at: now(), login }
    return login
  }

  const listIssues = async (
    repo: string,
    listOptions?: { limit?: number; refresh?: boolean },
  ): Promise<GhListResult> => {
    const limit = clampIssueLimit(listOptions?.limit)
    const cacheKey = `${repo.toLowerCase()}|${limit}`
    if (!listOptions?.refresh) {
      const cached = listCache.get(cacheKey)
      if (cached && now() - cached.at < LIST_CACHE_TTL_MS) {
        return { ok: true, rows: cached.rows.map((row) => ({ ...row })), fromCache: true }
      }
    }
    const result = await runGh([
      'issue',
      'list',
      '--repo',
      repo,
      '--state',
      'open',
      '--limit',
      String(limit),
      '--json',
      'number,title,author,labels,updatedAt,url',
    ])
    if (result.code !== 0) return { ok: false, error: classifyGhFailure(result) }
    const rows = parseRows(repo, result.stdout)
    if (rows === null) {
      return {
        ok: false,
        error: {
          kind: 'unknown',
          message: 'GitHub CLI 返回的 Issue 列表无法解析，请稍后重试',
          retryable: true,
          detail: result.stdout.trim().slice(0, 200),
        },
      }
    }
    listCache.set(cacheKey, { at: now(), rows })
    return { ok: true, rows: rows.map((row) => ({ ...row })), fromCache: false }
  }

  const issueView = async (repo: string, number: number): Promise<GhViewResult> => {
    const result = await runGh([
      'issue',
      'view',
      String(number),
      '--repo',
      repo,
      '--json',
      'body,author,labels,title,url',
    ])
    if (result.code !== 0) return { ok: false, error: classifyGhFailure(result) }
    let parsed: Record<string, unknown>
    try {
      const value: unknown = JSON.parse(result.stdout)
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object')
      parsed = value as Record<string, unknown>
    } catch {
      return {
        ok: false,
        error: { kind: 'unknown', message: 'GitHub CLI 返回的 Issue 详情无法解析，请稍后重试', retryable: true },
      }
    }
    const title = typeof parsed.title === 'string' ? parsed.title.trim() : ''
    const rawUrl = typeof parsed.url === 'string' ? parsed.url.trim() : ''
    const url = isSafeHttpUrl(rawUrl) ? rawUrl : canonicalIssueUrl(repo, number)
    return {
      ok: true,
      issue: {
        repo,
        number,
        title,
        author: authorLogin(parsed.author),
        labels: normalizeLabels(parsed.labels),
        updatedAt: '',
        url,
        issueKey: issueKeyOf(repo, number),
        body: truncateIssueBody(typeof parsed.body === 'string' ? parsed.body : '', maxBodyChars),
      },
    }
  }

  return {
    viewerLogin,
    listIssues,
    issueView,
    async listIssuesForRepos(repos, listOptions) {
      const limit = clampIssueLimit(listOptions?.limit)
      const refresh = listOptions?.refresh === true
      const results = await mapConcurrent(repos, REPO_LIST_CONCURRENCY, async (repo) => ({
        repo,
        result: await listIssues(repo, { limit, refresh }),
      }))
      const rows: GhIssueListRow[] = []
      const errors: { repo: string; error: GhError }[] = []
      let allCached = results.length > 0
      for (const entry of results) {
        if (entry.result.ok) {
          rows.push(...entry.result.rows)
          if (!entry.result.fromCache) allCached = false
        } else {
          errors.push({ repo: entry.repo, error: entry.result.error })
          allCached = false
        }
      }
      // No rows means there is no author to compare against; skip the extra `gh api user` call.
      const login = rows.length === 0 ? null : await viewerLogin(refresh)
      return { rows, errors, fromCache: allCached, viewerLogin: login }
    },
    clearCache() {
      listCache.clear()
      viewerCache = null
    },
  }
}

/** Builds the board row shape (author relation + active link) from a raw gh row. */
export function decorateIssueRow(
  row: GhIssueListRow,
  input: {
    viewerLogin: string | null
    links: readonly IssueLink[]
    isChatClosed: (chatId: string) => boolean
  },
): GhIssueRow {
  const relation: AuthorRelation =
    input.viewerLogin && row.author
      ? row.author.toLowerCase() === input.viewerLogin.toLowerCase()
        ? 'owner'
        : 'external'
      : 'unknown'
  const link = activeIssueLink(input.links, row.issueKey, input.isChatClosed)
  return {
    ...row,
    authorRelation: relation,
    ...(link ? { linked: { chatId: link.orchestratorChatId, bot: link.bot } } : {}),
  }
}
