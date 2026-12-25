// Task Flow mobile PWA. Pure ES module, no dependencies, talks only to same-origin /api/*.
// One component set serves light/dark; all colours come from app.css tokens.
import { renderMarkdown } from '/mobile/markdown.js'

const LANES = ['unassigned', 'in_progress', 'needs_confirm', 'blocked', 'done']
const LANE_TITLES = {
  unassigned: '待办',
  in_progress: '推进中',
  needs_confirm: '待你确认',
  blocked: '异常阻塞',
  done: '已完成',
}
const LANE_DOT = {
  unassigned: 'dot-planned',
  in_progress: 'dot-working',
  needs_confirm: 'dot-confirm',
  blocked: 'dot-blocked',
  done: 'dot-idle',
}
const LANE_CHIP = {
  unassigned: '',
  in_progress: 'is-working',
  needs_confirm: 'is-confirm',
  blocked: 'is-blocked',
  done: '',
}
const FLOW_STATUS_LABEL = {
  working: '推进中',
  planned: '已计划',
  idle: '空闲',
  waiting: '等待中',
  blocked: '阻塞',
  needs_you: '待确认',
  closed: '已关闭',
  done: '已交付',
  failed: '失败',
}
const THEME_KEY = 'taskflow.mobile.theme'
const RECONNECT_DELAYS = [2000, 4000, 8000, 10000]
const DECISION_WAIT_TIMEOUT_MS = 32000
/** Multilevel delegation: mobile bot rows indent up to this depth; deeper levels clamp here. */
const CAP_MOBILE = 3

const ICON_PATHS = {
  kanban:
    '<rect x="3" y="4" width="5" height="16" rx="1.2"/><rect x="9.5" y="4" width="5" height="10" rx="1.2"/><rect x="16" y="4" width="5" height="13" rx="1.2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l4.5 4.5"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.6-5.7"/><path d="M20 4.5V9h-4.5"/>',
  'chevron-down': '<path d="M6 9.5l6 6 6-6"/>',
  'chevron-right': '<path d="M9.5 6l6 6-6 6"/>',
  warning: '<path d="M12 3.2 2.6 20h18.8L12 3.2z"/><path d="M12 9.6v4.6"/><path d="M12 17h.01"/>',
  'arrow-right': '<path d="M4 12h15"/><path d="M13.5 6.5 19.5 12l-6 5.5"/>',
  'arrow-left': '<path d="M19 12H5"/><path d="M11 6 5 12l6 6"/>',
  close: '<path d="M6 6l12 12"/><path d="M18 6 6 18"/>',
  folder:
    '<path d="M3 8.2V6.4A1.4 1.4 0 0 1 4.4 5h4.2l1.8 2.2h9.2A1.4 1.4 0 0 1 21 8.6v9A1.4 1.4 0 0 1 19.6 19H4.4A1.4 1.4 0 0 1 3 17.6z"/>',
  'check-circle': '<circle cx="12" cy="12" r="8.6"/><path d="M8.4 12.2l2.6 2.6 4.8-5.2"/>',
  check: '<path d="M4.8 12.6l4.6 4.6 9.8-10.4"/>',
  robot:
    '<rect x="3.6" y="7.4" width="16.8" height="11.4" rx="2.6"/><path d="M12 7.4V4.2"/><circle cx="12" cy="3.2" r="1.2"/><path d="M8.6 12v1.8"/><path d="M15.4 12v1.8"/><path d="M1.6 11.4v3.6"/><path d="M22.4 11.4v3.6"/>',
  plus: '<path d="M12 5.4v13.2"/><path d="M5.4 12h13.2"/>',
  edit:
    '<path d="M4 20h4.2l10.4-10.4a2 2 0 0 0 0-2.8l-1.4-1.4a2 2 0 0 0-2.8 0L4 15.8z"/><path d="M13.6 6.4l4 4"/>',
  trash:
    '<path d="M4 7h16"/><path d="M9.5 7V5.4A1.4 1.4 0 0 1 10.9 4h2.2a1.4 1.4 0 0 1 1.4 1.4V7"/><path d="M6.4 7l.8 12.1A1.6 1.6 0 0 0 8.8 20.6h6.4a1.6 1.6 0 0 0 1.6-1.5L17.6 7"/><path d="M10 11v5.6"/><path d="M14 11v5.6"/>',
  play: '<path d="M7.5 5.2 18.5 12 7.5 18.8z"/>',
  'external-link':
    '<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18.5 14v4.6A1.4 1.4 0 0 1 17.1 20H5.4A1.4 1.4 0 0 1 4 18.6V6.9A1.4 1.4 0 0 1 5.4 5.5H10"/>',
  github:
    '<path d="M12 2.2a9.8 9.8 0 0 0-3.1 19.1c.5.1.7-.2.7-.5v-1.8c-2.7.6-3.3-.7-3.5-1.3-.1-.3-.6-1.3-1.1-1.5-.4-.2-.9-.7 0-.7.8 0 1.4.8 1.6 1.1.9 1.6 2.5 1.1 3.1.9.1-.7.4-1.1.7-1.4-2.4-.3-4.9-1.2-4.9-5.3 0-1.2.4-2.1 1.1-2.9-.1-.3-.5-1.4.1-2.9 0 0 .9-.3 3 1.1a8.3 8.3 0 0 1 4.4 0c2.1-1.4 3-1.1 3-1.1.6 1.5.2 2.6.1 2.9.7.8 1.1 1.7 1.1 2.9 0 4.1-2.5 5-4.9 5.3.4.3.7 1 .7 2v2.9c0 .3.2.6.7.5A9.8 9.8 0 0 0 12 2.2z"/>',
  copy:
    '<rect x="8.5" y="8.5" width="11" height="11" rx="1.8"/><path d="M15.5 8.5V6.3a1.8 1.8 0 0 0-1.8-1.8H5.8A1.8 1.8 0 0 0 4 6.3v7.9a1.8 1.8 0 0 0 1.8 1.8h2.7"/>',
  link:
    '<path d="M10.5 13.5a4 4 0 0 0 5.7 0l2.6-2.6a4 4 0 0 0-5.7-5.7l-1.3 1.3"/><path d="M13.5 10.5a4 4 0 0 0-5.7 0l-2.6 2.6a4 4 0 0 0 5.7 5.7l1.3-1.3"/>',
  sun:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M4.3 4.3l1.6 1.6M18.1 18.1l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.3 19.7l1.6-1.6M18.1 5.9l1.6-1.6"/>',
  moon: '<path d="M20.2 14.2A8.4 8.4 0 0 1 9.8 3.8a8.4 8.4 0 1 0 10.4 10.4z"/>',
  auto: '<rect x="3" y="4.5" width="18" height="12.5" rx="2"/><path d="M8 20.5h8"/><path d="M12 17v3.5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-5-4.5L5 20"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V7.6a4 4 0 0 1 8 0v2.9"/>',
  'arrow-up-right': '<path d="M7 17 17 7"/><path d="M8.5 7H17v8.5"/>',
}
const FILLED_ICONS = new Set(['warning'])

function icon(name, size = 16, extraClass = '') {
  const path = ICON_PATHS[name] || ICON_PATHS['chevron-right']
  const filled = FILLED_ICONS.has(name)
  return (
    `<svg class="tf-icon${extraClass ? ` ${extraClass}` : ''}" viewBox="0 0 24 24" width="${size}" height="${size}" ` +
    `aria-hidden="true" focusable="false" fill="${filled ? 'currentColor' : 'none'}" ` +
    `stroke="${filled ? 'none' : 'currentColor'}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">` +
    path +
    '</svg>'
  )
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })
}

function safeHttpUrl(value) {
  const url = String(value ?? '').trim()
  return /^https?:\/\//i.test(url) ? url : ''
}

function issueChipHtml(issueLink) {
  if (!issueLink || typeof issueLink !== 'object') return ''
  const label = `${icon('link', 12)}<span>${esc(issueLink.issueKey || '')}</span>`
  const href = safeHttpUrl(issueLink.url)
  if (href) {
    return `<a class="issue-chip" href="${esc(href)}" target="_blank" rel="noreferrer">${label}</a>`
  }
  return `<span class="issue-chip issue-chip--unsafe">${label}</span>`
}

function $(selector, root = document) {
  return root.querySelector(selector)
}

function $all(selector, root = document) {
  return Array.from(root.querySelectorAll(selector))
}

class ApiError extends Error {
  constructor(message, status = 0, code = 'error') {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

async function api(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase()
  const timeout = options.timeout ?? (method === 'GET' ? 4000 : 15000)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  const init = { method, signal: controller.signal, cache: 'no-store', headers: {} }
  if (method !== 'GET') {
    init.headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(options.body ?? {})
  }
  try {
    const response = await fetch(path, init)
    const text = await response.text()
    let data = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = null
      }
    }
    if (!response.ok) {
      const message = (data && (data.message || data.error)) || `请求失败（${response.status}）`
      throw new ApiError(message, response.status, (data && data.error) || 'error')
    }
    return data
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (error && error.name === 'AbortError') throw new ApiError('请求超时，请稍后重试', 0, 'timeout')
    throw new ApiError('网络连接失败，请检查与电脑 Orca 的连接', 0, 'network')
  } finally {
    clearTimeout(timer)
  }
}

const state = {
  snapshot: null,
  loading: true,
  error: null,
  disconnected: false,
  failureCount: 0,
  reconnectAttempt: 0,
  reconnectTimer: null,
  heartbeatTimer: null,
  polling: false,
  refreshing: false,
  lastSignature: null,
  lane: 'in_progress',
  view: 'board',
  openCardId: null,
  detailPushed: false,
  expandedWorkers: new Set(),
  chat: null,
  worker: null,
  theme: 'system',
  finishingCards: new Set(),
  retryingCards: new Set(),
  archivingCards: new Set(),
  detail: null,
  issues: {
    open: false,
    loading: false,
    loaded: false,
    repos: [],
    discovered: [],
    issues: [],
    error: null,
    errors: [],
    selectedRepo: 'all',
    query: '',
    selectedLabel: '',
    busyIssueKey: null,
    targetBotByIssue: {},
    notice: null,
    fetchedAt: 0,
    seq: 0,
  },
  watchdog: {
    open: false,
    loading: false,
    loaded: false,
    view: null,
    error: null,
    notice: null,
    noticeChatId: null,
    busy: false,
    // v0.10.0 legacy windows: fold/ignore/retry state lives in `state` so a 15s snapshot repaint
    // never bounces the user's expansion or optimistic hides.
    legacyExpanded: false,
    legacyBusyChatIds: new Set(),
    legacyIgnoredOptimistic: new Set(),
    legacyRemovedOptimistic: new Set(),
    legacyReasonOverrides: new Map(),
  },
  modal: null,
  toastTimer: null,
  toastAction: null,
  toastPayload: null,
}

/* ------------------------------------------------------------------ helpers */

function fmtDuration(ms) {
  const diff = Math.max(0, Date.now() - ms)
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

function relativeTime(ts) {
  if (!ts) return '尚未巡检'
  const diff = Math.max(0, Date.now() - ts)
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.floor(hours / 24)} 天前`
}

function formatIssueTime(updatedAt) {
  const stamp = Date.parse(updatedAt || '')
  if (!Number.isFinite(stamp) || stamp <= 0) return '—'
  const diff = Math.max(0, Date.now() - stamp)
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  if (hours < 48) return '昨天'
  return `${Math.floor(hours / 24)} 天前`
}

function orchestratorName() {
  return (state.snapshot && state.snapshot.settings && state.snapshot.settings.orchestratorBot) || ''
}

function cardsOfSnapshot() {
  const snap = state.snapshot
  if (!snap) return []
  const cards = Array.isArray(snap.cards) ? snap.cards.slice() : []
  const seenTodoIds = new Set(cards.filter((card) => card && card.todo).map((card) => card.todo.id))
  for (const todo of snap.todos || []) {
    if (!todo || seenTodoIds.has(todo.id)) continue
    cards.push({
      cardId: todo.id,
      orchestratorChatId: todo.id,
      orchestratorBotId: null,
      avatar: { kind: 'initials', value: String(todo.title || '待办').slice(0, 2), tone: 'tone-0' },
      title: todo.title,
      lane: 'unassigned',
      subStatus: todo.starting ? '创建编排会话中…' : '待分配',
      activityText: todo.description || '',
      targetBots: [],
      participants: [],
      projects: todo.project && todo.project.name ? [todo.project.name] : [],
      branches: [],
      activeWorkerCount: 0,
      workers: [],
      confirmSummary: '',
      cleanupState: 'idle',
      cleanupMessage: null,
      driftAlerts: [],
      archived: false,
      updatedAt: todo.updatedAt || Date.now(),
      embeddedNodes: [],
      todo,
    })
  }
  return cards
}

function findCard(cardId) {
  if (!cardId) return null
  return cardsOfSnapshot().find((card) => card.cardId === cardId) || null
}

function findCardByChat(chatId) {
  if (!chatId) return null
  const cards = cardsOfSnapshot()
  return (
    cards.find((card) => card.orchestratorChatId === chatId) ||
    cards.find((card) => (card.embeddedNodes || []).some((node) => node.focusTarget && node.focusTarget.chatId === chatId)) ||
    null
  )
}

function waitLabel(card) {
  const since = card.waitingSince ?? card.updatedAt
  if (!since) return ''
  const dur = fmtDuration(since)
  if (card.lane === 'needs_confirm') return `已等你 ${dur}`
  if (card.lane === 'in_progress') return `运行 ${dur}`
  if (card.lane === 'blocked') return `阻塞 ${dur}`
  if (card.lane === 'done') return `更新 ${dur}`
  return `创建 ${dur}`
}

function toneFor(seed) {
  const value = String(seed || '?')
  let hash = 0
  for (let i = 0; i < value.length; i += 1) hash = (hash * 31 + value.charCodeAt(i)) % 997
  return `tone-${hash % 8}`
}

/* ------------------------------------------------------------------ pure helpers (unit-test seam) */
function botAvatarRef(avatar) {
  if (!avatar || typeof avatar !== 'object' || avatar.kind !== 'botAvatar' || !avatar.botId) return null
  return {
    botId: String(avatar.botId),
    fingerprint: avatar.fingerprint ? String(avatar.fingerprint) : '',
    initials: avatar.fallbackInitials ? String(avatar.fallbackInitials) : '?',
    tone: avatar.fallbackTone ? String(avatar.fallbackTone) : '',
  }
}

function botAvatarUrl(ref) {
  if (!ref || !ref.botId) return ''
  const base = `/api/avatar/${encodeURIComponent(ref.botId)}`
  return ref.fingerprint ? `${base}?v=${encodeURIComponent(ref.fingerprint)}` : base
}

function avatarIsNegative(botId, cache) {
  return Boolean(botId) && cache instanceof Set && cache.has(String(botId))
}

function activeParticipants(participants) {
  const list = Array.isArray(participants) ? participants : []
  return list.filter(
    (p) =>
      p &&
      !p.isDelivered &&
      (p.status === 'working' ||
        p.status === 'waiting' ||
        p.status === 'needs_you' ||
        p.status === 'blocked' ||
        p.status === 'failed'),
  )
}

function participantDirectWorkers(card, participant) {
  if (!participant) return []
  if (Array.isArray(participant.directActiveWorkers)) return participant.directActiveWorkers
  if (typeof participant.directActiveWorkerCount === 'number') {
    if (participant.directActiveWorkerCount <= 0) return []
  }
  const embedded = card && Array.isArray(card.embeddedNodes) ? card.embeddedNodes : []
  const fromEmbedded = embedded
    .filter(
      (entry) =>
        entry &&
        entry.kind === 'worker' &&
        entry.parentNodeId === `session:${participant.chatId}` &&
        (entry.status === 'working' || entry.status === 'waiting' || entry.status === 'blocked'),
    )
    .map((entry) => {
      const dispatchId = String(entry.nodeId || '').replace(/^worker:/, '')
      return {
        dispatchId,
        title: entry.title || entry.botName || dispatchId,
        state:
          entry.status === 'blocked'
            ? 'blocked'
            : entry.status === 'waiting'
              ? 'waiting'
              : 'working',
        elapsedMs: entry.startedAt && entry.startedAt > 0 ? Math.max(0, Date.now() - entry.startedAt) : 0,
        agent: entry.agent || entry.botName || '',
        focusTarget: entry.focusTarget || { kind: 'worker' },
      }
    })
  if (fromEmbedded.length > 0) return fromEmbedded
  const active = Array.isArray(participant.activeWorkers) ? participant.activeWorkers : []
  if (active.length === 0) return []
  return active.filter((worker) => worker && worker.ownerBotName && worker.ownerBotName === participant.botName)
}

function participantDirectWorkerCount(card, participant) {
  if (!participant) return 0
  if (typeof participant.directActiveWorkerCount === 'number' && Number.isFinite(participant.directActiveWorkerCount)) {
    return participant.directActiveWorkerCount
  }
  return participantDirectWorkers(card, participant).length
}

function flattenActiveWorkers(participants) {
  const out = []
  for (const p of Array.isArray(participants) ? participants : []) {
    if (!p || p.isDelivered) continue
    for (const w of Array.isArray(p.activeWorkers) ? p.activeWorkers : []) {
      if (!w || !w.dispatchId) continue
      out.push({ ...w, ownerBotName: w.ownerBotName || p.botName || '', botId: p.botId || null, botChatId: p.chatId || '' })
    }
  }
  return out
}

function formatDurationMs(ms) {
  const total = Math.max(0, Number(ms) || 0)
  const sec = Math.floor(total / 1000)
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m`
  const h = Math.floor(min / 60)
  const rem = min % 60
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`
}

function sessionSwitcherModel(card, current) {
  const c = card || {}
  const items = []
  if (c.orchestratorChatId) {
    items.push({
      kind: 'orchestrator',
      chatId: String(c.orchestratorChatId),
      botId: c.orchestratorBotId || null,
      botName: '编排主对话',
      label: '编排主对话',
      avatar: c.avatar || null,
    })
  }
  for (const p of activeParticipants(c.participants)) {
    if (!p.chatId) continue
    items.push({
      kind: 'bot',
      chatId: String(p.chatId),
      botId: p.botId || null,
      botName: p.botName || '下游 Bot',
      label: p.botName || '下游 Bot',
      avatar: p.avatar || null,
    })
  }
  if (current && current.kind === 'worker' && current.dispatchId) {
    items.push({
      kind: 'worker',
      dispatchId: String(current.dispatchId),
      chatId: current.ownerChatId ? String(current.ownerChatId) : '',
      botName: current.ownerBotName || '',
      label: current.title || 'Worker 进展',
      avatar: null,
    })
  }
  return items
}

function needsYouContextPath(chatId, opts) {
  const options = opts || {}
  const params = new URLSearchParams()
  params.set('source', options.source === 'downstream' ? 'downstream' : 'orchestrator')
  const limit = Number(options.limit)
  params.set('limit', String(Number.isFinite(limit) && limit > 0 ? Math.min(100, Math.floor(limit)) : 10))
  if (options.decisionId) params.set('decisionId', String(options.decisionId))
  if (options.itemNumber !== undefined && options.itemNumber !== null && options.itemNumber !== '') {
    params.set('itemNumber', String(options.itemNumber))
  }
  return `/api/chat/${encodeURIComponent(String(chatId || ''))}/needs-you-context?${params.toString()}`
}

function needsYouNextLimit(current) {
  const value = Number(current)
  if (!Number.isFinite(value) || value <= 0) return 20
  return Math.min(100, Math.floor(value) + 20)
}

function workerTranscriptPath(dispatchId, limit) {
  const value = Number(limit)
  const safe = Number.isFinite(value) && value > 0 ? Math.min(100, Math.floor(value)) : 20
  return `/api/worker/${encodeURIComponent(String(dispatchId || ''))}/transcript?limit=${safe}`
}

function formatWorkerTime(value) {
  if (value === null || value === undefined || value === '') return ''
  let ms = NaN
  if (typeof value === 'number') {
    ms = value
  } else if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return ''
    ms = /^\d+$/.test(trimmed) ? Number(trimmed) : Date.parse(trimmed)
  } else {
    return ''
  }
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (part) => String(part).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function transcriptViewState(worker) {
  const w = worker || {}
  if (w.loading && !w.data) return 'loading'
  if (w.error && !w.data) return 'error'
  const entries = w.data && Array.isArray(w.data.entries) ? w.data.entries : []
  if (entries.length === 0) return 'empty'
  return 'ready'
}

const NEEDS_SPEAKER_LABELS = { owner: '你', bot: 'Bot', plugin: '插件', worker: 'Worker', run: '运行' }

function needsSpeakerLabel(kind) {
  return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(NEEDS_SPEAKER_LABELS, kind)
    ? NEEDS_SPEAKER_LABELS[kind]
    : ''
}

function normalizeNeedsText(text) {
  return String(text || '')
    .replace(/[#>*_`~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function isNeedsStructured(exp) {
  if (!exp || typeof exp !== 'object') return false
  if (Array.isArray(exp.sourceChain) && exp.sourceChain.length > 0) return true
  if (typeof exp.coreSummary === 'string' && exp.coreSummary.trim()) return true
  const entries = Array.isArray(exp.entries) ? exp.entries : []
  return entries.some(
    (entry) =>
      entry &&
      (entry.index != null ||
        Boolean(entry.speakerKind) ||
        Boolean(entry.speakerName) ||
        Boolean(entry.speakerBotId) ||
        entry.isCore != null ||
        entry.isLatest != null),
  )
}

function needsSourceHops(exp) {
  const raw = exp && Array.isArray(exp.sourceChain) ? exp.sourceChain : []
  const hops = raw.filter(
    (hop) => hop && typeof hop === 'object' && (hop.role === 'originator' || hop.role === 'relay'),
  )
  return hops.length >= 2 ? hops : []
}

function needsSpeakerModel(entry, exp) {
  const e = entry || {}
  const kind = ['bot', 'owner', 'plugin', 'worker', 'run', 'unknown'].includes(e.speakerKind)
    ? e.speakerKind
    : e.role === 'user'
      ? 'owner'
      : 'bot'
  const rawName = typeof e.speakerName === 'string' ? e.speakerName.trim() : ''
  const fallbackName =
    kind === 'owner'
      ? '你'
      : kind === 'bot'
        ? (exp && typeof exp.sourceBotName === 'string' && exp.sourceBotName.trim()) || 'Bot'
        : needsSpeakerLabel(kind) || '发言方'
  const botId = typeof e.speakerBotId === 'string' ? e.speakerBotId.trim() : ''
  const timestamp = typeof e.timestamp === 'string' && e.timestamp.trim() ? e.timestamp.trim() : ''
  return {
    role: e.role === 'user' ? 'user' : 'assistant',
    kind,
    name: rawName || fallbackName,
    label: needsSpeakerLabel(kind),
    botId,
    timestamp,
  }
}

function needsHopModel(hop) {
  const h = hop || {}
  const kind = ['bot', 'owner', 'plugin', 'worker', 'run', 'unknown'].includes(h.kind) ? h.kind : 'unknown'
  const rawName = typeof h.botName === 'string' ? h.botName.trim() : ''
  const botId = typeof h.botId === 'string' ? h.botId.trim() : ''
  return {
    role: h.role === 'relay' ? 'relay' : 'originator',
    kind,
    name: rawName || needsSpeakerLabel(kind) || '参与方',
    label: needsSpeakerLabel(kind),
    botId,
    action: h.role === 'relay' ? '整理待拍板' : '提出方案',
  }
}

function needsCoreModel(exp) {
  const entries = Array.isArray(exp && exp.entries)
    ? exp.entries.filter((entry) => entry && typeof entry === 'object')
    : []
  // Mirror the desktop rule: the flagged core, else the latest, else the final entry.
  const coreEntry =
    entries.find((entry) => entry.isCore === true) ||
    entries.find((entry) => entry.isLatest === true) ||
    entries[entries.length - 1] ||
    null
  const rawSummary = exp && typeof exp.coreSummary === 'string' ? exp.coreSummary.trim() : ''
  let bodyMarkdown = coreEntry && typeof coreEntry.markdown === 'string' ? coreEntry.markdown.trim() : ''
  let summaryMarkdown = ''
  if (rawSummary) {
    const bodyNorm = normalizeNeedsText(bodyMarkdown)
    const summaryNorm = normalizeNeedsText(rawSummary)
    if (bodyNorm === '') bodyMarkdown = rawSummary
    else if (bodyNorm === summaryNorm) {
      // Identical text: keep the body only.
    } else if (summaryNorm.includes(bodyNorm)) {
      // The summary is more complete: promote it to the body and drop the shorter copy.
      bodyMarkdown = rawSummary
    } else if (bodyNorm.includes(summaryNorm)) {
      // The body already contains the summary: skip the weaker duplicate block.
    } else {
      summaryMarkdown = rawSummary
    }
  }
  return {
    coreEntry,
    coreSummary: rawSummary,
    bodyMarkdown,
    summaryMarkdown,
    speaker: needsSpeakerModel(coreEntry || { role: 'assistant' }, exp),
  }
}

function needsTimelineModel(exp) {
  const entries = Array.isArray(exp && exp.entries)
    ? exp.entries.filter((entry) => entry && typeof entry === 'object')
    : []
  const coreEntry = needsCoreModel(exp).coreEntry
  const rest = coreEntry ? entries.filter((entry) => entry !== coreEntry) : entries
  return rest.map((entry, position) => {
    const rawIndex = Number(entry.index)
    const index = Number.isFinite(rawIndex) && rawIndex >= 0 ? Math.floor(rawIndex) : position
    const speaker = needsSpeakerModel(entry, exp)
    return { ...speaker, entry, index }
  })
}

/* --- v0.10.0 cleanup progress / archived notice / legacy windows (aligned with desktop board-logic) */

const CLEANUP_GENERIC_ERROR = '清理异常'
const LOCAL_PATH_PATTERN =
  /(?:\/(?:Users|Applications|Volumes|private|home|tmp|var|opt|usr|etc)\/[^\s，。；;：:、）)]*)|(?:[A-Za-z]:\\[^\s，。；;：:、）)]*)|(?:\/[\w.@-]+(?:\/[\w.@-]+)+)/g
const CHAT_HANDLE_PATTERN = /(?:orca_session_id:|session:|chat:)[A-Za-z0-9_-]*/gi
const BARE_CHAT_ID_PATTERN = /\b(?:chat|session|ctx)[-_][A-Za-z0-9_-]+\b/gi
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const RAW_COMMAND_ERROR_PATTERN = /Command failed|ENOENT|EACCES|spawn\s|execFile/i
const CJK_PATTERN = /[\u4e00-\u9fff]/

function stripSensitiveTokens(text, chatId) {
  let cleaned = String(text ?? '').trim()
  if (cleaned === '') return ''
  if (chatId && String(chatId).trim() !== '') cleaned = cleaned.split(String(chatId).trim()).join('')
  return cleaned
    .replace(LOCAL_PATH_PATTERN, '')
    .replace(CHAT_HANDLE_PATTERN, '')
    .replace(BARE_CHAT_ID_PATTERN, '')
    .replace(UUID_PATTERN, '')
    .replace(/\s+/g, ' ')
    .replace(/^[：:，,;；\-\s]+/, '')
    .trim()
}

function sanitizeCleanupLabel(text, chatId) {
  return stripSensitiveTokens(text, chatId).slice(0, 120)
}

function sanitizeCleanupReasonText(text, chatId) {
  const cleaned = stripSensitiveTokens(text, chatId)
  if (cleaned === '') return ''
  if (RAW_COMMAND_ERROR_PATTERN.test(cleaned)) return ''
  if (!CJK_PATTERN.test(cleaned)) return ''
  return cleaned.length > 160 ? `${cleaned.slice(0, 159)}…` : cleaned
}

