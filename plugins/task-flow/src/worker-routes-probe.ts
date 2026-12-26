// Worker-route probe: turns the two `orca agent ...` reads into short-lived, workspace-isolated
// caches the routing service reads from. Every method is async and never throws — a failed,
// timed-out or「not trustworthy」probe keeps the last verified cache and marks it stale until a later
// probe genuinely succeeds, and returns no models when it has nothing trustworthy, so the service
// never fabricates a model id or an effort level. Raw CLI diagnostics never travel through here: the
// installed read is a closed code, and the models read already collapses to a closed code upstream.
import type {
  RawInstalledAgent,
  RouteAgentView,
  RouteModelView,
  WorkerRoutesProbeError,
  WorkerRoutesProbeState,
} from './protocol.ts'
import type { AgentInstalledProbeResult, AgentModelRecord, AgentModelsResult, OrcaCli } from './orca-cli.ts'

/**
 * The CLI seams the probe uses. `agentInstalledProbe` is the preferred, closed-code installed read;
 * `agentInstalled` is kept only so an older injector (or a plain fake) still works. `OrcaCli`
 * structurally satisfies this.
 */
export type WorkerRoutesProbeCli = Pick<OrcaCli, 'agentModels'> & {
  agentInstalledProbe?(): Promise<AgentInstalledProbeResult>
  agentInstalled?(): Promise<RawInstalledAgent[] | null>
}

export type InstalledAgentsProbeResult = {
  agents: RouteAgentView[]
  probe: WorkerRoutesProbeState
  /** The confirmed default agent id (`orca agent installed` says `default: true`), when there is one. */
  defaultAgent?: string
}

export type AgentModelsProbeResult = {
  models: RouteModelView[]
  probe: WorkerRoutesProbeState
}

export type WorkerRoutesProbe = {
  listInstalledAgents(refresh?: boolean): Promise<InstalledAgentsProbeResult>
  listAgentModels(input: { agent: string; worktree?: string; refresh?: boolean }): Promise<AgentModelsProbeResult>
}

export type WorkerRoutesProbeOptions = {
  now?: () => number
  /** Short TTL: a stale-but-verified cache is preferred over a fresh spawn on every drawer open. */
  ttlMs?: number
}

const DEFAULT_PROBE_TTL_MS = 30_000

type AgentsCacheEntry = {
  agents: RouteAgentView[]
  defaultAgent?: string
  fetchedAt: number
  /** Last failed probe's closed code: stays set (stale) until a later probe succeeds. */
  error?: WorkerRoutesProbeError
}
type ModelsCacheEntry = {
  models: RouteModelView[]
  modelsDifferByWorkspace: boolean
  fetchedAt: number
  /** Last failed probe's closed code: stays set (stale) until a later probe succeeds. */
  error?: WorkerRoutesProbeError
}

function cloneAgent(agent: RouteAgentView): RouteAgentView {
  return { ...agent }
}

function cloneModel(model: RouteModelView): RouteModelView {
  return { ...model, efforts: model.efforts.map((effort) => ({ ...effort })) }
}

/** Cache key isolates by agent AND workspace: a worktree-sensitive agent never leaks one view into another. */
function modelsCacheKey(agent: string, worktree: string): string {
  return `${agent}\u0000${worktree}`
}

/** A failed/stale cache entry is still returned, but its probe state must show「未验证」until success. */
function cacheProbe(
  entry: ProjectsCacheState,
  extra: { worktree?: string; modelsDifferByWorkspace?: boolean } = {},
): WorkerRoutesProbeState {
  return {
    source: 'cache',
    stale: entry.error !== undefined,
    ...(entry.error !== undefined ? { error: entry.error } : {}),
    ...(extra.modelsDifferByWorkspace ? { modelsDifferByWorkspace: true } : {}),
    ...(extra.worktree ? { worktree: extra.worktree } : {}),
    probedAt: entry.fetchedAt,
  }
}
type ProjectsCacheState = { fetchedAt: number; error?: WorkerRoutesProbeError }

