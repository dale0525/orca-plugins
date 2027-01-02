// The Git side: one persistent clone per repository/branch, serialized so two syncs can never fight
// over `.git/index.lock`, and a PAT that only ever exists inside a child process environment.
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { sha256Hex, validateSyncConfig } from './identity.ts'
import { MAX_GITIGNORE_BYTES, readSafeGitignoreFile } from './gitignore.ts'
import { resolveContainedPath } from './safe-path.ts'
import { invalidateHashCacheForPrefix } from './filter.ts'

export interface GitCommandResult {
  code: number
  stdout: string
  stderr: string
}

export type GitRunner = (
  args: string[],
  options: {
    cwd?: string
    env: NodeJS.ProcessEnv
    signal?: AbortSignal
    onStderr?: (chunk: string) => void
  },
) => Promise<GitCommandResult>

/** `spawn` with `shell: false`: no shell quoting, no injection through a repository name. */
export const defaultGitRunner: GitRunner = (args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd: options.cwd,
      env: options.env,
      signal: options.signal,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
      options.onStderr?.(chunk)
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
  })

export type GitProgressPhase = 'cloning' | 'fetching' | 'committing' | 'pushing'
export type GitProgress = (progress: {
  phase: GitProgressPhase
  message: string
  percent?: number
}) => void

export class GitError extends Error {
  readonly phase: GitProgressPhase
  readonly code: number
  /** Set when Git failed for a reason the panel names and hints about, e.g. `push_protection`. */
  readonly failureCode?: string
  /** Set when the failed repository write was undone, so the cache is exactly as it was. */
  rolledBack = false
  constructor(phase: GitProgressPhase, code: number, message: string, failureCode?: string) {
    super(message)
    this.name = 'GitError'
    this.phase = phase
    this.code = code
    this.failureCode = failureCode
  }
}

/**
 * GitHub reports every repository-rule violation as `GH013`, so that code alone does not mean a
 * secret was caught: branch protection and commit-signature rules print the same line. Only the
 * secret-scanning wording, or the unblock link itself, identifies Push Protection.
 */
const PUSH_PROTECTION_PATTERNS: readonly RegExp[] = [
  /push cannot contain secrets/i,
  /push protection/i,
  /secret scanning/i,
  /unblock-secret/i,
]

const UNBLOCK_URL_RE = /https:\/\/github\.com\/\S*\/security\/secret-scanning\/unblock-secret\/\S+/

export interface PushProtectionInfo {
  /** The one-click allow link GitHub prints, when the output carries it. */
  unblockUrl: string | null
  message: string
}

/**
 * Recognises a GitHub Push Protection rejection and turns it into a message the panel can show.
 * The message carries only the facts — what was blocked, the allow link, GitHub's own output —
 * while the steps a person takes next live in the panel's `push_protection` hint. Returns `null`
 * for every other Git failure, including a plain `GH013` repository-rule rejection.
 */
export function detectPushProtection(stderr: string): PushProtectionInfo | null {
  if (!PUSH_PROTECTION_PATTERNS.some((pattern) => pattern.test(stderr))) return null
  const unblockUrl = UNBLOCK_URL_RE.exec(stderr)?.[0].replace(/[),.;]+$/, '') ?? null
  const lines = [
    'GitHub Push Protection 拦截了本次推送：提交里含明文凭据（MCP 的 headers 或 env）。',
  ]
  lines.push(
    unblockUrl
      ? `放行链接：${unblockUrl}`
      : 'GitHub 输出里没有放行链接，请到仓库 Settings → Code security 查看被拦截的凭据。',
  )
  lines.push(`GitHub 原始输出：${stderr.trim()}`)
  return { unblockUrl, message: lines.join('\n') }
}

/** Replaces every secret with `[REDACTED]`; used on all captured output and every thrown message. */
export function redactSecret(text: string, secrets: (string | null | undefined)[]): string {
  let output = text
  for (const secret of secrets) {
    if (!secret || secret.length < 6) continue
    output = output.split(secret).join('[REDACTED]')
  }
  return output
}

export function basicAuthToken(pat: string): string {
  return Buffer.from(`x-access-token:${pat}`, 'utf8').toString('base64')
}

/**
 * The PAT reaches Git through `GIT_CONFIG_*` environment entries only: never argv, never
 * `.git/config`, and scoped to `https://github.com/` so a redirect cannot leak it elsewhere.
 */
export function buildGitEnv(
  pat: string | null,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
  }
  env.GIT_CONFIG_KEY_0 = 'credential.helper'
  env.GIT_CONFIG_VALUE_0 = ''
  if (pat) {
    env.GIT_CONFIG_COUNT = '2'
    env.GIT_CONFIG_KEY_1 = 'http.https://github.com/.extraHeader'
    env.GIT_CONFIG_VALUE_1 = `Authorization: Basic ${basicAuthToken(pat)}`
  } else {
    env.GIT_CONFIG_COUNT = '1'
    delete env.GIT_CONFIG_KEY_1
    delete env.GIT_CONFIG_VALUE_1
  }
  return env
}

class AsyncMutex {
  private tail: Promise<unknown> = Promise.resolve()

  run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task, task)
    this.tail = next.catch(() => undefined)
    return next
  }
}

export interface GitEngineConfig {
  owner: string
  repo: string
  branch: string
  pat: string | null
  cacheRoot: string
  /** Test seam: a local bare repository in place of GitHub. */
  remoteUrl?: string
  authorName?: string
  authorEmail?: string
  routeOnly?: boolean
  run?: GitRunner
}

