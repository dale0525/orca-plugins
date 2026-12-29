// Pure chat/decision normalization for the mobile web board: `orca agent read` entries become the
// compact MobileChatEntry list, and owner answers become one deterministic protocol message.
import { containsSensitiveText, redactSensitiveText } from './orca-cli.ts'
import {
  OWNER_ANSWER_MARKER,
  OWNER_ANSWER_PROTOCOL_MARKER,
  type MobileChatEntry,
  type MobileDecisionItem,
  type MobileDecisionItemQuestion,
  type MobileDecisionOption,
  type MobileDecisionQuestion,
  type MobileStoredDecision,
  type MobileToolPill,
  type RawItem,
  type RawItemQuestion,
  type StoredDecision,
} from './protocol.ts'

/** Escape C0/C1 control characters and line separators so user prose cannot forge protocol lines. */
const APPROVAL_ID_PATTERN = /^[A-Za-z0-9._:@-]{1,200}$/
const DENY_REASON_MAX_CHARS = 1000

/** Validate an opaque approval id without ever persisting it. */
export function normalizeApprovalId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || !APPROVAL_ID_PATTERN.test(trimmed)) return null
  return trimmed
}

export type ApprovalRecordInspection = {
  approvalId: string | null
  state: 'open' | 'closed' | 'unknown'
  dispatchId: string | null
}

const APPROVAL_RECORD_KINDS = new Set(['approval', 'permission_request'])
const APPROVAL_QUESTION_KINDS = new Set(['question', 'userinput', 'user_input'])
const APPROVAL_DENIED_KINDS = new Set(['denied', 'deny', 'denial', 'rejected', 'reject'])
const APPROVAL_OPEN_STATES = new Set(['open', 'pending', 'waiting'])
const APPROVAL_CLOSED_STATES = new Set([
  'answered',
  'expired',
  'closed',
  'resolved',
  'denied',
  'deny',
  'denial',
  'rejected',
  'reject',
  'cancelled',
  'canceled',
  'failed',
  'error',
  'done',
  'completed',
  'settled',
  'stopped',
  'dismissed',
])

function approvalDispatchIdOfRecord(record: Record<string, unknown>): string | null {
  const worker =
    record.worker && typeof record.worker === 'object' && !Array.isArray(record.worker)
      ? (record.worker as Record<string, unknown>)
      : null
  const dispatch =
    record.dispatch && typeof record.dispatch === 'object' && !Array.isArray(record.dispatch)
      ? (record.dispatch as Record<string, unknown>)
      : null
  for (const candidate of [record.dispatchId, record.dispatch_id, worker?.dispatchId, worker?.dispatch_id, dispatch?.id]) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim()
  }
  return null
}

/**
 * Single strict classifier for structured approval records used by mobile extraction and desktop
 * runtime verification. Closure/denial/non-pending signals always win (including `open` + pending:false);
 * questions and stateless bare approvalIds never count as pending; generic `.id` is never read.
 */
export function inspectApprovalRecord(value: unknown): ApprovalRecordInspection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { approvalId: null, state: 'unknown', dispatchId: null }
  }
  const record = value as Record<string, unknown>
  const kind = String(record.kind ?? record.type ?? '').trim().toLowerCase()
  if (APPROVAL_QUESTION_KINDS.has(kind)) {
    return { approvalId: null, state: 'unknown', dispatchId: null }
  }
  const approvalId = normalizeApprovalId(record.approvalId ?? record.approval_id)
  const dispatchId = approvalDispatchIdOfRecord(record)
  if (APPROVAL_DENIED_KINDS.has(kind)) {
    return { approvalId, state: 'closed', dispatchId }
  }
  if (kind.length > 0 && !APPROVAL_RECORD_KINDS.has(kind)) {
    return { approvalId: null, state: 'unknown', dispatchId: null }
  }
  const states = [record.state, record.status]
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim().toLowerCase())
  const negative =
    record.pending === false ||
    record.resolved === true ||
    record.closed === true ||
    record.denied === true ||
    record.rejected === true ||
    (record.outcome !== undefined && record.outcome !== null)
  const hasClosedState = states.some((state) => APPROVAL_CLOSED_STATES.has(state))
  const hasPositiveState = states.some((state) => APPROVAL_OPEN_STATES.has(state))
  const hasUnknownState = states.some(
    (state) => !APPROVAL_OPEN_STATES.has(state) && !APPROVAL_CLOSED_STATES.has(state),
  )
  if (negative || hasClosedState) return { approvalId, state: 'closed', dispatchId }
  if (hasUnknownState) return { approvalId, state: 'unknown', dispatchId }
  if (hasPositiveState || record.pending === true) return { approvalId, state: 'open', dispatchId }
  return { approvalId, state: 'unknown', dispatchId }
}

export function pendingApprovalIdOfRecord(record: Record<string, unknown>): string | null {
  const inspected = inspectApprovalRecord(record)
  return inspected.state === 'open' ? inspected.approvalId : null
}

