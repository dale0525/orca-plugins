// v0.10.0 收尾扫描纯函数（Issue #40，WP1）。无 I/O、无时钟、无随机：
// 同样的输入必得同样的输出，供 WP2 编排/运行时直接调用。
import {
  CLOSED_ITEM_STATUSES,
  normalizeChatHandle,
  type ChatCloseReadiness,
  type RawChat,
  type RawInboxMessage,
  type RawItem,
} from './protocol.ts'

const RUNNING_OR_WAITING_AGENT_STATES: ReadonlySet<string> = new Set([
  'working',
  'waiting',
  'blocked',
])

/**
 * 只计入站未读：`read === 0` 且 `to_handle` 对应该 `chatId`（接受 `orca_session_id:<id>` /
 * `session:<id>` / `chat:<id>` / 裸 id）。`from_handle` 命中永远不计入。
 */
export function unreadCountFromInbox(messages: RawInboxMessage[], chatId: string): number {
  const target = normalizeChatHandle(chatId)
  if (target.length === 0) return 0
  let count = 0
  for (const message of messages ?? []) {
    if (!message || message.read !== 0) continue
    const to = normalizeChatHandle(message.to_handle ?? '')
    if (to.length > 0 && to === target) count += 1
  }
  return count
}

/** Item 状态统一小写并把 `-` 折叠成 `_`，让 `needs-you` / `needs_you` 两种写法等价。 */
function normalizeItemStatus(status: string | null | undefined): string {
  return String(status ?? '')
    .trim()
    .toLowerCase()
    .replace(/-/g, '_')
}

/**
 * 归属某 chat 的开放 Item 汇总（closed 状态不算开放；needs-you 单独收集）。
 * `items` 应已按该 chat 分页拉全；归属按 `item.chat?.id` 规范化后精确匹配。
 */
export function openItemSummary(
  items: RawItem[],
  chatId: string,
): {
  openCount: number
  openItemIds: string[]
  pendingNeedsYouItemIds: string[]
} {
  const target = normalizeChatHandle(chatId)
  const openItemIds: string[] = []
  const pendingNeedsYouItemIds: string[] = []
  if (target.length === 0) return { openCount: 0, openItemIds, pendingNeedsYouItemIds }
  for (const item of items ?? []) {
    if (!item || typeof item !== 'object') continue
    const itemChatId = normalizeChatHandle(item.chat?.id ?? '')
    if (itemChatId.length === 0 || itemChatId !== target) continue
    const status = normalizeItemStatus(item.status)
    if (status === 'closed' || CLOSED_ITEM_STATUSES.has(status)) continue
    openItemIds.push(item.uid)
    if (status === 'needs_you') pendingNeedsYouItemIds.push(item.uid)
  }
  return {
    openCount: openItemIds.length,
    openItemIds,
    pendingNeedsYouItemIds,
  }
}

/** Agent state 是否属于运行中/等待中/阻塞（working/waiting/blocked → true）。 */
export function agentIsRunningOrWaiting(state: string | null | undefined): boolean {
  const normalized = String(state ?? '')
    .trim()
    .toLowerCase()
  return RUNNING_OR_WAITING_AGENT_STATES.has(normalized)
}

/**
 * 组装 T0 的 {@link ChatCloseReadiness}：
 * - `itemsUnknown` 或 `items === null` → `openItemsCount = null`（fail-safe，绝不当 0）；
 * - `unreadUnknown` → `unreadCount = null`（同上）；
 * - `runningOrWaitingAgent = agentStates.some(agentIsRunningOrWaiting)`。
 */
export function buildReadiness(input: {
  chatId: string
  closed: boolean
  items: RawItem[] | null
  itemsUnknown: boolean
  activeWorkerCount: number
  agentStates: string[]
  lastTurn?: RawChat['lastTurn']
  unreadCount: number | null
  unreadUnknown: boolean
}): ChatCloseReadiness {
  const itemsUnknown = Boolean(input.itemsUnknown)
  const summary =
    input.items === null
      ? { openCount: 0, openItemIds: [], pendingNeedsYouItemIds: [] }
      : openItemSummary(input.items, input.chatId)
  const agentStates = Array.isArray(input.agentStates) ? input.agentStates : []
  const unreadUnknown = Boolean(input.unreadUnknown)
  return {
    chatId: input.chatId,
    closed: input.closed,
    openItemsCount: itemsUnknown || input.items === null ? null : summary.openCount,
    itemsUnknown,
    openItemIds: summary.openItemIds,
    activeWorkerCount: input.activeWorkerCount,
    runningOrWaitingAgent: agentStates.some(agentIsRunningOrWaiting),
    ...(input.lastTurn ? { lastTurn: input.lastTurn } : {}),
    pendingNeedsYouItemIds: summary.pendingNeedsYouItemIds,
    unreadCount: unreadUnknown ? null : input.unreadCount,
    unreadUnknown,
  }
}