/** One atomic remote cleanup: exact files to delete under `<botDir>/files/` plus metadata writes. */
export interface RemoteCleanupCommit {
  botDir: string
  /** Repository-relative file paths, every one strictly under `<botDir>/files/`. */
  removePaths: readonly string[]
  /** Repository-relative metadata files under `<botDir>` (never under `files/`). */
  writeFiles?: Record<string, string | Uint8Array>
  message: string
}

export interface GitEngine {
  readonly cacheDir: string
  readonly remoteUrl: string
  redact(text: string): string
  checkGit(): Promise<{ available: boolean; version: string | null }>
  testRemote(): Promise<{
    ok: boolean
    branchExists: boolean
    remoteHeadSha: string | null
    errorCode?: 'auth_failed' | 'repo_not_found' | 'network_error'
    message: string
  }>
  ensureClone(onProgress?: GitProgress): Promise<{ head: string | null }>
  syncPull(onProgress?: GitProgress): Promise<{
    status: 'up-to-date' | 'fast-forwarded' | 'conflict'
    head: string | null
    message?: string
  }>
  commitAndPush(
    message: string,
    onProgress?: GitProgress,
  ): Promise<{ pushed: boolean; sha: string | null; committed: boolean }>
  /**
   * Delete every directory, commit and push once. Any failure rolls the cache back to the commit it
   * started from, so a rejected push can never leave an unpushed “deleted” tree behind.
   */
  removePathsAndPush(
    relDirs: readonly string[],
    message: string,
    onProgress?: GitProgress,
  ): Promise<{ pushed: boolean; sha: string | null; removed: string[] }>
  /**
   * Remove exact files under `<botDir>/files/` and write metadata files under `<botDir>` in one
   * atomic commit. Any failure rolls the whole cache back to the commit it started from.
   */
  applyRemoteCleanupAndPush(
    input: RemoteCleanupCommit,
    onProgress?: GitProgress,
  ): Promise<{ pushed: boolean; sha: string | null; removed: string[] }>
  /** The newest commit touching `relDir`, or `null` when it has never been committed. */
  lastCommitOf(relDir: string): Promise<{ iso: string; subject: string } | null>
  resolveConflict(
    strategy: 'abort' | 'reset-to-remote' | 'force-rebase-local',
    onProgress?: GitProgress,
  ): Promise<{ head: string | null }>
  headSha(): Promise<string | null>
  /** Read only the route blob from the fetched ref, independently of the cached branch/index. */
  fetchRoute(relPath: string): Promise<{ head: string; bytes: Buffer | null }>
  routeContains(head: string, commit: string): Promise<boolean>
  /** Publish only after the caller has authorized and durably recorded the exact commit. */
  commitAndPushExactFile(relPath: string, content: string, expectedHead: string, beforePush: (sha: string) => Promise<void>, signal: AbortSignal): Promise<string>
  readFile(relPath: string): string | null
  readFileBuffer(relPath: string): Buffer | null
  writeFile(relPath: string, content: string | Uint8Array): void
  copyFileTo(relPath: string, sourcePath: string): boolean
  removePath(relPath: string): void
  movePath(fromRelPath: string, toRelPath: string): Promise<void>
  listFiles(relPrefix: string): string[]
  ensureGitattributes(): void
  ensureGitignore(): void
  /** The repository root `.gitignore`, or `null` when it is missing, a symlink or oversized. */
  readGitignore(): string | null
}

/** The cache-only run-time artefacts that must never be committed from any machine. */
export const GITIGNORE_BASELINE_LINES: readonly string[] = [
  '__pycache__/',
  '*.py[cod]',
  '.DS_Store',
  'Thumbs.db',
]

const PERCENT_RE = /(\d{1,3})%/

