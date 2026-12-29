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

/** An Item is answerable only when it is an open needs-you card with a question/form. */
export const isAnswerableNeedsYouItem = (item: RawItem): boolean => {
  if (!isNeedsYouStatus(item.status)) return false
  const normalized = normalizeDecisionItem(item)
  return Boolean(normalized.question)
}

export type DecisionSlot = {
  questionIndex: number
  decision: StoredDecision
}

export type DecisionAssignment = {
  /** Backward-compatible first matched decision for each Item. */
  byItemNumber: Map<number, StoredDecision>
  /** Every decision bound to the Item, ordered by sub-question index ascending. */
  byItemNumberAll: Map<number, StoredDecision[]>
  /** Bound slots with their sub-question index; `-1` marks the Item-level title/no-subquestion fallback. */
  slotsByItemNumber: Map<number, DecisionSlot[]>
  unmatched: StoredDecision[]
}

/** Strip a trailing recommendation marker, collapse whitespace and fold case for semantic comparison. */
const normalizeOptionLabel = (value: string): string =>
  String(value ?? '')
    .replace(/\s*(?:（推荐）|\(recommended\))\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()

const normalizedOptionLabelSet = (options: readonly { label?: string }[] | undefined): string[] =>
  [...new Set((options ?? []).map((option) => normalizeOptionLabel(option.label ?? '')).filter((label) => label.length > 0))]
    .sort()

const sameOptionLabelSet = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((label, index) => label === right[index])

/**
 * Deterministic unique assignment shared by desktop and mobile. Pass 1 matches a sub-question prompt
 * plus its exact option label set (order-insensitive, recommendation suffix stripped). Pass 2 falls
 * back to prompt-only sub-question matching. Pass 3 handles an Item with zero sub-question hits by its
 * title/question text. Every decisionId belongs to at most one slot, and unmatched open decisions stay
 * standalone.
 */
export const assignDecisionsToItems = (
  items: readonly RawItem[],
  openDecisions: readonly StoredDecision[],
): DecisionAssignment => {
  const used = new Set<string>()
  const sortedOpen = openDecisions.slice().sort((left, right) => {
    const createdDiff = Math.trunc(left.createdAt ?? 0) - Math.trunc(right.createdAt ?? 0)
    if (createdDiff !== 0) return createdDiff
    return left.decisionId < right.decisionId ? -1 : left.decisionId > right.decisionId ? 1 : 0
  })
  const answerable = items
    .filter(isAnswerableNeedsYouItem)
    .slice()
    .sort((left, right) => Math.trunc(left.number ?? 0) - Math.trunc(right.number ?? 0))
  type ItemPlan = {
    item: RawItem
    number: number
    normalized: ReturnType<typeof normalizeDecisionItem>
    decisions: MobileDecisionQuestion[]
    slots: DecisionSlot[]
  }
  const plans: ItemPlan[] = []
  const seenNumbers = new Set<number>()
  for (const item of answerable) {
    const number = Math.trunc(item.number ?? 0)
    if (number <= 0 || seenNumbers.has(number)) continue
    seenNumbers.add(number)
    const normalized = normalizeDecisionItem(item)
    plans.push({
      item,
      number,
      normalized,
      decisions: normalized.question?.decisions ?? [],
      slots: [],
    })
  }
  const claim = (predicate: (decision: StoredDecision) => boolean): StoredDecision | undefined => {
    for (const decision of sortedOpen) {
      if (used.has(decision.decisionId)) continue
      if (!predicate(decision)) continue
      used.add(decision.decisionId)
      return decision
    }
    return undefined
  }

  // Pass 1: sub-question prompt + normalized option-label set exact match (both sides have options).
  for (const plan of plans) {
    for (let questionIndex = 0; questionIndex < plan.decisions.length; questionIndex += 1) {
      const question = plan.decisions[questionIndex]
      if (!question) continue
      const prompt = normalizeNeedsYouAsk(question.question)
      const options = normalizedOptionLabelSet(question.options)
      if (prompt.length === 0 || options.length === 0) continue
      const match = claim((decision) => {
        if (normalizeNeedsYouAsk(decision.ask) !== prompt) return false
        const decisionOptions = normalizedOptionLabelSet(decision.options)
        return decisionOptions.length > 0 && sameOptionLabelSet(options, decisionOptions)
      })
      if (match) plan.slots.push({ questionIndex, decision: match })
    }
  }

  // Pass 2: prompt-only fallback for sub-questions still unbound after Pass 1.
  for (const plan of plans) {
    for (let questionIndex = 0; questionIndex < plan.decisions.length; questionIndex += 1) {
      if (plan.slots.some((slot) => slot.questionIndex === questionIndex)) continue
      const question = plan.decisions[questionIndex]
      const prompt = normalizeNeedsYouAsk(question?.question ?? '')
      if (prompt.length === 0) continue
      const match = claim((decision) => normalizeNeedsYouAsk(decision.ask) === prompt)
      if (match) plan.slots.push({ questionIndex, decision: match })
    }
  }

  // Pass 3: Item-level title/question-text fallback, only for Items with zero sub-question hits.
  for (const plan of plans) {
    if (plan.slots.length > 0) continue
    const title = normalizeNeedsYouAsk(plan.normalized.title)
    const questionText = normalizeNeedsYouAsk(plan.normalized.question?.text ?? '')
    const match = claim((decision) => {
      const ask = normalizeNeedsYouAsk(decision.ask)
      if (ask.length === 0) return false
      return ask === title || (questionText.length > 0 && ask === questionText)
    })
    if (!match) continue
    const questionIndex = plan.decisions.length === 1 ? 0 : -1
    plan.slots.push({ questionIndex, decision: match })
  }

  const byItemNumber = new Map<number, StoredDecision>()
  const byItemNumberAll = new Map<number, StoredDecision[]>()
  const slotsByItemNumber = new Map<number, DecisionSlot[]>()
  for (const plan of plans) {
    if (plan.slots.length === 0) continue
    const orderedSlots = plan.slots
      .slice()
      .sort((left, right) => left.questionIndex - right.questionIndex)
    slotsByItemNumber.set(plan.number, orderedSlots)
    byItemNumberAll.set(plan.number, orderedSlots.map((slot) => slot.decision))
    byItemNumber.set(plan.number, orderedSlots[0]!.decision)
  }
  const unmatched = sortedOpen.filter((decision) => !used.has(decision.decisionId))
  return { byItemNumber, byItemNumberAll, slotsByItemNumber, unmatched }
}


export type SharedAnswerInput = {
  chatId: string
  itemNumber: number | null
  itemVersion: number
  decisionId?: string
  decisionIds?: string[]
  clientRequestId?: string
  /** Optional immediate interrupt (`--now`); false unless explicitly true. */
  now: boolean
  answers: { questionIndex: number; optionIndexes: number[]; text?: string; decisionId?: string }[]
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
  decisionIds?: string[]
  skippedClosedDecisionIds?: string[]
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
  let decisionIds: string[] | undefined
  if (record.decisionIds !== undefined && record.decisionIds !== null) {
    if (!Array.isArray(record.decisionIds) || record.decisionIds.length === 0) {
      return { ok: false, error: '待确认记录编号无效' }
    }
    const parsedIds: string[] = []
    const seenIds = new Set<string>()
    for (const rawId of record.decisionIds) {
      if (typeof rawId !== 'string') return { ok: false, error: '待确认记录编号无效' }
      const trimmed = rawId.trim()
      if (trimmed.length === 0 || trimmed.length > 128) return { ok: false, error: '待确认记录编号无效' }
      if (seenIds.has(trimmed)) continue
      seenIds.add(trimmed)
      parsedIds.push(trimmed)
    }
    if (parsedIds.length === 0) return { ok: false, error: '待确认记录编号无效' }
    decisionIds = parsedIds
  }
  if (decisionId && decisionIds && !decisionIds.includes(decisionId)) {
    return { ok: false, error: '待确认记录编号冲突' }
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
  } else if (!decisionId && (!decisionIds || decisionIds.length === 0)) {
    return { ok: false, error: '缺少 decisionId' }
  }
  if (!Array.isArray(record.answers) || record.answers.length === 0) {
    return { ok: false, error: '请选择拍板选项' }
  }
  const answers: SharedAnswerInput['answers'] = []
  const seenAnswerDecisionIds = new Set<string>()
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
    let answerDecisionId: string | undefined
    if (entry.decisionId !== undefined && entry.decisionId !== null) {
      if (typeof entry.decisionId !== 'string') return { ok: false, error: '待确认记录编号无效' }
      const trimmed = entry.decisionId.trim()
      if (trimmed.length === 0 || trimmed.length > 128) return { ok: false, error: '待确认记录编号无效' }
      const effectiveIds = decisionIds ?? (decisionId ? [decisionId] : [])
      if (effectiveIds.length === 0) return { ok: false, error: '逐题 decisionId 缺少顶层绑定' }
      if (!effectiveIds.includes(trimmed)) {
        return { ok: false, error: '待确认记录编号冲突' }
      }
      if (seenAnswerDecisionIds.has(trimmed)) return { ok: false, error: '同一条目待确认记录编号重复' }
      seenAnswerDecisionIds.add(trimmed)
      answerDecisionId = trimmed
    }
    answers.push({
      questionIndex: entry.questionIndex,
      optionIndexes,
      ...(text !== undefined ? { text } : {}),
      ...(answerDecisionId ? { decisionId: answerDecisionId } : {}),
    })
  }
  return {
    ok: true,
    value: {
      chatId,
      itemNumber,
      itemVersion,
      ...(decisionId ? { decisionId } : {}),
      ...(decisionIds ? { decisionIds } : {}),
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
  decisionIds?: string[]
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
    const entryDecisionIds = new Set<string>()
    if (entry.decisionId) entryDecisionIds.add(entry.decisionId)
    for (const decisionId of entry.decisionIds ?? []) entryDecisionIds.add(decisionId)
    for (const answer of entry.answers) {
      if (answer.decisionId) entryDecisionIds.add(answer.decisionId)
    }
    for (const decisionId of entryDecisionIds) {
      if (seenDecisionIds.has(decisionId)) return { ok: false, error: '同批待确认记录编号重复' }
      seenDecisionIds.add(decisionId)
    }
    entries.push({
      itemNumber: entry.itemNumber,
      itemVersion: entry.itemVersion,
      ...(entry.decisionId ? { decisionId: entry.decisionId } : {}),
      ...(entry.decisionIds ? { decisionIds: entry.decisionIds } : {}),
      answers: entry.answers,
    })
  }
  return { ok: true, value: { chatId, entries, now, ...(clientRequestId ? { clientRequestId } : {}) } }
}


/** Canonical idempotency key: field/entry order and option order never change its meaning. */
const canonicalDecisionIdsOfEntry = (entry: {
  decisionId?: string
  decisionIds?: string[]
}): string[] => {
  const ids = entry.decisionIds && entry.decisionIds.length > 0
    ? entry.decisionIds.slice()
    : entry.decisionId
      ? [entry.decisionId]
      : []
  return [...new Set(ids)].sort()
}

const effectiveDecisionIdsOf = (input: {
  decisionId?: string
  decisionIds?: string[]
}): string[] => {
  const ids = input.decisionIds && input.decisionIds.length > 0
    ? input.decisionIds
    : input.decisionId
      ? [input.decisionId]
      : []
  return [...new Set(ids)]
}

const decisionMatchesQuestionPrompt = (
  decision: StoredDecision,
  question: MobileDecisionQuestion | undefined,
): boolean => {
  if (!question) return false
  const ask = normalizeNeedsYouAsk(decision.ask)
  const prompt = normalizeNeedsYouAsk(question.question ?? '')
  return ask.length > 0 && prompt.length > 0 && ask === prompt
}

const decisionMatchesQuestion = (
  decision: StoredDecision,
  question: MobileDecisionQuestion | undefined,
): boolean => {
  if (!question || !decisionMatchesQuestionPrompt(decision, question)) return false
  const decisionOptions = normalizedOptionLabelSet(decision.options)
  const questionOptions = normalizedOptionLabelSet(question.options)
  if (decisionOptions.length > 0 && questionOptions.length > 0) {
    return sameOptionLabelSet(decisionOptions, questionOptions)
  }
  return true
}

type ItemDecisionBindingFailure = {
  kind: 'decision_not_found' | 'decision_closed' | 'decision_mismatch' | 'invalid_answers'
  message: string
  decisionId?: string
}

type ItemDecisionBindingResult =
  | { ok: false; failure: ItemDecisionBindingFailure }
  | {
      ok: true
      activeSlots: DecisionSlot[]
      activeDecisionIds: string[]
      skippedClosedDecisionIds: string[]
      answers: SharedAnswerInput['answers']
    }

/**
 * Single shared binding validator for item-scoped single and batch submits. It enforces same-chat
 * ownership, full coverage of the server's current open bound decision set whenever the client
 * supplies any decision id, locks early-closed explicit sub-question slots, validates per-answer
 * decision ids against their bound question, and requires every open bound sub-question to be answered
 * whenever a multi-decision binding set is involved.
 */
const validateItemDecisionBinding = (params: {
  itemNumber: number
  rawItem: RawItem
  questions: readonly MobileDecisionQuestion[]
  answers: SharedAnswerInput['answers']
  submittedDecisionIds: readonly string[]
  scopedDecisions: readonly StoredDecision[]
  assignment: DecisionAssignment
}): ItemDecisionBindingResult => {
  const {
    itemNumber,
    rawItem,
    questions,
    answers,
    submittedDecisionIds,
    scopedDecisions,
    assignment,
  } = params
  const serverOpenSlots = assignment.slotsByItemNumber.get(itemNumber) ?? []
  const serverOpenIds = serverOpenSlots.map((slot) => slot.decision.decisionId)
  const submittedIds = [...new Set(submittedDecisionIds)]
  const multiSubmit = submittedIds.length >= 2
  const skippedClosedDecisionIds: string[] = []
  const activeSubmitted = new Set<string>()
  const decisionById = new Map(scopedDecisions.map((decision) => [decision.decisionId, decision]))

  if (submittedIds.length > 0) {
    for (const id of submittedIds) {
      const existing = decisionById.get(id)
      if (!existing) {
        return { ok: false, failure: { kind: 'decision_not_found', message: '找不到该待确认记录', decisionId: id } }
      }
      if (existing.status !== 'open') {
        if (!multiSubmit) {
          return { ok: false, failure: { kind: 'decision_closed', message: '该待确认记录已处理', decisionId: id } }
        }
        if (!skippedClosedDecisionIds.includes(id)) skippedClosedDecisionIds.push(id)
        continue
      }
      if (!serverOpenIds.includes(id)) {
        return { ok: false, failure: { kind: 'decision_mismatch', message: 'decisionId 与该拍板项不匹配', decisionId: id } }
      }
      activeSubmitted.add(id)
    }
    const missing = serverOpenIds.filter((id) => !activeSubmitted.has(id))
    if (missing.length > 0) {
      return {
        ok: false,
        failure: {
          kind: 'decision_mismatch',
          message: `该拍板项仍有未覆盖的待确认记录（缺少 ${missing.join(',')}），请刷新后重试`,
        },
      }
    }
  } else if (answers.some((answer) => Boolean(answer.decisionId && String(answer.decisionId).trim().length > 0))) {
    // A per-answer decisionId is never trusted or promoted without a validated top-level binding.
    return {
      ok: false,
      failure: { kind: 'invalid_answers', message: '逐题 decisionId 缺少顶层 decisionIds 绑定' },
    }
  } else if (serverOpenIds.length >= 2) {
    // A pure item-only submit cannot safely identify which of several bound decisions it answers.
    return {
      ok: false,
      failure: {
        kind: 'decision_mismatch',
        message: '该待确认项绑定多条决策，请刷新后重新提交',
      },
    }
  }

  const declaredByQuestion = new Map<number, string>()
  const declaredByDecision = new Map<string, number>()
  for (const answer of answers) {
    const raw = typeof answer.decisionId === 'string' ? answer.decisionId.trim() : ''
    if (!raw) continue
    if (submittedIds.length === 0 || !submittedIds.includes(raw)) {
      return {
        ok: false,
        failure: { kind: 'invalid_answers', message: '逐题 decisionId 必须属于本次提交的 decisionIds' },
      }
    }
    if (declaredByDecision.has(raw)) {
      return { ok: false, failure: { kind: 'invalid_answers', message: '同一条目待确认记录编号重复' } }
    }
    if (declaredByQuestion.has(answer.questionIndex)) {
      return { ok: false, failure: { kind: 'invalid_answers', message: '同一子题不能绑定多个 decisionId' } }
    }
    declaredByQuestion.set(answer.questionIndex, raw)
    declaredByDecision.set(raw, answer.questionIndex)
  }

  const hasAmbiguousPrompts = (() => {
    const seen = new Set<string>()
    for (const question of questions) {
      const prompt = normalizeNeedsYouAsk(question.question ?? '')
      if (prompt.length === 0) continue
      if (seen.has(prompt)) return true
      seen.add(prompt)
    }
    return false
  })()
  if (
    skippedClosedDecisionIds.length > 0 &&
    hasAmbiguousPrompts &&
    [...activeSubmitted].some((id) => !declaredByDecision.has(id))
  ) {
    // Early close left identical-prompt sub-questions ambiguous; omitting per-answer decisionId could
    // dispatch a closed question's answer to the wrong remaining open decision.
    return {
      ok: false,
      failure: {
        kind: 'decision_mismatch',
        message: '该拍板项存在同名子题且已有决策提前关闭，请刷新后按最新题目逐题作答',
      },
    }
  }

  const serverSlotAt = (decisionId: string, questionIndex: number): DecisionSlot | undefined =>
    serverOpenSlots.find(
      (slot) => slot.decision.decisionId === decisionId && slot.questionIndex === questionIndex,
    )

  const originalSlots =
    skippedClosedDecisionIds.length > 0
      ? assignDecisionsToItems(
          [rawItem],
          [
            ...scopedDecisions.filter((decision) => decision.status === 'open'),
            ...skippedClosedDecisionIds.map((id) => decisionById.get(id)!),
          ],
        ).slotsByItemNumber.get(itemNumber) ?? []
      : null

  const validDeclaredQuestion = (decision: StoredDecision, questionIndex: number): boolean => {
    if (questionIndex < 0) return false
    if (questions.length === 0) return questionIndex === 0
    if (questionIndex >= questions.length) return false
    // Trust the server assignment's real slot (Pass 1/2/3), even when Pass 2 matched the same prompt
    // with slightly different option labels.
    if (serverSlotAt(decision.decisionId, questionIndex)) return true
    // Only for an early-close re-layout that no longer hits the same server index, fall back to the
    // normalized prompt semantics (again without rejecting legitimate Pass 2 option adjustments).
    if (skippedClosedDecisionIds.length === 0) return false
    return decisionMatchesQuestionPrompt(decision, questions[questionIndex])
  }

  const lockedQuestionIndexes = new Set<number>()
  const activeSlotsByDecision = new Map<string, DecisionSlot>()
  for (const [decisionId, questionIndex] of declaredByDecision) {
    const existing = decisionById.get(decisionId)!
    if (originalSlots) {
      const originalAtQuestion = originalSlots.find((slot) => slot.questionIndex === questionIndex)
      const originalForDecision = originalSlots.find(
        (slot) => slot.decision.decisionId === decisionId,
      )
      if (
        (originalAtQuestion && originalAtQuestion.decision.decisionId !== decisionId) ||
        (originalForDecision && originalForDecision.questionIndex !== questionIndex)
      ) {
        return {
          ok: false,
          failure: { kind: 'decision_mismatch', message: '逐题 decisionId 与对应子题不匹配', decisionId },
        }
      }
    }
    if (!validDeclaredQuestion(existing, questionIndex)) {
      return {
        ok: false,
        failure: { kind: 'decision_mismatch', message: '逐题 decisionId 与对应子题不匹配', decisionId },
      }
    }
    if (existing.status !== 'open') {
      lockedQuestionIndexes.add(questionIndex)
      continue
    }
    activeSlotsByDecision.set(decisionId, { questionIndex, decision: existing })
  }

  const usedQuestionIndexes = new Set(lockedQuestionIndexes)
  for (const slot of activeSlotsByDecision.values()) {
    if (slot.questionIndex >= 0) usedQuestionIndexes.add(slot.questionIndex)
  }

  for (const id of activeSubmitted) {
    if (activeSlotsByDecision.has(id)) continue
    const decision = decisionById.get(id)!
    const serverSlot = serverOpenSlots.find((slot) => slot.decision.decisionId === id)
    let chosen: number | null = null
    if (
      serverSlot &&
      serverSlot.questionIndex >= 0 &&
      !usedQuestionIndexes.has(serverSlot.questionIndex)
    ) {
      chosen = serverSlot.questionIndex
    } else {
      for (let questionIndex = 0; questionIndex < questions.length; questionIndex += 1) {
        if (usedQuestionIndexes.has(questionIndex)) continue
        if (decisionMatchesQuestion(decision, questions[questionIndex])) {
          chosen = questionIndex
          break
        }
      }
    }
    if (chosen === null && serverSlot && serverSlot.questionIndex < 0) chosen = -1
    if (chosen === null) {
      return {
        ok: false,
        failure: { kind: 'decision_mismatch', message: 'decisionId 与该拍板项不匹配', decisionId: id },
      }
    }
    activeSlotsByDecision.set(id, { questionIndex: chosen, decision })
    if (chosen >= 0) usedQuestionIndexes.add(chosen)
  }

  const activeSlots = [...activeSlotsByDecision.values()].sort(
    (left, right) => left.questionIndex - right.questionIndex,
  )
  const activeDecisionIds = activeSlots.map((slot) => slot.decision.decisionId)
  const openSlotsForCompleteness = submittedIds.length > 0 ? activeSlots : serverOpenSlots
  const openQuestionSlots = openSlotsForCompleteness.filter((slot) => slot.questionIndex >= 0)
  const requiresPerSlotAnswers =
    submittedIds.length >= 2 ||
    skippedClosedDecisionIds.length > 0 ||
    serverOpenSlots.some((slot) => slot.questionIndex >= 0)
  if (requiresPerSlotAnswers) {
    for (const slot of openQuestionSlots) {
      const matching = answers.filter(
        (answer) =>
          answer.questionIndex === slot.questionIndex &&
          (answer.optionIndexes.length > 0 ||
            (typeof answer.text === 'string' && answer.text.trim().length > 0)),
      )
      if (matching.length !== 1) {
        return {
          ok: false,
          failure: { kind: 'invalid_answers', message: '请先完成全部待拍板子题再提交' },
        }
      }
    }
  }

  const attachAnswerDecisionIds = activeDecisionIds.length >= 2 || skippedClosedDecisionIds.length > 0
  const boundAnswers: SharedAnswerInput['answers'] = attachAnswerDecisionIds
    ? answers.map((answer) => {
        const slot = activeSlots.find(
          (candidate) => candidate.questionIndex >= 0 && candidate.questionIndex === answer.questionIndex,
        )
        const boundId = slot?.decision.decisionId
        return {
          questionIndex: answer.questionIndex,
          optionIndexes: answer.optionIndexes,
          ...(answer.text !== undefined ? { text: answer.text } : {}),
          ...(boundId ? { decisionId: boundId } : {}),
        }
      })
    : answers.map((answer) => ({
        questionIndex: answer.questionIndex,
        optionIndexes: answer.optionIndexes,
        ...(answer.text !== undefined ? { text: answer.text } : {}),
      }))

  return {
    ok: true,
    activeSlots,
    activeDecisionIds,
    skippedClosedDecisionIds,
    answers: boundAnswers,
  }
}

const outcomeForBindingFailure = (failure: ItemDecisionBindingFailure): SharedAnswerOutcome => {
  if (failure.kind === 'decision_not_found') {
    return { ok: false, status: 404, code: 'decision_not_found', error: failure.message }
  }
  if (failure.kind === 'decision_closed') {
    return {
      ok: false,
      status: 409,
      code: 'decision_closed',
      conflict: 'decision_closed',
      error: failure.message,
    }
  }
  if (failure.kind === 'decision_mismatch') {
    return { ok: false, status: 409, code: 'decision_mismatch', error: failure.message }
  }
  return { ok: false, status: 400, code: 'invalid_answers', error: failure.message }
}

export const batchIdempotencyKey = (input: ParsedBatchInput): string => {
  if (!input.clientRequestId) return ''
  const wanted = normalizeSessionId(input.chatId) ?? input.chatId.toLowerCase()
  const canonical = input.entries
    .map((entry) => {
      const sortedIds = canonicalDecisionIdsOfEntry(entry)
      const canonicalDecisionId = sortedIds.length === 1 ? (entry.decisionId ?? sortedIds[0]!) : null
      return {
        itemNumber: entry.itemNumber,
        itemVersion: entry.itemNumber !== null ? entry.itemVersion : null,
        decisionId: canonicalDecisionId,
        ...(sortedIds.length > 1 ? { decisionIds: sortedIds } : {}),
        answers: [...entry.answers]
          .map((answer) => ({
            questionIndex: answer.questionIndex,
            optionIndexes: [...answer.optionIndexes].sort((a, b) => a - b),
            text: answer.text ?? null,
            ...(answer.decisionId ? { decisionId: answer.decisionId } : {}),
          }))
          .sort((a, b) => a.questionIndex - b.questionIndex),
      }
    })
    .sort((a, b) => {
      if (a.itemNumber !== null && b.itemNumber !== null) return a.itemNumber - b.itemNumber
      if (a.itemNumber !== null) return -1
      if (b.itemNumber !== null) return 1
      const keyOf = (entry: { decisionId: string | null; decisionIds?: string[] }): string =>
        entry.decisionId ?? (entry.decisionIds ? JSON.stringify(entry.decisionIds) : '')
      return keyOf(a).localeCompare(keyOf(b))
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
    const sortedDecisionIds = [...new Set(effectiveDecisionIdsOf(input))].sort()
    const idempotencyKey = input.clientRequestId
      ? `${wantedChat}:${input.clientRequestId}:${input.itemNumber ?? ''}:${input.itemVersion}:${
          JSON.stringify(sortedDecisionIds)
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
          const submittedDecisionIds = effectiveDecisionIdsOf(input)
          const scopedDecisions = deps.getDecisions().filter((candidate) => {
            const sessionId = normalizeSessionId(candidate.sessionId) ?? candidate.sessionId.toLowerCase()
            const targetId = normalizeSessionId(candidate.targetChatId) ?? candidate.targetChatId.toLowerCase()
            return sessionId === normalizedChat || targetId === normalizedChat
          })
          const scopedOpen = scopedDecisions.filter((candidate) => candidate.status === 'open')
          const chatItems = rawItems.filter(
            (candidate) => (normalizeSessionId(candidate.chat?.id) ?? '') === normalizedChat,
          )
          const assignment = assignDecisionsToItems(chatItems, scopedOpen)
          const binding = validateItemDecisionBinding({
            itemNumber: input.itemNumber,
            rawItem: item,
            questions: decisions,
            answers: input.answers,
            submittedDecisionIds,
            scopedDecisions,
            assignment,
          })
          if (!binding.ok) return outcomeForBindingFailure(binding.failure)
          const multiDecisionSubmit = submittedDecisionIds.length >= 2
          if (multiDecisionSubmit) {
            const message = buildOwnerAnswerMessage({
              chatId: info.chatId,
              itemNumber: input.itemNumber,
              itemVersion: input.itemVersion,
              itemTitle: normalizedItem.title,
              ...(binding.activeDecisionIds.length > 0 ? { decisionIds: binding.activeDecisionIds } : {}),
              ...(binding.skippedClosedDecisionIds.length > 0
                ? { skippedClosedDecisionIds: binding.skippedClosedDecisionIds }
                : {}),
              questions: decisions,
              answers: binding.answers,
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
              ...(binding.activeDecisionIds.length > 0 ? { decisionIds: binding.activeDecisionIds } : {}),
              ...(binding.skippedClosedDecisionIds.length > 0
                ? { skippedClosedDecisionIds: binding.skippedClosedDecisionIds }
                : {}),
              sentAt: deps.now(),
            }
          }
          const singleDecisionId = submittedDecisionIds[0]
          const message = buildOwnerAnswerMessage({
            chatId: info.chatId,
            itemNumber: input.itemNumber,
            itemVersion: input.itemVersion,
            itemTitle: normalizedItem.title,
            ...(singleDecisionId ? { decisionId: singleDecisionId } : {}),
            questions: decisions,
            answers: binding.answers,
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
            ...(singleDecisionId ? { decisionId: singleDecisionId } : {}),
            sentAt: deps.now(),
          }
        }
        const standaloneDecisionIds = effectiveDecisionIdsOf(input)
        if (standaloneDecisionIds.length > 1) {
          return {
            ok: false,
            status: 400,
            code: 'invalid_answers',
            error: '多决策提交必须指定拍板项',
          }
        }
        const decisionId = standaloneDecisionIds[0] as string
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
        if (
          input.answers.some((answer) => {
            const bound = typeof answer.decisionId === 'string' ? answer.decisionId.trim() : ''
            return bound.length > 0 && bound !== decisionId
          })
        ) {
          return {
            ok: false,
            status: 400,
            code: 'invalid_answers',
            error: '逐题 decisionId 必须属于本次提交的 decisionIds',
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
        const batchScopedDecisions = decisionsSnapshot.filter((decision) => {
          const sessionId = normalizeSessionId(decision.sessionId) ?? decision.sessionId.toLowerCase()
          const targetId = normalizeSessionId(decision.targetChatId) ?? decision.targetChatId.toLowerCase()
          return sessionId === normalizedChat || targetId === normalizedChat
        })
        const batchScopedOpen = batchScopedDecisions.filter((decision) => decision.status === 'open')
        const batchChatItems = rawItems.filter(
          (candidate) => (normalizeSessionId(candidate.chat?.id) ?? '') === normalizedChat,
        )
        const batchAssignment = assignDecisionsToItems(batchChatItems, batchScopedOpen)
        const conflicts: NeedsYouBatchConflict[] = []
        const prepared: {
          entry: ParsedBatchEntry
          itemTitle?: string
          questions: MobileDecisionQuestion[]
          decisionId?: string
          decisionIds?: string[]
          skippedClosedDecisionIds?: string[]
          answers: SharedAnswerInput['answers']
        }[] = []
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
          const submittedDecisionIds = effectiveDecisionIdsOf(entry)
          const multiDecisionEntry = submittedDecisionIds.length >= 2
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
            const questions = normalizedItem.question?.decisions ?? []
            const invalid = validateSharedAnswers(questions, entry.answers)
            if (invalid) {
              conflicts.push({ index, itemNumber, code: 'invalid_entry', message: invalid })
              return
            }
            const binding = validateItemDecisionBinding({
              itemNumber,
              rawItem: item,
              questions,
              answers: entry.answers,
              submittedDecisionIds,
              scopedDecisions: batchScopedDecisions,
              assignment: batchAssignment,
            })
            if (!binding.ok) {
              const failure = binding.failure
              conflicts.push({
                index,
                itemNumber,
                ...(failure.decisionId ? { decisionId: failure.decisionId } : {}),
                code:
                  failure.kind === 'decision_not_found'
                    ? 'not_found'
                    : failure.kind === 'decision_closed'
                      ? 'decision_closed'
                      : 'invalid_entry',
                message: failure.message,
              })
              return
            }
            const singleDecisionId = multiDecisionEntry ? undefined : submittedDecisionIds[0]
            prepared.push({
              entry,
              itemTitle: normalizedItem.title,
              questions,
              ...(multiDecisionEntry
                ? binding.activeDecisionIds.length > 0
                  ? { decisionIds: binding.activeDecisionIds }
                  : {}
                : singleDecisionId
                  ? { decisionId: singleDecisionId }
                  : {}),
              ...(binding.skippedClosedDecisionIds.length > 0
                ? { skippedClosedDecisionIds: binding.skippedClosedDecisionIds }
                : {}),
              answers: binding.answers,
            })
            return
          }
          if (multiDecisionEntry) {
            conflicts.push({ index, code: 'invalid_entry', message: '多决策提交必须指定拍板项' })
            return
          }
          const decisionId = submittedDecisionIds[0]
          if (!decisionId) {
            conflicts.push({ index, code: 'invalid_entry', message: '缺少待确认记录编号' })
            return
          }
          const foundDecision = decisionsSnapshot.find(
            (candidate) =>
              candidate.decisionId === decisionId &&
              ((normalizeSessionId(candidate.sessionId) ?? '') === normalizedChat ||
                (normalizeSessionId(candidate.targetChatId) ?? '') === normalizedChat),
          )
          if (!foundDecision) {
            conflicts.push({
              index,
              decisionId,
              code: 'not_found',
              message: '找不到该待确认记录',
            })
            return
          }
          if (foundDecision.status !== 'open') {
            conflicts.push({
              index,
              decisionId,
              code: 'decision_closed',
              message: '该待确认记录已处理',
            })
            return
          }
          if (
            entry.answers.some((answer) => {
              const bound = typeof answer.decisionId === 'string' ? answer.decisionId.trim() : ''
              return bound.length > 0 && bound !== decisionId
            })
          ) {
            conflicts.push({
              index,
              decisionId,
              code: 'invalid_entry',
              message: '逐题 decisionId 必须属于本次提交的 decisionIds',
            })
            return
          }
          const storedQuestion = storedQuestionFor(foundDecision)
          const invalid = validateSharedAnswers([storedQuestion], entry.answers)
          if (invalid) {
            conflicts.push({ index, decisionId, code: 'invalid_entry', message: invalid })
            return
          }
          prepared.push({
            entry,
            itemTitle: foundDecision.ask,
            questions: [storedQuestion],
            decisionId,
            answers: entry.answers,
          })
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
          entries: prepared.map(
            ({
              entry,
              itemTitle,
              questions,
              decisionId,
              decisionIds,
              skippedClosedDecisionIds,
              answers,
            }) => ({
              ...(entry.itemNumber !== null ? { itemNumber: entry.itemNumber, itemVersion: entry.itemVersion } : {}),
              ...(decisionId ? { decisionId } : {}),
              ...(decisionIds ? { decisionIds } : {}),
              ...(skippedClosedDecisionIds ? { skippedClosedDecisionIds } : {}),
              ...(itemTitle ? { itemTitle } : {}),
              questions,
              answers,
            }),
          ),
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
