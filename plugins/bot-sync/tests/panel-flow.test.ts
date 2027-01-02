import assert from 'node:assert/strict'
import { test } from 'node:test'

type Handler = (payload: unknown) => void
type RequestHandler = (name: string, input?: unknown) => Promise<unknown>

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

const tick = async (ms = 5): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

const avatar = { kind: 'none', value: null, color: null, outfit: null, revision: 0 }
const scope = { schemaVersion: 1, include: ['skills', 'corpus'], exclude: [] }

function makeBot(identityKey: string, name: string, status = 'modified') {
  return {
    identityKey,
    name,
    description: null,
    specialty: null,
    presence: 'both',
    enabledLocally: true,
    status,
    avatar,
    diffCounts: { soulHunks: 1, filesChanged: 0, metaFields: 0, avatarChanged: false, mcpServers: 0 },
    localHttpMcpCount: 0,
    residueCount: 0,
    unsyncedCount: 0,
    localOldCopyCount: 0,
  }
}

function makeBootstrap(status = 'modified', bots = [makeBot('bot-a', 'Alpha', status)]) {
  return {
    configured: true,
    config: { owner: 'example', repo: 'bots', branch: 'main', folder: '' },
    tokenConfigured: true,
    secretProtection: 'os-keyring',
    git: { available: true, version: '2.0' },
    magpie: { found: false, baseUrl: null, source: 'none' },
    lastSyncAt: null,
    repoHeadSha: 'head-1',
    bots,
    pendingOps: [],
    lastApplyResult: null,
    activeJob: null,
    conflict: { active: false },
  }
}

function makeOverview(identityKey = 'bot-a', name = 'Alpha') {
  return {
    identityKey,
    name,
    soul: {
      identical: false,
      eolOnlyDifference: false,
      hasBareCrWarning: false,
      totalHunks: 1,
      offset: 0,
      limit: 20,
      hunks: [{ id: 'h1', header: '@@ -1 +1 @@', lines: [] }],
    },
    files: { total: 0, offset: 0, limit: 50, items: [] },
    meta: { items: [] },
    avatar: { changed: false, local: avatar, remote: avatar },
    mcp: { items: [], magpie: { found: false, baseUrl: null, source: 'none' }, localHttpServers: [] },
    scope: {
      summary: { defaultInclude: ['skills', 'corpus'], include: scope.include, exclude: [] },
      diff: { changed: false, local: scope, remote: scope, conflict: false, defaultDirection: 'skip' },
    },
    unsynced: { total: 0, groups: [] },
    residue: { total: 0, groups: [] },
    cleanupPrompts: [],
  }
}