/**
 * Extract an approval id ONLY from an explicit, currently pending structured approval record.
 * Free text, arbitrary JSON prose/body fields, historical resolved entries, questions, denied records
 * and stateless bare approvalIds are never accepted. Known structured wrapper objects may carry the
 * pending approval one level down; generic `.id` is never used as an approval id.
 */
export function extractApprovalId(value: unknown, depth = 0, seen?: Set<object>): string | null {
  if (depth > 8 || value === undefined || value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const visited = seen ?? new Set<object>()
  if (visited.has(record)) return null
  visited.add(record)
  const direct = pendingApprovalIdOfRecord(record)
  if (direct) return direct
  for (const key of ['approval', 'pendingApproval', 'approvalRequest', 'permissionRequest']) {
    const nested = record[key]
    if (Array.isArray(nested)) {
      for (const item of nested.slice(0, 20)) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue
        const found = pendingApprovalIdOfRecord(item as Record<string, unknown>)
        if (found) return found
      }
      continue
    }
    if (!nested || typeof nested !== 'object' || Array.isArray(nested)) continue
    const structured = pendingApprovalIdOfRecord(nested as Record<string, unknown>)
    if (structured) return structured
  }
  for (const key of ['observation', 'worker', 'payload', 'result', 'data']) {
    const child = record[key]
    if (!child || typeof child !== 'object') continue
    const found = extractApprovalId(child, depth + 1, visited)
    if (found) return found
  }
  return null
}

export type ApprovalDenyInput = {
  approvalId: string
  reason: string
  dispatchId?: string
}

/** Shared strict validation for desktop RPC and mobile HTTP deny requests. */
export function parseApprovalDenyInput(
  input: unknown,
): { ok: true; value: ApprovalDenyInput } | { ok: false; error: string } {
  const record =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {}
  const approvalId = normalizeApprovalId(record.approvalId ?? record.approval_id)
  if (!approvalId) return { ok: false, error: '权限请求标识无效' }
  let dispatchId: string | undefined
  if (record.dispatchId !== undefined && record.dispatchId !== null && record.dispatchId !== '') {
    if (typeof record.dispatchId !== 'string') return { ok: false, error: 'Worker 标识无效' }
    const trimmed = record.dispatchId.trim()
    if (!/^[A-Za-z0-9._-]{2,160}$/.test(trimmed)) return { ok: false, error: 'Worker 标识无效' }
    dispatchId = trimmed
  }
  if (typeof record.reason !== 'string') return { ok: false, error: '请填写拒绝原因' }
  const reason = record.reason.trim()
  if (reason.length === 0) return { ok: false, error: '请填写拒绝原因' }
  if ([...reason].length > DENY_REASON_MAX_CHARS) {
    return { ok: false, error: `拒绝原因过长（最多 ${DENY_REASON_MAX_CHARS} 字）` }
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(reason)) {
    return { ok: false, error: '拒绝原因包含无效字符' }
  }
  return {
    ok: true,
    value: { approvalId, reason, ...(dispatchId ? { dispatchId } : {}) },
  }
}

export function escapeControlChars(value: string): string {
  return String(value)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/g, (char) => {
      const code = char.charCodeAt(0).toString(16).padStart(4, '0')
      return `\\u${code}`
    })
}

/**
 * Escape Markdown code fences so any user run of 3+ backticks can never close a controlled code block.
 * A run of exactly three keeps the historical form (backtick backtick ZWSP backtick); longer runs are
 * split by a zero-width space between every backtick so no ```` ``` ```` (or longer) ever survives.
 */
export function escapeFences(value: string): string {
  return String(value).replace(/`{3,}/g, (run) =>
    run.length === 3 ? '``\u200b`' : run.split('').join('\u200b'),
  )
}

/** Escape free-text body content: keep line breaks, but neutralize control chars and every fence run. */
function escapeBodyText(value: string): string {
  return escapeFences(escapeControlChars(value))
}

/** Escape a single-line/header field: fold literal CR/LF into spaces so no forged header/list line survives. */
function escapeSingleLine(value: string): string {
  return escapeFences(escapeControlChars(String(value).replace(/\r\n?|\n/g, ' ')))
}

/** Indent continuation lines of an inline body so a user line can never start a forged protocol line. */
function indentContinuation(value: string): string {
  return value.replace(/\n/g, '\n  ')
}

export type OwnerAnswerBlockMode = 'item' | 'decision' | 'batch'
export type OwnerAnswerBlockOptions = { multiDecision?: boolean }

