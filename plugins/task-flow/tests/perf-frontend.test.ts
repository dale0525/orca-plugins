import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { hydrateBotAvatars } from '../src/ui/bot-avatars.ts'
import { botListSignature, mountSettingsDrawer } from '../src/ui/drawer.ts'
import { mountWatchdogDrawer, watchdogDrawerSignature } from '../src/ui/watchdog-drawer.ts'
import type { LegacyWindowItem, Snapshot, WatchdogAlert, WatchdogView } from '../src/protocol.ts'

/* ------------------------------------------------------------------ CSS contract */

const SRC_ROOT = fileURLToPath(new URL('../src', import.meta.url))

function cssFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...cssFiles(path))
    else if (entry.name.endsWith('.css')) found.push(path)
  }
  return found
}

type CssRule = { file: string; selector: string; body: string }

function cssRules(): CssRule[] {
  const rules: CssRule[] = []
  for (const file of cssFiles(SRC_ROOT)) {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      rules.push({ file, selector: match[1]!.trim(), body: match[2]! })
    }
  }
  return rules
}

test('overlay backdrops never use backdrop-filter', () => {
  const rules = cssRules()
  const files = cssFiles(SRC_ROOT)
  for (const file of files) {
    const css = readFileSync(file, 'utf8')
    assert.doesNotMatch(css, /backdrop-filter\s*:/, `${file} must not blur the whole board`)
  }
  for (const selector of ['.tf-modal-backdrop', '.tf-drawer-backdrop']) {
    const matched = rules.filter((rule) => rule.selector.split(',').some((part) => part.trim() === selector))
    assert.ok(matched.length > 0, `${selector} rule must exist`)
    for (const rule of matched) {
      assert.doesNotMatch(rule.body, /backdrop-filter/, `${selector} must not use backdrop-filter`)
    }
  }
})

test('the locked board pauses every animation behind the overlay, scoped to the board', () => {
  const rules = cssRules()
  const locked = rules.filter((rule) => rule.selector.includes('.tf-board.tf-locked'))
  assert.ok(locked.length > 0, 'a .tf-board.tf-locked rule must exist')
  const paused = locked.filter((rule) => /animation-play-state\s*:\s*paused/.test(rule.body))
  assert.ok(paused.length > 0, '.tf-board.tf-locked must pause animations')
  for (const selectorPart of ['*', '*::before', '*::after']) {
    assert.ok(
      paused.some((rule) => rule.selector.includes(`.tf-board.tf-locked ${selectorPart}`)),
      `the pause rule must cover ${selectorPart}`,
    )
  }
  for (const rule of paused) {
    assert.ok(
      rule.selector.split(',').every((part) => part.trim().startsWith('.tf-board.tf-locked')),
      'the animation pause must never leak onto overlay spinners',
    )
  }
})

/* ------------------------------------------------------------------ bot avatar negative cache */

function fakeAvatarElement(botId: string, fingerprint: string) {
  const classes = new Set(['tf-avatar--initials'])
  const attributes = new Set(['data-bot-avatar'])
  const element = {
    dataset: { botId, fingerprint },
    innerHTML: '',
    classList: {
      remove: (name: string) => classes.delete(name),
      add: (name: string) => classes.add(name),
      [Symbol.iterator]: () => classes[Symbol.iterator](),
    },
    removeAttribute: (name: string) => attributes.delete(name),
    classes,
    attributes,
  }
  return element
}

const flushMicrotasks = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

