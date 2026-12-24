// Dragging a card to「已完成」is a decision, not a button. This module inspects the whole task tree
// first (active workers, downstream chats, dirty or unpushed worktrees), then plans and runs the
// cascade: stop/release workers, mail every downstream bot a cleanup handoff bottom-up, or delegate
// a precise closeout to the configured closeout bot and only reclaim once the tree is clean again.
// Nothing here deletes a worktree or a line of local code.
import {
  CLEANUP_MARKER,
  CLOSED_ITEM_STATUSES,
  isConfirmedNonGit,
  type CleanupCloseIssue,
  type CleanupOutcome,
  type CloseChatOutcome,
  type CleanupRequest,
  type CleanupState,
  type CloseoutInspection,
  type CloseoutTier,
  type DownstreamSession,
  type GitProbe,
  type SessionRelationTree,
  type StoredCardState,
  type WorkerNode,
} from './protocol.ts'
import { cleanDisplayTitle, normalizeSessionId } from './graph-builder.ts'
import { leaksInternalPathOrCommand, type HandoffInput, type HandoffResult } from './orca-cli.ts'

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

const CLEANUP_HINT =
  '部分会话可能正停留在前台标签页，请切离该标签页以触发 Orca 自动回收'

export type CleanupIo = {
  stopWorker(dispatchId: string): Promise<boolean>
  releaseWorker(dispatchId: string): Promise<boolean>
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
}