function safeCleanupMessage(message, chatId) {
  return sanitizeCleanupReasonText(message, chatId) || CLEANUP_GENERIC_ERROR
}

function cleanupProgressSummary(progress) {
  if (!progress) return ''
  const rawTotal = Number(progress.total)
  const itemsTotal = Array.isArray(progress.items) ? progress.items.length : 0
  const total = Number.isFinite(rawTotal) && rawTotal > 0 ? Math.floor(rawTotal) : itemsTotal
  if (total <= 0) return ''
  const rawClosed = Number(progress.closed)
  const closed = Number.isFinite(rawClosed) ? Math.max(0, Math.min(total, Math.floor(rawClosed))) : 0
  return `已关 ${closed}/${total}`
}

const PROGRESS_STATE_LABEL = {
  closed: '已关闭',
  pending: '等待关闭',
  looking: '正被查看',
  blocked: '待处理',
  manual: '需人工处理',
  quarantined: '已隔离',
}
const PROGRESS_STATE_REASON = {
  closed: '',
  pending: '等待关闭',
  looking: '标签页正被查看，切离后自动完成',
  blocked: CLEANUP_GENERIC_ERROR,
  manual: '该会话需人工处理',
  quarantined: '已隔离，暂停自动重试',
}

function cleanupProgressRows(progress) {
  const items = Array.isArray(progress && progress.items) ? progress.items : []
  return items.slice(0, 20).map((item) => {
    const state = item && Object.prototype.hasOwnProperty.call(PROGRESS_STATE_LABEL, item.state) ? item.state : 'pending'
    const botName = sanitizeCleanupLabel(item && item.botName, item && item.chatId) || '下游会话'
    const rawTitle = sanitizeCleanupLabel(item && item.title, item && item.chatId)
    const title = rawTitle && rawTitle !== botName ? rawTitle : ''
    const fallbackReason = PROGRESS_STATE_REASON[state] ?? CLEANUP_GENERIC_ERROR
    const reason = sanitizeCleanupReasonText(item && item.reasonText, item && item.chatId) || fallbackReason
    return {
      botName,
      title,
      state,
      stateLabel: PROGRESS_STATE_LABEL[state] ?? '待处理',
      reasonText: reason,
      retryable: Boolean(item && item.retryable === true),
    }
  })
}

function hasRetryableCleanup(card) {
  if (!card) return false
  const rows = cleanupProgressRows(card.cleanupProgress)
  if (rows.some((row) => row.retryable || row.state === 'looking')) return true
  return (Array.isArray(card.cleanupIssues) ? card.cleanupIssues : []).some(
    (issue) => issue && (issue.retryable === true || issue.kind === 'looking'),
  )
}

function isCleanupLooking(card) {
  if (!card) return false
  if ((Array.isArray(card.cleanupIssues) ? card.cleanupIssues : []).some((issue) => issue && issue.kind === 'looking')) {
    return true
  }
  return (card.cleanupProgress && Array.isArray(card.cleanupProgress.items) ? card.cleanupProgress.items : []).some(
    (item) => item && item.state === 'looking',
  )
}

const ARCHIVED_NOTICE_TEMPLATE = '任务已归档；有 {count} 个底层窗口被系统锁死，已自动隔离至底层遗留清单'

function isArchivedGentle(card) {
  if (!card || !card.archived) return false
  const count = Math.max(0, Math.floor(Number(card.cleanupIsolatedCount) || 0))
  if (count > 0) return true
  return String(card.cleanupArchivedNotice ?? '').trim().length > 0
}

function archivedGentleNotice(card) {
  if (!isArchivedGentle(card)) return ''
  const notice = sanitizeCleanupReasonText(card.cleanupArchivedNotice)
  if (notice) return notice
  const count = Math.max(0, Math.floor(Number(card.cleanupIsolatedCount) || 0))
  if (count > 0) return ARCHIVED_NOTICE_TEMPLATE.replace('{count}', String(count))
  return '任务已归档；底层遗留窗口已自动隔离至底层遗留清单'
}

const LEGACY_REASON_FALLBACK = {
  platform_locked: '该窗口被宿主系统锁死（自动化任务、系统保护或已结束的死请求）',
  blocked: '仍有未关闭 Item',
  manual: '该会话需人工处理（Home 对话、群聊、外部应用或他人会话）',
  unknown: CLEANUP_GENERIC_ERROR,
}

function legacyWindowRow(item) {
  const botName = sanitizeCleanupLabel(item && item.botName, item && item.chatId) || '未知 Bot'
  const sessionTitle = sanitizeCleanupLabel(item && item.sessionTitle, item && item.chatId)
  const reasonText =
    sanitizeCleanupReasonText(item && item.reasonText, item && item.chatId) ||
    LEGACY_REASON_FALLBACK[item && item.reasonKind] ||
    CLEANUP_GENERIC_ERROR
  return {
    chatId: String((item && item.chatId) ?? ''),
    title: sessionTitle || botName,
    botName,
    reasonText,
    source: item && (item.source === 'watchdog' || item.source === 'cleanup') ? item.source : '',
  }
}

function legacyWindowRows(windows, ignoredChatIds) {
  const ignoredSet = new Set(
    (Array.isArray(ignoredChatIds) ? ignoredChatIds : [])
      .map((id) => String(id ?? '').trim())
      .filter((id) => id.length > 0),
  )
  const active = []
  const ignored = []
  for (const item of Array.isArray(windows) ? windows : []) {
    if (!item || !item.chatId) continue
    if (item.ignored === true || ignoredSet.has(item.chatId)) ignored.push(item)
    else active.push(item)
  }
  return { active, ignored }
}

// Frozen mobile HTTP routes from protocol.ts (POST JSON body `{ chatId }`).
const LEGACY_CHAT_HTTP_ROUTES = {
  retry: 'POST /api/legacy/:chatId/retry',
  ignore: 'POST /api/legacy/:chatId/ignore',
  restore: 'POST /api/legacy/:chatId/restore',
}

function legacyChatHttpPath(action, chatId) {
  if (!Object.prototype.hasOwnProperty.call(LEGACY_CHAT_HTTP_ROUTES, action)) return ''
  return `/api/legacy/${encodeURIComponent(String(chatId || ''))}/${action}`
}

/** Whether any unignored legacy window exists (visibility only; never counted as watchdog alerts). */
function hasUnignoredLegacyWindows(snapshot) {
  const windows = snapshot && Array.isArray(snapshot.legacyWindows) ? snapshot.legacyWindows : []
  const ignored = snapshot && Array.isArray(snapshot.legacyIgnoredChatIds) ? snapshot.legacyIgnoredChatIds : []
  return legacyWindowRows(windows, ignored).active.length > 0
}

/**
 * Top-bar「巡检 N」pill: red/yellow counts strictly read `snapshot.watchdog.counts`, never
 * `legacyWindows`; legacy windows only surface as a neutral `legacyOnly` entry when no alert shows.
 */
function watchdogPillModel(snapshot) {
  const watchdog = snapshot && snapshot.watchdog ? snapshot.watchdog : null
  const counts = watchdog && watchdog.counts ? watchdog.counts : null
  const strongTotal = counts ? Math.max(0, Math.floor(Number(counts.total) || 0)) : 0
  const infoCount = counts ? Math.max(0, Math.floor(Number(counts.info) || 0)) : 0
  const windows = snapshot && Array.isArray(snapshot.legacyWindows) ? snapshot.legacyWindows : []
  const ignored = snapshot && Array.isArray(snapshot.legacyIgnoredChatIds) ? snapshot.legacyIgnoredChatIds : []
  const legacyCount = legacyWindowRows(windows, ignored).active.length
  return {
    strongTotal,
    infoCount,
    legacyCount,
    legacyOnly: strongTotal === 0 && infoCount === 0 && legacyCount > 0,
  }
}

/* ------------------------------------------------------------------ end pure helpers */

const avatarNegativeCache = new Set()
const avatarDataCache = new Map()

function avatarCacheKey(ref) {
  return ref ? `${ref.botId}|${ref.fingerprint}` : ''
}

function hydrateAvatarImages(root = document) {
  const images = root.querySelectorAll('img.tf-avatar__img[data-avatar-src]')
  for (const img of images) {
    if (img instanceof HTMLImageElement) void loadAvatarImage(img)
  }
}

async function loadAvatarImage(img) {
  const src = img.dataset.avatarSrc || ''
  if (!src) return
  img.removeAttribute('data-avatar-src')
  const wrapper = img.closest('.tf-avatar')
  const botId = wrapper && wrapper.dataset ? wrapper.dataset.avatarBot || '' : ''
  const key = botId
  const cached = avatarDataCache.get(src)
  if (cached) {
    img.src = cached
    return
  }
  try {
    const response = await fetch(src, { cache: 'force-cache' })
    if (!response.ok) throw new Error(`avatar ${response.status}`)
    const blob = await response.blob()
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(reader.error || new Error('avatar read failed'))
      reader.readAsDataURL(blob)
    })
    if (!dataUrl) throw new Error('avatar empty')
    avatarDataCache.set(src, dataUrl)
    if (img.isConnected) img.src = dataUrl
  } catch {
    if (key) avatarNegativeCache.add(key)
    if (img.isConnected) img.remove()
  }
}

function avatarHtml(avatar, fallbackName, sizeClass = '') {
  const size = sizeClass ? ` ${sizeClass}` : ''
  const ref = botAvatarRef(avatar)
  if (ref) {
    const tone = ref.tone || toneFor(fallbackName)
    if (!avatarIsNegative(ref.botId, avatarNegativeCache)) {
      return `<span class="tf-avatar tf-avatar--${esc(tone)} tf-avatar--image${size}" title="${esc(fallbackName || ref.initials)}" data-avatar-bot="${esc(ref.botId)}"><span class="tf-avatar__fallback" aria-hidden="true">${esc(ref.initials || '?')}</span><img class="tf-avatar__img" alt="" data-avatar-src="${esc(botAvatarUrl(ref))}"></span>`
    }
    return `<span class="tf-avatar tf-avatar--${esc(tone)}${size}" title="${esc(fallbackName || ref.initials)}">${esc(ref.initials || '?')}</span>`
  }
  let text = '?'
  let tone = toneFor(fallbackName)
  if (avatar && typeof avatar === 'object') {
    if (avatar.kind === 'initials' && avatar.value) {
      text = avatar.value
      if (avatar.tone) tone = avatar.tone
    } else if (avatar.kind === 'emoji' && avatar.value) {
      text = avatar.value
    } else if (avatar.kind === 'agent' && avatar.agent) {
      text = String(avatar.agent).slice(0, 1).toUpperCase()
    } else if (avatar.kind === 'mascot') {
      text = String(fallbackName || 'B').slice(0, 1)
    }
  } else if (fallbackName) {
    text = String(fallbackName).slice(0, 1)
  }
  return `<span class="tf-avatar tf-avatar--${esc(tone)}${size}" title="${esc(fallbackName || text)}">${esc(text)}</span>`
}

function writeDisabled() {
  return state.disconnected ? ' disabled' : ''
}

function isWriteAction(action) {
  return (
    action === 'start-todo' ||
    action === 'edit-todo' ||
    action === 'delete-todo' ||
    action === 'finish-card' ||
    action === 'retry-close' ||
    action === 'archive-card' ||
    action === 'unarchive-card' ||
    action === 'submit-decision' ||
    action === 'retry-decision' ||
    action === 'dispatch-issue' ||
    action === 'watchdog-rescan' ||
    action === 'watchdog-delegate' ||
    action === 'watchdog-act' ||
    action === 'watchdog-ignore' ||
    action === 'watchdog-ignore-permanent' ||
    action === 'watchdog-restore-all' ||
    action === 'legacy-retry' ||
    action === 'legacy-ignore' ||
    action === 'restore-legacy-ignored' ||
    action === 'todo-submit' ||
    action === 'confirm-ok' ||
    action === 'cleanup-action'
  )
}

function guardDisconnected(action) {
  if (!state.disconnected) return false
  if (isWriteAction(action)) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return true
  }
  return false
}

/* ------------------------------------------------------------------ theme */

function resolvedTheme() {
  if (state.theme === 'light' || state.theme === 'dark') return state.theme
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function applyTheme(rerender = false) {
  const resolved = resolvedTheme()
  document.documentElement.classList.toggle('dark', resolved === 'dark')
  document.documentElement.dataset.theme = resolved
  const meta = document.getElementById('theme-color-meta')
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0d1015' : '#ffffff')
  if (rerender) renderHeader()
}

function initTheme() {
  const param = new URLSearchParams(location.search).get('theme')
  let stored = null
  try {
    stored = localStorage.getItem(THEME_KEY)
  } catch {
    stored = null
  }
  if (param === 'light' || param === 'dark') state.theme = param
  else if (stored === 'light' || stored === 'dark' || stored === 'system') state.theme = stored
  else state.theme = 'system'
  applyTheme(false)
  const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
  if (media) {
    const onChange = () => {
      if (state.theme === 'system') applyTheme(true)
    }
    if (media.addEventListener) media.addEventListener('change', onChange)
    else if (media.addListener) media.addListener(onChange)
  }
}

function cycleTheme() {
  const order = ['system', 'light', 'dark']
  const index = order.indexOf(state.theme)
  state.theme = order[(index + 1) % order.length]
  try {
    localStorage.setItem(THEME_KEY, state.theme)
  } catch {
    /* localStorage may be unavailable; theme still applies for this session */
  }
  applyTheme(true)
  showToast(state.theme === 'system' ? '主题：跟随系统' : state.theme === 'light' ? '主题：亮色' : '主题：暗色')
}

/* ------------------------------------------------------------------ toast */

function showToast(message, action = null, ms = 2600) {
  const root = document.getElementById('toast-root')
  if (!root) return
  if (state.toastTimer) clearTimeout(state.toastTimer)
  state.toastAction = action && typeof action.onClick === 'function' ? action.onClick : null
  state.toastPayload = action && action.label ? { label: action.label } : null
  root.innerHTML = `<div class="toast" role="status"><span class="toast__text">${esc(message)}</span>${
    action && action.label
      ? `<button class="toast__action" type="button" data-action="toast-action">${esc(action.label)}</button>`
      : ''
  }</div>`
  state.toastTimer = setTimeout(() => {
    if (root) root.innerHTML = ''
    state.toastAction = null
    state.toastPayload = null
    state.toastTimer = null
  }, ms)
}

/* ------------------------------------------------------------------ connectivity */

function noteFailure() {
  state.failureCount += 1
  if (state.failureCount >= 2 && !state.disconnected) enterDisconnected()
}

function noteSuccess() {
  state.failureCount = 0
  if (state.disconnected) exitDisconnected()
}

function enterDisconnected() {
  if (state.disconnected) return
  state.disconnected = true
  state.reconnectAttempt = 0
  stopHeartbeat()
  renderApp()
  renderDrawer()
  scheduleReconnect()
}

function exitDisconnected() {
  if (!state.disconnected) return
  state.disconnected = false
  state.failureCount = 0
  state.reconnectAttempt = 0
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer)
    state.reconnectTimer = null
  }
  renderApp()
  renderDrawer()
}

function stopHeartbeat() {
  if (state.heartbeatTimer) {
    clearTimeout(state.heartbeatTimer)
    state.heartbeatTimer = null
  }
}

function startHeartbeat() {
  stopHeartbeat()
  if (document.hidden || state.disconnected) return
  state.heartbeatTimer = setTimeout(() => {
    state.heartbeatTimer = null
    void heartbeatTick()
  }, 5000)
}

function scheduleReconnect() {
  if (!state.disconnected || document.hidden) return
  if (state.reconnectTimer) clearTimeout(state.reconnectTimer)
  const delay = RECONNECT_DELAYS[Math.min(state.reconnectAttempt, RECONNECT_DELAYS.length - 1)]
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null
    void attemptReconnect()
  }, delay)
}

async function attemptReconnect() {
  if (!state.disconnected || document.hidden) return
  try {
    const [heartbeat, snapshot] = await Promise.all([
      api('/api/heartbeat', { timeout: 4000 }),
      api('/api/snapshot', { timeout: 4000 }),
    ])
    state.snapshot = snapshot
    state.loading = false
    state.error = null
    state.lastSignature = heartbeat && heartbeat.signature !== undefined ? heartbeat.signature : null
    state.failureCount = 0
    exitDisconnected()
    renderApp()
    showToast('已重新连接电脑 Orca')
    startHeartbeat()
  } catch {
    state.reconnectAttempt = Math.min(state.reconnectAttempt + 1, RECONNECT_DELAYS.length - 1)
    scheduleReconnect()
  }
}

async function heartbeatTick() {
  if (document.hidden) return
  if (state.disconnected) {
    scheduleReconnect()
    return
  }
  if (state.polling) {
    startHeartbeat()
    return
  }
  state.polling = true
  try {
    const heartbeat = await api('/api/heartbeat', { timeout: 4000 })
    noteSuccess()
    const signature = heartbeat && typeof heartbeat.signature === 'string' ? heartbeat.signature : null
    if (state.lastSignature === null || signature !== state.lastSignature) {
      try {
        const snapshot = await api('/api/snapshot', { timeout: 4000 })
        state.snapshot = snapshot
        state.loading = false
        state.error = null
        state.lastSignature = signature
        renderApp()
      } catch (error) {
        if (error.status === 0) noteFailure()
        else if (!state.snapshot) {
          state.error = error.message
          renderApp()
        }
      }
    }
  } catch (error) {
    if (error.status === 0) noteFailure()
    else if (!state.snapshot) {
      state.error = error.message
      renderApp()
    }
  } finally {
    state.polling = false
    if (!state.disconnected) startHeartbeat()
  }
}

async function refreshSnapshot({ silent = false } = {}) {
  if (state.refreshing) return
  state.refreshing = true
  if (!silent) renderHeader()
  try {
    const snapshot = await api('/api/snapshot', { timeout: 4000 })
    state.snapshot = snapshot
    state.loading = false
    state.error = null
    noteSuccess()
    if (state.view === 'detail' && state.openCardId && !findCard(state.openCardId)) {
      showBoard({ updateUrl: true })
    } else {
      renderApp()
    }
  } catch (error) {
    if (error.status === 0) noteFailure()
    if (!silent) {
      state.error = error.message
      renderApp()
    }
  } finally {
    state.refreshing = false
    renderHeader()
  }
}

async function manualRefresh() {
  if (state.disconnected) {
    state.reconnectAttempt = 0
    await attemptReconnect()
    return
  }
  if (state.refreshing) return
  state.refreshing = true
  renderHeader()
  try {
    const [snapshot, heartbeat] = await Promise.all([
      api('/api/snapshot', { timeout: 4000 }),
      api('/api/heartbeat', { timeout: 4000 }),
    ])
    state.snapshot = snapshot
    state.loading = false
    state.error = null
    state.lastSignature = heartbeat && heartbeat.signature !== undefined ? heartbeat.signature : null
    noteSuccess()
    renderApp()
    showToast('已刷新')
  } catch (error) {
    if (error.status === 0) noteFailure()
    else {
      state.error = error.message
      renderApp()
    }
    showToast(`刷新失败：${error.message}`)
  } finally {
    state.refreshing = false
    renderHeader()
  }
}

async function onVisibilityChange() {
  if (document.hidden) {
    stopHeartbeat()
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer)
      state.reconnectTimer = null
    }
    return
  }
  if (state.disconnected) {
    state.reconnectAttempt = 0
    void attemptReconnect()
    return
  }
  if (state.polling) return
  stopHeartbeat()
  try {
    const heartbeat = await api('/api/heartbeat', { timeout: 4000 })
    const snapshot = await api('/api/snapshot', { timeout: 4000 })
    state.snapshot = snapshot
    state.loading = false
    state.error = null
    state.lastSignature = heartbeat && heartbeat.signature !== undefined ? heartbeat.signature : null
    noteSuccess()
    renderApp()
  } catch (error) {
    if (error.status === 0) noteFailure()
    else if (!state.snapshot) {
      state.error = error.message
      renderApp()
    }
  }
  if (!state.disconnected) startHeartbeat()
}

/* ------------------------------------------------------------------ rendering: shell */

function renderDisconnectBar() {
  const bar = document.getElementById('disconnect-bar')
  if (!bar) return
  if (!state.disconnected) {
    bar.hidden = true
    bar.innerHTML = ''
    return
  }
  bar.hidden = false
  bar.innerHTML = `${icon('warning', 14)}<span>与电脑 Orca 连接中断，正在重连…</span>`
}

function renderHeader() {
  const header = document.getElementById('app-header')
  if (!header) return
  header.classList.toggle('app-header--compact', state.view === 'worker')
  if (state.view === 'chat') {
    const chat = state.chat
    const title = chat ? chat.botName || chat.title || '对话' : '对话'
    header.innerHTML = `
      <button class="detail-back" type="button" data-action="chat-back" aria-label="返回">${icon('arrow-left', 18)}<span>返回</span></button>
      <div class="detail-head-main">
        <h1 class="detail-title" title="${esc(title)}">${esc(title)}</h1>
        ${chat && chat.closed ? '<span class="status-chip">已关闭</span>' : ''}
      </div>
      <button class="icon-btn" type="button" data-action="chat-refresh" aria-label="刷新对话" title="刷新对话">${icon('refresh', 18)}</button>
    `
    return
  }
  if (state.view === 'worker') {
    const worker = state.worker
    const title = worker ? worker.title || worker.ownerBotName || 'Worker 进展' : 'Worker 进展'
    const loading = Boolean(worker && (worker.loading || worker.refreshing))
    header.innerHTML = `
      <button class="detail-back" type="button" data-action="worker-back" aria-label="返回">${icon('arrow-left', 18)}<span>返回</span></button>
      <div class="detail-head-main"><h1 class="detail-title" title="${esc(title)}">${esc(title)}</h1></div>
      <button class="worker-refresh" type="button" data-action="worker-refresh" aria-label="刷新进展" title="刷新进展"${loading ? ' disabled' : ''}>
        ${icon('refresh', 16, loading ? 'tf-spin' : '')}<span>${loading ? '同步中' : '刷新'}</span>
      </button>
    `
    return
  }
  if (state.view === 'detail') {
    const card = findCard(state.openCardId)
    if (!card) {
      header.innerHTML = `<button class="detail-back" type="button" data-action="back" aria-label="返回看板">${icon('arrow-left', 18)}<span>返回</span></button><div class="detail-head-main"><h1 class="detail-title">任务详情</h1></div>`
      return
    }
    const isDone = card.lane === 'done'
    const finishing = state.finishingCards.has(card.cardId)
    header.innerHTML = `
      <button class="detail-back" type="button" data-action="back" aria-label="返回看板">${icon('arrow-left', 18)}<span>返回</span></button>
      <div class="detail-head-main">
        <h1 class="detail-title" title="${esc(card.title)}">${esc(card.title)}</h1>
        <span class="status-chip ${LANE_CHIP[card.lane] || ''}">${esc(LANE_TITLES[card.lane] || card.lane)}</span>
      </div>
      ${
        isDone
          ? `<button class="detail-finish" type="button" data-action="archive-card" data-card-id="${esc(card.cardId)}" data-archived="${card.archived ? '1' : '0'}" data-write="1"${writeDisabled()}${state.archivingCards.has(card.cardId) ? ' disabled' : ''}>${card.archived ? '取消归档' : '归档'}</button>`
          : `<button class="detail-finish" type="button" data-action="finish-card" data-card-id="${esc(card.cardId)}" data-write="1"${writeDisabled()}${finishing ? ' disabled' : ''}>${finishing ? '预检中…' : '收尾'}</button>`
      }
    `
    return
  }
  // Strong findings are strictly `critical + warning`: low-noise A-class `info` hints never render a red
  // 「巡检 N」dot on mobile. Only a real strong count drives `dot-danger`; info uses a neutral pill.
  // Quarantined legacy windows live outside `snapshot.watchdog` and never inflate this count.
  const pill = watchdogPillModel(state.snapshot)
  const wdStrong = pill.strongTotal
  const wdInfo = pill.infoCount
  const themeName = state.theme === 'system' ? '跟随系统' : state.theme === 'light' ? '亮色' : '暗色'
  const themeIcon = state.theme === 'system' ? 'auto' : state.theme === 'light' ? 'sun' : 'moon'
  header.innerHTML = `
    <div class="header-left">
      <h1 class="header-title">Task Flow</h1>
      <span class="orchestrator-pill" title="${esc(orchestratorName() || '编排助手')}"><span class="dot dot--sm dot-confirm"></span><span>${esc(orchestratorName() || '编排助手')}</span></span>
    </div>
    <div class="header-actions">
      <button class="icon-btn" type="button" data-action="open-issues" aria-label="GitHub Issues" title="GitHub Issues">${icon('github', 18)}</button>
      ${
        wdStrong > 0
          ? `<button class="wd-pill" type="button" data-action="open-watchdog" aria-label="巡检告警 ${wdStrong}" title="巡检告警"><span class="dot dot--sm dot-danger"></span><span>巡检 ${wdStrong}</span></button>`
          : wdInfo > 0
            ? `<button class="wd-pill wd-pill--info" type="button" data-action="open-watchdog" aria-label="巡检提示 ${wdInfo}" title="巡检提示"><span>巡检 · ${wdInfo} 条提示</span></button>`
            : pill.legacyOnly
              ? `<button class="wd-pill wd-pill--info" type="button" data-action="open-watchdog" aria-label="巡检底层遗留窗口" title="巡检：底层遗留窗口"><span>巡检 · 遗留</span></button>`
              : ''
      }
      <button class="icon-btn" type="button" data-action="theme" aria-label="切换主题（当前${esc(themeName)}）" title="主题：${esc(themeName)}">${icon(themeIcon, 18)}</button>
      <button class="icon-btn" type="button" data-action="refresh" aria-label="刷新看板" title="刷新看板">${icon('refresh', 18, state.refreshing ? 'tf-spin' : '')}</button>
    </div>
  `
}

/* ------------------------------------------------------------------ rendering: board */

function renderLoadingState() {
  return `<div class="skeleton-list" aria-busy="true"><div class="state-inline">${icon('refresh', 16, 'tf-spin')} 正在连接电脑 Orca…</div><div class="skeleton-card"></div><div class="skeleton-card"></div><div class="skeleton-card"></div></div>`
}

function renderDisconnectedState() {
  return `<div class="state-panel">
    <span class="state-panel__icon">${icon('warning', 20)}</span>
    <h2 class="state-panel__title">与电脑 Orca 连接中断</h2>
    <p class="state-panel__hint">正在自动重连… 请确认电脑端 Orca 仍在运行，且手机与电脑处于同一局域网或 Tailscale 网络。</p>
    <button class="btn primary" type="button" data-action="refresh">立即重试</button>
  </div>`
}

function renderErrorState() {
  return `<div class="state-panel">
    <span class="state-panel__icon">${icon('warning', 20)}</span>
    <h2 class="state-panel__title">加载看板失败</h2>
    <p class="state-panel__hint">${esc(state.error || '无法读取看板快照')}</p>
    <button class="btn primary" type="button" data-action="refresh">重试</button>
  </div>`
}

