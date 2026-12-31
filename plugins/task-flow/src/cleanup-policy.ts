// v0.10.0 收尾策略纯函数状态机（Issue #40，T0 契约冻结）。
//
// 本模块只做确定性判定：无 I/O、无时钟读取（时间一律由调用方注入 `now` / `startedAt`），
// 同样的输入必得同样的输出。WP1（扫描）、WP2（编排/运行时）、WP3（Watchdog 止损）共用这里的
// 拒绝分类、逐目标动作、卡片级收敛与脱敏文案，双端 UI 只消费结果。
import { createHash } from 'node:crypto'
import {
  CLEANUP_PROGRESS_ITEMS_LIMIT,
  type CardConvergenceTarget,
  type ChatCloseReadiness,
  type CleanupProgress,
  type CleanupProgressItem,
  type CleanupTargetState,
  type CloseRefusalCategory,
  type CloseReasonKind,
} from './protocol.ts'

/** 可恢复/硬拦截的有界重试上限：最多 3 次（attempts 为已执行次数）。 */
export const MAX_CLEANUP_ATTEMPTS = 3

/** 有界重试退避表：第 1/2/3 次重试分别等待 30s / 90s / 180s。 */
export const CLEANUP_RETRY_BACKOFF_MS = [30_000, 90_000, 180_000] as const

/** 发出最后一条最小清理指令后，等待残留 Item 归零的宽限期（3 次耗尽后的阻断宽限）。 */
export const WAIT_ITEMS_GRACE_MS = 60_000

/**
 * 最小清理（精简关项）的指数退避窗口：同一 itemIds 集合再次发送前，第 2 次至少间隔 5 分钟，
 * 第 3 次至少间隔 15 分钟；itemIds 集合变化可立即重发，但仍受 MAX_CLEANUP_ATTEMPTS 上限约束。
 */
export const MINIMAL_CLEANUP_RETRY_BACKOFF_MS = [5 * 60_000, 15 * 60_000] as const

/** 已发送 sentCount 次最小清理后，下一次同集合重发前的最小等待时间。 */
export function minimalCleanupRetryDelayMs(sentCount: number): number {
  const index = Math.max(0, Math.min(Math.max(0, Math.floor(sentCount) - 1), MINIMAL_CLEANUP_RETRY_BACKOFF_MS.length - 1))
  return MINIMAL_CLEANUP_RETRY_BACKOFF_MS[index]
}

/** 对 itemIds 做确定性排序去重，作为集合指纹与比较的稳定输入。 */
export function normalizeMinimalCleanupItemIds(itemIds: readonly string[] | undefined): string[] {
  const unique = new Set<string>()
  for (const raw of itemIds ?? []) {
    const id = String(raw ?? '').trim()
    if (id.length > 0) unique.add(id)
  }
  return [...unique].sort()
}

/** 排序去重 itemIds 集合的定长指纹；空集合也有稳定指纹。 */
export function minimalCleanupFingerprint(itemIds: readonly string[] | undefined): string {
  return createHash('sha256')
    .update(JSON.stringify(normalizeMinimalCleanupItemIds(itemIds)))
    .digest('hex')
    .slice(0, 40)
}

/** 兜底中文原因行：绝不透出路径、英文裸错或 chatId。 */
export const FALLBACK_REASON_TEXT = 'Orca 拒绝关闭该会话'

/** 每个拒绝分类对应的结构化纯中文原因（不含路径 / 英文裸错 / chatId）。 */
export const CLOSE_REFUSAL_REASON_TEXT: Record<CloseRefusalCategory, string> = {
  looking: '标签页正被查看，切离后自动完成',
  temporary: '会话暂时忙碌或有未读消息，稍后自动重试',
  open_items: '仍有未关闭 Item',
  hard_platform: '该窗口被宿主系统锁死（自动化任务、系统保护或已结束的死请求）',
  safety: '仍有活跃 Worker、运行中的 Agent 或待拍板事项',
  manual: '该会话需人工处理（会话不存在、Home 对话、群聊、外部应用或他人会话）',
  unknown: FALLBACK_REASON_TEXT,
}

