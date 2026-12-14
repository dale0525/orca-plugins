// The helper is plain ESM so it can run without Orca's transpiler. These declarations exist only so
// the Node tests can import and exercise its pure functions and its relaunch seam.
export function safeRelaunchTarget(target: unknown, platform: string): boolean

/** `process.env` with Orca's own Electron/Node flags removed. */
export function buildRelaunchEnv(base?: Record<string, string | undefined>): Record<string, string | undefined>

/** Name-only identity key shared with `computeIdentityKey` in `identity.ts`. */
export function identityKeyOf(name: unknown): string

export interface RelaunchDeps {
  execFileImpl?: (
    file: string,
    args: string[],
    options: Record<string, unknown>,
    callback: (error: unknown, stdout?: string, stderr?: string) => void,
  ) => unknown
  spawnImpl?: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => { unref: () => void }
  sleepImpl?: (ms: number) => Promise<void>
}

export function relaunch(
  job: { platform?: string; relaunchTarget: string },
  log: (message: string) => void,
  deps?: RelaunchDeps,
): Promise<boolean>

export function sanitizeBotName(value: unknown): string

export function ensureBotsGroup(
  projectGroups: Record<string, unknown>[],
  job: { botsRoot: string },
): { group: Record<string, unknown>; created: boolean }

export function botFromCreateOp(
  op: Record<string, unknown>,
  job: { botsRoot: string },
  group: Record<string, unknown>,
  existingBots: Record<string, unknown>[],
): { bot: Record<string, unknown>; workspace: Record<string, unknown> }

export function applyMetaPatch(bot: Record<string, unknown>, patch: unknown): void

export function applyAvatarPatch(bot: Record<string, unknown>, patch: unknown): boolean

export const SYNC_FIELDS: string[]

export function extractSyncFields(bot: Record<string, unknown> | null | undefined): Record<string, unknown>

/** Test seam: every dependency the quit sequence touches can be replaced. */
export interface QuitOrcaDeps {
  execFile?: (
    file: string,
    args: string[],
    callback: (error: unknown, stdout?: string, stderr?: string) => void,
  ) => unknown
  isAlive?: (pid: number) => boolean
  waitForExit?: (pid: number, timeoutMs: number) => Promise<boolean>
  kill?: (pid: number, signal: string) => void
  sleep?: (ms: number) => Promise<void>
}

export function quitOrca(
  job: { platform?: string; orcaMainPid: number },
  log: (message: string) => void,
  deps?: QuitOrcaDeps,
): Promise<boolean>

/** `null` when no queued target conflicts with the database the helper just read. */
export function findTargetConflict(
  ops: { id: string; kind: string; botName: string; botId?: string; targetFolder: string }[],
  bots: Record<string, unknown>[],
  baselines: Record<string, unknown>,
  botsRoot?: string,
): string | null
