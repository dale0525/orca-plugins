// The「Worker 路由」settings tab (T2, #52). It is mounted inside the shared 440px settings drawer as
// the third equal-width tab and owns everything below the drawer header: the rule list, the JSON
// import preview and the JSON export. It consumes only the frozen T1 desktop RPCs
// (getWorkerRoutes / listRouteAgents / listRouteModels / listWorkerRoutes / previewWorkerRoutes /
// saveWorkerRoutes) and never invents a contract of its own.
//
// Everything that decides what the person sees but does not touch the DOM is exported as a pure
// helper, so the browser-independent behaviour (health states, import gating, stale-response guard,
// export shape) is unit-tested without a host.
import type {
  GetWorkerRoutesResult,
  ListRouteAgentsResult,
  ListRouteModelsResult,
  PreviewWorkerRoutesResult,
  RouteAgentView,
  RouteEffortOption,
  RouteModelView,
  SaveWorkerRoutesResult,
  WorkerRouteListItem,
  WorkerRouteProfile,
  WorkerRouteWarning,
  WorkerRouteWarningCode,
  WorkerRoutesDiff,
  WorkerRoutesDocument,
  WorkerRoutesIssueCode,
  WorkerRoutesProbeState,
  WorkerRoutesSaveRefusalCode,
  WorkerRoutesValidationIssue,
} from '../protocol.ts'
import { validateWorkerRouteWorktree } from '../protocol.ts'
import { escapeHtml } from './format.ts'
import { icon } from './icons.ts'

/** RPC seam: the drawer passes `(name, input) => orca.plugin.request(name, input)`. */
export type WorkerRoutesRequest = <T = unknown>(name: string, input?: unknown) => Promise<T>

export type WorkerRoutesPanelOptions = {
  request: WorkerRoutesRequest
  /** Called after a successful save so the owner can note the new revision. */
  onSaved?: (revision: string) => void
}

export type WorkerRoutesPanel = {
  dispose(): void
  /** Re-read the canonical document (used by「刷新比对」after an external change). */
  reload(): void
  /** True while local edits differ from the last loaded revision. */
  hasUnsavedDraft(): boolean
}

export const DEFAULT_PROFILE_NAME = 'default'
export const WORKER_ROUTES_PRIVACY_NOTICE =
  '导出的 JSON 含完整路由信息（Profile、Agent、模型标识），不做本地脱敏；若已开启跨机同步，此内容可能传播到其他设备，请妥善保管。'

/* ---------------------------------------------------------------- pure helpers */

export function isDefaultProfile(name: string): boolean {
  return name === DEFAULT_PROFILE_NAME
}

/** `default` is pinned and may never be deleted; every custom profile may. */
export function canDeleteProfile(name: string): boolean {
  return name !== DEFAULT_PROFILE_NAME
}

/** `default` first, every other profile in its existing order. */
export function orderProfileNames(names: readonly string[]): string[] {
  const rest = names.filter((name) => name !== DEFAULT_PROFILE_NAME)
  return names.includes(DEFAULT_PROFILE_NAME) ? [DEFAULT_PROFILE_NAME, ...rest] : rest
}

/**
 * A blank model disables thinking effort and explains why; a concrete model returns null. This is
 * the single source of truth for both the disabled state and the inline explanation.
 */
export function effortDisabledReason(model: string): string | null {
  return String(model ?? '').trim() === '' ? '选择具体模型后可设置思考强度' : null
}

/** Changing the agent clears the previously selected model and effort (they belong to the old agent). */
export function applyAgentChange(agent: string): { agent: string; model: string; effort: string } {
  return { agent, model: '', effort: '' }
}

/**
 * Changing the model drops an effort that the new model does not offer; a blank model always clears
 * effort (effort is only legal beside a model).
 */
export function applyModelChange(
  model: string,
  effort: string,
  allowedEfforts: readonly string[] | null,
): { model: string; effort: string } {
  if (model === '') return { model, effort: '' }
  if (effort === '') return { model, effort: '' }
  if (allowedEfforts && !allowedEfforts.includes(effort)) return { model, effort: '' }
  return { model, effort }
}

export type RuleHealthTone = 'probing' | 'ok' | 'unverified' | 'missing' | 'workspace' | 'removed'
export type RuleHealth = { tone: RuleHealthTone; label: string }

/**
 * Derive one rule's health badge from the T1 per-rule check. `undefined` means the async probe has
 * not answered yet (`probing`). A stale workspace-sensitive agent (Codex) that cannot see a model in
 * an unscoped probe is「工作区差异」rather than「未知未验证」so the person is not misled into deleting.
 */
export function ruleHealth(
  check: WorkerRouteListItem | undefined,
  extra: { workspaceDiffer?: boolean; model?: string; modelVisible?: boolean } = {},
): RuleHealth {
  if (!check) return { tone: 'probing', label: '探测中…' }
  if (check.valid === false) {
    if (check.warnings?.includes('agent_unconfigured')) return { tone: 'unverified', label: '工具尚未配置' }
    if (check.warnings?.includes('agent_does_not_accept_model')) return { tone: 'missing', label: '不支持指定模型' }
    if (check.warnings?.includes('variant_effort_conflict')) return { tone: 'missing', label: '参数冲突' }
    return { tone: 'missing', label: '确认缺失' }
  }
  const workspaceDiffer = extra.workspaceDiffer === true && Boolean(extra.model) && extra.modelVisible === false
  if (workspaceDiffer) return { tone: 'workspace', label: '工作区差异' }
  if (check.verified === false) {
    if (check.warnings?.includes('model_unverified')) return { tone: 'unverified', label: '自定义模型（未验证）' }
    if (check.warnings?.includes('agent_unconfigured')) return { tone: 'unverified', label: '工具尚未配置' }
    return { tone: 'unverified', label: '未知未验证' }
  }
  return { tone: 'ok', label: '可用' }
}

/** Non-blocking warning codes that may accompany a saveable unverified (custom-model) check. */
export const NON_BLOCKING_UNVERIFIED_CODES: readonly WorkerRouteWarningCode[] = [
  'model_unverified',
  'agent_chat_only',
  'agent_requires_worktree',
]

/** Gentle hints that are saveable/informational and must not use danger-red warning chrome. */
const GENTLE_WARNING_CODES: readonly WorkerRouteWarningCode[] = [...NON_BLOCKING_UNVERIFIED_CODES, 'effort_omitted']

/** A rule whose only unverified reason is a custom model / tool hint may still be confirmed & saved. */
export function isNonBlockingUnverifiedCheck(check: WorkerRouteListItem): boolean {
  if (check.valid !== true || check.verified !== false) return false
  const warnings = check.warnings ?? []
  return warnings.length > 0 && warnings.every((code) => NON_BLOCKING_UNVERIFIED_CODES.includes(code))
}

/** A monotonic guard: `begin()` returns a token, `isCurrent(token)` is false once a newer call began. */
export type LatestGuard = { begin(): number; isCurrent(token: number): boolean }
export function createLatestGuard(): LatestGuard {
  let seq = 0
  return {
    begin: () => {
      seq += 1
      return seq
    },
    isCurrent: (token: number) => token === seq,
  }
}

/**
 * Import-preview generation + input binding. Every input change (`bump`) and every preview start
 * (`start`) advances the generation; a response may only be committed when its generation is still
 * the latest AND its captured input still equals the current textarea value. A late older response
 * is therefore discarded instead of overwriting the preview for newer input.
 */
