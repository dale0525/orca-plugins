// The plugin's own loopback MCP endpoint: five deterministic orchestration tools plus the small
// Streamable-HTTP host Orca's MCP bridge expects. Every tool validates its input strictly, never
// runs an arbitrary shell command, and never leaks credentials or local paths.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import {
  DECISION_TEXT_MAX_LENGTH,
  MAX_HANDOFF_BODY_CHARS,
  WORKER_ROUTE_CLI_ARGS_USAGE_NOTE,
  WORKER_ROUTE_PROFILE_NAME_MAX_LENGTH,
  WORKER_ROUTE_WORKTREE_MAX_LENGTH,
  codePointLength,
  truncateByCodePoints,
  validateWorkerRouteProfileName,
  validateWorkerRouteWorktree,
  type DecisionOption,
  type RawItemQuestion,
  type ReportKind,
  type WorkerRouteListInput,
  type WorkerRouteProfileNameProblem,
  type WorkerRouteResolveInput,
  type WorkerRouteWorktreeProblem,
} from './protocol.ts'

/** The fixed loopback port advertised by `contributes.mcpServers[].url`. */
export const TASK_FLOW_MCP_PORT = 41743
/** Largest request body accepted; a tool call carries no payload worth more than this. */
export const MAX_MCP_BODY_BYTES = 256 * 1024
/** Header/body timeouts so a stuck client can never hold the loopback listener open forever. */
export const MCP_HEADERS_TIMEOUT_MS = 10_000
export const MCP_REQUEST_TIMEOUT_MS = 30_000
const SERVER_VERSION = '0.6.0'

export const MCP_TOOL_NAMES = [
  'taskflow_dispatch',
  'taskflow_report',
  'taskflow_request_decision',
  'taskflow_answer_decision',
  'taskflow_close_downstream',
  'taskflow_list_decisions',
  'taskflow_dismiss_decision',
  'taskflow_resolve_worker_route',
  'taskflow_list_worker_routes',
] as const

export type DispatchInput = {
  sessionId: string
  targetBot: string
  roleTopic: string
  body: string
  chatId?: string
  subject?: string
  currentAction?: string
}

export type ReportInput = {
  sessionId: string
  chatId: string
  body: string
  subject?: string
  kind: ReportKind
  sourceBot?: string
  notify?: boolean
}

export type RequestDecisionInput = {
  sessionId: string
  chatId: string
  ask: string
  options: DecisionOption[]
  recommended?: string
  multi?: boolean
  context?: string
  sourceBot?: string
}

export type AnswerDecisionInput = {
  decisionId: string
  answer: string
}

export type CloseDownstreamInput = {
  chatId: string
  sessionId?: string
  bot?: string
}

export type ListDecisionsInput = {
  sessionId: string
}

export type DismissDecisionInput = {
  decisionId: string
  reason: string
  sessionId?: string
  notifyDownstream?: boolean
}

export type ToolResult = { ok: boolean } & Record<string, unknown>

export type TaskFlowMcpTools = {
  dispatch(input: DispatchInput): Promise<ToolResult>
  report(input: ReportInput): Promise<ToolResult>
  requestDecision(input: RequestDecisionInput): Promise<ToolResult>
  answerDecision(input: AnswerDecisionInput): Promise<ToolResult>
  closeDownstream(input: CloseDownstreamInput): Promise<ToolResult>
  listDecisions?(input: ListDecisionsInput): Promise<ToolResult>
  dismissDecision?(input: DismissDecisionInput): Promise<ToolResult>
  // 两只只读路由工具：查表本身绝不触发派发 / 写盘，未接线时明确报错而不是隐式成功。
  resolveWorkerRoute?(input: WorkerRouteResolveInput): Promise<ToolResult>
  listWorkerRoutes?(input: WorkerRouteListInput): Promise<ToolResult>
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string }

