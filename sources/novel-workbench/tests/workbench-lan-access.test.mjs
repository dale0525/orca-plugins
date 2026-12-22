// Front-end LAN-access degradation and the local-network link chip.
//
// Issue #10 lets a LAN device open the full workbench for reading and editing, while
// AI dispatch, zhuque detection and the local bridge stay local-only. These tests
// drive the real shipped fragments (not pattern matches) so a missing binding, a
// forgotten disable, or a silent 403 surfaces here rather than in the browser.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'

import { CLIENT_FRAGMENT_NAMES } from '../../../plugins/novel-workbench/runtime/cli/lib/client-build.mjs'
import { createMiniReact } from './workbench-v2-harness.mjs'

const CLIENT_DIR = resolve(import.meta.dirname, '..', 'client')
const LOCAL_ONLY = '仅支持在本机 Orca 中操作'

// Concatenate a fragment subset (mirroring the real build) and mount one component.
async function mountComponent(fragments, exportName, props = {}) {
  const sources = await Promise.all(fragments.map((name) => readFile(resolve(CLIENT_DIR, name), 'utf8')))
  const mini = createMiniReact()
  const React = mini.react
  const h = React.createElement
  const factory = new Function('React', 'h', sources.join('\n') + `\nreturn { ${exportName} }\n`)
  const Component = factory(React, h)[exportName]
  if (typeof Component !== 'function') throw new Error(`${exportName} is not a component in the given fragments`)
  const element = React.createElement(Component, props)
  const tree = await mini.render(element)
  return { tree, mini, element }
}

// Load pure helpers out of runtime.js without a React tree.
async function loadRuntimeHelpers() {
  const source = await readFile(resolve(CLIENT_DIR, 'runtime.js'), 'utf8')
  const factory = new Function(source + '\nreturn { resolveLanScope, lanScopeActive, readableErrorFromValue, copyStandaloneText, postContinuityCommand }\n')
  return factory()
}