/** The deterministic protocol block appended to an owner-answer message. */
export function buildOwnerAnswerBlock(
  mode: OwnerAnswerBlockMode = 'item',
  options: OwnerAnswerBlockOptions = {},
): string {
  const multiDecision = options.multiDecision === true
  if (mode === 'decision') {
    return [
      OWNER_ANSWER_PROTOCOL_MARKER,
      '本消息是 owner 通过 Task Flow 手机网页版看板提交的确定性拍板答复，请按以下协议处理：',
      '1. 核对下方 decisionId 对应的待确认记录仍为 open；若已处理，不要重复覆盖，先向 owner 说明。',
      '2. 调用 MCP 工具 `taskflow_answer_decision`，传入 decisionId 与 answer（owner 的选项与补充文字），把结论路由回原下游会话。',
      '3. 若看到「选择：自由文字作答（不选预设选项）」，这是 owner 的正式拍板：直接按「答复内容」推进闭环，严禁再反问 owner 补选预设选项。',
      '4. 最终回复必须回显本条 decisionId 的处理结果，不要再次重复询问同一问题，也不要新建重复的待确认卡片。',
    ].join('\n')
  }
  if (mode === 'batch') {
    return [
      OWNER_ANSWER_PROTOCOL_MARKER,
      '本消息是 owner 通过 Task Flow 手机网页版看板提交的确定性批量拍板答复，请按以下协议逐条处理，确保一条不漏：',
      '1. 逐条核对下方 [1/N] 到 [N/N] 清单：每个 itemNumber 与 itemVersion 对应的 Item 仍须为 needs-you 且版本未变化，则按 owner 选择推进并改为 in_progress（若选择结束则按结论关闭）；若已变化或已处理，不要覆盖，逐条向 owner 说明冲突。',
      multiDecision
        ? '2. 清单中每个 decisionId 都逐一调用 MCP 工具 `taskflow_answer_decision`，把结论路由回对应下游会话，不得遗漏任何一条；若条目含 `decisionIds` 列表或逐题标注的 decisionId，则对每一个仍 open 的 decisionId 各调用一次 `taskflow_answer_decision`（传入对应子题答案），已列入 `skippedClosedDecisionIds` 的已提前关闭，直接跳过勿重复关闭。'
        : '2. 清单中每个 decisionId 都逐一调用 MCP 工具 `taskflow_answer_decision`，把结论路由回对应下游会话，不得遗漏任何一条。',
      '3. 若看到「选择：自由文字作答（不选预设选项）」，这是 owner 的正式拍板：直接按「答复内容」推进闭环，严禁再反问 owner 补选预设选项。',
      '4. 最终回复必须逐条回显本批次清单的处理结果（已推进／已路由／冲突），确保一条不漏。',
      '5. 不要再次重复询问同一问题，也不要新建重复的 needs-you Item 或待确认卡片。',
    ].join('\n')
  }
  return [
    OWNER_ANSWER_PROTOCOL_MARKER,
    '本消息是 owner 通过 Task Flow 手机网页版看板提交的确定性拍板答复，请按以下协议处理：',
    '1. 核对下方 itemNumber 与 itemVersion 对应的 Item 仍是 needs-you 且版本未变化；若已变化，不要覆盖，先向 owner 说明冲突。',
    '2. 按 owner 的选项与补充文字推进任务，并把该 Item 从 needs-you 改为 in_progress（若 owner 选择结束则按结论关闭）。',
    '3. 若拍板涉及下游分支，按既有编排流程把结论路由给对应下游 Bot。',
    multiDecision
      ? '4. 若本条包含 decisionId、decisionIds 列表或逐题 decisionId，除推进 Item 外还必须对每一个仍 open 的 decisionId 各调用一次 MCP 工具 `taskflow_answer_decision`（传入对应子题答案），把结论路由回原下游会话并逐条关闭对应待确认记录，不得只推进 Item 或只关闭其中一条；已列入 skippedClosedDecisionIds 的决策已提前关闭，直接跳过勿重关。'
      : '4. 若本条同时包含 decisionId，除推进 Item 外还必须同时调用 MCP 工具 `taskflow_answer_decision`，把结论路由回原下游会话并关闭该待确认记录；不得只推进 Item 而遗漏 decisionId。',
    '5. 若看到「选择：自由文字作答（不选预设选项）」，这是 owner 的正式拍板：直接按「答复内容」推进闭环，严禁再反问 owner 补选预设选项。',
    multiDecision
      ? '6. 最终回复必须回显本条拍板的处理结果（Item 是否已推进、各 decisionId 是否已关闭），不要再次重复询问同一问题，也不要新建重复的 needs-you Item。'
      : '6. 最终回复必须回显本条拍板的处理结果（Item 是否已推进、decisionId 是否已关闭），不要再次重复询问同一问题，也不要新建重复的 needs-you Item。',
  ].join('\n')
}

type OwnerAnswerQuestion = { question?: string; options?: { label: string }[]; multi?: boolean }
type OwnerAnswerAnswer = { questionIndex: number; optionIndexes: number[]; text?: string; decisionId?: string }

/** One target (Item or stored decision) inside a single or batch owner-answer message. */
export type OwnerAnswerEntryInput = {
  itemNumber?: number
  itemVersion?: number
  itemTitle?: string
  decisionId?: string
  decisionIds?: string[]
  skippedClosedDecisionIds?: string[]
  questionDecisionIds?: Array<string | undefined>
  questions?: OwnerAnswerQuestion[]
  answers: OwnerAnswerAnswer[]
}

