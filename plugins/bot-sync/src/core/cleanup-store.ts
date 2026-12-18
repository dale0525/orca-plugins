// Two stores for the cross-machine old-copy flow:
//   - local acks (`<pluginDataDir>/cleanup-acks.json`, owner-only): which cleanup event a machine has
//     already decided about, so a prompt never comes back for the same event;
//   - the remote tombstone log (`<botDir>/cleanup.json`): what a cleanup removed and the digests of
//     the removed files, with no file content, bounded so a huge directory degrades to `coarse`.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { CleanupEvent, CleanupEventFile, CleanupLog } from '../shared/types.ts'
import { validatePortableRelPath } from './identity.ts'

export const MAX_CLEANUP_EVENT_FILES = 2000
export const MAX_CLEANUP_EVENT_BYTES = 256 * 1024

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function emptyMap<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

function writePrivateJson(file: string, payload: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  chmodSync(temp, 0o600)
  renameSync(temp, file)
}

// ------------------------------------------------------------------ local cleanup acks

export interface CleanupAckStore {
  version: 1
  byIdentity: Record<string, Record<string, string>>
}

export function readCleanupAckStore(file: string): CleanupAckStore {
  const byIdentity = emptyMap<Record<string, string>>()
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
  for (const [identityKey, rawAcks] of Object.entries(parsed.byIdentity)) {
    if (!isPlainObject(rawAcks)) continue
    const acks = emptyMap<string>()
    for (const [path, cleanupId] of Object.entries(rawAcks)) {
      if (typeof cleanupId === 'string' && cleanupId.length > 0) acks[path] = cleanupId
    }
    if (Object.keys(acks).length > 0) byIdentity[identityKey] = acks
  }
  return { version: 1, byIdentity }
}

export function readCleanupAcks(file: string, identityKey: string): Record<string, string> {
  const store = readCleanupAckStore(file)
  const acks = Object.hasOwn(store.byIdentity, identityKey) ? store.byIdentity[identityKey] : null
  const copy = emptyMap<string>()
  if (!acks) return copy
  for (const [path, cleanupId] of Object.entries(acks)) copy[path] = cleanupId
  return copy
}

export function readCleanupAck(file: string, identityKey: string, path: string): string | null {
  const store = readCleanupAckStore(file)
  const acks = Object.hasOwn(store.byIdentity, identityKey) ? store.byIdentity[identityKey] : null
  if (!acks || !Object.hasOwn(acks, path)) return null
  return acks[path]
}

function commitAcks(file: string, store: CleanupAckStore): void {
  const byIdentity = emptyMap<Record<string, string>>()
  for (const [identityKey, acks] of Object.entries(store.byIdentity)) {
    const clean = emptyMap<string>()
    for (const [path, cleanupId] of Object.entries(acks)) {
      if (typeof cleanupId === 'string' && cleanupId.length > 0) clean[path] = cleanupId
    }
    if (Object.keys(clean).length > 0) byIdentity[identityKey] = clean
  }
  writePrivateJson(file, { version: 1, byIdentity })
}

export function writeCleanupAck(
  file: string,
  identityKey: string,
  path: string,
  cleanupId: string,
): void {
  if (typeof path !== 'string' || path.length === 0) return
  const store = readCleanupAckStore(file)
  const acks = Object.hasOwn(store.byIdentity, identityKey)
    ? store.byIdentity[identityKey]
    : emptyMap<string>()
  if (Object.hasOwn(acks, path) && acks[path] === cleanupId) return
  acks[path] = cleanupId
  store.byIdentity[identityKey] = acks
  commitAcks(file, store)
}

export function deleteCleanupAck(file: string, identityKey: string, path: string): void {
  const store = readCleanupAckStore(file)
  const acks = Object.hasOwn(store.byIdentity, identityKey) ? store.byIdentity[identityKey] : null
  if (!acks || !Object.hasOwn(acks, path)) return
  delete acks[path]
  if (Object.keys(acks).length === 0) delete store.byIdentity[identityKey]
  commitAcks(file, store)
}