function renderBoardEmpty(lane, hasAnyCard) {
  if (!hasAnyCard) {
    return `<div class="state-panel">
      <span class="state-panel__icon">${icon('kanban', 20)}</span>
      <h2 class="state-panel__title">还没有任务</h2>
      <p class="state-panel__hint">点击「新建待办」创建第一条本地待办，或在电脑端 Orca 启动编排任务。</p>
      <button class="btn primary" type="button" data-action="new-todo" data-write="1"${writeDisabled()}>${icon('plus', 15)} 新建待办</button>
    </div>`
  }
  const hints = {
    unassigned: '点击右下角「新建待办」添加一条本地待办。',
    in_progress: '当前没有正在推进的任务。',
    needs_confirm: '当前没有等待你拍板的任务。',
    blocked: '当前没有异常阻塞的任务。',
    done: '还没有已完成的任务。',
  }
  return `<div class="state-panel">
    <span class="state-panel__icon">${icon('kanban', 20)}</span>
    <h2 class="state-panel__title">「${esc(LANE_TITLES[lane])}」暂无任务</h2>
    <p class="state-panel__hint">${esc(hints[lane] || '切换其他泳道查看任务。')}</p>
  </div>`
}

function cleanupStripHtml(card) {
  const lane = card.lane
  const cleanupState = card.cleanupState || 'idle'
  const archivedNotice = archivedGentleNotice(card)
  const show =
    lane === 'done' ||
    cleanupState === 'blocked' ||
    cleanupState === 'closing_out' ||
    cleanupState === 'cleaning' ||
    Boolean(archivedNotice)
  if (!show || (cleanupState === 'idle' && !archivedNotice)) return ''
  if (archivedNotice) {
    const isolated = Math.max(0, Math.floor(Number(card.cleanupIsolatedCount) || 0))
    const legacyLink =
      isolated > 0
        ? `<button class="cleanup-legacy-link" type="button" data-action="open-legacy-windows">查看遗留清单</button>`
        : ''
    return `<div class="cleanup-strip is-done is-gentle" data-cleanup-kind="archived">
      <span class="cleanup-strip__text">${icon('check-circle', 13)} ${esc(archivedNotice)}</span>
      ${legacyLink}
    </div>`
  }
  const retrying = state.retryingCards.has(card.cardId)
  if (cleanupState === 'closing_out') {
    return `<div class="cleanup-strip is-running"><span class="cleanup-strip__text"><span class="dot dot--sm dot-accent tf-pulse"></span> 收尾提交中…</span></div>`
  }
  const summary = cleanupProgressSummary(card.cleanupProgress)
  const rows = cleanupProgressRows(card.cleanupProgress)
  const retryable = hasRetryableCleanup(card)
  const retryBtn = `<button class="cleanup-retry" type="button" data-action="retry-close" data-card-id="${esc(card.cardId)}" data-write="1"${writeDisabled()}${retrying ? ' disabled' : ''}>${retrying ? '重试中…' : '一键重试'}</button>`
  const itemsHtml =
    rows.length > 0
      ? `<ul class="cleanup-items">${rows
          .map((row) => {
            const label = row.title ? `${row.botName} · ${row.title}` : row.botName
            return `<li class="cleanup-item cleanup-item--${esc(row.state)}">
              <span class="cleanup-item__head">
                <span class="cleanup-item__name" title="${esc(label)}">${esc(label)}</span>
                <span class="cleanup-item__state">${esc(row.stateLabel)}</span>
              </span>
              ${row.reasonText ? `<span class="cleanup-item__reason">${esc(row.reasonText)}</span>` : ''}
            </li>`
          })
          .join('')}</ul>`
      : ''
  const progressBlock = summary
    ? `<div class="cleanup-strip__head"><span class="cleanup-progress">${esc(summary)}</span></div>`
    : ''
  if (cleanupState === 'cleaning') {
    const looking = isCleanupLooking(card)
    if (summary || rows.length > 0 || looking || retryable) {
      const statusText = looking ? '标签页正被查看，切离后自动完成' : '清理中…'
      return `<div class="cleanup-strip is-running is-structured" data-cleanup-kind="progress">
        ${progressBlock}
        <div class="cleanup-strip__row">
          <span class="cleanup-strip__text" title="${esc(statusText)}"><span class="dot dot--sm dot-accent tf-pulse"></span> ${esc(statusText)}</span>
          ${retryable ? retryBtn : ''}
        </div>
        ${itemsHtml}
      </div>`
    }
    const safe = sanitizeCleanupReasonText(card.cleanupMessage, card.orchestratorChatId) || '清理中…'
    return `<div class="cleanup-strip is-running"><span class="cleanup-strip__text"><span class="dot dot--sm dot-accent tf-pulse"></span> ${esc(safe)}</span></div>`
  }
  if (cleanupState === 'reclaimed') {
    const safe = sanitizeCleanupReasonText(card.cleanupMessage, card.orchestratorChatId) || '全部下游会话已回收'
    return `<div class="cleanup-strip is-done"><span class="cleanup-strip__text">${icon('check-circle', 13)} ${esc(safe)}</span></div>`
  }
  if (cleanupState === 'blocked') {
    // Legacy snapshots may carry a raw cleanupMessage (paths / English Command failed / bare chatId):
    // always sanitize and degrade to generic Chinese「清理异常」.
    const safeReason = safeCleanupMessage(card.cleanupMessage, card.orchestratorChatId)
    const reason = safeReason === CLEANUP_GENERIC_ERROR ? CLEANUP_GENERIC_ERROR : `清理异常：${safeReason}`
    // Safety-redline blocks keep manual retry always available, even when every item is marked
    // non-retryable by the backend projection.
    const actions = retryBtn
    if (summary || rows.length > 0) {
      return `<div class="cleanup-strip is-error is-structured" data-cleanup-kind="blocked">
        ${progressBlock}
        <div class="cleanup-strip__row">
          <span class="cleanup-strip__text" title="${esc(reason)}">${esc(reason)}</span>
          ${actions}
        </div>
        ${itemsHtml}
      </div>`
    }
    return `<div class="cleanup-strip is-error" data-cleanup-kind="blocked"><span class="cleanup-strip__text" title="${esc(reason)}">${esc(reason)}</span>${actions}</div>`
  }
  if (summary || rows.length > 0) {
    return `<div class="cleanup-strip is-structured" data-cleanup-kind="progress">${progressBlock}${itemsHtml}</div>`
  }
  return ''
}

function renderTodoCard(card) {
  const todo = card.todo || {}
  const project = todo.project && todo.project.name ? todo.project.name : (card.projects || [])[0]
  const target = todo.targetBot || ''
  const starting = state.finishingCards.has(card.cardId)
  return `<article class="card card--unassigned" data-card-id="${esc(card.cardId)}">
    <h2 class="card__title">${esc(card.title || todo.title || '未命名待办')}</h2>
    ${todo.description ? `<p class="modal-lede">${esc(todo.description)}</p>` : ''}
    <div class="card__meta">
      ${project ? `<span class="project-chip">${esc(project)}</span>` : ''}
      ${target ? `<span class="bot-chip">${icon('robot', 12)}<span>首轮：${esc(target)}</span></span>` : ''}
      <span class="card__time">${esc(waitLabel(card))}</span>
    </div>
    <div class="card__actions card__actions--todo">
      <button class="btn primary card-action" type="button" data-action="start-todo" data-card-id="${esc(card.cardId)}" data-write="1"${writeDisabled()}${starting ? ' disabled' : ''}>${icon('play', 13)} ${starting ? '启动中…' : '开始'}</button>
      <button class="btn secondary card-action" type="button" data-action="edit-todo" data-card-id="${esc(card.cardId)}" data-write="1"${writeDisabled()}>${icon('edit', 13)} 编辑</button>
      <button class="btn danger card-action" type="button" data-action="delete-todo" data-card-id="${esc(card.cardId)}" data-write="1"${writeDisabled()}>${icon('trash', 13)} 删除</button>
    </div>
  </article>`
}

const CARD_STATUS_META = {
  working: { label: '推进中', tone: 'working', dot: 'dot-working', pulse: true },
  waiting: { label: '等待中', tone: 'idle', dot: 'dot-idle', pulse: false },
  needs_you: { label: '等你拍板', tone: 'confirm', dot: 'dot-confirm' },
  blocked: { label: '异常阻塞', tone: 'blocked', dot: 'dot-blocked' },
  failed: { label: '异常阻塞', tone: 'blocked', dot: 'dot-blocked' },
}

const WORKER_STATE_META = {
  working: { label: '进行中', dot: 'dot-working', pulse: true },
  waiting: { label: '等待中', dot: 'dot-idle' },
  blocked: { label: '阻塞', dot: 'dot-blocked' },
  failed: { label: '失败', dot: 'dot-danger' },
  done: { label: '已完成', dot: 'dot-success' },
}

function cardStatusBadge(status) {
  const meta = CARD_STATUS_META[status] || { label: FLOW_STATUS_LABEL[status] || status || '状态未知', tone: 'idle', dot: 'dot-idle' }
  return `<span class="status-badge status-badge--${esc(meta.tone)}"><span class="dot dot--sm ${meta.dot}${meta.pulse ? ' tf-pulse' : ''}"></span><span>${esc(meta.label)}</span></span>`
}

function workerRowsHtml(workers, card, participant) {
  const list = Array.isArray(workers) ? workers : []
  if (list.length === 0) return `<div class="worker-list__empty">暂无活跃 Worker 明细</div>`
  return list
    .map((worker) => {
      const state = WORKER_STATE_META[worker.state] || WORKER_STATE_META.working
      const owner = worker.ownerBotName && worker.ownerBotName !== participant.botName ? worker.ownerBotName : ''
      return `<div class="worker-row">
        <span class="dot dot--sm ${state.dot}${state.pulse ? ' tf-pulse' : ''}"></span>
        <span class="worker-row__title" title="${esc(worker.title || worker.dispatchId)}">${esc(worker.title || worker.agent || worker.dispatchId)}</span>
        <span class="worker-row__duration">${esc(formatDurationMs(worker.elapsedMs))}</span>
        ${owner ? `<span class="worker-row__owner">${esc(owner)}</span>` : ''}
        <button class="worker-view-btn" type="button" data-action="open-worker" data-dispatch-id="${esc(worker.dispatchId)}" data-card-id="${esc(card.cardId)}" data-owner-chat-id="${esc(worker.focusTarget && worker.focusTarget.chatId ? worker.focusTarget.chatId : participant.chatId || '')}" data-owner-bot-name="${esc(worker.ownerBotName || participant.botName || '')}" aria-label="查看 ${esc(worker.title || worker.dispatchId)} 的只读进展"><span>查看</span><span>↗</span></button>
      </div>`
    })
    .join('')
}

function botBranchHtml(card, participant) {
  const key = `${card.cardId}:${participant.chatId}`
  const expanded = state.expandedWorkers.has(key)
  const workers = participantDirectWorkers(card, participant)
  const count = participantDirectWorkerCount(card, participant)
  // Multilevel delegation: old snapshots omit `depth`, so a missing value renders as the first level;
  // anything past CAP_MOBILE collapses onto the deepest defined indent instead of drifting further.
  const depth = Math.min(participant.depth ?? 1, CAP_MOBILE)
  const depthClass = depth > 1 ? ` tf-m-depth-${depth}` : ''
  return `<div class="bot-branch${depthClass}" data-depth="${depth}">
    <div class="bot-row" data-action="open-bot-chat" data-card-id="${esc(card.cardId)}" data-chat-id="${esc(participant.chatId || '')}" data-bot-id="${esc(participant.botId || '')}" data-bot-name="${esc(participant.botName || '下游 Bot')}" role="button" tabindex="0">
      <div class="bot-row__main">
        ${avatarHtml(participant.avatar, participant.botName, 'tf-avatar--sm')}
        <span class="bot-row__name">${esc(participant.botName || '下游 Bot')}</span>
        ${cardStatusBadge(participant.status)}
      </div>
      <div class="bot-row__side">
        ${count > 0 ? `<span class="worker-pill">${count} 个 Worker</span>` : ''}
        <button class="bot-row__expand${expanded ? ' is-open' : ''}" type="button" data-action="toggle-workers" data-card-id="${esc(card.cardId)}" data-chat-id="${esc(participant.chatId || '')}" aria-expanded="${expanded ? 'true' : 'false'}" aria-label="展开 ${esc(participant.botName || '下游 Bot')} 的 Worker 清单">${icon('chevron-down', 14)}</button>
      </div>
    </div>
    ${expanded ? `<div class="worker-list">${workerRowsHtml(workers, card, participant)}</div>` : ''}
  </div>`
}

function renderBoardCard(card) {
  if (card.todo) return renderTodoCard(card)
  const participants = Array.isArray(card.participants) ? card.participants : []
  const lane = card.lane
  const activeBranches = activeParticipants(participants)
  const project = (card.projects || [])[0]
  const projectMore = (card.projects || []).length > 1 ? ` +${card.projects.length - 1}` : ''
  const time = waitLabel(card)
  const finishing = state.finishingCards.has(card.cardId)
  const archiving = state.archivingCards.has(card.cardId)

  let summaryHtml = ''
  if (activeBranches.length === 0) {
    const text = lane === 'needs_confirm' ? card.confirmSummary || card.activityText : card.activityText
    if (text) summaryHtml = `<div class="card-activity" title="${esc(text)}">${esc(text)}</div>`
  }
  const branchesHtml = activeBranches.map((participant) => botBranchHtml(card, participant)).join('')

  let actionsHtml = ''
  if (lane === 'needs_confirm') {
    actionsHtml = `<div class="card__actions">
      <button class="btn primary card-action" type="button" data-action="go-decision" data-card-id="${esc(card.cardId)}">去审阅</button>
      <button class="btn secondary card-action" type="button" data-action="finish-card" data-card-id="${esc(card.cardId)}" data-write="1"${writeDisabled()}${finishing ? ' disabled' : ''}>${finishing ? '预检中…' : '✓ 完成收尾'}</button>
    </div>`
  } else if (lane === 'done') {
    actionsHtml = `<div class="card__actions">
      <button class="btn secondary card-action" type="button" data-action="open-card" data-card-id="${esc(card.cardId)}">查看对话</button>
      <button class="btn secondary card-action" type="button" data-action="${card.archived ? 'unarchive-card' : 'archive-card'}" data-card-id="${esc(card.cardId)}" data-archived="${card.archived ? '1' : '0'}" data-write="1"${writeDisabled()}${archiving ? ' disabled' : ''}>${archiving ? '处理中…' : card.archived ? '取消归档' : '归档'}</button>
    </div>`
  } else {
    actionsHtml = `<div class="card__actions">
      <button class="btn secondary card-action" type="button" data-action="open-card" data-card-id="${esc(card.cardId)}">查看对话</button>
      <button class="btn secondary card-action" type="button" data-action="finish-card" data-card-id="${esc(card.cardId)}" data-write="1"${writeDisabled()}${finishing ? ' disabled' : ''}>${finishing ? '预检中…' : '✓ 完成收尾'}</button>
    </div>`
  }

  return `<article class="card card--${esc(lane)}${card.archived ? ' card--archived' : ''} card--clickable" data-card-id="${esc(card.cardId)}" data-action="open-card">
    <h2 class="card__title">${esc(card.title)} ${card.archived ? '<span class="status-chip">已归档</span>' : ''}</h2>
    <div class="card__meta">
      ${project ? `<span class="project-chip" title="${esc((card.projects || []).join(', '))}">${esc(project)}${esc(projectMore)}</span>` : ''}
      ${issueChipHtml(card.issueLink)}
      ${time ? `<span class="card__time${lane === 'needs_confirm' ? ' is-confirm' : ''}">${esc(time)}</span>` : ''}
    </div>
    ${branchesHtml}
    ${summaryHtml}
    ${cleanupStripHtml(card)}
    ${actionsHtml}
  </article>`
}

function renderBoard() {
  const root = document.getElementById('view-root')
  if (!root) return
  if (state.loading) {
    root.innerHTML = renderLoadingState()
    return
  }
  if (!state.snapshot) {
    root.innerHTML = state.disconnected ? renderDisconnectedState() : renderErrorState()
    return
  }
  const cards = cardsOfSnapshot()
  const counts = {}
  for (const lane of LANES) counts[lane] = 0
  for (const card of cards) {
    if (counts[card.lane] !== undefined) counts[card.lane] += 1
  }
  const tabs = LANES.map((lane) => {
    const active = lane === state.lane
    return `<button class="lane-tab${active ? ' is-active' : ''}" type="button" role="tab" aria-selected="${active}" data-action="lane" data-lane="${lane}"><span class="dot ${LANE_DOT[lane]}"></span><span>${esc(LANE_TITLES[lane])}</span><span class="lane-tab__count">${counts[lane]}</span></button>`
  }).join('')
  const laneCards = cards.filter((card) => card.lane === state.lane)
  const listHtml = laneCards.length > 0 ? laneCards.map(renderBoardCard).join('') : renderBoardEmpty(state.lane, cards.length > 0)
  root.innerHTML = `
    <nav class="lane-tabs-wrap" aria-label="泳道切换">
      <div class="lane-tabs" role="tablist">${tabs}</div>
    </nav>
    <div class="board-scroll tf-scroll" id="board-scroll">
      <div class="board-list">${listHtml}</div>
    </div>
    <button class="fab" type="button" data-action="new-todo" data-write="1"${writeDisabled()} aria-label="新建待办">${icon('plus', 16)}<span>新建待办</span></button>
  `
  const activeTab = root.querySelector('.lane-tab.is-active')
  if (activeTab && typeof activeTab.scrollIntoView === 'function') {
    activeTab.scrollIntoView({ block: 'nearest', inline: 'center' })
  }
}

/* ------------------------------------------------------------------ rendering: detail */

function createDetailState(card) {
  return {
    cardId: card.cardId,
    chatId: card.orchestratorChatId || '',
    downstreamOpen: true,
    followupText: '',
    sending: false,
    messages: { loading: false, loaded: false, error: null, data: null },
    messagesSeq: 0,
    expandedTools: new Set(),
    decision: {
      loading: false,
      loaded: false,
      error: null,
      data: null,
      selections: {},
      noteByItem: {},
      submitting: false,
      sent: false,
      waiting: false,
      sentAt: 0,
      timedOut: false,
      conflict: null,
      errorMessage: null,
      confirmedMessage: null,
      activeKey: null,
      activeItemNumber: null,
      activeItemVersion: null,
      activeDecisionId: null,
      lastPayload: null,
      pollTimer: null,
    },
    needsContext: {
      collapsed: false,
      timelineOpen: false,
      source: 'orchestrator',
      limit: 10,
      loading: false,
      loaded: false,
      error: null,
      data: null,
      seq: 0,
    },
    autoScrollPending: card.lane !== 'needs_confirm',
  }
}

function stopDecisionPoll() {
  if (state.detail && state.detail.decision && state.detail.decision.pollTimer) {
    clearInterval(state.detail.decision.pollTimer)
    state.detail.decision.pollTimer = null
  }
}

function decisionForms(card, dec) {
  const data = (dec && dec.data) || { items: [], storedDecisions: [] }
  const forms = []
  for (const item of data.items || []) {
    if (item && item.question && Array.isArray(item.question.decisions) && item.question.decisions.length > 0) {
      const rawNumber = Number(item.number)
      const rawVersion = Number(item.version)
      const decisionId =
        typeof item.decisionId === 'string' && item.decisionId.trim()
          ? item.decisionId.trim()
          : typeof item.question.decisionId === 'string' && item.question.decisionId.trim()
            ? item.question.decisionId.trim()
            : null
      forms.push({
        key: `item:${item.number}`,
        kind: 'item',
        itemNumber: Number.isFinite(rawNumber) ? rawNumber : item.number,
        itemVersion: Number.isFinite(rawVersion) ? rawVersion : item.version,
        decisionId,
        item,
        question: item.question,
      })
    }
  }
  if (forms.length === 0) {
    for (const stored of data.storedDecisions || []) {
      if (!stored || stored.status !== 'open' || !stored.decisionId) continue
      const decisionId = String(stored.decisionId)
      forms.push({
        key: `stored:${decisionId}`,
        kind: 'stored',
        itemNumber: null,
        itemVersion: null,
        decisionId,
        item: { number: null, title: stored.ask || '待确认', status: 'needs_you', version: 0 },
        question: {
          text: stored.ask || '待确认',
          gist: stored.context || '',
          decisions: [
            {
              question: stored.ask || '待确认',
              options: Array.isArray(stored.options) ? stored.options : [],
              multi: Boolean(stored.multi),
            },
          ],
        },
      })
    }
  }
  return forms
}

// Single source of truth for whether a card has a submittable decision form, regardless of lane.
// `decisionZoneHtml` renders option forms for any lane that has forms, so the sticky submit bar must
// follow exactly the same condition (a blocked card can still carry a needs_you item).
function hasDecisionForms(card) {
  const dec = state.detail && state.detail.decision
  if (!card || !dec) return false
  return decisionForms(card, dec).length > 0
}

function selectionKey(formKey, questionIndex) {
  return `${formKey}:${questionIndex}`
}

function formAttrs(form) {
  const attrs = [`data-form-key="${esc(form.key)}"`]
  if (form.itemNumber !== null && form.itemNumber !== undefined) attrs.push(`data-item-number="${esc(form.itemNumber)}"`)
  if (form.decisionId) attrs.push(`data-decision-id="${esc(form.decisionId)}"`)
  return attrs.join(' ')
}

function formDecisionItem(form) {
  return form.itemNumber !== null && form.itemNumber !== undefined ? form.itemNumber : form.decisionId || ''
}

function syncDecisionSelections(data) {
  const dec = state.detail.decision
  const forms = decisionForms(null, { data })
  for (const form of forms) {
    const decisions = (form.question && form.question.decisions) || []
    for (let qi = 0; qi < decisions.length; qi += 1) {
      const q = decisions[qi]
      const key = selectionKey(form.key, qi)
      if (dec.selections[key] !== undefined) continue
      const options = Array.isArray(q.options) ? q.options : []
      if (!q.multi) {
        const recommendedIndex = options.findIndex((opt) => opt && opt.recommended)
        dec.selections[key] = recommendedIndex >= 0 ? [recommendedIndex] : []
      } else {
        dec.selections[key] = []
      }
    }
  }
}

function renderDecisionForm(form, card, dec) {
  const item = form.item
  const question = form.question || {}
  const decisions = Array.isArray(question.decisions) ? question.decisions : []
  const isActive = dec.activeKey === form.key
  const anyBusy = dec.submitting || dec.waiting
  const locked = anyBusy || (dec.activeKey !== null && !isActive && (dec.waiting || dec.submitting))
  const note = dec.noteByItem[form.key] || ''
  const itemNumberAttr =
    form.itemNumber !== null && form.itemNumber !== undefined ? ` data-item-number="${esc(form.itemNumber)}"` : ''
  const decisionIdAttr = form.decisionId ? ` data-decision-id="${esc(form.decisionId)}"` : ''

  const questionsHtml = decisions
    .map((q, qi) => {
      const key = selectionKey(form.key, qi)
      const selected = dec.selections[key] || []
      const options = Array.isArray(q.options) ? q.options : []
      const multi = Boolean(q.multi)
      const showQuestionLabel = decisions.length > 1 || (q.question && q.question !== question.text && q.question !== item.title)
      const optionsHtml = options
        .map((opt, oi) => {
          const isSelected = selected.includes(oi)
          return `<button class="option-card${isSelected ? ' is-selected' : ''}${multi ? ' is-multi' : ''}" type="button" data-action="select-option" data-form-key="${esc(form.key)}"${itemNumberAttr}${decisionIdAttr} data-q="${qi}" data-opt="${oi}" data-multi="${multi ? '1' : '0'}" role="${multi ? 'checkbox' : 'radio'}" aria-checked="${isSelected ? 'true' : 'false'}"${locked ? ' disabled' : ''}>
            <span class="option-dot"></span>
            <span class="option-body">
              <span class="option-label-row"><span class="option-label">${esc(opt.label || '')}</span>${opt.recommended ? '<span class="recommend-badge">推荐</span>' : ''}</span>
              ${opt.detail ? `<span class="option-detail">${esc(opt.detail)}</span>` : ''}
            </span>
          </button>`
        })
        .join('')
      return `<div class="decision-question-block" data-q="${qi}">
        ${showQuestionLabel ? `<p class="decision-question">${esc(q.question || '请选择')}${multi ? '（可多选）' : ''}</p>` : multi ? '<p class="decision-question">可多选</p>' : ''}
        <div class="decision-options" role="${multi ? 'group' : 'radiogroup'}" aria-label="${esc(q.question || '选项')}">${optionsHtml}</div>
      </div>`
    })
    .join('')

  let statusHtml = ''
  if (isActive && dec.waiting) {
    statusHtml = `<div class="decision-banner is-waiting" role="status"><span class="tf-spin">${icon('refresh', 14)}</span><span>已发送，等待编排 Bot 确认同步</span></div>`
  } else if (isActive && dec.timedOut) {
    statusHtml = `<div class="decision-banner is-warning" role="alert">${icon('warning', 14)}<span>编排 Bot 尚未确认同步，可能仍在处理或消息未送达。</span></div>
      <div class="decision-actions">
        <button class="btn secondary" type="button" data-action="retry-decision" data-write="1" ${formAttrs(form)}${writeDisabled()}${dec.submitting ? ' disabled' : ''}>${dec.submitting ? '重试中…' : '重试'}</button>
        <button class="btn secondary" type="button" data-action="scroll-chat">查看对话</button>
      </div>`
  } else if (isActive && dec.conflict) {
    statusHtml = `<div class="decision-banner is-warning" role="alert">${icon('warning', 14)}<span>${esc(dec.conflict)}</span></div>
      <div class="decision-actions">
        <button class="btn secondary" type="button" data-action="refresh-decision">刷新决策</button>
      </div>`
  } else if (isActive && dec.errorMessage) {
    statusHtml = `<div class="decision-banner is-error" role="alert">${icon('warning', 14)}<span>${esc(dec.errorMessage)}</span></div>`
  }

  return `<section class="panel decision-panel decision-form" data-form-key="${esc(form.key)}" data-decision-item="${esc(formDecisionItem(form))}">
    <div class="decision-head">
      <span class="decision-label"><span class="dot dot--sm dot-confirm"></span><span>待你确认</span></span>
      <span class="decision-time">${esc(waitLabel(card))}</span>
    </div>
    <p class="decision-context-anchor">基于以上说明，请拍板：</p>
    <h2 class="decision-title">${esc(question.text || item.title || '待确认')}</h2>
    ${question.gist ? `<p class="decision-gist"${currentCoreSummary() ? ' hidden' : ''}>${esc(question.gist)}</p>` : ''}
    ${question.imageCount > 0 ? `<p class="decision-gist">含 ${question.imageCount} 张图片，请在电脑端查看原图。</p>` : ''}
    ${questionsHtml}
    <input class="decision-note" type="text" data-role="decision-note" data-form-key="${esc(form.key)}"${itemNumberAttr}${decisionIdAttr} placeholder="补充说明（可选）…" value="${esc(note)}" aria-label="补充说明"${locked ? ' disabled' : ''}>
    ${statusHtml}
  </section>`
}

function needsSpeakerAvatarHtml(speaker) {
  const name = (speaker && (speaker.name || speaker.label)) || '?'
  const initials = String(name).slice(0, 1) || '?'
  if (speaker && speaker.botId) {
    return avatarHtml(
      { kind: 'botAvatar', botId: speaker.botId, fallbackInitials: initials, fallbackTone: toneFor(name) },
      name,
      'tf-avatar--sm',
    )
  }
  return avatarHtml({ kind: 'initials', value: initials, tone: toneFor(name) }, name, 'tf-avatar--sm')
}

function needsSpeakerMetaHtml(speaker) {
  const roleTag = speaker && speaker.label ? `<span class="needs-role-tag">${esc(speaker.label)}</span>` : ''
  return `${needsSpeakerAvatarHtml(speaker)}<span class="needs-speaker-name">${esc((speaker && speaker.name) || '')}</span>${roleTag}`
}