/** 返回某个拒绝分类的纯中文原因行。 */
export function reasonTextForCategory(category: CloseRefusalCategory): string {
  return CLOSE_REFUSAL_REASON_TEXT[category] ?? FALLBACK_REASON_TEXT
}

/* --- 脱敏 -------------------------------------------------------------------------------- */

/** 本机绝对路径（macOS / Linux / Windows）与长英文错误行都不允许出现在面向用户的文案里。 */
const LOCAL_PATH_PATTERN =
  /(?:\/(?:Users|Applications|Volumes|private|home|tmp|var|opt|usr|etc)\/[^\s，。；;：:、）)]*)|(?:[A-Za-z]:\\[^\s，。；;：:、）)]*)|(?:\/[\w.@-]+(?:\/[\w.@-]+)+)/g
const CHAT_HANDLE_PATTERN = /(?:orca_session_id:|session:|chat:)[A-Za-z0-9_-]+/gi
const BARE_CHAT_ID_PATTERN = /\b(?:chat|session|ctx)[-_][A-Za-z0-9_-]+\b/gi
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const RAW_COMMAND_ERROR_PATTERN = /Command failed|ENOENT|EACCES|spawn\s|execFile/i
const CJK_PATTERN = /[\u4e00-\u9fff]/

/**
 * 纯函数脱敏：剥离本机绝对路径、chat handle / UUID 裸串与英文裸错；若脱敏后为空、只剩英文
 * 长句或残留 `Command failed` 之类的裸错，回落到结构化中文兜底行。输出必为纯中文短句。
 */
export function sanitizeReasonText(text: string | null | undefined, chatId?: string): string {
  let cleaned = String(text ?? '').trim()
  if (cleaned === '') return FALLBACK_REASON_TEXT
  if (chatId && chatId.trim() !== '') {
    cleaned = cleaned.split(chatId.trim()).join('')
  }
  cleaned = cleaned
    .replace(LOCAL_PATH_PATTERN, '')
    .replace(CHAT_HANDLE_PATTERN, '')
    .replace(BARE_CHAT_ID_PATTERN, '')
    .replace(UUID_PATTERN, '')
    .replace(/\s+/g, ' ')
    .replace(/^[：:，,;；\-\s]+/, '')
    .trim()
  if (cleaned === '') return FALLBACK_REASON_TEXT
  if (RAW_COMMAND_ERROR_PATTERN.test(cleaned)) return FALLBACK_REASON_TEXT
  if (!CJK_PATTERN.test(cleaned)) return FALLBACK_REASON_TEXT
  return cleaned.length > 160 ? `${cleaned.slice(0, 159)}…` : cleaned
}

/* --- 拒绝原因分类 ------------------------------------------------------------------------ */

function hasSafetyRedlineSignal(readiness: ChatCloseReadiness | undefined): boolean {
  if (!readiness) return false
  return (
    readiness.activeWorkerCount > 0 ||
    readiness.runningOrWaitingAgent ||
    readiness.lastTurn?.state === 'open' ||
    readiness.pendingNeedsYouItemIds.length > 0
  )
}

function isReadinessUnknown(readiness: ChatCloseReadiness): boolean {
  return (
    readiness.itemsUnknown ||
    readiness.unreadUnknown ||
    readiness.openItemsCount === null ||
    readiness.unreadCount === null
  )
}

function classifyTransientOrSafety(
  readiness: ChatCloseReadiness | undefined,
  fallbackWithoutReadiness: CloseRefusalCategory,
): CloseRefusalCategory {
  if (hasSafetyRedlineSignal(readiness)) return 'safety'
  if (!readiness) return fallbackWithoutReadiness
  if (isReadinessUnknown(readiness)) return 'unknown'
  if ((readiness.unreadCount ?? 0) > 0) return 'temporary'
  if ((readiness.openItemsCount ?? 0) > 0) return 'open_items'
  // 就绪度已确认无安全红线、无未读、无开放 Item：临时忙碌/等待按可恢复处理。
  return 'temporary'
}