const TOOL_DEFINITIONS = [
  {
    name: 'taskflow_dispatch',
    description:
      '向目标下游 Bot 派发结构化 handoff，并原子写入 Task Flow 的结构化绑定；目标会话已关闭或不存在时自动新建会话。下游回传统一优先调用 MCP 工具 taskflow_report（由插件代发并原子更新看板）；仅当工具不可用时降级为定向命令 orca orchestration send --to orca_session_id:<编排会话> --type handoff，请勿让下游对插件来信使用 orca orchestration reply（会报 terminal_not_found）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId', 'targetBot', 'roleTopic', 'body'],
      properties: {
        sessionId: { type: 'string', minLength: 1, maxLength: 128, description: '编排会话 chatId' },
        targetBot: { type: 'string', minLength: 1, maxLength: 128, description: '目标下游 Bot 名称或 id' },
        roleTopic: { type: 'string', minLength: 1, maxLength: 200, description: '该分支的角色/主题' },
        body: { type: 'string', minLength: 1, maxLength: 8000, description: '派发给下游的任务正文' },
        chatId: { type: 'string', maxLength: 128, description: '可选：目标会话 chatId；关闭或不存在时自动新建' },
        subject: { type: 'string', maxLength: 200, description: '可选：handoff 主题' },
        currentAction: { type: 'string', maxLength: 300, description: '可选：该分支当前动作摘要' },
      },
    },
  },
  {
    name: 'taskflow_report',
    description:
      '下游 Bot 汇报阶段进展 / 阻塞说明 / 最终交付的确定性回传工具。插件先校验 chatId 命中该编排会话名下活跃绑定（防伪造/串会话），再原子更新看板：final 写交付证据、progress/blocked 仅更最新摘要；progress 默认只更新看板摘要与绑定 currentAction 而不唤醒编排会话（传 notify=true 才唤醒），final/blocked 始终以 plugin:task-flow 身份发出 handoff 唤醒编排会话忠实转达 owner（显式 notify=false 对 final/blocked 安全忽略，不会吞掉交付）。下游自身不产生 open_bot_requests，任务结束后可正常关闭。回传消息带 [task-flow:report] 标识，编排会话应直接转达 owner，勿对 plugin:task-flow 回复、勿重复派单。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId', 'chatId', 'body'],
      properties: {
        sessionId: { type: 'string', minLength: 1, maxLength: 128, description: '编排会话 chatId（回传目标）' },
        chatId: { type: 'string', minLength: 1, maxLength: 128, description: '当前下游会话 chatId（需命中该编排会话的活跃绑定）' },
        body: { type: 'string', minLength: 1, maxLength: 8000, description: '回传正文' },
        subject: { type: 'string', maxLength: 200, description: '可选：回传主题' },
        kind: {
          type: 'string',
          enum: ['progress', 'final', 'blocked'],
          description: "可选：回传类型，progress=阶段进展（默认不唤醒）、final=最终交付（默认）、blocked=阻塞需介入",
        },
        sourceBot: { type: 'string', maxLength: 128, description: '可选：来源 Bot 名称，缺省从命中绑定补齐' },
        notify: {
          type: 'boolean',
          description: '可选：仅 progress 生效；progress 缺省 false 不唤醒，true 才唤醒编排会话。final/blocked 始终唤醒，显式 false 会被安全忽略',
        },
      },
    },
  },
  {
    name: 'taskflow_request_decision',
    description:
      '下游 Bot 上报待 owner 拍板的决策（ask ≤ 140 字符、选项、推荐项与上下文）；插件落盘 decision 并通知编排 Bot 在其会话内创建标准 needs-you 卡片。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId', 'chatId', 'ask', 'options'],
      properties: {
        sessionId: { type: 'string', minLength: 1, maxLength: 128, description: '编排会话 chatId' },
        chatId: { type: 'string', minLength: 1, maxLength: 128, description: '下游会话 chatId' },
        ask: { type: 'string', minLength: 1, maxLength: 140, description: '待拍板问题，最多 140 字符' },
        options: {
          type: 'array',
          minItems: 1,
          maxItems: 8,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['label'],
            properties: {
              label: { type: 'string', minLength: 1, maxLength: 80 },
              detail: { type: 'string', maxLength: 200 },
            },
          },
        },
        recommended: { type: 'string', maxLength: 80, description: '可选：推荐选项的 label' },
        multi: { type: 'boolean', description: '可选：是否允许多选' },
        context: { type: 'string', maxLength: DECISION_TEXT_MAX_LENGTH, description: '可选：补充背景' },
        sourceBot: { type: 'string', maxLength: 128, description: '可选：来源 Bot 名称' },
      },
    },
  },
  {
    name: 'taskflow_answer_decision',
    description:
      '按 decisionId 把 owner 拍板结果通过确定性 handoff 路由回原下游会话并标记 resolved；下游已关闭时自动新建会话并带上下文摘要。回传承接优先指引调用 MCP 工具 taskflow_report（kind=final/progress）；仅当工具不可用时降级为定向命令 orca orchestration send --to orca_session_id:<编排会话>，请勿让下游对插件来信使用 orca orchestration reply（会报 terminal_not_found）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['decisionId', 'answer'],
      properties: {
        decisionId: { type: 'string', minLength: 1, maxLength: 128 },
        answer: { type: 'string', minLength: 1, maxLength: DECISION_TEXT_MAX_LENGTH },
      },
    },
  },
  {
    name: 'taskflow_close_downstream',
    description:
      '复用统一只读就绪度核验目标下游会话：分页确认 0 开放 Item、0 待拍板 needs-you、0 活跃 Worker、无运行/等待中 Agent、无入站未读后调用 bot chats close，并把结构化绑定更新为 released；探针失败严格 fail-safe 拒绝，原因只输出脱敏中文。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['chatId'],
      properties: {
        chatId: { type: 'string', minLength: 1, maxLength: 128 },
        sessionId: { type: 'string', maxLength: 128, description: '可选：编排会话 chatId，用于定位绑定' },
        bot: { type: 'string', maxLength: 128, description: '可选：目标 Bot 名称或 id' },
      },
    },
  },
  {
    name: 'taskflow_list_decisions',
    description:
      '只读列出指定编排会话当前所有 open 决策（含 decisionId、问题、选项、可选推荐/多选、截断上下文摘要、来源 Bot 与会话、创建时间）；不写盘、不触发任何下游消息。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string', minLength: 1, maxLength: 128, description: '编排会话 chatId' },
      },
    },
  },
  {
    name: 'taskflow_dismiss_decision',
    description:
      '作废一条 open 决策（例如 owner 已通过新消息直接回答/替代它）：默认先向原下游会话发送 [task-flow:decision] 决策已作废/由 owner 新消息替代 handoff，通知成功后再把决策标记为 dismissed 并落盘；通知失败则保持 open。resolved 决策不可作废；重复作废幂等。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['decisionId', 'reason'],
      properties: {
        decisionId: { type: 'string', minLength: 1, maxLength: 128 },
        reason: { type: 'string', minLength: 1, maxLength: 500, description: '作废原因，将脱敏截断后记录' },
        sessionId: { type: 'string', maxLength: 128, description: '可选：编排会话 chatId，用于校验决策归属' },
        notifyDownstream: { type: 'boolean', description: '可选：是否先通知下游，默认 true' },
      },
    },
  },
  {
    name: 'taskflow_resolve_worker_route',
    description:
      `只读查表：按 profile 解析 Worker 派发路由（精确命中 → 有效 default → 已确认本机默认 Agent），返回固定白名单扁平 cliArgs 数组（可直接逐项作为 argv，勿拼 shell 字符串）、当前 revision 与 warnings。${WORKER_ROUTE_CLI_ARGS_USAGE_NOTE}缺失 profile 会逐级回退并在 warnings 说明；Agent 已卸载或模型失效会回退并告警，仅思考强度失效时省略强度；无可信可用 Agent 时返回 ok:false 且不给参数。本工具不派发任何任务、不写任何文件。`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['profile'],
      properties: {
        profile: {
          type: 'string',
          minLength: 1,
          maxLength: WORKER_ROUTE_PROFILE_NAME_MAX_LENGTH,
          description: '语义 profile 名（如 default / review）；未配置时按回退链解析',
        },
        worktree: {
          type: 'string',
          minLength: 1,
          maxLength: WORKER_ROUTE_WORKTREE_MAX_LENGTH,
          description: '可选：工作区选择器（如 current / path:...）；用于按工作区隔离模型能力探测',
        },
      },
    },
  },
  {
    name: 'taskflow_list_worker_routes',
    description:
      '只读查表：列出当前 Worker 集中路由的全部规则（profile / agent / model / effort）、逐条本机有效性、当前 revision 与 warnings。可选 worktree 参数按工作区隔离模型能力探测；用于确认某个 profile 是否存在、某条规则在本机是否可用；不派发、不写盘、不返回任何路径或原始探针错误。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        worktree: {
          type: 'string',
          minLength: 1,
          maxLength: WORKER_ROUTE_WORKTREE_MAX_LENGTH,
          description: '可选：工作区选择器（如 current / path:...）；用于按工作区隔离模型能力探测',
        },
      },
    },
  },
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** Single-line fields reject every control char; multi-line prose allows \n / \r / \t only. */
const SINGLE_LINE_CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const MULTILINE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/

