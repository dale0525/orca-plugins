// Worker 集中路由的解析服务：每次调用现读正本字节（按内容版本热感知，外部替换后下一次调用立即生效，
// 同 revision 复用上一次的解析结果），按「精确 profile → 有效 default → 已确认本机默认 Agent」逐级
// 降级，并严格区分「探测未知」与「确认失效」：只有新鲜探测确认 Agent 卸载或模型不可用才换下一级；
// 过期缓存是上次已验证的数据，可用于解析但整条标未验证；完全无探测数据时不摊派任何参数，且只在
// 「同一内容版本 + 同一作用域 + 未被后续证据否定」时才回放本进程已验过的结果。保存是唯一写入口：必须
// 显式提交 revision，且摘要同时绑定预检基准版本与完整规范内容（按 profile 排序的条目数组，特殊自有键
// 不丢），提交前在锁外逐条核验，任何无效或未验证项都保留草稿拒写，随后由文件层在锁内再比版本并做
// 0600 原子替换。dataDir 为宿主给定的可信 userData，原样透传给文件层的读写 options 做逐级受信根校验。
import { createHash } from 'node:crypto'
import {
  WORKER_ROUTE_CLI_ARGS_USAGE_NOTE,
  WORKER_ROUTE_RESOLVED_FROM_LOCAL_AGENT,
  WORKER_ROUTE_VARIANT_EFFORT_MESSAGE,
  WORKER_ROUTES_SCHEMA_VERSION,
  buildWorkerRouteCliArgs,
  buildWorkerRouteHealth,
  isWorkerRouteVariantEffortConflict,
  validateWorkerRouteProfileName,
  validateWorkerRouteWorktree,
  type GetWorkerRoutesResult,
  type PreviewWorkerRoutesInput,
  type PreviewWorkerRoutesResult,
  type RouteAgentView,
  type RouteModelView,
  type SaveWorkerRoutesInput,
  type SaveWorkerRoutesResult,
  type WorkerRouteHealth,
  type WorkerRouteListItem,
  type WorkerRouteListResult,
  type WorkerRouteProfile,
  type WorkerRouteResolveInput,
  type WorkerRouteResolveResult,
  type WorkerRouteWarning,
  type WorkerRouteWarningCode,
  type WorkerRoutesDiff,
  type WorkerRoutesDocument,
  type WorkerRoutesProbeState,
  type WorkerRoutesRevision,
} from './protocol.ts'
import { readWorkerRoutesFile, saveWorkerRoutesAtomic, validateWorkerRoutes } from './worker-routes-file.ts'

/** 一次核对（Agent 列表 + 逐 Agent 模型）的总等待上限：超过即按「未验证」处理，绝不逐项累加。 */
export const WORKER_ROUTES_VERIFY_WAIT_MS = 3000
/** 健康摘要的有效期：过期即触发后台复查，避免探测状态变化后摘要永久停在旧结论。 */
export const WORKER_ROUTES_SUMMARY_TTL_MS = 30_000
/** 摘要缓存上限：只保留最近若干个（revision + 作用域）结论，绝不无限增长。 */
const MAX_SUMMARIES = 8

/** 查询侧工作区上下文：只用于探测与缓存隔离，绝不写入路由文档。 */
export type WorkerRoutesContext = { worktree?: string }

/**
 * 本机探测接缝（B `worker-routes-probe.ts` 的结构子集）：`defaultAgent` 为已确认的默认 Agent ID。
 * 服务只依赖这两个方法，探测细节（CLI 参数、超时、缓存、在途合并）全部留在探针内。
 */
export type WorkerRoutesProbe = {
  listInstalledAgents(
    refresh?: boolean,
  ): Promise<{ agents: RouteAgentView[]; probe: WorkerRoutesProbeState; defaultAgent?: string }>
  listAgentModels(input: {
    agent: string
    worktree?: string
    refresh?: boolean
  }): Promise<{ models: RouteModelView[]; probe: WorkerRoutesProbeState }>
}

export type WorkerRoutesService = {
  resolveWorkerRoute(
    input: WorkerRouteResolveInput,
    ctx?: WorkerRoutesContext,
  ): Promise<WorkerRouteResolveResult>
  listWorkerRoutes(ctx?: WorkerRoutesContext): Promise<WorkerRouteListResult>
  /** 桌面读取：当前正本 + revision（冷启动返回未落盘的虚拟 default）。 */
  getWorkerRoutes(input?: Record<string, never> | undefined): Promise<GetWorkerRoutesResult>
  /** 导入 / 保存前 dry-run：差异 + 逐条本机核对 + 绑定摘要，不写盘。 */
  previewWorkerRoutes(input: PreviewWorkerRoutesInput): Promise<PreviewWorkerRoutesResult>
  /** 原子保存：摘要（含基准版本）与内容、本机可用性三重绑定，冲突返回 409 语义并保留草稿。 */
  saveWorkerRoutes(input: SaveWorkerRoutesInput): Promise<SaveWorkerRoutesResult>
  /** 手机 `/api/snapshot` 的三字段摘要：只读正本与最近一次核对结论，绝不等待探测。 */
  health(): Promise<WorkerRouteHealth>
  /** 手动刷新探测后调用：丢弃已缓存的健康结论，下一次摘要会重新核对（不阻塞当前读取）。 */
  invalidateHealth(): void
}

