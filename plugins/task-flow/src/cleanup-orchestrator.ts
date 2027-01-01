// Dragging a card to「已完成」is a decision, not a button. This module inspects the whole task tree
// first (active workers, downstream chats, dirty or unpushed worktrees), then plans and runs the
// cascade: stop/release workers, mail every downstream bot a cleanup handoff bottom-up, or delegate
// a precise closeout to the configured closeout bot and only reclaim once the tree is clean again.
// Nothing here deletes a worktree or a line of local code.
import {
  CLEANUP_MARKER,
  CLEANUP_PROGRESS_ITEMS_LIMIT,
  CLEANUP_PROTOCOL_MARKER,
  CLOSED_ITEM_STATUSES,
  PLUGIN_NO_REPLY_RULE,
  normalizeOrphanCleanupSentAt,
  isConfirmedNonGit,
  type BindingRow,
  type CardConvergenceTarget,
  type ChatCloseReadiness,
  type CleanupCloseIssue,
  type CleanupOutcome,
  type CleanupProgress,
  type CleanupProgressItem,
  type CleanupTargetRecord,
  type CleanupTargetState,
  type CloseChatOutcome,
  type CloseRefusalCategory,
  type CleanupRequest,
  type CleanupState,
  type CloseoutInspection,
  type CloseoutTier,
  type DownstreamSession,
  type GitProbe,
  type RawChat,
  type SessionRelationTree,
  type StoredCardState,
  type StoredEdge,
  type WorkerNode,
} from './protocol.ts'
import { cleanDisplayTitle, normalizeSessionId } from './graph-builder.ts'
import { scanCleanupDescendants } from './cleanup-scan.ts'
import { type HandoffInput, type HandoffResult } from './orca-cli.ts'
import {
  MAX_CLEANUP_ATTEMPTS,
  WAIT_ITEMS_GRACE_MS,
  backoffDelayMs,
  classifyCloseRefusalV2,
  decideCardConvergence,
  decideTargetAction,
  legacyReasonKindForCategory,
  minimalCleanupFingerprint,
  minimalCleanupRetryDelayMs,
  reasonTextForCategory,
  normalizeReasonText,
  type CardConvergenceSafety,
  type IsolatedWindowDecision,
} from './cleanup-policy.ts'

/** Waiting for downstream chats to be reclaimed. Past this we hint at a foreground tab and keep polling. */
export const CLEANING_TIMEOUT_MS = 45_000
/**
 * A downstream chat that reports no open Item, no live Worker and no `working` Agent is already settled
 * — but Orca only sets `chat.closed` for some of them. This grace gives Orca a moment to spin up the
 * downstream Bot and mark it `working` after the `[task-flow:cleanup]` handoff, so a chat that was
 * genuinely idle before the cleanup is not reclaimed inside that startup window.
 */
export const CLEANING_SETTLE_GRACE_MS = 15_000
/**
 * Past this a downstream chat that never settles is no longer flipped to a permanent `blocked`; the card
 * stays `cleaning` with a named diagnostic and the board drops to a lower-frequency re-poll (and the
 * full-scan Orphan Reaper keeps converging residues), so it never spins an `--all` fetch every 15s.
 */
export const CLEANING_HARD_TIMEOUT_MS = 180_000
/** Waiting for the closeout bot's precise commit/PR. A real closeout needs minutes, not seconds. */
export const CLOSEOUT_TIMEOUT_MS: Record<CloseoutTier, number> = { A: 600_000, B: 1_200_000 }
/**
 * Minimal backoff before an already-messaged orphan closeout chat may be mailed a cleanup handoff
 * again. The persisted `(rootSessionId, targetChatId)` marker suppresses retries/restarts inside it.
 */
export const ORPHAN_CLEANUP_RETRY_BACKOFF_MS = 15 * 60_000

const CLEANUP_HINT =
  '部分会话可能正停留在前台标签页，请切离该标签页以触发 Orca 自动回收'

export type CleanupIo = {
  stopWorker(dispatchId: string): Promise<boolean>
  releaseWorker(dispatchId: string): Promise<boolean>
  /** `orca orchestration worker-abandon`: the fallback when a release is retained but a parked worker
   *  must still not count as live. */
  abandonWorker(dispatchId: string): Promise<boolean>
  sendHandoff(input: HandoffInput): Promise<HandoffResult>
  /**
   * The chat id a `--chat new` handoff created. `sendHandoff`'s receipt often carries no chat id, so
   * the caller resolves it (inbox `to_handle`) and the cleanup state can track the closeout chat.
   */
  resolveNewChatId(sent: HandoffResult): Promise<string>
  now(): number
}

export type BotTarget = { botId: string; botName: string }

export type ExecuteCleanupInput = {
  request: CleanupRequest
  tree: SessionRelationTree
  inspection: CloseoutInspection
  /** The configured closeout bot, already resolved against `orca bot list`. */
  closeoutBot: BotTarget | null
  /** Where a closeout request goes when no closeout bot is configured: the first-level executor. */
  fallbackChat: { botId: string; botName: string; chatId: string; lastSaid?: string | null } | null
  /** Extra sessions to close too, such as the closeout bot's temporary chat. */
  extraChats?: { botId: string; botName: string; chatId: string }[]
  /**
   * The closeout chat id the card already carried (a `blocked` card keeps the chat a previous
   * delegation left behind). A retried delegation closes it, and a failed retry keeps it in the state
   * so the handle is never lost.
   */
  previousCloseoutChatId?: string
  /** Persisted orphan-cleanup sent markers for this card, keyed by target chat id. */
  previousOrphanCleanupSentAt?: Record<string, number>
  /**
   * Cleanup-only historical bridge targets (released bindings + persisted edges) that the shared
   * relation tree intentionally does not contain. Seeded into the first standard cleanup pass with
   * `requiresSettledTurn: true`; existing targets are never overwritten.
   */
  residualTargets?: Record<string, CleanupTargetRecord>
  /** Targets currently owned by another root/session, protected, or on a truncated branch. */
  rejectedTargetIds?: Iterable<string>
  /** Targets hit by the cleanup bridge scan (including shared-tree-first overlaps). */
  bridgeTargetIds?: Iterable<string>
  io: CleanupIo
}

export type ExecuteCleanupResult = CleanupOutcome & {
  state: NonNullable<StoredCardState['cleanup']>
  warnings: string[]
}

export type InspectInput = {
  cardId: string
  tree: SessionRelationTree
  /** Fresh Git probes by absolute path; they win over whatever the last snapshot cached. */
  gitProbes: Record<string, GitProbe>
  /**
   * Worktree paths the caller already knows are gone (deleted on disk and no longer in `worktree ps`).
   * They must never reach the closeout modal or the closeout request: probing a ghost only invents an
   * error and asks the closeout bot to clean a folder that no longer exists.
   */
  excludePaths?: string[]
  /**
   * Child worktree paths that another task's live dispatch is currently reusing. They are excluded
   * from every closeout/deletion candidate: cleaning or deleting a worktree another task runs in
   * would throw away that task's code (W1 reuse guard).
   */
  excludeReusedPaths?: string[]
}

function worktreeNodesOf(
  tree: SessionRelationTree,
  gitProbes: Record<string, GitProbe>,
  excludePaths: readonly string[] = [],
  excludeReusedPaths: readonly string[] = [],
) {
  const excluded = new Set(excludePaths)
  const excludedReused = new Set(excludeReusedPaths)
  const byPath = new Map<string, CloseoutInspection['worktrees'][number]>()
  for (const node of tree.nodes) {
    for (const worktree of node.worktrees) {
      if (byPath.has(worktree.path)) continue
      if (excluded.has(worktree.path)) continue
      // A child worktree another task's live dispatch reuses is never a closeout/deletion candidate.
      if (excludedReused.has(worktree.path)) continue
      const probe = gitProbes[worktree.path]
      // A path gone from disk is a ghost reclaimed externally: never show it in the modal or ask the
      // closeout bot to clean a folder that no longer exists.
      if (probe?.missing) continue
      byPath.set(worktree.path, {
        ...worktree,
        branch: probe?.branch ?? worktree.branch,
        isDirty: probe?.isDirty ?? worktree.isDirty,
        changedFiles: probe?.changedFiles ?? worktree.changedFiles,
        aheadCount: probe?.aheadCount ?? worktree.aheadCount,
        hasUpstream: probe?.hasUpstream ?? worktree.hasUpstream,
        // Only a probe that SUCCEEDED may set `isRepo`: a failed probe (EACCES / timeout) carries a
        // `probeError` and must never be downgraded to「非 Git 目录」, or its dirtiness would be hidden.
        ...(probe && probe.isRepo !== undefined && !probe.error ? { isRepo: probe.isRepo } : {}),
        ...(probe?.error ? { probeError: probe.error } : {}),
      })
    }
  }
  return [...byPath.values()]
}

function isWorktreeClean(worktree: CloseoutInspection['worktrees'][number]): boolean {
  if (worktree.probeError) return false
  // A confirmed non-Git folder (isRepo === false with no exec error) has no Git changes to protect.
  if (isConfirmedNonGit(worktree)) return true
  return !worktree.isDirty && worktree.aheadCount === 0 && worktree.hasUpstream
}

/**
 * The worktrees a closeout can actually operate on: everything except a *confirmed* non-Git folder.
 * A worktree with a real `probeError` (EACCES / timeout) stays in the set, so it keeps the protection
 * and is never silently dropped from the delegation.
 */
