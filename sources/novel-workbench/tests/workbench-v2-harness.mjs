/**
 * Shared test harness for the Novel Workbench workbench V2 client.
 *
 * Provides a minimal React renderer (hooks + effects + re-render passes), a
 * simulated DSH shell (frame, centre column, overlay layer), and a scriptable
 * Host-API mock. It exists so the real shipped fragments can be executed rather
 * than pattern-matched: gating, geometry, and each stage view's behaviour are
 * covered by the normal test run.
 */

import { readdir, readFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// The Host parses settings YAML with its own vendored parser, and the Client is
// forbidden its own parser. A settings file nests mappings and sequences
// (`world.rules[].statement`, `relations.relations[].strength`), which the flat
// Frontmatter splitter below cannot represent — so the harness imports the Host's
// parser instead of approximating it and letting a Client that mis-reads the
// structure pass here and fail in the browser.
import { composeYamlFile, parseDocumentFrontmatter, parseYaml } from '../../../plugins/novel-workbench/runtime/core/src/story-yaml.mjs'
import {
  CLIENT_FRAGMENT_NAMES,
  spliceProseAnchorGrammar,
  spliceWordCountRule,
} from '../../../plugins/novel-workbench/runtime/cli/lib/client-build.mjs'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const CLIENT_DIR = resolve(REPO_ROOT, 'client')
export const CLIENT_SHELL_DIR = resolve(REPO_ROOT, 'tests', 'support')

/**
 * Concatenation order used by the build: the shell prelude, the 40 shared
 * fragments, then the shell entry. The prelude and entry are shell-owned, not
 * part of the shared fragment set, so they live under `tests/support`.
 */
export const FRAGMENT_ORDER = ['prelude.js', ...CLIENT_FRAGMENT_NAMES, 'index.js']

function fragmentPath(name) {
  if (name === 'prelude.js') return resolve(CLIENT_SHELL_DIR, 'client-shell-prelude.js')
  if (name === 'index.js') return resolve(CLIENT_SHELL_DIR, 'client-shell-entry.js')
  return resolve(CLIENT_DIR, name)
}

/** Read the client exactly as the standalone build concatenates it. */
export async function loadClientSource() {
  const sources = []
  for (const name of FRAGMENT_ORDER) {
    // A missing fragment must fail here, not surface as an `undefined` function in
    // whichever test happens to reach it first: the build refuses to build in the
    // same situation, so the harness must not quietly test a shorter bundle.
    sources.push(await readFile(fragmentPath(name), 'utf8'))
  }
  // The build splices the Host's counting expression into the client before serving
  // it, so the harness applies the same step: a test that evaluated the raw fragments
  // would read the unfilled slot and never exercise the real rule. The anchor
  // grammar is the second such slot, and for the same reason.
  return spliceProseAnchorGrammar(spliceWordCountRule(sources.join('\n')))
}

/**
 * Mount one view alone and record the arguments it hands to `onSelectStage`.
 *
 * The shell harness installs its own `selectStage`, so a view's hand-off to the stage
 * machine is invisible there: both an option-carrying switch and a plain one settle into
 * the same DOM. This mounts the view directly with a recorder instead, which is the
 * only place a dropped second argument can be observed.
 *
 * The fragment subset matters. A view is mounted without the shell, so it needs the
 * fragments it actually reaches — the overview reaches `views/canon-entity.js` for
 * its counts and `story/canon-topology.js` for the 势力与空间 board. Mounting fewer
 * renders an empty tree rather than failing, which reads as "the row is absent"
 * instead of "the harness was short a fragment".
 *
 * @param {string[]} fragments - client fragments to concatenate, in load order.
 * @param {string} exportName - the top-level component to mount.
 * @param {object} props - props for the component; `onSelectStage` is supplied.
 * @returns {Promise<{tree: object, mini: object, element: object, stageCalls: Array}>}
 */
export async function mountViewWithStageSpy(fragments, exportName, props = {}) {
  const sources = await Promise.all(fragments.map((name) => readFile(resolve(CLIENT_DIR, name), 'utf8')))
  const mini = createMiniReact()
  const React = mini.react
  const h = React.createElement
  const factory = new Function('React', 'h', sources.join('\n') + `\nreturn { ${exportName} }\n`)
  const Component = factory(React, h)[exportName]
  if (typeof Component !== 'function') throw new Error(`${exportName} is not a component in the given fragments`)
  const stageCalls = []
  const element = React.createElement(Component, {
    ...props,
    onSelectStage: (stage, options) => stageCalls.push([stage, options]),
    onStatus: () => {},
  })
  return { tree: await mini.render(element), mini, element, stageCalls }
}

/**
 * Minimal React: createElement, hooks with dependency arrays, and a commit loop.
 *
 * Components are rendered recursively, each with its own hook region, and effects
 * are re-run only when their deps change. After effects, the tree is rendered
 * again while state keeps moving, which mirrors what the browser does.
 *
 * Effects behave like React's in the two ways a test can observe: a cleanup runs
 * before its own effect re-runs, and `unmount()` runs the latest cleanup per slot.
 * Both matter because an effect that owns a resource (a timer, a listener) is
 * only testable if its cleanup is actually invoked — without that, every effect
 * looks like it installs and never removes, and a debounce that re-arms on every
 * keystroke accumulates timers instead of replacing them.
 */
export function createMiniReact() {
  const instances = new Map()
  const cleanups = []
  let current = null
  let pendingEffects = []

  const hookSlot = (initial) => {
    const index = current.cursor++
    if (!(index in current.hooks)) current.hooks[index] = typeof initial === 'function' ? initial() : initial
    return index
  }

  const api = {
    createElement(type, props, ...children) {
      // Mirror React: variadic children land in `props.children`, because that is
      // where every component reads them (a component's own `children` prop).
      const config = props || {}
      const flat = children.flat(Infinity)
      const next = { ...config }
      if (flat.length === 1) next.children = flat[0]
      else if (flat.length > 1) next.children = flat
      return { type, props: next, children: flat }
    },
    useState(initial) {
      const index = hookSlot(initial)
      // The setter must bind its own instance: by the time a handler or effect
      // calls it, `current` has moved on (or is null between renders).
      const instance = current
      return [instance.hooks[index], (next) => {
        instance.hooks[index] = typeof next === 'function' ? next(instance.hooks[index]) : next
      }]
    },
    useRef(initial) {
      // Not routed through hookSlot: that would mark the slot initialized with
      // `undefined` and the ref object would never be installed.
      const index = current.cursor++
      const existing = current.hooks[index]
      if (existing === null || typeof existing !== 'object' || !('current' in existing)) {
        current.hooks[index] = { current: initial }
      }
      return current.hooks[index]
    },
    useCallback(fn) { current.cursor++; return fn },
    useMemo(fn) { current.cursor++; return fn() },
    useEffect(fn, deps) {
      const index = current.cursor++
      const previous = current.deps[index]
      const changed = previous === undefined || deps === undefined
        || deps.length !== previous.length
        || deps.some((value, i) => !Object.is(value, previous[i]))
      if (changed) {
        // React runs the previous run's cleanup before re-running an effect whose
        // deps changed, and that cleanup is load-bearing for any effect that owns
        // something — a timer, a listener. Without this the harness could only
        // ever test effects that install and never remove, and an effect that
        // re-armed a timer on every keystroke would accumulate them instead.
        const previousCleanup = current.cleanupBySlot[index]
        if (typeof previousCleanup === 'function') current.cleanupBySlot[index] = undefined
        pendingEffects.push({ instance: current, fn, slot: index, previousCleanup })
      }
      current.deps[index] = deps
    },
  }

  function instanceFor(key) {
    let instance = instances.get(key)
    if (!instance) {
      instance = { hooks: [], deps: [], cursor: 0, cleanupBySlot: [] }
      instances.set(key, instance)
    }
    return instance
  }

  function renderNode(element, key) {
    if (element === null || element === undefined || typeof element === 'boolean') return null
    if (typeof element === 'string' || typeof element === 'number') return { text: String(element) }
    if (Array.isArray(element)) {
      return { type: '#fragment', props: {}, children: element.map((child, i) => renderNode(child, key + '.' + String(i))).filter(Boolean) }
    }
    const { type, props } = element
    if (typeof type === 'function') {
      const instanceKey = key + '/' + (type.name || 'anon')
      const instance = instanceFor(instanceKey)
      instance.cursor = 0
      const previous = current
      current = instance
      let output
      try {
        output = type(props || {})
      } finally {
        current = previous
      }
      return renderNode(output, instanceKey)
    }
    const children = (element.children || []).flat(Infinity)
      .map((child, i) => renderNode(child, key + ':' + (type || 'node') + '.' + String(i)))
      .filter(Boolean)
    return { type, props: props || {}, children }
  }

  return {
    react: api,
    /**
     * Render and settle a tree.
     * @param {object} element - root element.
     * @param {{passes?: number, settle?: () => Promise<void>}} [options] - pass cap and async bridge.
     * @returns {Promise<object|null>} the settled host tree.
     */
    async render(element, options = {}) {
      const passes = options.passes ?? 6
      const settle = options.settle ?? (async () => { await new Promise((done) => setTimeout(done, 0)) })
      let tree = null
      for (let pass = 0; pass < passes; pass += 1) {
        pendingEffects = []
        const before = signature()
        tree = renderNode(element, 'root')
        for (const { instance, fn, slot, previousCleanup } of pendingEffects) {
          if (typeof previousCleanup === 'function') {
            // Already run, so it must not run again at unmount: an effect that
            // re-armed on every keystroke would otherwise unmount the whole chain
            // of superseded cleanups and cancel timers it no longer owns.
            const at = cleanups.indexOf(previousCleanup)
            if (at >= 0) cleanups.splice(at, 1)
            previousCleanup()
          }
          const cleanup = fn()
          if (typeof cleanup === 'function') {
            instance.cleanupBySlot[slot] = cleanup
            cleanups.push(cleanup)
          }
        }
        await settle()
        if (signature() === before && pendingEffects.length === 0) break
      }
      return tree
    },
    /** Run every collected cleanup, as unmounting would. */
    unmount() {
      while (cleanups.length > 0) cleanups.pop()()
    },
    /** Depth-first collection of rendered nodes. */
    collect(tree, predicate, out = []) {
      if (!tree) return out
      if (predicate(tree)) out.push(tree)
      for (const child of tree.children || []) this.collect(child, predicate, out)
      return out
    },
    /** Visible text of a subtree. */
    text(tree) {
      if (!tree) return ''
      if (typeof tree.text === 'string') return tree.text
      return (tree.children || []).map((child) => this.text(child)).join(' ')
    },
  }

  function signature() {
    const parts = []
    for (const [key, instance] of instances) {
      parts.push(key + '=' + instance.hooks.map((value) => {
        if (value === null || typeof value !== 'object') return String(value)
        if ('current' in value) return 'ref'
        return 'obj:' + Object.keys(value).length
      }).join(','))
    }
    return parts.join('|')
  }
}

/** Evaluate the client against a fresh mini React. */
export async function instantiateClient(source) {
  const mini = createMiniReact()
  const factory = new Function('require', 'module', 'exports', source + '\nreturn module.exports\n')
  const module = { exports: {} }
  const clientModule = factory((id) => (id === 'react' ? mini.react : {}), module, module.exports)
  return { clientModule, mini }
}

/** A stand-in DOM element carrying only the surface the workbench touches. */
export function fakeElement(tag = 'div') {
  const properties = new Map()
  const attributes = new Map()
  const element = {
    tagName: tag.toUpperCase(),
    // 1 is an element node, as the prose serializer reads it. Text nodes are made by
    // `document.createTextNode`, which is how a test builds a region to read back.
    nodeType: 1,
    children: [],
    // The prose serializer walks `childNodes`, as any DOM read of an editable region
    // must: it distinguishes text nodes from elements, which `children` cannot.
    get childNodes() { return element.children },
    parentElement: null,
    parentNode: null,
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
    getAttribute: (name) => (attributes.has(name) ? attributes.get(name) : null),
    getBoundingClientRect: () => ({ width: element.__width || 0, height: element.__height || 0 }),
    get firstChild() { return element.children[0] || null },
    get nextSibling() {
      const parent = element.parentNode
      if (!parent) return null
      const index = parent.children.indexOf(element)
      return index < 0 ? null : (parent.children[index + 1] || null)
    },
    appendChild: (child) => {
      child.parentElement = element
      child.parentNode = element
      element.children.push(child)
      return child
    },
    insertBefore: (child, reference) => {
      const index = reference ? element.children.indexOf(reference) : -1
      child.parentElement = element
      child.parentNode = element
      if (index < 0) element.children.push(child)
      else element.children.splice(index, 0, child)
      return child
    },
    contains: (node) => {
      let current = node
      while (current) {
        if (current === element) return true
        current = current.parentNode
      }
      return false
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

/**
 * Build an editable region holding the given blocks, the way the browser would.
 *
 * The prose surface reads its text back out of the DOM rather than out of React
 * state, so a test that wants to exercise typing has to hand the surface a real
 * node tree. This builds exactly the shape `proseBodyHtml` writes: one paragraph
 * element per block, one text node inside it, and a break element for `***`.
 * @param {string[]} blocks - the paragraph texts, with `***` for a scene break.
 * @returns {object} a fake element usable as the surface's root.
 */
export function fakeProseRegion(blocks = []) {
  const root = fakeElement('div')
  for (const block of blocks) {
    if (block === '***') {
      const sceneBreak = fakeElement('div')
      sceneBreak.setAttribute('data-dn-block', 'break')
      root.appendChild(sceneBreak)
      continue
    }
    const paragraph = fakeElement('p')
    paragraph.setAttribute('data-dn-block', 'paragraph')
    root.appendChild(paragraph)
    // A soft break inside one block is a `<br>`; the corpus has one block like that.
    const lines = String(block).split('\n')
    lines.forEach((line, index) => {
      if (index > 0) paragraph.appendChild(fakeElement('br'))
      paragraph.appendChild({ nodeType: 3, nodeValue: line, parentNode: paragraph, parentElement: paragraph })
    })
  }
  return root
}

/**
 * Attach a fake DOM region to the rendered prose surface.
 *
 * React attaches a `ref` callback to the real element after commit; this harness
 * never builds a DOM, so it hands the region to the view's own ref instead. The
 * surface reads its text out of that node, which is exactly what the browser does.
 * @param {object} mini - the mini renderer.
 * @param {object} tree - the settled tree.
 * @param {string[]} blocks - paragraph texts, `***` for a scene break.
 * @returns {object} the region now installed in the view.
 */
export function attachProseRegion(mini, tree, blocks = []) {
  const node = mini.collect(tree, (item) => item.props && item.props['data-dn-prose'] === 'true')[0]
  if (!node) throw new Error('the tree has no prose surface to attach a region to')
  const region = fakeProseRegion(blocks)
  if (typeof node.props.ref === 'function') node.props.ref(region)
  return region
}

/**
 * Install a simulated DSH shell.
 * @param {{frameWidth?: number, gridColumns?: string}} [options] - shell geometry.
 * @returns {object} environment with document, window, storage, and the anchors.
 */
/**
 * Parse a chapter or scene document for the Client, mirroring the Host seam.
 *
 * The parser itself is the Host's own `parseDocumentFrontmatter`, so the test
 * exercises the contract the browser sees rather than a second parser's idea of
 * it — a hand-rolled splitter here would drift from the Host silently and let a
 * Client that mis-reads Frontmatter pass. Only the path predicate is restated,
 * because `isFrontmatterDocument` is module-local in `index.js` and not exported.
 * @param {string} filePath - workspace-relative path.
 * @param {string} content - raw document text.
 * @returns {object} `data`/`body`/`has_frontmatter` when the path is a Frontmatter document.
 */
function frontmatterParts(filePath, content) {
  const isFrontmatterDocument = filePath.includes('/01_novel/chapters/')
    || /\/01_novel\/events\/unit_[A-Za-z0-9_]+\/\d+\.md$/.test(filePath)
    || /\/02_screenplay\/episodes\/[^/]+\/scenes\/[^/]+\.md$/.test(filePath)
  if (!isFrontmatterDocument) return {}
  const parsed = parseDocumentFrontmatter(content)
  if (!parsed.ok) {
    return { data: null, yaml_error: parsed.errors.map((e) => ({ message: e.message, line: e.line })) }
  }
  // A document with no Frontmatter block is still editable: the Host serves an
  // empty record so the author can add one, which is why this mirrors that rather
  // than returning nothing.
  return {
    data: parsed.hasFrontmatter ? parsed.frontmatter : {},
    body: parsed.body,
    has_frontmatter: parsed.hasFrontmatter,
  }
}

/**
 * Serve a settings file the way the Host serves it.
 *
 * Mirrors `yamlDocumentFor` (`packages/core/src/index.js:719`): a `.yaml`
 * file is parsed with the Host's own parser and answered as `data`, or as
 * `yaml_error` when the text does not parse. Returning raw `content` alone would
 * let a Client that parses YAML itself pass here and be blocked in the browser by
 * @param {string} filePath - workspace-relative path.
 * @param {string} content - raw file text.
 * @returns {object} `{data}` or `{data: null, yaml_error}`.
 */
function settingsParts(filePath, content) {
  if (!/\.ya?ml$/.test(filePath)) return {}
  const parsed = parseYaml(content)
  if (!parsed.ok) {
    return { data: null, yaml_error: parsed.errors.map((error) => ({ message: error.message, line: error.line })) }
  }
  return { data: parsed.value }
}

/**
 * Compose a saved document the way the Host composes it, so a harness save is a
 * real round trip rather than a stored blob.
 * @param {object} file - a `story-save` file entry.
 * @param {{content?: string}} [existing] - the file on disk.
 * @returns {string} the document text.
 */
function composeHarnessDocument(file, existing = {}) {
  // `event` belongs here with `chapter`/`scene`: the Host routes all three through
  // `composeChapterFile` (`story-save.mjs:246`). Falling through to the settings
  // branch below composed an event's Frontmatter-plus-prose as a flat YAML mapping,
  // so the next read returned a document whose body was the YAML text — which read
  // as "still dirty" and made a correct autosave look like it had written nothing.
  if (file.kind === 'chapter' || file.kind === 'scene' || file.kind === 'event') {
    const yamlLines = Object.entries(file.frontmatterData || {}).map(([key, value]) => {
      if (value !== null && typeof value === 'object') return `${key}: ${JSON.stringify(value)}`
      if (value === null) return `${key}: null`
      return `${key}: ${JSON.stringify(value)}`
    })
    return `---\n${yamlLines.join('\n')}\n---\n${file.body ?? ''}`
  }
  // `kind: 'yaml'` goes through the Host's own composer (`story-save.mjs:282`), so
  // a settings save that serialises correctly here round-trips: the stored file
  // parses back to the submitted `data`. Storing `JSON.stringify` produced a file
  // that no longer parsed as YAML at all, which made the next read fail.
  //
  // `hasExistingFile` is deliberately not passed: `composeYamlFile` derives it from
  // the content itself (`story-yaml.mjs:238`), so restating it here only created a
  // second place for the two to disagree.
  const composed = composeYamlFile({
    content: existing.content ?? '',
    data: file.data ?? {},
  })
  if (!composed.ok) throw new Error('harness could not compose the YAML file: ' + JSON.stringify(composed.errors))
  return composed.content
}

export function installShellEnvironment(options = {}) {
  const frameWidth = options.frameWidth ?? 1440
  const gridColumns = options.gridColumns ?? '280px minmax(0, 1fr) 0px'
  const head = fakeElement('head')
  const frame = fakeElement('div')
  frame.__width = frameWidth
  frame.style.gridTemplateColumns = gridColumns
  const overlay = fakeElement('div')
  frame.appendChild(overlay)
  const center = fakeElement('div')
  const mainOutlet = fakeElement('div')
  center.appendChild(mainOutlet)

  const document = {
    head,
    createElement: (tag) => fakeElement(tag),
    // A text node, so a test can assemble an editable region the way the browser
    // does and read it back through the surface's own serializer.
    createTextNode: (value) => ({ nodeType: 3, nodeValue: String(value), parentNode: null, parentElement: null }),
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
  const notes = { observers: 0, disconnected: 0, warnings: [], errors: [] }
  // The client's own diagnostics are recorded so a test can assert on them, and
  // every call is still forwarded: this object replaces the global console for
  // the rest of the process, so swallowing output would hide real failures.
  const realConsole = globalThis.console
  const capturedConsole = {
    warn: (...args) => {
      notes.warnings.push(args.map(String).join(' '))
      if (realConsole && typeof realConsole.warn === 'function') realConsole.warn(...args)
    },
    error: (...args) => {
      notes.errors.push(args.map(String).join(' '))
      if (realConsole && typeof realConsole.error === 'function') realConsole.error(...args)
    },
    log: (...args) => { if (realConsole && typeof realConsole.log === 'function') realConsole.log(...args) },
    info: (...args) => { if (realConsole && typeof realConsole.info === 'function') realConsole.info(...args) },
    debug: (...args) => { if (realConsole && typeof realConsole.debug === 'function') realConsole.debug(...args) },
  }
  const environment = {
    document,
    frame,
    center,
    overlay,
    head,
    storage,
    notes,
    window: {
      location: { origin: 'http://127.0.0.1:10000' },
      // The client decides the phone form from the live viewport width, so a test
      // that wants that form has to give it one. Unset stays undefined, which the
      // client reads as "not measurable" and renders as the desktop form.
      innerWidth: options.viewportWidth,
      // `localStorage` is deliberately NOT here: `renderWorkbench` installs it as a
      // bare global, which is where the browser has it too. Client code that reaches
      // for `window.localStorage` therefore reads nothing under the harness while
      // working in the browser — a preference then saves in production and silently
      // does not in tests, and the test that asserts it fails on a null it cannot
      // explain.
      addEventListener() {},
      removeEventListener() {},
    },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, value) },
    },
  }
  environment.notes.console = capturedConsole
  class FakeObserver {
    constructor() { environment.notes.observers += 1 }
    observe() {}
    disconnect() { environment.notes.disconnected += 1 }
  }
  environment.FakeObserver = FakeObserver
  return environment
}

/**
 * A scriptable stand-in for the Host API.
 * @param {{root: string, catalog?: object, files?: Record<string, object>, respond?: Function}} config - fixtures.
 * @returns {{fetch: Function, calls: Array}} the fetch implementation and its call log.
 */
export function createHostApi(config) {
  const calls = []
  const files = new Map(Object.entries(config.files || {}))
  const fetch = async (url, init = {}) => {
    const target = String(url)
    // `path` is the pathname alone, `search` the query. Keeping them separate is what
    // lets a test assert "this route was called" independently of the query it
    // carried — every request now carries a `session_id`.
    const parsed = new URL(target, 'http://127.0.0.1:10000')
    const path = parsed.pathname
    const search = parsed.search
    const method = (init.method || 'GET').toUpperCase()
    calls.push({ method, path, search, body: init.body ? JSON.parse(init.body) : null })
    const json = (value, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(value),
    })

    if (config.respond) {
      const custom = await config.respond({ method, path, search, init, calls })
      if (custom) return json(custom.value, custom.status ?? 200)
    }
    if (path.startsWith('/api/novel/active-project')) {
      // The Host keeps the browsed work per session and hands it back on GET; a
      // report is recorded in `calls` like any other request, which is how a test
      // reads what the conversation was told.
      if (method === 'GET') return json({ active_project: null })
      return json({ active_project: init.body ? JSON.parse(init.body) : null })
    }
    if (path.startsWith('/api/novel/context')) return json({ root: config.root })
    if (path.startsWith('/api/novel/catalog')) return json(config.catalog || { schema_version: 1, projects: [], voices: [] })
    if (path.startsWith('/api/novel/voice-bindings')) {
      if (method === 'PUT') return json({ binding: { characters: [] }, version: 'v2' })
      return json({ binding: { characters: [] }, version: 'v1' })
    }
    if (path.startsWith('/api/novel/file')) {
      const query = new URLSearchParams(search)
      const filePath = query.get('path') || ''
      const entry = files.get(filePath)
      if (!entry) return json({ error: 'file not found' }, 404)
      if (method === 'PUT') {
        const body = init.body ? JSON.parse(init.body) : {}
        if (entry.version !== body.baseVersion) {
          return json({ error: 'version conflict', current: { content: entry.content, version: entry.version } }, 412)
        }
        entry.content = body.content
        entry.version = entry.version + '-next'
        return json({ path: filePath, content: entry.content, version: entry.version })
      }
      // Mirror the Host's Frontmatter seam: a chapter or
      // scene document is served with its parsed Frontmatter and its body beside
      // the raw text, because the Client is forbidden its own parser. A harness
      // that served only `content` would let a Client that re-splits the document
      // pass here and fail in the browser. A settings file is served the same way
      // through `yamlDocumentFor`.
      return json({
        path: filePath,
        content: entry.content,
        version: entry.version,
        ...frontmatterParts(filePath, entry.content),
        ...settingsParts(filePath, entry.content),
      })
    }
    if (path.startsWith('/api/novel/story-save')) {
      // The two-phase V2 save. The harness accepts a preview and applies it, so a
      // view migrating to this route is exercised rather than merely compiled.
      const body = init.body ? JSON.parse(init.body) : {}
      const list = Array.isArray(body.files) ? body.files : []
      if (!body.confirm_token) {
        return json({
          project_path: body.project_path,
          confirm_token: `WRITE ${list.length} FILES`,
          confirmation_required: true,
          files: list.map((file) => ({ path: file.path, action: 'update', changed: true })),
          summary: { total: list.length, create: 0, update: list.length, delete: 0, changed: list.length },
          blocking: [],
        })
      }
      const written = []
      for (const file of list) {
        const entry = files.get(file.path)
        if (!entry) continue
        entry.content = composeHarnessDocument(file, { content: entry.content })
        entry.version = entry.version + '-next'
        written.push({ path: file.path, action: 'update', version: entry.version, backup_path: null })
      }
      return json({ project_path: body.project_path, status: 'written', written, unwritten: [], backups: [], skipped: [] })
    }
    if (path.startsWith('/api/novel/jobs')) return json(config.jobs || { jobs: [] })
    if (path.startsWith('/api/novel/chat-command')) return json({ confirmation_required: true, command: { episode_id: 'ep01', shot_ids: [] } })
    return json({ error: 'unexpected ' + path }, 404)
  }
  return { fetch, calls }
}

/**
 * The stored layout blob as the client writes it: one chrome for the tab, one browsed
 * position per session. A fixture names that position flat (`selectedProjectId`, …),
 * which is how the stages are named everywhere else, so it is folded into this
 * session's record here.
 * @param {object} fixture - flat layout fixture.
 * @param {string} sessionId - the session the fixture's position belongs to.
 * @returns {object} the blob to store.
 */
function layoutBlob(fixture, sessionId) {
  const { selectedProjectId, selectedStage, selectedFile, volumesPane, volumesView, volumesOutlineId, volumesUnitId, ...chrome } = fixture
  const record = {
    projectId: selectedProjectId === undefined ? null : selectedProjectId,
    stage: selectedStage === undefined ? null : selectedStage,
    file: selectedFile === undefined ? null : selectedFile,
    volumesPane: volumesPane === undefined ? 'list' : volumesPane,
    volumesOutlineId: volumesOutlineId === undefined ? null : volumesOutlineId,
    volumesUnitId: volumesUnitId === undefined ? null : volumesUnitId,
  }
  // `volumesView` is written only when a fixture names it. Omitting it lets the
  // client's own normalizeRecord supply the default, so a test that does not care
  // about the view exercises the production default instead of a second copy of it
  // kept here — a copy would silently agree with a changed default and prove nothing.
  if (volumesView !== undefined) record.volumesView = volumesView
  return {
    ...chrome,
    layoutVersion: 3,
    records: {
      [sessionId]: record,
    },
  }
}

/**
 * Render the workbench with a simulated environment.
 * @param {{cwd: unknown, root: string, environment: object, mini: object, clientModule: object,
 *   catalog?: object, files?: object, layout?: object, respond?: Function, sessionId?: string,
 *   sessionsState?: object}} options - render inputs. `sessionsState` is the live host session
 *   store snapshot, which a test mutates in place to switch the open session.
 * @returns {Promise<{tree: object|null, calls: Array, api: object, element: object,
 *   registrations: Array, dispose: Function}>} settled tree, API log, and the mount.
 */
export async function renderWorkbench(options) {
  const { cwd, root, environment, mini, clientModule } = options
  const sessionId = options.sessionId || 's1'
  if (options.layout) {
    environment.localStorage.setItem('NOVEL_WORKBENCH_LAYOUT_V3', JSON.stringify(layoutBlob(options.layout, sessionId)))
  }
  const api = createHostApi({ root, catalog: options.catalog, files: options.files, jobs: options.jobs, respond: options.respond })
  // Globals stay installed after this returns: a test fires interactions and then
  // settles the tree again, and the client reads `window`/`fetch` on every request.
  // Leaving them in place for the file's duration is safe because each render
  // installs a fresh set; call dispose() to release them explicitly.
  const saved = new Map()
  const globals = {
    document: environment.document,
    window: environment.window,
    localStorage: environment.localStorage,
    fetch: api.fetch,
    ResizeObserver: environment.FakeObserver,
    MutationObserver: environment.FakeObserver,
    console: environment.notes.console,
  }
  for (const key of Object.keys(globals)) {
    if (!saved.has(key)) saved.set(key, globalThis[key])
    globalThis[key] = globals[key]
  }
  const dispose = () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
    saved.clear()
  }

  const registrations = []
  const slots = {
    inject(name, factory) { registrations.push({ name, entry: factory() }) },
    register(meta, component) {
      return { id: meta.id, name: meta.name, order: meta.order, owner: component, dispose() {} }
    },
  }
  clientModule.apply({ slots })
  const component = registrations[0] && registrations[0].entry.owner
  // Verbatim host shape: SessionListState is {ids, byId, phase, ...} with NO
  // `current` field, and the overlay panel receives no `sessionId` prop. The open
  // session is marked by mainView retention, exactly as the host's mainSessionId()
  // reads it. A fixture that invents `current` cannot catch the workbench resolving
  // no session and silently falling back to the most recently touched workspace.
  const sessionState = options.sessionsState || {
    ids: [sessionId],
    byId: { [sessionId]: { id: sessionId, cwd, retainedBy: { mainView: 1 } } },
    phase: 'ready',
  }
  const props = { useSessions: (selector) => selector(sessionState) }
  const element = mini.react.createElement(component, props)
  const tree = await mini.render(element)
  // `element` is returned so a test can settle the tree again after firing an
  // interaction, which is how state-driven behaviour is asserted.
  return { tree, calls: api.calls, api, element, registrations, dispose }
}
