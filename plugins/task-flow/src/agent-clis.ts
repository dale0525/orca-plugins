// Agent CLI environment manager (view F): a static catalog of official CLIs, safe PATH/common-dir
// version probing with a whitelisted environment, package-manager detection, immutable whitelist
// install/update commands, and a cancellable streaming runner. Nothing here ever runs a shell string,
// elevates privileges, or edits a shell profile.
import { execFile as execFileCallback, spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  AgentCliActiveRunView,
  AgentCliCommand,
  AgentCliItemView,
  AgentCliManagerView,
  AgentCliProgress,
  AgentCliRunResult,
  AgentCliSource,
  PackageManagerId,
  RawInstalledAgent,
} from './protocol.ts'
import { planSpawn, type ExecFileFn } from './orca-cli.ts'

export type { AgentCliActiveRunView, AgentCliCommand, AgentCliItemView, AgentCliManagerView, AgentCliRunResult }

export type AgentCliCatalogEntry = {
  id: string
  name: string
  command: string
  versionArgs: string[]
  source: AgentCliSource
  packageName?: string
  brewFormula?: string
  brewCask?: string
  wingetId?: string
  /** Shown when no package manager is available (display only, never executed). */
  manualCommand: string
  /** Alternate executable names probed after the primary command (e.g. dsh-tui for dsh). */
  fallbackCommands?: string[]
  /** Common install locations relative to the user's home, probed after PATH. */
  commonPaths?: string[]
}

/**
 * The static official CLI catalog. `source: 'orca'` entries are covered by Orca's own managed
 * updater table; `source: 'external'` entries (e.g. `pi`) are not, and are installed/updated here via
 * the user's existing package manager. Every package/formula id is a fixed literal — never input.
 */
export const AGENT_CLI_CATALOG: readonly AgentCliCatalogEntry[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@anthropic-ai/claude-code',
    wingetId: 'Anthropic.ClaudeCode',
    manualCommand: 'npm install -g @anthropic-ai/claude-code@latest',
    commonPaths: ['.local/bin/claude', '.claude/local/claude'],
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    command: 'codex',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@openai/codex',
    brewCask: 'codex',
    wingetId: 'OpenAI.Codex',
    manualCommand: 'npm install -g @openai/codex@latest',
    commonPaths: ['.local/bin/codex', '.cargo/bin/codex'],
  },
  {
    id: 'grok',
    name: 'Grok CLI',
    command: 'grok',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@xai-official/grok',
    wingetId: 'xAI.GrokBuild',
    manualCommand: 'npm install -g @xai-official/grok@latest',
    commonPaths: ['.grok/bin/grok', '.local/bin/grok'],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: 'opencode-ai',
    brewFormula: 'opencode',
    manualCommand: 'npm install -g opencode-ai',
    commonPaths: ['.opencode/bin/opencode', '.local/bin/opencode'],
  },
  {
    id: 'opencode2',
    name: 'OpenCode 2',
    command: 'opencode2',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@opencode/cli',
    manualCommand: 'npm install -g @opencode/cli@latest',
    commonPaths: ['.opencode/bin/opencode2', '.local/bin/opencode2'],
  },
  {
    id: 'omp',
    name: 'OMP',
    command: 'omp',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@oh-my-pi/pi-coding-agent',
    manualCommand: 'npm install -g @oh-my-pi/pi-coding-agent@latest',
    commonPaths: ['.local/bin/omp'],
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot CLI',
    command: 'copilot',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@github/copilot',
    manualCommand: 'npm install -g @github/copilot@latest',
    commonPaths: ['.local/bin/copilot'],
  },
  {
    id: 'kimi',
    name: 'Kimi Code',
    command: 'kimi',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@moonshot-ai/kimi-code',
    brewFormula: 'kimi-code',
    manualCommand: 'npm install -g @moonshot-ai/kimi-code@latest',
    commonPaths: ['.local/bin/kimi'],
  },
  {
    id: 'cursor',
    name: 'Cursor Agent',
    command: 'cursor-agent',
    versionArgs: ['--version'],
    source: 'orca',
    manualCommand: 'curl https://cursor.com/install -fsS | bash',
    commonPaths: ['.local/bin/cursor-agent'],
  },
  {
    id: 'aug',
    name: 'Auggie',
    command: 'auggie',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@augmentcode/auggie',
    manualCommand: 'npm install -g @augmentcode/auggie@latest',
    commonPaths: ['.local/bin/auggie'],
  },
  {
    id: 'kilo',
    name: 'Kilo Code',
    command: 'kilo',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@kilocode/cli',
    manualCommand: 'npm install -g @kilocode/cli@latest',
    commonPaths: ['.local/bin/kilo'],
  },
  {
    id: 'mimo-code',
    name: 'MiMo Code',
    command: 'mimo',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@mimo-ai/cli',
    brewFormula: 'mimo-code',
    manualCommand: 'npm install -g @mimo-ai/cli@latest',
    commonPaths: ['.local/bin/mimo'],
  },
  {
    id: 'qwen-code',
    name: 'Qwen Code',
    command: 'qwen',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@qwen-code/qwen-code',
    brewFormula: 'qwen-code',
    manualCommand: 'npm install -g @qwen-code/qwen-code@latest',
    commonPaths: ['.local/bin/qwen'],
  },
  {
    id: 'codebuddy',
    name: 'CodeBuddy Code',
    command: 'codebuddy',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@tencent-ai/codebuddy-code',
    manualCommand: 'npm install -g @tencent-ai/codebuddy-code@latest',
    commonPaths: ['.local/bin/codebuddy'],
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    command: 'agy',
    versionArgs: ['--version'],
    source: 'orca',
    manualCommand: '请通过 Antigravity 官方安装包安装 CLI（agy）',
    commonPaths: ['.local/bin/agy'],
  },
  {
    id: 'dsh',
    name: 'DeepSeek Harness',
    command: 'dsh',
    versionArgs: ['--version'],
    source: 'orca',
    packageName: '@deepseek-ai/dsh',
    manualCommand: 'npm install -g @deepseek-ai/dsh@latest',
    fallbackCommands: ['dsh-tui'],
    commonPaths: ['.local/bin/dsh', '.dsh/bin/dsh'],
  },
  {
    id: 'zcode',
    name: 'ZCode',
    command: 'zcode',
    versionArgs: ['--version'],
    source: 'orca',
    manualCommand: '请通过 ZCode 官方安装指引安装 CLI（zcode）',
    commonPaths: ['.zcode/bin/zcode', '.local/bin/zcode'],
  },
  {
    id: 'muse',
    name: 'Muse',
    command: 'muse',
    versionArgs: ['--version'],
    source: 'orca',
    manualCommand: '请通过 Muse 官方安装指引安装 CLI（muse）',
    commonPaths: ['.muse/bin/muse', '.local/bin/muse'],
  },
  {
    id: 'minimax-code',
    name: 'MiniMax Code',
    command: 'mcode',
    versionArgs: ['--version'],
    source: 'orca',
    manualCommand: '请通过 MiniMax Code 官方安装指引安装 CLI（mcode）',
    commonPaths: ['.minimax-code/bin/mcode', '.local/bin/mcode'],
  },
  {
    id: 'hermes',
    name: 'Hermes',
    command: 'hermes',
    versionArgs: ['--version'],
    source: 'orca',
    manualCommand: 'hermes update',
    commonPaths: ['.hermes/bin/hermes', '.local/bin/hermes'],
  },
  {
    id: 'pi',
    name: 'Pi',
    command: 'pi',
    versionArgs: ['--version'],
    source: 'external',
    packageName: '@earendil-works/pi-coding-agent',
    manualCommand: 'npm install -g @earendil-works/pi-coding-agent@latest',
    commonPaths: ['.pi/agent/bin/pi', '.local/bin/pi'],
  },
]