export function closeableWorktrees(inspection: CloseoutInspection): CloseoutInspection['worktrees'] {
  return inspection.worktrees.filter((worktree) => !isConfirmedNonGit(worktree))
}

function worktreeReasons(worktree: CloseoutInspection['worktrees'][number]): string[] {
  const reasons: string[] = []
  if (worktree.probeError) {
    reasons.push(`${worktree.path} 的 Git 探测失败：${worktree.probeError}`)
    return reasons
  }
  // A confirmed non-Git folder has no Git changes at all: never a dirty reason.
  if (isConfirmedNonGit(worktree)) return reasons
  if (worktree.isDirty) {
    const files = worktree.changedFiles
      .slice(0, 8)
      .map((file) => `${file.code} ${file.path}`)
      .join('，')
    const more = worktree.changedFiles.length > 8 ? ` 等 ${worktree.changedFiles.length} 个文件` : ''
    reasons.push(`${worktree.path} 有未提交改动：${files}${more}`)
  }
  if (worktree.aheadCount > 0) {
    reasons.push(`${worktree.path} 有 ${worktree.aheadCount} 个未推送提交`)
  }
  if (!worktree.hasUpstream) {
    reasons.push(`${worktree.path} 没有上游分支，无法确认是否已推送`)
  }
  return reasons
}

const ITEM_PRIORITY = ['blocked', 'needs_you', 'in_progress', 'waiting', 'planned']

/** The item the confirmation modal names for a session: the most urgent open one, else the first. */
function primaryItemOf(
  items: SessionRelationTree['root']['items'],
): DownstreamSession['primaryItem'] {
  const open = items.filter((item) => !CLOSED_ITEM_STATUSES.has((item.status ?? '').trim().toLowerCase()))
  const pool = open.length > 0 ? open : items
  if (pool.length === 0) return null
  const ranked = [...pool].sort((left, right) => {
    const leftRank = ITEM_PRIORITY.indexOf(left.status)
    const rightRank = ITEM_PRIORITY.indexOf(right.status)
    return (leftRank < 0 ? ITEM_PRIORITY.length : leftRank) - (rightRank < 0 ? ITEM_PRIORITY.length : rightRank)
  })
  const item = ranked[0]!
  return { number: item.number, status: item.status }
}

/** Bottom-up: the deepest expert bots first, the first-level executor last. */
function downstreamSessionsOf(tree: SessionRelationTree): DownstreamSession[] {
  return tree.nodes
    .filter((node) => node.depth > 0 && !node.home)
    .slice()
    .sort((left, right) => right.depth - left.depth || left.chatId.localeCompare(right.chatId))
    .map((node) => ({
      chatId: node.chatId,
      botId: node.botId,
      botName: node.botName,
      title: node.chatTitle,
      depth: node.depth,
      closed: node.closed,
      openItemCount: node.items.filter(
        (item) => !CLOSED_ITEM_STATUSES.has((item.status ?? '').trim().toLowerCase()),
      ).length,
      primaryItem: primaryItemOf(node.items),
    }))
}

export function inspectCleanup(input: InspectInput): CloseoutInspection {
  const worktrees = worktreeNodesOf(input.tree, input.gitProbes, input.excludePaths, input.excludeReusedPaths)
  const workers = input.tree.nodes.flatMap((node) => node.workers)
  const activeWorkers = workers.filter((worker) => worker.active)
  const settledWorkers = workers.filter((worker) => !worker.active)

  const reasons: string[] = []
  if (activeWorkers.length > 0) {
    reasons.push(
      `仍有 ${activeWorkers.length} 个活跃 Worker：${activeWorkers
        .map((worker) => {
          const agent = String(worker.agent ?? '').trim() || 'Worker'
          const dispatchId = String(worker.dispatchId ?? '').trim()
          return dispatchId.length > 0 ? `${agent}(${dispatchId})` : agent
        })
        .join('，')}`,
    )
  }
  for (const worktree of worktrees) reasons.push(...worktreeReasons(worktree))

  // 2A: clean, Git-tracked, non-main child worktrees a person may optionally clean up too. A clean
  // main worktree or a non-Git folder is deliberately never offered here.
  const cleanChildWorktrees = worktrees.filter(
    (worktree) => isWorktreeClean(worktree) && !isConfirmedNonGit(worktree) && !worktree.isMainWorktree,
  )

  return {
    cardId: input.cardId,
    isClean: activeWorkers.length === 0 && worktrees.every(isWorktreeClean),
    downstreamSessions: downstreamSessionsOf(input.tree),
    activeWorkers,
    settledWorkers,
    worktrees,
    cleanChildWorktrees,
    reasons,
  }
}

/**
 * True when at least one closeable worktree carries real content risk (dirty / unpushed / no
 * upstream / probe error). This is the residual that must go through a two-stage closeout: a bare
 * `auto_clean` would archive the card and leave that code uncommitted.
 */
export function inspectionHasWorktreeRisk(inspection: CloseoutInspection): boolean {
  return inspection.worktrees.some((worktree) => !isWorktreeClean(worktree))
}

/**
 * True when the card needs the two-stage closeout rather than the plain session cascade: real
 * worktree risk, a clean child worktree still worth cleaning up, or live workers the closeout must
 * stop before touching the worktrees. A clean main/无 worktree card returns false → `auto_clean`.
 */
export function inspectionNeedsCloseout(inspection: CloseoutInspection): boolean {
  if ((inspection.cleanChildWorktrees?.length ?? 0) > 0) return true
  if (inspection.activeWorkers.length > 0) return true
  return inspectionHasWorktreeRisk(inspection)
}

export type CleanupPlan = {
  stops: WorkerNode[]
  releases: WorkerNode[]
  handoffs: DownstreamSession[]
}

/** The standard cascade: stop live workers, release settled ones, mail downstream chats bottom-up. */
export function planStandardCleanup(tree: SessionRelationTree): CleanupPlan {
  const workers = tree.nodes.flatMap((node) => node.workers)
  const seen = new Set<string>()
  const stops: WorkerNode[] = []
  const releases: WorkerNode[] = []
  for (const worker of workers) {
    if (seen.has(worker.dispatchId)) continue
    seen.add(worker.dispatchId)
    if (worker.active) stops.push(worker)
    else if (worker.finishedParked || worker.terminalId) releases.push(worker)
  }
  const handoffs = downstreamSessionsOf(tree).filter((session) => !session.closed)
  return { stops, releases, handoffs }
}

export function buildCleanupHandoffBody(session: DownstreamSession): string {
  // The body carries CLEANUP_PROTOCOL_MARKER so the prompt hook does not inject a second copy of
  // the same cleanup steps; these are the one canonical cleanup instructions.
  return [
    `${CLEANUP_MARKER} ${CLEANUP_PROTOCOL_MARKER} 关闭会话`,
    `编排会话正在回收本任务树，请关闭本会话：${session.title}`,
    '',
    '请按顺序执行：',
    '1. 把本会话名下所有未关闭的 Item 逐个关闭（`orca bot item done`，或 `orca bot item cancel` 并给出原因）。',
    '2. 不再启动任何新 Worker，不再新建 Item。',
    '3. 如需保留结论，直接在本会话输出最终结论。',
    '4. 请勿自行再向其它会话外发清理 handoff：清理由 task-flow 看板统一发起，不要求、也不鼓励 Bot 转发无回执的清理消息。',
    `5. 立即结束本轮回复，不要继续调用工具，以便 Orca 原生回收本会话。${PLUGIN_NO_REPLY_RULE}`,
  ].join('\n')
}

/** 最小定向清理指令：只点名残留 Item ID，不要求下游自行判断是否收尾。 */
export function buildMinimalCleanupBody(session: DownstreamSession, itemIds: string[]): string {
  const ids = [...new Set(itemIds.map((id) => String(id ?? '').trim()).filter((id) => id.length > 0))]
  return [
    `${CLEANUP_MARKER} ${CLEANUP_PROTOCOL_MARKER} 关闭残留 Item`,
    `本会话${session.title ? `「${session.title}」` : ''}仍有 ${ids.length} 个未关闭 Item：`,
    ...ids.map((id) => `- ${id}`),
    '',
    '请只做下面这件事：',
    '1. 逐个关闭上面列出的 Item（`orca bot item done <id>`，或 `orca bot item cancel <id>` 并给出原因）。',
    '2. 不要新建 Item、不要启动 Worker，也不要转发清理消息。',
    `3. 完成后立即结束本轮回复，不要继续调用工具。${PLUGIN_NO_REPLY_RULE}`,
  ].join('\n')
}

export function buildCloseoutRequestSubject(
  inspection: CloseoutInspection,
  requestedTier: CloseoutTier,
): string {
  const tier = closeoutTierForInspection(inspection, requestedTier)
  const worktrees = closeableWorktrees(inspection)
  const branch = worktrees[0]?.branch ?? 'worktree'
  return `[task-flow:closeout:${tier}] 精准收尾 ${branch}（${worktrees.length} 个 worktree）`
}

/**
 * The tier a closeout can really run at. When every closeable worktree is the main worktree, a tier B
 * request would ask the closeout bot to delete branches/worktrees — which must never happen to a main
 * worktree — so the actual semantics are downgraded to tier A (precise commit + push only).
 */
