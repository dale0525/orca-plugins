/**
 * Flow files: strict `{{var}}` interpolation, header validation, and the deterministic suite order.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  discoverFlowFiles,
  interpolateFlow,
  interpolateString,
  loadFlowFile,
  parseFlowDocument,
  type FlowDocument,
} from '../src/core/flow-file.ts'
import { validateFlowSteps } from '../src/core/flow.ts'

const BASE: FlowDocument = {
  name: 'login-{{env}}',
  url: '{{baseUrl}}/login',
  steps: [
    { name: '打开 {{baseUrl}}', action: 'goto', url: '{{baseUrl}}/login' },
    { name: '输入', action: 'fill', target: '{{user}}', value: '{{secret}}' },
  ],
}

test('interpolateString replaces one placeholder, tolerates inner spaces and never recurses', () => {
  assert.equal(interpolateString('{{baseUrl}}/x', { baseUrl: 'http://a.test' }), 'http://a.test/x')
  assert.equal(interpolateString('{{ baseUrl }}/x', { baseUrl: 'http://a.test' }), 'http://a.test/x')
  assert.equal(interpolateString('no placeholders', {}), 'no placeholders')
  // A value that itself contains a placeholder stays text: one pass only.
  assert.equal(
    interpolateString('{{outer}}', { outer: '{{inner}}', inner: 'boom' }),
    '{{inner}}',
    'the substituted value is not scanned again',
  )
  assert.equal(
    interpolateString('{{a.b-c_1}}', { 'a.b-c_1': 'ok' }),
    'ok',
    'a variable name may carry dots, dashes and underscores',
  )
})

test('a missing variable fails before anything is executed', () => {
  assert.throws(() => interpolateString('{{baseUrl}}', {}), /missing flow variable "baseUrl"/u)
  assert.throws(() => interpolateString('{{a}}-{{b}}', { a: '1' }), /missing flow variable "b"/u)
})

test('interpolateFlow covers the header, step fields and expectations', () => {
  const doc = interpolateFlow(BASE, { env: 'prod', baseUrl: 'http://a.test', user: 'alice', secret: 'pw' })
  assert.equal(doc.name, 'login-prod')
  assert.equal(doc.url, 'http://a.test/login')
  assert.equal(doc.steps[0]?.url, 'http://a.test/login')
  assert.equal(doc.steps[0]?.name, '打开 http://a.test')
  assert.equal(doc.steps[1]?.target, 'alice')
  assert.equal(doc.steps[1]?.value, 'pw')
})

test('interpolateFlow reaches keys, key arrays and every expectation field', () => {
  const doc: FlowDocument = {
    steps: [
      { name: 'press {{key}}', action: 'press', key: '{{key}}' },
      { name: 'hotkey', action: 'hotkey', keys: ['{{mod}}', 'w'] },
      { name: 'assert', action: 'assert', expect: { visible: '{{label}}', text: '{{label}}', url: '{{path}}' } },
    ],
  }
  const result = interpolateFlow(doc, { key: 'Enter', mod: 'Control', label: '提交', path: '/done' })
  assert.equal(result.steps[0]?.key, 'Enter')
  assert.deepEqual(result.steps[1]?.keys, ['Control', 'w'])
  assert.deepEqual(result.steps[2]?.expect, { visible: '提交', text: '提交', url: '/done' })
  assert.equal(result.steps[0]?.name, 'press Enter')
})

test('interpolateFlow refuses a flow that still names an undefined variable', () => {
  assert.throws(() => interpolateFlow(BASE, {}), /missing flow variable "(env|baseUrl)"/u)
  assert.throws(
    () => interpolateFlow({ steps: [{ name: 'ok', action: 'wait' }], url: '{{baseUrl}}/x' }, {}),
    /missing flow variable "baseUrl"/u,
  )
})

test('parseFlowDocument accepts the documented header and every new step action', () => {
  const doc = parseFlowDocument({
    name: 'suite',
    description: 'demo',
    targetType: 'web',
    url: 'http://a.test/',
    viewport: 'mobile',
    colorScheme: 'dark',
    networkPolicy: 'har-replay',
    harFile: '../mocks/login.har',
    liveVerifiedAt: '2026-01-01T00:00:00Z',
    skip: true,
    skipReason: 'flaky',
    steps: [
      { name: 'select', action: 'select', target: '#city', value: '北京' },
      { name: 'scheme', action: 'colorScheme', colorScheme: 'light' },
      { name: 'scroll page', action: 'scroll' },
      { name: 'scroll box', action: 'scroll', target: '#box', direction: 'down', amount: 120 },
      { name: 'press', action: 'press', key: 'Enter' },
      { name: 'viewport', action: 'viewport', viewport: { width: 800, height: 600 } },
    ],
  }, 'fixture.json')
  assert.equal(doc.name, 'suite')
  assert.equal(doc.targetType, 'web')
  assert.equal(doc.viewport, 'mobile')
  assert.equal(doc.colorScheme, 'dark')
  assert.equal(doc.networkPolicy, 'har-replay')
  assert.equal(doc.harFile, '../mocks/login.har')
  assert.equal(doc.liveVerifiedAt, '2026-01-01T00:00:00Z')
  assert.equal(doc.skip, true)
  assert.equal(doc.skipReason, 'flaky')
  assert.equal(doc.steps.length, 6)
})

test('parseFlowDocument names the source and refuses what would fail later', () => {
  assert.throws(() => parseFlowDocument([], 'a.json'), /a\.json: a flow file must be a JSON object/u)
  assert.throws(() => parseFlowDocument({ steps: [] }, 'a.json'), /non-empty flow a\.json steps/u)
  assert.throws(
    () => parseFlowDocument({ targetType: 'desktop', steps: [{ name: 'x', action: 'wait' }] }, 'a.json'),
    /targetType "desktop" is not supported/u,
  )
  assert.throws(
    () => parseFlowDocument({ targetType: 'watch', steps: [{ name: 'x', action: 'wait' }] }, 'a.json'),
    /"targetType" must be one of/u,
  )
  assert.throws(
    () => parseFlowDocument({ colorScheme: 'sepia', steps: [{ name: 'x', action: 'wait' }] }, 'a.json'),
    /"colorScheme" must be one of/u,
  )
  assert.throws(
    () => parseFlowDocument({ networkPolicy: 'nope', steps: [{ name: 'x', action: 'wait' }] }, 'a.json'),
    /"networkPolicy" must be one of/u,
  )
  assert.throws(
    () => parseFlowDocument({ viewport: 'watch', steps: [{ name: 'x', action: 'wait' }] }, 'a.json'),
    /"viewport" must be one of/u,
  )
  assert.throws(
    () => parseFlowDocument({ skip: 'yes', steps: [{ name: 'x', action: 'wait' }] }, 'a.json'),
    /"skip" must be a boolean/u,
  )
  assert.throws(
    () => parseFlowDocument({ liveVerifiedAt: 5, steps: [{ name: 'x', action: 'wait' }] }, 'a.json'),
    /"liveVerifiedAt" must be a string/u,
  )
  assert.throws(
    () => parseFlowDocument({ steps: [{ name: 'x', action: 'colorScheme' }] }, 'a.json'),
    /needs a colorScheme value/u,
  )
  assert.throws(
    () => parseFlowDocument({ steps: [{ name: 'x', action: 'teleport' }] }, 'a.json'),
    /action must be one of/u,
  )
})

test('loadFlowFile returns the absolute path and the directory harFile resolves against', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ux-audit-flow-load-'))
  try {
    const flowsDir = join(root, 'flows')
    mkdirSync(flowsDir, { recursive: true })
    const flowPath = join(flowsDir, 'login.json')
    writeFileSync(flowPath, JSON.stringify({ url: 'http://a.test/', steps: [{ name: 'go', action: 'goto', url: 'http://a.test/' }] }))
    const loaded = await loadFlowFile(flowPath)
    assert.equal(loaded.path, flowPath)
    assert.equal(loaded.dir, flowsDir)
    assert.equal(loaded.doc.steps.length, 1)

    await assert.rejects(() => loadFlowFile(join(flowsDir, 'missing.json')), /could not be read/u)
    writeFileSync(join(flowsDir, 'broken.json'), '{nope')
    await assert.rejects(() => loadFlowFile(join(flowsDir, 'broken.json')), /not valid JSON/u)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('discoverFlowFiles sorts by code point and skips hidden and non-JSON files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ux-audit-flow-scan-'))
  try {
    const flowsDir = join(root, 'flows')
    mkdirSync(join(flowsDir, 'nested'), { recursive: true })
    for (const name of ['b.json', 'a.json', 'C.json', '_z.json', '.hidden.json', 'notes.txt']) {
      writeFileSync(join(flowsDir, name), '{}')
    }
    writeFileSync(join(flowsDir, 'nested', 'inner.json'), '{}')
    const files = await discoverFlowFiles(flowsDir)
    assert.deepEqual(
      files.map((file) => file.slice(flowsDir.length + 1)),
      ['C.json', '_z.json', 'a.json', 'b.json'],
      'uppercase sorts before underscore before lowercase, with no locale in the way',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a placeholder never resolves through the prototype chain', () => {
  // `toString` exists on every object; a truthiness read would silently substitute a function.
  assert.throws(
    () => interpolateString('{{toString}}', {}),
    /missing flow variable "toString"/u,
    'an inherited name is a missing variable, not a value',
  )
  assert.throws(() => interpolateString('{{constructor}}', {}), /missing flow variable "constructor"/u)
  assert.equal(interpolateString('{{toString}}', { toString: 'ok' }), 'ok', 'an own property still resolves')
})

test('validateFlowSteps refuses a mistyped expectation field', () => {
  const step = (expect: unknown): unknown[] => [{ name: 'assert', action: 'assert', expect }]
  // Each of these would otherwise be truthy and turn into a vacuous or crashing check at runtime.
  assert.throws(() => validateFlowSteps(step({ visible: 1 })), /expect\.visible must be a string/u)
  assert.throws(() => validateFlowSteps(step({ text: true })), /expect\.text must be a string/u)
  assert.throws(() => validateFlowSteps(step({ url: ['/a'] })), /expect\.url must be a string/u)
  assert.throws(() => validateFlowSteps(step({ noError: 'yes' })), /expect\.noError must be a boolean/u)
  assert.throws(() => validateFlowSteps(step({ visible: 'x', noError: 0 })), /expect\.noError must be a boolean/u)
  // A well-typed expectation still passes untouched.
  assert.deepEqual(
    validateFlowSteps(step({ visible: 'x', text: 'y', url: '/z', noError: false }))[0]?.expect,
    { visible: 'x', text: 'y', url: '/z', noError: false },
  )
})
