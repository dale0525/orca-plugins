// Every bot's (and worker's) face, resolved from read-only local data. Pure parsing is separated
// from IO: `classifyAvatarField` and `initialsAvatar` never touch the disk, and `resolveBotAvatar`
// takes an injected `AvatarIo`, so a test can prove the file path, the size cap and the mtime cache
// without a real home folder. Nothing here hard-codes a user path: the caller passes the bot home.
import { readFile, stat } from 'node:fs/promises'
import type { AvatarInfo } from './protocol.ts'

/** A single avatar image is never bigger than this; a larger file is skipped, not read. */
export const MAX_AVATAR_BYTES = 512 * 1024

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

/** The seam the avatar reader goes through, so a test can hand it an in-memory home folder. */
export type AvatarFileStat = { exists: boolean; size: number; mtimeMs: number }
export type AvatarIo = {
  stat(path: string): Promise<AvatarFileStat>
  read(path: string): Promise<Uint8Array>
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
}

/** A previous read, keyed by file path: an unchanged mtime + size is never read off the disk again. */
export type AvatarCacheEntry = { mtimeMs: number; size: number; value: string }
export type AvatarCache = Map<string, AvatarCacheEntry>

export type ResolveBotAvatarInput = {
  botName: string
  /** The raw `bot.json` `avatar` field, if known. */
  avatar?: string | null
  /** The bot's home folder, or null when it lives on a paired server (no local file to read). */
  homePath?: string | null
  io?: AvatarIo
  cache?: AvatarCache
}

/**
 * Resolves one bot's face in Orca's precedence: a chosen mascot, a chosen emoji, an uploaded image
 * (read from the bot home, capped and mtime-cached), else the name's initials. A bot with no home
 * folder (a paired server) can still be a mascot or emoji, but never a data URL.
 */
export async function resolveBotAvatar(input: ResolveBotAvatarInput): Promise<AvatarInfo> {
  const kind = classifyAvatarField(input.avatar)
  if (kind === 'mascot') return { kind: 'mascot', value: mascotCodeOf(input.avatar) as string }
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
): Promise<string | null> {
  const base = home.replace(/\/+$/, '')
  for (const name of AVATAR_FILES) {
    const mime = mimeOfFile(name)
    if (!mime) continue
    const path = `${base}/${name}`
    const info = await io.stat(path)
    if (!info.exists || info.size < 1 || info.size > MAX_AVATAR_BYTES) continue
    const cached = cache?.get(path)
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.value
    try {
      const bytes = await io.read(path)
      if (bytes.length < 1 || bytes.length > MAX_AVATAR_BYTES) continue
      const value = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
      cache?.set(path, { mtimeMs: info.mtimeMs, size: info.size, value })
      return value
    } catch {
      // Unreadable: try the next candidate name.
    }
  }
  return null
}

/** A worker has no bot.json; its face is the agent it runs as. */
export function workerAvatar(agent: string | null | undefined): AvatarInfo {
  const name = (agent ?? '').trim()
  return { kind: 'agent', agent: name.length > 0 ? name : 'unknown' }
}

/**
 * A bot's face, read from its home folder: `bot.json`'s `avatar` field picks a mascot, an emoji or an
 * uploaded image; a home folder with an `avatar.png`/`pfp.*` but no usable field still shows the
 * image. A small `bot.json` cap keeps a huge or special file from being read. Missing/unreadable
 * files degrade to the other shapes instead of throwing.
 */
export async function readBotAvatar(input: {
  botName: string
  homePath?: string | null
  io?: AvatarIo
  cache?: AvatarCache
}): Promise<AvatarInfo> {
  const io = input.io ?? defaultAvatarIo
  const home = input.homePath?.trim()
  let avatar: string | null = null
  if (home && home.length > 0) {
    const botJsonPath = `${home.replace(/\/+$/, '')}/bot.json`
    try {
      const info = await io.stat(botJsonPath)
      if (info.exists && info.size > 0 && info.size <= 64 * 1024) {
        const bytes = await io.read(botJsonPath)
        const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { avatar?: unknown }
        if (typeof parsed.avatar === 'string') avatar = parsed.avatar
      }
    } catch {
      // No bot.json, or a malformed one: fall through to the image file / initials.
    }
  }
  return resolveBotAvatar({ botName: input.botName, avatar, homePath: home ?? null, io, cache: input.cache })
}