/** 告警文案固定为中性中文：不含路径、profile 原文、Agent / 模型 ID 与原始探针错误。 */
const WARNING_MESSAGES: Record<WorkerRouteWarningCode, string> = {
  profile_fallback_default: '未配置该 profile 的规则，已回退到 default 规则。',
  default_fallback_local_agent: '没有可用的 default 规则，已改用本机确认的默认 Agent。',
  agent_uninstalled: '规则指定的 Agent 在本机未安装，已回退到下一级规则。',
  model_unavailable: '规则指定的模型在本机不可用，已回退到下一级规则。',
  model_unverified: '该模型不在当前探测列表中，已按自定义模型保留，尚未验证。',
  effort_omitted: '思考强度不在该模型的真实档位内，已省略思考强度。',
  probe_stale: '本机 Agent 探测暂时失败或数据可能过期，本次结果未验证。',
  no_trusted_agent: '没有可信可用的本机 Agent，未生成任何派发参数。',
  corrupt_fallback: '路由配置文件无法解析，已保留原件并沿用最近有效配置。',
  unsupported_version: '路由配置版本高于本插件支持的版本，已保留原件并禁止写入。',
  invalid_profile: 'profile 名不合法（首尾空白、超长、控制字符、选项伪装、路径或凭据特征），未做任何查询。',
  agent_does_not_accept_model: '该工具不支持指定模型，请移除模型参数。',
  agent_unconfigured: '该工具尚未完成配置，请先在 Orca 中完成配置。',
  agent_chat_only: '该工具仅在 Chat 模式下接受模型参数。',
  agent_requires_worktree: '该工具需要现有工作区才能应用模型参数。',
  variant_effort_conflict: WORKER_ROUTE_VARIANT_EFFORT_MESSAGE,
  invalid_worktree: '工作区作用域参数不合法，未做任何探测。',
}

/** 工具级模型约束：静态能力表（与 Orca v1.4.324+ 的实际行为对齐）。 */
const NO_MODEL_AGENTS = new Set(['zcode', 'minimax-code'])
const CHAT_ONLY_MODEL_AGENTS = new Set(['opencode2', 'dsh'])
const WORKTREE_REQUIRED_MODEL_AGENTS = new Set(['opencode'])
/** 允许随未验证规则一起保存的非阻断告警码（自定义模型 / 工具级提示）。 */
const NON_BLOCKING_UNVERIFIED_CODES = new Set<WorkerRouteWarningCode>([
  'model_unverified',
  'agent_chat_only',
  'agent_requires_worktree',
])

function isAllowedUnverifiedCheck(check: RuleEvaluation): boolean {
  return (
    check.valid &&
    check.warnings.length > 0 &&
    check.warnings.every((code) => NON_BLOCKING_UNVERIFIED_CODES.has(code))
  )
}

function normalizedWorktree(value: unknown): { ok: true; worktree?: string } | { ok: false } {
  if (value === undefined) return { ok: true }
  if (validateWorkerRouteWorktree(value) !== null) return { ok: false }
  return { ok: true, worktree: value as string }
}

function warn(target: WorkerRouteWarning[], code: WorkerRouteWarningCode): void {
  if (target.some((entry) => entry.code === code)) return
  target.push({ code, message: WARNING_MESSAGES[code] })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 当前正本的一次读取结论；`originValid` 表示磁盘上的原件是否通过了完整校验。 */
type EffectiveRoutes = {
  exists: boolean
  revision: WorkerRoutesRevision
  /** 仅当本次确实读取到当前文件（或确认不存在）时为 true；读取异常回退旧副本时为 false。 */
  revisionConfirmed: boolean
  document?: WorkerRoutesDocument
  warnings: WorkerRouteWarning[]
  /** 原件（存在时）完整通过校验；损坏 / 结构非法 / 未知高版本一律 false → 禁止写入。 */
  originValid: boolean
  unsupportedVersion: boolean
}

/** 单条规则的本机核对结论：`valid` 只由新鲜探测确认，`verified` 必须由新鲜探测背书。 */
type RuleEvaluation = {
  profile: string
  agent: string
  model?: string
  effort?: string
  valid: boolean
  verified: boolean
  /** 档位不在真实列表内时只省略档位，不影响规则其余部分。 */
  effortUsable: boolean
  warnings: WorkerRouteWarningCode[]
}

type VerifyOutcome = {
  checks: RuleEvaluation[]
  /** 本次核对的整体告警（只含链路级：探测不可信 / 过期）。 */
  warnings: WorkerRouteWarning[]
  /** 探测给出了 Agent 数据（新鲜或过期缓存）；source 为 none 时为 false。 */
  agentsTrusted: boolean
  /** 数据本次实测新鲜；过期缓存为 false（结果是「上次已验证」）。 */
  fresh: boolean
  /** 存在可信任的成员记录（新鲜数据，或含成员的过期缓存）；过期空缓存为 false。 */
  hasTrustedMembers: boolean
  defaultAgent?: string
  ruleCount: number
}

/** 最近一次核对结论（按 revision + 作用域），供手机摘要零等待读取。 */
type CheckSummary = {
  revision: WorkerRoutesRevision
  scope: string
  ruleCount: number
  invalid: number
  unverified: number
  trusted: boolean
  /** 真实告警码（去重），健康摘要按真实条数而非「有异常就 +1」聚合。 */
  warningCodes: WorkerRouteWarningCode[]
  at: number
}

const TIMED_OUT = Symbol('worker-routes-timeout')
type Deadline = { promise: Promise<typeof TIMED_OUT>; expired: () => boolean; clear: () => void }

/** 有限等待：到点即视为「未验证」，绝不无限自旋或逐项累加超时。 */
function createDeadline(ms: number): Deadline {
  let timer: ReturnType<typeof setTimeout> | undefined
  let expired = false
  const promise = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      expired = true
      resolve(TIMED_OUT)
    }, Math.max(0, ms))
    timer.unref?.()
  })
  return {
    promise,
    expired: () => expired,
    clear: () => {
      if (timer !== undefined) clearTimeout(timer)
    },
  }
}

async function raceDeadline<T>(value: Promise<T>, deadline: Deadline): Promise<T | typeof TIMED_OUT> {
  return (await Promise.race([value, deadline.promise])) as T | typeof TIMED_OUT
}

/**
 * 预检绑定摘要：同时绑定**基准 revision** 与**完整规范内容**。内容用「按 profile 键排序的条目数组」表示，
 * 不经过普通对象赋值，因此 `__proto__` 等自有特殊键不会丢；任何内容改动、键序重建或基准版本变化都会
 * 改变摘要，使旧草稿无法在换库后重放。
 */
