// The `agent.prompt.before` protocol. Two deterministic text blocks — one keeps a downstream bot
// from raising `needs-you` noise, one closes a session the cascade cleanup is reclaiming — plus
// the decision of whether a prompt is even in the chain. Pure: no clock, no IO, no randomness.
import {
  CLEANUP_PROTOCOL_MARKER,
  CLEANUP_SUBJECT_MARKERS,
  DOWNGRADE_MARKER,
  ORCHESTRATOR_STATE_MARKER,
  OWNER_ANSWER_MARKER,
  OWNER_ANSWER_PROTOCOL_MARKER,
  PROTOCOL_MARKER,
  REPORT_MARKER,
  WATCHDOG_ESCALATE_MARKER,
  WATCHDOG_MARKER,
  buildReturnGuidance,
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
export const FROM_HEADER = /^(?:─+\s*)?From:/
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

const DISPATCH_HEADER_FIELD = /^(?:─+\s*)?(?:From|To|Cc|Bcc|Reply-To|Date|Sender|Subject|主题|发件人|收件人)\s*[:：]/iu

/** Header field lines from a real mail header block; a blank line ends the header. */
function mailHeaderLines(prompt: string): string[] {
  const lines = prompt.split(/\r?\n/)
  let index = 0
  while (index < lines.length && lines[index]!.trim().length === 0) index += 1
  if (index >= lines.length) return []
  const first = lines[index]!.trim()
  if (!FROM_HEADER.test(first) && !SUBJECT_HEADER.test(first)) return []
  const header: string[] = []
  while (index < lines.length) {
    const line = lines[index]!.trim()
    if (line.length === 0 || !DISPATCH_HEADER_FIELD.test(line)) break
    header.push(line)
    index += 1
  }
  return header
}

function subjectHeaderLine(prompt: string): string | null {
  return mailHeaderLines(prompt).find((line) => SUBJECT_HEADER.test(line)) ?? null
}

/**
 * The first non-empty line of the message body. Header fields are skipped only up to the real mail
 * header boundary (the first blank line), so a body that starts with a quoted `From:`/`Subject:`
 * block is never mistaken for the mail header.
 */
function firstBodyLine(prompt: string): string {
  const lines = prompt.split(/\r?\n/)
  let index = 0
  while (index < lines.length && lines[index]!.trim().length === 0) index += 1
  if (index >= lines.length) return ''
  if (!FROM_HEADER.test(lines[index]!.trim())) return lines[index]!.trim()
  index += 1
  while (index < lines.length) {
    const line = lines[index]!.trim()
    if (line.length === 0) {
      index += 1
      break
    }
    if (!DISPATCH_HEADER_FIELD.test(line)) break
    index += 1
  }
  while (index < lines.length && lines[index]!.trim().length === 0) index += 1
  return lines[index]?.trim() ?? ''
}

/** True only when the exact block already sits at the tail of the prompt. */
function isInjectedBlock(prompt: string, block: string): boolean {
  return prompt.trimEnd().endsWith(block)
}

const OWNER_ANSWER_HEADER_LINE = /^([A-Za-z][A-Za-z0-9]*)[ \t]*([:=])(.*)$/
const OWNER_ANSWER_HEADER_KEYS = new Set([
  'batchCount',
  'mode',
  'chatId',
  'itemNumber',
  'itemVersion',
  'decisionId',
  'decisionIds',
  'kind',
  'itemTitle',
  'title',
])

/**
 * Whether a prompt is a real deterministic owner-answer message. The marker must be the FIRST line of
 * the message, and only the contiguous header block that immediately follows it is inspected. Each header
 * line must be `Key: value` with a KNOWN key, a `:` separator and a valid value (numbers are pure
 * integers), and no key may repeat. If any `batchCount`/`mode` line appears (a batch-intent, even a
 * malformed one such as `mode=batch`), the message is either a strict `batch` or `null` — it is NEVER
 * downgraded to a single `item`/`decision`. `batch` needs one `batchCount` (integer ≥ 2) then one
 * `mode: batch`, as the first two header lines. The compatibility alias line `decision=<id>` that
 * `mobile-chat.ts` emits after `decisionId:` is tolerated and ignored.
 */
export function detectOwnerAnswerPrompt(prompt: string): 'item' | 'decision' | 'batch' | null {
  const startPattern = new RegExp(`^${escapeRegExp(OWNER_ANSWER_MARKER)}\\r?\\n`)
  if (!startPattern.test(prompt)) return null
  const afterMarker = prompt.slice(prompt.indexOf('\n') + 1)
  type ParsedHeader = { key: string; sep: ':' | '='; value: string }
  const parsed: ParsedHeader[] = []
  for (const line of afterMarker.split(/\r?\n/)) {
    if (line.trim().length === 0) break
    const malformedDecisionIdsHeader =
      /^[ \t]*decisionIds[A-Za-z0-9_-]*(?:[ \t]|$|[=：:])/.test(line) ||
      /^decisionIds(?![A-Za-z0-9])/.test(line)
    // A malformed `decisionIds` header line (missing colon, full-width colon, `=`, stray leading
    // spaces, unknown prefixed key, …) invalidates the whole message: never break out and silently
    // downgrade an item answer to `'item'`. Only key-position text is inspected, so legitimate
    // `itemTitle`/`title` values that merely mention `decisionIds` are never rejected.
    if (malformedDecisionIdsHeader && !line.startsWith('decisionIds:')) return null
    const match = OWNER_ANSWER_HEADER_LINE.exec(line)
    if (!match) {
      if (malformedDecisionIdsHeader) return null
      break
    }
    const key = match[1]!
    const sep = match[2] as ':' | '='
    const value = match[3]!.trim()
    // `mobile-chat.ts` emits `decision=<id>` right after `decisionId:`; tolerate it without counting it.
    if (key === 'decision' && sep === '=') continue
    if (!OWNER_ANSWER_HEADER_KEYS.has(key)) {
      if (malformedDecisionIdsHeader) return null
      break
    }
    parsed.push({ key, sep, value })
  }
  const seen = new Set<string>()
  let invalid = false
  for (const header of parsed) {
    if (header.sep !== ':') {
      invalid = true
      continue
    }
    if (seen.has(header.key)) {
      invalid = true
      continue
    }
    seen.add(header.key)
    const value = header.value
    if (header.key === 'batchCount') {
      if (!/^[1-9][0-9]*$/.test(value)) invalid = true
    } else if (header.key === 'mode') {
      if (value !== 'batch') invalid = true
    } else if (header.key === 'itemNumber' || header.key === 'itemVersion') {
      if (!/^[0-9]+$/.test(value)) invalid = true
    } else if (header.key === 'chatId' || header.key === 'decisionId' || header.key === 'kind') {
      if (value.length === 0) invalid = true
    } else if (header.key === 'decisionIds') {
      const ids = value.split(',')
      const seenIds = new Set<string>()
      if (ids.length === 0) invalid = true
      for (const id of ids) {
        if (id.length === 0 || /\s/.test(id) || seenIds.has(id)) {
          invalid = true
          break
        }
        seenIds.add(id)
      }
    }
  }
  if (invalid) return null
  // Any attempt to declare a batch header (a `batchCount` or `mode` line, even a malformed one) must be a
  // strict, well-ordered batch or nothing — never fall through to a single item/decision.
  const batchCountHeaders = parsed.filter((header) => header.key === 'batchCount')
  const modeHeaders = parsed.filter((header) => header.key === 'mode')
  if (batchCountHeaders.length > 0 || modeHeaders.length > 0) {
    const validBatch =
      batchCountHeaders.length === 1 &&
      modeHeaders.length === 1 &&
      batchCountHeaders[0]!.sep === ':' &&
      modeHeaders[0]!.sep === ':' &&
      Number(batchCountHeaders[0]!.value) >= 2 &&
      modeHeaders[0]!.value === 'batch' &&
      parsed[0]?.key === 'batchCount' &&
      parsed[1]?.key === 'mode'
    return validBatch ? 'batch' : null
  }
  const hasItem = parsed.some((header) => header.key === 'itemNumber')
  const hasDecision = parsed.some((header) => header.key === 'decisionId' || header.key === 'decisionIds')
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

/**
 * A cleanup dispatch is recognised by a deterministic marker only — never by prose. A normal task
 * that happens to say「关闭本会话」in its body is still a normal task. The marker must sit in the
 * Subject line or at the very start of the body (the board's bare-marker handoff), so a report or
 * status that merely quotes cleanup logs mid-body is never misclassified.
 */
export function isCleanupDispatch(prompt: string): boolean {
  const subject = subjectHeaderLine(prompt)
  if (subject !== null && CLEANUP_SUBJECT_MARKERS.some((marker) => subject.includes(marker))) return true
  const first = firstBodyLine(prompt)
  return CLEANUP_SUBJECT_MARKERS.some((marker) => first.startsWith(marker))
}

/** True only for a canonical cleanup body whose very first line carries the cleanup protocol marker. */
function cleanupBodyOpensWithProtocolMarker(prompt: string): boolean {
  return firstBodyLine(prompt).includes(CLEANUP_PROTOCOL_MARKER)
}

/**
 * Whether a prompt is a `taskflow_report` relay from the board plugin. Recognised deterministically — a
 * normal task that merely mentions `[task-flow:report]` in its body is NOT a relay. The Subject line is
 * the primary signal (every report carries `[task-flow:report]` there); a bare plugin:task-flow handoff
 * whose body opens with the marker is the fallback. This mirrors {@link isCleanupDispatch}'s marker-only
 * discipline so prose can never flip the classification.
 */
export function isReportRelayPrompt(prompt: string): boolean {
  const subject = firstLineMatching(prompt, SUBJECT_HEADER)
  if (subject !== null && subject.includes(REPORT_MARKER)) return true
  const header = dispatchHeaderLine(prompt)
  if (header && /plugin:task-flow/i.test(header) && !/orca_session_id:/i.test(header)) {
    return new RegExp(`(?:^|\\r?\\n)\\s*${escapeRegExp(REPORT_MARKER)}`).test(prompt)
  }
  return false
}

/**
 * Whether a cleanup dispatch came from the task-flow board plugin (`plugin:task-flow`), which has no
 * inbox, rather than from a real bot session (`orca_session_id:`). Only the `From:` header decides:
 * a plugin sender carries no session handle, so it must never be told to `reply` (terminal_not_found).
 */
export function cleanupSenderIsPlugin(prompt: string): boolean {
  const header = dispatchHeaderLine(prompt)
  if (!header) return false
  if (!/plugin:task-flow/i.test(header)) return false
  return !/orca_session_id:/i.test(header)
}

/** The `[Reply: … --id <id> …]` hint line Orca attaches to mail, from which we read the exact id. */
const REPLY_HINT_ID = /^\s*\[Reply:\s*\S+\s+orchestration\s+reply\s+--id\s+(\S+)(?:\s+--from\s+\S+)?\s+--body\b/m

/**
 * The message id of the cleanup handoff itself, so the recipient can reply with an exact `--id`.
 * Prefers the `[Reply: … --id <id> …]` hint Orca appends; falls back to an explicit message-id field.
 */
export function cleanupSenderMessageId(prompt: string): string | undefined {
  const hinted = REPLY_HINT_ID.exec(prompt)?.[1]
  if (hinted) return hinted
  return /(?:^|\n)\s*message[_-]?id\s*[:=]\s*([A-Za-z0-9._:-]+)/i.exec(prompt)?.[1]
}

export function buildProtocolBlock(orchestratorSessionId?: string): string {
  return [
    PROTOCOL_MARKER,
    '本会话受编排 Bot 管理，请遵守以下确定性状态流转协议（硬规则，第二道防线）：',
    '1. 禁止把本会话名下的 Item 设为 needs-you 去打扰 owner；需要 owner 决策时，调用 MCP 工具 `taskflow_request_decision`（ask ≤ 140 字符，附 options/context），由编排 Bot 在编排会话创建标准待确认卡片。',
    `2. 交付完成或阶段进展时，${buildReturnGuidance(orchestratorSessionId ?? '')}`,
    '3. 本会话的保活 Item 一律保持在 planned，不要设为 in_progress 制造假忙态；派单用 `taskflow_dispatch`，回传拍板结果用 `taskflow_answer_decision`，确认结清用 `taskflow_close_downstream`。',
    '4. 不要启动派发范围之外的 Worker；需要并行时先向编排 Bot 申请。',
    `5. 若收到带 ${DOWNGRADE_MARKER} 的纠偏指令，立即把 needs-you Item 改回 planned，并改用 \`taskflow_request_decision\` 上报。`,
  ].join('\n')
}

/** The exact in-session reply that settles the sender's open_bot_requests, with a fallback lookup. */
function cleanupReplyCommand(messageId?: string): string {
  if (messageId) return `\`orca orchestration reply --id ${messageId} --body '已回收'\``
  return `\`orca orchestration reply --id <本条清理 handoff 的 message id> --body '已回收'\`（先在本会话运行 \`orca orchestration inbox --limit 20 --json\`，找到本条来自发送方的清理 handoff 的 message id，再用该 id 执行）`
}

export function buildCleanupBlock(
  orchestratorSessionId?: string,
  options: { senderIsPlugin?: boolean; messageId?: string } = {},
): string {
  const senderIsPlugin = options.senderIsPlugin ?? true
  const steps = [
    '1. 把本会话名下所有未关闭的 Item 逐个关闭（`orca bot item done`，或 `orca bot item cancel` 并给出原因）。',
    '2. 不再启动任何新 Worker，不再新建 Item。',
    `3. 如需保留结论，${buildReturnGuidance(orchestratorSessionId ?? '')}`,
  ]
  if (!senderIsPlugin) {
    steps.push(
      `4. 结算发件方：关闭本会话未结 Item 后、结束本轮前，必须在本会话自己执行 ${cleanupReplyCommand(options.messageId)}，以结算发件方挂起的 open_bot_requests；必须由本会话发出，不可由 Worker 或其他会话代发。`,
    )
  }
  steps.push(
    `${senderIsPlugin ? 4 : 5}. 立即结束本轮回复，不要继续调用工具，以便 Orca 原生回收本会话。`,
  )
  return [CLEANUP_PROTOCOL_MARKER, '本次派发是清理关闭指令，请按以下确定性顺序执行，然后结束本轮：', ...steps].join('\n')
}

/** Appends the block once, skipping only when the exact block already sits at the prompt tail. */
export function injectBlock(prompt: string, block: string): string {
  if (isInjectedBlock(prompt, block)) return prompt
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
    '下游回信：回传 owner 前把本会话置为四态之一——working 推进中（已转发/后台仍在推进、仅阶段进展）、waiting_user 待确认（成果待审阅或需 owner 拍板）、blocked 异常阻塞（报错/额度/权限/凭据/环境缺失无法继续）、done 已完成（本分支已交付）。仅确需 owner 行动才置 waiting_user；勿给下游追加限制协议。current_action 一句话覆盖最新现状（≤60 字），严禁追加流水账。',
  ].join('\n')
}

/** Whether a prompt is a downstream (status)/(reply) report that should carry the three-state hint. */
export function shouldAppendOrchestratorHint(prompt: string): boolean {
  if (prompt.includes(ORCHESTRATOR_STATE_MARKER)) return false
  // The watchdog's own nudge/escalation is addressed to the orchestrator; it is not a downstream reply.
  if (prompt.includes(WATCHDOG_MARKER) || prompt.includes(WATCHDOG_ESCALATE_MARKER)) return false
  // The downgrade correction is a single-command instruction to the downstream bot, not a report.
  if (prompt.includes(DOWNGRADE_MARKER)) return false
  // A plugin-relayed `taskflow_report` IS a downstream report: check it before cleanup so a report
  // or status body that merely quotes cleanup logs keeps the three-state reminder.
  if (isReportRelayPrompt(prompt)) return true
  // Cleanup instructions already require ending the turn; never append a reply/state reminder.
  if (isCleanupDispatch(prompt)) return false
  if (!isOrchestrationDispatchPrompt(prompt)) return false
  const type = dispatchMessageType(prompt)
  return type === 'status' || type === 'reply'
}

/** Append the three-state hint to a downstream report (idempotent). */
export function appendOrchestratorStateHint(prompt: string): string {
  return injectBlock(prompt, buildOrchestratorStateHint())
}

function ownerAnswerPromptHasMultiDecision(prompt: string): boolean {
  for (const line of prompt.split(/\r?\n/)) {
    if (line.startsWith('decisionIds:')) {
      const value = line.slice('decisionIds:'.length).trim()
      const ids = value.split(',').map((id) => id.trim()).filter((id) => id.length > 0)
      if (ids.length >= 2) return true
    }
    if (/"skippedClosedDecisionIds"\s*:\s*\[/.test(line)) return true
  }
  return false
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
      prompt: injectBlock(
        event.prompt,
        buildOwnerAnswerBlock(ownerAnswerKind, {
          multiDecision: ownerAnswerPromptHasMultiDecision(event.prompt),
        }),
      ),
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
  // A plugin-relayed downstream report (`taskflow_report`) is a faithful relay, not a new dispatch:
  // recognise it before marker checks so a report quoting cleanup markers still passes as a report.
  if (isReportRelayPrompt(event.prompt)) {
    return { action: 'pass', reason: '下游回传转达，非新需求派单' }
  }
  const chain = new Set(
    [...context.orchestratorChatIds, ...(context.chainChatIds ?? [])]
      .map((id) => id.trim().toLowerCase())
      .filter((id) => id.length > 0),
  )
  const origins = extractOriginSessionIds(event.prompt)
  // Prefer the origin that actually sits in the chain, so a From header naming several sessions
  // never makes the return command point at the wrong chat.
  const target = origins.find((id) => chain.has(id)) ?? origins[0]
  if (target !== undefined && isInjectedBlock(event.prompt, buildProtocolBlock(target))) {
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

  // A cleanup dispatch carries a deterministic marker. A plugin:task-flow sender has no orca session
  // id in its From header, so it cannot be validated against the chain — the marker plus the plugin
  // identity is the authority, and it must be told *not* to reply (no inbox, terminal_not_found).
  if (isCleanupDispatch(event.prompt) && cleanupSenderIsPlugin(event.prompt)) {
    // Only a plugin-sent cleanup whose real body first line carries CLEANUP_PROTOCOL_MARKER already
    // owns the full instructions; an ordinary Bot quoting/forwarding a marker-bearing body must
    // still get the bot cleanup block (with the `reply --id ... --body '已回收'` step).
    if (cleanupBodyOpensWithProtocolMarker(event.prompt)) {
      return { action: 'pass', reason: '已包含协议标记' }
    }
    const block = buildCleanupBlock(undefined, {
      senderIsPlugin: true,
      messageId: cleanupSenderMessageId(event.prompt),
    })
    if (isInjectedBlock(event.prompt, block)) return { action: 'pass', reason: '已包含协议标记' }
    return {
      action: 'inject',
      kind: 'cleanup',
      prompt: injectBlock(event.prompt, block),
      reason: '清理关闭指令（插件发起）',
    }
  }

  if (chain.size === 0) return { action: 'pass', reason: '尚未拿到编排链路会话' }

  const fromChain = origins.some((id) => chain.has(id))
  if (!fromChain) return { action: 'pass', reason: '派发方不在编排链路内' }

  if (isCleanupDispatch(event.prompt)) {
    // A bot-originated cleanup: the recipient must reply *in its own session* to settle the
    // sender's open_bot_requests, so we pass the exact message id when the prompt carries one.
    const block = buildCleanupBlock(target, {
      senderIsPlugin: false,
      messageId: cleanupSenderMessageId(event.prompt),
    })
    if (isInjectedBlock(event.prompt, block)) return { action: 'pass', reason: '已包含协议标记' }
    return {
      action: 'inject',
      kind: 'cleanup',
      prompt: injectBlock(event.prompt, block),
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