/** The environment keys a package-manager probe or install child may see (no unrelated secrets). */
export const TOOLCHAIN_ENV_KEYS = [
  'PATH',
  'Path',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'SystemRoot',
  'ComSpec',
  'PATHEXT',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'TERM',
  'SHELL',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'NPM_CONFIG_PREFIX',
  'PNPM_HOME',
  'VOLTA_HOME',
  'BUN_INSTALL',
  'CARGO_HOME',
  'RUSTUP_HOME',
  'MISE_DATA_DIR',
  'MISE_CONFIG_DIR',
  'MISE_CACHE_DIR',
  'MISE_STATE_DIR',
  'HOMEBREW_PREFIX',
]

/** Manager probe preference per platform: existing user toolchains first, no elevation. */
export function managerOrderFor(platform: NodeJS.Platform = process.platform): PackageManagerId[] {
  if (platform === 'win32') return ['npm', 'pnpm', 'yarn', 'winget', 'mise', 'brew']
  return ['npm', 'pnpm', 'yarn', 'brew', 'mise', 'winget']
}

/** The executable name a manager needs on the given platform (Windows batch shims go through planSpawn). */
export function managerFile(manager: PackageManagerId, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    if (manager === 'npm' || manager === 'pnpm' || manager === 'yarn') return `${manager}.cmd`
    if (manager === 'winget') return 'winget.exe'
  }
  return manager
}

export type AgentCliCommandOptions = { version?: string | null }

function semverMajor(version: string | null | undefined): number | null {
  const match = /^v?(\d+)\./.exec(String(version ?? '').trim())
  return match ? Number(match[1]) : null
}

/**
 * Version-aware package name: OpenCode 2.x moved to `@opencode/cli`, while 1.x stays on
 * `opencode-ai`. Unknown versions keep the catalog default so no unconfirmed name is fabricated.
 */
export function resolvePackageName(
  entry: AgentCliCatalogEntry,
  version?: string | null,
): string | undefined {
  if (entry.id === 'opencode') {
    const major = semverMajor(version)
    if (major !== null && major >= 2) return '@opencode/cli'
    return entry.packageName ?? 'opencode-ai'
  }
  return entry.packageName
}

/** Manual fallback follows the same version-aware package name for OpenCode. */
export function manualCommandFor(entry: AgentCliCatalogEntry, version?: string | null): string {
  if (entry.id === 'opencode' && resolvePackageName(entry, version) === '@opencode/cli') {
    return 'npm install -g @opencode/cli@latest'
  }
  return entry.manualCommand
}

/**
 * Original-channel / official manual guidance for an installed CLI whose ownership is native or
 * unknown. Never guesses an npm/pnpm/brew command for an install we do not own.
 */
export function officialManualCommand(entry: AgentCliCatalogEntry): string {
  if (!/^(npm|pnpm|yarn|brew|mise|winget)\b/i.test(entry.manualCommand)) return entry.manualCommand
  return `请通过 ${entry.name} 官方安装指引或原安装渠道更新（${entry.command}）`
}

/** Static, whitelist-only argument arrays for one catalog entry + manager + action. */
export function commandArgsFor(
  entry: AgentCliCatalogEntry,
  manager: PackageManagerId,
  action: 'install' | 'update',
  options: AgentCliCommandOptions = {},
): string[] | null {
  const pkg = resolvePackageName(entry, options.version)
  if (manager === 'npm' && pkg) return ['install', '-g', `${pkg}@latest`]
  if (manager === 'pnpm' && pkg) return ['add', '-g', `${pkg}@latest`]
  if (manager === 'yarn' && pkg) return ['global', 'add', `${pkg}@latest`]
  if (manager === 'mise' && pkg) return ['use', '-g', `npm:${pkg}@latest`]
  if (manager === 'brew') {
    if (entry.brewCask) {
      return action === 'update'
        ? ['upgrade', '--cask', entry.brewCask]
        : ['install', '--cask', entry.brewCask]
    }
    if (entry.brewFormula) {
      return action === 'update'
        ? ['upgrade', entry.brewFormula]
        : ['install', entry.brewFormula]
    }
    return null
  }
  if (manager === 'winget' && entry.wingetId) {
    return action === 'update'
      ? ['upgrade', '-e', '--id', entry.wingetId]
      : ['install', '-e', '--id', entry.wingetId]
  }
  return null
}