export function closeoutTierForInspection(
  inspection: CloseoutInspection,
  requested: CloseoutTier,
): CloseoutTier {
  const worktrees = closeableWorktrees(inspection)
  const hasChildWorktree = worktrees.some((worktree) => !worktree.isMainWorktree)
  return worktrees.length > 0 && !hasChildWorktree ? 'A' : requested
}

/**
 * The structured closeout request: exactly which worktrees, which files, how many unpushed commits,
 * and what the two tiers allow. A main worktree is always restricted to tier A precise commit + push
 * — no branch or worktree deletion, no branch switch — even when tier B was requested.
 */
export function buildCloseoutRequestBody(input: {
  inspection: CloseoutInspection
  tree: SessionRelationTree
  tier: CloseoutTier
}): string {
  const { inspection, tree } = input
  // The effective tier is always derived here too, so a downgraded all-main request can never leak a
  // `[task-flow:closeout:B]` marker or「合并/清理」wording into the body.
  const tier = closeoutTierForInspection(inspection, input.tier)
  const worktrees = closeableWorktrees(inspection)
  const childWorktrees = worktrees.filter((worktree) => !worktree.isMainWorktree)
  const hasMainWorktree = worktrees.some((worktree) => worktree.isMainWorktree)
  const allMain = worktrees.length > 0 && childWorktrees.length === 0
  const lines: string[] = []
  lines.push(`[task-flow:closeout:${tier}] 收尾请求`)
  // The task's own title, never the request subject: the subject carries the `[task-flow:closeout:A]`
  // marker, and repeating it as「原任务主题」only confuses the closeout bot about what it is closing.
  lines.push(`原任务主题：${cleanDisplayTitle(tree.root.chatTitle)}`)
  lines.push(`编排会话：${tree.root.chatId}`)
  lines.push('')
  lines.push('## 档位约束')
  if (tier === 'A') {
    lines.push('- 档位 A：仅精准清理临时文件并提交推送，不改分支、不合并 PR、不删除 worktree。')
    lines.push('- 只提交下面列出的变更文件；不要 `git add -A`，不要提交无关改动。')
    if (hasMainWorktree) {
      lines.push(
        '- 本次含主 worktree：对主 worktree 只能执行上述档位 A 提交推送，**严禁删除主 worktree、严禁删除或切换主分支**。',
      )
    }
  } else {
    lines.push(
      '- 档位 B：在档位 A 的基础上，按条件合并 PR，并清理已合并的分支与 worktree（仅限下方「可清理的非主子 worktree」）。',
    )
    lines.push('- 合并前必须确认 CI 通过且没有冲突；有冲突就停下来回报，不要强推。')
    if (hasMainWorktree) {
      lines.push(
        '- 本次含主 worktree：**主 worktree 仅允许档位 A 精准清理临时文件并提交推送，严禁删除主 worktree、严禁删除或切换主分支**；档位 B 的合并与清理只针对可清理的非主子 worktree。',
      )
    }
  }
  if (allMain) {
    lines.push(
      '- 注意：本次待收尾的 worktree 全部是主 worktree，已自动限定为不删除任何分支或 worktree，仅做精准提交推送。',
    )
  }
  lines.push('- 无论哪个档位，都不要删除本地未提交的代码，不要 `git reset --hard`、不要 `git clean -fdx`。')
  lines.push('')
  lines.push('## 受影响 worktree')
  for (const worktree of worktrees) {
    lines.push(`- 绝对路径：${worktree.path}`)
    lines.push(`  - 分支：${worktree.branch ?? '（未知）'}`)
    lines.push(`  - PR：${worktree.pr ?? '（无）'}`)
    lines.push(`  - 未推送提交数：${worktree.aheadCount}`)
    lines.push(`  - 是否有上游分支：${worktree.hasUpstream ? '是' : '否'}`)
    lines.push(`  - 是否主 worktree：${worktree.isMainWorktree ? '是' : '否'}`)
    if (worktree.isMainWorktree) {
      lines.push('  - 角色：主 worktree（仅提交推送，严禁删除或切换主分支）')
    } else if (tier === 'B') {
      lines.push('  - 角色：可清理的非主 worktree（档位 B 可按条件合并 PR 并清理）')
    } else {
      lines.push('  - 角色：可清理的非主 worktree')
    }
    if (worktree.changedFiles.length === 0) {
      lines.push('  - 变更文件：无')
    } else {
      lines.push(`  - 变更文件（${worktree.changedFiles.length} 个）：`)
      for (const file of worktree.changedFiles) lines.push(`    - ${file.code} ${file.path}`)
    }
  }
  const missingUpstream = worktrees.filter((worktree) => !worktree.probeError && !worktree.hasUpstream)
  if (missingUpstream.length > 0) {
    lines.push('')
    lines.push('## 上游跟踪（必须先补设）')
    lines.push(`- 下列 worktree 当前没有可用的上游跟踪：${missingUpstream.map((worktree) => worktree.path).join('、')}`)
    lines.push('- 分支缺少 `@{u}` 配置时，请执行 `git push -u <remote> <branch>`；确认远端已有同名分支时，改用 `git branch --set-upstream-to=<remote>/<branch> <branch>` 建立关联。')
    lines.push('- 不补设上游跟踪，插件复检会以「没有上游分支」再次拦截收尾，卡片会重新回到异常阻塞。')
    lines.push('- 若该仓库确实没有任何远端，请明确说明原因并停下，不要凭空创建远端。')
  }
  lines.push('')
  lines.push('## 完成后的回报')
  lines.push('- 请直接在本会话输出最终结果消息：每个 worktree 的最终 HEAD、是否已推送、是否已合并、是否已清理。')
  lines.push('- 发件方是 `task-flow` 看板插件：插件会自动观测本会话的完成状态。')
  lines.push('- 清理由 task-flow 看板统一发起，不要求、也不鼓励你自行再向其它会话外发无回执的清理 handoff。')
  lines.push('- 如果无法让 worktree 变干净，明确说明原因并停下，等 owner 裁定。')
  return lines.join('\n')
}

function cleanupStateOf(
  request: CleanupRequest,
  state: CleanupState,
  now: number,
  message: string,
  pendingChatIds: string[],
  closeoutChatId?: string,
  closeoutTier?: CloseoutTier,
  closeoutBaselineLastSaid?: string,
  targets?: Record<string, CleanupTargetRecord>,
  orphanCleanupSentAt?: Record<string, number>,
): NonNullable<StoredCardState['cleanup']> {
  const orphanMarkers = normalizeOrphanCleanupSentAt(orphanCleanupSentAt)
  return {
    state,
    mode: request.mode,
    startedAt: now,
    updatedAt: now,
    message,
    pendingChatIds,
    ...(closeoutChatId ? { closeoutChatId } : {}),
    ...(closeoutTier ? { closeoutTier } : {}),
    ...(closeoutBaselineLastSaid !== undefined ? { closeoutBaselineLastSaid } : {}),
    ...(targets && Object.keys(targets).length > 0 ? { targets } : {}),
    ...(Object.keys(orphanMarkers).length > 0 ? { orphanCleanupSentAt: orphanMarkers } : {}),
  }
}

/**
 * Release a parked/settled worker, falling back to `worker-abandon` when the release is `retained`
 * (Orca exits 0 but did not really release). Returns whether either path succeeded.
 */
async function releaseOrAbandon(io: CleanupIo, dispatchId: string): Promise<boolean> {
  if (await io.releaseWorker(dispatchId)) return true
  return io.abandonWorker(dispatchId) // worker-release 返回 retained/未真正释放时兜底
}