test('a failed avatar lookup is negatively cached for 60s, then retried and cached on success', async () => {
  const previousDocument = globalThis.document
  const mounted: ReturnType<typeof fakeAvatarElement>[] = []
  ;(globalThis as { document?: unknown }).document = {
    querySelectorAll: () => mounted,
  }
  try {
    let clock = 1_000_000
    let calls = 0
    let mode: 'fail' | 'ok' = 'fail'
    const fetchAvatar = async () => {
      calls += 1
      if (mode === 'fail') throw new Error('offline')
      return { dataUrl: 'data:image/png;base64,AAAA', fingerprint: 'fp1' }
    }
    const botId = `bot-negative-ttl-${Date.now()}`
    const element = fakeAvatarElement(botId, 'fp1')
    mounted.push(element)
    const root = { querySelectorAll: () => [element] } as unknown as ParentNode

    hydrateBotAvatars(root, fetchAvatar, { now: () => clock })
    await flushMicrotasks()
    assert.equal(calls, 1, 'first render fetches once')

    hydrateBotAvatars(root, fetchAvatar, { now: () => clock })
    await flushMicrotasks()
    assert.equal(calls, 1, 'an immediate re-render must not retry inside the TTL')

    clock += 59_999
    hydrateBotAvatars(root, fetchAvatar, { now: () => clock })
    await flushMicrotasks()
    assert.equal(calls, 1, 'still inside the 60s negative TTL')

    mode = 'ok'
    clock += 2
    hydrateBotAvatars(root, fetchAvatar, { now: () => clock })
    await flushMicrotasks()
    assert.equal(calls, 2, 'after the TTL expires the lookup is retried')
    assert.match(element.innerHTML, /<img class="tf-avatar__img"/)
    assert.equal(element.attributes.has('data-bot-avatar'), false)
  } finally {
    ;(globalThis as { document?: unknown }).document = previousDocument
  }
})

test('a resolved empty avatar is negatively cached too', async () => {
  const previousDocument = globalThis.document
  ;(globalThis as { document?: unknown }).document = { querySelectorAll: () => [] }
  try {
    const clock = 5_000_000
    let calls = 0
    const fetchAvatar = async () => {
      calls += 1
      return { dataUrl: null, fingerprint: 'fp-empty' }
    }
    const botId = `bot-negative-empty-${Date.now()}`
    const element = fakeAvatarElement(botId, 'fp-empty')
    const root = { querySelectorAll: () => [element] } as unknown as ParentNode
    hydrateBotAvatars(root, fetchAvatar, { now: () => clock })
    await flushMicrotasks()
    hydrateBotAvatars(root, fetchAvatar, { now: () => clock })
    await flushMicrotasks()
    assert.equal(calls, 1, 'a bot with no avatar is not refetched on every render')
  } finally {
    ;(globalThis as { document?: unknown }).document = previousDocument
  }
})

/* ------------------------------------------------------------------ drawer no-op refresh */

type FakeRoot = {
  root: HTMLElement
  writes: () => number
  selectWrites: () => number
  resetSelectWrites: () => void
}

function createFakeRoot(): FakeRoot {
  let html = ''
  let htmlWrites = 0
  let selectWrites = 0
  const classes = new Set<string>()
  const selects = new Map<string, { value: string; innerHTML: string }>()
  const panel = { focus: () => undefined }
  const root = {
    get innerHTML() {
      return html
    },
    set innerHTML(value: string) {
      html = value
      htmlWrites += 1
    },
    classList: {
      add: (name: string) => classes.add(name),
      remove: (name: string) => classes.delete(name),
      toggle: (name: string, on?: boolean) => (on === undefined ? classes.has(name) ? classes.delete(name) : classes.add(name) : on ? classes.add(name) : classes.delete(name)),
      contains: (name: string) => classes.has(name),
    },
    addEventListener: () => undefined,
    querySelector: (selector: string) => {
      if (selector === '.tf-drawer') return panel
      const match = /^\[data-field="(.+)"\]$/.exec(selector)
      if (!match) return null
      const field = match[1]!
      let select = selects.get(field)
      if (!select) {
        let value = ''
        let selectHtml = ''
        select = {
          get value() {
            return value
          },
          set value(next: string) {
            value = next
          },
          get innerHTML() {
            return selectHtml
          },
          set innerHTML(next: string) {
            selectHtml = next
            selectWrites += 1
          },
        }
        selects.set(field, select)
      }
      return select
    },
    querySelectorAll: () => [],
  }
  return {
    root: root as unknown as HTMLElement,
    writes: () => htmlWrites,
    selectWrites: () => selectWrites,
    resetSelectWrites: () => {
      selectWrites = 0
    },
  }
}

