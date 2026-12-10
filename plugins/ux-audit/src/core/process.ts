/**
 * Every child process the plugin starts goes through here.
 *
 * Three cross-platform facts decide this module's shape:
 *
 *  - **Windows shows a console window for every spawned console program.** `adb devices` run
 *    from a GUI host pops a black window each time, so `windowsHide: true` is not optional and
 *    is injected here rather than repeated at every call site.
 *  - **Node cannot execute a `.cmd`/`.bat` file directly on Windows** (`EINVAL`/`ENOENT`): only
 *    `cmd.exe` can. So a batch target is wrapped in `%COMSPEC% /d /s /c "…"` — with `shell:
 *    true` deliberately NOT used, because that would let a device package name or a file path
 *    turn into a second command. The batch line is built here and handed over verbatim; a value
 *    that `cmd.exe` cannot represent safely is refused, never guessed at.
 *  - **`child.kill()` does not kill a process tree on Windows**, and `adb logcat` is a tree.
 *    `taskkill /PID <pid> /T /F` does, and POSIX escalates `SIGTERM` to `SIGKILL` after a grace
 *    period so a wedged `adb` cannot outlive the plugin.
 *
 * The implementation is a factory so tests can drive a simulated `win32` platform and a fake
 * `execFile` without touching a real process.
 *
 * @module ux-audit/process
 */
import { execFile as execFileCallback, spawn as spawnCallback } from 'node:child_process'

/** Options one command runs with. */
export type RunOptions = {
  readonly timeoutMs?: number
  readonly maxBuffer?: number
  readonly signal?: AbortSignal
}

/** What one finished command produced. */
export type RunResult = {
  readonly stdout: Buffer
  readonly stderr: string
}

/** The executable and argument vector actually handed to the OS. */
export type SpawnPlan = {
  readonly command: string
  readonly args: readonly string[]
  /** Whether the plan routes through `cmd.exe` because the target is a batch file. */
  readonly viaCmd: boolean
}

type ExecFileResult = { stdout: Buffer | string; stderr: Buffer | string }

/**
 * The shape an Android device serial (or a `-s` value) must have before it reaches `adb`.
 *
 * Both drivers share it: a value that starts with `-` would otherwise be read as an adb option,
 * and a value with whitespace or a metacharacter would reach the batch wrapper on Windows.
 */
export const DEVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u

/**
 * Validate one Android device serial.
 *
 * @param deviceId - the serial the caller supplied.
 * @returns the same serial, for chaining.
 * @throws when the serial has an unusable shape.
 */
export function validateDeviceId(deviceId: string): string {
  if (!DEVICE_ID_RE.test(deviceId)) {
    throw new Error(`ux_audit: deviceId "${deviceId}" has an invalid shape.`)
  }
  return deviceId
}

/** The injectable shape of `child_process.execFile`. */
export type ExecFileImpl = (
  file: string,
  args: readonly string[],
  options: {
    windowsHide?: boolean
    windowsVerbatimArguments?: boolean
    timeout?: number
    maxBuffer?: number
    encoding?: 'buffer'
    signal?: AbortSignal
  },
) => Promise<ExecFileResult>

/** The injectable shape of `child_process.spawn`. */
export type SpawnImpl = (
  file: string,
  args: readonly string[],
  options: {
    windowsHide?: boolean
    windowsVerbatimArguments?: boolean
    stdio?: Array<'ignore' | 'pipe' | 'inherit'>
    env?: NodeJS.ProcessEnv
  },
) => unknown

/** The parts of a spawned child this module uses. */
export type ChildLike = {
  readonly pid?: number
  /** Set once the child has exited; a kill of an already-exited child must not wait. */
  readonly exitCode?: number | null
  readonly signalCode?: NodeJS.Signals | null
  kill(signal?: NodeJS.Signals | number): boolean
  once(event: 'exit' | 'close', listener: () => void): unknown
  removeListener?(event: 'exit' | 'close', listener: () => void): unknown
  readonly stdout?: { destroy?(): void; on(event: 'data', listener: (chunk: Buffer) => void): unknown } | null
  readonly stderr?: { destroy?(): void; on(event: 'data', listener: (chunk: Buffer) => void): unknown } | null
  on(event: string, listener: (...args: never[]) => void): unknown
}

