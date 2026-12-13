// Every bot's (and worker's) face, resolved from read-only local data. Pure parsing is separated
// from IO: `classifyAvatarField` and `initialsAvatar` never touch the disk, and `resolveBotAvatar`
// takes an injected `AvatarIo`, so a test can prove the file path, the size cap and the mtime cache
// without a real home folder. Nothing here hard-codes a user path: the caller passes the bot home.
import { readFileSync, statSync } from 'node:fs'
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, sep } from 'node:path'
import type { AvatarInfo } from './protocol.ts'

/** A single avatar image is never bigger than this; a larger file is skipped, not read. */
export const MAX_AVATAR_BYTES = 512 * 1024

/** The uploaded-avatar cache holds at most this many entries; the oldest insertion is evicted. */
export const MAX_AVATAR_CACHE = 256

/** The uploaded-avatar files Orca writes into a bot home, tried in this order. */
export const AVATAR_FILES = [
  'avatar.png',
  'avatar.jpg',
  'avatar.jpeg',
  'avatar.webp',
  'pfp.png',
  'pfp.jpg',
  'pfp.webp',
] as const

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
}

export function mimeOfFile(name: string): string | null {
  const dot = name.lastIndexOf('.')
  if (dot < 0) return null
  return MIME_BY_EXT[name.slice(dot + 1).toLowerCase()] ?? null
}

/** What `bot.json`'s `avatar` says: a mascot code, an emoji, an uploaded image, or nothing usable. */
export type AvatarKind = 'mascot' | 'emoji' | 'upload' | 'none'

const MASCOT_RE = /^mascot:([A-Za-z][A-Za-z0-9]{0,7})$/
// A short pictographic string with no letters, code punctuation or whitespace: Orca's emoji avatars.
const EMOJI_RE = /^(\p{Extended_Pictographic}|\p{Regional_Indicator}){1,3}$/u

/** The mascot code in `mascot:N1`, or null when the field is not a mascot. */
export function mascotCodeOf(avatar: unknown): string | null {
  if (typeof avatar !== 'string') return null
  return MASCOT_RE.exec(avatar.trim())?.[1] ?? null
}

/** Whether `bot.json`'s `avatar` is a chosen emoji. */
export function isEmojiAvatar(avatar: unknown): boolean {
  if (typeof avatar !== 'string') return false
  const trimmed = avatar.trim()
  return trimmed.length > 0 && trimmed.length <= 16 && EMOJI_RE.test(trimmed)
}

export function classifyAvatarField(avatar: unknown): AvatarKind {
  if (typeof avatar !== 'string') return 'none'
  const trimmed = avatar.trim()
  if (trimmed.length === 0) return 'none'
  if (MASCOT_RE.test(trimmed)) return 'mascot'
  if (trimmed.startsWith('upload:')) return 'upload'
  if (EMOJI_RE.test(trimmed)) return 'emoji'
  return 'none'
}

/** A stable colour token for a name, so the same bot always gets the same initials chip. */
export function avatarTone(name: string): string {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return `tone-${hash % 8}`
}

/** The fallback face: the name's first character plus a stable tone. */
export function initialsAvatar(name: string): { value: string; tone: string } {
  const trimmed = name.trim()
  const first = Array.from(trimmed)[0] ?? '?'
  return { value: first.toUpperCase(), tone: avatarTone(trimmed) }
}

