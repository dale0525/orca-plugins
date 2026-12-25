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
  needsYouContextPath: (chatId: string, opts?: { source?: string; limit?: number; decisionId?: string }) => string
  needsYouNextLimit: (current: number) => number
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
    `${block}; return { botAvatarRef, botAvatarUrl, avatarIsNegative, activeParticipants, flattenActiveWorkers, participantDirectWorkers, participantDirectWorkerCount, formatDurationMs, sessionSwitcherModel, needsYouContextPath, needsYouNextLimit, workerTranscriptPath, formatWorkerTime, transcriptViewState, needsSpeakerLabel, normalizeNeedsText, isNeedsStructured, needsSourceHops, needsSpeakerModel, needsCoreModel, needsTimelineModel }`,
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
  assert.match(js, /decision-switcher/)
  assert.match(js, /\/api\/worker\/\$\{encodeURIComponent/)
  assert.match(js, /needs-you-context/)
  assert.match(js, /session-switcher/)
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
  const js = read('app.js')
  assert.match(js, /contextQuery\.decisionId = activeForm\.decisionId/, 'loadNeedsContext binds the active decisionId')
  assert.match(js, /contextQuery\.itemNumber = activeForm\.itemNumber/, 'loadNeedsContext binds the active itemNumber')
  assert.match(js, /dec\.activeKey = forms\[next\]\.key\s*\n\s*renderDecisionZone\(\)\s*\n\s*void loadNeedsContext\(\)/, 'switching decisions refetches the explanation')
})

test('M2 needs-you renders a sticky 44px 确认提交 footer bound to the active decision (no inline card submit)', () => {
  const js = read('app.js')
  const css = read('app.css')
  assert.match(js, /class="decision-footer"/, 'the confirm submit wraps in a sticky footer container')
  assert.match(js, /确认提交/, 'the sticky CTA reads 确认提交')
  assert.doesNotMatch(js, /确认拍板并发送/, 'the old inline card submit is removed')
  assert.match(js, /data-action="submit-decision"[\s\S]*?formAttrs\(activeForm\)/, 'the footer submit carries the active decision formAttrs')
  assert.match(js, /zone\.innerHTML = decisionZoneHtml\(card\)\s*\n\s*renderFooter\(\)/, 'renderDecisionZone refreshes the footer')
  assert.match(css, /\.decision-footer\s*\{[\s\S]*?display:\s*block/)
  assert.match(css, /\.decision-submit[\s\S]*?min-height:\s*44px/)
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

test('P1-A: the sticky 确认提交 bar follows decision forms on any lane (blocked included), and conflict disables it', () => {
  const js = read('app.js')
  assert.match(js, /function hasDecisionForms\(card\)/, 'a single decision-forms predicate exists')
  assert.doesNotMatch(js, /card\.lane === 'needs_confirm' && dec\)/, 'the lane-gated decision footer condition is gone')
  // has-decision padding follows the same predicate as the footer
  assert.match(js, /detail-scroll tf-scroll\$\{hasDecisionForms\(card\) \? ' has-decision' : ''\}/)
  // disabled also covers conflict; signature carries conflict so the early-return can kick in
  assert.match(js, /const disabled = dec\.submitting \|\| dec\.waiting \|\| dec\.conflict \|\| state\.disconnected/)
  assert.match(js, /decision:\$\{card\.cardId\}:\$\{activeForm\.key\}[\s\S]*?dec\.conflict \? '1' : '0'/)
  assert.match(js, /footer\.dataset\.signature === signature && footer\.querySelector\('\.decision-submit'\)/)
  // the decision branch runs before the missing-chatId guard, so a blocked card without chatId keeps its submit bar
  assert.match(js, /if \(hasDecisionForms\(card\)\) \{[\s\S]*?decision-submit[\s\S]*?return\n\s*\}\n\s*if \(decisionScroller\) decisionScroller\.classList\.remove\('has-decision'\)\n\s*const chatId =/)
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
  // P2: the source-Bot segmented tab exposes the full bot name via title for narrow-screen truncation
  assert.match(js, /data-source="downstream" title="来源 Bot 原话（\$\{esc\(sourceBotName\)\}）"/)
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

test('M2-v2 HTML/CSS wires source chain, pinned core card, collapsed timeline #index, decision anchor and fallback', () => {
  const js = read('app.js')
  const css = read('app.css')
  assert.match(js, /isNeedsStructured\(exp\)/)
  assert.match(js, /needsSourceHops\(exp\)/)
  assert.match(js, /class="needs-chain" aria-label="来源脉络"/)
  assert.match(js, /class="needs-chain__arrow" aria-hidden="true">→</)
  assert.match(js, /kind: 'botAvatar', botId: speaker\.botId/)
  assert.match(js, /hydrateAvatarImages\(zone\)/)
  assert.match(js, /最新 · 对应下方选项/)
  assert.match(js, /aria-label="最新待拍板重点"/)
  assert.match(js, /renderMarkdown\(core\.bodyMarkdown\)/)
  assert.match(js, /needs-core__summary/)
  assert.match(js, /前序对话脉络（\$\{items\.length\} 条）▾/)
  assert.match(js, /data-action="toggle-needs-timeline"/)
  assert.match(js, /data-action="needs-earlier"[\s\S]*?展开更早对话/)
  assert.match(js, /#\$\{item\.index \+ 1\}/)
  assert.match(js, /timelineOpen: false/)
  assert.match(js, /case 'toggle-needs-timeline'/)
  assert.match(js, /基于以上说明，请拍板：/)
  assert.match(js, /currentCoreSummary\(\) \? ' hidden' : ''/)
  assert.match(js, /选项前 Bot 说明/)
  assert.match(css, /\.needs-core\s*\{[\s\S]*?border-left:\s*3px solid var\(--tf-needs-accent\)/)
  assert.match(css, /\.needs-core__badge\s*\{[\s\S]*?background:\s*var\(--tf-needs-badge-bg\)/)
  assert.match(css, /\.needs-core__summary\s*\{[\s\S]*?background:\s*var\(--tf-lane\)/)
  assert.match(css, /\.needs-timeline__list::before/)
  assert.match(css, /\.needs-timeline__index\s*\{[^}]*display:\s*inline/)
  assert.doesNotMatch(css, /\.needs-timeline__index\s*\{[^}]*display:\s*none/)
  assert.match(css, /--tf-needs-head-bg:\s*#eff6ff/i)
  assert.match(css, /--tf-needs-head-bg:\s*#1b2537/i)
})

test('mobile preview mock ships structured needs-you samples with mixed timestamp entries and no private paths', () => {
  const mock = readFileSync(new URL('../../../sources/task-flow/preview/mobile-mock.js', import.meta.url), 'utf8')
  assert.match(mock, /sourceChain:/)
  assert.match(mock, /coreSummary:/)
  assert.match(mock, /speakerKind: 'owner'/)
  assert.match(mock, /speakerKind: 'bot'/)
  assert.match(mock, /speakerBotId: 'bot-pm'/)
  assert.match(mock, /speakerBotId: 'bot-orchestrator'/)
  assert.match(mock, /isCore: true/)
  assert.match(mock, /isLatest: true/)
  assert.match(mock, /这里是\*\*示例\*\*解释正文/, 'legacy default sample remains for fallback preview')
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
