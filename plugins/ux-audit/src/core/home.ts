/**
 * Where the plugin keeps its runs and its browser profile.
 *
 * Precedence, highest first:
 *
 *  1. the `dataDir` setting (what Orca's Settings page writes);
 *  2. `UX_AUDIT_HOME` — a test/CLI fallback only: Orca's worker environment whitelist strips
 *     every `UX_AUDIT_*` variable, so a real Orca run never sees it;
 *  3. `~/.ux-audit` (`os.homedir()` reads `USERPROFILE` on Windows and `HOME` on macOS, both
 *     of which the whitelist keeps).
 *
 * Runs always live in `<root>/runs`; the browser profile in `<root>/profile` unless the
 * `profileDir` setting names another directory.
 *
 * @module ux-audit/home
 */
import { rmSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, posix, resolve, sep, win32 } from 'node:path'

import type { UxAuditConfig } from './config.ts'

/** How the data root was chosen, for the status command and for tests. */
export type AuditHomeSource = 'settings' | 'env' | 'home'

/** The resolved data layout. */
export interface AuditHome {
  readonly root: string
  readonly runsRoot: string
  readonly profileDir: string
  readonly source: AuditHomeSource
}

/** Whether a path is a Windows one (drive letter or UNC), whatever the host platform is. */
function isWindowsStyle(value: string): boolean {
  return /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith('\\\\')
}

/**
 * Expand a leading `~`, `~/` or `~\` to the user's home directory.
 *
 * The separator comes from the `home` path's own style, not from the host: a Windows home
 * (`C:\Users\me` or a UNC share) joins with `win32.join`, a POSIX home with `posix.join`. Using
 * the host's `join` would produce `C:\Users\me/tools` when a macOS/Linux test feeds a Windows
 * home, and `\home\me\tools` the other way round.
 *
 * @param value - the configured path, possibly starting with `~`.
 * @param home - the home directory to expand into; defaults to `os.homedir()`.
 * @returns the expanded path, or the value unchanged when it does not start with `~`.
 */
export function expandHomePath(value: string, home: string = homedir()): string {
  if (value === '~') return home
  if (!value.startsWith('~/') && !value.startsWith('~\\')) return value
  const rest = value.slice(2)
  return isWindowsStyle(home) ? win32.join(home, rest) : posix.join(home, rest)
}

/**
 * The `adb` executable to run: the configured path with `~` expanded, else `adb` from `PATH`.
 *
 * @param adbPath - the `adbPath` setting.
 * @param home - the home directory to expand into; defaults to `os.homedir()`.
 * @returns an executable path or the bare command name.
 */
export function resolveAdbBin(adbPath: string, home: string = homedir()): string {
  const trimmed = adbPath.trim()
  return trimmed === '' ? 'adb' : expandHomePath(trimmed, home)
}

function configuredDir(value: string, home: string): string | undefined {
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  return resolve(expandHomePath(trimmed, home))
}

/**
 * Resolve the runs/profile layout for the current configuration.
 *
 * @param config - the resolved plugin configuration.
 * @param env - environment mapping; defaults to `process.env`.
 * @param home - the user's home directory; defaults to `os.homedir()`.
 * @returns absolute root, runs root, profile directory and provenance.
 */
export function resolveAuditHome(
  config: Pick<UxAuditConfig, 'dataDir' | 'profileDir'>,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): AuditHome {
  const fromSettings = configuredDir(config.dataDir, home)
  const fromEnv = configuredDir(env.UX_AUDIT_HOME ?? '', home)
  const root = fromSettings ?? fromEnv ?? join(home, '.ux-audit')
  const source: AuditHomeSource = fromSettings !== undefined
    ? 'settings'
    : fromEnv !== undefined ? 'env' : 'home'
  const profile = configuredDir(config.profileDir, home) ?? join(root, 'profile')
  return { root, runsRoot: join(root, 'runs'), profileDir: profile, source }
}

/**
 * Whether a launch failure is a Chrome/Edge profile lock rather than a real browser problem.
 *
 * Chrome writes a `SingletonLock` in the profile directory and refuses to start a second
 * instance on it; the message differs per platform and per error path, hence the pattern set.
 *
 * @param message - the launch error's message.
 * @returns whether the profile directory is held by another process.
 */
export function isProfileLockError(message: string): boolean {
  return /SingletonLock|ProcessSingleton|user data directory is already in use|EBUSY|EPERM/iu.test(message)
}