/** A short, stable content fingerprint, so a freshly resolved image invalidates the front-end cache. */
export function avatarFingerprint(dataUrl: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < dataUrl.length; index += 1) {
    hash ^= dataUrl.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

// --- mascot SVG (read-only) ---------------------------------------------------------------
// Orca ships its mascot avatars as `<ID>-<hash>.svg` under its install's `out/renderer/assets`.
// We never write them: we locate the standard per-platform install path, pick the file whose name
// starts with the bot.json code, run `svgSafe`, and re-encode the bytes as a data URL. Everything
// goes through an injectable `MascotIo`, so a pure unit test can hand it an in-memory assets dir.

/** The exact filename shape Orca uses for a mascot SVG (`O1-BGtgsd1a.svg`). */
export const MASCOT_SVG_FILE_RE = /^([A-Z][0-9])-[A-Za-z0-9_-]{6,12}\.svg$/

export type MascotIo = {
  list(dir: string): Promise<string[]>
  /** `lstat`: never follows a link, so a symlinked asset is skipped instead of encoded. */
  lstat(path: string): Promise<{ exists: boolean; isSymlink: boolean }>
  /** `stat`: the size gate, so an oversize file is never read into memory. */
  stat(path: string): Promise<{ exists: boolean; size: number }>
  read(path: string): Promise<Uint8Array>
}

export const defaultMascotIo: MascotIo = {
  async list(dir) {
    try {
      return await readdir(dir)
    } catch {
      return []
    }
  },
  async lstat(path) {
    try {
      const info = await lstat(path)
      return { exists: true, isSymlink: info.isSymbolicLink() }
    } catch {
      return { exists: false, isSymlink: false }
    }
  },
  async stat(path) {
    try {
      const info = await stat(path)
      return { exists: info.isFile(), size: info.size }
    } catch {
      return { exists: false, size: 0 }
    }
  },
  async read(path) {
    return new Uint8Array(await readFile(path))
  },
}

export type MascotOptions = {
  /** Override the assets directory (tests pass a fake one; production leaves it unset). */
  assetsDir?: string | null
  io?: MascotIo
  platform?: NodeJS.Platform
  env?: Record<string, string | undefined>
}

/** The standard Orca install asset directories for mascot SVGs, per platform (never a user path). */
export function orcaAssetDirs(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
): string[] {
  if (platform === 'darwin') {
    return ['/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets']
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA
    if (!local) return []
    return [
      join(local, 'Programs', 'Orca', 'resources', 'app.asar.unpacked', 'out', 'renderer', 'assets'),
      join(local, 'Programs', 'orca', 'resources', 'app.asar.unpacked', 'out', 'renderer', 'assets'),
    ]
  }
  return [
    '/opt/Orca/resources/app.asar.unpacked/out/renderer/assets',
    '/usr/lib/orca/resources/app.asar.unpacked/out/renderer/assets',
  ]
}

/** True when an SVG references anything outside itself (`href`/`url(` that is not a local `#id`). */
function hasExternalSvgRef(svg: string): boolean {
  const href = /\b(?:xlink:)?href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi
  let match: RegExpExecArray | null
  while ((match = href.exec(svg)) !== null) {
    const value = (match[2] ?? match[3] ?? match[4] ?? '').trim()
    if (value.length > 0 && !value.startsWith('#')) return true
  }
  const url = /url\(\s*("([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi
  while ((match = url.exec(svg)) !== null) {
    const value = (match[2] ?? match[3] ?? match[4] ?? '').trim()
    if (value.length > 0 && !value.startsWith('#')) return true
  }
  return false
}

/** Whether an SVG is safe to hand to an `<img>`: no script, no foreignObject, no event handlers, no
 *  external references. `<img>` does not run scripts anyway, but a crafted mascot must still be
 *  rejected rather than encoded and trusted. */
export function svgSafe(svg: string): boolean {
  const lower = svg.toLowerCase()
  if (lower.includes('<script')) return false
  if (lower.includes('<foreignobject')) return false
  // Any event handler attribute, including the `<svg/onload=…>` slash-separated form where the tag
  // and the attribute are not separated by whitespace.
  if (/[/\s]on[a-z]+\s*=/.test(lower)) return false
  // `@import` pulls in a remote stylesheet from inside a <style> block.
  if (lower.includes('@import')) return false
  if (hasExternalSvgRef(svg)) return false
  return true
}

/** Read the mascot SVG for one code as a base64 data URL, or null when no safe file is found. */
export async function readMascotSvgDataUrl(
  code: string,
  options: MascotOptions = {},
): Promise<string | null> {
  if (!/^[A-Z][0-9]$/.test(code)) return null
  const io = options.io ?? defaultMascotIo
  const dirs =
    options.assetsDir !== undefined
      ? options.assetsDir
        ? [options.assetsDir]
        : []
      : orcaAssetDirs(options.platform ?? process.platform, options.env ?? process.env)
  const matcher = new RegExp(`^${code}-[A-Za-z0-9_-]{6,12}\\.svg$`)
  for (const dir of dirs) {
    let files: string[]
    try {
      files = await io.list(dir)
    } catch {
      files = []
    }
    const name = files.find((file) => matcher.test(file))
    if (!name) continue
    const path = join(dir, name)
    try {
      // A symlinked asset is never followed, and an oversize one is never read.
      const link = await io.lstat(path)
      if (!link.exists || link.isSymlink) continue
      const info = await io.stat(path)
      if (!info.exists || info.size < 1 || info.size > MAX_AVATAR_BYTES) continue
      const bytes = await io.read(path)
      if (bytes.length < 1 || bytes.length > MAX_AVATAR_BYTES) continue
      const svg = new TextDecoder().decode(bytes)
      if (!svgSafe(svg)) return null
      return `data:image/svg+xml;base64,${Buffer.from(bytes).toString('base64')}`
    } catch {
      return null
    }
  }
  return null
}

/** The seam the avatar reader goes through, so a test can hand it an in-memory home folder. */
export type AvatarFileStat = { exists: boolean; size: number; mtimeMs: number }
export type AvatarIo = {
  stat(path: string): Promise<AvatarFileStat>
  read(path: string): Promise<Uint8Array>
  /** `lstat`: whether the path exists and whether it is a symlink (never follows the link). */
  lstat(path: string): Promise<{ exists: boolean; isSymlink: boolean }>
  /** Canonical absolute path, or null when it cannot be resolved (missing / broken link). */
  realpath(path: string): Promise<string | null>
}

export const defaultAvatarIo: AvatarIo = {
  async stat(path) {
    try {
      const info = await stat(path)
      return { exists: info.isFile(), size: info.size, mtimeMs: info.mtimeMs }
    } catch {
      return { exists: false, size: 0, mtimeMs: 0 }
    }
  },
  async read(path) {
    return new Uint8Array(await readFile(path))
  },
  async lstat(path) {
    try {
      const info = await lstat(path)
      return { exists: true, isSymlink: info.isSymbolicLink() }
    } catch {
      return { exists: false, isSymlink: false }
    }
  },
  async realpath(path) {
    try {
      return await realpath(path)
    } catch {
      return null
    }
  },
}

/** Whether `bytes` carries the byte signature the `.png`/`.jpg`/`.webp` name promises. */
export function imageMagicMatches(bytes: Uint8Array, mime: string): boolean {
  const at = (i: number): number => bytes[i] ?? -1
  if (mime === 'image/png') {
    return (
      at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47 &&
      at(4) === 0x0d && at(5) === 0x0a && at(6) === 0x1a && at(7) === 0x0a
    )
  }
  if (mime === 'image/jpeg') {
    return at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff
  }
  if (mime === 'image/webp') {
    return (
      at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && // "RIFF"
      at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50 // "WEBP"
    )
  }
  return false
}

/** True only when `candidate` canonically lives at or under `home` — a symlink that escapes is not. */
async function insideHome(io: AvatarIo, home: string, candidate: string): Promise<boolean> {
  const baseReal = await io.realpath(home)
  const candReal = await io.realpath(candidate)
  if (!baseReal || !candReal) return false
  const root = baseReal.endsWith(sep) ? baseReal : baseReal + sep
  return candReal === baseReal || candReal.startsWith(root)
}

/** A previous read, keyed by file path: an unchanged mtime + size is never read off the disk again. */
export type AvatarCacheEntry = { mtimeMs: number; size: number; value: string }
export type AvatarCache = Map<string, AvatarCacheEntry>

// --- Orca's authoritative profile state (read-only) -----------------------------------------
// Orca's own UI decides a Bot's face from `profile-state.db` (`domain = 'bots'`), never from the
// `bot.json` a plugin can see, and `bot-sync` writes avatar changes into that database without
// rewriting `bot.json`. Reading the same database is the only way to match the real window.

/** Validation for a profile id read from Orca's profile index, so a crafted file cannot escape. */
const PROFILE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** Orca's user-data folder for this platform: standard locations only, never a user's literal path. */
export function orcaUserDataDir(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  homeDir: string,
): string {
  if (platform === 'darwin') return join(homeDir, 'Library', 'Application Support', 'orca')
  if (platform === 'win32') {
    const roaming = env.APPDATA && isAbsolute(env.APPDATA) ? env.APPDATA : join(homeDir, 'AppData', 'Roaming')
    return join(roaming, 'orca')
  }
  return join(env.XDG_CONFIG_HOME || join(homeDir, '.config'), 'orca')
}

/** The profile index is a small settings file; anything bigger is never read into memory. */
const MAX_PROFILE_INDEX_BYTES = 64 * 1024

/** The active profile id from `orca-profile-index.json` (then its `.bak`), else `local-default`. */
function readActiveProfileId(userData: string): string {
  for (const name of ['orca-profile-index.json', 'orca-profile-index.json.bak']) {
    const file = join(userData, name)
    try {
      const info = statSync(file)
      if (!info.isFile() || info.size <= 0 || info.size > MAX_PROFILE_INDEX_BYTES) continue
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

export type ProfileStatePathOptions = {
  /** An explicit database path; `null` or empty means this environment has none (tests use it). */
  profileStateDbPath?: string | null
  /** An explicit Orca user-data folder; production derives it from the platform defaults. */
  userDataDir?: string | null
  platform?: NodeJS.Platform
  homeDir?: string
  env?: Record<string, string | undefined>
}

/** The active profile's `profile-state.db`, or null when the environment tells us nothing. */
export function defaultProfileStateDbPath(options: ProfileStatePathOptions = {}): string | null {
  if (options.profileStateDbPath !== undefined) {
    const explicit = (options.profileStateDbPath ?? '').trim()
    return explicit.length > 0 ? explicit : null
  }
  const userData =
    (options.userDataDir ?? '').trim() ||
    orcaUserDataDir(
      options.platform ?? process.platform,
      options.env ?? (process.env as Record<string, string | undefined>),
      options.homeDir ?? homedir(),
    )
  return join(userData, 'profiles', readActiveProfileId(userData), 'profile-state.db')
}

/** One Bot's authoritative avatar as Orca stores it: `upload:<sha16>`, `mascot:<ID>` or an emoji. */
export type ProfileStateAvatar = { avatar: string; avatarRevision: number | null }

type ProfileStateCacheEntry = { signature: string; bots: Map<string, ProfileStateAvatar> }
/** Only a handful of profiles exist; the cap keeps a machine with many of them bounded. */
const MAX_PROFILE_STATE_CACHE = 4
const profileStateCache = new Map<string, ProfileStateCacheEntry>()

/** `mtime:size`, or `0:0` when the file is absent: an unchanged signature means an unchanged file. */
async function fileSignature(path: string): Promise<string> {
  try {
    const info = await stat(path)
    return info.isFile() ? `${info.mtimeMs}:${info.size}` : '0:0'
  } catch {
    return '0:0'
  }
}

async function readBotsFromDb(dbPath: string): Promise<Map<string, ProfileStateAvatar> | null> {
  let db: { prepare(sql: string): { all(): unknown }; close(): void } | null = null
  try {
    const { DatabaseSync } = await import('node:sqlite')
    db = new DatabaseSync(dbPath, { readOnly: true })
    const rows = db
      .prepare("select payload from profile_state_documents where domain = 'bots'")
      .all() as { payload?: unknown }[]
    const bots = new Map<string, ProfileStateAvatar>()
    for (const row of rows) {
      if (typeof row.payload !== 'string') continue
      let parsed: unknown
      try {
        parsed = JSON.parse(row.payload)
      } catch {
        continue
      }
      if (!Array.isArray(parsed)) continue
      for (const entry of parsed) {
        if (!entry || typeof entry !== 'object') continue
        const record = entry as { id?: unknown; avatar?: unknown; avatarRevision?: unknown }
        const id = typeof record.id === 'string' ? record.id.trim() : ''
        const avatar = typeof record.avatar === 'string' ? record.avatar.trim() : ''
        if (!id || !avatar) continue
        bots.set(id, {
          avatar,
          avatarRevision: typeof record.avatarRevision === 'number' ? record.avatarRevision : null,
        })
      }
    }
    return bots
  } catch {
    // A locked, missing or schema-less database is a real answer: fall back to `bot.json`.
    return null
  } finally {
    try {
      db?.close()
    } catch {
      // A close failure must never break a poll.
    }
  }
}

/**
 * Bots from the active profile's `profile-state.db`, read-only, cached by the file's mtime + size so a
 * poll never re-opens an unchanged database. Any failure (no database, no `node:sqlite`, a locked
 * file, a foreign schema) answers null, which sends the caller to the `bot.json` fallback.
 */
export async function readProfileStateAvatars(
  options: ProfileStatePathOptions = {},
): Promise<Map<string, ProfileStateAvatar> | null> {
  const dbPath = defaultProfileStateDbPath(options)
  if (!dbPath) return null
  try {
    const info = await stat(dbPath)
    if (!info.isFile()) return null
    // A WAL-mode database keeps an uncheckpointed write in `<db>-wal` and leaves the main file's
    // mtime alone, so the cache must follow both files or an avatar change would stay invisible.
    const signature = `${info.mtimeMs}:${info.size}|${await fileSignature(`${dbPath}-wal`)}`
    const cached = profileStateCache.get(dbPath)
    if (cached && cached.signature === signature) return cached.bots
    const bots = await readBotsFromDb(dbPath)
    if (!bots) return null
    profileStateCache.set(dbPath, { signature, bots })
    while (profileStateCache.size > MAX_PROFILE_STATE_CACHE) {
      const oldest = profileStateCache.keys().next().value
      if (oldest === undefined) break
      profileStateCache.delete(oldest)
    }
    return bots
  } catch {
    return null
  }
}

export type ResolveBotAvatarInput = {
  botName: string
  /** The raw `bot.json` `avatar` field, if known. */
  avatar?: string | null
  /** The bot's home folder, or null when it lives on a paired server (no local file to read). */
  homePath?: string | null
  io?: AvatarIo
  cache?: AvatarCache
  /** Where to look for the real mascot SVGs; tests inject a fake dir/io, production leaves it unset. */
  mascot?: MascotOptions
}

/**
 * Resolves one bot's face in Orca's precedence: a chosen mascot (read from the real Orca SVG when the
 * install is found, else a placeholder), a chosen emoji, an uploaded image (read from the bot home,
 * capped and mtime-cached), else the name's initials. A bot with no home folder (a paired server)
 * can still be a mascot or emoji, but never a data URL.
 */
export async function resolveBotAvatar(input: ResolveBotAvatarInput): Promise<AvatarInfo> {
  const kind = classifyAvatarField(input.avatar)
  if (kind === 'mascot') {
    const code = mascotCodeOf(input.avatar) as string
    const svg = await readMascotSvgDataUrl(code, input.mascot)
    if (svg) return { kind: 'dataUrl', value: svg }
    return { kind: 'mascot', value: code }
  }
  if (kind === 'emoji') return { kind: 'emoji', value: (input.avatar as string).trim() }

  const home = input.homePath?.trim()
  if (home && home.length > 0) {
    const file = await readAvatarFile(home, input.io ?? defaultAvatarIo, input.cache)
    if (file) return { kind: 'dataUrl', value: file }
  }
  const initials = initialsAvatar(input.botName)
  return { kind: 'initials', value: initials.value, tone: initials.tone }
}

/** The base64 data URL of the first usable avatar file in a bot home, or null. */
async function readAvatarFile(
  home: string,
  io: AvatarIo,
  cache: AvatarCache | undefined,
  names: readonly string[] = AVATAR_FILES,
): Promise<string | null> {
  const base = home.replace(/\/+$/, '')
  for (const name of names) {
    const mime = mimeOfFile(name)
    if (!mime) continue
    const path = `${base}/${name}`
    // A symlink is never read, even one whose target sits inside the home: an uploaded avatar is a
    // regular file, and following a link is how a crafted bot.json escapes the home to encode a
    // sensitive file elsewhere. Then the canonical path must still resolve under the home.
    const link = await io.lstat(path)
    if (!link.exists || link.isSymlink) continue
    if (!(await insideHome(io, base, path))) continue
    const info = await io.stat(path)
    if (!info.exists || info.size < 1 || info.size > MAX_AVATAR_BYTES) continue
    const cached = cache?.get(path)
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.value
    try {
      const bytes = await io.read(path)
      if (bytes.length < 1 || bytes.length > MAX_AVATAR_BYTES) continue
      // A file merely named `.png` is not an image: prove the magic bytes match or fall back.
      if (!imageMagicMatches(bytes, mime)) continue
      const value = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
      rememberAvatar(cache, path, { mtimeMs: info.mtimeMs, size: info.size, value })
      return value
    } catch {
      // Unreadable: try the next candidate name.
    }
  }
  return null
}

/** Store a cache entry, evicting the oldest insertion once the cache passes its cap. */
function rememberAvatar(cache: AvatarCache | undefined, path: string, entry: AvatarCacheEntry): void {
  if (!cache) return
  cache.set(path, entry)
  while (cache.size > MAX_AVATAR_CACHE) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

/** A worker has no bot.json; its face is the agent it runs as. */
export function workerAvatar(agent: string | null | undefined): AvatarInfo {
  const name = (agent ?? '').trim()
  return { kind: 'agent', agent: name.length > 0 ? name : 'unknown' }
}

/** What `<home>/bot.json` says about a Bot's face, plus the facts the drift rule needs. */
type BotJsonFace = {
  avatar: string | null
  /** Whether the file carries an `avatarRevision`: Orca's own writes always do, bot-sync's do not. */
  hasRevision: boolean
  mtimeMs: number
}

async function readBotJson(home: string, io: AvatarIo): Promise<BotJsonFace> {
  const empty: BotJsonFace = { avatar: null, hasRevision: false, mtimeMs: 0 }
  const botJsonPath = `${home.replace(/\/+$/, '')}/bot.json`
  try {
    const link = await io.lstat(botJsonPath)
    if (!link.exists || link.isSymlink || !(await insideHome(io, home, botJsonPath))) return empty
    const info = await io.stat(botJsonPath)
    if (!info.exists || info.size <= 0 || info.size > 64 * 1024) return empty
    const bytes = await io.read(botJsonPath)
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { avatar?: unknown; avatarRevision?: unknown }
    return {
      avatar: typeof parsed.avatar === 'string' ? parsed.avatar : null,
      hasRevision: parsed.avatarRevision !== undefined && parsed.avatarRevision !== null,
      mtimeMs: info.mtimeMs,
    }
  } catch {
    // No bot.json, or a malformed one: the image file / initials decide instead.
    return empty
  }
}

/**
 * A bot's face, resolved from Orca's own data: the active profile's `profile-state.db` is the only
 * authority (that is what the real window draws), with `bot.json` as the fallback when the database
 * cannot be read. A `mascot:*` bot.json that no `avatarRevision` ever stamped, next to a newer
 * `avatar.png`, is the known bot-sync drift and is read as the uploaded image. A home folder with an
 * `avatar.png`/`pfp.*` but no usable field still shows the image. A small `bot.json` cap keeps a huge
 * or special file from being read; missing or unreadable files degrade instead of throwing.
 */
export async function readBotAvatar(input: {
  /** The Bot's id, so the authoritative database row can be found. */
  botId?: string | null
  botName: string
  homePath?: string | null
  io?: AvatarIo
  cache?: AvatarCache
  mascot?: MascotOptions
  /** An explicit `profile-state.db` (tests inject one); `null` disables the database tier. */
  profileStateDbPath?: string | null
  /**
   * The faces already read for this refresh, so a caller resolving many Bots opens the database once.
   * `undefined` means "read it here", `null` means "there is no database in this environment".
   */
  profileStateAvatars?: Map<string, ProfileStateAvatar> | null
}): Promise<AvatarInfo> {
  const io = input.io ?? defaultAvatarIo
  const home = input.homePath?.trim()
  const hasHome = Boolean(home && home.length > 0)
  const face = hasHome ? await readBotJson(home as string, io) : { avatar: null, hasRevision: false, mtimeMs: 0 }

  // The database is the truth Orca itself renders. It also tells us when a perfectly good
  // `avatar.png` is stale (the person switched back to a mascot, and Orca never deletes the file).
  const botId = (input.botId ?? '').trim()
  const fromDb =
    input.profileStateAvatars !== undefined
      ? (botId ? (input.profileStateAvatars?.get(botId) ?? null) : null)
      : botId
        ? ((await readProfileStateAvatars({ profileStateDbPath: input.profileStateDbPath }))?.get(botId) ?? null)
        : null
  const avatar = fromDb?.avatar ?? face.avatar
  // Known drift: bot-sync stamped the database and copied `avatar.png` without touching `bot.json`.
  // With the database tier unavailable, the newer file plus a revision-less mascot proves it too.
  if (!fromDb && hasHome && classifyAvatarField(avatar) === 'mascot' && !face.hasRevision) {
    const base = (home as string).replace(/\/+$/, '')
    const imagePath = `${base}/avatar.png`
    // Only the drift file itself is evidence: a rejected `avatar.png` must never fall back to some
    // older `avatar.jpg` sibling, and a symlink is never followed.
    const link = await io.lstat(imagePath)
    if (link.exists && !link.isSymlink && (await insideHome(io, base, imagePath))) {
      const image = await io.stat(imagePath)
      if (
        image.exists &&
        image.size >= 1 &&
        image.size <= MAX_AVATAR_BYTES &&
        image.mtimeMs > face.mtimeMs
      ) {
        const file = await readAvatarFile(base, io, input.cache, ['avatar.png'])
        if (file) return { kind: 'dataUrl', value: file }
      }
    }
  }

  return resolveBotAvatar({
    botName: input.botName,
    avatar,
    homePath: home ?? null,
    io,
    cache: input.cache,
    ...(input.mascot ? { mascot: input.mascot } : {}),
  })
}
