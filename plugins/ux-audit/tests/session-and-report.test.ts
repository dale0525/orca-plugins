/**
 * The session queues, their idle timers, and the report pipeline: XSS escaping, the `maxFindings`
 * cut, and pruning that spares every run that is still live.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { AuditDriver, DriverCallContext, TargetDescriptor } from '../src/core/driver.ts'
import { normalizeSettings } from '../src/core/config.ts'
import { ensureRunDirs, escapeHtml, pruneRuns, writeReport } from '../src/core/report.ts'
import { AuditSession, MAX_CONCURRENT_RUNS, newRunId, type AuditRun } from '../src/core/session.ts'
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

const OPEN_OPTIONS = { viewport: 'desktop' as const, headed: false, targetLongEdge: 1280 }

/** Open one run through the session, as `ux_open` does. */
function openRun(session: AuditSession, url = 'http://127.0.0.1/'): Promise<AuditRun> {
  return session.open({ targetType: 'web', url }, OPEN_OPTIONS, CALL)
}

test('exclusive() serialises overlapping operations on one run', async () => {
  const closed: CloseLog = []
  const session = new AuditSession(() => ({ idleTimeoutSec: 0 }), silentLogger, () => fakeDriver(closed))
  const run = await openRun(session)
  const order: string[] = []
  const slow = session.exclusive(run.runId, async () => {
    order.push('slow-start')
    await new Promise((resolve) => setTimeout(resolve, 20))
    order.push('slow-end')
  })
  const fast = session.exclusive(run.runId, async () => {
    order.push('fast')
  })
  await Promise.all([slow, fast])
  assert.deepEqual(order, ['slow-start', 'slow-end', 'fast'], 'the second operation waits for the first')
  await session.dispose()
})

test('two runs stay isolated: distinct ids, parallel queues, independent close', async () => {
  const closed: CloseLog = []
  const session = new AuditSession(() => ({ idleTimeoutSec: 0 }), silentLogger, () => fakeDriver(closed))
  const first = await openRun(session, 'http://127.0.0.1/a')
  const second = await openRun(session, 'http://127.0.0.1/b')
  assert.notEqual(first.runId, second.runId, 'every open gets its own run id')
  assert.equal(session.size(), 2)
  assert.equal(session.current(), undefined, 'two live runs have no single "current" one')

  const order: string[] = []
  await Promise.all([
    session.exclusive(first.runId, async () => {
      order.push('a-start')
      await new Promise((resolve) => setTimeout(resolve, 30))
      order.push('a-end')
    }),
    session.exclusive(second.runId, async () => {
      order.push('b')
    }),
  ])
  assert.ok(order.indexOf('b') < order.indexOf('a-end'), 'run B does not queue behind run A')
  assert.equal(closed.length, 0, 'neither run was torn down by the other')

  const result = await session.close('user', first.runId)
  assert.equal(result.closed, true)
  assert.equal(result.runId, first.runId)
  assert.equal(session.size(), 1)
  assert.equal(session.current()?.runId, second.runId, 'the surviving run becomes the only current one')
  await session.dispose()
})

test('a run id is required as soon as several runs are live', async () => {
  const closed: CloseLog = []
  const session = new AuditSession(() => ({ idleTimeoutSec: 0 }), silentLogger, () => fakeDriver(closed))
  await assert.rejects(
    () => session.exclusive(undefined, async () => undefined),
    /no audit session is open/u,
  )
  const only = await openRun(session)
  await session.exclusive(undefined, async (run) => {
    assert.equal(run.runId, only.runId, 'a single run is addressed without a runId')
  })
  const second = await openRun(session, 'http://127.0.0.1/b')
  await assert.rejects(
    () => session.exclusive(undefined, async () => undefined),
    /multiple runs are active/u,
  )
  await assert.rejects(
    () => session.exclusive('missing-run', async () => undefined),
    /run "missing-run" is not open/u,
  )
  await assert.rejects(() => session.close('user'), /pass "runId"/u)
  const all = await session.closeAll('user')
  assert.deepEqual(all.closedRunIds, [only.runId, second.runId])
  await session.dispose()
})