export type OwnerAnswerInput = {
  chatId?: string
  itemNumber?: number
  itemVersion?: number
  itemTitle?: string
  decisionId?: string
  decisionIds?: string[]
  skippedClosedDecisionIds?: string[]
  questionDecisionIds?: Array<string | undefined>
  questions?: OwnerAnswerQuestion[]
  answers?: OwnerAnswerAnswer[]
  /** Batch mode: when there is more than one entry the message lists every entry in one deterministic body. */
  entries?: OwnerAnswerEntryInput[]
}

type AnswerRender = {
  lines: string[]
  jsonAnswers: { questionIndex: number; optionIndexes: number[]; text?: string; decisionId?: string }[]
}

const normalizeDecisionIdList = (values: unknown): string[] => {
  if (!Array.isArray(values)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (trimmed.length === 0 || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

const trimDecisionId = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined

/** Render one target's per-question answer lines. Pure free text (no option picked) is called out explicitly. */
function renderAnswerLines(
  questions: OwnerAnswerQuestion[],
  answers: OwnerAnswerAnswer[],
  questionDecisionIds?: Array<string | undefined>,
): AnswerRender {
  const lines: string[] = []
  const jsonAnswers: AnswerRender['jsonAnswers'] = []
  answers.forEach((answer, position) => {
    const questionIndex = Number.isInteger(answer?.questionIndex) ? answer.questionIndex : position
    const question = questions[questionIndex]
    const questionText =
      question?.question && question.question.trim().length > 0
        ? escapeSingleLine(question.question.trim())
        : `问题 ${questionIndex + 1}`
    const indexes = Array.isArray(answer?.optionIndexes)
      ? answer.optionIndexes.filter((index) => Number.isInteger(index) && index >= 0)
      : []
    const labels = indexes.map((optionIndex) => {
      const label = question?.options?.[optionIndex]?.label
      return label && label.trim().length > 0
        ? escapeSingleLine(label.trim())
        : `选项 #${optionIndex + 1}`
    })
    const multi = question?.multi === true
    const text =
      typeof answer?.text === 'string' && answer.text.trim().length > 0
        ? escapeBodyText(answer.text.trim())
        : undefined
    const inlineText = text !== undefined ? indentContinuation(text) : undefined
    const rawBoundDecisionId =
      trimDecisionId(answer?.decisionId) ??
      (Array.isArray(questionDecisionIds) ? trimDecisionId(questionDecisionIds[questionIndex]) : undefined)
    const boundDecisionId = rawBoundDecisionId ? escapeSingleLine(rawBoundDecisionId) : undefined
    lines.push(
      `- Q${questionIndex + 1}：${questionText}${multi ? '（多选）' : ''}${
        boundDecisionId !== undefined ? ` [${boundDecisionId}]` : ''
      }`,
    )
    if (indexes.length === 0 && inlineText !== undefined) {
      // Pure free-text answer (no preset option picked): make it an explicit owner decision.
      lines.push('  选择：自由文字作答（不选预设选项）', `  答复内容：${inlineText}`)
    } else {
      lines.push(
        `  选择：${labels.length > 0 ? labels.join('、') : '（未选择选项）'}`,
        ...(inlineText !== undefined ? [`  补充说明：${inlineText}`] : []),
      )
    }
    jsonAnswers.push({
      questionIndex,
      optionIndexes: indexes,
      ...(text !== undefined ? { text } : {}),
      ...(boundDecisionId !== undefined ? { decisionId: boundDecisionId } : {}),
    })
  })
  if (answers.length === 0) lines.push('- （未提供结构化选项）')
  return { lines, jsonAnswers }
}

function escapeChatId(value: string | undefined): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? escapeSingleLine(value.trim()) : undefined
}

type OwnerDecisionMeta = {
  escapedIds: string[]
  skipped: string[]
  legacyDecisionId?: string
  useDecisionIdsHeader: boolean
}

function ownerDecisionMetaOf(input: OwnerAnswerEntryInput): OwnerDecisionMeta {
  // Message headers trust ONLY the validated top-level decisionId/decisionIds supplied by the caller;
  // per-answer decisionIds are never reverse-collected or promoted into a header.
  const rawDecisionIds = normalizeDecisionIdList(input.decisionIds)
  const skipped = normalizeDecisionIdList(input.skippedClosedDecisionIds)
  const legacy = trimDecisionId(input.decisionId)
  const useDecisionIdsHeader = rawDecisionIds.length > 0
  return {
    escapedIds: rawDecisionIds.map(escapeSingleLine),
    skipped: skipped.map(escapeSingleLine),
    ...(legacy !== undefined ? { legacyDecisionId: escapeSingleLine(legacy) } : {}),
    useDecisionIdsHeader,
  }
}

/** Build the deterministic single-target owner-answer message sent to the orchestrator chat. */
function buildOwnerAnswerSingleMessage(input: OwnerAnswerInput): string {
  const rawItemNumber = Number(input.itemNumber)
  const rawItemVersion = Number(input.itemVersion)
  const itemNumber = Number.isFinite(rawItemNumber) ? Math.trunc(rawItemNumber) : 0
  const itemVersion = Number.isFinite(rawItemVersion) ? Math.trunc(rawItemVersion) : 0
  const meta = ownerDecisionMetaOf({
    ...(input.decisionId !== undefined ? { decisionId: input.decisionId } : {}),
    ...(input.decisionIds !== undefined ? { decisionIds: input.decisionIds } : {}),
    ...(input.skippedClosedDecisionIds !== undefined
      ? { skippedClosedDecisionIds: input.skippedClosedDecisionIds }
      : {}),
    ...(input.questionDecisionIds !== undefined ? { questionDecisionIds: input.questionDecisionIds } : {}),
    questions: input.questions,
    answers: input.answers ?? [],
  })
  const hasItem = itemNumber > 0
  const decisionOnly = !hasItem && (meta.useDecisionIdsHeader || meta.legacyDecisionId !== undefined)
  const chatId = escapeChatId(input.chatId)
  const questions: OwnerAnswerQuestion[] = Array.isArray(input.questions) ? input.questions : []
  const answers: OwnerAnswerAnswer[] = Array.isArray(input.answers) ? input.answers : []
  const lines: string[] = [OWNER_ANSWER_MARKER]
  if (decisionOnly) {
    if (meta.useDecisionIdsHeader) {
      lines.push(`decisionIds: ${meta.escapedIds.join(',')}`)
    } else {
      lines.push(`decisionId: ${meta.legacyDecisionId}`)
      lines.push(`decision=${meta.legacyDecisionId}`)
    }
  } else {
    lines.push(`itemNumber: ${itemNumber}`)
    lines.push(`itemVersion: ${itemVersion}`)
    if (meta.useDecisionIdsHeader) {
      lines.push(`decisionIds: ${meta.escapedIds.join(',')}`)
    } else if (meta.legacyDecisionId !== undefined) {
      lines.push(`decisionId: ${meta.legacyDecisionId}`)
    }
  }
  if (input.itemTitle && input.itemTitle.trim().length > 0) {
    lines.push(`itemTitle: ${escapeSingleLine(input.itemTitle.trim())}`)
  }
  if (chatId !== undefined) {
    lines.push(`chatId: ${chatId}`)
  }
  lines.push('', 'owner 拍板结果：')
  const rendered = renderAnswerLines(questions, answers, input.questionDecisionIds)
  lines.push(...rendered.lines)
  if (meta.skipped.length > 0) {
    lines.push(`已提前关闭（无需重复结算）：${meta.skipped.join(', ')}`)
  }
  const payload = meta.useDecisionIdsHeader
    ? {
        ...(decisionOnly ? {} : { itemNumber, itemVersion }),
        decisionIds: meta.escapedIds,
        ...(meta.skipped.length > 0 ? { skippedClosedDecisionIds: meta.skipped } : {}),
        ...(chatId !== undefined ? { chatId } : {}),
        answers: rendered.jsonAnswers,
      }
    : {
        ...(decisionOnly
          ? { decisionId: meta.legacyDecisionId }
          : {
              itemNumber,
              itemVersion,
              ...(meta.legacyDecisionId !== undefined ? { decisionId: meta.legacyDecisionId } : {}),
            }),
        ...(meta.skipped.length > 0 ? { skippedClosedDecisionIds: meta.skipped } : {}),
        ...(chatId !== undefined ? { chatId } : {}),
        answers: rendered.jsonAnswers,
      }
  lines.push(
    '',
    '拍板数据（JSON）：',
    '```json',
    JSON.stringify(payload),
    '```',
    '',
    buildOwnerAnswerBlock(decisionOnly ? 'decision' : 'item', {
      multiDecision: meta.escapedIds.length >= 2 || meta.skipped.length > 0,
    }),
  )
  return `${lines.join('\n')}\n`
}

/** Build the deterministic batch owner-answer message (`entries.length > 1`). */
function buildOwnerAnswerBatchMessage(chatId: string | undefined, entries: OwnerAnswerEntryInput[]): string {
  const total = entries.length
  const lines: string[] = [OWNER_ANSWER_MARKER, `batchCount: ${total}`, 'mode: batch']
  if (chatId !== undefined) lines.push(`chatId: ${chatId}`)
  lines.push('', 'owner 拍板结果：')
  const jsonEntries = entries.map((entry, index) => {
    const rawItemNumber = Number(entry.itemNumber)
    const rawItemVersion = Number(entry.itemVersion)
    const itemNumber = Number.isFinite(rawItemNumber) ? Math.trunc(rawItemNumber) : 0
    const itemVersion = Number.isFinite(rawItemVersion) ? Math.trunc(rawItemVersion) : 0
    const meta = ownerDecisionMetaOf(entry)
    const hasItem = itemNumber > 0
    const decisionOnly = !hasItem && (meta.useDecisionIdsHeader || meta.legacyDecisionId !== undefined)
    const questions: OwnerAnswerQuestion[] = Array.isArray(entry.questions) ? entry.questions : []
    const answers: OwnerAnswerAnswer[] = Array.isArray(entry.answers) ? entry.answers : []
    lines.push(`[${index + 1}/${total}]`)
    if (decisionOnly) {
      if (meta.useDecisionIdsHeader) {
        lines.push(`decisionIds: ${meta.escapedIds.join(',')}`)
      } else {
        lines.push(`decisionId: ${meta.legacyDecisionId}`, `decision=${meta.legacyDecisionId}`)
      }
    } else {
      lines.push(`itemNumber: ${itemNumber}`, `itemVersion: ${itemVersion}`)
      if (meta.useDecisionIdsHeader) {
        lines.push(`decisionIds: ${meta.escapedIds.join(',')}`)
      } else if (meta.legacyDecisionId !== undefined) {
        lines.push(`decisionId: ${meta.legacyDecisionId}`)
      }
    }
    if (entry.itemTitle && entry.itemTitle.trim().length > 0) {
      lines.push(`title: ${escapeSingleLine(entry.itemTitle.trim())}`)
    }
    const rendered = renderAnswerLines(questions, answers, entry.questionDecisionIds)
    lines.push(...rendered.lines)
    if (meta.skipped.length > 0) {
      lines.push(`已提前关闭（无需重复结算）：${meta.skipped.join(', ')}`)
    }
    return meta.useDecisionIdsHeader
      ? {
          ...(decisionOnly ? {} : { itemNumber, itemVersion }),
          decisionIds: meta.escapedIds,
          ...(meta.skipped.length > 0 ? { skippedClosedDecisionIds: meta.skipped } : {}),
          answers: rendered.jsonAnswers,
        }
      : {
          ...(decisionOnly
            ? { decisionId: meta.legacyDecisionId }
            : {
                itemNumber,
                itemVersion,
                ...(meta.legacyDecisionId !== undefined ? { decisionId: meta.legacyDecisionId } : {}),
              }),
          ...(meta.skipped.length > 0 ? { skippedClosedDecisionIds: meta.skipped } : {}),
          answers: rendered.jsonAnswers,
        }
  })
  const payload = {
    ...(chatId !== undefined ? { chatId } : {}),
    mode: 'batch',
    batchCount: total,
    entries: jsonEntries,
  }
  lines.push(
    '',
    '拍板数据（JSON）：',
    '```json',
    JSON.stringify(payload),
    '```',
    '',
    buildOwnerAnswerBlock('batch', {
      multiDecision: entries.some((entry) => {
        const ids = normalizeDecisionIdList(entry.decisionIds)
        const skipped = normalizeDecisionIdList(entry.skippedClosedDecisionIds)
        return ids.length >= 2 || skipped.length > 0
      }),
    }),
  )
  return `${lines.join('\n')}\n`
}

/** Build the deterministic owner-answer message sent to the orchestrator chat (single or batch). */
export function buildOwnerAnswerMessage(input: OwnerAnswerInput): string {
  const entries = Array.isArray(input.entries) ? input.entries : undefined
  if (entries && entries.length === 1) {
    // A one-entry batch keeps the exact legacy single-target format for backward compatibility.
    return buildOwnerAnswerSingleMessage({ ...entries[0], chatId: input.chatId })
  }
  if (entries && entries.length > 1) {
    return buildOwnerAnswerBatchMessage(escapeChatId(input.chatId), entries)
  }
  return buildOwnerAnswerSingleMessage(input)
}

function normalizeRole(role: unknown): 'assistant' | 'user' | 'system' {
  const value = String(role ?? '').trim().toLowerCase()
  if (value === 'user') return 'user'
  if (value === 'system') return 'system'
  return 'assistant'
}

function toolOf(raw: Record<string, unknown>): MobileToolPill | null {
  const nameRaw = raw.name ?? raw.toolName ?? raw.tool
  const name = typeof nameRaw === 'string' && nameRaw.trim().length > 0 ? nameRaw.trim() : '工具'
  const stateRaw = raw.state ?? raw.status
  const state = typeof stateRaw === 'string' ? stateRaw.trim() : ''
  return { name, state }
}

function textFromBlocks(blocks: unknown): { text: string; tools: MobileToolPill[] } {
  if (!Array.isArray(blocks)) return { text: '', tools: [] }
  const parts: string[] = []
  const tools: MobileToolPill[] = []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    const record = block as Record<string, unknown>
    const type = String(record.type ?? '').toLowerCase()
    if (type === 'text' && typeof record.text === 'string' && record.text.length > 0) {
      parts.push(record.text)
    } else if (type === 'image-ref' || type === 'image' || type === 'image_url') {
      parts.push('[image]')
    } else if (type === 'tool-call' || type === 'tool_call') {
      const tool = toolOf(record)
      if (tool) tools.push(tool)
    }
  }
  return { text: parts.join('\n'), tools }
}

/**
 * Normalize entries from `orca agent read --json` (or a terminal transcript):
 * consecutive tool stubs merge into one `tools` entry, image blocks become `[image]`, and
 * message/approval/question entries pass through with the contract's exact shapes.
 */
export function normalizeAgentReadEntries(raw: unknown): MobileChatEntry[] {
  const source: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { entries?: unknown }).entries)
      ? ((raw as { entries: unknown[] }).entries)
      : []
  const entries: MobileChatEntry[] = []
  let pendingTools: MobileToolPill[] = []
  const flushTools = (): void => {
    if (pendingTools.length === 0) return
    entries.push({ kind: 'tools', count: pendingTools.length, tools: pendingTools })
    pendingTools = []
  }
  const addTools = (tools: MobileToolPill[]): void => {
    for (const tool of tools) pendingTools.push(tool)
  }
  for (const item of source) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const kind = String(record.kind ?? '').trim().toLowerCase()
    if (kind === 'tool') {
      const tool = toolOf(record)
      if (tool) pendingTools.push(tool)
      continue
    }
    if (kind === 'message') {
      const blockResult = textFromBlocks(record.blocks)
      let text = typeof record.text === 'string' ? record.text : blockResult.text
      const tools: MobileToolPill[] = [...blockResult.tools]
      if (Array.isArray(record.tools)) {
        for (const rawTool of record.tools) {
          if (!rawTool || typeof rawTool !== 'object') continue
          const tool = toolOf(rawTool as Record<string, unknown>)
          if (tool) tools.push(tool)
        }
      }
      text = text.trim()
      if (text.length > 0) {
        flushTools()
        entries.push({ kind: 'message', role: normalizeRole(record.role), text })
        addTools(tools)
      } else if (tools.length > 0) {
        addTools(tools)
      }
      continue
    }
    if (kind === 'approval' || kind === 'question') {
      flushTools()
      let text = typeof record.text === 'string' ? record.text.trim() : ''
      if (text.length === 0 && typeof record.title === 'string') text = record.title.trim()
      if (text.length === 0 && Array.isArray(record.questions)) {
        text = record.questions
          .map((question) =>
            question && typeof question === 'object'
              ? String((question as { question?: unknown }).question ?? '').trim()
              : '',
          )
          .filter((value) => value.length > 0)
          .join('\n')
      }
      if (text.length === 0) text = kind === 'approval' ? '需要审批' : '需要确认'
      let pending: boolean | undefined
      if (typeof record.pending === 'boolean') pending = record.pending
      else if (record.resolution && typeof record.resolution === 'object') {
        const state = (record.resolution as { state?: unknown }).state
        if (typeof state === 'string') pending = state === 'pending'
      }
      const approvalId =
        kind === 'approval' && pending !== false
          ? pendingApprovalIdOfRecord({ ...record, ...(pending !== undefined ? { pending } : {}) })
          : null
      entries.push({
        kind,
        text,
        ...(pending !== undefined ? { pending } : {}),
        ...(approvalId ? { approvalId } : {}),
      })
      continue
    }
    if (kind === 'status' || kind === 'error') {
      const text = typeof record.text === 'string' ? record.text.trim() : ''
      if (text.length > 0) {
        flushTools()
        entries.push({ kind: 'message', role: 'system', text })
      }
    }
  }
  flushTools()
  return entries
}