export async function executeCleanup(input: ExecuteCleanupInput): Promise<ExecuteCleanupResult> {
  const { request, tree, inspection, io } = input
  const now = io.now()
  const warnings: string[] = []
  let orphanCleanupSentAt = normalizeOrphanCleanupSentAt(input.previousOrphanCleanupSentAt)

  if (request.mode === 'delegate_closeout_then_clean') {
    // 0-worktree guard (A5): a closeout only makes sense when there is a Git worktree to clean. When
    // the card has none (zero worktrees, or only non-Git folders), a delegation would send an empty
    // 「0 个 worktree」request — degrade to the standard cascade instead of that noise.
    const gitWorktrees = closeableWorktrees(inspection)
    if (gitWorktrees.length > 0) {
      const tier: CloseoutTier = closeoutTierForInspection(
        inspection,
        request.closeoutTier === 'B' ? 'B' : 'A',
      )
      const target = input.closeoutBot ?? (input.fallbackChat ? { botId: input.fallbackChat.botId, botName: input.fallbackChat.botName } : null)
      if (!target) {
        const message = '未配置收尾 Bot，也找不到该任务的一级执行 Bot 会话，无法委派收尾'
        return {
          cardId: request.cardId,
          cleanupState: 'blocked',
          message,
          pendingChatIds: [],
          // The delegation never started, so the chat the previous attempt left behind stays tracked.
          state: cleanupStateOf(
            request,
            'blocked',
            now,
            message,
            [],
            input.previousCloseoutChatId,
            undefined,
            undefined,
            undefined,
            orphanCleanupSentAt,
          ),
          warnings,
        }
      }
      const subject = buildCloseoutRequestSubject(inspection, tier)
      const body = buildCloseoutRequestBody({ inspection, tree, tier })
      const chat = input.closeoutBot ? 'new' : input.fallbackChat?.chatId
      // Nobody may keep writing into the worktrees the closeout bot is about to commit.
      for (const worker of inspection.activeWorkers) {
        const ok = await io.stopWorker(worker.dispatchId)
        if (!ok) warnings.push(`停止 Worker ${worker.dispatchId} 失败`)
      }
      // A finished-but-parked worker is not in `activeWorkers`, so the stop loop above skips it. It is
      // still a real terminal the closeout must release (via dispatchId) before the closeout bot runs.
      const allWorkers = tree.nodes.flatMap((n) => n.workers)
      for (const worker of allWorkers) {
        if (!worker.finishedParked) continue
        const ok = await releaseOrAbandon(io, worker.dispatchId)
        if (!ok) warnings.push(`释放停泊 Worker ${worker.dispatchId} 失败`)
      }
      const sent = await io.sendHandoff({
        bot: target.botName || target.botId,
        ...(chat ? { chat } : {}),
        subject,
        body,
        type: 'handoff',
        payload: JSON.stringify({
          kind: 'closeout',
          cardId: request.cardId,
          rootChatId: tree.root.chatId,
          tier,
        }),
      })
      if (!sent.ok) {
        const message = `收尾委派发送失败：${normalizeReasonText(sent.message)}`
        return {
          cardId: request.cardId,
          cleanupState: 'blocked',
          message,
          pendingChatIds: [],
          // No new closeout chat exists, so the old handle must survive for the next retry.
          state: cleanupStateOf(
            request,
            'blocked',
            now,
            message,
            [],
            input.previousCloseoutChatId,
            undefined,
            undefined,
            undefined,
            orphanCleanupSentAt,
          ),
          warnings,
        }
      }
      const message = `已把档位 ${tier} 收尾请求委派给 ${target.botName || target.botId}，等待其回报后再次只读探测 Git`
      // `--chat new` receipts usually carry no chat id: resolve it so `advanceCleanups` can watch the
      // closeout chat's reply instead of waiting out the 600s timeout.
      const newChatId = chat === 'new' ? await io.resolveNewChatId(sent) : ''
      // Without a new chat there is no id in the send receipt; the executor's own chat is the target.
      const closeoutChatId =
        newChatId || sent.message || (input.closeoutBot ? '' : (input.fallbackChat?.chatId ?? ''))
      // A reused executor chat may already hold an old reply: remember it, so only a new one counts as
      // the closeout reporting back.
      const baseline = chat === 'new' ? undefined : (input.fallbackChat?.lastSaid ?? '')
      // A retried delegation must not orphan the chat the previous attempt left behind: close every
      // leftover chat now, strictly excluding the chat this delegation just created (a reused executor
      // chat *is* the new closeout chat) and deduping by normalised id. A failed close only warns —
      // the new delegation already owns the card.
      const createdId = normalizeSessionId(closeoutChatId) ?? closeoutChatId
      const seenOrphans = new Set<string>()
      for (const orphan of input.extraChats ?? []) {
        const orphanId = normalizeSessionId(orphan.chatId) ?? orphan.chatId
        if (orphanId.length === 0 || orphanId === createdId || seenOrphans.has(orphanId)) continue
        seenOrphans.add(orphanId)
        const previousSentAt = orphanCleanupSentAt[orphanId]
        if (previousSentAt !== undefined && now - previousSentAt < ORPHAN_CLEANUP_RETRY_BACKOFF_MS) {
          continue
        }
        const closed = await io.sendHandoff({
          bot: orphan.botName || orphan.botId || orphan.chatId,
          chat: orphan.chatId,
          subject: `${CLEANUP_MARKER} 关闭会话`,
          payload: JSON.stringify({ kind: 'cleanup_chat', chatId: orphan.chatId }),
          body: buildCleanupHandoffBody({
            chatId: orphan.chatId,
            botId: orphan.botId,
            botName: orphan.botName,
            title: orphan.chatId,
            depth: 99,
            closed: false,
            openItemCount: 0,
            primaryItem: null,
          }),
          type: 'handoff',
        })
        if (!closed.ok) {
          warnings.push(`向旧收尾会话 ${orphan.chatId} 发送清理 handoff 失败：${closed.message}`)
        } else {
          orphanCleanupSentAt[orphanId] = now
        }
      }
      orphanCleanupSentAt = normalizeOrphanCleanupSentAt(orphanCleanupSentAt)
      return {
        cardId: request.cardId,
        cleanupState: 'closing_out',
        message,
        pendingChatIds: [],
        ...(closeoutChatId ? { closeoutChatId } : {}),
        state: cleanupStateOf(
          request,
          'closing_out',
          now,
          message,
          [],
          closeoutChatId || undefined,
          tier,
          baseline,
          undefined,
          orphanCleanupSentAt,
        ),
        warnings,
      }
    }
  }

  const plan = planStandardCleanup(tree)
  for (const worker of plan.stops) {
    const ok = await io.stopWorker(worker.dispatchId)
    if (!ok) warnings.push(`停止 Worker ${worker.dispatchId} 失败`)
  }
  for (const worker of plan.releases) {
    const ok = worker.finishedParked
      ? await releaseOrAbandon(io, worker.dispatchId)
      : await io.releaseWorker(worker.dispatchId)
    if (!ok) warnings.push(`释放 Worker ${worker.dispatchId} 失败`)
  }

  const handoffIds = new Set(
    plan.handoffs.map((session) => normalizeSessionId(session.chatId) ?? session.chatId),
  )
  const extra: DownstreamSession[] = (input.extraChats ?? [])
    .filter((chat) => !handoffIds.has(normalizeSessionId(chat.chatId) ?? chat.chatId))
    .map((chat) => ({
      chatId: chat.chatId,
      botId: chat.botId,
      botName: chat.botName,
      title: chat.chatId,
      depth: 99,
      closed: false,
      openItemCount: 0,
      primaryItem: null,
    }))

  // v0.10.0: the standard cascade no longer mails an all-or-nothing cleanup handoff to every chat.
  // It seeds one independent target per still-open downstream chat; `advanceCleanups` then closes the
  // clean ones deterministically and sends a minimal item-scoped cleanup only where items remain.
  const rejectedTargetIds = new Set(
    [...(input.rejectedTargetIds ?? [])].map((raw) => normalizeSessionId(raw) ?? raw),
  )
  const targets: Record<string, CleanupTargetRecord> = {}
  const pendingChatIds: string[] = []
  for (const session of [...plan.handoffs, ...extra]) {
    const chatId = normalizeSessionId(session.chatId) ?? session.chatId
    if (!chatId || targets[chatId] || rejectedTargetIds.has(chatId)) continue
    pendingChatIds.push(chatId)
    targets[chatId] = {
      chatId,
      state: 'pending',
      ...(session.botName ? { botName: session.botName } : {}),
      ...(session.title && session.title !== session.chatId ? { title: session.title } : {}),
    }
  }
  // Cleanup-only historical bridge targets: a legacy `root -> mid` released binding plus persisted
  // `mid -> grandchild` edges are invisible to the shared graph. Seed them here so the very first
  // standard cleanup pass tracks them with the settled-turn requirement (never a silent close_now).
  for (const [rawKey, seed] of Object.entries(input.residualTargets ?? {})) {
    const chatId = normalizeSessionId(seed.chatId || rawKey) ?? (seed.chatId || rawKey)
    if (!chatId || rejectedTargetIds.has(chatId)) continue
    const existing = targets[chatId]
    if (existing) {
      if (seed.requiresSettledTurn === true) existing.requiresSettledTurn = true
      continue
    }
    pendingChatIds.push(chatId)
    targets[chatId] = {
      ...seed,
      chatId,
      state: seed.state ?? 'pending',
      requiresSettledTurn: true,
      ...(seed.openItemIds ? { openItemIds: [...seed.openItemIds] } : {}),
    }
  }

  const modeNote =
    request.mode === 'keep_changes_close_sessions'
      ? '保留本地改动，只关闭下游会话'
      : '关闭下游会话，本地代码与 worktree 一律保留'
  const message =
    pendingChatIds.length === 0
      ? `已停止 ${plan.stops.length} 个 Worker、释放 ${plan.releases.length} 个；没有需要关闭的下游会话（${modeNote}）`
      : `已停止 ${plan.stops.length} 个 Worker、释放 ${plan.releases.length} 个，待关闭 ${pendingChatIds.length} 个下游会话（${modeNote}）`

  return {
    cardId: request.cardId,
    cleanupState: 'cleaning',
    message,
    pendingChatIds,
    state: cleanupStateOf(
      request,
      'cleaning',
      now,
      message,
      pendingChatIds,
      undefined,
      undefined,
      undefined,
      targets,
      orphanCleanupSentAt,
    ),
    warnings,
  }
}

/** The three refusal families the board distinguishes (kept for legacy consumers). */
export type CloseRefusalKind = 'looking' | 'blocked' | 'manual'

export type CloseRefusalClassification = {
  kind: CloseRefusalKind
  /** One Chinese line the card can show. */
  message: string
  retryable: boolean
  /** v0.10.0 finer-grained refusal category. */
  category: CloseRefusalCategory
  /** 展示用原因行：空白规整并截断至 160 字。 */
  reasonText: string
}

function legacyKindForCategory(category: CloseRefusalCategory): CloseRefusalKind {
  if (category === 'looking' || category === 'temporary') return 'looking'
  if (category === 'open_items' || category === 'safety') return 'blocked'
  return 'manual'
}

/**
 * Maps Orca's fixed English refusal reasons to the board's Chinese families via the v0.10.0 policy.
 * Old fields (`kind` / `message` / `retryable`) stay compatible; `category` / `reasonText` are new.
 */
