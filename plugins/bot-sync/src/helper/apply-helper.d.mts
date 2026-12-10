// The helper is plain ESM so it can run without Orca's transpiler. These declarations exist only so
// the Node tests can import and exercise its pure functions and its relaunch seam.
export function safeRelaunchTarget(target: unknown, platform: string): boolean

export function relaunch(
  job: { platform?: string; relaunchTarget: string },
  log: (message: string) => void,
  spawnImpl?: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => { unref: () => void },
): boolean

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
