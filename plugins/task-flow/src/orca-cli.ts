// Every `orca` and `git` call the plugin makes, behind one seam. Reads are tolerant: a failed
// probe yields an empty list (and a warning) instead of throwing, so one broken command never
// blanks the board. Writes go through `execFile` argument arrays only — never a shell string — and
// multi-line bodies travel through a temporary file passed with `--body-file`.
import { execFile as execFileCallback } from 'node:child_process'
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type {
  BindingRow,
  ChangedFile,
  CloseChatOutcome,
  CloseChatsResult,
  GitProbe,
  RawAgent,
  RawBot,
  RawChat,
  RawInboxMessage,
  RawInstalledAgent,
  RawItem,
  RawRepo,
  RawTerminalTopology,
  RawVisualGroupNode,
  RawVisualLayout,
  RawVisualPane,
  RawVisualTab,
  RawTerminalRow,
  RawWork,
  RawWorker,
  RawWorkerProjection,
  RawWorkerShow,
  RawWorktree,
  RawWorktreePsResult,
  WatchdogProbeFailures,
  WorkerReleaseResult,
  WorkerRoutesProbeError,
} from './protocol.ts'
import { NO_REPLY_HINT, validateWorkerRouteWorktree } from './protocol.ts'

export type ExecFileResult = { stdout: string; stderr: string; code: number; timedOut?: boolean }
export type ExecFileFn = (
  file: string,
  args: string[],
  options: { timeoutMs: number; maxBuffer?: number; env?: Record<string, string | undefined> },
) => Promise<ExecFileResult>

/**
 * A path's presence on disk. Only a clear ENOENT (`no such file` / `ENOTDIR`) counts as「absent」: any
 * other failure (EACCES, a transient IO error) is「unknown」and must never prune a real worktree.
 */
export function pathPresenceOf(path: string): 'present' | 'absent' | 'unknown' {
  try {
    statSync(path)
    return 'present'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'absent'
    return 'unknown'
  }
}

const DEFAULT_TIMEOUT_MS = 15_000
/** `orca agent wait` defaults to 60s and caps at 600s; add spawn margin so the child is never killed early. */
const AGENT_WAIT_DEFAULT_SECONDS = 60
const AGENT_WAIT_MAX_SECONDS = 600
const AGENT_WAIT_TIMEOUT_MARGIN_SECONDS = 15
const GIT_TIMEOUT_MS = 8_000
/** A dispatch-show probe is supplementary ownership: a hung CLI must not hold a whole refresh. */
const DISPATCH_SHOW_TIMEOUT_MS = 3_000
/** Model discovery may open a provider session, so give it room yet still bound a hung probe. */
const AGENT_MODELS_TIMEOUT_MS = 15_000
/** `agent installed` is a quick local read; bound it so a hung child never stalls a probe. */
const AGENT_INSTALLED_TIMEOUT_MS = 10_000
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024
const MAX_BINDING_FILE_BYTES = 512 * 1024

/** How many CLI child processes may run at once. A larger number storms the host's CPU/IPC. */
export const DEFAULT_MAX_CONCURRENT_CLI = 4

/** Which queue a call waits on: people-facing interactions jump ahead of background polling. */
export type CliPriority = 'interactive' | 'background'

/**
 * A dual-priority bounded concurrency gate. At most `max` tasks run at once; a freed slot always
 * goes to a waiting interactive task before any background one, so a person's click is never stuck
 * behind a wall of polling processes. `run` is the only entry point and always releases its slot,
 * even when the task throws.
 */
export class ConcurrencyLimiter {
  private active = 0
  private readonly high: Array<() => void> = []
  private readonly low: Array<() => void> = []

  constructor(private readonly max: number) {
    if (!Number.isFinite(max) || max < 1) throw new Error(`并发上限必须 ≥ 1（当前 ${max}）`)
  }

  /** The number of tasks currently holding a slot (a test reads it to prove the peak bound). */
  get inFlight(): number {
    return this.active
  }

  async run<T>(priority: CliPriority, task: () => Promise<T>): Promise<T> {
    await this.acquire(priority)
    try {
      return await task()
    } finally {
      this.release()
    }
  }

  private acquire(priority: CliPriority): Promise<void> {
    if (this.active < this.max) {
      this.active += 1
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      const waiter = (): void => {
        this.active += 1
        resolve()
      }
      if (priority === 'interactive') this.high.push(waiter)
      else this.low.push(waiter)
    })
  }

  private release(): void {
    this.active -= 1
    const next = this.high.shift() ?? this.low.shift()
    if (next) next()
  }
}

/**
 * The spawn plan for one command: what to spawn, with which arguments, and whether Node must pass
 * them verbatim (it must for a `cmd.exe /c` command line we already escaped ourselves).
 */
export type SpawnPlan =
  | { ok: true; file: string; args: string[]; windowsVerbatimArguments?: boolean }
  | { ok: false; error: string }

/** A `.cmd`/`.bat` batch shim: the one form Node's `execFile` refuses to launch directly. */
function isBatchShim(file: string): boolean {
  return /\.(cmd|bat)$/i.test(file)
}

/** `\0`, `\r`, `\n` break a command line and smuggle a second command; such tokens are refused. */
export function hasCommandControlChars(value: string): boolean {
  return /[\0\r\n]/.test(value)
}

