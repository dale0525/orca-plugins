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
const DETAIL_STATUS_LABEL = {
  needs_confirm: '已交付·待收尾',
  in_progress: '推进中',
  blocked: '异常阻塞',
  done: '已完成',
}
const THEME_KEY = 'taskflow.mobile.theme'
const RECONNECT_DELAYS = [2000, 4000, 8000, 10000]
const DECISION_WAIT_TIMEOUT_MS = 32000
const DECISION_WAIT_FIRST_POLL_MS = 500
/** Multilevel delegation: mobile bot rows indent up to this depth; deeper levels clamp here. */
const CAP_MOBILE = 3

const ICON_PATHS = {
  'monitor-heart': '<path d="M3 12h3l2.2-5.5 3.6 11L15 12h6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.7" r="0.7" fill="currentColor" stroke="none"/>',
  kanban:
    '<rect x="3" y="4" width="5" height="16" rx="1.2"/><rect x="9.5" y="4" width="5" height="10" rx="1.2"/><rect x="16" y="4" width="5" height="13" rx="1.2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l4.5 4.5"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.6-5.7"/><path d="M20 4.5V9h-4.5"/>',
  'chevron-down': '<path d="M6 9.5l6 6 6-6"/>',
  'chevron-right': '<path d="M9.5 6l6 6-6 6"/>',
  warning: '<path d="M12 3.2 2.6 20h18.8L12 3.2z"/><path d="M12 9.6v4.6"/><path d="M12 17h.01"/>',
  'arrow-right': '<path d="M4 12h15"/><path d="M13.5 6.5 19.5 12l-6 5.5"/>',
  'arrow-left': '<path d="M19 12H5"/><path d="M11 6 5 12l6 6"/>',
  'chevron-left': '<path d="M15 6l-6 6 6 6"/>',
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
  copy:
    '<rect x="8.5" y="8.5" width="11" height="11" rx="1.8"/><path d="M15.5 8.5V6.3a1.8 1.8 0 0 0-1.8-1.8H5.8A1.8 1.8 0 0 0 4 6.3v7.9a1.8 1.8 0 0 0 1.8 1.8h2.7"/>',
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

function $(selector, root = document) {
  return root.querySelector(selector)
}

function $all(selector, root = document) {
  return Array.from(root.querySelectorAll(selector))
}

class ApiError extends Error {
  constructor(message, status = 0, code = 'error', data = null) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.data = data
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
      throw new ApiError(message, response.status, (data && data.error) || 'error', data)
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
  expandedWorkers: new Set(),
  chat: null,
  worker: null,
  theme: 'system',
  finishingCards: new Set(),
  retryingCards: new Set(),
  archivingCards: new Set(),
  detail: null,
  decisionSessions: new Map(),
  chatDrafts: new Map(),
  chatDraftVersions: new Map(),
  chatDraftSeq: 0,
  watchdog: {
    open: false,
    loading: false,
    loaded: false,
    view: null,
    error: null,
    notice: null,
    noticeChatId: null,
    busy: false,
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

function deleteChatDraft(chatId) {
  const id = String(chatId || '')
  if (!id) return
  if (state.chatDrafts instanceof Map) state.chatDrafts.delete(id)
  if (state.chatDraftVersions instanceof Map) state.chatDraftVersions.delete(id)
}

function chatDraftVersionOf(chatId) {
  const id = String(chatId || '')
  if (!id || !(state.chatDraftVersions instanceof Map)) return 0
  return Number(state.chatDraftVersions.get(id)) || 0
}

function pruneChatDrafts() {
  const limit = DECISION_SESSION_LIMIT
  if (!(state.chatDrafts instanceof Map)) state.chatDrafts = new Map()
  if (state.chatDrafts.size <= limit) return
  // Prefer evicting old empty/cleared entries before any unsent non-empty draft.
  for (const [id, draft] of Array.from(state.chatDrafts.entries())) {
    if (state.chatDrafts.size <= limit) return
    const text = draft && typeof draft.text === 'string' ? draft.text : ''
    const now = Boolean(draft && draft.now)
    if (text.trim().length === 0 && !now) {
      state.chatDrafts.delete(id)
      if (state.chatDraftVersions instanceof Map) state.chatDraftVersions.delete(id)
    }
  }
  while (state.chatDrafts.size > limit) {
    const oldest = state.chatDrafts.keys().next().value
    if (oldest === undefined) break
    state.chatDrafts.delete(oldest)
    if (state.chatDraftVersions instanceof Map) state.chatDraftVersions.delete(oldest)
  }
}

function saveChatDraft(chatId, patch = {}) {
  const id = String(chatId || '')
  if (!id) return
  if (!(state.chatDrafts instanceof Map)) state.chatDrafts = new Map()
  if (!(state.chatDraftVersions instanceof Map)) state.chatDraftVersions = new Map()
  const previous = state.chatDrafts.get(id) || { text: '', now: false }
  const next = {
    text: typeof patch.text === 'string' ? patch.text : previous.text,
    now: patch.now === undefined ? Boolean(previous.now) : patch.now === true,
  }
  state.chatDrafts.delete(id)
  if (next.text.length > 0 || next.now) {
    state.chatDraftSeq = (Number(state.chatDraftSeq) || 0) + 1
    state.chatDraftVersions.set(id, state.chatDraftSeq)
    state.chatDrafts.set(id, next)
    pruneChatDrafts()
  } else {
    if (state.chatDraftVersions instanceof Map) state.chatDraftVersions.delete(id)
  }
}

/* ------------------------------------------------------------------ pure helpers (unit-test seam) */
const DECISION_TEXT_MAX_LENGTH = 2000
const DECISION_SESSION_LIMIT = 24

function normalizeDecisionStatus(status) {
  return String(status ?? '')
    .trim()
    .toLowerCase()
    .replace(/-/g, '_')
}

function isNeedsYouStatusModel(status) {
  return normalizeDecisionStatus(status) === 'needs_you'
}

function decisionTextLimitError(text) {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  return trimmed.length > DECISION_TEXT_MAX_LENGTH ? '补充说明过长（最多 2000 字）' : ''
}

function collectItemDecisionIds(item) {
  const ids = []
  const seen = new Set()
  const add = (raw) => {
    const value = typeof raw === 'string' ? raw.trim() : ''
    if (!value || seen.has(value)) return
    seen.add(value)
    ids.push(value)
  }
  if (!item || typeof item !== 'object') return ids
  if (Array.isArray(item.decisionIds)) {
    for (const id of item.decisionIds) add(id)
  }
  const rawQuestion = item.question && typeof item.question === 'object' ? item.question : null
  if (rawQuestion && Array.isArray(rawQuestion.decisions)) {
    for (const entry of rawQuestion.decisions) {
      if (entry && typeof entry === 'object') add(entry.decisionId)
    }
  }
  add(item.decisionId)
  if (ids.length === 0 && rawQuestion) add(rawQuestion.decisionId)
  return ids
}

function decisionFormDecisionIds(form) {
  if (!form || typeof form !== 'object') return []
  const ids = []
  const seen = new Set()
  const add = (raw) => {
    const value = typeof raw === 'string' ? raw.trim() : ''
    if (!value || seen.has(value)) return
    seen.add(value)
    ids.push(value)
  }
  if (Array.isArray(form.decisionIds)) {
    for (const id of form.decisionIds) add(id)
  }
  if (form.decisionId) add(form.decisionId)
  const questions = decisionFormQuestions(form)
  for (const q of questions) {
    if (q && typeof q === 'object') add(q.decisionId)
  }
  return ids
}

function decisionFormFingerprint(form) {
  if (!form || typeof form !== 'object') return ''
  const questions = decisionFormQuestions(form).map((q) => ({
    question: String((q && q.question) || ''),
    multi: Boolean(q && q.multi),
    decisionId: String((q && q.decisionId) || ''),
    options: (Array.isArray(q && q.options) ? q.options : []).map((opt) => ({
      label: String((opt && opt.label) || ''),
      detail: String((opt && opt.detail) || ''),
      recommended: Boolean(opt && opt.recommended === true),
    })),
  }))
  const decisionIds = Array.from(new Set(decisionFormDecisionIds(form))).sort()
  return JSON.stringify({
    kind: form.kind,
    itemNumber: form.itemNumber,
    itemVersion: form.itemVersion,
    decisionId: form.decisionId,
    decisionIds,
    title: String((form.question && form.question.text) || ''),
    gist: String((form.question && form.question.gist) || ''),
    imageCount: Number((form.question && form.question.imageCount) || 0),
    questions,
  })
}

function decisionFormSemanticFingerprint(form) {
  if (!form || typeof form !== 'object') return ''
  const questions = decisionFormQuestions(form).map((q) => ({
    question: String((q && q.question) || ''),
    multi: Boolean(q && q.multi),
    options: (Array.isArray(q && q.options) ? q.options : []).map((opt) => ({
      label: String((opt && opt.label) || ''),
      detail: String((opt && opt.detail) || ''),
      recommended: Boolean(opt && opt.recommended === true),
    })),
  }))
  return JSON.stringify({
    kind: form.kind,
    itemNumber: form.itemNumber ?? null,
    itemVersion: form.itemVersion ?? null,
    title: String((form.question && form.question.text) || ''),
    gist: String((form.question && form.question.gist) || ''),
    imageCount: Number((form.question && form.question.imageCount) || 0),
    questions,
  })
}

function decisionSemanticFingerprintFromBaseline(previousFingerprint) {
  let parsed
  try {
    parsed = JSON.parse(previousFingerprint)
  } catch {
    return ''
  }
  if (!parsed || typeof parsed !== 'object') return ''
  const questions = (Array.isArray(parsed.questions) ? parsed.questions : []).map((q) => ({
    question: String((q && q.question) || ''),
    multi: Boolean(q && q.multi),
    options: (Array.isArray(q && q.options) ? q.options : []).map((opt) => ({
      label: String((opt && opt.label) || ''),
      detail: String((opt && opt.detail) || ''),
      recommended: Boolean(opt && opt.recommended === true),
    })),
  }))
  return JSON.stringify({
    kind: parsed.kind,
    itemNumber: parsed.itemNumber ?? null,
    itemVersion: parsed.itemVersion ?? null,
    title: String(parsed.title || ''),
    gist: String(parsed.gist || ''),
    imageCount: Number(parsed.imageCount) || 0,
    questions,
  })
}

/** Keep a waiting lock when only its bound decisionIds shrank (partial early close) with same semantics. */
function decisionWaitingShrinkCompatible(waiting, form, previousFingerprint) {
  if (!waiting || typeof waiting !== 'object' || !form || typeof form !== 'object') return false
  const normalizeVersion = (value) =>
    value === null || value === undefined
      ? null
      : Number.isFinite(Number(value))
        ? Number(value)
        : null
  if (normalizeVersion(waiting.itemVersion) !== normalizeVersion(form.itemVersion)) return false
  if (decisionFormSemanticFingerprint(form) !== decisionSemanticFingerprintFromBaseline(previousFingerprint)) {
    return false
  }
  const waitingIds = Array.isArray(waiting.decisionIds)
    ? waiting.decisionIds.map((id) => String(id || '').trim()).filter(Boolean)
    : []
  const nextIds = decisionFormDecisionIds(form)
  if (waitingIds.length === 0) return false
  if (!nextIds.every((id) => waitingIds.includes(id))) return false
  return true
}

function sourceBindingKey(form) {
  if (!form || typeof form !== 'object') return ''
  return JSON.stringify({
    decisionId: String(form.decisionId || ''),
    downstreamChatId: String(form.downstreamChatId || ''),
    downstreamBotName: String(form.downstreamBotName || ''),
  })
}

function reconcileSettledDecisionKeysModel(settledKeys, incomingForms) {
  const records = settledKeys && typeof settledKeys === 'object' ? settledKeys : {}
  const list = Array.isArray(incomingForms) ? incomingForms : []
  const incomingByKey = new Map(list.map((form) => [form && form.key, form]))
  const dropKeys = new Set()
  const clearedKeys = []
  for (const [key, record] of Object.entries(records)) {
    const incoming = incomingByKey.get(key)
    if (!incoming) {
      dropKeys.add(key)
      continue
    }
    if (!record || typeof record !== 'object') {
      clearedKeys.push(key)
      continue
    }
    const incomingVersion =
      incoming.kind === 'item' &&
      incoming.itemNumber !== null &&
      incoming.itemNumber !== undefined &&
      Number.isFinite(Number(incoming.itemVersion))
        ? Number(incoming.itemVersion)
        : null
    const recordVersion =
      record.version !== null &&
      record.version !== undefined &&
      Number.isFinite(Number(record.version))
        ? Number(record.version)
        : null
    const recordFingerprint = typeof record.fingerprint === 'string' ? record.fingerprint : ''
    const sameFingerprint = Boolean(recordFingerprint) && decisionFormFingerprint(incoming) === recordFingerprint
    const sameVersion = recordVersion === incomingVersion
    if (sameFingerprint && sameVersion) dropKeys.add(key)
    else clearedKeys.push(key)
  }
  return { dropKeys: Array.from(dropKeys), clearedKeys }
}

function decisionRawItemKey(item) {
  if (!item || typeof item !== 'object') return ''
  const number = Number(item.number)
  if (!Number.isFinite(number)) return ''
  return `item:${Math.trunc(number)}`
}

function decisionRawStoredKey(stored) {
  if (!stored || typeof stored !== 'object') return ''
  const id = typeof stored.decisionId === 'string' ? stored.decisionId.trim() : ''
  return id ? `stored:${id}` : ''
}

// Per-item merge: updates items/stored decisions found in the incoming response while keeping
// previously-known items the response omitted (unless explicitly dropped), so refreshing or
// polling one card can never overwrite another card's in-progress draft snapshot.
function mergeDecisionDataModel(previousData, incomingData, options) {
  const previous = previousData && typeof previousData === 'object' ? previousData : {}
  const incoming = incomingData && typeof incomingData === 'object' ? incomingData : {}
  const opts = options && typeof options === 'object' ? options : {}
  const dropKeys = new Set(Array.isArray(opts.dropKeys) ? opts.dropKeys.map(String) : [])
  const replace = opts.replace === true
  const incomingItems = Array.isArray(incoming.items) ? incoming.items : []
  const incomingStored = Array.isArray(incoming.storedDecisions) ? incoming.storedDecisions : []
  const prevItems = Array.isArray(previous.items) ? previous.items : []
  const prevStored = Array.isArray(previous.storedDecisions) ? previous.storedDecisions : []
  const absorbedStoredKeys = new Set()
  for (const item of incomingItems) {
    for (const id of collectItemDecisionIds(item)) absorbedStoredKeys.add(`stored:${id}`)
  }

  const items = []
  const storedDecisions = []
  const seenItems = new Set()
  const seenStored = new Set()
  for (const item of incomingItems) {
    const key = decisionRawItemKey(item)
    if (!key) continue
    if (dropKeys.has(key)) continue
    if (seenItems.has(key)) continue
    seenItems.add(key)
    items.push(item)
  }
  for (const stored of incomingStored) {
    const key = decisionRawStoredKey(stored)
    if (!key) continue
    if (dropKeys.has(key) || absorbedStoredKeys.has(key)) continue
    if (seenStored.has(key)) continue
    seenStored.add(key)
    storedDecisions.push(stored)
  }
  if (!replace) {
    for (const item of prevItems) {
      const key = decisionRawItemKey(item)
      if (!key || seenItems.has(key) || dropKeys.has(key)) continue
      seenItems.add(key)
      items.push(item)
    }
    for (const stored of prevStored) {
      const key = decisionRawStoredKey(stored)
      if (!key || seenStored.has(key) || dropKeys.has(key) || absorbedStoredKeys.has(key)) continue
      seenStored.add(key)
      storedDecisions.push(stored)
    }
  }
  const boundItemIds = new Set()
  for (const item of items) {
    for (const id of collectItemDecisionIds(item)) boundItemIds.add(id)
  }
  const storedAfterAbsorb = storedDecisions.filter((stored) => {
    const id = typeof stored?.decisionId === 'string' ? stored.decisionId.trim() : ''
    return !id || !boundItemIds.has(id)
  })
  const closed =
    typeof incoming.closed === 'boolean'
      ? incoming.closed
      : typeof previous.closed === 'boolean'
        ? previous.closed
        : undefined
  return {
    ...(typeof closed === 'boolean' ? { closed } : {}),
    items,
    storedDecisions: storedAfterAbsorb,
  }
}

function decisionConflictIndexModel(planKeys, conflicts, forms) {
  const keys = Array.isArray(planKeys) ? planKeys.map(String) : []
  const list = Array.isArray(conflicts) ? conflicts : []
  const formList = Array.isArray(forms) ? forms : []
  const mapped = {}
  let invalid = false
  if (list.length === 0) invalid = true
  const matchPlanKey = (conflict) => {
    const rawIndex = conflict && typeof conflict === 'object' ? conflict.index : undefined
    if (
      typeof rawIndex === 'number' &&
      Number.isInteger(rawIndex) &&
      rawIndex >= 0 &&
      rawIndex < keys.length &&
      keys[rawIndex]
    ) {
      return keys[rawIndex]
    }
    if (!conflict || typeof conflict !== 'object') return ''
    const rawItem = Number(conflict.itemNumber)
    const conflictItemNumber =
      conflict.itemNumber !== undefined &&
      conflict.itemNumber !== null &&
      conflict.itemNumber !== '' &&
      Number.isFinite(rawItem)
        ? Math.trunc(rawItem)
        : null
    const conflictDecisionId = typeof conflict.decisionId === 'string' ? conflict.decisionId.trim() : ''
    if (conflictItemNumber === null && !conflictDecisionId) return ''
    for (const key of keys) {
      const form = formList.find((entry) => entry && String(entry.key) === key)
      if (form) {
        const formItemNumber =
          form.itemNumber !== null && form.itemNumber !== undefined && Number.isFinite(Number(form.itemNumber))
            ? Number(form.itemNumber)
            : null
        const formDecisionIds = decisionFormDecisionIds(form)
        if (conflictItemNumber !== null && formItemNumber !== null && formItemNumber === conflictItemNumber) {
          return key
        }
        if (
          conflictDecisionId &&
          (formDecisionIds.includes(conflictDecisionId) || String(form.decisionId || '') === conflictDecisionId)
        ) {
          return key
        }
      }
      if (conflictItemNumber !== null && key === `item:${conflictItemNumber}`) return key
      if (conflictDecisionId && key === `stored:${conflictDecisionId}`) return key
    }
    return ''
  }
  for (const conflict of list) {
    const key = matchPlanKey(conflict)
    if (!key) {
      invalid = true
      continue
    }
    mapped[key] = {
      code: String((conflict && conflict.code) || 'item_changed'),
      message: String((conflict && conflict.message) || '该待确认项已更新，请刷新后重试'),
      currentVersion: conflict && conflict.currentVersion,
    }
  }
  return { mapped, invalid }
}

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
        isNeedsYouStatusModel(p.status) ||
        p.status === 'blocked' ||
        p.status === 'failed'),
  )
}

function participantDirectWorkers(card, participant) {
  if (!participant) return []
  const hasDirectArray = Array.isArray(participant.directActiveWorkers)
  const hasDirectCount = typeof participant.directActiveWorkerCount === 'number'
  const merged = []
  const byId = new Map()
  const add = (worker, preferEmbedded) => {
    if (!worker) return
    const dispatchId = String(worker.dispatchId || '').trim().replace(/^worker:/, '')
    if (!dispatchId) return
    const rawState = String(worker.state || '').trim().toLowerCase()
    const state = rawState === 'blocked' ? 'blocked' : rawState === 'waiting' ? 'waiting' : 'working'
    const existing = byId.get(dispatchId)
    if (!existing) {
      const entry = {
        ...worker,
        dispatchId,
        title: worker.title || dispatchId,
        state,
        elapsedMs: Number.isFinite(worker.elapsedMs) ? worker.elapsedMs : 0,
      }
      byId.set(dispatchId, entry)
      merged.push(entry)
      return
    }
    const existingWaiting = existing.state === 'waiting' || existing.state === 'blocked'
    const nextWaiting = state === 'waiting' || state === 'blocked'
    if ((preferEmbedded && !existingWaiting && nextWaiting) || (state === 'blocked' && existing.state !== 'blocked')) {
      existing.state = state
      if (!existing.title || existing.title === dispatchId) existing.title = worker.title || dispatchId
    }
  }
  if (hasDirectArray) {
    for (const worker of participant.directActiveWorkers) add(worker, false)
  }
  const embedded = card && Array.isArray(card.embeddedNodes) ? card.embeddedNodes : []
  for (const entry of embedded) {
    if (
      !entry ||
      entry.kind !== 'worker' ||
      entry.parentNodeId !== `session:${participant.chatId}` ||
      (entry.status !== 'working' && entry.status !== 'waiting' && entry.status !== 'blocked')
    ) {
      continue
    }
    // An explicitly empty direct projection does not resurrect stale embedded working nodes, but
    // embedded waiting/blocked workers are always merged so permission entry points never vanish.
    const explicitEmptyDirect =
      (hasDirectArray && participant.directActiveWorkers.length === 0) ||
      (hasDirectCount && participant.directActiveWorkerCount <= 0)
    if (explicitEmptyDirect && entry.status === 'working') continue
    const dispatchId = String(entry.nodeId || '').replace(/^worker:/, '')
    add(
      {
        dispatchId,
        title: entry.title || entry.botName || dispatchId,
        state: entry.status,
        elapsedMs: entry.startedAt && entry.startedAt > 0 ? Math.max(0, Date.now() - entry.startedAt) : 0,
        agent: entry.agent || entry.botName || '',
        focusTarget: entry.focusTarget || { kind: 'worker' },
      },
      true,
    )
  }
  if (merged.length > 0) return merged
  if (!hasDirectArray && !hasDirectCount) {
    const active = Array.isArray(participant.activeWorkers) ? participant.activeWorkers : []
    return active.filter((worker) => worker && worker.ownerBotName && worker.ownerBotName === participant.botName)
  }
  return []
}

function participantDirectWorkerCount(card, participant) {
  if (!participant) return 0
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
  if (options.includeOrchestratorBrief === true) params.set('includeOrchestratorBrief', 'true')
  if (options.includeEarlier === true) params.set('includeEarlier', 'true')
  if (options.earlierBeforeIndex !== undefined && options.earlierBeforeIndex !== null) {
    const beforeIndex = Number(options.earlierBeforeIndex)
    if (Number.isFinite(beforeIndex) && beforeIndex >= 0) {
      params.set('earlierBeforeIndex', String(Math.trunc(beforeIndex)))
    }
  }
  if (typeof options.earlierBeforeAnchor === 'string' && options.earlierBeforeAnchor.trim().length > 0) {
    params.set('earlierBeforeAnchor', options.earlierBeforeAnchor.trim())
  }
  if (options.earlierLimit !== undefined && options.earlierLimit !== null) {
    const earlierLimit = Number(options.earlierLimit)
    if (Number.isFinite(earlierLimit)) {
      params.set('earlierLimit', String(Math.min(50, Math.max(1, Math.trunc(earlierLimit)))))
    }
  }
  return `/api/chat/${encodeURIComponent(String(chatId || ''))}/needs-you-context?${params.toString()}`
}

function orchestratorBriefBotName(brief) {
  const raw = brief && typeof brief.botName === 'string' ? brief.botName.trim() : ''
  return raw || '编排助手'
}

function orchestratorBriefLatestEntries(brief) {
  const burst = brief && Array.isArray(brief.latestBurst) ? brief.latestBurst : []
  return burst.filter(
    (entry) =>
      entry &&
      typeof entry === 'object' &&
      typeof entry.markdown === 'string' &&
      entry.markdown.trim().length > 0,
  )
}

function orchestratorAnchorHash(role, markdown) {
  const input = `${String(role || '')}\0${String(markdown || '')}`
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function orchestratorEntryAnchor(entry) {
  const index = entry && entry.index !== undefined && entry.index !== null ? Number(entry.index) : 0
  const safeIndex = Number.isFinite(index) && index > 0 ? Math.trunc(index) : 0
  const role = entry && typeof entry.role === 'string' ? entry.role : ''
  const markdown = entry && typeof entry.markdown === 'string' ? entry.markdown : ''
  return `${safeIndex}:${orchestratorAnchorHash(role, markdown)}`
}

function mergeOrchestratorEarlierEntries(existing, incoming) {
  const older = Array.isArray(incoming) ? incoming : []
  const current = Array.isArray(existing) ? existing : []
  // Never dedupe by role+markdown: repeated short messages are distinct turns. The server's
  // context anchor guarantees each earlier page ends strictly before the previous boundary.
  const merged = []
  for (const entry of older) {
    if (entry && typeof entry === 'object') merged.push(entry)
  }
  for (const entry of current) {
    if (entry && typeof entry === 'object') merged.push(entry)
  }
  return merged
}

function orchestratorEarlierAnchor(entries) {
  const list = Array.isArray(entries) ? entries : []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    if (typeof entry.markdown !== 'string' || entry.markdown.trim().length === 0) continue
    return orchestratorEntryAnchor(entry)
  }
  return null
}

function orchestratorEarlierCursor(entries) {
  const list = Array.isArray(entries) ? entries : []
  let cursor = null
  for (const entry of list) {
    if (!entry || entry.index === undefined || entry.index === null) continue
    const index = Number(entry.index)
    if (!Number.isFinite(index)) continue
    if (cursor === null || index < cursor) cursor = index
  }
  return cursor
}

function orchestratorBriefOverflows(body) {
  if (!body) return false
  const scrollHeight = Number(body.scrollHeight) || 0
  const clientHeight = Number(body.clientHeight) || 0
  return scrollHeight > clientHeight + 8
}

function decisionNormalizeOptions(rawOptions) {
  const list = Array.isArray(rawOptions) ? rawOptions : []
  const options = []
  for (const option of list) {
    if (!option || typeof option !== 'object') continue
    const label = typeof option.label === 'string' ? option.label.trim() : ''
    if (!label) continue
    const detail = typeof option.detail === 'string' ? option.detail.trim() : ''
    options.push({
      label,
      ...(detail ? { detail } : {}),
      ...(option.recommended === true ? { recommended: true } : {}),
    })
  }
  return options
}

