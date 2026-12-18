// Per-Bot sync scope rules this machine knows: the value the person last chose (`local`) and the value
// both machines last agreed on (`baseline`). Stored next to the pending queue in a private (0600)
// JSON file; the remote copy lives in `manifest.json`'s optional `syncScope` field.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { SyncScope } from '../shared/types.ts'
import { copyScope, normalizeScope, parseScope } from './scope.ts'

export interface ScopeEntry {
  local: SyncScope
  baseline: SyncScope
}

export interface SyncScopeStore {
  version: 1
  byIdentity: Record<string, ScopeEntry>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function emptyMap<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

export function emptyScopeEntry(): ScopeEntry {
  return { local: copyScope(parseScope(undefined)), baseline: copyScope(parseScope(undefined)) }
}

export function readScopeStore(file: string): SyncScopeStore {
  const byIdentity = emptyMap<ScopeEntry>()
  if (!existsSync(file)) return { version: 1, byIdentity }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch {
    return { version: 1, byIdentity }
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.byIdentity)) {
    return { version: 1, byIdentity }
  }
  for (const [identityKey, raw] of Object.entries(parsed.byIdentity)) {
    if (!isPlainObject(raw)) continue
    byIdentity[identityKey] = {
      local: parseScope(raw.local),
      baseline: parseScope(raw.baseline),
    }
  }
  return { version: 1, byIdentity }
}

export function readScopeEntry(file: string, identityKey: string): ScopeEntry {
  const store = readScopeStore(file)
  const entry = Object.hasOwn(store.byIdentity, identityKey) ? store.byIdentity[identityKey] : undefined
  if (!entry) return emptyScopeEntry()
  return { local: copyScope(entry.local), baseline: copyScope(entry.baseline) }
}

function commit(file: string, store: SyncScopeStore): void {
  const byIdentity = emptyMap<ScopeEntry>()
  for (const [identityKey, entry] of Object.entries(store.byIdentity)) {
    const local = parseScope(entry.local)
    const baseline = parseScope(entry.baseline)
    if (local.include.length === 0 && local.exclude.length === 0 && baseline.include.length === 0 && baseline.exclude.length === 0) {
      continue
    }
    byIdentity[identityKey] = { local, baseline }
  }
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  writeFileSync(temp, `${JSON.stringify({ version: 1, byIdentity }, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  })
  chmodSync(temp, 0o600)
  renameSync(temp, file)
}

export function writeScopeEntry(
  file: string,
  identityKey: string,
  patch: { local?: SyncScope; baseline?: SyncScope },
): void {
  const store = readScopeStore(file)
  const current = Object.hasOwn(store.byIdentity, identityKey)
    ? store.byIdentity[identityKey]
    : emptyScopeEntry()
  const next: ScopeEntry = {
    local: patch.local ? normalizeScope(patch.local) : copyScope(current.local),
    baseline: patch.baseline ? normalizeScope(patch.baseline) : copyScope(current.baseline),
  }
  store.byIdentity[identityKey] = next
  commit(file, store)
}

export function writeLocalScope(file: string, identityKey: string, scope: SyncScope): void {
  writeScopeEntry(file, identityKey, { local: scope })
}

export function writeBaselineScope(file: string, identityKey: string, scope: SyncScope): void {
  writeScopeEntry(file, identityKey, { baseline: scope })
}

export function deleteScopeEntry(file: string, identityKey: string): void {
  const store = readScopeStore(file)
  if (!Object.hasOwn(store.byIdentity, identityKey)) return
  delete store.byIdentity[identityKey]
  commit(file, store)
}
