// Shared decision submission service: pure parsers/validators plus the dependency-injected
// single/batch submit factory. Desktop RPC and mobile HTTP share this exact implementation.
import { normalizeSessionId } from './graph-builder.ts'
import { buildOwnerAnswerMessage, isNeedsYouStatus, normalizeDecisionItem } from './mobile-chat.ts'
import type { OrcaCli } from './orca-cli.ts'
import {
  DECISION_TEXT_MAX_LENGTH,
  codePointLength,
  type MobileDecisionQuestion,
  type NeedsYouBatchConflict,
  type RawItem,
  type Snapshot,
  type StoredDecision,
} from './protocol.ts'

export type AnswerChatInfo = {
  chatId: string
  title: string
  botId: string | null
  botName: string
  closed: boolean
}

const normalizeNeedsYouAsk = (value: string): string => value.replace(/\s+/g, ' ').trim().toLowerCase()
const needsYouItemAsksOf = (item: RawItem): string[] => {
  const normalized = normalizeDecisionItem(item)
  return [
    normalized.title,
    normalized.question?.text ?? '',
    ...(normalized.question?.decisions ?? []).map((decision) => decision.question),
  ]
    .map((value) => normalizeNeedsYouAsk(value))
    .filter((value) => value.length > 0)
}
export const needsYouDecisionMatchesItem = (decision: StoredDecision, item: RawItem): boolean => {
  const ask = normalizeNeedsYouAsk(decision.ask)
  return ask.length > 0 && needsYouItemAsksOf(item).some((value) => value === ask)
}

/** An Item is answerable only when it is an open needs-you card with a real structured form. */
export const isAnswerableNeedsYouItem = (item: RawItem): boolean => {
  if (!isNeedsYouStatus(item.status)) return false
  const normalized = normalizeDecisionItem(item)
  return Boolean(normalized.question && normalized.question.decisions.length > 0)
}

export type DecisionAssignment = {
  byItemNumber: Map<number, StoredDecision>
  unmatched: StoredDecision[]
}

/**
 * The single pure one-to-one matcher shared by desktop and mobile: only answerable needs-you Items
 * participate, each decisionId is used at most once, each Item gets at most one decision, and every
 * unmatched open decision is left untouched so no card is swallowed and no id is reused.
 */
export const assignDecisionsToItems = (
  items: readonly RawItem[],
  openDecisions: readonly StoredDecision[],
): DecisionAssignment => {
  const used = new Set<string>()
  const byItemNumber = new Map<number, StoredDecision>()
  const answerable = items
    .filter(isAnswerableNeedsYouItem)
    .slice()
    .sort((left, right) => Math.trunc(left.number ?? 0) - Math.trunc(right.number ?? 0))
  for (const item of answerable) {
    const number = Math.trunc(item.number ?? 0)
    if (number <= 0 || byItemNumber.has(number)) continue
    const match = openDecisions.find(
      (decision) => !used.has(decision.decisionId) && needsYouDecisionMatchesItem(decision, item),
    )
    if (!match) continue
    used.add(match.decisionId)
    byItemNumber.set(number, match)
  }
  const unmatched = openDecisions.filter((decision) => !used.has(decision.decisionId))
  return { byItemNumber, unmatched }
}


export type SharedAnswerInput = {
  chatId: string
  itemNumber: number | null
  itemVersion: number
  decisionId?: string
  clientRequestId?: string
  /** Optional immediate interrupt (`--now`); false unless explicitly true. */
  now: boolean
  answers: { questionIndex: number; optionIndexes: number[]; text?: string }[]
}

export type SharedAnswerOutcome = {
  ok: boolean
  conflict?: 'item_changed' | 'decision_closed'
  code?: string
  status?: number
  error?: string
  requestId?: string | null
  itemNumber?: number | null
  decisionId?: string
  sentAt?: number
}