async function mountPanel(requestHandler: RequestHandler): Promise<{
  click: (action: string, dataset?: Record<string, string>) => void
  emitJobCompleted: (job: Record<string, unknown>) => void
  html: () => string
  cleanup: () => void
}> {
  class FakeElement {
    dataset: Record<string, string> = {}
    classList = { contains: () => false, toggle: () => {}, add: () => {}, remove: () => {} }
    closest(selector: string): FakeElement | null {
      return selector === '[data-action]' && this.dataset.action ? this : null
    }
    querySelector(): null { return null }
    querySelectorAll(): never[] { return [] }
    addEventListener(): void {}
    focus(): void {}
    getClientRects(): never[] { return [] }
  }
  const rootListeners = new Map<string, (event: { target: FakeElement }) => void>()
  const root = new FakeElement() as FakeElement & { innerHTML: string; addEventListener: (type: string, fn: (event: { target: FakeElement }) => void) => void }
  root.innerHTML = ''
  root.addEventListener = (type, fn) => { rootListeners.set(type, fn) }
  const documentStub = {
    getElementById: (id: string) => (id === 'app' ? root : null),
    documentElement: {
      classList: { contains: () => false, toggle: () => {} },
      dataset: {} as Record<string, string>,
      style: { setProperty: () => {} },
    },
    activeElement: null,
    addEventListener: () => {},
  }
  const unrefTimeout = (fn: () => void, ms?: number) => {
    const timer = setTimeout(fn, ms)
    timer.unref?.()
    return timer
  }
  const windowStub = {
    scrollY: 0,
    scrollTo: () => {},
    setTimeout: unrefTimeout,
    clearTimeout: (timer: unknown) => clearTimeout(timer as NodeJS.Timeout),
    addEventListener: () => {},
  }
  const pluginHandlers = new Map<string, Handler>()
  const frame = {
    plugin: {
      request: (name: string, input?: unknown) => requestHandler(name, input),
      on: (event: string, fn: Handler) => { pluginHandlers.set(event, fn) },
    },
    on: () => {},
  }

  const saved = new Map<string, unknown>()
  for (const [key, value] of Object.entries({
    document: documentStub,
    window: windowStub,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLInputElement: class extends FakeElement {},
    orca: frame,
  })) {
    saved.set(key, (globalThis as Record<string, unknown>)[key])
    ;(globalThis as Record<string, unknown>)[key] = value
  }

  const restore = (): void => {
    for (const [key, value] of saved) {
      if (value === undefined) delete (globalThis as Record<string, unknown>)[key]
      else (globalThis as Record<string, unknown>)[key] = value
    }
  }
  const url = `${new URL('../src/panel/panel.ts', import.meta.url).href}?panel-flow=${Date.now()}-${Math.random()}`
  try {
    await import(url)
  } catch (error) {
    restore()
    throw error
  }

  return {
    click(action, extra = {}) {
      const target = new FakeElement()
      target.dataset = { action, ...extra }
      rootListeners.get('click')?.({ target })
    },
    emitJobCompleted(job) {
      pluginHandlers.get('sync.jobCompleted')?.(job)
    },
    html: () => root.innerHTML,
    cleanup: restore,
  }
}

const routeState = { enabled: false, confirmed: false, status: 'disabled', conflicts: [], local: null, remote: null, lastSyncAt: null }

test('panel fast runJob suppresses jobCompleted double bootstrap but still refreshes for external jobs', async () => {
  let bootstrapCalls = 0
  const refreshRpc = deferred<unknown>()
  const panel = await mountPanel(async (name) => {
    if (name === 'routes.getState') return routeState
    if (name === 'sync.getBootstrap') { bootstrapCalls += 1; return makeBootstrap() }
    if (name === 'sync.refresh') return refreshRpc.promise
    throw new Error(`unexpected request ${name}`)
  })
  try {
    await tick()
    assert.equal(bootstrapCalls, 1, 'initial mount loads bootstrap once')

    panel.click('refresh')
    await tick()
    panel.emitJobCompleted({ jobId: 'job-fast', status: 'done' })
    await tick()
    assert.equal(bootstrapCalls, 1, 'jobCompleted must not start a second bootstrap while runJob awaits its RPC')

    refreshRpc.resolve({ jobId: 'job-fast', status: 'done', result: { bots: [] } })
    await tick()
    assert.equal(bootstrapCalls, 2, 'the local runJob settles with one refreshed bootstrap')

    panel.emitJobCompleted({ jobId: 'job-external', status: 'done' })
    await tick()
    assert.equal(bootstrapCalls, 3, 'an external command completion still refreshes once')
  } finally {
    panel.cleanup()
  }
})

test('panel loadBootstrap coalesces concurrent triggers into at most one queued follow-up', async () => {
  const pending: Deferred<unknown>[] = []
  let inFlight = 0
  let maxInFlight = 0
  const panel = await mountPanel(async (name) => {
    if (name === 'routes.getState') return routeState
    if (name === 'sync.getBootstrap') {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      const next = deferred<unknown>()
      pending.push(next)
      void next.promise.then(() => { inFlight -= 1 })
      return next.promise
    }
    throw new Error(`unexpected request ${name}`)
  })
  try {
    await tick()
    pending.shift()?.resolve(makeBootstrap())
    await tick()
    maxInFlight = 0

    panel.emitJobCompleted({ jobId: 'ext-1', status: 'done' })
    panel.emitJobCompleted({ jobId: 'ext-2', status: 'done' })
    panel.emitJobCompleted({ jobId: 'ext-3', status: 'done' })
    await tick()
    assert.equal(maxInFlight, 1, 'never run two sync.getBootstrap calls concurrently')
    assert.equal(pending.length, 1, 'only one bootstrap is in flight')

    pending.shift()?.resolve(makeBootstrap())
    await tick()
    assert.equal(pending.length, 1, 'queued triggers collapse into one follow-up request')
    pending.shift()?.resolve(makeBootstrap())
    await tick()
    assert.equal(maxInFlight, 1)
    assert.equal(pending.length, 0)
  } finally {
    panel.cleanup()
  }
})

