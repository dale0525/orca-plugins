// Pure chat/decision normalization for the mobile web board: `orca agent read` entries become the
// compact MobileChatEntry list, and owner answers become one deterministic protocol message.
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
export function escapeControlChars(value: string): string {
  return String(value)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/g, (char) => {
      const code = char.charCodeAt(0).toString(16).padStart(4, '0')
      return `\\u${code}`
    })
}

/** Escape Markdown code fences in free text so prose can never break the JSON block boundary. */
export function escapeFences(value: string): string {
  return String(value).replace(/```/g, '``\u200b`')
}

function escapeUserText(value: string): string {
  return escapeFences(escapeControlChars(value))
}

export type OwnerAnswerBlockMode = 'item' | 'decision'

/** The deterministic protocol block appended to an owner-answer message. */
export function buildOwnerAnswerBlock(mode: OwnerAnswerBlockMode = 'item'): string {
  if (mode === 'decision') {
    return [
      OWNER_ANSWER_PROTOCOL_MARKER,
      '本消息是 owner 通过 Task Flow 手机网页版看板提交的确定性拍板答复，请按以下协议处理：',
      '1. 核对下方 decisionId 对应的待确认记录仍为 open；若已处理，不要重复覆盖，先向 owner 说明。',
      '2. 调用 MCP 工具 `taskflow_answer_decision`，传入 decisionId 与 answer（owner 的选项与补充文字），把结论路由回原下游会话。',
      '3. 不要再次重复询问同一问题，也不要新建重复的待确认卡片。',
    ].join('\n')
  }
  return [
    OWNER_ANSWER_PROTOCOL_MARKER,
    '本消息是 owner 通过 Task Flow 手机网页版看板提交的确定性拍板答复，请按以下协议处理：',
    '1. 核对下方 itemNumber 与 itemVersion 对应的 Item 仍是 needs-you 且版本未变化；若已变化，不要覆盖，先向 owner 说明冲突。',
    '2. 按 owner 的选项与补充文字推进任务，并把该 Item 从 needs-you 改为 in_progress（若 owner 选择结束则按结论关闭）。',
    '3. 如拍板涉及下游分支，按既有编排流程把结论路由给对应下游 Bot。',
    '4. 不要再次重复询问同一问题，也不要新建重复的 needs-you Item。',
  ].join('\n')
}

export type OwnerAnswerInput = {
  chatId?: string
  itemNumber?: number
  itemVersion?: number
  itemTitle?: string
  decisionId?: string
  questions?: { question?: string; options?: { label: string }[]; multi?: boolean }[]
  answers: { questionIndex: number; optionIndexes: number[]; text?: string }[]
}

/** Build the deterministic owner-answer message sent to the orchestrator chat. */
export function buildOwnerAnswerMessage(input: OwnerAnswerInput): string {
  const rawItemNumber = Number(input.itemNumber)
  const rawItemVersion = Number(input.itemVersion)
  const itemNumber = Number.isFinite(rawItemNumber) ? Math.trunc(rawItemNumber) : 0
  const itemVersion = Number.isFinite(rawItemVersion) ? Math.trunc(rawItemVersion) : 0
  const decisionId =
    typeof input.decisionId === 'string' && input.decisionId.trim().length > 0
      ? escapeUserText(input.decisionId.trim())
      : undefined
  const hasItem = itemNumber > 0
  const decisionOnly = !hasItem && decisionId !== undefined
  const chatId =
    typeof input.chatId === 'string' && input.chatId.trim().length > 0
      ? escapeUserText(input.chatId.trim())
      : undefined
  const questions = Array.isArray(input.questions) ? input.questions : []
  const answers = Array.isArray(input.answers) ? input.answers : []
  const lines: string[] = [OWNER_ANSWER_MARKER]
  if (decisionOnly) {
    lines.push(`decisionId: ${decisionId}`)
    lines.push(`decision=${decisionId}`)
  } else {
    lines.push(`itemNumber: ${itemNumber}`)
    lines.push(`itemVersion: ${itemVersion}`)
    if (decisionId !== undefined) lines.push(`decisionId: ${decisionId}`)
  }
  if (input.itemTitle && input.itemTitle.trim().length > 0) {
    lines.push(`itemTitle: ${escapeUserText(input.itemTitle.trim())}`)
  }
  if (chatId !== undefined) {
    lines.push(`chatId: ${chatId}`)
  }
  lines.push('', 'owner 拍板结果：')
  const jsonAnswers: { questionIndex: number; optionIndexes: number[]; text?: string }[] = []
  answers.forEach((answer, position) => {
    const questionIndex = Number.isInteger(answer?.questionIndex) ? answer.questionIndex : position
    const question = questions[questionIndex]
    const questionText =
      question?.question && question.question.trim().length > 0
        ? escapeUserText(question.question.trim())
        : `问题 ${questionIndex + 1}`
    const indexes = Array.isArray(answer?.optionIndexes)
      ? answer.optionIndexes.filter((index) => Number.isInteger(index) && index >= 0)
      : []
    const labels = indexes.map((optionIndex) => {
      const label = question?.options?.[optionIndex]?.label
      return label && label.trim().length > 0
        ? escapeUserText(label.trim())
        : `选项 #${optionIndex + 1}`
    })
    const multi = question?.multi === true
    const text = typeof answer?.text === 'string' && answer.text.trim().length > 0
      ? escapeUserText(answer.text.trim())
      : undefined
    lines.push(
      `- Q${questionIndex + 1}：${questionText}${multi ? '（多选）' : ''}`,
      `  选择：${labels.length > 0 ? labels.join('、') : '（未选择选项）'}`,
      ...(text !== undefined ? [`  补充说明：${text}`] : []),
    )
    jsonAnswers.push({
      questionIndex,
      optionIndexes: indexes,
      ...(text !== undefined ? { text } : {}),
    })
  })
  if (answers.length === 0) lines.push('- （未提供结构化选项）')
  const payload = {
    ...(decisionOnly
      ? { decisionId }
      : {
          itemNumber,
          itemVersion,
          ...(decisionId !== undefined ? { decisionId } : {}),
        }),
    ...(chatId !== undefined ? { chatId } : {}),
    answers: jsonAnswers,
  }
  lines.push(
    '',
    '拍板数据（JSON）：',
    '```json',
    JSON.stringify(payload),
    '```',
    '',
    buildOwnerAnswerBlock(decisionOnly ? 'decision' : 'item'),
  )
  return `${lines.join('\n')}\n`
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
      entries.push({
        kind,
        text,
        ...(pending !== undefined ? { pending } : {}),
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
  const options: MobileDecisionOption[] = (decision.options ?? []).map((option) => ({
    label: option.label,
    ...(option.detail && option.detail.trim().length > 0 ? { detail: option.detail.trim() } : {}),
    ...(recommended.length > 0 && option.label === recommended ? { recommended: true } : {}),
  }))
  const context = typeof decision.context === 'string' ? decision.context.trim() : ''
  const answer = typeof decision.answer === 'string' ? decision.answer.trim() : ''
  return {
    decisionId: decision.decisionId,
    ask: decision.ask,
    options,
    multi: decision.multi === true,
    ...(context.length > 0 ? { context } : {}),
    status: decision.status === 'resolved' ? 'resolved' : 'open',
    ...(answer.length > 0 ? { answer } : {}),
  }
}