function decisionFormsModel(data) {
  const source = data && typeof data === 'object' ? data : {}
  const forms = []
  const usedDecisionIds = new Set()
  const items = Array.isArray(source.items) ? source.items : []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    for (const id of collectItemDecisionIds(item)) usedDecisionIds.add(id)
    if (!isNeedsYouStatusModel(item.status)) continue
    const rawNumber = Number(item.number)
    const rawVersion = Number(item.version)
    if (!Number.isFinite(rawNumber)) continue
    const itemNumber = Math.trunc(rawNumber)
    const itemVersion = Number.isFinite(rawVersion) ? Math.max(0, Math.trunc(rawVersion)) : 0
    const rawQuestion = item.question && typeof item.question === 'object' ? item.question : null
    const decisions = []
    if (rawQuestion && Array.isArray(rawQuestion.decisions)) {
      for (const entry of rawQuestion.decisions) {
        if (!entry || typeof entry !== 'object') continue
        const questionText = typeof entry.question === 'string' ? entry.question.trim() : ''
        if (!questionText) continue
        const entryDecisionId = typeof entry.decisionId === 'string' ? entry.decisionId.trim() : ''
        const entryContext = typeof entry.context === 'string' ? entry.context.trim() : ''
        decisions.push({
          question: questionText,
          options: decisionNormalizeOptions(entry.options),
          multi: entry.multi === true,
          ...(entryDecisionId ? { decisionId: entryDecisionId } : {}),
          ...(entryContext ? { context: entryContext } : {}),
        })
      }
    }
    const decisionIds = collectItemDecisionIds(item)
    const decisionId = decisionIds.length === 1 ? decisionIds[0] : null
    const text = String(
      (rawQuestion && rawQuestion.text) || item.title || (decisions[0] && decisions[0].question) || '待确认',
    ).trim()
    const gist = rawQuestion && typeof rawQuestion.gist === 'string' ? rawQuestion.gist.trim() : ''
    const question = {
      text,
      gist,
      decisions,
      imageCount: rawQuestion && Number(rawQuestion.imageCount) > 0 ? Math.floor(Number(rawQuestion.imageCount)) : 0,
    }
    const sourceChain = Array.isArray(item.sourceChain)
      ? item.sourceChain.filter((hop) => hop && typeof hop === 'object')
      : []
    const downstreamChatId =
      typeof item.downstreamChatId === 'string' && item.downstreamChatId.trim()
        ? item.downstreamChatId.trim()
        : null
    const downstreamBotName =
      typeof item.downstreamBotName === 'string' ? item.downstreamBotName.trim() : ''
    const rawCoreSummary = typeof item.coreSummary === 'string' ? item.coreSummary.trim() : ''
    const normalizeSummaryText = (value) =>
      String(value || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
    const excludedSummaryTexts = new Set(
      [
        item.title,
        text,
        ...decisions.flatMap((entry) => [
          entry.question,
          entry.context,
          ...(Array.isArray(entry.options) ? entry.options.map((option) => option && option.label) : []),
        ]),
      ]
        .map(normalizeSummaryText)
        .filter((value) => value.length > 0),
    )
    const normalizedGist = normalizeSummaryText(gist)
    const coreSummary =
      decisionIds.length >= 2
        ? gist && !excludedSummaryTexts.has(normalizedGist)
          ? gist
          : ''
        : rawCoreSummary || gist
    forms.push({
      key: `item:${itemNumber}`,
      kind: 'item',
      itemNumber,
      itemVersion,
      decisionId,
      ...(decisionIds.length > 0 ? { decisionIds } : {}),
      item: { number: itemNumber, title: String(item.title || text), status: 'needs_you', version: itemVersion },
      question,
      coreSummary,
      sourceChain,
      downstreamChatId,
      downstreamBotName,
    })
  }
  const storedList = Array.isArray(source.storedDecisions) ? source.storedDecisions : []
  for (const stored of storedList) {
    if (!stored || typeof stored !== 'object' || stored.status !== 'open') continue
    const decisionId = typeof stored.decisionId === 'string' ? stored.decisionId.trim() : ''
    if (!decisionId || usedDecisionIds.has(decisionId)) continue
    const ask = String(stored.ask || '待确认').trim() || '待确认'
    const context = typeof stored.context === 'string' ? stored.context.trim() : ''
    const downstreamChatId =
      typeof stored.downstreamChatId === 'string' && stored.downstreamChatId.trim()
        ? stored.downstreamChatId.trim()
        : null
    const downstreamBotName =
      typeof stored.downstreamBotName === 'string' ? stored.downstreamBotName.trim() : ''
    forms.push({
      key: `stored:${decisionId}`,
      kind: 'stored',
      itemNumber: null,
      itemVersion: null,
      decisionId,
      decisionIds: [decisionId],
      item: { number: null, title: ask, status: 'needs_you', version: 0 },
      question: {
        text: ask,
        gist: context,
        decisions: [
          {
            question: ask,
            options: decisionNormalizeOptions(stored.options),
            multi: stored.multi === true,
          },
        ],
        imageCount: 0,
      },
      coreSummary: context,
      sourceChain: Array.isArray(stored.sourceChain)
        ? stored.sourceChain.filter((hop) => hop && typeof hop === 'object')
        : [],
      downstreamChatId,
      downstreamBotName,
    })
  }
  return forms
}

function decisionFormQuestions(form) {
  const question = (form && form.question) || {}
  const decisions = Array.isArray(question.decisions) ? question.decisions : []
  if (decisions.length > 0) return decisions
  return [
    {
      question: String(question.text || (form && form.item && form.item.title) || '请填写你的决定'),
      options: [],
      multi: false,
    },
  ]
}

function decisionSourceLabelModel(form, fallbackName) {
  const chain = form && Array.isArray(form.sourceChain) ? form.sourceChain : []
  const originHop = chain.find((hop) => hop && hop.role === 'originator')
  const relayHop = chain.find((hop) => hop && hop.role === 'relay')
  const origin =
    (originHop && typeof originHop.botName === 'string' && originHop.botName.trim()) ||
    (form && typeof form.downstreamBotName === 'string' && form.downstreamBotName.trim()) ||
    ''
  const relay = (relayHop && typeof relayHop.botName === 'string' && relayHop.botName.trim()) || ''
  if (origin && relay && origin !== relay) return `${origin} 发起 · ${relay} 转呈`
  if (origin) return `${origin} 发起`
  return fallbackName || '编排助手'
}

function decisionSummaryIsLong(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().length > 60
}

function decisionCardStatusModel(form, selections, textByQuestion) {
  const questions = decisionFormQuestions(form)
  let anySelected = false
  let anyNonRecommended = false
  let anyText = false
  for (let qi = 0; qi < questions.length; qi += 1) {
    const q = questions[qi] || {}
    const options = Array.isArray(q.options) ? q.options : []
    const key = `${form.key}:${qi}`
    const rawSelected = selections && Array.isArray(selections[key]) ? selections[key] : []
    const selected = rawSelected.filter(
      (index) => Number.isInteger(index) && index >= 0 && index < options.length,
    )
    if (selected.length > 0) {
      anySelected = true
      if (selected.some((index) => !(options[index] && options[index].recommended === true))) anyNonRecommended = true
    }
    const text = textByQuestion ? textByQuestion[key] : ''
    if (typeof text === 'string' && text.trim().length > 0) anyText = true
  }
  if (anySelected) {
    return anyNonRecommended
      ? { key: 'selected', label: '已选选项', filled: true }
      : { key: 'recommended', label: '已选推荐', filled: true }
  }
  if (anyText) return { key: 'freetext', label: '自定义回复已就绪', filled: true }
  return { key: 'pending', label: '待作答', filled: false }
}

function decisionSubmitPlanModel(forms, selections, textByQuestion) {
  const list = Array.isArray(forms) ? forms : []
  const entries = []
  const formKeys = []
  let incomplete = 0
  for (const form of list) {
    const questions = decisionFormQuestions(form)
    const boundIds = decisionFormDecisionIds(form)
    const multiDecision = boundIds.length >= 2
    const singleDecisionId = multiDecision
      ? ''
      : form.decisionId || (boundIds.length === 1 ? boundIds[0] : '')
    const boundQuestionIndexes = []
    for (let qi = 0; qi < questions.length; qi += 1) {
      const q = questions[qi] || {}
      const qid = typeof q.decisionId === 'string' ? q.decisionId.trim() : ''
      if (qid && boundIds.includes(qid)) boundQuestionIndexes.push(qi)
    }
    if (boundQuestionIndexes.length === 0 && multiDecision && questions.length >= 2) {
      for (let qi = 0; qi < questions.length; qi += 1) boundQuestionIndexes.push(qi)
    }
    const answers = []
    let allBoundAnswered = true
    for (let qi = 0; qi < questions.length; qi += 1) {
      const q = questions[qi] || {}
      const options = Array.isArray(q.options) ? q.options : []
      const key = `${form.key}:${qi}`
      const rawSelected = selections && Array.isArray(selections[key]) ? selections[key] : []
      const unique = [...new Set(rawSelected)]
        .filter((index) => Number.isInteger(index) && index >= 0 && index < options.length)
        .sort((a, b) => a - b)
      const selected = q.multi ? unique : unique.slice(0, 1)
      const rawText = textByQuestion ? textByQuestion[key] : ''
      const text = typeof rawText === 'string' ? rawText.trim() : ''
      const answered = selected.length > 0 || Boolean(text)
      if (boundQuestionIndexes.includes(qi) && !answered) allBoundAnswered = false
      if (!answered) continue
      const answerDecisionId =
        multiDecision && q && typeof q.decisionId === 'string' ? q.decisionId.trim() : ''
      answers.push({
        questionIndex: qi,
        optionIndexes: selected,
        ...(text ? { text } : {}),
        ...(answerDecisionId ? { decisionId: answerDecisionId } : {}),
      })
    }
    if (answers.length === 0) continue
    if (boundQuestionIndexes.length > 0 && !allBoundAnswered) {
      incomplete += 1
      continue
    }
    if (form.kind === 'item' && form.itemNumber !== null && form.itemNumber !== undefined) {
      const number = Number(form.itemNumber)
      if (!Number.isInteger(number)) continue
      const rawVersion = Number(form.itemVersion)
      const version = Number.isFinite(rawVersion) ? Math.max(0, Math.trunc(rawVersion)) : 0
      entries.push({
        itemNumber: number,
        itemVersion: version,
        ...(multiDecision ? { decisionIds: boundIds } : singleDecisionId ? { decisionId: singleDecisionId } : {}),
        answers,
      })
      formKeys.push(form.key)
    } else if (multiDecision) {
      entries.push({
        decisionIds: boundIds,
        answers,
      })
      formKeys.push(form.key)
    } else if (singleDecisionId) {
      entries.push({
        decisionId: singleDecisionId,
        answers,
      })
      formKeys.push(form.key)
    }
  }
  return { entries, formKeys, filled: entries.length, total: list.length, incomplete }
}

function decisionBatchSignature(entries) {
  return JSON.stringify(Array.isArray(entries) ? entries : [])
}

function resolveDecisionClientRequestId(previousId, previousSignature, nextSignature, makeId) {
  if (
    typeof previousId === 'string' &&
    previousId.trim().length > 0 &&
    previousSignature === nextSignature
  ) {
    return { clientRequestId: previousId.trim(), signature: nextSignature, reused: true }
  }
  const generated = typeof makeId === 'function' ? String(makeId() || '').trim() : ''
  const clientRequestId = (generated || `mobile-dec-${Date.now()}`).slice(0, 128)
  return { clientRequestId, signature: nextSignature, reused: false }
}

function resolveDetailClosedModel(decisionData, needsContextData, messagesData, sourceClosed) {
  for (const data of [decisionData, needsContextData, messagesData]) {
    if (data && typeof data.closed === 'boolean') return data.closed
  }
  if (typeof sourceClosed === 'boolean') return sourceClosed
  return false
}

function decisionDataVersionRegressedModel(previousVersions, data) {
  const versions = previousVersions && typeof previousVersions === 'object' ? previousVersions : {}
  const forms = decisionFormsModel(data)
  for (const form of forms) {
    if (form.kind !== 'item' || form.itemNumber === null || form.itemNumber === undefined) continue
    const nextVersion = Number(form.itemVersion)
    const previousVersion = Number(versions[form.key])
    if (Number.isFinite(nextVersion) && Number.isFinite(previousVersion) && nextVersion < previousVersion) {
      return true
    }
  }
  return false
}

function decisionSessionEvictableModel(session) {
  if (!session || typeof session !== 'object' || !session.decision) return false
  const dec = session.decision
  if (dec.submitting || dec.activeSubmit) return false
  if (dec.refreshingItemKey || dec.refreshingRequestSeq) return false
  if (dec.pollTimer || dec.timeoutTimer) return false
  if (Object.keys(dec.waitingByKey || {}).length > 0) return false
  if (Object.keys(dec.conflicts || {}).length > 0) return false
  if (Object.keys(dec.staleForms || {}).length > 0) return false
  if (dec.draftKeys instanceof Set) {
    if (dec.draftKeys.size > 0) return false
  } else if (Object.values(dec.selections || {}).some((value) => Array.isArray(value) && value.length > 0)) {
    return false
  }
  if (Object.values(dec.textByQuestion || {}).some((value) => typeof value === 'string' && value.trim().length > 0)) {
    return false
  }
  const nc = session.needsContext
  if (nc && nc.sourceLoadingKey) return false
  return true
}

function decisionWaitSettledModel(data, target) {
  if (!data || !target) return false
  const items = Array.isArray(data.items) ? data.items : []
  const storedDecisions = Array.isArray(data.storedDecisions) ? data.storedDecisions : []
  const targetDecisionIds = []
  const seenTargetIds = new Set()
  const addTargetId = (raw) => {
    const value = typeof raw === 'string' ? raw.trim() : ''
    if (!value || seenTargetIds.has(value)) return
    seenTargetIds.add(value)
    targetDecisionIds.push(value)
  }
  if (Array.isArray(target.decisionIds)) {
    for (const id of target.decisionIds) addTargetId(id)
  }
  if (target.decisionId) addTargetId(target.decisionId)
  const stillOpenIds = new Set()
  for (const item of items) {
    if (!item || !isNeedsYouStatusModel(item.status)) continue
    for (const id of collectItemDecisionIds(item)) stillOpenIds.add(id)
  }
  for (const stored of storedDecisions) {
    if (
      stored &&
      stored.status === 'open' &&
      typeof stored.decisionId === 'string' &&
      stored.decisionId.trim()
    ) {
      stillOpenIds.add(stored.decisionId.trim())
    }
  }
  if (target.itemNumber !== null && target.itemNumber !== undefined) {
    const same = items.find((item) => item && Number(item.number) === Number(target.itemNumber))
    if (same && isNeedsYouStatusModel(same.status)) return false
    if (targetDecisionIds.length === 0) return true
    return targetDecisionIds.every((id) => !stillOpenIds.has(id))
  }
  if (targetDecisionIds.length === 0) return true
  return targetDecisionIds.every((id) => !stillOpenIds.has(id))
}

function decisionFooterStateModel(forms, selections, textByQuestion, waitingKeys, flags) {
  const list = Array.isArray(forms) ? forms : []
  const waiting =
    waitingKeys instanceof Set ? waitingKeys : new Set(Array.isArray(waitingKeys) ? waitingKeys : [])
  const staleKeys =
    flags && flags.staleKeys instanceof Set
      ? flags.staleKeys
      : new Set(flags && Array.isArray(flags.staleKeys) ? flags.staleKeys : [])
  const available = list.filter((form) => !waiting.has(form.key))
  const waitingVisible = list.length - available.length
  const plan = decisionSubmitPlanModel(
    available.filter((form) => !staleKeys.has(form.key)),
    selections,
    textByQuestion,
  )
  const submitting = Boolean(flags && flags.submitting)
  const disconnected = Boolean(flags && flags.disconnected)
  const closed = Boolean(flags && flags.closed)
  let label = '请至少填写 1 项'
  let disabled = true
  if (closed) {
    label = '该会话已关闭，仅支持查看历史'
    disabled = true
  } else if (submitting) {
    label = '提交中…'
    disabled = true
  } else if (available.length === 0 && waitingVisible > 0) {
    label = '等待确认同步…'
    disabled = true
  } else if (plan.filled === 0) {
    label = plan.incomplete > 0 ? '请先完成全部待拍板子题再提交' : '请至少填写 1 项'
    disabled = true
  } else if (plan.filled === 1) {
    label = '确认提交'
    disabled = disconnected
  } else if (plan.filled < available.length) {
    label = `提交已填写的 ${plan.filled} 项（共 ${available.length} 项）`
    disabled = disconnected
  } else {
    label = `提交全部 ${available.length} 项`
    disabled = disconnected
  }
  return { label, disabled, filled: plan.filled, total: available.length, waiting: waitingVisible, plan }
}

function decisionProgressModel(forms, selections, textByQuestion, waitingKeys, staleKeys) {
  const list = Array.isArray(forms) ? forms : []
  const waiting =
    waitingKeys instanceof Set ? waitingKeys : new Set(Array.isArray(waitingKeys) ? waitingKeys : [])
  const stale =
    staleKeys instanceof Set ? staleKeys : new Set(Array.isArray(staleKeys) ? staleKeys : [])
  const plan = decisionSubmitPlanModel(
    list.filter((form) => !waiting.has(form.key) && !stale.has(form.key)),
    selections,
    textByQuestion,
  )
  const filled = new Set(plan.formKeys)
  for (const form of list) {
    if (waiting.has(form.key)) filled.add(form.key)
  }
  return { filled: filled.size, total: list.length }
}

function decisionSourceContextQueryModel(form) {
  const query = { source: 'downstream', limit: 10 }
  const decisionIds = decisionFormDecisionIds(form)
  const multiDecision = decisionIds.length >= 2
  if (!multiDecision && form && form.decisionId) query.decisionId = String(form.decisionId)
  if (form && form.itemNumber !== null && form.itemNumber !== undefined) {
    query.itemNumber = Number(form.itemNumber)
  }
  return query
}

function decisionSourceErrorModel(error) {
  const status = Number(error && error.status)
  if (status === 404 || status === 409) {
    return {
      message: '来源原话已失效：该待确认项可能已更新或关闭，请刷新后重试。',
      refresh: true,
    }
  }
  return {
    message: `读取来源原话失败：${(error && error.message) || '请稍后重试'}`,
    refresh: false,
  }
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

/* --- v0.10.0 cleanup progress / archived notice (aligned with desktop board-logic) */

const CLEANUP_GENERIC_ERROR = '清理异常'

function normalizeCleanupReasonText(text) {
  const cleaned = String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[：:，,;；\-\s]+/, '')
    .trim()
  if (cleaned === '') return ''
  return cleaned.length > 160 ? `${cleaned.slice(0, 159)}…` : cleaned
}

function cleanupMessageText(message) {
  return normalizeCleanupReasonText(message) || CLEANUP_GENERIC_ERROR
}

/**
 * Top-bar「巡检 N」pill: red/yellow counts strictly read `snapshot.watchdog.counts`.
 */
function watchdogPillModel(snapshot) {
  const watchdog = snapshot && snapshot.watchdog ? snapshot.watchdog : null
  const counts = watchdog && watchdog.counts ? watchdog.counts : null
  const strongTotal = counts ? Math.max(0, Math.floor(Number(counts.total) || 0)) : 0
  const infoCount = counts ? Math.max(0, Math.floor(Number(counts.info) || 0)) : 0
  return { strongTotal, infoCount }
}

/**
 * The always-present inspection entry: one top-bar icon with a count badge, never a fifth action.
 * Zero alerts still return an entry (badge 0) so the inspection drawer (and its Worker 路由 card) is
 * permanently reachable; strong counts keep their red tone, low-noise info stays neutral.
 */
function watchdogEntryView(snapshot) {
  const pill = watchdogPillModel(snapshot)
  const strong = pill.strongTotal
  const info = pill.infoCount
  const badge = strong > 0 ? strong : info > 0 ? info : 0
  const tone = strong > 0 ? 'danger' : info > 0 ? 'info' : 'idle'
  return { badge, tone, strongTotal: strong, infoCount: info }
}

/**
 * The mobile Worker 路由 health summary — a strictly three-field projection of `workerRouteHealth`.
 * It copies ONLY ruleCount / status / warningCount and returns null for an absent or malformed
 * payload (old servers), so a Profile name, model id, path or probe error can never reach the DOM,
 * cache or an error message. Status labels are fixed Chinese, never derived from input strings.
 */
function workerRouteHealthView(health) {
  if (!health || typeof health !== 'object') return null
  const status = health.status
  if (status !== 'ok' && status !== 'warning' && status !== 'error') return null
  const ruleCount = Number.isFinite(health.ruleCount) ? Math.max(0, Math.floor(health.ruleCount)) : 0
  const warningCount = Number.isFinite(health.warningCount) ? Math.max(0, Math.floor(health.warningCount)) : 0
  const label = status === 'ok' ? '健康' : status === 'warning' ? '部分异常' : '异常'
  return { ruleCount, warningCount, status, label }
}

function isNeedsReviewState(card, decision) {
  if (!card) return false
  const dec =
    decision && typeof decision === 'object' && decision.decision && typeof decision.decision === 'object'
      ? decision.decision
      : decision
  if (!dec) return card.lane === 'needs_confirm'
  if (dec.loaded && !dec.error) return decisionFormsModel(dec.data).length > 0
  if (dec.error) return card.lane === 'needs_confirm' || decisionFormsModel(dec.data).length > 0
  return card.lane === 'needs_confirm'
}

function workerApprovalIdModel(worker) {
  if (!worker) return null
  const data = worker.data
  const state = data && data.status && data.status.state
  if (state !== 'waiting' && state !== 'blocked') return null
  const approval = worker.approval
  if (!approval || approval.loaded !== true || approval.loading === true) return null
  const approvalId = typeof approval.approvalId === 'string' ? approval.approvalId.trim() : ''
  return approvalId || null
}

function workerApprovalNeedsFetchModel(worker, force) {
  if (!worker) return false
  const data = worker.data
  const state = data && data.status && data.status.state
  if (state !== 'waiting' && state !== 'blocked') return false
  const approval = worker.approval
  if (force) return true
  if (approval && approval.loading === true) return false
  if (!approval || approval.loaded !== true) return true
  return approval.state !== state
}

function choicesConflictNoticeModel(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.bots)) return ''
  const bots = snapshot.bots.filter((bot) => bot && typeof bot === 'object')
  const hasChoices = bots.some((bot) => bot.choices && typeof bot.choices === 'object')
  if (!hasChoices) return ''
  const selector = String((snapshot.settings && snapshot.settings.orchestratorBot) || '').trim()
  // ID-before-name match, matching graph-builder's resolveBot precedence (exact id, exact name,
  // case-insensitive name); IDs never match case-insensitively.
  const lowered = selector.toLowerCase()
  const orchestrator =
    bots.find((bot) => String(bot.id || '') === selector) ||
    bots.find((bot) => String(bot.name || '') === selector) ||
    bots.find((bot) => String(bot.name || '').toLowerCase() === lowered) ||
    null
  const orchestratorSelf = Boolean(
    orchestrator && orchestrator.choices && orchestrator.choices.codeWork === 'self',
  )
  const chatQuestionBots = bots.filter(
    (bot) =>
      bot !== orchestrator &&
      bot.choices &&
      typeof bot.choices === 'object' &&
      bot.choices.questions === 'chat',
  )
  if (!orchestratorSelf && chatQuestionBots.length === 0) return ''
  const names = chatQuestionBots
    .map((bot) => String(bot.name || bot.id || '').trim())
    .filter(Boolean)
    .slice(0, 2)
    .join('、')
  const warning =
    orchestratorSelf && chatQuestionBots.length > 0
      ? `编排 Bot 倾向于自己写代码，而下游 Bot${names ? `（${names}）` : ''}会把问题发在对话里`
      : orchestratorSelf
        ? '编排 Bot 倾向于自己写代码'
        : `下游 Bot${names ? `（${names}）` : ''}会把问题发在对话里`
  return `当前配置下${warning}，待确认内容可能不会汇总到这里的看板；可到电脑端设置里按需调整。`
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
    action === 'watchdog-rescan' ||
    action === 'watchdog-delegate' ||
    action === 'watchdog-act' ||
    action === 'watchdog-ignore' ||
    action === 'watchdog-ignore-permanent' ||
    action === 'watchdog-restore-all' ||
    action === 'todo-submit' ||
    action === 'deny-approval' ||
    action === 'worker-deny' ||
    action === 'confirm-ok'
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
  invalidateDetailApprovalCache()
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
    if (state.view === 'detail' && state.detail) void loadDetailData()
    else if (state.view === 'chat' && state.chat) void loadChatMessages({ autoScroll: false })
    startHeartbeat()
  } catch {
    state.reconnectAttempt = Math.min(state.reconnectAttempt + 1, RECONNECT_DELAYS.length - 1)
    scheduleReconnect()
  }
}

