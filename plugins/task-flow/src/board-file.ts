// The full-width board needs a real file to open in an editor tab, and that file must never land in
// the user's Git project. So the anchor document lives in this plugin's own data folder
// (`<userData>/plugins-data/<pluginKey>/board.taskflow`), which Orca owns and Git ignores.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const PLUGIN_KEY = 'dale0525.task-flow'
export const BOARD_FILE_NAME = 'board.taskflow'
/** The folder Orca shows in its sidebar when it opens a file outside every workspace. */
export const BOARD_FOLDER_NAME = 'Task Flow'

const BOARD_DOCUMENT = `${JSON.stringify(
  {
    version: 1,
    kind: 'task-flow-board',
    note: 'This file only anchors the full-width board editor. The board reads live state from the Task Flow worker; this document is not the source of truth.',
  },
  null,
  2,
)}\n`

export type PathEnv = Record<string, string | undefined>

/** Orca passes `ORCA_USER_DATA_PATH` to a plugin worker; the platform default is the fallback. */
export function userDataDir(env: PathEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const fromEnv = env.ORCA_USER_DATA_PATH?.trim()
  if (fromEnv && fromEnv.length > 0) return fromEnv
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || homedir()
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'orca')
  if (platform === 'win32') return join(env.APPDATA?.trim() || join(home, 'AppData', 'Roaming'), 'orca')
  return join(env.XDG_CONFIG_HOME?.trim() || join(home, '.config'), 'orca')
}

export function pluginDataDir(env: PathEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return join(userDataDir(env, platform), 'plugins-data', PLUGIN_KEY)
}

/** Creates the anchor document when absent and returns its absolute path. */
export function ensureBoardFile(dir: string): string {
  const folder = join(dir, BOARD_FOLDER_NAME)
  const path = join(folder, BOARD_FILE_NAME)
  if (!existsSync(path)) {
    mkdirSync(folder, { recursive: true })
    writeFileSync(path, BOARD_DOCUMENT, 'utf8')
  }
  return path
}

/**
 * Whether a workspace path is the board's folder. `workspace.list` echoes the path back the way the
 * platform spells it, so a trailing separator, `\` vs `/`, a Windows/macOS case difference, or a
 * macOS `/var` → `/private/var` symlink must not turn the one global board workspace into「未注册」
 * on every click.
 */
export function sameFolderPath(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const fold = (value: string): string => {
    let text = value.trim().replace(/\\/g, '/')
    while (text.length > 1 && text.endsWith('/')) text = text.slice(0, -1)
    // Resolve a real path so a symlinked prefix (macOS /var → /private/var) compares equal; a path
    // that does not exist yet cannot be resolved, so fall back to the literal spelling.
    try {
      if (text.length > 0 && existsSync(text)) text = realpathSync(text).replace(/\\/g, '/')
    } catch {
      // Keep the literal spelling when the path cannot be resolved.
    }
    return platform === 'darwin' || platform === 'win32' ? text.toLowerCase() : text
  }
  const a = fold(left)
  return a.length > 0 && a === fold(right)
}
