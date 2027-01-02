// What may cross machines and what never may. Two rules dominate: no symbolic link is ever followed
// (Orca's `.agents/skills/*` mirrors point at absolute host paths), and Orca's own derived files stay
// home. Everything else is hashed by streaming so a 24 MB corpus file never lands in memory whole.
import { createHash } from 'node:crypto'
import { createReadStream, lstatSync, readdirSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { validatePortableRelPath } from './identity.ts'
import {
  isIgnoredPath,
  parseGitignore,
  readSafeGitignoreFile,
  shouldPruneIgnoredDir,
  type GitignoreLayer,
} from './gitignore.ts'
import {
  EMPTY_SYNC_SCOPE,
  isFullyInScopeDir,
  isPathInScope,
  mayContainScopedPath,
  topLevelOf,
} from './scope.ts'
import type { SyncScope, UnsyncedGroup } from '../shared/types.ts'

/** Top-level names that never sync, whatever their content. */
export const TOP_LEVEL_EXCLUDED: ReadonlySet<string> = new Set([
  'MEMORY.md',
  'memory',
  'AGENTS.md',
  'CLAUDE.md',
  'bot.json',
  '.agents',
  '.claude',
  '.orca',
  '.bot-sync-pending-create',
])

/**
 * Names excluded at any depth: junk, nested Git metadata, live SQLite files, and the run-time caches
 * a Skill creates by merely being used. A cache that only this machine can produce is never a Bot
 * difference. Project-specific build output (`dist`, `build`, `.env`) is deliberately absent: only
 * the Bot's own `.gitignore` may exclude those.
 */
export const ANY_LEVEL_EXCLUDED_NAMES: ReadonlySet<string> = new Set([
  '.git',
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
  '.nox',
  '.hypothesis',
  'node_modules',
  '.venv',
  'venv',
  '.cache',
  '.parcel-cache',
  '.turbo',
  '.next',
  '.nuxt',
  '.pixi',
  '.ipynb_checkpoints',
  '.AppleDouble',
  '__MACOSX',
])

export const ANY_LEVEL_EXCLUDED_SUFFIX_RE =
  /\.(?:sqlite|sqlite-wal|sqlite-shm|db|db-wal|db-shm|pyc|pyo|pyd|swp|swo|swn|tmp|bak|orig)$/i

/** Editor leftovers: `notes.md~` and Emacs lock files `.#notes.md`. */
export const ANY_LEVEL_EXCLUDED_NAME_RES: readonly RegExp[] = [/~$/, /^\.#/]

/** Handled by their own channel (hunk diff / avatar transfer / MCP adapter), never by the file scan. */
export const DEDICATED_CHANNEL_PATHS: ReadonlySet<string> = new Set([
  'SOUL.md',
  'avatar.png',
  '.orca/bot-tools.json',
])

const BINARY_SNIFF_BYTES = 8 * 1024
/** Text above this is reported as a large file instead of a line diff. */
export const LARGE_TEXT_THRESHOLD = 512 * 1024
/** A 528-file Bot must never open 528 descriptors at once (macOS defaults to 256). */
export const HASH_CONCURRENCY = 8
const HASH_CACHE_LIMIT = 8_192

interface CachedFileDigest {
  dev: number
  ino: number
  size: number
  mtimeMs: number
  ctimeMs: number
  digest: FileDigest
}

/** Process-local digest cache; every hit is still verified by lstat and never follows a symlink. */
const hashCache = new Map<string, CachedFileDigest>()

function cacheKeyOf(filePath: string): string {
  const resolved = resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function invalidateHashCacheForPrefix(dirPath: string): void {
  const root = cacheKeyOf(dirPath)
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`
  for (const key of hashCache.keys()) {
    if (key === root || key.startsWith(prefix)) hashCache.delete(key)
  }
}

export function isExcludedPath(relPath: string): boolean {
  if (typeof relPath !== 'string' || relPath.length === 0) return true
  const segments = relPath.replace(/\\/g, '/').split('/').filter((segment) => segment !== '')
  if (segments.length === 0) return true
  if (TOP_LEVEL_EXCLUDED.has(segments[0])) return true
  if (segments.length === 1 && DEDICATED_CHANNEL_PATHS.has(segments[0])) return true
  for (const segment of segments) {
    if (ANY_LEVEL_EXCLUDED_NAMES.has(segment)) return true
    if (ANY_LEVEL_EXCLUDED_SUFFIX_RE.test(segment)) return true
    if (ANY_LEVEL_EXCLUDED_NAME_RES.some((re) => re.test(segment))) return true
  }
  return false
}

export type FileCategory = 'skill' | 'corpus' | 'other'

export function categoryOf(relPath: string): FileCategory {
  if (relPath === 'skills' || relPath.startsWith('skills/')) return 'skill'
  if (relPath === 'corpus' || relPath.startsWith('corpus/')) return 'corpus'
  return 'other'
}

export interface SyncableFile {
  relPath: string
  size: number
  sha256: string
  isBinary: boolean
  /** Text files only, see `FileDigest.normalizedTextSha256`. */
  normalizedTextSha256?: string
}

export interface FileDigest {
  size: number
  sha256: string
  isBinary: boolean
  /**
   * Text files at or below `LARGE_TEXT_THRESHOLD` only: the same bytes with `\r\n` folded to `\n` and
   * one trailing `\n` dropped. Two machines that disagree only about line endings are not a change.
   */
  normalizedTextSha256?: string
}

function sniffBinary(head: Buffer): boolean {
  for (let index = 0; index < head.length; index += 1) {
    if (head[index] === 0) return true
  }
  return false
}

/** Streams the file once for the digest and once (at most 8 KiB) for the binary sniff. */
export function hashFile(filePath: string): Promise<FileDigest> {
  return new Promise((resolvePromise, reject) => {
    const stat = lstatSync(filePath)
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`refusing to hash non-regular file or symbolic link: ${filePath}`)
    }
    const key = cacheKeyOf(filePath)
    const cached = hashCache.get(key)
    if (
      cached &&
      cached.dev === stat.dev &&
      cached.ino === stat.ino &&
      cached.size === stat.size &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.ctimeMs === stat.ctimeMs
    ) {
      hashCache.delete(key)
      hashCache.set(key, cached)
      resolvePromise(cached.digest)
      return
    }
    const hash = createHash('sha256')
    // Line endings are a property of the editing machine, not of the text: the same document saved
    // with CRLF, or with one more trailing newline, reads identically and must not count as a change.
    // Only small text can be normalised without holding the file in memory; the streaming shape stays.
    const textHash = stat.size <= LARGE_TEXT_THRESHOLD ? createHash('sha256') : null
    let pendingCr = false
    let carry: Buffer = Buffer.alloc(0)
    const feedNormalized = (normalized: Buffer): void => {
      if (!textHash || normalized.length === 0) return
      const joined = carry.length > 0 ? Buffer.concat([carry, normalized]) : normalized
      textHash.update(joined.subarray(0, joined.length - 1))
      carry = Buffer.from(joined.subarray(joined.length - 1))
    }
    const normalize = (chunk: Buffer): void => {
      if (!textHash) return
      let buffer = chunk
      if (pendingCr) {
        buffer = Buffer.concat([Buffer.from('\r'), buffer])
        pendingCr = false
      }
      // A CRLF pair split across two chunks is still one newline.
      if (buffer.length > 0 && buffer[buffer.length - 1] === 0x0d) {
        pendingCr = true
        buffer = buffer.subarray(0, buffer.length - 1)
      }
      if (buffer.length === 0) return
      if (buffer.indexOf(0x0d) < 0) {
        feedNormalized(buffer)
        return
      }
      const folded = Buffer.allocUnsafe(buffer.length)
      let out = 0
      for (let index = 0; index < buffer.length; index += 1) {
        const byte = buffer[index]
        if (byte === 0x0d && buffer[index + 1] === 0x0a) continue
        folded[out] = byte
        out += 1
      }
      feedNormalized(folded.subarray(0, out))
    }
    let head = Buffer.alloc(0)
    let size = 0
    const stream = createReadStream(filePath, { highWaterMark: 64 * 1024 })
    stream.on('data', (chunk) => {
      const buffer = chunk as Buffer
      size += buffer.length
      if (head.length < BINARY_SNIFF_BYTES) {
        head = Buffer.concat([head, buffer.subarray(0, BINARY_SNIFF_BYTES - head.length)])
      }
      hash.update(buffer)
      normalize(buffer)
    })
    stream.on('error', reject)
    stream.on('end', () => {
      // A file that ends in a bare CR is still text: fold the held byte back in before closing.
      if (pendingCr) feedNormalized(Buffer.from('\r'))
      if (textHash && carry.length > 0 && carry[0] !== 0x0a) textHash.update(carry)
      const isBinary = sniffBinary(head)
      const normalizedTextSha256 = textHash && !isBinary ? textHash.digest('hex') : undefined
      const digest: FileDigest = {
        size: size || stat.size,
        sha256: hash.digest('hex'),
        isBinary,
        ...(normalizedTextSha256 ? { normalizedTextSha256 } : {}),
      }
      let cacheable = size === stat.size
      if (cacheable) {
        try {
          const current = lstatSync(filePath)
          cacheable =
            !current.isSymbolicLink() &&
            current.isFile() &&
            current.dev === stat.dev &&
            current.ino === stat.ino &&
            current.size === stat.size &&
            current.mtimeMs === stat.mtimeMs &&
            current.ctimeMs === stat.ctimeMs
        } catch {
          cacheable = false
        }
      }
      if (cacheable) {
        hashCache.delete(key)
        hashCache.set(key, {
          dev: stat.dev,
          ino: stat.ino,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          ctimeMs: stat.ctimeMs,
          digest,
        })
        while (hashCache.size > HASH_CACHE_LIMIT) {
          const oldest = hashCache.keys().next().value
          if (oldest === undefined) break
          hashCache.delete(oldest)
        }
      }
      resolvePromise(digest)
    })
  })
}

export interface ScanSyncableOptions {
  /**
   * An extra rule layer parsed before the Bot folder's own `.gitignore` files, for example the
   * sync repository's root `.gitignore`, so both sides of a diff judge the same paths the same way.
   */
  rootGitignore?: string
  /** Which paths may cross machines; defaults to the `skills/` + `corpus/` whitelist. */
  scope?: SyncScope
}

/**
 * Walks the Bot folder, skipping symlinks, excluded names, the dedicated-channel files and every
 * path a `.gitignore` along the way excludes. Rules are stacked per directory, so a Skill can
 * re-include a file inside an otherwise ignored folder with `!`.
 */
export async function scanSyncableFiles(
  botDir: string,
  options: ScanSyncableOptions = {},
): Promise<SyncableFile[]> {
  const scope = options.scope ?? EMPTY_SYNC_SCOPE
  const found: string[] = []
  const layers: GitignoreLayer[] = []
  if (options.rootGitignore) {
    const root = parseGitignore(options.rootGitignore, '')
    if (root.rules.length > 0) layers.push(root)
  }
  const walk = (dir: string, prefix: string): void => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    let pushed: GitignoreLayer | null = null
    // Never follow a `.gitignore` symlink: it would let a Bot read (and obey) a rule file outside its
    // own folder, and the scan contract is that no symlink is ever followed.
    const gitignoreText = readSafeGitignoreFile(join(dir, '.gitignore'))
    if (gitignoreText !== null) {
      const layer = parseGitignore(gitignoreText, prefix)
      if (layer.rules.length > 0) {
        layers.push(layer)
        pushed = layer
      }
    }
    try {
      for (const entry of entries) {
        const relPath = prefix ? `${prefix}/${entry.name}` : entry.name
        if (isExcludedPath(relPath)) continue
        const fullPath = join(dir, entry.name)
        let stat
        try {
          stat = lstatSync(fullPath)
        } catch {
          continue
        }
        if (stat.isSymbolicLink()) continue
        if (stat.isDirectory()) {
          // A directory that cannot hold a scoped path (an out-of-scope `reports/`, a red line) is
          // never opened; an include deeper inside keeps the walk going.
          if (!mayContainScopedPath(relPath, scope)) continue
          // A huge `node_modules` is never opened; a `!` that could re-include something below keeps
          // the walk going so the negation is still honoured.
          if (!shouldPruneIgnoredDir(layers, relPath)) walk(fullPath, relPath)
          continue
        }
        if (!stat.isFile()) continue
        if (!isPathInScope(relPath, scope)) continue
        if (isIgnoredPath(layers, relPath, false)) continue
        if (!validatePortableRelPath(relPath).ok) continue
        found.push(relPath)
      }
    } finally {
      if (pushed) layers.pop()
    }
  }
  walk(botDir, '')
  found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const files: SyncableFile[] = []
  let cursor = 0
  const workers = Array.from({ length: Math.min(HASH_CONCURRENCY, found.length) }, async () => {
    while (cursor < found.length) {
      const relPath = found[cursor]
      cursor += 1
      const digest = await hashFile(join(botDir, relPath))
      files.push({ relPath, ...digest })
    }
  })
  await Promise.all(workers)
  files.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
  return files
}

export interface UnsyncedCandidateFile {
  relPath: string
  size: number
}

export interface UnsyncedScanResult {
  /** Total files across every group. */
  total: number
  groups: UnsyncedGroup[]
}

const UNSYNCED_NOISE_SUFFIX_RE = /\.(?:err|out|taskflow)$/i

function collectUnsyncedFiles(botDir: string, scope: SyncScope): UnsyncedCandidateFile[] {
  const files: UnsyncedCandidateFile[] = []
  const walk = (dir: string, prefix: string): void => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name
      // A top-level dot entry (`.gitignore`, `.tool`) is never a useful sync candidate.
      if (prefix === '' && entry.name.startsWith('.')) continue
      if (isExcludedPath(relPath)) continue
      const fullPath = join(dir, entry.name)
      let stat
      try {
        stat = lstatSync(fullPath)
      } catch {
        continue
      }
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) {
        if (isFullyInScopeDir(relPath, scope)) continue
        walk(fullPath, relPath)
        continue
      }
      if (!stat.isFile()) continue
      // Loose run-time noise (`*.err`, `*.out`, `*.taskflow`) is not a sync candidate either.
      if (UNSYNCED_NOISE_SUFFIX_RE.test(entry.name)) continue
      if (isPathInScope(relPath, scope)) continue
      if (!validatePortableRelPath(relPath).ok) continue
      files.push({ relPath, size: stat.size })
    }
  }
  walk(botDir, '')
  files.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
  return files
}

/** Every unsynced local file, sorted; used by the paginated detail view. */
export function listUnsyncedFiles(botDir: string, scope: SyncScope): UnsyncedCandidateFile[] {
  return collectUnsyncedFiles(botDir, scope)
}

/**
 * Local paths that are not red lines, not run-time noise and not inside the sync scope, aggregated by
 * top-level directory or top-level file. Only `lstat`/`readdir` metadata is read: no file content is
 * ever opened, so a Bot with hundreds of report files still answers instantly.
 */
export function scanUnsyncedCandidates(botDir: string, scope: SyncScope): UnsyncedScanResult {
  const files = collectUnsyncedFiles(botDir, scope)
  const groups = new Map<string, UnsyncedGroup>()
  for (const file of files) {
    const path = topLevelOf(file.relPath)
    const kind: UnsyncedGroup['kind'] = file.relPath === path ? 'file' : 'dir'
    const existing = groups.get(path)
    if (existing) {
      existing.fileCount += 1
      existing.totalBytes += file.size
    } else {
      groups.set(path, { path, kind, fileCount: 1, totalBytes: file.size })
    }
  }
  return {
    total: files.length,
    groups: [...groups.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  }
}