/** What the factory needs to know about the machine. */
export type ProcessEnvInfo = {
  readonly platform: NodeJS.Platform
  readonly env: NodeJS.ProcessEnv
}

const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 30_000
const KILL_GRACE_MS = 1_500
const TASKKILL_TIMEOUT_MS = 3_000

/**
 * Characters that cannot be handed to `cmd.exe` at all.
 *
 * `"` has no escape on a `cmd.exe` command line (`\"` is not an escape: cmd closes the quoted
 * string at the backslash-quote and runs whatever follows as a second command). `%` is expanded
 * even inside double quotes, and `!` is expanded whenever delayed expansion is enabled by the
 * machine's `DelayedExpansion` registry setting — which this process does not control. `\r`,
 * `\n` and `\0` end or split the command line outright. All five are refused rather than
 * escaped: a value the plugin needs never contains them, and refusing is what keeps
 * `foo"&calc.exe&"`, `%COMSPEC%` and `!VAR!` inert.
 */
const CMD_UNSAFE_RE = /["\u0000\r\n%!]/u

/** Values matching this need no quoting; everything else is wrapped in double quotes. */
const CMD_BARE_RE = /^[A-Za-z0-9_@+=:,./\\-]+$/u

/**
 * Refuse a value that `cmd.exe` cannot represent safely.
 *
 * @param value - the raw command or argument.
 * @param what - how to name it in the error.
 * @throws when the value carries a character that has no safe `cmd.exe` form.
 */
function assertCmdSafe(value: string, what: string): void {
  if (!CMD_UNSAFE_RE.test(value)) return
  throw new Error(
    `ux_audit: ${what} contains characters cmd.exe cannot escape safely`
    + ` (one of " % ! or CR/LF/NUL): ${JSON.stringify(value)}.`
    + ' Point the adb setting at the .exe instead of a .cmd/.bat shim, or pass a value without them.',
  )
}

/**
 * Quote one argument for a `cmd.exe /c` command line.
 *
 * Only double quotes are used, and only after {@link assertCmdSafe} has refused the characters
 * that stay special inside them (`"`, `%`, `!`). Inside double quotes every other metacharacter
 * — `& | < > ^ ( )` and whitespace — is literal, which is what makes a path such as
 * `C:\Program Files\Android\adb.cmd` one argument.
 *
 * @param value - the raw argument.
 * @returns the argument as `cmd.exe` will read it back.
 */
function quoteCmdArg(value: string): string {
  if (value === '') return '""'
  if (CMD_BARE_RE.test(value)) return value
  return `"${value}"`
}

/**
 * Decide how one command is executed on this platform.
 *
 * The batch wrapper follows what Node itself does for `shell: true`: the whole command line is
 * wrapped in one extra pair of double quotes and passed with `windowsVerbatimArguments`, because
 * `cmd.exe /d /s /c` strips the first and the last quote of what it is given. Without that outer
 * pair, a line whose last argument is itself quoted would lose its closing quote and mangle the
 * command.
 *
 * @param command - the executable or batch file.
 * @param args - its arguments.
 * @param info - platform and environment.
 * @returns the plan, with `viaCmd` set when a batch wrapper was added.
 * @throws when a value cannot be expressed safely on a `cmd.exe` command line.
 */
export function planInvocation(
  command: string,
  args: readonly string[],
  info: ProcessEnvInfo,
): SpawnPlan {
  if (info.platform !== 'win32' || !/\.(cmd|bat)$/iu.test(command)) {
    return { command, args: [...args], viaCmd: false }
  }
  assertCmdSafe(command, 'the batch command')
  for (const [index, arg] of args.entries()) assertCmdSafe(arg, `argument ${index}`)
  const comspec = (info.env.COMSPEC ?? '').trim() || 'cmd.exe'
  const line = [command, ...args].map(quoteCmdArg).join(' ')
  return { command: comspec, args: ['/d', '/s', '/c', `"${line}"`], viaCmd: true }
}

/** The runner set one module instance offers. */
export interface ProcessTools {
  readonly info: ProcessEnvInfo
  plan(command: string, args: readonly string[]): SpawnPlan
  run(command: string, args: readonly string[], options?: RunOptions): Promise<RunResult>
  spawn(command: string, args: readonly string[], options?: { env?: NodeJS.ProcessEnv }): ChildLike
  killTree(child: ChildLike): Promise<void>
}

function toBuffer(value: Buffer | string): Buffer {
  return Buffer.isBuffer(value) ? value : Buffer.from(value)
}

function destroyStreams(child: ChildLike): void {
  child.stdout?.destroy?.()
  child.stderr?.destroy?.()
}

/**
 * Wait for a child to exit, or give up after `ms`.
 *
 * @param child - the child to watch.
 * @param ms - the grace period.
 * @returns whether it exited in time.
 */
function waitForExit(child: ChildLike, ms: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (exited: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.removeListener?.('exit', onExit)
      resolve(exited)
    }
    const onExit = (): void => finish(true)
    const timer = setTimeout(() => finish(false), ms)
    timer.unref?.()
    child.once('exit', onExit)
  })
}

