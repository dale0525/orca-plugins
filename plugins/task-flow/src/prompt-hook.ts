// The `agent.prompt.before` protocol. Two deterministic text blocks — one keeps a downstream bot
// from raising `needs-you` noise, one closes a session the cascade cleanup is reclaiming — plus
// the decision of whether a prompt is even in the chain. Pure: no clock, no IO, no randomness.
import {
  CLEANUP_MARKER,
  CLEANUP_PROTOCOL_MARKER,
  DOWNGRADE_MARKER,
  ORCHESTRATOR_STATE_MARKER,
  OWNER_ANSWER_MARKER,
  OWNER_ANSWER_PROTOCOL_MARKER,
  PROTOCOL_MARKER,
  WATCHDOG_ESCALATE_MARKER,
  WATCHDOG_MARKER,
  buildReturnCommand,
} from './protocol.ts'
import { buildOwnerAnswerBlock } from './mobile-chat.ts'

export { buildOwnerAnswerBlock }

export type PromptHookEvent = {
  agent: string | null
  terminalId: string
  prompt: string
  inputKind: 'driving' | 'orchestration' | 'launch'
}

export type PromptHookContext = {
  enabled: boolean
  /** The configured orchestrator bot; empty means the hook stays out of the way. */
  orchestratorBot: string
  /** Every chat id the orchestrator bot owns, from the latest snapshot. */
  orchestratorChatIds: string[]
  /** Chat ids known to sit downstream in the same chain. */
  chainChatIds?: string[]
}

export type PromptHookDecision =
  | { action: 'pass'; reason: string }
  | { action: 'inject'; kind: 'protocol' | 'cleanup' | 'owner-answer'; prompt: string; reason: string }

const SESSION_ID_PATTERN = /orca_session_id:([A-Za-z0-9._-]{4,})/g
/** Orca's mail preamble starts with `──── From: …`; a `From:` line is the same header unboxed. */
const FROM_HEADER = /^(?:─+\s*)?From:/
const SUBJECT_HEADER = /^Subject:/
/** The message type is the last parenthesised token of the `From:` header, e.g. `(handoff)`. */
const MESSAGE_TYPE = /\(([a-z_]+)\)[^()]*$/
/** Mail types that answer a dispatch instead of being one: never a downstream instruction. */
const REPLY_MESSAGE_TYPES = new Set(['reply', 'status', 'worker_done'])

