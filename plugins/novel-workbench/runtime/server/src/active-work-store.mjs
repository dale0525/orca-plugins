/**
 * Runtime state files for one standalone workbench instance.
 *
 * Both files live under `<root>/.novel-workbench/`, which the repository already
 * ignores, and are written with a temporary file + rename so a reader never sees
 * a half-written JSON document. The instance file is how a parent process
 * discovers a healthy server without polling; the active-work file is how an
 * Agent learns which work the writer is browsing.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

/** The state directory for one workspace root. */
export function stateDir(root) {
  return join(resolve(root), '.novel-workbench')
}

/** The instance-discovery file. */
export function serverRecordPath(root) {
  return join(stateDir(root), 'workbench-server.json')
}

/** The currently-browsed work file. */
export function activeWorkPath(root) {
  return join(stateDir(root), 'active-work.json')
}

/**
 * Write JSON atomically: temp file in the same directory, then rename.
 *
 * @param {string} path - destination.
 * @param {unknown} value - JSON-serialisable value.
 * @returns {Promise<void>}
 */
export async function atomicWriteJson(path, value) {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await rename(temporary, path)
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

/**
 * Read a JSON file, or null when it is absent or unreadable.
 *
 * @param {string} path - file to read.
 * @returns {Promise<unknown|null>}
 */
export async function readJsonFile(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

/** Remove a file, tolerating absence. */
export async function removeFile(path) {
  await unlink(path).catch(() => {})
}

/**
 * The active-work file for one root.
 *
 * @param {object} options - store options.
 * @param {string} options.root - workspace root.
 * @param {() => string} [options.now] - clock, injectable for tests.
 * @returns {{path: string, read: Function, write: Function, clear: Function}} the store.
 */
export function createActiveWorkStore({ root, now = () => new Date().toISOString() }) {
  const path = activeWorkPath(root)
  return {
    path,
    read: () => readJsonFile(path),
    async write(record) {
      if (record === null || record === undefined) {
        await removeFile(path)
        return null
      }
      const document = { ...record, updated_at: now() }
      await atomicWriteJson(path, document)
      return document
    },
    clear: () => removeFile(path),
  }
}