/**
 * Build a runner bound to one platform and one environment.
 *
 * @param overrides - platform, environment and the two `child_process` entry points.
 * @returns the runner set.
 */
export function createProcessTools(overrides: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  execFile?: ExecFileImpl
  spawn?: SpawnImpl
  killGraceMs?: number
} = {}): ProcessTools {
  const info: ProcessEnvInfo = {
    platform: overrides.platform ?? process.platform,
    env: overrides.env ?? process.env,
  }
  const execFileImpl: ExecFileImpl = overrides.execFile ?? ((file, args, options) => new Promise((resolve, reject) => {
    execFileCallback(file, [...args], options, (error, stdout, stderr) => {
      if (error !== null) {
        reject(Object.assign(error, { stderr: String(stderr ?? '') }))
        return
      }
      resolve({ stdout, stderr })
    })
  }))
  const spawnImpl: SpawnImpl = overrides.spawn ?? ((file, args, options) => spawnCallback(file, [...args], options))
  const graceMs = overrides.killGraceMs ?? KILL_GRACE_MS

  function plan(command: string, args: readonly string[]): SpawnPlan {
    return planInvocation(command, args, info)
  }

  return {
    info,
    plan,
    async run(command, args, options = {}) {
      const invocation = plan(command, args)
      const result = await execFileImpl(invocation.command, invocation.args, {
        windowsHide: true,
        // The batch line is already quoted for cmd.exe; letting libuv re-quote it would turn every
        // quote into `\"`, which cmd.exe does not read as an escape.
        ...(invocation.viaCmd ? { windowsVerbatimArguments: true } : {}),
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
        encoding: 'buffer',
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
      return { stdout: toBuffer(result.stdout), stderr: String(result.stderr) }
    },
    spawn(command, args, options = {}) {
      const invocation = plan(command, args)
      return spawnImpl(invocation.command, invocation.args, {
        windowsHide: true,
        ...(invocation.viaCmd ? { windowsVerbatimArguments: true } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(options.env === undefined ? {} : { env: options.env }),
      }) as ChildLike
    },
    async killTree(child) {
      // A child that already exited has nothing to reap: waiting on its `exit` event would burn
      // the whole grace period (1.5s) and, on shutdown, the host's budget with it.
      const gone = (child.exitCode !== undefined && child.exitCode !== null)
        || (child.signalCode !== undefined && child.signalCode !== null)
      if (info.platform === 'win32') {
        const pid = child.pid
        if (!gone && pid !== undefined) {
          await execFileImpl('taskkill', ['/PID', String(pid), '/T', '/F'], {
            windowsHide: true,
            timeout: TASKKILL_TIMEOUT_MS,
            encoding: 'buffer',
          }).catch(() => undefined)
        }
        child.kill()
        destroyStreams(child)
        return
      }
      if (gone) {
        destroyStreams(child)
        return
      }
      child.kill('SIGTERM')
      const exited = await waitForExit(child, graceMs)
      if (!exited) child.kill('SIGKILL')
      destroyStreams(child)
    },
  }
}

/** The runner the plugin uses in production. */
export const processes: ProcessTools = createProcessTools()