function firstLineMatching(prompt: string, pattern: RegExp): string | null {
  for (const line of prompt.split('\n')) {
    if (pattern.test(line)) return line
  }
  return null
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Whether a prompt is a real deterministic owner-answer message: the marker must start a line and be
 * followed by a structure line (`itemNumber:` or `decisionId:`). An ordinary message that merely
 * quotes the marker inline is never treated as an owner answer.
 */
export function detectOwnerAnswerPrompt(prompt: string): 'item' | 'decision' | null {
  const markerLine = new RegExp(`(?:^|\\r?\\n)${escapeRegExp(OWNER_ANSWER_MARKER)}\\r?\\n`)
  const match = markerLine.exec(prompt)
  if (!match) return null
  const tail = prompt.slice(match.index + match[0].length)
  const hasItem = /(?:^|\r?\n)itemNumber:\s*\d+/.test(tail)
  const hasDecision = /(?:^|\r?\n)decisionId:\s*\S+/.test(tail)
  if (!hasItem && !hasDecision) return null
  return hasItem ? 'item' : 'decision'
}

/**
 * The dispatch header line, or null. Everything below reads the header only: a `orca_session_id:`
 * quoted inside a task body says nothing about who dispatched the prompt.
 */
export function dispatchHeaderLine(prompt: string): string | null {
  return firstLineMatching(prompt, FROM_HEADER)
}

/** The message type of a dispatch header (`handoff`, `question`, `reply`, …), or null. */
export function dispatchMessageType(prompt: string): string | null {
  const header = dispatchHeaderLine(prompt)
  if (!header) return null
  return header.match(MESSAGE_TYPE)?.[1]?.toLowerCase() ?? null
}

/** Every `orca_session_id:` the dispatch header names, folded to bare lowercase ids. */
export function extractOriginSessionIds(prompt: string): string[] {
  const header = dispatchHeaderLine(prompt)
  if (!header) return []
  const ids = new Set<string>()
  for (const match of header.matchAll(SESSION_ID_PATTERN)) {
    const id = match[1]?.toLowerCase()
    if (id) ids.add(id)
  }
  return [...ids]
}

/** Orca's orchestration dispatch preamble names both sides of the mail. */
export function isOrchestrationDispatchPrompt(prompt: string): boolean {
  return dispatchHeaderLine(prompt) !== null
}

/** The markers a cleanup dispatch carries: the sender's own marker, plus the legacy subject tag. */
const CLEANUP_SUBJECT_MARKERS = [CLEANUP_MARKER, '[orchestrator:cleanup]']

/**
 * A cleanup dispatch is recognised by a deterministic marker only — never by prose. A normal task
 * that happens to say「关闭本会话」in its body is still a normal task.
 */
export function isCleanupDispatch(prompt: string): boolean {
  if (prompt.includes(CLEANUP_MARKER)) return true
  const subject = firstLineMatching(prompt, SUBJECT_HEADER)
  return subject !== null && CLEANUP_SUBJECT_MARKERS.some((marker) => subject.includes(marker))
}

export function buildProtocolBlock(orchestratorSessionId?: string): string {
  return [
    PROTOCOL_MARKER,
    '本会话受编排 Bot 管理，请遵守以下确定性状态流转协议（硬规则，第二道防线）：',
    '1. 禁止把本会话名下的 Item 设为 needs-you 去打扰 owner；需要 owner 决策时，调用 MCP 工具 `taskflow_request_decision`（ask ≤ 140 字符，附 options/context），由编排 Bot 在编排会话创建标准待确认卡片。',
    `2. 交付完成时，回传统一用定向命令送回原编排会话：${buildReturnCommand(orchestratorSessionId ?? '')}（多行用 --body-file <文件>）；若来信方为 plugin:task-flow（无收件箱），请勿用 orca orchestration reply，否则会报 terminal_not_found。`,
    '3. 本会话的保活 Item 一律保持在 planned，不要设为 in_progress 制造假忙态；派单使用 `taskflow_dispatch`，回传拍板结果使用 `taskflow_answer_decision`，确认结清后使用 `taskflow_close_downstream`。',
    '4. 不要启动派发范围之外的 Worker；需要并行时先向编排 Bot 申请。',
    `5. 若收到带 ${DOWNGRADE_MARKER} 的纠偏指令，立即把 needs-you Item 改回 planned，并改用 \`taskflow_request_decision\` 上报。`,
  ].join('\n')
}

export function buildCleanupBlock(orchestratorSessionId?: string): string {
  return [
    CLEANUP_PROTOCOL_MARKER,
    '本次派发是清理关闭指令，请按以下确定性顺序执行，然后结束本轮：',
    '1. 把本会话名下所有未关闭的 Item 逐个关闭（`orca bot item done`，或 `orca bot item cancel` 并给出原因）。',
    '2. 不再启动任何新 Worker，不再新建 Item。',
    `3. 如需保留结论，回传统一用定向命令送回原编排会话：${buildReturnCommand(orchestratorSessionId ?? '')}（多行用 --body-file <文件>）；若来信方为 plugin:task-flow（无收件箱），请勿用 orca orchestration reply，否则会报 terminal_not_found。`,
    '4. 立即结束本轮回复，不要继续调用工具，以便 Orca 原生回收本会话。',
  ].join('\n')
}

/** Appends the block once, keyed on its own marker line; a marked prompt is left untouched. */
export function injectBlock(prompt: string, block: string): string {
  const marker = block.split('\n')[0] ?? ''
  if (marker.length > 0 && prompt.includes(marker)) return prompt
  return `${prompt.replace(/\s+$/, '')}\n\n${block}\n`
}

/**
 * A concise three-state reminder for the orchestrator bot, appended only to a downstream (status) or
 * (reply) report. It is generic (no private bot names) and idempotent on its own marker, so a re-sent
 * or already-annotated prompt is never doubled.
 */
export function buildOrchestratorStateHint(): string {
  return [
    ORCHESTRATOR_STATE_MARKER,
    '本条为下游 Bot 回信。回传 owner 前，请把本会话状态置为以下四态之一：推进中（working：已转发/后台仍在推进、仅阶段性进展）；待你确认（waiting_user：阶段或最终成果待 owner 审阅、或需 owner 拍板决策）；异常阻塞（blocked：报错失败、额度耗尽、权限/凭据/环境缺失无法继续）；已完成（done：本分支已交付完成）。',
    'current_action 用覆盖式一句话写最新现状（≤60 字），严禁追加流水账。',
    '不要给下游追加任何限制协议，也不要无条件改成 waiting_user——只在确需 owner 行动时才置 waiting_user。',
  ].join('\n')
}

/** Whether a prompt is a downstream (status)/(reply) report that should carry the three-state hint. */
export function shouldAppendOrchestratorHint(prompt: string): boolean {
  if (prompt.includes(ORCHESTRATOR_STATE_MARKER)) return false
  // The watchdog's own nudge/escalation is addressed to the orchestrator; it is not a downstream reply.
  if (prompt.includes(WATCHDOG_MARKER) || prompt.includes(WATCHDOG_ESCALATE_MARKER)) return false
  // The downgrade correction is a single-command instruction to the downstream bot, not a report.
  if (prompt.includes(DOWNGRADE_MARKER)) return false
  if (!isOrchestrationDispatchPrompt(prompt)) return false
  const type = dispatchMessageType(prompt)
  return type === 'status' || type === 'reply'
}

/** Append the three-state hint to a downstream report (idempotent). */
export function appendOrchestratorStateHint(prompt: string): string {
  return injectBlock(prompt, buildOrchestratorStateHint())
}

export function decidePromptHook(
  event: PromptHookEvent,
  context: PromptHookContext,
): PromptHookDecision {
  if (!context.enabled) return { action: 'pass', reason: '协议注入已关闭' }
  if (context.orchestratorBot.trim().length === 0) {
    return { action: 'pass', reason: '未配置编排 Bot' }
  }
  // The mobile board's deterministic owner-answer message carries its own marker and is addressed
  // to the orchestrator; it is gated by the global switch and configured orchestrator bot, never by
  // inputKind or dispatch shape. Only a strict line-start marker plus structure line qualifies.
  const ownerAnswerKind = detectOwnerAnswerPrompt(event.prompt)
  if (ownerAnswerKind !== null) {
    if (event.prompt.includes(OWNER_ANSWER_PROTOCOL_MARKER)) {
      return { action: 'pass', reason: '已包含 owner 拍板协议块' }
    }
    return {
      action: 'inject',
      kind: 'owner-answer',
      prompt: injectBlock(event.prompt, buildOwnerAnswerBlock(ownerAnswerKind)),
      reason: 'owner 拍板答复',
    }
  }
  if (event.inputKind !== 'orchestration') {
    return { action: 'pass', reason: `非编排派发（${event.inputKind}）` }
  }
  // The health watchdog mails the orchestrator its own structured self-healing instructions. Those
  // are addressed *to* the orchestrator, so the downstream protocol must never be appended to them.
  if (event.prompt.includes(WATCHDOG_MARKER) || event.prompt.includes(WATCHDOG_ESCALATE_MARKER)) {
    return { action: 'pass', reason: '健康巡检自治指令' }
  }
  if (event.prompt.includes(PROTOCOL_MARKER) || event.prompt.includes(CLEANUP_PROTOCOL_MARKER)) {
    return { action: 'pass', reason: '已包含协议标记' }
  }
  if (event.prompt.includes(DOWNGRADE_MARKER)) {
    return { action: 'pass', reason: '下游 needs-you 降级纠偏指令' }
  }
  if (!isOrchestrationDispatchPrompt(event.prompt)) {
    return { action: 'pass', reason: '不是编排派发格式' }
  }
  // A downstream bot answering the orchestrator is the protocol working, not a dispatch to gate.
  const messageType = dispatchMessageType(event.prompt)
  if (messageType && REPLY_MESSAGE_TYPES.has(messageType)) {
    return { action: 'pass', reason: `下游${messageType}回信` }
  }

  const chain = new Set(
    [...context.orchestratorChatIds, ...(context.chainChatIds ?? [])]
      .map((id) => id.trim().toLowerCase())
      .filter((id) => id.length > 0),
  )
  if (chain.size === 0) return { action: 'pass', reason: '尚未拿到编排链路会话' }

  const origins = extractOriginSessionIds(event.prompt)
  const fromChain = origins.some((id) => chain.has(id))
  if (!fromChain) return { action: 'pass', reason: '派发方不在编排链路内' }

  // Prefer the origin that actually sits in the chain, so a From header naming several sessions
  // never makes the return command point at the wrong chat.
  const target = origins.find((id) => chain.has(id)) ?? origins[0]

  if (isCleanupDispatch(event.prompt)) {
    return {
      action: 'inject',
      kind: 'cleanup',
      prompt: injectBlock(event.prompt, buildCleanupBlock(target)),
      reason: '清理关闭指令',
    }
  }

  return {
    action: 'inject',
    kind: 'protocol',
    prompt: injectBlock(event.prompt, buildProtocolBlock(target)),
    reason: '编排链路下游派发',
  }
}
