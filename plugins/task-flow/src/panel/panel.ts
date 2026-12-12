// A deliberately small shell: it proves the whole RPC contract end to end (snapshot, session
// switching, settings, drag-to-done inspection, cleanup modes, node jump, archive) and is meant to
// be replaced by the Stitch-designed panel. No framework, no build step.
import { LANES, LANE_TITLES, type BoardCard, type CleanupActionMode, type CloseoutInspection, type LaneId, type Snapshot } from '../protocol.ts'

function mount(): HTMLElement {
  const element = document.getElementById('app')
  if (!element) throw new Error('Task Flow panel: #app is missing')
  return element
}

const app = mount()

let snapshot: Snapshot | null = null
let selectedChatId: string | null = null
let inspection: CloseoutInspection | null = null
let inspectionCardId: string | null = null
let busy = false

function escapeText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function laneOf(card: BoardCard): LaneId {
  return card.lane
}

async function load(force = false): Promise<void> {
  try {
    const input: { selectedChatId?: string; refresh?: boolean } = {}
    if (selectedChatId) input.selectedChatId = selectedChatId
    if (force) input.refresh = true
    snapshot = await orca.plugin.request('taskflow.getSnapshot', input)
    selectedChatId = snapshot.focus.chatId
  } catch (error) {
    app.innerHTML = `<p class="tf-danger">读取快照失败：${escapeText(String(error))}</p>`
    return
  }
  render()
}

async function selectChat(chatId: string): Promise<void> {
  const answer = await orca.plugin.request('taskflow.selectChat', { chatId })
  selectedChatId = answer.focus.chatId
  await load()
}

async function saveSettings(patch: Record<string, string | number | boolean>): Promise<void> {
  await orca.plugin.request('taskflow.saveSettings', patch)
  await load()
}

async function moveCard(cardId: string, toLane: LaneId): Promise<void> {
  if (busy) return
  busy = true
  try {
    const answer = await orca.plugin.request('taskflow.moveCard', { cardId, toLane })
    if (answer.requiresInspection && answer.inspection) {
      inspection = answer.inspection
      inspectionCardId = cardId
    }
    await load()
  } catch (error) {
    app.insertAdjacentHTML(
      'afterbegin',
      `<p class="tf-danger">拖拽变更失败：${escapeText(String(error))}</p>`,
    )
  } finally {
    busy = false
  }
}

async function runCleanup(cardId: string, mode: CleanupActionMode, tier?: 'A' | 'B'): Promise<void> {
  busy = true
  try {
    const answer = await orca.plugin.request('taskflow.executeCleanup', {
      cardId,
      mode,
      ...(tier ? { closeoutTier: tier } : {}),
    })
    inspection = null
    inspectionCardId = null
    app.insertAdjacentHTML(
      'afterbegin',
      `<p class="tf-muted">${escapeText(answer.message)}</p>`,
    )
    await load()
  } catch (error) {
    app.insertAdjacentHTML('afterbegin', `<p class="tf-danger">清理失败：${escapeText(String(error))}</p>`)
  } finally {
    busy = false
  }
}

function renderInspection(): string {
  if (!inspection || !inspectionCardId) return ''
  const cardId = inspectionCardId
  const reasons = inspection.reasons.length
    ? `<ul>${inspection.reasons.map((reason) => `<li class="tf-warn">${escapeText(reason)}</li>`).join('')}</ul>`
    : '<p class="tf-muted">预检干净。</p>'
  return `
    <div class="tf-card" data-role="inspection">
      <strong>完成前预检：不干净</strong>
      ${reasons}
      <div class="tf-muted">活跃 Worker ${inspection.activeWorkers.length} · 下游会话 ${inspection.downstreamSessions.length} · worktree ${inspection.worktrees.length}</div>
      <div class="tf-row">
        <button data-action="cleanup" data-card="${escapeText(cardId)}" data-mode="auto_clean">自动清理</button>
        <button data-action="cleanup" data-card="${escapeText(cardId)}" data-mode="delegate_closeout_then_clean" data-tier="A">委派收尾（档位 A）</button>
        <button data-action="cleanup" data-card="${escapeText(cardId)}" data-mode="delegate_closeout_then_clean" data-tier="B">委派收尾（档位 B）</button>
        <button data-action="cleanup" data-card="${escapeText(cardId)}" data-mode="keep_changes_close_sessions">保留改动只关会话</button>
        <button data-action="cancel-inspection">取消</button>
      </div>
    </div>
  `
}