function detailHeartbeatSignature(card, detail) {
  if (!card || !detail) return ''
  const dec = detail.decision
  const decisionSig = dec
    ? JSON.stringify({
        data: dec.data || null,
        waiting: Object.keys(dec.waitingByKey || {}),
        stale: Object.keys(dec.staleForms || {}),
        conflicts: Object.keys(dec.conflicts || {}),
        error: dec.error ? '1' : '0',
      })
    : ''
  return JSON.stringify({
    card,
    decisionSig,
    needsReview: detail.needsReviewRendered === true ? 'A' : 'B',
  })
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
      const detailBefore =
        state.view === 'detail' && state.detail && state.openCardId
          ? {
              detail: state.detail,
              signature: detailHeartbeatSignature(findCard(state.openCardId), state.detail),
            }
          : null
      try {
        const snapshot = await api('/api/snapshot', { timeout: 4000 })
        state.snapshot = snapshot
        state.loading = false
        state.error = null
        state.lastSignature = signature
        renderApp()
        if (state.view === 'detail' && state.detail && state.openCardId) {
          const detail = state.detail
          const beforeSig = detailBefore && detailBefore.detail === detail ? detailBefore.signature : ''
          const card = findCard(detail.cardId)
          if (card && detail.decision && !detail.decision.submitting) {
            await loadDecision({ silent: true, preserveOnError: true })
          }
          if (state.view === 'detail' && state.detail === detail) {
            const cardAfter = findCard(detail.cardId)
            const afterSig = detailHeartbeatSignature(cardAfter, detail)
            const changed = Boolean(cardAfter) && beforeSig !== afterSig
            const needsNow = isNeedsReviewState(cardAfter, detail)
            const brief = detail.orchestratorBrief
            if (!needsNow && changed && brief && !brief.error && !brief.loading) {
              await loadOrchestratorBrief({ silent: true })
            }
          }
        }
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

function renderPersistWarning() {
  const bar = document.getElementById('persist-warning')
  if (!bar) return
  const warnings = state.snapshot && Array.isArray(state.snapshot.warnings)
    ? state.snapshot.warnings.filter(
        (warning) => typeof warning === 'string' && warning.trim().length > 0 && warning.includes('本地存储'),
      )
    : []
  if (warnings.length === 0) {
    bar.hidden = true
    bar.innerHTML = ''
    bar.title = ''
    return
  }
  bar.hidden = false
  const text = warnings.join('；')
  bar.innerHTML = `${icon('warning', 14)}<span>${esc(text)}</span>`
  bar.title = text
}

function renderHeader() {
  const header = document.getElementById('app-header')
  if (!header) return
  header.classList.toggle('app-header--compact', state.view === 'worker')
  header.classList.remove('app-header--needs')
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
      header.innerHTML = `<button class="detail-back" type="button" data-action="back" aria-label="返回看板">${icon('chevron-left', 20)}<span>返回</span></button><div class="detail-head-main"><h1 class="detail-title">任务详情</h1></div>`
      return
    }
    if (isNeedsReviewState(card, state.detail)) {
      const dec = state.detail && state.detail.decision
      const forms = visibleDecisionForms(card, dec)
      const waiting = new Set(Object.keys((dec && dec.waitingByKey) || {}))
      const staleKeys = new Set(Object.keys((dec && dec.staleForms) || {}))
      const progress = decisionProgressModel(
        forms,
        (dec && dec.selections) || {},
        (dec && dec.textByQuestion) || {},
        waiting,
        staleKeys,
      )
      const originChatId = (state.detail && state.detail.chatId) || card.orchestratorChatId || ''
      header.classList.add('app-header--needs')
      header.innerHTML = `
        <button class="needs-header__back" type="button" data-action="back" aria-label="返回看板">${icon('chevron-left', 20)}</button>
        <div class="needs-header__main">
          <h1 class="needs-header__title">待确认</h1>
          <span class="needs-header__badge">${forms.length}</span>
          <span class="needs-header__progress">已填 ${progress.filled}/${progress.total}</span>
        </div>
        <button class="needs-header__origin" type="button" data-action="open-origin-chat" data-chat-id="${esc(originChatId)}">去原对话 ↗</button>
      `
      return
    }
    const statusLabel = DETAIL_STATUS_LABEL[card.lane] || LANE_TITLES[card.lane] || card.lane || ''
    header.innerHTML = `
      <button class="detail-back" type="button" data-action="back" aria-label="返回看板">${icon('chevron-left', 20)}<span>返回</span></button>
      <div class="detail-head-main">
        <h1 class="detail-title" title="${esc(card.title)}">${esc(card.title)}</h1>
        <span class="status-chip ${LANE_CHIP[card.lane] || ''}" data-role="detail-status-chip">${esc(statusLabel)}</span>
      </div>
    `
    return
  }
  // Strong findings are strictly `critical + warning`: low-noise A-class `info` hints never render a red
  // 「巡检 N」dot on mobile. Only a real strong count drives `dot-danger`; info uses a neutral pill.
  const pill = watchdogPillModel(state.snapshot)
  const wdEntry = watchdogEntryView(state.snapshot)
  const themeName = state.theme === 'system' ? '跟随系统' : state.theme === 'light' ? '亮色' : '暗色'
  const themeIcon = state.theme === 'system' ? 'auto' : state.theme === 'light' ? 'sun' : 'moon'
  header.innerHTML = `
    <div class="header-left">
      <h1 class="header-title">Task Flow</h1>
      <span class="orchestrator-pill" title="${esc(orchestratorName() || '编排助手')}"><span class="dot dot--sm dot-confirm"></span><span>${esc(orchestratorName() || '编排助手')}</span></span>
    </div>
    <div class="header-actions">
      <button class="icon-btn wd-entry${wdEntry.tone !== 'idle' ? ` wd-entry--${wdEntry.tone}` : ''}" type="button" data-action="open-watchdog" aria-label="系统巡检" title="系统巡检">${icon('monitor-heart', 18)}<span class="wd-entry__badge${wdEntry.badge === 0 ? ' is-zero' : ''}">${wdEntry.badge}</span></button>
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
  const show =
    lane === 'done' ||
    cleanupState === 'blocked' ||
    cleanupState === 'closing_out' ||
    cleanupState === 'cleaning'
  if (!show || cleanupState === 'idle') return ''
  const retrying = state.retryingCards.has(card.cardId)
  if (cleanupState === 'closing_out') {
    return `<div class="cleanup-strip is-running"><span class="cleanup-strip__text"><span class="dot dot--sm dot-accent tf-pulse"></span> 正在清理文件与分支…</span></div>`
  }
  if (cleanupState === 'cleaning') {
    // P2-1: x/y from the accurate CleanupProgress.total/closed (items are capped at 20 and would
    // distort the denominator); fall back to the per-item count only when those fields are missing.
    const progress = card.cleanupProgress
    const items = Array.isArray(progress && progress.items) ? progress.items : []
    const total = typeof (progress && progress.total) === 'number' ? progress.total : items.length
    const closed =
      typeof (progress && progress.closed) === 'number'
        ? progress.closed
        : items.filter((item) => item && item.state === 'closed').length
    const text = total > 0 ? `正在关闭对话（已关 ${closed}/${total}）…` : '正在关闭对话…'
    return `<div class="cleanup-strip is-running" data-cleanup-kind="progress"><span class="cleanup-strip__text"><span class="dot dot--sm dot-accent tf-pulse"></span> ${esc(text)}</span></div>`
  }
  if (cleanupState === 'reclaimed') {
    return `<div class="cleanup-strip is-done"><span class="cleanup-strip__text">${icon('check-circle', 13)} 已收尾</span></div>`
  }
  if (cleanupState === 'blocked') {
    // 旧快照可能带原始 cleanupMessage：非空原因规整后展示，空原因回落到「清理异常」。
    const reasonText = cleanupMessageText(card.cleanupMessage)
    const reason = reasonText === CLEANUP_GENERIC_ERROR ? CLEANUP_GENERIC_ERROR : `清理异常：${reasonText}`
    const retryBtn = `<button class="cleanup-retry" type="button" data-action="retry-close" data-card-id="${esc(card.cardId)}" data-write="1"${writeDisabled()}${retrying ? ' disabled' : ''}>${retrying ? '重试中…' : '重试'}</button>`
    return `<div class="cleanup-strip is-error" data-cleanup-kind="blocked"><span class="cleanup-strip__text" title="${esc(reason)}">${esc(reason)}</span>${retryBtn}</div>`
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
  const choicesNotice = choicesConflictNoticeModel(state.snapshot)
  root.innerHTML = `
    <nav class="lane-tabs-wrap" aria-label="泳道切换">
      <div class="lane-tabs" role="tablist">${tabs}</div>
    </nav>
    ${choicesNotice ? `<div class="board-soft-notice" role="status">${icon('info', 14)}<span>${esc(choicesNotice)}</span></div>` : ''}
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

function createDecisionSession(chatId) {
  return {
    chatId: String(chatId || ''),
    decision: {
      loading: false,
      loaded: false,
      error: null,
      data: null,
      selections: {},
      textByQuestion: {},
      expandedSummaries: new Set(),
      submitting: false,
      uploading: false,
      conflicts: {},
      staleForms: {},
      baselines: {},
      batchError: null,
      batchErrorRefresh: false,
      waitingByKey: {},
      confirmedMessage: null,
      clientRequestId: null,
      clientRequestSignature: null,
      refreshingItemKey: null,
      requestSeq: 0,
      activeSubmit: null,
      pollTimer: null,
      pollFirstTimer: null,
      timeoutTimer: null,
      pollGeneration: 0,
      pollBusy: false,
      decisionFetchSeq: 0,
      lastAppliedFetchSeq: 0,
      loadingRequestSeq: 0,
      appliedVersions: {},
      itemRefreshSeq: {},
      refreshingRequestSeq: 0,
      settledKeys: {},
      draftKeys: new Set(),
      now: false,
    },
    needsContext: {
      sourceOpenKey: null,
      sourceData: {},
      sourceLoadingKey: null,
      sourceError: null,
      sourceSeq: 0,
      sourceSeqByKey: {},
      sourceBindings: {},
    },
    orchestratorBrief: {
      loading: false,
      loaded: false,
      error: null,
      data: null,
      expanded: false,
      earlierOpen: false,
      earlierLoading: false,
      earlierError: null,
      earlierEntries: [],
      earlierCursor: null,
      hasMoreEarlier: false,
      windowLimited: false,
      seq: 0,
      earlierSeq: 0,
    },
  }
}

function decisionSessionKey(card) {
  const chatId = card && card.orchestratorChatId ? String(card.orchestratorChatId) : ''
  return chatId
}

function pruneDecisionSessions(keepKey) {
  const limit = DECISION_SESSION_LIMIT
  const protectedKeys = new Set()
  if (keepKey) protectedKeys.add(String(keepKey))
  if (state.detail && state.detail.chatId) protectedKeys.add(String(state.detail.chatId))
  if (state.view === 'chat' && state.chat && state.chat.chatId) protectedKeys.add(String(state.chat.chatId))
  if (state.decisionSessions.size <= limit) return
  for (const [key, session] of state.decisionSessions) {
    if (state.decisionSessions.size <= limit) break
    if (protectedKeys.has(key)) continue
    if (!decisionSessionEvictableModel(session)) continue
    stopDecisionPollForDecision(session.decision)
    state.decisionSessions.delete(key)
  }
}

function getDecisionSession(card) {
  const key = decisionSessionKey(card)
  if (!key) return createDecisionSession('')
  let session = state.decisionSessions.get(key)
  if (!session) {
    session = createDecisionSession(key)
    state.decisionSessions.set(key, session)
    pruneDecisionSessions(key)
  }
  return session
}

function clearDecisionTransientLoading(detail) {
  if (!detail) return
  const nc = detail.needsContext
  if (nc) {
    nc.sourceSeq = (Number(nc.sourceSeq) || 0) + 1
    nc.sourceLoadingKey = null
  }
  const dec = detail.decision
  if (dec) {
    if (dec.refreshingItemKey || dec.refreshingRequestSeq) {
      dec.refreshingItemKey = null
      dec.refreshingRequestSeq = 0
    }
  }
  const brief = detail.orchestratorBrief
  if (brief) {
    disconnectOrchestratorBriefResizeObserver()
    brief.seq = (Number(brief.seq) || 0) + 1
    brief.earlierSeq = (Number(brief.earlierSeq) || 0) + 1
    brief.loading = false
    brief.earlierLoading = false
  }
}

function createDetailState(card) {
  const session = getDecisionSession(card)
  return {
    cardId: card.cardId,
    chatId: card.orchestratorChatId || '',
    downstreamOpen: false,
    decision: session.decision,
    needsContext: session.needsContext,
    orchestratorBrief: session.orchestratorBrief,
    approvals: { entries: new Map() },
    needsReviewRendered: card.lane === 'needs_confirm',
    autoScrollPending: false,
  }
}

function stopDecisionPollForDecision(dec) {
  if (!dec) return
  dec.pollGeneration = (Number(dec.pollGeneration) || 0) + 1
  if (dec.pollTimer) {
    clearInterval(dec.pollTimer)
    dec.pollTimer = null
  }
  if (dec.pollFirstTimer) {
    clearTimeout(dec.pollFirstTimer)
    dec.pollFirstTimer = null
  }
  if (dec.timeoutTimer) {
    clearTimeout(dec.timeoutTimer)
    dec.timeoutTimer = null
  }
}

function stopDecisionPoll() {
  if (state.detail && state.detail.decision) stopDecisionPollForDecision(state.detail.decision)
}

function decisionForms(card, dec) {
  return decisionFormsModel(dec && dec.data)
}

// Single source of truth for whether a card has a submittable decision form, regardless of lane.
function hasDecisionForms(card) {
  const dec = state.detail && state.detail.decision
  if (!card || !dec) return false
  return decisionForms(card, dec).length > 0
}

function visibleDecisionForms(card, dec) {
  return decisionForms(card, dec)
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

function syncDecisionSelections(data, options) {
  const dec = state.detail && state.detail.decision
  if (!dec) return
  const skipKeys =
    options && options.skipKeys instanceof Set
      ? options.skipKeys
      : new Set(options && Array.isArray(options.skipKeys) ? options.skipKeys : [])
  const forms = decisionFormsModel(data)
  for (const form of forms) {
    if (skipKeys.has(form.key)) continue
    const questions = decisionFormQuestions(form)
    for (let qi = 0; qi < questions.length; qi += 1) {
      const q = questions[qi] || {}
      const key = selectionKey(form.key, qi)
      if (Object.prototype.hasOwnProperty.call(dec.selections, key)) continue
      const optionsList = Array.isArray(q.options) ? q.options : []
      if (!q.multi) {
        const recommendedIndex = optionsList.findIndex((opt) => opt && opt.recommended === true)
        dec.selections[key] = recommendedIndex >= 0 ? [recommendedIndex] : []
      } else {
        dec.selections[key] = []
      }
    }
  }
}

function invalidateDecisionRequestId(dec) {
  if (!dec) return
  dec.clientRequestId = null
  dec.clientRequestSignature = null
}

function decisionDetailClosed(detail) {
  const d = detail || {}
  const nc = d.needsContext || {}
  const sourceData = nc.sourceData && typeof nc.sourceData === 'object' ? nc.sourceData : {}
  let sourceClosed
  for (const data of Object.values(sourceData)) {
    if (data && typeof data.closed === 'boolean') {
      sourceClosed = data.closed
      break
    }
  }
  const resolved = resolveDetailClosedModel(
    d.decision && d.decision.data,
    nc.data,
    d.messages && d.messages.data,
    sourceClosed,
  )
  if (resolved) return true
  const briefData = d.orchestratorBrief && d.orchestratorBrief.data
  return Boolean(briefData && briefData.closed === true)
}

function decisionStatusPillHtml(status) {
  return `<span class="decision-status-pill is-${esc(status.key)}" data-role="decision-status">${esc(status.label)}</span>`
}

function renderDecisionForm(form, card, dec) {
  const question = form.question || {}
  const questions = decisionFormQuestions(form)
  const waiting = dec.waitingByKey[form.key] || null
  const chatClosed = decisionDetailClosed(state.detail)
  const locked = Boolean(dec.submitting || waiting || chatClosed)
  const stale = dec.staleForms && dec.staleForms[form.key]
  const status = decisionCardStatusModel(form, dec.selections, dec.textByQuestion)
  const sourceLabel = decisionSourceLabelModel(form, orchestratorName())
  const multiDecisionCard = decisionFormDecisionIds(form).length >= 2
  const summary = form.coreSummary || (multiDecisionCard ? '' : question.gist || '')
  const summaryLong = decisionSummaryIsLong(summary)
  const summaryExpanded = Boolean(dec.expandedSummaries && dec.expandedSummaries.has(form.key))
  const itemNumberAttr =
    form.itemNumber !== null && form.itemNumber !== undefined ? ` data-item-number="${esc(form.itemNumber)}"` : ''
  const decisionIdAttr = form.decisionId ? ` data-decision-id="${esc(form.decisionId)}"` : ''
  const sourceLink =
    form.downstreamChatId
      ? `<button class="decision-source__link${state.detail && state.detail.needsContext && state.detail.needsContext.sourceOpenKey === form.key ? ' is-active' : ''}" type="button" data-action="view-source-quote" data-form-key="${esc(form.key)}"${itemNumberAttr}${decisionIdAttr}>查看来源原话</button>`
      : ''
  const summaryHtml = summary
    ? `<div class="decision-summary-wrap">
        <p class="decision-summary${summaryLong && !summaryExpanded ? ' is-collapsed' : ''}">${esc(summary)}</p>
        ${
          summaryLong
            ? `<button class="decision-summary-toggle" type="button" data-action="toggle-decision-summary" data-form-key="${esc(form.key)}" aria-expanded="${summaryExpanded ? 'true' : 'false'}">${summaryExpanded ? '收起摘要' : '展开摘要'}</button>`
            : ''
        }
      </div>`
    : ''

  const questionsHtml = questions
    .map((q, qi) => {
      const key = selectionKey(form.key, qi)
      const selected = Array.isArray(dec.selections[key]) ? dec.selections[key] : []
      const options = Array.isArray(q.options) ? q.options : []
      const multi = Boolean(q.multi)
      const showQuestionLabel =
        questions.length > 1 ||
        (q.question && q.question !== question.text && q.question !== form.item.title)
      const questionContext =
        questions.length > 1 && typeof q.context === 'string' ? q.context.trim() : ''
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
      const rawText = dec.textByQuestion[key] || ''
      const freeTextReady = rawText.trim().length > 0 && selected.length === 0 && !locked
      const cancelHint =
        !multi && options.length > 0
          ? `<p class="decision-cancel-hint">再次点击已选项可取消选择</p>`
          : ''
      return `<div class="decision-question-block" data-q="${qi}">
        ${showQuestionLabel ? `<p class="decision-question">${esc(q.question || '请选择')}${multi ? '（可多选）' : ''}</p>` : ''}
        ${multi && !showQuestionLabel ? '<p class="decision-question">可多选</p>' : ''}
        ${questionContext ? `<p class="decision-question-context">${esc(questionContext)}</p>` : ''}
        ${
          optionsHtml
            ? `<div class="decision-options" role="${multi ? 'group' : 'radiogroup'}" aria-label="${esc(q.question || '选项')}">${optionsHtml}</div>`
            : ''
        }
        ${cancelHint}
        <textarea class="decision-textarea${freeTextReady ? ' is-ready' : ''}" data-role="decision-text" data-form-key="${esc(form.key)}"${itemNumberAttr}${decisionIdAttr} data-q="${qi}" rows="2" maxlength="${DECISION_TEXT_MAX_LENGTH}" placeholder="不选预设选项时，可直接输入自定义决定…" aria-label="${esc(q.question || '自定义决定')}"${locked ? ' disabled' : ''}>${esc(rawText)}</textarea>
        <div class="decision-textarea-meta"><span>最多 ${DECISION_TEXT_MAX_LENGTH} 字</span><span data-role="decision-text-count" data-q="${qi}">${rawText.length}/${DECISION_TEXT_MAX_LENGTH}</span></div>
      </div>`
    })
    .join('')

  const staleHtml = stale
    ? `<div class="decision-stale-notice" role="alert" data-role="decision-stale-notice">
        <div class="decision-stale-notice__text">${icon('warning', 16)}<span>${esc(stale.message || '题目或选项已更新，已清除失效选项，请重新确认后提交')}</span></div>
        <button class="decision-stale-reset" type="button" data-action="reset-stale-form" data-form-key="${esc(form.key)}"${writeDisabled()}${chatClosed ? ' disabled' : ''}>重新填写</button>
      </div>`
    : ''

  const conflict = dec.conflicts && dec.conflicts[form.key]
  const conflictHtml = conflict
    ? `<div class="decision-conflict-bar" role="alert" data-role="decision-conflict" title="${esc(conflict.message || '')}">
        <div class="decision-conflict-bar__text">${icon('warning', 16)}<span>提交冲突：状态已更新，草稿已保留</span></div>
        <button class="decision-conflict-refresh" type="button" data-action="refresh-decision-item" data-form-key="${esc(form.key)}"${writeDisabled()}${dec.refreshingItemKey === form.key ? ' disabled' : ''}>${dec.refreshingItemKey === form.key ? '刷新中…' : '刷新此项'}</button>
      </div>`
    : ''

  let statusHtml = ''
  if (waiting && waiting.timedOut) {
    statusHtml = `<div class="decision-banner is-warning" role="alert">${icon('warning', 14)}<span>编排 Bot 尚未确认同步，可能仍在处理或消息未送达。</span></div>
      <div class="decision-actions">
        <button class="btn secondary" type="button" data-action="retry-decision" data-write="1"${itemNumberAttr}${decisionIdAttr} data-form-key="${esc(form.key)}"${writeDisabled()}${dec.submitting || chatClosed ? ' disabled' : ''}>${dec.submitting ? '重试中…' : '重试'}</button>
        <button class="btn secondary" type="button" data-action="open-origin-chat" data-chat-id="${esc((state.detail && state.detail.chatId) || '')}">查看对话</button>
      </div>`
  } else if (waiting) {
    statusHtml = `<div class="decision-banner is-waiting" role="status"><span class="tf-spin">${icon('refresh', 14)}</span><span>已发送，等待编排 Bot 确认同步</span></div>`
  }

  return `<article class="decision-card decision-form${waiting ? ' is-waiting' : ''}" data-form-key="${esc(form.key)}" data-decision-item="${esc(formDecisionItem(form))}"${itemNumberAttr}${decisionIdAttr}>
    <div class="decision-card__top">
      <div class="decision-source">
        <span class="decision-source__name">${esc(sourceLabel)}</span>
        ${sourceLink}
      </div>
      ${decisionStatusPillHtml(status)}
    </div>
    ${summaryHtml}
    <h2 class="decision-card__title">${esc(question.text || form.item.title || '待确认')}</h2>
    ${question.imageCount > 0 ? `<p class="decision-gist">含 ${question.imageCount} 张图片，请在电脑端查看原图。</p>` : ''}
    ${questionsHtml}
    ${staleHtml}
    ${conflictHtml}
    ${statusHtml}
  </article>`
}

function needsSourcePanelHtml() {
  const nc = state.detail && state.detail.needsContext
  if (!nc || !nc.sourceOpenKey) return ''
  const key = nc.sourceOpenKey
  const card = findCard(state.openCardId)
  const dec = state.detail && state.detail.decision
  const form =
    (card && visibleDecisionForms(card, dec).find((entry) => entry.key === key)) ||
    null
  const fallbackLabel = form ? decisionSourceLabelModel(form, orchestratorName()) : '来源原话'
  const head = (title, extra = '') => `<div class="needs-source-panel__head">
      <span class="needs-source-panel__title">${esc(title)}</span>
      <div class="needs-source-panel__actions">
        ${extra}
        <button class="needs-source-panel__close" type="button" data-action="close-source-quote">收起</button>
      </div>
    </div>`

  if (nc.sourceLoadingKey === key) {
    return `<section class="panel needs-source-panel" data-role="needs-source-quote">${head(`来源原话 · ${fallbackLabel}`)}<div class="state-inline">${icon('refresh', 16, 'tf-spin')} 正在读取来源原话…</div></section>`
  }
  if (nc.sourceError && nc.sourceError.key === key) {
    const error = nc.sourceError
    const retry = error.refresh
      ? `<button class="btn secondary" type="button" data-action="refresh-decision" data-form-key="${esc(key)}">刷新待确认</button>`
      : `<button class="btn secondary" type="button" data-action="view-source-quote" data-form-key="${esc(key)}">重试</button>`
    return `<section class="panel needs-source-panel" data-role="needs-source-quote">
      ${head(`来源原话 · ${fallbackLabel}`)}
      <div class="needs-source-error" role="alert">${icon('warning', 14)}<span>${esc(error.message)}</span></div>
      <div class="decision-actions">${retry}</div>
    </section>`
  }
  const data = nc.sourceData && nc.sourceData[key]
  if (!data) return ''
  const exp = (data && data.explanation) || {}
  const entries = Array.isArray(exp.entries) ? exp.entries : []
  const botName =
    (form && form.downstreamBotName) ||
    (typeof data.downstreamBotName === 'string' && data.downstreamBotName) ||
    (typeof exp.sourceBotName === 'string' && exp.sourceBotName) ||
    ''
  let body = ''
  if (entries.length > 0) {
    body = entries
      .map(
        (entry) =>
          `<div class="needs-source-entry"><div class="md-body needs-source-entry__md">${renderMarkdown((entry && entry.markdown) || '')}</div></div>`,
      )
      .join('')
  } else if (exp.fallbackContext) {
    body = `<div class="md-body needs-source-entry__md">${renderMarkdown(exp.fallbackContext)}</div>`
  } else {
    body = '<div class="empty-inline">暂无来源原话</div>'
  }
  return `<section class="panel needs-source-panel" data-role="needs-source-quote">
    ${head(`来源原话${botName ? ` · ${botName}` : ''}`)}
    <div class="needs-source-panel__body">${body}</div>
  </section>`
}

function renderNeedsContext() {
  const zone = document.getElementById('needs-context-zone')
  if (!zone) return
  zone.innerHTML = needsSourcePanelHtml()
}

function orchestratorBriefTitleModel(card, detail, needsReview, data) {
  const botName = orchestratorBriefBotName(data)
  if (needsReview) return { botName, title: `${botName}最新说明`, isDelivery: false, mode: 'review' }
  if (card && card.lane === 'needs_confirm') {
    return { botName, title: '交付总结', isDelivery: true, mode: 'delivery' }
  }
  return { botName, title: `${botName}最新说明`, isDelivery: false, mode: 'summary' }
}

function orchestratorBriefHtml() {
  const detail = state.detail
  const brief = detail && detail.orchestratorBrief
  if (!brief) return ''
  const card = state.openCardId ? findCard(state.openCardId) : null
  const needsReview = isNeedsReviewState(card, detail)
  const data = brief.data
  const botName = orchestratorBriefBotName(data)
  const titleModel = orchestratorBriefTitleModel(card, detail, needsReview, data)
  const chatId = (detail && detail.chatId) || (card && card.orchestratorChatId) || ''
  const originAttrs = `data-action="open-origin-chat" data-chat-id="${esc(chatId)}"`
  const refreshLabel = brief.loading ? '刷新中…' : '刷新'
  const refreshDisabled = brief.loading ? ' disabled' : ''
  const entries = data ? orchestratorBriefLatestEntries(data) : []
  const loadError = brief.error || (data && typeof data.loadError === 'string' ? data.loadError.trim() : '')
  const countHtml =
    data && entries.length > 0
      ? `<span class="orchestrator-brief__count">${entries.length} 条消息</span>`
      : ''
  const showEarlierToggle = Boolean(
    data &&
      !loadError &&
      (data.hasMoreEarlier === true || brief.earlierOpen || brief.earlierEntries.length > 0),
  )
  const earlierButton = showEarlierToggle
    ? `<button class="orchestrator-brief__action" type="button" data-action="toggle-orchestrator-earlier" aria-expanded="${brief.earlierOpen ? 'true' : 'false'}">${brief.earlierOpen ? '收起更早对话' : '查看更早对话'}</button>`
    : ''
  const titleHtml = titleModel.isDelivery
    ? `<h2 class="orchestrator-brief__title">交付总结</h2><span class="orchestrator-brief__bot-badge" data-role="orchestrator-brief-bot-badge">${esc(botName)}</span>`
    : `<h2 class="orchestrator-brief__title">${esc(titleModel.title)}</h2>`
  const head = `<div class="orchestrator-brief__head">
      <div class="orchestrator-brief__identity">
        <span class="orchestrator-brief__avatar" aria-hidden="true">${esc(botName.slice(0, 1) || '编')}</span>
        ${titleHtml}
        ${countHtml}
      </div>
      <div class="orchestrator-brief__actions">${earlierButton}</div>
    </div>`
  const ariaLabel = titleModel.isDelivery ? `交付总结 · ${botName}` : titleModel.title
  const sectionAttrs = `class="panel orchestrator-brief" data-role="orchestrator-brief" data-brief-mode="${esc(titleModel.mode)}" aria-label="${esc(ariaLabel)}"`
  const closed = decisionDetailClosed(detail)
  const readonlyHtml = closed
    ? `<div class="orchestrator-brief__readonly" role="status" data-role="orchestrator-brief-readonly">${icon('lock', 14)}<span>该会话已关闭，仅支持查看历史</span></div>`
    : ''
  const originButton = `<button class="orchestrator-brief__action" type="button" ${originAttrs}>去原对话 ↗</button>`
  const errorHtml = loadError
    ? `<div class="orchestrator-brief__error" role="alert" data-role="orchestrator-brief-error">${icon('warning', 14)}<span>读取最新说明失败：${esc(loadError)}</span><button class="orchestrator-brief__action" type="button" data-action="retry-orchestrator-brief">重试</button></div>`
    : ''

  if (!data) {
    const stateHtml = loadError
      ? `${errorHtml}${needsReview ? `<div class="orchestrator-brief__state-actions">${originButton}</div>` : ''}`
      : `<div class="orchestrator-brief__state" aria-busy="true">${icon('refresh', 16, 'tf-spin')}<span>正在读取最新说明…</span></div>`
    return `<section ${sectionAttrs}>
      ${head}${readonlyHtml}${stateHtml}
    </section>`
  }

  const waiting = data.waitingForReply === true
  const waitingUser = typeof data.latestUserMarkdown === 'string' ? data.latestUserMarkdown.trim() : ''
  const waitingHtml = waiting
    ? `<div class="orchestrator-brief__waiting" role="status" data-role="orchestrator-brief-waiting">
        <div class="orchestrator-brief__waiting-row">
          ${icon('refresh', 14, 'tf-spin')}
          <span>已发送最新消息，等待 ${esc(botName)} 回复…</span>
          <button class="orchestrator-brief__action" type="button" data-action="refresh-orchestrator-brief"${refreshDisabled}>${esc(refreshLabel)}</button>
        </div>
        ${
          waitingUser
            ? `<div class="orchestrator-brief__waiting-quote" data-role="orchestrator-brief-waiting-user">
                <span class="orchestrator-brief__waiting-label">你的最新发言</span>
                <div class="md-body needs-source-entry__md">${renderMarkdown(waitingUser)}</div>
              </div>`
            : ''
        }
      </div>`
    : ''

  let contentHtml = ''
  if (entries.length === 0 && !loadError) {
    const emptyText = needsReview
      ? '暂无可读的回复记录，可刷新重试或去原对话查看。'
      : `${botName} 暂未输出任务总结，可点击下方进入原对话查看实时消息`
    contentHtml = `<div class="orchestrator-brief__empty" data-role="orchestrator-brief-empty">
        <p class="orchestrator-brief__empty-text">${esc(emptyText)}</p>
        <div class="orchestrator-brief__state-actions">
          <button class="orchestrator-brief__action" type="button" data-action="refresh-orchestrator-brief"${refreshDisabled}>${esc(refreshLabel)}</button>
          ${needsReview ? originButton : ''}
        </div>
      </div>`
  } else if (entries.length > 0) {
    const collapsed = needsReview && !brief.expanded
    const entryHtml = entries
      .map(
        (entry) =>
          `<div class="orchestrator-brief__entry md-body needs-source-entry__md">${renderMarkdown(entry.markdown)}</div>`,
      )
      .join('')
    const fadeHtml =
      collapsed && brief.overflowing
        ? `<div class="orchestrator-brief__fade" data-role="orchestrator-brief-fade" aria-hidden="true"></div>`
        : ''
    const toggleHtml =
      needsReview && brief.overflowing
        ? `<button class="orchestrator-brief__toggle" type="button" data-action="toggle-orchestrator-brief" aria-expanded="${brief.expanded ? 'true' : 'false'}">${brief.expanded ? '收起 ▴' : '展开全文 ▾'}</button>`
        : ''
    contentHtml = `<div class="orchestrator-brief__body-wrap">
        <div class="orchestrator-brief__body${collapsed ? ' is-collapsed' : ''}" id="orchestrator-brief-body">${entryHtml}</div>
        ${fadeHtml}
      </div>${toggleHtml}`
  }

  let earlierHtml = ''
  if (brief.earlierOpen) {
    const earlierEntries = Array.isArray(brief.earlierEntries) ? brief.earlierEntries : []
    const earlierItems = earlierEntries
      .map(
        (entry) =>
          `<div class="orchestrator-brief__earlier-entry md-body needs-source-entry__md">${renderMarkdown(entry.markdown)}</div>`,
      )
      .join('')
    const earlierLoadingHtml = brief.earlierLoading
      ? `<div class="orchestrator-brief__state" role="status">${icon('refresh', 14, 'tf-spin')}<span>正在加载更早对话…</span></div>`
      : ''
    const earlierErrorHtml = brief.earlierError
      ? `<div class="orchestrator-brief__error" role="alert" data-role="orchestrator-brief-earlier-error">${icon('warning', 14)}<span>读取更早对话失败：${esc(brief.earlierError)}</span><button class="orchestrator-brief__action" type="button" data-action="retry-orchestrator-earlier">重试</button></div>`
      : ''
    const moreHtml =
      brief.hasMoreEarlier && earlierEntries.length > 0
        ? `<button class="orchestrator-brief__more" type="button" data-action="load-earlier-orchestrator-brief"${brief.earlierLoading ? ' disabled' : ''}>${brief.earlierLoading ? '加载中…' : '加载更早'}</button>`
        : ''
    const limitedHtml =
      !brief.hasMoreEarlier && brief.windowLimited
        ? `<button class="orchestrator-brief__origin-link" type="button" ${originAttrs}>更早记录请去原对话查看 ↗</button>`
        : ''
    const earlierEmptyHtml =
      earlierEntries.length === 0 && !brief.earlierLoading && !brief.earlierError && !limitedHtml
        ? `<div class="empty-inline">暂无可展示的更早对话</div>`
        : ''
    earlierHtml = `<div class="orchestrator-brief__earlier" data-role="orchestrator-brief-earlier">
        ${earlierItems}${earlierLoadingHtml}${earlierErrorHtml}${earlierEmptyHtml}${moreHtml}${limitedHtml}
      </div>`
  }

  return `<section ${sectionAttrs}>
    ${head}${readonlyHtml}${waitingHtml}${errorHtml}${contentHtml}${earlierHtml}
  </section>`
}

let orchestratorBriefResizeObserver = null
let orchestratorBriefResizeTarget = null
let orchestratorBriefResizeWindowHandler = null
let orchestratorBriefResizeTimer = null

function disconnectOrchestratorBriefResizeObserver() {
  if (orchestratorBriefResizeObserver) {
    try {
      orchestratorBriefResizeObserver.disconnect()
    } catch (error) {
      // Ignore teardown errors from partially torn-down DOM.
    }
    orchestratorBriefResizeObserver = null
  }
  if (orchestratorBriefResizeWindowHandler) {
    if (window && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', orchestratorBriefResizeWindowHandler)
    }
    orchestratorBriefResizeWindowHandler = null
  }
  if (orchestratorBriefResizeTimer !== null) {
    clearTimeout(orchestratorBriefResizeTimer)
    orchestratorBriefResizeTimer = null
  }
  orchestratorBriefResizeTarget = null
}

function orchestratorBriefResizeDebounced() {
  if (orchestratorBriefResizeTimer !== null) clearTimeout(orchestratorBriefResizeTimer)
  orchestratorBriefResizeTimer = setTimeout(() => {
    orchestratorBriefResizeTimer = null
    if (state.view !== 'detail' || !state.detail) return
    syncOrchestratorBriefOverflow()
  }, 80)
}

function syncOrchestratorBriefResizeObserver() {
  const detail = state.detail
  const brief = detail && detail.orchestratorBrief
  const card = detail ? findCard(detail.cardId) : null
  const needsReview = isNeedsReviewState(card, detail)
  const shouldObserve = Boolean(
    state.view === 'detail' &&
      needsReview &&
      brief &&
      brief.data &&
      !brief.expanded &&
      orchestratorBriefLatestEntries(brief.data).length > 0,
  )
  if (!shouldObserve) {
    disconnectOrchestratorBriefResizeObserver()
    return
  }
  const body = document.getElementById('orchestrator-brief-body')
  if (!body) {
    disconnectOrchestratorBriefResizeObserver()
    return
  }
  if (
    orchestratorBriefResizeTarget === body &&
    (orchestratorBriefResizeObserver || orchestratorBriefResizeWindowHandler)
  ) {
    return
  }
  disconnectOrchestratorBriefResizeObserver()
  orchestratorBriefResizeTarget = body
  const ObserverCtor = typeof ResizeObserver !== 'undefined' ? ResizeObserver : null
  if (ObserverCtor) {
    try {
      orchestratorBriefResizeObserver = new ObserverCtor(() => orchestratorBriefResizeDebounced())
      orchestratorBriefResizeObserver.observe(body)
      return
    } catch (error) {
      orchestratorBriefResizeObserver = null
    }
  }
  if (window && typeof window.addEventListener === 'function') {
    orchestratorBriefResizeWindowHandler = () => orchestratorBriefResizeDebounced()
    window.addEventListener('resize', orchestratorBriefResizeWindowHandler)
  }
}

function renderOrchestratorBrief() {
  const zone = document.getElementById('orchestrator-brief-zone')
  if (!zone) {
    disconnectOrchestratorBriefResizeObserver()
    return
  }
  const brief = state.detail && state.detail.orchestratorBrief
  if (!brief) {
    disconnectOrchestratorBriefResizeObserver()
    zone.innerHTML = ''
    return
  }
  const previousBody = document.getElementById('orchestrator-brief-body')
  const previousScrollTop = previousBody ? previousBody.scrollTop : null
  const previousDetailScroll = document.getElementById('detail-scroll')
  const previousDetailScrollTop = previousDetailScroll ? previousDetailScroll.scrollTop : null
  zone.innerHTML = orchestratorBriefHtml()
  syncOrchestratorBriefOverflow()
  syncOrchestratorBriefResizeObserver()
  if (previousScrollTop !== null) {
    const nextBody = document.getElementById('orchestrator-brief-body')
    if (nextBody) nextBody.scrollTop = previousScrollTop
  }
  if (previousDetailScrollTop !== null) {
    const nextDetailScroll = document.getElementById('detail-scroll')
    if (nextDetailScroll) nextDetailScroll.scrollTop = previousDetailScrollTop
  }
}

function syncOrchestratorBriefOverflow() {
  const detail = state.detail
  const brief = detail && detail.orchestratorBrief
  const card = detail ? findCard(detail.cardId) : null
  const needsReview = isNeedsReviewState(card, detail)
  if (!brief || !brief.data || !needsReview) {
    if (brief && brief.overflowing) brief.overflowing = false
    syncOrchestratorBriefResizeObserver()
    return
  }
  if (brief.expanded) {
    syncOrchestratorBriefResizeObserver()
    return
  }
  const body = document.getElementById('orchestrator-brief-body')
  if (!body) {
    syncOrchestratorBriefResizeObserver()
    return
  }
  const overflowing = orchestratorBriefOverflows(body)
  if (brief.overflowing === overflowing) {
    syncOrchestratorBriefResizeObserver()
    return
  }
  brief.overflowing = overflowing
  const zone = document.getElementById('orchestrator-brief-zone')
  if (!zone) {
    syncOrchestratorBriefResizeObserver()
    return
  }
  zone.innerHTML = orchestratorBriefHtml()
  syncOrchestratorBriefResizeObserver()
}

function decisionZoneHtml(card) {
  const dec = state.detail && state.detail.decision
  if (!dec) return ''
  if (dec.loading && !dec.loaded) {
    return `<section class="panel decision-panel"><div class="state-inline">${icon('refresh', 16, 'tf-spin')} 正在读取待确认问题…</div></section>`
  }
  if (dec.error && !dec.data) {
    return `<section class="panel decision-panel"><div class="state-inline is-error">${icon('warning', 14)} 读取待确认问题失败：${esc(dec.error)}</div><button class="btn secondary" type="button" data-action="refresh-decision">重试</button></section>`
  }
  const forms = visibleDecisionForms(card, dec)
  const confirmedBanner = dec.confirmedMessage
    ? `<section class="panel decision-panel is-confirmed"><div class="decision-banner is-success" role="status">${icon('check-circle', 16)}<span>${esc(dec.confirmedMessage)}</span></div></section>`
    : ''
  const cachedErrorBanner =
    dec.error && dec.data
      ? `<div class="decision-banner is-error" role="alert" data-role="decision-load-error">${icon('warning', 14)}<span>读取待确认问题失败：${esc(dec.error)}</span><button class="decision-conflict-refresh" type="button" data-action="refresh-decision"${writeDisabled()}>重试</button></div>`
      : ''
  const closedBanner =
    decisionDetailClosed(state.detail) && isNeedsReviewState(card, state.detail)
      ? `<div class="decision-banner is-error" role="status" data-role="decision-closed-banner">${icon('warning', 14)}<span>该会话已关闭，仅支持查看历史</span></div>`
      : ''
  if (forms.length === 0) return confirmedBanner + cachedErrorBanner + closedBanner
  const hasConflicts = Object.keys(dec.conflicts || {}).length > 0
  const batchRefresh =
    dec.batchErrorRefresh && !decisionDetailClosed(state.detail)
      ? `<button class="decision-conflict-refresh" type="button" data-action="refresh-decision"${writeDisabled()}${dec.refreshingItemKey ? ' disabled' : ''}>刷新待确认</button>`
      : ''
  const batchError =
    dec.batchError && (dec.batchErrorRefresh || !hasConflicts)
      ? `<div class="decision-banner is-error" role="alert" data-role="decision-batch-conflict">${icon('warning', 14)}<span>${esc(dec.batchError)}</span>${batchRefresh}</div>`
      : ''
  return (
    confirmedBanner +
    cachedErrorBanner +
    closedBanner +
    batchError +
    forms.map((form) => renderDecisionForm(form, card, dec)).join('')
  )
}

function renderDecisionZone() {
  const zone = document.getElementById('decision-zone')
  if (!zone) return
  const card = findCard(state.openCardId)
  if (!card) return
  if (isImeCompositionActive()) {
    imeComposition.pendingDecision = true
    return
  }
  imeComposition.pendingDecision = false
  const captured = captureScrollAndFocus()
  zone.innerHTML = decisionZoneHtml(card)
  renderHeader()
  renderFooter()
  renderNeedsApprovalZone()
  if (state.detail && isNeedsReviewState(card, state.detail)) scheduleDetailApprovals(state.detail, card)
  restoreScrollAndFocus(captured, { chat: false })
}

function formatMessageText(text) {
  return renderMarkdown(text)
}

function messageEntriesHtml(messages, options = {}) {
  if (!messages) return `<div class="state-inline">正在等待对话数据…</div>`
  const keyPrefix = options.keyPrefix || 'chat'
  const expandedTools = options.expandedTools || new Set()
  const retryAction = options.retryAction || 'chat-refresh'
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
        const approvalId =
          entry.kind === 'approval' && typeof entry.approvalId === 'string' ? entry.approvalId.trim() : ''
        const denyAction =
          entry.kind === 'approval' && entry.pending !== false && approvalId
            ? `<button class="btn danger chat-approval-deny" type="button" data-action="deny-approval" data-approval-id="${esc(approvalId)}" data-write="1">拒绝并说明原因</button>`
            : entry.kind === 'approval' && entry.pending !== false
              ? `<span class="chat-approval-guidance">前往 Orca 窗口处理</span>`
              : ''
        return `<div class="chat-row is-assistant"><div class="chat-bubble is-notice">${icon('warning', 14)}<span>${esc(entry.text || '')}${entry.pending ? '（待处理）' : ''}</span>${denyAction}</div></div>`
      }
      return ''
    })
    .join('')
  return `${limitedHtml}${closedBanner}${rows}`
}