export function classifyCloseRefusal(
  reason: string | null | undefined,
  readiness?: ChatCloseReadiness,
): CloseRefusalClassification {
  const category = classifyCloseRefusalV2(reason, readiness)
  const reasonText = normalizeReasonText(reason, reasonTextForCategory(category))
  return {
    kind: legacyKindForCategory(category),
    message: reasonText,
    retryable: category === 'looking' || category === 'temporary',
    category,
    reasonText,
  }
}

/** Condition B: zero open Items, zero live Workers, no working Agent, and settled by activity or grace. */
export function conditionBSatisfied(
  facts: ChatCleanupFacts | undefined,
  startedAt: number,
  now: number,
): boolean {
  if (!facts) return false
  if (facts.openItemsCount !== 0) return false
  if (facts.activeWorkerCount !== 0) return false
  if (facts.hasWorkingAgent) return false
  // 结构化 lastTurn 优先：open 表示回合仍在推进，即使静默超过宽限期也不得判定已收尾；
  // settled 表示回合已结束（失败/取消同样已停止运行，后续仍由 Item/Worker 核验兜底）；
  // 缺失 lastTurn 时回退既有活动时间 / 宽限期规则。
  const lastTurn = facts.lastTurn
  if (lastTurn?.state === 'open') return false
  // A settled turn from before this cleanup started (or without a timestamp) belongs to a previous
  // round: never let it bypass the activity/grace checks for the current cleanup attempt.
  const settledByTurn =
    lastTurn?.state === 'settled' &&
    typeof lastTurn.at === 'number' &&
    Number.isFinite(lastTurn.at) &&
    lastTurn.at >= startedAt
  const settledByActivity = facts.lastActivityAt !== null && facts.lastActivityAt >= startedAt
  const settledByGrace = now - startedAt >= CLEANING_SETTLE_GRACE_MS
  return settledByTurn || settledByActivity || settledByGrace
}

/**
 * The pending chats that are Condition-B settled right now and should get a `bot chats close`
 * attempt this round. A chat Orca already reports closed is skipped (nothing to close).
 */
export function closeCandidatesFor(input: {
  pendingChatIds: string[]
  chatsClosed: Record<string, boolean>
  chatFacts?: Record<string, ChatCleanupFacts>
  startedAt: number
  now: number
}): string[] {
  const out: string[] = []
  for (const raw of input.pendingChatIds) {
    const chatId = normalizeSessionId(raw) ?? raw
    if (input.chatsClosed[chatId] === true) continue
    const fact = input.chatFacts?.[chatId]
    if (fact?.closed === true) continue
    if (!conditionBSatisfied(fact, input.startedAt, input.now)) continue
    out.push(chatId)
  }
  return out
}

/**
 * Open downstream nodes in the current relation tree that are not yet recorded in a cleanup target map.
 * Used by both the cleanup poll and the one-click retry so descendants left behind by a closed
 * downstream root (or a legacy `blocked` card with empty targets) are still closed and converged.
 */
export type CleanupDescendantContext = {
  rootChatId?: string
  bindings?: readonly BindingRow[]
  discoveredEdges?: readonly StoredEdge[]
  chatsByBot?: Record<string, RawChat[]>
  protectedChatIds?: Iterable<string>
}

export function openDescendantTargets(
  tree: SessionRelationTree,
  context?: CleanupDescendantContext,
): Record<string, CleanupTargetRecord> {
  // The cleanup-only scan walks the shared tree AND persisted bindings/edges, applies per-hop
  // ownership/protection/cycle guards, and keeps unverifiable bridge paths as explicit blockers.
  return scanCleanupDescendants({
    rootChatId: context?.rootChatId ?? tree.root.chatId,
    tree,
    ...(context?.bindings ? { bindings: context.bindings } : {}),
    ...(context?.discoveredEdges ? { discoveredEdges: context.discoveredEdges } : {}),
    ...(context?.chatsByBot ? { chatsByBot: context.chatsByBot } : {}),
    ...(context?.protectedChatIds ? { protectedChatIds: context.protectedChatIds } : {}),
  }).targets
}

export type AdvanceInput = {
  state: NonNullable<StoredCardState['cleanup']>
  /**
   * Open downstream nodes discovered from the relation tree after the cleanup targets were first
   * persisted (e.g. grandchildren behind an already-closed downstream root). Merged without
   * overwriting existing target records.
   */
  extraTargets?: Record<string, CleanupTargetRecord>
  /**
   * Cleanup-only bridge path nodes whose safety could not be verified from live chat/tree metadata.
   * They (and every descendant on the same unverifiable path) stay fail-safe blocked_safety so no
   * target on that branch can be closed or archived until the path becomes verifiable again.
   */
  unverifiedBridgeReasons?: Record<string, string>
  /** Targets currently owned by another root/session, protected, or on a truncated branch. */
  rejectedTargetIds?: Iterable<string>
  /**
   * Closed flag per chat id, exactly as the snapshot reports it: `true` only when the chat is explicitly
   * closed (`chat.closed === true`). A pending chat absent from this map is treated as still open, so a
   * missing entry never reclaims a chat on its own. Condition A of「已收尾完成」.
   */
  chatsClosed: Record<string, boolean>
  /**
   * Legacy per-chat facts (Condition B / degraded old CLI). New callers pass `readiness` instead.
   */
  chatFacts?: Record<string, ChatCleanupFacts>
  /** v0.10.0 per-chat read-only readiness (paged items / workers / agents / needs-you / unread). */
  readiness?: Record<string, ChatCloseReadiness>
  /** v0.10.0 card-level safety summary fed into convergence. */
  cardSafety?: CardConvergenceSafety
  /** Chats whose minimal targeted cleanup was sent this round. */
  cleanupSent?: Record<string, boolean>
  gitProbes: Record<string, GitProbe>
  worktreePaths: string[]
  /** Whether the closeout chat replied or went idle since the delegation. */
  closeoutReplyObserved: boolean
  /** Per-chat answers from `bot chats close` attempted this round. */
  closeResults?: Record<string, CloseChatOutcome>
  /** False when the running Orca CLI has no `bot chats close` (degrade to the old Condition A/B flow). */
  closeSupported?: boolean
  now: number
}

/** The facts a legacy `cleaning` chat must present before it counts as already settled (Condition B). */
export type ChatCleanupFacts = {
  /** Orca reports the chat explicitly closed (`chat.closed === true`). */
  closed: boolean
  /**
   * Open (not `done`/`cancelled`) items owned by this chat. `null` means unknown — the chat could not be
   * attributed to a Bot whose item list was reliably read — and must never be read as `0`.
   */
  openItemsCount: number | null
  /** Live/unsettled Workers running in this chat. */
  activeWorkerCount: number
  /** An Agent in this chat is currently `working` (never reclaim mid-turn). */
  hasWorkingAgent: boolean
  /** The chat's last activity timestamp, or `null`. */
  lastActivityAt: number | null
  /** Orca 返回的结构化最后一回合状态；存在时优先于活动时间/宽限期回退。 */
  lastTurn?: RawChat['lastTurn']
}

export type AdvanceResult = {
  state: CleanupState
  actions: ('continue_clean' | 'reclaim' | 'blocked' | 'none')[]
  message: string
  pendingChatIds: string[]
  /** Refusals / blockers still attached to the pending chats (quarantined targets never appear here). */
  issues: CleanupCloseIssue[]
  /** v0.10.0 per-target records to persist under `cleanup.targets`. */
  targets: Record<string, CleanupTargetRecord>
  /** Chats ready for a deterministic `bot chats close` attempt this round (pre-pass). */
  closeChatIds: string[]
  /** Minimal targeted cleanup directives to send this round (pre-pass). */
  sendCleanup: { chatId: string; itemIds: string[] }[]
  /** True only on a real state transition / actual retry — keeps 15s persistence quiet. */
  changed: boolean
  /** True when `blocked` was produced by the per-target safety red line (not closeout/Git blocking). */
  blockedBySafety?: boolean
  archived?: boolean
  archivedAt?: number
  isolatedItems: IsolatedWindowDecision[]
  cleanupProgress?: CleanupProgress
}

function worktreeLabel(path: string, probe?: GitProbe): string {
  const base = path.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || '工作区'
  const branch = probe?.branch?.trim()
  return branch ? `${base}（分支 ${branch}）` : base
}

function probeReasons(gitProbes: Record<string, GitProbe>, paths: string[]): string[] {
  const reasons: string[] = []
  for (const path of paths) {
    const probe = gitProbes[path]
    const label = worktreeLabel(path, probe)
    if (!probe) {
      reasons.push(`${label} 没有 Git 探测结果`)
      continue
    }
    if (probe.error) {
      reasons.push(`${label} 的 Git 探测失败`)
      continue
    }
    // A ghost path gone from disk or a confirmed non-Git folder has no Git changes to protect.
    if (probe.missing || isConfirmedNonGit(probe)) continue
    if (probe.isDirty) {
      const files = probe.changedFiles
        .slice(0, 6)
        .map((file) => `${file.code} ${file.path}`)
        .join('，')
      reasons.push(`${label} 仍有未提交改动：${files}`)
    }
    if (probe.aheadCount > 0) reasons.push(`${label} 仍有 ${probe.aheadCount} 个未推送提交`)
    if (!probe.hasUpstream) reasons.push(`${label} 没有上游分支`)
  }
  return reasons
}

