// What a Bot syncs by default and what a person may add or remove. Pure logic: no file system and no
// Git, so the same rules judge a local folder, a remote repository and a stored scope value.
import type { ScopeSummary, SyncScope } from '../shared/types.ts'
import { validatePortableRelPath } from './identity.ts'
import { isExcludedPath } from './filter.ts'

/** Top-level folders every Bot syncs without any rule. */
export const DEFAULT_SYNC_DIRS = ['skills', 'corpus'] as const

/** No extra include and no explicit exclude: the default `skills/` + `corpus/` whitelist. */
export const EMPTY_SYNC_SCOPE: SyncScope = { schemaVersion: 1, include: [], exclude: [] }

export type ScopeEntryValidation = { ok: true } | { ok: false; reason: string }

export class ScopeError extends Error {
  readonly code = 'invalid_scope'
  readonly reason: string
  readonly entry?: string
  constructor(reason: string, entry?: string) {
    super(entry === undefined ? reason : `${reason}: ${entry}`)
    this.name = 'ScopeError'
    this.reason = reason
    if (entry !== undefined) this.entry = entry
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A scope entry is a POSIX relative path that passes Orca's portable path rule and is not one of the
 * red-line paths or a dedicated-channel file: those can never cross machines through a scope rule.
 */
export function validateScopeEntry(entry: unknown): ScopeEntryValidation {
  if (typeof entry !== 'string' || entry.length === 0) return { ok: false, reason: '路径不能为空' }
  if (entry !== entry.trim()) return { ok: false, reason: '路径首尾不能有空白' }
  const portable = validatePortableRelPath(entry)
  if (!portable.ok) return { ok: false, reason: portable.reason }
  if (isExcludedPath(entry)) return { ok: false, reason: '系统红线路径不可纳入同步范围' }
  return { ok: true }
}

function sortUnique(entries: readonly string[]): string[] {
  return [...new Set(entries)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

function readEntries(value: unknown, field: 'include' | 'exclude', strict: boolean): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    if (strict) throw new ScopeError(`${field} 必须是字符串数组`)
    return []
  }
  const entries: string[] = []
  for (const raw of value) {
    const validation = validateScopeEntry(raw)
    if (!validation.ok) {
      if (strict) throw new ScopeError(validation.reason, typeof raw === 'string' ? raw : String(raw))
      continue
    }
    entries.push(raw as string)
  }
  return sortUnique(entries)
}

/**
 * Strict normaliser: dedupes, sorts and rejects every illegal entry. Used by the panel-facing
 * requests, so an invalid include/exclude becomes an `invalid_params` error instead of a silent drop.
 */
export function normalizeScope(input: unknown): SyncScope {
  if (!isPlainObject(input)) throw new ScopeError('同步范围必须是对象')
  return {
    schemaVersion: 1,
    include: readEntries(input.include, 'include', true),
    exclude: readEntries(input.exclude, 'exclude', true),
  }
}

/** Tolerant reader for a stored value or a remote manifest: invalid entries are simply dropped. */
export function parseScope(input: unknown): SyncScope {
  if (!isPlainObject(input)) return { schemaVersion: 1, include: [], exclude: [] }
  return {
    schemaVersion: 1,
    include: readEntries(input.include, 'include', false),
    exclude: readEntries(input.exclude, 'exclude', false),
  }
}

export function topLevelOf(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
  const slash = normalized.indexOf('/')
  return slash < 0 ? normalized : normalized.slice(0, slash)
}

function matchesPrefix(relPath: string, entry: string): boolean {
  return relPath === entry || relPath.startsWith(`${entry}/`)
}

/**
 * The scope rule order: an explicit `exclude` prefix wins, then `skills`/`corpus`, then any
 * `include` prefix. Red lines and symlinks are already filtered one layer earlier.
 */
export function isPathInScope(relPath: string, scope: SyncScope): boolean {
  if (typeof relPath !== 'string' || relPath.length === 0) return false
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (normalized.length === 0) return false
  for (const entry of scope.exclude) {
    if (matchesPrefix(normalized, entry)) return false
  }
  const top = topLevelOf(normalized)
  if ((DEFAULT_SYNC_DIRS as readonly string[]).includes(top)) return true
  for (const entry of scope.include) {
    if (matchesPrefix(normalized, entry)) return true
  }
  return false
}

/** True when some path at or below `relPath` could still be inside the scope. */
export function mayContainScopedPath(relPath: string, scope: SyncScope): boolean {
  if (typeof relPath !== 'string' || relPath.length === 0) return false
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (normalized.length === 0) return false
  for (const entry of scope.exclude) {
    if (matchesPrefix(normalized, entry)) return false
  }
  if ((DEFAULT_SYNC_DIRS as readonly string[]).includes(topLevelOf(normalized))) return true
  for (const entry of scope.include) {
    if (matchesPrefix(normalized, entry) || entry.startsWith(`${normalized}/`)) return true
  }
  return false
}

/** True when every path below this directory is already in scope (nothing unsynced can live there). */
export function isFullyInScopeDir(relPath: string, scope: SyncScope): boolean {
  if (!isPathInScope(relPath, scope)) return false
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  for (const entry of scope.exclude) {
    if (matchesPrefix(normalized, entry) || entry.startsWith(`${normalized}/`)) return false
  }
  return true
}

export function scopeSummary(scope: SyncScope): ScopeSummary {
  return {
    defaultInclude: [...DEFAULT_SYNC_DIRS],
    include: [...scope.include],
    exclude: [...scope.exclude],
  }
}

export function scopesEqual(a: SyncScope, b: SyncScope): boolean {
  return (
    a.include.length === b.include.length &&
    a.exclude.length === b.exclude.length &&
    a.include.every((entry, index) => entry === b.include[index]) &&
    a.exclude.every((entry, index) => entry === b.exclude[index])
  )
}

export function copyScope(scope: SyncScope): SyncScope {
  return { schemaVersion: 1, include: [...scope.include], exclude: [...scope.exclude] }
}
