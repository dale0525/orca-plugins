import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'

function versionOf(content) {
  return createHash('sha256').update(content).digest('hex')
}

function assertRelativePath(relativePath) {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new TypeError('workspace path must be a non-empty string')
  }
  const normalized = relativePath.replaceAll('\\', '/')
  if (normalized.startsWith('/') || normalized.split('/').includes('..')) {
    throw new Error(`workspace path escapes root: ${relativePath}`)
  }
  return normalized
}

/**
 * Small host-side versioned file store. The lock serializes compare-and-write
 * operations inside the host process; the temp-file rename keeps readers
 * from observing a partial chapter document.
 */
export class FileVersionStore {
  #root
  #locks = new Map()

  constructor(root) {
    this.#root = resolve(root)
  }

  #path(relativePath) {
    const normalized = assertRelativePath(relativePath)
    const path = resolve(this.#root, normalized)
    if (path !== this.#root && !path.startsWith(this.#root + sep)) {
      throw new Error(`workspace path escapes root: ${relativePath}`)
    }
    return path
  }

  async read(relativePath) {
    const path = this.#path(relativePath)
    const content = await readFile(path)
    return { content: content.toString('utf8'), version: versionOf(content) }
  }

  async replaceIfVersion(relativePath, expectedVersion, nextContent) {
    const normalized = assertRelativePath(relativePath)
    const path = this.#path(normalized)
    if (typeof expectedVersion !== 'string' || typeof nextContent !== 'string') {
      throw new TypeError('expectedVersion and nextContent must be strings')
    }

    const previous = this.#locks.get(normalized) ?? Promise.resolve()
    let release
    const current = new Promise((resolveRelease) => { release = resolveRelease })
    const queued = previous.then(() => current)
    this.#locks.set(normalized, queued)
    await previous

    try {
      const currentSnapshot = await this.read(normalized)
      if (currentSnapshot.version !== expectedVersion) {
        return {
          ok: false,
          status: 409,
          reason: 'version_mismatch',
          current: currentSnapshot,
        }
      }

      const nextBuffer = Buffer.from(nextContent, 'utf8')
      const nextVersion = versionOf(nextBuffer)
      await mkdir(dirname(path), { recursive: true })
      const temporary = `${path}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, nextBuffer, { flag: 'wx' })
        await rename(temporary, path)
      } finally {
        // A successful rename makes this a harmless no-op; a failed write does
        // not leave an abandoned partial document behind.
        try {
          await unlink(temporary)
        } catch {
          // The temp file may already have been renamed.
        }
      }
      return { ok: true, status: 200, version: nextVersion }
    } finally {
      release()
      if (this.#locks.get(normalized) === queued) this.#locks.delete(normalized)
    }
  }

  /**
   * Create a file only when nothing occupies the path.
   *
   * `replaceIfVersion` deliberately requires an existing file, so multi-file
   * write-back needs this companion primitive to create chapters
   * without racing an external writer. The `wx` flag makes the existence check
   * and the creation a single atomic operation at the filesystem level.
   *
   * @param {string} relativePath - workspace-relative path.
   * @param {string} nextContent - file content.
   * @returns {Promise<{ok: boolean, status: number, reason?: string, version?: string, current?: object}>} outcome.
   */
  async createIfAbsent(relativePath, nextContent) {
    const normalized = assertRelativePath(relativePath)
    const path = this.#path(normalized)
    if (typeof nextContent !== 'string') {
      throw new TypeError('nextContent must be a string')
    }

    const previous = this.#locks.get(normalized) ?? Promise.resolve()
    let release
    const current = new Promise((resolveRelease) => { release = resolveRelease })
    const queued = previous.then(() => current)
    this.#locks.set(normalized, queued)
    await previous

    try {
      const nextBuffer = Buffer.from(nextContent, 'utf8')
      const nextVersion = versionOf(nextBuffer)
      await mkdir(dirname(path), { recursive: true })
      try {
        await writeFile(path, nextBuffer, { flag: 'wx' })
      } catch (error) {
        if (error?.code === 'EEXIST') {
          return {
            ok: false,
            status: 409,
            reason: 'already_exists',
            current: await this.read(normalized),
          }
        }
        throw error
      }
      return { ok: true, status: 201, version: nextVersion }
    } finally {
      release()
      if (this.#locks.get(normalized) === queued) this.#locks.delete(normalized)
    }
  }

  /**
   * Delete a file only when its content still matches the expected version.
   * @param {string} relativePath - workspace-relative path.
   * @param {string} expectedVersion - sha256 the caller last observed.
   * @returns {Promise<{ok: boolean, status: number, reason?: string, current?: object}>} outcome.
   */
  async removeIfVersion(relativePath, expectedVersion) {
    const normalized = assertRelativePath(relativePath)
    const path = this.#path(normalized)
    if (typeof expectedVersion !== 'string') {
      throw new TypeError('expectedVersion must be a string')
    }

    const previous = this.#locks.get(normalized) ?? Promise.resolve()
    let release
    const current = new Promise((resolveRelease) => { release = resolveRelease })
    const queued = previous.then(() => current)
    this.#locks.set(normalized, queued)
    await previous

    try {
      const currentSnapshot = await this.read(normalized)
      if (currentSnapshot.version !== expectedVersion) {
        return { ok: false, status: 409, reason: 'version_mismatch', current: currentSnapshot }
      }
      await unlink(path)
      return { ok: true, status: 200 }
    } finally {
      release()
      if (this.#locks.get(normalized) === queued) this.#locks.delete(normalized)
    }
  }
}

export { versionOf }