export function createGitEngine(config: GitEngineConfig): GitEngine {
  const validation = validateSyncConfig({
    owner: config.owner,
    repo: config.repo,
    branch: config.branch,
    folder: '',
  })
  if (!validation.ok) {
    const error = new Error(`invalid Git configuration: ${validation.reason}`) as Error & { code: string }
    error.code = 'invalid_config'
    throw error
  }
  const run = config.run ?? defaultGitRunner
  const mutex = new AsyncMutex()
  const secrets = [config.pat, config.pat ? basicAuthToken(config.pat) : null]
  const cacheDir = join(config.cacheRoot, sha256Hex(`${config.owner}/${config.repo}#${config.branch}`).slice(0, 12))
  const remoteUrl = config.remoteUrl ?? `https://github.com/${config.owner}/${config.repo}.git`

  const redact = (text: string): string => redactSecret(text, secrets)

  const exec = async (
    args: string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal; phase?: GitProgressPhase; onProgress?: GitProgress } = {},
  ): Promise<GitCommandResult> => {
    const result = await run(args, {
      cwd: options.cwd,
      signal: options.signal,
      env: options.env ?? buildGitEnv(config.pat),
      onStderr: (chunk) => {
        if (!options.onProgress || !options.phase) return
        const clean = redact(chunk)
        const match = PERCENT_RE.exec(clean)
        if (!match) return
        const percent = Math.min(100, Number(match[1]))
        options.onProgress({ phase: options.phase, message: clean.trim().split('\n').pop() ?? '', percent })
      },
    })
    return {
      code: result.code,
      stdout: redact(result.stdout),
      stderr: redact(result.stderr),
    }
  }

  const gitDir = join(cacheDir, '.git')
  let repoConfigured = false

  // The persistent route cache is only an object store. Never check out over a crashed
  // client's files, reuse its index, or publish its HEAD. Each attempt owns its staging area.
  async function withRouteIndex<T>(head: string, relPath: string, task: (
    file: string, git: (args: string[]) => Promise<string>,
  ) => Promise<T>): Promise<T> {
    if (!config.routeOnly || !/^[a-f0-9]{40,64}$/.test(head) || !/(^|\/)task-flow\/worker-routes\.json$/.test(relPath) ||
        relPath.split('/').some(part => !part || part === '..' || part === '.' || part.toLowerCase() === '.git')) {
      throw new Error('invalid route path')
    }
    const stage = mkdtempSync(join(gitDir, 'route-stage-'))
    try {
      const work = join(stage, 'work')
      mkdirSync(work, { mode: 0o700 })
      const env = { ...buildGitEnv(config.pat), GIT_DIR: gitDir, GIT_WORK_TREE: work, GIT_INDEX_FILE: join(stage, 'index') }
      const git = async (args: string[]) => {
        const result = await exec(['--literal-pathspecs', ...args], { cwd: work, env })
        if (result.code) throw new Error('route Git operation failed')
        return result.stdout
      }
      await git(['read-tree', head])
      const file = resolveContainedPath(work, relPath)
      if (!file) throw new Error('unsafe route path')
      return await task(file, git)
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }

  const configureRepo = async (): Promise<boolean> => {
    let ok = true
    for (const [key, value] of [
      ['core.autocrlf', 'false'],
      ['core.quotepath', 'false'],
      ['core.longpaths', 'true'],
    ]) {
      const result = await exec(['config', key, value], { cwd: cacheDir })
      if (result.code !== 0) ok = false
    }
    return ok
  }

  const ensureGitattributes = (): void => {
    const file = join(cacheDir, '.gitattributes')
    const wanted = '* -text'
    const current = existsSync(file) ? readFileSync(file, 'utf8') : null
    if (current !== null && current.split(/\r?\n/).some((line) => line.trim() === wanted)) return
    writeFileSync(file, current === null ? `${wanted}\n` : `${current.replace(/\r?\n$/, '')}\n${wanted}\n`, 'utf8')
  }

  /** Idempotent: the baseline block is appended once and every line the user wrote is kept as is. */
  const ensureGitignore = (): void => {
    const file = join(cacheDir, '.gitignore')
    let stat
    try {
      stat = lstatSync(file)
    } catch {
      stat = null
    }
    // Never write through a symlink or into a special/oversized file: that would edit a path outside
    // the repository cache, or rewrite a file this plugin deliberately does not own.
    if (stat && (!stat.isFile() || stat.size > MAX_GITIGNORE_BYTES)) return
    const current = stat ? readSafeGitignoreFile(file) : null
    if (stat && current === null) return
    const present = new Set((current ?? '').split(/\r?\n/).map((line) => line.trim()))
    const missing = GITIGNORE_BASELINE_LINES.filter((line) => !present.has(line))
    if (missing.length === 0) return
    const head = current === null || current.trim() === '' ? '' : `${current.replace(/\r?\n$/, '')}\n`
    writeFileSync(file, `${head}${missing.map((line) => `${line}\n`).join('')}`, 'utf8')
  }

  const headSha = async (): Promise<string | null> => {
    if (!existsSync(gitDir)) return null
    const result = await exec(['rev-parse', 'HEAD'], { cwd: cacheDir })
    return result.code === 0 ? result.stdout.trim() || null : null
  }

  const ensureClone = async (onProgress?: GitProgress): Promise<{ head: string | null }> =>
    mutex.run(async () => {
      if (existsSync(gitDir)) {
        if (!repoConfigured && (await configureRepo())) repoConfigured = true
        if (!config.routeOnly) { ensureGitattributes(); ensureGitignore() }
        return { head: await headSha() }
      }
      repoConfigured = false
      mkdirSync(dirname(cacheDir), { recursive: true })
      rmSync(cacheDir, { recursive: true, force: true })
      invalidateHashCacheForPrefix(cacheDir)
      onProgress?.({ phase: 'cloning', message: `cloning ${config.owner}/${config.repo}`, percent: 0 })
      const clone = await exec(
        ['clone', '--branch', config.branch, '--single-branch', '--progress', '--', remoteUrl, cacheDir],
        { phase: 'cloning', onProgress },
      )
      if (clone.code !== 0) {
        // An empty repository (or a branch nobody pushed yet) cannot be cloned; start one instead.
        rmSync(cacheDir, { recursive: true, force: true })
        invalidateHashCacheForPrefix(cacheDir)
        mkdirSync(cacheDir, { recursive: true })
        const init = await exec(['init', '-b', config.branch], { cwd: cacheDir })
        if (init.code !== 0) {
          throw new GitError('cloning', init.code, redact(init.stderr.trim() || 'git init failed'))
        }
        const remote = await exec(['remote', 'add', 'origin', remoteUrl], { cwd: cacheDir })
        if (remote.code !== 0) {
          throw new GitError('cloning', remote.code, redact(remote.stderr.trim() || 'git remote add failed'))
        }
      }
      if (await configureRepo()) repoConfigured = true
      if (!config.routeOnly) { ensureGitattributes(); ensureGitignore() }
      onProgress?.({ phase: 'cloning', message: 'clone complete', percent: 100 })
      return { head: await headSha() }
    })

  return {
    cacheDir,
    remoteUrl,
    redact,
    ensureGitattributes,
    ensureGitignore,

    readGitignore() {
      return readSafeGitignoreFile(join(cacheDir, '.gitignore'))
    },

    async checkGit() {
      try {
        const result = await exec(['--version'])
        if (result.code !== 0) return { available: false, version: null }
        const version = /git version (\S+)/.exec(result.stdout)?.[1] ?? null
        return { available: true, version }
      } catch {
        return { available: false, version: null }
      }
    },

    async testRemote() {
      try {
        const result = await exec(['ls-remote', '--heads', '--', remoteUrl, `refs/heads/${config.branch}`])
        if (result.code !== 0) {
          const text = `${result.stderr}\n${result.stdout}`
          if (/authentication failed|could not read username|could not read password|terminal prompts disabled|403/i.test(text)) {
            return { ok: false, branchExists: false, remoteHeadSha: null, errorCode: 'auth_failed', message: 'GitHub rejected the token' }
          }
          if (/repository not found|does not appear to be a git repository|not found|404/i.test(text)) {
            return { ok: false, branchExists: false, remoteHeadSha: null, errorCode: 'repo_not_found', message: 'the repository is not reachable' }
          }
          return { ok: false, branchExists: false, remoteHeadSha: null, errorCode: 'network_error', message: redact(text.trim()) || 'git ls-remote failed' }
        }
        const line = result.stdout.split('\n').map((entry) => entry.trim()).find(Boolean)
        const sha = line ? line.split(/\s+/)[0] : null
        return { ok: true, branchExists: sha !== null, remoteHeadSha: sha, message: sha ? 'branch found' : 'branch does not exist yet' }
      } catch (error) {
        return {
          ok: false,
          branchExists: false,
          remoteHeadSha: null,
          errorCode: 'network_error',
          message: redact(error instanceof Error ? error.message : String(error)),
        }
      }
    },

    ensureClone,

    async syncPull(onProgress) {
      await ensureClone(onProgress)
      return mutex.run(async () => {
        onProgress?.({ phase: 'fetching', message: 'fetching', percent: 0 })
        const fetch = await exec(['fetch', '--progress', 'origin', '--', `refs/heads/${config.branch}`], {
          cwd: cacheDir,
          phase: 'fetching',
          onProgress,
        })
        if (fetch.code !== 0) {
          throw new GitError('fetching', fetch.code, fetch.stderr.trim() || 'git fetch failed')
        }
        const remoteSha = await exec(['rev-parse', 'FETCH_HEAD'], { cwd: cacheDir })
        const localSha = await headSha()
        if (remoteSha.code !== 0 || !remoteSha.stdout.trim()) {
          return { status: 'up-to-date' as const, head: localSha }
        }
        if (!localSha) {
          await exec(['reset', '--hard', 'FETCH_HEAD'], { cwd: cacheDir })
          invalidateHashCacheForPrefix(cacheDir)
          onProgress?.({ phase: 'fetching', message: 'checked out remote', percent: 100 })
          return { status: 'fast-forwarded' as const, head: await headSha() }
        }
        if (localSha === remoteSha.stdout.trim()) {
          onProgress?.({ phase: 'fetching', message: 'already up to date', percent: 100 })
          return { status: 'up-to-date' as const, head: localSha }
        }
        const ahead = await exec(['rev-list', '--count', 'FETCH_HEAD..HEAD'], { cwd: cacheDir })
        const aheadCount = Number(ahead.stdout.trim() || '0')
        if (aheadCount === 0) {
          await exec(['reset', '--hard', 'FETCH_HEAD'], { cwd: cacheDir })
          invalidateHashCacheForPrefix(cacheDir)
          onProgress?.({ phase: 'fetching', message: 'fast-forwarded', percent: 100 })
          return { status: 'fast-forwarded' as const, head: await headSha() }
        }
        const ancestor = await exec(['merge-base', '--is-ancestor', 'FETCH_HEAD', 'HEAD'], { cwd: cacheDir })
        if (ancestor.code === 0) {
          onProgress?.({ phase: 'fetching', message: 'local cache is ahead', percent: 100 })
          return { status: 'up-to-date' as const, head: localSha }
        }
        return {
          status: 'conflict' as const,
          head: localSha,
          message: 'the local cache and the remote branch have diverged',
        }
      })
    },

    async fetchRoute(relPath) {
      if (!config.routeOnly) throw new Error('dedicated route cache required')
      return mutex.run(async () => {
        if (!existsSync(gitDir)) {
          mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
          const init = await exec(['init', '-b', config.branch], { cwd: cacheDir })
          if (init.code) throw new Error('route init failed')
        }
        const ref = 'refs/remotes/origin/' + config.branch
        const fetched = await exec(['fetch', '--no-tags', '--', remoteUrl, 'refs/heads/' + config.branch + ':' + ref], { cwd: cacheDir })
        if (fetched.code) throw new Error('route fetch failed')
        const remote = await exec(['rev-parse', '--verify', ref], { cwd: cacheDir })
        if (remote.code) throw new Error('route branch unavailable')
        const head = remote.stdout.trim()
        return withRouteIndex(head, relPath, async (file, git) => {
          const parts = relPath.split('/')
          for (let depth = 1; depth <= parts.length; depth++) {
            const entry = await git(['ls-tree', '-z', head, '--', parts.slice(0, depth).join('/')])
            if (!entry) return { head, bytes: null }
            if (depth < parts.length ? !entry.startsWith('040000 tree ') : !/^100(644|755) blob /.test(entry)) {
              throw new Error('unsafe route tree entry')
            }
          }
          await git(['checkout-index', '--', relPath])
          return { head, bytes: readFileSync(file) }
        })
      })
    },

    async routeContains(head, commit) {
      if (!config.routeOnly || ![head, commit].every(sha => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha))) {
        throw new Error('invalid route revision')
      }
      if (head === commit) return true
      const result = await exec(['merge-base', '--is-ancestor', commit, head], { cwd: cacheDir })
      if (result.code === 0) return true
      if (result.code === 1) return false
      throw new Error('route ancestry unavailable')
    },

    async commitAndPushExactFile(relPath, content, expectedHead, beforePush, signal) {
      return mutex.run(() => withRouteIndex(expectedHead, relPath, async (file, git) => {
        signal.throwIfAborted()
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, content, { mode: 0o600 })
        await git(['add', '--', relPath])
        const staged = await git(['diff', '--cached', '--name-only', '-z', expectedHead])
        if (staged !== relPath + '\0') throw new Error('unexpected route staging')
        const tree = (await git(['write-tree'])).trim()
        const sha = (await git(['-c', 'user.name=Orca Bot Sync', '-c', 'user.email=bot-sync@example.invalid',
          'commit-tree', tree, '-p', expectedHead, '-m', 'Sync worker routes'])).trim()
        if (!/^[a-f0-9]{40,64}$/.test(sha)) throw new Error('invalid route commit')
        await beforePush(sha)
        signal.throwIfAborted()
        const pushed = await exec(['push', '--porcelain', '--', remoteUrl, sha + ':refs/heads/' + config.branch], { cwd: cacheDir, signal })
        if (pushed.code) throw Object.assign(new Error('route push failed'), { code: 'route_push_failed' })
        return sha
      }))
    },

    async commitAndPush(message, onProgress) {
      await ensureClone(onProgress)
      return mutex.run(async () => {
        const add = await exec(['add', '-A'], { cwd: cacheDir })
        if (add.code !== 0) throw new GitError('committing', add.code, add.stderr.trim() || 'git add failed')
        const status = await exec(['status', '--porcelain'], { cwd: cacheDir })
        let committed = false
        if (status.stdout.trim()) {
          onProgress?.({ phase: 'committing', message: 'committing', percent: 0 })
          const env = buildGitEnv(config.pat)
          const configured = await exec(['config', 'user.email'], { cwd: cacheDir })
          if (!configured.stdout.trim()) {
            const name = config.authorName ?? 'bot-sync'
            const email = config.authorEmail ?? 'bot-sync@orca.local'
            env.GIT_AUTHOR_NAME = name
            env.GIT_AUTHOR_EMAIL = email
            env.GIT_COMMITTER_NAME = name
            env.GIT_COMMITTER_EMAIL = email
          }
          const commit = await exec(['commit', '-m', message], { cwd: cacheDir, env })
          if (commit.code !== 0) {
            throw new GitError('committing', commit.code, commit.stderr.trim() || 'git commit failed')
          }
          committed = true
          onProgress?.({ phase: 'committing', message: 'committed', percent: 100 })
        }
        onProgress?.({ phase: 'pushing', message: 'pushing', percent: 0 })
        const push = await exec(['push', '--progress', 'origin', '--', `HEAD:refs/heads/${config.branch}`], {
          cwd: cacheDir,
          phase: 'pushing',
          onProgress,
        })
        if (push.code !== 0) {
          const protection = detectPushProtection(push.stderr)
          if (protection) {
            throw new GitError('pushing', push.code, protection.message, 'push_protection')
          }
          throw new GitError('pushing', push.code, push.stderr.trim() || 'git push failed')
        }
        onProgress?.({ phase: 'pushing', message: 'pushed', percent: 100 })
        return { pushed: true, sha: await headSha(), committed }
      })
    },

    async removePathsAndPush(relDirs, message, onProgress) {
      await ensureClone(onProgress)
      return mutex.run(async () => {
        if (!Array.isArray(relDirs) || relDirs.length === 0) {
          throw new GitError('committing', 1, 'refusing to remove an empty set of paths')
        }
        const dirs = [...new Set(relDirs)]
        // Every path is checked against the cache before anything is deleted: a traversal, a `.git`
        // segment or a symlinked prefix can never reach Git metadata or a directory outside the cache.
        for (const dir of dirs) {
          if (typeof dir !== 'string' || dir.length === 0 || !resolveContainedPath(cacheDir, dir)) {
            throw new GitError('committing', 1, `refusing to remove outside the repository cache: ${String(dir)}`)
          }
          const segments = dir.replace(/\\/g, '/').split('/')
          if (segments.includes('.git')) {
            throw new GitError('committing', 1, `refusing to remove Git metadata: ${dir}`)
          }
        }
        // The commit a rollback returns to; a brand-new empty repository has none yet, so an
        // attempted cleanup there is refused rather than guessed at.
        const beforeSha = await headSha()
        if (!beforeSha) {
          throw new GitError('committing', 1, 'refusing to rewrite an empty repository: no commit to roll back to')
        }
        // Only a pristine cache may be rewritten. A leftover from an earlier failed action must be
        // committed or discarded by the person, never swept into this cleanup commit.
        const status = await exec(['status', '--porcelain'], { cwd: cacheDir })
        if (status.code !== 0) {
          throw new GitError('committing', status.code, status.stderr.trim() || 'git status failed')
        }
        // `ensureClone()` may have just written its own baseline files into an old repository that
        // lacked them. Only those worktree-side, unstaged baseline lines are tolerated: the two
        // porcelain status characters stay untouched, and anything staged or otherwise dirty refuses.
        const engineBaseline = /^(?: M|\?\?) \.(?:gitignore|gitattributes)$/
        const dirty = status.stdout
          .split(/\r?\n/)
          .filter((line) => line.length > 0)
          .filter((line) => !engineBaseline.test(line))
        if (dirty.length > 0) {
          throw new GitError(
            'committing',
            1,
            'refusing to clean up in a dirty worktree: commit or discard the existing local changes first',
          )
        }
        const rollback = async (): Promise<boolean> => {
          // A rollback must never replace the original failure with its own: both steps are checked
          // and any throw means the cache is not provably restored, so `rolledBack` stays false.
          try {
            const reset = await exec(['reset', '--hard', beforeSha], { cwd: cacheDir })
            if (reset.code !== 0) return false
            const clean = await exec(['clean', '-fd'], { cwd: cacheDir })
            return clean.code === 0
          } catch {
            return false
          } finally {
            invalidateHashCacheForPrefix(cacheDir)
          }
        }
        const fail = async (error: unknown): Promise<never> => {
          const rolledBack = await rollback()
          const base =
            error instanceof GitError
              ? error
              : new GitError('committing', 1, error instanceof Error ? error.message : String(error))
          const wrapped = new GitError(base.phase, base.code, base.message, base.failureCode)
          wrapped.rolledBack = rolledBack
          throw wrapped
        }
        try {
          onProgress?.({ phase: 'committing', message: '正在清理多余云端副本', percent: 0 })
          try {
            for (const dir of dirs) {
              const absolute = resolveContainedPath(cacheDir, dir)
              if (!absolute) throw new GitError('committing', 1, `refusing to remove outside the repository cache: ${dir}`)
              rmSync(absolute, { recursive: true, force: true })
            }
          } finally {
            invalidateHashCacheForPrefix(cacheDir)
          }
          // Pathspec-limited staging: only the requested directories may enter this commit.
          const add = await exec(['add', '-A', '--', ...dirs], { cwd: cacheDir })
          if (add.code !== 0) throw new GitError('committing', add.code, add.stderr.trim() || 'git add failed')
          const env = buildGitEnv(config.pat)
          const configured = await exec(['config', 'user.email'], { cwd: cacheDir })
          if (!configured.stdout.trim()) {
            const name = config.authorName ?? 'bot-sync'
            const email = config.authorEmail ?? 'bot-sync@orca.local'
            env.GIT_AUTHOR_NAME = name
            env.GIT_AUTHOR_EMAIL = email
            env.GIT_COMMITTER_NAME = name
            env.GIT_COMMITTER_EMAIL = email
          }
          const commit = await exec(['commit', '-m', message], { cwd: cacheDir, env })
          if (commit.code !== 0) {
            throw new GitError('committing', commit.code, commit.stderr.trim() || 'git commit failed')
          }
          onProgress?.({ phase: 'committing', message: '清理结果已提交', percent: 100 })
          onProgress?.({ phase: 'pushing', message: '正在推送清理结果', percent: 0 })
          const push = await exec(['push', '--progress', 'origin', '--', `HEAD:refs/heads/${config.branch}`], {
            cwd: cacheDir,
            phase: 'pushing',
            onProgress,
          })
          if (push.code !== 0) {
            const protection = detectPushProtection(push.stderr)
            if (protection) {
              throw new GitError('pushing', push.code, protection.message, 'push_protection')
            }
            throw new GitError('pushing', push.code, push.stderr.trim() || 'git push failed')
          }
          onProgress?.({ phase: 'pushing', message: '清理结果已推送', percent: 100 })
          return { pushed: true, sha: await headSha(), removed: dirs }
        } catch (error) {
          return fail(error)
        }
      })
    },

    async applyRemoteCleanupAndPush(input, onProgress) {
      await ensureClone(onProgress)
      return mutex.run(async () => {
        const botDir = typeof input?.botDir === 'string' ? input.botDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : ''
        if (botDir.length === 0 || botDir.split('/').includes('.git')) {
          throw new GitError('committing', 1, `refusing an invalid Bot directory: ${String(input?.botDir)}`)
        }
        const filesPrefix = `${botDir}/files/`
        const removePaths = [...new Set(input.removePaths ?? [])]
        const writeFiles = input.writeFiles ?? {}
        if (removePaths.length === 0 && Object.keys(writeFiles).length === 0) {
          throw new GitError('committing', 1, 'refusing an empty remote cleanup')
        }
        if (!resolveContainedPath(cacheDir, botDir)) {
          throw new GitError('committing', 1, `refusing to write outside the repository cache: ${botDir}`)
        }
        for (const relPath of removePaths) {
          if (typeof relPath !== 'string' || relPath.length === 0) {
            throw new GitError('committing', 1, `refusing to remove an empty path: ${String(relPath)}`)
          }
          const segments = relPath.replace(/\\/g, '/').split('/')
          if (segments.includes('.git') || segments.includes('..') || segments.includes('.')) {
            throw new GitError('committing', 1, `refusing an unsafe cleanup path: ${relPath}`)
          }
          if (!relPath.startsWith(filesPrefix) || relPath.length <= filesPrefix.length) {
            throw new GitError('committing', 1, `refusing to remove outside ${filesPrefix}: ${relPath}`)
          }
          const absolute = resolveContainedPath(cacheDir, relPath)
          if (!absolute) {
            let lexicalStat = null
            try {
              lexicalStat = lstatSync(join(cacheDir, relPath))
            } catch {
              lexicalStat = null
            }
            if (lexicalStat?.isSymbolicLink()) {
              throw new GitError('committing', 1, `refusing to remove a symlink: ${relPath}`)
            }
            throw new GitError('committing', 1, `refusing to remove outside the repository cache: ${relPath}`)
          }
          // Defence in depth: `resolveContainedPath` already refuses symlinked segments, and the
          // explicit `lstat` here also refuses a symlink or special file as the delete target.
          let targetStat = null
          try {
            targetStat = lstatSync(absolute)
          } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
              throw new GitError('committing', 1, `refusing to inspect cleanup target: ${relPath}`)
            }
          }
          if (targetStat && (targetStat.isSymbolicLink() || (!targetStat.isFile() && !targetStat.isDirectory()))) {
            throw new GitError('committing', 1, `refusing to remove a symlink or special file: ${relPath}`)
          }
        }
        for (const [relPath, content] of Object.entries(writeFiles)) {
          const segments = relPath.replace(/\\/g, '/').split('/')
          if (
            typeof relPath !== 'string' ||
            relPath.length === 0 ||
            segments.includes('.git') ||
            segments.includes('..') ||
            segments.includes('.') ||
            !relPath.startsWith(`${botDir}/`) ||
            relPath.startsWith(filesPrefix)
          ) {
            throw new GitError('committing', 1, `refusing to write metadata outside ${botDir}: ${relPath}`)
          }
          if (!resolveContainedPath(cacheDir, relPath)) {
            throw new GitError('committing', 1, `refusing to write outside the repository cache: ${relPath}`)
          }
          if (typeof content !== 'string' && !(content instanceof Uint8Array)) {
            throw new GitError('committing', 1, `refusing a non-text metadata write: ${relPath}`)
          }
        }
        const beforeSha = await headSha()
        if (!beforeSha) {
          throw new GitError('committing', 1, 'refusing to rewrite an empty repository: no commit to roll back to')
        }
        const status = await exec(['status', '--porcelain'], { cwd: cacheDir })
        if (status.code !== 0) {
          throw new GitError('committing', status.code, status.stderr.trim() || 'git status failed')
        }
        const engineBaseline = /^(?: M|\?\?) \.(?:gitignore|gitattributes)$/
        const dirty = status.stdout
          .split(/\r?\n/)
          .filter((line) => line.length > 0)
          .filter((line) => !engineBaseline.test(line))
        if (dirty.length > 0) {
          throw new GitError(
            'committing',
            1,
            'refusing to clean up in a dirty worktree: commit or discard the existing local changes first',
          )
        }
        const rollback = async (): Promise<boolean> => {
          try {
            const reset = await exec(['reset', '--hard', beforeSha], { cwd: cacheDir })
            if (reset.code !== 0) return false
            const clean = await exec(['clean', '-fd'], { cwd: cacheDir })
            return clean.code === 0
          } catch {
            return false
          } finally {
            invalidateHashCacheForPrefix(cacheDir)
          }
        }
        const fail = async (error: unknown): Promise<never> => {
          const rolledBack = await rollback()
          const base =
            error instanceof GitError
              ? error
              : new GitError('committing', 1, error instanceof Error ? error.message : String(error))
          const wrapped = new GitError(base.phase, base.code, base.message, base.failureCode)
          wrapped.rolledBack = rolledBack
          throw wrapped
        }
        try {
          onProgress?.({ phase: 'committing', message: '正在清理云端旧副本', percent: 0 })
          try {
            for (const relPath of removePaths) {
              const absolute = resolveContainedPath(cacheDir, relPath)
              if (!absolute) throw new GitError('committing', 1, `refusing to remove outside the repository cache: ${relPath}`)
              let targetStat = null
              try {
                targetStat = lstatSync(absolute)
              } catch (error) {
                if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
                  throw new GitError('committing', 1, `refusing to inspect cleanup target: ${relPath}`)
                }
              }
              if (targetStat?.isSymbolicLink()) {
                throw new GitError('committing', 1, `refusing to remove a symlink: ${relPath}`)
              }
              if (targetStat && !targetStat.isFile() && !targetStat.isDirectory()) {
                throw new GitError('committing', 1, `refusing to remove a special file: ${relPath}`)
              }
              if (targetStat) rmSync(absolute, { recursive: true, force: true })
            }
            for (const [relPath, content] of Object.entries(writeFiles)) {
              const absolute = resolveContainedPath(cacheDir, relPath)
              if (!absolute) throw new GitError('committing', 1, `refusing to write outside the repository cache: ${relPath}`)
              mkdirSync(dirname(absolute), { recursive: true })
              writeFileSync(absolute, content)
            }
          } finally {
            invalidateHashCacheForPrefix(cacheDir)
          }
          const add = await exec(['add', '-A', '--', botDir], { cwd: cacheDir })
          if (add.code !== 0) throw new GitError('committing', add.code, add.stderr.trim() || 'git add failed')
          const env = buildGitEnv(config.pat)
          const configured = await exec(['config', 'user.email'], { cwd: cacheDir })
          if (!configured.stdout.trim()) {
            const name = config.authorName ?? 'bot-sync'
            const email = config.authorEmail ?? 'bot-sync@orca.local'
            env.GIT_AUTHOR_NAME = name
            env.GIT_AUTHOR_EMAIL = email
            env.GIT_COMMITTER_NAME = name
            env.GIT_COMMITTER_EMAIL = email
          }
          const commit = await exec(['commit', '-m', input.message], { cwd: cacheDir, env })
          if (commit.code !== 0) {
            throw new GitError('committing', commit.code, commit.stderr.trim() || 'git commit failed')
          }
          onProgress?.({ phase: 'committing', message: '清理结果已提交', percent: 100 })
          onProgress?.({ phase: 'pushing', message: '正在推送清理结果', percent: 0 })
          const push = await exec(['push', '--progress', 'origin', '--', `HEAD:refs/heads/${config.branch}`], {
            cwd: cacheDir,
            phase: 'pushing',
            onProgress,
          })
          if (push.code !== 0) {
            const protection = detectPushProtection(push.stderr)
            if (protection) {
              throw new GitError('pushing', push.code, protection.message, 'push_protection')
            }
            throw new GitError('pushing', push.code, push.stderr.trim() || 'git push failed')
          }
          onProgress?.({ phase: 'pushing', message: '清理结果已推送', percent: 100 })
          return { pushed: true, sha: await headSha(), removed: removePaths }
        } catch (error) {
          return fail(error)
        }
      })
    },

    async lastCommitOf(relDir) {
      if (typeof relDir !== 'string' || relDir.length === 0) return null
      const directory = resolveContainedPath(cacheDir, relDir)
      if (!directory || !existsSync(gitDir)) return null
      // `git log` is read-only and safe alongside the serialized writers; shell is never involved and
      // the path is separated from the options with `--`.
      const result = await exec(['log', '-1', '--format=%cI%x09%s', '--', relDir], { cwd: cacheDir })
      if (result.code !== 0) return null
      const line = result.stdout.split('\n').find((entry) => entry.trim().length > 0)
      if (!line) return null
      const tab = line.indexOf('\t')
      const iso = tab >= 0 ? line.slice(0, tab).trim() : line.trim()
      const subject = tab >= 0 ? line.slice(tab + 1).trim() : ''
      return iso.length > 0 ? { iso, subject } : null
    },

    async resolveConflict(strategy, onProgress) {
      await ensureClone(onProgress)
      return mutex.run(async () => {
        if (strategy === 'abort') {
          await exec(['reset', '--hard', 'HEAD'], { cwd: cacheDir })
          invalidateHashCacheForPrefix(cacheDir)
          return { head: await headSha() }
        }
        await exec(['fetch', '--progress', 'origin', '--', `refs/heads/${config.branch}`], {
          cwd: cacheDir,
          phase: 'fetching',
          onProgress,
        })
        if (strategy === 'reset-to-remote') {
          await exec(['reset', '--hard', 'FETCH_HEAD'], { cwd: cacheDir })
          invalidateHashCacheForPrefix(cacheDir)
          return { head: await headSha() }
        }
        // Keep the local cache's content and replay it on top of the remote branch.
        await exec(['reset', '--soft', 'FETCH_HEAD'], { cwd: cacheDir })
        return { head: await headSha() }
      })
    },

    headSha,

    readFile(relPath) {
      const file = resolveContainedPath(cacheDir, relPath)
      if (!file || !existsSync(file)) return null
      try {
        return readFileSync(file, 'utf8')
      } catch {
        return null
      }
    },

    readFileBuffer(relPath) {
      const file = resolveContainedPath(cacheDir, relPath)
      if (!file || !existsSync(file)) return null
      try {
        return readFileSync(file)
      } catch {
        return null
      }
    },

    writeFile(relPath, content) {
      const file = resolveContainedPath(cacheDir, relPath)
      if (!file) throw new Error('refusing to write outside the repository cache')
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, content)
      invalidateHashCacheForPrefix(file)
    },

    copyFileTo(relPath, sourcePath) {
      const file = resolveContainedPath(cacheDir, relPath)
      if (!file) throw new Error('refusing to copy outside the repository cache')
      mkdirSync(dirname(file), { recursive: true })
      const temp = `${file}.bot-sync.tmp`
      copyFileSync(sourcePath, temp)
      renameSync(temp, file)
      invalidateHashCacheForPrefix(file)
      return true
    },

    removePath(relPath) {
      const file = resolveContainedPath(cacheDir, relPath)
      if (!file) throw new Error('refusing to remove outside the repository cache')
      rmSync(file, { recursive: true, force: true })
      invalidateHashCacheForPrefix(file)
    },

    async movePath(fromRelPath, toRelPath) {
      const from = resolveContainedPath(cacheDir, fromRelPath)
      const to = resolveContainedPath(cacheDir, toRelPath)
      if (!from || !to) throw new Error('refusing to move outside the repository cache')
      if (!existsSync(from)) return
      // Never move onto a path that already exists: `git mv` would nest the source inside a real
      // directory, and a symlink at `to` would redirect the move. Only a clean empty slot is allowed.
      let targetStat = null
      try {
        targetStat = lstatSync(to)
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
      }
      if (targetStat) throw new Error(`refusing to move onto an existing path: ${toRelPath}`)
      mkdirSync(dirname(to), { recursive: true })
      if (existsSync(gitDir)) {
        const moved = await exec(['mv', '--', fromRelPath, toRelPath], { cwd: cacheDir })
        if (moved.code === 0) {
          invalidateHashCacheForPrefix(from)
          invalidateHashCacheForPrefix(to)
          return
        }
      }
      renameSync(from, to)
      invalidateHashCacheForPrefix(from)
      invalidateHashCacheForPrefix(to)
    },

    listFiles(relPrefix) {
      let root = cacheDir
      if (relPrefix !== '') {
        const contained = resolveContainedPath(cacheDir, relPrefix)
        if (!contained) return []
        root = contained
      }
      const found: string[] = []
      const walk = (dir: string, prefix: string): void => {
        let entries
        try {
          entries = readdirSync(dir, { withFileTypes: true })
        } catch {
          return
        }
        for (const entry of entries) {
          if (entry.name === '.git') continue
          const relPath = prefix ? `${prefix}/${entry.name}` : entry.name
          const fullPath = join(dir, entry.name)
          let stat
          try {
            stat = lstatSync(fullPath)
          } catch {
            continue
          }
          if (stat.isSymbolicLink()) continue
          if (stat.isDirectory()) {
            walk(fullPath, relPath)
            continue
          }
          if (stat.isFile()) found.push(relPath)
        }
      }
      if (!existsSync(root)) return []
      walk(root, relPrefix ? relPrefix : '')
      return found.sort()
    },
  }
}
