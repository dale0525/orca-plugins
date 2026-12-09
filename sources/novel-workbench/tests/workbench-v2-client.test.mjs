// V2 client integration: run the real workbench component against a simulated
// DSH shell and assert the two promises that matter —
//   1. a session outside the Novel Workbench workspace leaves the shell untouched;
//   2. a session inside it reserves the centre column and releases it on unmount.
//
// The component is executed through a tiny hook runtime rather than a browser so
// the gating and reservation logic is covered by the normal test run.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { loadClientSource } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const CLIENT_SOURCE = await loadClientSource()

/**
 * Evaluate the client against a fresh hook runtime.
 * Each render needs its own instance: hook state and effect deps are per-tree,
 * and sharing one runtime across tests would leak state between them.
 */
function instantiateClient() {
  const react = createReactRuntime()
  const factory = new Function('require', 'module', 'exports', CLIENT_SOURCE + '\nreturn module.exports\n')
  const module = { exports: {} }
  const clientModule = factory((id) => (id === 'react' ? react : {}), module, module.exports)
  return { clientModule, react }
}

/** Minimal hook runtime: enough to execute the component body and its effects. */
function createReactRuntime() {
  const runtime = { hooks: [], cursor: 0, cleanups: [], pendingEffects: [], deps: [] }
  return {
    runtime,
    createElement(type, props, ...children) {
      return { type, props: props || {}, children }
    },
    useState(initial) {
      const index = runtime.cursor++
      if (!(index in runtime.hooks)) runtime.hooks[index] = typeof initial === 'function' ? initial() : initial
      return [runtime.hooks[index], (next) => { runtime.hooks[index] = typeof next === 'function' ? next(runtime.hooks[index]) : next }]
    },
    useRef(initial) {
      const index = runtime.cursor++
      if (!(index in runtime.hooks)) runtime.hooks[index] = { current: initial }
      return runtime.hooks[index]
    },
    useCallback(fn) { runtime.cursor++; return fn },
    useMemo(fn) { runtime.cursor++; return fn() },
    // Dependency arrays are honoured: an effect re-running unconditionally would
    // re-snapshot the squeeze it already applied and break the restore contract.
    useEffect(fn, deps) {
      const index = runtime.cursor++
      const previous = runtime.deps[index]
      const changed = previous === undefined || deps === undefined
        || deps.length !== previous.length
        || deps.some((value, i) => !Object.is(value, previous[i]))
      runtime.deps[index] = deps
      if (changed) runtime.pendingEffects.push(fn)
    },
    __start() { runtime.cursor = 0; runtime.pendingEffects = [] },
    __runEffects() {
      for (const effect of runtime.pendingEffects) {
        const cleanup = effect()
        if (typeof cleanup === 'function') runtime.cleanups.push(cleanup)
      }
      runtime.pendingEffects = []
    },
    __unmount() {
      while (runtime.cleanups.length > 0) runtime.cleanups.pop()()
    },
    /** Cheap fingerprint of hook state, used to detect when another pass is needed. */
    __stateSignature() {
      return runtime.hooks.map((value) => {
        if (value === null || typeof value !== 'object') return String(value)
        if ('current' in value) return 'ref:' + String(value.current)
        return 'obj:' + Object.keys(value).join(',')
      }).join('|')
    },
  }
}

function fakeElement(tag = 'div') {
  const properties = new Map()
  const attributes = new Map()
  const element = {
    tagName: tag.toUpperCase(),
    children: [],
    parentElement: null,
    isConnected: true,
    dataset: {},
    style: {
      paddingLeft: '',
      boxSizing: '',
      gridTemplateColumns: '',
      getPropertyValue: (name) => properties.get(name) || '',
      setProperty: (name, value) => { properties.set(name, value) },
      removeProperty: (name) => { properties.delete(name) },
    },
    attributes,
    setAttribute: (name, value) => { attributes.set(name, value) },
    removeAttribute: (name) => { attributes.delete(name) },
    getBoundingClientRect: () => ({ width: element.__width || 0, height: element.__height || 0 }),
    // The DOM exposes both spellings; production code may use either, so the
    // stand-in keeps them in sync.
    appendChild: (child) => {
      child.parentElement = element
      child.parentNode = element
      element.children.push(child)
      return child
    },
    removeChild: (child) => {
      const index = element.children.indexOf(child)
      if (index >= 0) element.children.splice(index, 1)
      child.parentElement = null
      child.parentNode = null
      return child
    },
    querySelector: () => null,
  }
  return element
}