/** Strict shared request parser used by both the desktop RPC and the mobile HTTP route. */
export const parseSharedAnswerInput = (
  chatIdRaw: unknown,
  record: Record<string, unknown>,
): { ok: true; value: SharedAnswerInput } | { ok: false; error: string } => {
  const chatId = typeof chatIdRaw === 'string' ? chatIdRaw.trim() : ''
  if (chatId.length === 0) return { ok: false, error: '缺少会话 id' }
  const rawItemNumber = record.itemNumber
  let itemNumber: number | null = null
  if (rawItemNumber !== undefined && rawItemNumber !== null && rawItemNumber !== '') {
    if (typeof rawItemNumber !== 'number' || !Number.isInteger(rawItemNumber) || rawItemNumber < 0) {
      return { ok: false, error: '拍板项编号无效' }
    }
    if (rawItemNumber > 0) itemNumber = rawItemNumber
  }
  let decisionId: string | undefined
  if (record.decisionId !== undefined && record.decisionId !== null && record.decisionId !== '') {
    if (typeof record.decisionId !== 'string') return { ok: false, error: '待确认记录编号无效' }
    const trimmed = record.decisionId.trim()
    if (trimmed.length === 0 || trimmed.length > 128) return { ok: false, error: '待确认记录编号无效' }
    decisionId = trimmed
  }
  let clientRequestId: string | undefined
  if (record.clientRequestId !== undefined && record.clientRequestId !== null && record.clientRequestId !== '') {
    if (typeof record.clientRequestId !== 'string') return { ok: false, error: '请求标识无效' }
    const trimmed = record.clientRequestId.trim()
    if (trimmed.length === 0 || trimmed.length > 128) return { ok: false, error: '请求标识无效' }
    clientRequestId = trimmed
  }
  let now = false
  if (record.now !== undefined) {
    if (typeof record.now !== 'boolean') return { ok: false, error: '立即插队参数无效' }
    now = record.now === true
  }
  let itemVersion = 0
  if (itemNumber !== null) {
    if (
      typeof record.itemVersion !== 'number' ||
      !Number.isInteger(record.itemVersion) ||
      record.itemVersion < 0
    ) {
      return { ok: false, error: '拍板项版本无效' }
    }
    itemVersion = record.itemVersion
  } else if (!decisionId) {
    return { ok: false, error: '缺少 decisionId' }
  }
  if (!Array.isArray(record.answers) || record.answers.length === 0) {
    return { ok: false, error: '请选择拍板选项' }
  }
  const answers: SharedAnswerInput['answers'] = []
  for (const rawEntry of record.answers) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      return { ok: false, error: '拍板选项参数无效' }
    }
    const entry = rawEntry as Record<string, unknown>
    if (typeof entry.questionIndex !== 'number' || !Number.isInteger(entry.questionIndex) || entry.questionIndex < 0) {
      return { ok: false, error: '问题编号无效' }
    }
    if (entry.optionIndexes !== undefined && !Array.isArray(entry.optionIndexes)) {
      return { ok: false, error: '选项编号无效' }
    }
    const optionIndexes: number[] = []
    for (const rawIndex of Array.isArray(entry.optionIndexes) ? entry.optionIndexes : []) {
      if (typeof rawIndex !== 'number' || !Number.isInteger(rawIndex) || rawIndex < 0) {
        return { ok: false, error: '选项编号无效' }
      }
      if (optionIndexes.includes(rawIndex)) return { ok: false, error: '选项编号重复' }
      optionIndexes.push(rawIndex)
    }
    let text: string | undefined
    if (entry.text !== undefined && entry.text !== null) {
      if (typeof entry.text !== 'string') return { ok: false, error: '补充说明必须是文本' }
      const trimmed = entry.text.trim()
      if (codePointLength(trimmed) > DECISION_TEXT_MAX_LENGTH) return { ok: false, error: '补充说明过长（最多 2000 字）' }
      if (trimmed.length > 0) text = trimmed
    }
    if (optionIndexes.length === 0 && text === undefined) {
      return { ok: false, error: '每个问题至少选择一个选项或填写补充说明' }
    }
    answers.push({ questionIndex: entry.questionIndex, optionIndexes, ...(text !== undefined ? { text } : {}) })
  }
  return {
    ok: true,
    value: {
      chatId,
      itemNumber,
      itemVersion,
      ...(decisionId ? { decisionId } : {}),
      ...(clientRequestId ? { clientRequestId } : {}),
      now,
      answers,
    },
  }
}

