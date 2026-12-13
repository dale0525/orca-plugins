/**
 * Driver-internal contracts that need no browser: the replay route's body handling, the cleanup
 * that must happen when an open fails after it has already taken a resource, and the release of a
 * named profile / temp directory even when the HAR save throws.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { UxAuditConfig } from '../src/core/config.ts'
import { CONFIG_DEFAULTS } from '../src/core/config.ts'
import type { DriverCallContext, OpenOptions } from '../src/core/driver.ts'
import type { PwBrowserContext, PwPage, PwRoute } from '../src/core/playwright-loader.ts'
import { PlaywrightDriver } from '../src/drivers/playwright.ts'

const silentLogger = { info() {}, warn() {} }
const CALL: DriverCallContext = { signal: new AbortController().signal }

function driver(config: Partial<UxAuditConfig> = {}): PlaywrightDriver {
  return new PlaywrightDriver({
    kind: 'web',
    config: () => ({ ...CONFIG_DEFAULTS, ...config }),
    logger: silentLogger,
  })
}

const OPEN: OpenOptions = { viewport: 'desktop', headed: false, targetLongEdge: 1280, networkMode: 'live' }

/** A fake route recording every handler call, and refusing `continue` outright. */
function fakeRoute(request: () => unknown): { route: PwRoute; calls: { fallback: unknown[]; abort: number } } {
  const calls = { fallback: [] as unknown[], abort: 0 }
  const route = {
    request,
    async fallback(overrides?: unknown) {
      calls.fallback.push(overrides)
    },
    async abort() {
      calls.abort += 1
    },
    continue(): never {
      throw new Error('route.continue() must never be used on the replay path')
    },
  }
  return { route: route as unknown as PwRoute, calls }
}

function fakeContext(): { context: PwBrowserContext; handlers: ((route: PwRoute) => Promise<void>)[] } {
  const handlers: ((route: PwRoute) => Promise<void>)[] = []
  const context = {
    async routeFromHAR() {},
    async route(_pattern: string, handler: (route: PwRoute) => Promise<void>) {
      handlers.push(handler)
    },
  }
  return { context: context as unknown as PwBrowserContext, handlers }
}

const fakePage = { on() {} } as unknown as PwPage

test('the replay route never decodes a binary body', async () => {
  const subject = driver()
  const { context, handlers } = fakeContext()
  await (subject as unknown as {
    mountReplayRoutes(c: PwBrowserContext, p: PwPage, h: string): Promise<void>
  }).mountReplayRoutes(context, fakePage, '/tmp/unused.har')
  const handler = handlers[0]
  assert.ok(handler !== undefined)

  const { route, calls } = fakeRoute(() => ({
    url: () => 'http://127.0.0.1/upload',
    // A PNG header: decoding this as UTF-8 would corrupt it, and it cannot hold a credential.
    postDataBuffer: () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]),
    headersArray: async () => [{ name: 'content-type', value: 'image/png' }],
  }))
  await handler(route)
  assert.equal(calls.fallback.length, 1)
  assert.deepEqual(calls.fallback[0], {}, 'the binary body is handed through untouched')
})

test('a throwing replay route handler falls back instead of rejecting unhandled', async () => {
  const subject = driver()
  const { context, handlers } = fakeContext()
  await (subject as unknown as {
    mountReplayRoutes(c: PwBrowserContext, p: PwPage, h: string): Promise<void>
  }).mountReplayRoutes(context, fakePage, '/tmp/unused.har')
  const handler = handlers[0]
  assert.ok(handler !== undefined)

  const { route, calls } = fakeRoute(() => {
    throw new Error('request() blew up')
  })
  // The awaited handler must resolve: an escaping rejection here kills the worker's event loop.
  await handler(route)
  assert.equal(calls.fallback.length, 1)
  assert.equal(calls.fallback[0], undefined, 'falls back with no overrides')
  assert.equal(calls.abort, 0)
})

test('the replay route canonicalises a textual body only when it changes', async () => {
  const subject = driver()
  const { context, handlers } = fakeContext()
  await (subject as unknown as {
    mountReplayRoutes(c: PwBrowserContext, p: PwPage, h: string): Promise<void>
  }).mountReplayRoutes(context, fakePage, '/tmp/unused.har')
  const handler = handlers[0]
  assert.ok(handler !== undefined)

  const { route, calls } = fakeRoute(() => ({
    url: () => 'http://127.0.0.1/login?api_key=secret',
    postDataBuffer: () => Buffer.from('{"user":"a","password":"hunter2"}', 'utf8'),
    headersArray: async () => [{ name: 'content-type', value: 'application/json' }],
  }))
  await handler(route)
  const overrides = calls.fallback[0] as { url?: string; postData?: string }
  // `URLSearchParams` percent-encodes the brackets, exactly as the recorded entry will have them.
  assert.equal(overrides.url, 'http://127.0.0.1/login?api_key=%5BREDACTED%5D', 'the query is canonicalised')
  assert.equal(JSON.parse(String(overrides.postData)).password, '[REDACTED]')
})

test('an open that fails after taking the profile lock releases it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ux-audit-driver-open-'))
  try {
    // `resolveBrowser` rejects an explicit browserPath that is not a file, and it runs *after*
    // `prepareProfileDir` has taken the named-profile lock.
    const config: Partial<UxAuditConfig> = {
      dataDir: root,
      browserPath: join(root, 'missing-browser'),
    }
    const target = { targetType: 'web' as const, url: 'http://127.0.0.1/' }
    await assert.rejects(driver(config).open(target, { ...OPEN, profileName: 'p1-3' }, CALL), /浏览器路径不存在/u)

    // A second run may now claim the same profile name: if the lock had leaked, this would fail
    // with the "已被另一进程占用" message instead of reaching the browser lookup.
    const second = driver(config)
    await assert.rejects(second.open(target, { ...OPEN, profileName: 'p1-3' }, CALL), (error: unknown) => {
      assert.doesNotMatch(String(error), /已被另一进程占用/u, 'the named profile lock was released')
      assert.match(String(error), /浏览器路径不存在/u)
      return true
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a failing HAR save is recorded, and the temp directory and lock are still released', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ux-audit-driver-close-'))
  try {
    const subject = driver({ dataDir: root })
    const tempDir = join(root, 'har-temp')
    mkdirSync(tempDir)
    const internals = subject as unknown as {
      rawHarPath: string | undefined
      finalHarPath: string | undefined
      tempHarDir: string | undefined
      namedProfileKey: string | undefined
      lastHarSaveError: string | undefined
    }
    // The raw capture never got written, so reading it must fail — the case that used to be silent.
    internals.rawHarPath = join(root, 'never-recorded.har')
    internals.finalHarPath = join(root, 'out.har')
    internals.tempHarDir = tempDir
    internals.namedProfileKey = 'p1-5-lock'
    await subject.close('user')
    assert.match(subject.getLastHarSaveError() ?? '', /could not be read/u)
    assert.equal(internals.tempHarDir, undefined, 'the temp directory field is cleared')
    assert.equal(internals.namedProfileKey, undefined, 'the named profile key is released')
    assert.equal(existsSync(join(root, 'out.har')), false, 'nothing was written where the HAR should go')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