/** Whether an Item status means the owner still owes a decision. */
export function isNeedsYouStatus(status: unknown): boolean {
  const normalized = String(status ?? '').trim().toLowerCase().replace(/-/g, '_')
  return normalized === 'needs_you'
}

function normalizeQuestion(raw: RawItemQuestion | null | undefined): MobileDecisionItemQuestion | null {
  if (!raw || typeof raw !== 'object') return null
  const text = typeof raw.text === 'string' && raw.text.trim().length > 0 ? raw.text.trim() : undefined
  const gist = typeof raw.gist === 'string' && raw.gist.trim().length > 0 ? raw.gist.trim() : undefined
  const decisions: MobileDecisionQuestion[] = []
  if (Array.isArray(raw.decisions)) {
    for (const entry of raw.decisions) {
      if (!entry || typeof entry !== 'object') continue
      const decision = entry as {
        question?: unknown
        prompt?: unknown
        replies?: unknown
        options?: unknown
        multi?: unknown
      }
      const question = String(decision.question ?? decision.prompt ?? '').trim()
      const replies = Array.isArray(decision.replies)
        ? decision.replies
        : Array.isArray(decision.options)
          ? decision.options
          : []
      const options: MobileDecisionOption[] = []
      for (const reply of replies) {
        if (!reply || typeof reply !== 'object') continue
        const option = reply as { label?: unknown; detail?: unknown; recommended?: unknown }
        const label = String(option.label ?? '').trim()
        if (label.length === 0) continue
        const detail = String(option.detail ?? '').trim()
        options.push({
          label,
          ...(detail.length > 0 ? { detail } : {}),
          ...(option.recommended === true ? { recommended: true } : {}),
        })
      }
      decisions.push({
        question,
        options,
        ...(decision.multi === true ? { multi: true } : {}),
      })
    }
  }
  const imageCount = Array.isArray(raw.images) ? raw.images.length : 0
  return {
    ...(text !== undefined ? { text } : {}),
    ...(gist !== undefined ? { gist } : {}),
    decisions,
    ...(imageCount > 0 ? { imageCount } : {}),
  }
}

