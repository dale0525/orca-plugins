/**
 * Browser resolution: the Windows probe that works without `PROGRAMFILES`, the Edge fallback,
 * the macOS application bundles, and the explicit path that must never be second-guessed.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  browserCandidates,
  browserGuidance,
  requestedChannels,
  resolveBrowser,
  windowsBrowserRoots,
  type ResolveEnv,
} from '../src/core/browser-resolve.ts'
import { launchContext } from '../src/drivers/playwright.ts'
import type { PlaywrightChromium, PwBrowserContext } from '../src/core/playwright-loader.ts'

/**
 * The environment Orca's worker whitelist actually delivers on Windows: no `PROGRAMFILES`, no
 * `PROGRAMFILES(X86)`, no `HOMEDRIVE`. That omission is the whole reason this module exists.
 */
const CXC_WINDOWS_ENV: NodeJS.ProcessEnv = {
  SYSTEMDRIVE: 'C:',
  SystemRoot: 'C:\\Windows',
  LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
  USERPROFILE: 'C:\\Users\\tester',
  COMSPEC: 'C:\\Windows\\system32\\cmd.exe',
}

function windowsEnv(files: readonly string[]): ResolveEnv {
  return {
    platform: 'win32',
    env: CXC_WINDOWS_ENV,
    home: 'C:\\Users\\tester',
    isFile: (path) => files.includes(path),
  }
}

function macEnv(files: readonly string[]): ResolveEnv {
  return { platform: 'darwin', env: {}, home: '/fixture/home', isFile: (path) => files.includes(path) }
}