function textField(
  record: Record<string, unknown>,
  key: string,
  options: {
    required?: boolean
    max: number
    multiline?: boolean
    countCodePoints?: boolean
    tooLongError?: string
  },
): ValidationResult<string | undefined> {
  const raw = record[key]
  if (raw === undefined || raw === null) {
    if (options.required) return { ok: false, error: `${key} 不能为空` }
    return { ok: true, value: undefined }
  }
  if (typeof raw !== 'string') return { ok: false, error: `${key} 必须是字符串` }
  const value = raw.trim()
  if (options.required && value.length === 0) return { ok: false, error: `${key} 不能为空` }
  const length = options.countCodePoints === true ? codePointLength(value) : value.length
  if (length > options.max) {
    return { ok: false, error: options.tooLongError ?? `${key} 超过长度上限 ${options.max}` }
  }
  const control = options.multiline ? MULTILINE_CONTROL : SINGLE_LINE_CONTROL
  if (control.test(value)) return { ok: false, error: `${key} 含非法控制字符` }
  return { ok: true, value }
}

function rejectUnknownKeys(record: Record<string, unknown>, allowed: readonly string[]): string | null {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) return `未知字段 ${key}`
  }
  return null
}

export function validateDispatchInput(raw: unknown): ValidationResult<DispatchInput> {
  if (!isRecord(raw)) return { ok: false, error: '入参必须是 JSON 对象' }
  const unknown = rejectUnknownKeys(raw, [
    'sessionId',
    'targetBot',
    'roleTopic',
    'body',
    'chatId',
    'subject',
    'currentAction',
  ])
  if (unknown) return { ok: false, error: unknown }
  const sessionId = textField(raw, 'sessionId', { required: true, max: 128 })
  if (!sessionId.ok) return sessionId
  const targetBot = textField(raw, 'targetBot', { required: true, max: 128 })
  if (!targetBot.ok) return targetBot
  const roleTopic = textField(raw, 'roleTopic', { required: true, max: 200 })
  if (!roleTopic.ok) return roleTopic
  const body = textField(raw, 'body', {
    required: true,
    max: MAX_HANDOFF_BODY_CHARS,
    multiline: true,
    tooLongError: `body 超过安全投递上限 ${MAX_HANDOFF_BODY_CHARS} 字，请压缩正文或落盘后引用文件路径`,
  })
  if (!body.ok) return body
  const chatId = textField(raw, 'chatId', { max: 128 })
  if (!chatId.ok) return chatId
  const subject = textField(raw, 'subject', { max: 200 })
  if (!subject.ok) return subject
  const currentAction = textField(raw, 'currentAction', { max: 300 })
  if (!currentAction.ok) return currentAction
  return {
    ok: true,
    value: {
      sessionId: sessionId.value as string,
      targetBot: targetBot.value as string,
      roleTopic: roleTopic.value as string,
      body: body.value as string,
      ...(chatId.value ? { chatId: chatId.value } : {}),
      ...(subject.value ? { subject: subject.value } : {}),
      ...(currentAction.value ? { currentAction: currentAction.value } : {}),
    },
  }
}

