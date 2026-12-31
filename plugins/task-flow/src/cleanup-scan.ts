// v0.10.0 收尾扫描纯函数（Issue #40，WP1）。无 I/O、无时钟、无随机：
// 同样的输入必得同样的输出，供 WP2 编排/运行时直接调用。
import {
  CLOSED_ITEM_STATUSES,
  normalizeChatHandle,
  type BindingRow,
  type ChatCloseReadiness,
  type CleanupTargetRecord,
  type RawChat,
  type RawInboxMessage,
  type RawItem,
  type SessionNode,
  type SessionRelationTree,
  type StoredEdge,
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

/** Cleanup-only historical traversal inputs: shared graph never carries released-binding bridges. */
export type CleanupDescendantScanInput = {
  rootChatId: string
  /** The shared relation tree (may be null when only persisted bindings/edges remain). */
  tree?: SessionRelationTree | null
  /** Other roots' relation trees, used to detect cross-root shared/owned branches. */
  otherRootTrees?: readonly SessionRelationTree[]
  /** All known root chat ids (cards/orchestrator/snapshot), protected regardless of config. */
  knownRootChatIds?: Iterable<string>
  /** Runtime bindings (merged stored + legacy Markdown), active and released alike. */
  bindings?: readonly BindingRow[]
  /** Persisted downstream delegation edges from `taskflow.edges.v1`. */
  discoveredEdges?: readonly StoredEdge[]
  /** Live chats keyed by bot id; a chat absent here (and from tree) is unverifiable. */
  chatsByBot?: Record<string, RawChat[]>
  /** Additional protected session/root chat ids that must never enter a cleanup branch. */
  protectedChatIds?: Iterable<string>
}

export type CleanupDescendantScanResult = {
  /** All residual targets (open/unverifiable) with `requiresSettledTurn: true`. */
  targets: Record<string, CleanupTargetRecord>
  /** Subset of targets reached through persisted bindings/edges (historical bridge). */
  bridgedTargets: Record<string, CleanupTargetRecord>
  /** Explicit safety blockers for bridge path nodes/targets that could not be verified. */
  safetyReasons: string[]
  /** Bridge path nodes/targets missing both tree and live chat metadata. */
  unverifiedChatIds: string[]
  /** Path evidence root -> node for every traversed node (including closed/unverified intermediates). */
  paths: Record<string, string[]>
  /** Traversed nodes whose path was positively verified from tree/chat metadata. */
  verifiedChatIds: string[]
  /** Nodes rejected as foreign/protected/Home/self/shared/truncated branch (safe to filter old targets). */
  rejectedChatIds: string[]
}

const normalizeCleanupId = (raw: string | null | undefined): string | null => {
  const id = normalizeChatHandle(raw ?? '')
  return id.length > 0 ? id : null
}

/**
 * Cleanup-specific traversal over the shared tree plus persisted bindings/edges. The shared graph
 * intentionally ignores released bindings, so a legacy task whose `root -> mid` relation only
 * survives in `taskflow.bindings.v1` (and `mid -> grandchild` in `taskflow.edges.v1`) is walked here
 * instead. Every hop is fail-closed:
 * - cycles/back-edges/diamonds are deduped by `visited`;
 * - self/Home/protected orchestrator roots truncate the whole branch;
 * - any node with binding rows must have one non-empty owner equal to the current root session,
 *   otherwise the branch is truncated (active or released alike);
 * - a node missing both tree and live chat metadata is still traversed so descendants are not
 *   silently dropped, but is recorded as `blocked_safety` + safety reason so the card cannot close
 *   or archive while its state is unverifiable;
 * - every open descendant target requires an explicit settled last turn.
 */
export function scanCleanupDescendants(
  input: CleanupDescendantScanInput,
): CleanupDescendantScanResult {
  const rootId = normalizeCleanupId(input.rootChatId)
  const result: CleanupDescendantScanResult = {
    targets: {},
    bridgedTargets: {},
    safetyReasons: [],
    unverifiedChatIds: [],
    paths: {},
    verifiedChatIds: [],
    rejectedChatIds: [],
  }
  if (!rootId) return result

  const treeNodes = new Map<string, SessionNode>()
  const treeChildren = new Map<string, string[]>()
  if (input.tree) {
    const noteNode = (node: SessionNode): void => {
      const id = normalizeCleanupId(node.chatId)
      if (!id) return
      if (!treeNodes.has(id)) treeNodes.set(id, node)
      const children = (node.children ?? [])
        .map((child) => normalizeCleanupId(child.chatId))
        .filter((child): child is string => Boolean(child))
      if (children.length > 0) treeChildren.set(id, children)
    }
    noteNode(input.tree.root)
    for (const node of input.tree.nodes ?? []) noteNode(node)
  }

  const otherTreeChildren = new Map<string, string[]>()
  const otherTreeRoots = new Set<string>()
  for (const otherTree of input.otherRootTrees ?? []) {
    if (!otherTree) continue
    const otherRootId = normalizeCleanupId(otherTree.root?.chatId)
    if (!otherRootId || otherRootId === rootId) continue
    otherTreeRoots.add(otherRootId)
    const noteOther = (node: SessionNode): void => {
      const id = normalizeCleanupId(node.chatId)
      if (!id) return
      const children = (node.children ?? [])
        .map((child) => normalizeCleanupId(child.chatId))
        .filter((child): child is string => Boolean(child))
      if (children.length > 0) {
        const existing = otherTreeChildren.get(id) ?? []
        otherTreeChildren.set(id, [...existing, ...children])
      }
    }
    noteOther(otherTree.root)
    for (const node of otherTree.nodes ?? []) noteOther(node)
  }

  const chatIndex = new Map<string, { chat: RawChat; botId: string }>()
  for (const [botId, chats] of Object.entries(input.chatsByBot ?? {})) {
    for (const chat of chats ?? []) {
      const id = normalizeCleanupId(chat.id)
      if (id && !chatIndex.has(id)) chatIndex.set(id, { chat, botId })
    }
  }

  const bindingsByTarget = new Map<string, BindingRow[]>()
  const bindingOutgoing = new Map<string, Array<{ child: string; binding: BindingRow }>>()
  for (const binding of input.bindings ?? []) {
    const owner = normalizeCleanupId(binding.sessionId)
    const target = normalizeCleanupId(binding.targetChatId)
    if (target) {
      const rows = bindingsByTarget.get(target) ?? []
      rows.push(binding)
      bindingsByTarget.set(target, rows)
    }
    if (!owner || !target || owner === target) continue
    const list = bindingOutgoing.get(owner) ?? []
    list.push({ child: target, binding })
    bindingOutgoing.set(owner, list)
  }

  const edgeOutgoing = new Map<string, string[]>()
  const persistedLinkedChildren = new Set<string>()
  for (const edge of input.discoveredEdges ?? []) {
    const parent = normalizeCleanupId(edge.parent)
    const child = normalizeCleanupId(edge.child)
    if (!parent || !child || parent === child) continue
    const list = edgeOutgoing.get(parent) ?? []
    list.push(child)
    edgeOutgoing.set(parent, list)
    // Direct root->out-of-tree edges are handoff/closeout artifacts, not legacy bridge paths; keep
    // them out of the bridge overlap marker so out-of-tree closeout chats keep Condition-B semantics.
    if (parent !== rootId) persistedLinkedChildren.add(child)
  }

  const knownRootIds = new Set<string>([rootId])
  const protectedIds = new Set<string>([rootId])
  for (const raw of input.knownRootChatIds ?? []) {
    const id = normalizeCleanupId(raw)
    if (id) {
      knownRootIds.add(id)
      protectedIds.add(id)
    }
  }
  for (const raw of input.protectedChatIds ?? []) {
    const id = normalizeCleanupId(raw)
    if (id) protectedIds.add(id)
  }

  const currentReachable = new Set<string>([rootId])
  const reachQueue = [rootId]
  while (reachQueue.length > 0) {
    const current = reachQueue.shift() as string
    const nexts: string[] = []
    for (const child of treeChildren.get(current) ?? []) nexts.push(child)
    for (const entry of bindingOutgoing.get(current) ?? []) nexts.push(entry.child)
    for (const child of edgeOutgoing.get(current) ?? []) nexts.push(child)
    for (const next of nexts) {
      if (!next || next === rootId || currentReachable.has(next)) continue
      currentReachable.add(next)
      reachQueue.push(next)
    }
  }

  const otherRootSeeds = new Set<string>()
  for (const id of knownRootIds) if (id !== rootId) otherRootSeeds.add(id)
  for (const id of protectedIds) if (id !== rootId) otherRootSeeds.add(id)
  for (const id of otherTreeRoots) if (id !== rootId) otherRootSeeds.add(id)
  // Any binding owner / edge parent outside the current root's reachable graph is another owner
  // (known or inferred root); treat its reachability as a cross-root ownership conflict too.
  for (const owner of bindingOutgoing.keys()) {
    if (owner !== rootId && !currentReachable.has(owner)) otherRootSeeds.add(owner)
  }
  for (const parent of edgeOutgoing.keys()) {
    if (parent !== rootId && !currentReachable.has(parent)) otherRootSeeds.add(parent)
  }

  const otherRootReachable = new Set<string>()
  const otherQueue = [...otherRootSeeds]
  for (const seed of otherRootSeeds) otherRootReachable.add(seed)
  while (otherQueue.length > 0) {
    const current = otherQueue.shift() as string
    const nexts: string[] = []
    for (const child of treeChildren.get(current) ?? []) nexts.push(child)
    for (const child of otherTreeChildren.get(current) ?? []) nexts.push(child)
    for (const entry of bindingOutgoing.get(current) ?? []) nexts.push(entry.child)
    for (const child of edgeOutgoing.get(current) ?? []) nexts.push(child)
    for (const next of nexts) {
      if (!next || next === rootId || otherRootReachable.has(next)) continue
      otherRootReachable.add(next)
      otherQueue.push(next)
    }
  }

  const rejected = new Set<string>()
  const markRejectedBranch = (start: string): void => {
    const queue = [start]
    while (queue.length > 0) {
      const current = queue.pop() as string
      if (!current || current === rootId || rejected.has(current)) continue
      rejected.add(current)
      for (const child of treeChildren.get(current) ?? []) queue.push(child)
      for (const child of otherTreeChildren.get(current) ?? []) queue.push(child)
      for (const entry of bindingOutgoing.get(current) ?? []) queue.push(entry.child)
      for (const child of edgeOutgoing.get(current) ?? []) queue.push(child)
    }
  }
  for (const [target, rows] of bindingsByTarget) {
    const owners = new Set<string>()
    let invalidOwner = false
    for (const row of rows) {
      const owner = normalizeCleanupId(row.sessionId)
      if (!owner) {
        invalidOwner = true
        break
      }
      owners.add(owner)
    }
    if (invalidOwner || owners.size !== 1 || !owners.has(rootId)) markRejectedBranch(target)
  }
  for (const id of protectedIds) if (id !== rootId) markRejectedBranch(id)
  for (const id of otherRootReachable) markRejectedBranch(id)
  for (const [id, info] of chatIndex) {
    if (info.chat.home === true || info.chat.self === true) markRejectedBranch(id)
  }
  for (const [id, node] of treeNodes) {
    if (node.home === true) markRejectedBranch(id)
  }

  const visited = new Set<string>([rootId])
  result.paths[rootId] = [rootId]

  const addTarget = (chatId: string, record: CleanupTargetRecord, viaPersisted: boolean): void => {
    if (result.targets[chatId]) return
    result.targets[chatId] = record
    if (viaPersisted) result.bridgedTargets[chatId] = record
  }

  const walk = (
    parent: string,
    path: string[],
    viaPersisted: boolean,
    unverifiedAncestor: string | null,
  ): void => {
    // Tree children first keep the historical tree order; persisted bindings/edges then fill the
    // legacy bridge gaps (released root->mid, closed/missing mid, deeper persisted edges).
    const edges: Array<{ child: string; persisted: boolean }> = []
    for (const child of treeChildren.get(parent) ?? []) edges.push({ child, persisted: false })
    for (const entry of bindingOutgoing.get(parent) ?? []) {
      edges.push({ child: entry.child, persisted: true })
    }
    if (parent !== rootId) {
      for (const child of edgeOutgoing.get(parent) ?? []) edges.push({ child, persisted: true })
    }

    for (const edge of edges) {
      const child = edge.child
      if (!child || child === parent || visited.has(child)) continue
      if (rejected.has(child)) {
        markRejectedBranch(child)
        continue
      }

      const rows = bindingsByTarget.get(child) ?? []
      if (rows.length > 0) {
        const owners = new Set<string>()
        let invalidOwner = false
        for (const row of rows) {
          const owner = normalizeCleanupId(row.sessionId)
          if (!owner) {
            invalidOwner = true
            break
          }
          owners.add(owner)
        }
        // Foreign, empty, missing or conflicting owners truncate the entire branch, regardless of
        // whether the binding is active or released.
        if (invalidOwner || owners.size !== 1 || !owners.has(rootId)) {
          markRejectedBranch(child)
          continue
        }
      }

      const treeNode = treeNodes.get(child)
      const chatInfo = chatIndex.get(child)
      const verified = Boolean(treeNode || chatInfo)
      const home = treeNode?.home === true || chatInfo?.chat.home === true
      const self = chatInfo?.chat.self === true
      if (home || self || protectedIds.has(child) || otherRootReachable.has(child)) {
        markRejectedBranch(child)
        continue
      }

      visited.add(child)
      const childPath = [...path, child]
      const childViaPersisted =
        viaPersisted || edge.persisted || persistedLinkedChildren.has(child)
      result.paths[child] = childPath
      if (verified) result.verifiedChatIds.push(child)

      const pathUnverified = unverifiedAncestor
      if (!verified) {
        const reason = `无法核验桥接路径会话 ${child} 的安全状态`
        if (!result.safetyReasons.includes(reason)) result.safetyReasons.push(reason)
        if (!result.unverifiedChatIds.includes(child)) result.unverifiedChatIds.push(child)
        const botName = rows.find((row) => row.targetBot)?.targetBot
        addTarget(
          child,
          {
            chatId: child,
            ...(botName ? { botName } : {}),
            state: 'blocked_safety',
            requiresSettledTurn: true,
            lastReasonKind: 'blocked',
            lastReasonText: reason,
          },
          childViaPersisted,
        )
      } else {
        const closed = treeNode?.closed === true || chatInfo?.chat.closed === true
        if (!closed) {
          const lastTurn = chatInfo?.chat.lastTurn ?? treeNode?.lastTurn
          const settled = lastTurn?.state === 'settled'
          const botName = treeNode?.botName ?? rows.find((row) => row.targetBot)?.targetBot
          const title = treeNode?.chatTitle ?? chatInfo?.chat.title
          const ancestorReason = pathUnverified
            ? `无法核验桥接路径会话 ${pathUnverified} 的安全状态`
            : null
          addTarget(
            child,
            {
              chatId: child,
              ...(botName ? { botName } : {}),
              ...(title && title !== child ? { title } : {}),
              state: ancestorReason ? 'blocked_safety' : settled ? 'pending' : 'blocked_safety',
              requiresSettledTurn: true,
              ...(ancestorReason
                ? { lastReasonKind: 'blocked', lastReasonText: ancestorReason }
                : settled
                  ? {}
                  : {
                      lastReasonKind: 'blocked',
                      lastReasonText: '仍有运行中或等待回复的 Agent',
                    }),
            },
            childViaPersisted,
          )
        }
      }

      walk(child, childPath, childViaPersisted, verified ? pathUnverified : child)
    }
  }

  walk(rootId, [rootId], false, null)
  // The current root is never a downstream cleanup target: reject it so old pending/targets
  // carrying the root id can never reach close/archive or release foreign bindings.
  rejected.add(rootId)
  result.rejectedChatIds = [...rejected]
  return result
}
