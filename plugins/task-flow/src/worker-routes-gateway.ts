// Worker 路由网关（D, #51）：把 B 的探针与 C 的服务收敛成一个网关，供桌面 RPC、只读 MCP
// 回调与手机三字段摘要共用，并保证探针/读取异常不阻塞看板、手机只见三字段。
import {
  WORKER_ROUTES_REVISION_ABSENT,
  validateWorkerRouteWorktree,
  type GetWorkerRoutesResult,
  type ListRouteAgentsResult,
  type ListRouteModelsInput,
  type ListRouteModelsResult,
  type PreviewWorkerRoutesInput,
  type PreviewWorkerRoutesResult,
  type RouteAgentView,
  type RouteModelView,
  type SaveWorkerRoutesInput,
  type SaveWorkerRoutesResult,
  type WorkerRouteHealth,
  type WorkerRouteListResult,
  type WorkerRouteResolveInput,
  type WorkerRouteResolveResult,
  type WorkerRouteWarning,
  type WorkerRoutesProbeState,
} from './protocol.ts'

/** B 探针实例的最小结构（同 `worker-routes-probe.ts` 的 `createWorkerRoutesProbe(cli)`）。 */
export type WorkerRoutesProbeLike = {
  listInstalledAgents(refresh?: boolean): Promise<{
    agents: RouteAgentView[]
    probe: WorkerRoutesProbeState
    defaultAgent?: string
  }>
  listAgentModels(input: ListRouteModelsInput): Promise<{
    models: RouteModelView[]
    probe: WorkerRoutesProbeState
  }>
}

/** C 服务实例的最小结构（同 `worker-routes-service.ts` 的 `createWorkerRoutesService({path,probe})`）。 */
export type WorkerRoutesServiceLike = {
  resolveWorkerRoute(input: WorkerRouteResolveInput, ctx?: { worktree?: string }): Promise<WorkerRouteResolveResult>
  listWorkerRoutes(ctx?: { worktree?: string }): Promise<WorkerRouteListResult>
  getWorkerRoutes(input?: Record<string, never> | undefined): Promise<GetWorkerRoutesResult>
  previewWorkerRoutes(input: PreviewWorkerRoutesInput): Promise<PreviewWorkerRoutesResult>
  saveWorkerRoutes(input: SaveWorkerRoutesInput): Promise<SaveWorkerRoutesResult>
  health(): Promise<WorkerRouteHealth>
  /** Optional: drop any cached verification result so the next health read re-verifies fresh. */
  invalidateHealth?(): void
}

export type WorkerRoutesRuntimeLike = { probe: WorkerRoutesProbeLike; service: WorkerRoutesServiceLike }

/** D 暴露给 runtime 的唯一网关：五个桌面 RPC + 两只只读 MCP 回调 + 手机摘要都走它。 */
export type WorkerRoutesGateway = {
  /** 预热一次；A/B/C 不可用时返回 null（绝不抛）。 */
  ready(): Promise<WorkerRoutesRuntimeLike | null>
  health(): Promise<WorkerRouteHealth>
  resolveWorkerRoute(input: WorkerRouteResolveInput): Promise<WorkerRouteResolveResult>
  listWorkerRoutes(ctx?: { worktree?: string }): Promise<WorkerRouteListResult>
  getWorkerRoutes(input?: Record<string, never> | undefined): Promise<GetWorkerRoutesResult>
  listRouteAgents(input?: { refresh?: boolean }): Promise<ListRouteAgentsResult>
  listRouteModels(input: ListRouteModelsInput): Promise<ListRouteModelsResult>
  previewWorkerRoutes(input: PreviewWorkerRoutesInput): Promise<PreviewWorkerRoutesResult>
  saveWorkerRoutes(input: SaveWorkerRoutesInput): Promise<SaveWorkerRoutesResult>
  /** 丢弃已缓存的探针/服务实例（切换 orca CLI 路径后必须重建，避免旧探针缓存继续生效）。 */
  reset(): void
  /** 手动刷新后调用 C 的可选失效钩子，令下一次健康摘要重新核验而不是永久沿用。 */
  invalidateHealth(): void
}