const imeComposition = {
  composing: false,
  target: null,
  pendingFooter: false,
  pendingDetail: false,
  pendingDecision: false,
  flushing: false,
}

function isImeComposing() {
  return imeComposition.composing === true
}

function isImeCompositionActive() {
  if (imeComposition.flushing) return false
  if (isImeComposing()) return true
  const active = activeTextInputElement()
  return Boolean(
    active &&
      (active.isComposing === true || (active.dataset && active.dataset.composing === '1')),
  )
}

function activeTextInputElement() {
  const active = typeof document.activeElement !== 'undefined' ? document.activeElement : null
  if (!active || typeof active !== 'object') return null
  const tag = typeof active.tagName === 'string' ? active.tagName.toLowerCase() : ''
  if (tag !== 'input' && tag !== 'textarea') return null
  return active
}

function activeInputInElement(container, active) {
  if (!container || !active) return false
  if (typeof container.contains === 'function') {
    try {
      if (container.contains(active)) return true
    } catch (error) {
      // Fall back to HTML/id matching for mock or detached elements.
    }
  }
  const html = typeof container.innerHTML === 'string' ? container.innerHTML : ''
  if (!html) return false
  if (typeof active.id === 'string' && active.id && html.includes(`id="${active.id}"`)) return true
  const role = active.dataset && active.dataset.role ? String(active.dataset.role) : ''
  if (role && html.includes(`data-role="${role}"`)) return true
  return false
}

function shouldDeferImeRebuild(container) {
  if (!isImeComposing()) return false
  const active = activeTextInputElement()
  if (!active) return false
  return activeInputInElement(container, active)
}

function handleCompositionStart(event) {
  const target = event && event.target && typeof event.target === 'object' ? event.target : activeTextInputElement()
  imeComposition.composing = true
  imeComposition.target = target || null
  if (target && target.dataset) target.dataset.composing = '1'
}

function flushImeCompositionPending() {
  const pendingDetail = imeComposition.pendingDetail
  const pendingDecision = imeComposition.pendingDecision
  const pendingFooter = imeComposition.pendingFooter
  imeComposition.pendingDetail = false
  imeComposition.pendingDecision = false
  imeComposition.pendingFooter = false
  if (pendingDetail) renderApp()
  else if (pendingDecision) renderDecisionZone()
  else if (pendingFooter) renderFooter()
}

function resetImeComposition({ flush = true } = {}) {
  const target = imeComposition.target
  imeComposition.composing = false
  imeComposition.target = null
  if (target && target.dataset && target.dataset.composing) {
    try {
      delete target.dataset.composing
    } catch (error) {
      target.dataset.composing = ''
    }
  }
  if (flush) {
    imeComposition.flushing = true
    try {
      flushImeCompositionPending()
    } finally {
      imeComposition.flushing = false
    }
  } else {
    imeComposition.pendingFooter = false
    imeComposition.pendingDetail = false
    imeComposition.pendingDecision = false
  }
}

function handleCompositionEnd() {
  if (
    !imeComposition.composing &&
    !imeComposition.pendingFooter &&
    !imeComposition.pendingDetail &&
    !imeComposition.pendingDecision
  ) {
    return
  }
  resetImeComposition({ flush: true })
}

function handleImeFocusIn(event) {
  if (!imeComposition.composing) return
  const target = event && event.target && typeof event.target === 'object' ? event.target : null
  if (target && target === imeComposition.target) return
  resetImeComposition({ flush: true })
}

function handleImeBlur() {
  if (!imeComposition.composing) return
  resetImeComposition({ flush: true })
}

function handleImePageUnload() {
  resetImeComposition({ flush: false })
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('compositionstart', handleCompositionStart, true)
  document.addEventListener('compositionend', handleCompositionEnd, true)
  document.addEventListener('focusin', handleImeFocusIn, true)
  document.addEventListener('blur', handleImeBlur, true)
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', handleImePageUnload)
  window.addEventListener('beforeunload', handleImePageUnload)
}

function captureScrollAndFocus() {
  const active = typeof document.activeElement !== 'undefined' ? document.activeElement : null
  let focus = null
  if (active && typeof active === 'object') {
    const tag = typeof active.tagName === 'string' ? active.tagName.toLowerCase() : ''
    if (tag === 'input' || tag === 'textarea') {
      const isComposing =
        !imeComposition.flushing &&
        (active.isComposing === true || isImeComposing() || (active.dataset && active.dataset.composing === '1'))
      const id = typeof active.id === 'string' ? active.id : ''
      let selector = ''
      if (!id && active.dataset && active.dataset.role) {
        selector = `[data-role="${String(active.dataset.role)}"]`
        if (active.dataset.formKey) selector += `[data-form-key="${String(active.dataset.formKey)}"]`
        if (active.dataset.q !== undefined && active.dataset.q !== '') selector += `[data-q="${String(active.dataset.q)}"]`
      }
      focus = {
        id,
        selector,
        selectionStart: typeof active.selectionStart === 'number' ? active.selectionStart : null,
        selectionEnd: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
        value: typeof active.value === 'string' ? active.value : '',
        isComposing,
      }
    }
  }
  const detailScroller = document.getElementById('detail-scroll')
  const briefBody = document.getElementById('orchestrator-brief-body')
  const chatScroller = document.getElementById('chat-scroll')
  return {
    detailScrollTop: detailScroller ? detailScroller.scrollTop : null,
    briefScrollTop: briefBody ? briefBody.scrollTop : null,
    chatScrollTop: chatScroller ? chatScroller.scrollTop : null,
    focus,
  }
}

function restoreScrollAndFocus(captured, options = {}) {
  if (!captured) return
  if (options.detail !== false) {
    const detailScroller = document.getElementById('detail-scroll')
    if (detailScroller) {
      if (options.detailAutoScroll === true) detailScroller.scrollTop = detailScroller.scrollHeight
      else if (typeof captured.detailScrollTop === 'number') detailScroller.scrollTop = captured.detailScrollTop
    }
    const briefBody = document.getElementById('orchestrator-brief-body')
    if (briefBody && typeof captured.briefScrollTop === 'number') {
      briefBody.scrollTop = captured.briefScrollTop
    }
  }
  if (options.chat !== false) {
    const chatScroller = document.getElementById('chat-scroll')
    if (chatScroller) {
      if (options.chatAutoScroll === true) chatScroller.scrollTop = chatScroller.scrollHeight
      else if (typeof captured.chatScrollTop === 'number') chatScroller.scrollTop = captured.chatScrollTop
    }
  }
  const focus = captured.focus
  if (!focus || options.focus === false) return
  if (focus.isComposing || isImeComposing()) return
  let el = null
  if (focus.id && typeof document.getElementById === 'function') el = document.getElementById(focus.id)
  else if (focus.selector && typeof document.querySelector === 'function') {
    try {
      el = document.querySelector(focus.selector)
    } catch (error) {
      el = null
    }
  }
  if (!el || typeof el.focus !== 'function') return
  if (
    typeof focus.value === 'string' &&
    typeof el.value === 'string' &&
    options.restoreValue !== false &&
    el.value !== focus.value
  ) {
    el.value = focus.value
  }
  el.focus()
  if (
    typeof el.setSelectionRange === 'function' &&
    typeof focus.selectionStart === 'number' &&
    typeof focus.selectionEnd === 'number'
  ) {
    try {
      el.setSelectionRange(focus.selectionStart, focus.selectionEnd)
    } catch (error) {
      // Ignore selection restore on input types that do not support it.
    }
  }
}

function detailApprovalCandidates(card) {
  const out = []
  const seen = new Set()
  const add = (raw, participant) => {
    if (!raw) return
    const dispatchId = String(raw.dispatchId || raw.nodeId || '')
      .trim()
      .replace(/^worker:/, '')
    if (!dispatchId || seen.has(dispatchId)) return
    const rawState = String(raw.state || raw.status || '')
      .trim()
      .toLowerCase()
    if (rawState !== 'waiting' && rawState !== 'blocked') return
    seen.add(dispatchId)
    const participantName = participant && participant.botName ? participant.botName : ''
    const rawRevision =
      raw.revision !== undefined && raw.revision !== null
        ? raw.revision
        : raw.updatedAt !== undefined && raw.updatedAt !== null
          ? raw.updatedAt
          : raw.lastActivityAt !== undefined && raw.lastActivityAt !== null
            ? raw.lastActivityAt
            : ''
    out.push({
      dispatchId,
      state: rawState,
      title: String(raw.title || raw.agent || participantName || dispatchId),
      ownerBotName: String(raw.ownerBotName || participantName || ''),
      revision: String(rawRevision),
    })
  }
  const participants = Array.isArray(card && card.participants) ? card.participants : []
  for (const participant of participants) {
    for (const worker of participantDirectWorkers(card, participant)) add(worker, participant)
    for (const worker of Array.isArray(participant.activeWorkers) ? participant.activeWorkers : []) {
      add(worker, participant)
    }
  }
  for (const entry of Array.isArray(card && card.embeddedNodes) ? card.embeddedNodes : []) {
    if (!entry || entry.kind !== 'worker') continue
    add(
      {
        dispatchId: entry.nodeId,
        state: entry.status,
        title: entry.title || entry.botName || entry.agent,
        ownerBotName: entry.botName || '',
        revision: entry.revision !== undefined ? entry.revision : entry.updatedAt,
      },
      null,
    )
  }
  for (const worker of Array.isArray(card && card.workers) ? card.workers : []) add(worker, null)
  return out
}

function detailApprovalSignature(candidate, card) {
  const cardRevision =
    card && typeof card === 'object'
      ? card.revision !== undefined && card.revision !== null
        ? card.revision
        : card.updatedAt !== undefined && card.updatedAt !== null
          ? card.updatedAt
          : ''
      : ''
  const snapshotRevision =
    state.snapshot && typeof state.snapshot === 'object'
      ? state.snapshot.revision !== undefined && state.snapshot.revision !== null
        ? state.snapshot.revision
        : state.snapshot.snapshotRevision !== undefined && state.snapshot.snapshotRevision !== null
          ? state.snapshot.snapshotRevision
          : ''
      : ''
  return JSON.stringify({
    dispatchId: candidate.dispatchId,
    state: candidate.state,
    title: candidate.title,
    ownerBotName: candidate.ownerBotName,
    revision: candidate.revision || '',
    cardRevision,
    snapshotRevision,
  })
}

function invalidateDetailApprovalCache(dispatchId = '') {
  const detail = state.detail
  if (!detail || !detail.approvals || !(detail.approvals.entries instanceof Map)) return
  const id = String(dispatchId || '')
  if (id) detail.approvals.entries.delete(id)
  else detail.approvals.entries.clear()
}

function refetchDetailApprovals() {
  const detail = state.detail
  if (!detail || !detail.approvals) return
  if (state.view !== 'detail' || state.disconnected || decisionDetailClosed(detail)) return
  const card = findCard(detail.cardId)
  if (card) scheduleDetailApprovals(detail, card)
}

function needsApprovalZoneHtml(card) {
  const detail = state.detail
  if (!detail || !detail.approvals) return ''
  const candidates = detailApprovalCandidates(card)
  if (candidates.length === 0) return ''
  const approvalWriteDisabled = decisionDetailClosed(detail) || state.disconnected ? ' disabled' : ''
  const rows = []
  for (const candidate of candidates) {
    const entry = detail.approvals.entries.get(candidate.dispatchId)
    if (!entry || entry.loading || !entry.loaded) continue
    if (entry.approvalId) {
      rows.push(`<div class="needs-approval-row" data-dispatch-id="${esc(candidate.dispatchId)}">
        <span>${esc(entry.title || candidate.title)}：权限请求待处理</span>
        <button class="btn danger chat-approval-deny" type="button" data-action="deny-approval" data-approval-id="${esc(entry.approvalId)}" data-dispatch-id="${esc(candidate.dispatchId)}" data-worker-title="${esc(entry.title || candidate.title)}" data-write="1"${approvalWriteDisabled}>拒绝并说明原因</button>
      </div>`)
    } else {
      rows.push(`<div class="needs-approval-row" data-dispatch-id="${esc(candidate.dispatchId)}"><span>${esc(entry.title || candidate.title)}：前往 Orca 窗口处理</span></div>`)
    }
  }
  if (rows.length === 0) return ''
  return `<section class="needs-approvals panel" data-role="needs-approvals" role="status" aria-label="待处理审批">${rows.join('')}</section>`
}

