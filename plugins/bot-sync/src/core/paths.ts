// Where everything lives on this machine. Orca gives a plugin no data-directory API, so the paths
// are derived once here: `<userData>` from the running module's location, the active profile from
// Orca's profile index, and the Bot root from Orca's own cross-platform rule.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

/** `<publisher>.<id>`, the key Orca files this plugin's data under. */
export const PLUGIN_KEY = 'dale0525.bot-sync'

const PROFILE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

export interface RuntimePaths {
  userData: string
  pluginDataDir: string
  profileDir: string
  activeProfileId: string
  dbPath: string
  botsRoot: string
  repoCacheDir: string
}

export interface RuntimePathOptions {
  /** Defaults to this module's own URL, which sits inside the installed plugin copy. */
  moduleUrl?: string
  platform?: NodeJS.Platform
  homeDir?: string
  env?: Record<string, string | undefined>
  /** Skips the derivation; used by tests and by any caller that already knows the folder. */
  userData?: string
}

function appDataDir(
  platform: NodeJS.Platform,
  home: string,
  env: Record<string, string | undefined>,
): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support')
  if (platform === 'win32') {
    return env.APPDATA && (win32.isAbsolute(env.APPDATA) || isAbsolute(env.APPDATA))
      ? env.APPDATA
      : join(home, 'AppData', 'Roaming')
  }
  return env.XDG_CONFIG_HOME || join(home, '.config')
}

function defaultUserData(
  platform: NodeJS.Platform,
  home: string,
  env: Record<string, string | undefined>,
): string {
  return join(appDataDir(platform, home, env), 'orca')
}

/**
 * The installed plugin copy lives at `<userData>/plugins/<pluginKey>/<contentHash>/`, so the first
 * ancestor that looks like an Orca user-data folder is `<userData>` itself. A development load puts
 * the module elsewhere, hence the platform fallback.
 */
function deriveUserData(
  moduleUrl: string,
  platform: NodeJS.Platform,
  home: string,
  env: Record<string, string | undefined>,
): string {
  let dir: string
  try {
    dir = dirname(fileURLToPath(moduleUrl))
  } catch {
    return defaultUserData(platform, home, env)
  }
  for (let depth = 0; depth < 8; depth += 1) {
    if (
      existsSync(join(dir, 'orca-profile-index.json')) ||
      (existsSync(join(dir, 'profiles')) && existsSync(join(dir, 'plugins')))
    ) {
      return dir
    }
    const parent = resolve(dir, '..')
    if (parent === dir) break
    dir = parent
  }
  return defaultUserData(platform, home, env)
}

/** Orca's own rule: a known app-data root means Bots live in `<home>/.orca/bots`. */
export function resolveBotsRoot(options: {
  userData: string
  platform?: NodeJS.Platform
  homeDir?: string
  env?: Record<string, string | undefined>
}): string {
  const platform = options.platform ?? process.platform
  const home = options.homeDir ?? homedir()
  const env = options.env ?? process.env
  const appData = appDataDir(platform, home, env)
  const xdgData = env.XDG_DATA_HOME || join(home, '.local', 'share')
  const normalize = (value: string) => value.replace(/\\/g, '/').toLowerCase()
  const candidates = [
    join(appData, 'orca'),
    join(appData, 'orca-dev'),
    join(home, '.orca'),
    join(xdgData, 'Orca'),
  ]
  const known = candidates.some((candidate) => normalize(candidate) === normalize(options.userData))
  return known ? join(home, '.orca', 'bots') : join(options.userData, 'bots')
}

/** `<pluginDataDir>/sync-headers.json`, beside `pending-ops.json` and `last-apply-result.json`. */
export function syncHeadersPathOf(pluginDataDir: string): string {
  return join(pluginDataDir, 'sync-headers.json')
}

/** `orca-profile-index.json`, then its `.bak`, then Orca's own `local-default` fallback. */
export function readActiveProfileId(userData: string): string {
  for (const name of ['orca-profile-index.json', 'orca-profile-index.json.bak']) {
    const file = join(userData, name)
    if (!existsSync(file)) continue
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
        activeProfileId?: unknown
        profiles?: { id?: unknown }[]
      }
      const id = parsed.activeProfileId
      if (typeof id !== 'string' || !PROFILE_ID_RE.test(id)) continue
      const profiles = Array.isArray(parsed.profiles) ? parsed.profiles : []
      if (!profiles.some((profile) => profile && profile.id === id)) continue
      return id
    } catch {
      continue
    }
  }
  return 'local-default'
}

export function resolveRuntimePaths(options: RuntimePathOptions = {}): RuntimePaths {
  const platform = options.platform ?? process.platform
  const home = options.homeDir ?? homedir()
  const env = options.env ?? (process.env as Record<string, string | undefined>)
  const userData =
    options.userData ??
    (env.ORCA_USER_DATA_PATH?.trim() || deriveUserData(options.moduleUrl ?? import.meta.url, platform, home, env))
  const activeProfileId = readActiveProfileId(userData)
  const profileDir = join(userData, 'profiles', activeProfileId)
  const pluginDataDir = join(userData, 'plugins-data', PLUGIN_KEY)
  return {
    userData,
    pluginDataDir,
    profileDir,
    activeProfileId,
    dbPath: join(profileDir, 'profile-state.db'),
    botsRoot: resolveBotsRoot({ userData, platform, homeDir: home, env }),
    repoCacheDir: join(pluginDataDir, 'repo-cache'),
  }
}