/** 探针/服务不可用时的手机摘要：恒为合法三字段，绝不携带任何原始错误或路径。 */
export const EMPTY_WORKER_ROUTE_HEALTH: WorkerRouteHealth = { ruleCount: 0, status: 'error', warningCount: 0 }
const WORKER_ROUTE_UNAVAILABLE_WARNING: WorkerRouteWarning = {
  code: 'no_trusted_agent',
  message: 'Worker 路由服务暂不可用',
}
const INVALID_WORKTREE_WARNING: WorkerRouteWarning = {
  code: 'invalid_worktree',
  message: '工作区作用域参数不合法，未做任何探测。',
}
const EMPTY_PROBE_STATE: WorkerRoutesProbeState = { source: 'none', stale: true, error: 'unknown' }

/** 只放行手机三字段白名单：任何多余字段（模型 / 路径 / profile / 探针原文）在这里被丢弃。 */
export function sanitizeWorkerRouteHealth(value: unknown): WorkerRouteHealth | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const ruleCount =
    typeof record.ruleCount === 'number' && Number.isFinite(record.ruleCount)
      ? Math.max(0, Math.floor(record.ruleCount))
      : null
  const warningCount =
    typeof record.warningCount === 'number' && Number.isFinite(record.warningCount)
      ? Math.max(0, Math.floor(record.warningCount))
      : null
  const status = record.status
  if (ruleCount === null || warningCount === null) return null
  if (status !== 'ok' && status !== 'warning' && status !== 'error') return null
  return { ruleCount, status, warningCount }
}