function bindingDigest(document: WorkerRoutesDocument, revision: WorkerRoutesRevision): string {
  const entries = Object.keys(document.profiles)
    .sort()
    .map((key) => {
      const rule = document.profiles[key]!
      return [key, rule.agent, rule.model ?? null, rule.effort ?? null]
    })
  const payload = JSON.stringify({ schemaVersion: document.schemaVersion, revision, entries })
  return createHash('sha256').update(payload, 'utf8').digest('hex')
}

function sameProfile(a: WorkerRouteProfile | undefined, b: WorkerRouteProfile | undefined): boolean {
  return (a?.agent ?? '') === (b?.agent ?? '') && (a?.model ?? '') === (b?.model ?? '') && (a?.effort ?? '') === (b?.effort ?? '')
}

function diffDocuments(
  current: WorkerRoutesDocument | undefined,
  next: WorkerRoutesDocument,
): WorkerRoutesDiff {
  const currentProfiles = current?.profiles ?? {}
  const added = Object.keys(next.profiles).filter((key) => !(key in currentProfiles))
  const removed = Object.keys(currentProfiles).filter((key) => !(key in next.profiles))
  const modified = Object.keys(next.profiles).filter(
    (key) => key in currentProfiles && !sameProfile(currentProfiles[key], next.profiles[key]),
  )
  return { added, modified, removed }
}

function toListItem(check: RuleEvaluation): WorkerRouteListItem {
  return {
    profile: check.profile,
    agent: check.agent,
    ...(check.model ? { model: check.model } : {}),
    ...(check.effort ? { effort: check.effort } : {}),
    valid: check.valid,
    verified: check.verified,
    ...(check.warnings.length > 0 ? { warnings: [...check.warnings] } : {}),
  }
}