function withFakeDocument(run: () => void): void {
  const previousDocument = globalThis.document
  const previousHTMLElement = globalThis.HTMLElement
  ;(globalThis as { document?: unknown }).document = {
    addEventListener: () => undefined,
    activeElement: null,
  }
  ;(globalThis as { HTMLElement?: unknown }).HTMLElement = class {}
  try {
    run()
  } finally {
    ;(globalThis as { document?: unknown }).document = previousDocument
    ;(globalThis as { HTMLElement?: unknown }).HTMLElement = previousHTMLElement
  }
}

test('settings drawer refresh skips rewriting bot selects when the bot list is unchanged', () => {
  withFakeDocument(() => {
    let bots = [{ id: 'b1', name: 'Alpha' }]
    const fake = createFakeRoot()
    const drawer = mountSettingsDrawer(fake.root, {
      snapshot: () => ({ bots, settings: {} }) as unknown as Snapshot,
      onSaved: () => undefined,
    })
    drawer.open()
    assert.equal(fake.writes(), 1, 'open renders once')
    fake.resetSelectWrites()

    drawer.refresh()
    assert.equal(fake.selectWrites(), 0, 'unchanged bots must not rewrite either select')
    assert.equal(fake.writes(), 1)

    bots = [...bots, { id: 'b2', name: 'Beta' }]
    drawer.refresh()
    assert.equal(fake.selectWrites(), 2, 'a changed bot list rewrites both selects')
    assert.equal(fake.writes(), 1, 'only the selects are touched')
    drawer.close()
  })
})

test('botListSignature tracks the fields the selects render', () => {
  assert.equal(botListSignature([{ id: 'a', name: 'A' }]), botListSignature([{ id: 'a', name: 'A' }]))
  assert.notEqual(botListSignature([{ id: 'a', name: 'A' }]), botListSignature([{ id: 'a', name: 'B' }]))
  assert.notEqual(botListSignature([{ id: 'a', name: 'A' }]), botListSignature([]))
  assert.equal(botListSignature(undefined), botListSignature([]))
})

/* ------------------------------------------------------------------ watchdog drawer no-op refresh */

function alertStub(overrides: Partial<WatchdogAlert> = {}): WatchdogAlert {
  return {
    id: 'alert-1',
    kind: 'worker_stalled_or_orphan',
    subKind: 'reclaimable_worker',
    severity: 'warning',
    title: '可安全释放的残留 Worker',
    detail: 'worker detail',
    remediationMode: 'auto_release_worker',
    detectedAt: 1000,
    attempts: 0,
    maxAttempts: 2,
    status: 'open',
    ...overrides,
  }
}

function watchdogSnapshot(watchdog: WatchdogView): Snapshot {
  return {
    settings: { orchestratorBot: '' },
    bots: [],
    watchdog,
  } as unknown as Snapshot
}

test('watchdog drawer refresh skips rebuilding root.innerHTML while the rendered content is unchanged', () => {
  const realDateNow = Date.now
  Date.now = () => 1_100_000
  try {
    withFakeDocument(() => {
      let watchdog: WatchdogView = {
        enabled: true,
        lastScanAt: 1_000_000,
        alerts: [alertStub({ detectedAt: 1_000_000 })],
        counts: { total: 1, critical: 0, warning: 1 },
      }
      let locks = 0
      const fake = createFakeRoot()
      const drawer = mountWatchdogDrawer(fake.root, {
        snapshot: () => watchdogSnapshot(watchdog),
        onLockChange: () => {
          locks += 1
        },
        onWatchdog: () => undefined,
        onJump: () => undefined,
      })
      drawer.open()
      assert.equal(fake.writes(), 1, 'open renders once')
      assert.equal(locks, 1)

      // Volatile clocks change on every snapshot rebuild but the minute-level labels stay the same.
      watchdog = {
        ...watchdog,
        lastScanAt: 1_005_000,
        alerts: [{ ...alertStub(), detectedAt: 1_005_000 }],
      }
      drawer.refresh()
      assert.equal(fake.writes(), 1, 'unchanged content must not rebuild the drawer DOM')

      watchdog = { ...watchdog, alerts: [alertStub({ status: 'ignored', detectedAt: 1_005_000 })] }
      drawer.refresh()
      assert.equal(fake.writes(), 2, 'a real alert status change still repaints')

      drawer.close()
      assert.equal(locks, 2)
    })
  } finally {
    Date.now = realDateNow
  }
})

