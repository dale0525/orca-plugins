/**
 * The standalone bundle really is the shared client, not a second copy.
 *
 * The build is run for real. The assertions cover the three things a broken
 * splice would hide: the middle fragments are all present, the DSH-only router
 * and `require('react')` are absent, and the offline React UMD files exist next
 * to the bundle.
 */

import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { CLIENT_FRAGMENT_NAMES } from '../../../plugins/novel-workbench/runtime/cli/lib/client-build.mjs'
import { runStandaloneBuild } from '../scripts/build-standalone.mjs'

const REPO_ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const DIST = join(REPO_ROOT, '../../plugins/novel-workbench/runtime/server/dist')

test('the standalone build splices every shared fragment and ships offline React', () => {
  const outputs = runStandaloneBuild({ verbose: false })
  const bundle = readFileSync(outputs.bundlePath, 'utf8')
  const fragments = ['prelude.js', ...CLIENT_FRAGMENT_NAMES, 'index.js']
  const shared = CLIENT_FRAGMENT_NAMES

  assert.ok(fragments.length >= 40, `expected the shared client fragment list, saw ${fragments.length}`)
  assert.ok(shared.length / fragments.length >= 0.95, 'the standalone shell must reuse at least 95% of the fragments')
  for (const name of shared) {
    assert.ok(bundle.includes(`// ── ${name}`), `bundle is missing shared fragment ${name}`)
  }

  assert.match(bundle, /\(function \(\) \{\n'use strict';/)
  assert.doesNotThrow(() => new Function(bundle))
  assert.ok(bundle.includes("const __NW_CLIENT_ID"))
  assert.ok(bundle.includes('x-dn-client-id'))
  assert.ok(bundle.includes('/api/novel/events'))
  assert.ok(bundle.includes('new EventSource'))
  assert.ok(bundle.includes("className: mobile ? 'dn-root is-mobile' : 'dn-root'"))
  assert.ok(bundle.includes('dispatchViaBridge'))
  assert.ok(bundle.includes('externalEventRev'))
  assert.ok(bundle.includes("URLSearchParams(window.location.search).get('theme')"))
  assert.ok(bundle.includes('磁盘文件已被外部删除'))
  assert.ok(bundle.includes('重试连接'))
  // `--read-only` is surfaced by the standalone shell, and the shared client
  // refuses writes before they reach the network with the same Chinese wording.
  assert.ok(bundle.includes("'data-dn-read-only': 'true'"))
  assert.ok(bundle.includes('只读模式'))
  assert.ok(bundle.includes('__NW_READ_ONLY'))
  assert.ok(bundle.includes('当前处于只读模式，不可修改文件'))
  assert.ok(!bundle.includes('window.__ModuleLoader__'))
  assert.ok(!/^\s*const React = require\('react'\)/m.test(bundle), 'the DSH prelude must not be spliced in')
  assert.ok(!bundle.includes('{{SECRET_'))

  assert.equal(existsSync(outputs.htmlPath), true)
  const html = readFileSync(outputs.htmlPath, 'utf8')
  assert.match(html, /data-ds-dark-theme/)
  assert.match(html, /URLSearchParams\(location\.search\)\.get\('theme'\)/)
  assert.match(html, /\/assets\/workbench-standalone\.js/)

  assert.equal(outputs.vendor.length, 2)
  for (const file of outputs.vendor) {
    assert.equal(existsSync(file), true)
    assert.ok(statSync(file).size > 0, `${file} must not be empty`)
  }
  assert.equal(existsSync(join(DIST, 'vendor', 'react.production.min.js')), true)
  assert.equal(existsSync(join(DIST, 'vendor', 'react-dom.production.min.js')), true)
})
