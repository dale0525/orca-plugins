/**
 * Configuration and data-directory resolution: the two zeroes that must survive, the `~` forms,
 * and the settings → environment → home precedence.
 */
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { CONFIG_DEFAULTS, normalizeSettings } from '../src/core/config.ts'
import {
  createEphemeralDir,
  expandHomePath,
  isProfileLockError,
  profileLockMessage,
  removeEphemeralDir,
  resolveAdbBin,
  resolveAuditHome,
  resolveNamedProfileDir,
} from '../src/core/home.ts'

test('an empty settings record resolves to the documented defaults', () => {
  assert.deepEqual(normalizeSettings({}), CONFIG_DEFAULTS)
  assert.deepEqual(normalizeSettings(undefined), CONFIG_DEFAULTS)
})

test('an explicit zero survives for both fields that accept it', () => {
  const config = normalizeSettings({ idleTimeoutSec: 0, runRetentionDays: 0 })
  assert.equal(config.idleTimeoutSec, 0, '|| would swallow this and re-enable the idle close')
  assert.equal(config.runRetentionDays, 0, '|| would swallow this and re-enable pruning')
})

test('out-of-range and mistyped values fall back field by field', () => {
  const config = normalizeSettings({
    browserChannel: 'firefox',
    defaultViewport: 'watch',
    targetLongEdge: 100_000,
    maxFindings: 0,
    idleTimeoutSec: -1,
    runRetentionDays: '7',
    headed: 'yes',
    dataDir: 42,
  })
  assert.equal(config.browserChannel, 'auto')
  assert.equal(config.defaultViewport, 'desktop')
  assert.equal(config.targetLongEdge, CONFIG_DEFAULTS.targetLongEdge)
  assert.equal(config.maxFindings, CONFIG_DEFAULTS.maxFindings)
  assert.equal(config.idleTimeoutSec, CONFIG_DEFAULTS.idleTimeoutSec)
  assert.equal(config.runRetentionDays, CONFIG_DEFAULTS.runRetentionDays)
  assert.equal(config.headed, false)
  assert.equal(config.dataDir, '')
})

test('valid values are kept and trimmed', () => {
  const config = normalizeSettings({
    browserChannel: 'msedge',
    defaultViewport: 'mobile',
    targetLongEdge: 2048,
    maxFindings: 10,
    idleTimeoutSec: 60,
    runRetentionDays: 30,
    headed: true,
    dataDir: '  /tmp/ux  ',
    profileDir: ' ~/profiles/ux ',
    browserPath: ' /opt/chrome ',
    adbPath: ' /opt/adb ',
  })
  assert.deepEqual(config, {
    browserChannel: 'msedge',
    browserPath: '/opt/chrome',
    headed: true,
    defaultViewport: 'mobile',
    targetLongEdge: 2048,
    idleTimeoutSec: 60,
    maxFindings: 10,
    runRetentionDays: 30,
    dataDir: '/tmp/ux',
    profileDir: '~/profiles/ux',
    adbPath: '/opt/adb',
  })
})

test('a leading tilde expands in all three forms', () => {
  assert.equal(expandHomePath('~', '/fixture/home'), '/fixture/home')
  assert.equal(expandHomePath('~/tools/chrome', '/fixture/home'), '/fixture/home/tools/chrome')
  // A Windows home joins with the Windows separator, whatever host the test runs on.
  assert.equal(expandHomePath('~\\tools\\chrome.exe', 'C:\\Users\\tester'), 'C:\\Users\\tester\\tools\\chrome.exe')
  assert.equal(expandHomePath('~/tools', '\\\\share\\home\\tester'), '\\\\share\\home\\tester\\tools')
  assert.equal(expandHomePath('/opt/chrome', '/fixture/home'), '/opt/chrome')
})

test('the adb setting expands a tilde and falls back to PATH', () => {
  assert.equal(resolveAdbBin('', '/fixture/home'), 'adb')
  assert.equal(resolveAdbBin('   ', '/fixture/home'), 'adb')
  assert.equal(resolveAdbBin(' /opt/adb ', '/fixture/home'), '/opt/adb')
  assert.equal(
    resolveAdbBin('~/Library/Android/sdk/platform-tools/adb', '/fixture/home'),
    '/fixture/home/Library/Android/sdk/platform-tools/adb',
  )
  assert.equal(
    resolveAdbBin('~\\AppData\\Local\\Android\\adb.exe', 'C:\\Users\\tester'),
    'C:\\Users\\tester\\AppData\\Local\\Android\\adb.exe',
  )
})

test('the idle timeout cap matches the manifest maximum', () => {
  assert.equal(normalizeSettings({ idleTimeoutSec: 86_400 }).idleTimeoutSec, 86_400)
  assert.equal(normalizeSettings({ idleTimeoutSec: 86_401 }).idleTimeoutSec, CONFIG_DEFAULTS.idleTimeoutSec)
})