function renderNeedsApprovalZone() {
  const zone = document.getElementById('needs-approval-zone')
  if (!zone) return
  const card = findCard(state.openCardId)
  if (!card || !state.detail || !isNeedsReviewState(card, state.detail)) {
    zone.innerHTML = ''
    return
  }
  const candidates = detailApprovalCandidates(card)
  const candidateIds = new Set(candidates.map((candidate) => candidate.dispatchId))
  const candidatesKey = Array.from(candidateIds).sort().join('\u0000')
  if (state.detail.approvals && state.detail.approvals.entries instanceof Map) {
    const approvals = state.detail.approvals
    const entries = approvals.entries
    if (typeof approvals.candidatesKey === 'string' && approvals.candidatesKey !== candidatesKey) {
      entries.clear()
    }
    approvals.candidatesKey = candidatesKey
    for (const dispatchId of Array.from(entries.keys())) {
      if (!candidateIds.has(dispatchId)) entries.delete(dispatchId)
    }
    for (const candidate of candidates) {
      const entry = entries.get(candidate.dispatchId)
      if (
        entry &&
        typeof entry.signature === 'string' &&
        entry.signature !== detailApprovalSignature(candidate, card)
      ) {
        entries.delete(candidate.dispatchId)
      }
    }
  }
  zone.innerHTML = needsApprovalZoneHtml(card)
}

function scheduleDetailApprovals(detail, card) {
  if (!detail || !detail.approvals || state.disconnected) return
  if (state.view !== 'detail' || state.detail !== detail || !card) return
  if (!isNeedsReviewState(card, detail) || decisionDetailClosed(detail)) return
  if (typeof queueMicrotask === 'function') {
    queueMicrotask(() => ensureDetailApprovals(detail, card))
  } else {
    void Promise.resolve().then(() => ensureDetailApprovals(detail, card))
  }
}

function ensureDetailApprovals(detail, card) {
  if (!detail || !detail.approvals || state.disconnected) return
  if (state.view !== 'detail' || state.detail !== detail || !card) return
  if (!isNeedsReviewState(card, detail) || decisionDetailClosed(detail)) return
  const candidates = detailApprovalCandidates(card)
  const candidateIds = new Set(candidates.map((candidate) => candidate.dispatchId))
  const candidatesKey = Array.from(candidateIds).sort().join('\u0000')
  if (
    typeof detail.approvals.candidatesKey === 'string' &&
    detail.approvals.candidatesKey !== candidatesKey
  ) {
    detail.approvals.entries.clear()
  }
  detail.approvals.candidatesKey = candidatesKey
  for (const dispatchId of Array.from(detail.approvals.entries.keys())) {
    if (!candidateIds.has(dispatchId)) detail.approvals.entries.delete(dispatchId)
  }
  for (const candidate of candidates) {
    const signature = detailApprovalSignature(candidate, card)
    const existing = detail.approvals.entries.get(candidate.dispatchId)
    if (existing && existing.signature === signature) {
      existing.title = candidate.title
      existing.state = candidate.state
      if (existing.loading || existing.loaded) continue
    }
    const entry = {
      dispatchId: candidate.dispatchId,
      title: candidate.title,
      state: candidate.state,
      signature,
      approvalId: null,
      loading: true,
      loaded: false,
      error: null,
    }
    detail.approvals.entries.set(candidate.dispatchId, entry)
    void (async () => {
      try {
        const data = await api(`/api/worker/${encodeURIComponent(candidate.dispatchId)}/approval`, {
          timeout: 10000,
        })
        if (state.view !== 'detail' || state.detail !== detail) return
        if (detail.approvals.entries.get(candidate.dispatchId) !== entry) return
        const approvalId =
          data && data.ok && typeof data.approvalId === 'string' ? data.approvalId.trim() : ''
        entry.approvalId = approvalId || null
        entry.loading = false
        entry.loaded = true
        entry.error = null
      } catch (error) {
        if (state.view !== 'detail' || state.detail !== detail) return
        if (detail.approvals.entries.get(candidate.dispatchId) !== entry) return
        entry.approvalId = null
        entry.loading = false
        entry.loaded = true
        entry.error = (error && error.message) || '读取权限请求失败'
        if (error && error.status === 0) noteFailure()
      }
      if (state.view !== 'detail' || state.detail !== detail) return
      renderDetailMain({ preserveScroll: true })
      renderNeedsApprovalZone()
    })()
  }
}

function detailMetaStripHtml(card) {
  const items = []
  if (card.archived) items.push('<span class="detail-meta__item">已归档</span>')
  const time = waitLabel(card)
  if (time) items.push(`<span class="detail-meta__item">${esc(time)}</span>`)
  if (card.lane === 'blocked') {
    const reason =
      (typeof card.activityText === 'string' && card.activityText.trim()) ||
      (typeof card.subStatus === 'string' && card.subStatus.trim() && card.subStatus.trim() !== '异常阻塞'
        ? card.subStatus.trim()
        : '')
    if (reason) {
      items.push(`<span class="detail-meta__item is-blocked">${icon('warning', 13)}<span>${esc(reason)}</span></span>`)
    }
  }
  const cleanup = cleanupStripHtml(card)
  if (items.length === 0 && !cleanup) return ''
  return `<div class="detail-meta-strip" data-role="detail-meta-strip">${items.join('')}${cleanup}</div>`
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
  const captured = captureScrollAndFocus()
  const participants = Array.isArray(card.participants) ? card.participants : []
  const project = (card.projects || [])[0]
  const activeDownstream = activeParticipants(participants)
  const workerCount =
    Number(card.activeWorkerCount) ||
    participants.reduce((sum, p) => sum + participantDirectWorkerCount(card, p), 0)
  const downstreamSummary =
    activeDownstream.length > 0
      ? `${activeDownstream.length} 个活跃${workerCount > 0 ? ` · ${workerCount} Worker` : ''}`
      : '暂无活跃'
  const downstreamRows =
    participants.length > 0
      ? participants.map((p) => botBranchHtml(card, p)).join('')
      : `<div class="empty-inline">暂无下游 Bot</div>`

  const metaHtml = `<div class="card__meta">
    ${project ? `<span class="project-chip" title="${esc((card.projects || []).join(', '))}">${esc(project)}</span>` : ''}
    ${card.lane === 'done' && card.archived ? '<span class="status-chip">已归档</span>' : ''}
    <span class="card__time${card.lane === 'needs_confirm' ? ' is-confirm' : ''}">${esc(waitLabel(card))}</span>
  </div>`

  const needsReview = isNeedsReviewState(card, state.detail)
  const hasDecisionUi = needsReview || hasDecisionForms(card)
  detail.needsReviewRendered = needsReview
  const summaryZoneHtml = `<div id="orchestrator-brief-zone">${orchestratorBriefHtml()}</div>`
  const decisionZoneStr = `<div id="decision-zone">${decisionZoneHtml(card)}</div>`
  const needsContextStr = `<div id="needs-context-zone">${needsSourcePanelHtml()}</div>`
  const approvalZoneStr = `<div id="needs-approval-zone">${needsReview ? needsApprovalZoneHtml(card) : ''}</div>`
  const downstreamPanel = `<section class="panel downstream-panel">
    <button class="panel__head" type="button" data-action="toggle-downstream" aria-expanded="${detail.downstreamOpen ? 'true' : 'false'}">
      <span class="panel__head-main">关联下游 (${participants.length})</span>
      <span class="downstream-panel__summary" data-role="downstream-summary">${esc(downstreamSummary)}</span>
      ${icon('chevron-right', 15)}
    </button>
    <div class="downstream-list" id="downstream-list"${detail.downstreamOpen ? '' : ' hidden'}>${downstreamRows}</div>
  </section>`
  const html = `<div class="detail-scroll tf-scroll${hasDecisionUi ? ' has-decision' : ''}" id="detail-scroll" data-detail-state="${needsReview ? 'review' : 'summary'}">
    ${
      needsReview
        ? `<p class="detail-title-text">${esc(card.title)}</p>${metaHtml}${cleanupStripHtml(card)}`
        : detailMetaStripHtml(card)
    }
    ${summaryZoneHtml}
    ${
      needsReview
        ? `${needsContextStr}${decisionZoneStr}${approvalZoneStr}${downstreamPanel}`
        : `${downstreamPanel}${decisionZoneStr}${needsContextStr}`
    }
  </div>`

  if (shouldDeferImeRebuild(root)) {
    imeComposition.pendingDetail = true
    return
  }
  root.innerHTML = html
  syncOrchestratorBriefOverflow()
  syncOrchestratorBriefResizeObserver()
  restoreScrollAndFocus(captured, {
    chat: false,
    detail: preserveScroll,
    detailAutoScroll: Boolean(detail.autoScrollPending),
  })
  detail.autoScrollPending = false
  if (needsReview) scheduleDetailApprovals(detail, card)
}

function deferImeFooterRebuild(footer) {
  if (!shouldDeferImeRebuild(footer)) return false
  imeComposition.pendingFooter = true
  return true
}