export function validateReportInput(raw: unknown): ValidationResult<ReportInput> {
  if (!isRecord(raw)) return { ok: false, error: '入参必须是 JSON 对象' }
  const unknown = rejectUnknownKeys(raw, ['sessionId', 'chatId', 'body', 'subject', 'kind', 'sourceBot', 'notify'])
  if (unknown) return { ok: false, error: unknown }
  const sessionId = textField(raw, 'sessionId', { required: true, max: 128 })
  if (!sessionId.ok) return sessionId
  const chatId = textField(raw, 'chatId', { required: true, max: 128 })
  if (!chatId.ok) return chatId
  const body = textField(raw, 'body', { required: true, max: 8000, multiline: true })
  if (!body.ok) return body
  const subject = textField(raw, 'subject', { max: 200 })
  if (!subject.ok) return subject
  const sourceBot = textField(raw, 'sourceBot', { max: 128 })
  if (!sourceBot.ok) return sourceBot
  if (raw.notify !== undefined && typeof raw.notify !== 'boolean') {
    return { ok: false, error: 'notify 必须是布尔值' }
  }
  let kind: ReportKind = 'final'
  if (raw.kind !== undefined && raw.kind !== null) {
    if (raw.kind !== 'progress' && raw.kind !== 'final' && raw.kind !== 'blocked') {
      return { ok: false, error: "kind 必须是 'progress' | 'final' | 'blocked'" }
    }
    kind = raw.kind
  }
  return {
    ok: true,
    value: {
      sessionId: sessionId.value as string,
      chatId: chatId.value as string,
      body: body.value as string,
      ...(subject.value ? { subject: subject.value } : {}),
      kind,
      ...(sourceBot.value ? { sourceBot: sourceBot.value } : {}),
      ...(typeof raw.notify === 'boolean' ? { notify: raw.notify } : {}),
    },
  }
}

export function validateRequestDecisionInput(raw: unknown): ValidationResult<RequestDecisionInput> {
  if (!isRecord(raw)) return { ok: false, error: '入参必须是 JSON 对象' }
  const unknown = rejectUnknownKeys(raw, [
    'sessionId',
    'chatId',
    'ask',
    'options',
    'recommended',
    'multi',
    'context',
    'sourceBot',
  ])
  if (unknown) return { ok: false, error: unknown }
  const sessionId = textField(raw, 'sessionId', { required: true, max: 128 })
  if (!sessionId.ok) return sessionId
  const chatId = textField(raw, 'chatId', { required: true, max: 128 })
  if (!chatId.ok) return chatId
  const ask = textField(raw, 'ask', { required: true, max: 140 })
  if (!ask.ok) return ask
  const context = textField(raw, 'context', {
    max: DECISION_TEXT_MAX_LENGTH,
    multiline: true,
    countCodePoints: true,
  })
  if (!context.ok) return context
  const sourceBot = textField(raw, 'sourceBot', { max: 128 })
  if (!sourceBot.ok) return sourceBot
  const recommended = textField(raw, 'recommended', { max: 80 })
  if (!recommended.ok) return recommended
  if (raw.multi !== undefined && typeof raw.multi !== 'boolean') {
    return { ok: false, error: 'multi 必须是布尔值' }
  }
  if (!Array.isArray(raw.options) || raw.options.length < 1 || raw.options.length > 8) {
    return { ok: false, error: 'options 必须是 1–8 项的数组' }
  }
  const options: DecisionOption[] = []
  const labels = new Set<string>()
  for (const entry of raw.options) {
    if (!isRecord(entry)) return { ok: false, error: 'options 每一项必须是对象' }
    const entryUnknown = rejectUnknownKeys(entry, ['label', 'detail'])
    if (entryUnknown) return { ok: false, error: entryUnknown }
    const label = textField(entry, 'label', { required: true, max: 80 })
    if (!label.ok) return label
    const detail = textField(entry, 'detail', { max: 200 })
    if (!detail.ok) return detail
    const value = label.value as string
    if (labels.has(value)) return { ok: false, error: `options 选项 label 重复：${value}` }
    labels.add(value)
    options.push({ label: value, ...(detail.value ? { detail: detail.value } : {}) })
  }
  if (recommended.value !== undefined && !labels.has(recommended.value)) {
    return { ok: false, error: 'recommended 必须是某个 option 的 label' }
  }
  return {
    ok: true,
    value: {
      sessionId: sessionId.value as string,
      chatId: chatId.value as string,
      ask: ask.value as string,
      options,
      ...(recommended.value ? { recommended: recommended.value } : {}),
      ...(raw.multi === true ? { multi: true } : {}),
      ...(context.value ? { context: context.value } : {}),
      ...(sourceBot.value ? { sourceBot: sourceBot.value } : {}),
    },
  }
}