/** The immutable server-side command plan for one CLI (never accepts caller-supplied arguments). */
export function resolveAgentCliCommand(
  entry: AgentCliCatalogEntry,
  manager: PackageManagerId,
  action: 'install' | 'update',
  platform: NodeJS.Platform = process.platform,
  options: AgentCliCommandOptions = {},
): AgentCliCommand | null {
  const args = commandArgsFor(entry, manager, action, options)
  if (!args) return null
  const file = managerFile(manager, platform)
  return { manager, file, args, display: `${manager} ${args.join(' ')}` }
}

export function findAgentCliEntry(cliId: string): AgentCliCatalogEntry | null {
  const wanted = (cliId ?? '').trim().toLowerCase()
  if (!wanted) return null
  return AGENT_CLI_CATALOG.find((entry) => entry.id.toLowerCase() === wanted) ?? null
}

/** Whitelisted environment with the user's common bin dirs appended to PATH for probe/install. */
export function toolchainEnv(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const key of TOOLCHAIN_ENV_KEYS) {
    if (env[key] !== undefined) out[key] = env[key]
  }
  const separator = platform === 'win32' ? ';' : ':'
  // Windows environments can carry both `PATH` and `Path`; merge both before deduping so the child
  // sees every directory and the env object never keeps two case-variant keys.
  const rawPath =
    platform === 'win32'
      ? [out.PATH, out.Path].filter((value): value is string => typeof value === 'string').join(';')
      : (out.PATH ?? out.Path ?? '')
  if (platform === 'win32') {
    delete out.PATH
    delete out.Path
  }
  const existing = rawPath.split(separator).filter(Boolean)
  const common = commonBinDirs(home, platform)
  const merged: string[] = []
  const seen = new Set<string>()
  for (const dir of [...existing, ...common]) {
    if (!dir) continue
    const key = platform === 'win32' ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(dir)
  }
  const pathKey = platform === 'win32' ? 'Path' : out.PATH !== undefined || out.Path === undefined ? 'PATH' : 'Path'
  out[pathKey] = merged.join(separator)
  return out
}

export function commonBinDirs(home: string, platform: NodeJS.Platform = process.platform): string[] {
  const dirs = [
    join(home, '.local', 'bin'),
    join(home, 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.cargo', 'bin'),
  ]
  if (platform === 'darwin') dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin')
  else if (platform === 'win32') dirs.push(join(home, 'AppData', 'Roaming', 'npm'))
  else dirs.push('/usr/local/bin', '/usr/bin', '/bin')
  return dirs
}

/** Extracts the first semver-looking token from a `--version` output. */
export function parseVersionText(text: string | null | undefined): string | null {
  const match = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(text ?? '')
  return match ? match[1]! : null
}

export type AgentCliProbeDeps = {
  execFile: ExecFileFn
  env?: Record<string, string | undefined>
  platform?: NodeJS.Platform
  home?: string
  exists?: (path: string) => boolean
  realpath?: (path: string) => string
  now?: () => number
  /** Checked between probes so a cancelled run stops probing promptly. */
  shouldAbort?: () => boolean
}

async function runProbe(
  execFile: ExecFileFn,
  file: string,
  args: string[],
  env: Record<string, string | undefined>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const result = await execFile(file, args, { timeoutMs: 5_000, maxBuffer: 256 * 1024, env })
    return { code: result.code, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
  } catch (error) {
    return { code: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }
  }
}

/** Probes which package managers exist on this host, in the platform's preference order. */
export async function probePackageManagers(deps: AgentCliProbeDeps): Promise<AgentCliManagerView[]> {
  const platform = deps.platform ?? process.platform
  const home = deps.home?.trim() || deps.env?.HOME?.trim() || deps.env?.USERPROFILE?.trim() || homedir()
  const env = toolchainEnv(deps.env ?? process.env, home, platform)
  const managers: AgentCliManagerView[] = []
  for (const manager of managerOrderFor(platform)) {
    if (deps.shouldAbort?.()) break
    const result = await runProbe(deps.execFile, managerFile(manager, platform), ['--version'], env)
    const ok = result.code === 0
    managers.push({
      id: manager,
      available: ok,
      ...(ok ? { version: parseVersionText(`${result.stdout}\n${result.stderr}`) } : {}),
    })
  }
  return managers
}

async function resolveBinaryPath(
  execFile: ExecFileFn,
  candidateFile: string,
  isAbsoluteCandidate: boolean,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  realpath: (path: string) => string,
): Promise<string | null> {
  let found: string | null = null
  if (isAbsoluteCandidate) {
    found = candidateFile
  } else {
    const locator = platform === 'win32' ? 'where' : 'which'
    const located = await runProbe(execFile, locator, [candidateFile], env)
    if (located.code === 0) {
      const first = located.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean)
      if (first) found = first
    }
  }
  if (!found) return null
  try {
    return realpath(found)
  } catch {
    return found
  }
}

/** Probes one CLI's version via PATH first, then fallbacks and catalog common install locations. */
export async function probeAgentCli(
  entry: AgentCliCatalogEntry,
  deps: AgentCliProbeDeps,
): Promise<{ installed: boolean; version: string | null; path: string | null }> {
  const platform = deps.platform ?? process.platform
  const home = deps.home?.trim() || deps.env?.HOME?.trim() || deps.env?.USERPROFILE?.trim() || homedir()
  const env = toolchainEnv(deps.env ?? process.env, home, platform)
  const exists = deps.exists ?? ((path: string) => existsSync(path))
  const realpath = deps.realpath ?? ((path: string) => realpathSync(path))
  const candidates: { file: string; args: string[]; check?: boolean }[] = []
  for (const command of [entry.command, ...(entry.fallbackCommands ?? [])]) {
    candidates.push({ file: command, args: entry.versionArgs })
    if (platform === 'win32') {
      candidates.push({ file: `${command}.cmd`, args: entry.versionArgs })
      candidates.push({ file: `${command}.exe`, args: entry.versionArgs })
    }
  }
  for (const relative of entry.commonPaths ?? []) {
    const base = join(home, relative)
    if (platform === 'win32') {
      candidates.push({ file: `${base}.exe`, args: entry.versionArgs, check: true })
      candidates.push({ file: `${base}.cmd`, args: entry.versionArgs, check: true })
      candidates.push({ file: base, args: entry.versionArgs, check: true })
    } else {
      candidates.push({ file: base, args: entry.versionArgs, check: true })
    }
  }
  for (const candidate of candidates) {
    if (candidate.check && !exists(candidate.file)) continue
    const result = await runProbe(deps.execFile, candidate.file, candidate.args, env)
    if (result.code === 0) {
      const version = parseVersionText(`${result.stdout}\n${result.stderr}`)
      const path = await resolveBinaryPath(deps.execFile, candidate.file, candidate.check === true, env, platform, realpath)
      return { installed: true, version, path }
    }
    // A binary that answers with a non-zero code but printed a version still exists on this host.
    const version = parseVersionText(`${result.stdout}\n${result.stderr}`)
    if (candidate.check && version) {
      const path = await resolveBinaryPath(deps.execFile, candidate.file, true, env, platform, realpath)
      return { installed: true, version, path }
    }
  }
  return { installed: false, version: null, path: null }
}

