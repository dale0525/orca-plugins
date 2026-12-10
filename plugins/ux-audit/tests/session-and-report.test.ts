/**
 * The session queue, its idle timer, and the report pipeline: XSS escaping, the `maxFindings`
 * cut, and pruning that spares the run being opened.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { AuditDriver, DriverCallContext, TargetDescriptor } from '../src/core/driver.ts'
import { normalizeSettings } from '../src/core/config.ts'
import { ensureRunDirs, escapeHtml, pruneRuns, writeReport } from '../src/core/report.ts'
import { AuditSession, newRunId } from '../src/core/session.ts'
import { AndroidDriver } from '../src/drivers/android.ts'
import { forwardRemoveArgs, PlaywrightDriver } from '../src/drivers/playwright.ts'

const DESCRIPTOR: TargetDescriptor = {
  targetLabel: 'fixture',
  title: 'Fixture',
  url: 'http://127.0.0.1/fixture',
  viewport: '1440x900',
  docWidth: 1440,
  docHeight: 900,
  overflowX: 0,
}

const CALL: DriverCallContext = { signal: new AbortController().signal }

type CloseLog = { reason: string | undefined }[]

function fakeDriver(closed: CloseLog): AuditDriver {
  return {
    kind: 'web',
    capabilities: {
      fullPageScreenshot: true,
      clipScreenshot: true,
      viewportResize: true,
      probes: ['overflow'],
      actions: ['click'],
      stressModes: ['rapid-click'],
      networkCounting: true,
    },
    async open() {
      return DESCRIPTOR
    },
    async screenshot() {
      return { shots: [], pageWidth: 0, pageHeight: 0, scale: 1, split: false }
    },
    async readElements() {
      return { elements: [], truncated: false }
    },
    async probe() {
      return { findings: [], inconclusive: [], truncated: 0 }
    },
    async act() {
      return { target: 'click', changed: true }
    },
    async stress() {
      return { observation: {}, findings: [], inconclusive: [] }
    },
    async checkExpectation() {
      return undefined
    },
    describeTarget() {
      return DESCRIPTOR
    },
    async close(reason) {
      closed.push({ reason })
    },
  }
}

const silentLogger = { info() {}, warn() {} }

test('exclusive() serialises overlapping operations', async () => {
  const closed: CloseLog = []
  const session = new AuditSession(() => ({ idleTimeoutSec: 0 }), silentLogger, () => fakeDriver(closed))
  const order: string[] = []
  const slow = session.exclusive(async () => {
    order.push('slow-start')
    await new Promise((resolve) => setTimeout(resolve, 20))
    order.push('slow-end')
  })
  const fast = session.exclusive(async () => {
    order.push('fast')
  })
  await Promise.all([slow, fast])
  assert.deepEqual(order, ['slow-start', 'slow-end', 'fast'], 'the second operation waits for the first')
  await session.dispose()
})

test('the idle timer closes the run and pauses for the duration of an operation', async () => {
  const closed: CloseLog = []
  const session = new AuditSession(() => ({ idleTimeoutSec: 0.02 }), silentLogger, () => fakeDriver(closed))
  await session.exclusive(() => session.open({ targetType: 'web', url: 'http://127.0.0.1/' }, {
    viewport: 'desktop',
    headed: false,
    targetLongEdge: 1280,
  }, CALL))
  assert.ok(session.current() !== undefined)

  // A longer operation must not be torn down by a timer armed before it started.
  await session.exclusive(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.ok(session.current() !== undefined, 'the run survives an operation longer than the idle window')
  })

  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(session.current(), undefined, 'the run is closed after the idle window')
  assert.equal(closed.at(-1)?.reason, 'idle')
  await session.dispose()
})

test('an idle close reports itself so the status bar can leave the running state', async () => {
  const closed: CloseLog = []
  const reasons: string[] = []
  const session = new AuditSession(
    () => ({ idleTimeoutSec: 0.02 }),
    silentLogger,
    () => fakeDriver(closed),
    { onClose: (reason) => reasons.push(reason) },
  )
  await session.exclusive(() => session.open({ targetType: 'web', url: 'http://127.0.0.1/' }, {
    viewport: 'desktop',
    headed: false,
    targetLongEdge: 1280,
  }, CALL))
  await new Promise((resolve) => setTimeout(resolve, 120))
  assert.equal(session.current(), undefined, 'the idle timer closed the run')
  assert.deepEqual(reasons, ['idle'], 'the close is reported with its reason')
  await session.dispose()
  assert.deepEqual(reasons, ['idle'], 'a dispose with nothing open reports nothing')
})

test('a user close reports itself too, and only for the run that closed', async () => {
  const closed: CloseLog = []
  const reasons: string[] = []
  const session = new AuditSession(
    () => ({ idleTimeoutSec: 0 }),
    silentLogger,
    () => fakeDriver(closed),
    { onClose: (reason) => reasons.push(reason) },
  )
  await session.exclusive(() => session.open({ targetType: 'web', url: 'http://127.0.0.1/' }, {
    viewport: 'desktop',
    headed: false,
    targetLongEdge: 1280,
  }, CALL))
  assert.equal(await session.close('user', 'another-run'), false)
  assert.deepEqual(reasons, [], 'a close that matched nothing reports nothing')
  assert.equal(await session.close('user'), true)
  assert.deepEqual(reasons, ['user'])
  await session.dispose()
})

test('a repeated ux_open on Android reaps the previous logcat stream first', async () => {
  const driver = new AndroidDriver({ config: () => normalizeSettings({}), logger: silentLogger })
  let closes = 0
  driver.close = async () => {
    closes += 1
  }
  await assert.rejects(
    () => driver.open(
      { targetType: 'android', deviceId: '-evil' },
      { viewport: 'desktop', headed: false, targetLongEdge: 1280 },
      CALL,
    ),
    /invalid shape/u,
  )
  assert.equal(closes, 1, 'the previous run is closed before a new one starts')
})

test('a repeated ux_open on a CDP target releases the previous session and forward first', async () => {
  const driver = new PlaywrightDriver({ kind: 'cdp', config: () => normalizeSettings({}), logger: silentLogger })
  let closes = 0
  driver.close = async () => {
    closes += 1
  }
  await assert.rejects(
    () => driver.open(
      { targetType: 'cdp', androidWebView: 'auto', deviceId: 'bad id' },
      { viewport: 'desktop', headed: false, targetLongEdge: 1280 },
      CALL,
    ),
    /invalid shape/u,
  )
  assert.equal(closes, 1, 'the old CDP session, its listeners and its adb forward go first')
})

test('an adb forward is removed for the device it was made for', () => {
  assert.deepEqual(
    forwardRemoveArgs(4_321, 'emulator-5554'),
    ['-s', 'emulator-5554', 'forward', '--remove', 'tcp:4321'],
  )
  assert.deepEqual(forwardRemoveArgs(4_321, undefined), ['forward', '--remove', 'tcp:4321'])
})

test('idleTimeoutSec 0 never closes the run', async () => {
  const closed: CloseLog = []
  const session = new AuditSession(() => ({ idleTimeoutSec: 0 }), silentLogger, () => fakeDriver(closed))
  await session.exclusive(() => session.open({ targetType: 'web', url: 'http://127.0.0.1/' }, {
    viewport: 'desktop',
    headed: false,
    targetLongEdge: 1280,
  }, CALL))
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.ok(session.current() !== undefined)
  assert.equal(closed.length, 0)
  await session.dispose()
  assert.equal(closed.at(-1)?.reason, 'dispose')
})

test('dispose closes the run and refuses a later open', async () => {
  const closed: CloseLog = []
  const session = new AuditSession(() => ({ idleTimeoutSec: 0 }), silentLogger, () => fakeDriver(closed))
  await session.exclusive(() => session.open({ targetType: 'web', url: 'http://127.0.0.1/' }, {
    viewport: 'desktop',
    headed: false,
    targetLongEdge: 1280,
  }, CALL))
  await session.dispose()
  assert.equal(session.isDisposed(), true)
  assert.equal(session.current(), undefined)
  await assert.rejects(
    () => session.open({ targetType: 'web', url: 'http://127.0.0.1/' }, {
      viewport: 'desktop',
      headed: false,
      targetLongEdge: 1280,
    }, CALL),
    /shutting down/u,
  )
})

test('run ids are sortable, filesystem safe and unique', () => {
  const first = newRunId()
  const second = newRunId()
  assert.match(first, /^\d{14}-[0-9a-f]{8}$/u)
  assert.notEqual(first, second, 'two runs in the same second still differ')
  const stamp = new Date().toISOString().replace(/[-:.TZ]/gu, '').slice(0, 14)
  assert.equal(first.slice(0, 14), stamp, 'the prefix is a sortable UTC timestamp')
})

test('escapeHtml neutralises every character that can break out of text or an attribute', () => {
  assert.equal(
    escapeHtml(`<script>alert("x")&'y'</script>`),
    '&lt;script&gt;alert(&quot;x&quot;)&amp;&#39;y&#39;&lt;/script&gt;',
  )
  assert.ok(!escapeHtml('<img src=x onerror=alert(1)>').includes('<img'))
})

test('the report escapes untrusted page text and cuts at maxFindings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ux-audit-report-'))
  try {
    const runsRoot = join(root, 'runs')
    const runId = 'run-under-test'
    const output = await writeReport(runsRoot, {
      runId,
      url: 'http://127.0.0.1/fixture',
      targetType: 'web',
      targetLabel: 'fixture',
      viewport: '1440x900',
      findings: [
        { probe: 'console', severity: 'P0', title: '<script>alert(1)</script>', detail: { message: '<b>boom</b>' } },
        { probe: 'overflow', severity: 'P1', title: 'second', detail: {} },
        { probe: 'overflow', severity: 'P1', title: 'third', detail: {} },
      ],
      inconclusive: [{ probe: 'contrast', reason: 'gradient', count: 2 }],
      truncated: 0,
    }, 2)

    assert.equal(output.counts.P0, 1)
    assert.equal(output.counts.P1, 1)
    assert.equal(output.truncated, 1, 'the cut is stated, not silent')

    const html = readFileSync(output.reportPath, 'utf8')
    assert.ok(!html.includes('<script>alert(1)</script>'), 'page text cannot inject a script')
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
    assert.ok(html.includes('&lt;b&gt;boom&lt;/b&gt;'))
    assert.ok(html.includes('已截断 1 条'))

    const json = JSON.parse(readFileSync(output.findingsPath, 'utf8')) as { findings: unknown[]; truncated: number }
    assert.equal(json.findings.length, 2)
    assert.equal(json.truncated, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('pruneRuns removes expired directories but spares the active run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ux-audit-prune-'))
  try {
    const runsRoot = join(root, 'runs')
    await ensureRunDirs(runsRoot, 'old-run')
    await ensureRunDirs(runsRoot, 'active-run')
    await ensureRunDirs(runsRoot, 'fresh-run')
    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    utimesSync(join(runsRoot, 'old-run'), old, old)
    utimesSync(join(runsRoot, 'active-run'), old, old)
    writeFileSync(join(runsRoot, 'notes.txt'), 'not a run directory')

    const removed = await pruneRuns(runsRoot, 7, 'active-run')
    assert.deepEqual(removed, ['old-run'])
    const remaining = readdirSync(runsRoot).sort()
    assert.deepEqual(remaining, ['active-run', 'fresh-run', 'notes.txt'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('pruneRuns with retention 0 does nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ux-audit-prune-zero-'))
  try {
    const runsRoot = join(root, 'runs')
    await ensureRunDirs(runsRoot, 'old-run')
    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    utimesSync(join(runsRoot, 'old-run'), old, old)
    assert.deepEqual(await pruneRuns(runsRoot, 0, 'other'), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('pruneRuns tolerates a runs directory that does not exist yet', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ux-audit-prune-missing-'))
  try {
    assert.deepEqual(await pruneRuns(join(root, 'nope'), 7, 'run'), [])
  } finally {
    mkdirSync(join(root, 'runs'), { recursive: true })
    rmSync(root, { recursive: true, force: true })
  }
})