export function validateAnswerDecisionInput(raw: unknown): ValidationResult<AnswerDecisionInput> {
  if (!isRecord(raw)) return { ok: false, error: '入参必须是 JSON 对象' }
  const unknown = rejectUnknownKeys(raw, ['decisionId', 'answer'])
  if (unknown) return { ok: false, error: unknown }
  const decisionId = textField(raw, 'decisionId', { required: true, max: 128 })
  if (!decisionId.ok) return decisionId
  const answer = textField(raw, 'answer', {
    required: true,
    max: DECISION_TEXT_MAX_LENGTH,
    multiline: true,
    countCodePoints: true,
    tooLongError: `answer 超过安全投递上限 ${DECISION_TEXT_MAX_LENGTH} 字，请压缩正文或落盘后引用文件路径`,
  })
  if (!answer.ok) return answer
  return {
    ok: true,
    value: { decisionId: decisionId.value as string, answer: answer.value as string },
  }
}

export function validateCloseDownstreamInput(raw: unknown): ValidationResult<CloseDownstreamInput> {
  if (!isRecord(raw)) return { ok: false, error: '入参必须是 JSON 对象' }
  const unknown = rejectUnknownKeys(raw, ['chatId', 'sessionId', 'bot'])
  if (unknown) return { ok: false, error: unknown }
  const chatId = textField(raw, 'chatId', { required: true, max: 128 })
  if (!chatId.ok) return chatId
  const sessionId = textField(raw, 'sessionId', { max: 128 })
  if (!sessionId.ok) return sessionId
  const bot = textField(raw, 'bot', { max: 128 })
  if (!bot.ok) return bot
  return {
    ok: true,
    value: {
      chatId: chatId.value as string,
      ...(sessionId.value ? { sessionId: sessionId.value } : {}),
      ...(bot.value ? { bot: bot.value } : {}),
    },
  }
}

export function validateListDecisionsInput(raw: unknown): ValidationResult<ListDecisionsInput> {
  if (!isRecord(raw)) return { ok: false, error: '入参必须是 JSON 对象' }
  const unknown = rejectUnknownKeys(raw, ['sessionId'])
  if (unknown) return { ok: false, error: unknown }
  const sessionId = textField(raw, 'sessionId', { required: true, max: 128 })
  if (!sessionId.ok) return sessionId
  return { ok: true, value: { sessionId: sessionId.value as string } }
}

export function validateDismissDecisionInput(raw: unknown): ValidationResult<DismissDecisionInput> {
  if (!isRecord(raw)) return { ok: false, error: '入参必须是 JSON 对象' }
  const unknown = rejectUnknownKeys(raw, ['decisionId', 'reason', 'sessionId', 'notifyDownstream'])
  if (unknown) return { ok: false, error: unknown }
  const decisionId = textField(raw, 'decisionId', { required: true, max: 128 })
  if (!decisionId.ok) return decisionId
  const reason = textField(raw, 'reason', { required: true, max: 500, multiline: true })
  if (!reason.ok) return reason
  const sessionId = textField(raw, 'sessionId', { max: 128 })
  if (!sessionId.ok) return sessionId
  if (raw.notifyDownstream !== undefined && typeof raw.notifyDownstream !== 'boolean') {
    return { ok: false, error: 'notifyDownstream 必须是布尔值' }
  }
  return {
    ok: true,
    value: {
      decisionId: decisionId.value as string,
      reason: reason.value as string,
      ...(sessionId.value ? { sessionId: sessionId.value } : {}),
      ...(raw.notifyDownstream === false ? { notifyDownstream: false } : {}),
    },
  }
}