/** Normalize one raw `orca bot item list` row into the mobile decision card shape. */
export function normalizeDecisionItem(raw: RawItem): MobileDecisionItem {
  const number = typeof raw.number === 'number' && Number.isFinite(raw.number) ? Math.trunc(raw.number) : 0
  const version =
    typeof raw.version === 'number' && Number.isFinite(raw.version) ? Math.trunc(raw.version) : 0
  return {
    number,
    title: typeof raw.title === 'string' ? raw.title : '',
    status: typeof raw.status === 'string' ? raw.status.trim() : '',
    version,
    question: normalizeQuestion(raw.question),
  }
}

/** Normalize one stored decision for the mobile decision panel (only open rows are sent). */
export function normalizeStoredDecision(decision: StoredDecision): MobileStoredDecision {
  const recommended = typeof decision.recommended === 'string' ? decision.recommended.trim() : ''
  const options: MobileDecisionOption[] = (decision.options ?? []).map((option) => {
    const detail = option.detail?.trim() ?? ''
    return {
      label: redactSensitiveText(option.label),
      ...(detail.length > 0 ? { detail: redactSensitiveText(detail) } : {}),
      ...(recommended.length > 0 && option.label === recommended ? { recommended: true } : {}),
    }
  })
  const context =
    typeof decision.context === 'string' ? redactSensitiveText(decision.context.trim()) : ''
  const answer =
    typeof decision.answer === 'string' ? redactSensitiveText(decision.answer.trim()) : ''
  const ask = redactSensitiveText(decision.ask)
  const status =
    decision.status === 'resolved' ? 'resolved' : decision.status === 'dismissed' ? 'dismissed' : 'open'
  const rawReason =
    status === 'dismissed' && typeof decision.dismissReason === 'string'
      ? decision.dismissReason.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500)
      : ''
  const dismissReason = rawReason
    ? containsSensitiveText(rawReason)
      ? '原因含敏感信息，已脱敏'
      : rawReason
    : ''
  const dismissedAt =
    status === 'dismissed' &&
    typeof decision.dismissedAt === 'number' &&
    Number.isFinite(decision.dismissedAt)
      ? decision.dismissedAt
      : undefined
  return {
    decisionId: decision.decisionId,
    ask,
    options,
    multi: decision.multi === true,
    ...(context.length > 0 ? { context } : {}),
    status,
    ...(answer.length > 0 ? { answer } : {}),
    ...(status === 'dismissed'
      ? {
          ...(dismissedAt !== undefined ? { dismissedAt } : {}),
          ...(dismissReason ? { dismissReason } : {}),
          ...(typeof decision.dismissNotified === 'boolean'
            ? { dismissNotified: decision.dismissNotified }
            : {}),
        }
      : {}),
  }
}