export const validateSharedAnswers = (decisions: MobileDecisionQuestion[], answers: SharedAnswerInput['answers']): string | null => {
  for (const answer of answers) {
    if (decisions.length === 0) {
      if (answer.questionIndex !== 0) return '问题编号超出范围'
      if (answer.optionIndexes.length > 0) return '该问题没有可选项'
      continue
    }
    const question = decisions[answer.questionIndex]
    if (!question) return '问题编号超出范围'
    if (answer.optionIndexes.length > 0) {
      if (!question.multi && answer.optionIndexes.length > 1) return '该问题为单选，不能选择多个选项'
      for (const optionIndex of answer.optionIndexes) {
        if (!question.options[optionIndex]) return '选项编号超出范围'
      }
    }
  }
  return null
}


export type ParsedBatchEntry = {
  itemNumber: number | null
  itemVersion: number
  decisionId?: string
  answers: SharedAnswerInput['answers']
}

export type ParsedBatchInput = {
  chatId: string
  entries: ParsedBatchEntry[]
  clientRequestId?: string
  now: boolean
}


/** Strict batch request parser: every entry reuses the single-submit answer validation. */
export const parseBatchInput = (
  chatIdRaw: unknown,
  record: Record<string, unknown>,
): { ok: true; value: ParsedBatchInput } | { ok: false; error: string } => {
  const chatId = typeof chatIdRaw === 'string' ? chatIdRaw.trim() : ''
  if (chatId.length === 0) return { ok: false, error: '缺少会话 id' }
  let clientRequestId: string | undefined
  if (record.clientRequestId !== undefined && record.clientRequestId !== null && record.clientRequestId !== '') {
    if (typeof record.clientRequestId !== 'string') return { ok: false, error: '请求标识无效' }
    const trimmed = record.clientRequestId.trim()
    if (trimmed.length === 0 || trimmed.length > 128) return { ok: false, error: '请求标识无效' }
    clientRequestId = trimmed
  }
  let now = false
  if (record.now !== undefined) {
    if (typeof record.now !== 'boolean') return { ok: false, error: '立即插队参数无效' }
    now = record.now === true
  }
  if (!Array.isArray(record.entries) || record.entries.length === 0) {
    return { ok: false, error: '请提供拍板条目' }
  }
  const entries: ParsedBatchEntry[] = []
  const seenItemNumbers = new Set<number>()
  const seenDecisionIds = new Set<string>()
  for (const rawEntry of record.entries) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      return { ok: false, error: '拍板条目参数无效' }
    }
    const parsedEntry = parseSharedAnswerInput(chatId, rawEntry as Record<string, unknown>)
    if (!parsedEntry.ok) return { ok: false, error: parsedEntry.error }
    const entry = parsedEntry.value
    const questionIndexes = new Set<number>()
    for (const answer of entry.answers) {
      if (questionIndexes.has(answer.questionIndex)) return { ok: false, error: '同一条目问题编号重复' }
      questionIndexes.add(answer.questionIndex)
    }
    if (entry.itemNumber !== null) {
      if (seenItemNumbers.has(entry.itemNumber)) return { ok: false, error: '同批拍板项编号重复' }
      seenItemNumbers.add(entry.itemNumber)
    }
    if (entry.decisionId) {
      if (seenDecisionIds.has(entry.decisionId)) return { ok: false, error: '同批待确认记录编号重复' }
      seenDecisionIds.add(entry.decisionId)
    }
    entries.push({
      itemNumber: entry.itemNumber,
      itemVersion: entry.itemVersion,
      ...(entry.decisionId ? { decisionId: entry.decisionId } : {}),
      answers: entry.answers,
    })
  }
  return { ok: true, value: { chatId, entries, now, ...(clientRequestId ? { clientRequestId } : {}) } }
}