test('watchdog drawer repaints when a displayed relative-time label crosses a minute', () => {
  const realDateNow = Date.now
  let now = 1_061_000
  Date.now = () => now
  try {
    withFakeDocument(() => {
      const watchdog: WatchdogView = {
        enabled: true,
        lastScanAt: 1_000_000,
        alerts: [alertStub({ detectedAt: 1_000_000 })],
        counts: { total: 1, critical: 0, warning: 1 },
      }
      const fake = createFakeRoot()
      const drawer = mountWatchdogDrawer(fake.root, {
        snapshot: () => watchdogSnapshot(watchdog),
        onLockChange: () => undefined,
        onWatchdog: () => undefined,
        onJump: () => undefined,
      })
      drawer.open()
      assert.equal(fake.writes(), 1)

      now += 30_000
      drawer.refresh()
      assert.equal(fake.writes(), 1, 'the same minute label still skips the innerHTML rewrite')

      now += 31_000
      drawer.refresh()
      assert.equal(fake.writes(), 2, 'crossing to the next minute label repaints the drawer')
      drawer.close()
    })
  } finally {
    Date.now = realDateNow
  }
})

test('watchdogDrawerSignature ignores volatile clocks but tracks alert state and minute labels', () => {
  const base: WatchdogView = {
    enabled: true,
    lastScanAt: 1000,
    alerts: [alertStub()],
    counts: { total: 1, critical: 0, warning: 1 },
  }
  const extras = { delegateTo: '', busy: false, notice: null, noticeChatId: null, error: null, now: 1_100_000 }
  const later: WatchdogView = {
    ...base,
    lastScanAt: 8888,
    alerts: [alertStub({ detectedAt: 8888 })],
  }
  assert.equal(watchdogDrawerSignature({ watchdog: base, ...extras }), watchdogDrawerSignature({ watchdog: later, ...extras }))
  const changed: WatchdogView = { ...base, alerts: [alertStub({ status: 'ignored' })] }
  assert.notEqual(
    watchdogDrawerSignature({ watchdog: base, ...extras }),
    watchdogDrawerSignature({ watchdog: changed, ...extras }),
  )
  assert.notEqual(
    watchdogDrawerSignature({ watchdog: base, ...extras }),
    watchdogDrawerSignature({ watchdog: base, ...extras, now: 1_160_000 }),
    'crossing a minute boundary changes the displayed relative time and therefore the signature',
  )
})


test('watchdogDrawerSignature tracks legacy windows, ignored state and expanded state', () => {
  const base: WatchdogView = {
    enabled: true,
    lastScanAt: 1000,
    alerts: [],
    counts: { total: 0, critical: 0, warning: 0, info: 0 },
  }
  const legacy: LegacyWindowItem[] = [
    {
      chatId: 'chat-a',
      botName: '接口工程师',
      sessionTitle: '死请求会话',
      reasonKind: 'platform_locked',
      reasonText: '该窗口被宿主系统锁死',
      source: 'cleanup',
      detectedAt: 1000,
    },
  ]
  const extras = {
    watchdog: base,
    delegateTo: '',
    busy: false,
    notice: null,
    noticeChatId: null,
    error: null,
    now: 1_100_000,
    legacyWindows: legacy,
    legacyIgnoredChatIds: [] as string[],
    legacyExpanded: false,
  }
  assert.equal(watchdogDrawerSignature(extras), watchdogDrawerSignature({ ...extras }))
  assert.notEqual(
    watchdogDrawerSignature(extras),
    watchdogDrawerSignature({ ...extras, legacyIgnoredChatIds: ['chat-a'] }),
    'ignoring a legacy window must change the signature',
  )
  assert.notEqual(
    watchdogDrawerSignature(extras),
    watchdogDrawerSignature({ ...extras, legacyExpanded: true }),
    'expanding the legacy group must change the signature',
  )
  assert.notEqual(
    watchdogDrawerSignature(extras),
    watchdogDrawerSignature({
      ...extras,
      legacyWindows: [{ ...legacy[0]!, reasonText: '重测关闭仍被拒绝' }],
    }),
    'updating a legacy reason must change the signature',
  )
})