test('dataDir wins over UX_AUDIT_HOME, which wins over the home directory', () => {
  const env = { UX_AUDIT_HOME: '~/from-env' }
  // Every expectation is derived with the host's own `resolve`/`join`, so this holds on macOS and
  // on Windows alike.
  const settingsRoot = resolve('/data/settings')
  const fromSettings = resolveAuditHome({ dataDir: '/data/settings', profileDir: '' }, env, '/fixture/home')
  assert.equal(fromSettings.root, settingsRoot)
  assert.equal(fromSettings.source, 'settings')
  assert.equal(fromSettings.runsRoot, join(settingsRoot, 'runs'))
  assert.equal(fromSettings.profileDir, join(settingsRoot, 'profile'))

  const fromEnv = resolveAuditHome({ dataDir: '', profileDir: '' }, env, '/fixture/home')
  assert.equal(fromEnv.root, resolve('/fixture/home/from-env'))
  assert.equal(fromEnv.source, 'env')

  const fromHome = resolveAuditHome({ dataDir: '', profileDir: '' }, {}, '/fixture/home')
  assert.equal(fromHome.root, join('/fixture/home', '.ux-audit'))
  assert.equal(fromHome.source, 'home')
})

test('an explicit profileDir replaces the default profile directory', () => {
  const home = resolveAuditHome(
    { dataDir: '/data', profileDir: '~/ux-profile' },
    {},
    '/fixture/home',
  )
  assert.equal(home.runsRoot, join(resolve('/data'), 'runs'))
  assert.equal(home.profileDir, resolve('/fixture/home/ux-profile'))
})

test('a held Chrome profile is recognised and explained', () => {
  assert.equal(isProfileLockError('Failed to launch: ProcessSingleton failed'), true)
  assert.equal(isProfileLockError('the user data directory is already in use'), true)
  assert.equal(isProfileLockError('EBUSY: resource busy or locked'), true)
  assert.equal(isProfileLockError('net::ERR_CONNECTION_REFUSED'), false)
  const message = profileLockMessage('/data/profile')
  assert.ok(message.includes('/data/profile'))
  assert.ok(message.includes('ux_close'))
})

test('a named profile resolves under <root>/profiles and never escapes it', () => {
  assert.equal(
    resolveNamedProfileDir('/data/ux', 'work'),
    join(resolve('/data/ux'), 'profiles', 'work'),
  )
  assert.equal(
    resolveNamedProfileDir('/data/ux', 'test-login_1'),
    join(resolve('/data/ux'), 'profiles', 'test-login_1'),
  )

  for (const bad of ['', '.', '..', '../evil', 'a/b', 'a\\b', '.hidden', '-dash', 'a b', 'x'.repeat(65), 'a\u0000b', 'work.', 'a..']) {
    assert.throws(() => resolveNamedProfileDir('/data/ux', bad), /profileName/u, `"${bad}" must be refused`)
  }
  for (const reserved of ['CON', 'nul', 'com1', 'LPT9']) {
    assert.throws(() => resolveNamedProfileDir('/data/ux', reserved), /reserved name/u, `${reserved} is a device name`)
  }
})

test('a held named profile is explained with the profile it names', () => {
  const message = profileLockMessage('/data/ux/profiles/work', 'work')
  assert.ok(message.includes('work'))
  assert.ok(message.includes('/data/ux/profiles/work'))
  assert.ok(message.includes('ux_close'))
  assert.ok(message.includes('临时 profile'), 'the message points at the isolated alternative')
})

test('a temporary directory is created, tracked and removed', async () => {
  const dir = await createEphemeralDir('ux-audit-test-')
  assert.ok(existsSync(dir))
  await removeEphemeralDir(dir)
  assert.equal(existsSync(dir), false, 'the directory is gone, not merely emptied')
  // Removing it twice is not an error: a failed open may clean up the same directory twice.
  await removeEphemeralDir(dir)
})

test('a removal that fails is reported and can be retried', async () => {
  const dir = await createEphemeralDir('ux-audit-test-stuck-')
  writeFileSync(join(dir, 'keep.txt'), 'x')
  // A non-writable directory cannot have its children unlinked, so `rm -rf` fails on the entry.
  chmodSync(dir, 0o500)
  try {
    const started = Date.now()
    await assert.rejects(removeEphemeralDir(dir), /ux-audit|EACCES|EPERM|permission/iu)
    // Three attempts with a pause between them, and no fourth pause after the last failure.
    assert.ok(Date.now() - started < 950, 'the retries are bounded')
    assert.equal(existsSync(dir), true, 'the directory survives a failed removal for the exit fallback')
  } finally {
    chmodSync(dir, 0o700)
  }
  await removeEphemeralDir(dir)
  assert.equal(existsSync(dir), false, 'the retry succeeds once the directory is removable again')
})