function renderFooter() {
  const footer = document.getElementById('detail-footer')
  if (!footer) return
  if (state.view === 'detail') {
    const card = findCard(state.openCardId)
    const detail = state.detail
    const dec = detail && detail.decision
    const decisionScroller = document.getElementById('detail-scroll')
    const forms = visibleDecisionForms(card, dec)
    if (isNeedsReviewState(card, state.detail) || forms.length > 0) {
      const waitingKeys = new Set(Object.keys((dec && dec.waitingByKey) || {}))
      const staleKeys = new Set(Object.keys((dec && dec.staleForms) || {}))
      const closed = decisionDetailClosed(detail)
      const footerState = decisionFooterStateModel(
        forms,
        (dec && dec.selections) || {},
        (dec && dec.textByQuestion) || {},
        waitingKeys,
        {
          submitting: Boolean(dec && dec.submitting),
          disconnected: state.disconnected,
          closed,
          staleKeys,
        },
      )
      const signature = `decision:${card.cardId}:${footerState.label}:${footerState.disabled ? '1' : '0'}:${dec && dec.submitting ? '1' : '0'}:${state.disconnected ? '1' : '0'}:${closed ? '1' : '0'}:${waitingKeys.size}:${staleKeys.size}:${Object.keys((dec && dec.conflicts) || {}).length}`
      if (decisionScroller) decisionScroller.classList.add('has-decision')
      footer.hidden = false
      if (footer.dataset.signature === signature && footer.querySelector('.decision-submit')) {
        return
      }
      if (deferImeFooterRebuild(footer)) return
      const captured = captureScrollAndFocus()
      footer.dataset.signature = signature
      footer.innerHTML = `<div class="decision-footer">
        <p class="decision-footer__hint">可仅提交已填项，其余保留待确认</p>
        <label class="followup-now decision-now"><input type="checkbox" id="decision-now" data-role="decision-now"${dec && dec.now ? ' checked' : ''}><span class="followup-now__text">立即插队<span class="followup-now__hint">不等待当前回合结束，立刻插入发送</span></span></label>
        <button class="btn primary decision-submit" type="button" data-action="submit-decision" data-write="1"${footerState.disabled ? ' disabled' : ''}>${esc(footerState.label)}</button>
      </div>`
      updateFooterState()
      restoreScrollAndFocus(captured, { detail: false, chat: false })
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
    const closed = decisionDetailClosed(detail)
    if (card.lane === 'done') {
      const signature = `detail-done:${card.cardId}:${chatId}:${closed ? '1' : '0'}:${state.disconnected ? '1' : '0'}:${card.archived ? '1' : '0'}`
      if (footer.dataset.signature === signature && footer.querySelector('.detail-footer-actions')) {
        updateFooterState()
        return
      }
      if (deferImeFooterRebuild(footer)) return
      const captured = captureScrollAndFocus()
      footer.hidden = false
      footer.dataset.signature = signature
      footer.innerHTML = `<div class="detail-footer-actions is-single">
        <button class="btn primary detail-enter-chat" type="button" data-action="open-origin-chat" data-chat-id="${esc(chatId)}" data-role="detail-enter-chat">进入原对话 ↗</button>
      </div>`
      updateFooterState()
      restoreScrollAndFocus(captured, { detail: false, chat: false })
      return
    }
    const finishing = state.finishingCards.has(card.cardId)
    const signature = `detail-summary:${card.cardId}:${chatId}:${card.lane}:${finishing ? '1' : '0'}:${closed ? '1' : '0'}:${state.disconnected ? '1' : '0'}:${card.archived ? '1' : '0'}`
    if (footer.dataset.signature === signature && footer.querySelector('.detail-footer-actions')) {
      updateFooterState()
      return
    }
    if (deferImeFooterRebuild(footer)) return
    const captured = captureScrollAndFocus()
    footer.hidden = false
    footer.dataset.signature = signature
    footer.innerHTML = `<div class="detail-footer-actions">
      <button class="btn primary detail-enter-chat" type="button" data-action="open-origin-chat" data-chat-id="${esc(chatId)}" data-role="detail-enter-chat">进入原对话 ↗</button>
      <button class="btn secondary detail-finish" type="button" data-action="finish-card" data-card-id="${esc(card.cardId)}" data-write="1" data-role="detail-finish"${writeDisabled()}${finishing ? ' disabled' : ''}>${finishing ? '预检中…' : '✓ 完成收尾'}</button>
    </div>`
    updateFooterState()
    restoreScrollAndFocus(captured, { detail: false, chat: false })
    return
  }
  if (state.view === 'chat' && state.chat && state.chat.chatId) {
    const chat = state.chat
    const signature = `chat:${chat.chatId}`
    if (footer.dataset.signature === signature && footer.querySelector('#followup-form')) {
      updateFooterState()
      return
    }
    if (deferImeFooterRebuild(footer)) return
    const captured = captureScrollAndFocus()
    footer.hidden = false
    footer.dataset.signature = signature
    footer.innerHTML = `<form class="followup-form" id="followup-form" autocomplete="off">
      <input class="followup-input" id="followup-input" type="text" placeholder="给 ${esc(chat.botName || '下游 Bot')} 发追问…" value="${esc(chat.followupText || '')}" aria-label="给 ${esc(chat.botName || '下游 Bot')} 发追问">
      <button class="followup-send" type="submit" data-write="1">发送</button>
      <label class="followup-now"><input type="checkbox" id="followup-now" data-role="followup-now"${chat.followupNow ? ' checked' : ''}><span class="followup-now__text">立即插队<span class="followup-now__hint">不等待当前回合结束，立刻插入发送</span></span></label>
    </form>`
    updateFooterState()
    restoreScrollAndFocus(captured, { detail: false, chat: false })
    return
  }
  if (state.view === 'worker' && state.worker) {
    const worker = state.worker
    const signature = `worker:${worker.dispatchId}:${worker.ownerChatId}:${worker.ownerBotName}`
    if (footer.dataset.signature !== signature || !footer.querySelector('.worker-jump')) {
      if (deferImeFooterRebuild(footer)) return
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

function syncNowCheckboxes() {
  const followNow = document.getElementById('followup-now')
  if (followNow instanceof HTMLInputElement) {
    const holder = state.view === 'chat' ? state.chat : state.view === 'detail' ? state.detail : null
    if (holder) followNow.checked = Boolean(holder.followupNow)
  }
  const decisionNow = document.getElementById('decision-now')
  if (decisionNow instanceof HTMLInputElement && state.detail && state.detail.decision) {
    decisionNow.checked = Boolean(state.detail.decision.now)
  }
}

function updateFooterState() {
  syncNowCheckboxes()
  const form = document.getElementById('followup-form')
  if (!form) return
  const input = document.getElementById('followup-input')
  const button = form.querySelector('.followup-send')
  const holder = state.view === 'chat' ? state.chat : state.view === 'detail' ? state.detail : null
  if (!holder) return
  const closed =
    state.view === 'chat'
      ? Boolean(
          (state.chat && state.chat.closed) ||
            (state.chat && state.chat.messages && state.chat.messages.data && state.chat.messages.data.closed),
        )
      : decisionDetailClosed(state.detail)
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
  const captured = captureScrollAndFocus()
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
  hydrateAvatarImages(root)
  restoreScrollAndFocus(captured, {
    detail: false,
    chatAutoScroll: Boolean(chat.autoScrollPending),
  })
  chat.autoScrollPending = false
  updateFooterState()
}

function renderChatMessages() {
  const list = document.getElementById('chat-list')
  if (!list || !state.chat) return
  const captured = captureScrollAndFocus()
  list.innerHTML = messageEntriesHtml(state.chat.messages, { keyPrefix: state.chat.chatId, expandedTools: state.chat.expandedTools, retryAction: 'chat-refresh' })
  restoreScrollAndFocus(captured, {
    detail: false,
    chatAutoScroll: Boolean(state.chat.autoScrollPending),
  })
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
  const approvalId = workerApprovalIdModel(worker)
  const workerState = worker.data && worker.data.status && worker.data.status.state
  const approvalLoading = Boolean(worker.approval && worker.approval.loading)
  const approvalAction = approvalId
    ? `<button class="btn danger worker-deny" type="button" data-action="worker-deny" data-approval-id="${esc(approvalId)}" data-dispatch-id="${esc(worker.dispatchId)}" data-worker-title="${esc(worker.title || worker.data.title || '')}" data-write="1">拒绝并说明原因</button>`
    : approvalLoading
      ? `<span class="worker-guidance">正在检查权限请求…</span>`
      : workerState === 'waiting' || workerState === 'blocked'
        ? `<span class="worker-guidance">前往 Orca 窗口处理</span>`
        : ''
  root.innerHTML = `<div class="worker-page tf-scroll" id="worker-scroll">
    ${switcher}
    <div class="worker-banner">${icon('lock', 14)}<span>Worker 实时进展（只读）</span><span class="worker-banner__meta">${esc(workerStatusText(worker) || '等待同步')}</span></div>
    ${approvalAction ? `<div class="worker-approval">${approvalAction}</div>` : ''}
    ${bodyHtml}
  </div>`
  hydrateAvatarImages(root)
}

/* ------------------------------------------------------------------ rendering: drawers */

function renderDrawer() {
  const root = document.getElementById('drawer-root')
  if (!root) return
  if (state.watchdog.open) {
    renderWatchdogDrawer(root)
    return
  }
  root.innerHTML = ''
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

/**
 * The persistent「Worker 路由」card shown inside the inspection drawer even at zero alerts. It
 * projects ONLY the three-field workerRouteHealth contract; an absent field (old server) degrades to
 * a neutral note with no fabricated numbers. Never renders a Profile name or model identifier.
 */
function workerRouteHealthCardHtml() {
  const health = state.snapshot ? state.snapshot.workerRouteHealth : null
  const view = workerRouteHealthView(health)
  if (!view) {
    return `<section class="wr-health-card" data-role="worker-route-health">
      <div class="wr-health-card__head"><h3>Worker 路由</h3></div>
      <div class="wr-health-card__body"><p class="wr-health-card__muted">当前服务端版本暂未提供路由健康摘要，请升级 Orca 后查看。</p></div>
    </section>`
  }
  const toneClass = view.status === 'ok' ? 'is-ok' : view.status === 'warning' ? 'is-warning' : 'is-error'
  return `<section class="wr-health-card" data-role="worker-route-health">
    <div class="wr-health-card__head"><h3>Worker 路由</h3></div>
    <div class="wr-health-card__body">
      <div class="wr-health-row"><span class="wr-health-row__label">规则总数</span><span class="wr-health-row__value">${view.ruleCount} 条</span></div>
      <div class="wr-health-row"><span class="wr-health-row__label">健康状态</span><span class="wr-health-pill ${toneClass}"><span class="wr-health-pill__dot"></span>${esc(view.label)}</span></div>
      <div class="wr-health-row"><span class="wr-health-row__label">告警数</span><span class="wr-health-row__value">${view.warningCount} 条</span></div>
      <div class="wr-health-hint">${icon('info', 15)}<span>请前往电脑端设置修改路由规则</span></div>
    </div>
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
  const delegateTo = orchestratorName()
  const permanentlyIgnored = (view && view.permanentlyIgnoredCount) || 0
  const snapshot = state.snapshot || {}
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
            : alerts.length === 0
              ? `<div class="wd-ok-banner" role="status" data-role="watchdog-normal">
                  <span class="wd-ok-banner__icon">${icon('check-circle', 18)}</span>
                  <div class="wd-ok-banner__text">
                    <span class="wd-ok-banner__title">任务巡检正常 · 0 条待处理告警</span>
                    <span class="wd-ok-banner__sub">Worker 路由状态独立统计，不计入顶栏巡检计数</span>
                  </div>
                </div>`
              : ''
        }
        ${workerRouteHealthCardHtml()}
        ${!wd.loading && alerts.length > 0 ? groups : ''}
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
    const isDeny = modal.variant === 'deny'
    const confirmDisabled =
      modal.busy || state.disconnected || (isDeny && String(modal.reason || '').trim().length === 0)
    root.innerHTML = `<div class="modal-backdrop" data-role="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head">
          <h2 id="modal-title">${modal.danger ? icon('warning', 18) : ''}${esc(modal.title || '确认')}</h2>
          <button class="icon-btn" type="button" data-action="modal-close" aria-label="关闭"${modal.busy ? ' disabled' : ''}>${icon('close', 18)}</button>
        </div>
        <div class="modal-body">
          <p class="modal-lede">${esc(isDeny ? '仅本次拒绝并带原因续跑，不会停止 Worker' : modal.message || '')}</p>
          ${
            isDeny
              ? `<label class="field"><span class="field-label">拒绝原因（必填）</span><textarea class="field-input field-textarea" id="deny-reason-input" data-modal-field="reason" rows="3" placeholder="说明为什么只拒绝本次权限请求…"${modal.busy ? ' disabled' : ''}>${esc(modal.reason || '')}</textarea></label>`
              : ''
          }
          ${modal.error ? `<div class="form-error" role="alert">${icon('warning', 14)}<span>${esc(modal.error)}</span></div>` : ''}
        </div>
        <div class="modal-foot">
          <button class="btn secondary" type="button" data-action="modal-close"${modal.busy ? ' disabled' : ''}>取消</button>
          <button class="btn ${modal.danger ? 'danger' : 'primary'}" type="button" data-action="confirm-ok" data-write="1"${confirmDisabled ? ' disabled' : ''}>${modal.busy ? '处理中…' : esc(modal.confirmLabel || '确认')}</button>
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
  root.innerHTML = ''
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
  renderPersistWarning()
  renderHeader()
  renderView()
  renderFooter()
  syncOrchestratorBriefResizeObserver()
}

/* ------------------------------------------------------------------ routing */

function updateUrl({ push = false, pushedFrom = undefined } = {}) {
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
  let cardId = null
  let chatId = null
  if (state.view === 'detail') {
    cardId = state.openCardId || null
    chatId = (state.detail && state.detail.chatId) || null
  } else if (state.view === 'chat' && state.chat) {
    cardId = state.chat.cardId || null
    chatId = state.chat.chatId || null
  } else if (state.view === 'worker' && state.worker) {
    cardId = state.worker.cardId || null
    chatId = state.worker.ownerChatId || null
  }
  const existing = history.state && typeof history.state === 'object' ? history.state : null
  let nextPushedFrom
  if (pushedFrom === 'board' || pushedFrom === 'detail' || pushedFrom === null) {
    nextPushedFrom = pushedFrom
  } else if (push) {
    nextPushedFrom = null
  } else {
    nextPushedFrom =
      existing && (existing.pushedFrom === 'board' || existing.pushedFrom === 'detail')
        ? existing.pushedFrom
        : null
  }
  const payload = {
    tfView: state.view,
    cardId,
    chatId,
    pushedFrom: nextPushedFrom,
    tfRoute: { view: state.view, cardId: state.openCardId, chatId, lane: state.lane },
  }
  if (next === current && !push) {
    if (
      existing &&
      existing.tfView === payload.tfView &&
      existing.cardId === payload.cardId &&
      existing.chatId === payload.chatId &&
      existing.pushedFrom === payload.pushedFrom
    ) {
      return
    }
    history.replaceState(payload, '', next)
    return
  }
  if (push) history.pushState(payload, '', next)
  else history.replaceState(payload, '', next)
}

function showBoard({ updateUrl: update = true, pushedFrom = null } = {}) {
  stopDecisionPoll()
  disconnectOrchestratorBriefResizeObserver()
  clearDecisionTransientLoading(state.detail)
  state.view = 'board'
  state.openCardId = null
  state.detail = null
  state.chat = null
  state.worker = null
  pruneDecisionSessions()
  renderApp()
  if (update) updateUrl({ push: false, pushedFrom })
}

function showDetail(cardId, { push = false, initial = false, pushedFrom = undefined } = {}) {
  const card = findCard(cardId)
  if (!card || card.todo) {
    showToast('找不到该任务')
    return
  }
  const previousView = state.view
  const entryPushedFrom =
    pushedFrom === 'board' || pushedFrom === 'detail' || pushedFrom === null
      ? pushedFrom
      : push
        ? previousView === 'board'
          ? 'board'
          : 'detail'
        : null
  stopDecisionPoll()
  disconnectOrchestratorBriefResizeObserver()
  clearDecisionTransientLoading(state.detail)
  state.view = 'detail'
  state.openCardId = cardId
  state.detail = createDetailState(card)
  if (state.detail.decision) state.detail.decision.now = false
  state.chat = null
  state.worker = null
  renderApp()
  if (push) updateUrl({ push: true, pushedFrom: entryPushedFrom || 'board' })
  else updateUrl({ push: false, pushedFrom: entryPushedFrom })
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
  if (openDetailByChat(chatId)) return
  await refreshSnapshot({ silent: true })
  if (openDetailByChat(chatId)) return
  showToast('处理中的编排会话尚未出现在看板，请稍后刷新查看')
}

function showBotChat(cardId, chatId, botName, botId, { push = false, from = null, closed = false, pushedFrom = undefined } = {}) {
  const card = findCard(cardId)
  if (!card) {
    showToast('找不到该任务')
    return
  }
  if (!chatId) {
    showToast('该 Bot 暂无可用会话')
    return
  }
  const previousView = state.view
  const previousChat = previousView === 'chat' ? state.chat : null
  const fromView =
    from ||
    (previousChat && previousChat.cardId === cardId
      ? previousChat.from
      : previousView === 'detail' || previousView === 'worker'
        ? 'detail'
        : 'board')
  const entryPushedFrom =
    pushedFrom === 'board' || pushedFrom === 'detail' || pushedFrom === null
      ? pushedFrom
      : push
        ? fromView === 'detail'
          ? 'detail'
          : 'board'
        : undefined
  stopDecisionPoll()
  disconnectOrchestratorBriefResizeObserver()
  if (previousView !== 'chat') clearDecisionTransientLoading(state.detail)
  const draft = state.chatDrafts instanceof Map ? state.chatDrafts.get(String(chatId)) : null
  state.view = 'chat'
  state.openCardId = cardId
  state.worker = null
  state.chat = {
    cardId,
    chatId: String(chatId),
    botId: botId || null,
    botName: botName || '下游 Bot',
    title: '',
    closed: Boolean(closed),
    from: fromView,
    followupText: draft && typeof draft.text === 'string' ? draft.text : '',
    followupNow: draft ? draft.now === true : false,
    sending: false,
    messages: { loading: false, loaded: false, error: null, data: null },
    messagesSeq: 0,
    expandedTools: new Set(),
    autoScrollPending: true,
  }
  renderApp()
  if (push) updateUrl({ push: true, pushedFrom: entryPushedFrom || 'board' })
  else updateUrl({ push: false, pushedFrom: entryPushedFrom })
  void loadChatMessages({ autoScroll: true, forceAutoScroll: true })
}

function showWorker(dispatchId, { cardId, ownerChatId = '', ownerBotName = '', title = '', push = false, pushedFrom = undefined } = {}) {
  const card = findCard(cardId)
  if (!card) {
    showToast('找不到所属任务')
    return
  }
  if (!dispatchId) {
    showToast('找不到该 Worker')
    return
  }
  const previousView = state.view
  const entryPushedFrom =
    pushedFrom === 'board' || pushedFrom === 'detail' || pushedFrom === null
      ? pushedFrom
      : push
        ? previousView === 'board'
          ? 'board'
          : 'detail'
        : undefined
  disconnectOrchestratorBriefResizeObserver()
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
    approval: { approvalId: null, loading: false, loaded: false, error: null, state: null, seq: 0 },
  }
  renderApp()
  if (push) updateUrl({ push: true, pushedFrom: entryPushedFrom || 'board' })
  else updateUrl({ push: false, pushedFrom: entryPushedFrom })
  void loadWorkerTranscript({ forceApproval: true })
}

function goBack() {
  stopDecisionPoll()
  const hist = history.state && typeof history.state === 'object' ? history.state : null
  if (hist && (hist.pushedFrom === 'board' || hist.pushedFrom === 'detail') && typeof history.back === 'function') {
    history.back()
    return
  }
  if (state.view === 'chat') {
    const cardId = state.chat ? state.chat.cardId : state.openCardId
    if (cardId && findCard(cardId)) {
      showDetail(cardId, { push: false, initial: true, pushedFrom: null })
    } else {
      showBoard({ updateUrl: true, pushedFrom: null })
    }
    return
  }
  if (state.view === 'worker') {
    const cardId = state.worker ? state.worker.cardId : state.openCardId
    if (cardId && findCard(cardId)) {
      showDetail(cardId, { push: false, initial: true, pushedFrom: null })
    } else {
      showBoard({ updateUrl: true, pushedFrom: null })
    }
    return
  }
  showBoard({ updateUrl: true, pushedFrom: null })
}

window.addEventListener('popstate', (event) => {
  const params = new URLSearchParams(location.search)
  const lane = params.get('lane')
  if (LANES.includes(lane)) state.lane = lane
  const cardId = params.get('card')
  const chatId = params.get('chat')
  const dispatchId = params.get('dispatch')
  const hs =
    event && event.state && typeof event.state === 'object'
      ? event.state
      : history.state && typeof history.state === 'object'
        ? history.state
        : null
  const pushedFrom = hs && (hs.pushedFrom === 'board' || hs.pushedFrom === 'detail') ? hs.pushedFrom : null
  if (cardId && chatId) {
    const card = findCard(cardId)
    const participant = card ? activeParticipants(card.participants).find((entry) => entry.chatId === chatId) : null
    const botName =
      (participant && participant.botName) ||
      (card && card.orchestratorChatId === chatId ? '编排主对话' : '')
    const botId = participant ? participant.botId : card ? card.orchestratorBotId : null
    showBotChat(cardId, chatId, botName, botId, { push: false, from: pushedFrom || undefined, pushedFrom })
  } else if (cardId && dispatchId) {
    showWorker(dispatchId, {
      cardId,
      ownerChatId: params.get('worker-owner-chat') || '',
      ownerBotName: params.get('worker-owner-bot') || '',
      push: false,
      pushedFrom,
    })
  } else if (cardId && findCard(cardId)) {
    showDetail(cardId, { push: false, initial: true, pushedFrom })
  } else {
    showBoard({ updateUrl: true, pushedFrom: null })
  }
})

/* ------------------------------------------------------------------ detail loading */

async function loadDetailData() {
  if (state.view !== 'detail' || !state.detail) return
  const card = findCard(state.detail.cardId)
  if (!card) return
  const detail = state.detail
  await Promise.allSettled([
    loadDecision({ silent: card.lane !== 'needs_confirm' }),
    loadOrchestratorBrief(),
  ])
  if (state.view !== 'detail' || state.detail !== detail) return
  renderHeader()
  const latestCard = findCard(detail.cardId)
  const needsNow = isNeedsReviewState(latestCard, state.detail)
  detail.needsReviewRendered = needsNow
}

function applyDecisionData(detail, data, options) {
  if (!detail || !detail.decision) return false
  const dec = detail.decision
  const opts = options && typeof options === 'object' ? options : {}
  if (decisionDataVersionRegressedModel(dec.appliedVersions, data)) return false
  const previous = dec.data && typeof dec.data === 'object' ? dec.data : { items: [], storedDecisions: [] }
  const dropKeys = new Set(Array.isArray(opts.dropKeys) ? opts.dropKeys : [])
  if (!dec.settledKeys || typeof dec.settledKeys !== 'object') dec.settledKeys = {}
  const settledReconcile = reconcileSettledDecisionKeysModel(dec.settledKeys, decisionFormsModel(data))
  for (const key of settledReconcile.clearedKeys) {
    delete dec.settledKeys[key]
    dropKeys.delete(key)
  }
  for (const key of settledReconcile.dropKeys) dropKeys.add(key)
  const incomingItems = data && Array.isArray(data.items) ? data.items : []
  for (const item of incomingItems) {
    for (const decisionId of collectItemDecisionIds(item)) {
      dropKeys.add(`stored:${decisionId}`)
    }
  }
  const merged = mergeDecisionDataModel(previous, data, { ...opts, dropKeys: Array.from(dropKeys) })
  const forms = decisionFormsModel(merged)
  const formKeySet = new Set(forms.map((form) => form.key))
  const nc = detail.needsContext
  let sourceBindingChanged = false
  if (nc) {
    if (!nc.sourceBindings || typeof nc.sourceBindings !== 'object') nc.sourceBindings = {}
    if (!nc.sourceSeqByKey || typeof nc.sourceSeqByKey !== 'object') nc.sourceSeqByKey = {}
    for (const form of forms) {
      const bindingKey = sourceBindingKey(form)
      const previousBinding = nc.sourceBindings[form.key]
      if (typeof previousBinding === 'string' && previousBinding !== bindingKey) {
        sourceBindingChanged = true
        if (nc.sourceData && typeof nc.sourceData === 'object') delete nc.sourceData[form.key]
        if (nc.sourceError && nc.sourceError.key === form.key) nc.sourceError = null
        if (nc.sourceLoadingKey === form.key) nc.sourceLoadingKey = null
        nc.sourceSeqByKey[form.key] = (Number(nc.sourceSeqByKey[form.key]) || 0) + 1
        if (nc.sourceOpenKey === form.key) nc.sourceOpenKey = null
      }
      nc.sourceBindings[form.key] = bindingKey
    }
  }
  const oldBaselines = dec.baselines && typeof dec.baselines === 'object' ? dec.baselines : {}
  if (!dec.staleForms || typeof dec.staleForms !== 'object') dec.staleForms = {}
  if (!dec.conflicts || typeof dec.conflicts !== 'object') dec.conflicts = {}
  if (!dec.waitingByKey || typeof dec.waitingByKey !== 'object') dec.waitingByKey = {}
  const nextBaselines = {}
  const changedKeys = new Set()
  let releasedWaiting = false
  for (const form of forms) {
    const fingerprint = decisionFormFingerprint(form)
    const previousFingerprint = oldBaselines[form.key]
    if (previousFingerprint && previousFingerprint !== fingerprint) {
      const waitingEntry = dec.waitingByKey && dec.waitingByKey[form.key]
      if (
        waitingEntry &&
        decisionWaitingShrinkCompatible(waitingEntry, form, previousFingerprint)
      ) {
        // Partial early close shrank only the bound decisionIds set (possibly to []): keep the
        // waiting lock and its original target set intact, preserving submitted state and avoiding
        // a false stale state until the item itself settles.
        nextBaselines[form.key] = fingerprint
        continue
      }
      changedKeys.add(form.key)
      // A waiting card whose server version/question/options changed must not stay interlocked:
      // release its old waiting lock (without touching other waiting cards), keep stale notice
      // and free-text draft so the user can reconfirm/reset and submit against the new version.
      if (dec.waitingByKey && dec.waitingByKey[form.key]) {
        delete dec.waitingByKey[form.key]
        releasedWaiting = true
      }
      const questions = decisionFormQuestions(form)
      const validSelectionKeys = new Set(questions.map((_, qi) => selectionKey(form.key, qi)))
      for (const key of Object.keys(dec.selections || {})) {
        if (key.startsWith(`${form.key}:`) && !validSelectionKeys.has(key)) delete dec.selections[key]
      }
      // Never let stale option indexes survive a version/question/option change: clear all
      // selections for this card (empty arrays keep defaults from re-selecting silently), keep
      // any free-text draft visible, and mark the card as needing explicit reconfirmation.
      for (let qi = 0; qi < questions.length; qi += 1) {
        dec.selections[selectionKey(form.key, qi)] = []
      }
      dec.staleForms[form.key] = {
        message: '题目或选项已更新，已清除失效选项，请重新确认后提交',
        changedAt: Date.now(),
      }
    }
    nextBaselines[form.key] = fingerprint
  }
  // Prune state belonging to cards that no longer exist in the merged snapshot.
  for (const key of Object.keys(dec.staleForms)) {
    if (!formKeySet.has(key)) delete dec.staleForms[key]
  }
  for (const key of Object.keys(dec.conflicts)) {
    if (!formKeySet.has(key)) delete dec.conflicts[key]
  }
  let waitingPruned = false
  for (const key of Object.keys(dec.waitingByKey)) {
    if (!formKeySet.has(key)) {
      const waitingEntry = dec.waitingByKey[key]
      if (waitingEntry && !decisionWaitSettledModel(merged, waitingEntry)) continue
      delete dec.waitingByKey[key]
      waitingPruned = true
    }
  }
  for (const key of Object.keys(dec.selections || {})) {
    const sep = key.lastIndexOf(':')
    if (sep <= 0 || !formKeySet.has(key.slice(0, sep))) delete dec.selections[key]
  }
  for (const key of Object.keys(dec.textByQuestion || {})) {
    const sep = key.lastIndexOf(':')
    if (sep <= 0 || !formKeySet.has(key.slice(0, sep))) delete dec.textByQuestion[key]
  }
  if (dec.draftKeys instanceof Set) {
    for (const key of Array.from(dec.draftKeys)) {
      const sep = key.lastIndexOf(':')
      if (sep <= 0 || !formKeySet.has(key.slice(0, sep))) dec.draftKeys.delete(key)
    }
  }
  if ((releasedWaiting || waitingPruned) && Object.keys(dec.waitingByKey || {}).length === 0) {
    stopDecisionPollForDecision(dec)
  }
  const appliedVersions = { ...(dec.appliedVersions && typeof dec.appliedVersions === 'object' ? dec.appliedVersions : {}) }
  for (const form of decisionFormsModel(data)) {
    if (form.kind !== 'item' || form.itemNumber === null || form.itemNumber === undefined) continue
    const version = Number(form.itemVersion)
    if (!Number.isFinite(version)) continue
    const previousVersion = Number(appliedVersions[form.key])
    appliedVersions[form.key] = Number.isFinite(previousVersion) ? Math.max(previousVersion, version) : version
  }
  dec.appliedVersions = appliedVersions
  dec.baselines = nextBaselines
  dec.data = merged
  dec.loading = false
  dec.loaded = true
  dec.error = null
  const skipSync = new Set([...changedKeys, ...Object.keys(dec.staleForms)])
  syncDecisionSelections(merged, { skipKeys: skipSync })
  const isCurrent = state.view === 'detail' && state.detail === detail
  if (!isCurrent) return false
  const card = findCard(detail.cardId)
  if (!card) return false
  if (sourceBindingChanged) renderNeedsContext()
  if (changedKeys.size > 0) showToast('待确认项内容已更新，请重新确认')
  const previousNeedsReview = detail.needsReviewRendered === true
  const needsNow = isNeedsReviewState(card, state.detail)
  if (detail.needsReviewRendered !== needsNow) {
    detail.needsReviewRendered = needsNow
    renderDetailMain({ preserveScroll: true })
    renderHeader()
    renderFooter()
    if (needsNow && !previousNeedsReview) prefetchOpenFormSourceContexts(detail, card)
  } else {
    detail.needsReviewRendered = needsNow
    renderDecisionZone()
  }
  return needsNow
}

async function loadNeedsContext() {
  /* Legacy full-context fetch is gone; source quotes load on demand per card. */
  renderNeedsContext()
}

function prefetchOpenFormSourceContexts(detail, card) {
  if (!detail || !detail.decision || !detail.needsContext || !card) return
  if (state.disconnected) return
  const dec = detail.decision
  const nc = detail.needsContext
  if (!nc.sourceData || typeof nc.sourceData !== 'object') nc.sourceData = {}
  if (!nc.sourceSeqByKey || typeof nc.sourceSeqByKey !== 'object') nc.sourceSeqByKey = {}
  for (const form of visibleDecisionForms(card, dec)) {
    if (!form.downstreamChatId) continue
    if (nc.sourceData[form.key]) continue
    if (nc.sourceLoadingKey === form.key) continue
    if (nc.sourceError && nc.sourceError.key === form.key) continue
    const formKey = form.key
    const query = decisionSourceContextQueryModel(form)
    const requestBindingKey = sourceBindingKey(form)
    const sourceSeq = (Number(nc.sourceSeqByKey[formKey]) || 0) + 1
    nc.sourceSeqByKey[formKey] = sourceSeq
    const sourceEpoch = Number(nc.sourceSeq) || 0
    void (async () => {
      try {
        const data = await api(needsYouContextPath(detail.chatId, query), { timeout: 10000 })
        if (state.view !== 'detail' || state.detail !== detail) return
        if (sourceSeq !== (Number(nc.sourceSeqByKey[formKey]) || 0)) return
        if (sourceEpoch !== (Number(nc.sourceSeq) || 0)) return
        const latestCard = findCard(detail.cardId)
        const latestForm = latestCard
          ? visibleDecisionForms(latestCard, detail.decision).find((entry) => entry.key === formKey)
          : null
        if (!latestForm || sourceBindingKey(latestForm) !== requestBindingKey) return
        nc.sourceData[formKey] = data
        if (nc.sourceOpenKey === formKey) renderNeedsContext()
      } catch (error) {
        // Silent prefetch failure stays non-blocking; the explicit source quote action retries on demand.
      }
    })()
  }
}

function chatAutoScrollSafe(chatId) {
  const id = String(chatId || '')
  if (!id || state.view !== 'chat' || !state.chat || state.chat.chatId !== id) return false
  const draftEntry = state.chatDrafts instanceof Map ? state.chatDrafts.get(id) : null
  const draftText = draftEntry && typeof draftEntry.text === 'string' ? draftEntry.text : ''
  const chatText = typeof state.chat.followupText === 'string' ? state.chat.followupText : ''
  const inputEl = document.getElementById('followup-input')
  const inputText = inputEl && typeof inputEl.value === 'string' ? inputEl.value : ''
  if ([draftText, chatText, inputText].some((text) => text.trim().length > 0)) return false
  const active = typeof document.activeElement !== 'undefined' ? document.activeElement : null
  const activeTag = active && typeof active.tagName === 'string' ? active.tagName.toLowerCase() : ''
  if (
    isImeComposing() ||
    Boolean(
      active &&
        (active.id === 'followup-input' ||
          (active.dataset && active.dataset.role === 'followup-input') ||
          activeTag === 'input' ||
          activeTag === 'textarea'),
    )
  ) {
    return false
  }
  const scroller = document.getElementById('chat-scroll')
  const scrollTop = scroller ? Number(scroller.scrollTop) || 0 : 0
  const scrollHeight = scroller ? Number(scroller.scrollHeight) || 0 : 0
  const clientHeight = scroller ? Number(scroller.clientHeight) || 0 : 0
  if (
    scroller &&
    scrollHeight > 0 &&
    (clientHeight > 0
      ? scrollHeight > clientHeight + 8 && scrollTop + clientHeight < scrollHeight - 8
      : scrollTop > 0 && scrollTop < scrollHeight - 8)
  ) {
    return false
  }
  return true
}

async function loadChatMessages({ autoScroll = false, forceAutoScroll = false } = {}) {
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
    if (data && typeof data.closed === 'boolean') chat.closed = data.closed
    if (data && data.botName && chat.botName === '下游 Bot') chat.botName = data.botName
    if (data && data.chatTitle) chat.title = data.chatTitle
    renderChatMessages()
    renderHeader()
    if (autoScroll) {
      const canAutoScroll =
        forceAutoScroll ||
        (state.view === 'chat' &&
          state.chat === chat &&
          state.chat.chatId === chat.chatId &&
          chatAutoScrollSafe(chat.chatId))
      if (canAutoScroll) {
        chat.autoScrollPending = true
        const scroller = document.getElementById('chat-scroll')
        if (scroller) scroller.scrollTop = scroller.scrollHeight
        chat.autoScrollPending = false
      }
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
  if (chat.closed || (chat.messages.data && chat.messages.data.closed)) {
    showToast('该会话已关闭，仅支持查看历史')
    return
  }
  const sentChat = chat
  const sentChatId = String(chat.chatId || '')
  const sentDraftNow = chat.followupNow === true
  const sentDraftVersion = chatDraftVersionOf(sentChatId)
  const sentDraftEntry = state.chatDrafts instanceof Map ? state.chatDrafts.get(sentChatId) : null
  const sentDraftSnapshot = sentDraftEntry
    ? `${typeof sentDraftEntry.text === 'string' ? sentDraftEntry.text : ''}\u0000${sentDraftEntry.now ? '1' : '0'}`
    : ''
  chat.sending = true
  updateFooterState()
  const clientRequestId = `mobile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  try {
    const answer = await api(`/api/chat/${encodeURIComponent(sentChatId)}/send`, {
      method: 'POST',
      body: { text, clientRequestId, ...(sentDraftNow ? { now: true } : {}) },
      timeout: 20000,
    })
    if (answer && answer.ok === false) {
      throw new Error(answer.message || answer.error || '发送失败')
    }
    noteSuccess()
    const currentVersion = chatDraftVersionOf(sentChatId)
    const currentEntry = state.chatDrafts instanceof Map ? state.chatDrafts.get(sentChatId) : null
    const currentSnapshot = currentEntry
      ? `${typeof currentEntry.text === 'string' ? currentEntry.text : ''}\u0000${currentEntry.now ? '1' : '0'}`
      : ''
    const sentStillMatches = currentVersion === sentDraftVersion && currentSnapshot === sentDraftSnapshot
    const sentSameChat =
      state.view === 'chat' && Boolean(state.chat) && state.chat.chatId === sentChatId
    if (sentStillMatches) deleteChatDraft(sentChatId)
    sentChat.sending = false
    if (sentSameChat) {
      if (sentStillMatches) {
        const currentChat = state.chat
        currentChat.followupText = ''
        currentChat.followupNow = false
        sentChat.followupText = ''
        sentChat.followupNow = false
        const input = document.getElementById('followup-input')
        if (input) input.value = ''
        updateFooterState()
        showToast('已发送追问')
        await loadChatMessages({ autoScroll: true, forceAutoScroll: true })
      } else {
        updateFooterState()
        showToast('已发送追问')
      }
      setTimeout(() => {
        if (state.view !== 'chat' || !state.chat || state.chat.chatId !== sentChatId) return
        void loadChatMessages({ autoScroll: chatAutoScrollSafe(sentChatId) })
      }, 1200)
    } else if (sentStillMatches) {
      sentChat.followupText = ''
      sentChat.followupNow = false
    }
  } catch (error) {
    sentChat.sending = false
    const isActiveSameChat =
      state.view === 'chat' && state.chat === sentChat && state.chat.chatId === sentChatId
    if (isActiveSameChat) updateFooterState()
    if (error.status === 0) noteFailure()
    if (error.status === 409 && error.code === 'chat_closed') {
      sentChat.closed = true
      if (sentChat.messages.data) sentChat.messages.data.closed = true
      if (isActiveSameChat) {
        renderHeader()
        updateFooterState()
        renderChatMessages()
      }
      showToast('该会话已关闭，仅支持查看历史')
    } else if (error.status === 409 && error.code === 'send_in_flight') {
      showToast('上一条消息仍在发送中，请稍候')
    } else {
      showToast(`发送失败：${error.message}`)
    }
  }
}

async function loadWorkerApproval(worker) {
  if (!worker) return
  const seq = ++worker.approval.seq
  worker.approval.approvalId = null
  worker.approval.loading = true
  worker.approval.error = null
  renderWorkerView()
  try {
    const data = await api(`/api/worker/${encodeURIComponent(worker.dispatchId)}/approval`, { timeout: 10000 })
    if (state.view !== 'worker' || state.worker !== worker || seq !== worker.approval.seq) return
    const stateNow = worker.data && worker.data.status && worker.data.status.state
    if (stateNow !== 'waiting' && stateNow !== 'blocked') {
      worker.approval = { approvalId: null, loading: false, loaded: true, error: null, state: stateNow || null, seq }
      renderWorkerView()
      return
    }
    const approvalId =
      data && data.ok && typeof data.approvalId === 'string' && data.approvalId.trim()
        ? data.approvalId.trim()
        : null
    worker.approval = { approvalId, loading: false, loaded: true, error: null, state: stateNow, seq }
    renderWorkerView()
  } catch (error) {
    if (state.view !== 'worker' || state.worker !== worker || seq !== worker.approval.seq) return
    worker.approval.approvalId = null
    worker.approval.loading = false
    worker.approval.loaded = true
    worker.approval.error = error.message
    renderWorkerView()
    if (error.status === 0) noteFailure()
  }
}

async function loadWorkerTranscript({ more = false, forceApproval = false } = {}) {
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
    const stateNow = data && data.status && data.status.state
    if (stateNow !== 'waiting' && stateNow !== 'blocked') {
      worker.approval.seq += 1
      worker.approval = { approvalId: null, loading: false, loaded: true, error: null, state: stateNow || null, seq: worker.approval.seq }
    } else if (workerApprovalNeedsFetchModel(worker, forceApproval)) {
      void loadWorkerApproval(worker)
    }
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

async function loadDecision({ silent = false, preserveOnError = false } = {}) {
  if (state.view !== 'detail' || !state.detail) return
  const detail = state.detail
  const card = findCard(detail.cardId)
  if (!card) return
  const dec = detail.decision
  if (!detail.chatId) {
    dec.loaded = true
    renderDecisionZone()
    return
  }
  const requestSeq = ++dec.decisionFetchSeq
  if (!silent) {
    dec.loading = true
    dec.loadingRequestSeq = requestSeq
    dec.error = null
    renderDecisionZone()
  }
  try {
    const data = await api(`/api/chat/${encodeURIComponent(detail.chatId)}/decision`, { timeout: 10000 })
    if (state.view !== 'detail' || state.detail !== detail) return
    if (requestSeq < dec.lastAppliedFetchSeq) return
    dec.lastAppliedFetchSeq = requestSeq
    if (decisionDataVersionRegressedModel(dec.appliedVersions, data)) return
    // Full refresh/return restores server truth per card, while applyDecisionData keeps local
    // drafts and only clears option selections whose card fingerprint actually changed.
    const wasClosed = decisionDetailClosed(detail)
    applyDecisionData(detail, data, { replace: true })
    if (decisionDetailClosed(detail) !== wasClosed) renderOrchestratorBrief()
  } catch (error) {
    if (state.view !== 'detail' || state.detail !== detail) return
    if (requestSeq < dec.lastAppliedFetchSeq) return
    if (preserveOnError && dec.loaded && dec.data) {
      dec.loading = false
      if (error.status === 0) noteFailure()
      return
    }
    dec.loading = false
    dec.loaded = true
    dec.error = error.message
    renderDecisionZone()
    if (error.status === 0) noteFailure()
  } finally {
    if (state.view === 'detail' && state.detail === detail) {
      if (dec.loadingRequestSeq === requestSeq) {
        dec.loading = false
        dec.loadingRequestSeq = 0
      }
      if (Object.keys(dec.waitingByKey || {}).length > 0) resumeDecisionWaitIfNeeded(detail)
    }
  }
}

async function loadOrchestratorBrief({ force = false, silent = false } = {}) {
  if (state.view !== 'detail' || !state.detail) return
  const detail = state.detail
  const card = findCard(detail.cardId)
  if (!card || !detail.orchestratorBrief) return
  const brief = detail.orchestratorBrief
  const seq = ++brief.seq
  if (!silent) {
    // Explicit refresh / task switch resets earlier pagination; silent heartbeat refresh preserves it.
    brief.earlierSeq = (Number(brief.earlierSeq) || 0) + 1
    brief.earlierEntries = []
    brief.earlierCursor = null
    brief.earlierOpen = false
    brief.earlierLoading = false
    brief.earlierError = null
    brief.error = null
  }
  brief.loading = true
  if (!detail.chatId) {
    brief.loaded = true
    brief.loading = false
    brief.error = '暂无可读取的编排会话'
    renderOrchestratorBrief()
    return
  }
  if (!silent || !brief.data) renderOrchestratorBrief()
  try {
    const data = await api(
      needsYouContextPath(detail.chatId, {
        source: 'orchestrator',
        limit: 6,
        includeOrchestratorBrief: true,
      }),
      { timeout: 10000 },
    )
    if (state.view !== 'detail' || state.detail !== detail || seq !== brief.seq) return
    const payload =
      data && data.orchestratorBrief && typeof data.orchestratorBrief === 'object'
        ? data.orchestratorBrief
        : null
    if (!payload) {
      brief.loaded = true
      brief.loading = false
      brief.error = '响应缺少编排助手说明'
      renderOrchestratorBrief()
      return
    }
    const payloadError = typeof payload.loadError === 'string' ? payload.loadError.trim() : ''
    if (payloadError) {
      brief.loaded = true
      brief.loading = false
      brief.error = payloadError
      renderOrchestratorBrief()
      return
    }
    brief.data = payload
    brief.loaded = true
    brief.loading = false
    brief.error = null
    if (!silent) {
      brief.hasMoreEarlier = payload.hasMoreEarlier === true
      brief.windowLimited = payload.windowLimited === true
    }
    renderOrchestratorBrief()
  } catch (error) {
    if (state.view !== 'detail' || state.detail !== detail || seq !== brief.seq) return
    brief.loaded = true
    brief.loading = false
    brief.error = (error && error.message) || '请稍后重试'
    renderOrchestratorBrief()
    if (error && error.status === 0) noteFailure()
  }
}

async function loadOrchestratorEarlier({ beforeIndex = null, beforeAnchor = null } = {}) {
  if (state.view !== 'detail' || !state.detail) return
  const detail = state.detail
  const brief = detail.orchestratorBrief
  if (!brief || !detail.chatId) return
  const seq = ++brief.earlierSeq
  brief.earlierLoading = true
  brief.earlierError = null
  renderOrchestratorBrief()
  const options = {
    source: 'orchestrator',
    includeOrchestratorBrief: true,
    includeEarlier: true,
    earlierLimit: 10,
  }
  if (typeof beforeAnchor === 'string' && beforeAnchor.trim().length > 0) {
    options.earlierBeforeAnchor = beforeAnchor.trim()
  }
  if (beforeIndex !== null && beforeIndex !== undefined && Number.isFinite(Number(beforeIndex))) {
    options.earlierBeforeIndex = Math.max(0, Math.trunc(Number(beforeIndex)))
  }
  try {
    const data = await api(needsYouContextPath(detail.chatId, options), { timeout: 10000 })
    if (state.view !== 'detail' || state.detail !== detail || seq !== brief.earlierSeq) return
    const payload =
      data && data.orchestratorBrief && typeof data.orchestratorBrief === 'object'
        ? data.orchestratorBrief
        : null
    if (!payload) {
      brief.earlierLoading = false
      brief.earlierError = '响应缺少更早对话'
      renderOrchestratorBrief()
      return
    }
    const paginationLoadError =
      typeof payload.loadError === 'string' ? payload.loadError.trim() : ''
    if (paginationLoadError.length > 0) {
      // A degraded pagination response must preserve existing history, cursor and hasMore.
      brief.earlierLoading = false
      brief.earlierError = paginationLoadError
      renderOrchestratorBrief()
      return
    }
    if (payload.windowShifted === true) {
      brief.earlierEntries = []
      brief.earlierCursor = null
      brief.hasMoreEarlier = false
      brief.windowLimited = payload.windowLimited === true
      brief.earlierLoading = false
      brief.earlierError = '历史窗口已变化，请刷新后重试'
      renderOrchestratorBrief()
      return
    }
    const incoming = Array.isArray(payload.earlierEntries) ? payload.earlierEntries : []
    brief.earlierEntries = mergeOrchestratorEarlierEntries(brief.earlierEntries, incoming)
    brief.hasMoreEarlier = payload.hasMoreEarlier === true
    brief.windowLimited = payload.windowLimited === true
    brief.earlierCursor =
      typeof payload.earlierCursor === 'string' && payload.earlierCursor.trim().length > 0
        ? payload.earlierCursor.trim()
        : orchestratorEarlierAnchor(brief.earlierEntries)
    brief.earlierLoading = false
    brief.earlierError = null
    renderOrchestratorBrief()
  } catch (error) {
    if (state.view !== 'detail' || state.detail !== detail || seq !== brief.earlierSeq) return
    brief.earlierLoading = false
    brief.earlierError = (error && error.message) || '请稍后重试'
    renderOrchestratorBrief()
    if (error && error.status === 0) noteFailure()
  }
}

function selectOption(formKey, questionIndex, optionIndex, multi) {
  const detail = state.detail
  const dec = detail && detail.decision
  if (!dec || decisionDetailClosed(detail)) return
  if (dec.submitting || (dec.waitingByKey && dec.waitingByKey[formKey])) return
  const key = selectionKey(formKey, questionIndex)
  const current = (dec.selections[key] || []).slice()
  let next
  if (multi) {
    next = current.includes(optionIndex)
      ? current.filter((index) => index !== optionIndex)
      : [...current, optionIndex].sort((a, b) => a - b)
  } else {
    next = current.length === 1 && current[0] === optionIndex ? [] : [optionIndex]
  }
  dec.selections[key] = next
  if (!dec.draftKeys || typeof dec.draftKeys.add !== 'function') dec.draftKeys = new Set()
  if (next.length > 0 || String(dec.textByQuestion[key] || '').trim().length > 0) dec.draftKeys.add(key)
  else dec.draftKeys.delete(key)
  if (dec.staleForms && dec.staleForms[formKey]) delete dec.staleForms[formKey]
  invalidateDecisionRequestId(dec)
  renderDecisionZone()
}

function decisionWaitSettled(data, target) {
  return decisionWaitSettledModel(data, target)
}

function resumeDecisionWaitIfNeeded(detail) {
  if (!detail || !detail.decision || !detail.chatId) return
  if (state.view !== 'detail' || state.detail !== detail) return
  const dec = detail.decision
  const waiting = Object.values(dec.waitingByKey || {})
  if (waiting.length === 0) {
    stopDecisionPollForDecision(dec)
    return
  }
  if (!waiting.some((entry) => !entry.timedOut)) {
    stopDecisionPollForDecision(dec)
    return
  }
  if (dec.pollTimer && dec.timeoutTimer) return
  startDecisionWait(detail.chatId, detail)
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
  if (decisionDetailClosed(detail)) {
    showToast('该会话已关闭，仅支持查看历史')
    return
  }
  if (dec.submitting) return
  const forms = visibleDecisionForms(card, dec)
  if (forms.length === 0) {
    showToast('暂无可提交的拍板项')
    return
  }
  const waiting = dec.waitingByKey || {}
  const stale = dec.staleForms || {}
  const targetKey = target && typeof target.formKey === 'string' && target.formKey ? target.formKey : ''
  const available = forms.filter((form) => !waiting[form.key] && !stale[form.key])
  const formsForPlan = targetKey ? available.filter((form) => form.key === targetKey) : available
  if (targetKey && stale[targetKey]) {
    showToast('题目或选项已更新，请重新确认后提交')
    return
  }
  if (formsForPlan.length === 0) {
    showToast('暂无可提交的拍板项')
    return
  }
  for (const form of formsForPlan) {
    const questions = decisionFormQuestions(form)
    for (let qi = 0; qi < questions.length; qi += 1) {
      const errorText = decisionTextLimitError(dec.textByQuestion[selectionKey(form.key, qi)] || '')
      if (errorText) {
        showToast(errorText)
        return
      }
    }
  }
  const plan = decisionSubmitPlanModel(formsForPlan, dec.selections, dec.textByQuestion)
  if (plan.entries.length === 0) {
    showToast(plan.incomplete > 0 ? '请先完成全部待拍板子题再提交' : '请至少填写 1 项')
    return
  }
  const chatId = String(detail.chatId || '')
  const signature = decisionBatchSignature(plan.entries)
  const resolved = resolveDecisionClientRequestId(
    dec.clientRequestId,
    dec.clientRequestSignature,
    signature,
    () => `mobile-dec-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  )
  dec.clientRequestId = resolved.clientRequestId
  dec.clientRequestSignature = resolved.signature
  dec.requestSeq = (Number(dec.requestSeq) || 0) + 1
  const requestToken = dec.requestSeq
  const activeSubmit = { token: requestToken, chatId, clientRequestId: resolved.clientRequestId }
  dec.activeSubmit = activeSubmit
  dec.submitting = true
  dec.batchError = null
  dec.batchErrorRefresh = false
  for (const key of plan.formKeys) delete dec.conflicts[key]
  renderDecisionZone()
  const sessionMatches = () => {
    if (!chatId) return true
    const session = state.decisionSessions.get(chatId)
    return !session || session.decision === dec
  }
  const isViewingThisSession = () =>
    state.view === 'detail' && state.detail && state.detail.chatId === chatId && state.detail.decision === dec
  try {
    const answer = await api(`/api/chat/${encodeURIComponent(chatId)}/decision`, {
      method: 'POST',
      body: { entries: plan.entries, clientRequestId: resolved.clientRequestId, ...(dec.now ? { now: true } : {}) },
      timeout: 20000,
    })
    if (answer && answer.ok === false) {
      throw new ApiError(
        answer.message || answer.error || '拍板提交失败，请稍后重试',
        409,
        answer.conflict || answer.error || 'error',
        answer,
      )
    }
    noteSuccess()
    if (dec.requestSeq !== requestToken || !dec.activeSubmit || dec.activeSubmit.token !== requestToken) return
    if (!sessionMatches()) return
    dec.submitting = false
    dec.activeSubmit = null
    dec.now = false
    updateFooterState()
    const sentAt = Date.now()
    const formByKey = new Map(forms.map((form) => [form.key, form]))
    const entryByKey = new Map(plan.formKeys.map((key, index) => [key, plan.entries[index]]))
    const currentFormsByKey = new Map(decisionFormsModel(dec.data).map((form) => [form.key, form]))
    let addedWaiting = false
    for (const key of plan.formKeys) {
      const submittedForm = formByKey.get(key)
      const currentForm = currentFormsByKey.get(key)
      const plannedEntry = entryByKey.get(key)
      if (!submittedForm || !currentForm || !plannedEntry) continue
      if (dec.staleForms && dec.staleForms[key]) continue
      if (decisionFormFingerprint(submittedForm) !== decisionFormFingerprint(currentForm)) continue
      if (
        submittedForm.kind === 'item' &&
        submittedForm.itemNumber !== null &&
        submittedForm.itemNumber !== undefined &&
        Number(submittedForm.itemVersion) !== Number(currentForm.itemVersion)
      ) {
        continue
      }
      if (
        plannedEntry.itemVersion !== undefined &&
        Number(plannedEntry.itemVersion) !== Number(currentForm.itemVersion)
      ) {
        continue
      }
      if (dec.waitingByKey[key]) continue
      const waitingDecisionIds = decisionFormDecisionIds(currentForm)
      dec.waitingByKey[key] = {
        key,
        kind: currentForm.kind,
        itemNumber: currentForm.itemNumber !== undefined ? currentForm.itemNumber : null,
        itemVersion: currentForm.itemVersion !== undefined ? currentForm.itemVersion : null,
        decisionId: waitingDecisionIds.length === 1 ? waitingDecisionIds[0] : null,
        decisionIds: waitingDecisionIds,
        sentAt,
        timedOut: false,
      }
      addedWaiting = true
    }
    if (addedWaiting) dec.confirmedMessage = null
    // A late success may update its own chat session, but it must not render over another view,
    // relock a card whose version/fingerprint changed on v2, or create a meaningless poll timer.
    if (isViewingThisSession()) {
      renderDecisionZone()
      if (Object.keys(dec.waitingByKey || {}).length > 0) startDecisionWait(chatId, state.detail)
    }
  } catch (error) {
    if (dec.requestSeq !== requestToken || !dec.activeSubmit || dec.activeSubmit.token !== requestToken) return
    if (!sessionMatches()) return
    dec.submitting = false
    dec.activeSubmit = null
    if (error.status === 0) noteFailure()
    const body = error.data && typeof error.data === 'object' ? error.data : null
    if (error.status === 409 && (error.code === 'batch_conflict' || (body && body.conflict === 'batch_conflict'))) {
      const rawConflicts = Array.isArray(body && body.conflicts) ? body.conflicts : []
      const conflicts = rawConflicts.map((conflict) => {
        if (!conflict || typeof conflict !== 'object') return conflict
        if (conflict.itemNumber !== undefined && conflict.itemNumber !== null && conflict.itemNumber !== '') {
          return conflict
        }
        const conflictDecisionId = typeof conflict.decisionId === 'string' ? conflict.decisionId.trim() : ''
        if (!conflictDecisionId) return conflict
        const owner = formsForPlan.find((form) => decisionFormDecisionIds(form).includes(conflictDecisionId))
        if (!owner || owner.itemNumber === null || owner.itemNumber === undefined) return conflict
        return { ...conflict, itemNumber: owner.itemNumber }
      })
      const model = decisionConflictIndexModel(plan.formKeys, conflicts)
      if (model.invalid) {
        // Invalid/out-of-range/missing conflict indexes fall back to a batch-level red bar
        // instead of swallowing the conflict or mislabelling unrelated cards.
        dec.batchError = '部分拍板项状态已变化，请刷新待确认后重试'
        dec.batchErrorRefresh = true
      } else {
        const nextConflicts = { ...(dec.conflicts || {}) }
        for (const [key, conflict] of Object.entries(model.mapped)) nextConflicts[key] = conflict
        dec.conflicts = nextConflicts
        dec.batchError = error.message || '部分拍板项已变化，请刷新后重试'
        dec.batchErrorRefresh = false
      }
    } else if (error.status === 409 && error.code === 'send_in_flight') {
      dec.batchError = '上一次拍板仍在发送中，请稍候再试'
      dec.batchErrorRefresh = false
    } else if (error.status === 409 && error.code === 'chat_closed') {
      if (dec.data) dec.data.closed = true
      if (detail.needsContext && detail.needsContext.data) detail.needsContext.data.closed = true
      dec.batchError = '该会话已关闭，仅支持查看历史'
      dec.batchErrorRefresh = false
    } else {
      dec.batchError = `提交失败：${error.message}`
      dec.batchErrorRefresh = false
    }
    if (isViewingThisSession()) {
      renderDecisionZone()
      showToast(dec.batchError)
    }
  }
}

function startDecisionWait(chatId, detail) {
  if (!detail || !detail.decision) return
  const dec = detail.decision
  const sessionChatId = String(chatId || detail.chatId || '')
  stopDecisionPollForDecision(dec)
  const generation = dec.pollGeneration
  let tickInFlight = false
  const isCurrentView = () =>
    state.view === 'detail' && Boolean(state.detail) && state.detail.decision === dec && state.detail.chatId === sessionChatId
  const markTimeouts = () => {
    const entries = Object.values(dec.waitingByKey || {})
    const now = Date.now()
    let changed = false
    for (const entry of entries) {
      if (!entry.timedOut && typeof entry.sentAt === 'number' && now - entry.sentAt >= DECISION_WAIT_TIMEOUT_MS) {
        entry.timedOut = true
        changed = true
      }
    }
    return changed
  }
  const clearOwnedTimers = () => {
    if (dec.pollGeneration !== generation) return
    stopDecisionPollForDecision(dec)
  }
  const scheduleTimeout = () => {
    if (dec.pollGeneration !== generation) return
    if (dec.timeoutTimer) {
      clearTimeout(dec.timeoutTimer)
      dec.timeoutTimer = null
    }
    const pending = Object.values(dec.waitingByKey || {}).filter(
      (entry) => !entry.timedOut && typeof entry.sentAt === 'number',
    )
    if (pending.length === 0) return
    const nextAt = Math.min(...pending.map((entry) => entry.sentAt + DECISION_WAIT_TIMEOUT_MS))
    const delay = Math.max(0, nextAt - Date.now())
    dec.timeoutTimer = setTimeout(() => {
      if (dec.pollGeneration !== generation) return
      dec.timeoutTimer = null
      void tick()
    }, delay)
  }
  const tick = async () => {
    if (dec.pollGeneration !== generation) return
    const waitingEntries = Object.values(dec.waitingByKey || {})
    if (waitingEntries.length === 0) {
      clearOwnedTimers()
      return
    }
    const timedOutChanged = markTimeouts()
    const activeEntries = Object.values(dec.waitingByKey || {}).filter((entry) => !entry.timedOut)
    if (activeEntries.length === 0) {
      clearOwnedTimers()
      if (timedOutChanged && isCurrentView()) renderDecisionZone()
      return
    }
    if (timedOutChanged && isCurrentView()) renderDecisionZone()
    scheduleTimeout()
    if (tickInFlight) return
    tickInFlight = true
    try {
      const requestSeq = ++dec.decisionFetchSeq
      const data = await api(`/api/chat/${encodeURIComponent(sessionChatId)}/decision`, { timeout: 6000 })
      if (dec.pollGeneration !== generation) return
      if (requestSeq < dec.lastAppliedFetchSeq) return
      dec.lastAppliedFetchSeq = requestSeq
      if (decisionDataVersionRegressedModel(dec.appliedVersions, data)) return
      const currentWaiting = Object.values(dec.waitingByKey || {}).filter((entry) => !entry.timedOut)
      const settledKeys = currentWaiting
        .filter((entry) => decisionWaitSettled(data, entry))
        .map((entry) => entry.key)
      if (settledKeys.length === 0) {
        // Even when nothing settled, merge poll results to detect version/question/option changes
        // on other cards without replacing their drafts or rendering unchanged polls.
        const previous = dec.data && typeof dec.data === 'object' ? dec.data : { items: [], storedDecisions: [] }
        const previewReconcile = reconcileSettledDecisionKeysModel(dec.settledKeys, decisionFormsModel(data))
        const preview = mergeDecisionDataModel(previous, data, { dropKeys: previewReconcile.dropKeys })
        const previewForms = decisionFormsModel(preview)
        const baseline = dec.baselines && typeof dec.baselines === 'object' ? dec.baselines : {}
        const cachedFormsByKey = new Map(decisionFormsModel(dec.data).map((form) => [form.key, form]))
        const changed =
          previewForms.length !== Object.keys(baseline).length ||
          previewForms.some((form) => {
            const cachedForm = cachedFormsByKey.get(form.key)
            return (
              baseline[form.key] !== decisionFormFingerprint(form) ||
              (cachedForm && sourceBindingKey(cachedForm) !== sourceBindingKey(form))
            )
          }) ||
          (typeof data.closed === 'boolean' && Boolean(dec.data && dec.data.closed) !== data.closed)
        if (!changed) return
        applyDecisionData(detail, data, {})
        return
      }
      if (!dec.settledKeys || typeof dec.settledKeys !== 'object') dec.settledKeys = {}
      const previousFormsByKey = new Map(decisionFormsModel(dec.data).map((form) => [form.key, form]))
      for (const key of settledKeys) {
        const entry = dec.waitingByKey[key]
        const priorForm = previousFormsByKey.get(key)
        const priorVersion =
          priorForm &&
          priorForm.kind === 'item' &&
          priorForm.itemNumber !== null &&
          priorForm.itemNumber !== undefined &&
          Number.isFinite(Number(priorForm.itemVersion))
            ? Number(priorForm.itemVersion)
            : entry &&
                entry.itemVersion !== null &&
                entry.itemVersion !== undefined &&
                Number.isFinite(Number(entry.itemVersion))
              ? Number(entry.itemVersion)
              : null
        const priorFingerprint = priorForm
          ? decisionFormFingerprint(priorForm)
          : (dec.baselines && dec.baselines[key]) || ''
        dec.settledKeys[key] = {
          version: priorVersion,
          fingerprint: priorFingerprint,
          at: Date.now(),
        }
        delete dec.waitingByKey[key]
        delete dec.conflicts[key]
        delete dec.staleForms[key]
        dec.expandedSummaries.delete(key)
        for (const draftKey of Object.keys(dec.selections || {})) {
          if (draftKey.startsWith(`${key}:`)) delete dec.selections[draftKey]
        }
        for (const draftKey of Object.keys(dec.textByQuestion || {})) {
          if (draftKey.startsWith(`${key}:`)) delete dec.textByQuestion[draftKey]
        }
        for (const draftKey of Array.from(dec.draftKeys || [])) {
          if (draftKey.startsWith(`${key}:`)) dec.draftKeys.delete(draftKey)
        }
      }
      dec.confirmedMessage = '编排 Bot 已确认同步，任务已推进'
      dec.batchError = null
      dec.batchErrorRefresh = false
      // Commit the settlement first (state + repaint), then refresh the board snapshot
      // independently. A slow/failed snapshot must never discard or roll back settlement.
      const needsNow = applyDecisionData(detail, data, { dropKeys: settledKeys })
      const remaining = Object.values(dec.waitingByKey || {})
      if (remaining.length === 0 || remaining.every((entry) => entry.timedOut)) clearOwnedTimers()
      if (isCurrentView()) {
        renderDecisionZone()
        showToast('编排 Bot 已确认同步')
      }
      void refreshSnapshot({ silent: true }).catch(() => {})
    } catch {
      /* transient poll failure: keep waiting until the timeout */
    } finally {
      tickInFlight = false
      if (
        isCurrentView() &&
        Object.keys(dec.waitingByKey || {}).length > 0
      ) {
        resumeDecisionWaitIfNeeded(detail)
      }
    }
  }
  const timedOutChanged = markTimeouts()
  const anyActive = Object.values(dec.waitingByKey || {}).some((entry) => !entry.timedOut)
  if (!anyActive) {
    clearOwnedTimers()
    if (timedOutChanged && isCurrentView()) renderDecisionZone()
    return
  }
  if (timedOutChanged && isCurrentView()) renderDecisionZone()
  const armPollInterval = () => {
    if (dec.pollTimer) {
      clearInterval(dec.pollTimer)
      dec.pollTimer = null
    }
    if (dec.pollGeneration !== generation) return
    dec.pollTimer = setInterval(() => {
      void tick()
    }, 2000)
  }
  armPollInterval()
  dec.pollFirstTimer = setTimeout(() => {
    if (dec.pollGeneration !== generation) return
    dec.pollFirstTimer = null
    armPollInterval()
    void tick()
  }, DECISION_WAIT_FIRST_POLL_MS)
  scheduleTimeout()
}

async function refreshDecision() {
  const detail = state.detail
  if (!detail) return
  const dec = detail.decision
  if (!dec) return
  dec.batchError = null
  dec.batchErrorRefresh = false
  // Global snapshot refresh keeps every card's drafts, waiting locks, conflicts and request id.
  await loadDecision()
}

async function refreshDecisionItem(formKey, options) {
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  const detail = state.detail
  if (!detail) return
  const dec = detail.decision
  const opts = options && typeof options === 'object' ? options : {}
  if (!dec || dec.submitting || dec.refreshingItemKey) return
  if (!formKey) return
  const requestSeq = ++dec.decisionFetchSeq
  if (!dec.itemRefreshSeq || typeof dec.itemRefreshSeq !== 'object') dec.itemRefreshSeq = {}
  const itemSeq = (Number(dec.itemRefreshSeq[formKey]) || 0) + 1
  dec.itemRefreshSeq[formKey] = itemSeq
  dec.refreshingItemKey = formKey
  dec.refreshingRequestSeq = requestSeq
  if (!opts.sourceRefresh) renderDecisionZone()
  try {
    const data = await api(`/api/chat/${encodeURIComponent(detail.chatId)}/decision`, { timeout: 10000 })
    const ownsRefresh = dec.refreshingRequestSeq === requestSeq
    if (ownsRefresh) {
      dec.refreshingItemKey = null
      dec.refreshingRequestSeq = 0
    }
    const isCurrentDetail = state.view === 'detail' && Boolean(state.detail) && state.detail.decision === dec
    if (!isCurrentDetail) return
    if (requestSeq < dec.lastAppliedFetchSeq || itemSeq !== dec.itemRefreshSeq[formKey]) {
      renderDecisionZone()
      return
    }
    dec.lastAppliedFetchSeq = requestSeq
    if (decisionDataVersionRegressedModel(dec.appliedVersions, data)) {
      renderDecisionZone()
      return
    }
    const clearConflict = opts.clearConflict !== false && !opts.sourceRefresh
    if (clearConflict) {
      delete dec.conflicts[formKey]
      if (Object.keys(dec.conflicts).length === 0 && !dec.batchErrorRefresh) dec.batchError = null
    }
    const nc = detail.needsContext || state.detail.needsContext
    if (nc.sourceError && nc.sourceError.key === formKey) nc.sourceError = null
    delete nc.sourceData[formKey]
    if (nc.sourceOpenKey === formKey) nc.sourceOpenKey = null
    const incomingForms = decisionFormsModel(data)
    const targetExists = incomingForms.some((form) => form.key === formKey)
    const needsNow = applyDecisionData(state.detail, data, { dropKeys: targetExists ? [] : [formKey] })
    renderNeedsContext()
    showToast('已刷新该项，草稿已保留')
  } catch (error) {
    const ownsRefresh = dec.refreshingRequestSeq === requestSeq
    if (ownsRefresh) {
      dec.refreshingItemKey = null
      dec.refreshingRequestSeq = 0
    }
    const isCurrentDetail = state.view === 'detail' && Boolean(state.detail) && state.detail.decision === dec
    if (!isCurrentDetail) return
    if (requestSeq < dec.lastAppliedFetchSeq) {
      renderDecisionZone()
      return
    }
    if (error.status === 0) noteFailure()
    renderDecisionZone()
    if (opts.sourceRefresh) renderNeedsContext()
    showToast(`刷新失败：${error.message}`)
  } finally {
    const isCurrentDetail = state.view === 'detail' && Boolean(state.detail) && state.detail.decision === dec
    if (isCurrentDetail && Object.keys(dec.waitingByKey || {}).length > 0) {
      resumeDecisionWaitIfNeeded(state.detail)
    }
  }
}

async function viewSourceQuote(formKey) {
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  const detail = state.detail
  if (!detail) return
  const card = findCard(detail.cardId)
  if (!card) return
  const dec = detail.decision
  const form = visibleDecisionForms(card, dec).find((entry) => entry.key === formKey)
  if (!form) return
  const nc = detail.needsContext
  if (nc.sourceOpenKey === formKey && nc.sourceData[formKey] && !nc.sourceError) {
    nc.sourceOpenKey = null
    renderNeedsContext()
    return
  }
  if (!form.downstreamChatId) {
    showToast('该待确认项没有下游来源原话')
    return
  }
  if (nc.sourceOpenKey !== formKey) {
    nc.sourceOpenKey = formKey
    nc.sourceError = null
  }
  const query = decisionSourceContextQueryModel(form)
  if (!nc.sourceSeqByKey || typeof nc.sourceSeqByKey !== 'object') nc.sourceSeqByKey = {}
  const requestBindingKey = sourceBindingKey(form)
  const sourceSeq = (Number(nc.sourceSeqByKey[formKey]) || 0) + 1
  nc.sourceSeqByKey[formKey] = sourceSeq
  const sourceEpoch = Number(nc.sourceSeq) || 0
  const isStillCurrentSource = () => {
    if (state.view !== 'detail' || state.detail !== detail) return false
    if (sourceSeq !== (Number(nc.sourceSeqByKey[formKey]) || 0)) return false
    if (sourceEpoch !== (Number(nc.sourceSeq) || 0)) return false
    if (nc.sourceOpenKey !== formKey) return false
    const latestCard = findCard(detail.cardId)
    const latestDec = detail.decision
    const latestForm = latestCard
      ? visibleDecisionForms(latestCard, latestDec).find((entry) => entry.key === formKey)
      : null
    if (!latestForm) return false
    return sourceBindingKey(latestForm) === requestBindingKey
  }
  nc.sourceLoadingKey = formKey
  nc.sourceError = null
  renderNeedsContext()
  try {
    const data = await api(needsYouContextPath(detail.chatId, query), { timeout: 10000 })
    if (!isStillCurrentSource()) {
      if (sourceSeq === (Number(nc.sourceSeqByKey[formKey]) || 0) && nc.sourceLoadingKey === formKey && state.view !== 'detail') {
        nc.sourceLoadingKey = null
      }
      return
    }
    nc.sourceLoadingKey = null
    nc.sourceData[formKey] = data
    nc.sourceError = null
    renderNeedsContext()
    if (data && typeof data.closed === 'boolean') renderDecisionZone()
  } catch (error) {
    if (!isStillCurrentSource()) {
      if (sourceSeq === (Number(nc.sourceSeqByKey[formKey]) || 0) && nc.sourceLoadingKey === formKey && state.view !== 'detail') {
        nc.sourceLoadingKey = null
      }
      return
    }
    nc.sourceLoadingKey = null
    const mapped = decisionSourceErrorModel(error)
    nc.sourceError = {
      key: formKey,
      message: mapped.message,
      refresh: mapped.refresh,
      status: error.status || 0,
      code: error.code || 'error',
    }
    renderNeedsContext()
    if (error.status === 0) noteFailure()
    showToast(mapped.message)
  } finally {
    if (
      state.view === 'detail' &&
      state.detail === detail &&
      Object.keys((detail.decision && detail.decision.waitingByKey) || {}).length > 0
    ) {
      resumeDecisionWaitIfNeeded(detail)
    }
  }
}

/* ------------------------------------------------------------------ actions: todos & cards */

const DENY_CONFIRM_STALE_MESSAGE = '会话状态或审批项已变更，请关闭弹窗后重试'

function denyModalOriginSnapshot(approvalId, dispatchId) {
  let cardId = ''
  let chatId = ''
  if (state.view === 'detail') {
    cardId = (state.detail && state.detail.cardId) || state.openCardId || ''
    chatId = (state.detail && state.detail.chatId) || ''
  } else if (state.view === 'chat') {
    cardId = (state.chat && state.chat.cardId) || state.openCardId || ''
    chatId = (state.chat && state.chat.chatId) || ''
  } else if (state.view === 'worker') {
    cardId = (state.worker && state.worker.cardId) || state.openCardId || ''
    chatId = (state.worker && state.worker.ownerChatId) || ''
  } else {
    cardId = state.openCardId || ''
  }
  return {
    cardId: String(cardId || ''),
    chatId: String(chatId || ''),
    dispatchId: String(dispatchId || '').trim(),
    approvalId: String(approvalId || '').trim(),
  }
}

function denyModalContextStillValid(origin, originView) {
  if (state.disconnected) return false
  if (!origin || !origin.cardId || !origin.approvalId) return false
  if (state.view !== originView) return false
  if (state.openCardId && String(state.openCardId) !== origin.cardId) return false
  if (!findCard(origin.cardId)) return false
  if (originView === 'detail') {
    const detail = state.detail
    if (!detail || detail.cardId !== origin.cardId) return false
    if (origin.chatId && String(detail.chatId || '') !== origin.chatId) return false
    const liveCard = findCard(origin.cardId)
    if (!liveCard || String(liveCard.orchestratorChatId || '') !== origin.chatId) return false
    if (decisionDetailClosed(detail)) return false
    return true
  }
  if (originView === 'worker') {
    const worker = state.worker
    if (!worker || worker.cardId !== origin.cardId) return false
    if (origin.chatId && String(worker.ownerChatId || '') !== origin.chatId) return false
    if (origin.dispatchId && String(worker.dispatchId || '') !== origin.dispatchId) return false
    return true
  }
  if (originView === 'chat') {
    const chat = state.chat
    if (!chat || chat.cardId !== origin.cardId) return false
    if (origin.chatId && String(chat.chatId || '') !== origin.chatId) return false
    if (chat.closed) return false
    if (chat.messages && chat.messages.data && chat.messages.data.closed) return false
    return true
  }
  return true
}

function denyModalApprovalStillValid(origin, originView) {
  if (!origin || !origin.approvalId) return false
  if (originView === 'detail') {
    const detail = state.detail
    if (!detail || !detail.approvals || !(detail.approvals.entries instanceof Map)) return false
    if (!origin.dispatchId) return false
    const entry = detail.approvals.entries.get(origin.dispatchId)
    if (!entry || entry.loading || !entry.loaded || entry.error) return false
    if (typeof entry.approvalId !== 'string' || entry.approvalId.trim().length === 0) return false
    if (entry.approvalId.trim() !== origin.approvalId) return false
    const card = findCard(origin.cardId)
    if (!card) return false
    const candidate = detailApprovalCandidates(card).find((item) => item.dispatchId === origin.dispatchId)
    if (!candidate) return false
    if (
      typeof entry.signature === 'string' &&
      entry.signature !== detailApprovalSignature(candidate, card)
    ) {
      return false
    }
    return true
  }
  if (originView === 'worker') {
    const worker = state.worker
    if (!worker || String(worker.dispatchId || '') !== origin.dispatchId) return false
    const approval = worker.approval
    if (!approval || approval.loading || !approval.loaded || approval.error) return false
    if (typeof approval.approvalId !== 'string' || approval.approvalId.trim().length === 0) return false
    return approval.approvalId.trim() === origin.approvalId
  }
  if (originView === 'chat') {
    const chat = state.chat
    const entries =
      chat && chat.messages && chat.messages.data && Array.isArray(chat.messages.data.entries)
        ? chat.messages.data.entries
        : []
    return entries.some(
      (entry) =>
        entry &&
        entry.kind === 'approval' &&
        entry.pending !== false &&
        typeof entry.approvalId === 'string' &&
        entry.approvalId.trim() === origin.approvalId,
    )
  }
  return false
}

function refreshApprovalCacheAfterDenyMismatch(origin) {
  if (!origin) return
  if (state.view === 'chat' && state.chat && origin.chatId && state.chat.chatId === origin.chatId) {
    if (!state.disconnected) void loadChatMessages({ autoScroll: false })
    return
  }
  if (!origin.dispatchId) return
  if (state.view === 'detail' && state.detail && state.detail.cardId === origin.cardId) {
    invalidateDetailApprovalCache(origin.dispatchId)
    renderNeedsApprovalZone()
    refetchDetailApprovals()
    return
  }
  if (state.view === 'worker' && state.worker && state.worker.dispatchId === origin.dispatchId) {
    const worker = state.worker
    worker.approval.seq += 1
    worker.approval = { approvalId: null, loading: false, loaded: false, error: null, state: null, seq: worker.approval.seq }
    renderWorkerView()
    if (!state.disconnected) void loadWorkerApproval(worker)
  }
}

function failClosedDenyConfirm(message = DENY_CONFIRM_STALE_MESSAGE) {
  if (state.modal && state.modal.variant === 'deny') {
    state.modal.error = message
    renderModal()
  }
  throw new Error(message)
}

function openApprovalDenyModal({ approvalId, dispatchId = '', title = '' }) {
  if (!approvalId) return
  if (state.disconnected) {
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  if (state.view === 'detail' && decisionDetailClosed(state.detail)) {
    showToast('该会话已关闭，仅支持查看历史')
    return
  }
  const origin = denyModalOriginSnapshot(approvalId, dispatchId)
  const originView = state.view
  state.modal = {
    type: 'confirm',
    variant: 'deny',
    approvalId: origin.approvalId,
    dispatchId: origin.dispatchId,
    cardId: origin.cardId,
    chatId: origin.chatId,
    origin,
    originView,
    reason: '',
    title: title ? `拒绝权限请求 · ${title}` : '拒绝权限请求',
    message: '仅本次拒绝并带原因续跑，不会停止 Worker',
    confirmLabel: '确认拒绝',
    danger: true,
    busy: false,
    error: null,
    onConfirm: async () => {
      const modal = state.modal
      const recorded =
        modal && modal.origin
          ? modal.origin
          : {
              cardId: String((modal && modal.cardId) || ''),
              chatId: String((modal && modal.chatId) || ''),
              dispatchId: String((modal && modal.dispatchId) || dispatchId || '').trim(),
              approvalId: String((modal && modal.approvalId) || approvalId || '').trim(),
            }
      const recordedView = modal && modal.originView ? modal.originView : originView
      const contextOk = denyModalContextStillValid(recorded, recordedView)
      const approvalOk = contextOk && denyModalApprovalStillValid(recorded, recordedView)
      if (!contextOk || !approvalOk) {
        refreshApprovalCacheAfterDenyMismatch(recorded)
        failClosedDenyConfirm()
      }
      const reason = String((state.modal && state.modal.reason) || '').trim()
      if (!reason) throw new Error('请填写拒绝原因')
      const endpoint = recorded.dispatchId
        ? `/api/worker/${encodeURIComponent(recorded.dispatchId)}/deny`
        : '/api/approval/deny'
      try {
        const answer = await api(endpoint, {
          method: 'POST',
          body: {
            approvalId: recorded.approvalId,
            ...(recorded.dispatchId ? { dispatchId: recorded.dispatchId } : {}),
            reason,
          },
          timeout: 20000,
        })
        if (answer && answer.ok === false) {
          throw new Error(answer.message || answer.error || '拒绝权限请求失败')
        }
        if (
          state.view === 'worker' &&
          state.worker &&
          state.worker.dispatchId === recorded.dispatchId
        ) {
          const worker = state.worker
          worker.approval.seq += 1
          worker.approval = { approvalId: null, loading: false, loaded: false, error: null, state: null, seq: worker.approval.seq }
          renderWorkerView()
          void loadWorkerTranscript({ forceApproval: true })
        } else if (state.view === 'detail') {
          invalidateDetailApprovalCache(recorded.dispatchId)
          renderNeedsApprovalZone()
          renderDetailMain({ preserveScroll: true })
          refetchDetailApprovals()
          void loadDecision({ silent: true, preserveOnError: true })
        } else if (state.view === 'chat') {
          void loadChatMessages({ autoScroll: false })
        }
        return { message: (answer && answer.message) || '已拒绝本次权限请求并带原因续跑，Worker 未停止' }
      } catch (error) {
        if (state.view === 'detail') {
          invalidateDetailApprovalCache(recorded.dispatchId)
          renderNeedsApprovalZone()
          refetchDetailApprovals()
        }
        throw error
      }
    },
  }
  renderModal()
  setTimeout(() => {
    const input = document.getElementById('deny-reason-input')
    if (input && typeof input.focus === 'function') input.focus()
  }, 20)
}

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
    if (modal.variant === 'deny') {
      const recorded =
        modal.origin || {
          cardId: String(modal.cardId || ''),
          chatId: String(modal.chatId || ''),
          dispatchId: String(modal.dispatchId || '').trim(),
          approvalId: String(modal.approvalId || '').trim(),
        }
      refreshApprovalCacheAfterDenyMismatch(recorded)
      modal.error = DENY_CONFIRM_STALE_MESSAGE
      renderModal()
      showToast(DENY_CONFIRM_STALE_MESSAGE)
      return
    }
    showToast('与电脑 Orca 连接中断，正在重连…')
    return
  }
  if (modal.variant === 'deny' && String(modal.reason || '').trim().length === 0) {
    modal.error = '请填写拒绝原因'
    renderModal()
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
  renderFooter()
  try {
    const answer = await api(`/api/card/${encodeURIComponent(cardId)}/move`, {
      method: 'POST',
      body: { toLane: 'done' },
      timeout: 60000,
    })
    noteSuccess()
    state.finishingCards.delete(cardId)
    if (answer && answer.requiresInspection === true) {
      // requiresInspection now means a safety-redline refusal only: show the plain Chinese reason(s),
      // never a multi-choice dialog, and never start any cleanup.
      const rawReasons = answer.inspection && Array.isArray(answer.inspection.reasons) ? answer.inspection.reasons : []
      const reasons = rawReasons
        .map((reason) => normalizeCleanupReasonText(String(reason == null ? '' : reason)))
        .filter((reason) => reason.length > 0)
      renderHeader()
      renderView()
      renderFooter()
      showToast(reasons.length > 0 ? reasons.join('；') : '当前无法收尾，请稍后重试')
      return
    }
    renderHeader()
    renderView()
    renderFooter()
    showToast((answer && answer.message) || '已开始收尾')
    await refreshSnapshot({ silent: true })
  } catch (error) {
    state.finishingCards.delete(cardId)
    renderHeader()
    renderView()
    renderFooter()
    if (error.status === 0) noteFailure()
    showToast(`完成收尾失败：${error.message}`)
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

/* ------------------------------------------------------------------ actions: watchdog */

function openWatchdog(options) {
  const wd = state.watchdog
  wd.open = true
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

/* ------------------------------------------------------------------ event delegation */

function closeModal() {
  const modal = state.modal
  if (!modal) return
  if (modal.type === 'confirm' && modal.busy) return
  if (modal.type === 'todo' && modal.busy) return
  state.modal = null
  renderModal()
}

function handleClick(event) {
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.closest('a')) return

  const backdrop = target.closest('[data-role="modal-backdrop"], [data-role="watchdog-backdrop"]')
  if (backdrop && event.target === backdrop) {
    if (backdrop.dataset.role === 'modal-backdrop') {
      // The create/edit todo modal never closes on a backdrop click; other modal types still close.
      if (state.modal && state.modal.type === 'todo') return
      closeModal()
    } else closeWatchdog()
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
      if (cardId && chatId) {
        const inChat = state.view === 'chat'
        showBotChat(cardId, chatId, botName, botId, {
          push: !inChat,
          from: inChat && state.chat ? state.chat.from : undefined,
        })
      }
      return
    }
    case 'toggle-workers': {
      const cardId = actionEl.dataset.cardId
      const chatId = actionEl.dataset.chatId
      if (!cardId || !chatId) return
      const key = `${cardId}:${chatId}`
      if (state.expandedWorkers.has(key)) state.expandedWorkers.delete(key)
      else state.expandedWorkers.add(key)
      const boardScroller = document.getElementById('board-scroll')
      const detailScroller = document.getElementById('detail-scroll')
      const scroller = state.view === 'detail' ? detailScroller : boardScroller
      const scrollTop = scroller ? scroller.scrollTop : 0
      renderView()
      const nextScroller =
        state.view === 'detail' ? document.getElementById('detail-scroll') : document.getElementById('board-scroll')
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
      void loadWorkerTranscript({ forceApproval: true })
      return
    case 'worker-retry':
      void loadWorkerTranscript({ forceApproval: true })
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
    case 'open-origin-chat': {
      if (!state.detail) return
      const card = findCard(state.detail.cardId)
      if (!card) return
      const chatId = actionEl.dataset.chatId || state.detail.chatId || card.orchestratorChatId || ''
      if (!chatId) {
        showToast('暂无编排主对话')
        return
      }
      showBotChat(card.cardId, chatId, '编排主对话', card.orchestratorBotId || null, {
        push: true,
        from: 'detail',
        closed: decisionDetailClosed(state.detail),
      })
      return
    }
    case 'toggle-orchestrator-brief': {
      if (!state.detail || !state.detail.orchestratorBrief) return
      const brief = state.detail.orchestratorBrief
      brief.expanded = !brief.expanded
      renderOrchestratorBrief()
      return
    }
    case 'refresh-orchestrator-brief':
    case 'retry-orchestrator-brief':
      void loadOrchestratorBrief({ force: true })
      return
    case 'toggle-orchestrator-earlier': {
      if (!state.detail || !state.detail.orchestratorBrief) return
      const brief = state.detail.orchestratorBrief
      if (brief.earlierOpen) {
        brief.earlierOpen = false
        renderOrchestratorBrief()
        return
      }
      brief.earlierOpen = true
      brief.earlierError = null
      if (brief.earlierEntries.length === 0) void loadOrchestratorEarlier()
      else renderOrchestratorBrief()
      return
    }
    case 'load-earlier-orchestrator-brief': {
      if (!state.detail || !state.detail.orchestratorBrief) return
      const brief = state.detail.orchestratorBrief
      if (brief.earlierLoading) return
      const cursor = orchestratorEarlierCursor(brief.earlierEntries)
      if (cursor === null) return
      void loadOrchestratorEarlier({
        beforeIndex: cursor,
        beforeAnchor: brief.earlierCursor || orchestratorEarlierAnchor(brief.earlierEntries),
      })
      return
    }
    case 'retry-orchestrator-earlier': {
      if (!state.detail || !state.detail.orchestratorBrief) return
      const brief = state.detail.orchestratorBrief
      if (brief.earlierLoading) return
      void loadOrchestratorEarlier({
        beforeIndex: orchestratorEarlierCursor(brief.earlierEntries),
        beforeAnchor: brief.earlierCursor || orchestratorEarlierAnchor(brief.earlierEntries),
      })
      return
    }
    case 'view-source-quote':
      void viewSourceQuote(actionEl.dataset.formKey || '')
      return
    case 'close-source-quote': {
      if (!state.detail) return
      const nc = state.detail.needsContext
      nc.sourceOpenKey = null
      nc.sourceLoadingKey = null
      nc.sourceError = null
      renderNeedsContext()
      return
    }
    case 'toggle-decision-summary': {
      if (!state.detail) return
      const dec = state.detail.decision
      const key = actionEl.dataset.formKey || ''
      if (!key || !dec) return
      if (dec.expandedSummaries.has(key)) dec.expandedSummaries.delete(key)
      else dec.expandedSummaries.add(key)
      renderDecisionZone()
      return
    }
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
    case 'open-watchdog':
      openWatchdog()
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
      void submitDecision({ formKey: actionEl.dataset.formKey || null })
      return
    case 'retry-decision': {
      const formKey = actionEl.dataset.formKey || ''
      if (!state.detail || !formKey) return
      const detail = state.detail
      const dec = detail.decision
      if (decisionDetailClosed(detail)) {
        showToast('该会话已关闭，仅支持查看历史')
        return
      }
      if (dec.staleForms && dec.staleForms[formKey]) {
        showToast('题目或选项已更新，请重新确认后提交')
        return
      }
      if (dec.waitingByKey && dec.waitingByKey[formKey]) {
        delete dec.waitingByKey[formKey]
        if (Object.keys(dec.waitingByKey).length === 0) stopDecisionPollForDecision(dec)
        renderDecisionZone()
      }
      void submitDecision({ formKey })
      return
    }
    case 'refresh-decision': {
      const formKey = actionEl.dataset.formKey || ''
      if (formKey) void refreshDecisionItem(formKey, { clearConflict: false, sourceRefresh: true })
      else void refreshDecision()
      return
    }
    case 'refresh-decision-item':
      void refreshDecisionItem(actionEl.dataset.formKey || '')
      return
    case 'reset-stale-form': {
      const formKey = actionEl.dataset.formKey || ''
      if (!state.detail || !formKey) return
      if (decisionDetailClosed(state.detail)) {
        showToast('该会话已关闭，仅支持查看历史')
        return
      }
      const dec = state.detail.decision
      if (!dec || dec.submitting || (dec.waitingByKey && dec.waitingByKey[formKey])) return
      delete dec.staleForms[formKey]
      for (const key of Object.keys(dec.textByQuestion || {})) {
        if (key.startsWith(`${formKey}:`)) delete dec.textByQuestion[key]
      }
      for (const key of Object.keys(dec.selections || {})) {
        if (key.startsWith(`${formKey}:`)) dec.selections[key] = []
      }
      for (const key of Array.from(dec.draftKeys || [])) {
        if (key.startsWith(`${formKey}:`)) dec.draftKeys.delete(key)
      }
      invalidateDecisionRequestId(dec)
      renderDecisionZone()
      showToast('已清空旧草稿，请重新填写')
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
    case 'deny-approval':
      if (state.disconnected) {
        showToast('与电脑 Orca 连接中断，正在重连…')
        return
      }
      if (state.view === 'detail' && decisionDetailClosed(state.detail)) {
        showToast('该会话已关闭，仅支持查看历史')
        return
      }
      openApprovalDenyModal({
        approvalId: actionEl.dataset.approvalId || '',
        dispatchId: actionEl.dataset.dispatchId || '',
        title: actionEl.dataset.workerTitle || '',
      })
      return
    case 'worker-deny':
      openApprovalDenyModal({
        approvalId: actionEl.dataset.approvalId || '',
        dispatchId: actionEl.dataset.dispatchId || '',
        title: actionEl.dataset.workerTitle || '',
      })
      return
    case 'todo-submit':
      void submitTodo()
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
  if (target instanceof HTMLInputElement && target.id === 'followup-now') {
    if (state.view === 'chat' && state.chat) {
      state.chat.followupNow = target.checked === true
      saveChatDraft(state.chat.chatId, {
        text: state.chat.followupText || '',
        now: state.chat.followupNow === true,
      })
    }
    return
  }
  if (target instanceof HTMLInputElement && target.id === 'decision-now') {
    if (state.detail && state.detail.decision) state.detail.decision.now = target.checked === true
    return
  }
  if (target.dataset.modalField && state.modal && state.modal.type === 'todo') {
    const field = target.dataset.modalField
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
      state.modal[field] = target.value
    }
    return
  }
  if (target.dataset.modalField === 'reason' && state.modal && state.modal.type === 'confirm') {
    const value = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target.value : ''
    state.modal.reason = value
    const button = document.querySelector('[data-action="confirm-ok"]')
    if (button instanceof HTMLButtonElement) {
      button.disabled = value.trim().length === 0 || Boolean(state.modal.busy) || state.disconnected
    }
  }
}

function handleInput(event) {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  if (target.dataset.role === 'decision-text' && target instanceof HTMLTextAreaElement) {
    if (!state.detail || !state.detail.decision) return
    const formKey = typeof target.dataset.formKey === 'string' ? target.dataset.formKey : ''
    const questionIndex = Number(target.dataset.q)
    if (!formKey || !Number.isInteger(questionIndex) || questionIndex < 0) return
    const detail = state.detail
    const dec = detail.decision
    if (decisionDetailClosed(detail)) return
    if (dec.submitting || (dec.waitingByKey && dec.waitingByKey[formKey])) return
    let nextValue = target.value
    if (nextValue.length > DECISION_TEXT_MAX_LENGTH) {
      nextValue = nextValue.slice(0, DECISION_TEXT_MAX_LENGTH)
      target.value = nextValue
    }
    const key = selectionKey(formKey, questionIndex)
    dec.textByQuestion[key] = nextValue
    if (!dec.draftKeys || typeof dec.draftKeys.add !== 'function') dec.draftKeys = new Set()
    if (nextValue.trim().length > 0 || (Array.isArray(dec.selections[key]) && dec.selections[key].length > 0)) {
      dec.draftKeys.add(key)
    } else {
      dec.draftKeys.delete(key)
    }
    const formEl = target.closest('.decision-form')
    if (dec.staleForms && dec.staleForms[formKey]) {
      delete dec.staleForms[formKey]
      const staleEl = formEl ? formEl.querySelector('[data-role="decision-stale-notice"]') : null
      if (staleEl) staleEl.remove()
    }
    invalidateDecisionRequestId(dec)
    const card = findCard(state.openCardId)
    const form = card ? visibleDecisionForms(card, dec).find((entry) => entry.key === formKey) : null
    if (formEl && form) {
      const status = decisionCardStatusModel(form, dec.selections, dec.textByQuestion)
      const pill = formEl.querySelector('[data-role="decision-status"]')
      if (pill) {
        pill.className = `decision-status-pill is-${status.key}`
        pill.textContent = status.label
      }
      const countEl = formEl.querySelector(`[data-role="decision-text-count"][data-q="${questionIndex}"]`)
      if (countEl) countEl.textContent = `${nextValue.length}/${DECISION_TEXT_MAX_LENGTH}`
    }
    const hasSelected = Array.isArray(dec.selections[key]) && dec.selections[key].length > 0
    target.classList.toggle('is-ready', nextValue.trim().length > 0 && !hasSelected)
    renderHeader()
    renderFooter()
    return
  }
  if (target.id === 'followup-input' && target instanceof HTMLInputElement) {
    if (state.view === 'chat' && state.chat) {
      state.chat.followupText = target.value
      saveChatDraft(state.chat.chatId, {
        text: target.value,
        now: state.chat.followupNow === true,
      })
    }
    return
  }
  if (target.dataset.modalField && state.modal && state.modal.type === 'todo') {
    const field = target.dataset.modalField
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
      state.modal[field] = target.value
    }
    return
  }
  if (target.dataset.modalField === 'reason' && state.modal && state.modal.type === 'confirm') {
    const value = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target.value : ''
    state.modal.reason = value
    const button = document.querySelector('[data-action="confirm-ok"]')
    if (button instanceof HTMLButtonElement) {
      button.disabled = value.trim().length === 0 || Boolean(state.modal.busy) || state.disconnected
    }
  }
}

function handleSubmit(event) {
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  if (form.id === 'followup-form') {
    event.preventDefault()
    if (state.view === 'chat') void sendChatFollowup()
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

function preservedInitialPushedFrom({ tfView, cardId, chatId = null }) {
  const historyObj =
    (typeof window !== 'undefined' && window.history) ||
    (typeof history !== 'undefined' && history ? history : null)
  const hs =
    historyObj && historyObj.state && typeof historyObj.state === 'object' ? historyObj.state : null
  if (!hs) return null
  if (hs.tfView !== tfView) return null
  if (String(hs.cardId || '') !== String(cardId || '')) return null
  if (String(hs.chatId || '') !== String(chatId || '')) return null
  return hs.pushedFrom === 'board' || hs.pushedFrom === 'detail' ? hs.pushedFrom : null
}

function handleInitialOpen() {
  if (!state.snapshot) return
  const params = new URLSearchParams(location.search)
  const open = params.get('open')
  const cardParam = params.get('card')
  if (!open && cardParam) {
    const card = findCard(cardParam)
    if (card && !card.todo) {
      const chatParam = params.get('chat')
      const dispatchParam = params.get('dispatch')
      if (chatParam) {
        const participant = activeParticipants(card.participants).find((entry) => entry.chatId === chatParam) || null
        const botName =
          (participant && participant.botName) ||
          (card.orchestratorChatId === chatParam ? '编排主对话' : '下游 Bot')
        const botId = participant ? participant.botId : card.orchestratorBotId
        showBotChat(card.cardId, chatParam, botName, botId, {
          push: false,
          from: 'detail',
          pushedFrom: preservedInitialPushedFrom({ tfView: 'chat', cardId: card.cardId, chatId: chatParam }),
        })
      } else if (dispatchParam) {
        const ownerChatId = params.get('worker-owner-chat') || ''
        showWorker(dispatchParam, {
          cardId: card.cardId,
          ownerChatId,
          ownerBotName: params.get('worker-owner-bot') || '',
          title: params.get('worker-title') || '',
          push: false,
          pushedFrom: preservedInitialPushedFrom({
            tfView: 'worker',
            cardId: card.cardId,
            chatId: ownerChatId || null,
          }),
        })
      } else {
        showDetail(card.cardId, {
          push: false,
          initial: true,
          pushedFrom: preservedInitialPushedFrom({
            tfView: 'detail',
            cardId: card.cardId,
            chatId: card.orchestratorChatId || null,
          }),
        })
      }
      return
    }
  }
  if (!open) return
  if (open === 'todo') {
    openTodoModal('create')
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
  if (state.view === 'board') {
    updateUrl({ push: false, pushedFrom: null })
  } else {
    const url = new URL(location.href)
    url.searchParams.delete('open')
    history.replaceState(history.state, '', url.pathname + url.search)
  }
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