/** Install globalThis keys for one test and restore them afterwards. */
async function withGlobals(patch, fn) {
  const saved = new Map()
  for (const key of Object.keys(patch)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    saved.set(key, descriptor)
    // Some hosts expose `navigator` (and friends) as getter-only accessors, so a
    // plain assignment throws; define an own data property instead.
    Object.defineProperty(globalThis, key, {
      value: patch[key],
      configurable: true,
      writable: true,
      enumerable: true,
    })
  }
  try {
    return await fn()
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
}

function collect(tree, predicate, out = []) {
  if (!tree) return out
  if (predicate(tree)) out.push(tree)
  for (const child of tree.children || []) collect(child, predicate, out)
  return out
}

function textOf(tree) {
  if (!tree) return ''
  if (typeof tree.text === 'string') return tree.text
  return (tree.children || []).map(textOf).join(' ')
}

function buttonsByText(tree, text) {
  return collect(tree, (node) => node.type === 'button' && textOf(node).includes(text))
}

// ---------------------------------------------------------------------------
// Scope resolution — the fallback is what keeps the local first paint usable and
// a LAN first paint honest before `/api/novel/context` answers.
// ---------------------------------------------------------------------------

test('resolveLanScope: explicit scope wins, missing scope falls back to hostname', async () => {
  const { resolveLanScope } = await loadRuntimeHelpers()
  assert.equal(resolveLanScope('lan', '127.0.0.1'), true, 'explicit lan scope is authoritative')
  assert.equal(resolveLanScope('local', '192.168.1.9'), false, 'explicit local scope is authoritative')
  assert.equal(resolveLanScope(null, '127.0.0.1'), false)
  assert.equal(resolveLanScope(null, 'localhost'), false)
  assert.equal(resolveLanScope(null, '[::1]'), false)
  assert.equal(resolveLanScope(undefined, '192.168.1.9'), true, 'unknown hostname on a non-loopback origin fails closed to LAN')
  assert.equal(resolveLanScope(null, ''), false, 'an unmeasurable hostname must not disable local controls')
  assert.equal(resolveLanScope(null, undefined), false)
})

test('resolveLanScope: a bare 127. prefix is not loopback — 127.evil.com is LAN', async () => {
  const { resolveLanScope } = await loadRuntimeHelpers()
  // Full dotted-quad loopback stays local…
  assert.equal(resolveLanScope(null, '127.0.0.1'), false)
  assert.equal(resolveLanScope(null, '127.1.2.3'), false)
  // …but a hostname that merely starts with `127.` resolves off-box and must fail closed.
  assert.equal(resolveLanScope(null, '127.evil.com'), true, '127.evil.com must not be trusted as local')
  assert.equal(resolveLanScope(null, '127.0.0.1.evil.com'), true)
  assert.equal(resolveLanScope(null, '1270.0.0.1'), true)
  // IPv6 loopback bracket/plain forms still read local.
  assert.equal(resolveLanScope(null, '::1'), false)
  assert.equal(resolveLanScope(null, '[::1]'), false)
})

test('lanScopeActive reflects the standalone global only', async () => {
  const { lanScopeActive } = await loadRuntimeHelpers()
  await withGlobals({ __NW_LAN_SCOPE: undefined }, async () => {
    assert.equal(lanScopeActive(), false, 'the Orca plugin never defines the flag, so it stays local')
  })
  await withGlobals({ __NW_LAN_SCOPE: true }, async () => {
    assert.equal(lanScopeActive(), true)
  })
  await withGlobals({ __NW_LAN_SCOPE: false }, async () => {
    assert.equal(lanScopeActive(), false)
  })
})

test('readableErrorFromValue surfaces the local_only message, never the raw code', async () => {
  const { readableErrorFromValue } = await loadRuntimeHelpers()
  assert.equal(readableErrorFromValue({ error: 'local_only', message: '该功能仅支持在本机 Orca 中操作' }), '该功能仅支持在本机 Orca 中操作')
  assert.equal(readableErrorFromValue({ error: 'local_only' }), LOCAL_ONLY)
  // The host/origin guard codes collapse to the same instruction instead of leaking.
  assert.equal(readableErrorFromValue({ error: 'forbidden host' }), LOCAL_ONLY)
  assert.equal(readableErrorFromValue({ error: 'forbidden_host' }), LOCAL_ONLY)
  assert.equal(readableErrorFromValue({ error: 'boom' }), 'boom')
  assert.equal(readableErrorFromValue(null, '兜底文案'), '兜底文案')
})

test('postContinuityCommand turns a local_only 403 into a readable message', async () => {
  const { postContinuityCommand } = await loadRuntimeHelpers()
  const fetchStub = async () => ({
    ok: false,
    status: 403,
    text: async () => JSON.stringify({ error: 'local_only', message: '该功能仅支持在本机 Orca 中操作' }),
  })
  await withGlobals({
    fetch: fetchStub,
    window: { location: { origin: 'http://127.0.0.1:10000' } },
    AbortController: globalThis.AbortController,
  }, async () => {
    await assert.rejects(
      () => postContinuityCommand('s1', { command: { action: 'preview' } }),
      (error) => {
        assert.equal(error.message, '该功能仅支持在本机 Orca 中操作')
        return true
      },
    )
  })
})

// ---------------------------------------------------------------------------
// The top-bar LAN chip.
// ---------------------------------------------------------------------------

const CHIP_FRAGMENTS = ['constants.js', 'runtime.js', 'ui.js', 'shell.js']

test('LAN chip renders nothing while LAN access is off', async () => {
  const { tree } = await mountComponent(CHIP_FRAGMENTS, 'LanStatusChip', { lanEnabled: false, lanUrls: ['http://192.168.1.9:17890'] })
  assert.equal(tree, null, 'lanEnabled=false must add zero visual noise')
})

test('LAN chip shows the not-ready pill when enabled but no address is available', async () => {
  const statuses = []
  const { tree } = await mountComponent(CHIP_FRAGMENTS, 'LanStatusChip', {
    lanEnabled: true,
    lanUrls: [],
    onStatus: (value) => statuses.push(value),
  })
  const pill = collect(tree, (node) => node.props && node.props['data-dn-lan-chip'] === 'pending')[0]
  assert.ok(pill, 'a not-ready chip must render')
  assert.equal(textOf(pill), '局域网未就绪')
  assert.equal(pill.props.title, '未检测到可用局域网地址，请检查网络连接')
  pill.props.onClick()
  assert.equal(statuses.at(-1).label, '未检测到可用局域网地址，请检查网络连接')
})

test('LAN chip shows the first URL and copies it when the clipboard succeeds', async () => {
  const statuses = []
  const written = []
  await withGlobals({
    navigator: { clipboard: { writeText: async (value) => { written.push(value) } } },
  }, async () => {
    const primary = 'http://192.168.1.9:17890'
    const { tree } = await mountComponent(CHIP_FRAGMENTS, 'LanStatusChip', {
      lanEnabled: true,
      lanUrls: [primary, 'http://10.0.0.5:17890'],
      onStatus: (value) => statuses.push(value),
    })
    const chip = collect(tree, (node) => node.props && node.props['data-dn-lan-chip'] === 'ready')[0]
    assert.ok(chip, 'a ready chip must render')
    assert.ok(textOf(chip).includes(primary), 'the first URL is shown')
    const copy = collect(tree, (node) => node.props && node.props['data-dn-lan-copy'] === primary)[0]
    assert.ok(copy, 'the primary URL has a copy button')
    await copy.props.onClick()
    assert.deepEqual(written, [primary], 'the copy is the complete URL')
    assert.equal(statuses.at(-1).tone, 'ok')
    assert.ok(statuses.at(-1).label.includes(primary))
  })
})

test('LAN chip falls back to execCommand when clipboard rejects', async () => {
  const statuses = []
  let execCalls = 0
  const fakeDocument = {
    body: { appendChild() {}, removeChild() {} },
    createElement: () => ({ setAttribute() {}, style: {}, select() {}, value: '' }),
    execCommand: () => { execCalls += 1; return true },
  }
  await withGlobals({
    navigator: { clipboard: { writeText: async () => { throw new Error('insecure context') } } },
    document: fakeDocument,
  }, async () => {
    const primary = 'http://192.168.1.9:17890'
    const { tree } = await mountComponent(CHIP_FRAGMENTS, 'LanStatusChip', {
      lanEnabled: true,
      lanUrls: [primary],
      onStatus: (value) => statuses.push(value),
    })
    const copy = collect(tree, (node) => node.props && node.props['data-dn-lan-copy'] === primary)[0]
    await copy.props.onClick()
    assert.equal(execCalls, 1, 'execCommand is the fallback when the async clipboard throws')
    assert.equal(statuses.at(-1).tone, 'ok')
  })
})

test('LAN chip expands to list and copy every address on a multi-NIC machine', async () => {
  const written = []
  await withGlobals({
    navigator: { clipboard: { writeText: async (value) => { written.push(value) } } },
  }, async () => {
    const urls = ['http://192.168.1.9:17890', 'http://10.0.0.5:17890']
    const { tree, mini, element } = await mountComponent(CHIP_FRAGMENTS, 'LanStatusChip', {
      lanEnabled: true,
      lanUrls: urls,
      onStatus: () => {},
    })
    const toggle = collect(tree, (node) => node.props && node.props['data-dn-lan-toggle'] === 'true')[0]
    assert.ok(toggle, 'multiple addresses offer an expand control')
    toggle.props.onClick()
    const expanded = await mini.render(element)
    const list = collect(expanded, (node) => node.props && node.props['data-dn-lan-list'] === 'true')[0]
    assert.ok(list, 'the expanded list renders')
    for (const url of urls) assert.ok(textOf(list).includes(url), `lists ${url}`)
    const copies = collect(expanded, (node) => node.type === 'button' && textOf(node) === '复制')
    assert.ok(copies.length >= urls.length, 'each address row has a copy button')
  })
})

// ---------------------------------------------------------------------------
// The continuity panel (story/panel.js) — preview and dispatch are local-only.
// ---------------------------------------------------------------------------

const PANEL_FRAGMENTS = CLIENT_FRAGMENT_NAMES

function routingProps(overrides = {}) {
  return {
    settings: { toggles: {}, overrides: {}, dormantThreshold: 5 },
    onSettingsChange: () => {},
    tier: 't1',
    onTierChange: () => {},
    preview: { dispatch: {}, instruction: '巡检指令正文' },
    running: false,
    error: '',
    degradedNote: '',
    lastResult: null,
    disabled: false,
    onRun: () => {},
    onConfirm: () => {},
    ...overrides,
  }
}

test('continuity panel disables preview and dispatch on a LAN view, with a reason', async () => {
  await withGlobals({ __NW_LAN_SCOPE: true }, async () => {
    const { tree } = await mountComponent(PANEL_FRAGMENTS, 'StoryRoutingPanel', routingProps())
    assert.ok(textOf(tree).includes(LOCAL_ONLY), 'the local-only reason is shown')
    const generate = buttonsByText(tree, '生成巡检指令')[0]
    const confirm = buttonsByText(tree, '确认并派发')[0]
    assert.ok(generate && generate.props.disabled === true, 'preview is disabled')
    assert.ok(confirm && confirm.props.disabled === true, 'dispatch is disabled')
  })
})

test('continuity panel stays fully usable on a local view', async () => {
  await withGlobals({ __NW_LAN_SCOPE: false }, async () => {
    const { tree } = await mountComponent(PANEL_FRAGMENTS, 'StoryRoutingPanel', routingProps())
    assert.ok(!textOf(tree).includes(LOCAL_ONLY), 'no local-only note locally')
    const generate = buttonsByText(tree, '生成巡检指令')[0]
    const confirm = buttonsByText(tree, '确认并派发')[0]
    assert.ok(generate && !generate.props.disabled, 'preview is enabled')
    assert.ok(confirm && !confirm.props.disabled, 'dispatch is enabled')
  })
})

test('copyInstruction uses execCommand when the clipboard is unavailable and reports success', async () => {
  const fakeDocument = {
    body: { appendChild() {}, removeChild() {} },
    createElement: () => ({ setAttribute() {}, style: {}, select() {}, value: '' }),
    execCommand: () => true,
  }
  await withGlobals({ __NW_LAN_SCOPE: false, navigator: undefined, document: fakeDocument }, async () => {
    const { tree, mini, element } = await mountComponent(PANEL_FRAGMENTS, 'StoryRoutingPanel', routingProps())
    const copy = buttonsByText(tree, '复制到 Orca Chat')[0]
    assert.ok(copy, 'the copy button exists')
    await copy.props.onClick()
    const settled = await mini.render(element)
    assert.ok(textOf(settled).includes('已复制；请粘贴到 Orca Chat 执行。'), 'a successful fallback copy is reported')
  })
})

// ---------------------------------------------------------------------------
// Zhuque detection — local-only route.
// ---------------------------------------------------------------------------

test('zhuque panel disables detection on a LAN view and explains why', async () => {
  await withGlobals({ __NW_LAN_SCOPE: true }, async () => {
    const { tree } = await mountComponent(PANEL_FRAGMENTS, 'ZhuquePanel', {
      sessionId: 's1',
      projectPath: 'works/demo',
      eventPath: 'works/demo/01_novel/events/unit_1/1.md',
      proseRootRef: { current: null },
      bodySignature: 'sig',
      result: null,
      quota: null,
      onResult: () => {},
      onError: () => {},
    })
    assert.ok(textOf(tree).includes(LOCAL_ONLY), 'local-only note is shown')
    const full = buttonsByText(tree, '检测全文')[0]
    const selected = buttonsByText(tree, '检测所选')[0]
    assert.ok(full && full.props.disabled === true, '检测全文 is disabled')
    assert.ok(selected && selected.props.disabled === true, '检测所选 is disabled')
  })
})

// ---------------------------------------------------------------------------
// Production — bridge dispatch and chat-command are local-only.
// ---------------------------------------------------------------------------

function productionFetch(jobs) {
  return async (url) => {
    const text = async () => JSON.stringify(
      String(url).includes('/api/novel/jobs') ? { jobs } : {},
    )
    return { ok: true, status: 200, text }
  }
}

test('production disables 发送到 Agent and the mode-B chat controls on a LAN view', async () => {
  const jobs = [{ job_id: 'j1', shot_id: 'ep01-shot01', status: 'prepared', prompt: 'p', updated_at: '2024-01-01T00:00:00Z' }]
  await withGlobals({
    __NW_LAN_SCOPE: true,
    fetch: productionFetch(jobs),
    window: { location: { origin: 'http://127.0.0.1:10000' } },
  }, async () => {
    const { tree } = await mountComponent(PANEL_FRAGMENTS, 'ProductionView', {
      sessionId: 's1',
      project: { path: 'works/demo', project_id: 'p1', title: '演示' },
      onStatus: () => {},
      onLaunch: async () => ({ ok: true }),
      externalEventRev: 0,
    })
    assert.ok(textOf(tree).includes(LOCAL_ONLY), 'local-only note is shown')
    const send = buttonsByText(tree, '发送到 Agent')[0]
    assert.ok(send && send.props.disabled === true, '发送到 Agent is disabled')
    const parse = buttonsByText(tree, '解析 Chat 指令')[0]
    assert.ok(parse && parse.props.disabled === true, 'mode-B parse is disabled')
  })
})

// The draft form's primary button runs the same ref2va POST as a shot-card footer,
// so it is a second local-only entry the LAN view must disable — not just the bridge
// and mode-B controls above.

function recordingProductionFetch(jobs, jobPost = null) {
  const calls = []
  const fetch = async (url, init = {}) => {
    const path = new URL(String(url), 'http://127.0.0.1').pathname
    const method = (init.method || 'GET').toUpperCase()
    calls.push({ method, path, body: init.body ? JSON.parse(init.body) : null })
    if (method === 'POST' && path.startsWith('/api/novel/jobs') && jobPost) {
      return { ok: jobPost.ok, status: jobPost.status, text: async () => JSON.stringify(jobPost.body) }
    }
    const value = path.startsWith('/api/novel/jobs') ? { jobs } : {}
    return { ok: true, status: 200, text: async () => JSON.stringify(value) }
  }
  return { fetch, calls }
}

function productionProps(overrides = {}) {
  return {
    sessionId: 's1',
    project: { path: 'works/demo', project_id: 'p1', title: '演示' },
    onStatus: () => {},
    externalEventRev: 0,
    ...overrides,
  }
}

function sampleJobs() {
  return [{ job_id: 'j1', shot_id: 'ep01-shot01', status: 'prepared', prompt: 'p', updated_at: '2024-01-01T00:00:00Z' }]
}

test('production 准备生成（登记草稿） is disabled on a LAN view and never POSTs the job', async () => {
  const { fetch, calls } = recordingProductionFetch(sampleJobs())
  await withGlobals({
    __NW_LAN_SCOPE: true,
    fetch,
    window: { location: { origin: 'http://192.168.1.9:17890' } },
  }, async () => {
    const { tree } = await mountComponent(PANEL_FRAGMENTS, 'ProductionView', productionProps())
    assert.ok(textOf(tree).includes(LOCAL_ONLY), 'local-only note is shown')
    const prepare = buttonsByText(tree, '准备生成（登记草稿）')[0]
    assert.ok(prepare, 'the draft prepare button exists')
    assert.equal(prepare.props.disabled, true, 'the draft prepare button is disabled on a LAN view')
    // The shot-card footers run the same ref2va POST, so they go dead too.
    const footer = collect(tree, (node) => node.type === 'button' && textOf(node) === '准备生成')[0]
    assert.ok(footer, 'a shot-card 准备生成 footer exists')
    assert.equal(footer.props.disabled, true, 'the shot-card footer is disabled on a LAN view')
    const postCount = () => calls.filter((call) => call.method === 'POST' && call.path.startsWith('/api/novel/jobs')).length
    const before = postCount()
    prepare.props.onClick()
    footer.props.onClick({ stopPropagation() {} })
    assert.equal(postCount(), before, 'clicking a disabled LAN prepare never sends the job POST')
  })
})

test('production shows a readable Chinese message (never the raw local_only code) when prepare fails', async () => {
  const { fetch } = recordingProductionFetch(sampleJobs(), {
    ok: false,
    status: 403,
    body: { error: 'local_only', message: '该功能仅支持在本机 Orca 中操作' },
  })
  await withGlobals({
    __NW_LAN_SCOPE: false,
    fetch,
    window: { location: { origin: 'http://127.0.0.1:10000' } },
  }, async () => {
    const { tree, mini, element } = await mountComponent(PANEL_FRAGMENTS, 'ProductionView', productionProps())
    const prepare = buttonsByText(tree, '准备生成（登记草稿）')[0]
    assert.ok(prepare && !prepare.props.disabled, 'a local view can press prepare')
    await prepare.props.onClick()
    await mini.render(element)
    const settled = await mini.render(element)
    const statusText = textOf(settled)
    assert.ok(statusText.includes('该功能仅支持在本机 Orca 中操作'), 'the server message is shown')
    assert.ok(!statusText.includes('local_only'), 'the raw technical code never reaches the UI')
  })
})

test('production keeps 准备生成（登记草稿） usable on a local view', async () => {
  const { fetch } = recordingProductionFetch(sampleJobs())
  await withGlobals({
    __NW_LAN_SCOPE: false,
    fetch,
    window: { location: { origin: 'http://127.0.0.1:10000' } },
  }, async () => {
    const { tree } = await mountComponent(PANEL_FRAGMENTS, 'ProductionView', productionProps())
    const prepare = buttonsByText(tree, '准备生成（登记草稿）')[0]
    assert.ok(prepare, 'the draft prepare button exists')
    assert.equal(prepare.props.disabled, false, 'the draft prepare button is enabled locally')
    const footer = collect(tree, (node) => node.type === 'button' && textOf(node) === '准备生成')[0]
    assert.ok(footer && footer.props.disabled === false, 'the shot-card footer is enabled locally')
  })
})

// ---------------------------------------------------------------------------
// Inception wizard — starting a project in the conversation is a bridge dispatch.
// ---------------------------------------------------------------------------

test('inception wizard disables 在对话中开始立项 on a LAN view', async () => {
  await withGlobals({ __NW_LAN_SCOPE: true }, async () => {
    const { tree, mini, element } = await mountComponent(PANEL_FRAGMENTS, 'InceptionWizard', {
      sessionId: 's1',
      onCancel: () => {},
      onCreated: () => {},
      onSubmit: async () => ({}),
      onLaunch: async () => ({ ok: true }),
      onLaunched: () => {},
      onLaunchOutcome: () => {},
      workspaceKey: 'demo',
    })
    assert.ok(textOf(tree).includes(LOCAL_ONLY), 'local-only note is shown')
    // Fill the inspiration box so the launch button's own empty-guard is not the
    // reason it is disabled — we are proving the LAN guard.
    const input = collect(tree, (node) => node.type === 'textarea' && node.props && node.props['aria-label'] === '立项灵感输入')[0]
    assert.ok(input, 'the inspiration box exists')
    input.props.onChange({ target: { value: '一个深夜末班车的故事' } })
    const settled = await mini.render(element)
    const launch = buttonsByText(settled, '在对话中开始立项')[0]
    assert.ok(launch && launch.props.disabled === true, 'the launch button is disabled by the LAN guard')
  })
})

// ---------------------------------------------------------------------------
// Standalone entry wiring: `/api/novel/context` -> scope flag -> top-bar chip.
// Renders the real standalone shell against a mocked browser environment.
// ---------------------------------------------------------------------------

async function renderStandalone({ context, hostname = '127.0.0.1', clipboard = null, execResult = true }) {
  const { readFile } = await import('node:fs/promises')
  const prelude = await readFile(resolve(CLIENT_DIR, 'web/standalone-prelude.js'), 'utf8')
  const fragments = await Promise.all(CLIENT_FRAGMENT_NAMES.map((name) => readFile(resolve(CLIENT_DIR, name), 'utf8')))
  const entry = await readFile(resolve(CLIENT_DIR, 'web/standalone-entry.js'), 'utf8')
  const source = [prelude, ...fragments, entry].join('\n')

  const mini = createMiniReact()
  let captured = null
  const ReactDOM = { createRoot: () => ({ render: (element) => { captured = element } }) }

  const fakeHead = { children: [], appendChild(child) { fakeHead.children.push(child) } }
  const fakeBody = {
    children: [], appendChild(child) { fakeBody.children.push(child) },
    removeChild(child) { fakeBody.children.splice(fakeBody.children.indexOf(child), 1) },
    hasAttribute: () => false, toggleAttribute() {},
  }
  const fakeDocument = {
    head: fakeHead,
    body: fakeBody,
    documentElement: { classList: { contains: () => false, toggle() {} } },
    getElementById: () => ({}),
    createElement: (tag) => ({ tagName: String(tag).toUpperCase(), dataset: {}, style: {}, setAttribute() {}, select() {}, textContent: '', value: '' }),
    querySelector: () => null,
    addEventListener() {}, removeEventListener() {},
    execCommand: () => execResult,
  }
  const fakeWindow = {
    React: mini.react,
    ReactDOM,
    location: { search: '', hostname, origin: 'http://' + hostname + ':17890' },
    innerWidth: 1440,
    addEventListener() {}, removeEventListener() {},
  }
  const responses = {
    '/api/novel/context': context,
    '/api/novel/catalog': { schema_version: 1, projects: [], voices: [] },
    '/api/novel/bridge/status': { connected: false, agents: [] },
  }
  const fetchCalls = []
  const fetchImpl = async (url) => {
    const path = new URL(String(url), 'http://127.0.0.1').pathname
    fetchCalls.push(path)
    const value = responses[path] ?? {}
    return { ok: true, status: 200, json: async () => value, text: async () => JSON.stringify(value) }
  }
  class FakeEventSource { addEventListener() {} close() {} }
  const fakeLocalStorage = { getItem: () => null, setItem() {} }
  const fakeNavigator = clipboard ? { clipboard } : {}

  delete globalThis.__NW_LAN_SCOPE
  delete globalThis.__NW_READ_ONLY
  // The bridge poll is the only `setInterval` in the shell; tracking its lifetime
  // is the one way to observe that a local->LAN scope flip stops the poll rather
  // than leaving a `[]` dependency's timer running to 403 forever.
  const activeIntervals = new Set()
  const realSetInterval = globalThis.setInterval
  const realClearInterval = globalThis.clearInterval
  globalThis.setInterval = (fn, ms) => {
    const id = realSetInterval(fn, ms)
    activeIntervals.add(id)
    return id
  }
  globalThis.clearInterval = (id) => {
    activeIntervals.delete(id)
    return realClearInterval(id)
  }
  let tree
  let lanScope
  let activeIntervalsAtSettle
  try {
    const factory = new Function(
      'window', 'document', 'fetch', 'EventSource', 'localStorage', 'crypto', 'navigator',
      source,
    )
    factory(fakeWindow, fakeDocument, fetchImpl, FakeEventSource, fakeLocalStorage, { randomUUID: () => 'test-id' }, fakeNavigator)
    assert.ok(captured, 'the standalone shell must mount a root element')
    tree = await mini.render(captured)
    lanScope = globalThis.__NW_LAN_SCOPE
    activeIntervalsAtSettle = activeIntervals.size
  } finally {
    globalThis.setInterval = realSetInterval
    globalThis.clearInterval = realClearInterval
    for (const id of activeIntervals) realClearInterval(id)
    activeIntervals.clear()
  }
  mini.unmount()
  delete globalThis.__NW_LAN_SCOPE
  delete globalThis.__NW_READ_ONLY
  return { tree, lanScope, fetchCalls, activeIntervalsAtSettle }
}

test('standalone entry: explicit lan scope sets the LAN flag and renders the link chip', async () => {
  const url = 'http://192.168.1.9:17890'
  const { tree, lanScope } = await renderStandalone({
    hostname: '192.168.1.9',
    context: { root: '/w', workspaceId: 'default', scope: 'lan', lanEnabled: true, lanUrls: [url] },
  })
  assert.equal(lanScope, true, 'scope=lan flips the shared LAN flag')
  const chip = collect(tree, (node) => node.props && node.props['data-dn-lan-chip'] === 'ready')[0]
  assert.ok(chip, 'the ready chip renders in the top bar')
  assert.ok(textOf(chip).includes(url), 'the chip shows the LAN URL')
})

test('standalone entry: explicit local scope clears the flag and adds no chip', async () => {
  const { tree, lanScope } = await renderStandalone({
    hostname: '127.0.0.1',
    context: { root: '/w', workspaceId: 'default', scope: 'local', lanEnabled: false, lanUrls: [] },
  })
  assert.equal(lanScope, false)
  const chip = collect(tree, (node) => node.props && (node.props['data-dn-lan-chip'] === 'ready' || node.props['data-dn-lan-chip'] === 'pending'))[0]
  assert.equal(chip, undefined, 'lanEnabled=false renders no chip')
})

test('standalone entry: missing scope falls back to the hostname', async () => {
  const remote = await renderStandalone({
    hostname: '192.168.1.9',
    context: { root: '/w', workspaceId: 'default' },
  })
  assert.equal(remote.lanScope, true, 'a non-loopback host without a scope fails closed to LAN')

  const local = await renderStandalone({
    hostname: '127.0.0.1',
    context: { root: '/w', workspaceId: 'default' },
  })
  assert.equal(local.lanScope, false, 'a loopback host without a scope stays local')
})

test('standalone entry: enabled but no address shows the not-ready chip, never 0.0.0.0', async () => {
  const { tree, lanScope } = await renderStandalone({
    hostname: '192.168.1.9',
    context: { root: '/w', workspaceId: 'default', scope: 'lan', lanEnabled: true, lanUrls: [] },
  })
  assert.equal(lanScope, true)
  const pill = collect(tree, (node) => node.props && node.props['data-dn-lan-chip'] === 'pending')[0]
  assert.ok(pill, 'the not-ready chip renders')
  assert.ok(!textOf(tree).includes('0.0.0.0'), 'no placeholder address is ever printed')
})

test('LAN chip reports failure when both clipboard paths fail', async () => {
  const statuses = []
  const fakeDocument = {
    body: { appendChild() {}, removeChild() {} },
    createElement: () => ({ setAttribute() {}, style: {}, select() {}, value: '' }),
    execCommand: () => false,
  }
  await withGlobals({
    navigator: { clipboard: { writeText: async () => { throw new Error('insecure') } } },
    document: fakeDocument,
  }, async () => {
    const primary = 'http://192.168.1.9:17890'
    const { tree } = await mountComponent(CHIP_FRAGMENTS, 'LanStatusChip', {
      lanEnabled: true,
      lanUrls: [primary],
      onStatus: (value) => statuses.push(value),
    })
    const copy = collect(tree, (node) => node.props && node.props['data-dn-lan-copy'] === primary)[0]
    await copy.props.onClick()
    assert.equal(statuses.at(-1).tone, 'danger', 'a failed copy is reported as failure')
    assert.ok(statuses.at(-1).label.includes('复制失败'))
  })
})

// ---------------------------------------------------------------------------
// Active-project report + bridge poll: both are local-only side effects.
// On a LAN view the shell must not POST /api/novel/active-project (the server
// 403s it) and must not poll /api/novel/bridge/status. Local behaviour is
// unchanged. The poll effect depends on `isLanScope`, so a scope that resolves
// from the hostname fallback (local) into the server's `lan` must stop a poll
// that already started.
// ---------------------------------------------------------------------------

test('standalone entry: a LAN view skips both the active-project write and the bridge poll', async () => {
  const { lanScope, fetchCalls, activeIntervalsAtSettle } = await renderStandalone({
    hostname: '192.168.1.9',
    context: { root: '/w', workspaceId: 'default', scope: 'lan', lanEnabled: true, lanUrls: ['http://192.168.1.9:17890'] },
  })
  assert.equal(lanScope, true)
  assert.ok(!fetchCalls.includes('/api/novel/active-project'), 'a LAN view never reports the active project (server 403s it)')
  assert.ok(!fetchCalls.includes('/api/novel/bridge/status'), 'a LAN view never polls the local-only bridge status')
  assert.equal(activeIntervalsAtSettle, 0, 'no bridge poll interval is left running on a LAN view')
})

test('standalone entry: a local view still reports the active project and polls the bridge', async () => {
  const { lanScope, fetchCalls, activeIntervalsAtSettle } = await renderStandalone({
    hostname: '127.0.0.1',
    context: { root: '/w', workspaceId: 'default', scope: 'local', lanEnabled: false, lanUrls: [] },
  })
  assert.equal(lanScope, false)
  assert.ok(fetchCalls.includes('/api/novel/active-project'), 'local behaviour is unchanged: the active project is reported')
  assert.ok(fetchCalls.includes('/api/novel/bridge/status'), 'local view polls the bridge status')
  assert.equal(activeIntervalsAtSettle, 1, 'the bridge poll interval is running locally')
})

test('standalone entry: a scope that resolves local->lan stops an already-started bridge poll', async () => {
  // First paint has no scope yet, so the loopback hostname reads local and the poll
  // starts. The context then answers `scope: lan`; the effect must re-run on that
  // change and clear the interval, not leave it to 403 every 15s.
  const { lanScope, fetchCalls, activeIntervalsAtSettle } = await renderStandalone({
    hostname: '127.0.0.1',
    context: { root: '/w', workspaceId: 'default', scope: 'lan' },
  })
  assert.equal(lanScope, true, 'the server scope wins over the hostname fallback')
  assert.ok(fetchCalls.includes('/api/novel/bridge/status'), 'the poll started while the fallback said local')
  assert.equal(activeIntervalsAtSettle, 0, 'the poll interval is cleared once the scope resolves to lan')
  assert.ok(!fetchCalls.includes('/api/novel/active-project'), 'the active-project write is skipped once the scope is lan')
})

// ---------------------------------------------------------------------------
// Production: the bridge-dispatch / chat-command local_only result must reach the
// writer as its readable message, never as a false "copied" success, and the chat
// instruction copy must fall back to execCommand like the rest of the shell.
// ---------------------------------------------------------------------------

test('production surfaces the local_only message (not a false copy) when dispatch is refused', async () => {
  const jobs = [{ job_id: 'j1', shot_id: 'ep01-shot01', status: 'prepared', prompt: 'p', updated_at: '2024-01-01T00:00:00Z' }]
  await withGlobals({
    __NW_LAN_SCOPE: false,
    fetch: productionFetch(jobs),
    window: { location: { origin: 'http://127.0.0.1:10000' } },
  }, async () => {
    const { tree, mini, element } = await mountComponent(PANEL_FRAGMENTS, 'ProductionView', {
      sessionId: 's1',
      project: { path: 'works/demo', project_id: 'p1', title: '演示' },
      onStatus: () => {},
      onLaunch: async () => ({ ok: false, reason: 'local_only', message: '该功能仅支持在本机 Orca 中操作' }),
      externalEventRev: 0,
    })
    const send = buttonsByText(tree, '发送到 Agent')[0]
    assert.ok(send && !send.props.disabled, 'a local view can send')
    await send.props.onClick()
    await mini.render(element)
    const settled = await mini.render(element)
    assert.ok(textOf(settled).includes('该功能仅支持在本机 Orca 中操作'), 'the readable reason is shown')
    assert.ok(!textOf(settled).includes('已复制到剪贴板'), 'a refused dispatch is never reported as a copy')
  })
})

test('production chat-instruction copy falls back to execCommand when the clipboard rejects', async () => {
  const jobs = [{ job_id: 'j1', shot_id: 'ep01-shot01', status: 'prepared', prompt: 'p', updated_at: '2024-01-01T00:00:00Z' }]
  let execCalls = 0
  const fakeDocument = {
    body: { appendChild() {}, removeChild() {} },
    createElement: () => ({ setAttribute() {}, style: {}, select() {}, value: '' }),
    execCommand: () => { execCalls += 1; return true },
  }
  await withGlobals({
    __NW_LAN_SCOPE: false,
    navigator: { clipboard: { writeText: async () => { throw new Error('insecure context') } } },
    document: fakeDocument,
    fetch: productionFetch(jobs),
    window: { location: { origin: 'http://127.0.0.1:10000' } },
  }, async () => {
    const { tree, mini, element } = await mountComponent(PANEL_FRAGMENTS, 'ProductionView', {
      sessionId: 's1',
      project: { path: 'works/demo', project_id: 'p1', title: '演示' },
      onStatus: () => {},
      externalEventRev: 0,
    })
    const copy = buttonsByText(tree, '复制到 Orca Chat')[0]
    assert.ok(copy, 'without a bridge the copy button is offered')
    await copy.props.onClick()
    await mini.render(element)
    const settled = await mini.render(element)
    assert.ok(execCalls >= 1, 'the execCommand fallback ran')
    assert.ok(textOf(settled).includes('已复制；请粘贴到 Orca Chat 并确认后再进入 running。'), 'a successful fallback copy is reported')
  })
})

// ---------------------------------------------------------------------------
// Inception wizard: a refused launch shows the readable reason, never "指令已复制".
// ---------------------------------------------------------------------------

test('inception wizard surfaces the local_only message instead of a false copy claim', async () => {
  await withGlobals({ __NW_LAN_SCOPE: false }, async () => {
    const { tree, mini, element } = await mountComponent(PANEL_FRAGMENTS, 'InceptionWizard', {
      sessionId: 's1',
      onCancel: () => {},
      onCreated: () => {},
      onSubmit: async () => ({}),
      onLaunch: async () => ({ ok: false, reason: 'local_only', message: '该功能仅支持在本机 Orca 中操作' }),
      onLaunched: () => {},
      onLaunchOutcome: () => {},
      workspaceKey: 'demo',
    })
    const input = collect(tree, (node) => node.type === 'textarea' && node.props && node.props['aria-label'] === '立项灵感输入')[0]
    assert.ok(input, 'the inspiration box exists')
    input.props.onChange({ target: { value: '一个深夜末班车的故事' } })
    const withText = await mini.render(element)
    const launch = buttonsByText(withText, '在对话中开始立项')[0]
    assert.ok(launch && !launch.props.disabled, 'a local view can launch')
    await launch.props.onClick()
    await mini.render(element)
    const settled = await mini.render(element)
    assert.ok(textOf(settled).includes('该功能仅支持在本机 Orca 中操作'), 'the readable reason is shown')
    assert.ok(!textOf(settled).includes('指令已复制'), 'a refused launch is never reported as a copy')
  })
})

// ---------------------------------------------------------------------------
// Inception wizard modes B/C: the "交给 Agent 深化" launchpad is a bridge dispatch
// too, so it must be disabled on a LAN view exactly like mode A's launch button.
// ---------------------------------------------------------------------------

function inceptionProps() {
  return {
    sessionId: 's1',
    onCancel: () => {},
    onCreated: () => {},
    onSubmit: async () => ({}),
    onLaunch: async () => ({ ok: true }),
    onLaunched: () => {},
    onLaunchOutcome: () => {},
    workspaceKey: 'demo',
  }
}

for (const mode of [
  { pill: '模式 B：题材模板', label: 'Mode B' },
  { pill: '模式 C：专家向导', label: 'Mode C' },
]) {
  test(`inception wizard ${mode.label}: 交给 Agent 深化 is disabled on a LAN view`, async () => {
    await withGlobals({ __NW_LAN_SCOPE: true }, async () => {
      const { tree, mini, element } = await mountComponent(PANEL_FRAGMENTS, 'InceptionWizard', inceptionProps())
      const pill = buttonsByText(tree, mode.pill)[0]
      assert.ok(pill, `${mode.pill} pill exists`)
      pill.props.onClick()
      const inMode = await mini.render(element)
      const step5 = collect(inMode, (node) => node.type === 'button' && node.props && node.props['aria-label'] === '5. 预览与落盘')[0]
      assert.ok(step5, 'the step-5 tab exists in this mode')
      step5.props.onClick()
      const atStep5 = await mini.render(element)
      const deepen = buttonsByText(atStep5, '在对话中交给 Agent 深化')[0]
      assert.ok(deepen, 'the 交给 Agent 深化 button renders at step 5')
      assert.equal(deepen.props.disabled, true, 'the LAN guard disables the deepen launch')
      assert.ok(textOf(atStep5).includes(LOCAL_ONLY), 'the local-only note is shown')
    })
  })
}

// ---------------------------------------------------------------------------
// Volumes continuity panel: the dispatch button swallows a local_only result into
// the panel's status rather than claiming the instruction was copied.
// ---------------------------------------------------------------------------

function volumesFetch() {
  return async (url, options) => {
    const path = new URL(String(url), 'http://127.0.0.1').pathname
    const parsed = options && options.body ? JSON.parse(options.body) : {}
    let body = {}
    if (path.includes('story-index')) body = { index: { chapters: [], entities: [] } }
    else if (path.includes('continuity-command')) {
      const action = parsed.command && parsed.command.action
      body = action === 'preview'
        ? { preview: { instruction: '巡检指令正文', dispatch: {} }, routing_note: '' }
        : { command: { routing: {} }, dispatch: {}, routing_note: '' }
    }
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
  }
}

test('volumes continuity dispatch consumes a local_only result and stays honest', async () => {
  const launches = []
  await withGlobals({
    __NW_LAN_SCOPE: false,
    fetch: volumesFetch(),
    window: { location: { origin: 'http://127.0.0.1:10000' } },
  }, async () => {
    const { tree, mini, element } = await mountComponent(PANEL_FRAGMENTS, 'VolumesView', {
      sessionId: 's1',
      project: { path: 'works/demo', project_id: 'p1', title: '演示', chapters: [], volumes: [] },
      view: 'chapters',
      onStatus: () => {},
      onLaunch: async (request) => { launches.push(request); return { ok: false, reason: 'local_only', message: '该功能仅支持在本机 Orca 中操作' } },
    })
    // Expand the continuity panels so the routing panel mounts.
    const toggle = collect(tree, (node) => node.props && node.props['data-dn-volumes-panels-toggle'] === 'true')[0]
    assert.ok(toggle, 'the continuity panel toggle exists')
    toggle.props.onClick()
    let mounted = await mini.render(element)
    // Generate the preview so the confirm button renders.
    const generate = buttonsByText(mounted, '生成巡检指令')[0]
    assert.ok(generate, 'the preview button exists')
    await generate.props.onClick()
    await mini.render(element)
    mounted = await mini.render(element)
    const confirm = buttonsByText(mounted, '确认并派发')[0]
    assert.ok(confirm, 'the confirm button renders once a preview exists')
    await confirm.props.onClick()
    await mini.render(element)
    const settled = await mini.render(element)
    assert.equal(launches.length, 1, 'the dispatch went through onLaunch')
    assert.equal(launches[0].kind, 'continuity-patrol', 'the correct dispatch kind is sent')
    assert.ok(!textOf(settled).includes('指令已复制'), 'a local_only refusal is never reported as a copy')
  })
})