function renderTree(): string {
  const tree = snapshot?.tree
  if (!tree) return '<p class="tf-muted">没有锁定到任何会话树。</p>'
  const nodes = tree.nodes
    .map((node) => {
      const items = node.items
        .map(
          (item) =>
            `<div class="tf-muted">· Item ${escapeText(item.status)}：${escapeText(item.title)}${
              item.activeWorkerCount > 0 ? `（${item.activeWorkerCount} 个活跃 Worker）` : ''
            }</div>`,
        )
        .join('')
      const workers = node.workers
        .map(
          (worker) =>
            `<div class="tf-muted">· Worker ${escapeText(worker.agent)} ${escapeText(worker.state)}${
              worker.active ? '（活跃）' : ''
            } ${escapeText(worker.dispatchId)}</div>`,
        )
        .join('')
      const worktrees = node.worktrees
        .map(
          (worktree) =>
            `<div class="tf-muted">· Worktree ${escapeText(worktree.branch ?? '(无分支)')}${
              worktree.isDirty ? ` 脏 ${worktree.changedFiles.length} 个文件` : ' 干净'
            }${worktree.aheadCount > 0 ? ` · 未推送 ${worktree.aheadCount}` : ''}</div>`,
        )
        .join('')
      const drift = node.driftAlerts
        .map((alert) => `<div class="tf-warn">⚠ ${escapeText(alert.detail)}</div>`)
        .join('')
      return `
        <div class="tf-card" style="margin-left:${Math.min(node.depth, 6) * 10}px">
          <div><strong>${escapeText(node.botName ?? node.chatId.slice(0, 8))}</strong> ${
            node.closed ? '<span class="tf-badge">已关闭</span>' : ''
          }</div>
          <div class="tf-muted">${escapeText(node.chatTitle)}</div>
          ${items}${workers}${worktrees}${drift}
          <div class="tf-row">
            <button data-action="open" data-chat="${escapeText(node.chatId)}">打开会话</button>
          </div>
        </div>
      `
    })
    .join('')
  return `<div class="tf-lane-title">会话关联树（${tree.nodes.length} 个会话）</div>${nodes}`
}

function renderCard(card: BoardCard): string {
  const drift = card.driftAlerts
    .map((alert) => `<div class="tf-warn">⚠ ${escapeText(alert.detail)}</div>`)
    .join('')
  const bots = card.targetBots.map((bot) => escapeText(bot.botName)).join('、')
  return `
    <div class="tf-card">
      <div><strong>${escapeText(card.title)}</strong></div>
      <div class="tf-row">
        <span class="tf-badge">${escapeText(card.subStatus)}</span>
        ${card.activeWorkerCount > 0 ? `<span class="tf-badge">Worker ${card.activeWorkerCount}</span>` : ''}
        ${card.cleanupState !== 'idle' ? `<span class="tf-badge">${escapeText(card.cleanupState)}</span>` : ''}
        ${card.archived ? '<span class="tf-badge">已折叠</span>' : ''}
      </div>
      ${bots ? `<div class="tf-muted">下游：${bots}</div>` : ''}
      ${card.branches.length ? `<div class="tf-muted">分支：${escapeText(card.branches.join('、'))}</div>` : ''}
      ${card.confirmSummary ? `<div class="tf-warn">${escapeText(card.confirmSummary)}</div>` : ''}
      ${drift}
      <div class="tf-row">
        <button data-action="open" data-chat="${escapeText(card.orchestratorChatId)}">打开编排会话</button>
        <button data-action="done" data-card="${escapeText(card.cardId)}">标记完成</button>
        <button data-action="archive" data-card="${escapeText(card.cardId)}" data-archived="${card.archived ? '0' : '1'}">
          ${card.archived ? '取消折叠' : '折叠'}
        </button>
      </div>
      ${card.cleanupMessage ? `<div class="tf-muted">${escapeText(card.cleanupMessage)}</div>` : ''}
    </div>
  `
}