function toRouteModel(record: AgentModelRecord): RouteModelView | null {
  const id = typeof record.id === 'string' ? record.id.trim() : ''
  if (id.length === 0) return null
  const effortsKnown = record.effortsKnown === true
  // `effortsKnown: false` must never ship invented levels: only trust the list when it is known.
  const efforts = effortsKnown
    ? record.efforts
        .filter((effort) => effort && typeof effort.value === 'string' && effort.value.trim().length > 0)
        .map((effort) => ({ value: effort.value, ...(effort.label ? { label: effort.label } : {}) }))
    : []
  return {
    id,
    ...(typeof record.name === 'string' && record.name.trim().length > 0 ? { name: record.name } : {}),
    efforts,
    effortsKnown,
    ...(record.isDefault === true ? { isDefault: true } : {}),
  }
}

async function probeInstalledAgents(
  cli: WorkerRoutesProbeCli,
): Promise<{ ok: true; agents: RawInstalledAgent[] } | { ok: false; error: WorkerRoutesProbeError }> {
  // Prefer the closed-code seam so a failed installed read never deposits raw stderr into the
  // shared warning channel. Fall back to the legacy seam only when it is the only one present.
  if (cli.agentInstalledProbe) {
    let result: AgentInstalledProbeResult
    try {
      result = await cli.agentInstalledProbe()
    } catch {
      return { ok: false, error: 'unknown' }
    }
    if (!result || result.ok !== true) {
      return { ok: false, error: result && result.ok === false ? result.error : 'unknown' }
    }
    return { ok: true, agents: result.agents }
  }
  if (!cli.agentInstalled) return { ok: false, error: 'cli_missing' }
  let rows: RawInstalledAgent[] | null
  try {
    rows = await cli.agentInstalled()
  } catch {
    return { ok: false, error: 'unknown' }
  }
  // `null` means the probe could not read the list (distinct from a real empty host, which is `[]`).
  if (rows === null) return { ok: false, error: 'unknown' }
  return { ok: true, agents: rows }
}

function toRouteAgents(rows: RawInstalledAgent[]): { agents: RouteAgentView[]; defaultAgent?: string } {
  const agents: RouteAgentView[] = []
  let defaultAgent: string | undefined
  for (const row of rows) {
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    if (id.length === 0) continue
    const isDefault = row.default === true
    if (isDefault && defaultAgent === undefined) defaultAgent = id
    agents.push({
      id,
      ...(typeof row.name === 'string' && row.name.trim().length > 0 ? { name: row.name } : {}),
      installed: true,
      ...(isDefault ? { isDefault: true } : {}),
    })
  }
  return { agents, ...(defaultAgent !== undefined ? { defaultAgent } : {}) }
}

async function probeAgentModels(
  cli: WorkerRoutesProbeCli,
  agent: string,
  worktree: string,
): Promise<
  | { ok: true; models: RouteModelView[]; modelsDifferByWorkspace: boolean }
  | { ok: false; error: WorkerRoutesProbeError }
> {
  if (!cli.agentModels) return { ok: false, error: 'cli_missing' }
  let result: AgentModelsResult
  try {
    result = await cli.agentModels({ agent, ...(worktree.length > 0 ? { worktree } : {}) })
  } catch {
    return { ok: false, error: 'unknown' }
  }
  if (!result || result.ok !== true) {
    return { ok: false, error: result && result.ok === false ? result.error : 'unknown' }
  }
  const models: RouteModelView[] = []
  for (const record of result.models) {
    const mapped = toRouteModel(record)
    if (mapped) models.push(mapped)
  }
  return { ok: true, models, modelsDifferByWorkspace: result.modelsDifferByWorkspace === true }
}