// The characters that are special to `cmd.exe` and to a batch file's `%*` re-parse. Mirrors the
// battle-tested list in cross-spawn's escape util (which follows https://qntm.org/cmd).
const CMD_META_CHARS = /([()\][%!^"`<>&|;, *?])/g

/**
 * Escape the command token (the batch file path) for `cmd.exe /d /s /c "…"`. Every metacharacter,
 * a space included, is caret-escaped so the path stays one token.
 */
export function escapeCmdCommand(value: string): string {
  return value.replace(CMD_META_CHARS, '^$1')
}

/**
 * Escape one argument for a batch shim's command line.
 *
 * Two layers must be survived: `cmd.exe`'s own parse of `/c "…"`, then the batch file's `%*`
 * re-parse (which is why the caret escapes are applied twice for a shim). Quotes and the backslashes
 * before them follow the `CommandLineToArgvW` rules; spaces and the remaining metacharacters are
 * caret-escaped. `%` is refused upstream (see `planSpawn`): a `%VAR%` cannot be escaped reliably
 * through both layers, so the only safe handling is not to run it at all.
 */
export function escapeCmdArgument(value: string): string {
  let arg = value
  // Backslashes immediately before a double quote: double them and escape the quote.
  arg = arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"')
  // Backslashes at the end, which our own closing quote will follow: double them.
  arg = arg.replace(/(?=(\\+?)?)\1$/, '$1$1')
  // Quote the whole token, then caret-escape the metacharacters (twice: cmd.exe then batch `%*`).
  arg = `"${arg}"`
  arg = arg.replace(CMD_META_CHARS, '^$1')
  return arg.replace(CMD_META_CHARS, '^$1')
}

/** `ComSpec`, or `%SystemRoot%\System32\cmd.exe`, or `<systemDrive>\Windows\System32\cmd.exe`. */
export function resolveComspec(env: Record<string, string | undefined> = {}): string {
  const comspec = env.ComSpec?.trim() || env.COMSPEC?.trim()
  if (comspec) return comspec
  if (env.SystemRoot?.trim()) return join(env.SystemRoot.trim(), 'System32', 'cmd.exe')
  return join(`${env.SYSTEMDRIVE?.trim() || 'C:'}\\`, 'Windows', 'System32', 'cmd.exe')
}

export type SpawnContext = {
  platform?: NodeJS.Platform
  env?: Record<string, string | undefined>
  /** Injected so a test never depends on real files on disk. */
  exists?: (path: string) => boolean
}

/**
 * How to spawn `file`. Off Windows, or for a native executable, arguments pass straight to
 * `execFile` (no shell). A `.cmd`/`.bat` shim on Windows cannot be launched directly (Node throws
 * `EINVAL`, CVE-2024-27980 / BatBadBut), so it becomes a fully escaped `cmd.exe /d /s /c "…"`
 * command line — or a refusal when a token cannot be made safe.
 */
export function planSpawn(file: string, args: string[], context: SpawnContext = {}): SpawnPlan {
  const platform = context.platform ?? process.platform
  if (platform !== 'win32' || !isBatchShim(file)) {
    return { ok: true, file, args }
  }
  const exists =
    context.exists ??
    ((path: string) => {
      try {
        return statSync(path).isFile()
      } catch {
        return false
      }
    })
  // A native `.exe` beside the shim is always safer and faster: run it directly, no shell at all.
  const exe = file.replace(/\.(cmd|bat)$/i, '.exe')
  if (exists(exe)) return { ok: true, file: exe, args }

  for (const token of [file, ...args]) {
    if (hasCommandControlChars(token)) {
      return { ok: false, error: `拒绝执行 orca：参数含控制字符（\\0 / \\r / \\n），可能是命令注入。` }
    }
    if (token.includes('%')) {
      return { ok: false, error: `拒绝执行 orca：批处理环境下无法可靠转义「%」，可能被 %VAR% 展开注入。` }
    }
  }

  const env = context.env ?? process.env
  const commandLine = [escapeCmdCommand(file), ...args.map(escapeCmdArgument)].join(' ')
  return {
    ok: true,
    file: resolveComspec(env),
    args: ['/d', '/s', '/c', `"${commandLine}"`],
    windowsVerbatimArguments: true,
  }
}

/**
 * The real runner: an argument array, no shell, a timeout, and a captured exit code. Windows batch
 * shims go through `planSpawn` so they never reach `execFile` unescaped.
 */
export function createExecFile(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): ExecFileFn {
  return (file, args, options) =>
    new Promise<ExecFileResult>((resolve) => {
      const plan = planSpawn(file, args, { platform, env })
      if (!plan.ok) {
        resolve({ stdout: '', stderr: plan.error, code: 1 })
        return
      }
      execFileCallback(
        plan.file,
        plan.args,
        {
          timeout: options.timeoutMs,
          maxBuffer: options.maxBuffer ?? MAX_OUTPUT_BYTES,
          windowsHide: true,
          encoding: 'utf8',
          env: options.env ?? env,
          ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        },
        (error, stdout, stderr) => {
          const code =
            error && typeof (error as { code?: unknown }).code === 'number'
              ? Number((error as { code: number }).code)
              : error
                ? 1
                : 0
          // A spawn failure (`ENOENT` for a missing binary) writes nothing to stderr: the error's
          // own message is the only evidence, and losing it would turn「找不到 orca」into「退出码 1」.
          const detail = (stderr ?? '').trim().length > 0 ? (stderr ?? '') : error ? String((error as Error).message ?? '') : ''
          // A killed child is the only evidence execFile gives for its own timeout; keep the flag so
          // callers can classify a timeout apart from a generic exit-1 failure. A maxBuffer overflow
          // also kills the child, but that is not a timeout.
          const errorCode = error && (error as { code?: unknown }).code
          const timedOut = Boolean(
            error &&
              (((error as { killed?: boolean }).killed &&
                errorCode !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') ||
                errorCode === 'ETIMEDOUT'),
          )
          const timeoutDetail = timedOut && detail.trim().length === 0 ? 'orca 命令超时（timed out）' : detail
          resolve({ stdout: stdout ?? '', stderr: timeoutDetail, code, ...(timedOut ? { timedOut: true } : {}) })
        },
      )
    })
}

// --- locating the `orca` CLI ---------------------------------------------------------------

export type ResolveOrcaBinaryOptions = {
  /** The path a person typed into the plugin's `orcaCli` setting; wins over everything else. */
  orcaCli?: string
  env?: Record<string, string | undefined>
  platform?: NodeJS.Platform
  /** Injected so a test can prove the platform probe without those files existing. */
  exists?: (path: string) => boolean
  /** Injected executable check for a path-like `ORCA_CLI_COMMAND` (defaults to a real fs check). */
  isExecutable?: (path: string) => boolean
  /** Where a rejected `ORCA_CLI_COMMAND` safely reports its fallback (defaults to console.warn). */
  warn?: (message: string) => void
  home?: string
}

/** Whether `path` is an existing regular file we are allowed to execute on this platform. */
function defaultIsExecutable(path: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(path).isFile()) return false
    if (platform !== 'win32') accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * The `orca` binary to run, in the order the plugin promises: the person's explicit setting, then
 * the CLI path Orca itself passes down (`ORCA_CLI_COMMAND`), then the platform's known install
 * locations, and finally a bare `orca` from `PATH`.
 *
 * Only environment variables a plugin worker keeps are read: Orca strips most of them, so
 * `PROGRAMFILES`/`HOMEDRIVE` are deliberately absent here.
 */
export function resolveOrcaBinary(options: ResolveOrcaBinaryOptions = {}): string {
  const explicit = options.orcaCli?.trim()
  if (explicit) return explicit
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const warn = options.warn ?? ((message: string) => console.warn(message))
  const envValue = env.ORCA_CLI_COMMAND
  const fromEnvProvided = typeof envValue === 'string'
  const fromEnv = fromEnvProvided ? envValue.trim() : undefined
  const isWindows = platform === 'win32'
  const rejected = new Set<string>()
  const pathKey = (value: string): string => (isWindows ? value.toLowerCase() : value)
  const markRejected = (value: string): void => {
    rejected.add(pathKey(value))
    try {
      rejected.add(pathKey(resolve(value)))
    } catch {
      // A malformed path is still recorded by its original spelling above.
    }
    try {
      rejected.add(pathKey(realpathSync(value)))
    } catch {
      // A nonexistent path has no realpath alias.
    }
  }
  const isRejected = (candidate: string): boolean => {
    const variants = [candidate]
    try {
      variants.push(resolve(candidate))
    } catch {
      // Keep the original spelling when it cannot be resolved.
    }
    try {
      variants.push(realpathSync(candidate))
    } catch {
      // A nonexistent candidate has no realpath alias.
    }
    return variants.some((variant) => rejected.has(pathKey(variant)))
  }
  const checkExecutable = (candidate: string): boolean => {
    try {
      if (options.isExecutable) return options.isExecutable(candidate)
      if (options.exists) return options.exists(candidate)
      return defaultIsExecutable(candidate, platform)
    } catch {
      return false
    }
  }
  /** A PATH candidate: Windows always requires a regular file when no executable seam is injected. */
  const checkBareCandidate = (candidate: string): boolean => {
    try {
      if (options.isExecutable) return options.isExecutable(candidate)
      if (platform === 'win32') return defaultIsExecutable(candidate, platform)
      if (options.exists) return options.exists(candidate)
      return defaultIsExecutable(candidate, platform)
    } catch {
      return false
    }
  }
  /** Resolve a bare command name through PATH; on Windows return the actual file path hit. */
  const bareCommandPath = (name: string): string | null => {
    if (typeof env.PATH !== 'string') return null
    const dirs = env.PATH.split(isWindows ? ';' : ':')
      .map((dir) => dir.trim())
      .filter((dir) => dir.length > 0)
    const supportedWindowsExt = new Set(['.exe', '.cmd', '.bat', '.com'])
    let extensions: string[]
    if (isWindows) {
      const explicitExtension = /\.[^\\/]+$/.exec(name)?.[0]
      if (explicitExtension) {
        if (!supportedWindowsExt.has(explicitExtension.toLowerCase())) return null
        extensions = ['']
      } else {
        extensions = (env.PATHEXT?.trim() || '.EXE;.CMD;.BAT;.COM')
          .split(';')
          .map((ext) => ext.trim())
          .filter((ext) => ext.length > 0)
          .filter((ext) => supportedWindowsExt.has((ext.startsWith('.') ? ext : `.${ext}`).toLowerCase()))
          .map((ext) => (ext.startsWith('.') ? ext : `.${ext}`))
      }
    } else {
      extensions = ['']
    }
    for (const dir of dirs) {
      for (const extension of extensions) {
        const candidate = join(dir, `${name}${extension}`)
        if (checkBareCandidate(candidate)) return isWindows ? candidate : name
      }
    }
    return null
  }
  if (fromEnvProvided && !fromEnv) {
    // Explicitly blank (not merely unset) is worth one safe warning before the normal fallback.
    warn('task-flow: ORCA_CLI_COMMAND 为空，已回退到已知安装位置或 PATH')
  } else if (fromEnv) {
    if (!/[\\/]/.test(fromEnv)) {
      const hit = bareCommandPath(fromEnv)
      if (hit) return hit
      warn('task-flow: ORCA_CLI_COMMAND 在 PATH 上找不到可执行文件，已回退到已知安装位置或 PATH')
    } else {
      if (checkExecutable(fromEnv)) return fromEnv
      markRejected(fromEnv)
      warn('task-flow: ORCA_CLI_COMMAND 不是可执行文件，已回退到已知安装位置或 PATH')
    }
  }
  const exists = options.exists ?? ((path: string) => existsSync(path))
  const home = options.home?.trim() || env.HOME?.trim() || env.USERPROFILE?.trim() || homedir()
  for (const candidate of knownInstallPaths(platform, env, home)) {
    if (isRejected(candidate)) continue
    // Once ORCA_CLI_COMMAND was explicitly set and rejected, known paths must pass the same
    // exists-and-executable check: a mere exists() would let the rejected binary win again.
    if (fromEnvProvided ? checkExecutable(candidate) : exists(candidate)) return candidate
  }
  // Nothing on disk: fall back to PATH. On Windows the bare name is resolved through PATHEXT,
  // where `.EXE` is tried before `.CMD`, but say `orca.exe` outright so the common case never even
  // considers a batch shim (the BatBadBut surface).
  return platform === 'win32' ? 'orca.exe' : 'orca'
}

/** The install locations the desktop app and the package managers use, per platform. */
function knownInstallPaths(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  home: string,
): string[] {
  if (platform === 'darwin') {
    return [
      '/Applications/Orca.app/Contents/Resources/bin/orca',
      join(home, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca'),
      '/opt/homebrew/bin/orca',
      '/usr/local/bin/orca',
    ]
  }
  if (platform === 'win32') {
    const userProfile = env.USERPROFILE?.trim() || home
    const localAppData = env.LOCALAPPDATA?.trim() || join(userProfile, 'AppData', 'Local')
    const systemDrive = env.SYSTEMDRIVE?.trim() || 'C:'
    const bins = [
      join(localAppData, 'Programs', 'Orca', 'resources', 'bin'),
      join(localAppData, 'Programs', 'orca', 'resources', 'bin'),
      join(localAppData, 'Orca', 'resources', 'bin'),
      join(`${systemDrive}\\`, 'Program Files', 'Orca', 'resources', 'bin'),
    ]
    const paths: string[] = []
    for (const dir of bins) {
      // A native `.exe` first: a `.cmd` shim always costs one extra `cmd.exe` hop.
      paths.push(join(dir, 'orca.exe'), join(dir, 'orca.cmd'))
    }
    paths.push(join(localAppData, 'Programs', 'Orca', 'orca.exe'))
    paths.push(join(userProfile, '.orca', 'bin', 'orca.exe'), join(userProfile, '.orca', 'bin', 'orca.cmd'))
    return paths
  }
  return [
    '/usr/local/bin/orca',
    join(home, '.local', 'bin', 'orca'),
    '/usr/bin/orca',
  ]
}

/**
 * Why `orca` could not be run, in words a person can act on. The binary that was tried is always
 * named, so「找不到 orca」never leaves someone guessing which path the plugin used.
 */
export function describeCliFailure(binary: string, result: ExecFileResult): string {
  const detail = result.stderr.trim().slice(0, 300)
  const reason = detail.length > 0 ? detail : `退出码 ${result.code}`
  const missing = /ENOENT|not found|no such file|不是内部或外部命令|系统找不到/i.test(detail)
  const head = missing
    ? `找不到可执行的 orca CLI（尝试路径：${binary}；${reason}）`
    : `调用 orca CLI 失败（尝试路径：${binary}；${reason}）`
  return `${head}。请在 Task Flow 设置的「orca 命令路径」里填写本机 orca 的绝对路径，或确认 Orca 已正确安装。`
}

/** Structured `error` object from an `orca … --json` envelope (`error.code` / `message` / `data`). */
export type CliErrorEnvelope = {
  code?: string
  message?: string
  data?: unknown
}

export type HandoffInput = {
  /** A bot name or id, as `orca bot list` prints it. */
  bot: string
  /** A chat id, or `new` to start one. */
  chat?: string
  subject: string
  body: string
  /** Bot-target types accepted by `orca orchestration send --to bot:<name>`; worker-only lifecycle types are not part of this contract. */
  type?: 'handoff' | 'question' | 'status'
  /** Replay an earlier orchestration mutation request by id (`--retry-request`). */
  requestId?: string
  /** Raw structured payload JSON (`--payload`); mutually exclusive with taskId/dispatchId/outcome. */
  payload?: string
  /** Structured payload flags (`--task-id` / `--dispatch-id` / `--outcome`). */
  taskId?: string
  dispatchId?: string
  outcome?: 'succeeded' | 'failed'
}

export type HandoffResult = {
  ok: boolean
  message: string
  messageId?: string
  errorCode?: string
  errorObject?: CliErrorEnvelope
}

/** Optional replay / payload flags for the orchestration worker mutation commands. */
export type WorkerMutationOptions = {
  /** Replay an earlier mutation request by id (`--retry-request`). */
  requestId?: string
  /** Raw structured payload JSON (`--payload`). */
  payload?: string
}

/** The parsed answer of `orca agent read <id> --limit <n> --json`. */
export type AgentReadResult = {
  ok: boolean
  entries: unknown[]
  limited: boolean
  state: string | null
  error?: string
  errorCode?: string
  errorObject?: CliErrorEnvelope
}

/** The parsed receipt of `orca agent send <id> --text-file … --json`. */
export type AgentSendResult = {
  ok: boolean
  requestId: string | null
  delivery: string | null
  error?: string
  errorCode?: string
  errorObject?: CliErrorEnvelope
}

/** The parsed answer of `orca agent wait <request-id> --timeout <s> --json`. */
export type AgentWaitResult = {
  ok: boolean
  requestId: string | null
  status: string | null
  outcome: string | null
  reason: string | null
  /** Progress stage when `status` is `timed_out` (newer Orca CLIs). */
  stage?: string | null
  /** What the turn is waiting for when `status` is `timed_out` (newer Orca CLIs). */
  blockedOn?: string | null
  error?: string
  errorCode?: string
  errorObject?: CliErrorEnvelope
}

export type OrchestrationDenyInput = {
  dispatchId: string
  promptId: string
  reason: string
}

export type OrchestrationDenyResult = {
  ok: boolean
  result?: unknown
  error?: string
  errorCode?: string
  errorObject?: CliErrorEnvelope
}

export type OrchestrationRequestShowResult = {
  ok: boolean
  requestId: string | null
  state: string | null
  interpretation: string | null
  /** Real target chat id when the full receipt exposes one; never a `new` placeholder. */
  chatId?: string | null
  error?: string
  errorCode?: string
  errorObject?: CliErrorEnvelope
}

/**
 * The answer of `orca orchestration dispatch-show --task <taskId> --json`: the dispatch's authoritative
 * creator session. `ok` is false on a failed / timed-out / unparsable probe so a caller can back off
 * and retry instead of mistaking a broken read for「no creator」.
 */
export type DispatchShowResult = {
  ok: boolean
  creatorOrcaSessionId: string | null
  /** The dispatch id the response actually describes, when the CLI includes it (lineage guard). */
  dispatchId: string | null
}

/** One model's real thinking-effort option, as `orca agent models` reports it (`efforts[].value`). */
export type AgentModelEffort = { value: string; label?: string | null }

/**
 * One model a single installed agent can launch with. `effortsKnown` is false whenever the CLI did
 * not report an effort list: the caller must then leave the strength empty and never invent levels.
 */
export type AgentModelRecord = {
  id: string
  name?: string | null
  efforts: AgentModelEffort[]
  effortsKnown: boolean
  isDefault?: boolean
}

/**
 * The parsed answer of `orca agent models --agent <id> [--worktree <selector>] --json`. A failure is
 * surfaced as an explicit `error` (never an empty success) so a caller can keep its verified cache,
 * mark it stale and avoid fabricating a model or an effort level.
 */
export type AgentModelsResult =
  | {
      ok: true
      agent: string
      models: AgentModelRecord[]
      /** Codex-style agents list different models per workspace; the caller must isolate its cache. */
      modelsDifferByWorkspace?: boolean
      origin?: string | null
      fetchedAt?: number | null
    }
  | { ok: false; agent: string; error: WorkerRoutesProbeError }

/**
 * The closed-code answer of `orca agent installed` for the Worker-route probe. Unlike
 * `agentInstalled` (which flags failures through the shared warning channel), this must never route
 * raw stderr / paths / markers into `onWarning`, `onLog` or the returned value.
 */
export type AgentInstalledProbeResult =
  | { ok: true; agents: RawInstalledAgent[] }
  | { ok: false; error: WorkerRoutesProbeError }

export type OrcaCli = {
  botList(): Promise<RawBot[]>
  /**
   * Strict `orca bot list --json` probe for cold-start chat ownership: requires a bots array whose
   * every row is an object with a non-empty string id and a string name. Malformed envelopes fail
   * closed instead of turning into a successful empty list.
   */
  botListChecked?(): Promise<{ ok: true; bots: RawBot[] } | { ok: false; error: string }>
  /** `orca repo list --json`: Git projects registered in Orca (the fallback for the todo project picker).
   *  Returns `null` on a failed / unparsable probe (distinct from a real empty list), so a caller can
   *  keep its last good project cache instead of locking an empty list. */
  repoList(): Promise<RawRepo[] | null>
  botChats(botId: string, options?: { all?: boolean }): Promise<RawChat[]>
  /**
   * Same `orca bot chats --json` probe, but keeps the distinction between a real empty answer and a
   * query/CLI failure (decision routing must never mistake a failed probe for a closed session).
   */
  botChatsChecked?(
    botId: string,
    options?: { all?: boolean },
  ): Promise<{ ok: true; chats: RawChat[] } | { ok: false; error: string }>
  /**
   * `orca bot chats close <ids...> --bot <botId> --json`: closes up to 100 chats per call and
   * returns each chat's outcome. An older CLI that does not know the subcommand degrades gracefully:
   * the result carries `supported: false` and every later call returns it without spawning.
   */
  closeChats(botId: string, chatIds: string[], options?: { priority?: CliPriority }): Promise<CloseChatsResult>
  /** Whether the CLI has answered `bot chats close` successfully (or not yet been probed). */
  closeChatsSupported?(): boolean
  /** Every page of `orca bot item list --bot <id> [--all] --json`, following `nextCursor`. */
  botItems(botId: string, options?: { all?: boolean }): Promise<RawItem[]>
  /**
   * Every page of `orca bot item list --bot <id> --chat <chatId> --json` for one chat. Any failed
   * or unparsable page returns `{ ok: false, unknown: true }` (never an empty success).
   */
  botItemsForChat(
    botId: string,
    chatId: string,
  ): Promise<{ ok: boolean; items: RawItem[]; unknown: boolean }>
  botWork(botId: string): Promise<RawWork[]>
  worktreePs(limit: number, options?: { agentWait?: boolean }): Promise<RawWorktreePsResult>
  orchestrationInbox(limit: number): Promise<RawInboxMessage[]>
  /**
   * `orca orchestration inbox --terminal orca_session_id:<chatId> --limit <limit> --full --json`
   * (on-demand per-chat read). A failed or unparsable probe returns `{ ok: false, unknown: true }`.
   */
  orchestrationInboxForChat(
    chatId: string,
    limit?: number,
  ): Promise<{ ok: boolean; messages: RawInboxMessage[]; unknown: boolean }>
  orchestrationWorkerList(): Promise<RawWorker[]>
  orchestrationWorkerShow(dispatchId: string): Promise<RawWorkerShow | null>
  /**
   * `orca orchestration dispatch-show --task <taskId> --json`: the dispatch's authoritative creator
   * session. Only a bare `worker-start` (no item.links owner) needs this; `ok` is false on a failed /
   * unparsable probe so a caller can back off briefly and retry.
   */
  orchestrationDispatchShow(taskId: string): Promise<DispatchShowResult>
  /** `orca orchestration deny --dispatch <id> --prompt <approvalId> --reason <text> --json`. */
  orchestrationDeny(input: OrchestrationDenyInput): Promise<OrchestrationDenyResult>
  /** `orca orchestration request-show --request <id> --json`: read-only mutation receipt lookup. */
  orchestrationRequestShow(requestId: string): Promise<OrchestrationRequestShowResult>
  agentList(options?: { state?: string }): Promise<RawAgent[]>
  /** `orca agent read <orca_session_id:<id>> --limit <n> --json`: the recent conversation entries. */
  agentRead(chatId: string, limit?: number): Promise<AgentReadResult>
  /** `orca agent send <orca_session_id:<id>> --text-file <0600 tmp> [--now] --json`: send one message to a chat. */
  agentSend(chatId: string, text: string, options?: { now?: boolean }): Promise<AgentSendResult>
  /** `orca agent wait <request-id> [--timeout <seconds>] --json`: wait for the turn a send opened. */
  agentWait(requestId: string, options?: { timeout?: number }): Promise<AgentWaitResult>
  /** `orca agent installed --json`: the Agent CLIs Orca recognises on this host (null on failure). */
  agentInstalled?(): Promise<RawInstalledAgent[] | null>
  /**
   * `orca agent installed --json` for the Worker-route probe: a closed-code result
   * (`timeout` / `cli_missing` / `parse_error` / `unknown`) that NEVER sends raw diagnostics to the
   * shared warning channel, the log, or the return value — only the closed code travels.
   */
  agentInstalledProbe?(): Promise<AgentInstalledProbeResult>
  /**
   * `orca agent models --agent <id> [--worktree <selector>] --json`: one installed agent's launchable
   * models, each with its real `efforts`. Timeout / missing CLI / parse errors come back as an
   * explicit `error`, never an empty success, so a caller keeps its verified cache and marks it stale.
   */
  agentModels?(input: { agent: string; worktree?: string }): Promise<AgentModelsResult>
  /** The middle-bar terminal topology, read-only and fail-open: `null` on a failed probe (distinct
   *  from a genuinely empty map), so a caller never mistakes a transient error for "nothing active". */
  terminalListVisualLayouts(): Promise<RawTerminalTopology | null>
  gitProbe(path: string): Promise<GitProbe>
  readBindings(path: string): Promise<BindingRow[]>
  /** Same read, but distinguishes a successful read from a missing/unreadable file. */
  readBindingsChecked?(path: string): Promise<{ ok: boolean; rows: BindingRow[] }>
  stopWorker(dispatchId: string, options?: WorkerMutationOptions): Promise<boolean>
  /**
   * `orca orchestration worker-release --json`: the CLI's own answer, not just an exit code. A
   * retained terminal exits 0 yet did **not** release, so `ok` is derived from `state`.
   */
  releaseWorker(dispatchId: string, options?: WorkerMutationOptions): Promise<WorkerReleaseResult>
  /** `orca orchestration worker-abandon --dispatch <id> --json`: fence a worker without claiming its
   *  process stopped. The fallback when a release is `retained` and a parked worker must still go. */
  abandonWorker(dispatchId: string, options?: WorkerMutationOptions): Promise<boolean>
  sendHandoff(input: HandoffInput): Promise<HandoffResult>
  openChat(botId: string, chatId: string): Promise<boolean>
  /** `orca terminal switch <handle>`: the CLI fallback when a terminal focus call fails. */
  switchTerminal(terminalId: string): Promise<boolean>
  /** `orca plugin open <key> --editor <file>`: the only route that opens a file outside a workspace. */
  openEditor(pluginKey: string, path: string): Promise<boolean>
  /** The binary every call runs, after auto-detection; shown when a probe fails. */
  binaryPath?(): string
  /**
   * Why the last `bot list` failed (missing binary, refused command), or `null` once it succeeds.
   * A failed probe still returns an empty list — this is what keeps that silence honest.
   */
  lastError?(): string | null
  /**
   * The Bot ids whose most recent `bot item list` fetch failed (missing binary, non-zero exit or
   * unparsable JSON). A failed fetch returns an empty list like an empty Bot does — this set is what
   * lets a caller tell「真实 0 个 Item」apart from「没读到」before it decides a session is settled.
   */
  botItemsFailedBots?(): Set<string>
  /**
   * Which read-only probes failed on their most recent call (non-zero exit, timeout, unparsable JSON
   * or a payload of the wrong shape). A failed probe still returns an empty list, so this snapshot is
   * what keeps that silence honest and stops a scan from pruning state it simply could not read.
   */
  probeFailures(): WatchdogProbeFailures
}

export type OrcaCliOptions = {
  execFile?: ExecFileFn
  /** Path to the `orca` binary; empty means auto-detect, then `orca` from PATH. */
  orcaCli?: string
  timeoutMs?: number
  /** How many CLI child processes may run at once; defaults to {@link DEFAULT_MAX_CONCURRENT_CLI}. */
  maxConcurrent?: number
  /** Where temporary body files go; defaults to the OS temp directory. */
  tmpDir?: string
  env?: Record<string, string | undefined>
  /** Injected so a test can prove the platform probe on any machine. */
  platform?: NodeJS.Platform
  exists?: (path: string) => boolean
  isExecutable?: (path: string) => boolean
  /**
   * Person-facing warnings (sanitised, safe to surface to the board). Must NEVER carry raw stderr, a
   * binary path or `Command failed`.
   */
  onWarning?: (message: string) => void
  /**
   * Diagnostic log channel for raw CLI stderr / failure detail. Wired to `orca.log` at runtime and
   * never surfaced to the board, so a leaked `/Applications/...` path stays out of `snapshot.warnings`.
   */
  onLog?: (message: string) => void
}

/** The `{ ok, result }` envelope every `orca --json` command prints, unwrapped. */
function unwrap(stdout: string): unknown {
  const text = stdout.trim()
  if (text.length === 0) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const envelope = parsed as { ok?: unknown; result?: unknown }
    if (envelope.ok === false) return null
    if ('result' in envelope) return envelope.result ?? null
  }
  return parsed
}

function listOf<T>(value: unknown, key: string): T[] {
  if (!value || typeof value !== 'object') return []
  const rows = (value as Record<string, unknown>)[key]
  return Array.isArray(rows) ? (rows.filter((row) => row && typeof row === 'object') as T[]) : []
}

/** A record from an untyped CLI payload, or `null` when the value is not a plain object. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** A non-blank string field, or `null` when it is absent or of another type. */
function stringOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

/**
 * The array a probe's payload carries, or `null` when the payload is not the shape we can read (a
 * failed command, a malformed body, or a schema that moved the array away). `null` is deliberately
 * distinct from `[]`: an unreadable probe must never look like「nothing there」.
 */
function rowsOf<T>(value: unknown, key: string): T[] | null {
  const record = recordOf(value)
  if (!record) return null
  const rows = record[key]
  if (!Array.isArray(rows)) return null
  return rows.filter((row) => row && typeof row === 'object') as T[]
}

/**
 * The payload of an `orca --json` response, read even when the envelope says `ok: false` (a
 * `release_unknown` answer carries its `state` inside that envelope). Returns `null` for plain text.
 */
function jsonPayload(stdout: string): Record<string, unknown> | null {
  const text = stdout.trim()
  if (text.length === 0) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  const record = recordOf(parsed)
  if (!record) return null
  return recordOf(record.result) ?? record
}

/** The largest batch `orca bot chats close` accepts in one call. */
export const CLOSE_CHATS_BATCH_SIZE = 100

/** Hard page cap for a cursor-paged `bot item list` probe, so a bad cursor can never loop forever. */
export const BOT_ITEMS_MAX_PAGES = 50

type CloseChatsEnvelope = {
  ok?: unknown
  result?: unknown
  error?: { code?: unknown; message?: unknown }
}

/** Parses the `{ ok, result, error }` envelope without collapsing `ok: false`. */
function closeEnvelope(stdout: string): CloseChatsEnvelope | null {
  const text = stdout.trim()
  if (text.length === 0) return null
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as CloseChatsEnvelope
  } catch {
    return null
  }
}

/** Parses the structured `error` object of a CLI JSON envelope; never throws on non-JSON output. */
export function parseCliErrorEnvelope(stdout: string): CliErrorEnvelope | null {
  const text = stdout.trim()
  if (text.length === 0) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  const record = recordOf(parsed)
  if (!record) return null
  const rawError = record.error
  if (typeof rawError === 'string') {
    const message = rawError.trim()
    return message.length > 0 ? { message } : null
  }
  const errorRecord = recordOf(rawError)
  if (!errorRecord) return null
  const rawCode = errorRecord.code
  const code = typeof rawCode === 'string' && rawCode.trim().length > 0 ? rawCode.trim() : undefined
  const rawMessage = errorRecord.message
  const message =
    typeof rawMessage === 'string' && rawMessage.trim().length > 0 ? rawMessage.trim() : undefined
  const data = errorRecord.data
  if (code === undefined && message === undefined && data === undefined) return null
  return {
    ...(code !== undefined ? { code } : {}),
    ...(message !== undefined ? { message } : {}),
    ...(data !== undefined ? { data } : {}),
  }
}

/** Redacts credentials/paths and bounds CLI failure text before it reaches callers or warnings. */
function sanitizeCliFailureText(text: string): string {
  return redactSensitiveText(text.trim()).slice(0, 300)
}

const CLI_ERROR_DATA_MAX_DEPTH = 6
const CLI_ERROR_DATA_MAX_ITEMS = 50
const CLI_ERROR_DATA_MAX_NODES = 500
const CLI_ERROR_DATA_SENSITIVE_KEY =
  /token|secret|password|passwd|authorization|auth|apikey|cookie|credential|privatekey|bearer|密钥|令牌|密码|口令|凭据|凭证|授权|私钥/

function isSensitiveCliErrorKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-_\s]/g, '')
  return (
    CLI_ERROR_DATA_SENSITIVE_KEY.test(normalized) ||
    normalized === 'key' ||
    normalized === 'path' ||
    normalized === 'pass'
  )
}