test('the concurrent-run ceiling refuses the 17th run and names the active ones', async () => {
  const closed: CloseLog = []
  const session = new AuditSession(() => ({ idleTimeoutSec: 0 }), silentLogger, () => fakeDriver(closed))
  for (let index = 0; index < MAX_CONCURRENT_RUNS; index += 1) await openRun(session)
  assert.equal(session.size(), MAX_CONCURRENT_RUNS)
  await assert.rejects(
    () => openRun(session),
    new RegExp(`${MAX_CONCURRENT_RUNS} runs are already active`, 'u'),
  )
  await session.dispose()
  assert.equal(closed.length, MAX_CONCURRENT_RUNS, 'every run is still closed on dispose')
})

test('the idle timer closes the run and pauses for the duration of an operation', async () => {
  const closed: CloseLog = []
  const session = new AuditSession(() => ({ idleTimeoutSec: 0.02 }), silentLogger, () => fakeDriver(closed))
  const run = await openRun(session)
  assert.ok(session.get(run.runId) !== undefined)

  // A longer operation must not be torn down by a timer armed before it started.
  await session.exclusive(run.runId, async () => {
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.ok(session.get(run.runId) !== undefined, 'the run survives an operation longer than the idle window')
  })

  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(session.get(run.runId), undefined, 'the run is closed after the idle window')
  assert.equal(closed.at(-1)?.reason, 'idle')
  await session.dispose()
})

test('an idle close hits only its own run', async () => {
  const closed: CloseLog = []
  const session = new AuditSession(() => ({ idleTimeoutSec: 0.02 }), silentLogger, () => fakeDriver(closed))
  const shortLived = await openRun(session, 'http://127.0.0.1/short')
  const kept = await openRun(session, 'http://127.0.0.1/kept')
  for (let index = 0; index < 10; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 15))
    await session.exclusive(kept.runId, async () => undefined)
  }
  assert.equal(session.get(shortLived.runId), undefined, 'the untouched run idled out')
  assert.ok(session.get(kept.runId) !== undefined, 'the run that kept working is still live')
  await session.dispose()
})

test('an idle close reports itself so the status bar can leave the running state', async () => {
  const closed: CloseLog = []
  const reasons: { reason: string; runId: string }[] = []
  const session = new AuditSession(
    () => ({ idleTimeoutSec: 0.02 }),
    silentLogger,
    () => fakeDriver(closed),
    { onClose: (reason, runId) => reasons.push({ reason, runId }) },
  )
  const run = await openRun(session)
  await new Promise((resolve) => setTimeout(resolve, 120))
  assert.equal(session.size(), 0, 'the idle timer closed the run')
  assert.deepEqual(reasons, [{ reason: 'idle', runId: run.runId }], 'the close names its reason and run')
  await session.dispose()
  assert.equal(reasons.length, 1, 'a dispose with nothing open reports nothing')
})

test('a user close reports itself too, and only for the run that closed', async () => {
  const closed: CloseLog = []
  const reasons: { reason: string; runId: string }[] = []
  const session = new AuditSession(
    () => ({ idleTimeoutSec: 0 }),
    silentLogger,
    () => fakeDriver(closed),
    { onClose: (reason, runId) => reasons.push({ reason, runId }) },
  )
  const run = await openRun(session)
  await assert.rejects(() => session.close('user', 'another-run'), /is not open/u)
  assert.deepEqual(reasons, [], 'a close that matched nothing reports nothing')
  const result = await session.close('user')
  assert.equal(result.closed, true)
  assert.deepEqual(reasons, [{ reason: 'user', runId: run.runId }])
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
  const run = await openRun(session)
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.ok(session.get(run.runId) !== undefined)
  assert.equal(closed.length, 0)
  await session.dispose()
  assert.equal(closed.at(-1)?.reason, 'dispose')
})