/** Install a fake DSH shell: frame + centre column + overlay layer + head. */
function installShellEnvironment({ frameWidth = 1440, gridColumns = '280px minmax(0, 1fr) 0px', viewportWidth } = {}) {
  const head = fakeElement('head')
  const frame = fakeElement('div')
  frame.__width = frameWidth
  frame.style.gridTemplateColumns = gridColumns
  const overlay = fakeElement('div')
  overlay.parentElement = frame
  frame.appendChild(overlay)
  const center = fakeElement('div')
  center.__width = 0
  const mainOutlet = fakeElement('div')
  mainOutlet.parentElement = center
  center.appendChild(mainOutlet)

  const document = {
    head,
    createElement: (tag) => fakeElement(tag),
    querySelector(selector) {
      if (selector === '[data-shell-overlay]') return overlay
      if (selector === '[data-slot="main"]') return mainOutlet
      if (selector.startsWith('style[data-dn-style=')) {
        return head.children.find((child) => child.tagName === 'STYLE' && child.dataset.dnStyle) || null
      }
      return null
    },
  }
  const storage = new Map()
  // Listeners are recorded, not ignored: the resize path is a behaviour under test —
  // a handler that measures during the event reads the pre-reflow tracks — so a test
  // has to be able to fire one.
  const listeners = new Map()
  const window = {
    location: { origin: 'http://127.0.0.1:10000' },
    // The mobile form is decided from the live viewport, so a test that wants that
    // form has to give it one; unset reads as "not measurable" (desktop form).
    innerWidth: viewportWidth,
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(handler)
    },
    removeEventListener(type, handler) {
      const list = listeners.get(type) || []
      const at = list.indexOf(handler)
      if (at >= 0) list.splice(at, 1)
    },
  }
  const observers = { created: 0, disconnected: 0 }
  class FakeObserver {
    constructor() { observers.created += 1 }
    observe() {}
    disconnect() { observers.disconnected += 1 }
  }
  return { document, window, listeners, localStorage: { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, v) }, observers, FakeObserver, frame, center, head, overlay }
}

function makeFetch(root, catalog) {
  return async (url, init) => {
    const target = String(url)
    if (target.includes('/api/novel/active-project')) {
      return { ok: true, text: async () => JSON.stringify({ active_project: init && init.body ? JSON.parse(init.body) : null }) }
    }
    if (target.includes('/api/novel/context')) {
      return { ok: true, text: async () => JSON.stringify({ root }) }
    }
    if (target.includes('/api/novel/catalog')) {
      return { ok: true, text: async () => JSON.stringify(catalog) }
    }
    return { ok: false, text: async () => JSON.stringify({ error: 'unexpected ' + target }) }
  }
}

function makeSlots() {
  const registrations = []
  return {
    registrations,
    slots: {
      inject(name, factory) { registrations.push({ name, entry: factory() }) },
      // Mirrors the real contract: register(options, component) returns an
      // identity-bearing handle whose `owner` is the registered component.
      register(options, component) {
        return { id: options.id, name: options.name, order: options.order, owner: component, dispose() {} }
      },
    },
  }
}