/**
 * Condition A: the snapshot explicitly marks the chat closed (`chatsClosed[chatId] === true`). Condition B:
 * the chat is genuinely settled — zero open Items, zero live Workers, no `working` Agent — and either it
 * has been active since the cleanup started, or the settle grace has elapsed.
 */
function isChatReclaimed(chatId: string, input: AdvanceInput): boolean {
  if (input.chatsClosed[chatId] === true) return true
  const facts = input.chatFacts?.[chatId]
  if (!facts) return false
  if (facts.closed === true) return true
  return conditionBSatisfied(facts, input.state.startedAt, input.now)
}

function readinessFromFacts(facts: ChatCleanupFacts | undefined): ChatCloseReadiness | undefined {
  if (!facts) return undefined
  return {
    chatId: '',
    closed: facts.closed,
    openItemsCount: facts.openItemsCount,
    itemsUnknown: facts.openItemsCount === null,
    ...(facts.openItemsCount !== null && facts.openItemsCount > 0 ? {} : { openItemIds: [] }),
    activeWorkerCount: facts.activeWorkerCount,
    runningOrWaitingAgent: facts.hasWorkingAgent,
    ...(facts.lastTurn ? { lastTurn: facts.lastTurn } : {}),
    pendingNeedsYouItemIds: [],
    unreadCount: 0,
    unreadUnknown: false,
  }
}

function categoryOfIssue(issue: CleanupCloseIssue | undefined): CloseRefusalCategory | undefined {
  if (!issue) return undefined
  if (issue.category) return issue.category
  const classified = classifyCloseRefusalV2(issue.reason || issue.message)
  if (classified !== 'unknown') return classified
  if (issue.kind === 'looking') return 'looking'
  if (issue.kind === 'manual') return 'manual'
  if (issue.kind === 'blocked') return 'open_items'
  return 'unknown'
}

function issueKindForCategory(category: CloseRefusalCategory): CleanupCloseIssue['kind'] {
  return legacyKindForCategory(category)
}

function normalizeIssue(issue: CleanupCloseIssue, chatId: string): CleanupCloseIssue {
  const category = categoryOfIssue(issue) ?? 'unknown'
  const reasonText = normalizeReasonText(issue.reasonText ?? issue.message)
  return {
    chatId,
    kind: issue.kind,
    reason: issue.reason,
    message: reasonText,
    retryable: issue.retryable,
    category,
    reasonText,
  }
}

function synthesizeTargets(state: NonNullable<StoredCardState['cleanup']>): Record<string, CleanupTargetRecord> {
  if (state.targets && Object.keys(state.targets).length > 0) {
    const out: Record<string, CleanupTargetRecord> = {}
    for (const [key, record] of Object.entries(state.targets)) {
      if (!record || typeof record !== 'object') continue
      const chatId = normalizeSessionId(record.chatId || key) ?? (record.chatId || key)
      if (!chatId) continue
      out[chatId] = { ...record, chatId }
    }
    return out
  }
  const out: Record<string, CleanupTargetRecord> = {}
  const issues = state.closeIssues ?? []
  for (const raw of state.pendingChatIds ?? []) {
    const chatId = normalizeSessionId(raw) ?? raw
    if (!chatId || out[chatId]) continue
    const issue = issues.find((candidate) => (normalizeSessionId(candidate.chatId) ?? candidate.chatId) === chatId)
    const category = categoryOfIssue(issue)
    const reasonText = issue ? normalizeReasonText(issue.reasonText ?? issue.message) : undefined
    out[chatId] = {
      chatId,
      state: issue ? 'blocked_safety' : 'pending',
      ...(category ? { lastReasonKind: category } : {}),
      ...(reasonText ? { lastReasonText: reasonText } : {}),
    }
  }
  return out
}