function needsSourceTabsHtml(sourceBotName, source) {
  if (!sourceBotName) return ''
  return `<div class="segmented" role="tablist" aria-label="解释来源切换">
        <button class="segmented__btn${source === 'orchestrator' ? ' is-active' : ''}" type="button" role="tab" aria-selected="${source === 'orchestrator' ? 'true' : 'false'}" data-action="needs-source" data-source="orchestrator">核心说明与脉络</button>
        <button class="segmented__btn${source === 'downstream' ? ' is-active' : ''}" type="button" role="tab" aria-selected="${source === 'downstream' ? 'true' : 'false'}" data-action="needs-source" data-source="downstream" title="来源 Bot 原话（${esc(sourceBotName)}）">来源 Bot 原话（${esc(sourceBotName)}）</button>
      </div>`
}

function needsSourceChainHtml(exp) {
  const hops = needsSourceHops(exp)
  if (hops.length === 0) return ''
  const items = hops
    .map((hop) => {
      const model = needsHopModel(hop)
      return `<span class="needs-chain__hop">${needsSpeakerAvatarHtml(model)}<span class="needs-chain__name">${esc(model.name)}</span><span class="needs-chain__action">${esc(model.action)}</span></span>`
    })
    .join('<span class="needs-chain__arrow" aria-hidden="true">→</span>')
  return `<div class="needs-chain" aria-label="来源脉络">${items}</div>`
}

function needsCoreCardHtml(core, exp) {
  const speaker = core.speaker || needsSpeakerModel(null, exp)
  const time = speaker.timestamp ? `<span class="needs-core__time">${esc(speaker.timestamp)}</span>` : ''
  const head = core.coreEntry
    ? `<div class="needs-core__head">
      <div class="needs-core__speaker">${needsSpeakerMetaHtml(speaker)}${time}</div>
      <span class="needs-core__badge">最新 · 对应下方选项</span>
    </div>`
    : ''
  const body = core.bodyMarkdown
    ? `<div class="md-body needs-core__md">${renderMarkdown(core.bodyMarkdown)}</div>`
    : ''
  const summary = core.summaryMarkdown
    ? `<div class="md-body needs-core__summary">${renderMarkdown(core.summaryMarkdown)}</div>`
    : ''
  return `<article class="needs-core" aria-label="最新待拍板重点">${head}<div class="needs-core__body">${body}${summary}</div></article>`
}

function needsTimelineHtml(exp) {
  const items = needsTimelineModel(exp)
  const hasMore = Boolean(exp && exp.hasMore)
  if (items.length === 0 && !hasMore) return ''
  const more = hasMore
    ? `<button class="needs-context__more needs-timeline__more" type="button" data-action="needs-earlier">展开更早对话 ▾</button>`
    : ''
  if (items.length === 0) return `<section class="needs-timeline">${more}</section>`
  const open = Boolean(state.detail && state.detail.needsContext && state.detail.needsContext.timelineOpen)
  const rows = items
    .map((item) => {
      const time = item.timestamp ? `<span class="needs-timeline__time">${esc(item.timestamp)}</span>` : ''
      const roleTag = item.label ? `<span class="needs-role-tag">${esc(item.label)}</span>` : ''
      return `<div class="needs-timeline__item is-${item.role}">
        <div class="needs-timeline__row">
          <div class="needs-timeline__who">
            <span class="needs-timeline__index">#${item.index + 1}</span>
            ${needsSpeakerAvatarHtml(item)}
            <span class="needs-speaker-name">${esc(item.name)}</span>
            ${roleTag}
          </div>
          ${time}
        </div>
        <div class="md-body needs-timeline__md">${renderMarkdown((item.entry && item.entry.markdown) || '')}</div>
      </div>`
    })
    .join('')
  return `<section class="needs-timeline">
    <button class="needs-timeline__toggle" type="button" data-action="toggle-needs-timeline" aria-expanded="${open ? 'true' : 'false'}">
      <span>前序对话脉络（${items.length} 条）▾</span>
      <span class="needs-timeline__state">${open ? '展开中' : '已折叠'}</span>
    </button>
    <div class="needs-timeline__list"${open ? '' : ' hidden'}>${rows}${more}</div>
  </section>`
}

function currentCoreSummary() {
  const nc = state.detail && state.detail.needsContext
  const exp = nc && nc.data && nc.data.explanation
  return Boolean(exp && typeof exp.coreSummary === 'string' && exp.coreSummary.trim())
}

function syncCoreSummaryGist() {
  const gist = document.querySelector('.decision-form .decision-gist')
  if (gist) gist.hidden = currentCoreSummary()
}

function needsContextEntriesHtml(data) {
  const exp = data && data.explanation
  if (!exp) return `<div class="empty-inline">暂无选项前说明</div>`
  const entries = Array.isArray(exp.entries) ? exp.entries : []
  if (entries.length === 0) {
    if (exp.fallbackContext) return `<div class="md-body needs-context__md">${renderMarkdown(exp.fallbackContext)}</div>`
    return `<div class="empty-inline">暂无选项前说明</div>`
  }
  return entries
    .map((entry) => {
      const role = entry && entry.role === 'user' ? 'user' : 'assistant'
      const timestamp = entry && entry.timestamp ? `<span class="needs-context__time">${esc(entry.timestamp)}</span>` : ''
      return `<div class="needs-context__entry is-${role}">${timestamp}<div class="md-body needs-context__md">${renderMarkdown((entry && entry.markdown) || '')}</div></div>`
    })
    .join('')
}

function needsContextHtml(card) {
  const nc = state.detail && state.detail.needsContext
  if (!nc) return ''
  const relevant =
    card.lane === 'needs_confirm' ||
    Boolean(card.confirmSummary) ||
    (card.participants || []).some((participant) => participant && participant.status === 'needs_you') ||
    nc.loading ||
    nc.loaded
  if (!relevant) return ''
  const data = nc.data
  const exp = data && data.explanation
  const needsYouParticipant = (card.participants || []).find((participant) => participant && participant.status === 'needs_you')
  const sourceBotName = (exp && exp.sourceBotName) || (data && data.downstreamBotName) || (needsYouParticipant && needsYouParticipant.botName) || ''
  const source = nc.source === 'downstream' ? 'downstream' : 'orchestrator'
  const tabs = needsSourceTabsHtml(sourceBotName, source)
  const legacyPanel = (content) => `<section class="panel needs-context">
    <button class="panel__head needs-context__head" type="button" data-action="toggle-needs-context" aria-expanded="${nc.collapsed ? 'false' : 'true'}">
      <span>选项前 Bot 说明</span>
      <span class="needs-context__toggle">${nc.collapsed ? '展开 ▾' : '收起 ▴'}</span>
    </button>
    <div class="needs-context__body"${nc.collapsed ? ' hidden' : ''}>${tabs}${content}</div>
  </section>`

  if (nc.loading && !nc.loaded) {
    return legacyPanel(`<div class="state-inline">${icon('refresh', 16, 'tf-spin')} 正在读取选项前说明…</div>`)
  }
  if (nc.error) {
    return legacyPanel(
      `<div class="state-inline is-error">${icon('warning', 14)} 读取选项前说明失败：${esc(nc.error)}</div><button class="btn secondary" type="button" data-action="needs-retry">重试</button>`,
    )
  }
  if (!data) {
    return legacyPanel(`<div class="state-inline">暂无选项前说明</div>`)
  }
  if (isNeedsStructured(exp)) {
    const core = needsCoreModel(exp)
    const chainHtml = needsSourceChainHtml(exp)
    if (core.bodyMarkdown || core.summaryMarkdown || chainHtml) {
      const strip =
        chainHtml || tabs
          ? `<section class="needs-source">${chainHtml}${tabs ? `<div class="needs-source__tabs">${tabs}</div>` : ''}</section>`
          : ''
      const coreHtml = core.bodyMarkdown || core.summaryMarkdown ? needsCoreCardHtml(core, exp) : ''
      const timelineHtml = needsTimelineHtml(exp)
      return `<div class="needs-flow">${strip}${coreHtml}${timelineHtml}</div>`
    }
  }
  const more = exp && exp.hasMore ? `<button class="needs-context__more" type="button" data-action="needs-earlier">展开更早对话 ▾</button>` : ''
  return legacyPanel(`${needsContextEntriesHtml(data)}${more}`)
}

function renderNeedsContext() {
  const zone = document.getElementById('needs-context-zone')
  if (!zone) return
  const card = findCard(state.openCardId)
  if (!card) {
    zone.innerHTML = ''
    return
  }
  zone.innerHTML = needsContextHtml(card)
  hydrateAvatarImages(zone)
  syncCoreSummaryGist()
}

function decisionZoneHtml(card) {
  const dec = state.detail && state.detail.decision
  if (!dec) return ''
  if (dec.loading && !dec.loaded) {
    return `<section class="panel decision-panel"><div class="state-inline">${icon('refresh', 16, 'tf-spin')} 正在读取待确认问题…</div></section>`
  }
  if (dec.error && !dec.loaded) {
    return `<section class="panel decision-panel"><div class="state-inline is-error">${icon('warning', 14)} 读取待确认问题失败：${esc(dec.error)}</div><button class="btn secondary" type="button" data-action="refresh-decision">重试</button></section>`
  }
  const forms = decisionForms(card, dec)
  const confirmedBanner = dec.confirmedMessage
    ? `<section class="panel decision-panel is-confirmed"><div class="decision-banner is-success" role="status">${icon('check-circle', 16)}<span>${esc(dec.confirmedMessage)}</span></div></section>`
    : ''
  if (forms.length === 0) {
    if (confirmedBanner) return confirmedBanner
    if (card.lane === 'needs_confirm' && dec.loaded) {
      return `<section class="panel decision-panel"><div class="state-inline">当前没有待拍板的结构化问题，请在下方对话中回复。</div></section>`
    }
    return ''
  }
  const activeIndex = Math.max(0, forms.findIndex((form) => form.key === dec.activeKey))
  const activeForm = forms[activeIndex] || forms[0]
  dec.activeKey = activeForm.key
  const switcher =
    forms.length > 1
      ? `<div class="decision-switcher" role="group" aria-label="待拍板项切换">
          <button class="decision-switcher__btn" type="button" data-action="decision-prev" aria-label="上一条待拍板">‹</button>
          <span class="decision-switcher__count">${activeIndex + 1} / ${forms.length}</span>
          <button class="decision-switcher__btn" type="button" data-action="decision-next" aria-label="下一条待拍板">›</button>
        </div>`
      : ''
  return confirmedBanner + switcher + renderDecisionForm(activeForm, card, dec)
}

function switchDecisionForm(step) {
  if (!state.detail || !state.detail.decision) return
  const card = findCard(state.openCardId)
  if (!card) return
  const dec = state.detail.decision
  const forms = decisionForms(card, dec)
  if (forms.length < 2) return
  const current = Math.max(0, forms.findIndex((form) => form.key === dec.activeKey))
  const next = (current + step + forms.length) % forms.length
  dec.activeKey = forms[next].key
  renderDecisionZone()
  void loadNeedsContext()
}

function renderDecisionZone() {
  const zone = document.getElementById('decision-zone')
  if (!zone) return
  const card = findCard(state.openCardId)
  if (!card) return
  zone.innerHTML = decisionZoneHtml(card)
  renderFooter()
}

function formatMessageText(text) {
  return renderMarkdown(text)
}

function messageEntriesHtml(messages, options = {}) {
  if (!messages) return `<div class="state-inline">正在等待对话数据…</div>`
  const keyPrefix = options.keyPrefix || 'chat'
  const expandedTools = options.expandedTools || new Set()
  const retryAction = options.retryAction || 'refresh-messages'
  if (messages.loading && !messages.loaded) {
    return `<div class="state-inline">${icon('refresh', 16, 'tf-spin')} 正在加载最近对话…</div>`
  }
  if (messages.error) {
    return `<div class="state-inline is-error">${icon('warning', 14)} 加载对话失败：${esc(messages.error)}</div><button class="btn secondary" type="button" data-action="${esc(retryAction)}">重试</button>`
  }
  const data = messages.data
  if (!data) return `<div class="state-inline">正在等待对话数据…</div>`
  const entries = Array.isArray(data.entries) ? data.entries : []
  const closedBanner = data.closed
    ? `<div class="chat-closed-banner" role="status">${icon('warning', 14)}<span>该会话已关闭，仅支持查看历史</span></div>`
    : ''
  if (entries.length === 0) {
    return `${closedBanner}<div class="empty-inline">暂无对话记录</div>`
  }
  const limitedHtml = data.limited ? `<div class="chat-limited">仅展示最近 ${entries.length} 条消息</div>` : ''
  const rows = entries
    .map((entry, index) => {
      if (!entry || !entry.kind) return ''
      if (entry.kind === 'message') {
        const role = entry.role === 'user' ? 'user' : entry.role === 'system' ? 'system' : 'assistant'
        return `<div class="chat-row is-${role}"><div class="chat-bubble is-${role}">${formatMessageText(entry.text || '')}</div></div>`
      }
      if (entry.kind === 'tools') {
        const key = `${keyPrefix}:tools:${index}`
        const expanded = expandedTools.has(key)
        const tools = Array.isArray(entry.tools) ? entry.tools : []
        const allDone = tools.length === 0 || tools.every((tool) => ['done', 'completed', 'success', 'succeeded'].includes(String(tool.state || '').toLowerCase()))
        const label = `✓ 已调用 ${entry.count ?? tools.length} 项工具 · ${allDone ? '全部完成' : '部分进行中'}`
        return `<div class="chat-row is-assistant"><div class="chat-tools">
          <button class="tool-pill" type="button" data-action="toggle-tools" data-tool-key="${esc(key)}" aria-expanded="${expanded ? 'true' : 'false'}"><span>${esc(label)}</span><span>${expanded ? '▾' : '▸'}</span></button>
          <div class="tool-list"${expanded ? '' : ' hidden'}>${tools
            .map((tool) => `<div class="tool-item"><span>${esc(tool.name || 'tool')}</span><span>${esc(tool.state || '')}</span></div>`)
            .join('')}</div>
        </div></div>`
      }
      if (entry.kind === 'approval' || entry.kind === 'question') {
        return `<div class="chat-row is-assistant"><div class="chat-bubble is-notice">${icon('warning', 14)}<span>${esc(entry.text || '')}${entry.pending ? '（待处理）' : ''}</span></div></div>`
      }
      return ''
    })
    .join('')
  return `${limitedHtml}${closedBanner}${rows}`
}

function chatListHtml() {
  const detail = state.detail
  if (!detail) return ''
  return messageEntriesHtml(detail.messages, { keyPrefix: detail.cardId, expandedTools: detail.expandedTools, retryAction: 'refresh-messages' })
}

function renderChatSection() {
  const list = document.getElementById('chat-list')
  if (!list) return
  list.innerHTML = chatListHtml()
  updateFooterState()
}

function scrollDetailToBottom() {
  const scroller = document.getElementById('detail-scroll')
  if (scroller) scroller.scrollTop = scroller.scrollHeight
  if (state.detail) state.detail.autoScrollPending = false
}

function renderDetailMain({ preserveScroll = true } = {}) {
  const root = document.getElementById('view-root')
  if (!root) return
  const card = findCard(state.openCardId)
  if (!card) {
    root.innerHTML = `<div class="state-panel">
      <span class="state-panel__icon">${icon('warning', 20)}</span>
      <h2 class="state-panel__title">任务不存在或已被删除</h2>
      <p class="state-panel__hint">返回看板查看最新任务。</p>
      <button class="btn primary" type="button" data-action="back">返回看板</button>
    </div>`
    return
  }
  const detail = state.detail
  const participants = Array.isArray(card.participants) ? card.participants : []
  const project = (card.projects || [])[0]
  const downstreamRows =
    participants.length > 0
      ? participants
          .map((p) => {
            const status = String(p.status || 'idle')
            const tone =
              status === 'working'
                ? 'is-working'
                : status === 'needs_you'
                  ? 'is-confirm'
                  : status === 'blocked' || status === 'failed'
                    ? 'is-blocked'
                    : status === 'done'
                      ? 'is-done'
                      : ''
            const dotClass =
              status === 'working'
                ? 'dot-working'
                : status === 'needs_you'
                  ? 'dot-confirm'
                  : status === 'blocked' || status === 'failed'
                    ? 'dot-blocked'
                    : status === 'done'
                      ? 'dot-success'
                      : 'dot-idle'
            const directCount = participantDirectWorkerCount(card, p)
            const statusText = `${FLOW_STATUS_LABEL[status] || status}${directCount > 0 ? ` · ${directCount} Worker` : ''}`
            return `<div class="downstream-item" data-action="open-bot-chat" data-card-id="${esc(card.cardId)}" data-chat-id="${esc(p.chatId || '')}" data-bot-id="${esc(p.botId || '')}" data-bot-name="${esc(p.botName || '下游 Bot')}" role="button" tabindex="0" title="${esc(p.activityText || '')}">
              <div class="downstream-item__main">
                <span class="dot dot--sm ${dotClass}"></span>
                ${avatarHtml(p.avatar, p.botName, 'tf-avatar--sm')}
                <span class="downstream-item__name">${esc(p.botName || '下游 Bot')}</span>
              </div>
              <span class="downstream-item__status ${tone}">${esc(statusText)}</span>
              <span class="downstream-item__go">${icon('chevron-right', 14)}</span>
            </div>`
          })
          .join('')
      : `<div class="empty-inline">暂无下游 Bot</div>`

  const metaHtml = `<div class="card__meta">
    ${project ? `<span class="project-chip" title="${esc((card.projects || []).join(', '))}">${esc(project)}</span>` : ''}
    ${issueChipHtml(card.issueLink)}
    ${card.lane === 'done' && card.archived ? '<span class="status-chip">已归档</span>' : ''}
    <span class="card__time${card.lane === 'needs_confirm' ? ' is-confirm' : ''}">${esc(waitLabel(card))}</span>
  </div>`

  const html = `<div class="detail-scroll tf-scroll${hasDecisionForms(card) ? ' has-decision' : ''}" id="detail-scroll">
    <p class="detail-title-text">${esc(card.title)}</p>
    ${metaHtml}
    ${cleanupStripHtml(card)}
    <section class="panel">
      <button class="panel__head" type="button" data-action="toggle-downstream" aria-expanded="${detail.downstreamOpen ? 'true' : 'false'}">
        <span>关联下游 (${participants.length})</span>
        ${icon('chevron-right', 15)}
      </button>
      <div class="downstream-list" id="downstream-list"${detail.downstreamOpen ? '' : ' hidden'}>${downstreamRows}</div>
    </section>
    <div id="needs-context-zone">${needsContextHtml(card)}</div>
    <div id="decision-zone">${decisionZoneHtml(card)}</div>
    <section class="chat-section" id="chat-section">
      <div class="chat-head"><h3>最近对话</h3></div>
      <div id="chat-list" class="chat-list">${chatListHtml()}</div>
    </section>
    ${
      card.lane === 'done'
        ? `<div class="detail-actions"><button class="btn secondary" type="button" data-action="${card.archived ? 'unarchive-card' : 'archive-card'}" data-card-id="${esc(card.cardId)}" data-archived="${card.archived ? '1' : '0'}" data-write="1"${writeDisabled()}${state.archivingCards.has(card.cardId) ? ' disabled' : ''}>${state.archivingCards.has(card.cardId) ? '处理中…' : card.archived ? '取消归档' : '归档此任务'}</button><button class="btn secondary" type="button" data-action="back">返回看板</button></div>`
        : `<div class="detail-actions"><button class="btn secondary" type="button" data-action="finish-card" data-card-id="${esc(card.cardId)}" data-write="1"${writeDisabled()}${state.finishingCards.has(card.cardId) ? ' disabled' : ''}>${state.finishingCards.has(card.cardId) ? '预检中…' : '✓ 完成收尾'}</button><button class="btn secondary" type="button" data-action="back">返回看板</button></div>`
    }
  </div>`

  const previous = preserveScroll ? document.getElementById('detail-scroll') : null
  const previousScroll = previous ? previous.scrollTop : 0
  root.innerHTML = html
  const next = document.getElementById('detail-scroll')
  if (next) {
    if (detail.autoScrollPending) next.scrollTop = next.scrollHeight
    else next.scrollTop = previousScroll
  }
  detail.autoScrollPending = false
}

function renderFooter() {
  const footer = document.getElementById('detail-footer')
  if (!footer) return
  if (state.view === 'detail') {
    const card = findCard(state.openCardId)
    const detail = state.detail
    const dec = detail && detail.decision
    const decisionScroller = document.getElementById('detail-scroll')
    if (hasDecisionForms(card)) {
      const forms = decisionForms(card, dec)
      const activeForm = forms.find((form) => form.key === dec.activeKey) || forms[0]
      const disabled = dec.submitting || dec.waiting || dec.conflict || state.disconnected
      const signature = `decision:${card.cardId}:${activeForm.key}:${dec.submitting ? '1' : '0'}:${dec.waiting ? '1' : '0'}:${dec.conflict ? '1' : '0'}:${state.disconnected ? '1' : '0'}`
      if (decisionScroller) decisionScroller.classList.add('has-decision')
      footer.hidden = false
      if (footer.dataset.signature === signature && footer.querySelector('.decision-submit')) {
        return
      }
      footer.dataset.signature = signature
      footer.innerHTML = `<div class="decision-footer">
        <button class="btn primary decision-submit" type="button" data-action="submit-decision" data-write="1" ${formAttrs(activeForm)}${disabled ? ' disabled' : ''}>${dec.submitting ? '提交中…' : '确认提交'}</button>
      </div>`
      return
    }
    if (decisionScroller) decisionScroller.classList.remove('has-decision')
    const chatId = detail ? detail.chatId : card ? card.orchestratorChatId : ''
    if (!card || !chatId) {
      footer.hidden = true
      footer.innerHTML = ''
      footer.dataset.signature = ''
      return
    }
    const signature = `detail:${card.cardId}:${chatId}`
    if (footer.dataset.signature === signature && footer.innerHTML) {
      updateFooterState()
      return
    }
    footer.hidden = false
    footer.dataset.signature = signature
    footer.innerHTML = `<form class="followup-form" id="followup-form" autocomplete="off">
      <input class="followup-input" id="followup-input" type="text" placeholder="给编排助手发追问或指令…" value="${esc(state.detail.followupText || '')}" aria-label="给编排助手发追问或指令">
      <button class="followup-send" type="submit" data-write="1">发送</button>
    </form>`
    updateFooterState()
    return
  }
  if (state.view === 'chat' && state.chat && state.chat.chatId) {
    const chat = state.chat
    const signature = `chat:${chat.chatId}`
    if (footer.dataset.signature === signature && footer.querySelector('#followup-form')) {
      updateFooterState()
      return
    }
    footer.hidden = false
    footer.dataset.signature = signature
    footer.innerHTML = `<form class="followup-form" id="followup-form" autocomplete="off">
      <input class="followup-input" id="followup-input" type="text" placeholder="给 ${esc(chat.botName || '下游 Bot')} 发追问…" value="${esc(chat.followupText || '')}" aria-label="给 ${esc(chat.botName || '下游 Bot')} 发追问">
      <button class="followup-send" type="submit" data-write="1">发送</button>
    </form>`
    updateFooterState()
    return
  }
  if (state.view === 'worker' && state.worker) {
    const worker = state.worker
    const signature = `worker:${worker.dispatchId}:${worker.ownerChatId}:${worker.ownerBotName}`
    if (footer.dataset.signature !== signature || !footer.querySelector('.worker-jump')) {
      footer.hidden = false
      footer.dataset.signature = signature
      const owner = worker.ownerBotName ? `（${worker.ownerBotName}）` : ''
      footer.innerHTML = `<div class="worker-footer">
        <button class="worker-jump" type="button" data-action="worker-jump"${worker.ownerChatId ? '' : ' disabled'}>
          <span>前往所属 Bot 对话${esc(owner)}</span><span aria-hidden="true">↗</span>
        </button>
      </div>`
    }
    return
  }
  footer.hidden = true
  footer.innerHTML = ''
  footer.dataset.signature = ''
}

function updateFooterState() {
  const form = document.getElementById('followup-form')
  if (!form) return
  const input = document.getElementById('followup-input')
  const button = form.querySelector('.followup-send')
  const holder = state.view === 'chat' ? state.chat : state.view === 'detail' ? state.detail : null
  if (!holder) return
  const closed = Boolean(holder.messages && holder.messages.data && holder.messages.data.closed)
  const disabled = state.disconnected || closed || Boolean(holder.sending)
  const name = state.view === 'chat' ? (state.chat.botName || '下游 Bot') : '编排助手'
  if (input) {
    input.disabled = disabled
    input.placeholder = closed
      ? '该会话已关闭，仅支持查看历史'
      : state.view === 'chat'
        ? `给 ${name} 发追问…`
        : `给 ${name} 发追问或指令…`
  }
  if (button) {
    button.disabled = disabled
    button.textContent = holder.sending ? '发送中…' : '发送'
  }
}

/* ------------------------------------------------------------------ rendering: bot chat & worker */

function sessionSwitcherHtml(card, current) {
  if (!card) return ''
  const model = sessionSwitcherModel(card, current && current.kind === 'worker' ? current : null)
  if (model.length === 0) return ''
  const pills = model
    .map((item) => {
      const active = Boolean(
        current && item.kind === current.kind && (item.kind === 'worker' ? item.dispatchId === current.dispatchId : item.chatId === current.chatId),
      )
      if (item.kind === 'worker') {
        return `<button class="session-pill${active ? ' is-active' : ''}" type="button" data-action="open-worker" data-card-id="${esc(card.cardId)}" data-dispatch-id="${esc(item.dispatchId)}" data-owner-chat-id="${esc(item.chatId)}" data-owner-bot-name="${esc(item.botName)}" data-title="${esc(item.label)}"><span class="dot dot--sm dot-working tf-pulse"></span><span>${esc(item.label)}</span></button>`
      }
      return `<button class="session-pill${active ? ' is-active' : ''}" type="button" data-action="open-bot-chat" data-card-id="${esc(card.cardId)}" data-chat-id="${esc(item.chatId)}" data-bot-id="${esc(item.botId || '')}" data-bot-name="${esc(item.botName)}">${item.kind === 'bot' && item.avatar ? avatarHtml(item.avatar, item.botName, 'tf-avatar--xs') : ''}<span>${esc(item.label)}</span></button>`
    })
    .join('')
  return `<nav class="session-switcher" aria-label="会话切换">${pills}</nav>`
}

function renderChatView() {
  const root = document.getElementById('view-root')
  if (!root) return
  const chat = state.chat
  if (!chat) {
    root.innerHTML = `<div class="state-panel"><span class="state-panel__icon">${icon('warning', 20)}</span><h2 class="state-panel__title">对话不存在</h2><button class="btn primary" type="button" data-action="back">返回看板</button></div>`
    return
  }
  const card = findCard(chat.cardId)
  const switcher = sessionSwitcherHtml(card, { kind: 'bot', chatId: chat.chatId })
  root.innerHTML = `<div class="chat-page tf-scroll" id="chat-scroll">
    ${switcher}
    <div class="chat-page__head">
      <span class="chat-page__bot">${esc(chat.botName || '下游 Bot')}</span>
      ${chat.title ? `<span class="chat-page__title" title="${esc(chat.title)}">${esc(chat.title)}</span>` : ''}
    </div>
    <div class="chat-list" id="chat-list">${messageEntriesHtml(chat.messages, { keyPrefix: chat.chatId, expandedTools: chat.expandedTools, retryAction: 'chat-refresh' })}</div>
  </div>`
  const scroller = document.getElementById('chat-scroll')
  hydrateAvatarImages(root)
  if (scroller && chat.autoScrollPending) scroller.scrollTop = scroller.scrollHeight
  chat.autoScrollPending = false
  updateFooterState()
}