export type PreviewGuardToken = { generation: number; input: string }
export type PreviewGuard = {
  bump(): number
  start(input: string): PreviewGuardToken
  isCurrent(token: PreviewGuardToken, currentInput: string): boolean
}
export function createPreviewGuard(): PreviewGuard {
  let generation = 0
  return {
    bump() {
      generation += 1
      return generation
    },
    start(input: string) {
      generation += 1
      return { generation, input }
    },
    isCurrent(token: PreviewGuardToken, currentInput: string) {
      return token.generation === generation && token.input === currentInput
    },
  }
}

export type ImportParse = { ok: true; document: WorkerRoutesDocument } | { ok: false; error: string }

/**
 * Parse pasted/selected JSON. Accepts either a full v1 document (`{schemaVersion, profiles}`) or the
 * bare `{ profile: {agent, model?, effort?} }` map the design's sample shows; both normalise to a v1
 * document. Structural validity beyond this is left to the server's `previewWorkerRoutes`.
 */
export function parseImportJson(text: string): ImportParse {
  const trimmed = String(text ?? '').trim()
  if (trimmed === '') return { ok: false, error: '请粘贴或选择 JSON 内容。' }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return { ok: false, error: 'JSON 语法无效，请检查括号、引号与逗号。' }
  }
  const document = normalizeImportedDocument(parsed)
  if (!document) return { ok: false, error: 'JSON 结构无效：应为路由文档或 Profile 映射。' }
  return { ok: true, document }
}

export function normalizeImportedDocument(value: unknown): WorkerRoutesDocument | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (record.profiles && typeof record.profiles === 'object' && !Array.isArray(record.profiles)) {
    return { schemaVersion: 1, profiles: normalizeProfiles(record.profiles as Record<string, unknown>) }
  }
  // A bare profile map: every value is an object describing one route.
  const entries = Object.entries(record)
  if (entries.length === 0) return null
  const looksLikeProfiles = entries.every(([, rule]) => rule && typeof rule === 'object' && !Array.isArray(rule))
  if (!looksLikeProfiles) return null
  return { schemaVersion: 1, profiles: normalizeProfiles(record) }
}

