/**
 * The Zhuque key leaves the settings, reaches the server, and restarts it when it changes.
 *
 * What this pins, all of it about a credential: a pasted key must end up in the encrypted
 * secrets file with the plaintext setting blanked; a machine without a keyring must keep the
 * pasted key rather than lose it, and say so; the effective key is the stored secret first and
 * the ambient variable second; and a change restarts the servers that are running exactly once,
 * because a running server read the old key at spawn — a failed restart is logged, not thrown.
 *
 * The secrets, settings and restart are injected fakes: a test must never need a real keyring,
 * and the restart counter is the only way to see the debounce work.
 */

import assert from 'node:assert/strict'
import { test } from 'orca/testing'
import { createZhuqueKey, keyFingerprint, ZHUQUE_SECRET_KEY, ZHUQUE_SETTING_KEY } from '../src/zhuque-key.ts'

type Harness = ReturnType<typeof harness>

function harness(options: {
  settings?: Record<string, any>
  secrets?: Record<string, string>
  protection?: string
  env?: string
  debounceMs?: number
  restartFails?: boolean
  /** Answers every `readSecret` with this, instead of the `secrets` map. */
  rawSecret?: unknown
  /** Makes `readSecret` throw while it says true, as a locked keyring does. */
  secretReadFails?: () => boolean
} = {}) {
  const settings: Record<string, any> = { ...options.settings }
  const secrets: Record<string, string> = { ...options.secrets }
  const effective: string[] = []
  const notifications: string[] = []
  const writes: string[] = []
  const logs: string[] = []
  let restarts = 0
  const key = createZhuqueKey({
    settings: () => settings,
    writeSetting: async (name, value) => {
      writes.push(name)
      settings[name] = value
    },
    readSecret: async (name) => {
      if (options.secretReadFails?.() === true) throw new Error('the keyring is locked')
      if (Object.hasOwn(options, 'rawSecret')) return options.rawSecret as never
      return Object.hasOwn(secrets, name) ? secrets[name] : null
    },
    writeSecret: async (name, value) => {
      secrets[name] = value
    },
    protection: async () => ({ status: options.protection ?? 'os-keyring' }),
    env: () => options.env,
    notifyUnprotected: () => { notifications.push('unprotected') },
    restart: () => {
      restarts += 1
      if (options.restartFails === true) throw new Error('spawn failed')
    },
    onEffective: (value) => { effective.push(value) },
    log: (message) => { logs.push(message) },
    debounceMs: options.debounceMs ?? 5,
  })
  return {
    key,
    settings,
    secrets,
    effective,
    notifications,
    writes,
    logs,
    restarts: () => restarts,
    lastEffective: () => effective.at(-1),
  }
}

/** Waits past the debounce, so a scheduled restart has run. */
function settle(ms = 60): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

test('a pasted key is stored as a secret and the plaintext setting is blanked', async () => {
  const h: Harness = harness({ settings: { [ZHUQUE_SETTING_KEY]: '  pasted-key  ' } })
  await h.key.migrate()
  assert.equal(h.secrets[ZHUQUE_SECRET_KEY], 'pasted-key', 'the trimmed key is in the secrets file')
  assert.equal(h.settings[ZHUQUE_SETTING_KEY], '', 'the plaintext does not stay in the settings')
  assert.deepEqual(h.writes, [ZHUQUE_SETTING_KEY], 'the setting was written once, to blank it')
  assert.equal(h.lastEffective(), 'pasted-key', 'the stored secret is the effective key')
  assert.deepEqual(h.notifications, [], 'a protected keyring needs no warning')
  await settle()
  h.key.dispose()
})

test('without a keyring the key is not stored, the setting is kept and the writer is told', async () => {
  const h: Harness = harness({
    settings: { [ZHUQUE_SETTING_KEY]: 'pasted-key' },
    protection: 'unavailable',
  })
  await h.key.migrate()
  assert.deepEqual(h.secrets, {}, 'nothing was written to an unprotected secrets file')
  assert.equal(h.settings[ZHUQUE_SETTING_KEY], 'pasted-key', 'the pasted key is not dropped silently')
  assert.deepEqual(h.writes, [], 'the setting was left alone')
  assert.deepEqual(h.notifications, ['unprotected'], 'the writer is told once')
  assert.deepEqual(h.effective, [], 'a key that was not stored never becomes the effective key')
  await settle()
  h.key.dispose()
})

test('the effective key is the stored secret, and the ambient variable only when it is absent', async () => {
  const stored = harness({ secrets: { [ZHUQUE_SECRET_KEY]: 'secret-key' }, env: 'env-key' })
  await stored.key.migrate()
  assert.equal(stored.lastEffective(), 'secret-key', 'the stored secret wins over the variable')
  await settle()
  stored.key.dispose()

  const fallback = harness({ env: ' env-key ' })
  await fallback.key.migrate()
  assert.equal(fallback.lastEffective(), 'env-key', 'an empty secrets file falls back to the variable')
  await settle()
  fallback.key.dispose()

  const neither = harness({})
  await neither.key.migrate()
  assert.deepEqual(neither.effective, [], 'no secret and no variable leaves the detector off')
  assert.equal(neither.restarts(), 0, 'nothing changed, so nothing restarted')
  await settle()
  neither.key.dispose()
})