function renderChatMessages() {
  const list = document.getElementById('chat-list')
  if (!list || !state.chat) return
  list.innerHTML = messageEntriesHtml(state.chat.messages, { keyPrefix: state.chat.chatId, expandedTools: state.chat.expandedTools, retryAction: 'chat-refresh' })
  updateFooterState()
}

function workerStatusText(worker) {
  const data = worker && worker.data
  if (!data || !data.status) return ''
  const status = data.status
  const stateLabel = WORKER_STATE_META[status.state] ? WORKER_STATE_META[status.state].label : status.state || ''
  const elapsed = status.elapsedMs !== undefined && status.elapsedMs !== null ? `已运行 ${formatDurationMs(status.elapsedMs)}` : ''
  const bits = [stateLabel, elapsed].filter(Boolean)
  return bits.join(' · ')
}

function workerEntriesHtml(worker) {
  const data = worker && worker.data
  const entries = data && Array.isArray(data.entries) ? data.entries : []
  if (entries.length === 0) return `<div class="worker-empty">暂无进展输出</div>`
  return entries
    .map((entry) => {
      if (!entry || !entry.kind) return ''
      const timeText = formatWorkerTime(entry.timestamp)
      const stamp = timeText ? `<span class="worker-entry__time">${esc(timeText)}</span>` : ''
      if (entry.kind === 'tool') {
        const isError = entry.isError === true
        const errorTag = isError ? `<span class="worker-entry__error-tag">错误</span>` : ''
        return `<div class="worker-entry worker-entry--tool${isError ? ' is-error' : ''}">${stamp}${errorTag}<code class="worker-entry__code">${esc(entry.label || entry.text || (isError ? '工具执行失败' : '工具调用'))}</code></div>`
      }
      const role = entry.role === 'user' ? 'user' : entry.role === 'system' ? 'system' : 'assistant'
      return `<div class="worker-entry worker-entry--${role}">${stamp}<div class="md-body worker-entry__md">${renderMarkdown(entry.text || '')}</div></div>`
    })
    .join('')
}

function renderWorkerView() {
  const root = document.getElementById('view-root')
  if (!root) return
  const worker = state.worker
  if (!worker) {
    root.innerHTML = `<div class="state-panel"><span class="state-panel__icon">${icon('warning', 20)}</span><h2 class="state-panel__title">Worker 进展不存在</h2><button class="btn primary" type="button" data-action="back">返回看板</button></div>`
    return
  }
  const card = findCard(worker.cardId)
  const switcher = sessionSwitcherHtml(card, {
    kind: 'worker',
    dispatchId: worker.dispatchId,
    ownerChatId: worker.ownerChatId,
    ownerBotName: worker.ownerBotName,
    title: worker.title,
  })
  const viewState = transcriptViewState(worker)
  let bodyHtml = ''
  if (viewState === 'loading') {
    bodyHtml = `<div class="state-inline">${icon('refresh', 16, 'tf-spin')} 正在读取 Worker 进展…</div>`
  } else if (viewState === 'error') {
    bodyHtml = `<div class="state-panel worker-error"><span class="state-panel__icon">${icon('warning', 20)}</span><h2 class="state-panel__title">读取 Worker 进展失败</h2><p class="state-panel__hint">${esc(worker.error || '无法读取该 Worker 的只读进展')}</p><button class="btn primary" type="button" data-action="worker-retry">重试</button></div>`
  } else if (viewState === 'empty') {
    bodyHtml = `<div class="worker-empty">暂无进展输出</div>`
  } else {
    const truncated = worker.data && worker.data.truncated
    const more =
      truncated && Number(worker.limit) < 100
        ? `<button class="worker-more" type="button" data-action="worker-more">仅显示最近 ${Array.isArray(worker.data.entries) ? worker.data.entries.length : 0} 条，加载更多</button>`
        : truncated
          ? `<div class="worker-truncated">已达展开上限，仅显示最近部分进展</div>`
          : ''
    bodyHtml = `<div class="worker-timeline">${workerEntriesHtml(worker)}</div>${more}`
  }
  root.innerHTML = `<div class="worker-page tf-scroll" id="worker-scroll">
    ${switcher}
    <div class="worker-banner">${icon('lock', 14)}<span>Worker 实时进展（只读）</span><span class="worker-banner__meta">${esc(workerStatusText(worker) || '等待同步')}</span></div>
    ${bodyHtml}
  </div>`
  hydrateAvatarImages(root)
}

/* ------------------------------------------------------------------ rendering: drawers */

function renderDrawer() {
  const root = document.getElementById('drawer-root')
  if (!root) return
  if (state.issues.open) {
    renderIssuesDrawerShell(root)
    return
  }
  if (state.watchdog.open) {
    renderWatchdogDrawer(root)
    return
  }
  root.innerHTML = ''
}

function collectIssueLabels(rows) {
  const seen = new Set()
  const labels = []
  for (const row of rows || []) {
    for (const label of row.labels || []) {
      const value = String(label || '').trim()
      if (!value || seen.has(value)) continue
      seen.add(value)
      labels.push(value)
      if (labels.length >= 8) return labels
    }
  }
  return labels
}

function filteredIssues() {
  const issues = state.issues
  const needle = issues.query.trim().toLowerCase()
  const label = issues.selectedLabel.trim()
  const repo = issues.selectedRepo
  return (issues.issues || []).filter((row) => {
    if (repo && repo !== 'all' && String(row.repo || '').toLowerCase() !== repo.toLowerCase()) return false
    if (label && !(row.labels || []).some((entry) => entry === label)) return false
    if (needle) {
      const haystack = `${row.repo}#${row.number} ${row.title} ${row.author} ${(row.labels || []).join(' ')}`.toLowerCase()
      if (!haystack.includes(needle)) return false
    }
    return true
  })
}

function issueLabelTone(label) {
  const value = String(label || '').trim().toLowerCase()
  if (value === 'bug' || value === 'critical' || value === 'security') return 'danger'
  if (value === 'ready-for-agent' || value === 'ready' || value.startsWith('priority')) return 'accent'
  return 'neutral'
}

function botSelectOptions(selected) {
  const orchestrator = orchestratorName().toLowerCase()
  const bots = (state.snapshot && state.snapshot.bots) || []
  const options = ['<option value="">指定首轮 Bot（自动路由）</option>']
  for (const bot of bots) {
    if (!bot || !bot.name) continue
    if (String(bot.id || '').toLowerCase() === orchestrator || String(bot.name || '').toLowerCase() === orchestrator) continue
    options.push(`<option value="${esc(bot.name)}"${bot.name === selected ? ' selected' : ''}>${esc(bot.name)}</option>`)
  }
  return options.join('')
}

function renderIssuesDrawerShell(root) {
  const issues = state.issues
  const signature = `issues:${issues.loaded ? '1' : '0'}:${issues.repos.join(',')}`
  if (root.dataset.signature === signature && root.querySelector('.issues-drawer')) {
    renderIssuesRepoSelect()
    renderIssuesTags()
    renderIssuesList()
    return
  }
  root.dataset.signature = signature
  root.innerHTML = `<div class="drawer-backdrop" data-role="issues-backdrop">
    <section class="drawer issues-drawer" role="dialog" aria-modal="true" aria-labelledby="issues-title" tabindex="-1">
      <header class="drawer-head">
        <div class="drawer-title-row"><h2 id="issues-title">GitHub Issues</h2><span class="count-chip" id="issues-count">0</span></div>
        <div class="drawer-head-actions">
          <button class="icon-btn" type="button" data-action="issues-refresh" aria-label="刷新 Issues" title="刷新 Issues">${icon('refresh', 16)}</button>
          <button class="icon-btn" type="button" data-action="issues-close" aria-label="关闭" title="关闭">${icon('close', 18)}</button>
        </div>
      </header>
      <div class="issues-filters">
        <div class="issues-filter-row">
          <div class="select-wrap"><select id="issues-repo" data-role="issues-repo" aria-label="按仓库筛选"></select>${icon('chevron-down', 13, 'select-chevron')}</div>
          <div class="search-wrap">${icon('search', 14, 'search-icon')}<input id="issues-search" data-role="issues-search" type="search" placeholder="搜索 Issue 标题或编号…" aria-label="搜索 Issue 标题或编号" autocomplete="off" value="${esc(issues.query)}"></div>
        </div>
        <div class="issues-tags" id="issues-tags"></div>
      </div>
      <div class="drawer-body tf-scroll">
        <div id="issues-banner"></div>
        <div id="issues-list" class="issues-list"></div>
      </div>
    </section>
  </div>`
  renderIssuesRepoSelect()
  renderIssuesTags()
  renderIssuesList()
  const panel = root.querySelector('.issues-drawer')
  if (panel) panel.focus()
}

function renderIssuesRepoSelect() {
  const select = document.getElementById('issues-repo')
  if (!select) return
  const issues = state.issues
  const repos = Array.isArray(issues.repos) ? issues.repos : []
  select.innerHTML = [
    `<option value="all"${issues.selectedRepo === 'all' ? ' selected' : ''}>全部仓库</option>`,
    ...repos.map((repo) => `<option value="${esc(repo)}"${issues.selectedRepo.toLowerCase() === repo.toLowerCase() ? ' selected' : ''}>${esc(repo)}</option>`),
  ].join('')
  select.value =
    issues.selectedRepo === 'all'
      ? 'all'
      : (repos.find((repo) => repo.toLowerCase() === issues.selectedRepo.toLowerCase()) || 'all')
}

function renderIssuesTags() {
  const bar = document.getElementById('issues-tags')
  if (!bar) return
  const labels = collectIssueLabels(state.issues.issues)
  if (state.issues.selectedLabel && !labels.includes(state.issues.selectedLabel)) state.issues.selectedLabel = ''
  const pill = (value, text) => {
    const active = value === state.issues.selectedLabel
    return `<button class="issue-tag${active ? ' is-active' : ''}" type="button" data-action="issues-tag" data-label="${esc(value)}" aria-pressed="${active ? 'true' : 'false'}">${esc(text)}</button>`
  }
  bar.innerHTML = [pill('', '全部'), ...labels.map((label) => pill(label, label))].join('')
}

function renderIssuesBanner() {
  const slot = document.getElementById('issues-banner')
  if (!slot) return
  const issues = state.issues
  if (issues.notice) {
    slot.innerHTML = `<div class="issue-banner is-info" role="status">${icon('warning', 14)}<span>${esc(issues.notice)}</span></div>`
    return
  }
  const orchestrator = orchestratorName()
  if (orchestrator) {
    slot.innerHTML = ''
    return
  }
  if (issues.issues.length > 0 || issues.repos.length > 0) {
    slot.innerHTML = `<div class="issue-banner" role="status">${icon('warning', 14)}<span>尚未配置编排 Bot，派单按钮已禁用；请先在电脑端设置中选择编排 Bot。</span></div>`
    return
  }
  slot.innerHTML = ''
}

function renderIssuesList() {
  const list = document.getElementById('issues-list')
  if (!list) return
  const issues = state.issues
  const countEl = document.getElementById('issues-count')
  const rows = filteredIssues()
  if (countEl) countEl.textContent = String(rows.length)
  renderIssuesBanner()
  if (issues.loading && !issues.loaded) {
    list.innerHTML = `<div class="state-inline">${icon('refresh', 16, 'tf-spin')} 正在拉取开放 Issue…</div>`
    return
  }
  if (issues.repos.length === 0) {
    const discovered = issues.discovered.length > 0
    list.innerHTML = `<div class="state-panel">
      <span class="state-panel__icon">${icon('github', 20)}</span>
      <h2 class="state-panel__title">${discovered ? '已排除全部 GitHub 仓库' : '未发现已注册的 GitHub 仓库'}</h2>
      <p class="state-panel__hint">${discovered ? '请在电脑端设置中勾选至少一个仓库，或手动追加 owner/repo 后重试。' : '请在电脑端 Orca 设置中注册 GitHub 仓库，或手动追加 owner/repo 后重试。'}</p>
      <button class="btn secondary" type="button" data-action="issues-refresh">${icon('refresh', 14)} 刷新</button>
    </div>`
    return
  }
  if (rows.length === 0) {
    if (issues.error) {
      list.innerHTML = `<div class="state-panel">
        <span class="state-panel__icon">${icon('warning', 20)}</span>
        <h2 class="state-panel__title">无法拉取 Issue</h2>
        <p class="state-panel__hint">${esc(issues.error.message || '拉取 Issue 失败')}</p>
        <button class="btn primary" type="button" data-action="issues-retry">重试</button>
      </div>`
      return
    }
    const filtered = issues.query.trim().length > 0 || issues.selectedLabel.length > 0 || issues.selectedRepo !== 'all'
    list.innerHTML = `<div class="state-panel">
      <span class="state-panel__icon">${icon('github', 20)}</span>
      <h2 class="state-panel__title">${filtered ? '没有符合条件的开放 Issue' : '当前没有开放 Issue'}</h2>
      <p class="state-panel__hint">${filtered ? '试试清空搜索词、切回「全部」仓库或「全部」标签。' : '可点击右上角刷新重新拉取。'}</p>
      ${filtered ? '' : '<button class="btn secondary" type="button" data-action="issues-refresh">刷新</button>'}
    </div>`
    return
  }
  const orchestrator = orchestratorName()
  list.innerHTML = rows
    .map((row) => {
      const busy = issues.busyIssueKey === row.issueKey
      const labelsHtml = (row.labels || [])
        .map((label) => `<span class="issue-label issue-label--${issueLabelTone(label)}">${esc(label)}</span>`)
        .join('')
      const external = row.authorRelation === 'external' ? '<span class="external-badge">外部提出</span>' : ''
      const footer = row.linked
        ? `<button class="btn secondary" type="button" data-action="open-issue-chat" data-chat-id="${esc(row.linked.chatId)}" data-issue-key="${esc(row.issueKey)}"><span class="dot dot--sm dot-working"></span><span>处理中 · 前往对话</span></button>`
        : `<div class="issue-actions">
            <div class="select-wrap"><select data-role="issue-bot" data-issue-key="${esc(row.issueKey)}" aria-label="指定首轮 Bot">${botSelectOptions(issues.targetBotByIssue[row.issueKey] || '')}</select>${icon('chevron-down', 12, 'select-chevron')}</div>
            <button class="btn primary" type="button" data-action="dispatch-issue" data-write="1" data-issue-key="${esc(row.issueKey)}"${orchestrator ? '' : ' disabled'}${writeDisabled()}${busy ? ' disabled' : ''}>${busy ? '派单中…' : `交给 ${esc(orchestrator || '编排 Bot')} 处理`}</button>
          </div>`
      return `<article class="issue-card" data-issue-key="${esc(row.issueKey)}">
        <div class="issue-top"><span class="issue-number">#${esc(row.number)}</span><span class="issue-repo">${esc(row.repo)}</span>${external}</div>
        <h3 class="issue-title">${esc(row.title)}</h3>
        ${labelsHtml ? `<div class="issue-labels">${labelsHtml}</div>` : ''}
        <div class="issue-meta">@${esc(row.author || 'unknown')} · ${esc(formatIssueTime(row.updatedAt))}</div>
        <div class="issue-foot">${footer}</div>
      </article>`
    })
    .join('')
}

const WATCHDOG_GROUPS = [
  { kind: 'quota_resume_overdue', title: '额度恢复未续跑' },
  { kind: 'worker_stalled_or_orphan', title: '僵死 / 残留 Worker' },
  { kind: 'orphan_chat_or_item', title: '孤儿会话与噪声 Item' },
  { kind: 'orphan_worktree', title: '残留 Worktree' },
]
const SEVERITY_RANK = { critical: 0, warning: 1, info: 2 }

function watchdogStatusBadge(alert) {
  switch (alert.status) {
    case 'auto_dispatched':
      return `<span class="wd-badge is-planned">已自动处理 ${alert.attempts}/${alert.maxAttempts}</span>`
    case 'circuit_broken':
      return '<span class="wd-badge is-danger">已熔断需确认</span>'
    case 'escalated':
      return '<span class="wd-badge is-danger">红线待人工</span>'
    case 'ignored':
      return '<span class="wd-badge">已忽略 24h</span>'
    default:
      if (alert.severity === 'info') return '<span class="wd-badge">低噪提示</span>'
      return '<span class="wd-badge is-warning">待处理</span>'
  }
}

function watchdogCardHtml(alert, delegateTo, busy, now) {
  const redLine = alert.remediationMode === 'escalate_only'
  const drawerOnly = alert.remediationMode === 'drawer_only'
  const routingBlocked = Boolean(alert.routingFallbackReason)
  const canAct = !redLine && !drawerOnly && !routingBlocked && alert.status !== 'ignored'
  const actLabel = alert.status === 'circuit_broken' ? '手动重试' : '立即处置'
  const hint =
    alert.humanHint ||
    (redLine || alert.status === 'circuit_broken'
      ? '这项插件不会自动处置；可一键交给编排 Bot 核查现状并在安全前提下结案。'
      : '')
  const lastAction = (alert.lastActionMessage || '').trim()
  const showLastAction = lastAction.length > 0 && lastAction !== (alert.humanHint || '').trim()
  const target = delegateTo || '编排 Bot'
  const dotClass = alert.severity === 'critical' ? 'dot-danger' : alert.severity === 'warning' ? 'dot-warning' : 'dot-idle'
  const delegateClass = alert.severity === 'info' ? 'btn secondary' : 'btn primary'
  const disabled = busy || state.disconnected
  const meta = redLine ? '红线：不会自动处置' : `检测于 ${relativeTime(alert.detectedAt)}`
  return `<article class="wd-card wd-card--${esc(alert.severity)}" data-alert-id="${esc(alert.id)}">
    <div class="wd-card__head">
      <span class="dot dot--sm ${dotClass}"></span>
      <h3 class="wd-card__title">${esc(alert.title)}</h3>
      ${watchdogStatusBadge(alert)}
    </div>
    <p class="wd-card__detail">${esc(alert.detail)}</p>
    ${hint ? `<p class="wd-card__hint">${esc(hint)}</p>` : ''}
    ${showLastAction ? `<p class="wd-card__status">${esc(lastAction)}</p>` : ''}
    <div class="wd-card__foot">
      <div class="wd-card__meta"><span>${esc(meta)}</span></div>
      <div class="wd-card__actions">
        <button class="${delegateClass}" type="button" data-action="watchdog-delegate" data-write="1" data-alert-id="${esc(alert.id)}"${disabled || !delegateTo ? ' disabled' : ''} title="${esc(delegateTo ? `交给 ${delegateTo} 处理` : '请先在电脑端配置编排 Bot')}">交给 ${esc(target)} 处理</button>
        ${canAct ? `<button class="btn secondary" type="button" data-action="watchdog-act" data-write="1" data-alert-id="${esc(alert.id)}"${disabled ? ' disabled' : ''}>${esc(actLabel)}</button>` : ''}
        <button class="btn ghost" type="button" data-action="watchdog-ignore" data-write="1" data-alert-id="${esc(alert.id)}"${disabled || alert.status === 'ignored' ? ' disabled' : ''}>忽略 24h</button>
        <button class="btn ghost" type="button" data-action="watchdog-ignore-permanent" data-write="1" data-alert-id="${esc(alert.id)}"${disabled ? ' disabled' : ''} title="当前状态不变时不再提醒；状态变化时自动恢复">不再提醒</button>
      </div>
    </div>
  </article>`
}

function legacyCardHtml(item, wd) {
  const row = legacyWindowRow(item)
  const override = sanitizeCleanupReasonText(wd.legacyReasonOverrides.get(row.chatId), row.chatId)
  const reasonText = override || row.reasonText
  const busy = wd.legacyBusyChatIds.has(row.chatId)
  const disabled = writeDisabled() || (busy ? ' disabled' : '')
  const botLine = row.botName && row.botName !== row.title ? `Bot：${row.botName}` : '底层遗留会话'
  return `<article class="wd-card wd-card--info legacy-card" data-chat-id="${esc(row.chatId)}">
    <div class="wd-card__head">
      <span class="dot dot--sm dot-idle"></span>
      <h3 class="wd-card__title" title="${esc(row.title)}">${esc(row.title)}</h3>
      <span class="wd-badge">已隔离 · 暂停重试</span>
    </div>
    <p class="wd-card__detail">${esc(botLine)}</p>
    <p class="wd-card__hint legacy-card__reason">${esc(reasonText)}</p>
    <div class="wd-card__foot">
      <div class="wd-card__meta"><span>${item.source === 'watchdog' ? '来源：巡检止损' : '来源：收尾隔离'}</span></div>
      <div class="wd-card__actions legacy-card__actions">
        <button class="btn secondary legacy-card__btn" type="button" data-action="legacy-retry" data-write="1" data-chat-id="${esc(row.chatId)}"${disabled}>${busy ? '重测中…' : '重测关闭'}</button>
        <button class="btn ghost legacy-card__btn" type="button" data-action="legacy-ignore" data-write="1" data-chat-id="${esc(row.chatId)}"${disabled}>忽略</button>
      </div>
    </div>
  </article>`
}

function legacyGroupHtml(wd, active, ignored) {
  const expanded = wd.legacyExpanded === true
  const busy = wd.legacyBusyChatIds.size > 0
  const restoreDisabled = writeDisabled() || (busy ? ' disabled' : '')
  const rowsHtml =
    active.length > 0
      ? active.map((item) => legacyCardHtml(item, wd)).join('')
      : '<p class="legacy-group__empty">当前没有未忽略的底层遗留窗口</p>'
  return `<section class="wd-group legacy-group" data-role="legacy-group">
    <button class="legacy-group__toggle" type="button" data-action="toggle-legacy" aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="legacy-group-body">
      <span class="legacy-group__headtext">
        <span class="legacy-group__title">底层遗留窗口（已隔离 · 暂停重试）</span>
        <span class="legacy-group__sub">不计入巡检告警 · 未忽略 ${active.length} 条${ignored.length > 0 ? ` · 已忽略 ${ignored.length} 条` : ''}</span>
      </span>
      <span class="legacy-group__caret" aria-hidden="true">${icon(expanded ? 'chevron-down' : 'chevron-right', 14)}</span>
    </button>
    <div class="legacy-group__body" id="legacy-group-body"${expanded ? '' : ' hidden'}>${rowsHtml}</div>
    ${
      ignored.length > 0
        ? `<footer class="legacy-group__footer"><button class="legacy-group__restore" type="button" data-action="restore-legacy-ignored" data-write="1"${restoreDisabled}>已忽略 ${ignored.length} 条 · 恢复查看</button></footer>`
        : ''
    }
  </section>`
}

function renderWatchdogDrawer(root) {
  const wd = state.watchdog
  const view = wd.view || (state.snapshot && state.snapshot.watchdog) || null
  const alerts = view && Array.isArray(view.alerts) ? view.alerts : []
  const critical = alerts.filter((alert) => alert.severity === 'critical').length
  const warning = alerts.filter((alert) => alert.severity === 'warning').length
  const info = alerts.filter((alert) => alert.severity === 'info').length
  const scanned = view && view.lastScanAt ? relativeTime(view.lastScanAt) : '尚未巡检'
  const subParts = [`最近扫描 ${scanned}`]
  if (critical > 0) subParts.push(`红线 ${critical}`)
  if (warning > 0) subParts.push(`待处置 ${warning}`)
  if (info > 0) subParts.push(`低噪 ${info}`)
  if (subParts.length === 1) subParts.push('暂无异常')
  const delegateTo = orchestratorName()
  const permanentlyIgnored = (view && view.permanentlyIgnoredCount) || 0
  const snapshot = state.snapshot || {}
  const legacyAll = Array.isArray(snapshot.legacyWindows) ? snapshot.legacyWindows : []
  for (const chatId of [...wd.legacyRemovedOptimistic]) {
    if (!legacyAll.some((item) => item && item.chatId === chatId)) wd.legacyRemovedOptimistic.delete(chatId)
  }
  const snapshotIgnored = Array.isArray(snapshot.legacyIgnoredChatIds) ? snapshot.legacyIgnoredChatIds : []
  for (const chatId of [...wd.legacyIgnoredOptimistic]) {
    if (
      snapshotIgnored.includes(chatId) ||
      legacyAll.some((item) => item && item.chatId === chatId && item.ignored === true)
    ) {
      wd.legacyIgnoredOptimistic.delete(chatId)
    }
  }
  const legacyVisible = legacyAll.filter(
    (item) => item && item.chatId && !wd.legacyRemovedOptimistic.has(item.chatId),
  )
  const legacySplit = legacyWindowRows(legacyVisible, [...snapshotIgnored, ...wd.legacyIgnoredOptimistic])
  const legacyActive = legacySplit.active
  const legacyIgnored = legacySplit.ignored
  const legacyTotal = legacyActive.length + legacyIgnored.length
  const legacySection = legacyTotal > 0 ? legacyGroupHtml(wd, legacyActive, legacyIgnored) : ''
  const groups = WATCHDOG_GROUPS.map((group, index) => {
    const rows = alerts
      .filter((alert) => alert.kind === group.kind)
      .slice()
      .sort((a, b) => (SEVERITY_RANK[a.severity] ?? 1) - (SEVERITY_RANK[b.severity] ?? 1))
    return { group, rows, index }
  })
    .filter((entry) => entry.rows.length > 0)
    .sort((a, b) => (SEVERITY_RANK[a.rows[0].severity] ?? 1) - (SEVERITY_RANK[b.rows[0].severity] ?? 1) || a.index - b.index)
    .map(
      ({ group, rows }) => `<section class="wd-group">
        <div class="wd-group__head"><span class="wd-group__title">${esc(group.title)}</span><span class="wd-group__count">${rows.length}</span></div>
        ${rows.map((alert) => watchdogCardHtml(alert, delegateTo, wd.busy, Date.now())).join('')}
      </section>`,
    )
    .join('')
  root.dataset.signature = 'watchdog'
  root.innerHTML = `<div class="drawer-backdrop" data-role="watchdog-backdrop">
    <section class="drawer" role="dialog" aria-modal="true" aria-labelledby="watchdog-title" tabindex="-1">
      <header class="drawer-head">
        <div class="drawer-title-row" style="flex-direction:column;align-items:flex-start;gap:1px;min-width:0">
          <h2 id="watchdog-title">健康巡检</h2>
          <p class="drawer-subtitle" title="${esc(subParts.join(' · '))}">${esc(subParts.join(' · '))}</p>
        </div>
        <div class="drawer-head-actions">
          <button class="icon-btn" type="button" data-action="watchdog-rescan" data-write="1" aria-label="立即重扫" title="立即重扫"${wd.busy || state.disconnected ? ' disabled' : ''}>${icon('refresh', 16, wd.busy ? 'tf-spin' : '')}</button>
          <button class="icon-btn" type="button" data-action="watchdog-close" aria-label="关闭健康巡检" title="关闭">${icon('close', 18)}</button>
        </div>
      </header>
      <div class="drawer-body tf-scroll">
        ${wd.error ? `<div class="drawer-error" role="alert">${icon('warning', 14)}<span>${esc(wd.error)}</span></div>` : ''}
        ${wd.notice ? `<div class="drawer-notice" role="status"><span>${esc(wd.notice)}</span>${wd.noticeChatId ? `<button class="btn secondary" type="button" data-action="watchdog-jump-new" data-chat-id="${esc(wd.noticeChatId)}">查看对话</button>` : ''}</div>` : ''}
        <div class="wd-toolbar">
          <button class="btn secondary" type="button" data-action="watchdog-rescan" data-write="1"${wd.busy || state.disconnected ? ' disabled' : ''}>${icon('refresh', 14, wd.busy ? 'tf-spin' : '')}<span>${wd.busy ? '巡检中…' : '立即重扫'}</span></button>
          <span class="wd-toolbar__hint">自治处置成功会静默闭环，不打扰你</span>
        </div>
        ${
          wd.loading && !view
            ? `<div class="state-inline">${icon('refresh', 16, 'tf-spin')} 正在读取巡检状态…</div>`
            : alerts.length === 0 && legacyTotal === 0
              ? `<div class="wd-empty">
                  <span style="color:var(--tf-success)">${icon('check-circle', 22)}</span>
                  <p class="wd-empty__title">当前没有需要处理的巡检异常</p>
                  <p class="modal-section__hint">自动化静默处置成功的项目会立即隐藏，不再打扰你。</p>
                </div>`
              : groups
        }
        ${legacySection}
      </div>
      ${
        permanentlyIgnored > 0
          ? `<footer class="wd-restore"><span>已设不再提醒 ${permanentlyIgnored} 条 ·</span><button type="button" data-action="watchdog-restore-all" data-write="1"${wd.busy || state.disconnected ? ' disabled' : ''}>全部恢复</button></footer>`
          : ''
      }
    </section>
  </div>`
}

