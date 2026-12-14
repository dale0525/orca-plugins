// Bot identity, replicated verbatim from Orca's `shared/bot-soul.js` and `shared/bot-roster.js`, plus
// the cross-platform path rules Orca applies to Bot packages. Any drift here silently splits or
// merges Bots across machines, so the functions below are byte-for-byte equivalents.
import { createHash, randomUUID } from 'node:crypto'

const STARTER_LINE = /^Describe .+ here: what it is for, how it talks, and what it must never do\.$/
const BOT_SPECIALTY_MAX_LENGTH = 120

/** Orca `BotSchema.folder`: kebab-case only, never a path. */
export const BOT_FOLDER_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const WINDOWS_DEVICE_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i
const FORBIDDEN_SEGMENT_CHARS_RE = /[*:?"<>|]/
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/

export function paragraphsOf(soul: string): string[] {
  return soul
    .replace(/\r\n/g, '\n')
    .trim()
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean)
}

export function soulDescription(soul: string): string | null {
  const paragraph = paragraphsOf(soul).find((p) => !p.startsWith('#'))
  return paragraph && !STARTER_LINE.test(paragraph) ? paragraph : null
}

export function soulSpecialty(soul: string): string | null {
  const description = soul ? soulDescription(soul) : null
  const chars = description ? Array.from(description.replace(/\p{Cc}/gu, ' ')) : []
  if (!description || chars.length <= BOT_SPECIALTY_MAX_LENGTH) {
    return description ? chars.join('') : null
  }
  const cut = chars.slice(0, BOT_SPECIALTY_MAX_LENGTH - 1).join('')
  const space = cut.lastIndexOf(' ')
  return `${(space > 60 ? cut.slice(0, space) : cut).trimEnd()}…`
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex')
}

/** Normalise a Bot name for identity: trim + NFC (macOS NFD vs Windows/Linux NFC). Case-sensitive. */
export function normalizeIdentityName(name: string): string {
  return name.trim().normalize('NFC')
}

/** `sha256(JSON.stringify([normalizeIdentityName(name)]))`: a Bot's identity is its name alone. */
export function computeIdentityKey(name: string): string {
  return sha256Hex(JSON.stringify([normalizeIdentityName(name)]))
}

export interface BotIdentity {
  name: string
  description: string | null
  specialty: string | null
  identityKey: string
}

export function computeBotIdentity(name: string, soul: string): BotIdentity {
  const description = soulDescription(soul)
  return {
    name: name.trim(),
    description,
    specialty: soulSpecialty(soul),
    identityKey: computeIdentityKey(name),
  }
}

/** Lowercase ASCII base for a folder or repository path; never empty, never a Windows device name. */
export function asciiBaseFromName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  if (!base) return 'bot'
  return WINDOWS_DEVICE_RE.test(base) ? `bot-${base}` : base
}

/** `${asciiBase}-${identityKey.slice(0, 8)}`: distinct names never collide; the same name shares a slug. */
export function deriveRemoteSlug(name: string, identityKey: string): string {
  return `${asciiBaseFromName(name)}-${identityKey.slice(0, 8)}`
}

export type PathValidation = { ok: true } | { ok: false; reason: string }

/** Orca's portable relative path rule (`BQs`): the same limits on every platform. */
export function validatePortableRelPath(relPath: string): PathValidation {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    return { ok: false, reason: 'empty path' }
  }
  const normalized = relPath.normalize('NFC')
  if (Buffer.byteLength(normalized, 'utf8') > 1024) {
    return { ok: false, reason: 'path longer than 1024 bytes' }
  }
  if (/^[/\\]/.test(normalized)) {
    return { ok: false, reason: 'absolute path' }
  }
  if (normalized.includes('\0')) {
    return { ok: false, reason: 'NUL byte in path' }
  }
  if (normalized.includes('\\')) {
    return { ok: false, reason: 'backslash in path' }
  }
  const segments = normalized.split('/')
  if (segments.length > 16) {
    return { ok: false, reason: 'more than 16 path segments' }
  }
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      return { ok: false, reason: `illegal path segment ${JSON.stringify(segment)}` }
    }
    if (Buffer.byteLength(segment, 'utf8') > 255) {
      return { ok: false, reason: 'path segment longer than 255 bytes' }
    }
    if (CONTROL_CHARS_RE.test(segment)) {
      return { ok: false, reason: 'control character in path' }
    }
    if (FORBIDDEN_SEGMENT_CHARS_RE.test(segment)) {
      return { ok: false, reason: 'character not portable across platforms' }
    }
    if (segment.endsWith(' ') || segment.endsWith('.')) {
      return { ok: false, reason: 'path segment ends with a space or a dot' }
    }
    if (WINDOWS_DEVICE_RE.test(segment)) {
      return { ok: false, reason: 'Windows reserved device name' }
    }
  }
  return { ok: true }
}