/** profile 名问题码 → 封闭中文错误（不回显入参值，也不放行首尾空白）。 */
const PROFILE_NAME_ERRORS: Record<WorkerRouteProfileNameProblem, string> = {
  empty: 'profile 不能为空',
  edge_whitespace: 'profile 不能有首尾空白',
  too_long: `profile 超过长度上限 ${WORKER_ROUTE_PROFILE_NAME_MAX_LENGTH}`,
  control_char: 'profile 含非法控制字符',
  option_disguise: 'profile 不能以 - 开头或含空白字符',
  path: 'profile 不能是路径',
  credential: 'profile 疑似凭据',
}

const WORKTREE_ERRORS: Record<WorkerRouteWorktreeProblem, string> = {
  not_string: 'worktree 必须是字符串',
  empty: 'worktree 不能为空',
  edge_whitespace: 'worktree 不能有首尾空白',
  too_long: `worktree 超过长度上限 ${WORKER_ROUTE_WORKTREE_MAX_LENGTH}`,
  control_char: 'worktree 含非法控制字符',
  option_disguise: 'worktree 不能以 - 开头',
}

export function validateWorkerRouteResolveInput(raw: unknown): ValidationResult<WorkerRouteResolveInput> {
  if (!isRecord(raw)) return { ok: false, error: '入参必须是 JSON 对象' }
  const unknown = rejectUnknownKeys(raw, ['profile', 'worktree'])
  if (unknown) return { ok: false, error: unknown }
  const profile = raw.profile
  if (typeof profile !== 'string') return { ok: false, error: 'profile 必须是字符串' }
  // 不 trim：首尾空白永远无法与文档键精确命中，必须直接拒绕。
  const problem = validateWorkerRouteProfileName(profile)
  if (problem) return { ok: false, error: PROFILE_NAME_ERRORS[problem] }
  let worktree: string | undefined
  if (raw.worktree !== undefined) {
    const worktreeProblem = validateWorkerRouteWorktree(raw.worktree)
    if (worktreeProblem) return { ok: false, error: WORKTREE_ERRORS[worktreeProblem] }
    worktree = raw.worktree as string
  }
  return { ok: true, value: { profile, ...(worktree !== undefined ? { worktree } : {}) } }
}

/** 列出路由的可选 worktree 作用域与 resolve 同款校验；空参保持 `{}`。 */
export function validateWorkerRouteListInput(raw: unknown): ValidationResult<WorkerRouteListInput> {
  if (raw === undefined) return { ok: true, value: {} }
  if (!isRecord(raw)) return { ok: false, error: '入参必须是 JSON 对象' }
  const unknown = rejectUnknownKeys(raw, ['worktree'])
  if (unknown) return { ok: false, error: unknown }
  let worktree: string | undefined
  if (raw.worktree !== undefined) {
    const problem = validateWorkerRouteWorktree(raw.worktree)
    if (problem) return { ok: false, error: WORKTREE_ERRORS[problem] }
    worktree = raw.worktree as string
  }
  return { ok: true, value: { ...(worktree !== undefined ? { worktree } : {}) } }
}

/**
 * Reads the structured question card an Item carries (the `question` field of
 * `orca bot item list --json`) into the decision shape the relay stores. Prose-only cards fall
 * back to the item title with no options, so the owner still gets the question.
 */
export function parseQuestionForDecision(
  question: RawItemQuestion | null | undefined,
  fallbackTitle: string,
): { ask: string; options: DecisionOption[]; recommended?: string; multi?: boolean; context?: string } {
  const first = Array.isArray(question?.decisions) ? question.decisions[0] : undefined
  const ask = (first?.question ?? first?.prompt ?? question?.gist ?? question?.text ?? fallbackTitle ?? '')
    .trim()
    .slice(0, 140)
  const options: DecisionOption[] = []
  let recommended: string | undefined
  const replies = first?.replies ?? first?.options ?? []
  for (const reply of replies) {
    const label = (reply?.label ?? '').trim().slice(0, 80)
    if (!label) continue
    if (options.some((option) => option.label === label)) continue
    const detail = (reply?.detail ?? '').trim().slice(0, 200)
    options.push({ label, ...(detail ? { detail } : {}) })
    if (reply?.recommended === true && recommended === undefined) recommended = label
  }
  const context = truncateByCodePoints((question?.text ?? '').trim(), DECISION_TEXT_MAX_LENGTH)
  return {
    ask: ask.length > 0 ? ask : '需要你确认',
    options,
    ...(recommended ? { recommended } : {}),
    ...(first?.multi === true ? { multi: true } : {}),
    ...(context ? { context } : {}),
  }
}