function targetsEqual(
  left: Record<string, CleanupTargetRecord>,
  right: Record<string, CleanupTargetRecord>,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function targetConvergenceView(record: CleanupTargetRecord): CardConvergenceTarget {
  return {
    chatId: record.chatId,
    state: record.state,
    ...(record.botName ? { botName: record.botName } : {}),
    ...(record.title ? { title: record.title } : {}),
    ...(record.lastReasonKind ? { lastReasonKind: record.lastReasonKind } : {}),
    ...(record.lastReasonText ? { lastReasonText: record.lastReasonText } : {}),
  }
}

function retryOrQuarantineFallback(
  category: CloseRefusalCategory,
  attempts: number,
  now: number,
  rawReason?: string,
): { state: CleanupTargetState; attempts: number; nextRetryAt?: number; reasonKind: string; reasonText: string; quarantined?: boolean } {
  const reasonText = normalizeReasonText(rawReason, reasonTextForCategory(category))
  if (attempts < MAX_CLEANUP_ATTEMPTS) {
    return {
      state: 'retrying',
      attempts: attempts + 1,
      nextRetryAt: now + backoffDelayMs(attempts),
      reasonKind: category,
      reasonText,
    }
  }
  return {
    state: 'quarantined',
    attempts,
    reasonKind: legacyReasonKindForCategory(category),
    reasonText,
    quarantined: true,
  }
}

function progressStateOf(record: CleanupTargetRecord): CleanupProgressItem['state'] {
  if (record.state === 'closed') return 'closed'
  if (record.state === 'quarantined') return 'quarantined'
  if (record.state === 'blocked_safety') return 'blocked'
  if (record.lastReasonKind === 'manual') return 'manual'
  if (record.lastReasonKind === 'looking') return 'looking'
  return 'pending'
}

function progressFromTargets(targets: Record<string, CleanupTargetRecord>): CleanupProgress {
  const list = Object.values(targets)
  const closed = list.filter((record) => record.state === 'closed').length
  const quarantined = list.filter((record) => record.state === 'quarantined').length
  const items: CleanupProgressItem[] = list.slice(0, CLEANUP_PROGRESS_ITEMS_LIMIT).map((record) => ({
    chatId: record.chatId,
    ...(record.botName ? { botName: record.botName } : {}),
    ...(record.title ? { title: record.title } : {}),
    state: progressStateOf(record),
    ...(record.lastReasonText ? { reasonText: normalizeReasonText(record.lastReasonText) } : {}),
    retryable: record.state !== 'closed' && record.state !== 'quarantined',
  }))
  return {
    total: list.length,
    closed,
    pending: list.length - closed - quarantined,
    ...(items.length > 0 ? { items } : {}),
  }
}

/** One poll step of the cleanup state machine. Pure: the caller persists what it returns. */
export function advanceCleanup(input: AdvanceInput): AdvanceResult {
  const pendingChatIds = (input.state.pendingChatIds ?? []).map(
    (chatId) => normalizeSessionId(chatId) ?? chatId,
  )
  const previousIssues = (input.state.closeIssues ?? []).map((issue) =>
    normalizeIssue(issue, normalizeSessionId(issue.chatId) ?? issue.chatId),
  )
  const legacyBlocked =
    input.state.state === 'blocked' || input.state.archiveOnReclaim === true

  if (input.state.state === 'reclaimed') {
    const targets = synthesizeTargets(input.state)
    return {
      state: 'reclaimed',
      actions: ['none'],
      message: input.state.message ?? '',
      pendingChatIds,
      issues: previousIssues,
      targets,
      closeChatIds: [],
      sendCleanup: [],
      changed: false,
      isolatedItems: [],
    }
  }

  if (input.state.state === 'cleaning' || input.state.state === 'blocked') {
    const originalTargets = synthesizeTargets(input.state)
    // Keep an untouched pre-merge baseline for change detection: adding requiresSettledTurn on an
    // existing target must still report changed=true so runtime persists the marker.
    const baselineTargets = synthesizeTargets(input.state)
    const bridgeTargetIds = new Set(
      [...(input.bridgeTargetIds ?? [])].map((raw) => normalizeSessionId(raw) ?? raw),
    )
    for (const [chatId, seed] of Object.entries(input.extraTargets ?? {})) {
      const existing = originalTargets[chatId]
      if (existing) {
        // Preserve existing retry state/nextRetryAt, but a target hit by the bridge scan (including
        // shared-tree-first overlap) must carry the strict settled-turn marker.
        if (seed.requiresSettledTurn === true && bridgeTargetIds.has(chatId)) {
          existing.requiresSettledTurn = true
        }
        continue
      }
      originalTargets[chatId] = {
        ...seed,
        chatId,
        // Newly discovered residual/bridge targets always require an explicit settled turn.
        requiresSettledTurn: true,
        ...(seed.openItemIds ? { openItemIds: [...seed.openItemIds] } : {}),
      }
    }
    const rejectedTargetIds = new Set(
      [...(input.rejectedTargetIds ?? [])].map((raw) => normalizeSessionId(raw) ?? raw),
    )
    const targets: Record<string, CleanupTargetRecord> = {}
    for (const [chatId, record] of Object.entries(originalTargets)) {
      if (rejectedTargetIds.has(chatId)) continue
      targets[chatId] = {
        ...record,
        ...(record.openItemIds ? { openItemIds: [...record.openItemIds] } : {}),
      }
    }
    const closeChatIds: string[] = []
    const sendCleanup: { chatId: string; itemIds: string[] }[] = []
    const issues: CleanupCloseIssue[] = []
    const closeSupported = input.closeSupported !== false

    for (const chatId of Object.keys(targets)) {
      const record = targets[chatId]!
      const rawReadiness = input.readiness?.[chatId]
      const readiness = rawReadiness
        ? { ...rawReadiness, chatId }
        : readinessFromFacts(input.chatFacts?.[chatId])

      if (record.state === 'quarantined') continue

      const explicitlyClosed =
        input.chatsClosed[chatId] === true ||
        readiness?.closed === true ||
        input.closeResults?.[chatId]?.status === 'closed' ||
        input.closeResults?.[chatId]?.status === 'already-closed' ||
        // A chat that no longer exists (`gone`) is treated exactly like an already-closed one: drop
        // the target immediately, with no failed attempt, no quarantine and no「收尾失败」.
        input.closeResults?.[chatId]?.status === 'gone'
      if (explicitlyClosed) {
        if (record.state !== 'closed') {
          record.state = 'closed'
          delete record.nextRetryAt
          delete record.openItemIds
        }
        continue
      }

      if (
        record.state === 'retrying' &&
        record.nextRetryAt !== undefined &&
        input.now < record.nextRetryAt
      ) {
        // Runtime intentionally skips readiness probes for targets still inside their backoff
        // window; never mistake that skipped probe for a missing lastTurn or clear nextRetryAt.
        continue
      }

      const unverifiedBridgeReason = input.unverifiedBridgeReasons?.[chatId]
      if (unverifiedBridgeReason) {
        record.state = 'blocked_safety'
        record.lastReasonKind = 'blocked'
        record.lastReasonText = unverifiedBridgeReason
        delete record.nextRetryAt
        continue
      }

      if (record.requiresSettledTurn && readiness?.lastTurn?.state !== 'settled') {
        // Residual targets need an explicit settled lastTurn on every round; a missing/open turn
        // stays fail-safe blocked with a stable reason and can never be closed or archived.
        record.state = 'blocked_safety'
        record.lastReasonKind = 'blocked'
        if (!(record.lastReasonText ?? '').includes('无法核验')) {
          record.lastReasonText = '仍有运行中或等待回复的 Agent'
        }
        delete record.nextRetryAt
        continue
      }

      if (!closeSupported) {
        // Older Orca without `bot chats close`: degrade to Condition A/B, never invent a quarantine.
        const facts = input.chatFacts?.[chatId]
        const degradedSettled =
          isChatReclaimed(chatId, input) ||
          (Boolean(readiness) &&
            !readiness!.closed &&
            !readiness!.itemsUnknown &&
            readiness!.openItemsCount === 0 &&
            readiness!.activeWorkerCount === 0 &&
            !readiness!.runningOrWaitingAgent &&
            readiness!.lastTurn?.state !== 'open' &&
            readiness!.pendingNeedsYouItemIds.length === 0 &&
            !readiness!.unreadUnknown &&
            readiness!.unreadCount === 0 &&
            input.now - input.state.startedAt >= CLEANING_SETTLE_GRACE_MS)
        if (degradedSettled) {
          record.state = 'closed'
          delete record.nextRetryAt
          delete record.openItemIds
        } else if (record.state === 'closed' && !facts) {
          record.state = 'pending'
        }
        continue
      }

      const closeResult = input.closeResults?.[chatId]
      let refusalCategory: CloseRefusalCategory | undefined
      let refusalReasonText: string | undefined
      if (closeResult && closeResult.status === 'refused') {
        refusalCategory = classifyCloseRefusalV2(closeResult.reason, readiness)
        refusalReasonText = normalizeReasonText(closeResult.reason, '')
      }

      if (!readiness) {
        // No read-only readiness yet: keep the target pending, never guess it clean.
        if (record.state === 'blocked_safety') {
          const category = categoryOfIssue(previousIssues.find((issue) => issue.chatId === chatId))
          if (category) {
            issues.push({
              chatId,
              kind: issueKindForCategory(category),
              reason: '',
              message: normalizeReasonText(record.lastReasonText ?? reasonTextForCategory(category)),
              retryable: true,
              category,
              reasonText: normalizeReasonText(record.lastReasonText ?? reasonTextForCategory(category)),
            })
          }
        }
        continue
      }

      const legacySynthesized = legacyBlocked && !input.state.targets?.[chatId]
      let attempts = Math.max(0, Math.floor(record.attempts ?? 0))
      if (legacySynthesized && record.state === 'blocked_safety' && record.lastReasonKind) {
        const legacyCategory = record.lastReasonKind as CloseRefusalCategory
        if (legacyCategory !== 'open_items' && legacyCategory !== 'safety') {
          attempts = MAX_CLEANUP_ATTEMPTS
        }
      }

      const startedAt =
        record.state === 'waiting_items' && record.nextRetryAt !== undefined
          ? record.nextRetryAt - WAIT_ITEMS_GRACE_MS
          : input.state.startedAt
      const cleanupSentAt =
        record.cleanupSentAt ??
        (record.state === 'waiting_items' && record.nextRetryAt !== undefined
          ? record.nextRetryAt - WAIT_ITEMS_GRACE_MS
          : undefined)

      let action = decideTargetAction({
        readiness,
        ...(refusalCategory
          ? {
              refusal: {
                category: refusalCategory,
                ...(refusalReasonText !== undefined ? { reasonText: refusalReasonText } : {}),
              },
            }
          : {}),
        attempts,
        now: input.now,
        startedAt,
        ...(record.cleanupItemFingerprint !== undefined
          ? { cleanupItemFingerprint: record.cleanupItemFingerprint }
          : {}),
        ...(cleanupSentAt !== undefined ? { cleanupSentAt } : {}),
      })

      if (action.action === 'close_now' && refusalCategory === 'open_items' && !readiness.closed) {
        // Host still claims open items after our paged scan saw zero: retry boundedly, never spin.
        const fallback = retryOrQuarantineFallback('open_items', attempts, input.now, refusalReasonText)
        if (fallback.quarantined) {
          action = {
            action: 'quarantine',
            category: 'open_items',
            reasonKind: 'blocked',
            reasonText: fallback.reasonText,
          }
        } else {
          action = {
            action: 'retry_backoff',
            nextRetryAt: fallback.nextRetryAt as number,
            attempts: fallback.attempts,
            category: 'open_items',
            reasonText: fallback.reasonText,
          }
        }
      }

      if (action.action === 'close_now') {
        if (action.alreadyClosed) {
          record.state = 'closed'
          delete record.nextRetryAt
          delete record.openItemIds
          continue
        }
        if (closeResult) {
          // close_now with a refused outcome (handled via classify above) — classify next step.
          const category: CloseRefusalCategory = refusalCategory ?? 'unknown'
          const next = decideTargetAction({
            readiness,
            refusal: {
              category,
              ...(refusalReasonText !== undefined ? { reasonText: refusalReasonText } : {}),
            },
            attempts,
            now: input.now,
            startedAt,
            ...(record.cleanupItemFingerprint !== undefined
              ? { cleanupItemFingerprint: record.cleanupItemFingerprint }
              : {}),
            ...(cleanupSentAt !== undefined ? { cleanupSentAt } : {}),
          })
          if (next.action === 'close_now') {
            const fallback = retryOrQuarantineFallback(category, attempts, input.now, refusalReasonText)
            if (fallback.quarantined) {
              record.state = 'quarantined'
              record.quarantinedAt = input.now
              record.lastReasonKind = fallback.reasonKind
              record.lastReasonText = normalizeReasonText(fallback.reasonText)
              delete record.nextRetryAt
            } else {
              record.state = 'retrying'
              record.attempts = fallback.attempts
              record.nextRetryAt = fallback.nextRetryAt
              record.lastReasonKind = category
              record.lastReasonText = normalizeReasonText(fallback.reasonText)
              issues.push({
                chatId,
                kind: issueKindForCategory(category),
                reason: '',
                message: normalizeReasonText(fallback.reasonText),
                retryable: true,
                category,
                reasonText: normalizeReasonText(fallback.reasonText),
              })
            }
          } else {
            // Re-run the normal action handling with the refusal-driven decision.
            applyTargetAction({
              action: next,
              record,
              readiness,
              chatId,
              now: input.now,
              cleanupSent: input.cleanupSent?.[chatId] === true,
              sendCleanup,
              issues,
            })
          }
          continue
        }
        // Pre-pass: this chat is ready for a deterministic close attempt this round.
        closeChatIds.push(chatId)
        record.state = 'closing'
        continue
      }

      applyTargetAction({
        action,
        record,
        readiness,
        chatId,
        now: input.now,
        cleanupSent: input.cleanupSent?.[chatId] === true,
        sendCleanup,
        issues,
      })
    }

    const convergenceTargets = Object.values(targets).map(targetConvergenceView)
    const decision = decideCardConvergence({
      targets: convergenceTargets,
      ...(input.cardSafety ? { safety: input.cardSafety } : {}),
      previousState: input.state.state,
      now: input.now,
    })

    // A legacy blocked target converted to `quarantined` by convergence must be persisted as such.
    for (const chatId of decision.quarantineChatIds) {
      const record = targets[chatId]
      if (!record) continue
      if (record.state !== 'quarantined') {
        record.state = 'quarantined'
        record.quarantinedAt = input.now
        if (!record.lastReasonKind) record.lastReasonKind = 'unknown'
        if (!record.lastReasonText) record.lastReasonText = reasonTextForCategory('unknown')
      }
    }

    const finalPending = decision.pendingChatIds
    const stateChanged =
      decision.canArchive
        ? input.state.state !== 'reclaimed'
        : decision.nextState === 'blocked'
          ? input.state.state !== 'blocked'
          : input.state.state !== 'cleaning'
    const realChanged = !targetsEqual(baselineTargets, targets) || stateChanged

    if (decision.canArchive) {
      const isolatedCount = decision.isolatedItems.length
      const archivedAt =
        isolatedCount > 0 || legacyBlocked ? (decision.archivedAt ?? input.now) : undefined
      return {
        state: 'reclaimed',
        actions: ['reclaim'],
        message: '全部下游会话已回收',
        pendingChatIds: [],
        issues: [],
        targets,
        closeChatIds,
        sendCleanup,
        changed: realChanged || archivedAt !== undefined,
        ...(archivedAt !== undefined ? { archived: true, archivedAt } : {}),
        isolatedItems: decision.isolatedItems,
        cleanupProgress: decision.cleanupProgress,
      }
    }

    if (decision.blockedSafety) {
      const message = normalizeReasonText(decision.blockedReasons.join('；'))
      // Keep only blocking issues (a quarantined window is never red text).
      const blockingIssues = issues.filter((issue) => targets[issue.chatId]?.state === 'blocked_safety')
      return {
        state: 'blocked',
        actions: ['blocked'],
        blockedBySafety: true,
        message,
        pendingChatIds: finalPending,
        issues: blockingIssues,
        targets,
        closeChatIds,
        sendCleanup,
        changed: realChanged,
        isolatedItems: decision.isolatedItems,
        cleanupProgress: decision.cleanupProgress,
      }
    }

    // Still cleaning: waiting / retrying / minimal cleanup sent.
    const retrying = Object.values(targets).find((record) => record.state === 'retrying')
    const retryCategory = retrying?.lastReasonKind
    let message = `等待 ${finalPending.length} 个下游会话回收`
    if (retrying) {
      message = normalizeReasonText(
        retrying.lastReasonText ??
          (retryCategory ? reasonTextForCategory(retryCategory as CloseRefusalCategory) : ''),
      )
    }
    if (input.now - input.state.startedAt > CLEANING_HARD_TIMEOUT_MS) {
      const reasons = Object.values(targets)
        .filter((record) => record.state !== 'closed' && record.state !== 'quarantined')
        .map((record) => normalizeReasonText(record.lastReasonText ?? '尚未确认收尾完成'))
      const unique = [...new Set(reasons)].filter((reason) => reason.length > 0)
      message = `收尾未完成：${unique.join('；') || '等待下游会话收敛'}；已降频后台复查`
    } else if (input.now - input.state.startedAt > CLEANING_TIMEOUT_MS) {
      message = CLEANUP_HINT
    }
    return {
      state: 'cleaning',
      actions: ['none'],
      message,
      pendingChatIds: finalPending,
      issues,
      targets,
      closeChatIds,
      sendCleanup,
      changed: realChanged,
      isolatedItems: decision.isolatedItems,
      cleanupProgress: decision.cleanupProgress,
    }
  }

  // closing_out: wait for the closeout bot, then re-probe Git before touching any session.
  // A real precise commit/PR takes minutes, so tier A gets 10 minutes and tier B 20.
  if (!input.closeoutReplyObserved) {
    const closeoutTimeoutMs = CLOSEOUT_TIMEOUT_MS[input.state.closeoutTier === 'B' ? 'B' : 'A']
    if (input.now - input.state.startedAt > closeoutTimeoutMs) {
      return {
        state: 'blocked',
        actions: ['blocked'],
        message: '收尾 Bot 未在时限内回报，已停止自动清理，请人工确认',
        pendingChatIds,
        issues: previousIssues,
        targets: synthesizeTargets(input.state),
        closeChatIds: [],
        sendCleanup: [],
        changed: input.state.state !== 'blocked',
        isolatedItems: [],
      }
    }
    return {
      state: 'closing_out',
      actions: ['none'],
      message: '等待收尾 Bot 回报',
      pendingChatIds,
      issues: previousIssues,
      targets: synthesizeTargets(input.state),
      closeChatIds: [],
      sendCleanup: [],
      changed: false,
      isolatedItems: [],
    }
  }

  const reasons = probeReasons(input.gitProbes, input.worktreePaths)
  if (reasons.length === 0) {
    return {
      state: 'closing_out',
      actions: ['continue_clean'],
      message: '收尾后已全部干净，接续执行下游会话关闭流程',
      pendingChatIds,
      issues: previousIssues,
      targets: synthesizeTargets(input.state),
      closeChatIds: [],
      sendCleanup: [],
      changed: true,
      isolatedItems: [],
    }
  }
  return {
    state: 'blocked',
    actions: ['blocked'],
    message: normalizeReasonText(`收尾后仍不干净，已停止自动清理：${reasons.join('；')}`),
    pendingChatIds,
    issues: previousIssues,
    targets: synthesizeTargets(input.state),
    closeChatIds: [],
    sendCleanup: [],
    changed: input.state.state !== 'blocked',
    isolatedItems: [],
  }
}

function applyTargetAction(input: {
  action: ReturnType<typeof decideTargetAction>
  record: CleanupTargetRecord
  readiness: ChatCloseReadiness
  chatId: string
  now: number
  cleanupSent: boolean
  sendCleanup: { chatId: string; itemIds: string[] }[]
  issues: CleanupCloseIssue[]
}): void {
  const { action, record, readiness, chatId, now, cleanupSent, sendCleanup, issues } = input
  const attempts = Math.max(0, Math.floor(record.attempts ?? 0))
  const itemsKnown = !readiness.itemsUnknown && readiness.openItemsCount !== null
  const openCount = itemsKnown ? Math.max(0, readiness.openItemsCount ?? 0) : 0
  const openIds = readiness.openItemIds ?? []
  const hadMinimalCleanupEvidence =
    record.cleanupSentAt !== undefined ||
    record.cleanupItemFingerprint !== undefined ||
    (record.state === 'waiting_items' && attempts > 0)

  if (action.action === 'close_now') {
    if (action.alreadyClosed) {
      record.state = 'closed'
      delete record.nextRetryAt
      delete record.openItemIds
      delete record.cleanupItemFingerprint
      delete record.cleanupSentAt
      return
    }
    record.state = 'closing'
    return
  }

  if (action.action === 'send_minimal_cleanup') {
    record.openItemIds = [...action.itemIds]
    record.lastReasonKind = 'open_items'
    record.lastReasonText = `仍有 ${Math.max(openCount, action.itemIds.length)} 个未关闭 Item`
    if (cleanupSent) {
      const sentCount = attempts + 1
      record.state = 'waiting_items'
      record.attempts = sentCount
      record.cleanupItemFingerprint = minimalCleanupFingerprint(action.itemIds)
      record.cleanupSentAt = now
      record.nextRetryAt =
        now + (sentCount >= MAX_CLEANUP_ATTEMPTS ? WAIT_ITEMS_GRACE_MS : minimalCleanupRetryDelayMs(sentCount))
    } else {
      record.state = 'waiting_items'
      sendCleanup.push({ chatId, itemIds: [...action.itemIds] })
    }
    return
  }

  if (action.action === 'wait_items') {
    record.state = 'waiting_items'
    record.nextRetryAt = action.nextCheckAt
    record.openItemIds = [...action.itemIds]
    record.lastReasonKind = 'open_items'
    record.lastReasonText = `仍有 ${Math.max(openCount, action.itemIds.length)} 个未关闭 Item`
    return
  }

  if (action.action === 'retry_backoff') {
    record.state = 'retrying'
    record.attempts = action.attempts
    record.nextRetryAt = action.nextRetryAt
    record.lastReasonKind = action.category
    record.lastReasonText = normalizeReasonText(action.reasonText)
    if (itemsKnown) {
      if (openCount > 0) record.openItemIds = [...openIds]
      else delete record.openItemIds
    }
    issues.push({
      chatId,
      kind: issueKindForCategory(action.category),
      reason: '',
      message: normalizeReasonText(action.reasonText),
      retryable: true,
      category: action.category,
      reasonText: normalizeReasonText(action.reasonText),
    })
    return
  }

  if (action.action === 'quarantine') {
    record.state = 'quarantined'
    record.quarantinedAt = now
    record.lastReasonKind = action.reasonKind
    record.lastReasonText = normalizeReasonText(action.reasonText)
    delete record.nextRetryAt
    delete record.openItemIds
    delete record.cleanupItemFingerprint
    delete record.cleanupSentAt
    return
  }

  // block_safety
  const reasonText = normalizeReasonText(action.reasonText)
  const category: CloseRefusalCategory =
    readiness.activeWorkerCount > 0 ||
    readiness.runningOrWaitingAgent ||
    readiness.pendingNeedsYouItemIds.length > 0 ||
    !itemsKnown ||
    readiness.unreadUnknown
      ? 'safety'
      : openCount > 0
        ? 'open_items'
        : 'safety'
  record.state = 'blocked_safety'
  // `blocked` is deliberately NOT quarantine-eligible in card convergence, so a safety/open-item
  // block can never be auto-archived as a platform lock.
  record.lastReasonKind = 'blocked'
  record.lastReasonText = reasonText
  if (!hadMinimalCleanupEvidence) delete record.nextRetryAt
  // Never erase previously known open items because this round's probe was null/unknown.
  if (itemsKnown) {
    if (openCount > 0) record.openItemIds = [...openIds]
    else delete record.openItemIds
  }
  issues.push({
    chatId,
    kind: issueKindForCategory(category),
    reason: '',
    message: reasonText,
    retryable: true,
    category,
    reasonText,
  })
}