export interface SyncConfigLike {
  owner: string
  repo: string
  branch: string
  folder: string
}

export type SyncConfigValidation =
  | { ok: true }
  | { ok: false; field: 'owner' | 'repo' | 'branch' | 'folder'; reason: string }

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/
const BRANCH_FORBIDDEN = ['..', '@{', '\\', '~', '^', ':', '?', '*', '[', '//', '/.']

/**
 * The single gate in front of Git: a branch such as `--upload-pack=<cmd>` would otherwise be parsed
 * as an option by `git ls-remote`/`fetch`, and `repo = ".."` would rewrite the repository URL.
 */
export function validateSyncConfig(config: SyncConfigLike): SyncConfigValidation {
  const owner = typeof config.owner === 'string' ? config.owner.trim() : ''
  const repo = typeof config.repo === 'string' ? config.repo.trim() : ''
  const branch = typeof config.branch === 'string' ? config.branch.trim() : ''
  const folder = typeof config.folder === 'string' ? config.folder.trim() : ''

  if (!OWNER_RE.test(owner)) return { ok: false, field: 'owner', reason: 'owner is not a GitHub login' }
  if (!REPO_RE.test(repo) || repo === '.' || repo === '..' || repo.includes('..')) {
    return { ok: false, field: 'repo', reason: 'repo is not a GitHub repository name' }
  }
  if (!BRANCH_RE.test(branch) || branch.startsWith('-')) {
    return { ok: false, field: 'branch', reason: 'branch is not a valid ref name' }
  }
  if (BRANCH_FORBIDDEN.some((fragment) => branch.includes(fragment)) || branch.endsWith('.lock')) {
    return { ok: false, field: 'branch', reason: 'branch is not a valid ref name' }
  }

  const normalizedFolder = folder.replace(/^\/+|\/+$/g, '')
  if (normalizedFolder !== '') {
    if (normalizedFolder.startsWith('-')) {
      return { ok: false, field: 'folder', reason: 'folder must not start with a dash' }
    }
    if (!validatePortableRelPath(normalizedFolder).ok) {
      return { ok: false, field: 'folder', reason: 'folder is not a portable relative path' }
    }
  }
  return { ok: true }
}

export interface AllocateFolderOptions {
  /** Folder names already taken by `bots[].folder`. */
  taken?: Iterable<string>
  /** Directory names already present under `<botsRoot>`. */
  existingDirs?: Iterable<string>
  /** Injected for deterministic tests. */
  shortId?: () => string
}

/**
 * `base`, `base-2`, `base-3`…, then `base-<short uuid>`. Every candidate must satisfy Orca's folder
 * schema, so a name Orca would reject is never handed back.
 */
export function allocateUniqueFolder(base: string, options: AllocateFolderOptions = {}): string {
  const taken = new Set<string>(options.taken ?? [])
  for (const dir of options.existingDirs ?? []) taken.add(dir)
  const root = BOT_FOLDER_RE.test(base) ? base : asciiBaseFromName(base)
  if (!taken.has(root) && BOT_FOLDER_RE.test(root)) return root
  for (let suffix = 2; suffix <= 99; suffix += 1) {
    const candidate = `${root}-${suffix}`
    if (BOT_FOLDER_RE.test(candidate) && !taken.has(candidate)) return candidate
  }
  const shortId = (options.shortId ?? (() => randomUUID().replace(/-/g, '').slice(0, 8)))()
  let candidate = `${root}-${shortId}`
  let attempt = 1
  while (taken.has(candidate)) {
    candidate = `${root}-${shortId}-${attempt}`
    attempt += 1
  }
  return candidate
}