/**
 * v0.10.0 拒绝原因分类：只输出分类枚举，不携带任何路径/英文长句。
 *
 * 判定顺序与语义：
 * - `looking`（正被查看）与 `has open items` 直接归类；
 * - busy/unread 串（`is working, has a message waiting, or waits for an answer`）与合并串
 *   （`has running workers, unread mail or an unanswered request`）结合 `readiness` 细分：
 *   readiness 显示 worker/working/待拍板 → `safety`；显示未读 → `temporary`；合并串在
 *   readiness 已证 0 Item/0 Worker/0 未读且非 working 时 → `hard_platform`；readiness 探针
 *   失败（unknown）→ `unknown`（绝不误判为可恢复或平台锁死）；
 * - automation / 系统保护 / unanswered request（无其它可归因时）→ `hard_platform`；
 * - Home / self / group / other-app / teammate → `manual`；worker / working → `safety`；
 * - 无法识别 → `unknown`。
 */
export function classifyCloseRefusalV2(
  reason: string | null | undefined,
  readiness?: ChatCloseReadiness,
): CloseRefusalCategory {
  const raw = String(reason ?? '').trim()
  if (raw === '') return 'unknown'
  if (raw === FALLBACK_REASON_TEXT || raw === 'Orca 未返回可解析的关闭结果') return 'unknown'
  if (raw.startsWith('需人工处理：')) return 'manual'
  const text = raw.toLowerCase()

  if (/someone is looking at it|标签页正被查看/.test(text)) return 'looking'
  if (/has open items|仍有未关闭\s*item|未关闭 item/.test(text)) return 'open_items'

  if (/is working, has a message waiting, or waits for an answer/.test(text)) {
    return classifyTransientOrSafety(readiness, 'safety')
  }

  if (/has running workers, unread mail or an unanswered request/.test(text)) {
    if (readiness) {
      if (hasSafetyRedlineSignal(readiness)) return 'safety'
      if (isReadinessUnknown(readiness)) return 'unknown'
      if ((readiness.unreadCount ?? 0) > 0) return 'temporary'
      if ((readiness.openItemsCount ?? 0) > 0) return 'open_items'
      // readiness 已证 0 Item / 0 Worker / 0 未读且非 working：宿主仍以合并串拒绝 → 平台死锁。
      return 'hard_platform'
    }
    // 无 readiness 可归因时，合并串按 unanswered request 归入平台硬拦截。
    return 'hard_platform'
  }

  if (/is busy|busy now|短暂忙碌/.test(text)) {
    return classifyTransientOrSafety(readiness, 'temporary')
  }

  // Orca v1.4.326 的「稍后重试即可」拒绝原文：会话状态未定或读取竞争，按可恢复退避处理。
  if (
    /orca could not read its items|orca cannot tell yet whether it is working|it changed while it was being closed|its agent stopped, but orca could not close the chat/.test(
      text,
    )
  ) {
    return 'temporary'
  }

  if (
    /an automation runs in it|automation|自动化任务|system protection|protected by|系统保护|unanswered request|dead request|open_bot_requests|to_handle=run:/.test(
      text,
    )
  ) {
    return 'hard_platform'
  }

  if (
    /has no such chat here|is a home chat|home chat|home 对话|belongs to a group chat|group chat|群聊|answers a conversation in another app|another app|外部应用|is a teammate's chat|a teammate has it open|teammate|他人会话|is the chat you are asking from|self chat/.test(
      text,
    )
  ) {
    return 'manual'
  }

  if (/\bis a worker\b|\bworker\b|\bworking\b|worker 终端/.test(text)) return 'safety'

  return 'unknown'
}

/* --- 逐目标动作状态机 -------------------------------------------------------------------- */

