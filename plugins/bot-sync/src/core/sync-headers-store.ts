// The HTTP MCP request headers this machine owns. Orca treats a plaintext `headers` block in
// `.orca/bot-tools.json` as a one-time hand-over: on the next read it moves the values into its own
// per-Bot credential store and erases them from the file, so the file alone can no longer say what a
// server is sending. This store keeps that answer per Bot folder and server name, in a private
// (0600) JSON file next to the pending queue, and the planner is the only writer.
//
// Folder names, server names and header names come from Bot folders and hand-editable JSON, so every
// map here is prototype-free and every lookup is an own-property read: a server literally named
// `toString` or a folder named `constructor` must be an ordinary key, never a prototype lookup.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  emptyKeyedObject,
  ownValue,
  setOwnKey,
  validateSyncHeaders,
} from '../shared/sync-headers-validation.ts'

export {
  MAX_SYNC_HEADERS,
  MAX_SYNC_HEADER_NAME,
  MAX_SYNC_HEADER_VALUE,
  validateSyncHeaders,
  type SyncHeadersValidation,
} from '../shared/sync-headers-validation.ts'

export type SyncHeadersMap = Record<string, Record<string, string>>

export interface SyncHeadersStore {
  schemaVersion: 1
  bots: Record<string, SyncHeadersMap>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function emptySyncHeadersStore(): SyncHeadersStore {
  return { schemaVersion: 1, bots: emptyKeyedObject<SyncHeadersMap>() }
}

function normalizeMap(value: unknown): Record<string, string> | null {
  const checked = validateSyncHeaders(value)
  if (!checked.ok || Object.keys(checked.headers).length === 0) return null
  return checked.headers
}

function copyMap(source: Record<string, string>): Record<string, string> {
  const copy = emptyKeyedObject<string>()
  for (const [key, value] of Object.entries(source)) setOwnKey(copy, key, value)
  return copy
}

/** A corrupt or missing file reads as an empty store: it must never fail a refresh. */
export function readSyncHeadersStore(file: string): SyncHeadersStore {
  if (!existsSync(file)) return emptySyncHeadersStore()
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch {
    return emptySyncHeadersStore()
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.bots)) return emptySyncHeadersStore()
  const bots = emptyKeyedObject<SyncHeadersMap>()
  for (const [folder, servers] of Object.entries(parsed.bots)) {
    if (!isPlainObject(servers)) continue
    const map = emptyKeyedObject<Record<string, string>>()
    for (const [serverName, headers] of Object.entries(servers)) {
      const normalized = normalizeMap(headers)
      if (normalized) setOwnKey(map, serverName, normalized)
    }
    if (Object.keys(map).length > 0) setOwnKey(bots, folder, map)
  }
  return { schemaVersion: 1, bots }
}

export function readSyncHeadersForFolder(file: string, folder: string): SyncHeadersMap {
  const map = ownValue(readSyncHeadersStore(file).bots, folder)
  const copy = emptyKeyedObject<Record<string, string>>()
  if (!map) return copy
  for (const [serverName, headers] of Object.entries(map)) setOwnKey(copy, serverName, copyMap(headers))
  return copy
}

/** Atomic replace through a same-directory temporary file, so a crash never leaves half a file. */
function commit(file: string, store: SyncHeadersStore): void {
  const bots = emptyKeyedObject<SyncHeadersMap>()
  for (const [folder, servers] of Object.entries(store.bots)) {
    const map = emptyKeyedObject<Record<string, string>>()
    for (const [serverName, headers] of Object.entries(servers)) {
      if (Object.keys(headers).length === 0) continue
      setOwnKey(map, serverName, headers)
    }
    if (Object.keys(map).length > 0) setOwnKey(bots, folder, map)
  }
  const payload: SyncHeadersStore = { schemaVersion: 1, bots }
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  // `mode` is filtered by the process umask, and these values are plaintext credentials.
  chmodSync(temp, 0o600)
  renameSync(temp, file)
}

/** `headers` must already have passed `validateSyncHeaders`; an empty map removes the entry. */
export function writeSyncHeadersForServer(
  file: string,
  folder: string,
  serverName: string,
  headers: Record<string, string>,
): void {
  const store = readSyncHeadersStore(file)
  const servers = ownValue(store.bots, folder)
  if (Object.keys(headers).length === 0) {
    if (!servers || !Object.hasOwn(servers, serverName)) return
    delete servers[serverName]
    commit(file, store)
    return
  }
  const current = ownValue(servers, serverName)
  if (current && JSON.stringify(current) === JSON.stringify(headers)) return
  const next = servers ?? emptyKeyedObject<Record<string, string>>()
  setOwnKey(next, serverName, copyMap(headers))
  setOwnKey(store.bots, folder, next)
  commit(file, store)
}

export function removeSyncHeadersForServer(file: string, folder: string, serverName: string): void {
  writeSyncHeadersForServer(file, folder, serverName, {})
}

/** Used when a Bot folder is created or dropped: the whole folder entry is replaced or removed. */
export function replaceSyncHeadersForFolder(
  file: string,
  folder: string,
  headers: SyncHeadersMap,
): void {
  const store = readSyncHeadersStore(file)
  const map = emptyKeyedObject<Record<string, string>>()
  for (const [serverName, value] of Object.entries(headers)) {
    const normalized = normalizeMap(value)
    if (normalized) setOwnKey(map, serverName, normalized)
  }
  if (Object.keys(map).length === 0) {
    if (!Object.hasOwn(store.bots, folder)) return
    delete store.bots[folder]
    commit(file, store)
    return
  }
  setOwnKey(store.bots, folder, map)
  commit(file, store)
}

export function clearSyncHeadersForFolder(file: string, folder: string): void {
  replaceSyncHeadersForFolder(file, folder, emptyKeyedObject<Record<string, string>>())
}