function normalizeProfiles(raw: Record<string, unknown>): Record<string, WorkerRouteProfile> {
  const profiles: Record<string, WorkerRouteProfile> = {}
  for (const [name, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const rule = value as Record<string, unknown>
    const agent = typeof rule.agent === 'string' ? rule.agent : ''
    const model = typeof rule.model === 'string' ? rule.model : ''
    const effort = typeof rule.effort === 'string' ? rule.effort : ''
    const profile: WorkerRouteProfile = { agent }
    if (model !== '') profile.model = model
    if (model !== '' && effort !== '') profile.effort = effort
    profiles[name] = profile
  }
  return profiles
}

/** Clean v1 export bytes: `{schemaVersion:1, profiles}` with `` dropped; effort only beside a model. */
export function exportDocumentJson(document: WorkerRoutesDocument): string {
  return JSON.stringify(
    { schemaVersion: 1, profiles: normalizeProfiles(document.profiles as unknown as Record<string, unknown>) },
    null,
    2,
  )
}

export type DiffCounts = { added: number; modified: number; removed: number }
export function diffCounts(diff: WorkerRoutesDiff | undefined): DiffCounts {
  return {
    added: diff?.added?.length ?? 0,
    modified: diff?.modified?.length ?? 0,
    removed: diff?.removed?.length ?? 0,
  }
}

export type ImportBlockReason = 'syntax' | 'preview_failed' | 'read_only' | 'conflict' | 'issues' | 'missing' | 'unverified' | null

/**
 * Whether the import preview may be confirmed. It mirrors exactly what `saveWorkerRoutes` accepts:
 * a clean preview (no conflict / readOnly / issues) where every rule is confirmed valid AND verified.
 */
export function importConfirmBlocker(preview: PreviewWorkerRoutesResult | null, syntaxError?: string | null): ImportBlockReason {
  if (syntaxError) return 'syntax'
  if (!preview) return 'preview_failed'
  if (preview.readOnly) return 'read_only'
  if (preview.conflict) return 'conflict'
  if (!preview.ok) return 'preview_failed'
  if ((preview.issues?.length ?? 0) > 0) return 'issues'
  const checks = preview.checks ?? []
  if (checks.some((check) => check.valid === false)) return 'missing'
  if (checks.some((check) => check.verified === false && !isNonBlockingUnverifiedCheck(check))) return 'unverified'
  return null
}

export function canConfirmImport(preview: PreviewWorkerRoutesResult | null, syntaxError?: string | null): boolean {
  return importConfirmBlocker(preview, syntaxError) === null
}

export type SaveOutcomeKind = 'saved' | 'conflict' | 'refused'
export type SaveOutcome = { kind: SaveOutcomeKind; message: string }

const REFUSAL_TEXT: Record<WorkerRoutesSaveRefusalCode, string> = {
  missing_revision: '保存被拒绝：缺少版本基准，草稿已保留。',
  missing_preview: '保存被拒绝：缺少预检绑定，请重新预检后再保存。',
  digest_mismatch: '保存被拒绝：预检内容与提交不一致，请重新预检。',
  preview_stale: '保存被拒绝：预检已过期，请重新预检。',
  invalid_route: '保存被拒绝：存在无效规则，草稿已保留。',
  unverified_route: '保存被拒绝：存在未验证的规则，请刷新探测后重试。',
  write_failed: '保存被拒绝：写入失败，草稿已保留。',
}

const WARNING_TEXT: Record<WorkerRouteWarningCode, string> = {
  profile_fallback_default: '请求的 Profile 不存在，已回退到 default。',
  default_fallback_local_agent: '未配置 default，已回退到本机默认 Agent。',
  agent_uninstalled: '目标 Agent 未安装或不可用。',
  model_unavailable: '目标模型当前不可用。',
  effort_omitted: '当前模型不支持该思考强度，已省略。',
  probe_stale: '本机探测结果可能已过期。',
  no_trusted_agent: '未找到可信的本机 Agent。',
  corrupt_fallback: '当前配置损坏，已按只读回退展示。',
  unsupported_version: '当前配置为未知高版本，仅只读保护。',
  invalid_profile: '存在无效的 Profile。',
  model_unverified: '该模型不在当前探测列表中，已按自定义模型保留，尚未验证。',
  agent_does_not_accept_model: '该工具不支持指定模型，请移除模型参数。',
  agent_unconfigured: '该工具尚未完成配置，请先在 Orca 中完成配置。',
  agent_chat_only: '该工具仅在 Chat 模式下接受模型参数。',
  agent_requires_worktree: '该工具需要现有工作区才能应用模型参数。',
  variant_effort_conflict: 'OpenCode 模型已包含 #variant，不能再同时设置思考强度（--effort）。',
  invalid_worktree: '工作区作用域参数不合法，未做任何探测。',
}

const ISSUE_TEXT: Record<WorkerRoutesIssueCode, string> = {
  duplicate_key: '配置存在重复的键。',
  empty_name: 'Profile 名称不能为空。',
  unknown_field: '配置包含未知字段。',
  wrong_type: '字段类型或格式不正确。',
  control_char: '字段包含控制字符。',
  option_disguise: '字段不能以 - 开头或含空白字符。',
  path: '字段不能是路径。',
  credential: '字段疑似包含凭据。',
  effort_without_model: '思考强度仅在指定模型时有效。',
  variant_effort_conflict: 'OpenCode 模型已包含 #variant，不能再同时设置思考强度（--effort）。',
  missing_default: '必须恰有一条 default 规则。',
  multiple_default: '必须恰有一条 default 规则。',
  unknown_version: 'schemaVersion 不受支持。',
}

function codeText<T extends string>(map: Record<T, string>, code: unknown, fallback: string): string {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(map, code)
    ? map[code as T]!
    : fallback
}

/** Prefer the warning's own message; code-only entries fall back to the local Chinese text. */
export function warningText(entry: { code?: unknown; message?: unknown } | null | undefined): string {
  const message = typeof entry?.message === 'string' ? entry.message.trim() : ''
  return message.length > 0 ? message : codeText(WARNING_TEXT, entry?.code, '路由配置存在降级告警。')
}

/** Prefer the issue's own message; code-only entries fall back to the local Chinese text. */
export function issueText(issue: { code?: unknown; message?: unknown } | null | undefined): string {
  const message = typeof issue?.message === 'string' ? issue.message.trim() : ''
  return message.length > 0 ? message : codeText(ISSUE_TEXT, issue?.code, '配置存在校验问题，请修正后再试。')
}

/** Prefer the save result's own message; empty messages fall back to the local code text. */
export function describeSaveResult(result: SaveWorkerRoutesResult): SaveOutcome {
  if (result.ok) return { kind: 'saved', message: 'Worker 路由已保存。' }
  const message = typeof result.message === 'string' ? result.message.trim() : ''
  if (result.conflict === 'revision_mismatch') {
    return { kind: 'conflict', message: message || '外部已更新配置，草稿已保留。请刷新比对后再保存，绝不会静默覆盖。' }
  }
  if (result.conflict === 'unsupported_version') {
    return { kind: 'conflict', message: message || '当前配置为未知高版本，仅只读保护，禁止写入。' }
  }
  if (result.conflict === 'corrupt_current') {
    return { kind: 'conflict', message: message || '当前配置未通过校验，已保留原件并禁止写入。' }
  }
  return { kind: 'refused', message: message || codeText(REFUSAL_TEXT, result.refusal, '保存被拒绝，草稿已保留。') }
}

/** One rule row rendered in the import preview: its diff kind and its local availability. */
export type ImportRow = {
  name: string
  diffKind: 'added' | 'modified' | 'removed' | 'unchanged'
  health: RuleHealth
  model?: string
  previousModel?: string
  warnings?: WorkerRouteWarningCode[]
}

/**
 * Build the preview view-model from a preview result and the current document (for before→after
 * model text on `~ 变更` rows). Pure so the diff row logic is unit-tested without a DOM.
 */
export function buildImportRows(
  preview: PreviewWorkerRoutesResult | null,
  current: WorkerRoutesDocument | null,
): ImportRow[] {
  if (!preview || !preview.ok && !preview.diff) return []
  const checkByName = new Map((preview.checks ?? []).map((check) => [check.profile, check]))
  const nextDoc = preview.checks ?? []
  const rows: ImportRow[] = []
  const seen = new Set<string>()
  const add = (name: string, diffKind: ImportRow['diffKind'], model?: string) => {
    if (seen.has(name)) return
    seen.add(name)
    const check = checkByName.get(name)
    rows.push({
      name,
      diffKind,
      // A removed row is no longer part of the next document, so the server has no local check
      // for it; showing「将移除」instead of a permanent probing badge keeps the preview honest.
      health: diffKind === 'removed' ? { tone: 'removed', label: '将移除' } : ruleHealth(check, { model }),
      ...(model ? { model } : {}),
      ...(check?.warnings?.length ? { warnings: [...check.warnings] } : {}),
      ...(diffKind === 'modified' && current?.profiles[name]?.model
        ? { previousModel: current.profiles[name]!.model }
        : {}),
    })
  }
  for (const name of preview.diff?.added ?? []) {
    const check = checkByName.get(name)
    add(name, 'added', check?.model)
  }
  for (const name of preview.diff?.modified ?? []) add(name, 'modified', checkByName.get(name)?.model)
  for (const name of preview.diff?.removed ?? []) add(name, 'removed')
  // Keep the itemized list readable even if the server's check list holds more names than the diff.
  for (const check of nextDoc) {
    if (!seen.has(check.profile) && !(preview.diff?.removed ?? []).includes(check.profile)) {
      add(check.profile, 'unchanged', check.model)
    }
  }
  return rows
}

export const IMPORT_FAILURE_TEXT: Record<Exclude<ImportBlockReason, null>, string> = {
  syntax: 'JSON 语法或结构无效，请修正后再试。',
  preview_failed: '预检未通过，无法导入。',
  read_only: '当前配置只读（损坏或未知高版本），禁止覆盖。',
  conflict: '配置已在外部更新，请返回刷新后再导入。',
  issues: '配置存在校验问题，请修正后再试。',
  missing: '存在本机确认无效（确认缺失）的规则，导入已阻断。',
  unverified: '本机探测暂不可信，存在未验证的规则，请稍后重试或刷新探测。',
}

export type WorkerRoutesFailureStage = 'read' | 'save' | 'preview' | 'import-save'
const FAILURE_SUMMARIES: Record<WorkerRoutesFailureStage, string> = {
  read: '读取 Worker 路由配置失败，请稍后重试。',
  save: '保存失败，草稿已保留，请稍后重试。',
  preview: '预检失败，请稍后重试。',
  'import-save': '导入保存失败，请稍后重试。',
}

/** Prefer the real failure message; empty failures fall back to the stage's fixed Chinese summary. */
export function failureSummaryText(stage: WorkerRoutesFailureStage, failure?: unknown): string {
  const raw =
    failure instanceof Error
      ? failure.message
      : typeof failure === 'string'
        ? failure
        : failure == null
          ? ''
          : String(failure)
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : FAILURE_SUMMARIES[stage]
}

/* ---------------------------------------------------------------- DOM mount */

function healthClass(tone: RuleHealthTone): string {
  return `tf-wr-health--${tone}`
}

type RuleDraft = {
  name: string
  agent: string
  model: string
  effort: string
}

export function mountWorkerRoutesPanel(root: HTMLElement, opts: WorkerRoutesPanelOptions): WorkerRoutesPanel {
  const request = opts.request
  let disposed = false
  let mode: 'list' | 'import' | 'export' = 'list'

  // Canonical server state.
  let storedDocument: WorkerRoutesDocument | null = null
  let revision = 'absent'
  let source: 'file' | 'virtual-default' = 'virtual-default'
  let warnings: WorkerRouteWarning[] = []
  let probeWarnings: WorkerRouteWarning[] = []
  /** Optional workspace selector for model probing (empty string means unscoped). */
  let worktreeScope = ''

  // Local editable state.
  let rules: RuleDraft[] = []
  let baselineSignature = ''
  let error: string | null = null
  let notice: string | null = null
  let saving = false
  let loading = true
  let conflictNeedsRefresh = false

  // Async probe state.
  let agents: RouteAgentView[] = []
  let agentProbe: WorkerRoutesProbeState | null = null
  let probing = true
  const modelsByAgent = new Map<string, { models: RouteModelView[]; probe: WorkerRoutesProbeState }>()
  const healthByRule = new Map<string, WorkerRouteListItem>()
  // A monotonic batch id invalidates every in-flight response when a newer probe begins; per-agent
  // guards invalidate a single agent's model response when that agent is re-queried.
  let probeSeq = 0
  const modelGuards = new Map<string, LatestGuard>()

  // Import state.
  let importText = ''
  let importTab: 'file' | 'paste' = 'paste'
  let importSyntaxError: string | null = null
  let importPreview: PreviewWorkerRoutesResult | null = null
  let importPreviewToken: PreviewGuardToken | null = null
  let importBusy = false
  let importSaving = false
  let importFileName = ''
  const previewGuard = createPreviewGuard()

  // Export state.
  let exportText = ''
  let exportNotice: string | null = null

  const signatureOf = (list: RuleDraft[]): string =>
    list.map((rule) => `${rule.name}\u0000${rule.agent}\u0000${rule.model}\u0000${rule.effort}`).join('\u0001')

  const toDrafts = (doc: WorkerRoutesDocument | null): RuleDraft[] => {
    if (!doc) return []
    return orderProfileNames(Object.keys(doc.profiles)).map((name) => {
      const profile = doc.profiles[name] ?? { agent: '' }
      return {
        name,
        agent: profile.agent ?? '',
        model: profile.model ?? '',
        effort: profile.effort ?? '',
      }
    })
  }

  const hasUnsavedDraft = (): boolean => signatureOf(rules) !== baselineSignature

  function modelsFor(agent: string): RouteModelView[] {
    return modelsByAgent.get(agent)?.models ?? []
  }
  function effortOptionsFor(agent: string, model: string): RouteEffortOption[] {
    const view = modelsFor(agent).find((entry) => entry.id === model)
    return view && view.effortsKnown ? view.efforts : []
  }
  function effortsFor(agent: string, model: string): string[] {
    return effortOptionsFor(agent, model).map((option) => option.value)
  }
  function allWarnings(): WorkerRouteWarning[] {
    const out: WorkerRouteWarning[] = []
    const seen = new Set<string>()
    for (const entry of [...warnings, ...probeWarnings]) {
      const key = `${entry.code}\u0000${entry.message}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(entry)
    }
    return out
  }
  function modelVisible(agent: string, model: string): boolean {
    if (model === '') return true
    return modelsFor(agent).some((entry) => entry.id === model)
  }
  function workspaceDiffersFor(agent: string): boolean {
    return modelsByAgent.get(agent)?.probe.modelsDifferByWorkspace === true
  }

  function healthFor(rule: RuleDraft): RuleHealth {
    const check = healthByRule.get(rule.name)
    return ruleHealth(check, {
      workspaceDiffer: workspaceDiffersFor(rule.agent),
      model: rule.model,
      modelVisible: modelVisible(rule.agent, rule.model),
    })
  }

  function agentOptionsHtml(current: string): string {
    const rows = agents.map((agent) => ({ id: agent.id, label: agent.name && agent.name !== agent.id ? `${agent.name} (${agent.id})` : agent.id }))
    if (current && !rows.some((row) => row.id === current)) rows.unshift({ id: current, label: `${current}（未探测到）` })
    const options = rows.map(
      (row) => `<option value="${escapeHtml(row.id)}"${row.id === current ? ' selected' : ''}>${escapeHtml(row.label)}</option>`,
    )
    if (!rows.some((row) => row.id === '')) options.unshift('<option value="" disabled>选择 Agent</option>')
    return options.join('')
  }

  function modelOptionsHtml(rule: RuleDraft): string {
    const list = modelsFor(rule.agent)
    const parts = [`<option value=""${rule.model === '' ? ' selected' : ''}>跟随 Agent 默认</option>`]
    let known = false
    for (const model of list) {
      const label = model.name && model.name !== model.id ? `${model.name} (${model.id})` : model.id
      if (model.id === rule.model) known = true
      parts.push(`<option value="${escapeHtml(model.id)}"${model.id === rule.model ? ' selected' : ''}>${escapeHtml(label)}</option>`)
    }
    if (rule.model !== '' && !known) {
      parts.push(`<option value="${escapeHtml(rule.model)}" selected>${escapeHtml(rule.model)}（未验证）</option>`)
    }
    return parts.join('')
  }

  function effortOptionsHtml(rule: RuleDraft): string {
    const parts = [`<option value=""${rule.effort === '' ? ' selected' : ''}>默认</option>`]
    const efforts = effortOptionsFor(rule.agent, rule.model)
    let known = false
    for (const option of efforts) {
      const value = option.value
      const label = option.label && option.label.trim() !== '' ? option.label : value
      if (value === rule.effort) known = true
      parts.push(`<option value="${escapeHtml(value)}"${value === rule.effort ? ' selected' : ''}>${escapeHtml(label)}</option>`)
    }
    if (rule.effort !== '' && !known) {
      parts.push(`<option value="${escapeHtml(rule.effort)}" selected>${escapeHtml(rule.effort)}</option>`)
    }
    return parts.join('')
  }

  function ruleCardHtml(rule: RuleDraft, index: number): string {
    const isDefault = isDefaultProfile(rule.name)
    const health = healthFor(rule)
    const reason = effortDisabledReason(rule.model)
    const modelHint = rule.model ? `<div class="tf-wr-rule__model-id tf-mono-sm" title="${escapeHtml(rule.model)}">${escapeHtml(rule.model)}</div>` : ''
    const nameHtml = isDefault
      ? `<span class="tf-wr-rule__name tf-mono-md">default</span>
         <span class="tf-wr-rule__lock">默认兜底 · 不可删除</span>`
      : `<input class="tf-wr-rule__name-input tf-mono-md" type="text" data-field="name" value="${escapeHtml(rule.name)}" aria-label="Profile 名称" spellcheck="false" autocomplete="off" />`
    return `<article class="tf-wr-rule" data-rule-index="${index}">
      <div class="tf-wr-rule__head">
        <div class="tf-wr-rule__name-wrap">${nameHtml}</div>
        <div class="tf-wr-rule__actions">
          <span class="tf-wr-health ${healthClass(health.tone)}" data-role="rule-health">${escapeHtml(health.label)}</span>
          ${isDefault ? '' : `<button class="tf-icon-btn" type="button" data-role="rule-delete" title="删除该 Profile" aria-label="删除 ${escapeHtml(rule.name)}">${icon('trash', 14)}</button>`}
        </div>
      </div>
      <div class="tf-wr-rule__fields">
        <label class="tf-wr-field">
          <span class="tf-wr-field__label">Agent</span>
          <span class="tf-select-wrap"><select class="tf-select" data-field="agent">${agentOptionsHtml(rule.agent)}</select><span class="tf-select-wrap__chevron">${icon('chevron-down', 14)}</span></span>
        </label>
        <label class="tf-wr-field">
          <span class="tf-wr-field__label">Model</span>
          <span class="tf-select-wrap"><select class="tf-select" data-field="model">${modelOptionsHtml(rule)}</select><span class="tf-select-wrap__chevron">${icon('chevron-down', 14)}</span></span>
          ${modelHint}
        </label>
        <label class="tf-wr-field">
          <span class="tf-wr-field__label">思考强度</span>
          <span class="tf-select-wrap"><select class="tf-select" data-field="effort"${reason ? ' disabled' : ''}>${effortOptionsHtml(rule)}</select><span class="tf-select-wrap__chevron">${icon('chevron-down', 14)}</span></span>
          ${reason ? `<span class="tf-wr-field__hint">${escapeHtml(reason)}</span>` : ''}
        </label>
      </div>
      ${(healthByRule.get(rule.name)?.warnings ?? []).length > 0
        ? `<div class="tf-wr-field__hint" data-role="rule-warnings">${(healthByRule.get(rule.name)?.warnings ?? []).map((code) => `<div>${escapeHtml(warningText({ code }))}</div>`).join('')}</div>`
        : ''}
    </article>`
  }

  function toolbarHtml(): string {
    const noun = probing ? '正在探测本机 Agent…' : `已探测 ${agents.length} 个 Agent`
    const dotTone = probing ? 'tf-dot--working tf-pulse' : agentProbe && agentProbe.stale ? 'tf-dot--warning' : 'tf-dot--success'
    return `<div class="tf-wr__toolbar">
      <div class="tf-wr__toolbar-row tf-wr__toolbar-row--top">
        <div class="tf-wr__toolbar-left">
          <span class="tf-wr__probe"><span class="tf-dot ${dotTone}"></span>${escapeHtml(noun)}</span>
          <button class="tf-icon-btn tf-icon-btn--outline tf-icon-btn--28" type="button" data-role="refresh-probe" title="刷新探测" aria-label="刷新探测"${probing ? ' disabled' : ''}>${icon('refresh', 15, probing ? 'tf-spin' : '')}</button>
        </div>
        <div class="tf-wr__toolbar-right">
          <button class="tf-primary-btn tf-wr__btn" type="button" data-role="add-rule">+ 新增规则</button>
        </div>
      </div>
      <div class="tf-wr__toolbar-row tf-wr__toolbar-row--bottom">
        <button class="tf-secondary-btn tf-wr__btn" type="button" data-role="open-import">导入 JSON</button>
        <button class="tf-secondary-btn tf-wr__btn" type="button" data-role="open-export">导出 JSON</button>
        <label class="tf-wr-field tf-wr__scope" style="display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 140px">
          <span class="tf-wr-field__label" style="white-space:nowrap">工作区作用域</span>
          <input class="tf-select" type="text" data-role="worktree-scope" value="${escapeHtml(worktreeScope)}" placeholder="可选，如 current" aria-label="工作区作用域" spellcheck="false" autocomplete="off" style="min-width:0;flex:1 1 auto" />
        </label>
      </div>
    </div>`
  }

  function listFootHtml(): string {
    const dirty = hasUnsavedDraft()
    const status = error
      ? `<span class="tf-wr__foot-error" role="alert">${escapeHtml(error)}</span>`
      : notice
        ? `<span class="tf-wr__foot-note" role="status">${escapeHtml(notice)}</span>`
        : conflictNeedsRefresh
          ? `<span class="tf-wr__foot-error">外部已更新，请刷新比对</span>`
          : `<span class="tf-wr__foot-note">${dirty ? '草稿尚未保存' : source === 'virtual-default' ? '首次配置，保存后写入正本' : '配置已是最新'}</span>`
    const refresh = conflictNeedsRefresh
      ? `<button class="tf-secondary-btn" type="button" data-role="reload">刷新比对</button>`
      : ''
    return `<div class="tf-wr__foot">
      ${status}
      <div class="tf-wr__foot-actions">
        ${refresh}
        <button class="tf-ghost-btn" type="button" data-role="reset"${dirty ? '' : ' disabled'}>重置</button>
        <button class="tf-primary-btn" type="button" data-role="save"${saving || !dirty ? ' disabled' : ''}>${saving ? '保存中…' : '保存配置'}</button>
      </div>
    </div>`
  }

  function listHtml(): string {
    const cards = rules.map((rule, index) => ruleCardHtml(rule, index)).join('')
    const visibleWarnings = allWarnings()
    const warn = visibleWarnings.length
      ? `<div class="tf-wr__warnings" role="status">${visibleWarnings.map((entry) => `<div class="tf-wr__warning">${escapeHtml(warningText(entry))}</div>`).join('')}</div>`
      : ''
    return `<div class="tf-wr" data-mode="list">
      ${toolbarHtml()}
      <div class="tf-wr__list tf-scroll" data-role="rule-list">
        ${error ? `<div class="tf-wr__banner tf-wr__banner--error" role="alert">${icon('warning', 14)}<span>${escapeHtml(error)}</span></div>` : ''}
        ${warn}
        ${cards || `<div class="tf-wr__empty">暂无规则。<button class="tf-wr__link" type="button" data-role="add-rule">新增第一条规则</button></div>`}
      </div>
      ${listFootHtml()}
    </div>`
  }

  function importRowsHtml(): string {
    const rows = buildImportRows(importPreview, storedDocument)
    if (rows.length === 0) return ''
    return rows
      .map((row) => {
        const diffLabel =
          row.diffKind === 'added' ? '+ 新增' : row.diffKind === 'modified' ? '~ 变更' : row.diffKind === 'removed' ? '- 删除' : '未变更'
        const diffClass = `tf-wr-diff tf-wr-diff--${row.diffKind}`
        const modelText =
          row.diffKind === 'modified' && row.previousModel
            ? `${row.previousModel} → ${row.model ?? ''}`
            : row.diffKind === 'removed'
              ? '将从配置中移除'
              : row.model ?? ''
        const rowWarnings = row.warnings ?? []
        const blockingWarnings = rowWarnings.filter((code) => !GENTLE_WARNING_CODES.includes(code))
        const gentleWarnings = rowWarnings.filter((code) => GENTLE_WARNING_CODES.includes(code))
        return `<div class="tf-wr-check ${row.diffKind === 'removed' ? 'is-removed' : ''}">
          <div class="tf-wr-check__head">
            <span class="${diffClass}">${diffLabel}</span>
            <span class="tf-wr-check__name tf-mono-md">${escapeHtml(row.name)}</span>
            <span class="tf-wr-health ${healthClass(row.health.tone)}">${escapeHtml(row.health.label)}</span>
          </div>
          ${modelText ? `<div class="tf-wr-check__model ${row.diffKind === 'removed' ? 'is-struck' : 'tf-mono-sm'}">${escapeHtml(modelText)}</div>` : ''}
          ${row.health.tone === 'missing' ? `<div class="tf-wr-check__block">${icon('warning', 14)}<span>本机未找到目标 Agent 或模型，无法导入</span></div>` : ''}
          ${blockingWarnings.length > 0 ? `<div class="tf-wr-check__block">${icon('warning', 14)}<span>${escapeHtml(blockingWarnings.map((code) => warningText({ code })).join(' '))}</span></div>` : ''}
          ${gentleWarnings.length > 0 ? `<div class="tf-wr-field__hint" data-role="import-gentle-warning" style="display:flex;align-items:flex-start;gap:6px;padding:6px 8px;border-radius:var(--tf-r-sm);background:var(--tf-lane);color:var(--tf-text-secondary)">${icon('warning', 14)}<span>${escapeHtml(gentleWarnings.map((code) => warningText({ code })).join(' '))}</span></div>` : ''}
        </div>`
      })
      .join('')
  }

  function importHtml(): string {
    const counts = diffCounts(importPreview?.diff)
    const blocker = importConfirmBlocker(importPreview, importSyntaxError)
    const syntax = importSyntaxError
      ? `<span class="tf-wr-health tf-wr-health--missing">JSON 语法无效</span>`
      : importPreview
        ? `<span class="tf-wr-health tf-wr-health--ok">JSON 语法有效</span>`
        : ''
    const ruleCount = importPreview ? (importPreview.checks?.length ?? 0) : 0
    const issues = importPreview?.issues ?? []
    const issuesHtml =
      issues.length > 0
        ? `<div class="tf-wr__banner tf-wr__banner--error" role="alert" data-role="import-issues">${icon('warning', 14)}<span>${escapeHtml(issues.map((issue) => issueText(issue)).join(' '))}</span></div>`
        : ''
    const footerError =
      blocker && importText.trim() !== '' && (blocker !== 'preview_failed' || importPreview !== null)
        ? `<div class="tf-wr__banner tf-wr__banner--error" role="alert">${icon('warning', 14)}<span>${escapeHtml(IMPORT_FAILURE_TEXT[blocker])}</span></div>`
        : ''
    const disabled = blocker !== null || importBusy
    return `<div class="tf-wr" data-mode="import">
      <div class="tf-wr__subhead">
        <button class="tf-wr__back" type="button" data-role="import-cancel">← 返回 Worker 路由</button>
        <h3 class="tf-wr__subtitle">导入路由配置</h3>
      </div>
      <div class="tf-wr__scroll tf-scroll">
        <div class="tf-wr__tabs" role="tablist" aria-label="导入方式">
          <button class="tf-wr__tab${importTab === 'file' ? ' is-active' : ''}" type="button" role="tab" aria-selected="${importTab === 'file'}" data-role="import-tab-file">选择 JSON 文件</button>
          <button class="tf-wr__tab${importTab === 'paste' ? ' is-active' : ''}" type="button" role="tab" aria-selected="${importTab === 'paste'}" data-role="import-tab-paste">直接粘贴 JSON</button>
        </div>
        ${importTab === 'file'
          ? `<div class="tf-wr__filepick">
              <input class="tf-sr-only" type="file" accept="application/json,.json" data-role="import-file-input" id="tf-wr-import-file" />
              <label class="tf-secondary-btn" for="tf-wr-import-file">选择文件…</label>
              <span class="tf-wr__filename">${escapeHtml(importFileName || '未选择文件')}</span>
            </div>`
          : ''}
        <textarea class="tf-wr__json tf-mono-sm tf-scroll" data-role="import-text" rows="6" spellcheck="false"${importSaving ? ' readonly' : ''} placeholder='{ "default": { "agent": "example" } }'>${escapeHtml(importText)}</textarea>
        <div class="tf-wr__jsonmeta">${syntax}<span class="tf-mono-sm">${ruleCount} 条路由规则</span></div>
        ${
          importPreview
            ? `<div class="tf-wr__diffs">
                <span class="tf-wr-diff tf-wr-diff--added">+${counts.added} 新增</span>
                <span class="tf-wr-diff tf-wr-diff--modified">~${counts.modified} 变更</span>
                <span class="tf-wr-diff tf-wr-diff--removed">-${counts.removed} 删除</span>
                ${blocker === 'missing' ? `<span class="tf-wr-diff tf-wr-diff--blocked">${escapeHtml(IMPORT_FAILURE_TEXT.missing)}</span>` : ''}
              </div>`
            : ''
        }
        ${issuesHtml}
        <div class="tf-wr__checks" data-role="import-checks">${importRowsHtml()}</div>
      </div>
      <div class="tf-wr__foot">
        ${error ? `<div class="tf-wr__banner tf-wr__banner--error" role="alert">${icon('warning', 14)}<span>${escapeHtml(error)}</span></div>` : ''}
        ${notice ? `<div class="tf-wr__foot-note" role="status">${escapeHtml(notice)}</div>` : ''}
        ${footerError}
        <div class="tf-wr__foot-actions">
          <button class="tf-secondary-btn" type="button" data-role="import-cancel">取消</button>
          <button class="tf-primary-btn" type="button" data-role="import-confirm"${disabled ? ' disabled' : ''}>${importBusy ? '处理中…' : '确认替换并保存'}</button>
        </div>
      </div>
    </div>`
  }

  function exportHtml(): string {
    return `<div class="tf-wr" data-mode="export">
      <div class="tf-wr__subhead">
        <button class="tf-wr__back" type="button" data-role="export-back">← 返回 Worker 路由</button>
        <h3 class="tf-wr__subtitle">导出路由配置</h3>
      </div>
      <div class="tf-wr__scroll tf-scroll">
        <div class="tf-wr__banner tf-wr__banner--info">${icon('warning', 14)}<span>${escapeHtml(WORKER_ROUTES_PRIVACY_NOTICE)}</span></div>
        <textarea class="tf-wr__json tf-mono-sm tf-scroll" data-role="export-text" rows="14" readonly spellcheck="false">${escapeHtml(exportText)}</textarea>
        ${exportNotice ? `<div class="tf-wr__foot-note" role="status">${escapeHtml(exportNotice)}</div>` : ''}
      </div>
      <div class="tf-wr__foot">
        <div class="tf-wr__foot-note">仅导出纯净 v1 正本。</div>
        <div class="tf-wr__foot-actions">
          <button class="tf-secondary-btn" type="button" data-role="export-save-file">保存文件</button>
          <button class="tf-primary-btn" type="button" data-role="export-copy">复制 JSON</button>
        </div>
      </div>
    </div>`
  }

  function render(): void {
    if (disposed) return
    if (mode === 'import') root.innerHTML = importHtml()
    else if (mode === 'export') root.innerHTML = exportHtml()
    else root.innerHTML = listHtml()
  }

  /* ------------------------------------------------------------ loading */

  async function loadCanonical(): Promise<void> {
    loading = true
    error = null
    try {
      const got = await request<GetWorkerRoutesResult>('taskflow.getWorkerRoutes')
      if (disposed) return
      if (!got.ok && !got.document) {
        error = got.warnings && got.warnings.length > 0 ? warningText(got.warnings[0]) : '无法读取 Worker 路由配置。'
      }
      storedDocument = got.document ?? null
      revision = got.revision
      source = got.source
      warnings = got.warnings ?? []
      probeWarnings = []
      rules = toDrafts(storedDocument)
      baselineSignature = signatureOf(rules)
    } catch (failure) {
      if (!disposed) error = failureSummaryText('read', failure)
    } finally {
      loading = false
      render()
    }
  }

  async function loadModels(agent: string, refresh: boolean, batch: number): Promise<void> {
    if (!agent) return
    const guard = modelGuards.get(agent) ?? createLatestGuard()
    modelGuards.set(agent, guard)
    const token = guard.begin()
    try {
      const res = await request<ListRouteModelsResult>('taskflow.listRouteModels', {
        agent,
        ...(worktreeScope ? { worktree: worktreeScope } : {}),
        ...(refresh ? { refresh: true } : {}),
      })
      if (disposed || !guard.isCurrent(token) || batch !== probeSeq) return
      modelsByAgent.set(agent, { models: res.models ?? [], probe: res.probe })
    } catch {
      if (!disposed && guard.isCurrent(token) && batch === probeSeq) {
        modelsByAgent.set(agent, { models: [], probe: { source: 'none', stale: true, error: 'unknown' } })
      }
    }
  }

  async function loadProbe(refresh: boolean): Promise<void> {
    probing = true
    const batch = ++probeSeq
    render()
    try {
      const res = await request<ListRouteAgentsResult>('taskflow.listRouteAgents', refresh ? { refresh: true } : undefined)
      if (disposed || batch !== probeSeq) return
      agents = res.agents ?? []
      agentProbe = res.probe
      const distinct = [...new Set(rules.map((rule) => rule.agent).filter((agent) => agent !== ''))]
      await Promise.all(distinct.map((agent) => loadModels(agent, refresh, batch)))
      if (disposed || batch !== probeSeq) return
      // Per-rule availability (valid/verified) comes from the read-only list RPC.
      const list = await request<{ routes: WorkerRouteListItem[]; warnings?: WorkerRouteWarning[] }>(
        'taskflow.listWorkerRoutes',
        worktreeScope ? { worktree: worktreeScope } : undefined,
      )
      if (disposed || batch !== probeSeq) return
      healthByRule.clear()
      for (const route of list.routes ?? []) healthByRule.set(route.profile, route)
      probeWarnings = Array.isArray(list.warnings) ? list.warnings : []
    } catch {
      // Closed, value-free failure: leave the badges on their last known state.
    } finally {
      if (!disposed && batch === probeSeq) {
        probing = false
        render()
      }
    }
  }

  async function reloadCanonical(): Promise<void> {
    conflictNeedsRefresh = false
    notice = null
    await loadCanonical()
    if (!disposed) void loadProbe(false)
  }

  /* ------------------------------------------------------------ save */

  function currentDocument(): WorkerRoutesDocument {
    const profiles: Record<string, WorkerRouteProfile> = {}
    for (const rule of rules) {
      const name = isDefaultProfile(rule.name) ? DEFAULT_PROFILE_NAME : rule.name.trim()
      const profile: WorkerRouteProfile = { agent: rule.agent }
      if (rule.model !== '') {
        profile.model = rule.model
        if (rule.effort !== '') profile.effort = rule.effort
      }
      profiles[name] = profile
    }
    return { schemaVersion: 1, profiles }
  }

  function clientValidate(doc: WorkerRoutesDocument): string | null {
    const names = Object.keys(doc.profiles)
    if (!names.includes(DEFAULT_PROFILE_NAME)) return '必须保留 default 规则。'
    if (names.some((name) => name.trim() === '')) return 'Profile 名称不能为空。'
    if (new Set(names).size !== names.length) return 'Profile 名称不能重复。'
    if (Object.values(doc.profiles).some((profile) => !profile.agent)) return '每条规则都需要选择一个 Agent。'
    return null
  }

  async function saveDocument(doc: WorkerRoutesDocument): Promise<SaveWorkerRoutesResult | null> {
    const invalid = clientValidate(doc)
    if (invalid) {
      error = invalid
      render()
      return null
    }
    saving = true
    error = null
    notice = null
    render()
    try {
      const preview = await request<PreviewWorkerRoutesResult>('taskflow.previewWorkerRoutes', {
        document: doc,
        expectedRevision: revision,
        ...(worktreeScope ? { worktree: worktreeScope } : {}),
      })
      if (disposed) return null
      const blocker = importConfirmBlocker(preview)
      if (blocker !== null) {
        // A revision mismatch means an external writer moved first: never silently overwrite.
        if (preview.conflict === 'revision_mismatch') {
          conflictNeedsRefresh = true
          error = '配置已在外部更新，草稿已保留。请刷新比对后再保存。'
        } else {
          error = preview.issues && preview.issues.length > 0 ? issueText(preview.issues[0]) : IMPORT_FAILURE_TEXT[blocker]
        }
        return { ok: false, ...(preview.conflict ? { conflict: preview.conflict } : {}) } as SaveWorkerRoutesResult
      }
      const result = await request<SaveWorkerRoutesResult>('taskflow.saveWorkerRoutes', {
        document: doc,
        expectedRevision: revision,
        previewRevision: preview.revision,
        previewDigest: preview.digest,
        ...(worktreeScope ? { worktree: worktreeScope } : {}),
      })
      if (disposed) return result
      const outcome = describeSaveResult(result)
      if (outcome.kind === 'saved') {
        if (typeof result.revision === 'string') revision = result.revision
        storedDocument = doc
        rules = toDrafts(doc)
        baselineSignature = signatureOf(rules)
        notice = outcome.message
        conflictNeedsRefresh = false
        opts.onSaved?.(revision)
        void loadProbe(false)
      } else if (outcome.kind === 'conflict') {
        conflictNeedsRefresh = true
        error = outcome.message
      } else {
        error = outcome.message
      }
      return result
    } catch (failure) {
      if (!disposed) error = failureSummaryText('save', failure)
      return null
    } finally {
      if (!disposed) {
        saving = false
        render()
      }
    }
  }

  /* ------------------------------------------------------------ import */

  async function runPreview(): Promise<void> {
    if (disposed || importSaving) return
    // A direct preview (e.g. file pick) supersedes any debounced timer still pending.
    clearScheduledPreview()
    // Bind this request to the current input and advance the generation; a late response is only
    // committed if both still match (otherwise it belongs to an older input and is discarded).
    const input = importText
    const token = previewGuard.start(input)
    importSyntaxError = null
    importPreview = null
    importPreviewToken = null
    const parsed = parseImportJson(input)
    if (!parsed.ok) {
      importSyntaxError = parsed.error
      importBusy = false
      render()
      return
    }
    importBusy = true
    render()
    try {
      const preview = await request<PreviewWorkerRoutesResult>('taskflow.previewWorkerRoutes', {
        document: parsed.document,
        expectedRevision: revision,
        ...(worktreeScope ? { worktree: worktreeScope } : {}),
      })
      if (disposed || !previewGuard.isCurrent(token, importText)) return
      importPreview = preview
      importPreviewToken = token
    } catch (failure) {
      if (disposed || !previewGuard.isCurrent(token, importText)) return
      importSyntaxError = failureSummaryText('preview', failure)
    } finally {
      if (!disposed && previewGuard.isCurrent(token, importText)) {
        importBusy = false
        render()
      }
    }
  }

  async function confirmImport(): Promise<void> {
    if (disposed || importBusy || importSaving) return
    if (!importPreview || !importPreviewToken) return
    if (!canConfirmImport(importPreview, importSyntaxError)) return
    const inputAtSave = importText
    // The confirmed preview must still correspond to the exact input and preview generation.
    if (!previewGuard.isCurrent(importPreviewToken, inputAtSave)) return
    const parsed = parseImportJson(inputAtSave)
    if (!parsed.ok) return
    const confirmedPreview = importPreview
    const previewTokenAtSave = importPreviewToken
    importSaving = true
    importBusy = true
    render()
    try {
      const result = await request<SaveWorkerRoutesResult>('taskflow.saveWorkerRoutes', {
        document: parsed.document,
        expectedRevision: confirmedPreview.revision,
        previewRevision: confirmedPreview.revision,
        previewDigest: confirmedPreview.digest,
        ...(worktreeScope ? { worktree: worktreeScope } : {}),
      })
      if (disposed) return
      // Bind the result to the input snapshot and preview generation captured before the save. If
      // the text changed while the save was in flight, the result is stale for the current input.
      const inputUnchanged = importText === inputAtSave && previewGuard.isCurrent(previewTokenAtSave, importText)
      const outcome = describeSaveResult(result)
      if (outcome.kind === 'saved') {
        if (typeof result.revision === 'string') revision = result.revision
        if (inputUnchanged) {
          mode = 'list'
          notice = '已导入并保存 Worker 路由。'
          importText = ''
          importPreview = null
          importPreviewToken = null
          importSyntaxError = null
        } else {
          // The persisted document is the snapshot from save start; never wipe newer input.
          importPreview = null
          importPreviewToken = null
          notice = '已保存开始保存时的内容；保存期间输入已变更，当前输入尚未保存，请重新预检。'
        }
        await loadCanonical()
        void loadProbe(false)
        opts.onSaved?.(revision)
        if (!inputUnchanged && !disposed) schedulePreview()
        return
      }
      error = outcome.message
      if (outcome.kind === 'conflict') conflictNeedsRefresh = true
      if (!inputUnchanged) {
        importPreview = null
        importPreviewToken = null
        schedulePreview()
      }
    } catch (failure) {
      if (!disposed) {
        error = failureSummaryText('import-save', failure)
        if (importText !== inputAtSave) {
          importPreview = null
          importPreviewToken = null
          schedulePreview()
        }
      }
    } finally {
      if (!disposed) {
        importSaving = false
        importBusy = false
        render()
      }
    }
  }

  /* ------------------------------------------------------------ export */

  function openExport(): void {
    mode = 'export'
    exportNotice = null
    const doc = storedDocument ?? currentDocument()
    exportText = exportDocumentJson(doc)
    render()
  }

  function saveExportFile(): void {
    try {
      const blob = new Blob([exportText], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'worker-routes.json'
      link.rel = 'noopener'
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      exportNotice = '已开始下载 worker-routes.json。'
    } catch {
      exportNotice = '保存文件不可用，请在下方的文本框中手动全选复制。'
    }
    render()
  }

  async function copyExport(): Promise<void> {
    const ok = await copyTextSafe(exportText)
    exportNotice = ok ? '已复制完整 JSON 到剪贴板。' : '复制不可用，请在下方的文本框中手动全选复制。'
    render()
  }

  async function copyTextSafe(text: string): Promise<boolean> {
    try {
      const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
      if (clipboard && typeof clipboard.writeText === 'function') {
        await clipboard.writeText(text)
        return true
      }
    } catch {
      // fall through to textarea fallback
    }
    return legacyCopySafe(text)
  }

  function legacyCopySafe(text: string): boolean {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return false
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    document.body.appendChild(area)
    try {
      area.focus()
      area.select()
      return typeof document.execCommand === 'function' && document.execCommand('copy')
    } catch {
      return false
    } finally {
      area.remove()
    }
  }

  /* ------------------------------------------------------------ events */

  function ruleAt(target: HTMLElement): { index: number; rule: RuleDraft } | null {
    const article = target.closest<HTMLElement>('[data-rule-index]')
    if (!article) return null
    const index = Number(article.dataset.ruleIndex)
    const rule = rules[index]
    return rule ? { index, rule } : null
  }

  function onInput(event: Event): void {
    const target = event.target as HTMLInputElement | HTMLTextAreaElement | null
    const field = target?.dataset?.field
    if (field === 'name') {
      const located = target ? ruleAt(target) : null
      if (located) located.rule.name = target!.value
      return
    }
    if (mode !== 'import') return
    if (target?.dataset?.role !== 'import-text') return
    importText = target.value
    // Any edit advances the generation so an in-flight preview for older input can never land.
    previewGuard.bump()
    // During an import save, keep collecting the typed text (the save result is invalidated by the
    // snapshot check) but do not start a competing preview until the save settles.
    if (importSaving) return
    // Live re-preview is debounced by the person's typing; cheap enough to re-run on input settle.
    schedulePreview()
  }

  let previewTimer: ReturnType<typeof setTimeout> | null = null
  let previewTimerSeq = 0
  function clearScheduledPreview(): void {
    // Bump the timer generation too, so even a callback that somehow fires cannot start a preview.
    previewTimerSeq += 1
    if (previewTimer) {
      clearTimeout(previewTimer)
      previewTimer = null
    }
  }
  function schedulePreview(): void {
    clearScheduledPreview()
    const seq = previewTimerSeq
    previewTimer = setTimeout(() => {
      previewTimer = null
      if (disposed || mode !== 'import' || importSaving || seq !== previewTimerSeq) return
      void runPreview()
    }, 350)
  }

  function onChange(event: Event): void {
    const target = event.target as HTMLSelectElement | HTMLInputElement | null
    if (target?.dataset?.role === 'worktree-scope') {
      const raw = target.value
      if (raw === '') {
        worktreeScope = ''
        error = null
        modelsByAgent.clear()
        healthByRule.clear()
        probeWarnings = []
        render()
        void loadProbe(false)
        return
      }
      if (validateWorkerRouteWorktree(raw) !== null) {
        error = '工作区作用域不合法：不能为空、不能有首尾空白或控制字符，且不能以 - 开头。'
        render()
        return
      }
      worktreeScope = raw
      error = null
      modelsByAgent.clear()
      healthByRule.clear()
      probeWarnings = []
      render()
      void loadProbe(false)
      return
    }
    const field = target?.dataset?.field
    if (!field) return
    const located = ruleAt(target as HTMLElement)
    if (!located) return
    const { rule } = located
    if (field === 'agent') {
      const cleared = applyAgentChange(target!.value)
      rule.agent = cleared.agent
      rule.model = cleared.model
      rule.effort = cleared.effort
      const guard = modelGuards.get(rule.agent) ?? createLatestGuard()
      modelGuards.set(rule.agent, guard)
      if (!modelsByAgent.has(rule.agent)) void loadModels(rule.agent, false, probeSeq)
    } else if (field === 'model') {
      const allowed = effortsFor(rule.agent, target!.value)
      const changed = applyModelChange(target!.value, rule.effort, allowed)
      rule.model = changed.model
      rule.effort = changed.effort
    } else if (field === 'effort') {
      rule.effort = target!.value
    } else if (field === 'name') {
      // Renaming a custom profile: keep position, just update the name.
      rule.name = target!.value
    }
    render()
  }

  function onClick(event: Event): void {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-role]')
    const role = target?.dataset.role
    if (!role) return
    if (role === 'add-rule') {
      const name = uniqueName('new_profile')
      rules.push({ name, agent: agents[0]?.id ?? '', model: '', effort: '' })
      render()
      const input = root.querySelector<HTMLInputElement>(`[data-rule-index="${rules.length - 1}"] [data-field="name"]`)
      input?.focus()
    } else if (role === 'rule-delete') {
      const located = ruleAt(target as HTMLElement)
      if (located && canDeleteProfile(located.rule.name)) {
        rules.splice(located.index, 1)
        render()
      }
    } else if (role === 'refresh-probe') {
      void loadProbe(true)
    } else if (role === 'reload') {
      void reloadCanonical()
    } else if (role === 'reset') {
      rules = toDrafts(storedDocument)
      error = null
      notice = null
      conflictNeedsRefresh = false
      render()
    } else if (role === 'save') {
      void saveDocument(currentDocument())
    } else if (role === 'open-import') {
      if (importSaving) return
      clearScheduledPreview()
      mode = 'import'
      importText = ''
      importPreview = null
      importPreviewToken = null
      importSyntaxError = null
      importFileName = ''
      importTab = 'paste'
      importBusy = false
      previewGuard.bump()
      render()
    } else if (role === 'import-cancel') {
      if (importSaving) return
      clearScheduledPreview()
      // Cancel performs no write: drop the preview and return to the list untouched.
      mode = 'list'
      importPreview = null
      importPreviewToken = null
      importSyntaxError = null
      importBusy = false
      previewGuard.bump()
      render()
    } else if (role === 'import-confirm') {
      void confirmImport()
    } else if (role === 'import-tab-file') {
      importTab = 'file'
      render()
    } else if (role === 'import-tab-paste') {
      importTab = 'paste'
      render()
    } else if (role === 'open-export') {
      openExport()
    } else if (role === 'export-back') {
      mode = 'list'
      render()
    } else if (role === 'export-save-file') {
      saveExportFile()
    } else if (role === 'export-copy') {
      void copyExport()
    }
  }

  function uniqueName(base: string): string {
    const existing = new Set(rules.map((rule) => rule.name))
    if (!existing.has(base)) return base
    let index = 2
    while (existing.has(`${base}_${index}`)) index += 1
    return `${base}_${index}`
  }

  function onFileChosen(event: Event): void {
    if (importSaving) return
    const input = event.target as HTMLInputElement | null
    const file = input?.files?.[0]
    if (!file) return
    importFileName = file.name || '已选择文件'
    void readImportFile(file).then((text) => {
      if (disposed) return
      if (text === null) {
        importSyntaxError = '无法读取所选文件，请改用粘贴 JSON。'
        importPreview = null
        importPreviewToken = null
        render()
        return
      }
      importText = text
      importTab = 'paste'
      void runPreview()
    })
  }

  root.addEventListener('click', onClick)
  root.addEventListener('change', (event) => {
    const target = event.target as HTMLElement | null
    if (target?.dataset?.role === 'import-file-input') onFileChosen(event)
    else onChange(event)
  })
  root.addEventListener('input', onInput)

  // Boot: show stored rules immediately, then probe asynchronously.
  void loadCanonical().then(() => {
    if (!disposed) void loadProbe(false)
  })
  render()

  return {
    dispose() {
      disposed = true
      clearScheduledPreview()
    },
    reload() {
      void reloadCanonical()
    },
    hasUnsavedDraft,
  }
}

/** Read a picked JSON file as text through the File API; returns null when the picker is unusable. */
export async function readImportFile(file: { name?: string; text?: () => Promise<string> } | null | undefined): Promise<string | null> {
  if (!file || typeof file.text !== 'function') return null
  try {
    return await file.text()
  } catch {
    return null
  }
}