function render(): void {
  if (!snapshot) return
  const { focus, cards, bots, settings, sessions, warnings } = snapshot
  const options = [
    ...focus.botChatOptions.map(
      (option) => `<option value="${escapeText(option.chatId)}"${option.chatId === focus.chatId ? ' selected' : ''}>${escapeText(`${option.botName} · ${option.chatId.slice(0, 8)}`)}</option>`,
    ),
    ...sessions
      .filter((session) => !focus.botChatOptions.some((option) => option.chatId === session.chatId))
      .map(
        (session) => `<option value="${escapeText(session.chatId)}"${session.chatId === focus.chatId ? ' selected' : ''}>${escapeText(`${session.botName ?? ''} ${session.title}`.trim())}</option>`,
      ),
  ].join('')

  const botOptions = (selected: string): string =>
    [
      '<option value="">（未配置）</option>',
      ...bots.map(
        (bot) =>
          `<option value="${escapeText(bot.name)}"${bot.name === selected || bot.id === selected ? ' selected' : ''}>${escapeText(bot.name)}</option>`,
      ),
    ].join('')

  const lanes = LANES.map((lane) => {
    const laneCards = cards.filter((card) => laneOf(card) === lane)
    return `
      <div class="tf-lane" data-lane="${lane}">
        <div class="tf-lane-title">${LANE_TITLES[lane]} (${laneCards.length})</div>
        ${laneCards.map(renderCard).join('') || '<p class="tf-muted">—</p>'}
      </div>
    `
  }).join('')

  app.innerHTML = `
    <div class="tf-row">
      <strong>Task Flow</strong>
      <span class="tf-muted">${escapeText(focus.note)}</span>
      <button data-action="refresh">刷新</button>
    </div>
    <div class="tf-row">
      <select data-role="session">${options || '<option value="">（没有可选会话）</option>'}</select>
    </div>
    <div class="tf-row">
      <label class="tf-muted">编排 Bot <select data-role="orchestrator">${botOptions(settings.orchestratorBot)}</select></label>
      <label class="tf-muted">收尾 Bot <select data-role="closeout">${botOptions(settings.closeoutBot)}</select></label>
    </div>
    ${warnings.length ? `<div class="tf-warn">${warnings.map((warning) => escapeText(warning)).join('<br />')}</div>` : ''}
    ${renderInspection()}
    ${renderTree()}
    <div class="tf-lane-title">看板</div>
    ${lanes}
  `
}

app.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement | null)?.closest('button')
  if (!target) return
  const action = target.dataset.action
  if (action === 'refresh') void load(true)
  else if (action === 'open' && target.dataset.chat) {
    void orca.plugin.request('taskflow.openNode', { chatId: target.dataset.chat })
  } else if (action === 'done' && target.dataset.card) {
    void moveCard(target.dataset.card, 'done')
  } else if (action === 'archive' && target.dataset.card) {
    void orca.plugin
      .request('taskflow.archiveCard', { cardId: target.dataset.card, archived: target.dataset.archived === '1' })
      .then(() => load())
  } else if (action === 'cleanup' && target.dataset.card && target.dataset.mode) {
    void runCleanup(
      target.dataset.card,
      (target.dataset.mode === 'delegate_closeout_then_clean'
        ? 'delegate_closeout_then_clean'
        : target.dataset.mode === 'keep_changes_close_sessions'
          ? 'keep_changes_close_sessions'
          : 'auto_clean') as CleanupActionMode,
      target.dataset.tier === 'B' ? 'B' : target.dataset.tier === 'A' ? 'A' : undefined,
    )
  } else if (action === 'cancel-inspection') {
    inspection = null
    inspectionCardId = null
    render()
  }
})

app.addEventListener('change', (event) => {
  const target = event.target as HTMLElement | null
  if (!(target instanceof HTMLSelectElement)) return
  const role = target.dataset.role
  if (role === 'session' && target.value) void selectChat(target.value)
  else if (role === 'orchestrator') void saveSettings({ orchestratorBot: target.value })
  else if (role === 'closeout') void saveSettings({ closeoutBot: target.value })
})

orca.plugin.on('taskflow.snapshot', (next) => {
  snapshot = next
  selectedChatId = next.focus.chatId
  render()
})

orca.plugin.on('taskflow.cleanupProgress', () => {
  void load()
})

void load()