/* ------------------------------------------------------------------ rendering: modals */

function renderModal() {
  const root = document.getElementById('modal-root')
  if (!root) return
  const modal = state.modal
  if (!modal) {
    root.innerHTML = ''
    return
  }
  if (modal.type === 'confirm') {
    root.innerHTML = `<div class="modal-backdrop" data-role="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head">
          <h2 id="modal-title">${modal.danger ? icon('warning', 18) : ''}${esc(modal.title || '确认')}</h2>
          <button class="icon-btn" type="button" data-action="modal-close" aria-label="关闭"${modal.busy ? ' disabled' : ''}>${icon('close', 18)}</button>
        </div>
        <div class="modal-body">
          <p class="modal-lede">${esc(modal.message || '')}</p>
          ${modal.error ? `<div class="form-error" role="alert">${icon('warning', 14)}<span>${esc(modal.error)}</span></div>` : ''}
        </div>
        <div class="modal-foot">
          <button class="btn secondary" type="button" data-action="modal-close"${modal.busy ? ' disabled' : ''}>取消</button>
          <button class="btn ${modal.danger ? 'danger' : 'primary'}" type="button" data-action="confirm-ok" data-write="1"${modal.busy || state.disconnected ? ' disabled' : ''}>${modal.busy ? '处理中…' : esc(modal.confirmLabel || '确认')}</button>
        </div>
      </div>
    </div>`
    return
  }
  if (modal.type === 'todo') {
    const isEdit = modal.mode === 'edit'
    const projects = (state.snapshot && state.snapshot.projects) || []
    const projectOptions = [
      '<option value="">不绑定项目</option>',
      ...projects.map((project) => `<option value="${esc(project.id)}"${project.id === modal.projectId ? ' selected' : ''}>${esc(project.name || project.id)}</option>`),
    ].join('')
    const bots = (state.snapshot && state.snapshot.bots) || []
    const orchestrator = orchestratorName().toLowerCase()
    const botOptions = [
      '<option value="">由编排 Bot 自动判断</option>',
      ...bots
        .filter((bot) => bot && bot.name && String(bot.id || '').toLowerCase() !== orchestrator && String(bot.name || '').toLowerCase() !== orchestrator)
        .map((bot) => `<option value="${esc(bot.name)}"${bot.name === modal.targetBot ? ' selected' : ''}>${esc(bot.name)}</option>`),
    ].join('')
    root.innerHTML = `<div class="modal-backdrop" data-role="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head">
          <h2 id="modal-title">${isEdit ? '编辑待办' : '新建待办'}</h2>
          <button class="icon-btn" type="button" data-action="modal-close" aria-label="关闭"${modal.busy ? ' disabled' : ''}>${icon('close', 18)}</button>
        </div>
        <div class="modal-body">
          <label class="field"><span class="field-label">标题</span><input class="field-input" id="todo-title" type="text" maxlength="200" placeholder="例如：补齐登录降级单测" value="${esc(modal.title || '')}" data-modal-field="title"${modal.busy ? ' disabled' : ''}></label>
          <label class="field"><span class="field-label">描述（可选）</span><textarea class="field-input field-textarea" id="todo-desc" rows="3" placeholder="补充背景或验收要点…" data-modal-field="description"${modal.busy ? ' disabled' : ''}>${esc(modal.description || '')}</textarea></label>
          <label class="field"><span class="field-label">指定首轮 Bot（可选）</span><span class="select-wrap"><select class="field-input" data-modal-field="targetBot"${modal.busy ? ' disabled' : ''}>${botOptions}</select>${icon('chevron-down', 13, 'select-chevron')}</span></label>
          <label class="field"><span class="field-label">绑定项目（可选）</span><span class="select-wrap"><select class="field-input" data-modal-field="projectId"${modal.busy ? ' disabled' : ''}>${projectOptions}</select>${icon('chevron-down', 13, 'select-chevron')}</span></label>
          ${modal.error ? `<div class="form-error" role="alert">${icon('warning', 14)}<span>${esc(modal.error)}</span></div>` : ''}
        </div>
        <div class="modal-foot">
          <button class="btn secondary" type="button" data-action="modal-close"${modal.busy ? ' disabled' : ''}>取消</button>
          <button class="btn primary" type="button" data-action="todo-submit" data-write="1"${modal.busy || state.disconnected ? ' disabled' : ''}>${modal.busy ? '保存中…' : isEdit ? '保存' : '创建'}</button>
        </div>
      </div>
    </div>`
    return
  }
  if (modal.type === 'cleanup') {
    root.innerHTML = cleanupModalHtml(modal)
    return
  }
  root.innerHTML = ''
}

function dirtyWorktrees(inspection) {
  return (inspection.worktrees || []).filter((worktree) => {
    if (worktree.probeError) return true
    if (worktree.isRepo === false || worktree.missing) return false
    return worktree.isDirty || worktree.aheadCount > 0 || !worktree.hasUpstream
  })
}

function gitWorktrees(inspection) {
  return (inspection.worktrees || []).filter((worktree) => {
    if (worktree.isRepo === false && !worktree.probeError) return false
    if (worktree.missing) return false
    return true
  })
}

function tierBAllowed(inspection) {
  return gitWorktrees(inspection).some((worktree) => !worktree.isMainWorktree)
}

function classifyCloseoutModal(inspection) {
  if (!inspection.isClean) {
    if (gitWorktrees(inspection).length === 0 && (inspection.activeWorkers || []).length > 0) return 'stop_workers_only'
    return 'dirty'
  }
  if ((inspection.cleanChildWorktrees || []).length > 0) return 'clean_children'
  return 'dirty'
}

function cleanupModalHtml(modal) {
  const inspection = modal.inspection || {}
  const card = findCard(modal.cardId)
  const title = modal.title || (card && card.title) || inspection.cardId || modal.cardId
  const itemNumber = inspection.downstreamSessions && inspection.downstreamSessions[0] && inspection.downstreamSessions[0].primaryItem ? inspection.downstreamSessions[0].primaryItem.number : null
  const target = `即将移入「已完成」：${title}${itemNumber !== null && itemNumber !== undefined ? ` · #${itemNumber}` : ''}`
  const dirty = dirtyWorktrees(inspection)
  const busy = Boolean(modal.busyAction)
  const busyAttr = busy ? ' disabled' : ''
  const spinner = (action) => (modal.busyAction === action ? `<span class="tf-spin">${icon('refresh', 13)}</span>` : '')

  const sessionRows = (inspection.downstreamSessions || [])
    .filter((session) => !session.closed)
    .map((session) => {
      const item = session.primaryItem
      const itemLabel = item ? `${item.number !== null ? `#${item.number} · ` : ''}${item.status === 'planned' ? '将解除后台保活' : item.status || ''}` : ''
      return `<div class="modal-row"><div class="modal-row__main">${icon('robot', 15)}<span class="modal-row__name">${esc(session.botName || session.title || '下游会话')}</span>${itemLabel ? `<span class="tf-mono" style="font-size:11px">${esc(itemLabel)}</span>` : ''}</div><span class="modal-row__tag">${item && item.status === 'planned' ? '将解除保活' : '将关闭'}</span></div>`
    })
    .join('')
  const workerRows = (inspection.activeWorkers || [])
    .map((worker) => {
      const label = [worker.agent, worker.model].filter(Boolean).join(' · ') || worker.dispatchId || 'worker'
      return `<div class="modal-row"><div class="modal-row__main"><span class="dot dot--sm dot-working tf-pulse"></span><span class="modal-row__name tf-mono" style="font-size:11px">${esc(label)}</span></div><span class="modal-row__tag is-danger">将停止</span></div>`
    })
    .join('')
  const sessionsSection =
    sessionRows || workerRows
      ? `<section class="modal-section">
          <h3 class="modal-section__title">受影响会话与 Worker</h3>
          <p class="modal-section__hint">收尾完成后会自动解除该编排会话的全部下游绑定。</p>
          <div class="modal-group">${sessionRows}${workerRows}</div>
        </section>`
      : ''

  const gitSection = dirty.length
    ? `<section class="modal-section">
        <h3 class="modal-section__title">Git 未保存改动（${dirty.length}）</h3>
        <div class="modal-group">${dirty
          .map((worktree) => {
            const counts = []
            if (worktree.aheadCount > 0) counts.push(`${worktree.aheadCount} 个未推送提交`)
            if ((worktree.changedFiles || []).length > 0) counts.push(`${worktree.changedFiles.length} 个文件`)
            if (!worktree.hasUpstream) counts.push('无上游分支')
            if (worktree.probeError) counts.push('Git 探测失败')
            const files = (worktree.changedFiles || [])
              .map((file) => `<div class="git-file"><span class="git-file__code">${esc(file.code)}</span><span class="git-file__path">${esc(file.path)}</span></div>`)
              .join('')
            return `<div class="modal-row" style="flex-direction:column;align-items:stretch;gap:5px">
              <div class="modal-row__main" style="justify-content:space-between">${icon('folder', 14)}<span class="modal-row__name tf-mono" style="font-size:11px">${esc(worktree.path)}</span><span class="modal-row__tag">${esc(worktree.branch || '—')}</span></div>
              ${counts.length ? `<div class="modal-section__hint">${esc(counts.join(' · '))}</div>` : ''}
              ${files ? `<div style="display:flex;flex-direction:column;gap:2px">${files}</div>` : ''}
            </div>`
          })
          .join('')}</div>
      </section>`
    : ''

  const cleanChildren = inspection.cleanChildWorktrees || []
  const cleanChildrenSection =
    modal.mode === 'clean_children' && cleanChildren.length > 0
      ? `<section class="modal-section">
          <h3 class="modal-section__title">干净的子 worktree（${cleanChildren.length}）</h3>
          <p class="modal-section__hint">收尾完成后会自动解除该编排会话的全部下游绑定。</p>
          <div class="modal-group">${cleanChildren
            .map((worktree) => `<div class="modal-row"><div class="modal-row__main">${icon('folder', 14)}<span class="modal-row__name tf-mono" style="font-size:11px">${esc(worktree.path)}</span></div><span class="modal-row__tag">${esc(worktree.branch || '干净')}</span></div>`)
            .join('')}</div>
        </section>`
      : ''

  const reasons = Array.isArray(inspection.reasons) ? inspection.reasons.filter(Boolean) : []
  const reasonsSection =
    reasons.length > 0
      ? `<section class="modal-section"><h3 class="modal-section__title">未清理原因</h3><ul class="modal-reasons">${reasons.map((reason) => `<li>${esc(reason)}</li>`).join('')}</ul></section>`
      : ''

  let lede = ''
  if (modal.mode === 'stop_workers_only') {
    lede = `检测到 ${(inspection.activeWorkers || []).length} 个活跃 Worker；该任务没有需要 Git 收尾的 worktree，将停止 Worker 并关闭所有关联会话。`
  } else if (modal.mode === 'clean_children') {
    lede = '子 worktree 工作区干净且已推送，可直接关闭会话，或顺带委派收尾 Bot 按条件合并 PR 并清理这些子 worktree。'
  } else {
    const blockers = []
    if ((inspection.activeWorkers || []).length > 0) blockers.push(`${inspection.activeWorkers.length} 个活跃 Worker`)
    if (dirty.length > 0) blockers.push(`${dirty.length} 个脏 / 未推送 / 无上游分支的 Worktree`)
    lede = blockers.length > 0 ? `检测到 ${blockers.join('、')}，直接移入「已完成」可能导致未保存工作丢失。` : '直接移入「已完成」会级联关闭下游会话，请确认收尾方式。'
  }

  let tierSection = ''
  if (modal.mode === 'dirty') {
    const showTierB = tierBAllowed(inspection)
    const mainNote = (inspection.worktrees || []).some((worktree) => worktree.isMainWorktree)
      ? (inspection.worktrees || []).every((worktree) => worktree.isMainWorktree)
        ? '待收尾的全部是主工作区：只能精准提交推送，不删除任何分支或 worktree。'
        : '主工作区仅提交推送，不删除；合并与清理只针对非主子 worktree。'
      : null
    tierSection = showTierB
      ? `<section class="modal-section">
          <label class="modal-tier">
            <input type="checkbox" data-role="modal-tier-b"${modal.tierB ? ' checked' : ''}${busyAttr}>
            <span class="modal-tier__text">
              <span class="modal-tier__title">顺便合并 PR 并清理已合并分支与 Worktree（档位 B）</span>
              <span class="modal-tier__hint">默认仅执行档位 A 精准提交推送，保留分支与工作区。${mainNote ? ` ${esc(mainNote)}` : ''}</span>
            </span>
          </label>
        </section>`
      : `<section class="modal-section"><p class="modal-section__hint">本卡片没有可合并清理的子 worktree，档位 B 不适用。${mainNote ? ` ${esc(mainNote)}` : ''}</p></section>`
  }

  let footHtml = ''
  if (modal.mode === 'stop_workers_only') {
    footHtml = `<button class="btn ghost" type="button" data-action="modal-close"${busyAttr}>取消</button>
      <button class="btn primary" type="button" data-action="cleanup-action" data-mode="stop" data-write="1"${busyAttr || (state.disconnected ? ' disabled' : '')}>${spinner('stop')}${modal.busyAction === 'stop' ? '处理中…' : '停止活跃 Worker 并关闭所有关联会话'}</button>`
  } else if (modal.mode === 'clean_children') {
    footHtml = `<button class="btn ghost" type="button" data-action="modal-close"${busyAttr}>取消</button>
      <button class="btn secondary" type="button" data-action="cleanup-action" data-mode="clean-keep" data-write="1"${busyAttr || (state.disconnected ? ' disabled' : '')}>${spinner('clean-keep')}${modal.busyAction === 'clean-keep' ? '处理中…' : '仅关闭会话，保留 worktree'}</button>
      <button class="btn primary" type="button" data-action="cleanup-action" data-mode="clean-delegate" data-write="1"${busyAttr || (state.disconnected ? ' disabled' : '')}>${spinner('clean-delegate')}${modal.busyAction === 'clean-delegate' ? '处理中…' : '顺带委派收尾 Bot 清理子 worktree 并关闭会话（档位 B）'}</button>`
  } else {
    footHtml = `<button class="btn ghost" type="button" data-action="modal-close"${busyAttr}>取消</button>
      <button class="btn secondary" type="button" data-action="cleanup-action" data-mode="keep" data-write="1"${busyAttr || (state.disconnected ? ' disabled' : '')}>${spinner('keep')}${modal.busyAction === 'keep' ? '处理中…' : '保留改动，仅关闭会话'}</button>
      <button class="btn primary" type="button" data-action="cleanup-action" data-mode="delegate" data-write="1"${busyAttr || (state.disconnected ? ' disabled' : '')}>${spinner('delegate')}${modal.busyAction === 'delegate' ? '处理中…' : '委派收尾 Bot 精准提交并关闭会话'}</button>`
  }

  return `<div class="modal-backdrop" data-role="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div class="modal-head">
        <h2 id="modal-title">${modal.mode === 'clean_children' ? icon('check-circle', 18) : icon('warning', 18)}${esc(modal.mode === 'clean_children' ? '干净子 worktree 收尾选择' : '收尾保护确认')}</h2>
        <button class="icon-btn" type="button" data-action="modal-close" aria-label="关闭"${busyAttr}>${icon('close', 18)}</button>
      </div>
      <div class="modal-body">
        <div class="modal-target">${esc(target)}</div>
        <p class="modal-lede">${esc(lede)}</p>
        ${sessionsSection}
        ${gitSection}
        ${cleanChildrenSection}
        ${tierSection}
        ${reasonsSection}
        ${modal.error ? `<div class="form-error" role="alert">${icon('warning', 14)}<span>${esc(modal.error)}</span></div>` : ''}
      </div>
      <div class="modal-foot">${footHtml}</div>
    </div>
  </div>`
}

/* ------------------------------------------------------------------ render orchestration */

function renderView() {
  if (state.view === 'detail') renderDetailMain({ preserveScroll: true })
  else if (state.view === 'chat') renderChatView()
  else if (state.view === 'worker') renderWorkerView()
  else renderBoard()
  hydrateAvatarImages()
}

function renderApp() {
  renderDisconnectBar()
  renderHeader()
  renderView()
  renderFooter()
}

/* ------------------------------------------------------------------ routing */

function updateUrl({ push = false } = {}) {
  const url = new URL(location.href)
  url.searchParams.delete('open')
  for (const key of ['card', 'chat', 'dispatch', 'worker-owner-chat', 'worker-owner-bot', 'worker-title']) {
    url.searchParams.delete(key)
  }
  if (state.view === 'detail' && state.openCardId) url.searchParams.set('card', state.openCardId)
  else if (state.view === 'chat' && state.chat) {
    url.searchParams.set('card', state.chat.cardId)
    if (state.chat.chatId) url.searchParams.set('chat', state.chat.chatId)
  } else if (state.view === 'worker' && state.worker) {
    url.searchParams.set('card', state.worker.cardId)
    url.searchParams.set('dispatch', state.worker.dispatchId)
    if (state.worker.ownerChatId) url.searchParams.set('worker-owner-chat', state.worker.ownerChatId)
    if (state.worker.ownerBotName) url.searchParams.set('worker-owner-bot', state.worker.ownerBotName)
  }
  if (state.lane) url.searchParams.set('lane', state.lane)
  const next = url.pathname + url.search
  const current = location.pathname + location.search
  if (next === current && !push) return
  const payload = { tfRoute: { view: state.view, cardId: state.openCardId, lane: state.lane } }
  if (push) history.pushState(payload, '', next)
  else history.replaceState(payload, '', next)
}

function showBoard({ updateUrl: update = true } = {}) {
  stopDecisionPoll()
  state.view = 'board'
  state.openCardId = null
  state.detailPushed = false
  state.detail = null
  state.chat = null
  state.worker = null
  renderApp()
  if (update) updateUrl({ push: false })
}

function showDetail(cardId, { push = false, initial = false } = {}) {
  const card = findCard(cardId)
  if (!card || card.todo) {
    showToast('找不到该任务')
    return
  }
  stopDecisionPoll()
  state.view = 'detail'
  state.openCardId = cardId
  state.detail = createDetailState(card)
  state.chat = null
  state.worker = null
  state.detailPushed = !initial
  renderApp()
  if (push) updateUrl({ push: true })
  else updateUrl({ push: false })
  void loadDetailData()
}

function openDetailByChat(chatId) {
  const card = findCardByChat(chatId)
  if (card && !card.todo) {
    showDetail(card.cardId, { push: true })
    return true
  }
  return false
}

async function openIssueChat(chatId) {
  closeIssues()
  if (openDetailByChat(chatId)) return
  await refreshSnapshot({ silent: true })
  if (openDetailByChat(chatId)) return
  showToast('处理中的编排会话尚未出现在看板，请稍后刷新查看')
}

function showBotChat(cardId, chatId, botName, botId, { push = false, from = null } = {}) {
  const card = findCard(cardId)
  if (!card) {
    showToast('找不到该任务')
    return
  }
  if (!chatId) {
    showToast('该 Bot 暂无可用会话')
    return
  }
  const fromView = from || (state.view === 'detail' ? 'detail' : 'board')
  stopDecisionPoll()
  state.view = 'chat'
  state.openCardId = cardId
  state.worker = null
  state.chat = {
    cardId,
    chatId: String(chatId),
    botId: botId || null,
    botName: botName || '下游 Bot',
    title: '',
    from: fromView,
    followupText: '',
    sending: false,
    messages: { loading: false, loaded: false, error: null, data: null },
    messagesSeq: 0,
    expandedTools: new Set(),
    autoScrollPending: true,
  }
  renderApp()
  if (push) updateUrl({ push: true })
  else updateUrl({ push: false })
  void loadChatMessages({ autoScroll: true })
}

function showWorker(dispatchId, { cardId, ownerChatId = '', ownerBotName = '', title = '', push = false } = {}) {
  const card = findCard(cardId)
  if (!card) {
    showToast('找不到所属任务')
    return
  }
  if (!dispatchId) {
    showToast('找不到该 Worker')
    return
  }
  state.view = 'worker'
  state.openCardId = cardId
  state.chat = null
  state.worker = {
    dispatchId: String(dispatchId),
    cardId,
    ownerChatId: ownerChatId || '',
    ownerBotName: ownerBotName || '',
    title: title || '',
    limit: 20,
    loading: true,
    refreshing: false,
    loaded: false,
    error: null,
    data: null,
    seq: 0,
  }
  renderApp()
  if (push) updateUrl({ push: true })
  else updateUrl({ push: false })
  void loadWorkerTranscript()
}

function goBack() {
  stopDecisionPoll()
  if (state.view === 'chat' && state.chat && state.chat.from === 'detail') {
    showDetail(state.chat.cardId, { push: false, initial: true })
    return
  }
  if (state.view === 'worker') {
    const card = state.worker ? findCard(state.worker.cardId) : null
    if (card) {
      showDetail(card.cardId, { push: false, initial: true })
      return
    }
  }
  if (state.view !== 'detail') {
    showBoard({ updateUrl: true })
    return
  }
  if (state.detailPushed) {
    history.back()
    return
  }
  showBoard({ updateUrl: true })
}

window.addEventListener('popstate', () => {
  const params = new URLSearchParams(location.search)
  const lane = params.get('lane')
  if (LANES.includes(lane)) state.lane = lane
  const cardId = params.get('card')
  const chatId = params.get('chat')
  const dispatchId = params.get('dispatch')
  if (cardId && chatId) {
    showBotChat(cardId, chatId, '', '', { from: 'board' })
  } else if (cardId && dispatchId) {
    showWorker(dispatchId, {
      cardId,
      ownerChatId: params.get('worker-owner-chat') || '',
      ownerBotName: params.get('worker-owner-bot') || '',
    })
  } else if (cardId && findCard(cardId)) {
    showDetail(cardId, { push: false, initial: true })
  } else {
    showBoard({ updateUrl: false })
  }
})

/* ------------------------------------------------------------------ detail loading */

async function loadDetailData() {
  if (state.view !== 'detail' || !state.detail) return
  const card = findCard(state.detail.cardId)
  if (!card) return
  await Promise.all([loadMessages({ autoScroll: card.lane !== 'needs_confirm' }), loadDecision()])
  await loadNeedsContext()
}

async function loadNeedsContext({ silent = false } = {}) {
  if (state.view !== 'detail' || !state.detail) return
  const detail = state.detail
  const card = findCard(detail.cardId)
  if (!card) return
  const nc = detail.needsContext
  const relevant =
    card.lane === 'needs_confirm' ||
    Boolean(card.confirmSummary) ||
    (card.participants || []).some((participant) => participant && participant.status === 'needs_you') ||
    nc.loaded
  if (!relevant || !detail.chatId) {
    nc.loaded = true
    renderNeedsContext()
    return
  }
  const dec = detail.decision
  const forms = dec ? decisionForms(card, dec) : []
  const activeForm = forms.find((form) => form.key === dec.activeKey) || forms[0] || null
  const contextQuery = { source: nc.source, limit: nc.limit }
  if (activeForm) {
    if (activeForm.decisionId) contextQuery.decisionId = activeForm.decisionId
    if (activeForm.itemNumber !== null && activeForm.itemNumber !== undefined) contextQuery.itemNumber = activeForm.itemNumber
  }
  const seq = ++nc.seq
  if (!silent) {
    nc.loading = true
    nc.error = null
    renderNeedsContext()
  }
  try {
    const data = await api(needsYouContextPath(detail.chatId, contextQuery), { timeout: 10000 })
    if (state.view !== 'detail' || state.detail !== detail || seq !== nc.seq) return
    nc.data = data
    nc.loading = false
    nc.loaded = true
    nc.error = null
    renderNeedsContext()
  } catch (error) {
    if (state.view !== 'detail' || state.detail !== detail || seq !== nc.seq) return
    nc.loading = false
    nc.loaded = true
    nc.error = error.message
    renderNeedsContext()
    if (error.status === 0) noteFailure()
  }
}

async function loadChatMessages({ autoScroll = false } = {}) {
  if (state.view !== 'chat' || !state.chat) return
  const chat = state.chat
  const seq = ++chat.messagesSeq
  chat.messages.loading = true
  chat.messages.error = null
  renderChatMessages()
  try {
    const data = await api(`/api/chat/${encodeURIComponent(chat.chatId)}/messages?limit=50`, { timeout: 10000 })
    if (state.view !== 'chat' || state.chat !== chat || seq !== chat.messagesSeq) return
    chat.messages = { loading: false, loaded: true, error: null, data }
    if (data && data.botName && chat.botName === '下游 Bot') chat.botName = data.botName
    if (data && data.chatTitle) chat.title = data.chatTitle
    renderChatMessages()
    renderHeader()
    if (autoScroll) {
      chat.autoScrollPending = true
      const scroller = document.getElementById('chat-scroll')
      if (scroller) scroller.scrollTop = scroller.scrollHeight
      chat.autoScrollPending = false
    }
  } catch (error) {
    if (state.view !== 'chat' || state.chat !== chat || seq !== chat.messagesSeq) return
    chat.messages = { loading: false, loaded: true, error: error.message, data: null }
    renderChatMessages()
    if (error.status === 0) noteFailure()
  }
}

