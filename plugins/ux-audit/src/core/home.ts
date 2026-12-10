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
import { homedir } from 'node:os'
import { join, posix, resolve, win32 } from 'node:path'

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
 * @returns a message naming the fix.
 */
export function profileLockMessage(profileDir: string): string {
  return `ux_audit: Chrome profile 目录已被另一进程占用（${profileDir}）。`
    + '请先调用 ux_close 或关闭正在运行的审计浏览器，或在 Orca 设置中指定独立的 profileDir。'
}