type CliErrorDataState = { seen: WeakSet<object>; nodes: number }

/** Recursively redacts structured `error.data` with depth/item/node limits and cycle protection. */
function sanitizeCliErrorData(
  value: unknown,
  depth = 0,
  state: CliErrorDataState = { seen: new WeakSet<object>(), nodes: 0 },
): unknown {
  state.nodes += 1
  if (state.nodes > CLI_ERROR_DATA_MAX_NODES) return '[Truncated]'
  if (typeof value === 'string') return sanitizeCliFailureText(value)
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value !== 'object') return undefined
  if (depth >= CLI_ERROR_DATA_MAX_DEPTH) return '[Truncated]'
  if (state.seen.has(value)) return '[Circular]'
  state.seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value
        .slice(0, CLI_ERROR_DATA_MAX_ITEMS)
        .map((entry) => sanitizeCliErrorData(entry, depth + 1, state))
    }
    const out: Record<string, unknown> = {}
    const entries = Object.entries(value as Record<string, unknown>).slice(0, CLI_ERROR_DATA_MAX_ITEMS)
    const assign = (key: string, sanitized: unknown): void => {
      Object.defineProperty(out, key, {
        value: sanitized,
        enumerable: true,
        configurable: true,
        writable: true,
      })
    }
    for (const [key, entry] of entries) {
      if (state.nodes >= CLI_ERROR_DATA_MAX_NODES) break
      if (isSensitiveCliErrorKey(key)) {
        state.nodes += 1
        if (state.nodes > CLI_ERROR_DATA_MAX_NODES) break
        assign(key, '[REDACTED]')
        continue
      }
      const sanitized = sanitizeCliErrorData(entry, depth + 1, state)
      if (sanitized === undefined) continue
      if (state.nodes > CLI_ERROR_DATA_MAX_NODES) break
      assign(key, sanitized)
    }
    return out
  } finally {
    state.seen.delete(value)
  }
}

/** Turns a failed CLI result into the compatible error text plus its structured envelope. */
function structuredFailureOf(
  result: ExecFileResult,
  fallbackMessage?: string,
): { error: string; errorCode?: string; errorObject?: CliErrorEnvelope } {
  const rawStructured = parseCliErrorEnvelope(result.stdout)
  const structuredCode =
    rawStructured?.code !== undefined ? sanitizeCliFailureText(rawStructured.code) : undefined
  const structuredMessage =
    rawStructured?.message !== undefined ? sanitizeCliFailureText(rawStructured.message) : undefined
  const structuredData =
    rawStructured?.data !== undefined ? sanitizeCliErrorData(rawStructured.data) : undefined
  const structured: CliErrorEnvelope | null =
    rawStructured !== null
      ? {
          ...rawStructured,
          ...(structuredCode !== undefined ? { code: structuredCode } : {}),
          ...(structuredMessage !== undefined ? { message: structuredMessage } : {}),
          ...(structuredData !== undefined ? { data: structuredData } : {}),
        }
      : null
  const stderrText = sanitizeCliFailureText(result.stderr)
  const stdoutText = sanitizeCliFailureText(result.stdout)
  const structuredCodeFallback =
    structuredCode !== undefined && structuredCode.length > 0
      ? `Orca CLI error: ${structuredCode}`
      : fallbackMessage ?? `退出码 ${result.code}`
  const message =
    structuredMessage !== undefined && structuredMessage.length > 0
      ? structuredMessage
      : stderrText.length > 0
        ? stderrText
        : structured !== null
          ? structuredCodeFallback
          : stdoutText.length > 0
            ? stdoutText
            : fallbackMessage ?? `退出码 ${result.code}`
  const code = structured?.code
  const error =
    code !== undefined && !message.toLowerCase().includes(code.toLowerCase())
      ? `${code}: ${message}`
      : message
  return {
    error,
    ...(code !== undefined ? { errorCode: code } : {}),
    ...(structured !== null ? { errorObject: structured } : {}),
  }
}

/** `--payload` is a raw payload and may never ride alongside structured payload flags. */
function assertPayloadCompatible(
  payload: string | undefined,
  flags: { taskId?: string; dispatchId?: string; outcome?: string },
): void {
  if (payload === undefined) return
  const conflicts: string[] = []
  if (typeof flags.taskId === 'string' && flags.taskId.trim().length > 0) conflicts.push('--task-id')
  if (typeof flags.dispatchId === 'string' && flags.dispatchId.trim().length > 0) conflicts.push('--dispatch-id')
  if (typeof flags.outcome === 'string' && flags.outcome.trim().length > 0) conflicts.push('--outcome')
  if (conflicts.length > 0) {
    throw new Error(`--payload 不能与 ${conflicts.join(' / ')} 同时使用`)
  }
}

/** Structured failure raised when the installed Orca CLI command has no such capability. */
export class CapabilityUnsupportedError extends Error {
  readonly errorCode = 'capability_unsupported' as const
  constructor(message: string) {
    super(message)
    this.name = 'CapabilityUnsupportedError'
  }
}

/** Orca 1.4.326 worker-stop/worker-release/worker-abandon have no `--payload` flag; never pass it through. */
function assertWorkerPayloadSupported(command: string, options?: WorkerMutationOptions): void {
  if (options?.payload === undefined) return
  throw new CapabilityUnsupportedError(
    `orca orchestration ${command} 当前不支持 --payload；请改用 --retry-request 或省略 payload`,
  )
}

/**
 * Whether a failed `bot chats close` answer means the running Orca is too old to know the
 * subcommand (an unknown command / flag), which is the one failure that caches the degraded mode.
 * A real refusal (permission, busy, transient) is never treated as unsupported.
 */
export function isUnsupportedCloseChatsAnswer(input: {
  code: number
  stdout: string
  stderr: string
}): boolean {
  if (input.code === 0) return false
  const envelope = closeEnvelope(input.stdout)
  const errorCode = typeof envelope?.error?.code === 'string' ? envelope.error.code : ''
  const errorMessage = typeof envelope?.error?.message === 'string' ? envelope.error.message : ''
  const text = `${errorMessage}\n${input.stderr}`.trim().toLowerCase()
  if (text.length === 0) return false
  if (errorCode !== '' && errorCode !== 'invalid_argument' && errorCode !== 'unknown_command') {
    return false
  }
  // Only an answer that names the missing `bot chats close` command (or its flags) counts: an
  // unrelated invalid_argument (e.g. a bad chat id) must never flip the CLI into degraded mode.
  if (/unknown (?:sub)?command[^\n]*\bbot\s+chats\s+close\b/.test(text)) return true
  if (
    /unknown flag[^\n]*--(?:bot|json)\b/.test(text) &&
    /\bbot\s+chats(?:\s+close)?\b/.test(text)
  ) {
    return true
  }
  if (
    /\bbot\s+chats\s+close\b[^\n]*(?:is not a (?:known )?command|no such command|unrecognized (?:command|subcommand)|not found)/.test(
      text,
    )
  ) {
    return true
  }
  return false
}

const CREDENTIAL_KEY_NAMES =
  'api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|session[_-]?token|client[_-]?secret|private[_-]?key|secret|password|passwd|pass|token|credential(?:s)?|authorization|proxy-authorization|bearer|key|密钥|令牌|密码|口令|凭据|凭证|授权|私钥'
const SENSITIVE_KEY_NAMES = `${CREDENTIAL_KEY_NAMES}|path|路径`
/** Multi-line PEM private-key blocks are removed before any line-based rule can split them. */
const PRIVATE_KEY_BLOCK_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/i
const PRIVATE_KEY_BLOCK_GLOBAL = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi
/** Complete authorization headers first, so a generic key:value rule never leaves the token behind. */
const AUTHORIZATION_HEADER_PATTERN =
  /\b((?:Proxy-)?Authorization)\s*[:：]\s*(?!(?:\[(?:已脱敏|路径已脱敏|凭据已脱敏)\]|(?:Bearer|Basic|Token)\s+\[(?:已脱敏|路径已脱敏|凭据已脱敏)\]))(?:(?:Bearer|Basic|Token)\s+)?(?:"[^"\\\r\n]*"|'[^'\\\r\n]*'|[^\s,;，；、。：！？)）\]】」』"']+)/i
const AUTHORIZATION_HEADER_GLOBAL =
  /\b((?:Proxy-)?Authorization)\s*[:：]\s*(?!(?:\[(?:已脱敏|路径已脱敏|凭据已脱敏)\]|(?:Bearer|Basic|Token)\s+\[(?:已脱敏|路径已脱敏|凭据已脱敏)\]))(?:(?:Bearer|Basic|Token)\s+)?(?:"[^"\\\r\n]*"|'[^'\\\r\n]*'|[^\s,;，；、。：！？)）\]】」』"']+)/gi