test('settleJob apply refreshes bootstrap before closing the diff view', async () => {
  let postApplyBootstrap: Deferred<unknown> | null = null
  let applying = false
  const panel = await mountPanel(async (name) => {
    if (name === 'routes.getState') return routeState
    if (name === 'diff.getOverview') return makeOverview()
    if (name === 'sync.applyDiffSelection') {
      applying = true
      return { jobId: 'apply-1', status: 'done', result: { hotAppliedCount: 1 } }
    }
    if (name === 'sync.getBootstrap') {
      if (applying) {
        postApplyBootstrap = deferred<unknown>()
        return postApplyBootstrap.promise
      }
      return makeBootstrap()
    }
    throw new Error(`unexpected request ${name}`)
  })
  try {
    await tick()
    panel.click('view-diff', { id: 'bot-a' })
    await tick()
    assert.ok(panel.html().includes('data-action="back"'), 'diff view is open')

    panel.click('preset', { preset: 'local-to-remote' })
    panel.click('submit')
    await tick()
    assert.ok(postApplyBootstrap !== null, 'apply started its post-job bootstrap')
    assert.ok(
      panel.html().includes('data-action="back"'),
      'the diff view stays open until the refreshed bot statuses have loaded',
    )
    assert.ok(panel.html().includes('正在应用…'), 'submitting stays true during the post-apply bootstrap')
    assert.ok(
      /data-action="submit"[^>]*disabled/.test(panel.html()),
      'the submit button stays disabled until the post-apply bootstrap settles',
    )

    postApplyBootstrap.resolve(makeBootstrap('synced'))
    await tick()
    assert.ok(panel.html().includes('data-action="view-diff"'), 'the diff closes once fresh statuses are loaded')
  } finally {
    panel.cleanup()
  }
})

test('apply post-bootstrap does not close a diff the user switched to another Bot', async () => {
  let postApplyBootstrap: Deferred<unknown> | null = null
  let applying = false
  const overviewKeys: string[] = []
  const panel = await mountPanel(async (name, input) => {
    if (name === 'routes.getState') return routeState
    if (name === 'diff.getOverview') {
      const identityKey = (input as { identityKey?: string } | undefined)?.identityKey ?? 'bot-a'
      overviewKeys.push(identityKey)
      return makeOverview(identityKey, identityKey === 'bot-b' ? 'Beta' : 'Alpha')
    }
    if (name === 'sync.applyDiffSelection') {
      applying = true
      return { jobId: 'apply-switch', status: 'done', result: { hotAppliedCount: 1 } }
    }
    if (name === 'sync.getBootstrap') {
      if (applying) {
        postApplyBootstrap = deferred<unknown>()
        return postApplyBootstrap.promise
      }
      return makeBootstrap('modified', [makeBot('bot-a', 'Alpha'), makeBot('bot-b', 'Beta')])
    }
    throw new Error(`unexpected request ${name}`)
  })
  try {
    await tick()
    panel.click('view-diff', { id: 'bot-a' })
    await tick()
    panel.click('preset', { preset: 'local-to-remote' })
    panel.click('submit')
    await tick()
    assert.ok(postApplyBootstrap !== null)
    assert.ok(panel.html().includes('正在应用…'))

    panel.click('back')
    await tick()
    panel.click('view-diff', { id: 'bot-b' })
    await tick()
    assert.ok(overviewKeys.includes('bot-b'), 'switched to the other Bot diff')
    assert.ok(panel.html().includes('Beta'))

    postApplyBootstrap.resolve(makeBootstrap('synced', [makeBot('bot-a', 'Alpha', 'synced'), makeBot('bot-b', 'Beta')]))
    await tick()
    assert.ok(panel.html().includes('data-action="back"'), 'the other Bot diff must stay open')
    assert.ok(panel.html().includes('Beta'))
  } finally {
    panel.cleanup()
  }
})

