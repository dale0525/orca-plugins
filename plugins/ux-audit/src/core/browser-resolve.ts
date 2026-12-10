/**
 * Find a system Chrome or Edge to launch, on macOS, Windows and Linux.
 *
 * Why this is not just `channel: 'chrome'`: Playwright resolves a Windows channel through
 * `PROGRAMFILES`, `PROGRAMFILES(X86)` and `HOMEDRIVE`, and Orca's worker environment whitelist
 * strips all three. A system Chrome in `C:\Program Files\Google\Chrome\Application\chrome.exe`
 * is therefore invisible to `channel: 'chrome'` inside an Orca worker, and the launch fails on a
 * machine where Chrome is plainly installed. So the known install locations are probed first,
 * from variables the whitelist does keep (`SYSTEMDRIVE`, `LOCALAPPDATA`, `USERPROFILE`) and
 * from the drive root, and the result is passed as `executablePath`. The Playwright channel
 * remains the last resort, for an install in a location nobody can enumerate.
 *
 * An explicit `browserPath` is never second-guessed: if it does not exist, this throws instead
 * of quietly auditing with a different browser than the person named.
 *
 * @module ux-audit/browser-resolve
 */
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix } from 'node:path'

import type { BrowserChannel } from './config.ts'
import { expandHomePath } from './home.ts'

/** A concrete browser this module can name. */
export type ConcreteChannel = 'chrome' | 'msedge'

/** Where the browser came from. */
export type BrowserResolution =
  | {
    readonly kind: 'executable'
    readonly executablePath: string
    readonly channel: ConcreteChannel
    readonly label: string
    readonly probed: readonly string[]
  }
  | {
    readonly kind: 'channel'
    /** The first channel to try; kept for callers that only need one name. */
    readonly channel: ConcreteChannel
    /** Every channel to try, in order: `auto` on Windows also falls back to Edge. */
    readonly channels: readonly ConcreteChannel[]
    readonly label: string
    readonly probed: readonly string[]
  }

/** The machine facts this module reads, injectable for tests. */
export type ResolveEnv = {
  readonly platform: NodeJS.Platform
  readonly env: NodeJS.ProcessEnv
  readonly home: string
  readonly isFile: (path: string) => boolean
}

/** The default machine facts. */
export function defaultResolveEnv(): ResolveEnv {
  return {
    platform: process.platform,
    env: process.env,
    home: homedir(),
    isFile: (path: string): boolean => {
      try {
        return statSync(path).isFile()
      } catch {
        return false
      }
    },
  }
}

const WINDOWS_SUFFIXES: Record<ConcreteChannel, string> = {
  chrome: 'Google\\Chrome\\Application\\chrome.exe',
  msedge: 'Microsoft\\Edge\\Application\\msedge.exe',
}

const MACOS_APPS: Record<ConcreteChannel, string> = {
  chrome: 'Google Chrome.app/Contents/MacOS/Google Chrome',
  msedge: 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
}

const LINUX_PATHS: Record<ConcreteChannel, readonly string[]> = {
  chrome: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
  msedge: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'],
}

/** Join a Windows path without letting the host's separator leak in. */
function winPath(root: string, suffix: string): string {
  return `${root.replace(/[\\/]+$/u, '')}\\${suffix}`
}

/**
 * The Windows directories that can hold a system browser.
 *
 * `PROGRAMFILES`/`PROGRAMFILES(X86)`/`HOMEDRIVE` are listed because they exist on a normal
 * desktop; `SYSTEMDRIVE` and `LOCALAPPDATA` are listed because Orca's whitelist keeps them,
 * which is what makes the probe work inside a worker.
 *
 * @param env - the environment to read.
 * @returns the candidate roots, de-duplicated and without empty entries.
 */
export function windowsBrowserRoots(env: NodeJS.ProcessEnv): string[] {
  const drive = (env.SYSTEMDRIVE ?? env.SystemDrive ?? 'C:').trim() || 'C:'
  const roots = [
    env.LOCALAPPDATA,
    env.PROGRAMFILES,
    env['PROGRAMFILES(X86)'],
    `${drive.replace(/[\\/]+$/u, '')}\\Program Files`,
    `${drive.replace(/[\\/]+$/u, '')}\\Program Files (x86)`,
  ]
  const seen = new Set<string>()
  const result: string[] = []
  for (const root of roots) {
    const trimmed = (root ?? '').trim()
    if (trimmed === '') continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
  }
  return result
}