async function sendChatFollowup() {
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  const chat = state.chat
  if (!chat || chat.sending) return
  const text = (chat.followupText || '').trim()
  if (!text) {
    showToast('请输入追问内容')
    return
  }
  if (chat.messages.data && chat.messages.data.closed) {
    showToast('该会话已关闭，仅支持查看历史')
    return
  }
  chat.sending = true
  updateFooterState()
  const clientRequestId = `mobile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  try {
    await api(`/api/chat/${encodeURIComponent(chat.chatId)}/send`, {
      method: 'POST',
      body: { text, clientRequestId },
      timeout: 20000,
    })
    noteSuccess()
    chat.sending = false
    chat.followupText = ''
    const input = document.getElementById('followup-input')
    if (input) input.value = ''
    updateFooterState()
    showToast('已发送追问')
    await loadChatMessages({ autoScroll: true })
    setTimeout(() => {
      if (state.view === 'chat' && state.chat === chat) void loadChatMessages({ autoScroll: true })
    }, 1200)
  } catch (error) {
    chat.sending = false
    updateFooterState()
    if (error.status === 0) noteFailure()
    if (error.status === 409 && error.code === 'chat_closed') {
      if (chat.messages.data) chat.messages.data.closed = true
      updateFooterState()
      renderChatMessages()
      showToast('该会话已关闭，仅支持查看历史')
    } else if (error.status === 409 && error.code === 'send_in_flight') {
      showToast('上一条消息仍在发送中，请稍候')
    } else {
      showToast(`发送失败：${error.message}`)
    }
  }
}

async function loadWorkerTranscript({ more = false } = {}) {
  if (state.view !== 'worker' || !state.worker) return
  const worker = state.worker
  if (more) worker.limit = Math.min(100, Number(worker.limit || 20) + 20)
  const seq = ++worker.seq
  if (worker.data) worker.refreshing = true
  else worker.loading = true
  worker.error = null
  renderWorkerView()
  renderHeader()
  try {
    const data = await api(workerTranscriptPath(worker.dispatchId, worker.limit), { timeout: 10000 })
    if (state.view !== 'worker' || state.worker !== worker || seq !== worker.seq) return
    worker.data = data
    worker.loading = false
    worker.refreshing = false
    worker.loaded = true
    worker.error = null
    if (data && data.title && (!worker.title || worker.title === 'Worker 进展')) worker.title = data.title
    if (data && data.ownerBotName && !worker.ownerBotName) worker.ownerBotName = data.ownerBotName
    if (data && data.ownerChatId && !worker.ownerChatId) worker.ownerChatId = data.ownerChatId
    renderWorkerView()
    renderHeader()
    renderFooter()
  } catch (error) {
    if (state.view !== 'worker' || state.worker !== worker || seq !== worker.seq) return
    worker.loading = false
    worker.refreshing = false
    worker.error = error.message
    renderWorkerView()
    renderHeader()
    if (error.status === 0) noteFailure()
  }
}

async function loadMessages({ autoScroll = false } = {}) {
  if (state.view !== 'detail' || !state.detail) return
  const detail = state.detail
  const chatId = detail.chatId
  if (!chatId) {
    detail.messages = { loading: false, loaded: true, error: null, data: { chatId: '', closed: true, entries: [] } }
    renderChatSection()
    return
  }
  const seq = ++detail.messagesSeq
  detail.messages.loading = true
  detail.messages.error = null
  renderChatSection()
  try {
    const data = await api(`/api/chat/${encodeURIComponent(chatId)}/messages?limit=50`, { timeout: 10000 })
    if (state.view !== 'detail' || state.detail !== detail || seq !== detail.messagesSeq) return
    detail.messages = { loading: false, loaded: true, error: null, data }
    renderChatSection()
    if (autoScroll) {
      detail.autoScrollPending = true
      requestAnimationFrame(() => scrollDetailToBottom())
    }
  } catch (error) {
    if (state.view !== 'detail' || state.detail !== detail || seq !== detail.messagesSeq) return
    detail.messages = { loading: false, loaded: true, error: error.message, data: null }
    renderChatSection()
    if (error.status === 0) noteFailure()
  }
}

async function loadDecision({ silent = false } = {}) {
  if (state.view !== 'detail' || !state.detail) return
  const detail = state.detail
  const card = findCard(detail.cardId)
  if (!card) return
  const dec = detail.decision
  const needed =
    card.lane === 'needs_confirm' ||
    Boolean(card.confirmSummary) ||
    (card.participants || []).some((participant) => participant.status === 'needs_you') ||
    dec.loaded ||
    Boolean(dec.confirmedMessage)
  if (!needed) {
    dec.loaded = true
    renderDecisionZone()
    return
  }
  if (!detail.chatId) {
    dec.loaded = true
    renderDecisionZone()
    return
  }
  if (!silent) {
    dec.loading = true
    dec.error = null
    renderDecisionZone()
  }
  try {
    const data = await api(`/api/chat/${encodeURIComponent(detail.chatId)}/decision`, { timeout: 10000 })
    if (state.view !== 'detail' || state.detail !== detail) return
    dec.data = data
    dec.loading = false
    dec.loaded = true
    dec.error = null
    syncDecisionSelections(data)
    renderDecisionZone()
  } catch (error) {
    if (state.view !== 'detail' || state.detail !== detail) return
    dec.loading = false
    dec.loaded = true
    dec.error = error.message
    renderDecisionZone()
    if (error.status === 0) noteFailure()
  }
}

async function sendFollowup() {
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  const detail = state.detail
  if (!detail || detail.sending) return
  const text = (detail.followupText || '').trim()
  if (!text) {
    showToast('请输入追问内容')
    return
  }
  if (detail.messages.data && detail.messages.data.closed) {
    showToast('该会话已关闭，仅支持查看历史')
    return
  }
  detail.sending = true
  updateFooterState()
  const clientRequestId = `mobile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  try {
    await api(`/api/chat/${encodeURIComponent(detail.chatId)}/send`, {
      method: 'POST',
      body: { text, clientRequestId },
      timeout: 20000,
    })
    noteSuccess()
    detail.sending = false
    detail.followupText = ''
    const input = document.getElementById('followup-input')
    if (input) input.value = ''
    updateFooterState()
    showToast('已发送追问')
    await loadMessages({ autoScroll: true })
    setTimeout(() => {
      if (state.view === 'detail' && state.detail === detail) void loadMessages({ autoScroll: true })
    }, 1200)
  } catch (error) {
    detail.sending = false
    updateFooterState()
    if (error.status === 0) noteFailure()
    if (error.status === 409 && error.code === 'chat_closed') {
      if (detail.messages.data) detail.messages.data.closed = true
      updateFooterState()
      renderChatSection()
      showToast('该会话已关闭，仅支持查看历史')
    } else if (error.status === 409 && error.code === 'send_in_flight') {
      showToast('上一条消息仍在发送中，请稍候')
    } else {
      showToast(`发送失败：${error.message}`)
    }
  }
}

function selectOption(formKey, questionIndex, optionIndex, multi) {
  const dec = state.detail && state.detail.decision
  if (!dec || dec.submitting || dec.waiting) return
  const key = selectionKey(formKey, questionIndex)
  const current = (dec.selections[key] || []).slice()
  let next
  if (multi) {
    next = current.includes(optionIndex) ? current.filter((index) => index !== optionIndex) : [...current, optionIndex].sort((a, b) => a - b)
  } else {
    next = [optionIndex]
  }
  dec.selections[key] = next
  const form = $all('.decision-form').find((element) => element.dataset.formKey === formKey)
  if (form) {
    for (const card of $all(`.option-card[data-q="${questionIndex}"]`, form)) {
      const index = Number(card.dataset.opt)
      const selected = next.includes(index)
      card.classList.toggle('is-selected', selected)
      card.setAttribute('aria-checked', selected ? 'true' : 'false')
    }
  }
}

function decisionWaitSettled(data, target) {
  if (target.itemNumber !== null && target.itemNumber !== undefined) {
    const items = Array.isArray(data.items) ? data.items : []
    const same = items.find((item) => item && Number(item.number) === Number(target.itemNumber))
    if (!same) return true
    if (same.status !== 'needs_you') return true
    if (target.itemVersion !== null && target.itemVersion !== undefined && Number(same.version) !== Number(target.itemVersion)) return true
    return false
  }
  if (target.decisionId) {
    const storedDecisions = Array.isArray(data.storedDecisions) ? data.storedDecisions : []
    const stored = storedDecisions.find((entry) => entry && entry.decisionId === target.decisionId)
    return !stored || stored.status !== 'open'
  }
  return true
}

async function submitDecision(target = {}) {
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  const detail = state.detail
  if (!detail) return
  const card = findCard(detail.cardId)
  if (!card) return
  const dec = detail.decision
  if (dec.submitting || dec.waiting) return
  const forms = decisionForms(card, dec)
  if (forms.length === 0) {
    showToast('暂无可提交的拍板项')
    return
  }
  const targetFormKey = target && typeof target.formKey === 'string' ? target.formKey : ''
  const targetItemNumber =
    target && target.itemNumber !== null && target.itemNumber !== undefined && Number.isFinite(Number(target.itemNumber))
      ? Number(target.itemNumber)
      : null
  const targetDecisionId = target && typeof target.decisionId === 'string' ? target.decisionId : ''
  let form = null
  if (targetFormKey) form = forms.find((entry) => entry.key === targetFormKey) || null
  if (!form && targetItemNumber !== null) {
    form = forms.find((entry) => entry.kind === 'item' && Number(entry.itemNumber) === targetItemNumber) || null
  }
  if (!form && targetDecisionId) {
    form = forms.find((entry) => entry.decisionId === targetDecisionId) || null
  }
  if (!form) form = forms.find((entry) => entry.key === dec.activeKey) || forms[0] || null
  if (!form) {
    showToast('暂无可提交的拍板项')
    return
  }
  const decisions = (form.question && form.question.decisions) || []
  if (decisions.length === 0) {
    showToast('暂无可选拍板项')
    return
  }
  const answers = []
  for (let qi = 0; qi < decisions.length; qi += 1) {
    const q = decisions[qi]
    const key = selectionKey(form.key, qi)
    const selected = (dec.selections[key] || []).slice().sort((a, b) => a - b)
    if (selected.length === 0) {
      showToast(q.multi ? '请至少选择一项' : '请先选择选项')
      return
    }
    if (!q.multi && selected.length > 1) selected.length = 1
    const note = (dec.noteByItem[form.key] || '').trim()
    answers.push({ questionIndex: qi, optionIndexes: selected, ...(note ? { text: note } : {}) })
  }
  const payload = { answers }
  if (form.kind === 'item' && form.itemNumber !== null && form.itemNumber !== undefined) {
    payload.itemNumber = form.itemNumber
    payload.itemVersion = form.itemVersion
    if (form.decisionId) payload.decisionId = form.decisionId
  } else if (form.decisionId) {
    payload.decisionId = form.decisionId
  }
  dec.submitting = true
  dec.errorMessage = null
  dec.conflict = null
  dec.timedOut = false
  dec.sent = false
  dec.waiting = false
  dec.confirmedMessage = null
  dec.activeKey = form.key
  dec.activeItemNumber = form.kind === 'item' ? form.itemNumber : null
  dec.activeItemVersion = form.kind === 'item' ? form.itemVersion : null
  dec.activeDecisionId = form.decisionId || null
  dec.lastPayload = payload
  renderDecisionZone()
  try {
    const answer = await api(`/api/chat/${encodeURIComponent(detail.chatId)}/decision`, {
      method: 'POST',
      body: payload,
      timeout: 20000,
    })
    noteSuccess()
    dec.submitting = false
    dec.sent = true
    dec.waiting = true
    dec.sentAt = Date.now()
    const answeredItemNumber =
      answer && answer.itemNumber !== undefined && answer.itemNumber !== null && Number.isFinite(Number(answer.itemNumber))
        ? Number(answer.itemNumber)
        : form.kind === 'item'
          ? form.itemNumber
          : null
    const answeredDecisionId =
      answer && typeof answer.decisionId === 'string' && answer.decisionId ? answer.decisionId : form.decisionId || null
    dec.activeItemNumber = answeredItemNumber
    dec.activeDecisionId = answeredDecisionId
    renderDecisionZone()
    startDecisionWait(
      detail.chatId,
      {
        key: form.key,
        kind: form.kind,
        itemNumber: answeredItemNumber,
        itemVersion: form.itemVersion,
        decisionId: answeredDecisionId,
      },
      detail,
    )
  } catch (error) {
    dec.submitting = false
    if (error.status === 0) noteFailure()
    if (error.status === 409 && error.code === 'item_changed') {
      dec.conflict = error.message || '该决策项已被更新或已处理，请刷新后重试'
    } else if (error.status === 409 && error.code === 'send_in_flight') {
      dec.errorMessage = '上一次拍板仍在发送中，请稍候再试'
    } else {
      dec.errorMessage = `提交失败：${error.message}`
    }
    renderDecisionZone()
    showToast(dec.conflict || dec.errorMessage)
  }
}

function startDecisionWait(chatId, target, detail) {
  const dec = detail.decision
  if (dec.pollTimer) clearInterval(dec.pollTimer)
  const startedAt = Date.now()
  const tick = async () => {
    if (state.view !== 'detail' || state.detail !== detail) {
      stopDecisionPoll()
      return
    }
    if (!dec.waiting) {
      stopDecisionPoll()
      return
    }
    if (Date.now() - startedAt >= DECISION_WAIT_TIMEOUT_MS) {
      dec.waiting = false
      dec.timedOut = true
      stopDecisionPoll()
      renderDecisionZone()
      return
    }
    try {
      const data = await api(`/api/chat/${encodeURIComponent(chatId)}/decision`, { timeout: 6000 })
      if (state.view !== 'detail' || state.detail !== detail) return
      if (decisionWaitSettled(data, target)) {
        dec.waiting = false
        dec.sent = false
        dec.timedOut = false
        dec.confirmedMessage = '编排 Bot 已确认同步，任务已推进'
        delete dec.noteByItem[target.key]
        stopDecisionPoll()
        renderDecisionZone()
        showToast('编排 Bot 已确认同步')
        await refreshSnapshot({ silent: true })
        if (state.view === 'detail' && state.detail === detail) {
          await loadDecision({ silent: true })
          renderHeader()
          renderDetailMain({ preserveScroll: true })
          renderFooter()
        }
      } else {
        dec.data = data
      }
    } catch {
      /* transient poll failure: keep waiting until the timeout */
    }
  }
  dec.pollTimer = setInterval(() => {
    void tick()
  }, 2000)
}

async function refreshDecision() {
  const detail = state.detail
  if (!detail) return
  const dec = detail.decision
  dec.conflict = null
  dec.errorMessage = null
  dec.timedOut = false
  dec.waiting = false
  dec.sent = false
  dec.activeKey = null
  dec.activeItemNumber = null
  dec.activeItemVersion = null
  dec.activeDecisionId = null
  dec.selections = {}
  dec.noteByItem = {}
  stopDecisionPoll()
  await loadDecision()
}

/* ------------------------------------------------------------------ actions: todos & cards */

function askDeleteTodo(card) {
  const todo = card.todo
  if (!todo) return
  state.modal = {
    type: 'confirm',
    title: '删除待办',
    message: `确认删除待办「${todo.title}」？此操作不可撤销。`,
    confirmLabel: '删除',
    danger: true,
    busy: false,
    error: null,
    onConfirm: async () => {
      const answer = await api(`/api/todo/${encodeURIComponent(todo.id)}`, { method: 'DELETE', timeout: 10000 })
      if (answer && answer.ok === false) throw new Error(answer.message || '删除失败')
      return { message: answer && answer.message ? answer.message : '已删除待办' }
    },
  }
  renderModal()
}

function askStartTodo(card) {
  const todo = card.todo
  if (!todo) return
  state.modal = {
    type: 'confirm',
    title: '开始待办',
    message: `确认开始待办「${todo.title}」？将创建编排会话并进入推进中。`,
    confirmLabel: '开始',
    busy: false,
    error: null,
    onConfirm: async () => {
      if (state.finishingCards.has(card.cardId)) return null
      state.finishingCards.add(card.cardId)
      renderHeader()
      try {
        const answer = await api(`/api/todo/${encodeURIComponent(todo.id)}/start`, { method: 'POST', body: {}, timeout: 60000 })
        if (!answer || answer.ok === false) throw new Error((answer && answer.message) || '开始待办失败')
        const newChatId = answer.newChatId || null
        return {
          message: `已创建编排会话「${todo.title}」`,
          actionLabel: newChatId ? '查看详情' : null,
          action: newChatId
            ? () => {
                void (async () => {
                  await refreshSnapshot({ silent: true })
                  if (!openDetailByChat(newChatId)) showToast('已创建编排会话，请稍后在看板查看')
                })()
              }
            : null,
        }
      } finally {
        state.finishingCards.delete(card.cardId)
        renderHeader()
      }
    },
  }
  renderModal()
}

function openTodoModal(mode, card = null) {
  const todo = mode === 'edit' && card ? card.todo : null
  state.modal = {
    type: 'todo',
    mode,
    id: todo ? todo.id : null,
    title: todo ? todo.title || '' : '',
    description: todo ? todo.description || '' : '',
    targetBot: todo ? todo.targetBot || '' : '',
    projectId: todo && todo.project ? todo.project.id || '' : '',
    busy: false,
    error: null,
  }
  renderModal()
  setTimeout(() => {
    const input = document.getElementById('todo-title')
    if (input) input.focus()
  }, 30)
}

async function submitTodo() {
  const modal = state.modal
  if (!modal || modal.type !== 'todo' || modal.busy) return
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  const title = (modal.title || '').trim()
  if (!title) {
    modal.error = '待办标题不能为空'
    renderModal()
    showToast('待办标题不能为空')
    return
  }
  const projects = (state.snapshot && state.snapshot.projects) || []
  const project = projects.find((entry) => entry.id === modal.projectId) || null
  const body = { title, description: modal.description || '' }
  if (modal.mode === 'edit') {
    body.targetBot = modal.targetBot || ''
    body.project = project
  } else {
    if (modal.targetBot) body.targetBot = modal.targetBot
    if (project) body.project = project
  }
  modal.busy = true
  modal.error = null
  renderModal()
  try {
    const answer =
      modal.mode === 'edit'
        ? await api(`/api/todo/${encodeURIComponent(modal.id)}`, { method: 'PATCH', body, timeout: 10000 })
        : await api('/api/todo', { method: 'POST', body, timeout: 10000 })
    if (answer && answer.ok === false) {
      modal.busy = false
      modal.error = answer.message || '保存失败'
      renderModal()
      return
    }
    noteSuccess()
    state.modal = null
    renderModal()
    showToast(modal.mode === 'edit' ? '已保存待办' : '已创建待办')
    await refreshSnapshot({ silent: true })
  } catch (error) {
    modal.busy = false
    modal.error = `保存失败：${error.message}`
    renderModal()
    showToast(modal.error)
    if (error.status === 0) noteFailure()
  }
}

async function runConfirm() {
  const modal = state.modal
  if (!modal || modal.type !== 'confirm' || modal.busy) return
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  modal.busy = true
  modal.error = null
  renderModal()
  try {
    const result = (await modal.onConfirm()) || {}
    noteSuccess()
    state.modal = null
    renderModal()
    await refreshSnapshot({ silent: true })
    if (result.actionLabel && result.action) {
      showToast(result.message || '操作完成', { label: result.actionLabel, onClick: result.action }, 7000)
    } else if (result.message) {
      showToast(result.message)
    }
  } catch (error) {
    modal.busy = false
    modal.error = error.message || String(error)
    renderModal()
    showToast(modal.error)
    if (error.status === 0) noteFailure()
  }
}

async function startFinishCard(cardId) {
  if (state.finishingCards.has(cardId)) return
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  const card = findCard(cardId)
  if (!card) return
  state.finishingCards.add(cardId)
  renderHeader()
  renderView()
  try {
    const answer = await api(`/api/card/${encodeURIComponent(cardId)}/move`, {
      method: 'POST',
      body: { toLane: 'done' },
      timeout: 60000,
    })
    noteSuccess()
    state.finishingCards.delete(cardId)
    if (answer && answer.requiresInspection === true && answer.inspection) {
      const mode = classifyCloseoutModal(answer.inspection)
      state.modal = {
        type: 'cleanup',
        cardId,
        inspection: answer.inspection,
        mode,
        tierB: false,
        busyAction: null,
        error: null,
        title: card.title,
      }
      renderHeader()
      renderView()
      renderModal()
      return
    }
    renderHeader()
    renderView()
    showToast((answer && answer.message) || '已开始收尾')
    await refreshSnapshot({ silent: true })
  } catch (error) {
    state.finishingCards.delete(cardId)
    renderHeader()
    renderView()
    if (error.status === 0) noteFailure()
    showToast(`完成收尾失败：${error.message}`)
  }
}

async function runCleanupAction(buttonMode) {
  const modal = state.modal
  if (!modal || modal.type !== 'cleanup' || modal.busyAction) return
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  let mode
  let tier = null
  if (buttonMode === 'delegate') {
    mode = 'delegate_closeout_then_clean'
    tier = modal.tierB ? 'B' : 'A'
  } else if (buttonMode === 'keep' || buttonMode === 'stop' || buttonMode === 'clean-keep') {
    mode = 'keep_changes_close_sessions'
  } else if (buttonMode === 'clean-delegate') {
    mode = 'delegate_closeout_then_clean'
    tier = 'B'
  } else {
    return
  }
  modal.busyAction = buttonMode
  modal.error = null
  renderModal()
  try {
    const answer = await api(`/api/card/${encodeURIComponent(modal.cardId)}/cleanup`, {
      method: 'POST',
      body: { cardId: modal.cardId, mode, ...(tier ? { closeoutTier: tier } : {}) },
      timeout: 60000,
    })
    noteSuccess()
    state.modal = null
    renderModal()
    showToast((answer && answer.message) || '已开始收尾')
    await refreshSnapshot({ silent: true })
  } catch (error) {
    modal.busyAction = null
    modal.error = `清理失败：${error.message}`
    renderModal()
    if (error.status === 0) noteFailure()
  }
}

async function retryCloseChats(cardId) {
  if (state.retryingCards.has(cardId)) return
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  state.retryingCards.add(cardId)
  renderHeader()
  renderView()
  try {
    const answer = await api(`/api/card/${encodeURIComponent(cardId)}/retry-close-chats`, { method: 'POST', body: {}, timeout: 15000 })
    noteSuccess()
    showToast((answer && answer.message) || (answer && answer.ok ? '已重试关闭' : '重试关闭失败'))
    await refreshSnapshot({ silent: true })
  } catch (error) {
    if (error.status === 0) noteFailure()
    showToast(`重试关闭失败：${error.message}`)
  } finally {
    state.retryingCards.delete(cardId)
    renderHeader()
    renderView()
  }
}

async function archiveCard(cardId, archived) {
  if (state.archivingCards.has(cardId)) return
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  state.archivingCards.add(cardId)
  renderHeader()
  renderView()
  try {
    await api(`/api/card/${encodeURIComponent(cardId)}/archive`, {
      method: 'POST',
      body: { archived: Boolean(archived) },
      timeout: 10000,
    })
    noteSuccess()
    showToast(archived ? '已归档' : '已取消归档')
    await refreshSnapshot({ silent: true })
  } catch (error) {
    if (error.status === 0) noteFailure()
    showToast(`归档失败：${error.message}`)
  } finally {
    state.archivingCards.delete(cardId)
    renderHeader()
    renderView()
  }
}

/* ------------------------------------------------------------------ actions: issues */

function openIssues() {
  closeWatchdog()
  const issues = state.issues
  issues.open = true
  issues.loading = false
  issues.loaded = false
  issues.issues = []
  issues.error = null
  issues.errors = []
  issues.notice = null
  issues.selectedRepo = 'all'
  issues.selectedLabel = ''
  issues.query = ''
  issues.busyIssueKey = null
  issues.targetBotByIssue = {}
  const root = document.getElementById('drawer-root')
  if (root) root.dataset.signature = ''
  renderDrawer()
  void loadIssues(false)
}

function closeIssues() {
  if (!state.issues.open) return
  state.issues.open = false
  state.issues.seq += 1
  const root = document.getElementById('drawer-root')
  if (root) root.dataset.signature = ''
  renderDrawer()
}

async function loadIssues(refresh = false) {
  if (!state.issues.open) return
  const issues = state.issues
  const seq = ++issues.seq
  issues.loading = true
  issues.notice = null
  renderIssuesList()
  try {
    const params = new URLSearchParams()
    if (refresh) params.set('refresh', '1')
    params.set('limit', '50')
    const data = await api(`/api/issues?${params.toString()}`, { timeout: 15000 })
    if (seq !== issues.seq || !issues.open) return
    issues.loading = false
    issues.loaded = true
    issues.repos = Array.isArray(data.repos) ? data.repos : []
    issues.discovered = Array.isArray(data.discovered) ? data.discovered : []
    issues.issues = Array.isArray(data.issues) ? data.issues : []
    issues.error = data.error || null
    issues.errors = Array.isArray(data.errors) ? data.errors : []
    issues.fetchedAt = data.fetchedAt || Date.now()
    if (
      issues.selectedRepo !== 'all' &&
      !issues.repos.some((repo) => repo.toLowerCase() === issues.selectedRepo.toLowerCase())
    ) {
      issues.selectedRepo = 'all'
    }
    const root = document.getElementById('drawer-root')
    if (root) root.dataset.signature = ''
    renderDrawer()
  } catch (error) {
    if (seq !== issues.seq || !issues.open) return
    issues.loading = false
    issues.loaded = true
    issues.error = { kind: 'unknown', message: `拉取 GitHub Issue 失败：${error.message}`, retryable: true }
    renderIssuesList()
    if (error.status === 0) noteFailure()
  }
}

async function dispatchIssue(issueKey) {
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  const issues = state.issues
  if (issues.busyIssueKey) return
  const row = issues.issues.find((entry) => entry.issueKey === issueKey)
  if (!row) return
  const orchestrator = orchestratorName()
  if (!orchestrator) {
    showToast('请先在电脑端设置中配置编排 Bot')
    return
  }
  const targetBot = issues.targetBotByIssue[issueKey] || ''
  issues.busyIssueKey = issueKey
  issues.notice = null
  renderIssuesList()
  try {
    const answer = await api('/api/issues/dispatch', {
      method: 'POST',
      body: { repo: row.repo, number: row.number, ...(targetBot ? { targetBot } : {}) },
      timeout: 45000,
    })
    noteSuccess()
    issues.busyIssueKey = null
    if (answer && answer.ok) {
      const chatId = answer.newChatId || ''
      if (chatId) row.linked = { chatId, bot: orchestrator }
      renderIssuesList()
      await refreshSnapshot({ silent: true })
      const message = answer.alreadyLinked ? '该 Issue 已有处理中的编排会话' : answer.message || '已创建编排会话'
      if (chatId) {
        showToast(message, {
          label: '查看详情',
          onClick: () => {
            closeIssues()
            if (!openDetailByChat(chatId)) showToast('已创建编排会话，请稍后在看板查看')
          },
        }, 7000)
      } else {
        showToast(message)
      }
    } else {
      const message = (answer && answer.message) || '派单失败'
      issues.notice = message
      renderIssuesList()
      showToast(message)
    }
  } catch (error) {
    issues.busyIssueKey = null
    if (error.status === 0) noteFailure()
    const message = `派单失败：${error.message}`
    issues.notice = message
    renderIssuesList()
    showToast(message)
  }
}

/* ------------------------------------------------------------------ actions: watchdog */

function openWatchdog(options) {
  closeIssues()
  const wd = state.watchdog
  wd.open = true
  wd.legacyExpanded = Boolean(options && options.expandLegacy === true)
  wd.error = null
  wd.notice = null
  wd.noticeChatId = null
  wd.view = (state.snapshot && state.snapshot.watchdog) || wd.view || null
  wd.loaded = false
  const root = document.getElementById('drawer-root')
  if (root) root.dataset.signature = ''
  renderDrawer()
  void loadWatchdog()
}

function closeWatchdog() {
  if (!state.watchdog.open) return
  state.watchdog.open = false
  state.watchdog.error = null
  state.watchdog.notice = null
  state.watchdog.noticeChatId = null
  const root = document.getElementById('drawer-root')
  if (root) root.dataset.signature = ''
  renderDrawer()
}