/** `authorization=Basic ...` / `authorization=Bearer ...` carry the scheme inside one value. */
const AUTHORIZATION_ASSIGN_PATTERN = /\b((?:proxy-)?authorization)\s*=\s*(?:(?:bearer|basic|token)\s+)?(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&，。；：！？、）】」』]+)/i
const AUTHORIZATION_ASSIGN_GLOBAL = /\b((?:proxy-)?authorization)\s*=\s*(?:(?:bearer|basic|token)\s+)?(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&，。；：！？、）】」』]+)/gi
const PLACEHOLDER_GUARD_SOURCE = `(?!\\[(?:已脱敏|路径已脱敏|凭据已脱敏)\\])`
const SENSITIVE_JSON_KEY_VALUE_SOURCE = `(["'](?:${SENSITIVE_KEY_NAMES})["']\\s*[:：]\\s*)${PLACEHOLDER_GUARD_SOURCE}("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|[^\\s,;，；、)）\\]}]+)`
const SENSITIVE_JSON_KEY_VALUE_PATTERN = new RegExp(SENSITIVE_JSON_KEY_VALUE_SOURCE, 'i')
const SENSITIVE_JSON_KEY_VALUE_GLOBAL = new RegExp(SENSITIVE_JSON_KEY_VALUE_SOURCE, 'gi')
const SENSITIVE_KEY_VALUE_SOURCE = `(^|[\\s,;，；、|"'\`(\\[（{:=：\\u4e00-\\u9fff])((?:${SENSITIVE_KEY_NAMES})\\s*(?:=|:|：)\\s*)${PLACEHOLDER_GUARD_SOURCE}("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|[^\\s,;，；、。：！？)）\\]】」』"']+)`
const SENSITIVE_KEY_VALUE_PATTERN = new RegExp(SENSITIVE_KEY_VALUE_SOURCE, 'i')
const SENSITIVE_KEY_VALUE_GLOBAL = new RegExp(SENSITIVE_KEY_VALUE_SOURCE, 'gi')
const CREDENTIAL_JSON_KEY_VALUE_SOURCE = `(["'](?:${CREDENTIAL_KEY_NAMES})["']\\s*[:：]\\s*)${PLACEHOLDER_GUARD_SOURCE}("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|[^\\s,;，；、)）\\]}]+)`
const CREDENTIAL_JSON_KEY_VALUE_GLOBAL = new RegExp(CREDENTIAL_JSON_KEY_VALUE_SOURCE, 'gi')
const CREDENTIAL_KEY_VALUE_SOURCE = `(^|[\\s,;，；、|"'\`(\\[（{:=：\\u4e00-\\u9fff])((?:${CREDENTIAL_KEY_NAMES})\\s*(?:=|:|：)\\s*)${PLACEHOLDER_GUARD_SOURCE}("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|[^\\s,;，；、。：！？)）\\]】」』"']+)`
const CREDENTIAL_KEY_VALUE_GLOBAL = new RegExp(CREDENTIAL_KEY_VALUE_SOURCE, 'gi')
/** URL query credentials: keep the URL and non-sensitive parameters, redact only the value. */
const URL_CREDENTIAL_PATTERN = new RegExp(`([?&](?:${CREDENTIAL_KEY_NAMES})=)(?!\\[(?:已脱敏|路径已脱敏|凭据已脱敏)\\])[^&#\\s"'<>，。；：！？、）】」』]+`, 'i')
const URL_CREDENTIAL_GLOBAL = new RegExp(`([?&](?:${CREDENTIAL_KEY_NAMES})=)(?!\\[(?:已脱敏|路径已脱敏|凭据已脱敏)\\])[^&#\\s"'<>，。；：！？、）】」』]+`, 'gi')
/** Redact only the failed-command segment, never a Chinese conclusion or numbers after punctuation. */
const COMMAND_FAILED_GLOBAL = /\bcommand failed\b[^\r\n，。；;！？!?]*/gi
/** `/Applications` at a real boundary; a URL host segment (`https://example.org/Applications`) stays intact. */
const APPLICATIONS_PATH_PATTERN = /(^|[^A-Za-z0-9_./:-])(\/Applications\b[^\s"'`<>|，。；？！、（）【】「」,;!?():：]*)/i
const APPLICATIONS_PATH_GLOBAL = /(^|[^A-Za-z0-9_./:-])(\/Applications\b[^\s"'`<>|，。；？！、（）【】「」,;!?():：]*)/gi
const CREDENTIAL_TOKEN_PATTERN = /(?<![A-Za-z0-9_/.-])(?:sk|ghp|gho|ghs|ghu|glpat|xox[baprs])[-_][A-Za-z0-9_-]{8,}\b/i
const CREDENTIAL_TOKEN_GLOBAL = /(?<![A-Za-z0-9_/.-])(?:sk|ghp|gho|ghs|ghu|glpat|xox[baprs])[-_][A-Za-z0-9_-]{8,}\b/gi
const BEARER_TOKEN_PATTERN = /\bBearer\s+(?:"[^"\r\n]+"|'[^'\r\n]+'|[A-Za-z0-9._~+\/=-]{4,})/i
const BEARER_TOKEN_GLOBAL = /\bBearer\s+(?:"[^"\r\n]+"|'[^'\r\n]+'|[A-Za-z0-9._~+\/=-]{4,})/gi
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/i
const JWT_GLOBAL = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gi
/** Paired quotes around a path (ASCII or Chinese curly quotes), handled before unquoted paths. */
const QUOTED_PATH_PATTERN =
  /(?:"((?:\/|~\/|[A-Za-z]:[\\/])[^"\r\n]*)"|'((?:\/|~\/|[A-Za-z]:[\\/])[^'\r\n]*)'|“((?:\/|~\/|[A-Za-z]:[\\/])[^”\r\n]*)”|‘((?:\/|~\/|[A-Za-z]:[\\/])[^’\r\n]*)’)/i
const QUOTED_PATH_GLOBAL =
  /(?:"((?:\/|~\/|[A-Za-z]:[\\/])[^"\r\n]*)"|'((?:\/|~\/|[A-Za-z]:[\\/])[^'\r\n]*)'|“((?:\/|~\/|[A-Za-z]:[\\/])[^”\r\n]*)”|‘((?:\/|~\/|[A-Za-z]:[\\/])[^’\r\n]*)’)/gi
/** An unquoted path ending in a common extension immediately followed by Chinese instruction text. */
const AMBIGUOUS_UNQUOTED_PATH_PATTERN =
  /(^|[\s"'`(\[=:,，;；、|（{：。？！【】「」]|(?:路径|文件|目录|文件夹|位置)(?:为|是|\s*[:：=\s]))((?:\/|~\/|[A-Za-z]:[\\/])(?:[^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+\/)*[^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]*\.[A-Za-z0-9]{1,10})[\u4e00-\u9fff]/
const AMBIGUOUS_UNQUOTED_PATH_REDACT_GLOBAL =
  /(^|[\s"'`(\[=:,，;；、|（{：。？！【】「」]|(?:路径|文件|目录|文件夹|位置)(?:为|是|\s*[:：=\s]))((?:\/|~\/|[A-Za-z]:[\\/])(?:[^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+\/)*[^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]*\.[A-Za-z0-9]{1,10})(?=[\u4e00-\u9fff])/gi

/**
 * Absolute paths at an explicit boundary or after a Chinese path label. Segments accept full
 * Unicode names and stop at whitespace, quotes and Chinese/English punctuation. A bare slash between
 * Chinese words such as `开发/测试/上线` is prose, never a path.
 */
const SENSITIVE_PATH_PATTERN =
  /(^|[\s"'`(\[=:,，;；、|（{：。？！【】「」]|(?:路径|文件|目录|文件夹|位置)(?:为|是|\s*[:：=]\s*))(\/[^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+(?:\/[^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+)+|~\/[^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+(?:\/[^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+)*|[A-Za-z]:[\\/][^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+(?:[\\/][^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+)*)/i
const SENSITIVE_PATH_GLOBAL =
  /(^|[\s"'`(\[=:,，;；、|（{：。？！【】「」]|(?:路径|文件|目录|文件夹|位置)(?:为|是|\s*[:：=]\s*))(\/[^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+(?:\/[^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+)+|~\/[^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+(?:\/[^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+)*|[A-Za-z]:[\\/][^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+(?:[\\/][^\s"'`<>|，。；？！、（）【】「」,;!?():：\\/]+)*)/gi

/** Shared credential pass used by both entry points; only the key-name set differs for path fields. */
function applyCredentialRedactions(
  text: string,
  jsonKeyValue: RegExp,
  keyValue: RegExp,
): string {
  let out = String(text ?? '')
  if (!out) return out
  out = out.replace(PRIVATE_KEY_BLOCK_GLOBAL, '[凭据已脱敏]')
  out = out.replace(AUTHORIZATION_HEADER_GLOBAL, (_match, header: string) => `${header}: [已脱敏]`)
  out = out.replace(AUTHORIZATION_ASSIGN_GLOBAL, (_match, label: string) => `${label}=[已脱敏]`)
  out = out.replace(BEARER_TOKEN_GLOBAL, 'Bearer [已脱敏]')
  out = out.replace(URL_CREDENTIAL_GLOBAL, (_match, prefix: string) => `${prefix}[已脱敏]`)
  out = out.replace(jsonKeyValue, (_match, prefix: string, value: string) => {
    const quote = value.startsWith('"') ? '"' : value.startsWith("'") ? "'" : ''
    return `${prefix}${quote}[已脱敏]${quote}`
  })
  out = out.replace(keyValue, (_match, prefix: string, label: string) => `${prefix}${label}[已脱敏]`)
  out = out.replace(CREDENTIAL_TOKEN_GLOBAL, '[凭据已脱敏]')
  out = out.replace(JWT_GLOBAL, '[凭据已脱敏]')
  return out
}

/** True when a string carries a credential field, token, or local path — never shown raw to a person. */
export function containsSensitiveText(text: string): boolean {
  if (leaksInternalPathOrCommand(text)) return true
  if (PRIVATE_KEY_BLOCK_PATTERN.test(text)) return true
  if (AUTHORIZATION_HEADER_PATTERN.test(text)) return true
  if (AUTHORIZATION_ASSIGN_PATTERN.test(text)) return true
  if (SENSITIVE_JSON_KEY_VALUE_PATTERN.test(text)) return true
  if (SENSITIVE_KEY_VALUE_PATTERN.test(text)) return true
  if (URL_CREDENTIAL_PATTERN.test(text)) return true
  if (CREDENTIAL_TOKEN_PATTERN.test(text)) return true
  if (BEARER_TOKEN_PATTERN.test(text)) return true
  if (JWT_PATTERN.test(text)) return true
  return false
}

/**
 * Replaces credential fields / tokens / local paths with fixed markers while keeping the surrounding
 * prose readable. Use this for notification subjects, bodies and audit reasons.
 */
export function redactSensitiveText(text: string): string {
  let out = applyCredentialRedactions(text, SENSITIVE_JSON_KEY_VALUE_GLOBAL, SENSITIVE_KEY_VALUE_GLOBAL)
  if (!out) return out
  out = out.replace(
    QUOTED_PATH_GLOBAL,
    (
      _match: string,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined,
      curlyDouble: string | undefined,
      curlySingle: string | undefined,
    ) => {
      if (doubleQuoted !== undefined) return '"[路径已脱敏]"'
      if (singleQuoted !== undefined) return "'[路径已脱敏]'"
      if (curlyDouble !== undefined) return '“[路径已脱敏]”'
      void curlySingle
      return '‘[路径已脱敏]’'
    },
  )
  out = out.replace(AMBIGUOUS_UNQUOTED_PATH_REDACT_GLOBAL, (_match, prefix: string) => `${prefix}[路径已脱敏]`)
  out = out.replace(SENSITIVE_PATH_GLOBAL, (_match, prefix: string) => `${prefix}[路径已脱敏]`)
  out = out.replace(APPLICATIONS_PATH_GLOBAL, (_match, prefix: string) => `${prefix}[路径已脱敏]`)
  out = out.replace(COMMAND_FAILED_GLOBAL, '[命令已脱敏]')
  return out
}

/**
 * Redacts only credentials / secret key-values / tokens, leaving local repository paths untouched.
 * Dispatch bodies legitimately name project paths such as `/workspace/...`; treating those as secrets
 * would corrupt the task the downstream bot must execute.
 */
export function redactCredentialText(text: string): string {
  return applyCredentialRedactions(text, CREDENTIAL_JSON_KEY_VALUE_GLOBAL, CREDENTIAL_KEY_VALUE_GLOBAL)
}

/** True when a string leaks an absolute path or a raw command line — never shown to a person. */
export function leaksInternalPathOrCommand(text: string): boolean {
  if (/Command failed|command failed/i.test(text)) return true
  if (/\/Applications\b/i.test(text)) return true
  if (QUOTED_PATH_PATTERN.test(text)) return true
  if (SENSITIVE_PATH_PATTERN.test(text)) return true
  if (SENSITIVE_JSON_KEY_VALUE_PATTERN.test(text)) return true
  if (SENSITIVE_KEY_VALUE_PATTERN.test(text)) return true
  return false
}

/** True when a plugin handoff body already carries a no-reply hint (canonical or equivalent). */
export function hasNoReplyHint(body: string): boolean {
  const text = String(body ?? '')
  if (text.includes(NO_REPLY_HINT)) return true
  if (/请勿(?:对本来信)?调用\s*`?orca orchestration reply`?/i.test(text)) return true
  if (/勿对\s*plugin:task-flow\s*回复/i.test(text)) return true
  return false
}

/** Appends the canonical no-inbox no-reply hint exactly once to a plugin handoff body. */
export function withNoReplyHint(body: string): string {
  if (hasNoReplyHint(body)) return body
  return body.length > 0 ? `${body}\n\n${NO_REPLY_HINT}` : NO_REPLY_HINT
}

/**
 * True when a free-text answer has an unquoted path ending in a common extension immediately joined
 * to Chinese instruction text (e.g. `/tmp/a.db不要删除`). Redaction cannot safely tell where the path
 * ends without dropping words, so callers must reject and ask for quotes or a boundary separator.
 */
export function hasAmbiguousUnquotedPathBoundary(text: string): boolean {
  const source = String(text ?? '')
  if (!source) return false
  const unquoted = source.replace(QUOTED_PATH_GLOBAL, ' ')
  return AMBIGUOUS_UNQUOTED_PATH_PATTERN.test(unquoted)
}

/**
 * The Chinese, person-facing reason for a real `bot chats close` failure. Never returns `stderr` or a
 * bare command line: a leaked `/Applications/...` path or `Command failed` string is replaced by a
 * plain Chinese fallback. `stderr` is logged by the caller with `warn()` and never surfaced here.
 */
export function describeCloseChatsFailure(
  envelope: { ok?: unknown; error?: { message?: unknown } } | null,
  result: { code: number; stdout: string; stderr: string },
): string {
  const raw = typeof envelope?.error?.message === 'string' ? envelope.error.message.trim() : ''
  if (envelope === null && result.code !== 0) return 'Orca 未返回可解析的关闭结果'
  if (raw.length > 0 && !leaksInternalPathOrCommand(raw)) return `Orca 拒绝关闭该会话：${raw}`
  return 'Orca 拒绝关闭该会话'
}

/**
 * True when a `bot chats close` refusal reason means the chat simply does not exist any more
 * (`has no such chat` / `chat not found` / `has no chat`). Only chat-scoped phrasings count: a bare
 * `not found` is deliberately NOT matched, so a `bot` / `terminal` / dispatch `not found` never makes a
 * chat look gone while it really exists. A genuine refusal that proves the chat still exists (a Home
 * chat, a group chat, someone else's chat) never matches this either: those keep `refused`.
 */
export function isMissingChatRefusal(reason: string | null | undefined): boolean {
  const text = String(reason ?? '').trim().toLowerCase()
  if (text === '') return false
  // `\bnot found\b` is only trusted when a `chat` word sits on the same line, so「bot/terminal not found」
  // is never misread as a gone chat. Existing `has no such chat` / `no chat` hits are preserved.
  return /has no such chat|no such chat|has no chat|\bchat\b[^\n]*\bnot found\b|\bnot found\b[^\n]*\bchat\b/.test(
    text,
  )
}

/** Normalises one `chats[]` row from `orca bot chats close --json`. */
export function parseCloseChatOutcome(value: unknown): CloseChatOutcome | null {
  const record = recordOf(value)
  if (!record) return null
  const chatId = stringOf(record.chatId) ?? stringOf(record.chat_id) ?? stringOf(record.id)
  if (!chatId) return null
  const rawStatus = stringOf(record.status)?.toLowerCase() ?? ''
  // Only the three documented statuses are valid; a missing / unknown status is unparsable, never
  // silently treated as a refusal (the caller reports a missing row explicitly instead).
  if (rawStatus !== 'closed' && rawStatus !== 'already-closed' && rawStatus !== 'refused') return null
  const title = stringOf(record.title)
  // A refusal reason is shown to a person: strip a leaked raw path / command line at the source so no
  // downstream layer (classifyCloseRefusal / closeDownstream / MCP) can surface it.
  const rawReason = stringOf(record.reason)
  const reason = rawReason && !leaksInternalPathOrCommand(rawReason) ? rawReason : undefined
  // A「refused」whose reason says the chat no longer exists is not a real refusal: the target is
  // already gone, so the caller must treat it as closed (no retry, no failure, no quarantine).
  const status: CloseChatOutcome['status'] =
    rawStatus === 'refused' && isMissingChatRefusal(rawReason) ? 'gone' : rawStatus
  return {
    chatId,
    title: title ?? null,
    status,
    ...(reason ? { reason } : {}),
  }
}

/**
 * One `worker-list` row normalised to `RawWorker`. `--full --json` drops the flat `agent` / `terminal`
 * / `workspace` / `host` / `outcome` / `liveness` fields the older concise view printed and carries
 * them inside `projection`, so those are derived back here; an older runtime that still prints the
 * flat row (and no projection) reads through the same code, with every missing field safely `null`.
 *
 * `terminalState` keeps the CLI's own release-state verdict (`active` / `reclaimable` / `retained` /
 * `release_pending` / `release_unknown` / `released`): `projection.resource.state` is the ownership
 * state (`owned` / `released` / `transferred`), which the watchdog does not read as a terminal state,
 * so it is only the fallback when the top-level field is absent.
 */
function workerOf(value: unknown): RawWorker | null {
  const row = recordOf(value)
  if (!row) return null
  const projection = recordOf(row.projection)
  const projectionResource = recordOf(projection?.resource)
  const resource = recordOf(row.resource)
  const provider = recordOf(projection?.provider)
  const workspace = recordOf(projection?.workspace)
  const host = recordOf(projection?.host)
  const dispatch = recordOf(row.dispatch)
  const worker = recordOf(row.worker)
  const workerState = stringOf(row.workerState)
  const dispatchStatus = stringOf(row.dispatchStatus)
  const providerId = stringOf(provider?.id)
  const providerModel = stringOf(provider?.model)
  const projectionOutcome = stringOf(projection?.outcome)
  const taskId = stringOf(row.taskId)
  return {
    dispatchId: stringOf(row.dispatchId) ?? '',
    ...(taskId ? { taskId } : {}),
    state: workerState ?? dispatchStatus ?? stringOf(row.state) ?? '',
    outcome:
      stringOf(row.outcome) ??
      (projectionOutcome && projectionOutcome !== workerState ? projectionOutcome : null),
    liveness: stringOf(recordOf(projection?.liveness)?.verdict) ?? stringOf(row.liveness) ?? null,
    agent:
      stringOf(row.agent) ??
      (providerId ? `${providerId}${providerModel ? `/${providerModel}` : ''}` : null),
    terminal: stringOf(row.terminal) ?? stringOf(row.agentTerminalHandle) ?? null,
    terminalState:
      stringOf(row.terminalState) ??
      stringOf(resource?.terminalState) ??
      stringOf(projectionResource?.terminalState) ??
      stringOf(projectionResource?.state) ??
      null,
    workspace:
      stringOf(row.workspace) ?? stringOf(workspace?.id) ?? stringOf(resource?.worktreeId) ?? null,
    host: stringOf(row.host) ?? stringOf(host?.id) ?? null,
    startedAt: typeof row.startedAt === 'number' ? row.startedAt : null,
    runId: stringOf(row.runId) ?? null,
    workerState,
    dispatchStatus,
    retainedReason:
      stringOf(resource?.retainedReason) ?? stringOf(projectionResource?.retainedReason) ?? null,
    autoReleaseAt:
      stringOf(resource?.autoReleaseAt) ?? stringOf(projectionResource?.autoReleaseAt) ?? null,
    dispatchedAt: stringOf(row.dispatchedAt) ?? stringOf(dispatch?.dispatchedAt) ?? null,
    createdAt: stringOf(row.createdAt) ?? stringOf(worker?.createdAt) ?? null,
    projection: projection as RawWorkerProjection | null,
    creatorOrcaSessionId: stringOf(row.creatorOrcaSessionId),
    creator_orca_session_id: stringOf(row.creator_orca_session_id),
  }
}

const PLACEHOLDER_CHAT_IDS = new Set([
  'new',
  'pending',
  'unknown',
  'none',
  'null',
  'undefined',
  'auto',
  'latest',
  'current',
  'default',
  'placeholder',
])

/** Route placeholders such as `--chat new` are never real downstream chat ids. */
export function isPlaceholderChatId(value: string | null | undefined): boolean {
  let bare = String(value ?? '').trim().toLowerCase()
  if (!bare) return true
  // Fully unwrap every known session prefix first: `orca_session_id:chat:new` would otherwise pass
  // the placeholder check after one peel and later normalize down to the literal `new`.
  let previous = ''
  while (bare !== previous) {
    previous = bare
    bare = bare.replace(/^(?:orca_session_id:|session:|chat:)/, '').trim()
  }
  return bare.length === 0 || PLACEHOLDER_CHAT_IDS.has(bare)
}

/**
 * The chat an `orca orchestration send --json` landed in. The field name has moved around, so every
 * spelling the CLI has used is read, including a nested `chat` record.
 */
export function chatIdOf(value: unknown): string {
  if (!value || typeof value !== 'object') return ''
  const record = value as Record<string, unknown>
  for (const key of ['chatId', 'chat_id', 'targetChatId', 'chat']) {
    const raw = record[key]
    if (typeof raw === 'string' && raw.trim().length > 0 && !isPlaceholderChatId(raw)) return raw.trim()
  }
  const chat = record.chat
  if (chat && typeof chat === 'object') {
    const id = (chat as Record<string, unknown>).id
    if (typeof id === 'string' && id.trim().length > 0 && !isPlaceholderChatId(id)) return id.trim()
  }
  return ''
}

/** The message id an `orca orchestration send --json` returned, under whichever spelling it used. */
export function messageIdOf(value: unknown): string {
  if (!value || typeof value !== 'object') return ''
  const record = value as Record<string, unknown>
  for (const key of ['messageId', 'message_id', 'id']) {
    const raw = record[key]
    if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim()
  }
  return ''
}

/** `M`, `A`, `??`, `D`… from one `git status --porcelain=v1` line. */
function changedFileOf(line: string): ChangedFile | null {
  if (line.length < 4) return null
  const code = line.slice(0, 2).trim() || '??'
  let rawPath = line.slice(3)
  // Only a rename/copy carries `old -> new`; an ordinary untracked file literally named `a -> b`
  // must not be truncated to `b`.
  if (code.includes('R') || code.includes('C')) {
    const renameAt = rawPath.indexOf(' -> ')
    if (renameAt >= 0) rawPath = rawPath.slice(renameAt + 4)
  }
  const path = unquotePorcelainPath(rawPath)
  if (path.length === 0) return null
  return { code, path }
}

/**
 * Decodes a `git status --porcelain=v1` path. Git wraps paths with unusual bytes (non-ASCII, spaces,
 * quotes, control chars) in C-style double quotes and escapes the bytes as `\\ooo` octal when
 * `core.quotePath` is on (the default). Decoding lets a `.worktrees/feat 中文` entry match the real
 * worktree path that `git worktree list --porcelain` reports unquoted.
 */
export function unquotePorcelainPath(raw: string): string {
  const text = raw.trim()
  if (!(text.length >= 2 && text.startsWith('"') && text.endsWith('"'))) return text
  const inner = text.slice(1, -1)
  const bytes: number[] = []
  let literal = ''
  const flush = () => {
    if (literal.length === 0) return
    for (const byte of Buffer.from(literal, 'utf8')) bytes.push(byte)
    literal = ''
  }
  for (let index = 0; index < inner.length; index++) {
    const ch = inner[index]
    if (ch !== '\\') {
      literal += ch
      continue
    }
    const next = inner[index + 1]
    if (next === undefined) {
      literal += '\\'
      continue
    }
    index++
    flush()
    switch (next) {
      case 'a': bytes.push(0x07); break
      case 'b': bytes.push(0x08); break
      case 'f': bytes.push(0x0c); break
      case 'n': bytes.push(0x0a); break
      case 'r': bytes.push(0x0d); break
      case 't': bytes.push(0x09); break
      case 'v': bytes.push(0x0b); break
      case '\\': bytes.push(0x5c); break
      case '"': bytes.push(0x22); break
      default:
        if (next >= '0' && next <= '7') {
          let octal = next
          while (octal.length < 3 && index + 1 < inner.length && inner[index + 1] >= '0' && inner[index + 1] <= '7') {
            octal += inner[index + 1]
            index++
          }
          bytes.push(Number.parseInt(octal, 8))
        } else {
          literal += next
        }
    }
  }
  flush()
  return Buffer.from(bytes).toString('utf8')
}

export function parsePorcelain(stdout: string): ChangedFile[] {
  const files: ChangedFile[] = []
  for (const line of stdout.split('\n')) {
    if (line.trim().length === 0) continue
    const file = changedFileOf(line)
    if (file) files.push(file)
  }
  return files
}

/** The columns a binding table may name, mapped from its header cells (legacy 1:1 and new 1:N). */
const BINDING_COLUMNS: Record<string, keyof BindingRow> = {
  session_id: 'sessionId',
  session: 'sessionId',
  status: 'status',
  target_address: 'targetAddress',
  target_chat_id: 'targetChatId',
  target_chat: 'targetChatId',
  target_bot: 'targetBot',
  is_active_focus: 'isActiveFocus',
  role_topic: 'roleTopic',
  current_action: 'currentAction',
  updated_at: 'updatedAt',
  subject: 'subject',
  note: 'note',
}

/** The 1:N protocol collapsed the transitional `waiting_bot` into `working`. */
export function normalizeBindingStatus(status: string | undefined): string | undefined {
  const value = (status ?? '').trim().toLowerCase()
  if (value.length === 0) return undefined
  return value === 'waiting_bot' ? 'working' : value
}

function parseFocus(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined
  const text = value.trim().toLowerCase()
  if (['true', '1', 'yes', 'y', '是', '焦点'].includes(text)) return true
  if (['false', '0', 'no', 'n', '否'].includes(text)) return false
  return undefined
}

function cellsOf(line: string): string[] {
  const trimmed = line.trim()
  const inner = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed
  const withoutTail = inner.endsWith('|') ? inner.slice(0, -1) : inner
  return withoutTail.split('|').map((cell) => cell.trim().replace(/^`|`$/g, '').trim())
}

function isSeparatorRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell))
}

export type BindingTableParseResult = {
  /** True only for a well-formed table (or a genuinely empty file), never for a half-parsed one. */
  ok: boolean
  rows: BindingRow[]
  /** Why a checked read is untrusted; used only for logs, never shown to a person. */
  reason?: string
}

/**
 * Reads an orchestrator bot's `session-bindings.md` style table. A file that is absent, unreadable
 * or shaped differently yields no rows: the board then relies on Orca's own data alone.
 *
 * `ok` deliberately separates "valid empty table" from "I skipped something non-empty": callers that
 * make irreversible decisions (the unbind probe) must never treat a corrupted/truncated file as proof
 * that a binding is gone.
 */
export function parseBindingTableResult(markdown: string): BindingTableParseResult {
  const lines = markdown.split('\n')
  let header: (keyof BindingRow)[] | null = null
  const rows: BindingRow[] = []
  let sawTableLine = false
  let expectSeparator = false
  let ok = true
  let reason: string | undefined
  const markUnknown = (why: string): void => {
    ok = false
    reason ??= why
  }
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    if (!trimmed.startsWith('|')) {
      markUnknown('非表格行')
      continue
    }
    sawTableLine = true
    const cells = cellsOf(line)
    if (isSeparatorRow(cells)) {
      if (!header) continue
      if (expectSeparator) {
        if (cells.length !== header.length) markUnknown('分隔行宽度与表头不一致')
        expectSeparator = false
      } else {
        markUnknown('数据区出现额外分隔行')
      }
      continue
    }
    if (!header) {
      const mapped = cells.map((cell) => BINDING_COLUMNS[cell.toLowerCase().replace(/\s+/g, '_')])
      if (mapped.includes('sessionId')) {
        const seenColumns = new Set<keyof BindingRow>()
        let duplicateColumn = false
        for (const column of mapped) {
          if (!column) continue
          if (seenColumns.has(column)) duplicateColumn = true
          seenColumns.add(column)
        }
        if (duplicateColumn) markUnknown('表头存在重复或歧义列名')
        header = mapped as (keyof BindingRow)[]
        expectSeparator = true
      } else {
        markUnknown('表头缺少 session_id')
      }
      continue
    }
    if (expectSeparator) {
      markUnknown('表头后缺少分隔行')
      expectSeparator = false
    }
    const mappedRow = cells.map((cell) => BINDING_COLUMNS[cell.toLowerCase().replace(/\s+/g, '_')])
    if (mappedRow.includes('sessionId') && mappedRow.filter(Boolean).length >= 2) {
      markUnknown('数据区出现第二个表头')
    }
    if (cells.length !== header.length) markUnknown('行宽与表头不一致')
    const row: Partial<Record<keyof BindingRow, string>> = {}
    cells.forEach((cell, index) => {
      const column = header?.[index]
      if (column && cell.length > 0 && cell !== '-') row[column] = cell
    })
    const sessionId = row.sessionId
    if (!sessionId) {
      // A table row with no session id is skipped by the tolerant path; a checked path must not
      // mistake that for an empty file.
      markUnknown('绑定行缺少 session_id')
      continue
    }
    const focus = parseFocus(row.isActiveFocus)
    const status = normalizeBindingStatus(row.status)
    rows.push({
      sessionId,
      ...(status ? { status } : {}),
      ...(row.targetAddress ? { targetAddress: row.targetAddress } : {}),
      ...(row.targetChatId ? { targetChatId: row.targetChatId } : {}),
      ...(row.targetBot ? { targetBot: row.targetBot } : {}),
      ...(row.roleTopic ? { roleTopic: row.roleTopic } : {}),
      ...(row.currentAction ? { currentAction: row.currentAction } : {}),
      ...(row.updatedAt ? { updatedAt: row.updatedAt } : {}),
      ...(row.subject ? { subject: row.subject } : {}),
      ...(row.note ? { note: row.note } : {}),
      ...(focus !== undefined ? { isActiveFocus: focus } : {}),
    })
  }
  if (expectSeparator) markUnknown('表头后缺少分隔行')
  if (!header && sawTableLine) markUnknown('缺少表头')
  return { ok, rows, ...(reason ? { reason } : {}) }
}

export function parseBindingTable(markdown: string): BindingRow[] {
  return parseBindingTableResult(markdown).rows
}

type BindingsReadResult = { ok: boolean; rows: BindingRow[] }

export function createOrcaCli(options: OrcaCliOptions = {}): OrcaCli {
  const execFile = options.execFile ?? createExecFile(options.platform, options.env)
  const binary = resolveOrcaBinary({
    orcaCli: options.orcaCli,
    env: options.env,
    platform: options.platform,
    exists: options.exists,
    isExecutable: options.isExecutable,
    warn: options.onLog ?? ((message) => console.warn(message)),
  })
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const warn = options.onWarning ?? (() => {})
  /** Raw CLI diagnostics: `orca.log` only, never the board. */
  const log = options.onLog ?? (() => {})
  /** Bound every child process; an interactive click jumps ahead of background polling. */
  const limiter = new ConcurrencyLimiter(options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT_CLI)
  /** The last `bot list` failure, cleared by the next success (see `OrcaCli.lastError`). */
  let lastError: string | null = null
  /** Bot ids whose last `bot item list` did not parse or exited non-zero (see `botItemsFailedBots`). */
  const botItemsFailed = new Set<string>()
  /**
   * Parsed `session-bindings.md` keyed by path + mtime + size: the 15s poll reads this file every
   * round, and an unchanged file never needs to be re-read or re-parsed.
   */
  let bindingsCache: { path: string; mtimeMs: number; size: number; rows: BindingRow[]; ok: boolean } | null = null
  const readBindingsResult = async (path: string): Promise<BindingsReadResult> => {
    try {
      // A `stat` first keeps a huge or special file from being read at all, and lets an unchanged
      // file reuse the parsed rows without touching disk.
      const info = await stat(path)
      if (!info.isFile() || info.size > MAX_BINDING_FILE_BYTES) {
        bindingsCache = null
        return { ok: false, rows: [] }
      }
      if (
        bindingsCache &&
        bindingsCache.path === path &&
        bindingsCache.mtimeMs === info.mtimeMs &&
        bindingsCache.size === info.size
      ) {
        // Hand out shallow copies, so a caller mutating a row never poisons the cache. `ok` keeps the
        // checked caller's "valid empty" vs "parse unknown" distinction across cache hits.
        return { ok: bindingsCache.ok, rows: bindingsCache.rows.map((row) => ({ ...row })) }
      }
      const text = await readFile(path, 'utf8')
      if (Buffer.byteLength(text, 'utf8') > MAX_BINDING_FILE_BYTES) {
        bindingsCache = null
        return { ok: false, rows: [] }
      }
      const parsed = parseBindingTableResult(text)
      bindingsCache = { path, mtimeMs: info.mtimeMs, size: info.size, rows: parsed.rows, ok: parsed.ok }
      return { ok: parsed.ok, rows: parsed.rows.map((row) => ({ ...row })) }
    } catch {
      bindingsCache = null
      return { ok: false, rows: [] }
    }
  }
  /** The last outcome of each read-only probe (see `OrcaCli.probeFailures`). */
  const probeFailed = { workerList: false, inbox: false, worktreePs: false }
  /** Cached after the first「unknown command」answer: an older Orca has no `bot chats close`. */
  let closeChatsSupported = true

  const run = async (
    args: string[],
    timeout = timeoutMs,
    priority: CliPriority = 'background',
    maxBuffer = MAX_OUTPUT_BYTES,
  ): Promise<ExecFileResult> =>
    limiter.run(priority, async () => {
      try {
        return await execFile(binary, args, { timeoutMs: timeout, maxBuffer })
      } catch (error) {
        const failure = error as { killed?: boolean; code?: unknown; stderr?: string; message?: string }
        const errorCode = failure?.code
        const timedOut = Boolean(
          (failure?.killed === true && errorCode !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') || errorCode === 'ETIMEDOUT',
        )
        const rawStderr = typeof failure?.stderr === 'string' ? failure.stderr : ''
        const message = typeof failure?.message === 'string' ? failure.message : String(error)
        const detail = timedOut && rawStderr.trim().length === 0 ? 'orca 命令超时（timed out）' : rawStderr || message
        return { stdout: '', stderr: detail, code: 1, ...(timedOut ? { timedOut: true } : {}) }
      }
    })

  type JsonRunResult = { ok: true; value: unknown } | { ok: false }
  const runJsonChecked = async (
    args: string[],
    label: string,
    priority: CliPriority = 'background',
  ): Promise<JsonRunResult> => {
    const result = await run(args, timeoutMs, priority)
    if (result.code !== 0) {
      warn(`${label} 失败：${result.timedOut ? '命令超时（timed out）' : result.stderr.trim().slice(0, 300) || `退出码 ${result.code}`}`)
      return { ok: false }
    }
    const value = unwrap(result.stdout)
    if (value === null) {
      warn(`${label} 没有返回可解析的 JSON`)
      return { ok: false }
    }
    return { ok: true, value }
  }
  const runJson = async (args: string[], label: string, priority: CliPriority = 'background'): Promise<unknown> => {
    const result = await runJsonChecked(args, label, priority)
    return result.ok ? result.value : null
  }

  /**
   * Probed once per CLI instance (same binary for the process lifetime): whether `orca agent send`
   * knows `--text-file`. Unknown/failed help output keeps the legacy try-then-fallback path.
   */
  type AgentSendTextFileSupport = 'supported' | 'unsupported' | 'unknown'
  // Scoped to this CLI instance (one resolved executable + one injected runner). The in-flight
  // promise is shared by concurrent first sends so `--help` is spawned once, not once per caller.
  let agentSendTextFileProbe: Promise<AgentSendTextFileSupport> | null = null
  const probeAgentSendTextFile = (): Promise<AgentSendTextFileSupport> => {
    if (agentSendTextFileProbe) return agentSendTextFileProbe
    agentSendTextFileProbe = (async (): Promise<AgentSendTextFileSupport> => {
      try {
        const result = await run(['agent', 'send', '--help'], 5_000, 'background', 1024 * 1024)
        const help = result.code === 0 ? result.stdout.trim() : ''
        if (help.length === 0) return 'unknown'
        if (help.includes('--text-file')) return 'supported'
        if (/usage:\s*orca\s+agent\s+send/i.test(help) || /\boptions:/i.test(help)) return 'unsupported'
        return 'unknown'
      } catch {
        return 'unknown'
      }
    })()
    return agentSendTextFileProbe
  }

  /**
   * Reads every page of a `bot item list` probe. A failed / unparsable page, a repeated cursor or
   * exhausting the page cap is `{ ok: false, unknown: true }`; callers must never read that as 0.
   */
  const fetchAllBotItems = async (
    botId: string,
    extraArgs: string[],
    label: string,
  ): Promise<{ ok: boolean; items: RawItem[]; unknown: boolean }> => {
    const items: RawItem[] = []
    const seenCursors = new Set<string>()
    let cursor: string | null = null
    for (let page = 0; page < BOT_ITEMS_MAX_PAGES; page += 1) {
      const args = [
        'bot',
        'item',
        'list',
        '--bot',
        botId,
        ...extraArgs,
        ...(cursor ? ['--cursor', cursor] : []),
        '--json',
      ]
      const value = await runJson(args, label)
      const record = recordOf(value)
      const rows = record?.items
      if (value === null || !Array.isArray(rows)) {
        return { ok: false, items, unknown: true }
      }
      for (const row of rows) {
        if (row && typeof row === 'object') items.push(row as RawItem)
      }
      const rawNext = record?.nextCursor ?? record?.next_cursor
      const next = typeof rawNext === 'string' && rawNext.trim().length > 0 ? rawNext.trim() : null
      if (!next) return { ok: true, items, unknown: false }
      if (seenCursors.has(next)) return { ok: false, items, unknown: true }
      seenCursors.add(next)
      if (page === BOT_ITEMS_MAX_PAGES - 1) return { ok: false, items, unknown: true }
      cursor = next
    }
    return { ok: false, items, unknown: true }
  }

  const fetchBotChatsChecked = async (
    botId: string,
    options?: { all?: boolean },
  ): Promise<{ ok: true; chats: RawChat[] } | { ok: false; error: string }> => {
    const all = options?.all ?? true
    const result = await runJsonChecked(
      ['bot', 'chats', '--bot', botId, ...(all ? ['--all'] : []), '--json'],
      'orca bot chats',
    )
    if (!result.ok) return { ok: false, error: 'query_failed' }
    const record = recordOf(result.value)
    const rows = record?.chats
    if (!record || !Array.isArray(rows)) {
      warn('orca bot chats 没有返回可解析的 chats 数组')
      return { ok: false, error: 'query_failed' }
    }
    for (const row of rows) {
      const candidate = recordOf(row)
      if (!candidate || typeof candidate.id !== 'string' || candidate.id.trim().length === 0) {
        warn('orca bot chats 返回了缺少 id 的会话行')
        return { ok: false, error: 'query_failed' }
      }
    }
    return { ok: true, chats: rows as RawChat[] }
  }

  return {
    binaryPath() {
      return binary
    },
    lastError() {
      return lastError
    },
    botItemsFailedBots() {
      return new Set(botItemsFailed)
    },
    probeFailures() {
      return {
        workerList: probeFailed.workerList,
        inbox: probeFailed.inbox,
        worktreePs: probeFailed.worktreePs,
        botList: lastError !== null,
        botItemsBots: [...botItemsFailed],
      }
    },
    async botListChecked() {
      const result = await run(['bot', 'list', '--json'])
      if (result.code !== 0) {
        lastError = describeCliFailure(binary, result)
        warn(`orca bot list 失败：${result.stderr.trim().slice(0, 300) || `退出码 ${result.code}`}`)
        return { ok: false as const, error: 'bot_list_failed' }
      }
      const value = unwrap(result.stdout)
      const record = recordOf(value)
      const rows = record ? record.bots : undefined
      const validRows =
        Array.isArray(rows) &&
        rows.every((row) => {
          const candidate = recordOf(row)
          return (
            candidate !== null &&
            typeof candidate.id === 'string' &&
            candidate.id.trim().length > 0 &&
            typeof candidate.name === 'string'
          )
        })
      if (!validRows) {
        lastError = 'orca bot list 返回了无法识别的 Bot 清单格式'
        warn('orca bot list 没有返回有效的 bots 数组')
        return { ok: false as const, error: 'bot_list_malformed' }
      }
      lastError = null
      return { ok: true as const, bots: rows as RawBot[] }
    },
    async botList() {
      const result = await run(['bot', 'list', '--json'])
      if (result.code !== 0) {
        lastError = describeCliFailure(binary, result)
        warn(`orca bot list 失败：${result.stderr.trim().slice(0, 300) || `退出码 ${result.code}`}`)
        return []
      }
      const value = unwrap(result.stdout)
      if (value === null) {
        lastError = `orca bot list 没有返回可解析的 JSON（尝试路径：${binary}）。请在 Task Flow 设置的「orca 命令路径」里确认本机 orca 路径，或运行 orca bot list 检查输出。`
        warn('orca bot list 没有返回可解析的 JSON')
        return []
      }
      lastError = null
      return listOf<RawBot>(value, 'bots')
    },
    async repoList() {
      const value = await runJson(['repo', 'list', '--json'], 'orca repo list')
      if (!value || typeof value !== 'object') return null
      const rows = (value as Record<string, unknown>).repos
      if (!Array.isArray(rows)) return null
      return rows.filter((row) => row && typeof row === 'object') as RawRepo[]
    },
    async botChatsChecked(botId, options) {
      return fetchBotChatsChecked(botId, options)
    },
    async botChats(botId, options) {
      const result = await fetchBotChatsChecked(botId, options)
      return result.ok ? result.chats : []
    },
    closeChatsSupported() {
      return closeChatsSupported
    },
    async closeChats(botId, chatIds, closeOptions) {
      const ids = [...new Set(chatIds.map((id) => id.trim()).filter((id) => id.length > 0))]
      if (!closeChatsSupported) {
        return { ok: false, supported: false, chats: [], error: 'unsupported' }
      }
      if (ids.length === 0) return { ok: true, supported: true, chats: [] }
      const priority = closeOptions?.priority ?? 'interactive'
      const chats: CloseChatOutcome[] = []
      for (let offset = 0; offset < ids.length; offset += CLOSE_CHATS_BATCH_SIZE) {
        const batch = ids.slice(offset, offset + CLOSE_CHATS_BATCH_SIZE)
        const result = await run(
          ['bot', 'chats', 'close', ...batch, '--bot', botId, '--json'],
          timeoutMs,
          priority,
        )
        const envelope = closeEnvelope(result.stdout)
        // Unsupported: still keyed on a failed answer that names the missing subcommand, and still
        // caches degraded mode so no later call spawns again.
        if (isUnsupportedCloseChatsAnswer(result)) {
          closeChatsSupported = false
          if (result.stderr.trim()) log(`orca bot chats close 不支持：${result.stderr.trim().slice(0, 300)}`)
          return { ok: false, supported: false, chats: [], error: 'unsupported' }
        }
        // A real failure is an explicit `ok:false`, or a non-zero exit whose envelope still carries an
        // `error` (even when it omits `ok:false`), or an unparsable envelope on a non-zero exit.
        // `bot chats close` exits 1 whenever ANY chat in the batch was refused, yet still prints a
        // parseable `{ ok: true, result: { chats: [...] } }` carrying every closed / already-closed /
        // refused row. That normal answer must never discard the whole batch.
        const explicitFailure =
          envelope?.ok === false ||
          (result.code !== 0 && envelope?.ok !== true && Boolean(envelope?.error))
        const unparsableFailure = envelope === null && result.code !== 0
        if (explicitFailure || unparsableFailure) {
          // stderr is diagnostics only, never user-facing text: log it to orca.log, never onWarning.
          if (result.stderr.trim()) log(`orca bot chats close 失败：${result.stderr.trim().slice(0, 300)}`)
          return { ok: false, supported: true, chats, error: describeCloseChatsFailure(envelope, result) }
        }
        const payload = recordOf(envelope?.result) ?? recordOf(envelope)
        const rows = payload?.chats
        if (!Array.isArray(rows)) {
          if (result.stderr.trim()) {
            log(`orca bot chats close 没有返回可解析的 chats 数组：${result.stderr.trim().slice(0, 300)}`)
          }
          return { ok: false, supported: true, chats, error: 'Orca 未返回可解析的关闭结果' }
        }
        for (const row of rows) {
          const outcome = parseCloseChatOutcome(row)
          if (outcome) chats.push(outcome)
        }
      }
      return { ok: true, supported: true, chats }
    },
    async botItems(botId, options) {
      const all = options?.all ?? true
      const result = await fetchAllBotItems(
        botId,
        all ? ['--all'] : [],
        'orca bot item list',
      )
      // A failed page or malformed payload is remembered as a failure so a caller never reads the
      // resulting empty list as「这个 Bot 确实 0 个 Item」and wrongly settles a chat that still has open ones.
      if (!result.ok) {
        botItemsFailed.add(botId)
        return []
      }
      botItemsFailed.delete(botId)
      return result.items
    },
    async botItemsForChat(botId, chatId) {
      const targetChatId = String(chatId ?? '').trim()
      if (targetChatId.length === 0) return { ok: false, items: [], unknown: true }
      return fetchAllBotItems(botId, ['--chat', targetChatId], 'orca bot item list')
    },
    async botWork(botId) {
      return listOf<RawWork>(
        await runJson(['bot', 'work', 'list', '--bot', botId, '--json'], 'orca bot work list'),
        'items',
      )
    },
    async worktreePs(limit, worktreeOptions) {
      const args = ['worktree', 'ps', '--limit', String(limit)]
      if (worktreeOptions?.agentWait === true) args.push('--agent-wait')
      args.push('--json')
      const value = await runJson(args, 'orca worktree ps')
      const record = recordOf(value)
      const rows = rowsOf<RawWorktree>(value, 'worktrees')
      probeFailed.worktreePs = rows === null
      const result = (rows ?? []) as RawWorktreePsResult
      if (rows !== null && typeof record?.truncated === 'boolean') {
        Object.defineProperty(result, 'truncated', {
          value: record.truncated,
          enumerable: false,
          configurable: true,
        })
      }
      return result
    },
    async orchestrationInbox(limit) {
      // Rows pass through whole: `run_id` and `payload` (the worker_done receipt) must survive.
      const rows = rowsOf<RawInboxMessage>(
        await runJson(
          ['orchestration', 'inbox', '--limit', String(limit), '--full', '--json'],
          'orca orchestration inbox',
        ),
        'messages',
      )
      probeFailed.inbox = rows === null
      return rows ?? []
    },
    async orchestrationInboxForChat(chatId, limit = 50) {
      const bare = String(chatId ?? '')
        .trim()
        .replace(/^(?:orca_session_id:|session:|chat:)/i, '')
      if (bare.length === 0) return { ok: false, messages: [], unknown: true }
      const rows = rowsOf<RawInboxMessage>(
        await runJson(
          [
            'orchestration',
            'inbox',
            '--terminal',
            `orca_session_id:${bare}`,
            '--limit',
            String(limit),
            '--full',
            '--json',
          ],
          'orca orchestration inbox',
        ),
        'messages',
      )
      if (rows === null) return { ok: false, messages: [], unknown: true }
      return { ok: true, messages: rows, unknown: false }
    },
    async orchestrationWorkerList() {
      const rows = rowsOf<unknown>(
        await runJson(
          ['orchestration', 'worker-list', '--full', '--json'],
          'orca orchestration worker-list',
        ),
        'workers',
      )
      probeFailed.workerList = rows === null
      return (rows ?? []).map(workerOf).filter((worker): worker is RawWorker => worker !== null)
    },
    async orchestrationWorkerShow(dispatchId) {
      // A dispatch an old item links to may legitimately be gone; the graph then keeps that worker
      // with the chat that sent it, so a missing detail is not worth a warning on every refresh.
      const result = await run([
        'orchestration',
        'worker-show',
        '--dispatch',
        dispatchId,
        '--full',
        '--json',
      ])
      if (result.code !== 0) return null
      const value = unwrap(result.stdout)
      return value && typeof value === 'object' ? (value as RawWorkerShow) : null
    },
    async orchestrationDispatchShow(taskId) {
      // A shorter timeout than the other probes: this only supplements an active worker's ownership,
      // so a hung CLI must never hold a whole board refresh hostage.
      const task = String(taskId ?? '').trim()
      if (task.length === 0) return { ok: false, creatorOrcaSessionId: null, dispatchId: null }
      const result = await run(
        ['orchestration', 'dispatch-show', '--task', task, '--json'],
        DISPATCH_SHOW_TIMEOUT_MS,
      )
      if (result.code !== 0) return { ok: false, creatorOrcaSessionId: null, dispatchId: null }
      const value = unwrap(result.stdout)
      if (value === null) return { ok: false, creatorOrcaSessionId: null, dispatchId: null }
      // The payload may sit inside `dispatch` or be the dispatch itself; read both spellings Orca uses.
      const record = recordOf(value)
      const dispatch = recordOf(record?.dispatch) ?? record
      const creator =
        stringOf(dispatch?.creator_orca_session_id) ?? stringOf(dispatch?.creatorOrcaSessionId)
      const dispatchId =
        stringOf(dispatch?.id) ?? stringOf(dispatch?.dispatchId) ?? stringOf(dispatch?.dispatch_id)
      return {
        ok: true,
        creatorOrcaSessionId: creator?.trim() ?? null,
        dispatchId: dispatchId?.trim() ?? null,
      }
    },
    async orchestrationDeny(input) {
      const dispatchId = String(input?.dispatchId ?? '').trim()
      const promptId = String(input?.promptId ?? '').trim()
      const reason = String(input?.reason ?? '').trim()
      if (dispatchId.length === 0 || promptId.length === 0 || reason.length === 0) {
        return { ok: false, error: '缺少 dispatchId / promptId / reason' }
      }
      const result = await run(
        [
          'orchestration',
          'deny',
          '--dispatch',
          dispatchId,
          '--prompt',
          promptId,
          '--reason',
          reason,
          '--json',
        ],
        timeoutMs,
        'interactive',
      )
      const envelope = closeEnvelope(result.stdout)
      if (result.code !== 0 || envelope?.ok === false) {
        return { ok: false, ...structuredFailureOf(result) }
      }
      if (!envelope) {
        return { ok: false, error: 'orca orchestration deny 没有返回可解析的确认回执' }
      }
      const payload = recordOf(envelope.result)
      if (payload === null || Object.keys(payload).length === 0) {
        return { ok: false, error: 'orca orchestration deny 没有返回确认信息，拒绝按成功处理' }
      }
      const denied = payload.denied
      const status = typeof payload.status === 'string' ? payload.status.trim().toLowerCase() : ''
      const decision = typeof payload.decision === 'string' ? payload.decision.trim().toLowerCase() : ''
      const hasNegative =
        denied === false ||
        payload.ok === false ||
        payload.accepted === false ||
        decision === 'allow' ||
        decision === 'allowed' ||
        status === 'failed' ||
        status === 'rejected' ||
        status === 'error' ||
        status === 'allowed'
      const hasAffirmative =
        denied === true ||
        payload.ok === true ||
        payload.accepted === true ||
        decision === 'deny' ||
        decision === 'denied' ||
        status === 'denied' ||
        status === 'accepted' ||
        status === 'ok'
      if (hasNegative || !hasAffirmative) {
        return { ok: false, error: 'orca orchestration deny 没有明确肯定确认，拒绝按成功处理' }
      }
      return { ok: true, result: payload }
    },
    async orchestrationRequestShow(requestId) {
      const request = String(requestId ?? '').trim()
      if (request.length === 0) {
        return { ok: false, requestId: null, state: null, interpretation: null, error: '缺少请求 id' }
      }
      const result = await run(
        ['orchestration', 'request-show', '--request', request, '--json', '--full'],
        timeoutMs,
        'background',
      )
      const envelope = closeEnvelope(result.stdout)
      if (result.code !== 0 || envelope?.ok === false) {
        return { ok: false, requestId: request, state: null, interpretation: null, ...structuredFailureOf(result) }
      }
      const payload = recordOf(envelope?.result) ?? recordOf(envelope)
      if (!payload) {
        return {
          ok: false,
          requestId: request,
          state: null,
          interpretation: null,
          error: 'orca orchestration request-show 没有返回可解析的 JSON',
        }
      }
      const state = stringOf(payload.state)
      const receiptRequestId = stringOf(payload.requestId)
      // Only a completed receipt for this exact request may name the created chat. A pending receipt
      // proves the mutation is still in flight; the request params object is input, never a target.
      const chatIdFrom = (value: unknown): string => {
        const direct = chatIdOf(value)
        if (direct) return direct
        if (!value || typeof value !== 'object') return ''
        const record = value as Record<string, unknown>
        return chatIdOf(record.result) || chatIdOf(record.data) || chatIdOf(record.response)
      }
      const rawChatId =
        state?.toLowerCase() === 'completed' && receiptRequestId === request
          ? chatIdFrom(payload) ||
            chatIdFrom(payload.receipt) ||
            chatIdFrom(payload.result) ||
            chatIdFrom(payload.response)
          : ''
      return {
        ok: true,
        requestId: receiptRequestId ?? request,
        state,
        interpretation: stringOf(payload.interpretation),
        ...(rawChatId ? { chatId: rawChatId } : {}),
      }
    },
    async agentList(agentOptions) {
      const state = typeof agentOptions?.state === 'string' ? agentOptions.state.trim() : ''
      const args = ['agent', 'list']
      if (state.length > 0) {
        if (hasCommandControlChars(state) || state.startsWith('-')) {
          warn('orca agent list 的 state 参数无效')
          return []
        }
        args.push('--state', state)
      }
      args.push('--json')
      const listed = await runJsonChecked(args, 'orca agent list')
      if (!listed.ok || !Array.isArray((listed.value as { agents?: unknown })?.agents)) {
        throw new Error('orca agent list 失败')
      }
      return listOf<RawAgent>(listed.value, 'agents')
    },
    async agentRead(chatId, limit = 50) {
      const rawId = (chatId ?? '').trim()
      if (rawId.length === 0) {
        return { ok: false, entries: [], limited: false, state: null, error: '缺少会话 id' }
      }
      const bare = rawId.replace(/^orca_session_id:/i, '')
      if (!/^[A-Za-z0-9._-]{4,128}$/.test(bare)) {
        return { ok: false, entries: [], limited: false, state: null, error: '会话 id 格式无效' }
      }
      const parsedLimit = Number.isFinite(limit) ? Math.trunc(limit) : 50
      const safeLimit = Math.max(1, Math.min(100, parsedLimit))
      const result = await run(
        ['agent', 'read', `orca_session_id:${bare}`, '--limit', String(safeLimit), '--json'],
        10_000,
        'interactive',
        4 * 1024 * 1024,
      )
      const envelope = closeEnvelope(result.stdout)
      if (result.code !== 0 || !envelope || envelope.ok === false) {
        const failure = structuredFailureOf(
          result,
          result.code === 0 ? 'orca agent read 没有返回可解析的 JSON' : undefined,
        )
        return {
          ok: false,
          entries: [],
          limited: false,
          state: null,
          ...failure,
        }
      }
      const payload = recordOf(envelope.result) ?? recordOf(envelope)
      const entries = Array.isArray(payload?.entries)
        ? payload.entries.filter((entry) => entry && typeof entry === 'object')
        : []
      return {
        ok: true,
        entries,
        limited: payload?.limited === true,
        state: stringOf(payload?.state),
      }
    },
    async agentSend(chatId, text, sendOptions) {
      const rawId = (chatId ?? '').trim()
      if (rawId.length === 0) {
        return { ok: false, requestId: null, delivery: null, error: '缺少会话 id' }
      }
      const bare = rawId.replace(/^orca_session_id:/i, '')
      if (!/^[A-Za-z0-9._-]{4,128}$/.test(bare)) {
        return { ok: false, requestId: null, delivery: null, error: '会话 id 格式无效' }
      }
      let dir: string | null = null
      try {
        const baseArgs = ['agent', 'send', `orca_session_id:${bare}`, ...(sendOptions?.now === true ? ['--now'] : [])]
        const support = await probeAgentSendTextFile()
        let result: ExecFileResult
        let envelope: CloseChatsEnvelope | null
        if (support === 'unsupported') {
          // The probed CLI only accepts `--text`; use the single `--text=<value>` form so a message
          // starting with `-` cannot be parsed as another flag.
          result = await run([...baseArgs, `--text=${text}`, '--json'], 15_000, 'interactive', 4 * 1024 * 1024)
          envelope = closeEnvelope(result.stdout)
        } else {
          dir = await mkdtemp(join(options.tmpDir ?? tmpdir(), 'task-flow-send-'))
          const textPath = join(dir, 'message.txt')
          await writeFile(textPath, text, { encoding: 'utf8', mode: 0o600 })
          result = await run(
            [...baseArgs, '--text-file', textPath, '--json'],
            15_000,
            'interactive',
            4 * 1024 * 1024,
          )
          envelope = closeEnvelope(result.stdout)
          const firstErrorText = `${typeof envelope?.error?.message === 'string' ? envelope.error.message : ''}\n${result.stderr}`.toLowerCase()
          if (result.code !== 0 && /unknown flag[^\n]*--text-file/.test(firstErrorText)) {
            agentSendTextFileProbe = Promise.resolve('unsupported')
            result = await run([...baseArgs, `--text=${text}`, '--json'], 15_000, 'interactive', 4 * 1024 * 1024)
            envelope = closeEnvelope(result.stdout)
          }
        }
        if (result.code !== 0 || envelope?.ok === false) {
          const failure = structuredFailureOf(result)
          return { ok: false, requestId: null, delivery: null, ...failure }
        }
        const payload = recordOf(envelope?.result) ?? recordOf(envelope)
        if (payload?.status === 'refused') {
          return {
            ok: false,
            requestId: null,
            delivery: null,
            error: stringOf(payload.message) ?? '消息被会话拒绝',
          }
        }
        const receipt = recordOf(payload?.receipt)
        return {
          ok: true,
          requestId: stringOf(payload?.requestId) ?? stringOf(receipt?.requestId),
          delivery: stringOf(payload?.delivery) ?? stringOf(receipt?.delivery),
        }
      } catch (error) {
        return {
          ok: false,
          requestId: null,
          delivery: null,
          error: error instanceof Error ? error.message : String(error),
        }
      } finally {
        if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    },
    async agentWait(requestId, waitOptions) {
      const request = String(requestId ?? '').trim()
      if (request.length === 0) {
        return { ok: false, requestId: null, status: null, outcome: null, reason: null, error: '缺少请求 id' }
      }
      const args = ['agent', 'wait', request]
      const requested = waitOptions?.timeout
      let waitSeconds = AGENT_WAIT_DEFAULT_SECONDS
      if (typeof requested === 'number' && Number.isFinite(requested)) {
        waitSeconds = Math.max(1, Math.min(AGENT_WAIT_MAX_SECONDS, Math.trunc(requested)))
        args.push('--timeout', String(waitSeconds))
      }
      args.push('--json')
      const waitTimeoutMs = (waitSeconds + AGENT_WAIT_TIMEOUT_MARGIN_SECONDS) * 1000
      const result = await run(args, waitTimeoutMs, 'interactive', 4 * 1024 * 1024)
      const envelope = closeEnvelope(result.stdout)
      const payload =
        envelope?.ok !== false ? recordOf(envelope?.result) ?? recordOf(envelope) : null
      if (payload) {
        const parsed = {
          requestId: stringOf(payload.requestId) ?? request,
          status: stringOf(payload.status),
          outcome: stringOf(payload.outcome),
          reason: stringOf(payload.reason),
          ...(stringOf(payload.stage) !== null ? { stage: stringOf(payload.stage) } : {}),
          ...(stringOf(payload.blockedOn) !== null ? { blockedOn: stringOf(payload.blockedOn) } : {}),
        }
        if (result.code === 0) return { ok: true, ...parsed }
        return {
          ok: false,
          ...parsed,
          ...structuredFailureOf(result, `agent wait 退出码 ${result.code}`),
        }
      }
      return {
        ok: false,
        requestId: request,
        status: null,
        outcome: null,
        reason: null,
        ...structuredFailureOf(result),
      }
    },
    async agentInstalled() {
      const value = await runJson(['agent', 'installed', '--json'], 'orca agent installed')
      if (value === null) return null
      const rows = rowsOf<RawInstalledAgent>(value, 'agents')
      if (rows === null) return null
      return rows
        .map((row) => ({
          id: stringOf((row as Record<string, unknown>).id) ?? '',
          name: stringOf((row as Record<string, unknown>).name) ?? null,
          // Keep Orca's own「default agent」flag: the worker-route probe needs the confirmed default
          // id for its third-level fallback, and dropping it here would leave that fallback blind.
          default: (row as Record<string, unknown>).default === true,
        }))
        .filter((row) => row.id.length > 0)
    },
    async agentInstalledProbe() {
      const result = await run(['agent', 'installed', '--json'], AGENT_INSTALLED_TIMEOUT_MS, 'background', 4 * 1024 * 1024)
      if (result.timedOut) return { ok: false, error: 'timeout' as const }
      if (result.code !== 0) {
        // A closed code only: stderr (which can carry a path / private marker) never reaches
        // `onWarning`, `onLog` or the caller — this is the whole point of the probe-only seam.
        const missing = /ENOENT|not found|no such file|不是内部或外部命令|系统找不到/i.test(result.stderr)
        const error = missing ? ('cli_missing' as const) : ('unknown' as const)
        log(`worker-routes installed 探针失败：${error}`)
        return { ok: false, error }
      }
      const value = unwrap(result.stdout)
      if (value === null) {
        log('worker-routes installed 探针返回无法解析')
        return { ok: false, error: 'parse_error' as const }
      }
      const rows = rowsOf<RawInstalledAgent>(value, 'agents')
      if (rows === null) {
        log('worker-routes installed 探针缺少 agents 数组')
        return { ok: false, error: 'parse_error' as const }
      }
      const agents = rows
        .map((row) => ({
          id: stringOf((row as Record<string, unknown>).id) ?? '',
          name: stringOf((row as Record<string, unknown>).name) ?? null,
          default: (row as Record<string, unknown>).default === true,
        }))
        .filter((row) => row.id.length > 0)
      return { ok: true, agents }
    },
    async agentModels(input) {
      const agent = typeof input?.agent === 'string' ? input.agent.trim() : ''
      // Only one non-flag, control-char-free token leaves here: `execFile` already avoids a shell, and
      // refusing a leading `-` stops a hostile id/selector from being parsed as another option.
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(agent)) {
        return { ok: false, agent, error: 'unknown' as const }
      }
      const worktreeProvided = typeof input?.worktree === 'string'
      if (worktreeProvided && validateWorkerRouteWorktree(input.worktree) !== null) {
        return { ok: false, agent, error: 'unknown' as const }
      }
      const worktree = worktreeProvided ? input.worktree! : ''
      const args = ['agent', 'models', '--agent', agent]
      if (worktree.length > 0) args.push('--worktree', worktree)
      args.push('--json')
      const result = await run(args, AGENT_MODELS_TIMEOUT_MS, 'interactive', 4 * 1024 * 1024)
      if (result.timedOut) return { ok: false, agent, error: 'timeout' as const }
      // Orca reports tool-level model constraints as a structured JSON error envelope on stdout even
      // when the exit code is non-zero. Preserve those two closed codes instead of collapsing them
      // into the generic「未验证」path; raw messages/stderr never leave this seam.
      const structured = parseCliErrorEnvelope(result.stdout)
      if (structured?.code === 'capability_unsupported' || structured?.code === 'agent_does_not_accept_model') {
        return { ok: false, agent, error: 'agent_does_not_accept_model' as const }
      }
      if (structured?.code === 'agent_unconfigured') {
        return { ok: false, agent, error: 'agent_unconfigured' as const }
      }
      if (result.code !== 0) {
        const detail = result.stderr.trim()
        const missing = /ENOENT|not found|no such file|不是内部或外部命令|系统找不到/i.test(detail)
        return { ok: false, agent, error: missing ? ('cli_missing' as const) : ('unknown' as const) }
      }
      const value = unwrap(result.stdout)
      if (value === null) return { ok: false, agent, error: 'parse_error' as const }
      const record = recordOf(value)
      const rows = record?.models
      // A readable body without a `models` array is a shape failure (this also covers an `ok:false`
      // envelope, which `unwrap` already collapsed to null above).
      if (!record || !Array.isArray(rows)) return { ok: false, agent, error: 'parse_error' as const }
      // Mirror the app's own「catalog usable」rule: an unknown origin, a listing still in progress, or
      // an explicit unavailability means the list is NOT trustworthy (未验证) — never an empty
      // success. A closed error lets the probe keep its last verified cache and mark it stale.
      if (
        record.origin === 'unknown' ||
        record.listingInProgress === true ||
        (record.unavailable !== undefined && record.unavailable !== null)
      ) {
        return { ok: false, agent, error: 'unknown' as const }
      }
      const models = rows
        .filter((row) => row && typeof row === 'object')
        .map((row) => {
          const item = row as Record<string, unknown>
          const effortsRaw = Array.isArray(item.efforts) ? item.efforts : null
          const explicitEffortsKnown =
            typeof item.effortsKnown === 'boolean' ? item.effortsKnown : undefined
          // An explicit `effortsKnown:false` wins even when the CLI still sent an `efforts` array:
          // the levels are not trustworthy, so we carry no invented list. When the flag is absent,
          // only the presence of the `efforts` array marks them known.
          const effortsKnown =
            explicitEffortsKnown !== undefined ? explicitEffortsKnown : effortsRaw !== null
          const parsedEfforts = (effortsRaw ?? [])
            .filter((entry) => entry && typeof entry === 'object')
            .map((entry) => {
              const effort = entry as Record<string, unknown>
              const effortValue = stringOf(effort.value) ?? ''
              const label = stringOf(effort.label)
              return { value: effortValue, ...(label ? { label } : {}) }
            })
            .filter((entry) => entry.value.length > 0)
          return {
            id: stringOf(item.id) ?? '',
            name: stringOf(item.label) ?? stringOf(item.name) ?? null,
            efforts: effortsKnown ? parsedEfforts : [],
            effortsKnown,
            ...(item.isDefault === true ? { isDefault: true } : {}),
          }
        })
        .filter((model) => model.id.length > 0)
      return {
        ok: true as const,
        agent,
        models,
        ...(record.modelsDifferByWorkspace === true ? { modelsDifferByWorkspace: true } : {}),
        ...(stringOf(record.origin) ? { origin: stringOf(record.origin) } : {}),
        ...(typeof record.fetchedAt === 'number' && Number.isFinite(record.fetchedAt)
          ? { fetchedAt: record.fetchedAt }
          : {}),
      }
    },
    async terminalListVisualLayouts() {
      // Fail-open: a host without the topology command (or a transient error) returns `null` — which a
      // caller must NOT read as an empty map — so the two-way link keeps its last state untouched.
      const value = await runJson(
        ['terminal', 'list', '--include-visual-layouts', '--json'],
        'orca terminal list --include-visual-layouts',
      )
      if (value === null) return null
      return {
        terminals: listOf(value, 'terminals'),
        visualLayouts: listOf(value, 'visualLayouts'),
      }
    },
    async gitProbe(path) {
      return limiter.run('background', () => probeGit(execFile, path, Math.min(timeoutMs, GIT_TIMEOUT_MS)))
    },
    async readBindings(path) {
      const result = await readBindingsResult(path)
      return result.rows
    },
    async readBindingsChecked(path) {
      return await readBindingsResult(path)
    },
    async stopWorker(dispatchId, mutationOptions) {
      assertWorkerPayloadSupported('worker-stop', mutationOptions)
      const args = ['orchestration', 'worker-stop', '--dispatch', dispatchId]
      if (mutationOptions?.requestId?.trim()) args.push('--retry-request', mutationOptions.requestId.trim())
      args.push('--json')
      const result = await run(args)
      if (result.code !== 0) {
        warn(`worker-stop ${dispatchId} 失败：${result.stderr.trim().slice(0, 200)}`)
      }
      return result.code === 0
    },
    async abandonWorker(dispatchId, mutationOptions) {
      assertWorkerPayloadSupported('worker-abandon', mutationOptions)
      const args = ['orchestration', 'worker-abandon', '--dispatch', dispatchId]
      if (mutationOptions?.requestId?.trim()) args.push('--retry-request', mutationOptions.requestId.trim())
      args.push('--json')
      const result = await run(args)
      if (result.code !== 0) {
        warn(`worker-abandon ${dispatchId} 失败：${result.stderr.trim().slice(0, 200)}`)
      }
      return result.code === 0
    },
    async releaseWorker(dispatchId, mutationOptions) {
      assertWorkerPayloadSupported('worker-release', mutationOptions)
      const args = ['orchestration', 'worker-release', '--dispatch', dispatchId]
      if (mutationOptions?.requestId?.trim()) args.push('--retry-request', mutationOptions.requestId.trim())
      args.push('--json')
      const result = await run(args)
      const payload = jsonPayload(result.stdout)
      const state = stringOf(payload?.state)
      const reason = stringOf(payload?.reason)
      const processAction = stringOf(payload?.processAction)
      const stderrSnippet = result.stderr.trim().slice(0, 300)
      // Released, pending and already-released are the outcomes that really released (or are on their
      // way). `retained` is Orca's settled「did not release」answer and exits 0, so it is `ok: false`.
      if (state === 'released' || state === 'already_released' || state === 'release_pending') {
        return { ok: true, state, reason, processAction }
      }
      if (state === 'retained') {
        return { ok: false, state: 'retained', reason, processAction }
      }
      if (state === 'release_unknown') {
        const error = stringOf(payload?.lastError) ?? (stderrSnippet.length > 0 ? stderrSnippet : null)
        warn(`worker-release ${dispatchId} 失败：${error ?? '释放结果未知'}`)
        return { ok: false, state: 'release_unknown', reason, processAction, error }
      }
      if (result.code === 0 && state === null) {
        // An older CLI prints no JSON for a release: its exit code is the whole answer.
        return { ok: true, state: 'released' }
      }
      const error = state
        ? `未知的释放状态：${state}`
        : structuredFailureOf(result).error
      warn(`worker-release ${dispatchId} 失败：${error}`)
      return { ok: false, state: 'error', error }
    },
    async sendHandoff(input) {
      assertPayloadCompatible(input.payload, {
        taskId: input.taskId,
        dispatchId: input.dispatchId,
        outcome: input.outcome,
      })
      const dir = await mkdtemp(join(options.tmpDir ?? tmpdir(), 'task-flow-body-'))
      const bodyPath = join(dir, 'body.md')
      try {
        // `sendHandoff` is the plugin identity (`plugin:task-flow`, no inbox): every handoff it sends
        // must tell the recipient not to `orca orchestration reply`, appended centrally and idempotently.
        const body =
          (input.type ?? 'handoff') === 'handoff' ? withNoReplyHint(input.body) : input.body
        await writeFile(bodyPath, body, { encoding: 'utf8', mode: 0o600 })
        const args = [
          'orchestration',
          'send',
          // A plugin worker has no terminal of its own, so Orca's CLI cannot infer the sender and
          // rejects the send with `no_active_sender_terminal`. The fixed plugin identity passes that
          // check, and every watchdog nudge, cleanup instruction and todo start sends through here.
          '--from',
          'plugin:task-flow',
          ...(input.chat ? ['--chat', input.chat] : []),
          '--to',
          `bot:${input.bot}`,
          '--type',
          input.type ?? 'handoff',
          '--subject',
          input.subject,
          '--body-file',
          bodyPath,
          ...(input.taskId?.trim() ? ['--task-id', input.taskId.trim()] : []),
          ...(input.dispatchId?.trim() ? ['--dispatch-id', input.dispatchId.trim()] : []),
          ...(input.outcome ? ['--outcome', input.outcome] : []),
          ...(input.requestId?.trim() ? ['--retry-request', input.requestId.trim()] : []),
          ...(input.payload !== undefined ? ['--payload', input.payload] : []),
          '--json',
        ]
        const result = await run(args, timeoutMs, 'interactive')
        if (result.code !== 0) {
          if (result.timedOut) {
            const message = 'orca orchestration send 超时（timed out），结果未知'
            warn(`orchestration send 失败：${message}`)
            return {
              ok: false,
              message,
              errorCode: 'timeout',
              errorObject: { code: 'timeout', message },
            }
          }
          const failure = structuredFailureOf(result)
          warn(`orchestration send 失败：${sanitizeCliFailureText(failure.error)}`)
          return {
            ok: false,
            message: failure.error,
            ...(failure.errorCode !== undefined ? { errorCode: failure.errorCode } : {}),
            ...(failure.errorObject !== undefined ? { errorObject: failure.errorObject } : {}),
          }
        }
        const value = unwrap(result.stdout)
        const successRecord =
          value && typeof value === 'object' && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : null
        const payloadRequestId =
          typeof successRecord?.requestId === 'string' ? successRecord.requestId.trim() : ''
        const payloadHostRequestId =
          typeof successRecord?.hostRequestId === 'string' ? successRecord.hostRequestId.trim() : ''
        const requestId = payloadRequestId || (input.requestId ?? '').trim()
        const hostRequestId = payloadHostRequestId || payloadRequestId
        const success = {
          ok: true,
          message: chatIdOf(value),
          ...(messageIdOf(value) ? { messageId: messageIdOf(value) } : {}),
          ...(requestId ? { requestId } : {}),
          ...(hostRequestId ? { hostRequestId } : {}),
        }
        return success as HandoffResult & { requestId?: string; hostRequestId?: string }
      } catch (error) {
        const message = sanitizeCliFailureText(error instanceof Error ? error.message : String(error))
        warn(`orchestration send 失败：${message}`)
        return { ok: false, message }
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    },
    async openChat(botId, chatId) {
      const args = ['bot', 'chats', 'open', chatId, '--focus', '--json']
      if (botId) args.push('--bot', botId)
      const result = await run(args, timeoutMs, 'interactive')
      if (result.code !== 0) {
        warn(`orca bot chats open ${chatId} 失败：${result.stderr.trim().slice(0, 200) || `退出码 ${result.code}`}`)
      }
      return result.code === 0
    },
    async switchTerminal(terminalId) {
      const result = await run(['terminal', 'switch', '--terminal', terminalId, '--json'], timeoutMs, 'interactive')
      if (result.code !== 0) {
        warn(`terminal switch ${terminalId} 失败：${result.stderr.trim().slice(0, 200)}`)
      }
      return result.code === 0
    },
    async openEditor(pluginKey, path) {
      const result = await run(['plugin', 'open', pluginKey, '--editor', path, '--json'], timeoutMs, 'interactive')
      if (result.code !== 0) {
        warn(`打开看板失败：${result.stderr.trim().slice(0, 300) || `退出码 ${result.code}`}`)
      }
      return result.code === 0
    },
  }
}

/** Drop any trailing separator (but never the filesystem root itself). */
function stripTrailingSep(target: string): string {
  return target.length > 1 ? target.replace(/[\\/]+$/, '') : target
}

/**
 * Realpath (falling back to `path.resolve`) with any trailing separator removed, so `/var` and
 * `/private/var`, or `.worktrees/x/` and `.worktrees/x`, compare equal. Only the probed root and the
 * registered worktree paths go through this — never an untracked entry, or a symlink pointing at a
 * nested worktree would resolve to it and be wrongly whitelisted.
 */
function normalizeWorktreePath(target: string): string {
  let resolved: string
  try {
    resolved = realpathSync(target)
  } catch {
    resolved = resolve(target)
  }
  return stripTrailingSep(resolved)
}

/** Windows paths compare case-insensitively; POSIX compares byte-for-byte. */
function worktreePathKey(target: string): string {
  return process.platform === 'win32' ? target.toLowerCase() : target
}

/**
 * The registered worktrees nested *inside* the probed root (`git worktree list --porcelain`), minus
 * the probed root itself. Only descendants matter: an untracked `.worktrees/<name>/` entry in the
 * root's status can only name a worktree that lives under the root, and an ancestor worktree (when
 * the probed path is itself a nested worktree) must never swallow its own untracked files.
 *
 * The output is blank-line-separated stanzas; a stanza carrying a `prunable` line names a worktree
 * whose directory was deleted without `git worktree prune`, so its old path may since have been
 * recreated as an ordinary directory — it is skipped rather than whitelisted. A failed command
 * degrades to an empty list, so untracked entries are then reported untouched.
 */
async function nestedRegisteredWorktrees(
  git: (args: string[]) => Promise<ExecFileResult>,
  normalizedRoot: string,
): Promise<string[]> {
  let listed: ExecFileResult
  try {
    listed = await git(['worktree', 'list', '--porcelain'])
  } catch {
    return []
  }
  if (listed.code !== 0) return []
  const rootKey = worktreePathKey(normalizedRoot)
  const prefix = rootKey + sep
  const nested: string[] = []
  for (const stanza of listed.stdout.split(/\r?\n\r?\n/)) {
    const lines = stanza.split('\n').map((line) => line.trim())
    if (lines.some((line) => line.startsWith('prunable'))) continue
    const worktreeLine = lines.find((line) => line.startsWith('worktree '))
    if (!worktreeLine) continue
    const raw = worktreeLine.slice('worktree '.length).trim()
    if (raw.length === 0) continue
    const key = worktreePathKey(normalizeWorktreePath(raw))
    if (key !== rootKey && key.startsWith(prefix)) nested.push(key)
  }
  return nested
}

/**
 * The remote-tracking ref that stands in for a missing `@{u}`, or '' when there is no unambiguous one.
 * `refs/remotes/origin/<branch>` is the standard shape; only a single non-origin remote is trusted as a
 * fallback, because with two of them there is no way to know which one this branch belongs to.
 */
async function trackingRefFor(
  git: (args: string[]) => Promise<ExecFileResult>,
  branch: string,
): Promise<string> {
  const originRef = `refs/remotes/origin/${branch}`
  if ((await git(['rev-parse', '--verify', '--quiet', originRef])).code === 0) return originRef
  const remotesResult = await git(['remote'])
  if (remotesResult.code !== 0) return ''
  const remotes = remotesResult.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (remotes.length !== 1) return ''
  const remote = remotes[0]!
  if (remote === 'origin') return ''
  const remoteRef = `refs/remotes/${remote}/${branch}`
  return (await git(['rev-parse', '--verify', '--quiet', remoteRef])).code === 0 ? remoteRef : ''
}

/**
 * Read-only Git probe of one worktree. A missing upstream, a detached HEAD or a path that is not a
 * repository degrades to explicit fields instead of an exception.
 */
export async function probeGit(
  execFile: ExecFileFn,
  path: string,
  timeoutMs = GIT_TIMEOUT_MS,
): Promise<GitProbe> {
  const base: GitProbe = {
    path,
    isRepo: false,
    branch: null,
    hasUpstream: false,
    aheadCount: 0,
    isDirty: false,
    changedFiles: [],
  }
  // Force a stable C locale so git's diagnostics are always matched below, whatever the host locale.
  const gitEnv = { ...process.env, LC_ALL: 'C', LANG: 'C', LANGUAGE: 'C' }
  const git = (args: string[]) => execFile('git', ['-C', path, ...args], { timeoutMs, env: gitEnv })

  let status: ExecFileResult
  try {
    status = await git(['status', '--porcelain=v1', '-uall'])
  } catch (error) {
    return { ...base, error: error instanceof Error ? error.message : String(error) }
  }
  if (status.code !== 0) {
    const reason = status.stderr.trim().split('\n')[0] ?? ''
    const detail = status.stderr
    // A directory that exists but is not a Git repository has no Git changes to protect: report
    // `isRepo: false` with no error so the caller treats it as clean, never as a broken probe. The
    // regex is deliberately tight: a corrupted linked worktree reports
    // `fatal: not a git repository: /old/.git/worktrees/x` (no「or any of the parent」clause), which
    // must stay a real probe error, not be waved through as a non-Git folder.
    if (/not a git repository \(or any (?:of the parent|parent)/i.test(detail)) {
      return { ...base, isRepo: false }
    }
    // A ghost is only confirmed when `git -C` could not even enter the directory AND the disk check
    // agrees it is gone. A bare「ENOENT」is never matched: `spawn git ENOENT` (a missing git binary)
    // and EACCES both stay real probe errors so the dirty-state protection is never bypassed.
    if (/cannot change to|cannot chdir|unable to change/i.test(detail) && pathPresenceOf(path) === 'absent') {
      return { ...base, missing: true }
    }
    return { ...base, error: reason.slice(0, 300) || `git status 退出码 ${status.code}` }
  }

  let changedFiles = parsePorcelain(status.stdout)
  // A nested worktree Orca created under `<repo>/.worktrees/<name>` (when the repo does not ignore
  // `.worktrees/`) surfaces as a single `?? .worktrees/<name>/` entry. Left alone it pins the main
  // worktree permanently dirty and blocks closeout, so drop entries that name a registered nested
  // worktree. Ordinary untracked files keep reporting dirty. Only probe when there is an untracked
  // entry, and only trust `git worktree list` when it succeeds.
  if (changedFiles.some((file) => file.code === '??')) {
    const normalizedRoot = normalizeWorktreePath(path)
    const nested = await nestedRegisteredWorktrees(git, normalizedRoot)
    if (nested.length > 0) {
      changedFiles = changedFiles.filter((file) => {
        if (file.code !== '??') return true
        // Lexical resolve against the normalized root — deliberately no realpath here, so a symlink
        // entry pointing at a nested worktree is not dereferenced into a false whitelist match.
        const entryKey = worktreePathKey(stripTrailingSep(resolve(normalizedRoot, file.path)))
        return !nested.some((wt) => entryKey === wt || entryKey.startsWith(wt + sep))
      })
    }
  }
  const branchResult = await git(['rev-parse', '--abbrev-ref', 'HEAD'])
  const branch = branchResult.code === 0 ? branchResult.stdout.trim() || null : null

  // A branch can be in sync with its remote without any `branch.<name>.merge` config: `git push origin
  // main` (no `-u`) leaves `refs/remotes/origin/main` behind while `@{u}` still fails. Treating that
  // repo as「没有上游分支」blocked a clean, fully pushed worktree forever, so fall back to the very
  // ref `@{u}` would have named. Anything ambiguous (detached HEAD, no matching remote-tracking ref,
  // several remotes) keeps `hasUpstream: false` — the conservative answer.
  let upstreamRef = ''
  const explicitUpstream = await git(['rev-parse', '--abbrev-ref', '@{u}'])
  if (explicitUpstream.code === 0 && explicitUpstream.stdout.trim().length > 0) {
    upstreamRef = '@{u}'
  } else if (branch && branch !== 'HEAD') {
    upstreamRef = await trackingRefFor(git, branch)
  }
  let hasUpstream = false
  let aheadCount = 0
  if (upstreamRef) {
    const aheadResult = await git(['rev-list', '--left-right', '--count', `${upstreamRef}...HEAD`])
    // A tracking ref that cannot be diffed proves nothing: report「no upstream」rather than a pushed
    // branch nobody verified. The count is parsed strictly, so an exit 0 with empty or malformed stdout
    // (`""`, `"3"`, `"foo\tbar"`) can never be read as「0 commits behind, fully pushed」.
    const match = aheadResult.stdout.trim().match(/^(\d+)\s+(\d+)$/)
    if (aheadResult.code === 0 && match) {
      hasUpstream = true
      aheadCount = Number(match[2])
    }
  }

  return {
    ...base,
    isRepo: true,
    branch,
    hasUpstream,
    aheadCount,
    isDirty: changedFiles.length > 0,
    changedFiles,
  }
}

// --- active middle-bar session -------------------------------------------------------------
// The right panel follows whatever conversation is front-most in the middle bar. The raw terminal
// topology is nested (worktree → groups of tabs → pane layout of leaves); these pure helpers reduce
// it to the one active terminal handle plus the session ids it can be matched by.

export type ActiveTerminalIdentity = {
  /** The active terminal's handle, folded to a bare lowercase id. */
  handles: string[]
  /** The session/chat ids the active terminal belongs to, folded. */
  sessionIds: string[]
  tabTitle: string | null
}

/** Fold a terminal/session handle the way the graph compares ids. */
export function foldHandle(handle: string | null | undefined): string {
  const text = (handle ?? '').trim().toLowerCase()
  if (text.length === 0) return ''
  const prefixed = text.startsWith('orca_session_id:') ? text.slice('orca_session_id:'.length) : text
  const bare = prefixed.startsWith('session:') ? prefixed.slice('session:'.length) : prefixed
  return bare.length === 0 ? '' : bare
}

type TerminalPane = Extract<RawVisualPane, { type: 'terminal' }>
type VisualGroup = Extract<RawVisualGroupNode, { type: 'group' }>

function collectGroups(node: RawVisualGroupNode | null | undefined): VisualGroup[] {
  if (!node) return []
  if (node.type === 'group') return [node]
  return [...collectGroups(node.first), ...collectGroups(node.second)]
}

function findPaneByLeaf(pane: RawVisualPane | null | undefined, leafId: string): TerminalPane | null {
  if (!pane) return null
  if (pane.type === 'terminal') return pane.leafId === leafId ? pane : null
  return findPaneByLeaf(pane.first, leafId) ?? findPaneByLeaf(pane.second, leafId)
}

function firstActiveTerminalPane(pane: RawVisualPane | null | undefined): TerminalPane | null {
  if (!pane) return null
  if (pane.type === 'terminal') return pane.active ? pane : null
  return firstActiveTerminalPane(pane.first) ?? firstActiveTerminalPane(pane.second)
}

function findActivePaneInTab(tab: RawVisualTab): TerminalPane | null {
  if (tab.activeLeafId) {
    const pane = findPaneByLeaf(tab.panes, tab.activeLeafId)
    if (pane) return pane
  }
  return firstActiveTerminalPane(tab.panes)
}

/** Whether a visual layout belongs to the focused workspace id (exact, or a `repo::path` suffix). */
function layoutMatches(layout: RawVisualLayout, focusedWorkspaceId: string): boolean {
  const id = focusedWorkspaceId.trim().toLowerCase()
  const wid = (layout.worktreeId ?? '').trim().toLowerCase()
  if (!id || !wid) return false
  return wid === id || wid.endsWith(`::${id}`) || id.endsWith(`::${wid}`)
}

/**
 * The active terminal the middle bar shows for `focusedWorkspaceId`, reduced to the handles and
 * session ids a flow card can be matched against. Returns null when the workspace is unknown or its
 * layout has no live terminal pane. Deterministic: the first group with an active pane wins.
 */
export function resolveActiveTerminal(
  layouts: RawVisualLayout[],
  focusedWorkspaceId: string | null | undefined,
  terminals: RawTerminalRow[] = [],
): ActiveTerminalIdentity | null {
  const id = (focusedWorkspaceId ?? '').trim()
  if (id.length === 0) return null
  const layout = layouts.find((candidate) => layoutMatches(candidate, id))
  if (!layout) return null

  let chosen: { pane: TerminalPane; tab: RawVisualTab } | null = null
  let fallback: { pane: TerminalPane; tab: RawVisualTab } | null = null
  for (const group of collectGroups(layout.root)) {
    const tabs = group.tabs ?? []
    const tab = tabs.find((candidate) => candidate.tabId === group.activeTabId) ?? tabs[0]
    if (!tab) continue
    const pane = findActivePaneInTab(tab)
    if (!pane) continue
    if (pane.active) {
      chosen = { pane, tab }
      break
    }
    if (!fallback) fallback = { pane, tab }
  }
  const picked = chosen ?? fallback
  if (!picked) return null

  const handle = foldHandle(picked.pane.handle)
  if (handle.length === 0) return null
  const handles = new Set<string>([handle])
  const sessionIds = new Set<string>([handle])
  for (const row of terminals) {
    if (foldHandle(row.handle) !== handle) continue
    for (const raw of [row.orcaSessionId, row.sessionId]) {
      const folded = foldHandle(raw)
      if (folded) sessionIds.add(folded)
    }
  }
  const title = picked.tab.title ?? picked.pane.title ?? picked.pane.paneTitle ?? null
  return { handles: [...handles], sessionIds: [...sessionIds], tabTitle: title ?? null }
}