/**
 * The install paths probed for one channel on one platform.
 *
 * @param channel - the browser to look for.
 * @param env - the machine facts.
 * @returns absolute candidate paths, most likely first.
 */
export function browserCandidates(channel: ConcreteChannel, env: ResolveEnv): string[] {
  if (env.platform === 'win32') {
    return windowsBrowserRoots(env.env).map((root) => winPath(root, WINDOWS_SUFFIXES[channel]))
  }
  if (env.platform === 'darwin') {
    const app = MACOS_APPS[channel]
    // `posix.join`, not `join`: a macOS path must not grow backslashes when the host is Windows
    // (which is exactly where the offline suite also runs).
    return [posix.join('/Applications', app), posix.join(env.home, 'Applications', app)]
  }
  return [...LINUX_PATHS[channel]]
}

/** The channels a configured channel asks for, in priority order. */
export function requestedChannels(channel: BrowserChannel): ConcreteChannel[] {
  if (channel === 'chrome') return ['chrome']
  if (channel === 'msedge') return ['msedge']
  return ['chrome', 'msedge']
}

const CHANNEL_LABELS: Record<ConcreteChannel, string> = {
  chrome: 'Google Chrome',
  msedge: 'Microsoft Edge',
}

/**
 * Resolve the browser to launch.
 *
 * @param config - `browserChannel` and `browserPath` from the settings.
 * @param env - the machine facts; defaults to this machine.
 * @returns an executable path, or the Playwright channel to fall back to.
 * @throws when `browserPath` is set but is not a regular file.
 */
export function resolveBrowser(
  config: { readonly browserChannel: BrowserChannel; readonly browserPath: string },
  env: ResolveEnv = defaultResolveEnv(),
): BrowserResolution {
  const explicit = config.browserPath.trim()
  const channels = requestedChannels(config.browserChannel)
  if (explicit !== '') {
    const expanded = expandHomePath(explicit, env.home)
    if (!env.isFile(expanded)) {
      throw new Error(
        `ux_audit: 设置中的浏览器路径不存在或不是文件（${expanded}）。`
        + '请检查 Orca 设置 › 插件 › UX 审计 ›「浏览器可执行文件路径」，或留空以自动探测系统 Chrome / Edge。',
      )
    }
    const channel = channels[0] ?? 'chrome'
    return {
      kind: 'executable',
      executablePath: expanded,
      channel,
      label: `${CHANNEL_LABELS[channel]}（设置指定）`,
      probed: [expanded],
    }
  }

  const probed: string[] = []
  for (const channel of channels) {
    for (const candidate of browserCandidates(channel, env)) {
      probed.push(candidate)
      if (!env.isFile(candidate)) continue
      return {
        kind: 'executable',
        executablePath: candidate,
        channel,
        label: CHANNEL_LABELS[channel],
        probed,
      }
    }
  }
  const channel = channels[0] ?? 'chrome'
  return {
    kind: 'channel',
    channel,
    channels,
    label: `${CHANNEL_LABELS[channel]}（Playwright 渠道）`,
    probed,
  }
}

/**
 * The message shown when neither a probed path nor the Playwright channel produced a browser.
 *
 * @param platform - the current platform.
 * @param probed - every path that was tried.
 * @param browserPath - the explicit setting, when one was given.
 * @returns an actionable Chinese message.
 */
export function browserGuidance(platform: NodeJS.Platform, probed: readonly string[], browserPath: string): string {
  const tried = probed.length === 0 ? '（无可探测路径）' : probed.join('、')
  const configured = browserPath.trim() === ''
    ? ''
    : ` 当前设置的 browserPath 为「${browserPath}」。`
  return `ux_audit: 未找到可用的系统浏览器（当前平台：${platform}）。已探测：${tried}。${configured}`
    + '请安装 Google Chrome 或 Microsoft Edge，或在 Orca 设置 › 插件 › UX 审计 ›「浏览器可执行文件路径」中填入浏览器的绝对路径。'
}