test('watchdog drawer repaints when legacy windows or their ignored state change', () => {
  const realDateNow = Date.now
  Date.now = () => 1_100_000
  try {
    withFakeDocument(() => {
      const watchdog: WatchdogView = {
        enabled: true,
        lastScanAt: 1_000_000,
        alerts: [],
        counts: { total: 0, critical: 0, warning: 0, info: 0 },
      }
      let snapshot = {
        settings: { orchestratorBot: '' },
        bots: [],
        watchdog,
        legacyWindows: [
          {
            chatId: 'chat-a',
            botName: '接口工程师',
            sessionTitle: '死请求会话',
            reasonKind: 'platform_locked',
            reasonText: '该窗口被宿主系统锁死',
            source: 'cleanup',
            detectedAt: 1_000_000,
          },
        ],
        legacyIgnoredChatIds: [],
      } as unknown as Snapshot
      const fake = createFakeRoot()
      const drawer = mountWatchdogDrawer(fake.root, {
        snapshot: () => snapshot,
        onWatchdog: () => undefined,
        onJump: () => undefined,
      })
      drawer.open()
      assert.equal(fake.writes(), 1)
      assert.match(fake.root.innerHTML, /aria-expanded="false"/)
      assert.match(fake.root.innerHTML, /底层遗留窗口（已隔离 · 暂停重试）/)
      drawer.refresh()
      assert.equal(fake.writes(), 1, 'unchanged legacy content must not repaint')

      snapshot = {
        ...snapshot,
        legacyWindows: [
          ...(snapshot.legacyWindows ?? []),
          {
            chatId: 'chat-b',
            botName: 'UX Bot',
            sessionTitle: '人工处理窗口',
            reasonKind: 'manual',
            reasonText: '该会话需人工处理',
            source: 'watchdog',
            detectedAt: 1_000_000,
          },
        ],
      }
      drawer.refresh()
      assert.equal(fake.writes(), 2, 'a new legacy window repaints the drawer')

      snapshot = { ...snapshot, legacyIgnoredChatIds: ['chat-a'] }
      drawer.refresh()
      assert.equal(fake.writes(), 3, 'an ignored-state change repaints the drawer')
      drawer.close()
    })
  } finally {
    Date.now = realDateNow
  }
})

test('legacy window styles stay token-based and wrap long Chinese reasons', () => {
  const drawerCss = readFileSync(join(SRC_ROOT, 'ui', 'drawer.css'), 'utf8')
  const legacyStart = drawerCss.indexOf('legacy windows (v0.10.0)')
  const legacyEnd = drawerCss.indexOf('settings tabs (view F)', legacyStart)
  const legacyBlock = drawerCss.slice(legacyStart, legacyEnd)
  assert.match(legacyBlock, /overflow-wrap:\s*anywhere/)
  assert.doesNotMatch(legacyBlock, /backdrop-filter\s*:/)
  assert.doesNotMatch(legacyBlock, /#[0-9a-fA-F]{3,8}\b/, 'legacy styles must use semantic --tf-* tokens')
  const editorCss = readFileSync(join(SRC_ROOT, 'editor', 'styles.css'), 'utf8')
  const cleanupStart = editorCss.indexOf('Structured cleanup strip (v0.10.0)')
  const cleanupEnd = editorCss.indexOf('the drop slot', cleanupStart)
  const cleanupBlock = editorCss.slice(cleanupStart, cleanupEnd)
  assert.match(cleanupBlock, /overflow-wrap:\s*anywhere/)
  assert.doesNotMatch(cleanupBlock, /backdrop-filter\s*:/)
  assert.doesNotMatch(cleanupBlock, /#[0-9a-fA-F]{3,8}\b/)
})