/** 安全红线逐项中文原因；空数组表示安全红线已清（可关窗或可隔离归档）。 */
export function safetyRedlineReasons(readiness: ChatCloseReadiness, attempts = 0): string[] {
  const reasons: string[] = []
  if (readiness.activeWorkerCount > 0) {
    reasons.push(`仍有 ${readiness.activeWorkerCount} 个活跃 Worker`)
  }
  if (readiness.runningOrWaitingAgent || readiness.lastTurn?.state === 'open') {
    reasons.push('仍有运行中或等待回复的 Agent')
  }
  if (readiness.pendingNeedsYouItemIds.length > 0) {
    reasons.push(`仍有 ${readiness.pendingNeedsYouItemIds.length} 项待你拍板的事项`)
  }
  if (readiness.itemsUnknown || readiness.openItemsCount === null) {
    reasons.push('开放 Item 探针失败，无法确认是否已结清')
  }
  if (readiness.unreadUnknown || readiness.unreadCount === null) {
    reasons.push('未读邮件探针失败，无法确认是否清净')
  }
  if (
    !readiness.itemsUnknown &&
    readiness.openItemsCount !== null &&
    readiness.openItemsCount > 0 &&
    attempts >= MAX_CLEANUP_ATTEMPTS
  ) {
    reasons.push(`仍有 ${readiness.openItemsCount} 个未关闭 Item（已尝试 ${MAX_CLEANUP_ATTEMPTS} 次仍未归零）`)
  }
  return reasons
}

/** 退避表查询：attempts 为已执行次数，0→30s、1→90s、2→180s（超出后取最后一档）。 */
export function backoffDelayMs(attempts: number): number {
  const index = Math.max(0, Math.min(Math.floor(attempts), CLEANUP_RETRY_BACKOFF_MS.length - 1))
  return CLEANUP_RETRY_BACKOFF_MS[index]
}

/** 拒绝分类 → 遗留窗口原因种类（平台锁死 / 仍有阻塞 / 需人工 / 未知）。 */
export function legacyReasonKindForCategory(category: CloseRefusalCategory): CloseReasonKind {
  switch (category) {
    case 'hard_platform':
      return 'platform_locked'
    case 'open_items':
      return 'blocked'
    case 'manual':
      return 'manual'
    default:
      return 'unknown'
  }
}

export type DecideTargetActionInput = {
  readiness: ChatCloseReadiness
  refusal?: { category: CloseRefusalCategory }
  /** 已执行的清理/重试次数（0 表示尚未尝试）；对极简清理即已发送次数。 */
  attempts: number
  /** 注入时钟（epoch ms）。 */
  now: number
  /** 该目标本轮状态机开始时间（历史行没有 cleanupSentAt 时的回退时间戳）。 */
  startedAt: number
  /** 上次已发送的 itemIds 集合指纹（重启后从持久化目标记录读回）。 */
  cleanupItemFingerprint?: string
  /** 上次实际发送最小清理 handoff 的时间（重启后从持久化目标记录读回）。 */
  cleanupSentAt?: number
}

export type TargetAction =
  | { action: 'close_now'; alreadyClosed?: boolean }
  | { action: 'send_minimal_cleanup'; itemIds: string[] }
  | { action: 'wait_items'; itemIds: string[]; nextCheckAt: number }
  | {
      action: 'retry_backoff'
      nextRetryAt: number
      /** 本次安排的是第几次尝试（1..3）。 */
      attempts: number
      category: CloseRefusalCategory
      reasonText: string
    }
  | {
      action: 'quarantine'
      category: CloseRefusalCategory
      reasonKind: CloseReasonKind
      reasonText: string
    }
  | { action: 'block_safety'; reasons: string[]; reasonText: string }

function retryOrQuarantine(
  category: CloseRefusalCategory,
  attempts: number,
  now: number,
): TargetAction {
  if (attempts < MAX_CLEANUP_ATTEMPTS) {
    return {
      action: 'retry_backoff',
      nextRetryAt: now + backoffDelayMs(attempts),
      attempts: attempts + 1,
      category,
      reasonText: reasonTextForCategory(category),
    }
  }
  return {
    action: 'quarantine',
    category,
    reasonKind: legacyReasonKindForCategory(category),
    reasonText: reasonTextForCategory(category),
  }
}