/** Canonical idempotency key: field/entry order and option order never change its meaning. */
export const batchIdempotencyKey = (input: ParsedBatchInput): string => {
  if (!input.clientRequestId) return ''
  const wanted = normalizeSessionId(input.chatId) ?? input.chatId.toLowerCase()
  const canonical = input.entries
    .map((entry) => ({
      itemNumber: entry.itemNumber,
      itemVersion: entry.itemNumber !== null ? entry.itemVersion : null,
      decisionId: entry.decisionId ?? null,
      answers: [...entry.answers]
        .map((answer) => ({
          questionIndex: answer.questionIndex,
          optionIndexes: [...answer.optionIndexes].sort((a, b) => a - b),
          text: answer.text ?? null,
        }))
        .sort((a, b) => a.questionIndex - b.questionIndex),
    }))
    .sort((a, b) => {
      if (a.itemNumber !== null && b.itemNumber !== null) return a.itemNumber - b.itemNumber
      if (a.itemNumber !== null) return -1
      if (b.itemNumber !== null) return 1
      return String(a.decisionId ?? '').localeCompare(String(b.decisionId ?? ''))
    })
  return `${wanted}:${input.clientRequestId}:${JSON.stringify(canonical)}`
}

export type SharedBatchOutcome =
  | { ok: true; sent: number; sentAt: number; requestId?: string | null }
  | {
      ok: false
      status: number
      code: string
      conflict?: 'batch_conflict'
      conflicts?: NeedsYouBatchConflict[]
      error?: string
    }



export type AnswerServiceDeps = {
  now: () => number
  getCli: () => OrcaCli
  getDecisions: () => readonly StoredDecision[]
  resolveSnapshot: () => Promise<Snapshot | null>
  findMobileChat: (snapshot: Snapshot | null, chatId: string) => AnswerChatInfo | null
  botIdForChat: (info: AnswerChatInfo) => string | null
  sendLocks: Set<string>
  dedupeMs?: number
  /** Fire-and-forget background follow-up for a successful agent.send request id. */
  scheduleAgentWait?: (requestId: string, chatId?: string) => void
}

export type AnswerService = {
  parseSharedAnswerInput: typeof parseSharedAnswerInput
  parseBatchInput: typeof parseBatchInput
  validateSharedAnswers: typeof validateSharedAnswers
  submitNeedsYouAnswer(input: SharedAnswerInput): Promise<SharedAnswerOutcome>
  submitNeedsYouBatchAnswer(input: ParsedBatchInput): Promise<SharedBatchOutcome>
}

