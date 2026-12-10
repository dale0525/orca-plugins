/**
 * The plugin's configuration surface: one plain type, one default set, one normaliser.
 *
 * Orca renders the Settings form straight from `contributes.settings`, so there is no schema
 * library here — only the validation that keeps a hand-edited or out-of-range value from
 * poisoning a run. Every field falls back on its own, so one bad value never discards the rest.
 *
 * `idleTimeoutSec` and `runRetentionDays` both accept `0` as "disabled", so they are resolved
 * with an explicit range check rather than `||`: `||` would swallow an explicit zero and
 * silently re-enable the feature the person turned off.
 *
 * @module ux-audit/config
 */

/** Which system browser the web driver launches. */
export type BrowserChannel = 'auto' | 'chrome' | 'msedge'

/** The named viewport presets. */
export type ViewportPreset = 'desktop' | 'tablet' | 'mobile'

/** Resolved configuration of one plugin instance. */
export interface UxAuditConfig {
  /** `auto` prefers Chrome and falls back to Microsoft Edge. */
  browserChannel: BrowserChannel
  /** Explicit browser executable; empty means "probe the known install paths". */
  browserPath: string
  /** Whether the audit browser window is shown. */
  headed: boolean
  /** Viewport `ux_open` uses when the call names none. */
  defaultViewport: ViewportPreset
  /** Long edge a returned screenshot is scaled down to; never upscales. */
  targetLongEdge: number
  /** Idle seconds after which the browser context closes; `0` disables. */
  idleTimeoutSec: number
  /** Upper bound on findings kept in one report; the report states the cut. */
  maxFindings: number
  /** Days a run directory is kept; `0` disables pruning. */
  runRetentionDays: number
  /** Root of `runs/` and the default `profile/`; empty means `~/.ux-audit`. */
  dataDir: string
  /** Chrome/Edge user data directory; empty means `<data root>/profile`. */
  profileDir: string
  /** Android `adb` executable; empty resolves from `PATH` at run time. */
  adbPath: string
}

/** The documented defaults, in one place so tests and the README can cite them. */
export const CONFIG_DEFAULTS: UxAuditConfig = {
  browserChannel: 'auto',
  browserPath: '',
  headed: false,
  defaultViewport: 'desktop',
  targetLongEdge: 1280,
  idleTimeoutSec: 300,
  maxFindings: 200,
  runRetentionDays: 7,
  dataDir: '',
  profileDir: '',
  adbPath: '',
}

const BROWSER_CHANNELS: readonly BrowserChannel[] = ['auto', 'chrome', 'msedge']
const VIEWPORT_PRESETS: readonly ViewportPreset[] = ['desktop', 'tablet', 'mobile']

function stringField(value: unknown, fallback: string, maxLength = 1024): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (trimmed === '') return fallback
  return trimmed.slice(0, maxLength)
}

function enumField<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && allowed.includes(value as T) ? (value as T) : fallback
}

function booleanField(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * Read an integer inside an inclusive range.
 *
 * `0` survives whenever `min` allows it; only a non-number, non-integer, non-finite or
 * out-of-range value falls back. A fractional value is rounded instead of discarded, because
 * the settings form is the only author and a rounded value is still the value meant.
 */
function integerField(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const rounded = Math.round(value)
  if (rounded < min || rounded > max) return fallback
  return rounded
}

/**
 * Turn whatever `orca.settings.get()` returned into a complete configuration.
 *
 * Field by field: an unknown or out-of-range value falls back to its default instead of
 * failing activation, because a plugin that cannot start cannot show the person what to fix.
 *
 * @param raw - the settings record as Orca stored it.
 * @returns the resolved configuration.
 */
export function normalizeSettings(raw: Record<string, unknown> | undefined): UxAuditConfig {
  const settings = raw ?? {}
  return {
    browserChannel: enumField(settings.browserChannel, BROWSER_CHANNELS, CONFIG_DEFAULTS.browserChannel),
    browserPath: stringField(settings.browserPath, CONFIG_DEFAULTS.browserPath),
    headed: booleanField(settings.headed, CONFIG_DEFAULTS.headed),
    defaultViewport: enumField(settings.defaultViewport, VIEWPORT_PRESETS, CONFIG_DEFAULTS.defaultViewport),
    targetLongEdge: integerField(settings.targetLongEdge, CONFIG_DEFAULTS.targetLongEdge, 320, 8192),
    idleTimeoutSec: integerField(settings.idleTimeoutSec, CONFIG_DEFAULTS.idleTimeoutSec, 0, 86_400),
    maxFindings: integerField(settings.maxFindings, CONFIG_DEFAULTS.maxFindings, 1, 10_000),
    runRetentionDays: integerField(settings.runRetentionDays, CONFIG_DEFAULTS.runRetentionDays, 0, 3650),
    dataDir: stringField(settings.dataDir, CONFIG_DEFAULTS.dataDir),
    profileDir: stringField(settings.profileDir, CONFIG_DEFAULTS.profileDir),
    adbPath: stringField(settings.adbPath, CONFIG_DEFAULTS.adbPath),
  }
}