/**
 * 逐会话下一步动作（纯函数，调用方负责执行并持久化）。
 *
 * - 已关闭目标直接返回 `close_now`（`alreadyClosed` 标记，调用方按幂等跳过）；
 * - 安全红线（活跃 Worker / running-waiting Agent / 未决 needs-you / itemsUnknown /
 *   unreadUnknown / openItemsCount 为 null / 开放 Item 且 attempts 已耗尽）→ `block_safety`；
 * - 精准关项：安全红线已清且 `openItemsCount > 0` 时，首次 `send_minimal_cleanup(itemIds)`；
 *   后续仅当排序去重 itemIds 集合变化，或达到 5 分钟 / 15 分钟退避窗口时才允许重发（仍受
 *   3 次上限约束，达上限并在最后发送宽限期后退回 `block_safety`）；
 * - 可恢复拒绝（looking / temporary，含未读>0）→ 未达 3 次 `retry_backoff`（30/90/180s），
 *   达 3 次且安全红线已清 → `quarantine`；
 * - 硬拦截：`manual` 无需空转，安全红线已清时直接 `quarantine`；`hard_platform` / `unknown`
 *   走 3 次有界退避后 `quarantine`（与「经 2–3 次有界重试仍被宿主硬拒」的验收场景一致）；
 * - 快路径：0 开放 Item / 0 Worker / 非 running-waiting / 无待拍板 / 无未读 / 非 unknown →
 *   `close_now`（确定性秒关，跳过 LLM 文字指令）。
 */
export function decideTargetAction(input: DecideTargetActionInput): TargetAction {
  const { readiness, refusal, now, startedAt } = input
  const attempts = Math.max(0, Math.floor(Number.isFinite(input.attempts) ? input.attempts : 0))

  if (readiness.closed) return { action: 'close_now', alreadyClosed: true }

  const openCount = readiness.openItemsCount ?? 0
  const itemIds = readiness.openItemIds ?? []
  const lastSentAt = input.cleanupSentAt ?? startedAt
  // Only the last (3rd) send keeps the old 60s grace before surfacing attempts exhaustion; the 1st
  // and 2nd sends wait inside the exponential resend window without a safety red line.
  const withinFinalGrace =
    openCount > 0 &&
    attempts >= MAX_CLEANUP_ATTEMPTS &&
    now - lastSentAt < WAIT_ITEMS_GRACE_MS
  const safetyReasons = safetyRedlineReasons(readiness, withinFinalGrace ? 0 : attempts)
  if (safetyReasons.length > 0) {
    return { action: 'block_safety', reasons: safetyReasons, reasonText: safetyReasons.join('；') }
  }
  if (refusal?.category === 'safety') {
    const reasonText = reasonTextForCategory('safety')
    return { action: 'block_safety', reasons: [reasonText], reasonText }
  }

  if (openCount > 0) {
    if (withinFinalGrace) {
      return {
        action: 'wait_items',
        itemIds,
        nextCheckAt: lastSentAt + WAIT_ITEMS_GRACE_MS,
      }
    }
    if (attempts >= MAX_CLEANUP_ATTEMPTS) {
      const reasons = [`仍有 ${openCount} 个未关闭 Item（已尝试 ${MAX_CLEANUP_ATTEMPTS} 次仍未归零）`]
      return { action: 'block_safety', reasons, reasonText: reasons.join('；') }
    }
    if (refusal?.category === 'looking' || refusal?.category === 'temporary') {
      return retryOrQuarantine(refusal.category, attempts, now)
    }
    if (attempts === 0 && input.cleanupSentAt === undefined && input.cleanupItemFingerprint === undefined) {
      return { action: 'send_minimal_cleanup', itemIds }
    }
    const fingerprint = minimalCleanupFingerprint(itemIds)
    const itemSetChanged =
      input.cleanupItemFingerprint !== undefined &&
      input.cleanupItemFingerprint !== fingerprint
    if (itemSetChanged) return { action: 'send_minimal_cleanup', itemIds }
    const nextAllowedAt = lastSentAt + minimalCleanupRetryDelayMs(attempts)
    if (now >= nextAllowedAt) return { action: 'send_minimal_cleanup', itemIds }
    return { action: 'wait_items', itemIds, nextCheckAt: nextAllowedAt }
  }

  if (refusal && refusal.category !== 'open_items') {
    const category = refusal.category
    if (category === 'looking' || category === 'temporary') {
      return retryOrQuarantine(category, attempts, now)
    }
    if (category === 'manual') {
      return {
        action: 'quarantine',
        category,
        reasonKind: 'manual',
        reasonText: reasonTextForCategory('manual'),
      }
    }
    // hard_platform / unknown：经有界退避重试仍失败后隔离。
    if (attempts < MAX_CLEANUP_ATTEMPTS) {
      return {
        action: 'retry_backoff',
        nextRetryAt: now + backoffDelayMs(attempts),
        attempts: attempts + 1,
        category,
        reasonText: reasonTextForCategory(category),
      }
    }
    return {
      action: 'quarantine',
      category,
      reasonKind: legacyReasonKindForCategory(category),
      reasonText: reasonTextForCategory(category),
    }
  }

  // 拒绝分类为 open_items 但最新只读扫描已证 0 开放 Item：按最新事实走快路径关窗。
  if ((readiness.unreadCount ?? 0) > 0) {
    return retryOrQuarantine('temporary', attempts, now)
  }

  return { action: 'close_now' }
}