/** The structured handoff body that carries a decision payload and the standard card steps. */
export function buildDecisionHandoffBody(decision: {
  decisionId: string
  sessionId: string
  targetChatId: string
  targetBot: string
  ask: string
  options: DecisionOption[]
  recommended?: string
  multi?: boolean
  context?: string
}): string {
  // One compact machine-readable structure only: no prose list + pretty JSON double copy.
  const payload = {
    decisionId: decision.decisionId,
    sessionId: decision.sessionId,
    sourceBot: decision.targetBot,
    sourceChatId: decision.targetChatId,
    ask: decision.ask,
    options: decision.options,
    ...(decision.recommended ? { recommended: decision.recommended } : {}),
    ...(decision.multi ? { multi: true } : {}),
    ...(decision.context ? { context: decision.context } : {}),
  }
  return [
    `[task-flow:decision] 待拍板决策 ${decision.decisionId}`,
    '```json',
    JSON.stringify(payload),
    '```',
    '',
    '请在编排会话内创建标准「待你确认」卡片（不要在下游会话建 needs-you）：',
    '每条 decisionId 必须单独新建 1 条独立 Item（1 decisionId = 1 Item）；严禁将多条决策合并为多个 --ask 写入已有主 Item。',
    "1. orca bot item add --title '<ask>' --done-means 'owner 已拍板并回传下游' --status planned --json",
    "2. orca bot item set <n> --status needs-you --comment '<context摘要>' --ask '<ask>' --option '<option.label>' [--option '<option.label>' ...] [--recommended <1-based>] [--multi]",
    '   - 按上方 JSON 填充占位：--ask 取 ask，--comment 取 context（缺省用 ask），逐项 --option 取每个 options[].label。',
    '   - 若 JSON 含 recommended 字段，传入对应选项的 1-based `--recommended <n>`（不要把 `(recommended)` 写进 option label）；若 `multi: true`，传 `--multi`。',
    '3. owner 拍板后调用 MCP 工具 taskflow_answer_decision，传入 decisionId 与 answer，把结果路由回原下游会话。',
  ].join('\n')
}
export function buildDecisionHandoffSubject(decision: { decisionId: string; ask: string }): string {
  return `[task-flow:decision] 待拍板：${decision.ask.slice(0, 60)}（${decision.decisionId}）`
}

function jsonRpcError(id: unknown, code: number, message: string): unknown {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }
}

/**
 * The JSON-RPC dispatcher behind `/mcp`. `null` means「notification, no answer」.
 */
export function createMcpMessageHandler(input: {
  tools: TaskFlowMcpTools
  log?: (message: string) => void
}): (message: unknown) => Promise<unknown> {
  const { tools } = input
  return async (message: unknown): Promise<unknown> => {
    if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return jsonRpcError(isRecord(message) ? message.id : null, -32600, 'Invalid Request')
    }
    const id = message.id
    const method = message.method
    const params = isRecord(message.params) ? message.params : {}
    if (method.startsWith('notifications/')) return null
    switch (method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id: id ?? null,
          result: {
            protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'task-flow', version: SERVER_VERSION },
          },
        }
      case 'ping':
        return { jsonrpc: '2.0', id: id ?? null, result: {} }
      case 'tools/list':
        return { jsonrpc: '2.0', id: id ?? null, result: { tools: TOOL_DEFINITIONS } }
      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : ''
        const args = params.arguments
        if (!(MCP_TOOL_NAMES as readonly string[]).includes(name)) {
          return jsonRpcError(id, -32602, `Unknown tool: ${name}`)
        }
        let result: ToolResult
        try {
          if (name === 'taskflow_dispatch') {
            const valid = validateDispatchInput(args)
            result = valid.ok ? await tools.dispatch(valid.value) : { ok: false, error: valid.error }
          } else if (name === 'taskflow_report') {
            const valid = validateReportInput(args)
            result = valid.ok ? await tools.report(valid.value) : { ok: false, error: valid.error }
          } else if (name === 'taskflow_request_decision') {
            const valid = validateRequestDecisionInput(args)
            result = valid.ok ? await tools.requestDecision(valid.value) : { ok: false, error: valid.error }
          } else if (name === 'taskflow_answer_decision') {
            const valid = validateAnswerDecisionInput(args)
            result = valid.ok ? await tools.answerDecision(valid.value) : { ok: false, error: valid.error }
          } else if (name === 'taskflow_close_downstream') {
            const valid = validateCloseDownstreamInput(args)
            result = valid.ok ? await tools.closeDownstream(valid.value) : { ok: false, error: valid.error }
          } else if (name === 'taskflow_list_decisions') {
            const valid = validateListDecisionsInput(args)
            if (!valid.ok) result = { ok: false, error: valid.error }
            else if (!tools.listDecisions) result = { ok: false, error: '决策查询服务未接线' }
            else result = await tools.listDecisions(valid.value)
          } else if (name === 'taskflow_dismiss_decision') {
            const valid = validateDismissDecisionInput(args)
            if (!valid.ok) result = { ok: false, error: valid.error }
            else if (!tools.dismissDecision) result = { ok: false, error: '决策作废服务未接线' }
            else result = await tools.dismissDecision(valid.value)
          } else if (name === 'taskflow_resolve_worker_route') {
            const valid = validateWorkerRouteResolveInput(args)
            if (!valid.ok) result = { ok: false, error: valid.error }
            else if (!tools.resolveWorkerRoute) result = { ok: false, error: 'Worker 路由服务未接线' }
            else {
              try {
                result = await tools.resolveWorkerRoute(valid.value)
              } catch {
                // 原始异常可能带路径 / 探针原文：只回封闭文案，原文仅由插件内部日志记录。
                input.log?.('Worker 路由查询失败')
                result = { ok: false, error: 'Worker 路由查询失败' }
              }
            }
          } else {
            const valid = validateWorkerRouteListInput(args)
            if (!valid.ok) result = { ok: false, error: valid.error }
            else if (!tools.listWorkerRoutes) result = { ok: false, error: 'Worker 路由服务未接线' }
            else {
              try {
                result = await tools.listWorkerRoutes(valid.value)
              } catch {
                input.log?.('Worker 路由列表失败')
                result = { ok: false, error: 'Worker 路由列表失败' }
              }
            }
          }
        } catch (error) {
          result = { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
        return {
          jsonrpc: '2.0',
          id: id ?? null,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            ...(result.ok === false ? { isError: true } : {}),
          },
        }
      }
      default:
        return jsonRpcError(id, -32601, `Method not found: ${method}`)
    }
  }
}

