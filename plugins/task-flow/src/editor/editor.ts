// The full-width five-lane board, as a minimal shell over the same RPC contract the panel uses.
// The anchor `.taskflow` document is only what gives this tab a place to live: the board reads live
// state from the worker and never writes to the document.
import { LANES, LANE_TITLES, type BoardCard, type LaneId, type Snapshot } from '../protocol.ts'

function mount(): HTMLElement {
  const element = document.getElementById('board')
  if (!element) throw new Error('Task Flow board: #board is missing')
  return element
}

const board = mount()

let snapshot: Snapshot | null = null

function escapeText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderCard(card: BoardCard): string {
  const drift = card.driftAlerts
    .slice(0, 3)
    .map((alert) => `<div class="tf-warn">⚠ ${escapeText(alert.detail)}</div>`)
    .join('')
  return `
    <div class="tf-card" data-chat="${escapeText(card.orchestratorChatId)}" data-card="${escapeText(card.cardId)}">
      <strong>${escapeText(card.title)}</strong>
      <div class="tf-row">
        <span class="tf-badge">${escapeText(card.subStatus)}</span>
        ${card.activeWorkerCount > 0 ? `<span class="tf-badge">Worker ${card.activeWorkerCount}</span>` : ''}
        ${card.cleanupState !== 'idle' ? `<span class="tf-badge">${escapeText(card.cleanupState)}</span>` : ''}
      </div>
      ${card.targetBots.length ? `<div class="tf-muted">下游：${escapeText(card.targetBots.map((bot) => bot.botName).join('、'))}</div>` : ''}
      ${card.confirmSummary ? `<div class="tf-warn">${escapeText(card.confirmSummary)}</div>` : ''}
      ${drift}
    </div>
  `
}

function render(): void {
  if (!snapshot) return
  const { cards, focus, warnings } = snapshot
  const columns = LANES.map((lane: LaneId) => {
    const laneCards = cards.filter((card) => card.lane === lane)
    return `
      <div class="tf-column" data-lane="${lane}">
        <div class="tf-column-title"><span>${LANE_TITLES[lane]}</span><span>${laneCards.length}</span></div>
        ${laneCards.map(renderCard).join('') || '<p class="tf-muted">—</p>'}
      </div>
    `
  }).join('')

  board.innerHTML = `
    <div class="tf-row" style="grid-column: 1 / -1">
      <strong>Task Flow</strong>
      <span class="tf-muted">${escapeText(focus.note)}</span>
      ${warnings.length ? `<span class="tf-warn">${escapeText(warnings.join('；'))}</span>` : ''}
    </div>
    ${columns}
  `
}

async function load(refresh = false): Promise<void> {
  try {
    snapshot = await orca.plugin.request('taskflow.getSnapshot', refresh ? { refresh: true } : {})
    render()
  } catch (error) {
    board.innerHTML = `<p class="tf-danger">读取快照失败：${escapeText(String(error))}</p>`
  }
}

board.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement | null)?.closest('.tf-card')
  const chatId = target?.getAttribute('data-chat')
  if (chatId) void orca.plugin.request('taskflow.openNode', { chatId })
})

orca.plugin.on('taskflow.snapshot', (next) => {
  snapshot = next
  render()
})

// Keep the anchor document's session alive so Orca keeps sending theme and document updates; the
// board itself never edits the file.
void orca.document?.session<string>({}).catch(() => null)

void load()