/** One unresolved item listed in the owner-message checklist appended by the mobile `/send` path. */
export type OwnerMessagePendingItem =
  | { kind: 'decision'; decisionId: string; ask: string }
  | { kind: 'item'; itemNumber: number; title: string; version?: number }

/** Marker of the deterministic checklist appended to an owner message sent to an orchestrator chat. */
export const OWNER_MESSAGE_CHECK_MARKER = '[task-flow:owner-message-check]'

/** Build the concise deterministic checklist for pending decisions / needs-you Items. */
export function buildOwnerMessageCheckBlock(items: readonly OwnerMessagePendingItem[]): string {
  const lines = [
    OWNER_MESSAGE_CHECK_MARKER,
    '本会话仍有以下未决事项，请对照本次 owner 消息逐项核对：',
    ...items.map((item) => {
      if (item.kind === 'decision') {
        return `- decisionId: ${escapeSingleLine(item.decisionId)}｜待确认：${escapeSingleLine(item.ask.slice(0, 140))}`
      }
      const version = item.version !== undefined ? `（v${item.version}）` : ''
      return `- Item #${item.itemNumber}${version}｜待确认：${escapeSingleLine(item.title.slice(0, 140))}`
    }),
    '仅关闭/推进/作废已被本消息回答或替代的项，多条并存时严禁误关未提及项。',
  ]
  return lines.join('\n')
}

/** Append the checklist block only when there is at least one pending item; otherwise zero-touch. */
export function appendOwnerMessageCheckBlock(
  text: string,
  items: readonly OwnerMessagePendingItem[],
): string {
  if (items.length === 0) return text
  return `${text}\n\n${buildOwnerMessageCheckBlock(items)}`
}
