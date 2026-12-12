// Small, pure presentation helpers shared by the right panel and the full-width board. Every
// string here is derived from the snapshot alone, so both surfaces word the same state the same way.
import type { LaneId, WorkerNode } from '../protocol.ts'

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** `2m ago` / `1h ago` / `3d ago`, matching the design's relative clock. */
export function relativeTime(timestamp: number | null, now: number): string {
  if (!timestamp || timestamp <= 0) return '—'
  const diff = Math.max(0, now - timestamp)
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

/** `3m` / `1h 5m` / `—` when the start time is unknown. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return '<1m'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`
}

const ITEM_STATUS_LABELS: Record<string, string> = {
  planned: '保活待命',
  in_progress: '进行中',
  waiting: '等待',
  needs_you: '待确认',
  blocked: '阻塞',
  done: '已完成',
  cancelled: '已取消',
}

/** Orca item states, worded the way the design words them. */
export function itemStatusLabel(status: string): string {
  return ITEM_STATUS_LABELS[status] ?? status
}

/** The lane's leading dot colour: 待分配 idle · 进行中/已完成 success · 阻塞 danger · 待确认 confirm. */
export function laneDotClass(lane: LaneId): string {
  switch (lane) {
    case 'in_progress':
    case 'done':
      return 'tf-dot--success'
    case 'blocked':
      return 'tf-dot--danger'
    case 'needs_confirm':
      return 'tf-dot--confirm'
    default:
      return 'tf-dot--idle'
  }
}

/** The lane's chip tone, so the root card's badge says what the lane says. */
export function laneChipClass(lane: LaneId): string {
  switch (lane) {
    case 'in_progress':
      return 'tf-chip--planned'
    case 'done':
      return 'tf-chip--success'
    case 'blocked':
      return 'tf-chip--danger'
    case 'needs_confirm':
      return 'tf-chip--confirm'
    default:
      return ''
  }
}

export type WorkerLine = { state: 'running' | 'blocked' | 'waiting' | 'idle'; text: string }

/**
 * The board card's compact second line: `运行 3m` while a worker is live, `已阻塞 14m` when it is
 * blocked, `idle · --` when nothing is running. Never truncated by the layout.
 */
export function workerLine(worker: WorkerNode | undefined): WorkerLine {
  if (!worker) return { state: 'idle', text: 'idle · --' }
  const elapsed = formatDuration(worker.elapsedMs)
  if (worker.active || worker.state === 'working') return { state: 'running', text: `运行 ${elapsed}` }
  if (worker.state === 'blocked' || worker.state === 'failed') return { state: 'blocked', text: `已阻塞 ${elapsed}` }
  if (worker.state === 'waiting') return { state: 'waiting', text: `等待 ${elapsed}` }
  return { state: 'idle', text: 'idle · --' }
}

/** `agent · model`, or just the agent when the model is unknown. */
export function workerLabel(worker: WorkerNode | undefined): string {
  if (!worker) return '—'
  const agent = worker.agent && worker.agent !== 'unknown' ? worker.agent : 'agent'
  return worker.model ? `${agent} · ${worker.model}` : agent
}