export function createWorkerRoutesProbe(
  cli: WorkerRoutesProbeCli,
  options: WorkerRoutesProbeOptions = {},
): WorkerRoutesProbe {
  const now = options.now ?? (() => Date.now())
  const ttlMs =
    Number.isFinite(options.ttlMs) && (options.ttlMs as number) >= 0 ? (options.ttlMs as number) : DEFAULT_PROBE_TTL_MS

  let agentsCache: AgentsCacheEntry | null = null
  let agentsInflight: Promise<InstalledAgentsProbeResult> | null = null

  const modelsCache = new Map<string, ModelsCacheEntry>()
  const modelsInflight = new Map<string, Promise<AgentModelsProbeResult>>()

  async function listInstalledAgents(refresh = false): Promise<InstalledAgentsProbeResult> {
    const at = now()
    if (!refresh && agentsCache && at - agentsCache.fetchedAt < ttlMs) {
      return {
        agents: agentsCache.agents.map(cloneAgent),
        probe: cacheProbe(agentsCache),
        ...(agentsCache.defaultAgent !== undefined ? { defaultAgent: agentsCache.defaultAgent } : {}),
      }
    }
    // In-flight requests are merged: concurrent drawer opens share one CLI spawn.
    if (agentsInflight) return agentsInflight
    const run = (async (): Promise<InstalledAgentsProbeResult> => {
      const result = await probeInstalledAgents(cli)
      if (result.ok) {
        const entry: AgentsCacheEntry = { ...toRouteAgents(result.agents), fetchedAt: now() }
        agentsCache = entry
        return {
          agents: entry.agents.map(cloneAgent),
          probe: { source: 'live', stale: false, probedAt: entry.fetchedAt },
          ...(entry.defaultAgent !== undefined ? { defaultAgent: entry.defaultAgent } : {}),
        }
      }
      // Probe failed: keep the last verified cache, flag it stale, and PERSIST the marker on the
      // entry so the next reads inside the TTL keep showing「未验证」until a later probe succeeds.
      if (agentsCache) {
        agentsCache = { ...agentsCache, error: result.error }
        return {
          agents: agentsCache.agents.map(cloneAgent),
          probe: cacheProbe(agentsCache),
          ...(agentsCache.defaultAgent !== undefined ? { defaultAgent: agentsCache.defaultAgent } : {}),
        }
      }
      return { agents: [], probe: { source: 'none', stale: false, error: result.error } }
    })()
    agentsInflight = run
    try {
      return await run
    } finally {
      agentsInflight = null
    }
  }

  async function listAgentModels(input: {
    agent: string
    worktree?: string
    refresh?: boolean
  }): Promise<AgentModelsProbeResult> {
    const agent = typeof input?.agent === 'string' ? input.agent.trim() : ''
    const rawWorktree = typeof input?.worktree === 'string' ? input.worktree.trim() : ''
    const worktree = rawWorktree.length > 0 ? rawWorktree : ''
    const refresh = input?.refresh === true
    if (agent.length === 0) {
      return { models: [], probe: { source: 'none', stale: false, error: 'unknown' } }
    }
    const key = modelsCacheKey(agent, worktree)
    const at = now()
    const cached = modelsCache.get(key)
    if (!refresh && cached && at - cached.fetchedAt < ttlMs) {
      return {
        models: cached.models.map(cloneModel),
        probe: cacheProbe(cached, {
          ...(worktree.length > 0 ? { worktree } : {}),
          ...(cached.modelsDifferByWorkspace ? { modelsDifferByWorkspace: true } : {}),
        }),
      }
    }
    const inflight = modelsInflight.get(key)
    if (inflight) return inflight
    const run = (async (): Promise<AgentModelsProbeResult> => {
      const result = await probeAgentModels(cli, agent, worktree)
      if (result.ok) {
        // A completed listing that legitimately has no models (origin known, not listing, no
        // unavailability) is a valid empty result — it replaces the cache and clears any stale flag.
        const entry: ModelsCacheEntry = {
          models: result.models,
          modelsDifferByWorkspace: result.modelsDifferByWorkspace,
          fetchedAt: now(),
        }
        modelsCache.set(key, entry)
        return {
          models: result.models.map(cloneModel),
          probe: {
            source: 'live',
            stale: false,
            ...(entry.modelsDifferByWorkspace ? { modelsDifferByWorkspace: true } : {}),
            ...(worktree.length > 0 ? { worktree } : {}),
            probedAt: entry.fetchedAt,
          },
        }
      }
      // Timeout / incomplete / failed: reuse this workspace's verified cache, mark it「未验证」and
      // persist the marker so a read inside the TTL does not silently flip back to fresh.
      const previous = modelsCache.get(key)
      if (previous) {
        const failedEntry: ModelsCacheEntry = { ...previous, error: result.error }
        modelsCache.set(key, failedEntry)
        return {
          models: previous.models.map(cloneModel),
          probe: cacheProbe(failedEntry, {
            ...(worktree.length > 0 ? { worktree } : {}),
            ...(previous.modelsDifferByWorkspace ? { modelsDifferByWorkspace: true } : {}),
          }),
        }
      }
      return {
        models: [],
        probe: {
          source: 'none',
          stale: false,
          error: result.error,
          ...(worktree.length > 0 ? { worktree } : {}),
        },
      }
    })()
    modelsInflight.set(key, run)
    try {
      return await run
    } finally {
      modelsInflight.delete(key)
    }
  }

  return { listInstalledAgents, listAgentModels }
}
