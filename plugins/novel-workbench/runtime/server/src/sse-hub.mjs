/**
 * Server-Sent Events fan-out with the three-layer anti-loop contract.
 *
 * Layer 1 lives here: every successful workbench write records the path, the
 * content hash and the writing tab's id for a short TTL. When the shared
 * `fs.watch` later reports the same path and hash, the event is labelled
 * `origin: 'workbench'` and is not sent back to the tab that wrote it. Other tabs
 * still receive it, which is how two open workbenches stay in sync.
 *
 * Layers 2 and 3 live in the client (`runtime.js`'s hash comparison and
 * `views/novel.js`'s editor-state matrix).
 */

/** How long a write is remembered for loop suppression. */
export const RECENT_WRITE_TTL_MS = 3000

/** SSE heartbeat cadence. */
export const SSE_HEARTBEAT_MS = 25000

/**
 * Classify one workspace-relative path for the client's refresh policy.
 *
 * @param {string} path - `works/<work>/...`.
 * @returns {'event'|'chapter'|'canon'|'outline'|'screenplay'|'production'|'project'|'other'} kind.
 */
export function classifyPathKind(path) {
  const normalized = String(path || '').replaceAll('\\', '/')
  if (normalized.endsWith('/project.yaml')) return 'project'
  if (normalized.includes('/01_novel/events/')) return 'event'
  if (normalized.includes('/01_novel/chapters/')) return 'chapter'
  if (normalized.includes('/canon/')) return 'canon'
  if (normalized.includes('/01_novel/outlines/')) return 'outline'
  if (normalized.includes('/02_screenplay/')) return 'screenplay'
  if (normalized.includes('/03_production/')) return 'production'
  return 'other'
}

/**
 * The work a path belongs to: `works/<work>`.
 *
 * @param {string} path - workspace-relative path.
 * @returns {string|null} the project handle, or null outside `works/`.
 */
export function projectPathOf(path) {
  const match = /^(works\/[^/]+)\//.exec(String(path || '').replaceAll('\\', '/'))
  return match ? match[1] : null
}

/**
 * Create one hub per server instance.
 *
 * @param {object} [options] - hub options.
 * @param {number} [options.heartbeatMs] - heartbeat cadence.
 * @param {number} [options.recentWriteTtlMs] - loop-suppression window.
 * @param {() => number} [options.now] - clock.
 * @returns {object} hub API.
 */
export function createSseHub({
  heartbeatMs = SSE_HEARTBEAT_MS,
  recentWriteTtlMs = RECENT_WRITE_TTL_MS,
  now = Date.now,
} = {}) {
  const clients = new Map()
  const recentWrites = new Map()
  let nextId = 1
  let heartbeat = null

  const writeEvent = (client, event, data) => {
    if (!client || client.closed) return
    try {
      client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    } catch {
      remove(client.id)
    }
  }

  const ensureHeartbeat = () => {
    if (heartbeat !== null || clients.size === 0) return
    heartbeat = setInterval(() => {
      for (const client of clients.values()) {
        try {
          client.res.write(': ping\n\n')
        } catch {
          remove(client.id)
        }
      }
    }, heartbeatMs)
    heartbeat.unref?.()
  }

  const stopHeartbeat = () => {
    if (heartbeat === null) return
    clearInterval(heartbeat)
    heartbeat = null
  }

  /**
   * Register one SSE response.
   * @param {object} input - request/response pair.
   * @returns {{id: number, clientId: string|null}} the client handle.
   */
  function add({ req, res, clientId = null }) {
    const id = nextId++
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write('retry: 3000\n\n')
    const client = { id, res, clientId, closed: false }
    clients.set(id, client)
    req?.on?.('close', () => remove(id))
    res?.on?.('close', () => remove(id))
    writeEvent(client, 'ready', { client_id: clientId, ts: now() })
    ensureHeartbeat()
    return { id, clientId }
  }

  /** Remove one client. */
  function remove(id) {
    const client = clients.get(id)
    if (!client) return
    client.closed = true
    clients.delete(id)
    try { client.res.end() } catch { /* already gone */ }
    if (clients.size === 0) stopHeartbeat()
  }

  /**
   * Record a workbench-originated write for loop suppression.
   *
   * @param {{paths?: string[], versions?: Record<string,string|null>, clientId?: string|null}} mutation - write outcome.
   */
  function noteWrite(mutation) {
    if (!mutation || !Array.isArray(mutation.paths)) return
    const expiresAt = now() + recentWriteTtlMs
    for (const path of mutation.paths) {
      if (typeof path !== 'string' || path === '') continue
      const version = mutation.versions && typeof mutation.versions[path] === 'string' ? mutation.versions[path] : null
      recentWrites.set(path, { sha256: version, clientId: mutation.clientId ?? null, expiresAt })
    }
    for (const [path, entry] of recentWrites) {
      if (entry.expiresAt < now()) recentWrites.delete(path)
    }
  }

  /**
   * Publish one `fs.watch` change.
   *
   * @param {{path: string, digest: string|null, deleted: boolean, mtimeMs?: number|null}} change - watcher output.
   * @returns {object} the event payload that was published.
   */
  function publishFileChange(change) {
    const path = change.path
    const deleted = change.deleted === true
    const digest = deleted ? null : (change.digest ?? null)
    const recent = recentWrites.get(path)
    let origin = 'external'
    let clientId = null
    if (recent && recent.expiresAt >= now()) {
      const matches = deleted ? recent.sha256 === null : recent.sha256 === digest
      if (matches) {
        origin = 'workbench'
        clientId = recent.clientId
        recentWrites.delete(path)
      }
    } else if (recent) {
      recentWrites.delete(path)
    }
    const payload = {
      path,
      project_path: projectPathOf(path),
      kind: classifyPathKind(path),
      sha256: digest,
      deleted,
      origin,
      client_id: clientId,
      ts: now(),
    }
    for (const client of clients.values()) {
      if (origin === 'workbench' && clientId !== null && client.clientId === clientId) continue
      writeEvent(client, 'file_changed', payload)
    }
    return payload
  }

  /** Broadcast an arbitrary event to every client. */
  function broadcast(event, data) {
    for (const client of clients.values()) writeEvent(client, event, data)
  }

  /** Number of connected clients. */
  function count() {
    return clients.size
  }

  /** Close every client and stop the heartbeat. */
  function close() {
    stopHeartbeat()
    for (const client of [...clients.values()]) {
      writeEvent(client, 'shutdown', { reason: 'server_shutdown', ts: now() })
      remove(client.id)
    }
    recentWrites.clear()
  }

  return { add, remove, noteWrite, publishFileChange, broadcast, count, close }
}
