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
  formatDurationMs: (ms: number) => string
  sessionSwitcherModel: (
    card: unknown,
    current: unknown,
  ) => { kind: string; chatId?: string; dispatchId?: string; label: string }[]
  needsYouContextPath: (chatId: string, opts?: { source?: string; limit?: number; decisionId?: string }) => string
  needsYouNextLimit: (current: number) => number
  workerTranscriptPath: (dispatchId: string, limit?: number) => string
  transcriptViewState: (worker: unknown) => string
}

function pureApi(): PureApi {
  const source = read('app.js')
  const start = source.indexOf('pure helpers (unit-test seam)')
  const end = source.indexOf('end pure helpers')
  assert.ok(start >= 0 && end > start, 'the pure-helper block markers exist')
  const block = source.slice(source.indexOf('\n', start) + 1, source.lastIndexOf('\n', end))
  const factory = new Function(
    `${block}; return { botAvatarRef, botAvatarUrl, avatarIsNegative, activeParticipants, flattenActiveWorkers, formatDurationMs, sessionSwitcherModel, needsYouContextPath, needsYouNextLimit, workerTranscriptPath, transcriptViewState }`,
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
  // P2: the source-Bot segmented tab exposes the full bot name via title for narrow-screen truncation
  assert.match(js, /data-source="downstream" title="来源 Bot 原话（\$\{esc\(sourceBotName\)\}）"/)
})