test('dispose closes every run and refuses a later open', async () => {
  const closed: CloseLog = []
  const session = new AuditSession(() => ({ idleTimeoutSec: 0 }), silentLogger, () => fakeDriver(closed))
  await openRun(session, 'http://127.0.0.1/a')
  await openRun(session, 'http://127.0.0.1/b')
  await session.dispose()
  assert.equal(session.isDisposed(), true)
  assert.equal(session.size(), 0)
  assert.equal(closed.length, 2, 'both runs are closed, each with its own driver')
  assert.ok(closed.every((entry) => entry.reason === 'dispose'))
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

test('pruneRuns removes expired directories but spares every active run', async () => {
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

    const removed = await pruneRuns(runsRoot, 7, new Set(['active-run']))
    assert.deepEqual(removed, ['old-run'])
    const remaining = readdirSync(runsRoot).sort()
    assert.deepEqual(remaining, ['active-run', 'fresh-run', 'notes.txt'])

    // Several runs can be live at once; a prune must spare all of them, not just one.
    utimesSync(join(runsRoot, 'fresh-run'), old, old)
    const spared = await pruneRuns(runsRoot, 7, new Set(['active-run', 'fresh-run']))
    assert.deepEqual(spared, [], 'both live runs survive the prune')
    assert.deepEqual(readdirSync(runsRoot).sort(), ['active-run', 'fresh-run', 'notes.txt'])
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

test('a failing readElements still disposes the driver it had just opened', async () => {
  const closed: CloseLog = []
  const session = new AuditSession(() => ({ idleTimeoutSec: 0 }), silentLogger, () => ({
    ...fakeDriver(closed),
    async readElements() {
      throw new Error('element table unreadable')
    },
  }))
  await assert.rejects(openRun(session), /element table unreadable/u)
  assert.deepEqual(closed, [{ reason: 'dispose' }], 'the browser, profile lock and temp dirs are released')
  assert.equal(session.size(), 0, 'a run that could not be read is never registered')
  await session.dispose()
})

test('the concurrency cap counts opens that have not registered yet', async () => {
  const closed: CloseLog = []
  const drivers = new Map<number, AuditDriver>()
  let sequence = 0
  let releaseGate: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve
  })
  const session = new AuditSession(() => ({ idleTimeoutSec: 0 }), silentLogger, () => {
    const driver = fakeDriver(closed)
    const id = sequence
    sequence += 1
    drivers.set(id, driver)
    return {
      ...driver,
      // Every open parks before it resolves, so nothing has registered while the cap is checked.
      async open() {
        await gate
        return DESCRIPTOR
      },
    }
  })
  // Built synchronously: all 17 cap checks run before any open resolves.
  const attempts = Array.from({ length: MAX_CONCURRENT_RUNS + 1 }, (_, index) => openRun(session, `http://127.0.0.1/${index}`))
  releaseGate()
  const settled = await Promise.allSettled(attempts)
  const rejected = settled.filter((item): item is PromiseRejectedResult => item.status === 'rejected')
  assert.equal(rejected.length, 1, 'exactly one open is refused, not all 17')
  assert.match(String(rejected[0]?.reason), new RegExp(`${MAX_CONCURRENT_RUNS} runs are already active`, 'u'))
  assert.equal(session.size(), MAX_CONCURRENT_RUNS)
  await session.dispose()
})

test('close("user") waits for the operation in flight and refuses what was queued behind it', async () => {
  const closed: CloseLog = []
  const session = new AuditSession(() => ({ idleTimeoutSec: 0 }), silentLogger, () => fakeDriver(closed))
  const run = await openRun(session)
  const order: string[] = []
  const inflight = session.exclusive(run.runId, async () => {
    order.push('op-start')
    await new Promise((resolve) => setTimeout(resolve, 30))
    order.push('op-end')
  })
  // Let the first operation actually begin: the close must wait for it, not interrupt it.
  await new Promise((resolve) => setTimeout(resolve, 5))
  // Queued while the run is still open, so it passes `resolve` — then the close marks the slot.
  // The rejection handler is attached here, not later, so the refusal is never an unhandled one.
  const queued = assert.rejects(
    session.exclusive(run.runId, async () => {
      order.push('queued')
    }),
    /is closing/u,
    'the re-check stops a task from acting on a torn-down driver',
  )
  const closing = session.close('user', run.runId)
  await inflight
  await queued
  const outcome = await closing
  assert.deepEqual(order, ['op-start', 'op-end'], 'the close never cut into the running operation')
  assert.equal(outcome.closed, true)
  assert.deepEqual(closed, [{ reason: 'user' }])
  await session.dispose()
})

test('a failed HAR save is reported on close instead of a clean closed:true', async () => {
  const message = 'ux_audit: the sanitized HAR could not be written to /tmp/x.har: EACCES'
  const session = new AuditSession(() => ({ idleTimeoutSec: 0 }), silentLogger, () => ({
    ...fakeDriver([]),
    getLastHarSaveError: () => message,
  }))
  const first = await openRun(session)
  const outcome = await session.close('user', first.runId)
  assert.equal(outcome.closed, true, 'the browser did close')
  assert.equal(outcome.harError, message, 'but the lost capture travels with the outcome')
  const second = await openRun(session, 'http://127.0.0.1/b')
  const all = await session.closeAll('user')
  assert.deepEqual(all.closedRunIds, [second.runId])
  assert.equal(all.harError, message)
  await session.dispose()
})