function worktreeNodesOf(
  tree: SessionRelationTree,
  gitProbes: Record<string, GitProbe>,
  excludePaths: readonly string[] = [],
) {
  const excluded = new Set(excludePaths)
  const byPath = new Map<string, CloseoutInspection['worktrees'][number]>()
  for (const node of tree.nodes) {
    for (const worktree of node.worktrees) {
      if (byPath.has(worktree.path)) continue
      if (excluded.has(worktree.path)) continue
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
  const worktrees = worktreeNodesOf(input.tree, input.gitProbes, input.excludePaths)
  const workers = input.tree.nodes.flatMap((node) => node.workers)
  const activeWorkers = workers.filter((worker) => worker.active)
  const settledWorkers = workers.filter((worker) => !worker.active)

  const reasons: string[] = []
  if (activeWorkers.length > 0) {
    reasons.push(
      `仍有 ${activeWorkers.length} 个活跃 Worker：${activeWorkers
        .map((worker) => `${worker.agent}(${worker.dispatchId})`)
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
    else if (worker.terminalId) releases.push(worker)
  }
  const handoffs = downstreamSessionsOf(tree).filter((session) => !session.closed)
  return { stops, releases, handoffs }
}

export function buildCleanupHandoffBody(session: DownstreamSession): string {
  return [
    `${CLEANUP_MARKER} 关闭会话`,
    `编排会话正在回收本任务树，请关闭本会话：${session.title}`,
    '',
    '请按顺序执行：',
    '1. 把本会话名下所有未关闭的 Item 逐个关闭（`orca bot item done`，或 `orca bot item cancel` 并给出原因）。',
    '2. 不再启动任何新 Worker，不再新建 Item。',
    '3. 如需保留结论，直接在本会话输出最终结论（发件方 task-flow 看板无收件箱，请勿调用 `orca orchestration reply` 回复发起方）。',
    '4. 请勿自行再向其它会话外发清理 handoff：清理由 task-flow 看板统一发起，不要求、也不鼓励 Bot 转发无回执的清理消息。',
    '5. 立即结束本轮回复，不要继续调用工具，以便 Orca 原生回收本会话。',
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
  lines.push('- 发件方是 `task-flow` 看板插件（没有收件箱）：请勿调用 `orca orchestration reply` 回复发起方，插件会自动观测本会话的完成状态。')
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
): NonNullable<StoredCardState['cleanup']> {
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
  }
}

export async function executeCleanup(input: ExecuteCleanupInput): Promise<ExecuteCleanupResult> {
  const { request, tree, inspection, io } = input
  const now = io.now()
  const warnings: string[] = []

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
          state: cleanupStateOf(request, 'blocked', now, message, [], input.previousCloseoutChatId),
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
      const sent = await io.sendHandoff({
        bot: target.botName || target.botId,
        ...(chat ? { chat } : {}),
        subject,
        body,
        type: 'handoff',
      })
      if (!sent.ok) {
        const message = `收尾委派发送失败：${sent.message}`
        return {
          cardId: request.cardId,
          cleanupState: 'blocked',
          message,
          pendingChatIds: [],
          // No new closeout chat exists, so the old handle must survive for the next retry.
          state: cleanupStateOf(request, 'blocked', now, message, [], input.previousCloseoutChatId),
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
        const closed = await io.sendHandoff({
          bot: orphan.botName || orphan.botId || orphan.chatId,
          chat: orphan.chatId,
          subject: `${CLEANUP_MARKER} 关闭会话`,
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
        if (!closed.ok) warnings.push(`向旧收尾会话 ${orphan.chatId} 发送清理 handoff 失败：${closed.message}`)
      }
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
    const ok = await io.releaseWorker(worker.dispatchId)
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

  const pendingChatIds: string[] = []
  for (const session of [...plan.handoffs, ...extra]) {
    const sent = await io.sendHandoff({
      bot: session.botName || session.botId || session.chatId,
      chat: session.chatId,
      subject: `${CLEANUP_MARKER} 关闭会话`,
      body: buildCleanupHandoffBody(session),
      type: 'handoff',
    })
    // Store the bare normalised id so `advanceCleanup` can key `chatsClosed` / `chatFacts` by it; a
    // prefixed or legacy persisted id would otherwise silently miss and keep the chat「open」forever.
    const chatId = normalizeSessionId(session.chatId) ?? session.chatId
    if (sent.ok) pendingChatIds.push(chatId)
    else warnings.push(`向会话 ${session.chatId} 发送清理 handoff 失败：${sent.message}`)
  }

  const modeNote =
    request.mode === 'keep_changes_close_sessions'
      ? '保留本地改动，只关闭下游会话'
      : '关闭下游会话，本地代码与 worktree 一律保留'
  const message =
    pendingChatIds.length === 0
      ? `已停止 ${plan.stops.length} 个 Worker、释放 ${plan.releases.length} 个；没有需要关闭的下游会话（${modeNote}）`
      : `已停止 ${plan.stops.length} 个 Worker、释放 ${plan.releases.length} 个，并向 ${pendingChatIds.length} 个下游会话发出清理 handoff（${modeNote}）`

  return {
    cardId: request.cardId,
    cleanupState: 'cleaning',
    message,
    pendingChatIds,
    state: cleanupStateOf(request, 'cleaning', now, message, pendingChatIds),
    warnings,
  }
}

/** The three refusal families the board distinguishes. */
export type CloseRefusalKind = 'looking' | 'blocked' | 'manual'

export type CloseRefusalClassification = {
  kind: CloseRefusalKind
  /** One Chinese line the card can show. */
  message: string
  retryable: boolean
}

/**
 * Maps Orca's fixed English refusal reasons to the board's three Chinese families:
 * `looking` stays in「收尾中」with a one-click retry; `blocked` names what work remains;
 * `manual` marks a chat Orca will never close on its own (automation / Home / group / other app).
 */
export function classifyCloseRefusal(reason: string | null | undefined): CloseRefusalClassification {
  const text = (reason ?? '').trim()
  // A reason that is already a sanitised Chinese fallback (or an already-prefixed line) must never be
  // wrapped a second time — that produced「需人工处理：Orca 拒绝关闭该会话」double prefixes.
  if (text === 'Orca 拒绝关闭该会话' || text === 'Orca 未返回可解析的关闭结果') {
    return { kind: 'manual', message: text, retryable: false }
  }
  if (text.startsWith('需人工处理：')) {
    return { kind: 'manual', message: text, retryable: false }
  }
  if (/someone is looking at it/i.test(text)) {
    return { kind: 'looking', message: '标签页正被查看，切离后自动完成', retryable: true }
  }
  if (/has open items/i.test(text)) {
    return { kind: 'blocked', message: '仍有未关闭 Item', retryable: false }
  }
  if (/is working, has a message waiting, or waits for an answer/i.test(text)) {
    return { kind: 'blocked', message: '会话仍在工作或等待回复', retryable: false }
  }
  if (/has running workers, unread mail or an unanswered request/i.test(text)) {
    return { kind: 'blocked', message: '仍有运行中 Worker、未读邮件或待回复请求', retryable: false }
  }
  if (/an automation runs in it/i.test(text)) {
    return { kind: 'manual', message: '需人工处理：该会话运行着自动化任务', retryable: false }
  }
  if (/is a home chat/i.test(text)) {
    return { kind: 'manual', message: '需人工处理：Home 对话不会被自动关闭', retryable: false }
  }
  if (/belongs to a group chat/i.test(text)) {
    return { kind: 'manual', message: '需人工处理：群聊会话不会被自动关闭', retryable: false }
  }
  if (/answers a conversation in another app/i.test(text)) {
    return { kind: 'manual', message: '需人工处理：外部应用会话不会被自动关闭', retryable: false }
  }
  if (/teammate/i.test(text)) {
    return { kind: 'manual', message: '需人工处理：他人会话或他人正在查看', retryable: false }
  }
  if (/is a worker/i.test(text)) {
    return { kind: 'manual', message: '需人工处理：Worker 终端不能作为会话关闭', retryable: false }
  }
  if (/no such chat/i.test(text)) {
    return { kind: 'manual', message: '需人工处理：目标会话不存在或不属于该 Bot', retryable: false }
  }
  if (/is the chat you are asking from/i.test(text)) {
    return { kind: 'manual', message: '需人工处理：不能关闭发起命令的会话', retryable: false }
  }
  return {
    kind: 'manual',
    // Never echo a leaked raw path / command line: fall back to a plain Chinese line when it smells of one.
    message: `需人工处理：${
      text.length > 0 && !leaksInternalPathOrCommand(text) ? text : 'Orca 拒绝关闭该会话'
    }`,
    retryable: false,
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
  const settledByActivity = facts.lastActivityAt !== null && facts.lastActivityAt >= startedAt
  const settledByGrace = now - startedAt >= CLEANING_SETTLE_GRACE_MS
  return settledByActivity || settledByGrace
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

export type AdvanceInput = {
  state: NonNullable<StoredCardState['cleanup']>
  /**
   * Closed flag per chat id, exactly as the snapshot reports it: `true` only when the chat is explicitly
   * closed (`chat.closed === true`). A pending chat absent from this map is treated as still open, so a
   * missing entry never reclaims a chat on its own. Condition A of「已收尾完成」.
   */
  chatsClosed: Record<string, boolean>
  /**
   * Per-chat facts for Condition B, keyed by normalised chat id. A chat missing here (or whose
   * `openItemsCount` is `null` because its Bot's item list was not reliably read) can only be reclaimed
   * via Condition A —「未知」is never treated as「零个开放 Item」.
   */
  chatFacts?: Record<string, ChatCleanupFacts>
  gitProbes: Record<string, GitProbe>
  worktreePaths: string[]
  /** Whether the closeout chat replied or went idle since the delegation. */
  closeoutReplyObserved: boolean
  /** Per-chat answers from `bot chats close` attempted for Condition-B chats this round. */
  closeResults?: Record<string, CloseChatOutcome>
  /** False when the running Orca CLI has no `bot chats close` (degrade to the old Condition A/B flow). */
  closeSupported?: boolean
  now: number
}

/** The facts a `cleaning` chat must present before it counts as already settled (Condition B). */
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
}

export type AdvanceResult = {
  state: CleanupState
  actions: ('continue_clean' | 'reclaim' | 'blocked' | 'none')[]
  message: string
  pendingChatIds: string[]
  /** Refusals / blockers still attached to the pending chats. */
  issues: CleanupCloseIssue[]
}

function probeReasons(gitProbes: Record<string, GitProbe>, paths: string[]): string[] {
  const reasons: string[] = []
  for (const path of paths) {
    const probe = gitProbes[path]
    if (!probe) {
      reasons.push(`${path} 没有 Git 探测结果`)
      continue
    }
    if (probe.error) {
      reasons.push(`${path} 的 Git 探测失败：${probe.error}`)
      continue
    }
    // A ghost path gone from disk or a confirmed non-Git folder has no Git changes to protect.
    if (probe.missing || isConfirmedNonGit(probe)) continue
    if (probe.isDirty) {
      const files = probe.changedFiles
        .slice(0, 6)
        .map((file) => `${file.code} ${file.path}`)
        .join('，')
      reasons.push(`${path} 仍有未提交改动：${files}`)
    }
    if (probe.aheadCount > 0) reasons.push(`${path} 仍有 ${probe.aheadCount} 个未推送提交`)
    if (!probe.hasUpstream) reasons.push(`${path} 没有上游分支`)
  }
  return reasons
}

/**
 * Condition A: the snapshot explicitly marks the chat closed (`chatsClosed[chatId] === true`). A chat that
 * merely dropped out of the open-tab list is NOT auto-reclaimed here — an absent / `false` entry stays
 * open, the conservative choice. Condition B: the chat is genuinely settled — zero open Items, zero live
 * Workers, no `working` Agent — and either it has been active since the cleanup started, or the settle
 * grace has elapsed. A chat whose item list is unknown never counts as settled.
 */
function isChatReclaimed(chatId: string, input: AdvanceInput): boolean {
  if (input.chatsClosed[chatId] === true) return true
  const facts = input.chatFacts?.[chatId]
  if (!facts) return false
  if (facts.closed === true) return true
  return conditionBSatisfied(facts, input.state.startedAt, input.now)
}

/** A named reason per still-open chat, so a stuck card can say exactly what is holding it. */
function describeStillOpen(
  chatIds: string[],
  facts: Record<string, ChatCleanupFacts> | undefined,
): string {
  return chatIds
    .map((chatId) => {
      const fact = facts?.[chatId]
      if (!fact) return `${chatId}（无法核实会话状态）`
      const bits: string[] = []
      if (fact.openItemsCount === null) bits.push('Item 状态无法核实')
      else if (fact.openItemsCount > 0) bits.push(`${fact.openItemsCount} 个未关闭 Item`)
      if (fact.activeWorkerCount > 0) bits.push(`${fact.activeWorkerCount} 个运行中 Worker`)
      if (fact.hasWorkingAgent) bits.push('Agent 仍在工作')
      if (bits.length === 0) bits.push('尚未确认收尾完成')
      return `${chatId}（${bits.join('，')}）`
    })
    .join('；')
}

/** One poll step of the cleanup state machine. Pure: the caller persists what it returns. */
export function advanceCleanup(input: AdvanceInput): AdvanceResult {
  // Fold every pending id to its bare normalised form once, so a `chat:` / `orca_session_id:` prefix (or a
  // legacy persisted id) still finds its `chatsClosed` / `chatFacts` entry instead of silently missing.
  const pendingChatIds = (input.state.pendingChatIds ?? []).map(
    (chatId) => normalizeSessionId(chatId) ?? chatId,
  )
  const previousIssues = input.state.closeIssues ?? []

  if (input.state.state === 'reclaimed' || input.state.state === 'blocked') {
    return {
      state: input.state.state,
      actions: ['none'],
      message: input.state.message ?? '',
      pendingChatIds,
      issues: previousIssues,
    }
  }

  if (input.state.state === 'cleaning') {
    const stillOpen: string[] = []
    const issues: CleanupCloseIssue[] = []
    for (const chatId of pendingChatIds) {
      const fact = input.chatFacts?.[chatId]
      if (input.chatsClosed[chatId] === true || fact?.closed === true) continue
      if (input.closeSupported !== false) {
        // With `bot chats close` available, only its real outcome may settle a pending chat. A
        // missing result (not attempted yet, unknown owner Bot, or a CLI row omitted) is never
        // silently treated as「已回收」via the old Condition B path.
        const closeResult = input.closeResults?.[chatId]
        if (!closeResult) {
          stillOpen.push(chatId)
          continue
        }
        if (closeResult.status === 'closed' || closeResult.status === 'already-closed') continue
        const classified = classifyCloseRefusal(closeResult.reason)
        issues.push({
          chatId,
          kind: classified.kind,
          reason: closeResult.reason ?? '',
          message: classified.message,
          retryable: classified.retryable,
        })
        stillOpen.push(chatId)
        continue
      }
      // Only an older Orca without `bot chats close` keeps the pre-0.6 Condition A/B flow unchanged.
      if (isChatReclaimed(chatId, input)) continue
      stillOpen.push(chatId)
    }
    if (stillOpen.length === 0) {
      return {
        state: 'reclaimed',
        actions: ['reclaim'],
        message: '全部下游会话已回收',
        pendingChatIds: [],
        issues: [],
      }
    }
    const hardIssues = issues.filter((issue) => issue.kind !== 'looking')
    if (hardIssues.length > 0) {
      return {
        state: 'blocked',
        actions: ['blocked'],
        message: `收尾被拒绝：${hardIssues.map((issue) => `${issue.chatId}（${issue.message}）`).join('；')}`,
        pendingChatIds: stillOpen,
        issues,
      }
    }
    // A chat that never settles is no longer abandoned to a permanent `blocked` after the old 180s
    // hard timeout: the card keeps `cleaning` (retried each poll, with the looking backoff below) and
    // the full-scan Orphan Reaper keeps converging the residual downstream sessions in the background.
    if (issues.some((issue) => issue.kind === 'looking')) {
      return {
        state: 'cleaning',
        actions: ['none'],
        message: '标签页正被查看，切离后自动完成',
        pendingChatIds: stillOpen,
        issues,
      }
    }
    // Past the old hard window the card stays in「收尾中」 (never a permanent blocked), but now names
    // exactly what is stuck so the降频 background review is diagnosable instead of a silent spin.
    if (input.now - input.state.startedAt > CLEANING_HARD_TIMEOUT_MS) {
      const detail =
        issues.length > 0
          ? issues.map((issue) => `${issue.chatId}（${issue.message}）`).join('；')
          : describeStillOpen(stillOpen, input.chatFacts)
      return {
        state: 'cleaning',
        actions: ['none'],
        message: `收尾未完成：${detail}；已降频后台复查，可在看板手动处理或拖拽重置`,
        pendingChatIds: stillOpen,
        issues,
      }
    }
    // Past the soft window we hint at a foreground tab, but keep polling.
    if (input.now - input.state.startedAt > CLEANING_TIMEOUT_MS) {
      return {
        state: 'cleaning',
        actions: ['none'],
        message: CLEANUP_HINT,
        pendingChatIds: stillOpen,
        issues,
      }
    }
    return {
      state: 'cleaning',
      actions: ['none'],
      message: `等待 ${stillOpen.length} 个下游会话回收`,
      pendingChatIds: stillOpen,
      issues,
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
      }
    }
    return {
      state: 'closing_out',
      actions: ['none'],
      message: '等待收尾 Bot 回报',
      pendingChatIds,
      issues: previousIssues,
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
    }
  }
  return {
    state: 'blocked',
    actions: ['blocked'],
    message: `收尾后仍不干净，已停止自动清理：${reasons.join('；')}`,
    pendingChatIds,
    issues: previousIssues,
  }
}