/* --- 卡片级收敛（安全解耦归档） ---------------------------------------------------------- */

export type CardConvergenceSafety = {
  activeWorkerCount?: number
  runningOrWaitingAgent?: boolean
  pendingNeedsYouItemIds?: string[]
  openItemsCount?: number | null
  openItemIds?: string[]
  itemsUnknown?: boolean
  unreadUnknown?: boolean
  /** 额外卡片级中文红线原因（调用方已生成，会再过一遍脱敏）。 */
  reasons?: string[]
}

export type DecideCardConvergenceInput = {
  targets: CardConvergenceTarget[]
  safety?: CardConvergenceSafety
  /** 旧卡片状态：`'blocked'` 表示历史 blocked 卡片升级后首次重算（自动收敛入口）。 */
  previousState?: string
  alreadyArchived?: boolean
  now?: number
}

export type IsolatedWindowDecision = {
  chatId: string
  botName?: string
  title?: string
  reasonKind: CloseReasonKind
  reasonText: string
}

export type CardConvergenceDecision = {
  /** 满足安全红线且无待收敛目标：可以置 `archivedAt`。 */
  canArchive: boolean
  /** 仅当 `canArchive` 且调用方注入了 `now` 时给出。 */
  archivedAt?: number
  blockedSafety: boolean
  /** 逐项纯中文红线原因（非空即 `blockedSafety`）。 */
  blockedReasons: string[]
  /** 是否仍有非隔离目标在等待/重试（不可归档但非红线）。 */
  needsWait: boolean
  /** 是否需要继续重试/一键重试。 */
  needsRetry: boolean
  /** 仍需推进的目标 chatId（非 closed、非 quarantined）。 */
  pendingChatIds: string[]
  /** 本轮应隔离的 chatId 列表（含旧 blocked 卡片重算出的平台锁死窗口）。 */
  quarantineChatIds: string[]
  /** 逐条隔离窗口决策，供 WP2/WP3 写入隔离状态。 */
  isolatedItems: IsolatedWindowDecision[]
  nextState: 'archived' | 'blocked' | 'cleaning'
  /** 旧 `blocked` 卡片本轮完成收敛归档。 */
  convergedFromBlocked: boolean
  cleanupProgress: CleanupProgress
}

