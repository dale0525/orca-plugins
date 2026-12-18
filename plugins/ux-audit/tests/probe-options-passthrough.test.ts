/**
 * Cross-module passthrough of the `probe` options.
 *
 * `ux_probe` accepts `minTouchTargetCssPx`, `minTouchTargetDp` and `refresh`, and the MCP layer
 * already hands them to `driver.probe(checks, call, options)`. This file pins the two ends of that
 * wire so the options actually reach the measuring code instead of being silently dropped:
 *
 *  - Web/CDP: `PlaywrightDriver.probe` forwards `minTouchTargetCssPx` to `runTouchTargetProbe`,
 *    which uses it as the CSS-px threshold.
 *  - Android: `AndroidDriver.probe` uses `minTouchTargetDp` (ignoring the web-only CSS value) as
 *    the dp threshold and honours `refresh` by forcing a fresh dump.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { UxAuditConfig } from '../src/core/config.ts'
import { CONFIG_DEFAULTS } from '../src/core/config.ts'
import type { DriverCallContext } from '../src/core/driver.ts'
import { processes } from '../src/core/process.ts'
import type { PwPage } from '../src/core/playwright-loader.ts'
import { runTouchTargetProbe } from '../src/core/probes.ts'
import { AndroidDriver } from '../src/drivers/android.ts'
import { PlaywrightDriver } from '../src/drivers/playwright.ts'

const CALL: DriverCallContext = { signal: new AbortController().signal }
const silentLogger = { info() {}, warn() {} }

/** A fake Playwright page that answers the touch-target script with one control of the given size. */
function touchTargetPage(width: number, height: number): PwPage {
  const button = {
    tagName: 'BUTTON',
    textContent: 'Go',
    style: {},
    getAttribute: () => null,
    getBoundingClientRect: () => ({ x: 0, y: 0, width, height, top: 0, left: 0, right: width, bottom: height }),
  }
  const page = {
    async evaluate(script: (arg: unknown) => unknown, arg: unknown) {
      const globals = globalThis as unknown as { document?: unknown; getComputedStyle?: unknown }
      const previous = { document: globals.document, getComputedStyle: globals.getComputedStyle }
      globals.document = { querySelectorAll: () => [button] }
      globals.getComputedStyle = () => ({ visibility: 'visible', display: 'inline-block', opacity: '1' })
      try {
        return await script(arg)
      } finally {
        globals.document = previous.document
        globals.getComputedStyle = previous.getComputedStyle
      }
    },
  }
  return page as unknown as PwPage
}

/** A Playwright driver with a pre-seeded touching page, as `ux_open` would leave it. */
function touchDriver(width: number, height: number): PlaywrightDriver {
  const driver = new PlaywrightDriver({
    kind: 'web',
    config: () => ({ ...CONFIG_DEFAULTS } as UxAuditConfig),
    logger: silentLogger,
  })
  const internals = driver as unknown as { page: PwPage; touch: boolean }
  internals.page = touchTargetPage(width, height)
  internals.touch = true
  return driver
}

test('web: PlaywrightDriver.probe forwards minTouchTargetCssPx to runTouchTargetProbe', async () => {
  const strict = await touchDriver(40, 40).probe(['touch-target'], CALL, { minTouchTargetCssPx: 48 })
  assert.equal(strict.findings.length, 1, 'a 40px control fails a 48px minimum')
  assert.equal(strict.findings[0]?.detail.min, 48, 'the override threshold reached the probe')

  const loose = await touchDriver(40, 40).probe(['touch-target'], CALL, { minTouchTargetCssPx: 32 })
  assert.equal(loose.findings.length, 0, 'a 40px control passes a 32px minimum')

  // No option keeps the library default (44px), proving the value is threaded, not hard-coded.
  const fallback = await touchDriver(40, 40).probe(['touch-target'], CALL)
  assert.equal(fallback.findings[0]?.detail.min, 44)
})

test('web: runTouchTargetProbe itself honours minTouchTargetCssPx', async () => {
  const report = await runTouchTargetProbe(touchTargetPage(40, 40), { minTouchTargetCssPx: 48 })
  assert.equal(report.findings[0]?.detail.min, 48)
})

/** An XML dump with one clickable 40×40 control (density 160 ⇒ 40dp, under the 48dp default). */
const SMALL_DUMP_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="确定" content-desc="" resource-id="com.example.app:id/ok" class="android.widget.Button" clickable="true" enabled="true" focusable="true" focused="false" bounds="[0,0][40,40]" />
</hierarchy>
UI hierchary dumped to: /dev/tty
`

/** Answer `uiautomator dump` and count how many dumps were requested. */
function stubDump(stdout: string): { restore: () => void; calls: () => number } {
  const original = processes.run
  let calls = 0
  processes.run = async (_command, args) => {
    if (args.includes('uiautomator') && args.includes('dump')) {
      calls += 1
      return { stdout: Buffer.from(stdout), stderr: '' }
    }
    return { stdout: Buffer.from(''), stderr: '' }
  }
  return { restore: () => { processes.run = original }, calls: () => calls }
}

function androidDriver(): AndroidDriver {
  return new AndroidDriver({
    config: () => ({ adbPath: '' } as unknown as UxAuditConfig),
    logger: silentLogger,
  })
}

test('android: probe uses minTouchTargetDp and ignores the web-only CSS value', async () => {
  const stub = stubDump(SMALL_DUMP_XML)
  try {
    const byDp = await androidDriver().probe(['touch-target'], CALL, { minTouchTargetDp: 44 })
    assert.equal(byDp.findings.length, 1, 'a 40dp control fails a 44dp minimum')
    assert.equal(byDp.findings[0]?.detail.minDp, 44, 'the dp override reached the probe')

    // A CSS value on Android is ignored: the default 48dp threshold still applies.
    const ignoredCss = await androidDriver().probe(['touch-target'], CALL, { minTouchTargetCssPx: 10 })
    assert.equal(ignoredCss.findings[0]?.detail.minDp, 48, 'minTouchTargetCssPx does not move the dp threshold')
  } finally {
    stub.restore()
  }
})

test('android: probe honours refresh by forcing a fresh dump', async () => {
  const stub = stubDump(SMALL_DUMP_XML)
  try {
    const driver = androidDriver()
    await driver.probe(['touch-target'], CALL)
    assert.equal(stub.calls(), 1, 'the first probe dumps the tree')

    await driver.probe(['touch-target'], CALL)
    assert.equal(stub.calls(), 1, 'a second probe reuses the cached tree')

    await driver.probe(['touch-target'], CALL, { refresh: true })
    assert.equal(stub.calls(), 2, 'refresh forces a fresh dump')
  } finally {
    stub.restore()
  }
})