/**
 * The actionable message for a held profile directory.
 *
 * @param profileDir - the directory that could not be opened.
 * @param profileName - the named profile, when the run asked for one.
 * @returns a message naming the fix.
 */
export function profileLockMessage(profileDir: string, profileName?: string): string {
  const subject = profileName === undefined ? 'Chrome profile 目录' : `命名 profile "${profileName}"`
  return `ux_audit: ${subject}已被另一进程占用（${profileDir}）。`
    + '请先调用 ux_close 释放该会话，或换一个 profileName；'
    + '省略 profileName 时会使用独立的临时 profile，不会与其他会话争抢。'
}

/** The shape a `profileName` must have: a single path segment, never a path. */
const PROFILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u

/** Windows device names that are not usable as a directory name. */
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu

/**
 * Resolve a named profile directory under `<root>/profiles/`.
 *
 * A profile name is a directory name the caller chooses, so it is validated twice: the shape
 * regex admits one segment only, and the resolved path is checked to still live under
 * `<root>/profiles` — a name like `../..` must never reach the user's home directory.
 *
 * @param homeRoot - the plugin's data root.
 * @param profileName - the name from the tool call or the flow file.
 * @returns the absolute profile directory.
 * @throws when the name is not a single safe path segment.
 */
export function resolveNamedProfileDir(homeRoot: string, profileName: string): string {
  if (typeof profileName !== 'string' || !PROFILE_NAME_RE.test(profileName)) {
    throw new Error(
      `ux_audit: profileName "${String(profileName)}" is not a valid name; `
      + 'use letters, digits, dot, dash or underscore, starting with a letter or digit (max 64).',
    )
  }
  if (profileName === '.' || profileName === '..' || profileName.endsWith('.') || WINDOWS_RESERVED_RE.test(profileName)) {
    throw new Error(`ux_audit: profileName "${profileName}" is a reserved name; pick another one.`)
  }
  const profilesRoot = join(homeRoot, 'profiles')
  const target = resolve(profilesRoot, profileName)
  const prefix = resolve(profilesRoot) + sep
  if (!target.startsWith(prefix)) {
    throw new Error(`ux_audit: profileName "${profileName}" escapes the profiles directory.`)
  }
  return target
}

/**
 * Temporary directories this process created and still owns.
 *
 * Registered so a crash or a `deactivate()` that runs out of budget still removes the browser
 * profile and the raw HAR — the raw HAR holds the very credentials the sanitised one removed.
 */
const ephemeralDirs = new Set<string>()
let exitHookInstalled = false

/** Remove every tracked temporary directory, synchronously, from the process `exit` hook. */
function cleanupAllEphemeralDirsSync(): void {
  for (const dir of ephemeralDirs) {
    try {
      // `rmSync`, not `rm`: an `exit` handler cannot await.
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Best effort: the process is already going away.
    }
  }
  ephemeralDirs.clear()
}

/**
 * Create a temporary directory that is cleaned up even if the plugin is torn down.
 *
 * @param prefix - the `mkdtemp` prefix, which names the purpose in `/tmp`.
 * @returns the absolute directory.
 */
export async function createEphemeralDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  ephemeralDirs.add(dir)
  if (!exitHookInstalled) {
    exitHookInstalled = true
    process.once('exit', cleanupAllEphemeralDirsSync)
  }
  return dir
}

/**
 * Delete one temporary directory and forget it.
 *
 * Windows keeps a handle open for a moment after Chrome exits, so an `EBUSY`/`EPERM` is retried
 * twice; anything else is a real failure the caller reports.
 *
 * @param dir - a directory returned by {@link createEphemeralDir}.
 */
export async function removeEphemeralDir(dir: string): Promise<void> {
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 0 })
      ephemeralDirs.delete(dir)
      return
    } catch (error) {
      lastError = error
      const code = (error as { code?: unknown } | undefined)?.code
      if (code !== 'EBUSY' && code !== 'EPERM') break
      // Only a retry that will actually happen is worth waiting for.
      if (attempt < 2) await new Promise((resolveDelay) => setTimeout(resolveDelay, 150))
    }
  }
  // Deliberately kept in `ephemeralDirs`: the process `exit` hook gets one more synchronous try,
  // and dropping it here would silently give up on a directory that still holds a credential.
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}