function withEnvironment(environment, fn) {
  const globals = ['document', 'window', 'localStorage', 'ResizeObserver', 'MutationObserver']
  const saved = new Map(globals.map((key) => [key, globalThis[key]]))
  globalThis.document = environment.document
  globalThis.window = environment.window
  globalThis.localStorage = environment.localStorage
  globalThis.ResizeObserver = environment.FakeObserver
  globalThis.MutationObserver = environment.FakeObserver
  try {
    return fn()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
}

/** Run one render of the registered workbench with a fake global environment. */
async function renderWorkbench({ cwd, root, environment, instance, workspaces, sessionId = 's1', sessionRow, sessionsState, omitSessionIdProp = true }) {
  const { react, clientModule } = instance
  const globals = ['document', 'window', 'localStorage', 'fetch', 'ResizeObserver', 'MutationObserver', 'console']
  const saved = new Map(globals.map((key) => [key, globalThis[key]]))
  const catalog = { schema_version: 1, projects: [{ project_id: 'p1', title: '作品一', path: 'works/p1', current_stage: '01_novel', aspect_ratio: '16:9', chapter_count: 0, chapters: [], first_chapter_path: null, episode_count: 0 }], voices: [] }
  globalThis.document = environment.document
  globalThis.window = environment.window
  globalThis.localStorage = environment.localStorage
  globalThis.fetch = makeFetch(root, catalog)
  globalThis.ResizeObserver = environment.FakeObserver
  globalThis.MutationObserver = environment.FakeObserver
  try {
    const { slots, registrations } = makeSlots()
    clientModule.apply({ slots })
    const component = registrations[0].entry.owner
    const props = {
      ...(omitSessionIdProp ? {} : { sessionId }),
      // `sessionsState` supplies a verbatim host store snapshot. The default
      // fixture also mirrors the real host shape: SessionListState has NO `current`
      // field, so the open session is marked by mainView retention. Injecting a
      // fake `current` here is what let the workbench's missing-session bug ship.
      useSessions: (selector) => selector(sessionsState || { byId: { [sessionId]: { id: sessionId, retainedBy: { mainView: 1 }, ...(sessionRow || (cwd !== undefined ? { cwd } : {})) } } }),
      ...(workspaces ? { useWorkspaces: (selector) => selector({ items: workspaces }) } : {}),
    }
    // Mirror React's commit loop: render, run effects, and re-render while state
    // keeps changing, so effect-driven decisions are reflected like in the browser.
    let tree = null
    for (let pass = 0; pass < 5; pass += 1) {
      const before = react.__stateSignature()
      react.__start()
      tree = component(props)
      react.__runEffects()
      if (react.__stateSignature() === before) break
      // Let asynchronous state updates land before the next pass.
      await new Promise((done) => setTimeout(done, 0))
    }
    return { tree, registrations }
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
}

/** Run one render of the registered composer entry with a fake global environment. */
async function renderComposerEntry({ cwd, root, environment, instance, workspaces, sessionId = 's1', sessionRow }) {
  const { react, clientModule } = instance
  const globals = ['document', 'window', 'localStorage', 'fetch', 'ResizeObserver', 'MutationObserver', 'console']
  const saved = new Map(globals.map((key) => [key, globalThis[key]]))
  const catalog = { schema_version: 1, projects: [{ project_id: 'p1', title: '作品一', path: 'works/p1', current_stage: '01_novel', aspect_ratio: '16:9', chapter_count: 0, chapters: [], first_chapter_path: null, episode_count: 0 }], voices: [] }
  globalThis.document = environment.document
  globalThis.window = environment.window
  globalThis.localStorage = environment.localStorage
  globalThis.fetch = makeFetch(root, catalog)
  globalThis.ResizeObserver = environment.FakeObserver
  globalThis.MutationObserver = environment.FakeObserver
  try {
    const { slots, registrations } = makeSlots()
    clientModule.apply({ slots })
    const toggleEntry = registrations.find((r) => r.name === 'conversation.input.left')
    const component = toggleEntry.entry.owner
    const props = {
      sessionId,
      // Same real host shape as renderWorkbench: no `current`, mainView retention.
      useSessions: (selector) => selector({ byId: { [sessionId]: { id: sessionId, retainedBy: { mainView: 1 }, ...(sessionRow || (cwd !== undefined ? { cwd } : {})) } } }),
      ...(workspaces ? { useWorkspaces: (selector) => selector({ items: workspaces }) } : {}),
    }
    let tree = null
    for (let pass = 0; pass < 5; pass += 1) {
      const before = react.__stateSignature()
      react.__start()
      tree = component(props)
      react.__runEffects()
      if (react.__stateSignature() === before) break
      await new Promise((done) => setTimeout(done, 0))
    }
    return { tree, registrations, component, props }
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
}

test('V2 registers the overlay workbench and the composer entry', () => {
  const { clientModule } = instantiateClient()
  const { slots, registrations } = makeSlots()
  clientModule.apply({ slots })
  assert.equal(registrations.length, 2)
  assert.equal(registrations[0].name, 'shell.overlay')
  assert.equal(registrations[0].entry.id, 'novel-workbench')
  assert.equal(typeof registrations[0].entry.owner, 'function')
  assert.equal(registrations[1].name, 'conversation.input.left')
  assert.equal(registrations[1].entry.id, 'novel-workbench-entry')
  assert.equal(typeof registrations[1].entry.owner, 'function')
  // The composer row reads 完全权限 / 主检出 / 小说工作台. The worktree plugin owns
  // 主检出 and registers at order 10, so this entry has to sort after it; at order 5
  // it rendered to the LEFT of 主检出, which is the order the writer sees.
  assert.ok(registrations[1].entry.order > 10,
    'the entry sorts after 主检出, not before it')
})


test('V2 leaves a foreign workspace completely untouched', async () => {
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  const { tree } = await renderWorkbench({
    cwd: '/tmp/other-workspace',
    root: '/tmp/novel-works',
    environment,
    instance,
  })
  assert.equal(tree, null, 'no workbench may render outside its workspace')
  // No stylesheet, no reservation, no marker, no observers.
  assert.equal(environment.head.children.length, 0)
  assert.equal(environment.center.style.paddingLeft, '')
  assert.equal(environment.center.style.boxSizing, '')
  assert.equal(environment.center.attributes.has('data-dn-squeeze'), false)
  assert.equal(environment.observers.created, 0)
})

test('V2 takes over inside the workspace and reserves the centre column', async () => {
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  const { tree } = await renderWorkbench({
    cwd: '/tmp/novel-works/works/p1',
    root: '/tmp/novel-works',
    environment,
    instance,
  })
  assert.notEqual(tree, null, 'the workbench must render inside its workspace')
  assert.equal(tree.props['data-dn-workbench'], 'true')
  // 1440 frame - 280 sidebar = 1160 centre; chat 460 -> workbench 700.
  assert.equal(environment.center.style.paddingLeft, '700px')
  assert.equal(environment.center.style.boxSizing, 'border-box')
  assert.equal(environment.center.attributes.get('data-dn-squeeze'), 'true')
  assert.equal(environment.center.style.getPropertyValue('--dn-chat-content-width'), '428px')
  assert.equal(environment.head.children.length, 1, 'exactly one stylesheet is installed')
})

test('V2 restores the host shell exactly on unmount', async () => {
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  await renderWorkbench({
    cwd: '/tmp/novel-works',
    root: '/tmp/novel-works',
    environment,
    instance,
  })
  assert.equal(environment.center.style.paddingLeft, '700px')
  instance.react.__unmount()
  assert.equal(environment.center.style.paddingLeft, '')
  assert.equal(environment.center.style.boxSizing, '')
  assert.equal(environment.center.attributes.has('data-dn-squeeze'), false)
  assert.equal(environment.center.style.getPropertyValue('--dn-chat-content-width'), '')
  assert.equal(environment.head.children.length, 0, 'the stylesheet is removed with the plugin')
})

test('V2 re-reads the host tracks after the theme has applied its narrow rule', async () => {
  // The theme rewrites the frame's solved tracks through a media query, which fires
  // no resize and touches no attribute. Measured at an 834px viewport: the first read
  // ran before that stylesheet was applied, so the plugin kept the inline `56px`,
  // computed a 530px centre from an 810px frame and refused to engage — and nothing
  // ever told it to look again, which is why the workbench could not be opened at
  // tablet width at all. This drives the same sequence: a stale solve at mount, the
  // theme's solve a beat later, and the deferred re-read in between.
  const environment = installShellEnvironment({ frameWidth: 810 })
  const instance = instantiateClient()
  const { react, clientModule } = instance
  const globals = ['document', 'window', 'localStorage', 'fetch', 'ResizeObserver', 'MutationObserver', 'console', 'getComputedStyle']
  const saved = new Map(globals.map((key) => [key, globalThis[key]]))
  const catalog = { schema_version: 1, projects: [{ project_id: 'p1', title: '作品一', path: 'works/p1', current_stage: '01_novel', aspect_ratio: '16:9', chapter_count: 0, chapters: [], first_chapter_path: null, episode_count: 0 }], voices: [] }
  globalThis.document = environment.document
  globalThis.window = environment.window
  globalThis.localStorage = environment.localStorage
  globalThis.fetch = makeFetch('/tmp/novel-works', catalog)
  globalThis.ResizeObserver = environment.FakeObserver
  globalThis.MutationObserver = environment.FakeObserver
  globalThis.console = { warn() {}, error() {}, log() {}, info() {}, debug() {} }
  // Mount solve: the desktop rail is still there, so the centre is 528px — too narrow.
  let themed = false
  globalThis.getComputedStyle = () => ({ gridTemplateColumns: themed ? '0px 808px 0px' : '280px 528px 0px' })
  try {
    const { slots, registrations } = makeSlots()
    clientModule.apply({ slots })
    const component = registrations[0].entry.owner
    const props = {
      useSessions: (selector) => selector({ byId: { s1: { id: 's1', retainedBy: { mainView: 1 }, cwd: '/tmp/novel-works/works/p1' } } }),
    }
    const pass = async () => {
      react.__start()
      const tree = component(props)
      react.__runEffects()
      await new Promise((done) => setTimeout(done, 0))
      return tree
    }

    // The workspace root arrives from the Host asynchronously, and the measuring
    // effect only exists once it has: settle that first, or the deferred read would
    // be scheduled after the wait below and never observed.
    assert.equal(await pass(), null, 'a centre too narrow for both floors must not engage')
    assert.equal(await pass(), null, 'still too narrow once the workspace root has landed')

    // The theme applies its narrow-viewport rule: the rail collapses to a 0px track
    // and the centre becomes 808px, which fits. No resize event, no attribute write.
    themed = true
    await new Promise((done) => setTimeout(done, 320))
    const tree = await pass()
    assert.notEqual(tree, null, 'the deferred re-read must see the collapsed rail')
    assert.equal(environment.center.style.paddingLeft, '420px', 'and engage on the real centre width')
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
})

test('V2 re-reads the tracks after a resize, not just during it', async () => {
  // Crossing 1400 to 834 measured the old 280px sidebar inside the resize handler —
  // the media query had not rewritten the tracks yet — so the plugin computed a 528px
  // centre out of an 810px frame and stayed inactive at a width where it fits. Every
  // measurement therefore schedules one deferred re-read.
  const environment = installShellEnvironment({ frameWidth: 810 })
  const instance = instantiateClient()
  const { react, clientModule } = instance
  const globals = ['document', 'window', 'localStorage', 'fetch', 'ResizeObserver', 'MutationObserver', 'console', 'getComputedStyle']
  const saved = new Map(globals.map((key) => [key, globalThis[key]]))
  const catalog = { schema_version: 1, projects: [{ project_id: 'p1', title: '作品一', path: 'works/p1', current_stage: '01_novel', aspect_ratio: '16:9', chapter_count: 0, chapters: [], first_chapter_path: null, episode_count: 0 }], voices: [] }
  globalThis.document = environment.document
  globalThis.window = environment.window
  globalThis.localStorage = environment.localStorage
  globalThis.fetch = makeFetch('/tmp/novel-works', catalog)
  globalThis.ResizeObserver = environment.FakeObserver
  globalThis.MutationObserver = environment.FakeObserver
  globalThis.console = { warn() {}, error() {}, log() {}, info() {}, debug() {} }
  let themed = false
  globalThis.getComputedStyle = () => ({ gridTemplateColumns: themed ? '0px 808px 0px' : '280px 528px 0px' })
  try {
    const { slots, registrations } = makeSlots()
    clientModule.apply({ slots })
    const component = registrations[0].entry.owner
    const props = {
      useSessions: (selector) => selector({ byId: { s1: { id: 's1', retainedBy: { mainView: 1 }, cwd: '/tmp/novel-works/works/p1' } } }),
    }
    const pass = async () => {
      react.__start()
      const tree = component(props)
      react.__runEffects()
      await new Promise((done) => setTimeout(done, 0))
      return tree
    }
    await pass()
    await pass()

    // The window narrows: the resize handler fires while the tracks are still the old
    // desktop ones, and the media query rewrites them immediately after.
    const resizeHandlers = environment.listeners.get('resize') || []
    assert.ok(resizeHandlers.length > 0, 'the resize listener must be installed')
    for (const handler of resizeHandlers) handler()
    themed = true
    await new Promise((done) => setTimeout(done, 320))

    const tree = await pass()
    assert.notEqual(tree, null, 'the deferred re-read must pick up the collapsed rail')
    assert.equal(environment.center.style.paddingLeft, '420px', 'and engage on the real centre width')
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
})

test('V2 does not engage when the host anchors are missing', async () => {
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  environment.document.querySelector = (selector) => {
    if (selector === '[data-shell-overlay]') return null
    return null
  }
  const { tree } = await renderWorkbench({
    cwd: '/tmp/novel-works',
    root: '/tmp/novel-works',
    environment,
    instance,
  })
  assert.equal(tree, null, 'a missing host contract must degrade to the stock UI, never guess')
  assert.equal(environment.center.style.paddingLeft, '')
})

test('V2 yields when another engine already reserved the centre column', async () => {
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  environment.center.style.paddingLeft = '420px'
  const { tree } = await renderWorkbench({
    cwd: '/tmp/novel-works',
    root: '/tmp/novel-works',
    environment,
    instance,
  })
  assert.equal(tree, null, 'two split engines must never fight over one column')
  assert.equal(environment.center.style.paddingLeft, '420px', 'the other engine keeps its reservation')
})

test('V2 composer entry renders null outside workspace', async () => {
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  const { tree } = await renderComposerEntry({
    cwd: '/tmp/other-workspace',
    root: '/tmp/novel-works',
    environment,
    instance,
  })
  assert.equal(tree, null, 'composer entry must not render outside workspace')
  assert.equal(environment.head.children.length, 0)
})

test('V2 composer entry renders inside workspace and toggles workbench state', async () => {
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  const { tree, component, props } = await renderComposerEntry({
    cwd: '/tmp/novel-works/works/p1',
    root: '/tmp/novel-works',
    environment,
    instance,
  })
  assert.notEqual(tree, null, 'composer entry must render inside workspace')
  assert.equal(tree.type, 'button')
  assert.equal(tree.props['data-dn-workbench-toggle'], 'true')
  assert.equal(tree.props['aria-expanded'], true)
  // The entry names itself by subject, not by open state: the row's other chips
  // (完全权限, 主检出) do not change weight when active, and a 600 label read as a
  // different kind of chip. Open/closed is carried by the label and aria-expanded.
  assert.equal(tree.props.className, 'dn-wb-entry')

  // Click to collapse
  assert.equal(typeof tree.props.onClick, 'function')
  tree.props.onClick()

  // Next render pass reflects collapsed state
  instance.react.__start()
  const collapsedTree = component(props)
  instance.react.__runEffects()

  assert.notEqual(collapsedTree, null)
  assert.equal(collapsedTree.props['aria-expanded'], false)
  const labelChild = collapsedTree.children.find((c) => c && c.props && c.props.className === 'dn-wb-entry-label')
  assert.equal(labelChild.children[0], '展开工作台')

  // Click again to re-expand
  collapsedTree.props.onClick()
  instance.react.__start()
  const expandedTree = component(props)
  instance.react.__runEffects()

  assert.equal(expandedTree.props['aria-expanded'], true)
  assert.equal(expandedTree.props.className, 'dn-wb-entry')
})

test('V2 composer entry draws the quill glyph at the row\'s own stroke', async () => {
  // The entry opens a writing workbench, so its glyph is the thing one writes with,
  // not the 作品库 shelf (one stage inside it). It must also match the row it sits in:
  // the theme's chips draw 14px at stroke 1, while the workbench's interior icons
  // keep 1.4 — so the entry has to pass the width rather than inherit the default.
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  const { tree } = await renderComposerEntry({
    cwd: '/tmp/novel-works/works/p1',
    root: '/tmp/novel-works',
    environment,
    instance,
  })
  // The mini runtime records components as elements rather than expanding them, so
  // the icon is rendered by calling it with its own props.
  const iconElement = tree.children[0]
  assert.equal(typeof iconElement.type, 'function', 'the entry must draw an icon, not a literal glyph')
  const glyph = iconElement.type(iconElement.props)
  assert.equal(glyph.type, 'svg')
  assert.equal(glyph.props.width, 14)
  assert.equal(glyph.props.strokeWidth, 1, 'the entry must not draw at the interior 1.4')
  // The icon table is a module-local const, so the expected path is read from the
  // fragment that declares it rather than from the client's exports.
  const runtimeSource = await readFile(new URL('../client/runtime.js', import.meta.url), 'utf8')
  const declared = /quill:\s*'([^']+)'/.exec(runtimeSource)
  assert.ok(declared, 'the icon table must declare the quill glyph')
  assert.equal(glyph.children[0].props.d, declared[1])
})

test('V2 workbench respects worktableOpen=false and releases squeeze', async () => {
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  environment.localStorage.setItem('NOVEL_WORKBENCH_LAYOUT_V3', JSON.stringify({ layoutVersion: 3, worktableOpen: false }))

  const { tree } = await renderWorkbench({
    cwd: '/tmp/novel-works/works/p1',
    root: '/tmp/novel-works',
    environment,
    instance,
  })

  assert.equal(tree, null, 'collapsed workbench must return null')
  assert.equal(environment.center.style.paddingLeft, '', 'collapsed workbench must not squeeze center')
  assert.equal(environment.center.attributes.has('data-dn-squeeze'), false)
})

test('V2 composer entry renders in a brand new blank conversation accounted to the workspace', async () => {
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  const { tree } = await renderComposerEntry({
    root: '/tmp/novel-works',
    environment,
    instance,
    sessionId: 's_blank',
    sessionRow: { sessionId: 's_blank', blank: true }, // no cwd property!
    workspaces: [{ workspaceId: 'w_novel', path: '/tmp/novel-works', sessionIds: ['s_blank'] }],
  })
  assert.notEqual(tree, null, 'composer entry must render in new conversation belonging to workspace')
  assert.equal(tree.props['data-dn-workbench-toggle'], 'true')
  assert.equal(tree.props['aria-expanded'], true)
})

test('V2 workbench engages in a brand new blank conversation accounted to the workspace', async () => {
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  const { tree } = await renderWorkbench({
    root: '/tmp/novel-works',
    environment,
    instance,
    sessionId: 's_blank',
    sessionRow: { sessionId: 's_blank', blank: true }, // no cwd property!
    workspaces: [{ workspaceId: 'w_novel', path: '/tmp/novel-works', sessionIds: ['s_blank'] }],
  })
  assert.notEqual(tree, null, 'workbench must engage in new conversation belonging to workspace')
  assert.equal(tree.props['data-dn-workbench'], 'true')
  assert.equal(environment.center.style.paddingLeft, '700px')
  assert.equal(environment.center.attributes.get('data-dn-squeeze'), 'true')
})

test('V2 workbench follows a conversation that was moved into a worktree', async () => {
  // A conversation created in the main checkout can be moved into a git worktree, and
  // a Session's `cwd` is immutable: the row keeps naming the main checkout while its
  // tools run in the worktree, and only `projectionValues.workingDirectory` says where
  // they now run. Reading `cwd` alone therefore hid the workbench from every such
  // conversation — the Host had already resolved the request against the worktree, so
  // the row's stale path no longer matched the root and the gate called it foreign.
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  const { tree } = await renderWorkbench({
    cwd: '/tmp/novel-works',
    root: '/tmp/novel-works/.worktrees/demo-novel',
    environment,
    instance,
    sessionId: 's_moved',
    sessionRow: {
      sessionId: 's_moved',
      cwd: '/tmp/novel-works',
      projectionValues: { workingDirectory: '/tmp/novel-works/.worktrees/demo-novel' },
    },
  })
  assert.notEqual(tree, null, 'a conversation working in the worktree belongs to it')
  assert.equal(tree.props['data-dn-workbench'], 'true')
})

test('V2 composer entry and workbench stay inert when a new blank conversation belongs to another workspace', async () => {
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  const toggleResult = await renderComposerEntry({
    root: '/tmp/novel-works',
    environment,
    instance,
    sessionId: 's_other',
    sessionRow: { sessionId: 's_other', blank: true },
    workspaces: [{ workspaceId: 'w_other', path: '/tmp/other-workspace', sessionIds: ['s_other'] }],
  })
  assert.equal(toggleResult.tree, null, 'toggle must not render for a new conversation in foreign workspace')

  const workbenchResult = await renderWorkbench({
    root: '/tmp/novel-works',
    environment,
    instance,
    sessionId: 's_other',
    sessionRow: { sessionId: 's_other', blank: true },
    workspaces: [{ workspaceId: 'w_other', path: '/tmp/other-workspace', sessionIds: ['s_other'] }],
  })
  assert.equal(workbenchResult.tree, null, 'workbench must not engage for a new conversation in foreign workspace')
  assert.equal(environment.center.style.paddingLeft, '')
})

test('V2 collapsed workbench paints nothing, even in a blank conversation', async () => {
  // The way back is the composer entry, which is its own slot occupant. The panel
  // used to keep a second, floating toggle of its own for exactly this state, so
  // the same control sat in two different places depending on the platform.
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  environment.localStorage.setItem('NOVEL_WORKBENCH_LAYOUT_V3', JSON.stringify({ layoutVersion: 3, worktableOpen: false }))
  const { tree } = await renderWorkbench({
    root: '/tmp/novel-works',
    environment,
    instance,
    sessionId: 's_blank',
    sessionRow: { sessionId: 's_blank', blank: true },
    workspaces: [{ workspaceId: 'w_novel', path: '/tmp/novel-works', sessionIds: ['s_blank'] }],
  })
  assert.equal(tree, null, 'collapsed workbench must render nothing at all')
  assert.equal(environment.center.style.paddingLeft, '', 'center column must remain unsqueezed')
})

test('V2 open workbench leaves the entry to the composer slot', async () => {
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  const { tree } = await renderWorkbench({
    root: '/tmp/novel-works',
    environment,
    instance,
    sessionId: 's_blank',
    sessionRow: { sessionId: 's_blank', blank: true },
    workspaces: [{ workspaceId: 'w_novel', path: '/tmp/novel-works', sessionIds: ['s_blank'] }],
  })
  assert.notEqual(tree, null, 'workbench must render')
  assert.equal(tree.props['data-dn-workbench'], 'true')
  assert.equal(environment.center.style.paddingLeft, '700px')
  // No toggle of its own: the panel must not paint a second entry inside itself.
  const ownToggle = tree.children.find((child) => child && child.props && child.props['data-dn-workbench-toggle'])
  assert.equal(ownToggle, undefined, 'the panel must not carry a toggle of its own')
})

test('V2 the mobile form paints the workbench edge to edge', async () => {
  // The mobile form already owns the whole centre column, so the desktop card form
  // was pure loss: an 8px gutter on each side and a 1px border spent 16px of a
  // 372px screen, and the rounded frame painted its edge against the host's own.
  const environment = installShellEnvironment({ frameWidth: 390, viewportWidth: 390, gridColumns: '0px minmax(0px, 1fr) 0px' })
  const instance = instantiateClient()
  const { tree } = await renderWorkbench({
    cwd: '/tmp/novel-works/works/p1',
    root: '/tmp/novel-works',
    environment,
    instance,
  })
  assert.notEqual(tree, null, 'the mobile form still renders the workbench')
  assert.ok(tree.props.className.includes('is-mobile'), 'the mobile form is marked on the root')
  assert.equal(tree.props.style.left, 0, 'no gutter: the workbench starts at the column edge')
  assert.equal(tree.props.style.top, 0)
  assert.equal(tree.props.style.bottom, 0)
  assert.equal(tree.props.style.width, '100%', 'the workbench fills the column it was given')
})

test('V2 resolves the open session from host mainView retention, not a missing `current`', async () => {
  // Regression: the host's SessionListState is {ids, byId, phase, subagentsByParent,
  // jobsBySession} and carries NO `current` field. Reading state.current therefore
  // always yields undefined, so useActiveWorkspaceCwd fell through to the "most
  // recent workspace" fallback and resolved to whichever workspace was touched last.
  // isWithinWorkspace then answered other-workspace and the workbench never mounted.
  // The header toggle hid the bug because the host hands it a `sessionId` prop; the
  // overlay panel receives no such prop, so the fallback was the only path left.
  const environment = installShellEnvironment()
  const instance = instantiateClient()
  const hostState = {
    ids: ['s_other', 's_novel'],
    byId: {
      // Another workspace, touched most recently - the fallback would pick this one.
      s_other: { id: 's_other', cwd: '/tmp/other-workspace', updatedAt: 2000, retainedBy: { mainView: 0 } },
      s_novel: { id: 's_novel', cwd: '/tmp/novel-works/works/p1', updatedAt: 1000, retainedBy: { mainView: 1 } },
    },
    phase: 'ready',
    subagentsByParent: {},
    jobsBySession: {},
  }
  const { tree } = await renderWorkbench({
    root: '/tmp/novel-works',
    environment,
    instance,
    omitSessionIdProp: true,
    sessionsState: hostState,
    workspaces: [{ workspaceId: 'w_other', path: '/tmp/other-workspace', sessionIds: ['s_other'] }],
  })
  assert.notEqual(tree, null, 'the workbench must render for the session the main view retains')
  assert.equal(tree.props['data-dn-workbench'], 'true')
})