export function createAnswerService(deps: AnswerServiceDeps): AnswerService {
  const dedupeMs = deps.dedupeMs ?? 30_000
  /** Idempotency ledger / in-flight join table / per-chat lock shared by both ends. */
  const answerNeedsYouCache = new Map<string, { at: number; outcome: SharedAnswerOutcome }>()
  const answerNeedsYouInFlight = new Map<string, Promise<SharedAnswerOutcome>>()


  const submitNeedsYouAnswer = async (input: SharedAnswerInput): Promise<SharedAnswerOutcome> => {
    const wantedChat = normalizeSessionId(input.chatId) ?? input.chatId.toLowerCase()
    const idempotencyKey = input.clientRequestId
      ? `${wantedChat}:${input.clientRequestId}:${input.itemNumber ?? ''}:${input.itemVersion}:${
          input.decisionId ?? ''
        }:${JSON.stringify(input.answers)}`
      : ''
    const at = deps.now()
    if (idempotencyKey) {
      for (const [key, entry] of answerNeedsYouCache) {
        if (at - entry.at > dedupeMs) answerNeedsYouCache.delete(key)
      }
      const cached = answerNeedsYouCache.get(idempotencyKey)
      if (cached && at - cached.at <= dedupeMs) return cached.outcome
      const pending = answerNeedsYouInFlight.get(idempotencyKey)
      if (pending) return pending
    }
    const run = async (): Promise<SharedAnswerOutcome> => {
      const snapshot = await deps.resolveSnapshot()
      const info = deps.findMobileChat(snapshot, input.chatId)
      if (!info) {
        const notFoundCode = input.itemNumber !== null ? 'item_not_found' : 'chat_not_found'
        return { ok: false, status: 404, code: notFoundCode, error: '找不到该会话' }
      }
      if (info.closed) {
        return { ok: false, status: 409, code: 'chat_closed', error: '该会话已关闭，仅支持查看历史' }
      }
      const normalizedChat = normalizeSessionId(info.chatId) ?? info.chatId.toLowerCase()
      if (deps.sendLocks.has(normalizedChat)) {
        return { ok: false, status: 409, code: 'send_in_flight', error: '该会话正在发送消息，请稍候' }
      }
      deps.sendLocks.add(normalizedChat)
      try {
        const client = deps.getCli()
        if (typeof client.agentSend !== 'function') {
          return { ok: false, status: 502, code: 'send_unavailable', error: '当前 Orca 版本不支持发送会话消息' }
        }
        if (input.itemNumber !== null) {
          if (typeof client.botItems !== 'function') {
            return { ok: false, status: 502, code: 'items_unavailable', error: '当前 Orca 版本不支持读取拍板项' }
          }
          const botId = deps.botIdForChat(info)
          if (!botId) return { ok: false, status: 404, code: 'item_not_found', error: '找不到该拍板项' }
          const rawItems = await client.botItems(botId, { all: true })
          if (client.botItemsFailedBots?.().has(botId)) {
            return { ok: false, status: 502, code: 'items_failed', error: '读取待拍板项失败，请稍后重试' }
          }
          const item = rawItems.find(
            (candidate) =>
              (normalizeSessionId(candidate.chat?.id) ?? '') === normalizedChat &&
              Math.trunc(candidate.number ?? 0) === input.itemNumber,
          )
          if (!item) return { ok: false, status: 404, code: 'item_not_found', error: '找不到该拍板项' }
          if (!isNeedsYouStatus(item.status)) {
            return {
              ok: false,
              status: 409,
              code: 'decision_closed',
              conflict: 'decision_closed',
              error: '该拍板项已关闭或已被拍板',
            }
          }
          const normalizedItem = normalizeDecisionItem(item)
          if (normalizedItem.version !== input.itemVersion) {
            return {
              ok: false,
              status: 409,
              code: 'item_changed',
              conflict: 'item_changed',
              error: '该拍板项版本已变化，请刷新后重试',
            }
          }
          const decisions = normalizedItem.question?.decisions ?? []
          const invalid = validateSharedAnswers(decisions, input.answers)
          if (invalid) return { ok: false, status: 400, code: 'invalid_answers', error: invalid }
          if (input.decisionId) {
            // Same-chat ownership + open-state + one-to-one assignment, identical to the batch path, so
            // a legacy single submit carrying `Item + cross-session decisionId` is rejected with no send
            // instead of reaching the message (and its forced taskflow_answer_decision instruction).
            const dualDecisionId = input.decisionId
            const foundDual = deps.getDecisions().find(
              (candidate) =>
                candidate.decisionId === dualDecisionId &&
                ((normalizeSessionId(candidate.sessionId) ?? '') === normalizedChat ||
                  (normalizeSessionId(candidate.targetChatId) ?? '') === normalizedChat),
            )
            if (!foundDual) {
              return { ok: false, status: 404, code: 'decision_not_found', error: '找不到该待确认记录' }
            }
            if (foundDual.status !== 'open') {
              return {
                ok: false,
                status: 409,
                code: 'decision_closed',
                conflict: 'decision_closed',
                error: '该待确认记录已处理',
              }
            }
            const scopedOpenForDual = deps.getDecisions().filter((candidate) => {
              if (candidate.status !== 'open') return false
              const sessionId = normalizeSessionId(candidate.sessionId) ?? candidate.sessionId.toLowerCase()
              const targetId = normalizeSessionId(candidate.targetChatId) ?? candidate.targetChatId.toLowerCase()
              return sessionId === normalizedChat || targetId === normalizedChat
            })
            const chatItemsForDual = rawItems.filter(
              (candidate) => (normalizeSessionId(candidate.chat?.id) ?? '') === normalizedChat,
            )
            const assignmentForDual = assignDecisionsToItems(chatItemsForDual, scopedOpenForDual)
            const assigned = assignmentForDual.byItemNumber.get(input.itemNumber)
            if (!assigned || assigned.decisionId !== dualDecisionId) {
              return {
                ok: false,
                status: 409,
                code: 'decision_mismatch',
                error: 'decisionId 与该拍板项不匹配',
              }
            }
          }
          const message = buildOwnerAnswerMessage({
            chatId: info.chatId,
            itemNumber: input.itemNumber,
            itemVersion: input.itemVersion,
            itemTitle: normalizedItem.title,
            ...(input.decisionId ? { decisionId: input.decisionId } : {}),
            questions: decisions,
            answers: input.answers,
          })
          const sent = await client.agentSend(info.chatId, message, input.now ? { now: true } : undefined)
          if (!sent.ok) {
            return {
              ok: false,
              status: 502,
              code: 'send_failed',
              error: `发送拍板答复失败：${sent.error ?? '未知错误'}`,
            }
          }
          if (sent.requestId) deps.scheduleAgentWait?.(sent.requestId, info.chatId)
          return {
            ok: true,
            requestId: sent.requestId ?? null,
            itemNumber: input.itemNumber,
            ...(input.decisionId ? { decisionId: input.decisionId } : {}),
            sentAt: deps.now(),
          }
        }
        const decisionId = input.decisionId as string
        const found = deps.getDecisions().find(
          (candidate) =>
            candidate.decisionId === decisionId &&
            ((normalizeSessionId(candidate.sessionId) ?? '') === normalizedChat ||
              (normalizeSessionId(candidate.targetChatId) ?? '') === normalizedChat),
        )
        if (!found) return { ok: false, status: 404, code: 'decision_not_found', error: '找不到该待确认记录' }
        if (found.status !== 'open') {
          return {
            ok: false,
            status: 409,
            code: 'decision_closed',
            conflict: 'decision_closed',
            error: '该待确认记录已处理',
          }
        }
        const storedQuestion: MobileDecisionQuestion = {
          question: found.ask,
          options: found.options.map((option) => ({
            label: option.label,
            ...(option.detail ? { detail: option.detail } : {}),
          })),
          ...(found.multi === true ? { multi: true } : {}),
        }
        const invalid = validateSharedAnswers([storedQuestion], input.answers)
        if (invalid) return { ok: false, status: 400, code: 'invalid_answers', error: invalid }
        const message = buildOwnerAnswerMessage({
          chatId: info.chatId,
          decisionId,
          questions: [storedQuestion],
          answers: input.answers,
        })
        const sent = await client.agentSend(info.chatId, message, input.now ? { now: true } : undefined)
        if (!sent.ok) {
          return {
            ok: false,
            status: 502,
            code: 'send_failed',
            error: `发送拍板答复失败：${sent.error ?? '未知错误'}`,
          }
        }
        if (sent.requestId) deps.scheduleAgentWait?.(sent.requestId, info.chatId)
        return { ok: true, requestId: sent.requestId ?? null, itemNumber: null, decisionId, sentAt: deps.now() }
      } finally {
        deps.sendLocks.delete(normalizedChat)
      }
    }
    if (!idempotencyKey) return run()
    const promise = run()
    answerNeedsYouInFlight.set(idempotencyKey, promise)
    try {
      const outcome = await promise
      if (outcome.ok) answerNeedsYouCache.set(idempotencyKey, { at: deps.now(), outcome })
      return outcome
    } finally {
      answerNeedsYouInFlight.delete(idempotencyKey)
    }
  }


  const answerNeedsYouBatchCache = new Map<string, { at: number; outcome: SharedBatchOutcome }>()
  const answerNeedsYouBatchInFlight = new Map<string, Promise<SharedBatchOutcome>>()

  /**
   * The shared batch submit service. Reads `botItems` at most once and `deps.getDecisions()` once, validates
   * every entry against the same CAS guards as the single submit, and either sends ONE message for the
   * whole batch or returns 409 with a precise per-entry `conflicts[]` and zero sends.
   */

  const submitNeedsYouBatchAnswer = async (input: ParsedBatchInput): Promise<SharedBatchOutcome> => {
    const idempotencyKey = batchIdempotencyKey(input)
    const at = deps.now()
    if (idempotencyKey) {
      for (const [key, entry] of answerNeedsYouBatchCache) {
        if (at - entry.at > dedupeMs) answerNeedsYouBatchCache.delete(key)
      }
      const cached = answerNeedsYouBatchCache.get(idempotencyKey)
      if (cached && at - cached.at <= dedupeMs) return cached.outcome
      const pending = answerNeedsYouBatchInFlight.get(idempotencyKey)
      if (pending) return pending
    }
    const run = async (): Promise<SharedBatchOutcome> => {
      const snapshot = await deps.resolveSnapshot()
      const info = deps.findMobileChat(snapshot, input.chatId)
      if (!info) return { ok: false, status: 404, code: 'chat_not_found', error: '找不到该会话' }
      if (info.closed) {
        return { ok: false, status: 409, code: 'chat_closed', error: '该会话已关闭，仅支持查看历史' }
      }
      const normalizedChat = normalizeSessionId(info.chatId) ?? info.chatId.toLowerCase()
      if (deps.sendLocks.has(normalizedChat)) {
        return { ok: false, status: 409, code: 'send_in_flight', error: '该会话正在发送消息，请稍候' }
      }
      deps.sendLocks.add(normalizedChat)
      try {
        const client = deps.getCli()
        if (typeof client.agentSend !== 'function') {
          return { ok: false, status: 502, code: 'send_unavailable', error: '当前 Orca 版本不支持发送会话消息' }
        }
        const botId = deps.botIdForChat(info)
        const needsItems = input.entries.some((entry) => entry.itemNumber !== null)
        // A missing botId never short-circuits the batch: item entries become not_found conflicts while
        // decision-only entries are still validated, so the caller gets a complete conflicts[] list.
        let rawItems: RawItem[] = []
        if (needsItems && botId) {
          if (typeof client.botItems !== 'function') {
            return { ok: false, status: 502, code: 'items_unavailable', error: '当前 Orca 版本不支持读取拍板项' }
          }
          rawItems = await client.botItems(botId, { all: true })
          if (client.botItemsFailedBots?.().has(botId)) {
            return { ok: false, status: 502, code: 'items_failed', error: '读取待拍板项失败，请稍后重试' }
          }
        }
        // ONE read of the persisted decisions; everything below resolves against these two snapshots.
        const decisionsSnapshot = deps.getDecisions()
        // Reuse the SAME one-to-one assignment the decision list uses, so a dual-target entry can never
        // cross-wire two same-ask siblings and a formless Item can never absorb an open decision.
        const batchScopedOpen = decisionsSnapshot.filter((decision) => {
          if (decision.status !== 'open') return false
          const sessionId = normalizeSessionId(decision.sessionId) ?? decision.sessionId.toLowerCase()
          const targetId = normalizeSessionId(decision.targetChatId) ?? decision.targetChatId.toLowerCase()
          return sessionId === normalizedChat || targetId === normalizedChat
        })
        const batchChatItems = rawItems.filter(
          (candidate) => (normalizeSessionId(candidate.chat?.id) ?? '') === normalizedChat,
        )
        const batchAssignment = assignDecisionsToItems(batchChatItems, batchScopedOpen)
        const conflicts: NeedsYouBatchConflict[] = []
        const prepared: { entry: ParsedBatchEntry; itemTitle?: string; questions: MobileDecisionQuestion[] }[] = []
        const storedQuestionFor = (decision: StoredDecision): MobileDecisionQuestion => ({
          question: decision.ask,
          options: decision.options.map((option) => ({
            label: option.label,
            ...(option.detail ? { detail: option.detail } : {}),
          })),
          ...(decision.multi === true ? { multi: true } : {}),
        })
        input.entries.forEach((entry, index) => {
          const itemNumber = entry.itemNumber
          const decisionId = entry.decisionId
          let item: RawItem | undefined
          let normalizedItem: ReturnType<typeof normalizeDecisionItem> | undefined
          if (itemNumber !== null) {
            if (!botId) {
              conflicts.push({ index, itemNumber, code: 'not_found', message: '找不到该拍板项' })
              return
            }
            item = rawItems.find(
              (candidate) =>
                (normalizeSessionId(candidate.chat?.id) ?? '') === normalizedChat &&
                Math.trunc(candidate.number ?? 0) === itemNumber,
            )
            if (!item) {
              conflicts.push({ index, itemNumber, code: 'not_found', message: '找不到该拍板项' })
              return
            }
            normalizedItem = normalizeDecisionItem(item)
            if (!isNeedsYouStatus(item.status)) {
              conflicts.push({ index, itemNumber, code: 'decision_closed', message: '该拍板项已关闭或已被拍板' })
              return
            }
            if (normalizedItem.version !== entry.itemVersion) {
              conflicts.push({
                index,
                itemNumber,
                code: 'item_changed',
                message: '该拍板项版本已变化，请刷新后重试',
                currentVersion: normalizedItem.version,
              })
              return
            }
            const invalid = validateSharedAnswers(normalizedItem.question?.decisions ?? [], entry.answers)
            if (invalid) {
              conflicts.push({ index, itemNumber, code: 'invalid_entry', message: invalid })
              return
            }
          }
          let foundDecision: StoredDecision | undefined
          if (decisionId) {
            foundDecision = decisionsSnapshot.find(
              (candidate) =>
                candidate.decisionId === decisionId &&
                ((normalizeSessionId(candidate.sessionId) ?? '') === normalizedChat ||
                  (normalizeSessionId(candidate.targetChatId) ?? '') === normalizedChat),
            )
            if (!foundDecision) {
              conflicts.push({
                index,
                ...(itemNumber !== null ? { itemNumber } : {}),
                decisionId,
                code: 'not_found',
                message: '找不到该待确认记录',
              })
              return
            }
            if (foundDecision.status !== 'open') {
              conflicts.push({
                index,
                ...(itemNumber !== null ? { itemNumber } : {}),
                decisionId,
                code: 'decision_closed',
                message: '该待确认记录已处理',
              })
              return
            }
            if (itemNumber !== null) {
              // Reuse the one-to-one assignment: the Item must be bound to exactly this decisionId.
              const assigned = batchAssignment.byItemNumber.get(itemNumber)
              if (!assigned || assigned.decisionId !== decisionId) {
                conflicts.push({
                  index,
                  itemNumber,
                  decisionId,
                  code: 'invalid_entry',
                  message: 'decisionId 与该拍板项不匹配',
                })
                return
              }
            } else {
              const invalid = validateSharedAnswers([storedQuestionFor(foundDecision)], entry.answers)
              if (invalid) {
                conflicts.push({ index, decisionId, code: 'invalid_entry', message: invalid })
                return
              }
            }
          }
          const questions = normalizedItem
            ? (normalizedItem.question?.decisions ?? [])
            : foundDecision
              ? [storedQuestionFor(foundDecision)]
              : []
          const itemTitle = normalizedItem ? normalizedItem.title : foundDecision?.ask
          prepared.push({ entry, itemTitle, questions })
        })
        if (conflicts.length > 0) {
          return {
            ok: false,
            status: 409,
            code: 'batch_conflict',
            conflict: 'batch_conflict',
            conflicts,
            error: '部分拍板项已变化，请刷新后重试',
          }
        }
        const message = buildOwnerAnswerMessage({
          chatId: info.chatId,
          entries: prepared.map(({ entry, itemTitle, questions }) => ({
            ...(entry.itemNumber !== null ? { itemNumber: entry.itemNumber, itemVersion: entry.itemVersion } : {}),
            ...(entry.decisionId ? { decisionId: entry.decisionId } : {}),
            ...(itemTitle ? { itemTitle } : {}),
            questions,
            answers: entry.answers,
          })),
        })
        const sent = await client.agentSend(info.chatId, message, input.now ? { now: true } : undefined)
        if (!sent.ok) {
          return {
            ok: false,
            status: 502,
            code: 'send_failed',
            error: `发送拍板答复失败：${sent.error ?? '未知错误'}`,
          }
        }
        if (sent.requestId) deps.scheduleAgentWait?.(sent.requestId, info.chatId)
        return { ok: true, sent: input.entries.length, sentAt: deps.now(), requestId: sent.requestId ?? null }
      } finally {
        deps.sendLocks.delete(normalizedChat)
      }
    }
    if (!idempotencyKey) return run()
    const promise = run()
    answerNeedsYouBatchInFlight.set(idempotencyKey, promise)
    try {
      const outcome = await promise
      if (outcome.ok) answerNeedsYouBatchCache.set(idempotencyKey, { at: deps.now(), outcome })
      return outcome
    } finally {
      answerNeedsYouBatchInFlight.delete(idempotencyKey)
    }
  }


  return {
    parseSharedAnswerInput,
    parseBatchInput,
    validateSharedAnswers,
    submitNeedsYouAnswer,
    submitNeedsYouBatchAnswer,
  }
}
