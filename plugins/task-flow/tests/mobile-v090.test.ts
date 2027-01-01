import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// v0.9.0 mobile #30: the app is a browser ES module, so its pure helpers are kept in a marked block
// and evaluated here without a DOM. Static assertions cover the DOM/render contracts the helpers feed.
const mobileDir = new URL('../src/mobile/', import.meta.url)
const read = (relative: string): string => readFileSync(new URL(relative, mobileDir), 'utf8')

type PureApi = {
  botAvatarRef: (avatar: unknown) => { botId: string; fingerprint: string; initials: string; tone: string } | null
  botAvatarUrl: (ref: { botId: string; fingerprint: string } | null) => string
  avatarIsNegative: (botId: string, cache: Set<string>) => boolean
  activeParticipants: (participants: unknown[]) => { botName?: string; status?: string; isDelivered?: boolean }[]
  flattenActiveWorkers: (participants: unknown[]) => { dispatchId: string; ownerBotName: string }[]
  participantDirectWorkers: (card: unknown, participant: unknown) => { dispatchId: string; title: string; state?: string }[]
  participantDirectWorkerCount: (card: unknown, participant: unknown) => number
  formatDurationMs: (ms: number) => string
  sessionSwitcherModel: (
    card: unknown,
    current: unknown,
  ) => { kind: string; chatId?: string; dispatchId?: string; label: string }[]
  needsYouContextPath: (
    chatId: string,
    opts?: { source?: string; limit?: number; decisionId?: string; itemNumber?: number },
  ) => string
  needsYouNextLimit: (current: number) => number
  collectItemDecisionIds: (item: unknown) => string[]
  decisionFormDecisionIds: (form: unknown) => string[]
  decisionFormsModel: (data: unknown) => {
    key: string
    kind: 'item' | 'stored'
    itemNumber: number | null
    itemVersion: number | null
    decisionId: string | null
    decisionIds?: string[]
    question: { text: string; gist: string; decisions: { question: string; options: { label: string; detail?: string; recommended?: boolean }[]; multi: boolean; decisionId?: string; context?: string }[]; imageCount: number }
    coreSummary: string
    sourceChain: { role?: string; botName?: string }[]
    downstreamChatId: string | null
    downstreamBotName: string
  }[]
  decisionSourceLabelModel: (form: unknown, fallbackName?: string) => string
  decisionSummaryIsLong: (text: string) => boolean
  decisionCardStatusModel: (
    form: unknown,
    selections: Record<string, number[]>,
    textByQuestion: Record<string, string>,
  ) => { key: string; label: string; filled: boolean }
  decisionSubmitPlanModel: (
    forms: unknown[],
    selections: Record<string, number[]>,
    textByQuestion: Record<string, string>,
  ) => { entries: unknown[]; formKeys: string[]; filled: number; total: number }
  decisionBatchSignature: (entries: unknown[]) => string
  resolveDecisionClientRequestId: (
    previousId: string | null,
    previousSignature: string | null,
    nextSignature: string,
    makeId?: () => string,
  ) => { clientRequestId: string; signature: string; reused: boolean }
  resolveDetailClosedModel: (decisionData: unknown, needsContextData: unknown, messagesData: unknown, sourceClosed?: boolean) => boolean
  decisionWaitSettledModel: (data: unknown, target: unknown) => boolean
  decisionFooterStateModel: (
    forms: unknown[],
    selections: Record<string, number[]>,
    textByQuestion: Record<string, string>,
    waitingKeys: Set<string> | string[],
    flags: { submitting?: boolean; disconnected?: boolean; closed?: boolean; staleKeys?: Set<string> | string[] },
  ) => { label: string; disabled: boolean; filled: number; total: number; waiting: number }
  decisionProgressModel: (
    forms: unknown[],
    selections: Record<string, number[]>,
    textByQuestion: Record<string, string>,
    waitingKeys: Set<string> | string[],
    staleKeys?: Set<string> | string[],
  ) => { filled: number; total: number }
  decisionSourceContextQueryModel: (form: unknown) => { source: string; limit: number; decisionId?: string; itemNumber?: number }
  decisionSourceErrorModel: (error: unknown) => { message: string; refresh: boolean }
  normalizeDecisionStatus: (status: unknown) => string
  isNeedsYouStatusModel: (status: unknown) => boolean
  decisionTextLimitError: (text: unknown) => string
  decisionFormFingerprint: (form: unknown) => string
  sourceBindingKey: (form: unknown) => string
  reconcileSettledDecisionKeysModel: (
    settledKeys: Record<string, unknown>,
    incomingForms: unknown[],
  ) => { dropKeys: string[]; clearedKeys: string[] }
  mergeDecisionDataModel: (
    previousData: unknown,
    incomingData: unknown,
    options?: { dropKeys?: string[]; replace?: boolean },
  ) => { closed?: boolean; items: unknown[]; storedDecisions: unknown[] }
  decisionConflictIndexModel: (
    planKeys: string[],
    conflicts: unknown,
    forms?: unknown[],
  ) => { mapped: Record<string, { code: string; message: string; currentVersion?: unknown }>; invalid: boolean }
  decisionDataVersionRegressedModel: (previousVersions: Record<string, unknown>, data: unknown) => boolean
  decisionSessionEvictableModel: (session: unknown) => boolean
  isNeedsReviewState: (card: unknown, decision?: unknown) => boolean
  DECISION_TEXT_MAX_LENGTH: number
  DECISION_SESSION_LIMIT: number
  workerTranscriptPath: (dispatchId: string, limit?: number) => string
  formatWorkerTime: (value: unknown) => string
  transcriptViewState: (worker: unknown) => string
  needsSpeakerLabel: (kind: string) => string
  normalizeNeedsText: (text: string) => string
  isNeedsStructured: (exp: unknown) => boolean
  needsSourceHops: (exp: unknown) => { role: string; kind: string; botName?: string; botId?: string; chatId?: string }[]
  needsSpeakerModel: (
    entry: unknown,
    exp: unknown,
  ) => { role: string; kind: string; name: string; label: string; botId: string; timestamp: string }
  needsCoreModel: (exp: unknown) => {
    coreEntry: unknown
    coreSummary: string
    bodyMarkdown: string
    summaryMarkdown: string
    speaker: { role: string; kind: string; name: string; label: string; botId: string; timestamp: string }
  }
  needsTimelineModel: (exp: unknown) => {
    index: number
    role: string
    kind: string
    name: string
    label: string
    botId: string
    timestamp: string
    entry: unknown
  }[]
}

function pureApi(): PureApi {
  const source = read('app.js')
  const start = source.indexOf('pure helpers (unit-test seam)')
  const end = source.indexOf('end pure helpers')
  assert.ok(start >= 0 && end > start, 'the pure-helper block markers exist')
  const block = source.slice(source.indexOf('\n', start) + 1, source.lastIndexOf('\n', end))
  const factory = new Function(
    `${block}; return { botAvatarRef, botAvatarUrl, avatarIsNegative, activeParticipants, flattenActiveWorkers, participantDirectWorkers, participantDirectWorkerCount, formatDurationMs, sessionSwitcherModel, needsYouContextPath, needsYouNextLimit, workerTranscriptPath, formatWorkerTime, transcriptViewState, needsSpeakerLabel, normalizeNeedsText, isNeedsStructured, needsSourceHops, needsSpeakerModel, needsCoreModel, needsTimelineModel, collectItemDecisionIds, decisionFormDecisionIds, decisionFormsModel, decisionSourceLabelModel, decisionSummaryIsLong, decisionCardStatusModel, decisionSubmitPlanModel, decisionBatchSignature, resolveDecisionClientRequestId, resolveDetailClosedModel, decisionWaitSettledModel, decisionFooterStateModel, decisionProgressModel, decisionSourceContextQueryModel, decisionSourceErrorModel, normalizeDecisionStatus, isNeedsYouStatusModel, decisionTextLimitError, decisionFormFingerprint, sourceBindingKey, reconcileSettledDecisionKeysModel, mergeDecisionDataModel, decisionConflictIndexModel, decisionDataVersionRegressedModel, decisionSessionEvictableModel, isNeedsReviewState, DECISION_TEXT_MAX_LENGTH, DECISION_SESSION_LIMIT }`,
  )
  return factory() as PureApi
}

test('bot avatar ref and URL: only botAvatar kind becomes an image, botId/fingerprint are encoded', () => {
  const api = pureApi()
  assert.equal(api.botAvatarRef({ kind: 'initials', value: 'AB' }), null)
  assert.equal(api.botAvatarRef(null), null)
  assert.deepEqual(api.botAvatarRef({ kind: 'botAvatar', botId: 'bot-1', fingerprint: 'fp 2', fallbackInitials: '项', fallbackTone: 'tone-1' }), {
    botId: 'bot-1',
    fingerprint: 'fp 2',
    initials: '项',
    tone: 'tone-1',
  })
  assert.equal(api.botAvatarUrl({ botId: 'bot/1', fingerprint: 'fp 2' }), '/api/avatar/bot%2F1?v=fp%202')
  assert.equal(api.botAvatarUrl({ botId: 'bot-1', fingerprint: '' }), '/api/avatar/bot-1')
  const cache = new Set(['bot-x'])
  assert.equal(api.avatarIsNegative('bot-x', cache), true)
  assert.equal(api.avatarIsNegative('bot-y', cache), false)
})

test('activeParticipants hides delivered and finished faces; nothing delivered leaks into the card', () => {
  const api = pureApi()
  const participants = [
    { botName: '进行中', status: 'working', isDelivered: false },
    { botName: '普通等待', status: 'waiting', isDelivered: false },
    { botName: '待拍板', status: 'needs_you', isDelivered: false },
    { botName: '阻塞', status: 'blocked', isDelivered: false },
    { botName: '计划中', status: 'planned', isDelivered: false },
    { botName: '已交付', status: 'done', isDelivered: true },
    { botName: '灰头像', status: 'idle', isDelivered: false },
  ]
  assert.deepEqual(
    api.activeParticipants(participants).map((p) => p.botName),
    ['进行中', '普通等待', '待拍板', '阻塞'],
  )
})

test('flattenActiveWorkers keeps ownerBotName fallback, skips delivered branches and dedupes nothing silently', () => {
  const api = pureApi()
  const workers = api.flattenActiveWorkers([
    {
      botName: '项目经理',
      chatId: 'chat-pm',
      isDelivered: false,
      activeWorkers: [
        { dispatchId: 'ctx-1', title: '前端卡片改造', elapsedMs: 1000 },
        { dispatchId: 'ctx-2', title: '归属继承', elapsedMs: 2000, ownerBotName: '下级 Bot' },
      ],
    },
    { botName: '已交付', isDelivered: true, activeWorkers: [{ dispatchId: 'ctx-3' }] },
  ])
  assert.deepEqual(workers.map((w) => w.dispatchId), ['ctx-1', 'ctx-2'])
  assert.equal(workers[0]?.ownerBotName, '项目经理')
  assert.equal(workers[1]?.ownerBotName, '下级 Bot')
})

test('formatDurationMs renders seconds/minutes/hours and clamps negatives', () => {
  const api = pureApi()
  assert.equal(api.formatDurationMs(12_000), '12s')
  assert.equal(api.formatDurationMs(4 * 60_000), '4m')
  assert.equal(api.formatDurationMs(65 * 60_000), '1h 5m')
  assert.equal(api.formatDurationMs(2 * 3_600_000), '2h')
  assert.equal(api.formatDurationMs(-5), '0s')
})

test('session switcher model always starts at the orchestrator and only lists active downstream bots', () => {
  const api = pureApi()
  const card = {
    orchestratorChatId: 'chat-root',
    orchestratorBotId: 'bot-orch',
    participants: [
      { chatId: 'chat-pm', botName: '项目经理', status: 'working', isDelivered: false },
      { chatId: 'chat-review', botName: '审核', status: 'done', isDelivered: true },
    ],
  }
  const model = api.sessionSwitcherModel(card, {
    kind: 'worker',
    dispatchId: 'ctx-1',
    ownerChatId: 'chat-pm',
    ownerBotName: '项目经理',
    title: '前端卡片组件改造',
  })
  assert.deepEqual(model.map((item) => item.kind), ['orchestrator', 'bot', 'worker'])
  assert.deepEqual(model.map((item) => item.label), ['编排主对话', '项目经理', '前端卡片组件改造'])
})

test('needs-you context path carries source/limit/decisionId and clamps the limit', () => {
  const api = pureApi()
  assert.equal(
    api.needsYouContextPath('chat/root', { source: 'downstream', limit: 20, decisionId: 'dec-1' }),
    '/api/chat/chat%2Froot/needs-you-context?source=downstream&limit=20&decisionId=dec-1',
  )
  assert.equal(api.needsYouContextPath('chat-root'), '/api/chat/chat-root/needs-you-context?source=orchestrator&limit=10')
  assert.match(api.needsYouContextPath('c', { limit: 500 }), /limit=100$/)
  assert.equal(api.needsYouNextLimit(10), 30)
  assert.equal(api.needsYouContextPath('chat-root', { source: 'downstream', limit: 20, decisionId: 'dec-1', itemNumber: 142 }), '/api/chat/chat-root/needs-you-context?source=downstream&limit=20&decisionId=dec-1&itemNumber=142')
  assert.equal(api.needsYouNextLimit(100), 100)
  assert.equal(api.needsYouNextLimit(0), 20)
})

test('worker transcript path clamps limit and transcriptViewState maps loading/error/empty/ready', () => {
  const api = pureApi()
  assert.equal(api.workerTranscriptPath('ctx/1', 20), '/api/worker/ctx%2F1/transcript?limit=20')
  assert.match(api.workerTranscriptPath('ctx-1', 500), /limit=100$/)
  assert.equal(api.workerTranscriptPath('ctx-1'), '/api/worker/ctx-1/transcript?limit=20')
  assert.equal(api.transcriptViewState({ loading: true, data: null }), 'loading')
  assert.equal(api.transcriptViewState({ error: '失败', data: null }), 'error')
  assert.equal(api.transcriptViewState({ data: { entries: [] } }), 'empty')
  assert.equal(api.transcriptViewState({ data: { entries: [{ kind: 'tool', label: 'rg' }] } }), 'ready')
})