function normalizeLegacyReasonKind(kind: string | undefined): CloseReasonKind {
  if (kind === 'platform_locked' || kind === 'blocked' || kind === 'manual' || kind === 'unknown') {
    return kind
  }
  if (kind === 'hard_platform') return 'platform_locked'
  if (kind === 'open_items') return 'blocked'
  return 'unknown'
}

function categoryForLegacyReasonKind(kind: CloseReasonKind): CloseRefusalCategory {
  switch (kind) {
    case 'platform_locked':
      return 'hard_platform'
    case 'blocked':
      return 'open_items'
    case 'manual':
      return 'manual'
    default:
      return 'unknown'
  }
}

/**
 * `blocked_safety` 目标在安全红线已清时能否按隔离候选收敛：仅平台锁死 / 需人工 / 未知（含旧卡片
 * 无原因记录）可隔离；明确 `safety` / `open_items`（blocked）仍保持阻断，等待真正结清。
 */
function isQuarantineEligibleReason(kind: string | undefined, legacyBlocked: boolean): boolean {
  if (kind === undefined || kind === '') return legacyBlocked
  const normalized = normalizeLegacyReasonKind(kind)
  if (normalized === 'blocked') return false
  return true
}

function cardSafetyReasons(safety: CardConvergenceSafety | undefined): string[] {
  if (!safety) return []
  const reasons: string[] = []
  if ((safety.activeWorkerCount ?? 0) > 0) {
    reasons.push(`仍有 ${safety.activeWorkerCount} 个活跃 Worker`)
  }
  if (safety.runningOrWaitingAgent) reasons.push('仍有运行中或等待回复的 Agent')
  const needsYouCount = safety.pendingNeedsYouItemIds?.length ?? 0
  if (needsYouCount > 0) reasons.push(`仍有 ${needsYouCount} 项待你拍板的事项`)
  if (safety.itemsUnknown || safety.openItemsCount === null) {
    reasons.push('开放 Item 探针失败，无法确认是否已结清')
  }
  if (safety.unreadUnknown) reasons.push('未读邮件探针失败，无法确认是否清净')
  const openCount = safety.openItemsCount ?? 0
  const openIds = safety.openItemIds ?? []
  if (openCount > 0) reasons.push(`仍有 ${openCount} 个未关闭 Item`)
  else if (openIds.length > 0) reasons.push(`仍有 ${openIds.length} 个未关闭 Item`)
  for (const extra of safety.reasons ?? []) {
    const cleaned = sanitizeReasonText(extra)
    if (cleaned && !reasons.includes(cleaned)) reasons.push(cleaned)
  }
  return reasons
}

function progressStateForTarget(
  state: CleanupTargetState,
  target: CardConvergenceTarget,
): CleanupProgressItem['state'] {
  if (state === 'closed') return 'closed'
  if (state === 'quarantined') return 'quarantined'
  if (state === 'blocked_safety') return 'blocked'
  const kind = normalizeLegacyReasonKind(target.lastReasonKind)
  if (kind === 'manual') return 'manual'
  if (target.lastReasonKind === 'looking') return 'looking'
  return 'pending'
}

/**
 * 卡片级收敛判定（安全解耦归档）：
 *
 * - 安全红线汇总（活跃 Worker / running-waiting Agent / 未决 needs-you / 开放 Item / 探针
 *   unknown / 目标级 `blocked_safety`）任一命中 → `blockedSafety`，列出逐项纯中文原因，绝不归档；
 * - 安全红线已清且仍有非 closed/非 quarantined 目标 → 仍需等待/重试，`nextState: 'cleaning'`；
 * - 安全红线已清且剩余目标全部 `closed` 或 `quarantined` → 可归档（置 `archivedAt`）；
 * - 旧 `blocked` 卡片（`previousState: 'blocked'`）：逐目标重算后，`blocked_safety` 中原因属
 *   平台锁死/需人工/未知（或旧卡片未记录原因）且安全红线已清的目标自动转 `quarantined`，
 *   随后按上述规则收敛归档（`convergedFromBlocked: true`）。
 */