/** 有限等待：探针/服务卡住时必回退到已知值，绝不拖慢看板或轮询。 */
async function withWorkerRoutesTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function createWorkerRoutesGateway(deps: {
  load: () => Promise<WorkerRoutesRuntimeLike | null>
  /** 单次摘要读取的上限；超时后用上一次已知的三字段值。 */
  healthTimeoutMs?: number
}): WorkerRoutesGateway {
  let loaded: Promise<WorkerRoutesRuntimeLike | null> | null = null
  let lastHealth: WorkerRouteHealth = EMPTY_WORKER_ROUTE_HEALTH
  const healthTimeoutMs = deps.healthTimeoutMs ?? 250

  const ready = async (): Promise<WorkerRoutesRuntimeLike | null> => {
    if (!loaded) loaded = deps.load().catch(() => null)
    return loaded
  }

  const reset = (): void => {
    // Drop the memoized probe/service so the next read rebuilds them against the current CLI path;
    // a stale probe kept the old `getCli()` binding and its per-agent/workspace cache forever.
    loaded = null
    lastHealth = EMPTY_WORKER_ROUTE_HEALTH
  }

  const invalidateHealth = (): void => {
    // A manual refresh must not keep a forever-fresh-looking summary: hand the invalidation to C.
    if (!loaded) return
    void loaded.then((runtime) => runtime?.service.invalidateHealth?.()).catch(() => undefined)
  }

  const health = async (): Promise<WorkerRouteHealth> => {
    const runtime = await ready()
    if (!runtime) return lastHealth
    const raw = await withWorkerRoutesTimeout(
      Promise.resolve().then(() => runtime.service.health()),
      healthTimeoutMs,
      null,
    ).catch(() => null)
    const sanitized = sanitizeWorkerRouteHealth(raw)
    if (sanitized) lastHealth = sanitized
    return lastHealth
  }

  return {
    ready,
    health,
    reset,
    invalidateHealth,
    async resolveWorkerRoute(input) {
      if (input?.worktree !== undefined && validateWorkerRouteWorktree(input.worktree) !== null) {
        return {
          ok: false,
          profile: input?.profile ?? '',
          resolvedFrom: '',
          cliArgs: [],
          revision: WORKER_ROUTES_REVISION_ABSENT,
          warnings: [INVALID_WORKTREE_WARNING],
        }
      }
      const runtime = await ready()
      if (!runtime) {
        return {
          ok: false,
          profile: input?.profile ?? '',
          resolvedFrom: '',
          cliArgs: [],
          revision: WORKER_ROUTES_REVISION_ABSENT,
          warnings: [WORKER_ROUTE_UNAVAILABLE_WARNING],
        }
      }
      return runtime.service.resolveWorkerRoute({
        profile: input.profile,
        ...(input.worktree !== undefined ? { worktree: input.worktree } : {}),
      })
    },
    async listWorkerRoutes(ctx) {
      if (ctx?.worktree !== undefined && validateWorkerRouteWorktree(ctx.worktree) !== null) {
        return {
          ok: false,
          routes: [],
          revision: WORKER_ROUTES_REVISION_ABSENT,
          warnings: [INVALID_WORKTREE_WARNING],
        }
      }
      const runtime = await ready()
      if (!runtime) {
        return { ok: false, routes: [], revision: WORKER_ROUTES_REVISION_ABSENT, warnings: [WORKER_ROUTE_UNAVAILABLE_WARNING] }
      }
      return runtime.service.listWorkerRoutes(ctx)
    },
    async getWorkerRoutes(input) {
      const runtime = await ready()
      if (!runtime) {
        return {
          ok: false,
          revision: WORKER_ROUTES_REVISION_ABSENT,
          source: 'virtual-default',
          warnings: [WORKER_ROUTE_UNAVAILABLE_WARNING],
        }
      }
      return runtime.service.getWorkerRoutes(input)
    },
    async listRouteAgents(input) {
      const runtime = await ready()
      if (!runtime) return { ok: false, agents: [], probe: EMPTY_PROBE_STATE }
      const result = await runtime.probe.listInstalledAgents(input?.refresh === true)
      // A successful manual refresh drops any cached health verification so the summary re-checks. Done
      // AFTER the probe so an in-flight old result can never overwrite the freshly refreshed summary.
      if (input?.refresh === true) runtime.service.invalidateHealth?.()
      return { ok: true, agents: Array.isArray(result.agents) ? result.agents : [], probe: result.probe }
    },
    async listRouteModels(input) {
      if (input.worktree !== undefined && validateWorkerRouteWorktree(input.worktree) !== null) {
        return { ok: false, agent: input.agent, models: [], probe: EMPTY_PROBE_STATE }
      }
      const runtime = await ready()
      if (!runtime) return { ok: false, agent: input.agent, models: [], probe: EMPTY_PROBE_STATE }
      const result = await runtime.probe.listAgentModels({
        agent: input.agent,
        ...(input.worktree ? { worktree: input.worktree } : {}),
        ...(input.refresh === true ? { refresh: true } : {}),
      })
      // A successful manual model refresh must invalidate the recorded health summary too (the model
      // that was warning may now be available); done AFTER the probe so no stale in-flight result wins.
      if (input.refresh === true) runtime.service.invalidateHealth?.()
      return {
        ok: true,
        agent: input.agent,
        models: Array.isArray(result.models) ? result.models : [],
        probe: result.probe,
      }
    },
    async previewWorkerRoutes(input) {
      const runtime = await ready()
      if (!runtime) {
        return {
          ok: false,
          revision: WORKER_ROUTES_REVISION_ABSENT,
          diff: { added: [], modified: [], removed: [] },
          checks: [],
          issues: [],
        }
      }
      return runtime.service.previewWorkerRoutes(input)
    },
    async saveWorkerRoutes(input) {
      const runtime = await ready()
      if (!runtime) return { ok: false, message: 'Worker 路由服务暂不可用' }
      return runtime.service.saveWorkerRoutes(input)
    },
  }
}