test('a system Chrome in Program Files is found without PROGRAMFILES in the environment', () => {
  const env = windowsEnv(['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'])
  assert.equal(env.env.PROGRAMFILES, undefined, 'the whitelist really strips PROGRAMFILES')
  const resolution = resolveBrowser({ browserChannel: 'auto', browserPath: '' }, env)
  assert.equal(resolution.kind, 'executable')
  assert.equal(resolution.kind === 'executable' ? resolution.executablePath : '', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
  assert.equal(resolution.channel, 'chrome')
})

test('a Program Files (x86) install is reachable from SYSTEMDRIVE alone', () => {
  const roots = windowsBrowserRoots(CXC_WINDOWS_ENV)
  assert.ok(roots.includes('C:\\Program Files'))
  assert.ok(roots.includes('C:\\Program Files (x86)'))
  assert.ok(roots.includes('C:\\Users\\tester\\AppData\\Local'))
  assert.equal(new Set(roots.map((root) => root.toLowerCase())).size, roots.length, 'no duplicate roots')
})

test('Edge is used when Chrome is absent and the channel is auto', () => {
  const env = windowsEnv(['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'])
  const resolution = resolveBrowser({ browserChannel: 'auto', browserPath: '' }, env)
  assert.equal(resolution.kind, 'executable')
  assert.equal(resolution.channel, 'msedge')
  assert.ok(resolution.label.includes('Edge'))
})

test('an explicit channel probes only that browser', () => {
  const env = windowsEnv([
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ])
  const edgeOnly = resolveBrowser({ browserChannel: 'msedge', browserPath: '' }, env)
  assert.equal(edgeOnly.channel, 'msedge')
  assert.equal(edgeOnly.kind === 'executable' ? edgeOnly.executablePath : '', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')
  assert.deepEqual(requestedChannels('chrome'), ['chrome'])
  assert.deepEqual(requestedChannels('auto'), ['chrome', 'msedge'])
})

test('a missing browserPath is an error, never a silent fallback', () => {
  const env = windowsEnv(['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'])
  assert.throws(
    () => resolveBrowser({ browserChannel: 'auto', browserPath: 'D:\\tools\\chrome.exe' }, env),
    /浏览器路径不存在/u,
  )
})

test('browserPath expands a leading tilde before it is checked', () => {
  const env: ResolveEnv = {
    platform: 'darwin',
    env: {},
    home: '/fixture/home',
    isFile: (path) => path === '/fixture/home/tools/chrome',
  }
  const resolution = resolveBrowser({ browserChannel: 'auto', browserPath: '~/tools/chrome' }, env)
  assert.equal(resolution.kind, 'executable')
  assert.equal(resolution.kind === 'executable' ? resolution.executablePath : '', '/fixture/home/tools/chrome')
  assert.ok(resolution.label.includes('设置指定'))
})

test('macOS probes /Applications first and ~/Applications second', () => {
  const system = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const local = '/fixture/home/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  assert.deepEqual(browserCandidates('chrome', macEnv([])), [system, local])
  assert.equal(resolveBrowser({ browserChannel: 'chrome', browserPath: '' }, macEnv([system, local])).kind, 'executable')
  const userOnly = resolveBrowser({ browserChannel: 'auto', browserPath: '' }, macEnv([local]))
  assert.equal(userOnly.kind === 'executable' ? userOnly.executablePath : '', local)
})

test('no known install path falls back to the Playwright channel and names what was probed', () => {
  const resolution = resolveBrowser({ browserChannel: 'auto', browserPath: '' }, windowsEnv([]))
  assert.equal(resolution.kind, 'channel')
  assert.equal(resolution.channel, 'chrome')
  assert.deepEqual(resolution.kind === 'channel' ? resolution.channels : [], ['chrome', 'msedge'])
  assert.ok(resolution.probed.length > 0)
  assert.ok(resolution.probed.includes('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'))
})

test('an explicit channel keeps a single candidate', () => {
  const resolution = resolveBrowser({ browserChannel: 'msedge', browserPath: '' }, windowsEnv([]))
  assert.deepEqual(resolution.kind === 'channel' ? resolution.channels : [], ['msedge'])
})

/** A stand-in browser context: the launch tests only care about which options were tried. */
const FAKE_CONTEXT: PwBrowserContext = {
  pages: () => [],
  newPage: async () => {
    throw new Error('unused')
  },
  newCDPSession: async () => {
    throw new Error('unused')
  },
  routeFromHAR: async () => undefined,
  route: async () => undefined,
  close: async () => undefined,
}

/** A stand-in chromium that records every launch attempt and fails the ones `fail` names. */
function fakeChromium(
  attempts: (string | undefined)[],
  fail: (channel: string | undefined) => Error | undefined,
): PlaywrightChromium {
  return {
    async launchPersistentContext(_dir, options) {
      attempts.push(options.channel ?? options.executablePath)
      const error = fail(options.channel)
      if (error !== undefined) throw error
      return FAKE_CONTEXT
    },
    async connectOverCDP() {
      throw new Error('unused')
    },
  }
}

const LAUNCH_SHAPE = { headless: true, viewport: { width: 1440, height: 900 }, hasTouch: false }

const CHANNEL_RESOLUTION = {
  kind: 'channel' as const,
  channel: 'chrome' as const,
  channels: ['chrome', 'msedge'] as const,
  label: 'Google Chrome（Playwright 渠道）',
  probed: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
}

test('the channel fallback tries chrome and then msedge', async () => {
  const attempts: (string | undefined)[] = []
  const chromium = fakeChromium(attempts, (channel) => (
    channel === 'chrome' ? new Error("Executable doesn't exist at chrome.exe") : undefined
  ))
  const context = await launchContext(chromium, '/tmp/profile', CHANNEL_RESOLUTION, LAUNCH_SHAPE)
  assert.equal(context, FAKE_CONTEXT)
  assert.deepEqual(attempts, ['chrome', 'msedge'], 'a missing chrome channel must not end the launch')
})

test('a launch failure names the probed paths and the configured browserPath', async () => {
  const chromium = fakeChromium([], () => new Error('Failed to launch: browser not found'))
  await assert.rejects(
    () => launchContext(chromium, '/tmp/profile', CHANNEL_RESOLUTION, LAUNCH_SHAPE, 'D:\\tools\\chrome.exe'),
    (error: Error) => error.message.includes('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
      && error.message.includes('D:\\tools\\chrome.exe')
      && error.message.includes('原始错误'),
  )
})

test('a held profile is reported as a lock rather than as a missing browser', async () => {
  const chromium = fakeChromium([], () => new Error('ProcessSingleton failed: profile in use'))
  await assert.rejects(
    () => launchContext(chromium, '/tmp/profile', CHANNEL_RESOLUTION, LAUNCH_SHAPE),
    /profile 目录已被另一进程占用/u,
  )
})

test('an explicit executablePath is launched as-is and never swapped for a channel', async () => {
  const attempts: (string | undefined)[] = []
  const chromium = fakeChromium(attempts, () => undefined)
  await launchContext(chromium, '/tmp/profile', {
    kind: 'executable',
    executablePath: 'C:\\tools\\chrome.exe',
    channel: 'chrome',
    label: 'Google Chrome（设置指定）',
    probed: ['C:\\tools\\chrome.exe'],
  }, LAUNCH_SHAPE)
  assert.deepEqual(attempts, ['C:\\tools\\chrome.exe'])
})

test('the guidance message names the platform, the probed paths and the fix', () => {
  const message = browserGuidance('win32', ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'], '')
  assert.ok(message.includes('win32'))
  assert.ok(message.includes('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'))
  assert.ok(message.includes('浏览器可执行文件路径'))
})