test('apply post-bootstrap failure resets submitting and allows a safe retry', async () => {
  let applying = false
  let failPost = true
  let bootstrapCalls = 0
  const panel = await mountPanel(async (name) => {
    if (name === 'routes.getState') return routeState
    if (name === 'diff.getOverview') return makeOverview()
    if (name === 'sync.applyDiffSelection') {
      applying = true
      return { jobId: 'apply-fail-refresh', status: 'done', result: { hotAppliedCount: 1 } }
    }
    if (name === 'sync.getBootstrap') {
      bootstrapCalls += 1
      if (applying && failPost) {
        failPost = false
        throw new Error('post-apply bootstrap failed')
      }
      return makeBootstrap('synced')
    }
    throw new Error(`unexpected request ${name}`)
  })
  try {
    await tick()
    panel.click('view-diff', { id: 'bot-a' })
    await tick()
    panel.click('preset', { preset: 'local-to-remote' })
    panel.click('submit')
    await tick()
    assert.equal(bootstrapCalls, 2)
    assert.ok(panel.html().includes('post-apply bootstrap failed'))
    assert.equal(panel.html().includes('正在应用…'), false, 'submitting must reset even when refresh fails')
    assert.ok(panel.html().includes('data-action="error-retry"'))
    assert.ok(panel.html().includes('data-retry="bootstrap"'))

    panel.click('error-retry', { retry: 'bootstrap' })
    await tick()
    assert.equal(bootstrapCalls, 3)
    assert.equal(panel.html().includes('post-apply bootstrap failed'), false)
    assert.ok(panel.html().includes('data-action="view-diff"'), 'the list is usable after a retry')
  } finally {
    panel.cleanup()
  }
})

test('runJob error branch releases the local awaiting guard for external completions', async () => {
  let bootstrapCalls = 0
  const panel = await mountPanel(async (name) => {
    if (name === 'routes.getState') return routeState
    if (name === 'sync.getBootstrap') { bootstrapCalls += 1; return makeBootstrap() }
    if (name === 'sync.refresh') throw new Error('refresh rpc failed')
    throw new Error(`unexpected request ${name}`)
  })
  try {
    await tick()
    assert.equal(bootstrapCalls, 1)
    panel.click('refresh')
    await tick()
    assert.equal(bootstrapCalls, 1)
    panel.emitJobCompleted({ jobId: 'external-after-error', status: 'done' })
    await tick()
    assert.equal(bootstrapCalls, 2, 'a failed local runJob must release the guard')
  } finally {
    panel.cleanup()
  }
})

test('runJob timeout-to-polling branch releases the local awaiting guard for external completions', async () => {
  let bootstrapCalls = 0
  const panel = await mountPanel(async (name) => {
    if (name === 'routes.getState') return routeState
    if (name === 'sync.getBootstrap') { bootstrapCalls += 1; return makeBootstrap() }
    if (name === 'sync.refresh') return { jobId: 'job-slow', status: 'running', message: 'running' }
    throw new Error(`unexpected request ${name}`)
  })
  try {
    await tick()
    assert.equal(bootstrapCalls, 1)
    panel.click('refresh')
    await tick()
    assert.equal(bootstrapCalls, 1)
    panel.emitJobCompleted({ jobId: 'external-while-polling', status: 'done' })
    await tick()
    assert.equal(bootstrapCalls, 2, 'polling hand-off must release the guard')

    panel.emitJobCompleted({ jobId: 'job-slow', status: 'done', result: { bots: [] } })
    await tick()
    assert.equal(bootstrapCalls, 3)
  } finally {
    panel.cleanup()
  }
})