export function createWorkerRoutesService(input: {
  path: string
  probe: WorkerRoutesProbe
  /** 宿主给定的可信 userData 根：透传给文件层做逐级受信根校验（生产由 runtime 传入）。 */
  dataDir?: string
  /** 可选：单次核对的总等待上限（毫秒），默认 {@link WORKER_ROUTES_VERIFY_WAIT_MS}。 */
  verifyWaitMs?: number
  /** 可选：时钟注入（测试摘要过期用），默认 `Date.now`。 */
  now?: () => number
}): WorkerRoutesService {
  const { path, probe } = input
  const now = input.now ?? (() => Date.now())
  const verifyWaitMs =
    typeof input.verifyWaitMs === 'number' && Number.isFinite(input.verifyWaitMs) && input.verifyWaitMs >= 0
      ? input.verifyWaitMs
      : WORKER_ROUTES_VERIFY_WAIT_MS
  /** 文件层读写共享的受信根选项：只有宿主给出 dataDir 才传入，生产省略时由文件层回退自身目录。 */
  const fileOptions = (): { dataDir?: string } => (input.dataDir ? { dataDir: input.dataDir } : {})

  /** 最近有效内存副本：仅在正本损坏 / 版本过高时兜底，绝不反向写盘。 */
  let lastValid: { revision: WorkerRoutesRevision; document: WorkerRoutesDocument } | undefined
  /** 按字节摘要复用解析：revision 未变即同样的字节，无需重复解析与重复键扫描。 */
  let parsedCache: EffectiveRoutes | undefined
  /** 已完全验证过的解析结果：键含 revision + 作用域，跨版本绝不回放，确认失效即撤销。 */
  const lastVerified = new Map<string, { resolvedFrom: string; agent: string; model?: string; effort?: string }>()
  /** 最近核对结论：revision + 作用域 → 真实计数与告警码，供手机摘要不等待探测地汇总。 */
  const summaries = new Map<string, CheckSummary>()
  let refreshing = false
  /** 健康摘要代际：手动刷新时自增，旧的在途核验不得回填到新一代摘要。 */
  let healthEpoch = 0

  const summaryKey = (scope: string, revision: WorkerRoutesRevision): string => `${scope}\u0000${revision}`
  const verifiedKey = (profile: string, scope: string, revision: WorkerRoutesRevision): string =>
    `${profile}\u0000${scope}\u0000${revision}`

  /** 只保留当前 revision 的回放缓存（撤销跨版本旧结果，同时限制内存）。 */
  function pruneVerified(revision: WorkerRoutesRevision): void {
    for (const key of [...lastVerified.keys()]) {
      if (!key.endsWith(`\u0000${revision}`)) lastVerified.delete(key)
    }
  }

  /** 后续证据已否定该 profile：删除全部版本 / 作用域的回放缓存，避免再被回放。 */
  function dropVerified(profile: string): void {
    for (const key of [...lastVerified.keys()]) {
      if (key.startsWith(`${profile}\u0000`)) lastVerified.delete(key)
    }
  }

  function recordSummary(revision: WorkerRoutesRevision, scope: string, outcome: VerifyOutcome): void {
    const codes = new Set<WorkerRouteWarningCode>()
    for (const entry of outcome.warnings) codes.add(entry.code)
    for (const check of outcome.checks) for (const code of check.warnings) codes.add(code)
    summaries.set(summaryKey(scope, revision), {
      revision,
      scope,
      ruleCount: outcome.ruleCount,
      invalid: outcome.checks.filter((check) => !check.valid).length,
      unverified: outcome.checks.filter((check) => check.valid && !check.verified).length,
      trusted: outcome.agentsTrusted,
      warningCodes: [...codes].sort(),
      at: now(),
    })
    // 缓存有界：超上限丢最旧的，超过 4 个 TTL 的直接清掉。
    while (summaries.size > MAX_SUMMARIES) {
      let oldestKey: string | undefined
      let oldestAt = Number.POSITIVE_INFINITY
      for (const [key, entry] of summaries) {
        if (entry.at < oldestAt) {
          oldestAt = entry.at
          oldestKey = key
        }
      }
      if (!oldestKey) break
      summaries.delete(oldestKey)
    }
    for (const [key, entry] of [...summaries]) {
      if (now() - entry.at > WORKER_ROUTES_SUMMARY_TTL_MS * 4) summaries.delete(key)
    }
  }

  async function readEffective(): Promise<EffectiveRoutes> {
    let read: Awaited<ReturnType<typeof readWorkerRoutesFile>>
    try {
      read = await readWorkerRoutesFile(path, fileOptions())
    } catch {
      // 读取本身失败（权限 / IO / 越界）：按「原件存在但不可读」处理，走最近有效副本且禁止写入。
      const warnings: WorkerRouteWarning[] = []
      warn(warnings, 'corrupt_fallback')
      return {
        exists: true,
        revision: lastValid?.revision ?? 'absent',
        revisionConfirmed: false,
        document: lastValid?.document,
        warnings,
        originValid: false,
        unsupportedVersion: false,
      }
    }
    if (parsedCache && parsedCache.revision === read.revision && parsedCache.exists === read.exists) {
      return { ...parsedCache, warnings: [...parsedCache.warnings] }
    }
    const warnings: WorkerRouteWarning[] = []
    let effective: EffectiveRoutes
    if (!read.exists) {
      effective = {
        exists: false,
        revision: read.revision,
        revisionConfirmed: true,
        document: undefined,
        warnings,
        originValid: true,
        unsupportedVersion: false,
      }
    } else if (read.unsupportedVersion) {
      warn(warnings, 'unsupported_version')
      effective = {
        exists: true,
        revision: read.revision,
        revisionConfirmed: true,
        document: lastValid?.document,
        warnings,
        originValid: false,
        unsupportedVersion: true,
      }
    } else if (read.corrupt || !read.document) {
      warn(warnings, 'corrupt_fallback')
      effective = {
        exists: true,
        revision: read.revision,
        revisionConfirmed: true,
        document: lastValid?.document,
        warnings,
        originValid: false,
        unsupportedVersion: false,
      }
    } else {
      lastValid = { revision: read.revision, document: read.document }
      effective = {
        exists: true,
        revision: read.revision,
        revisionConfirmed: true,
        document: read.document,
        warnings,
        originValid: true,
        unsupportedVersion: false,
      }
    }
    parsedCache = { ...effective, warnings: [...effective.warnings] }
    return effective
  }

  async function listAgents(): Promise<
    { agents: RouteAgentView[]; probe: WorkerRoutesProbeState; defaultAgent?: string } | undefined
  > {
    try {
      const result = await probe.listInstalledAgents()
      if (!Array.isArray(result?.agents) || !isRecord(result?.probe)) return undefined
      return result
    } catch {
      return undefined
    }
  }

  async function listModels(
    agent: string,
    ctx: WorkerRoutesContext,
  ): Promise<{ models: RouteModelView[]; probe: WorkerRoutesProbeState } | undefined> {
    try {
      const result = await probe.listAgentModels({
        agent,
        ...(ctx.worktree ? { worktree: ctx.worktree } : {}),
      })
      if (!Array.isArray(result?.models) || !isRecord(result?.probe)) return undefined
      return result
    } catch {
      return undefined
    }
  }

  /** 冷启动：按已确认本机默认 Agent 构造未落盘的虚拟 default（不含 model / effort）。 */
  async function virtualDefault(): Promise<WorkerRoutesDocument | undefined> {
    const deadline = createDeadline(verifyWaitMs)
    const raced = await raceDeadline(listAgents(), deadline)
    deadline.clear()
    const agent = raced === TIMED_OUT ? undefined : raced?.defaultAgent
    if (!agent) return undefined
    return { schemaVersion: WORKER_ROUTES_SCHEMA_VERSION, profiles: { default: { agent } } }
  }

  /** 正本不可用时统一走「最近有效副本 → 本机默认」降级。 */
  async function effectiveDocument(
    effective: EffectiveRoutes,
  ): Promise<{ document?: WorkerRoutesDocument; virtual: boolean }> {
    if (effective.document) return { document: effective.document, virtual: false }
    return { document: await virtualDefault(), virtual: true }
  }

  /**
   * 一次核对：Agent 列表一次 + 需要检查模型的 Agent 并行探测一次，总等待受限。分类规则：
   * - `source:'none'`（探测失败 / 超时 / 无缓存）一律「未知」→ verified=false，valid 不动；
   * - 过期缓存（`stale:true`）是「上次已验证」→ 参与成员检查但整条 verified=false；
   * - 只有新鲜探测才「确认失效」→ valid=false。
   *
   * `options.profiles` 可只核对解析链上的少数规则（resolve 用，避免无关 Agent 的慢探测拖累命中）；
   * `options.record` 只允许 true 用于**实际正本**的全量核对，草稿（预检 / 保存）不得污染健康摘要。
   */
  async function verifyDocument(
    document: WorkerRoutesDocument,
    ctx: WorkerRoutesContext,
    revision: WorkerRoutesRevision,
    options: { profiles?: readonly string[]; record?: boolean } = {},
  ): Promise<VerifyOutcome> {
    const epoch = healthEpoch
    const names = options.profiles
      ? [...new Set(options.profiles)].filter((name) => document.profiles[name] !== undefined)
      : Object.keys(document.profiles)
    const deadline = createDeadline(verifyWaitMs)
    const racedAgents = await raceDeadline(listAgents(), deadline)
    const installed = racedAgents === TIMED_OUT ? undefined : racedAgents
    const agentsTrusted = Boolean(installed) && installed!.probe.source !== 'none'
    const fresh = agentsTrusted && installed!.probe.stale !== true
    const warnings: WorkerRouteWarning[] = []
    if (!fresh) warn(warnings, 'probe_stale')
    const installedMembers = (installed?.agents ?? []).filter((agent) => agent.installed !== false)
    const installedIds = new Set(installedMembers.map((agent) => agent.id))
    // 过期空缓存（曾成功返回空列表后又刷新失败）没有可信任的成员记录：不得据此派发未确认的 Agent。
    const hasTrustedMembers = agentsTrusted && (fresh || installedMembers.length > 0)

    const neededAgents = new Set<string>()
    for (const name of names) {
      const rule = document.profiles[name]
      if (
        agentsTrusted &&
        rule?.model &&
        installedIds.has(rule.agent) &&
        !NO_MODEL_AGENTS.has(rule.agent)
      ) {
        neededAgents.add(rule.agent)
      }
    }
    const probed = await Promise.all(
      [...neededAgents].map(async (agent) => {
        const result = await raceDeadline(listModels(agent, ctx), deadline)
        return [agent, result === TIMED_OUT ? undefined : result] as const
      }),
    )
    deadline.clear()
    const modelsByAgent = new Map(probed)

    const checks: RuleEvaluation[] = []
    for (const name of names) {
      const rule = document.profiles[name]!
      const codes: WorkerRouteWarningCode[] = []
      const addCode = (code: WorkerRouteWarningCode): void => {
        if (!codes.includes(code)) codes.push(code)
      }
      let valid = true
      let verified = fresh
      let effortUsable = true
      // Agent 安装探测本身过期/不可信时，逐条规则也标 stale，确保没有任何单行可绕过保存阻断。
      if (!fresh) {
        verified = false
        addCode('probe_stale')
      }
      // 工具级静态约束（不依赖模型探测结果）：即使探测失败也要保留清晰的中文原因。
      if (rule.model) {
        if (NO_MODEL_AGENTS.has(rule.agent)) {
          addCode('agent_does_not_accept_model')
          valid = false
        }
        if (CHAT_ONLY_MODEL_AGENTS.has(rule.agent)) addCode('agent_chat_only')
        if (WORKTREE_REQUIRED_MODEL_AGENTS.has(rule.agent) && !ctx.worktree) {
          addCode('agent_requires_worktree')
        }
        if (isWorkerRouteVariantEffortConflict(rule)) {
          addCode('variant_effort_conflict')
          valid = false
        }
      }
      if (!agentsTrusted) {
        // 完全没有探测数据：不凭空确认任何规则，一律未验证。
        verified = false
        addCode('probe_stale')
      } else if (!installedIds.has(rule.agent)) {
        if (fresh) {
          valid = false
          addCode('agent_uninstalled')
        } else {
          // 过期缓存里看不到，不足以「确认」卸载：保留声明值并标未验证。
          verified = false
          addCode('probe_stale')
        }
      } else if (rule.model && !NO_MODEL_AGENTS.has(rule.agent)) {
        const result = modelsByAgent.get(rule.agent)
        const probeError = result?.probe.error
        if (probeError === 'agent_does_not_accept_model') {
          // 宿主已确认该工具不接受模型参数：硬拦截，不再折叠成「未验证」。
          valid = false
          verified = false
          addCode('agent_does_not_accept_model')
        } else if (probeError === 'agent_unconfigured') {
          // 工具尚未完成配置：明确提示，不再折叠成「未验证」。
          valid = false
          verified = false
          addCode('agent_unconfigured')
        } else if (!result || result.probe.source === 'none') {
          // 模型探测失败 / 超时：未知，绝不当成确认失效。
          verified = false
          addCode('probe_stale')
        } else {
          // 新鲜或「TTL 内未过期」的缓存（与 live 同等可信）都算有效证据；仅 stale 缓存不是新鲜证据
          // （此处 source 已确定为非 'none'）。缓存不算新鲜会让预检刚填充的有效缓存无法立即保存或
          // 反复放行已失效模型。
          const modelsFresh = result.probe.stale !== true
          if (!modelsFresh) {
            verified = false
            addCode('probe_stale')
          }
          const hit = result.models.find((entry) => entry.id === rule.model)
          if (!hit) {
            if (result.probe.modelsDifferByWorkspace === true && !ctx.worktree) {
              // 工作区敏感 Agent（如 Codex）在无作用域查询里看不到某模型，不足以全局判死。
              verified = false
              addCode('probe_stale')
            } else if (modelsFresh && fresh) {
              // 当前探测列表未覆盖 ≠ 宿主确认不支持：只有 Agent 安装与模型探测都新鲜时，
              // 合法自定义模型才允许保存为未验证并温和提醒。
              verified = false
              addCode('model_unverified')
            } else {
              // 陈旧安装或模型缓存看不到只标未验证，不误判为可保存的自定义模型。
              verified = false
              addCode('probe_stale')
            }
          } else if (rule.effort) {
            if (!hit.effortsKnown) {
              // 档位未知：保留声明值并标未验证，绝不臆造档位。
              verified = false
              addCode('probe_stale')
            } else if (modelsFresh) {
              if (!hit.efforts.some((option) => option.value === rule.effort)) {
                // 只有档位失效：省略档位，规则其余部分仍可用。
                effortUsable = false
                verified = false
                addCode('effort_omitted')
              }
            } else {
              verified = false
              addCode('probe_stale')
            }
          }
        }
      }
      checks.push({
        profile: name,
        agent: rule.agent,
        ...(rule.model ? { model: rule.model } : {}),
        ...(rule.effort ? { effort: rule.effort } : {}),
        valid,
        verified,
        effortUsable,
        warnings: codes,
      })
    }

    const outcome: VerifyOutcome = {
      checks,
      warnings,
      agentsTrusted,
      fresh,
      hasTrustedMembers,
      ...(installed?.defaultAgent ? { defaultAgent: installed.defaultAgent } : {}),
      ruleCount: Object.keys(document.profiles).length,
    }
    if (options.record !== false && epoch === healthEpoch) recordSummary(revision, ctx.worktree ?? '', outcome)
    return outcome
  }

  /** 摘要在缺失 / 过期时后台补算：手机读取绝不等待探测。 */
  async function refreshSummary(
    document: WorkerRoutesDocument,
    revision: WorkerRoutesRevision,
    scope: string,
  ): Promise<void> {
    if (refreshing) return
    const existing = summaries.get(summaryKey(scope, revision))
    if (existing && now() - existing.at <= WORKER_ROUTES_SUMMARY_TTL_MS) return
    refreshing = true
    try {
      await verifyDocument(document, scope.length > 0 ? { worktree: scope } : {}, revision, { record: true })
    } catch {
      // 后台补算失败不影响摘要：保持文件级结论，等待下一次刷新。
    } finally {
      refreshing = false
    }
  }

  /** 把补算推迟到下一轮事件循环，避免在看板快照的同步路径上拉起探测。 */
  function scheduleRefresh(
    document: WorkerRoutesDocument,
    revision: WorkerRoutesRevision,
    scope: string,
  ): void {
    const timer = setTimeout(() => {
      void refreshSummary(document, revision, scope)
    }, 0)
    timer.unref?.()
  }

  function aggregate(outcome: VerifyOutcome): WorkerRouteWarning[] {
    const warnings: WorkerRouteWarning[] = []
    for (const entry of outcome.warnings) warn(warnings, entry.code)
    for (const check of outcome.checks) {
      for (const code of check.warnings) warn(warnings, code)
    }
    return warnings
  }

  async function resolveWorkerRoute(
    routeInput: WorkerRouteResolveInput,
    ctx: WorkerRoutesContext = {},
  ): Promise<WorkerRouteResolveResult> {
    const requested = typeof routeInput?.profile === 'string' ? routeInput.profile : ''
    const warnings: WorkerRouteWarning[] = []
    // 入参不再 trim：首尾空白永远无法与文档键精确命中，直接拒绝。
    if (validateWorkerRouteProfileName(requested) !== null) {
      warn(warnings, 'invalid_profile')
      return {
        ok: false,
        profile: requested,
        resolvedFrom: '',
        cliArgs: [],
        warnings,
      }
    }
    const profile = requested
    const rawWorktree = routeInput?.worktree !== undefined ? routeInput.worktree : ctx.worktree
    const worktreeCheck = normalizedWorktree(rawWorktree)
    if (!worktreeCheck.ok) {
      warn(warnings, 'invalid_worktree')
      return {
        ok: false,
        profile,
        resolvedFrom: '',
        cliArgs: [],
        warnings,
      }
    }
    const effectiveCtx: WorkerRoutesContext = worktreeCheck.worktree ? { worktree: worktreeCheck.worktree } : {}
    const effective = await readEffective()
    for (const entry of effective.warnings) warn(warnings, entry.code)
    const { document } = await effectiveDocument(effective)
    if (!document) {
      warn(warnings, 'no_trusted_agent')
      return {
        ok: false,
        profile,
        resolvedFrom: WORKER_ROUTE_RESOLVED_FROM_LOCAL_AGENT,
        cliArgs: [],
        ...(effective.revisionConfirmed ? { revision: effective.revision } : {}),
        warnings,
      }
    }

    // 只核对解析链上的规则，避免无关 Agent 的慢探测拖累简单命中；草稿不写摘要。
    const chainNames = profile === 'default' ? [profile] : [profile, 'default']
    const outcome = await verifyDocument(document, effectiveCtx, effective.revision, {
      profiles: chainNames,
      record: false,
    })
    for (const entry of outcome.warnings) warn(warnings, entry.code)
    pruneVerified(effective.revision)
    const byName = new Map(outcome.checks.map((check) => [check.profile, check]))

    const chain: { check: RuleEvaluation; resolvedFrom: string }[] = []
    const exact = byName.get(profile)
    if (exact) chain.push({ check: exact, resolvedFrom: profile })
    const fallback = byName.get('default')
    if (profile !== 'default' && fallback) chain.push({ check: fallback, resolvedFrom: 'default' })
    if (outcome.defaultAgent) {
      chain.push({
        check: {
          profile: '',
          agent: outcome.defaultAgent,
          valid: true,
          verified: outcome.fresh,
          effortUsable: true,
          warnings: [],
        },
        resolvedFrom: WORKER_ROUTE_RESOLVED_FROM_LOCAL_AGENT,
      })
    }

    // 过期缓存是「上次已验证」的数据，可用于解析但整条标未验证；完全无探测数据、或过期且没有任何
    // 可信任成员记录（过期空缓存）时不得凭空兜底派发未确认的 Agent。
    const allowUnverified = outcome.hasTrustedMembers
    let picked: { check: RuleEvaluation; resolvedFrom: string } | undefined
    for (const candidate of chain) {
      if (!candidate.check.valid) {
        // 已确认无效（Agent 卸载 / 模型不可用）：撤销回放缓存、报告原因并换下一级。
        dropVerified(profile)
        for (const code of candidate.check.warnings) warn(warnings, code)
        continue
      }
      if (candidate.check.verified || allowUnverified) {
        for (const code of candidate.check.warnings) warn(warnings, code)
        picked = candidate
        break
      }
    }

    if (!picked) {
      // 只有「同一内容版本 + 同一作用域 + 未被后续证据否定」的已验证结果可以带未验证标记回放。
      const cached = lastVerified.get(verifiedKey(profile, effectiveCtx.worktree ?? '', effective.revision))
      if (cached && !outcome.agentsTrusted) {
        warn(warnings, 'probe_stale')
        return {
          ok: true,
          profile,
          resolvedFrom: cached.resolvedFrom,
          agent: cached.agent,
          ...(cached.model ? { model: cached.model } : {}),
          ...(cached.effort ? { effort: cached.effort } : {}),
          cliArgs: buildWorkerRouteCliArgs({
            agent: cached.agent,
            ...(cached.model ? { model: cached.model } : {}),
            ...(cached.effort ? { effort: cached.effort } : {}),
          }),
          ...(effective.revisionConfirmed ? { revision: effective.revision } : {}),
          usageNote: WORKER_ROUTE_CLI_ARGS_USAGE_NOTE,
          warnings,
        }
      }
      warn(warnings, 'no_trusted_agent')
      return {
        ok: false,
        profile,
        resolvedFrom: WORKER_ROUTE_RESOLVED_FROM_LOCAL_AGENT,
        cliArgs: [],
        ...(effective.revisionConfirmed ? { revision: effective.revision } : {}),
        warnings,
      }
    }

    if (picked.resolvedFrom === 'default' && profile !== 'default') {
      warn(warnings, 'profile_fallback_default')
    } else if (picked.resolvedFrom === WORKER_ROUTE_RESOLVED_FROM_LOCAL_AGENT) {
      warn(warnings, 'default_fallback_local_agent')
    }

    let model = picked.check.model
    let effort = picked.check.effort
    if (!model) effort = undefined
    if (!picked.check.effortUsable) {
      warn(warnings, 'effort_omitted')
      effort = undefined
    }
    const agent = picked.check.agent
    if (picked.check.verified) {
      lastVerified.set(verifiedKey(profile, effectiveCtx.worktree ?? '', effective.revision), {
        resolvedFrom: picked.resolvedFrom,
        agent,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
      })
    }
    return {
      ok: true,
      profile,
      resolvedFrom: picked.resolvedFrom,
      agent,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      cliArgs: buildWorkerRouteCliArgs({
        agent,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
      }),
      ...(effective.revisionConfirmed ? { revision: effective.revision } : {}),
      usageNote: WORKER_ROUTE_CLI_ARGS_USAGE_NOTE,
      warnings,
    }
  }

  async function listWorkerRoutes(ctx: WorkerRoutesContext = {}): Promise<WorkerRouteListResult> {
    const effective = await readEffective()
    const warnings = [...effective.warnings]
    const worktreeCheck = normalizedWorktree(ctx?.worktree)
    if (!worktreeCheck.ok) {
      warn(warnings, 'invalid_worktree')
      return { ok: false, routes: [], revision: effective.revision, warnings }
    }
    const effectiveCtx: WorkerRoutesContext = worktreeCheck.worktree ? { worktree: worktreeCheck.worktree } : {}
    const { document } = await effectiveDocument(effective)
    if (!document) {
      warn(warnings, 'no_trusted_agent')
      return { ok: false, routes: [], revision: effective.revision, warnings }
    }
    const outcome = await verifyDocument(document, effectiveCtx, effective.revision, { record: true })
    for (const entry of aggregate(outcome)) warn(warnings, entry.code)
    return {
      ok: true,
      routes: outcome.checks.map(toListItem),
      revision: effective.revision,
      warnings,
    }
  }

  async function getWorkerRoutes(
    _input?: Record<string, never> | undefined,
  ): Promise<GetWorkerRoutesResult> {
    const effective = await readEffective()
    const warnings = [...effective.warnings]
    const source: GetWorkerRoutesResult['source'] = effective.document ? 'file' : 'virtual-default'
    const document = effective.document ?? (await virtualDefault())
    if (!document) {
      warn(warnings, 'no_trusted_agent')
      return { ok: false, revision: effective.revision, source, warnings }
    }
    return { ok: true, document, revision: effective.revision, source, warnings }
  }

  async function previewWorkerRoutes(
    previewInput: PreviewWorkerRoutesInput,
  ): Promise<PreviewWorkerRoutesResult> {
    const effective = await readEffective()
    const revision = effective.revision
    const emptyDiff: WorkerRoutesDiff = { added: [], modified: [], removed: [] }
    const fileWarnings = [...effective.warnings]
    const previewWorktree = normalizedWorktree(
      isRecord(previewInput) ? (previewInput as PreviewWorkerRoutesInput).worktree : undefined,
    )
    if (!previewWorktree.ok) {
      const warnings = [...fileWarnings]
      warn(warnings, 'invalid_worktree')
      return {
        ok: false,
        revision,
        diff: emptyDiff,
        checks: [],
        issues: [],
        warnings,
        readOnly: false,
      }
    }
    const previewCtx: WorkerRoutesContext = previewWorktree.worktree
      ? { worktree: previewWorktree.worktree }
      : {}
    const requested =
      isRecord(previewInput) && typeof previewInput.expectedRevision === 'string'
        ? previewInput.expectedRevision
        : undefined
    const validation = validateWorkerRoutes(isRecord(previewInput) ? previewInput.document : undefined)
    const issues = [...validation.issues]
    // 任何未通过完整校验的原件都只读：预检先标明，避免用户以为可以保存。
    if (effective.unsupportedVersion) {
      issues.push({
        path: 'schemaVersion',
        code: 'unknown_version',
        message: '当前正本版本高于本插件支持版本，仅只读保护，禁止写入。',
      })
      return {
        ok: false,
        revision,
        conflict: 'unsupported_version',
        readOnly: true,
        diff: emptyDiff,
        checks: [],
        issues,
        warnings: fileWarnings,
      }
    }
    if (effective.exists && !effective.originValid) {
      return {
        ok: false,
        revision,
        conflict: 'corrupt_current',
        readOnly: true,
        diff: emptyDiff,
        checks: [],
        issues,
        warnings: fileWarnings,
      }
    }
    const staleBaseline = requested !== undefined && requested !== revision
    if (!validation.ok || !validation.document) {
      return {
        ok: false,
        revision,
        ...(staleBaseline ? { conflict: 'revision_mismatch' as const } : {}),
        diff: emptyDiff,
        checks: [],
        issues,
        warnings: fileWarnings,
      }
    }
    // 摘要绑定「预检基准 revision + 完整规范内容」。
    const digest = bindingDigest(validation.document, revision)
    const diff = diffDocuments(effective.document, validation.document)
    const outcome = await verifyDocument(validation.document, previewCtx, revision, { record: false })
    const warnings = [...fileWarnings]
    for (const entry of aggregate(outcome)) warn(warnings, entry.code)
    return {
      ok: !staleBaseline,
      revision,
      digest,
      diff,
      checks: outcome.checks.map(toListItem),
      issues,
      readOnly: false,
      warnings,
      ...(staleBaseline ? { conflict: 'revision_mismatch' as const } : {}),
    }
  }

  async function saveWorkerRoutes(saveInput: SaveWorkerRoutesInput): Promise<SaveWorkerRoutesResult> {
    const request: SaveWorkerRoutesInput = isRecord(saveInput)
      ? (saveInput as SaveWorkerRoutesInput)
      : { document: undefined }
    const validation = validateWorkerRoutes(request.document)
    if (!validation.ok || !validation.document) {
      return { ok: false, refusal: 'invalid_route', issues: validation.issues, message: '文档校验未通过，未写入任何内容。' }
    }
    // 显式 CAS（含 absent）：绝不为无版本的草稿补一个默认基准。
    const expected = typeof request.expectedRevision === 'string' ? request.expectedRevision : undefined
    if (!expected) {
      return {
        ok: false,
        refusal: 'missing_revision',
        message: '缺少 expectedRevision：请先读取当前 revision，首次创建请显式提交 absent。',
      }
    }
    const effective = await readEffective()
    if (effective.unsupportedVersion) {
      return { ok: false, conflict: 'unsupported_version', message: '当前正本为未知高版本，仅只读保护，禁止写入。' }
    }
    if (effective.exists && !effective.originValid) {
      return { ok: false, conflict: 'corrupt_current', message: '当前正本未通过完整校验，已保留原件并禁止写入。' }
    }
    if (effective.revision !== expected) {
      return { ok: false, conflict: 'revision_mismatch', message: 'revision 已变化，草稿已保留，请重新读取后再保存。' }
    }
    // 预检基准版本必填且必须与提交版本一致：省略或替换任一版本字段都无法通过绑定。
    const previewRevision = typeof request.previewRevision === 'string' ? request.previewRevision : undefined
    if (!previewRevision) {
      return {
        ok: false,
        refusal: 'missing_preview',
        message: '缺少预检基准版本：请先预检并回传 previewRevision 与 previewDigest。',
      }
    }
    if (previewRevision !== expected) {
      return {
        ok: false,
        conflict: 'revision_mismatch',
        message: '预览基准与提交版本不一致，草稿已保留，请重新预检后再保存。',
      }
    }
    if (typeof request.previewDigest !== 'string') {
      return { ok: false, refusal: 'missing_preview', message: '缺少预检绑定摘要：请先预检再保存。' }
    }
    // 摘要同时绑定基准版本与完整内容：旧版本摘要换新 revision、或同版本换内容都无法通过。
    if (request.previewDigest !== bindingDigest(validation.document, previewRevision)) {
      return {
        ok: false,
        refusal: 'digest_mismatch',
        message: '提交内容或预检基准与预检时不符，草稿已保留，请重新预检后再保存。',
      }
    }
    const saveWorktree = normalizedWorktree(request.worktree)
    if (!saveWorktree.ok) {
      const warnings: WorkerRouteWarning[] = []
      warn(warnings, 'invalid_worktree')
      return { ok: false, refusal: 'invalid_route', warnings, message: '工作区作用域参数不合法，未写入任何内容。' }
    }
    const saveCtx: WorkerRoutesContext = saveWorktree.worktree ? { worktree: saveWorktree.worktree } : {}
    // 锁外逐条核验本机可用性：任何无效或未验证项都保留草稿，绝不带病落盘；草稿结论不写健康摘要。
    // 例外：仅含非阻断码（自定义模型 model_unverified / 工具级提示）的未验证规则允许保存。
    const outcome = await verifyDocument(validation.document, saveCtx, effective.revision, { record: false })
    const warnings = aggregate(outcome)
    if (outcome.checks.some((check) => !check.valid)) {
      return {
        ok: false,
        refusal: 'invalid_route',
        warnings,
        message: '规则在本机确认无效（Agent 未安装、模型不受支持或参数冲突），草稿已保留，未写入。',
      }
    }
    if (outcome.checks.some((check) => !check.verified && !isAllowedUnverifiedCheck(check))) {
      return {
        ok: false,
        refusal: 'unverified_route',
        warnings,
        message: '本机探测不可信，规则未完成验证，草稿已保留，请稍后重试。',
      }
    }
    let saved: { ok?: boolean; revision?: string; conflict?: string } | undefined
    try {
      saved = (await saveWorkerRoutesAtomic(
        {
          path,
          document: validation.document,
          expectedRevision: expected,
        },
        fileOptions(),
      )) as unknown as typeof saved
    } catch {
      return { ok: false, refusal: 'write_failed', warnings, message: '写入失败，临时文件与锁已清理，请重试。' }
    }
    if (!saved || saved.ok !== true) {
      const conflict = saved?.conflict
      if (conflict === 'unsupported_version') {
        return { ok: false, conflict: 'unsupported_version', message: '当前正本为未知高版本，仅只读保护，禁止写入。' }
      }
      if (conflict === 'corrupt_current') {
        return { ok: false, conflict: 'corrupt_current', message: '当前正本未通过完整校验，已保留原件并禁止写入。' }
      }
      if (conflict === 'revision_mismatch') {
        return { ok: false, conflict: 'revision_mismatch', message: 'revision 已变化，草稿已保留，请重新读取后再保存。' }
      }
      return { ok: false, refusal: 'write_failed', warnings, message: '写入失败，临时文件与锁已清理，请重试。' }
    }
    if (typeof saved.revision === 'string') {
      lastValid = { revision: saved.revision, document: validation.document }
      // 保存成功：按新 revision 发布真实正本的核对结论，下一次摘要即有依据。
      recordSummary(saved.revision, saveWorktree.worktree ?? '', outcome)
      pruneVerified(saved.revision)
    }
    return { ok: true, ...(typeof saved.revision === 'string' ? { revision: saved.revision } : {}) }
  }

  async function health(): Promise<WorkerRouteHealth> {
    const effective = await readEffective()
    const document = effective.document
    const ruleCount = document ? Object.keys(document.profiles).length : 0
    let warningCount = effective.warnings.length
    if (document) {
      const summary = summaries.get(summaryKey('', effective.revision))
      if (summary) {
        // 按真实告警码条数聚合（不再「有异常就 +1」）；过期则后台复查，先按现有结论返回。
        warningCount += summary.warningCodes.length
        if (now() - summary.at > WORKER_ROUTES_SUMMARY_TTL_MS) scheduleRefresh(document, effective.revision, '')
      } else {
        scheduleRefresh(document, effective.revision, '')
      }
    }
    // 冷启动（无配置）视为健康；损坏 / 未知版本且无最近有效副本才是 error。
    const ok = warningCount === 0 || document !== undefined
    return buildWorkerRouteHealth({ ruleCount, warningCount, ok })
  }

  function invalidateHealth(): void {
    // 手动刷新后必须让旧摘要失效，并推进代际，令刷新前已发起的在途核验无法再回填本次摘要。
    healthEpoch += 1
    summaries.clear()
  }

  return {
    resolveWorkerRoute,
    listWorkerRoutes,
    getWorkerRoutes,
    previewWorkerRoutes,
    saveWorkerRoutes,
    health,
    invalidateHealth,
  }
}