/**
 * The workbench server's half of the Orca bridge.
 *
 * The browser only talks to this server; the server forwards dispatches to the
 * Orca plugin worker's loopback control endpoint. When no worker is connected the
 * server answers with the explicit clipboard fallback rather than pretending the
 * dispatch happened.
 */

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

/**
 * Whether a URL points at a loopback control endpoint.
 *
 * @param {string} value - candidate URL.
 * @returns {boolean} true for http(s)://127.0.0.1, localhost or [::1].
 */
export function isLoopbackUrl(value) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    return LOOPBACK_HOSTNAMES.has(url.hostname)
  } catch {
    return false
  }
}

/** The stable fallback answer when no bridge is registered. */
export function bridgeUnavailable(reason = 'orca_bridge_unavailable') {
  return { ok: false, fallback: 'clipboard', reason }
}

/**
 * Create the bridge client for one server instance.
 *
 * @param {object} [options] - client options.
 * @param {Function} [options.fetchImpl] - injectable fetch.
 * @param {() => number} [options.now] - clock.
 * @param {number} [options.healthTimeoutMs] - health probe timeout.
 * @param {number} [options.dispatchTimeoutMs] - dispatch timeout.
 * @param {number} [options.heartbeatMs] - heartbeat cadence.
 * @returns {object} bridge API.
 */
export function createBridgeClient({
  fetchImpl = globalThis.fetch,
  now = Date.now,
  healthTimeoutMs = 800,
  dispatchTimeoutMs = 120000,
  heartbeatMs = 15000,
} = {}) {
  let bridgeUrl = null
  let bridgeToken = null
  let workspaceId = null
  let connected = false
  let agents = []
  let dispatchTarget = null
  let linkedBotName = null
  let heartbeat = null
  let lastError = null

  const request = async (url, options, timeoutMs) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      return await fetchImpl(url, { ...options, signal: controller.signal })
    } finally {
      clearTimeout(timer)
    }
  }

  const authHeaders = () => (bridgeToken ? { 'x-novel-workbench-bridge-token': bridgeToken } : {})

  async function probe() {
    if (!bridgeUrl || typeof fetchImpl !== 'function') return false
    try {
      const response = await request(`${bridgeUrl}/health`, { headers: { accept: 'application/json', ...authHeaders() } }, healthTimeoutMs)
      connected = response.ok
      if (response.ok) {
        const value = await response.json().catch(() => null)
        if (value && Array.isArray(value.agents)) agents = value.agents
        if (value && typeof value.dispatchTarget === 'string') dispatchTarget = value.dispatchTarget
        if (value && typeof value.linkedBotName === 'string') linkedBotName = value.linkedBotName
      }
    } catch (error) {
      connected = false
      lastError = String(error && error.message ? error.message : error)
    }
    return connected
  }

  const stopHeartbeat = () => {
    if (heartbeat === null) return
    clearInterval(heartbeat)
    heartbeat = null
  }

  const startHeartbeat = () => {
    if (heartbeat !== null) return
    heartbeat = setInterval(() => { void probe() }, heartbeatMs)
    heartbeat.unref?.()
  }

  /**
   * Register (or refresh) the worker endpoint.
   *
   * @param {{bridgeUrl: string, bridgeToken?: string, workspaceId?: string}} input - worker details.
   * @returns {Promise<{ok: boolean, connected: boolean, reason?: string}>} registration outcome.
   */
  async function register(input) {
    if (!input || !isLoopbackUrl(input.bridgeUrl)) return { ok: false, connected: false, reason: 'bridge_url_not_loopback' }
    bridgeUrl = String(input.bridgeUrl).replace(/\/+$/, '')
    bridgeToken = typeof input.bridgeToken === 'string' ? input.bridgeToken : bridgeToken
    workspaceId = typeof input.workspaceId === 'string' ? input.workspaceId : workspaceId
    const ok = await probe()
    if (ok) startHeartbeat()
    return { ok, connected: ok }
  }

  /**
   * Forward one dispatch. Never invents success.
   *
   * @param {object} payload - dispatch body.
   * @returns {Promise<object>} the worker's answer or the clipboard fallback.
   */
  async function dispatch(payload) {
    if (!bridgeUrl || !connected || typeof fetchImpl !== 'function') return bridgeUnavailable()
    try {
      const response = await request(`${bridgeUrl}/dispatch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', ...authHeaders() },
        body: JSON.stringify({ workspaceId, ...payload }),
      }, dispatchTimeoutMs)
      const value = await response.json().catch(() => null)
      if (response.ok && value && typeof value === 'object') return value
      return bridgeUnavailable(value && value.reason ? value.reason : `bridge_http_${response.status}`)
    } catch (error) {
      lastError = String(error && error.message ? error.message : error)
      return bridgeUnavailable()
    }
  }

  /** Push the browsed work to the worker. Best effort. */
  async function notifyActiveProject(record, overrideWorkspaceId) {
    if (!bridgeUrl || !connected || typeof fetchImpl !== 'function') return
    try {
      await request(`${bridgeUrl}/active-project`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', ...authHeaders() },
        body: JSON.stringify({ workspaceId: overrideWorkspaceId || workspaceId, activeProject: record }),
      }, healthTimeoutMs)
    } catch {
      // Selection sync is an enhancement; the file on disk remains authoritative.
    }
  }

  /** The current status, shaped for `/bridge/status`. */
  function status() {
    return {
      connected,
      workspaceId,
      agents: Array.isArray(agents) ? agents : [],
      ...(dispatchTarget ? { dispatchTarget } : {}),
      ...(linkedBotName ? { linkedBotName } : {}),
      ...(lastError ? { last_error: lastError } : {}),
      checked_at: now(),
    }
  }

  /** Release the heartbeat. */
  function close() {
    stopHeartbeat()
  }

  return { register, dispatch, notifyActiveProject, status, probe, close }
}
