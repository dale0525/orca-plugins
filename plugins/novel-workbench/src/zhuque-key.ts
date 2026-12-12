/**
 * The Zhuque detector key: one pasted setting, one encrypted secret, one process variable.
 *
 * The key must not stay in a plugin setting. A setting is plain JSON on disk and the person
 * pastes a credential into it; a credential belongs in the plugin's encrypted secrets file
 * (`secrets:own`, protected by the OS keyring). So the setting stays as the *input*: the worker
 * moves whatever it finds there into the secrets file and blanks it, and the value the server
 * process runs with is read back from the secrets file, falling back to the ambient
 * `NOVEL_ZHUQUE_API_KEY` a developer or the CLI may set.
 *
 * When the system has no usable keyring, the write is refused rather than done insecurely: the
 * pasted key stays in the setting (losing it silently is worse) and the writer is told.
 *
 * A running server reads the key once, at spawn, so a change only reaches the page after a
 * restart. `restart` does that, debounced: one paste produces several change events, and the
 * restart is expensive.
 */

import { createHash } from 'node:crypto'

/** The plugin setting the writer pastes into; blanked once the key is stored. */
export const ZHUQUE_SETTING_KEY = 'zhuqueApiKey'

/** The secret the key is stored under. */
export const ZHUQUE_SECRET_KEY = 'zhuqueApiKey'

/** The variable the server process reads the key from. */
export const ZHUQUE_ENV_KEY = 'NOVEL_ZHUQUE_API_KEY'

/** Long enough to collapse one settings write and the change events it causes. */
const RESTART_DEBOUNCE_MS = 300

export type ZhuqueKeyDeps = {
  /** The plugin settings as they are now. */
  settings: () => Record<string, any>
  /** Writes one plugin setting; used to blank the plaintext one. */
  writeSetting: (key: string, value: string) => Promise<unknown>
  /** What `secrets.get` answers: the worker wrapper's unwrapped string, or the host result's
   *  `{ value }` shape. Accepting both is deliberate — see `readEffective`.
   */
  readSecret: (key: string) => Promise<string | { value?: string | null } | null>
  writeSecret: (key: string, value: string) => Promise<unknown>
  /** `os-keyring` when the secrets file is protected; anything else counts as unavailable. */
  protection: () => Promise<{ status?: string } | null>
  /** The ambient variable, for a developer or the CLI. */
  env: () => string | undefined
  /** Tells the writer the key could not be stored. */
  notifyUnprotected: () => void | Promise<void>
  /** Restarts the servers that are running, so they spawn again with the new key. */
  restart: () => void | Promise<void>
  /** Receives the effective key every time it changes. */
  onEffective: (key: string) => void
  log: (message: string) => void
  /** Overridable for tests; 300 ms in production. */
  debounceMs?: number
}

export type ZhuqueKey = {
  /** Moves a pasted key into the secrets file, then publishes the effective key. */
  migrate: () => Promise<void>
  /** Drops a pending restart, for deactivation. */
  dispose: () => void
}

/**
 * The digest of an effective key — what a server record may carry, and all of it.
 *
 * A running server reads the key once, at spawn. For a reloaded worker to notice that a process
 * is still up on an older key, the record has to say *which* key it spawned with; the digest is
 * that answer without the credential. No key ever reaches a record or a log line.
 *
 * @param key - the effective key, possibly empty.
 * @returns the sha256 hex digest, or `'none'` for no key at all.
 */
export function keyFingerprint(key: string): string {
  const trimmed = typeof key === 'string' ? key.trim() : ''
  if (trimmed === '') return 'none'
  return createHash('sha256').update(trimmed).digest('hex')
}

/**
 * @param deps - where the key comes from and what to do when it changes.
 * @returns the migration entry point and a disposer.
 */
export function createZhuqueKey(deps: ZhuqueKeyDeps): ZhuqueKey {
  const debounceMs = deps.debounceMs ?? RESTART_DEBOUNCE_MS
  let effective = ''
  let timer: ReturnType<typeof setTimeout> | null = null

  function scheduleRestart(): void {
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void Promise.resolve()
        .then(() => deps.restart())
        .catch((error) => deps.log(`restart after the Zhuque key changed failed: ${String(error)}`))
    }, debounceMs)
    ;(timer as unknown as { unref?: () => void }).unref?.()
  }

  async function readEffective(): Promise<string> {
    let stored: string | { value?: string | null } | null = null
    try {
      stored = await deps.readSecret(ZHUQUE_SECRET_KEY)
    } catch (error) {
      deps.log(`could not read the Zhuque secret: ${String(error)}`)
    }
    // `secrets.get` has two shapes in the wild: the worker wrapper hands back the string, while
    // the host method's own result is `{ value }`. Reading only the string would make a stored
    // key look absent on the other shape — the key would then silently fall back to the
    // variable and never take effect, which is the worst way for this to fail.
    const raw = typeof stored === 'string' ? stored : stored?.value
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (trimmed !== '') return trimmed
    const env = deps.env()
    return typeof env === 'string' ? env.trim() : ''
  }

  async function publish(): Promise<void> {
    const next = await readEffective()
    if (next === effective) return
    effective = next
    deps.onEffective(next)
    scheduleRestart()
  }

  async function migrate(): Promise<void> {
    const pasted = deps.settings()[ZHUQUE_SETTING_KEY]
    const plaintext = typeof pasted === 'string' ? pasted.trim() : ''
    if (plaintext !== '') {
      let status: string | undefined
      try {
        status = (await deps.protection())?.status
      } catch (error) {
        deps.log(`could not read the secrets protection status: ${String(error)}`)
      }
      if (status === 'os-keyring') {
        try {
          await deps.writeSecret(ZHUQUE_SECRET_KEY, plaintext)
          await deps.writeSetting(ZHUQUE_SETTING_KEY, '')
        } catch (error) {
          // The plaintext stays in the setting: the writer can still see and clear it, which
          // beats a key that vanished with nothing to recover it from.
          deps.log(`could not move the Zhuque key into the secrets file: ${String(error)}`)
        }
      } else {
        await deps.notifyUnprotected()
      }
    }
    await publish()
  }

  return {
    migrate,
    dispose() {
      if (timer !== null) clearTimeout(timer)
      timer = null
    },
  }
}