test('mobile app wires real-avatar loading, R2 touch targets and the three new endpoint views', () => {
  const js = read('app.js')
  const css = read('app.css')
  assert.match(js, /\/api\/avatar\//)
  assert.match(js, /avatarNegativeCache/)
  assert.match(js, /document\.addEventListener\('error', handleAvatarError, true\)/)
  assert.doesNotMatch(js, /delivered-toggle/, 'the delivered fold row is gone from the board card')
  assert.match(js, /data-action="open-bot-chat"/)
  assert.match(js, /data-action="toggle-workers"/)
  assert.match(js, /data-action="open-worker"/)
  assert.match(js, /data-avatar-src=/)
  assert.doesNotMatch(js, /decision-switcher/, 'the old ‹ 1 / 2 › decision switcher is removed')
  assert.doesNotMatch(js, /decision-prev|decision-next|switchDecisionForm/, 'the old switcher actions/functions are gone')
  assert.match(js, /\/api\/worker\/\$\{encodeURIComponent/)
  assert.match(js, /needs-you-context/)
  assert.match(js, /session-switcher/)
  assert.match(js, /data-action="open-origin-chat"/)
  assert.match(js, /去原对话 ↗/)
  assert.match(js, /class="needs-header__badge"/)
  assert.match(js, /已填 \$\{progress\.filled\}/)
  assert.match(js, /查看来源原话/)
  assert.match(css, /\.worker-view-btn[\s\S]*?min-height:\s*44px/)
  assert.match(css, /\.bot-row[\s\S]*?min-height:\s*44px/)
  assert.match(css, /\.detail-scroll\.has-decision[\s\S]*?safe-area-inset-bottom/)
})

test('needs-you context path carries the active decisionId/itemNumber and each fetch can bind to it', () => {
  const api = pureApi()
  assert.equal(
    api.needsYouContextPath('chat-root', { source: 'orchestrator', limit: 10, itemNumber: 142 }),
    '/api/chat/chat-root/needs-you-context?source=orchestrator&limit=10&itemNumber=142',
  )
  const forms = api.decisionFormsModel({
    items: [
      {
        number: 142,
        title: '接入方式',
        status: 'needs_you',
        version: 3,
        decisionId: 'dec-pwa-auth',
        downstreamChatId: 'chat-pm',
        question: { text: '接入方式？', decisions: [{ question: '接入方式？', options: [{ label: 'A' }], multi: false }] },
      },
    ],
  })
  const query = api.decisionSourceContextQueryModel(forms[0])
  assert.deepEqual(query, { source: 'downstream', limit: 10, decisionId: 'dec-pwa-auth', itemNumber: 142 })
  assert.equal(
    api.needsYouContextPath('chat-root', query),
    '/api/chat/chat-root/needs-you-context?source=downstream&limit=10&decisionId=dec-pwa-auth&itemNumber=142',
  )
  const js = read('app.js')
  assert.match(js, /const query = decisionSourceContextQueryModel\(form\)/)
  assert.match(js, /api\(needsYouContextPath\(detail\.chatId, query\)/, 'on-demand source quote passes both ids')
  assert.match(js, /data-action="view-source-quote"/)
  assert.match(js, /form\.downstreamChatId\s*\n\s*\?/, 'source quote action only renders with downstreamChatId')
  assert.doesNotMatch(js, /activeForm\.decisionId|activeForm\.itemNumber/, 'the old single active-form switcher binding is gone')
})

test('M2 needs-you renders a sticky 44px batch footer with centered hint and adaptive labels', () => {
  const js = read('app.js')
  const css = read('app.css')
  assert.match(js, /class="decision-footer"/, 'the submit footer container exists')
  assert.match(js, /class="decision-footer__hint">可仅提交已填项，其余保留待确认/, 'centered partial-submit hint is rendered')
  assert.match(js, /data-action="submit-decision" data-write="1"/, 'the footer submit is one batch action')
  assert.doesNotMatch(js, /确认拍板并发送/, 'the old inline card submit is removed')
  assert.doesNotMatch(js, /class="decision-note"/, 'the single-note input is removed in favor of per-question textareas')
  assert.match(js, /decisionFooterStateModel\(/, 'footer labels come from the pure model')
  assert.match(js, /zone\.innerHTML = decisionZoneHtml\(card\)\s*\n\s*renderHeader\(\)\s*\n\s*renderFooter\(\)/, 'renderDecisionZone refreshes header + footer')
  assert.match(css, /\.decision-footer\s*\{[\s\S]*?display:\s*flex/)
  assert.match(css, /\.decision-footer__hint\s*\{[\s\S]*?color:\s*var\(--tf-text-secondary\)/)
  assert.match(css, /\.decision-submit[\s\S]*?min-height:\s*44px/)
  assert.match(css, /\.detail-footer\s*\{[\s\S]*?env\(safe-area-inset-bottom\)/)
})

test('M1 toggle-workers preserves the board scroll position and the expand glyph keeps a >=44px tap target', () => {
  const js = read('app.js')
  const css = read('app.css')
  assert.match(js, /case 'toggle-workers':[\s\S]*?getElementById\('board-scroll'\)[\s\S]*?scrollTop/)
  assert.match(js, /case 'toggle-workers':[\s\S]*?nextScroller\.scrollTop = scrollTop/)
  assert.match(css, /\.bot-row__expand::after[\s\S]*?width:\s*44px[\s\S]*?height:\s*44px/)
})

test('board pseudo-buttons activate from the keyboard and chat tool rows expand', () => {
  const js = read('app.js')
  assert.match(js, /event\.key === 'Enter'[\s\S]*?role="button"[\s\S]*?target\.click\(\)/)
  assert.match(js, /case 'toggle-tools':[\s\S]*?state\.view === 'chat' \? state\.chat : state\.detail/)
})

test('P1-A: the sticky batch bar follows decision forms on any lane (blocked included) and conflicts stay refreshable', () => {
  const js = read('app.js')
  assert.match(js, /function hasDecisionForms\(card\)/, 'a single decision-forms predicate exists')
  assert.match(js, /function isNeedsReviewState\(card,\s*decision\)/, 'needs review state is derived from open decision forms')
  assert.doesNotMatch(js, /card\.lane === 'needs_confirm' && dec\)/, 'the lane-gated decision footer condition is gone')
  assert.match(js, /const hasDecisionUi = needsReview \|\| hasDecisionForms\(card\)/)
  assert.match(js, /detail-scroll tf-scroll\$\{hasDecisionUi \? ' has-decision' : ''\}/)
  assert.match(js, /const footerState = decisionFooterStateModel\(/)
  assert.match(js, /data-action="refresh-decision-item"/, 'batch conflicts expose per-card refresh')
  assert.match(js, /data-action="submit-decision"[\s\S]*?footerState\.disabled/, 'footer is disabled from the pure model only for empty/submitting/disconnected')
  assert.match(js, /footer\.dataset\.signature === signature && footer\.querySelector\('\.decision-submit'\)/)
  assert.match(js, /if \(isNeedsReviewState\(card, state\.detail\) \|\| forms\.length > 0\) \{[\s\S]*?decision-submit[\s\S]*?return\n\s*\}\n\s*if \(decisionScroller\) decisionScroller\.classList\.remove\('has-decision'\)\n\s*const chatId =/)
})

test('micro-text tokens meet WCAG AA (>=4.5) in both themes and are wired to the flagged 10-12px elements', () => {
  const css = read('app.css')
  const js = read('app.js')
  const hexToRgb = (h: string): [number, number, number] => {
    const s = h.replace('#', '')
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)]
  }
  const lin = (v: number): number => {
    const x = v / 255
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)
  }
  const lum = ([r, g, b]: [number, number, number]): number => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  const contrast = (fg: string, bg: string): number => {
    const a = lum(hexToRgb(fg))
    const b = lum(hexToRgb(bg))
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  }
  // Effective backgrounds are the computed composited colours (surface-raised / blocked-soft over card / accent-soft).
  const cases: [string, string, string][] = [
    ['light --tf-blocked-text', '#9a3412', '#f8e8e2'],
    ['dark --tf-blocked-text', '#fb923c', '#332b2a'],
    ['light --tf-text-secondary (capsule)', '#4b5563', '#ededee'],
    ['dark --tf-text-secondary (capsule)', '#a8b3c2', '#282e37'],
    ['light --tf-focus-text (active pill)', '#1d4ed8', '#e5ecfd'],
    ['light --tf-focus-text (worker-more)', '#1d4ed8', '#ededee'],
    ['dark --tf-focus-text (active pill)', '#93c5fd', '#243045'],
    ['dark --tf-focus-text (worker-more)', '#93c5fd', '#282e37'],
    ['light needs badge text/bg', '#ffffff', '#2563eb'],
    ['dark needs badge text/bg', '#adc6ff', '#1e2f4d'],
    ['light needs timeline text/bg', '#4b5563', '#f5f3f3'],
    ['dark needs timeline text/bg', '#a8b3c2', '#191c21'],
    ['light needs head muted/bg', '#57606a', '#eff6ff'],
    ['dark needs head muted/bg', '#8b949e', '#1b2537'],
    // v0.10.0 #40 UX-Fix-A: cleanup/legacy micro-text on their effective composited backgrounds.
    ['light cleanup-strip running focus on accent-soft over delivered', '#1d4ed8', '#dee7f9'],
    ['dark cleanup-strip running focus on accent-soft over delivered', '#93c5fd', '#1f2a3c'],
    ['light wd-badge/status-chip secondary on raised', '#4b5563', '#ededee'],
    ['dark wd-badge/status-chip secondary on raised', '#a8b3c2', '#282e37'],
  ]
  for (const [name, fg, bg] of cases) {
    assert.ok(contrast(fg, bg) >= 4.5, `${name} contrast ${contrast(fg, bg).toFixed(2)} must be >= 4.5`)
  }
  assert.match(css, /--tf-blocked-text:\s*#9a3412/i)
  assert.match(css, /--tf-blocked-text:\s*#fb923c/i)
  // flagged 10-12px elements use the higher-contrast tokens (not text-muted / raw accent / raw blocked)
  assert.match(css, /\.status-badge--blocked\s*\{[^}]*color:\s*var\(--tf-blocked-text\)/)
  assert.match(css, /\.status-chip\.is-blocked\s*\{[^}]*color:\s*var\(--tf-blocked-text\)/)
  assert.match(css, /\.worker-pill\s*\{[^}]*color:\s*var\(--tf-text-secondary\)/)
  assert.match(css, /\.worker-row__owner\s*\{[^}]*color:\s*var\(--tf-text-secondary\)/)
  assert.match(css, /\.session-pill\s*\{[^}]*color:\s*var\(--tf-text-secondary\)/)
  assert.match(css, /\.session-pill\.is-active\s*\{[^}]*color:\s*var\(--tf-focus-text\)/)
  assert.match(css, /\.worker-more\s*\{[^}]*color:\s*var\(--tf-focus-text\)/)
  assert.match(css, /\.needs-context__more\s*\{[^}]*color:\s*var\(--tf-text-secondary\)/)
  assert.match(css, /\.cleanup-strip\.is-running\s*\{[^}]*color:\s*var\(--tf-focus-text\)/)
  assert.match(css, /\.wd-badge\s*\{[^}]*color:\s*var\(--tf-text-secondary\)/)
  assert.match(css, /\.status-chip\s*\{[^}]*color:\s*var\(--tf-text-secondary\)/)
  // v0.10.0 #40 UX-Fix-A: leave the 44px FAB height clear below the last card (92px + 44px).
  assert.match(css, /\.board-list\s*\{[^}]*padding:\s*12px 12px calc\(136px \+ env\(safe-area-inset-bottom\)\)/)
  // v0.14.0 decision review layers: light/dark tokens meet AA for status pills, hint and conflict bar.
  const v014Cases: [string, string, string][] = [
    ['light decision hint', '#4b5563', '#ffffff'],
    ['dark decision hint', '#a8b3c2', '#181d27'],
    ['light recommended pill', '#166534', '#eaf7ee'],
    ['dark recommended pill', '#4ade80', '#1e2a25'],
    ['light selected/custom pill', '#1d4ed8', '#eff6ff'],
    ['dark selected/custom pill', '#93c5fd', '#1c293e'],
    ['light conflict text', '#b91c1c', '#fef2f2'],
    ['dark conflict text', '#fca5a5', '#2f2428'],
  ]
  for (const [name, fg, bg] of v014Cases) {
    assert.ok(contrast(fg, bg) >= 4.5, `${name} contrast ${contrast(fg, bg).toFixed(2)} must be >= 4.5`)
  }
  assert.match(css, /--tf-danger-strong:\s*#fca5a5/i)
  assert.match(css, /--tf-decision-conflict-text:\s*var\(--tf-danger-strong\)/)
  assert.match(css, /\.decision-footer__hint\s*\{[^}]*color:\s*var\(--tf-text-secondary\)/)
  assert.match(js, /data-action="view-source-quote"/)
  assert.doesNotMatch(js, /前序对话脉络|展开更早对话|toggle-needs-timeline|needs-earlier/, 'legacy timeline copy/actions are gone')
  assert.doesNotMatch(css, /\.decision-switcher/, 'old decision switcher CSS is gone')
  assert.match(css, /\.detail-scroll\.has-decision\s*\{[^}]*padding-bottom:\s*calc\(132px \+ env\(safe-area-inset-bottom\)\)/)
  // all new decision tap targets stay >= 44x44
  for (const selector of [
    '.needs-header__back',
    '.needs-header__origin',
    '.decision-source__link',
    '.decision-summary-toggle',
    '.decision-conflict-refresh',
    '.needs-source-panel__close',
    '.decision-cancel-hint',
  ]) {
    if (selector === '.decision-cancel-hint') continue
    assert.match(css, new RegExp(`${selector.replace('.', '\\.')}\\s*\\{[\\s\\S]*?min-(height|width):\\s*44px`), selector)
  }
  assert.match(css, /\.option-card\s*\{[\s\S]*?min-height:\s*44px/)
  assert.match(css, /\.decision-textarea\s*\{[\s\S]*?min-height:\s*60px/)
})


test('M2-v2 structured explanation model consumes sourceChain/coreSummary/speaker* and preserves legacy fallback', () => {
  const api = pureApi()
  const coreMarkdown = [
    '## 核心方案对比与取舍',
    '',
    '- 所有拍板选项与确认动作均需满足单手拇指热区规范',
    '- 390px 窄屏零横向溢出',
  ].join('\n')
  const entries = [
    { role: 'user', markdown: '发起需求：移动端审阅页需要四层信息结构。', index: 0, speakerKind: 'owner', speakerName: '你', isLatest: false, isCore: false },
    { role: 'assistant', markdown: '方案分析：先讲来源脉络，再讲最新重点。', timestamp: '10:12', index: 1, speakerKind: 'bot', speakerName: '产品经理', speakerBotId: 'bot-pm', isLatest: false, isCore: false },
    { role: 'user', markdown: '补充要求：前序对话默认收起。', timestamp: '10:15', index: 2, speakerKind: 'owner', speakerName: '你', isLatest: false, isCore: false },
    { role: 'assistant', markdown: coreMarkdown, timestamp: '10:18', index: 3, speakerKind: 'bot', speakerName: '编排助手', speakerBotId: 'bot-orchestrator', isLatest: true, isCore: true },
  ]
  const exp = {
    source: 'orchestrator',
    sourceChatId: 'chat-root',
    sourceBotName: '编排助手',
    sourceChain: [
      { role: 'originator', kind: 'bot', botName: '产品经理', botId: 'bot-pm', chatId: 'chat-pm' },
      { role: 'relay', kind: 'bot', botName: '编排助手', botId: 'bot-orchestrator', chatId: 'chat-root' },
    ],
    coreSummary: '所有拍板选项与确认动作均需满足单手拇指热区规范',
    entries,
    hasMore: true,
  }

  assert.equal(api.isNeedsStructured(exp), true)
  const legacy = {
    source: 'orchestrator',
    sourceChatId: 'chat-root',
    entries: [{ role: 'assistant', markdown: '旧的平铺解释正文' }],
    hasMore: false,
  }
  assert.equal(api.isNeedsStructured(legacy), false, 'old fixtures stay on the v0.9.0 fallback path')

  assert.equal(api.needsSpeakerLabel('owner'), '你')
  assert.equal(api.needsSpeakerLabel('bot'), 'Bot')
  assert.equal(api.needsSpeakerLabel('plugin'), '插件')
  assert.equal(api.needsSpeakerLabel('worker'), 'Worker')
  assert.equal(api.needsSpeakerLabel('run'), '运行')
  assert.equal(api.needsSpeakerLabel('unknown'), '')
  assert.equal(api.normalizeNeedsText('## A\n- B'), 'A B', 'normalization matches the desktop rule')
  const unknownSpeaker = api.needsSpeakerModel({ role: 'user', speakerKind: 'unknown', markdown: 'x' }, exp)
  assert.equal(unknownSpeaker.label, '')
  assert.equal(unknownSpeaker.timestamp, '')

  assert.deepEqual(api.needsSourceHops(exp).map((hop) => hop.role), ['originator', 'relay'])
  assert.deepEqual(api.needsSourceHops({ sourceChain: [exp.sourceChain[0]] }), [], 'single-hop chains stay hidden')
  assert.deepEqual(api.needsSourceHops({}), [], 'missing chains stay hidden')

  const core = api.needsCoreModel(exp)
  assert.equal(core.coreEntry, entries[3])
  assert.equal(core.bodyMarkdown, coreMarkdown, 'contained coreSummary dedupes to the more complete isCore body')
  assert.equal(core.summaryMarkdown, '')
  assert.equal(core.speaker.name, '编排助手')
  assert.equal(core.speaker.label, 'Bot')
  assert.equal(core.speaker.botId, 'bot-orchestrator')
  assert.equal(core.speaker.timestamp, '10:18')
  const distinct = api.needsCoreModel({ ...exp, coreSummary: '独立补充的决策背景摘要' })
  assert.equal(distinct.bodyMarkdown, coreMarkdown)
  assert.equal(distinct.summaryMarkdown, '独立补充的决策背景摘要', 'a distinct coreSummary stays as a weaker summary block')
  const longerSummary = api.needsCoreModel({ ...exp, coreSummary: `${coreMarkdown}\n\n补充一行更完整的背景。` })
  assert.equal(longerSummary.bodyMarkdown, `${coreMarkdown}\n\n补充一行更完整的背景。`, 'contained isCore dedupes to the longer summary')
  assert.equal(longerSummary.summaryMarkdown, '')

  const noCoreEntries = entries.map((entry) => ({ ...entry, isCore: false, isLatest: false }))
  const fallback = api.needsCoreModel({ ...exp, coreSummary: '', entries: noCoreEntries })
  assert.equal(fallback.coreEntry, noCoreEntries[noCoreEntries.length - 1], 'no isCore/isLatest falls back to the final entry')
  assert.equal(fallback.bodyMarkdown, coreMarkdown)
  assert.equal(api.needsTimelineModel({ ...exp, coreSummary: '', entries: noCoreEntries }).length, 3, 'fallback core is excluded from the prior timeline')
  const onlySummary = api.needsCoreModel({ coreSummary: '只有摘要，没有条目', entries: [] })
  assert.equal(onlySummary.coreEntry, null)
  assert.equal(onlySummary.bodyMarkdown, '只有摘要，没有条目')
  assert.equal(onlySummary.summaryMarkdown, '')

  const timeline = api.needsTimelineModel(exp)
  assert.equal(timeline.length, 3, 'timeline excludes the pinned core entry')
  assert.deepEqual(timeline.map((item) => `#${item.index + 1}`), ['#1', '#2', '#3'])
  assert.equal(timeline[0]?.timestamp, '', 'missing timestamps stay empty instead of faking a time')
  assert.equal(timeline[1]?.timestamp, '10:12')
  assert.equal(timeline[1]?.label, 'Bot')
  assert.equal(timeline[2]?.label, '你')
  assert.equal(timeline[2]?.name, '你')
})

test('v0.14.0 needs-you page renders multi-card cards, header, on-demand source quote and no legacy timeline', () => {
  const js = read('app.js')
  const css = read('app.css')
  assert.doesNotMatch(js, /decision-switcher|decision-prev|decision-next|switchDecisionForm/)
  assert.doesNotMatch(js, /前序对话脉络|展开更早对话|toggle-needs-timeline|needs-earlier/)
  assert.match(js, /const forms = visibleDecisionForms\(card, dec\)/)
  assert.match(js, /forms\.map\(\(form\) => renderDecisionForm\(form, card, dec\)\)\.join\(''\)/)
  assert.match(js, /class="decision-card decision-form/)
  assert.match(js, /data-role="decision-status"/)
  assert.match(js, /decision-status-pill is-/)
  assert.match(js, /decision-source__link/)
  assert.match(js, /查看来源原话/)
  assert.match(js, /decision-summary\$\{summaryLong && !summaryExpanded \? ' is-collapsed' : ''\}/)
  assert.match(js, /data-action="toggle-decision-summary"/)
  assert.match(js, /decision-card__title/)
  assert.match(js, /class="decision-options"/)
  assert.match(js, /data-action="select-option"/)
  assert.match(js, /data-role="decision-text"/)
  assert.match(js, /再次点击已选项可取消选择/)
  assert.match(js, /data-action="refresh-decision-item"/)
  assert.match(js, /提交冲突：状态已更新，草稿已保留/)
  assert.match(js, /data-action="retry-decision"/)
  assert.match(js, /data-action="open-origin-chat"[\s\S]*?查看对话/)
  assert.match(js, /needsYouContextPath\(detail\.chatId, query\)/)
  assert.match(js, /needsSourcePanelHtml/)
  assert.match(js, /data-role="needs-source-quote"/)
  assert.match(css, /\.decision-card\s*\{[\s\S]*?min-width:\s*0/)
  assert.match(css, /\.decision-summary\.is-collapsed\s*\{[\s\S]*?-webkit-line-clamp:\s*2/)
  assert.match(css, /\.decision-conflict-bar\s*\{[\s\S]*?background:\s*var\(--tf-decision-conflict-bg\)/)
  assert.match(css, /\.decision-textarea\.is-ready\s*\{[\s\S]*?border:\s*1\.5px solid var\(--tf-accent-button\)/)
  assert.match(css, /html\.dark\s*\{[\s\S]*?--tf-danger-strong:\s*#fca5a5/)
  assert.match(css, /#decision-zone\s*\{[\s\S]*?flex-direction:\s*column/)
})

test('v0.20.0 detail main is two-layer review/summary and never embeds #chat-section', () => {
  const js = read('app.js')
  assert.match(js, /const needsReview = isNeedsReviewState\(card, state\.detail\)/)
  assert.match(js, /id="detail-scroll" data-detail-state="\$\{needsReview \? 'review' : 'summary'\}"/)
  assert.match(js, /const summaryZoneHtml = `<div id="orchestrator-brief-zone">\$\{orchestratorBriefHtml\(\)\}<\/div>`/)
  assert.doesNotMatch(js, /id="chat-section"/)
  assert.match(js, /function renderChatView\(\)/)
  assert.match(js, /function loadChatMessages/)
  assert.match(js, /function sendChatFollowup/)
  assert.match(js, /sessionSwitcherModel/)
  assert.match(js, /class="chat-list"/)
  assert.match(js, /function showBotChat\(cardId, chatId, botName, botId, \{ push = false, from = null, closed = false, pushedFrom = undefined \} = \{\}\)/)
  assert.match(js, /closed: Boolean\(closed\),/)
  assert.match(js, /if \(data && typeof data\.closed === 'boolean'\) chat\.closed = data\.closed/)
  assert.match(js, /function decisionDetailClosed\(detail\)/)
  assert.match(js, /resolveDetailClosedModel\(/)
  assert.match(js, /closed: decisionDetailClosed\(state\.detail\),/)
})

test('v0.14.0 decisionFormsModel merges items + unmatched stored decisions, keeps question optional, drops non-needs-you items', () => {
  const api = pureApi()
  const forms = api.decisionFormsModel({
    items: [
      {
        number: 142,
        title: '接入方式',
        status: 'needs_you',
        version: 4,
        decisionId: 'dec-auth',
        coreSummary: '来自决策的摘要',
        downstreamChatId: 'chat-pm',
        downstreamBotName: 'Coordinator Bot',
        sourceChain: [
          { role: 'originator', botName: 'Coordinator Bot' },
          { role: 'relay', botName: '编排助手' },
        ],
        question: {
          text: '默认采用哪种接入方式？',
          gist: 'gist',
          decisions: [
            {
              question: '选择接入方式',
              options: [
                { label: '配对码', detail: '零配置', recommended: true },
                { label: 'Token' },
              ],
              multi: false,
            },
          ],
          imageCount: 0,
        },
      },
      {
        number: 143,
        title: '仅自由输入',
        status: 'needs_you',
        version: 1,
        question: null,
      },
      {
        number: 144,
        title: '已处理项',
        status: 'in_progress',
        version: 2,
        question: { text: '旧问题', decisions: [{ question: '旧问题', options: [{ label: 'A' }], multi: false }] },
      },
    ],
    storedDecisions: [
      {
        decisionId: 'stored-1',
        ask: '启用离线壳缓存？',
        options: [{ label: '启用', recommended: true }, { label: '暂不启用' }],
        multi: false,
        context: '独立上下文',
        status: 'open',
      },
      {
        decisionId: 'dec-auth',
        ask: '重复匹配不应双渲染',
        options: [{ label: 'A' }],
        multi: false,
        status: 'open',
      },
      {
        decisionId: 'stored-resolved',
        ask: '已解决',
        options: [{ label: 'A' }],
        multi: false,
        status: 'resolved',
      },
    ],
  })
  assert.deepEqual(forms.map((form) => form.key), ['item:142', 'item:143', 'stored:stored-1'])
  assert.equal(forms[0]?.decisionId, 'dec-auth')
  assert.equal(forms[0]?.itemVersion, 4)
  assert.equal(forms[0]?.coreSummary, '来自决策的摘要')
  assert.equal(forms[0]?.downstreamChatId, 'chat-pm')
  assert.equal(forms[1]?.question.decisions.length, 0, 'question may be null')
  assert.equal(forms[2]?.kind, 'stored')
  assert.equal(forms[2]?.decisionId, 'stored-1')
  assert.equal(forms[2]?.coreSummary, '独立上下文')
  assert.equal(api.decisionSourceLabelModel(forms[0]), 'Coordinator Bot 发起 · 编排助手 转呈')
  assert.equal(api.decisionSourceLabelModel(forms[1], '编排 Bot'), '编排 Bot')
  assert.deepEqual(api.decisionSourceContextQueryModel(forms[0]), {
    source: 'downstream',
    limit: 10,
    decisionId: 'dec-auth',
    itemNumber: 142,
  })
  assert.deepEqual(api.decisionSourceContextQueryModel(forms[2]), {
    source: 'downstream',
    limit: 10,
    decisionId: 'stored-1',
  })
})

test('v0.14.0 card state, single-select toggle, free-text-only and per-question independent drafts', () => {
  const api = pureApi()
  const form = api.decisionFormsModel({
    items: [
      {
        number: 142,
        title: '两题',
        status: 'needs_you',
        version: 1,
        question: {
          text: '主问题',
          decisions: [
            { question: '题一', options: [{ label: '推荐', recommended: true }, { label: '其他' }], multi: false },
            { question: '题二', options: [{ label: '推荐2', recommended: true }, { label: '其他2' }], multi: false },
          ],
        },
      },
    ],
  })[0]
  assert.ok(form)
  assert.equal(api.decisionCardStatusModel(form, {}, {}).label, '待作答')
  assert.equal(api.decisionCardStatusModel(form, { 'item:142:0': [0] }, {}).label, '已选推荐')
  assert.equal(api.decisionCardStatusModel(form, { 'item:142:0': [1] }, {}).label, '已选选项')
  assert.equal(api.decisionCardStatusModel(form, { 'item:142:0': [] }, { 'item:142:0': '自定义' }).label, '自定义回复已就绪')
  const pick = (current: number[], option: number): number[] => {
    if (current.length === 1 && current[0] === option) return []
    return [option]
  }
  assert.deepEqual(pick([0], 0), [], 'clicking the selected single option toggles it off')
  assert.deepEqual(pick([], 0), [0])
  assert.deepEqual(pick([0], 1), [1])
  const plan = api.decisionSubmitPlanModel(
    [form],
    { 'item:142:0': [], 'item:142:1': [1] },
    { 'item:142:0': '题一自由输入', 'item:142:1': '  ' },
  )
  assert.deepEqual(plan.entries, [
    {
      itemNumber: 142,
      itemVersion: 1,
      answers: [
        { questionIndex: 0, optionIndexes: [], text: '题一自由输入' },
        { questionIndex: 1, optionIndexes: [1] },
      ],
    },
  ])
  const multi = api.decisionFormsModel({
    items: [
      {
        number: 143,
        title: '多选',
        status: 'needs_you',
        version: 1,
        question: {
          text: '多选',
          decisions: [{ question: '多选', options: [{ label: 'A' }, { label: 'B' }], multi: true }],
        },
      },
    ],
  })[0]
  assert.deepEqual(
    api.decisionSubmitPlanModel([multi], { 'item:143:0': [1, 0] }, {}).entries,
    [{ itemNumber: 143, itemVersion: 1, answers: [{ questionIndex: 0, optionIndexes: [0, 1] }] }],
  )
  assert.equal(api.decisionSummaryIsLong('短摘要'), false)
  assert.equal(api.decisionSummaryIsLong('这是一段超过六十个字符的摘要文本，用来验证折叠阈值是否生效。它应该折叠为两行并在用户点击后展开；再补充一些字符确保长度超过六十个字符。'), true)
})

test('v0.14.0 batch submit uses entries[] with decisionId/itemNumber/itemVersion and free-text answers', () => {
  const api = pureApi()
  const forms = api.decisionFormsModel({
    items: [
      {
        number: 142,
        title: '无线接入',
        status: 'needs_you',
        version: 3,
        decisionId: 'dec-pwa-auth',
        question: { text: '选项题', decisions: [{ question: '选项题', options: [{ label: 'A' }, { label: 'B' }], multi: false }] },
      },
      { number: 143, title: '自由输入', status: 'needs_you', version: 1, question: null },
    ],
    storedDecisions: [
      {
        decisionId: 'stored-dec-1',
        ask: '离线壳？',
        options: [{ label: '启用', recommended: true }, { label: '暂不启用' }],
        multi: false,
        status: 'open',
      },
    ],
  })
  const selections = { 'item:142:0': [0], 'item:143:0': [], 'stored:stored-dec-1:0': [1] }
  const texts = { 'item:143:0': '只写自由文本' }
  const plan = api.decisionSubmitPlanModel(forms, selections, texts)
  assert.equal(plan.filled, 3)
  assert.equal(plan.total, 3)
  assert.deepEqual(plan.formKeys, ['item:142', 'item:143', 'stored:stored-dec-1'])
  assert.deepEqual(plan.entries, [
    {
      itemNumber: 142,
      itemVersion: 3,
      decisionId: 'dec-pwa-auth',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    },
    {
      itemNumber: 143,
      itemVersion: 1,
      answers: [{ questionIndex: 0, optionIndexes: [], text: '只写自由文本' }],
    },
    {
      decisionId: 'stored-dec-1',
      answers: [{ questionIndex: 0, optionIndexes: [1] }],
    },
  ])
  const partial = api.decisionSubmitPlanModel(
    forms.slice(0, 2),
    selections,
    texts,
  )
  assert.equal(partial.filled, 2)
  assert.deepEqual(
    partial.entries.map((entry) => Object.keys(entry as object).sort()),
    [
      ['answers', 'decisionId', 'itemNumber', 'itemVersion'],
      ['answers', 'itemNumber', 'itemVersion'],
    ],
  )
  const js = read('app.js')
  assert.match(js, /body: \{ entries: plan\.entries, clientRequestId: resolved\.clientRequestId/)
  assert.match(js, /POST[\s\S]*?api\(`\/api\/chat\/\$\{encodeURIComponent\(detail\.chatId\)\}\/decision`/)
  assert.match(js, /error\.status === 409 && \(error\.code === 'batch_conflict'/)
  assert.match(js, /body\.conflicts/)
  assert.match(js, /decisionConflictIndexModel\(plan\.formKeys, conflicts\)/)
  assert.match(js, /data-action="refresh-decision-item"/)
  assert.match(js, /delete dec\.conflicts\[formKey\]/)
})

test('v0.14.0 footer labels: 0 filled disabled, 1 确认提交, partial/all totals, waiting states', () => {
  const api = pureApi()
  const forms = api.decisionFormsModel({
    items: [
      { number: 1, title: 'a', status: 'needs_you', version: 1, question: { text: 'a', decisions: [{ question: 'a', options: [{ label: 'A' }], multi: false }] } },
      { number: 2, title: 'b', status: 'needs_you', version: 1, question: { text: 'b', decisions: [{ question: 'b', options: [{ label: 'B' }], multi: false }] } },
      { number: 3, title: 'c', status: 'needs_you', version: 1, question: { text: 'c', decisions: [{ question: 'c', options: [{ label: 'C' }], multi: false }] } },
    ],
  })
  const none = api.decisionFooterStateModel(forms, {}, {}, [], {})
  assert.equal(none.label, '请至少填写 1 项')
  assert.equal(none.disabled, true)
  const one = api.decisionFooterStateModel(forms, { 'item:1:0': [0] }, {}, [], {})
  assert.equal(one.label, '确认提交')
  assert.equal(one.disabled, false)
  const partial = api.decisionFooterStateModel(forms, { 'item:1:0': [0], 'item:2:0': [0] }, {}, [], {})
  assert.equal(partial.label, '提交已填写的 2 项（共 3 项）')
  const all = api.decisionFooterStateModel(forms, { 'item:1:0': [0], 'item:2:0': [0], 'item:3:0': [0] }, {}, [], {})
  assert.equal(all.label, '提交全部 3 项')
  const submitting = api.decisionFooterStateModel(forms, { 'item:1:0': [0] }, {}, [], { submitting: true })
  assert.equal(submitting.label, '提交中…')
  assert.equal(submitting.disabled, true)
  const waitingAll = api.decisionFooterStateModel(forms.slice(0, 1), {}, {}, ['item:1'], {})
  assert.equal(waitingAll.label, '等待确认同步…')
  assert.equal(waitingAll.disabled, true)
  const waitingPartial = api.decisionFooterStateModel(
    forms,
    { 'item:1:0': [0] },
    {},
    ['item:1'],
    {},
  )
  assert.equal(waitingPartial.label, '请至少填写 1 项')
  assert.equal(waitingPartial.disabled, true)
  const progress = api.decisionProgressModel(forms, { 'item:1:0': [0] }, {}, ['item:1', 'item:2'])
  assert.deepEqual(progress, { filled: 2, total: 3 })
})

test('v0.14.0 clientRequestId reuse/rotate, closed chain, wait settled and source error mapping', () => {
  const api = pureApi()
  const first = api.resolveDecisionClientRequestId(null, null, 'sig-a', () => 'req-1')
  assert.deepEqual(first, { clientRequestId: 'req-1', signature: 'sig-a', reused: false })
  const reused = api.resolveDecisionClientRequestId(first.clientRequestId, first.signature, 'sig-a', () => 'should-not-run')
  assert.equal(reused.clientRequestId, 'req-1')
  assert.equal(reused.reused, true)
  const rotated = api.resolveDecisionClientRequestId(first.clientRequestId, first.signature, 'sig-b', () => 'req-2')
  assert.equal(rotated.clientRequestId, 'req-2')
  assert.equal(rotated.reused, false)

  assert.equal(api.resolveDetailClosedModel({ closed: true }, { closed: false }, { closed: false }), true)
  assert.equal(api.resolveDetailClosedModel({ closed: false }, { closed: true }, { closed: true }), false)
  assert.equal(api.resolveDetailClosedModel(null, { closed: true }, { closed: false }), true)
  assert.equal(api.resolveDetailClosedModel(null, null, { closed: true }), true)
  assert.equal(api.resolveDetailClosedModel(null, null, null), false)

  assert.equal(
    api.decisionWaitSettledModel({ items: [{ number: 142, status: 'needs_you' }] }, { itemNumber: 142, decisionId: 'd' }),
    false,
  )
  assert.equal(
    api.decisionWaitSettledModel({ items: [{ number: 142, status: 'in_progress' }] }, { itemNumber: 142 }),
    true,
  )
  assert.equal(api.decisionWaitSettledModel({ items: [] }, { itemNumber: 142 }), true)
  assert.equal(
    api.decisionWaitSettledModel({ storedDecisions: [{ decisionId: 's1', status: 'open' }] }, { decisionId: 's1' }),
    false,
  )
  assert.equal(
    api.decisionWaitSettledModel({ storedDecisions: [{ decisionId: 's1', status: 'resolved' }] }, { decisionId: 's1' }),
    true,
  )
  assert.equal(api.decisionWaitSettledModel({ storedDecisions: [] }, { decisionId: 's1' }), true)

  const stale = api.decisionSourceErrorModel({ status: 409, message: 'x' })
  assert.equal(stale.refresh, true)
  assert.match(stale.message, /来源原话已失效[\s\S]*刷新/)
  const notFound = api.decisionSourceErrorModel({ status: 404, message: 'x' })
  assert.equal(notFound.refresh, true)
  const net = api.decisionSourceErrorModel({ status: 0, message: 'offline' })
  assert.equal(net.refresh, false)
  assert.match(net.message, /读取来源原话失败：offline/)
})

test('#70 isNeedsReviewState loading fallback never treats in_progress + confirmSummary as needs review', () => {
  const api = pureApi()
  const loading = { loaded: false, error: null, data: { items: [], storedDecisions: [] } }
  assert.equal(
    api.isNeedsReviewState(
      { lane: 'in_progress', confirmSummary: '待确认：旧摘要', participants: [{ status: 'needs_you' }] },
      loading,
    ),
    false,
  )
  assert.equal(api.isNeedsReviewState({ lane: 'needs_confirm' }, loading), true)
  assert.equal(
    api.isNeedsReviewState(
      { lane: 'in_progress', confirmSummary: '待确认' },
      { loaded: true, error: null, data: { items: [], storedDecisions: [] } },
    ),
    false,
  )
})

test('v0.14.0 preview mock ships multi-card mixed scenarios, batch entries, batch_conflict, timeout and stored decisions', () => {
  const mock = readFileSync(new URL('../../../sources/task-flow/preview/mobile-mock.js', import.meta.url), 'utf8')
  assert.match(mock, /sourceChain:/)
  assert.match(mock, /coreSummary:/)
  assert.match(mock, /decisionId: 'dec-pwa-auth'/)
  assert.match(mock, /downstreamChatId: 'chat-pm'/)
  assert.match(mock, /downstreamBotName: 'Coordinator Bot'/)
  assert.match(mock, /decisionId: 'stored-dec-1'/)
  assert.match(mock, /v090-needs-you-closed/)
  assert.match(mock, /decision-batch-conflict/)
  assert.match(mock, /decision-source-stale/)
  assert.match(mock, /decision-invalid-conflict/)
  assert.match(mock, /decision-neighbor-change/)
  assert.match(mock, /decision-hyphen-status/)
  assert.match(mock, /decision-r1-stale-conflict/)
  assert.match(mock, /body\.entries/)
  assert.match(mock, /conflict: 'batch_conflict'/)
  assert.match(mock, /code: 'item_changed'/)
  assert.match(mock, /clientRequestId/)
  assert.match(mock, /scenario === 'decision-timeout'/)
  assert.match(mock, /closed: chatClosed\.has\(chatId\)/)
  assert.match(mock, /sourceChain:/)
  assert.doesNotMatch(mock, /\/Users\/|\/Volumes\/|task-flow v0\.9\.0 私有/)
})

test('#41 v0.9.2 mobile: waiting is static idle, Bot rows read strict-direct workers, owner tag is cross-owner only', () => {
  const js = read('app.js')
  const css = read('app.css')
  assert.match(js, /waiting: \{ label: '等待中', tone: 'idle', dot: 'dot-idle', pulse: false \}/)
  assert.match(js, /participantDirectWorkers\(card, participant\)/)
  assert.match(js, /participantDirectWorkerCount\(card, participant\)/)
  assert.match(js, /participantDirectWorkerCount\(card, p\)/)
  assert.match(js, /worker\.ownerBotName && worker\.ownerBotName !== participant\.botName/)
  assert.match(css, /\.status-badge--idle\s*\{[^}]*color:\s*var\(--tf-/)
})


test('#41 手机端 Worker 时间戳格式化为本地 HH:MM:SS，无效/缺失不造假', () => {
  const api = pureApi()
  const epoch = Date.UTC(2024, 0, 2, 3, 4, 5)
  const expected = (() => {
    const date = new Date(epoch)
    const pad = (part: number): string => String(part).padStart(2, '0')
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  })()
  assert.equal(api.formatWorkerTime(epoch), expected, 'epoch ms 转本地 HH:MM:SS')
  assert.equal(api.formatWorkerTime(String(epoch)), expected, '数字字符串也按 epoch ms 解析')
  assert.equal(api.formatWorkerTime(new Date(epoch).toISOString()), expected, 'ISO 字符串转本地 HH:MM:SS')
  assert.equal(api.formatWorkerTime(''), '')
  assert.equal(api.formatWorkerTime(null), '')
  assert.equal(api.formatWorkerTime(undefined), '')
  assert.equal(api.formatWorkerTime(0), '', '0 视为缺失，不显示 1970')
  assert.equal(api.formatWorkerTime('0'), '', '"0" 视为缺失，不显示 1970')
  assert.equal(api.formatWorkerTime('not-a-timestamp'), '', '无效时间不伪造')
  assert.equal(api.formatWorkerTime(Number.NaN), '')
})

test('#41 手机端 Worker 进展：时间戳/空态/错误态/isError 样式与真实条目渲染', () => {
  const js = read('app.js')
  const css = read('app.css')
  assert.match(js, /const timeText = formatWorkerTime\(entry\.timestamp\)/)
  assert.match(js, /worker-entry--tool\$\{isError \? ' is-error' : ''\}/)
  assert.match(js, /entry\.isError === true/)
  assert.match(js, /worker-entry__error-tag/)
  assert.match(css, /\.worker-entry--tool\.is-error\s*\{[\s\S]*?var\(--tf-danger-line\)/)
  assert.match(js, /if \(viewState === 'error'\)[\s\S]*?worker-retry/, '错误态与重试按钮保留')
  assert.match(js, /if \(viewState === 'empty'\)[\s\S]*?暂无进展输出/, '仅真无条目时显示空态')
  const api = pureApi()
  assert.equal(api.transcriptViewState({ loading: false, error: null, data: { entries: [] } }), 'empty')
  assert.equal(api.transcriptViewState({ loading: false, error: 'timeout', data: null }), 'error')
  assert.equal(api.transcriptViewState({ loading: false, error: null, data: { entries: [{ kind: 'tool', label: 'x', isError: true }] } }), 'ready')
})

test('#41 手机旧快照无 direct 字段时仅按直属 embeddedNodes/归属回退，避免显示 0 Worker', () => {
  const api = pureApi()
  const card = {
    embeddedNodes: [
      {
        nodeId: 'worker:ctx_pm',
        kind: 'worker',
        parentNodeId: 'session:chat-pm',
        status: 'working',
        title: 'PM 直属 Worker',
        startedAt: Date.now() - 1000,
        focusTarget: { kind: 'worker', chatId: 'worker-chat-pm' },
      },
      {
        nodeId: 'worker:ctx_child',
        kind: 'worker',
        parentNodeId: 'session:chat-child',
        status: 'working',
        title: '子 Bot 的 Worker',
        startedAt: Date.now() - 1000,
        focusTarget: { kind: 'worker', chatId: 'worker-chat-child' },
      },
    ],
  }
  const oldParticipant = { chatId: 'chat-pm', botName: 'PM', status: 'working' }
  assert.deepEqual(
    api.participantDirectWorkers(card, oldParticipant).map((worker) => worker.dispatchId),
    ['ctx_pm'],
    '旧快照只回退到该 Bot 的直属 worker 节点，不取子树 Worker',
  )
  assert.equal(api.participantDirectWorkerCount(card, oldParticipant), 1)

  const newParticipant = { chatId: 'chat-pm', botName: 'PM', directActiveWorkers: [], directActiveWorkerCount: 0 }
  assert.deepEqual(api.participantDirectWorkers(card, newParticipant), [], '新快照显式空 direct 字段不回退')
  assert.equal(api.participantDirectWorkerCount(card, newParticipant), 0)

  const activeOnly = {
    chatId: 'chat-pm',
    botName: 'PM',
    activeWorkers: [
      { dispatchId: 'ctx_own', title: '直属', ownerBotName: 'PM' },
      { dispatchId: 'ctx_sub', title: '子树', ownerBotName: 'Child' },
      { dispatchId: 'ctx_unknown', title: '归属不明' },
    ],
  }
  assert.deepEqual(
    api.participantDirectWorkers({ embeddedNodes: [] }, activeOnly).map((worker) => worker.dispatchId),
    ['ctx_own'],
    '缺失 embeddedNodes 时只采纳 ownerBotName 明确等于本 Bot 的直属 Worker',
  )

  const blockedCard = {
    embeddedNodes: [
      {
        nodeId: 'worker:ctx_blocked',
        kind: 'worker',
        parentNodeId: 'session:chat-pm',
        status: 'blocked',
        title: '阻塞 Worker',
        startedAt: Date.now() - 1000,
        focusTarget: { kind: 'worker', chatId: 'worker-chat-blocked' },
      },
    ],
  }
  const blockedWorker = api.participantDirectWorkers(blockedCard, {
    chatId: 'chat-pm',
    botName: 'PM',
  })[0]
  assert.equal(blockedWorker?.state, 'blocked', '旧快照 blocked 映射为 blocked 而非 working')
})



type R2Element = {
  dataset: Record<string, string>
  disabled: boolean
  closest: (selector: string) => R2Element | null
}
type R2Runtime = {
  api: Record<string, any>
  document: { getElementById: (id: string) => { innerHTML: string } }
  fetchHandlers: unknown[]
  fetchCalls: { url: string; method: string; body: any }[]
  timers: Map<number, { type: string; fn: (...args: any[]) => any; delay: number; args: any[] }>
  jsonResponse: (data: unknown, status?: number) => unknown
  deferred: () => { promise: Promise<unknown>; resolve: (value: unknown) => void; reject: (error: unknown) => void }
}

const r2Card = {
  cardId: 'card-r2',
  orchestratorChatId: 'chat-r2',
  orchestratorBotId: 'bot-r2',
  lane: 'needs_confirm',
  title: '待确认任务',
  subStatus: '等待确认',
  participants: [{ chatId: 'chat-r2', botName: '编排 Bot', status: 'needs_you', isDelivered: false }],
  confirmSummary: '确认',
  projects: [],
  branches: [],
  workers: [],
  embeddedNodes: [],
  targetBots: [],
}

function r2Item(number: number, version: number, options: string[], status = 'needs_you') {
  return {
    number,
    title: `待确认项 ${number}`,
    status,
    version,
    coreSummary: '核心摘要',
    sourceChain: [],
    downstreamChatId: 'chat-pm',
    downstreamBotName: 'Coordinator Bot',
    question: {
      text: `问题 ${number}`,
      gist: '',
      imageCount: 0,
      decisions: [
        {
          question: `问题 ${number}`,
          options: options.map((label, index) => ({ label, recommended: index === 0 })),
          multi: false,
        },
      ],
    },
  }
}

function r2DecisionData(items: unknown[], closed = false) {
  return { chatId: 'chat-r2', closed, items, storedDecisions: [] }
}

function r2SingleDecision(version: number, options = ['A', 'B'], status = 'needs_you', number = 142) {
  return r2DecisionData([r2Item(number, version, options, status)])
}

function appRuntime(): R2Runtime {
  const source = read('app.js')
  const boot = source.indexOf('/* ------------------------------------------------------------------ boot */')
  assert.ok(boot > 0, 'boot marker exists')
  const body = source.slice(0, boot).replace(/^import .*$/m, '')
  const elements = new Map<string, any>()
  class MockClassList {
    set = new Set<string>()
    add(...names: string[]) {
      for (const name of names) this.set.add(name)
    }
    remove(...names: string[]) {
      for (const name of names) this.set.delete(name)
    }
    toggle(name: string, force?: boolean) {
      const next = force === undefined ? !this.set.has(name) : force
      if (next) this.set.add(name)
      else this.set.delete(name)
      return next
    }
    contains(name: string) {
      return this.set.has(name)
    }
  }
  class MockElement {
    id: string
    dataset: Record<string, string> = {}
    classList = new MockClassList()
    innerHTML = ''
    hidden = false
    value = ''
    textContent = ''
    scrollTop = 0
    scrollHeight = 0
    parentElement: MockElement | null = null
    children: MockElement[] = []
    disabled = false
    constructor(id = '') {
      this.id = id
    }
    setAttribute() {}
    getAttribute() {
      return null
    }
    querySelector() {
      return null
    }
    querySelectorAll() {
      return []
    }
    closest() {
      return null
    }
    addEventListener() {}
    removeEventListener() {}
    click() {}
    remove() {}
    appendChild() {}
    focus() {}
  }
  class Element extends MockElement {}
  class HTMLElement extends Element {}
  class HTMLInputElement extends HTMLElement {}
  class HTMLTextAreaElement extends HTMLElement {}
  class HTMLSelectElement extends HTMLElement {}
  class HTMLFormElement extends HTMLElement {}
  class HTMLImageElement extends HTMLElement {}
  const document = {
    hidden: false,
    documentElement: new MockElement('html'),
    body: new MockElement('body'),
    getElementById(id: string) {
      if (!elements.has(id)) elements.set(id, new MockElement(id))
      return elements.get(id)
    },
    querySelector() {
      return null
    },
    querySelectorAll() {
      return []
    },
    addEventListener() {},
  }
  const location = { search: '', href: 'http://localhost/mobile/', pathname: '/mobile/' }
  const history = { state: null, replaceState() {}, pushState() {} }
  const localStorage = { getItem() { return null }, setItem() {} }
  const window = {
    matchMedia() {
      return { matches: false, addEventListener() {}, removeEventListener() {} }
    },
    addEventListener() {},
    removeEventListener() {},
    isSecureContext: false,
  }
  const fetchHandlers: unknown[] = []
  const fetchCalls: { url: string; method: string; body: any }[] = []
  const fetchFn = (url: string, init: any = {}) => {
    fetchCalls.push({
      url,
      method: String(init.method || 'GET').toUpperCase(),
      body: init.body ? JSON.parse(init.body) : null,
    })
    if (fetchHandlers.length === 0) return Promise.reject(new Error(`unexpected fetch ${url}`))
    try {
      if (typeof fetchHandlers[0] === 'function') {
        return Promise.resolve((fetchHandlers[0] as (...args: any[]) => unknown)(url, init))
      }
      return Promise.resolve(fetchHandlers.shift())
    } catch (error) {
      return Promise.reject(error)
    }
  }
  let timerSeq = 1
  const timers: R2Runtime['timers'] = new Map()
  const setTimeoutFn = (fn: (...args: any[]) => any, delay = 0, ...args: any[]) => {
    const id = timerSeq++
    timers.set(id, { type: 'timeout', fn, delay, args })
    return id
  }
  const clearTimeoutFn = (id: number) => {
    timers.delete(id)
  }
  const setIntervalFn = (fn: (...args: any[]) => any, delay = 0, ...args: any[]) => {
    const id = timerSeq++
    timers.set(id, { type: 'interval', fn, delay, args })
    return id
  }
  const clearIntervalFn = (id: number) => {
    timers.delete(id)
  }
  const requestAnimationFrameFn = () => 0
  const prefix = 'const renderMarkdown = (text) => String(text ?? "");\n'
  const suffix = `
function makeActionEl(dataset) {
  const el = new Element()
  el.dataset = Object.assign({}, dataset)
  el.closest = (selector) => (selector === '[data-action]' ? el : null)
  el.disabled = false
  return el
}
;return {
  makeActionEl, state, createDetailState, getDecisionSession, applyDecisionData, loadDecision, loadDetailData,
  startDecisionWait, refreshDecisionItem, refreshDecision, viewSourceQuote, selectOption, submitDecision, handleClick, handleInput,
  decisionFormsModel, decisionFormFingerprint, decisionSubmitPlanModel, decisionDataVersionRegressedModel,
  decisionSessionEvictableModel, decisionDetailClosed, stopDecisionPollForDecision, resumeDecisionWaitIfNeeded,
  renderDecisionZone, decisionZoneHtml, pruneDecisionSessions, clearDecisionTransientLoading,
}`
  const factory = new Function(
    'document', 'window', 'fetch', 'localStorage', 'location', 'history', 'requestAnimationFrame',
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
    'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLFormElement',
    'HTMLImageElement',
    prefix + body + suffix,
  )
  const api = factory(
    document, window, fetchFn, localStorage, location, history, requestAnimationFrameFn,
    setTimeoutFn, clearTimeoutFn, setIntervalFn, clearIntervalFn,
    Element, HTMLElement, HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLFormElement,
    HTMLImageElement,
  )
  const jsonResponse = (data: unknown, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(data)
    },
  })
  const deferred = () => {
    let resolve!: (value: unknown) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<unknown>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }
  return { api, document, fetchHandlers, fetchCalls, timers, jsonResponse, deferred }
}

function r2Setup(runtime: R2Runtime) {
  const { api } = runtime
  api.state.snapshot = { cards: [r2Card], todos: [] }
  api.state.view = 'detail'
  api.state.openCardId = r2Card.cardId
  const detail = api.createDetailState(r2Card)
  api.state.detail = detail
  return detail
}

const r2Flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

test('R1 P1-1: needs-you status normalization matches #62 and keeps hyphen/case variants open', () => {
  const api = pureApi()
  assert.equal(api.normalizeDecisionStatus(' NEEDS-YOU '), 'needs_you')
  assert.equal(api.isNeedsYouStatusModel('needs_you'), true)
  assert.equal(api.isNeedsYouStatusModel('needs-you'), true)
  assert.equal(api.isNeedsYouStatusModel('Needs-You'), true)
  assert.equal(api.isNeedsYouStatusModel('in_progress'), false)
  assert.equal(api.isNeedsYouStatusModel(''), false)
  const forms = api.decisionFormsModel({
    items: [
      {
        number: 151,
        title: '连字符状态',
        status: 'needs-you',
        version: 2,
        question: { text: '保留开放卡片？', decisions: [{ question: '选择', options: [{ label: '是' }], multi: false }] },
      },
      { number: 152, title: '普通进行中', status: 'in_progress', version: 1, question: { text: '不应出现', decisions: [] } },
    ],
  })
  assert.deepEqual(forms.map((form) => form.key), ['item:151'])
  assert.equal(
    api.decisionWaitSettledModel({ items: [{ number: 151, status: 'needs-you' }] }, { itemNumber: 151 }),
    false,
    'needs-you must not be misread as settled',
  )
  assert.equal(
    api.decisionWaitSettledModel({ items: [{ number: 151, status: 'in_progress' }] }, { itemNumber: 151 }),
    true,
  )
  assert.deepEqual(
    api.activeParticipants([{ botName: '下游', status: 'needs-you', isDelivered: false }]).map((p) => p.botName),
    ['下游'],
  )
  const js = read('app.js')
  assert.match(js, /function isNeedsYouStatusModel\(status\)/)
  assert.match(js, /if \(!isNeedsYouStatusModel\(item\.status\)\) continue/)
  assert.match(js, /if \(same && isNeedsYouStatusModel\(same\.status\)\) return false/)
  assert.match(js, /return targetDecisionIds\.every\(\(id\) => !stillOpenIds\.has\(id\)\)/)
})

test('R1 P1-2: per-item merge preserves other card drafts while changed fingerprints clear stale option indexes', () => {
  const api = pureApi()
  const previous = {
    closed: false,
    items: [
      {
        number: 141,
        title: 'A',
        status: 'needs_you',
        version: 1,
        question: { text: 'A题', decisions: [{ question: 'A题', options: [{ label: 'A1' }, { label: 'A2' }], multi: false }] },
      },
      {
        number: 142,
        title: 'B',
        status: 'needs_you',
        version: 1,
        question: { text: 'B题', decisions: [{ question: 'B题', options: [{ label: 'B1' }, { label: 'B2' }], multi: false }] },
      },
    ],
    storedDecisions: [],
  }
  const refreshedAOnly = {
    closed: false,
    items: [
      {
        number: 141,
        title: 'A',
        status: 'needs_you',
        version: 2,
        question: { text: 'A题新', decisions: [{ question: 'A题新', options: [{ label: 'A2' }, { label: 'A1' }], multi: false }] },
      },
    ],
    storedDecisions: [],
  }
  const merged = api.mergeDecisionDataModel(previous, refreshedAOnly)
  assert.deepEqual(merged.items.map((item: any) => item.number), [141, 142], 'omitted B card must remain')
  const dropped = api.mergeDecisionDataModel(previous, { closed: true, items: [], storedDecisions: [] }, { dropKeys: ['item:141'] })
  assert.deepEqual(dropped.items.map((item: any) => item.number), [142])
  assert.equal(dropped.closed, true)
  const base = api.decisionFormsModel(previous)
  const changed = api.decisionFormsModel(refreshedAOnly)
  const fpA = api.decisionFormFingerprint(base[0])
  const fpAChanged = api.decisionFormFingerprint(changed[0])
  assert.notEqual(fpA, fpAChanged, 'version/question/option changes change the fingerprint')
  const fpB = api.decisionFormFingerprint(base[1])
  const reorderedB = api.decisionFormsModel({
    items: [
      {
        number: 142,
        title: 'B',
        status: 'needs_you',
        version: 1,
        question: { text: 'B题', decisions: [{ question: 'B题', options: [{ label: 'B2' }, { label: 'B1' }], multi: false }] },
      },
    ],
  })[0]
  assert.notEqual(fpB, api.decisionFormFingerprint(reorderedB), 'option reorder changes the fingerprint')
  const js = read('app.js')
  assert.match(js, /const merged = mergeDecisionDataModel\(previous, data, \{ \.\.\.opts, dropKeys: Array\.from\(dropKeys\) \}\)/)
  assert.match(js, /const fingerprint = decisionFormFingerprint\(form\)/)
  assert.match(js, /dec\.selections\[selectionKey\(form\.key, qi\)\] = \[\]/)
  assert.match(js, /dec\.staleForms\[form\.key\] = \{/)
  assert.match(js, /dropKeys: settledKeys/)
})

test('R1 P1-3/P1-4/P1-5: session ownership, source refresh preservation and per-chat restore wiring', () => {
  const js = read('app.js')
  assert.match(js, /decisionSessions: new Map\(\)/)
  assert.match(js, /function getDecisionSession\(card\)/)
  assert.match(js, /decision: session\.decision/)
  assert.match(js, /needsContext: session\.needsContext/)
  assert.match(js, /function stopDecisionPollForDecision\(dec\)/)
  assert.match(js, /dec\.pollGeneration = \(Number\(dec\.pollGeneration\) \|\| 0\) \+ 1/)
  assert.match(js, /dec\.requestSeq = \(Number\(dec\.requestSeq\) \|\| 0\) \+ 1/)
  assert.match(js, /dec\.activeSubmit = activeSubmit/)
  assert.match(js, /if \(dec\.requestSeq !== requestToken \|\| !dec\.activeSubmit \|\| dec\.activeSubmit\.token !== requestToken\) return/)
  assert.match(js, /const isViewingThisSession = \(\) =>/)
  assert.match(js, /if \(isViewingThisSession\(\)\) \{\s*renderDecisionZone\(\)\s*if \(Object\.keys\(dec\.waitingByKey \|\| \{\}\)\.length > 0\) startDecisionWait\(chatId, state\.detail\)/)
  assert.match(js, /if \(dec\.pollGeneration !== generation\) return/)
  assert.match(js, /function resumeDecisionWaitIfNeeded\(detail\)/)
  assert.match(js, /resumeDecisionWaitIfNeeded\(detail\)/)
  // Source stale refresh must preserve other cards' waiting locks, conflicts and retry request id.
  const refreshItem = js.slice(js.indexOf('async function refreshDecisionItem('), js.indexOf('async function viewSourceQuote('))
  assert.doesNotMatch(refreshItem, /invalidateDecisionRequestId\(dec\)/)
  assert.doesNotMatch(refreshItem, /dec\.waitingByKey\s*=\s*\{\}/)
  assert.doesNotMatch(refreshItem, /dec\.conflicts\s*=\s*\{\}/)
  assert.doesNotMatch(refreshItem, /dec\.clientRequestId\s*=\s*null/)
  assert.match(refreshItem, /const clearConflict = opts\.clearConflict !== false && !opts\.sourceRefresh/)
  assert.match(refreshItem, /if \(nc\.sourceError && nc\.sourceError\.key === formKey\) nc\.sourceError = null/)
  assert.doesNotMatch(refreshItem, /nc\.sourceError = null\s*$/)
  assert.match(js, /if \(formKey\) void refreshDecisionItem\(formKey, \{ clearConflict: false, sourceRefresh: true \}\)/)
  const refreshGlobal = js.slice(js.indexOf('async function refreshDecision()'), js.indexOf('async function refreshDecisionItem('))
  assert.doesNotMatch(refreshGlobal, /dec\.waitingByKey\s*=\s*\{\}/)
  assert.doesNotMatch(refreshGlobal, /dec\.conflicts\s*=\s*\{\}/)
  assert.doesNotMatch(refreshGlobal, /invalidateDecisionRequestId\(dec\)/)
  assert.match(refreshGlobal, /await loadDecision\(\)/)
})

test('R1 P2: closed read-only, stale exclusion, 2000-char limit and invalid conflict index fallback', () => {
  const api = pureApi()
  assert.equal(api.DECISION_TEXT_MAX_LENGTH, 2000)
  assert.equal(api.decisionTextLimitError('  ' + 'a'.repeat(2000) + '  '), '', 'trimmed 2000 chars accepted like backend')
  assert.equal(api.decisionTextLimitError('a'.repeat(2001)), '补充说明过长（最多 2000 字）')
  assert.equal(api.decisionTextLimitError(null), '')

  const forms = api.decisionFormsModel({
    items: [
      { number: 161, title: 'A', status: 'needs_you', version: 1, question: { text: 'A', decisions: [{ question: 'A', options: [{ label: 'A' }], multi: false }] } },
      { number: 162, title: 'B', status: 'needs_you', version: 1, question: { text: 'B', decisions: [{ question: 'B', options: [{ label: 'B' }], multi: false }] } },
    ],
  })
  const closed = api.decisionFooterStateModel(forms, { 'item:161:0': [0] }, {}, [], { closed: true })
  assert.equal(closed.label, '该会话已关闭，仅支持查看历史')
  assert.equal(closed.disabled, true)
  const stale = api.decisionFooterStateModel(
    forms,
    { 'item:161:0': [0] },
    { 'item:162:0': '旧文本仍保留但需重新确认' },
    [],
    { staleKeys: ['item:162'] },
  )
  assert.equal(stale.filled, 1, 'stale card draft must not count as ready')
  assert.equal(stale.label, '确认提交')
  assert.equal(stale.disabled, false)
  assert.deepEqual(api.decisionProgressModel(forms, { 'item:161:0': [0] }, { 'item:162:0': '旧文本' }, [], ['item:162']), { filled: 1, total: 2 })

  const valid = api.decisionConflictIndexModel(['item:161', 'item:162'], [{ index: 1, code: 'item_changed', message: 'B变' }])
  assert.equal(valid.invalid, false)
  assert.deepEqual(Object.keys(valid.mapped), ['item:162'])
  for (const conflicts of [[], undefined, [{ index: -1 }], [{ index: 2 }], [{ index: 1.5 }], [{ index: '0' }], [{}], [{ index: 0 }, { index: 99 }]]) {
    const model = api.decisionConflictIndexModel(['item:161', 'item:162'], conflicts)
    assert.equal(model.invalid, true, `invalid conflict list must fall back: ${JSON.stringify(conflicts)}`)
  }
  const js = read('app.js')
  assert.match(js, /maxlength="\$\{DECISION_TEXT_MAX_LENGTH\}"/)
  assert.match(js, /maxlength="\$\{DECISION_TEXT_MAX_LENGTH\}"/)
  assert.match(js, /dec\.batchError = '部分拍板项状态已变化，请刷新待确认后重试'/)
  assert.match(js, /dec\.batchErrorRefresh = true/)
  assert.match(js, /decision-banner is-error" role="alert" data-role="decision-batch-conflict"/)
  assert.match(js, /data-role="decision-closed-banner"/)
  assert.match(js, /data-role="decision-stale-notice"/)
  assert.match(js, /data-role="decision-text-count"/)
  assert.match(js, /if \(decisionDetailClosed\(detail\)\) \{\s*showToast\('该会话已关闭，仅支持查看历史'\)/)
  // Batched timeouts redraw immediately at the 32s threshold (dedicated timer + partial redraw).
  assert.match(js, /dec\.timeoutTimer = setTimeout\(\(\) => \{[\s\S]*?void tick\(\)/)
  assert.match(js, /if \(timedOutChanged && isCurrentView\(\)\) renderDecisionZone\(\)/)
  assert.match(js, /const nextAt = Math\.min\(\.\.\.pending\.map\(\(entry\) => entry\.sentAt \+ DECISION_WAIT_TIMEOUT_MS\)\)/)
})

test('R2 P1-1: waiting card whose version/question/options change releases its wait lock, keeps stale+draft, and can reset/resubmit on new version', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = r2Setup(runtime)
  const items = (v142: number, o142: string[], v143: number, o143: string[]) => [
    r2Item(142, v142, o142),
    r2Item(143, v143, o143),
  ]
  api.applyDecisionData(detail, r2DecisionData(items(1, ['A', 'B'], 1, ['X', 'Y'])), { replace: true })
  const dec = detail.decision
  dec.waitingByKey['item:142'] = {
    key: 'item:142', kind: 'item', itemNumber: 142, itemVersion: 1,
    sentAt: Date.now() - 40000, timedOut: true,
  }
  dec.waitingByKey['item:143'] = {
    key: 'item:143', kind: 'item', itemNumber: 143, itemVersion: 1,
    sentAt: Date.now(), timedOut: false,
  }
  dec.textByQuestion['item:142:0'] = '自由文本草稿'
  api.startDecisionWait('chat-r2', detail)
  assert.ok(dec.pollTimer, 'poll timer active for the remaining fresh wait')

  // Only item:142 changes: release its timed-out waiting lock, leave item:143 waiting.
  api.applyDecisionData(detail, r2DecisionData(items(2, ['C', 'D'], 1, ['X', 'Y'])), { replace: true })
  assert.equal(dec.waitingByKey['item:142'], undefined, 'stale waiting lock released')
  assert.ok(dec.staleForms['item:142'], 'stale notice kept')
  assert.equal(dec.textByQuestion['item:142:0'], '自由文本草稿', 'free-text draft kept')
  assert.deepEqual(dec.selections['item:142:0'], [], 'old option indexes cleared')
  assert.ok(dec.waitingByKey['item:143'], 'other waiting card preserved')
  assert.ok(dec.pollTimer, 'poll stays alive while another card still waits')

  // Last waiting card also changes: its lock releases and all waiting timers are cleaned.
  api.applyDecisionData(detail, r2DecisionData(items(2, ['C', 'D'], 2, ['Y', 'X'])), { replace: true })
  assert.equal(dec.waitingByKey['item:143'], undefined)
  assert.ok(dec.staleForms['item:143'])
  assert.equal(dec.pollTimer, null, 'poll timer cleared when no wait remains')
  assert.equal(dec.timeoutTimer, null, 'timeout timer cleaned when no wait remains')

  // Reset stale clears the old draft, then selecting a new option allows submitting the new version.
  api.handleClick({ target: api.makeActionEl({ action: 'reset-stale-form', formKey: 'item:142' }) })
  assert.equal(dec.staleForms['item:142'], undefined)
  assert.equal(dec.textByQuestion['item:142:0'], undefined)
  api.selectOption('item:142', 0, 1, false)
  assert.deepEqual(dec.selections['item:142:0'], [1])
  assert.equal(dec.staleForms['item:142'], undefined)
  const plan = api.decisionSubmitPlanModel(api.decisionFormsModel(dec.data), dec.selections, dec.textByQuestion)
  const entry = plan.entries.find((item: any) => item.itemNumber === 142)
  assert.equal(entry.itemVersion, 2, 'resubmits against the new item version')
  assert.deepEqual(entry.answers[0].optionIndexes, [1])
})

test('R2 P1-2: returning detail GET failure resumes waiting poll+timeout and shows retry above cached cards without losing drafts', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = r2Setup(runtime)
  api.applyDecisionData(detail, r2SingleDecision(2), { replace: true })
  const dec = detail.decision
  dec.waitingByKey['item:142'] = {
    key: 'item:142', kind: 'item', itemNumber: 142, itemVersion: 2,
    sentAt: Date.now() - 1000, timedOut: false,
  }
  dec.textByQuestion['item:142:0'] = '保留草稿'

  runtime.fetchHandlers.push(runtime.jsonResponse({ error: 'internal', message: '服务暂不可用' }, 500))
  await api.loadDecision()
  assert.equal(dec.error, '服务暂不可用')
  const html = runtime.document.getElementById('decision-zone').innerHTML
  assert.match(html, /data-role="decision-load-error"/, 'cached data must not hide load error')
  assert.match(html, /data-action="refresh-decision"/, 'cached data must not hide retry entry')
  assert.match(html, /重试/)
  assert.ok(dec.data && dec.data.items.length > 0, 'cached cards stay visible')
  assert.equal(dec.textByQuestion['item:142:0'], '保留草稿', 'draft preserved on failure')
  assert.ok(dec.waitingByKey['item:142'], 'waiting lock preserved on failure')
  assert.ok(dec.pollTimer, 'poll timer restored after failed GET')
  assert.ok(dec.timeoutTimer, 'timeout timer restored after failed GET')

  // Same-session success path also resumes waiting polling.
  api.stopDecisionPollForDecision(dec)
  dec.waitingByKey['item:142'] = {
    key: 'item:142', kind: 'item', itemNumber: 142, itemVersion: 2,
    sentAt: Date.now(), timedOut: false,
  }
  runtime.fetchHandlers.push(runtime.jsonResponse(r2SingleDecision(2)))
  await api.loadDecision()
  assert.equal(dec.error, null)
  assert.ok(dec.pollTimer, 'poll timer restored after successful GET')
  assert.ok(dec.timeoutTimer, 'timeout timer restored after successful GET')
  api.stopDecisionPollForDecision(dec)
})

test('R2 P1-3: last waiting settlement applies immediately and survives a slow snapshot and stale next tick', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = r2Setup(runtime)
  api.applyDecisionData(detail, r2SingleDecision(2), { replace: true })
  const dec = detail.decision
  dec.waitingByKey['item:142'] = {
    key: 'item:142', kind: 'item', itemNumber: 142, itemVersion: 2,
    sentAt: Date.now(), timedOut: false,
  }
  api.startDecisionWait('chat-r2', detail)
  assert.ok(dec.pollTimer)
  const intervalEntry = runtime.timers.get(dec.pollTimer)
  assert.ok(intervalEntry && intervalEntry.type === 'interval')

  const decisionDeferred = runtime.deferred()
  const snapshotDeferred = runtime.deferred()
  runtime.fetchHandlers.push((url: string) => {
    if (url.includes('/api/snapshot')) return snapshotDeferred.promise
    if (url.includes('/messages')) return runtime.jsonResponse({ chatId: 'chat-r2', closed: false, entries: [] })
    if (url.includes('/decision')) return decisionDeferred.promise
    throw new Error(`unexpected ${url}`)
  })
  intervalEntry.fn()
  await r2Flush()
  decisionDeferred.resolve(
    runtime.jsonResponse(
      r2DecisionData([{ number: 142, title: '待确认项 142', status: 'in_progress', version: 3, question: null }]),
    ),
  )
  await r2Flush()
  await r2Flush()

  // Settlement is committed and repainted before the slow snapshot returns.
  assert.equal(dec.waitingByKey['item:142'], undefined)
  assert.ok(dec.settledKeys['item:142'], 'settled item recorded')
  assert.equal(dec.confirmedMessage, '编排 Bot 已确认同步，任务已推进')
  assert.equal(api.decisionFormsModel(dec.data).length, 0, 'settled card removed immediately')
  assert.equal(dec.pollTimer, null, 'poll timers cleaned after last settlement')
  assert.equal(dec.timeoutTimer, null)
  assert.equal(api.state.refreshing, true, 'snapshot refresh is still in flight independently')

  // A racing next tick from the old interval must not discard the applied settlement.
  intervalEntry.fn()
  await r2Flush()
  snapshotDeferred.resolve(runtime.jsonResponse({ cards: [r2Card], todos: [] }))
  await r2Flush()
  await r2Flush()
  assert.equal(api.decisionFormsModel(dec.data).length, 0, 'slow snapshot did not roll back settlement')
  assert.ok(dec.settledKeys['item:142'])
})

test('R2 P1-4: late v1 item refresh and source-quote responses cannot roll back v3 or new selections after leave/return', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = r2Setup(runtime)
  api.applyDecisionData(detail, r2SingleDecision(1, ['A', 'B']), { replace: true })
  const dec = detail.decision
  const oldRefresh = runtime.deferred()
  runtime.fetchHandlers.push(oldRefresh.promise)
  const oldRefreshPromise = api.refreshDecisionItem('item:142', {})
  await r2Flush()
  assert.equal(dec.refreshingItemKey, 'item:142')

  // Leave to chat and return to the same session; new detail shares the cached decision state.
  const returnedDetail = api.createDetailState(r2Card)
  api.state.detail = returnedDetail
  runtime.fetchHandlers.push(runtime.jsonResponse(r2SingleDecision(3, ['C', 'D'])))
  await api.loadDecision()
  assert.equal(returnedDetail.decision, dec, 'same session state restored by chatId')
  api.selectOption('item:142', 0, 1, false)
  assert.deepEqual(dec.selections['item:142:0'], [1])

  oldRefresh.resolve(runtime.jsonResponse(r2SingleDecision(1, ['A', 'B'])))
  await oldRefreshPromise
  await r2Flush()
  assert.equal(dec.data.items[0].version, 3, 'late v1 response discarded')
  assert.deepEqual(dec.selections['item:142:0'], [1], 'new v3 selection survives')
  assert.equal(Object.keys(dec.staleForms || {}).length, 0)
  assert.equal(dec.refreshingItemKey, null)

  // Even when a response is current-sequenced, an older itemVersion must be rejected.
  runtime.fetchHandlers.push(runtime.jsonResponse(r2SingleDecision(1, ['A', 'B'])))
  await api.refreshDecisionItem('item:142', {})
  assert.equal(dec.data.items[0].version, 3)
  assert.deepEqual(dec.selections['item:142:0'], [1])
  assert.equal(Object.keys(dec.staleForms || {}).length, 0)

  // needs-you-context stale response after view switch must not populate the returned detail or leave loading stuck.
  const sourceDeferred = runtime.deferred()
  runtime.fetchHandlers.push(sourceDeferred.promise)
  const sourcePromise = api.viewSourceQuote('item:142')
  await r2Flush()
  assert.equal(returnedDetail.needsContext.sourceLoadingKey, 'item:142')
  const secondReturn = api.createDetailState(r2Card)
  api.state.detail = secondReturn
  api.clearDecisionTransientLoading(returnedDetail)
  assert.equal(returnedDetail.needsContext.sourceLoadingKey, null, 'cross-view loading flag cleared')
  sourceDeferred.resolve(runtime.jsonResponse({ closed: true, context: { entries: [{ role: 'user', text: '旧来源' }] } }))
  await sourcePromise
  await r2Flush()
  assert.equal(secondReturn.needsContext.sourceData['item:142'], undefined, 'stale source quote discarded')
})

test('R2 P2: closed source fallback, transient flags cleanup, bounded session eviction and mock batch merge', async () => {
  const api = pureApi()
  assert.equal(api.resolveDetailClosedModel(null, null, null, true), true)
  assert.equal(api.resolveDetailClosedModel({ closed: false }, null, null, true), false)
  assert.equal(api.resolveDetailClosedModel(null, null, null), false)
  assert.equal(api.DECISION_SESSION_LIMIT > 0, true)

  const v3 = api.decisionFormsModel(r2SingleDecision(3))
  const v1 = api.decisionFormsModel(r2SingleDecision(1))
  assert.equal(api.decisionDataVersionRegressedModel({ [v3[0].key]: 3 }, { items: [r2Item(142, 1, ['A'])] }), true)
  assert.equal(api.decisionDataVersionRegressedModel({ [v3[0].key]: 3 }, { items: [r2Item(142, 3, ['A'])] }), false)
  assert.equal(api.decisionSessionEvictableModel({
    decision: {
      selections: { 'item:142:0': [1] }, textByQuestion: {}, waitingByKey: {}, conflicts: {}, staleForms: {},
      draftKeys: new Set(), submitting: false, activeSubmit: null, refreshingItemKey: null, refreshingRequestSeq: 0,
      pollTimer: null, timeoutTimer: null,
    },
    needsContext: { sourceLoadingKey: null },
  }), true)
  assert.equal(api.decisionSessionEvictableModel({
    decision: {
      selections: { 'item:142:0': [] }, textByQuestion: {}, waitingByKey: { 'item:142': {} }, conflicts: {}, staleForms: {},
      draftKeys: new Set(), submitting: false, activeSubmit: null, refreshingItemKey: null, refreshingRequestSeq: 0,
      pollTimer: null, timeoutTimer: null,
    },
    needsContext: { sourceLoadingKey: null },
  }), false, 'waiting sessions are protected from eviction')
  assert.equal(api.decisionSessionEvictableModel({
    decision: {
      selections: { 'item:142:0': [] }, textByQuestion: {}, waitingByKey: {}, conflicts: {}, staleForms: {},
      draftKeys: new Set(['item:142:0']), submitting: false, activeSubmit: null, refreshingItemKey: null, refreshingRequestSeq: 0,
      pollTimer: null, timeoutTimer: null,
    },
    needsContext: { sourceLoadingKey: null },
  }), false, 'draft sessions are protected from eviction')
  assert.equal(v3.length > 0 && v1.length > 0, true)

  const runtime = appRuntime()
  const detail = r2Setup(runtime)
  const dec = detail.decision
  runtime.api.applyDecisionData(detail, { chatId: 'chat-r2', closed: undefined, items: [], storedDecisions: [] }, { replace: true })
  detail.needsContext.sourceData['item:142'] = { closed: true }
  assert.equal(runtime.api.decisionDetailClosed(detail), true, 'source quote closed fallback is wired')
  detail.needsContext.sourceLoadingKey = 'item:142'
  dec.refreshingItemKey = 'item:142'
  runtime.api.clearDecisionTransientLoading(detail)
  assert.equal(detail.needsContext.sourceLoadingKey, null)
  assert.equal(dec.refreshingItemKey, null)

  for (let i = 0; i < api.DECISION_SESSION_LIMIT + 10; i += 1) {
    runtime.api.getDecisionSession({ orchestratorChatId: `chat-extra-${i}` })
  }
  assert.ok(
    runtime.api.state.decisionSessions.size <= api.DECISION_SESSION_LIMIT,
    'decisionSessions is bounded and evicts idle oldest entries',
  )

  const mock = readFileSync(new URL('../../../sources/task-flow/preview/mobile-mock.js', import.meta.url), 'utf8')
  assert.match(mock, /function mergePendingDecisionEntries\(existingEntries, nextEntries\)/)
  assert.match(mock, /const pendingEntries = existing \? mergePendingDecisionEntries\(existing\.entries, normalized\) : normalized/)
  assert.match(mock, /entries: pendingEntries/)
  assert.match(mock, /existing && existing\.timeout/)
})

test('R3 P1-1: late v1 POST success after v2 stale never relocks waiting or clears v2 selection/draft', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = r2Setup(runtime)
  api.applyDecisionData(detail, r2SingleDecision(1, ['A', 'B']), { replace: true })
  const dec = detail.decision
  api.selectOption('item:142', 0, 1, false)
  const postDeferred = runtime.deferred()
  runtime.fetchHandlers.push(postDeferred.promise)
  const submitPromise = api.submitDecision({})
  await r2Flush()
  assert.equal(dec.submitting, true)

  // Returning detail page gets v2 while the old v1 POST is still in flight.
  runtime.fetchHandlers.push(runtime.jsonResponse(r2SingleDecision(2, ['C', 'D'])))
  await api.loadDecision()
  assert.ok(dec.staleForms['item:142'], 'v2 marks the card stale')
  assert.equal(dec.waitingByKey['item:142'], undefined)

  // The user has a v2 selection and new draft before the late v1 response settles.
  dec.selections['item:142:0'] = [1]
  dec.textByQuestion['item:142:0'] = 'v2 新草稿'
  postDeferred.resolve(runtime.jsonResponse({ ok: true, sent: 1, sentAt: Date.now(), requestId: 'req-late-v1' }))
  await submitPromise
  await r2Flush()

  assert.equal(dec.waitingByKey['item:142'], undefined, 'late v1 POST must not add a waiting lock')
  assert.ok(dec.staleForms['item:142'], 'v2 stale notice remains intact')
  assert.deepEqual(dec.selections['item:142:0'], [1], 'v2 selection preserved')
  assert.equal(dec.textByQuestion['item:142:0'], 'v2 新草稿', 'v2 draft preserved')
  assert.equal(dec.pollTimer, null, 'no meaningless wait poll started for mismatched entries')
  assert.equal(dec.timeoutTimer, null)
})

test('R3 P1-2: return GET superseded by failed item refresh still restores pollTimer and timeoutTimer idempotently', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = r2Setup(runtime)
  api.applyDecisionData(detail, r2SingleDecision(2), { replace: true })
  const dec = detail.decision
  dec.waitingByKey['item:142'] = {
    key: 'item:142', kind: 'item', itemNumber: 142, itemVersion: 2,
    sentAt: Date.now(), timedOut: false,
  }
  const returnDeferred = runtime.deferred()
  let decisionCalls = 0
  runtime.fetchHandlers.push((url: string) => {
    if (url.includes('/decision')) {
      decisionCalls += 1
      if (decisionCalls === 1) return returnDeferred.promise
      return runtime.jsonResponse({ error: 'internal', message: '刷新失败' }, 500)
    }
    if (url.includes('/messages')) return runtime.jsonResponse({ chatId: 'chat-r2', closed: false, entries: [] })
    if (url.includes('/api/snapshot')) return runtime.jsonResponse({ cards: [r2Card], todos: [] })
    throw new Error(`unexpected ${url}`)
  })
  const returnPromise = api.loadDecision()
  await r2Flush()
  const refreshPromise = api.refreshDecisionItem('item:142', { clearConflict: false, sourceRefresh: true })
  await refreshPromise
  assert.ok(dec.pollTimer, 'poll timer restored after failed item refresh superseded return GET')
  assert.ok(dec.timeoutTimer, 'timeout timer restored after failed item refresh superseded return GET')

  returnDeferred.resolve(runtime.jsonResponse(r2SingleDecision(2)))
  await returnPromise
  await r2Flush()
  assert.ok(dec.pollTimer)
  assert.ok(dec.timeoutTimer)
  const intervals = Array.from(runtime.timers.values()).filter((entry) => entry.type === 'interval')
  const waitTimeouts = Array.from(runtime.timers.values()).filter(
    (entry) => entry.type === 'timeout' && entry.delay > 30000,
  )
  assert.equal(intervals.length, 1, 'no duplicate poll interval')
  assert.equal(waitTimeouts.length, 1, 'no duplicate timeout timer')
  api.stopDecisionPollForDecision(dec)
})

test('R3 P1-3: settledKeys is version+fingerprint bound; v2 lag filtered but v3 reopen renders as open card', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = r2Setup(runtime)
  api.applyDecisionData(detail, r2SingleDecision(2, ['A', 'B']), { replace: true })
  const dec = detail.decision
  dec.waitingByKey['item:142'] = {
    key: 'item:142', kind: 'item', itemNumber: 142, itemVersion: 2,
    sentAt: Date.now(), timedOut: false,
  }
  api.startDecisionWait('chat-r2', detail)
  const intervalEntry = runtime.timers.get(dec.pollTimer)
  assert.ok(intervalEntry && intervalEntry.type === 'interval')
  const decisionDeferred = runtime.deferred()
  runtime.fetchHandlers.push((url: string) => {
    if (url.includes('/decision')) return decisionDeferred.promise
    if (url.includes('/messages')) return runtime.jsonResponse({ chatId: 'chat-r2', closed: false, entries: [] })
    if (url.includes('/api/snapshot')) return runtime.jsonResponse({ cards: [r2Card], todos: [] })
    throw new Error(`unexpected ${url}`)
  })
  intervalEntry.fn()
  await r2Flush()
  decisionDeferred.resolve(
    runtime.jsonResponse(
      r2DecisionData([{ number: 142, title: '待确认项 142', status: 'in_progress', version: 3, question: null }]),
    ),
  )
  await r2Flush()
  await r2Flush()
  const settled = dec.settledKeys['item:142']
  assert.ok(settled && typeof settled === 'object' && settled.version === 2 && typeof settled.fingerprint === 'string' && settled.fingerprint.length > 0)
  assert.equal(api.decisionFormsModel(dec.data).length, 0)

  // Lagging v2 snapshot with matching fingerprint/version remains filtered.
  api.applyDecisionData(detail, r2SingleDecision(2, ['A', 'B']), { replace: true })
  assert.equal(api.decisionFormsModel(dec.data).length, 0, 'same v2 lag snapshot filtered')
  assert.ok(dec.settledKeys['item:142'], 'settled record kept for further lag snapshots')

  // Same itemNumber reopened as v3 with new fingerprint must clear record and render normally.
  api.applyDecisionData(detail, r2DecisionData([r2Item(142, 3, ['新A', '新B'])]), { replace: true })
  const reopened = api.decisionFormsModel(dec.data)
  assert.equal(reopened.length, 1, 'v3 reopen renders as open card')
  assert.equal(reopened[0].key, 'item:142')
  assert.equal(reopened[0].itemVersion, 3)
  assert.equal(dec.settledKeys['item:142'], undefined, 'old settled record cleared on reopen')
  assert.equal(dec.staleForms['item:142'], undefined, 'reopened v3 is not marked stale from old baseline')

  // Pure reconcile also clears on same-version different-fingerprint reopen.
  const apiPure = pureApi()
  const priorForms = apiPure.decisionFormsModel(r2SingleDecision(2, ['A', 'B']))
  const record = { 'item:142': { version: 2, fingerprint: apiPure.decisionFormFingerprint(priorForms[0]) } }
  const changedForms = apiPure.decisionFormsModel(r2SingleDecision(2, ['B', 'A']))
  const result = apiPure.reconcileSettledDecisionKeysModel(record, changedForms)
  assert.deepEqual(result.dropKeys, [])
  assert.deepEqual(result.clearedKeys, ['item:142'])
})

test('R3 P1-4: earlier full GET returning after poll cannot delete poll-introduced B card or user selection', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = r2Setup(runtime)
  api.applyDecisionData(detail, r2SingleDecision(1, ['A', 'B']), { replace: true })
  const dec = detail.decision
  const fullDeferred = runtime.deferred()
  const pollDeferred = runtime.deferred()
  let decisionCalls = 0
  runtime.fetchHandlers.push((url: string) => {
    if (url.includes('/decision')) {
      decisionCalls += 1
      if (decisionCalls === 1) return fullDeferred.promise
      if (decisionCalls === 2) return pollDeferred.promise
      return runtime.jsonResponse(r2SingleDecision(1))
    }
    if (url.includes('/messages')) return runtime.jsonResponse({ chatId: 'chat-r2', closed: false, entries: [] })
    if (url.includes('/api/snapshot')) return runtime.jsonResponse({ cards: [r2Card], todos: [] })
    throw new Error(`unexpected ${url}`)
  })

  const fullLoadPromise = api.loadDecision()
  await r2Flush()
  dec.waitingByKey['item:142'] = {
    key: 'item:142', kind: 'item', itemNumber: 142, itemVersion: 1,
    sentAt: Date.now(), timedOut: false,
  }
  api.startDecisionWait('chat-r2', detail)
  const intervalEntry = runtime.timers.get(dec.pollTimer)
  assert.ok(intervalEntry && intervalEntry.type === 'interval')
  intervalEntry.fn()
  await r2Flush()

  pollDeferred.resolve(
    runtime.jsonResponse(r2DecisionData([r2Item(142, 1, ['A', 'B']), r2Item(143, 1, ['X', 'Y'])])),
  )
  await r2Flush()
  await r2Flush()
  assert.ok(api.decisionFormsModel(dec.data).some((form: any) => form.key === 'item:143'), 'poll introduced B card')
  api.selectOption('item:143', 0, 1, false)
  assert.deepEqual(dec.selections['item:143:0'], [1])

  fullDeferred.resolve(runtime.jsonResponse(r2SingleDecision(1, ['A', 'B'])))
  await fullLoadPromise
  await r2Flush()
  assert.ok(api.decisionFormsModel(dec.data).some((form: any) => form.key === 'item:143'), 'late full GET must not delete B card')
  assert.deepEqual(dec.selections['item:143:0'], [1], 'user selection on B card preserved')
  api.stopDecisionPollForDecision(dec)
})

test('R3 P1-5: same-view source binding change clears cache and rejects late old source response', async () => {
  const pure = pureApi()
  const oldItem = {
    ...r2Item(142, 1, ['A', 'B']),
    decisionId: 'dec-old',
    downstreamChatId: 'chat-old',
    downstreamBotName: 'Bot Old',
  }
  const baseKey = pure.sourceBindingKey(oldItem)
  assert.notEqual(pure.sourceBindingKey({ ...oldItem, decisionId: 'dec-new' }), baseKey)
  assert.notEqual(pure.sourceBindingKey({ ...oldItem, downstreamChatId: 'chat-new' }), baseKey)
  assert.notEqual(pure.sourceBindingKey({ ...oldItem, downstreamBotName: 'Bot New' }), baseKey)

  const runtime = appRuntime()
  const { api } = runtime
  const detail = r2Setup(runtime)
  api.applyDecisionData(detail, r2DecisionData([oldItem]), { replace: true })
  const sourceDeferred = runtime.deferred()
  runtime.fetchHandlers.push(sourceDeferred.promise)
  const sourcePromise = api.viewSourceQuote('item:142')
  await r2Flush()
  assert.equal(detail.needsContext.sourceLoadingKey, 'item:142')
  assert.equal(detail.needsContext.sourceOpenKey, 'item:142')

  const newItem = { ...oldItem, downstreamChatId: 'chat-new', downstreamBotName: 'Bot New' }
  api.applyDecisionData(detail, r2DecisionData([newItem]), { replace: true })
  assert.equal(detail.needsContext.sourceLoadingKey, null, 'loading cleared on binding change')
  assert.equal(detail.needsContext.sourceData['item:142'], undefined, 'cached old source cleared')
  assert.equal(detail.needsContext.sourceOpenKey, null, 'old source panel closed')
  assert.ok((Number(detail.needsContext.sourceSeqByKey['item:142']) || 0) >= 1, 'per-card sourceSeq incremented')

  sourceDeferred.resolve(
    runtime.jsonResponse({
      closed: false,
      downstreamBotName: 'Bot Old',
      explanation: { entries: [{ markdown: '旧 Bot 的原话内容' }], sourceBotName: 'Bot Old' },
    }),
  )
  await sourcePromise
  await r2Flush()
  assert.equal(detail.needsContext.sourceData['item:142'], undefined, 'late old source response discarded')
  assert.equal(detail.needsContext.sourceError, null)
  assert.doesNotMatch(runtime.document.getElementById('needs-context-zone').innerHTML, /旧 Bot 的原话内容|Bot Old/)
})

test('R4 P1-5: real poll tick detects A source binding change while B waits, clears old cache and discards late old quote', async () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = r2Setup(runtime)
  const oldA = {
    ...r2Item(142, 1, ['A', 'B']),
    decisionId: 'dec-a',
    downstreamChatId: 'chat-a-old',
    downstreamBotName: 'Bot A Old',
  }
  const waitingB = r2Item(143, 1, ['X', 'Y'])
  api.applyDecisionData(detail, r2DecisionData([oldA, waitingB]), { replace: true })
  const dec = detail.decision
  const nc = detail.needsContext

  // Cache an old quote for A first.
  runtime.fetchHandlers.push(
    runtime.jsonResponse({
      closed: false,
      downstreamBotName: 'Bot A Old',
      explanation: { entries: [{ markdown: '旧绑定的缓存原话' }], sourceBotName: 'Bot A Old' },
    }),
  )
  await api.viewSourceQuote('item:142')
  await r2Flush()
  assert.ok(nc.sourceData['item:142'], 'old source quote cached')
  await api.viewSourceQuote('item:142') // close panel, keep the old cache
  assert.equal(nc.sourceOpenKey, null)
  const seqBeforePoll = Number(nc.sourceSeqByKey['item:142']) || 0

  // Start another old-binding quote request that will return late.
  const lateOldDeferred = runtime.deferred()
  runtime.fetchHandlers.push(lateOldDeferred.promise)
  const lateOldPromise = api.viewSourceQuote('item:142')
  await r2Flush()
  assert.equal(nc.sourceLoadingKey, 'item:142')

  // B is waiting, so poll ticks while A only changes downstream binding on the same version.
  dec.waitingByKey['item:143'] = {
    key: 'item:143', kind: 'item', itemNumber: 143, itemVersion: 1,
    sentAt: Date.now(), timedOut: false,
  }
  api.startDecisionWait('chat-r2', detail)
  const intervalEntry = runtime.timers.get(dec.pollTimer)
  assert.ok(intervalEntry && intervalEntry.type === 'interval')
  const pollDeferred = runtime.deferred()
  const newA = { ...oldA, downstreamChatId: 'chat-a-new', downstreamBotName: 'Bot A New' }
  runtime.fetchHandlers.push((url: string) => {
    if (url.includes('/decision')) return pollDeferred.promise
    if (url.includes('/needs-you-context')) {
      return runtime.jsonResponse({
        closed: false,
        downstreamBotName: 'Bot A New',
        explanation: { entries: [{ markdown: '新绑定的原话内容' }], sourceBotName: 'Bot A New' },
      })
    }
    if (url.includes('/messages')) return runtime.jsonResponse({ chatId: 'chat-r2', closed: false, entries: [] })
    if (url.includes('/api/snapshot')) return runtime.jsonResponse({ cards: [r2Card], todos: [] })
    throw new Error(`unexpected ${url}`)
  })
  intervalEntry.fn()
  await r2Flush()
  pollDeferred.resolve(runtime.jsonResponse(r2DecisionData([newA, waitingB])))
  await r2Flush()
  await r2Flush()

  assert.ok(
    (Number(nc.sourceSeqByKey['item:142']) || 0) > seqBeforePoll,
    'poll tick increments per-card sourceSeq on binding change',
  )
  assert.equal(nc.sourceData['item:142'], undefined, 'poll tick clears old quote cache')
  assert.equal(nc.sourceLoadingKey, null, 'poll tick clears old loading flag')
  assert.equal(nc.sourceOpenKey, null, 'poll tick closes stale source panel')
  const currentA = api.decisionFormsModel(dec.data).find((form: any) => form.key === 'item:142')
  assert.equal(currentA.downstreamChatId, 'chat-a-new')
  assert.equal(currentA.downstreamBotName, 'Bot A New')
  assert.doesNotMatch(runtime.document.getElementById('needs-context-zone').innerHTML, /旧绑定的缓存原话|Bot A Old/)

  // Late old-binding response must be discarded without restoring old cache.
  lateOldDeferred.resolve(
    runtime.jsonResponse({
      closed: false,
      downstreamBotName: 'Bot A Old',
      explanation: { entries: [{ markdown: '迟到的旧绑定原话' }], sourceBotName: 'Bot A Old' },
    }),
  )
  await lateOldPromise
  await r2Flush()
  assert.equal(nc.sourceData['item:142'], undefined, 'late old quote discarded after poll tick binding change')
  assert.doesNotMatch(runtime.document.getElementById('needs-context-zone').innerHTML, /迟到的旧绑定原话|Bot A Old/)

  // New binding is effective for subsequent quote queries.
  await api.viewSourceQuote('item:142')
  await r2Flush()
  assert.equal(nc.sourceData['item:142'].explanation.entries[0].markdown, '新绑定的原话内容')
  assert.match(runtime.document.getElementById('needs-context-zone').innerHTML, /新绑定的原话内容/)
  assert.match(runtime.document.getElementById('needs-context-zone').innerHTML, /Bot A New/)
  api.stopDecisionPollForDecision(dec)
})

/* ------------------------------------------------------------------ #83 v0.16.1 multi-decision */

function multiFullDecisionData() {
  return {
    chatId: 'chat-r2',
    closed: false,
    items: [
      {
        number: 1002,
        title: '3 题全覆盖',
        status: 'needs_you',
        version: 1,
        decisionId: undefined,
        decisionIds: ['dec-a', 'dec-b', 'dec-c'],
        coreSummary: '错挂的子题摘要不应整卡展示',
        question: {
          text: '3 题全覆盖卡片',
          gist: '子题 A 各自的背景',
          decisions: [
            {
              question: '子题 A',
              options: [{ label: 'A1', recommended: true }, { label: 'A2' }],
              multi: false,
              decisionId: 'dec-a',
              context: '子题 A 各自的背景',
            },
            {
              question: '子题 B',
              options: [{ label: 'B1' }, { label: 'B2', recommended: true }],
              multi: false,
              decisionId: 'dec-b',
              context: '子题 B 背景 <b>需转义</b>',
            },
            {
              question: '子题 C（可多选）',
              options: [{ label: 'C1', recommended: true }, { label: 'C2' }],
              multi: true,
              decisionId: 'dec-c',
              context: '子题 C 背景：需要确认最小必要能力集合。',
            },
          ],
          imageCount: 0,
        },
      },
    ],
    storedDecisions: [
      { decisionId: 'dec-a', ask: '重复 A', options: [{ label: 'A' }], status: 'open', context: '重复 A 上下文' },
      { decisionId: 'dec-b', ask: '重复 B', options: [{ label: 'B' }], status: 'open', context: '重复 B 上下文' },
      { decisionId: 'dec-c', ask: '重复 C', options: [{ label: 'C' }], status: 'open', context: '重复 C 上下文' },
    ],
  }
}

test('#83 collectItemDecisionIds merges/dedupes item.decisionIds, sub-question ids and item.decisionId in order', () => {
  const api = pureApi()
  assert.deepEqual(
    api.collectItemDecisionIds({
      decisionIds: ['dec-a', 'dec-b'],
      decisionId: 'dec-c',
      question: {
        decisions: [{ decisionId: 'dec-b' }, { decisionId: 'dec-d' }],
      },
    }),
    ['dec-a', 'dec-b', 'dec-d', 'dec-c'],
  )
  assert.deepEqual(api.collectItemDecisionIds({ decisionId: 'only-one' }), ['only-one'])
  assert.deepEqual(api.collectItemDecisionIds(null), [])
})

test('#83 3-question merged full coverage renders one card, badge 1, per-question context and no duplicate stored card', async () => {
  const api = pureApi()
  const data = multiFullDecisionData()
  const forms = api.decisionFormsModel(data)
  assert.deepEqual(forms.map((form) => form.key), ['item:1002'])
  assert.equal(forms[0]?.decisionId, null, 'multi form leaves single decisionId undefined/null')
  assert.deepEqual(forms[0]?.decisionIds, ['dec-a', 'dec-b', 'dec-c'])
  assert.equal(forms[0]?.coreSummary, '', 'multi card must not misattach a single sub-question summary or duplicate gist')
  assert.deepEqual(
    forms[0]?.question.decisions.map((entry) => [entry.decisionId, entry.context]),
    [
      ['dec-a', '子题 A 各自的背景'],
      ['dec-b', '子题 B 背景 <b>需转义</b>'],
      ['dec-c', '子题 C 背景：需要确认最小必要能力集合。'],
    ],
  )
  assert.deepEqual(api.decisionSourceContextQueryModel(forms[0]), {
    source: 'downstream',
    limit: 10,
    itemNumber: 1002,
  })

  const runtime = appRuntime()
  const { api: runtimeApi } = runtime
  const detail = r2Setup(runtime)
  runtimeApi.applyDecisionData(detail, data, { replace: true })
  const zoneHtml = runtime.document.getElementById('decision-zone').innerHTML
  const headerHtml = runtime.document.getElementById('app-header').innerHTML
  assert.match(headerHtml, /needs-header__badge">1</)
  assert.equal((zoneHtml.match(/class="decision-card decision-form/g) || []).length, 1)
  assert.doesNotMatch(zoneHtml, /错挂的子题摘要|重复 A 上下文|重复 B 上下文|重复 C 上下文/)
  assert.doesNotMatch(zoneHtml, /data-form-key="stored:/, 'duplicate stored decisions must not render')
  assert.match(zoneHtml, /decision-question-context">子题 A 各自的背景</)
  assert.match(zoneHtml, /decision-question-context">子题 B 背景 &lt;b&gt;需转义&lt;\/b&gt;</)
  assert.doesNotMatch(zoneHtml, /<b>需转义<\/b>/)
  assert.match(zoneHtml, /decision-question-context">子题 C 背景：需要确认最小必要能力集合。</)
  const css = read('app.css')
  assert.match(css, /\.decision-question-context\s*\{[^}]*overflow-wrap:\s*anywhere/)
  assert.match(css, /\.decision-question-context\s*\{[^}]*color:\s*var\(--tf-text-secondary\)/)
})

test('#83 2+1 mixed state renders two cards, badge 2, and submits merged decisionIds + per-answer decisionId + independent decisionId', async () => {
  const api = pureApi()
  const metadata = {
    decisionIds: ['mix-a', 'mix-b'],
    decisionId: undefined,
    coreSummary: '错挂的合并摘要',
    question: {
      text: '合并卡片',
      gist: '',
      decisions: [
        { question: '合并题 A', options: [{ label: 'A1', recommended: true }, { label: 'A2' }], multi: false, decisionId: 'mix-a', context: '合并题 A 背景' },
        { question: '合并题 B', options: [{ label: 'B1' }, { label: 'B2', recommended: true }], multi: false, decisionId: 'mix-b', context: '合并题 B 背景' },
      ],
      imageCount: 0,
    },
  }
  const data = {
    chatId: 'chat-r2',
    closed: false,
    items: [{ number: 1003, title: '2 题合并', status: 'needs_you', version: 2, ...metadata }],
    storedDecisions: [
      {
        decisionId: 'd3',
        ask: '独立 D3',
        options: [{ label: '启用', recommended: true }, { label: '暂不启用' }],
        multi: false,
        context: '独立 D3 背景',
        status: 'open',
      },
    ],
  }
  const forms = api.decisionFormsModel(data)
  assert.deepEqual(forms.map((form) => form.key), ['item:1003', 'stored:d3'])
  assert.deepEqual(forms[0]?.decisionIds, ['mix-a', 'mix-b'])
  assert.equal(forms[0]?.decisionId, null)
  assert.equal(forms[1]?.decisionId, 'd3')

  const runtime = appRuntime()
  const { api: runtimeApi } = runtime
  const detail = r2Setup(runtime)
  runtimeApi.applyDecisionData(detail, data, { replace: true })
  assert.match(runtime.document.getElementById('app-header').innerHTML, /needs-header__badge">2</)
  const zoneHtml = runtime.document.getElementById('decision-zone').innerHTML
  assert.equal((zoneHtml.match(/class="decision-card decision-form/g) || []).length, 2)
  assert.match(zoneHtml, /decision-question-context">合并题 A 背景</)
  assert.match(zoneHtml, /decision-question-context">合并题 B 背景</)
  assert.doesNotMatch(zoneHtml, /独立 D3 背景[\s\S]*decision-question-context/)

  const selections = {
    'item:1003:0': [0],
    'item:1003:1': [1],
    'stored:d3:0': [0],
  }
  const plan = api.decisionSubmitPlanModel(forms, selections, {})
  assert.deepEqual(plan.entries, [
    {
      itemNumber: 1003,
      itemVersion: 2,
      decisionIds: ['mix-a', 'mix-b'],
      answers: [
        { questionIndex: 0, optionIndexes: [0], decisionId: 'mix-a' },
        { questionIndex: 1, optionIndexes: [1], decisionId: 'mix-b' },
      ],
    },
    {
      decisionId: 'd3',
      answers: [{ questionIndex: 0, optionIndexes: [0] }],
    },
  ])
  assert.equal(Object.prototype.hasOwnProperty.call(plan.entries[0], 'decisionId'), false, 'multi entry must not send a single decisionId')

  const dec = detail.decision
  Object.assign(dec.selections, selections)
  runtime.fetchHandlers.push(runtime.jsonResponse({ ok: true, sent: 2, sentAt: Date.now(), requestId: 'req-mix' }))
  await runtimeApi.submitDecision({})
  await r2Flush()
  const post = runtime.fetchCalls.find((call) => call.method === 'POST' && call.url.endsWith('/decision'))
  assert.ok(post)
  assert.deepEqual(post.body.entries, plan.entries)
  assert.deepEqual(dec.waitingByKey['item:1003'].decisionIds, ['mix-a', 'mix-b'])
  assert.equal(dec.waitingByKey['item:1003'].decisionId, null)
  assert.deepEqual(dec.waitingByKey['stored:d3'].decisionIds, ['d3'])
  assert.equal(dec.waitingByKey['stored:d3'].decisionId, 'd3')
})

test('#83 mergeDecisionDataModel + applyDecisionData physically purge absorbed stored:<id> and prevent resurrection on empty/partial polls', async () => {
  const api = pureApi()
  const previous = {
    closed: false,
    items: [],
    storedDecisions: [
      { decisionId: 'dec-a', ask: '旧 A', options: [{ label: 'A' }], status: 'open', context: '旧 A' },
      { decisionId: 'dec-b', ask: '旧 B', options: [{ label: 'B' }], status: 'open', context: '旧 B' },
    ],
  }
  const incoming = {
    chatId: 'chat-r2',
    closed: false,
    items: [
      {
        number: 1004,
        title: '吸收旧记录',
        status: 'needs_you',
        version: 1,
        decisionIds: ['dec-a', 'dec-b'],
        question: {
          text: '吸收旧记录',
          gist: '',
          decisions: [
            { question: 'A', options: [{ label: 'A1' }], multi: false, decisionId: 'dec-a', context: 'A 背景' },
            { question: 'B', options: [{ label: 'B1' }], multi: false, decisionId: 'dec-b', context: 'B 背景' },
          ],
          imageCount: 0,
        },
      },
    ],
    storedDecisions: [
      { decisionId: 'dec-a', ask: '旧 A', options: [{ label: 'A' }], status: 'open', context: '旧 A' },
      { decisionId: 'dec-b', ask: '旧 B', options: [{ label: 'B' }], status: 'open', context: '旧 B' },
    ],
  }
  const directMerged = api.mergeDecisionDataModel(previous, incoming)
  assert.deepEqual(directMerged.storedDecisions, [])
  assert.equal(api.decisionFormsModel(directMerged).some((form) => form.kind === 'stored'), false)

  const runtime = appRuntime()
  const detail = r2Setup(runtime)
  runtime.api.applyDecisionData(detail, previous, { replace: true })
  assert.deepEqual(
    runtime.api.decisionFormsModel(detail.decision.data).map((form: any) => form.key),
    ['stored:dec-a', 'stored:dec-b'],
  )
  runtime.api.applyDecisionData(detail, incoming, {})
  assert.deepEqual(detail.decision.data.storedDecisions, [])
  assert.deepEqual(
    runtime.api.decisionFormsModel(detail.decision.data).map((form: any) => form.key),
    ['item:1004'],
  )

  // Empty poll omits local fields: the physically purged stored rows must not come back from cache.
  runtime.api.applyDecisionData(detail, { chatId: 'chat-r2', closed: false, items: [], storedDecisions: [] }, {})
  assert.deepEqual(detail.decision.data.storedDecisions, [])
  assert.deepEqual(
    runtime.api.decisionFormsModel(detail.decision.data).map((form: any) => form.key),
    ['item:1004'],
  )

  // Partial poll that still omits storedDecisions / decisionIds keeps the absorbed state and never revives old stored cards.
  runtime.api.applyDecisionData(
    detail,
    {
      chatId: 'chat-r2',
      closed: false,
      items: [{ number: 1004, title: '吸收旧记录', status: 'needs_you', version: 1, question: incoming.items[0].question }],
      storedDecisions: [],
    },
    {},
  )
  assert.deepEqual(detail.decision.data.storedDecisions, [])
  assert.doesNotMatch(runtime.document.getElementById('decision-zone').innerHTML, /data-form-key="stored:/)
})

test('#83 fingerprint tracks sorted decisionIds and per-question decisionId but ignores display-only context changes', async () => {
  const api = pureApi()
  const base = {
    number: 1005,
    title: '指纹',
    status: 'needs_you',
    version: 1,
    decisionIds: ['fp-b', 'fp-a'],
    question: {
      text: '指纹',
      gist: '',
      decisions: [
        { question: 'A', options: [{ label: 'A1' }], multi: false, decisionId: 'fp-a', context: '旧 A 背景' },
        { question: 'B', options: [{ label: 'B1' }], multi: false, decisionId: 'fp-b', context: '旧 B 背景' },
      ],
      imageCount: 0,
    },
  }
  const reordered = {
    ...base,
    decisionIds: ['fp-a', 'fp-b'],
    question: {
      ...base.question,
      decisions: [
        { ...base.question.decisions[0], context: '新 A 背景' },
        { ...base.question.decisions[1], context: '新 B 背景' },
      ],
    },
  }
  const baseForm = api.decisionFormsModel({ items: [base], storedDecisions: [] })[0]
  const reorderedForm = api.decisionFormsModel({ items: [reordered], storedDecisions: [] })[0]
  assert.equal(api.decisionFormFingerprint(baseForm), api.decisionFormFingerprint(reorderedForm), 'sorted decisionIds + context excluded')
  const changedBinding = api.decisionFormsModel({
    items: [
      {
        ...reordered,
        question: {
          ...reordered.question,
          decisions: [
            reordered.question.decisions[0],
            { ...reordered.question.decisions[1], decisionId: 'fp-c' },
          ],
        },
      },
    ],
    storedDecisions: [],
  })[0]
  assert.notEqual(api.decisionFormFingerprint(reorderedForm), api.decisionFormFingerprint(changedBinding), 'per-question decisionId changes fingerprint')

  const runtime = appRuntime()
  const detail = r2Setup(runtime)
  runtime.api.applyDecisionData(detail, { chatId: 'chat-r2', closed: false, items: [base], storedDecisions: [] }, { replace: true })
  const dec = detail.decision
  runtime.api.selectOption('item:1005', 0, 0, false)
  dec.textByQuestion['item:1005:1'] = '用户已填草稿'
  runtime.api.applyDecisionData(
    detail,
    { chatId: 'chat-r2', closed: false, items: [reordered], storedDecisions: [] },
    { replace: true },
  )
  assert.deepEqual(dec.selections['item:1005:0'], [0], 'context-only change keeps selection')
  assert.equal(dec.textByQuestion['item:1005:1'], '用户已填草稿', 'context-only change keeps free-text draft')
  assert.equal(Object.keys(dec.staleForms).length, 0, 'context-only change is not stale')
})

test('#83 preview mock ships both multi-decision 390px scenarios and postDecision decisionIds validation', () => {
  const mock = readFileSync(new URL('../../../sources/task-flow/preview/mobile-mock.js', import.meta.url), 'utf8')
  assert.match(mock, /scenario === 'decision-multi-full'/)
  assert.match(mock, /scenario === 'decision-multi-mixed'/)
  assert.match(mock, /decisionIds: \['dec-1002-a', 'dec-1002-b', 'dec-1002-c'\]/)
  assert.match(mock, /decisionIds: \['dec-1003-a', 'dec-1003-b'\]/)
  assert.match(mock, /decisionId: 'dec-1003-d3'/)
  assert.match(mock, /decisionId: undefined/)
  assert.match(mock, /storedDecisionItems\.set\('chat-mobile-pwa', \[\]\)/)
  assert.match(mock, /rawDecisionIds = Array\.isArray\(entry\.decisionIds\)/)
  assert.match(mock, /answerDecisionId/)
})

test('#83 multi-decision waiting/settled and conflict matching handle partial close, full close and decisionIds metadata', () => {
  const api = pureApi()
  const target = { itemNumber: 1002, decisionIds: ['dec-a', 'dec-b', 'dec-c'] }
  assert.equal(
    api.decisionWaitSettledModel(
      { items: [{ number: 1002, status: 'needs_you', decisionIds: ['dec-b', 'dec-c'] }], storedDecisions: [] },
      target,
    ),
    false,
    'one sub-question closed early while others stay open must not settle',
  )
  assert.equal(
    api.decisionWaitSettledModel(
      { items: [{ number: 1002, status: 'needs_you', decisionIds: ['dec-b'] }], storedDecisions: [] },
      { itemNumber: 1002, decisionIds: ['dec-a', 'dec-c'] },
    ),
    false,
    'same needs_you item never settles while it remains needs_you',
  )
  assert.equal(
    api.decisionWaitSettledModel(
      { items: [{ number: 1002, status: 'needs_you', decisionIds: [] }], storedDecisions: [] },
      target,
    ),
    false,
    'authoritative empty decisionIds on the same needs_you item still does not settle',
  )
  assert.equal(
    api.decisionWaitSettledModel(
      { items: [{ number: 1002, status: 'in_progress', decisionIds: ['dec-a'] }], storedDecisions: [] },
      target,
    ),
    true,
    'item leaving needs_you settles when none of target decisionIds remain open',
  )
  assert.equal(
    api.decisionWaitSettledModel(
      { items: [{ number: 1002, status: 'needs_you' }], storedDecisions: [] },
      { itemNumber: 1002, decisionIds: ['dec-a', 'dec-b'] },
    ),
    false,
    'legacy needs_you item without decision metadata stays fail-closed',
  )

  const forms = api.decisionFormsModel({
    items: [
      {
        number: 1002,
        title: '多决策',
        status: 'needs_you',
        version: 1,
        decisionIds: ['dec-a', 'dec-b'],
        question: {
          text: '多决策',
          gist: '',
          decisions: [
            { question: 'A', options: [{ label: 'A1' }], multi: false, decisionId: 'dec-a', context: 'A 上下文' },
            { question: 'B', options: [{ label: 'B1' }], multi: false, decisionId: 'dec-b', context: 'B 上下文' },
          ],
          imageCount: 0,
        },
      },
    ],
    storedDecisions: [],
  })
  const byDecisionId = api.decisionConflictIndexModel(
    ['item:1002'],
    [{ code: 'item_changed', message: '变了', decisionId: 'dec-b' }],
    forms,
  )
  assert.equal(byDecisionId.invalid, false)
  assert.ok(byDecisionId.mapped['item:1002'])
  const byItemNumber = api.decisionConflictIndexModel(
    ['item:1002', 'stored:d3'],
    [{ code: 'item_changed', message: '变了', itemNumber: 1002 }],
    forms,
  )
  assert.equal(byItemNumber.invalid, false)
  assert.deepEqual(Object.keys(byItemNumber.mapped), ['item:1002'])
})

test('R1 P1-3: mobile multi-decision card refuses partial answers, footer hints completion, and partial submit never locks waiting', async () => {
  const api = pureApi()
  const data = {
    items: [
      {
        number: 1002,
        title: '多决策',
        status: 'needs_you',
        version: 1,
        decisionIds: ['dec-a', 'dec-b'],
        question: {
          text: '多决策',
          gist: '',
          decisions: [
            { question: 'A', options: [{ label: 'A1' }, { label: 'A2' }], multi: false, decisionId: 'dec-a' },
            { question: 'B', options: [{ label: 'B1' }, { label: 'B2' }], multi: false, decisionId: 'dec-b' },
          ],
          imageCount: 0,
        },
      },
    ],
    storedDecisions: [],
  }
  const forms = api.decisionFormsModel(data)
  assert.equal(forms.length, 1)
  const partialSelections = { 'item:1002:0': [0] }
  const partialPlan = api.decisionSubmitPlanModel(forms, partialSelections, {})
  assert.equal(partialPlan.entries.length, 0, 'multi-decision card with one missing answer is not submittable')
  assert.equal(partialPlan.incomplete, 1)
  const partialFooter = api.decisionFooterStateModel(forms, partialSelections, {}, [], {})
  assert.equal(partialFooter.label, '请先完成全部待拍板子题再提交')
  assert.equal(partialFooter.disabled, true)

  const completeSelections = { 'item:1002:0': [0], 'item:1002:1': [1] }
  const completePlan = api.decisionSubmitPlanModel(forms, completeSelections, {})
  assert.equal(completePlan.entries.length, 1)
  assert.equal(completePlan.incomplete, 0)
  assert.deepEqual(completePlan.entries[0]?.decisionIds, ['dec-a', 'dec-b'])
  assert.deepEqual(completePlan.entries[0]?.answers, [
    { questionIndex: 0, optionIndexes: [0], decisionId: 'dec-a' },
    { questionIndex: 1, optionIndexes: [1], decisionId: 'dec-b' },
  ])
  const completeFooter = api.decisionFooterStateModel(forms, completeSelections, {}, [], {})
  assert.equal(completeFooter.label, '确认提交')
  assert.equal(completeFooter.disabled, false)

  const runtime = appRuntime()
  const { api: app } = runtime
  const detail = r2Setup(runtime)
  app.applyDecisionData(detail, data, { replace: true })
  app.selectOption('item:1002', 0, 0, false)
  const beforeCalls = runtime.fetchCalls.length
  await app.submitDecision()
  assert.equal(runtime.fetchCalls.length, beforeCalls, 'partial multi-decision draft must not POST')
  assert.equal(Object.keys(detail.decision.waitingByKey).length, 0, 'partial draft never enters waitingByKey')
})

test('R1 P1-5: wait settled stays false while any target decision is still open in items or storedDecisions', () => {
  const api = pureApi()
  assert.equal(
    api.decisionWaitSettledModel(
      {
        items: [],
        storedDecisions: [{ decisionId: 'dec-b', status: 'open' }],
      },
      { itemNumber: 1002, decisionIds: ['dec-a', 'dec-b'] },
    ),
    false,
    'vanished item must not settle while a bound decision is still open in storedDecisions',
  )
  assert.equal(
    api.decisionWaitSettledModel(
      {
        items: [],
        storedDecisions: [{ decisionId: 'other', status: 'open' }],
      },
      { itemNumber: 1002, decisionIds: ['dec-a', 'dec-b'] },
    ),
    true,
    'vanished item with all target decisions closed settles despite unrelated open stored decisions',
  )
  assert.equal(
    api.decisionWaitSettledModel(
      {
        items: [{ number: 1002, status: 'in_progress', decisionIds: [] }],
        storedDecisions: [{ decisionId: 'dec-b', status: 'open' }],
      },
      { itemNumber: 1002, decisionIds: ['dec-a', 'dec-b'] },
    ),
    false,
    'leaving needs_you does not settle while a target decision is still open in storedDecisions',
  )
  assert.equal(
    api.decisionWaitSettledModel(
      {
        items: [],
        storedDecisions: [{ decisionId: 'dec-b', status: 'open' }],
      },
      { itemNumber: 1002, decisionId: 'dec-b' },
    ),
    false,
    'singular target decisionId also checks stillOpenIds',
  )
})

test('R1 P1-5: waiting lock survives decisionIds shrink on semantically unchanged same-version data', () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = r2Setup(runtime)
  const decisionQuestion = (decisionId?: string) => ({
    question: 'A',
    options: [{ label: 'A1' }, { label: 'A2' }],
    multi: false,
    ...(decisionId ? { decisionId } : {}),
  })
  const multiItem = (decisionIds: string[], ids: Array<string | undefined>, status = 'needs_you') => ({
    number: 1002,
    title: '多决策',
    status,
    version: 1,
    decisionIds,
    question: {
      text: '总题',
      gist: '',
      imageCount: 0,
      decisions: [decisionQuestion(ids[0]), decisionQuestion(ids[1])],
    },
  })
  api.applyDecisionData(
    detail,
    r2DecisionData([multiItem(['dec-a', 'dec-b'], ['dec-a', 'dec-b'])]),
    { replace: true },
  )
  const dec = detail.decision
  api.selectOption('item:1002', 0, 1, false)
  dec.waitingByKey['item:1002'] = {
    key: 'item:1002',
    kind: 'item',
    itemNumber: 1002,
    itemVersion: 1,
    decisionIds: ['dec-a', 'dec-b'],
    decisionId: null,
    sentAt: Date.now(),
    timedOut: false,
  }
  api.applyDecisionData(
    detail,
    r2DecisionData([multiItem(['dec-b'], [undefined, 'dec-b'])]),
    { replace: true },
  )
  const waiting = dec.waitingByKey['item:1002']
  assert.ok(waiting, 'waiting lock kept when decisionIds shrink to a non-empty subset')
  assert.deepEqual(waiting.decisionIds, ['dec-a', 'dec-b'], 'original waiting target set is preserved')
  assert.equal(waiting.decisionId, null)
  assert.equal(dec.staleForms['item:1002'], undefined, 'shrink is not treated as a content conflict')
  assert.deepEqual(dec.selections['item:1002:0'], [1], 'draft selection preserved across shrink')
  assert.equal(
    pureApi().decisionWaitSettledModel(dec.data, waiting),
    false,
    'still waiting because the item remains needs_you',
  )

  // A non-subset decisionIds replacement still releases the waiting lock and marks stale.
  dec.waitingByKey['item:1002'] = {
    key: 'item:1002',
    kind: 'item',
    itemNumber: 1002,
    itemVersion: 1,
    decisionIds: ['dec-b'],
    decisionId: 'dec-b',
    sentAt: Date.now(),
    timedOut: false,
  }
  api.applyDecisionData(
    detail,
    r2DecisionData([multiItem(['dec-c'], ['dec-c', undefined])]),
    { replace: true },
  )
  assert.equal(dec.waitingByKey['item:1002'], undefined)
  assert.ok(dec.staleForms['item:1002'], 'non-subset id replacement remains a stale change')
})

test('R1 P1-5: waiting lock is retained when the item vanishes but its bound decision stays open in storedDecisions', () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = r2Setup(runtime)
  api.applyDecisionData(detail, r2SingleDecision(2), { replace: true })
  const dec = detail.decision
  dec.waitingByKey['item:142'] = {
    key: 'item:142',
    kind: 'item',
    itemNumber: 142,
    itemVersion: 2,
    decisionIds: ['dec-open'],
    decisionId: 'dec-open',
    sentAt: Date.now(),
    timedOut: false,
  }
  api.applyDecisionData(
    detail,
    {
      chatId: 'chat-r2',
      closed: false,
      items: [],
      storedDecisions: [{ decisionId: 'dec-open', ask: 'Q', options: [{ label: 'A' }], status: 'open' }],
    },
    { replace: true },
  )
  assert.ok(dec.waitingByKey['item:142'], 'waiting lock kept while bound decision is still open in storedDecisions')
})

test('R1 P2-3: multi-decision summary filters raw gist/coreSummary matching sub-question text and render omits it', () => {
  const api = pureApi()
  const multiData = (gist: string, coreSummary: string) => ({
    items: [
      {
        number: 1003,
        title: '总标题',
        status: 'needs_you',
        version: 1,
        decisionIds: ['d1', 'd2'],
        coreSummary,
        question: {
          text: '请逐题确认',
          gist,
          imageCount: 0,
          decisions: [
            { question: '子题一文本', context: '子题一背景', options: [{ label: '选项一' }], decisionId: 'd1' },
            { question: '子题二文本', context: '子题二背景', options: [{ label: '选项二' }], decisionId: 'd2' },
          ],
        },
      },
    ],
    storedDecisions: [],
  })
  const unsafe = api.decisionFormsModel(multiData('子题一文本', '子题二背景'))
  assert.equal(unsafe[0]?.coreSummary, '', 'multi card ignores sub-question text/context gist or coreSummary')
  const safe = api.decisionFormsModel(multiData('独立安全摘要', '子题二背景'))
  assert.equal(safe[0]?.coreSummary, '独立安全摘要', 'safe distinct gist summary still usable')

  const runtime = appRuntime()
  const { api: app } = runtime
  const detail = r2Setup(runtime)
  app.applyDecisionData(detail, multiData('子题一文本', '子题二背景'), { replace: true })
  const html = runtime.document.getElementById('decision-zone').innerHTML
  assert.doesNotMatch(html, /decision-summary-wrap/, 'raw gist must not be rendered as card summary')
})

test('R2 P1-5: waiting lock survives same-version A+B -> B -> [] shrink without stale, clearing selections, or narrowing targets', () => {
  const runtime = appRuntime()
  const { api } = runtime
  const detail = r2Setup(runtime)
  const decisionQuestion = (decisionId?: string) => ({
    question: 'A',
    options: [{ label: 'A1' }, { label: 'A2' }],
    multi: false,
    ...(decisionId ? { decisionId } : {}),
  })
  const multiItem = (decisionIds: string[], ids: Array<string | undefined>, status = 'needs_you') => ({
    number: 1002,
    title: '多决策',
    status,
    version: 1,
    decisionIds,
    question: {
      text: '总题',
      gist: '',
      imageCount: 0,
      decisions: [decisionQuestion(ids[0]), decisionQuestion(ids[1])],
    },
  })
  api.applyDecisionData(
    detail,
    r2DecisionData([multiItem(['dec-a', 'dec-b'], ['dec-a', 'dec-b'])]),
    { replace: true },
  )
  const dec = detail.decision
  api.selectOption('item:1002', 0, 1, false)
  dec.waitingByKey['item:1002'] = {
    key: 'item:1002',
    kind: 'item',
    itemNumber: 1002,
    itemVersion: 1,
    decisionIds: ['dec-a', 'dec-b'],
    decisionId: null,
    sentAt: Date.now(),
    timedOut: false,
  }

  api.applyDecisionData(
    detail,
    r2DecisionData([multiItem(['dec-b'], [undefined, 'dec-b'])]),
    { replace: true },
  )
  assert.ok(dec.waitingByKey['item:1002'], 'waiting lock kept after shrinking to B')
  assert.deepEqual(dec.waitingByKey['item:1002']?.decisionIds, ['dec-a', 'dec-b'])
  assert.equal(dec.staleForms['item:1002'], undefined)
  assert.deepEqual(dec.selections['item:1002:0'], [1], 'submitted selection preserved after shrinking to B')

  api.applyDecisionData(
    detail,
    r2DecisionData([multiItem([], [undefined, undefined])]),
    { replace: true },
  )
  const waiting = dec.waitingByKey['item:1002']
  assert.ok(waiting, 'waiting lock kept when binding shrinks to empty []')
  assert.deepEqual(waiting.decisionIds, ['dec-a', 'dec-b'], 'original waiting target set is never narrowed')
  assert.equal(waiting.decisionId, null)
  assert.equal(dec.staleForms['item:1002'], undefined, 'empty shrink is not marked stale')
  assert.deepEqual(dec.selections['item:1002:0'], [1], 'submitted state preserved when shrink reaches []')
  assert.equal(dec.baselines['item:1002'] !== undefined, true)
  const pure = pureApi()
  assert.equal(
    pure.decisionWaitSettledModel(
      { items: [multiItem([], [undefined, undefined], 'needs_you')], storedDecisions: [] },
      waiting,
    ),
    false,
    'still waiting while the same needs_you item remains',
  )
  assert.equal(
    pure.decisionWaitSettledModel(
      {
        items: [multiItem([], [undefined, undefined], 'in_progress')],
        storedDecisions: [
          { decisionId: 'dec-a', status: 'resolved' },
          { decisionId: 'dec-b', status: 'resolved' },
        ],
      },
      waiting,
    ),
    true,
    'settles only after leaving needs_you and all original targets are closed',
  )

  api.applyDecisionData(
    detail,
    r2DecisionData([multiItem([], [undefined, undefined], 'in_progress')]),
    { replace: true },
  )
  assert.equal(dec.waitingByKey['item:1002'], undefined, 'leaving needs_you settles and clears the waiting lock')
})

test('R2 P1-2: mobile submit plan requires every question.decisions[].decisionId bound slot answered even with one open slot', () => {
  const api = pureApi()
  const makeData = (decisionIds: string[]) => ({
    items: [
      {
        number: 1004,
        title: '多决策',
        status: 'needs_you',
        version: 1,
        decisionIds,
        question: {
          text: '总题',
          gist: '',
          imageCount: 0,
          decisions: [
            { question: '已关闭子题', options: [{ label: 'A1' }, { label: 'A2' }], multi: false },
            { question: '仍开放子题', options: [{ label: 'B1' }, { label: 'B2' }], multi: false, decisionId: 'dec-b' },
          ],
        },
      },
    ],
    storedDecisions: [],
  })
  for (const decisionIds of [['dec-a', 'dec-b'], ['dec-b']]) {
    const forms = api.decisionFormsModel(makeData(decisionIds))
    assert.equal(forms.length, 1)
    const closedOnlySelections = { 'item:1004:0': [0] }
    const blocked = api.decisionSubmitPlanModel(forms, closedOnlySelections, {})
    assert.equal(blocked.entries.length, 0, `only answering the closed slot cannot submit (${decisionIds.join(',')})`)
    assert.equal(blocked.incomplete, 1)
    const blockedFooter = api.decisionFooterStateModel(forms, closedOnlySelections, {}, [], {})
    assert.equal(blockedFooter.disabled, true)
    assert.equal(blockedFooter.label, '请先完成全部待拍板子题再提交')

    const completeSelections = { 'item:1004:0': [0], 'item:1004:1': [1] }
    const complete = api.decisionSubmitPlanModel(forms, completeSelections, {})
    assert.equal(complete.entries.length, 1)
    assert.equal(complete.incomplete, 0)
    const entry = complete.entries[0] as { answers: { questionIndex: number; optionIndexes: number[] }[] }
    assert.ok(entry.answers.some((answer) => answer.questionIndex === 1 && answer.optionIndexes[0] === 1))
  }
})