/** Classifies a real binary path into the package manager that owns it (or `native`). */
export function detectPackageManagerFromPath(
  binaryPath: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): PackageManagerId | 'native' | null {
  if (!binaryPath) return null
  const normalized = (platform === 'win32' ? binaryPath.replace(/\\/g, '/') : binaryPath).toLowerCase()
  // Package-owner directories win over the manager prefix: e.g. Homebrew's global npm packages live
  // under /opt/homebrew/lib/node_modules and are npm-owned, not brew-owned.
  if (
    normalized.includes('/.pnpm/') ||
    normalized.includes('/pnpm/') ||
    normalized.includes('library/pnpm/') ||
    normalized.includes('appdata/local/pnpm/')
  ) {
    return 'pnpm'
  }
  if (normalized.includes('/.yarn/') || normalized.includes('/yarn/global/') || normalized.includes('/yarn/bin/')) {
    return 'yarn'
  }
  if (
    normalized.includes('/node_modules/') ||
    normalized.includes('/.npm-global/') ||
    normalized.includes('/npm-global/') ||
    normalized.includes('appdata/roaming/npm/')
  ) {
    return 'npm'
  }
  if (normalized.includes('/mise/') || normalized.includes('/.local/share/mise/')) return 'mise'
  if (normalized.includes('/microsoft/winget/')) return 'winget'
  if (
    normalized.includes('/cellar/') ||
    normalized.includes('/homebrew/') ||
    normalized.includes('/linuxbrew/') ||
    normalized.includes('/opt/homebrew/') ||
    normalized.includes('/usr/local/opt/')
  ) {
    return 'brew'
  }
  if (normalized.startsWith('/') || /^[a-z]:\//.test(normalized)) return 'native'
  return null
}

/**
 * The manager chosen for a CLI: when a real binary path is known, only the manager owning that
 * install may update it (npm must never shadow a Homebrew/native install). Without a path, fall
 * back to the first available manager with a static template.
 */
export function selectPackageManager(
  entry: AgentCliCatalogEntry,
  managers: readonly AgentCliManagerView[],
  platform: NodeJS.Platform = process.platform,
  binaryPathOrOptions?: string | null | { binaryPath?: string | null },
): PackageManagerId | null {
  const binaryPath =
    typeof binaryPathOrOptions === 'string'
      ? binaryPathOrOptions
      : binaryPathOrOptions && typeof binaryPathOrOptions === 'object'
        ? binaryPathOrOptions.binaryPath ?? null
        : null
  const detected = detectPackageManagerFromPath(binaryPath, platform)
  const available = new Set(managers.filter((manager) => manager.available).map((manager) => manager.id))
  if (detected === 'native') return null
  if (detected) {
    if (!available.has(detected)) return null
    return commandArgsFor(entry, detected, 'install') || commandArgsFor(entry, detected, 'update') ? detected : null
  }
  for (const manager of managerOrderFor(platform)) {
    if (!available.has(manager)) continue
    if (commandArgsFor(entry, manager, 'install') || commandArgsFor(entry, manager, 'update')) return manager
  }
  return null
}

/* --- streaming process seam ------------------------------------------------------------- */

export type SpawnProcess = {
  onData(callback: (chunk: { stream: 'stdout' | 'stderr'; text: string }) => void): void
  onExit(callback: (code: number | null, signal: NodeJS.Signals | null) => void): void
  kill(signal?: NodeJS.Signals): void
}

export type SpawnProcessOptions = {
  env: Record<string, string | undefined>
  windowsVerbatimArguments?: boolean
  /** The caller already ran `planSpawn`; skip planning a second time. */
  planned?: boolean
}

export type SpawnProcessFn = (
  file: string,
  args: string[],
  options: SpawnProcessOptions,
) => SpawnProcess

export type SpawnChildOptions = {
  env: NodeJS.ProcessEnv
  stdio: ['ignore', 'pipe', 'pipe']
  windowsHide: boolean
  windowsVerbatimArguments?: boolean
  detached?: boolean
}

type SpawnedChild = {
  pid?: number
  stdout?: { setEncoding(encoding: BufferEncoding): unknown; on(event: 'data', listener: (text: string) => void): unknown } | null
  stderr?: { setEncoding(encoding: BufferEncoding): unknown; on(event: 'data', listener: (text: string) => void): unknown } | null
  on(event: string, listener: (...args: any[]) => void): unknown
  kill(signal?: NodeJS.Signals): boolean
}

export type SpawnHooks = {
  spawn?: (file: string, args: string[], options: SpawnChildOptions) => SpawnedChild
  /** Injected in tests so POSIX process-group kills never touch a real process. */
  killProcess?: (pid: number, signal?: NodeJS.Signals) => void
  /** Injected in tests so Windows tree termination never spawns a real `taskkill`. */
  taskkill?: (pid: number) => void
}

/** The real spawn seam: argument array, no shell, piped stdout/stderr, hidden window. */
export function createSpawnProcess(
  platform: NodeJS.Platform = process.platform,
  baseEnv: Record<string, string | undefined> = process.env,
  hooks: SpawnHooks = {},
): SpawnProcessFn {
  const spawnImpl = hooks.spawn ?? (spawn as unknown as NonNullable<SpawnHooks['spawn']>)
  const killProcess = hooks.killProcess ?? ((pid: number, signal?: NodeJS.Signals) => process.kill(pid, signal))
  const runTaskkill =
    hooks.taskkill ??
    ((pid: number) => {
      try {
        execFileCallback('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
      } catch {
        // taskkill unavailable: fall back to child.kill below.
      }
    })
  return (file, args, options) => {
    // The manager already planned the spawn (including cmd.exe escaping); do not plan twice. A
    // direct caller still gets the safe plan here, and the caller's verbatim flag is always kept.
    const plan = options.planned
      ? {
          ok: true as const,
          file,
          args,
          ...(options.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        }
      : planSpawn(file, args, { platform, env: baseEnv })
    const windowsVerbatimArguments =
      options.windowsVerbatimArguments === true || (plan.ok && plan.windowsVerbatimArguments === true)
    const child = plan.ok
      ? spawnImpl(plan.file, plan.args, {
          env: options.env as NodeJS.ProcessEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          ...(windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
          ...(platform !== 'win32' ? { detached: true } : {}),
        })
      : null
    const dataCallbacks: ((chunk: { stream: 'stdout' | 'stderr'; text: string }) => void)[] = []
    const exitCallbacks: ((code: number | null, signal: NodeJS.Signals | null) => void)[] = []
    let exited = false
    const emitExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (exited) return
      exited = true
      for (const callback of exitCallbacks) callback(code, signal)
    }
    if (!plan.ok || !child) {
      const message = plan.ok ? '无法启动子进程' : plan.error
      queueMicrotask(() => {
        for (const callback of dataCallbacks) callback({ stream: 'stderr', text: `${message}\n` })
        emitExit(1, null)
      })
      return {
        onData(callback) {
          dataCallbacks.push(callback)
        },
        onExit(callback) {
          exitCallbacks.push(callback)
        },
        kill() {},
      }
    }
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (text: string) => {
      for (const callback of dataCallbacks) callback({ stream: 'stdout', text })
    })
    child.stderr?.on('data', (text: string) => {
      for (const callback of dataCallbacks) callback({ stream: 'stderr', text })
    })
    child.on('error', (error) => {
      for (const callback of dataCallbacks) callback({ stream: 'stderr', text: `${error.message}\n` })
      emitExit(1, null)
    })
    child.on('close', (code, signal) => emitExit(code, signal))
    return {
      onData(callback) {
        dataCallbacks.push(callback)
      },
      onExit(callback) {
        exitCallbacks.push(callback)
      },
      kill(signal) {
        if (exited) return
        const pid = child.pid
        if (platform === 'win32') {
          if (typeof pid === 'number' && pid > 0) {
            runTaskkill(pid)
            return
          }
        } else if (typeof pid === 'number' && pid > 0) {
          try {
            // Negative pid targets only the process group we created with `detached: true`.
            killProcess(-pid, signal ?? 'SIGTERM')
            return
          } catch {
            // Fall back to the direct child when the group is already gone.
          }
        }
        try {
          child.kill(signal ?? 'SIGTERM')
        } catch {
          // The child already exited; nothing to kill.
        }
      },
    }
  }
}

export type AgentCliManagerDeps = AgentCliProbeDeps & {
  spawn?: SpawnProcessFn
  listOrcaInstalled?: () => Promise<RawInstalledAgent[] | null>
  /** Hard timeout for one install/update run (default 10 minutes). */
  runTimeoutMs?: number
  /** Grace period between SIGTERM and SIGKILL (default 3 seconds). */
  killGraceMs?: number
  /** TTL for the full list (managers + versions) so repeated tab switches do not rescan (default 60s). */
  probeTtlMs?: number
}

export type AgentCliListResult = {
  items: AgentCliItemView[]
  managers: AgentCliManagerView[]
  checkedAt: number
  partial?: boolean
  activeRun: AgentCliActiveRunView | null
}

export type AgentCliManager = {
  list(input?: { fast?: boolean; refresh?: boolean }): Promise<AgentCliListResult>
  run(input: {
    cliId: string
    action?: 'install' | 'update'
    onProgress?: (progress: AgentCliProgress) => void
  }): Promise<AgentCliRunResult>
  cancel(input?: { runId?: string; cliId?: string }): { ok: boolean; message: string; runId?: string }
  dispose(): void
}

type ActiveRun = {
  cliId: string
  runId: string
  action: 'install' | 'update'
  commandDisplay: string
  tail: string[]
  cancelled: boolean
  timedOut: boolean
  process: SpawnProcess | null
  timeoutTimer: ReturnType<typeof setTimeout> | null
  killTimer: ReturnType<typeof setTimeout> | null
}

const MAX_TAIL_LINES = 40
const MAX_LINE_CHARS = 500
const MAX_BUFFER_CHARS = 16 * 1024
const RUN_TIMEOUT_MS = 10 * 60_000
const KILL_GRACE_MS = 3_000
const LINE_BREAK = /\r\n|\r|\n/

function orcaRecognizedSet(rows: readonly RawInstalledAgent[] | null): Set<string> {
  const set = new Set<string>()
  for (const row of rows ?? []) {
    if (row.id) set.add(row.id.trim().toLowerCase())
    if (row.name) set.add(row.name.trim().toLowerCase())
  }
  return set
}

function isRecognized(entry: AgentCliCatalogEntry, recognized: Set<string>): boolean {
  return (
    recognized.has(entry.id.toLowerCase()) ||
    recognized.has(entry.command.toLowerCase()) ||
    recognized.has(entry.name.toLowerCase())
  )
}

export function createAgentCliManager(deps: AgentCliManagerDeps): AgentCliManager {
  const now = deps.now ?? (() => Date.now())
  const platform = deps.platform ?? process.platform
  const home = deps.home?.trim() || deps.env?.HOME?.trim() || deps.env?.USERPROFILE?.trim() || homedir()
  const spawnFn = deps.spawn ?? createSpawnProcess(platform, deps.env ?? process.env)
  const active = new Map<string, ActiveRun>()
  let seq = 0
  const killGraceMs = deps.killGraceMs ?? KILL_GRACE_MS
  const probeTtlMs = deps.probeTtlMs ?? 60_000
  let cachedList: { at: number; items: AgentCliItemView[]; managers: AgentCliManagerView[] } | null = null
  // Monotonic generation: refresh/install/uninstall advance it so a probe started earlier can never
  // overwrite newer cache/state. In-flight requests of the same kind+generation are shared.
  let generation = 0
  let inflightFull: { generation: number; promise: Promise<AgentCliListResult> } | null = null
  let inflightFast: { generation: number; promise: Promise<AgentCliListResult> } | null = null

  const activeRunView = (): AgentCliActiveRunView | null => {
    const record = active.values().next().value as ActiveRun | undefined
    if (!record) return null
    return {
      cliId: record.cliId,
      runId: record.runId,
      commandDisplay: record.commandDisplay,
      tail: [...record.tail],
    }
  }

  const listOrcaInstalled = async (): Promise<RawInstalledAgent[] | null> => {
    if (!deps.listOrcaInstalled) return null
    try {
      return await deps.listOrcaInstalled()
    } catch {
      return null
    }
  }

  const cloneItems = (items: readonly AgentCliItemView[]): AgentCliItemView[] =>
    items.map((item) => ({
      ...item,
      ...(item.commandPlan
        ? { commandPlan: { ...item.commandPlan, args: [...item.commandPlan.args] } }
        : {}),
    }))

  const cachedResult = (): AgentCliListResult => {
    const cache = cachedList!
    return {
      items: cloneItems(cache.items),
      managers: cache.managers.map((manager) => ({ ...manager })),
      checkedAt: cache.at,
      activeRun: activeRunView(),
    }
  }

  const list = async (input?: { fast?: boolean; refresh?: boolean }): Promise<AgentCliListResult> => {
    const refresh = input?.refresh === true
    const fast = input?.fast === true
    if (refresh) {
      generation += 1
      cachedList = null
      inflightFull = null
      inflightFast = null
    } else if (cachedList && now() - cachedList.at < probeTtlMs) {
      return cachedResult()
    }
    if (fast) {
      if (!refresh && inflightFast && inflightFast.generation === generation) {
        return inflightFast.promise
      }
      const startedGeneration = generation
      const promise = (async (): Promise<AgentCliListResult> => {
        const recognized = orcaRecognizedSet(await listOrcaInstalled())
        if (startedGeneration !== generation) {
          if (inflightFull && inflightFull.generation === generation) return inflightFull.promise
          if (inflightFast && inflightFast.generation === generation) {
            return inflightFast.promise
          }
          if (cachedList) return cachedResult()
          return list({ fast: true })
        }
        const items = AGENT_CLI_CATALOG.map((entry): AgentCliItemView => {
          const orcaRecognized = isRecognized(entry, recognized)
          const installed = orcaRecognized
          return {
            id: entry.id,
            name: entry.name,
            command: entry.command,
            source: entry.source,
            installed,
            version: null,
            orcaRecognized,
            action: installed ? 'update' : 'install',
            manager: null,
            commandPlan: null,
            // Fast render has no resolved binary path yet: never guess npm for unknown ownership.
            manualCommand: officialManualCommand(entry),
          }
        })
        return { items, managers: [], checkedAt: now(), partial: true, activeRun: activeRunView() }
      })()
      inflightFast = { generation: startedGeneration, promise }
      void promise
        .finally(() => {
          if (inflightFast?.promise === promise) inflightFast = null
        })
        .catch(() => {})
      return promise
    }
    if (inflightFull && inflightFull.generation === generation) {
      return inflightFull.promise
    }
    const startedGeneration = generation
    const promise = (async (): Promise<AgentCliListResult> => {
      const managers = await probePackageManagers(deps)
      const recognized = orcaRecognizedSet(await listOrcaInstalled())
      const items: AgentCliItemView[] = []
      // Probe versions with a small bounded pool so the drawer opens fast even with 21 CLIs.
      const probePool = 4
      let next = 0
      const probed: { installed: boolean; version: string | null; path: string | null }[] = new Array(
        AGENT_CLI_CATALOG.length,
      )
      await Promise.all(
        Array.from({ length: Math.min(probePool, AGENT_CLI_CATALOG.length) }, async () => {
          while (next < AGENT_CLI_CATALOG.length) {
            const index = next++
            probed[index] = await probeAgentCli(AGENT_CLI_CATALOG[index]!, deps)
          }
        }),
      )
      if (startedGeneration !== generation) {
        // A newer refresh/install/uninstall superseded this probe: discard it before touching cache
        // or returning it to a caller (prefer the newer in-flight/cached answer when available).
        if (inflightFull && inflightFull.generation === generation) {
          return inflightFull.promise
        }
        if (cachedList) return cachedResult()
        return list({})
      }
      for (let index = 0; index < AGENT_CLI_CATALOG.length; index += 1) {
        const entry = AGENT_CLI_CATALOG[index]!
        const orcaRecognized = isRecognized(entry, recognized)
        const probe = probed[index] ?? { installed: false, version: null, path: null }
        const installed = orcaRecognized || probe.installed
        const action: 'install' | 'update' = installed ? 'update' : 'install'
        const detected = detectPackageManagerFromPath(probe.path, platform)
        // An installed CLI whose binary path could not be resolved has unknown ownership; never
        // fall back to a guessed package manager (only missing entries may use the install fallback).
        const manager =
          installed && !probe.path
            ? null
            : selectPackageManager(entry, managers, platform, { binaryPath: probe.path })
        const commandPlan = manager
          ? resolveAgentCliCommand(entry, manager, action, platform, { version: probe.version })
          : null
        let manualCommand: string
        if (manager && commandPlan) {
          manualCommand = commandPlan.display
        } else if (detected && detected !== 'native') {
          const detectedPlan = resolveAgentCliCommand(entry, detected, action, platform, { version: probe.version })
          manualCommand = detectedPlan ? detectedPlan.display : officialManualCommand(entry)
        } else if (installed) {
          manualCommand = officialManualCommand(entry)
        } else {
          manualCommand = manualCommandFor(entry, probe.version)
        }
        items.push({
          id: entry.id,
          name: entry.name,
          command: entry.command,
          source: entry.source,
          installed,
          version: probe.version,
          orcaRecognized,
          action,
          manager,
          commandPlan,
          manualCommand,
        })
      }
      if (startedGeneration !== generation) {
        if (inflightFull && inflightFull.generation === generation) {
          return inflightFull.promise
        }
        if (cachedList) return cachedResult()
        return list({})
      }
      const checkedAt = now()
      cachedList = { at: checkedAt, items: cloneItems(items), managers: managers.map((manager) => ({ ...manager })) }
      return { items, managers, checkedAt, activeRun: activeRunView() }
    })()
    inflightFull = { generation: startedGeneration, promise }
    void promise
      .finally(() => {
        if (inflightFull?.promise === promise) inflightFull = null
      })
      .catch(() => {})
    return promise
  }

  const run = async (input: {
    cliId: string
    action?: 'install' | 'update'
    onProgress?: (progress: AgentCliProgress) => void
  }): Promise<AgentCliRunResult> => {
    const entry = findAgentCliEntry(input?.cliId ?? '')
    const action: 'install' | 'update' = input?.action === 'update' ? 'update' : 'install'
    const runId = `cli-${now().toString(36)}-${++seq}`
    const base = {
      cliId: entry?.id ?? String(input?.cliId ?? ''),
      runId,
      action,
      exitCode: null as number | null,
      command: null as AgentCliCommand | null,
      tail: [] as string[],
      installed: false,
      version: null as string | null,
      orcaRecognized: false,
    }
    if (entry?.source === 'orca') {
      return {
        ...base,
        ok: false,
        error: 'orca_managed',
        message: '该工具由 Orca 托管并自动更新，禁止通过 Task Flow 执行安装或更新操作',
      }
    }
    // Single-active lock, taken synchronously before any await: a second click (or a remounted
    // panel) is refused even while the first run is still probing package managers.
    if (active.size > 0) {
      return { ...base, ok: false, message: '已有 Agent CLI 安装任务正在执行，请先等待完成或取消' }
    }
    if (!entry) {
      return { ...base, ok: false, message: '未知的 Agent CLI，无法生成安装命令' }
    }
    const tail: string[] = []
    const emit = (
      phase: AgentCliProgress['phase'],
      extra: Partial<AgentCliProgress> = {},
    ): void => {
      input.onProgress?.({
        cliId: entry.id,
        runId,
        phase,
        tail: [...tail],
        ...extra,
      })
    }
    const pushTail = (line: string): string | null => {
      const trimmed = line.replace(/\r$/, '').slice(0, MAX_LINE_CHARS)
      if (trimmed.length === 0) return null
      tail.push(trimmed)
      if (tail.length > MAX_TAIL_LINES) tail.splice(0, tail.length - MAX_TAIL_LINES)
      return trimmed
    }
    const record: ActiveRun = {
      cliId: entry.id,
      runId,
      action,
      commandDisplay: '正在检测包管理器…',
      tail,
      cancelled: false,
      timedOut: false,
      process: null,
      timeoutTimer: null,
      killTimer: null,
    }
    active.set(runId, record)
    let settled = false
    let command: AgentCliCommand | null = null
    const unrefTimer = (timer: ReturnType<typeof setTimeout> | null): void => {
      if (timer && typeof (timer as { unref?: () => void }).unref === 'function') {
        ;(timer as { unref: () => void }).unref()
      }
    }
    const clearTimers = (): void => {
      if (record.timeoutTimer) {
        clearTimeout(record.timeoutTimer)
        record.timeoutTimer = null
      }
      if (record.killTimer) {
        clearTimeout(record.killTimer)
        record.killTimer = null
      }
    }
    const terminate = (signal: NodeJS.Signals = 'SIGTERM'): void => {
      const child = record.process
      if (!child) return
      try {
        child.kill(signal)
      } catch {
        // already gone
      }
      if (signal !== 'SIGKILL' && !record.killTimer) {
        record.killTimer = setTimeout(() => {
          record.killTimer = null
          if (settled) return
          try {
            record.process?.kill('SIGKILL')
          } catch {
            // already gone
          }
        }, killGraceMs)
        unrefTimer(record.killTimer)
      }
    }
    const cancelledResult = (): AgentCliRunResult => {
      const message = '已取消执行'
      emit('cancelled', { tail: [...tail], exitCode: null, message })
      return {
        ...base,
        command,
        tail: [...tail],
        ok: false,
        cancelled: true,
        exitCode: null,
        message,
      }
    }
    // Any run invalidates older probes immediately, and again on completion (a list started during
    // the run must not repopulate the cache with pre-install state).
    generation += 1
    cachedList = null
    inflightFull = null
    inflightFast = null
    try {
      const managers = await probePackageManagers({ ...deps, shouldAbort: () => record.cancelled })
      if (record.cancelled) return cancelledResult()
      const currentProbe = await probeAgentCli(entry, deps)
      if (record.cancelled) return cancelledResult()
      // Same Orca-installed source as list(): an Orca-recognized tool whose version/path probe
      // failed is installed, so run() must not fall back to a guessed package manager.
      const recognizedBeforeRun = orcaRecognizedSet(await listOrcaInstalled())
      if (record.cancelled) return cancelledResult()
      const orcaRecognizedBeforeRun = isRecognized(entry, recognizedBeforeRun)
      const installedBeforeRun = orcaRecognizedBeforeRun || currentProbe.installed
      const manager = installedBeforeRun
        ? currentProbe.path
          ? selectPackageManager(entry, managers, platform, { binaryPath: currentProbe.path })
          : null
        : selectPackageManager(entry, managers, platform, { binaryPath: null })
      command = manager
        ? resolveAgentCliCommand(entry, manager, action, platform, { version: currentProbe.version })
        : null
      if (installedBeforeRun && (!currentProbe.path || !manager || !command)) {
        return {
          ...base,
          ok: false,
          command: null,
          message: `已检测到 ${entry.name} 已安装，但无法确认真实路径、安装归属或受信任的执行计划，已拒绝自动执行；请使用原安装渠道或官方手动指引：${officialManualCommand(entry)}`,
        }
      }
      if (!manager || !command) {
        return {
          ...base,
          ok: false,
          message: `未检测到可用的包管理器，请手动执行：${entry.manualCommand}`,
        }
      }
      record.commandDisplay = command.display
      if (record.cancelled) return cancelledResult()
      const spawnEnv = toolchainEnv(deps.env ?? process.env, home, platform)
      const plan = planSpawn(command.file, command.args, { platform, env: spawnEnv })
      if (!plan.ok) {
        return { ...base, ok: false, command, message: plan.error }
      }

      emit('start', { command, message: `开始执行：${command.display}` })
      const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
        let buffer = ''
        const drain = (stream: 'stdout' | 'stderr'): void => {
          while (true) {
            const index = buffer.search(LINE_BREAK)
            if (index < 0) break
            const delimiter = buffer.startsWith('\r\n', index) ? '\r\n' : buffer[index]!
            const line = buffer.slice(0, index)
            buffer = buffer.slice(index + delimiter.length)
            const normalized = pushTail(line)
            if (normalized !== null) emit('output', { stream, line: normalized, tail: [...tail] })
          }
          if (buffer.length > MAX_BUFFER_CHARS) buffer = buffer.slice(buffer.length - MAX_BUFFER_CHARS)
        }
        const handleChunk = (stream: 'stdout' | 'stderr', text: string): void => {
          buffer += text
          drain(stream)
        }
        const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
          if (settled) return
          settled = true
          clearTimers()
          if (buffer.length > 0) {
            const normalized = pushTail(buffer)
            if (normalized !== null) emit('output', { stream: 'stdout', line: normalized, tail: [...tail] })
            buffer = ''
          }
          resolve({ code, signal })
        }
        let child: SpawnProcess
        try {
          child = spawnFn(plan.file, plan.args, {
            env: spawnEnv,
            ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
            planned: true,
          })
        } catch (error) {
          pushTail(error instanceof Error ? error.message : String(error))
          finish(1, null)
          return
        }
        record.process = child
        child.onData((chunk) => handleChunk(chunk.stream, chunk.text))
        child.onExit((code, signal) => finish(code, signal))
        // A hung install must not linger forever; terminate its process tree with a SIGKILL fallback.
        record.timeoutTimer = setTimeout(() => {
          if (settled) return
          record.timedOut = true
          terminate('SIGTERM')
        }, deps.runTimeoutMs ?? RUN_TIMEOUT_MS)
        unrefTimer(record.timeoutTimer)
      })
      clearTimers()

      if (record.timedOut || record.cancelled) {
        const timedOut = record.timedOut
        const message = timedOut ? '执行超时，已终止安装进程' : '已取消执行'
        emit(timedOut ? 'error' : 'cancelled', {
          tail: [...tail],
          exitCode: exit.code,
          ...(timedOut ? { timedOut: true } : {}),
          message,
        })
        return {
          ...base,
          command,
          exitCode: exit.code,
          tail: [...tail],
          ok: false,
          ...(timedOut ? { timedOut: true } : { cancelled: true }),
          message,
        }
      }

      // Re-verify both sources after a normal exit: the version probe and `orca agent installed`.
      const recognized = orcaRecognizedSet(await listOrcaInstalled())
      const orcaRecognized = isRecognized(entry, recognized)
      const probe = await probeAgentCli(entry, deps)
      const installed = orcaRecognized || probe.installed
      const resultBase: AgentCliRunResult = {
        ...base,
        command,
        exitCode: exit.code,
        tail: [...tail],
        installed,
        version: probe.version,
        orcaRecognized,
      }
      if (exit.code !== 0) {
        const message = `安装失败（退出码 ${exit.code ?? '未知'}）`
        emit('error', { tail: [...tail], exitCode: exit.code, message })
        return { ...resultBase, ok: false, message }
      }
      if (!installed || !orcaRecognized) {
        const message = installed
          ? '安装完成，但 Orca 暂未识别该 CLI，请重开 Orca 或检查 PATH'
          : '命令已执行成功，但未探测到该 CLI，请检查 PATH 或重开 Orca'
        emit('done', { tail: [...tail], exitCode: 0, message })
        return { ...resultBase, ok: true, needsOrcaRestart: true, message }
      }
      const versionLabel = probe.version ? ` ${probe.version}` : ''
      const message = `${action === 'update' ? '更新' : '安装'}完成：${entry.name}${versionLabel}`
      emit('done', { tail: [...tail], exitCode: 0, message })
      return { ...resultBase, ok: true, message }
    } finally {
      generation += 1
      cachedList = null
      inflightFull = null
      inflightFast = null
      clearTimers()
      if (record.process && !settled) {
        try {
          record.process.kill('SIGKILL')
        } catch {
          // already gone
        }
      }
      active.delete(runId)
    }
  }

  const cancel = (input?: { runId?: string; cliId?: string }): { ok: boolean; message: string; runId?: string } => {
    const wantedRun = (input?.runId ?? '').trim()
    const wantedCli = (input?.cliId ?? '').trim().toLowerCase()
    const matches = [...active.values()].filter((record) => {
      if (wantedRun) return record.runId === wantedRun
      if (wantedCli) return record.cliId.toLowerCase() === wantedCli
      return true
    })
    if (matches.length === 0) return { ok: false, message: '当前没有正在执行的安装任务' }
    for (const record of matches) {
      record.cancelled = true
      try {
        record.process?.kill('SIGTERM')
      } catch {
        // already gone
      }
      if (record.process && !record.killTimer) {
        record.killTimer = setTimeout(() => {
          record.killTimer = null
          try {
            record.process?.kill('SIGKILL')
          } catch {
            // already gone
          }
        }, killGraceMs)
        if (typeof (record.killTimer as { unref?: () => void }).unref === 'function') {
          (record.killTimer as { unref: () => void }).unref()
        }
      }
    }
    return { ok: true, message: '已取消执行', runId: matches[0]!.runId }
  }

  return {
    list,
    run,
    cancel,
    dispose() {
      for (const record of active.values()) {
        record.cancelled = true
        if (record.timeoutTimer) clearTimeout(record.timeoutTimer)
        if (record.killTimer) clearTimeout(record.killTimer)
        record.timeoutTimer = null
        record.killTimer = null
        try {
          record.process?.kill('SIGKILL')
        } catch {
          // already gone
        }
      }
      active.clear()
    },
  }
}