export type McpHttpServer = {
  readonly url: string
  readonly port: number
  close(): Promise<void>
}

export type McpHttpServerOptions = {
  readonly port?: number | null
  handleMessage(message: unknown): Promise<unknown>
  readonly log?: (message: string) => void
}

function respondJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Content-Length', Buffer.byteLength(text))
  response.end(text)
}

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    const cleanup = (): void => {
      request.removeListener('data', onData)
      request.removeListener('end', onEnd)
      request.removeListener('error', onError)
    }
    const fail = (error: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const onData = (chunk: Buffer): void => {
      if (settled) return
      total += chunk.length
      if (total > MAX_MCP_BODY_BYTES) {
        chunks.length = 0
        request.pause()
        fail(Object.assign(new Error('request body too large'), { code: 'too_large' }))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(Buffer.concat(chunks))
    }
    const onError = (error: unknown): void => fail(error)
    request.on('data', onData)
    request.on('end', onEnd)
    request.on('error', onError)
  })
}

/** Starts the loopback Streamable-HTTP MCP endpoint (127.0.0.1 only). */
export async function startTaskFlowMcpHttpServer(
  options: McpHttpServerOptions,
): Promise<McpHttpServer | null> {
  const requestedPort = options.port === undefined ? TASK_FLOW_MCP_PORT : options.port
  if (requestedPort === null) return null
  const log = options.log ?? (() => undefined)
  const server = createServer((request, response) => {
    void handleRequest(request, response).catch((error: unknown) => {
      log(`MCP request failed: ${String(error)}`)
      if (!response.headersSent) respondJson(response, 500, { error: 'internal_error' })
      else response.end()
    })
  })
  server.headersTimeout = MCP_HEADERS_TIMEOUT_MS
  server.requestTimeout = MCP_REQUEST_TIMEOUT_MS
  const port = await new Promise<number>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      server.removeListener('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.removeListener('error', onError)
      const address = server.address()
      if (address === null || typeof address === 'string') {
        reject(new Error('listener gave no TCP address'))
        return
      }
      resolve(address.port)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(requestedPort, '127.0.0.1')
  })
  server.on('error', (error) => log(`MCP listener error: ${String(error)}`))
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`])
  const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`])

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const host = typeof request.headers.host === 'string' ? request.headers.host.toLowerCase() : ''
    if (!allowedHosts.has(host)) {
      respondJson(response, 403, { error: 'forbidden_host' })
      return
    }
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin.toLowerCase() : null
    if (origin !== null && !allowedOrigins.has(origin)) {
      respondJson(response, 403, { error: 'forbidden_origin' })
      return
    }
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`)
    if (url.pathname !== '/mcp') {
      respondJson(response, 404, { error: 'not_found' })
      return
    }
    if (request.method !== 'POST') {
      response.statusCode = 405
      response.setHeader('Allow', 'POST')
      response.end()
      return
    }
    const contentType = typeof request.headers['content-type'] === 'string'
      ? request.headers['content-type'].split(';')[0]!.trim().toLowerCase()
      : ''
    if (contentType !== 'application/json') {
      respondJson(response, 415, { error: 'unsupported_media_type' })
      return
    }
    let body: Buffer
    try {
      body = await readBody(request)
    } catch (error) {
      if ((error as { code?: string })?.code === 'too_large') {
        // Stop reading at once and close the socket once the 413 response has flushed.
        response.once('finish', () => request.destroy())
        respondJson(response, 413, { error: 'request_too_large' })
        return
      }
      respondJson(response, 400, jsonRpcError(null, -32700, 'Parse error'))
      return
    }
    let message: unknown
    try {
      message = JSON.parse(body.toString('utf8'))
    } catch {
      respondJson(response, 400, jsonRpcError(null, -32700, 'Parse error'))
      return
    }
    const result = await options.handleMessage(message)
    if (result === null) {
      response.statusCode = 202
      response.end()
      return
    }
    respondJson(response, 200, result)
  }

  return {
    url: `http://127.0.0.1:${port}/mcp`,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      }),
  }
}