async function loadWatchdog() {
  if (!state.watchdog.open) return
  const wd = state.watchdog
  wd.loading = true
  renderDrawer()
  try {
    const data = await api('/api/watchdog', { timeout: 8000 })
    if (!wd.open) return
    wd.loading = false
    wd.loaded = true
    if (data && data.watchdog) {
      wd.view = data.watchdog
      if (state.snapshot) state.snapshot.watchdog = data.watchdog
    }
    wd.error = null
    renderDrawer()
    renderHeader()
  } catch (error) {
    if (!wd.open) return
    wd.loading = false
    wd.loaded = true
    wd.error = `读取巡检状态失败：${error.message}`
    renderDrawer()
    if (error.status === 0) noteFailure()
  }
}

async function runWatchdogAction(action, alertId) {
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  const wd = state.watchdog
  if (wd.busy) return
  wd.busy = true
  wd.error = null
  wd.notice = null
  wd.noticeChatId = null
  renderDrawer()
  try {
    let data
    if (action === 'rescan') {
      data = await api('/api/watchdog/run', { method: 'POST', body: {}, timeout: 45000 })
    } else if (action === 'delegate') {
      data = await api('/api/watchdog/delegate', { method: 'POST', body: { alertId }, timeout: 45000 })
    } else if (action === 'act') {
      data = await api('/api/watchdog/action', { method: 'POST', body: { alertId }, timeout: 45000 })
    } else if (action === 'ignore') {
      data = await api('/api/watchdog/ignore', { method: 'POST', body: { alertId, hours: 24 }, timeout: 20000 })
    } else if (action === 'ignore-permanent') {
      data = await api('/api/watchdog/ignore', { method: 'POST', body: { alertId, permanent: true }, timeout: 20000 })
    } else if (action === 'restore-all') {
      data = await api('/api/watchdog/restore', { method: 'POST', body: {}, timeout: 20000 })
    }
    noteSuccess()
    wd.busy = false
    if (data && data.watchdog) {
      wd.view = data.watchdog
      if (state.snapshot) state.snapshot.watchdog = data.watchdog
    }
    if (data && data.ok === false) {
      wd.error = data.message || '巡检操作失败'
      wd.notice = null
    } else {
      wd.notice = (data && data.message) || '操作完成'
      wd.noticeChatId = (data && data.newChatId) || null
      if (action === 'delegate' || action === 'act') {
        await refreshSnapshot({ silent: true })
      }
    }
    renderDrawer()
    renderHeader()
    if (data && data.message) showToast(data.message)
  } catch (error) {
    wd.busy = false
    if (error.status === 0) noteFailure()
    wd.error = `巡检操作失败：${error.message}`
    renderDrawer()
    showToast(wd.error)
  }
}

/* ------------------------------------------------------------------ actions: legacy windows */

async function retryLegacyChat(chatId) {
  if (!chatId) return
  const wd = state.watchdog
  if (wd.legacyBusyChatIds.has(chatId)) return
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  wd.legacyBusyChatIds.add(chatId)
  renderDrawer()
  try {
    const result = await api(legacyChatHttpPath('retry', chatId), {
      method: 'POST',
      body: { chatId },
      timeout: 20000,
    })
    noteSuccess()
    if (result && result.ok) {
      wd.legacyRemovedOptimistic.add(chatId)
      wd.legacyIgnoredOptimistic.delete(chatId)
      wd.legacyReasonOverrides.delete(chatId)
      showToast(sanitizeCleanupReasonText(result.message, chatId) || '已关闭该底层遗留窗口并移出清单')
      await refreshSnapshot({ silent: true })
    } else {
      const reason =
        sanitizeCleanupReasonText((result && (result.reasonText || result.message)) || '', chatId) ||
        '重测关闭仍被拒绝，已保持暂停自动重试'
      wd.legacyReasonOverrides.set(chatId, reason)
      showToast(reason)
    }
  } catch (error) {
    if (error.status === 0) noteFailure()
    showToast(sanitizeCleanupReasonText(error.message, chatId) || '重测关闭失败，已保持暂停自动重试')
  } finally {
    wd.legacyBusyChatIds.delete(chatId)
    if (wd.open) renderDrawer()
    renderHeader()
  }
}

async function ignoreLegacyChat(chatId) {
  if (!chatId) return
  const wd = state.watchdog
  if (wd.legacyBusyChatIds.has(chatId)) return
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  wd.legacyBusyChatIds.add(chatId)
  wd.legacyIgnoredOptimistic.add(chatId)
  renderDrawer()
  try {
    const result = await api(legacyChatHttpPath('ignore', chatId), {
      method: 'POST',
      body: { chatId },
      timeout: 15000,
    })
    noteSuccess()
    if (result && result.ok === false) {
      wd.legacyIgnoredOptimistic.delete(chatId)
      showToast(sanitizeCleanupReasonText(result.message, chatId) || '忽略失败，请稍后重试')
    } else {
      showToast(sanitizeCleanupReasonText(result && result.message, chatId) || '已忽略该底层遗留窗口')
      await refreshSnapshot({ silent: true })
    }
  } catch (error) {
    wd.legacyIgnoredOptimistic.delete(chatId)
    if (error.status === 0) noteFailure()
    showToast(sanitizeCleanupReasonText(error.message, chatId) || '忽略失败，请稍后重试')
  } finally {
    wd.legacyBusyChatIds.delete(chatId)
    if (wd.open) renderDrawer()
    renderHeader()
  }
}

async function restoreLegacyIgnored() {
  const wd = state.watchdog
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  const snapshot = state.snapshot || {}
  const legacyAll = Array.isArray(snapshot.legacyWindows) ? snapshot.legacyWindows : []
  const snapshotIgnored = Array.isArray(snapshot.legacyIgnoredChatIds) ? snapshot.legacyIgnoredChatIds : []
  const visible = legacyAll.filter((item) => item && item.chatId && !wd.legacyRemovedOptimistic.has(item.chatId))
  const split = legacyWindowRows(visible, [...snapshotIgnored, ...wd.legacyIgnoredOptimistic])
  const ids = [
    ...new Set([...split.ignored.map((item) => item.chatId), ...wd.legacyIgnoredOptimistic].filter(Boolean)),
  ]
  if (ids.length === 0) return
  for (const chatId of ids) wd.legacyBusyChatIds.add(chatId)
  renderDrawer()
  let restored = 0
  let lastError = ''
  try {
    for (const chatId of ids) {
      try {
        const result = await api(legacyChatHttpPath('restore', chatId), {
          method: 'POST',
          body: { chatId },
          timeout: 15000,
        })
        if (result && result.ok) {
          restored += 1
          wd.legacyIgnoredOptimistic.delete(chatId)
          if (state.snapshot && Array.isArray(state.snapshot.legacyWindows)) {
            state.snapshot.legacyWindows = state.snapshot.legacyWindows.map((item) =>
              item && item.chatId === chatId ? { ...item, ignored: false } : item,
            )
          }
          if (state.snapshot && Array.isArray(state.snapshot.legacyIgnoredChatIds)) {
            state.snapshot.legacyIgnoredChatIds = state.snapshot.legacyIgnoredChatIds.filter((id) => id !== chatId)
          }
        } else {
          lastError = sanitizeCleanupReasonText(result && result.message, chatId) || '恢复显示失败'
        }
      } catch (error) {
        if (error.status === 0) noteFailure()
        lastError = sanitizeCleanupReasonText(error.message, chatId) || '恢复显示失败，请稍后重试'
      }
    }
    if (restored > 0) {
      showToast(`已恢复 ${restored} 条底层遗留窗口`)
      await refreshSnapshot({ silent: true })
    }
    if (lastError) showToast(lastError)
  } finally {
    for (const chatId of ids) wd.legacyBusyChatIds.delete(chatId)
    if (wd.open) renderDrawer()
    renderHeader()
  }
}

/* ------------------------------------------------------------------ event delegation */

function closeModal() {
  const modal = state.modal
  if (!modal) return
  if (modal.type === 'confirm' && modal.busy) return
  if (modal.type === 'todo' && modal.busy) return
  if (modal.type === 'cleanup' && modal.busyAction) return
  state.modal = null
  renderModal()
}

function handleClick(event) {
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.closest('a')) return

  const backdrop = target.closest('[data-role="modal-backdrop"], [data-role="issues-backdrop"], [data-role="watchdog-backdrop"]')
  if (backdrop && event.target === backdrop) {
    if (backdrop.dataset.role === 'modal-backdrop') {
      // The create/edit todo modal never closes on a backdrop click; confirm/cleanup keep the old behavior.
      if (state.modal && state.modal.type === 'todo') return
      closeModal()
    } else if (backdrop.dataset.role === 'issues-backdrop') closeIssues()
    else closeWatchdog()
    return
  }

  const actionEl = target.closest('[data-action]')
  if (!actionEl) {
    // Clicking a card's blank area opens its detail; inner buttons/anchors are handled above.
    const card = target.closest('.card--clickable')
    if (card && !target.closest('button, a, input, select')) {
      const cardId = card.dataset.cardId
      const found = findCard(cardId)
      if (found && !found.todo) showDetail(cardId, { push: true })
    }
    return
  }
  const action = actionEl.dataset.action
  if (guardDisconnected(action)) return

  switch (action) {
    case 'lane': {
      const lane = actionEl.dataset.lane
      if (!LANES.includes(lane)) return
      state.lane = lane
      renderView()
      renderHeader()
      updateUrl({ push: false })
      return
    }
    case 'refresh':
      void manualRefresh()
      return
    case 'theme':
      cycleTheme()
      return
    case 'back':
      goBack()
      return
    case 'open-card': {
      const cardId = actionEl.dataset.cardId || (actionEl.closest('.card') && actionEl.closest('.card').dataset.cardId)
      const card = findCard(cardId)
      if (card && !card.todo) showDetail(cardId, { push: true })
      return
    }
    case 'go-decision': {
      const cardId = actionEl.dataset.cardId
      const card = findCard(cardId)
      if (card && !card.todo) showDetail(cardId, { push: true })
      return
    }
    case 'open-bot-chat': {
      const cardId = actionEl.dataset.cardId
      const chatId = actionEl.dataset.chatId
      const botName = actionEl.dataset.botName || ''
      const botId = actionEl.dataset.botId || null
      if (cardId && chatId) showBotChat(cardId, chatId, botName, botId, { push: true })
      return
    }
    case 'toggle-workers': {
      const cardId = actionEl.dataset.cardId
      const chatId = actionEl.dataset.chatId
      if (!cardId || !chatId) return
      const key = `${cardId}:${chatId}`
      if (state.expandedWorkers.has(key)) state.expandedWorkers.delete(key)
      else state.expandedWorkers.add(key)
      const scroller = document.getElementById('board-scroll')
      const scrollTop = scroller ? scroller.scrollTop : 0
      renderView()
      const nextScroller = document.getElementById('board-scroll')
      if (nextScroller) nextScroller.scrollTop = scrollTop
      return
    }
    case 'open-worker': {
      const dispatchId = actionEl.dataset.dispatchId
      const cardId = actionEl.dataset.cardId
      if (dispatchId && cardId) {
        showWorker(dispatchId, {
          cardId,
          ownerChatId: actionEl.dataset.ownerChatId || '',
          ownerBotName: actionEl.dataset.ownerBotName || '',
          title: actionEl.dataset.title || '',
          push: true,
        })
      }
      return
    }
    case 'chat-back':
      goBack()
      return
    case 'chat-refresh':
      void loadChatMessages({ autoScroll: true })
      return
    case 'worker-back':
      goBack()
      return
    case 'worker-refresh':
      void loadWorkerTranscript()
      return
    case 'worker-retry':
      void loadWorkerTranscript()
      return
    case 'worker-more':
      void loadWorkerTranscript({ more: true })
      return
    case 'worker-jump': {
      const worker = state.worker
      if (worker && worker.ownerChatId && worker.cardId) {
        showBotChat(worker.cardId, worker.ownerChatId, worker.ownerBotName || '所属 Bot', null, { push: true, from: 'detail' })
      }
      return
    }
    case 'toggle-needs-context': {
      if (!state.detail) return
      state.detail.needsContext.collapsed = !state.detail.needsContext.collapsed
      renderNeedsContext()
      return
    }
    case 'toggle-needs-timeline': {
      if (!state.detail) return
      state.detail.needsContext.timelineOpen = !state.detail.needsContext.timelineOpen
      renderNeedsContext()
      return
    }
    case 'needs-source': {
      if (!state.detail) return
      const source = actionEl.dataset.source === 'downstream' ? 'downstream' : 'orchestrator'
      const nc = state.detail.needsContext
      if (nc.source === source) return
      nc.source = source
      nc.limit = 10
      nc.loaded = false
      nc.timelineOpen = false
      void loadNeedsContext()
      return
    }
    case 'needs-earlier': {
      if (!state.detail) return
      const nc = state.detail.needsContext
      nc.limit = needsYouNextLimit(nc.limit)
      void loadNeedsContext()
      return
    }
    case 'needs-retry':
      void loadNeedsContext()
      return
    case 'toggle-downstream': {
      if (!state.detail) return
      state.detail.downstreamOpen = !state.detail.downstreamOpen
      const list = document.getElementById('downstream-list')
      if (list) list.hidden = !state.detail.downstreamOpen
      actionEl.setAttribute('aria-expanded', state.detail.downstreamOpen ? 'true' : 'false')
      return
    }
    case 'new-todo':
      openTodoModal('create')
      return
    case 'edit-todo': {
      const card = findCard(actionEl.dataset.cardId)
      if (card && card.todo) openTodoModal('edit', card)
      return
    }
    case 'delete-todo': {
      const card = findCard(actionEl.dataset.cardId)
      if (card && card.todo) askDeleteTodo(card)
      return
    }
    case 'start-todo': {
      const card = findCard(actionEl.dataset.cardId)
      if (card && card.todo) askStartTodo(card)
      return
    }
    case 'finish-card': {
      const cardId = actionEl.dataset.cardId
      if (cardId) void startFinishCard(cardId)
      return
    }
    case 'retry-close': {
      const cardId = actionEl.dataset.cardId
      if (cardId) void retryCloseChats(cardId)
      return
    }
    case 'archive-card':
      void archiveCard(actionEl.dataset.cardId, true)
      return
    case 'unarchive-card':
      void archiveCard(actionEl.dataset.cardId, false)
      return
    case 'open-issues':
      openIssues()
      return
    case 'issues-close':
      closeIssues()
      return
    case 'issues-refresh':
    case 'issues-retry':
      void loadIssues(true)
      return
    case 'issues-tag': {
      state.issues.selectedLabel = actionEl.dataset.label || ''
      renderIssuesTags()
      renderIssuesList()
      return
    }
    case 'dispatch-issue':
      void dispatchIssue(actionEl.dataset.issueKey)
      return
    case 'open-issue-chat': {
      const chatId = actionEl.dataset.chatId
      if (chatId) void openIssueChat(chatId)
      return
    }
    case 'open-watchdog':
      openWatchdog()
      return
    case 'open-legacy-windows':
      openWatchdog({ expandLegacy: true })
      return
    case 'watchdog-close':
      closeWatchdog()
      return
    case 'watchdog-rescan':
      void runWatchdogAction('rescan')
      return
    case 'watchdog-delegate':
      void runWatchdogAction('delegate', actionEl.dataset.alertId)
      return
    case 'watchdog-act':
      void runWatchdogAction('act', actionEl.dataset.alertId)
      return
    case 'watchdog-ignore':
      void runWatchdogAction('ignore', actionEl.dataset.alertId)
      return
    case 'watchdog-ignore-permanent':
      void runWatchdogAction('ignore-permanent', actionEl.dataset.alertId)
      return
    case 'watchdog-restore-all':
      void runWatchdogAction('restore-all')
      return
    case 'toggle-legacy':
      state.watchdog.legacyExpanded = !state.watchdog.legacyExpanded
      renderDrawer()
      return
    case 'legacy-retry':
      void retryLegacyChat(actionEl.dataset.chatId)
      return
    case 'legacy-ignore':
      void ignoreLegacyChat(actionEl.dataset.chatId)
      return
    case 'restore-legacy-ignored':
      void restoreLegacyIgnored()
      return
    case 'watchdog-jump-new': {
      const chatId = actionEl.dataset.chatId
      closeWatchdog()
      if (chatId) void openIssueChat(chatId)
      return
    }
    case 'select-option': {
      if (actionEl.disabled) return
      selectOption(
        actionEl.dataset.formKey || actionEl.dataset.itemNumber || '',
        Number(actionEl.dataset.q),
        Number(actionEl.dataset.opt),
        actionEl.dataset.multi === '1',
      )
      return
    }
    case 'submit-decision':
      void submitDecision({
        formKey: actionEl.dataset.formKey || null,
        itemNumber: actionEl.dataset.itemNumber ? Number(actionEl.dataset.itemNumber) : null,
        decisionId: actionEl.dataset.decisionId || null,
      })
      return
    case 'retry-decision':
      void submitDecision({
        formKey: actionEl.dataset.formKey || null,
        itemNumber: actionEl.dataset.itemNumber ? Number(actionEl.dataset.itemNumber) : null,
        decisionId: actionEl.dataset.decisionId || null,
      })
      return
    case 'refresh-decision':
      void refreshDecision()
      return
    case 'decision-prev':
      switchDecisionForm(-1)
      return
    case 'decision-next':
      switchDecisionForm(1)
      return
    case 'refresh-messages':
      void loadMessages({ autoScroll: true })
      return
    case 'scroll-chat': {
      const section = document.getElementById('chat-section')
      if (section && typeof section.scrollIntoView === 'function') section.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }
    case 'toggle-tools': {
      const holder = state.view === 'chat' ? state.chat : state.detail
      if (!holder || !holder.expandedTools) return
      const key = actionEl.dataset.toolKey
      const expanded = holder.expandedTools.has(key)
      if (expanded) holder.expandedTools.delete(key)
      else holder.expandedTools.add(key)
      const wrap = actionEl.parentElement
      const list = wrap ? wrap.querySelector('.tool-list') : null
      actionEl.setAttribute('aria-expanded', expanded ? 'false' : 'true')
      const arrow = actionEl.lastElementChild
      if (arrow) arrow.textContent = expanded ? '▸' : '▾'
      if (list) list.hidden = expanded
      return
    }
    case 'modal-close':
      closeModal()
      return
    case 'confirm-ok':
      void runConfirm()
      return
    case 'todo-submit':
      void submitTodo()
      return
    case 'cleanup-action':
      void runCleanupAction(actionEl.dataset.mode)
      return
    case 'toast-action': {
      const callback = state.toastAction
      state.toastAction = null
      if (state.toastTimer) {
        clearTimeout(state.toastTimer)
        state.toastTimer = null
      }
      const root = document.getElementById('toast-root')
      if (root) root.innerHTML = ''
      if (callback) callback()
      return
    }
    default:
      return
  }
}

function handleChange(event) {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  if (target.dataset.role === 'issues-repo' && target instanceof HTMLSelectElement) {
    state.issues.selectedRepo = target.value || 'all'
    state.issues.selectedLabel = ''
    renderIssuesTags()
    renderIssuesList()
    return
  }
  if (target.dataset.role === 'issue-bot' && target instanceof HTMLSelectElement) {
    const key = target.dataset.issueKey || ''
    state.issues.targetBotByIssue = { ...state.issues.targetBotByIssue, [key]: target.value }
    return
  }
  if (target.dataset.role === 'modal-tier-b' && target instanceof HTMLInputElement) {
    if (state.modal && state.modal.type === 'cleanup') state.modal.tierB = target.checked
    return
  }
  if (target.dataset.modalField && state.modal && state.modal.type === 'todo') {
    const field = target.dataset.modalField
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
      state.modal[field] = target.value
    }
  }
}

function handleInput(event) {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  if (target.dataset.role === 'issues-search' && target instanceof HTMLInputElement) {
    state.issues.query = target.value
    renderIssuesList()
    return
  }
  if (target.dataset.role === 'decision-note' && target instanceof HTMLInputElement) {
    const formKey = typeof target.dataset.formKey === 'string' ? target.dataset.formKey : ''
    if (formKey && state.detail && state.detail.decision) state.detail.decision.noteByItem[formKey] = target.value
    return
  }
  if (target.id === 'followup-input' && target instanceof HTMLInputElement) {
    if (state.view === 'chat' && state.chat) state.chat.followupText = target.value
    else if (state.detail) state.detail.followupText = target.value
    return
  }
  if (target.dataset.modalField && state.modal && state.modal.type === 'todo') {
    const field = target.dataset.modalField
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
      state.modal[field] = target.value
    }
  }
}

function handleSubmit(event) {
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  if (form.id === 'followup-form') {
    event.preventDefault()
    if (state.view === 'chat') void sendChatFollowup()
    else void sendFollowup()
  }
}

function handleAvatarError(event) {
  const target = event.target
  if (!(target instanceof HTMLImageElement)) return
  if (!target.classList.contains('tf-avatar__img')) return
  const wrapper = target.closest('.tf-avatar')
  const botId = wrapper && wrapper.dataset ? wrapper.dataset.avatarBot : ''
  if (botId) avatarNegativeCache.add(String(botId))
  if (target.parentElement) target.remove()
}

function handleAvatarLoad(event) {
  const target = event.target
  if (!(target instanceof HTMLImageElement)) return
  if (target.classList.contains('tf-avatar__img')) target.parentElement?.classList.add('is-loaded')
}

function handleKeydown(event) {
  if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
    const target = event.target
    if (
      target instanceof HTMLElement &&
      target.matches('[role="button"][data-action]') &&
      !target.matches('input, textarea, button, select, a, [contenteditable="true"]')
    ) {
      event.preventDefault()
      target.click()
    }
    return
  }
  if (event.key !== 'Escape') return
  if (state.modal) {
    event.preventDefault()
    closeModal()
    return
  }
  if (state.issues.open) {
    event.preventDefault()
    closeIssues()
    return
  }
  if (state.watchdog.open) {
    event.preventDefault()
    closeWatchdog()
  }
}

/* ------------------------------------------------------------------ boot */

function pickCardForOpen(lane) {
  const cards = cardsOfSnapshot().filter((card) => !card.todo)
  const inLane = cards.filter((card) => card.lane === lane)
  if (inLane.length > 0) {
    if (lane === 'needs_confirm') {
      return inLane.find((card) => Boolean(card.confirmSummary)) || inLane[0]
    }
    return inLane[0]
  }
  return cards.find((card) => card.lane === 'in_progress') || cards[0] || null
}

function handleInitialOpen() {
  if (!state.snapshot) return
  const params = new URLSearchParams(location.search)
  const open = params.get('open')
  const cardParam = params.get('card')
  if (!open && cardParam) {
    const card = findCard(cardParam)
    if (card && !card.todo) {
      showDetail(card.cardId, { push: false, initial: true })
      return
    }
  }
  if (!open) return
  if (open === 'todo') {
    openTodoModal('create')
  } else if (open === 'issues') {
    openIssues()
  } else if (open === 'watchdog') {
    openWatchdog()
  } else if (open === 'decision') {
    state.lane = 'needs_confirm'
    const card = pickCardForOpen('needs_confirm')
    if (card) showDetail(card.cardId, { push: false, initial: true })
    else {
      renderApp()
      updateUrl({ push: false })
    }
  } else if (open === 'detail') {
    const card = pickCardForOpen(state.lane)
    if (card) showDetail(card.cardId, { push: false, initial: true })
    else {
      renderApp()
      updateUrl({ push: false })
    }
  } else if (open === 'bot-chat') {
    const card = (cardParam && findCard(cardParam)) || pickCardForOpen('in_progress')
    if (!card) {
      renderApp()
      return
    }
    const wanted = params.get('chat') || ''
    const participants = activeParticipants(card.participants)
    const target = participants.find((participant) => participant.chatId === wanted) || participants[0] || null
    const chatId = wanted || (target && target.chatId) || card.orchestratorChatId
    const botName = target ? target.botName : '编排主对话'
    const botId = target ? target.botId : card.orchestratorBotId
    showBotChat(card.cardId, chatId, botName, botId, { from: 'board' })
  } else if (open === 'worker') {
    const card = (cardParam && findCard(cardParam)) || pickCardForOpen('in_progress')
    if (!card) {
      renderApp()
      return
    }
    const dispatchId = params.get('dispatch') || ''
    if (!dispatchId) {
      renderApp()
      return
    }
    const participants = activeParticipants(card.participants)
    const target =
      participants.find((participant) =>
        participantDirectWorkers(card, participant).some((worker) => worker.dispatchId === dispatchId),
      ) ||
      participants[0] ||
      null
    const workerEntry = target
      ? participantDirectWorkers(card, target).find((worker) => worker.dispatchId === dispatchId) || null
      : null
    showWorker(dispatchId, {
      cardId: card.cardId,
      ownerChatId: params.get('worker-owner-chat') || (workerEntry && workerEntry.focusTarget && workerEntry.focusTarget.chatId) || (target && target.chatId) || '',
      ownerBotName: params.get('worker-owner-bot') || (workerEntry && workerEntry.ownerBotName) || (target && target.botName) || '',
      title: params.get('worker-title') || (workerEntry && workerEntry.title) || '',
    })
  } else if (open === 'cleanup') {
    const cards = cardsOfSnapshot()
    const lookingCard = cards.find(
      (card) => (card.cleanupIssues || []).some((issue) => issue && issue.kind === 'looking'),
    )
    if (lookingCard) {
      state.lane = lookingCard.lane
      renderApp()
      updateUrl({ push: false })
      return
    }
    const target = cards.find((card) => !card.todo && card.lane !== 'done')
    if (target) {
      renderApp()
      updateUrl({ push: false })
      void startFinishCard(target.cardId)
      return
    }
    renderApp()
  }
  // Remove the transient preview open param while keeping theme/scenario/lane/card.
  const url = new URL(location.href)
  url.searchParams.delete('open')
  history.replaceState(history.state, '', url.pathname + url.search)
}

async function bootstrap() {
  state.loading = true
  renderApp()
  const [snapshotResult, heartbeatResult] = await Promise.allSettled([
    api('/api/snapshot', { timeout: 4000 }),
    api('/api/heartbeat', { timeout: 4000 }),
  ])
  let failures = 0
  let anyOk = false
  if (heartbeatResult.status === 'fulfilled') {
    anyOk = true
    const hb = heartbeatResult.value
    state.lastSignature = hb && typeof hb.signature === 'string' ? hb.signature : null
  } else {
    failures += 1
  }
  if (snapshotResult.status === 'fulfilled') {
    anyOk = true
    state.snapshot = snapshotResult.value
    state.error = null
  } else {
    failures += 1
    state.error = (snapshotResult.reason && snapshotResult.reason.message) || '加载看板失败'
  }
  state.loading = false
  state.failureCount = anyOk ? 0 : failures
  renderApp()
  if (failures >= 2) {
    enterDisconnected()
    return
  }
  if (state.snapshot) {
    handleInitialOpen()
    renderApp()
  }
  startHeartbeat()
}

function registerServiceWorker() {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* HTTP LAN / restricted contexts silently skip PWA installation support */
    })
  })
}

function setupListeners() {
  document.addEventListener('click', handleClick)
  document.addEventListener('change', handleChange)
  document.addEventListener('input', handleInput)
  document.addEventListener('submit', handleSubmit)
  document.addEventListener('keydown', handleKeydown)
  document.addEventListener('error', handleAvatarError, true)
  document.addEventListener('load', handleAvatarLoad, true)
  document.addEventListener('visibilitychange', () => {
    void onVisibilityChange()
  })
  window.addEventListener('online', () => {
    if (!document.hidden) void onVisibilityChange()
  })
}

function init() {
  initTheme()
  const params = new URLSearchParams(location.search)
  const lane = params.get('lane')
  if (LANES.includes(lane)) state.lane = lane
  setupListeners()
  registerServiceWorker()
  renderApp()
  void bootstrap()
}

init()