test('a stored key read back as { value } is the effective key too, not a fall back to the variable', async () => {
  // `secrets.get` answers with the string through the worker wrapper and with `{ value }` as the
  // host method's own result. Reading only the string would make a stored key look absent, and
  // the key would then never take effect — so both shapes must land here.
  const h: Harness = harness({ rawSecret: { value: ' sk-wrapped ' }, env: 'env-key' })
  await h.key.migrate()
  assert.equal(h.lastEffective(), 'sk-wrapped', 'the wrapped value is unwrapped, not treated as absent')
  assert.deepEqual(h.notifications, [], 'reading a stored key needs no warning')
  assert.deepEqual(h.writes, [], 'nothing had to be migrated')
  await settle()
  assert.equal(h.restarts(), 1, 'the key appearing restarts the servers once, and that is all')
  h.key.dispose()
})

test('a changed key restarts the running servers once, however many events it causes', async () => {
  const h: Harness = harness({ debounceMs: 20 })
  await h.key.migrate()
  assert.equal(h.restarts(), 0, 'nothing is configured yet, so nothing restarts')

  h.secrets[ZHUQUE_SECRET_KEY] = 'first-key'
  await h.key.migrate()
  // The settings write during a migration comes back as another change event.
  await h.key.migrate()
  await h.key.migrate()
  await settle()
  assert.equal(h.restarts(), 1, 'three events inside the debounce restart once')
  assert.equal(h.lastEffective(), 'first-key')

  await h.key.migrate()
  await settle()
  assert.equal(h.restarts(), 1, 'the same key again is not a change')

  h.secrets[ZHUQUE_SECRET_KEY] = 'second-key'
  await h.key.migrate()
  await settle()
  assert.equal(h.restarts(), 2, 'a second change restarts again')
  h.key.dispose()
})

test('a failed restart is logged and never thrown at the settings change', async () => {
  const h: Harness = harness({ debounceMs: 5, restartFails: true })
  await h.key.migrate()
  h.secrets[ZHUQUE_SECRET_KEY] = 'first-key'
  await h.key.migrate()
  await settle()
  assert.equal(h.restarts(), 1, 'the restart was attempted')
  assert.ok(
    h.logs.some((line) => line.includes('restart after the Zhuque key changed failed')),
    'the failure is logged, because the key is stored either way',
  )
  h.key.dispose()
})

test('the fingerprint identifies the key without carrying it', () => {
  assert.equal(keyFingerprint(''), 'none', 'no key at all is its own fixed answer')
  assert.equal(keyFingerprint('   '), 'none', 'a blank key is no key')
  assert.equal(keyFingerprint(' sk-live '), keyFingerprint('sk-live'), 'surrounding space is not part of the key')
  assert.notEqual(keyFingerprint('sk-live'), keyFingerprint('sk-other'), 'two keys must not collide by accident')
  assert.equal(keyFingerprint('sk-live').includes('sk-live'), false, 'the key itself never appears in it')
  assert.match(keyFingerprint('sk-live'), /^[0-9a-f]{64}$/, 'it is a sha256 hex digest')
})

test('a secrets file that cannot be read is not a missing key: nothing moves', async () => {
  let unreadable = false
  const h: Harness = harness({
    secrets: { [ZHUQUE_SECRET_KEY]: 'first-key' },
    env: 'env-key',
    secretReadFails: () => unreadable,
  })
  const first = await h.key.migrate()
  assert.equal(first.keyReliable, true, 'a read that worked is reported as reliable')
  await settle()
  assert.equal(h.restarts(), 1, 'the key appearing restarts the servers once')

  unreadable = true
  const second = await h.key.migrate()
  assert.equal(second.keyReliable, false, 'a failed read is reported as unreliable')
  await settle()
  assert.equal(h.restarts(), 1, 'and restarts nothing, not even after the debounce')
  assert.equal(h.lastEffective(), 'first-key', 'the variable must not stand in for the stored key')
  assert.ok(
    h.logs.some((line) => line.includes('could not read the Zhuque secret; key unchanged')),
    'the writer is told the key was left alone',
  )

  // The known value is still the old one: the same key read again is not a change.
  unreadable = false
  await h.key.migrate()
  await settle()
  assert.equal(h.restarts(), 1, 'a failed read must not make the unchanged key look new')
  h.key.dispose()
})

test('a failed read publishes no key at all, not the ambient variable', async () => {
  const h: Harness = harness({ env: 'env-key', secretReadFails: () => true })
  const result = await h.key.migrate()
  assert.equal(result.keyReliable, false)
  assert.deepEqual(h.effective, [], 'no effective key comes out of a read that failed')
  await settle()
  assert.equal(h.restarts(), 0, 'and nothing restarts')
  h.key.dispose()
})