export function deleteCleanupAcksForIdentity(file: string, identityKey: string): void {
  const store = readCleanupAckStore(file)
  if (!Object.hasOwn(store.byIdentity, identityKey)) return
  delete store.byIdentity[identityKey]
  commitAcks(file, store)
}

// ------------------------------------------------------------------ remote cleanup log

export function emptyCleanupLog(): CleanupLog {
  return { schemaVersion: 1, events: emptyMap<CleanupEvent>() }
}

function parseEvent(raw: unknown): CleanupEvent | null {
  if (!isPlainObject(raw)) return null
  if (typeof raw.path !== 'string' || !validatePortableRelPath(raw.path).ok) return null
  if (typeof raw.cleanupId !== 'string' || raw.cleanupId.length === 0) return null
  if (typeof raw.cleanedAt !== 'string' || raw.cleanedAt.length === 0) return null
  const fileCount = Number.isFinite(Number(raw.fileCount)) ? Math.max(0, Math.trunc(Number(raw.fileCount))) : 0
  const totalBytes = Number.isFinite(Number(raw.totalBytes)) ? Math.max(0, Math.trunc(Number(raw.totalBytes))) : 0
  const files: CleanupEventFile[] = []
  if (Array.isArray(raw.files)) {
    for (const entry of raw.files) {
      if (!isPlainObject(entry)) continue
      if (typeof entry.relPath !== 'string' || typeof entry.sha256 !== 'string') continue
      if (!Number.isFinite(Number(entry.size))) continue
      files.push({ relPath: entry.relPath, sha256: entry.sha256, size: Math.max(0, Math.trunc(Number(entry.size))) })
    }
  }
  return {
    cleanupId: raw.cleanupId,
    cleanedAt: raw.cleanedAt,
    path: raw.path,
    fileCount,
    totalBytes,
    files,
    ...(raw.coarse === true ? { coarse: true } : {}),
  }
}

/** A corrupt or missing log reads as an empty one: it must never fail a refresh. */
export function parseCleanupLog(text: string | null | undefined): CleanupLog {
  if (typeof text !== 'string' || text.length === 0) return emptyCleanupLog()
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return emptyCleanupLog()
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.events)) return emptyCleanupLog()
  const events = emptyMap<CleanupEvent>()
  for (const raw of Object.values(parsed.events)) {
    const event = parseEvent(raw)
    if (event) events[event.path] = event
  }
  return { schemaVersion: 1, events }
}

export function serializeCleanupLog(log: CleanupLog): string {
  const events = emptyMap<CleanupEvent>()
  for (const path of Object.keys(log.events).sort()) {
    events[path] = log.events[path]
  }
  return `${JSON.stringify({ schemaVersion: 1, events }, null, 2)}\n`
}

/**
 * A single event that would bloat the repository or be too large to compare degrades to a coarse
 * tombstone: the path and totals stay, the per-file fingerprints are dropped, and every machine
 * treats it as unsafe until a person looks.
 */
export function boundCleanupEvent(event: CleanupEvent): CleanupEvent {
  if (event.files.length > MAX_CLEANUP_EVENT_FILES) {
    return { ...event, files: [], coarse: true }
  }
  if (Buffer.byteLength(JSON.stringify(event), 'utf8') > MAX_CLEANUP_EVENT_BYTES) {
    let files = event.files
    while (files.length > 0) {
      files = files.slice(0, Math.floor(files.length / 2))
      const candidate: CleanupEvent = { ...event, files, coarse: true }
      if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= MAX_CLEANUP_EVENT_BYTES) return candidate
    }
    return { ...event, files: [], coarse: true }
  }
  return event
}

/** One path keeps only its newest event. */
export function upsertCleanupEvent(log: CleanupLog, event: CleanupEvent): CleanupLog {
  const events = emptyMap<CleanupEvent>()
  for (const [path, existing] of Object.entries(log.events)) events[path] = existing
  const existing = Object.hasOwn(events, event.path) ? events[event.path] : null
  if (!existing || existing.cleanedAt <= event.cleanedAt) {
    events[event.path] = boundCleanupEvent(event)
  }
  return { schemaVersion: 1, events }
}