export function decideCardConvergence(input: DecideCardConvergenceInput): CardConvergenceDecision {
  const targets = input.targets ?? []
  const legacyBlocked = input.previousState === 'blocked' || input.previousState === 'blocked_safety'
  const summaryReasons = cardSafetyReasons(input.safety)
  const summarySafetyClear = summaryReasons.length === 0

  const normalized = targets.map((target) => {
    let state = target.state
    if (state === 'blocked_safety' && summarySafetyClear) {
      if (isQuarantineEligibleReason(target.lastReasonKind, legacyBlocked)) state = 'quarantined'
    }
    return { target, state }
  })

  const closed = normalized.filter((entry) => entry.state === 'closed')
  const quarantined = normalized.filter((entry) => entry.state === 'quarantined')
  const blockedTargets = normalized.filter((entry) => entry.state === 'blocked_safety')
  const pendingTargets = normalized.filter(
    (entry) =>
      entry.state !== 'closed' &&
      entry.state !== 'quarantined' &&
      entry.state !== 'blocked_safety',
  )

  const blockedReasons: string[] = [...summaryReasons]
  for (const entry of blockedTargets) {
    const target = entry.target
    const reasonText = target.lastReasonText
      ? sanitizeReasonText(target.lastReasonText, target.chatId)
      : reasonTextForCategory(categoryForLegacyReasonKind(normalizeLegacyReasonKind(target.lastReasonKind)))
    if (reasonText && !blockedReasons.includes(reasonText)) blockedReasons.push(reasonText)
  }
  const blockedSafety = blockedReasons.length > 0

  const pendingChatIds = normalized
    .filter((entry) => entry.state !== 'closed' && entry.state !== 'quarantined')
    .map((entry) => entry.target.chatId)
  const quarantineChatIds = quarantined.map((entry) => entry.target.chatId)

  const isolatedItems: IsolatedWindowDecision[] = quarantined.map((entry) => {
    const target = entry.target
    const reasonKind = normalizeLegacyReasonKind(target.lastReasonKind)
    const fallbackText = reasonTextForCategory(categoryForLegacyReasonKind(reasonKind))
    const reasonText = target.lastReasonText
      ? sanitizeReasonText(target.lastReasonText, target.chatId)
      : fallbackText
    return {
      chatId: target.chatId,
      ...(target.botName ? { botName: target.botName } : {}),
      ...(target.title ? { title: target.title } : {}),
      reasonKind,
      reasonText,
    }
  })

  const canArchive = !blockedSafety && pendingTargets.length === 0

  const progressItems: CleanupProgressItem[] = normalized.map((entry) => {
    const target = entry.target
    const item: CleanupProgressItem = {
      chatId: target.chatId,
      state: progressStateForTarget(entry.state, target),
      retryable: entry.state !== 'closed' && entry.state !== 'quarantined',
    }
    if (target.botName) item.botName = target.botName
    if (target.title) item.title = target.title
    if (target.lastReasonText) item.reasonText = sanitizeReasonText(target.lastReasonText, target.chatId)
    return item
  })
  const cleanupProgress: CleanupProgress = {
    total: normalized.length,
    closed: closed.length,
    pending: normalized.length - closed.length - quarantined.length,
    ...(progressItems.length > 0
      ? { items: progressItems.slice(0, CLEANUP_PROGRESS_ITEMS_LIMIT) }
      : {}),
  }

  const needsWait = !blockedSafety && pendingTargets.length > 0
  const needsRetry = blockedSafety || pendingChatIds.length > 0
  const nextState: CardConvergenceDecision['nextState'] = blockedSafety
    ? 'blocked'
    : canArchive
      ? 'archived'
      : 'cleaning'

  return {
    canArchive,
    ...(canArchive && input.now !== undefined ? { archivedAt: input.now } : {}),
    blockedSafety,
    blockedReasons,
    needsWait,
    needsRetry,
    pendingChatIds,
    quarantineChatIds,
    isolatedItems,
    nextState,
    convergedFromBlocked: legacyBlocked && canArchive,
    cleanupProgress,
  }
}
