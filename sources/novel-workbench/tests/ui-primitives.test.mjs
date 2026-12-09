// UI primitive layer contract (P0).
//
// The mockups repeatedly ask for four primitives the workbench had no carrier
// for: a modal dialog, a progress bar, an indented tree, and a table. They are
// shared by F1 (review), F2 (chapter lifecycle), F3 (graph node details) and F4
// (faction/location topology), so their behaviour is pinned here rather than
// four times over in the views that consume them.
//
// Three assertions here are load-bearing rather than cosmetic:
//   - Escape must be consumed in the capture phase, because the canvas already
// gives Escape three meanings through a `window` bubble listener;
//   - `aria-valuenow` must track the value, because a review bar reports
//     "已审阅 7 / 12" and a screen reader has to read the same number;
//   - no primitive may carry a literal hex, because the workbench follows the
// deployment's theme.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { createMiniReact } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')

/**
 * Load `ui.js` plus the fragments it consumes into one scope.
 * @param {object} [mini] - a mini React instance to share with the caller.
 * @returns {object} the exported primitives plus the harness.
 */
function loadUiScope(mini = createMiniReact()) {
  const React = mini.react
  const h = React.createElement
  const files = ['constants.js', 'runtime.js', 'styles.js', 'ui.js']
  const src = files.map((file) => readFileSync(resolve(CLIENT_DIR, file), 'utf8')).join('\n')
  const factory = new Function(
    'React',
    'h',
    src + '\nreturn { Pane, Note, Empty, Badge, TextField, TextArea, SelectField,'
      + ' Modal, Progress, Tree, Table, treeRows, allTreeIds, modalFocusables, DN_FOCUSABLE_SELECTOR,'
      + ' modalTabWrapTarget, ListRows, EntityChipField, EntityChipList, ICON_PATHS,'
      + ' stripLabelGloss }\n',
  )
  return { ...factory(React, h), mini }
}

/**
 * Build a stand-in element for the modal's focus trap.
 *
 * The mini React renderer builds a plain tree; the trap needs `querySelectorAll`,
 * `contains` and `focus`, which is the whole DOM surface `Modal` touches.
 * @param {string} tag - tag name.
 * @param {{focusable?: boolean, tabIndex?: number, children?: object[]}} [options]
 * @returns {object} the fake element.
 */
function fakeNode(tag, options = {}) {
  const children = options.children || []
  const node = {
    tagName: tag.toUpperCase(),
    // `tabIndex` is overridable independently of `focusable` so a test can build
    // the case that actually matters: an element the selector matches but the
    // programmatic opt-out must still keep out of the ring.
    tabIndex: options.tabIndex !== undefined ? options.tabIndex : (options.focusable ? 0 : -1),
    disabled: false,
    hidden: false,
    isConnected: true,
    focused: false,
    __focusable: options.focusable === true,
    parentNode: null,
    children,
    focus() { node.focused = true },
    contains(other) {
      if (other === node) return true
      return children.some((child) => child && typeof child.contains === 'function' && child.contains(other))
    },
    querySelectorAll() {
      const found = []
      const walk = (list) => {
        for (const child of list) {
          if (!child) continue
          if (child.__focusable === true) found.push(child)
          walk(child.children || [])
        }
      }
      walk(children)
      return found
    },
  }
  for (const child of children) if (child) child.parentNode = node
  return node
}

/**
 * Install a document stand-in that records the listeners a component registers.
 * @param {{activeElement?: object|null}} [options]
 * @returns {{document: object, listeners: object[], restore: Function}}
 */
function fakeDocument(options = {}) {
  const listeners = []
  const previous = globalThis.document
  globalThis.document = {
    activeElement: options.activeElement ?? null,
    addEventListener: (type, handler, capture) => listeners.push({ type, handler, capture }),
    removeEventListener: () => {},
  }
  return {
    listeners,
    restore: () => { globalThis.document = previous },
  }
}

/**
 * Render one component element through the harness.
 *
 * The components must be rendered as elements, not called directly: calling a
 * function component outside the render loop leaves the harness without a hook
 * region, which is exactly the error a real React would throw too.
 * @param {object} scope - the loaded ui scope.
 * @param {Function} type - the component.
 * @param {object} props - its props.
 * @returns {Promise<object|null>} the settled host tree.
 */
function render(scope, type, props) {
  return scope.mini.render(scope.mini.react.createElement(type, props))
}

// ── Modal ────────────────────────────────────────────────────────────────────

test('U1 Modal renders a labelled dialog with aria-modal', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Modal, { title: '确认删除', onClose: () => {}, children: '正文' })
  const dialogs = scope.mini.collect(tree, (node) => node.props && node.props.role === 'dialog')
  assert.equal(dialogs.length, 1, 'exactly one dialog element')
  assert.equal(dialogs[0].props['aria-modal'], 'true')
  assert.equal(dialogs[0].props['aria-label'], '确认删除')
  assert.equal(dialogs[0].props.className, 'dn-modal')
})

test('U1 Modal consumes Escape in the capture phase and stops it', async () => {
  // The canvas closes a probe from a `window` bubble listener. If the dialog let
  // Escape through, dismissing a confirmation would also drop the writer's probe.
  const scope = loadUiScope()
  const fake = fakeDocument()
  try {
    let closed = 0
    await render(scope, scope.Modal, { title: 't', onClose: () => { closed += 1 }, children: 'x' })
    const keydown = fake.listeners.find((entry) => entry.type === 'keydown')
    assert.ok(keydown, 'the dialog must register a keydown listener')
    assert.equal(keydown.capture, true, 'the listener must be registered in the capture phase')

    let stopped = 0
    let prevented = 0
    keydown.handler({
      key: 'Escape',
      stopPropagation: () => { stopped += 1 },
      preventDefault: () => { prevented += 1 },
    })
    assert.equal(closed, 1, 'Escape closes the dialog')
    assert.equal(stopped, 1, 'Escape must not bubble to the canvas listener')
    assert.equal(prevented, 1, 'Escape must not trigger the browser default')
  } finally {
    fake.restore()
  }
})

test('U1 Modal leaves non-Escape keys alone', async () => {
  const scope = loadUiScope()
  const fake = fakeDocument()
  try {
    let closed = 0
    await render(scope, scope.Modal, { title: 't', onClose: () => { closed += 1 }, children: 'x' })
    const handler = fake.listeners.find((entry) => entry.type === 'keydown').handler
    let stopped = 0
    handler({ key: 'a', stopPropagation: () => { stopped += 1 }, preventDefault: () => {} })
    assert.equal(closed, 0)
    assert.equal(stopped, 0, 'an ordinary key must reach the rest of the page')
  } finally {
    fake.restore()
  }
})

test('U1 Modal traps Tab and never lets focus escape', async () => {
  // The mini renderer does not install a real DOM ref, so the trap sees no dialog.
  // That is the strictest case: rather than leaking focus to the page behind the
  // scrim it must swallow the default.
  const scope = loadUiScope()
  const fake = fakeDocument()
  try {
    await render(scope, scope.Modal, { title: 't', onClose: () => {}, children: 'x' })
    const handler = fake.listeners.find((entry) => entry.type === 'keydown').handler
    let prevented = 0
    handler({ key: 'Tab', shiftKey: false, preventDefault: () => { prevented += 1 } })
    assert.equal(prevented, 1, 'Tab with an unreachable dialog must not leak focus')
  } finally {
    fake.restore()
  }
})

test('U1 modalFocusables returns DOM order and never invents a root', () => {
  const scope = loadUiScope()
  const first = fakeNode('button', { focusable: true })
  const last = fakeNode('input', { focusable: true })
  const dialog = fakeNode('div', { children: [first, last] })
  assert.deepEqual(scope.modalFocusables(dialog), [first, last], 'DOM order, not declaration order')
  assert.deepEqual(scope.modalFocusables(null), [], 'a missing root yields no focusables')
  assert.deepEqual(scope.modalFocusables({}), [], 'a root with no querySelectorAll yields no focusables')
})

test('U1 modalFocusables excludes disabled, hidden and programmatically-focusable controls', () => {
  // Asserted behaviourally rather than by substring-matching the selector
  // constant: the selector is a comma union, so `button:not([disabled])` still
  // matches `<button tabindex="-1">` and only the filter can exclude it
  // (blind review, P0/P1 seat, item 5).
  const scope = loadUiScope()
  const ok = fakeNode('button', { focusable: true })
  const disabled = fakeNode('button', { focusable: true })
  disabled.disabled = true
  const hidden = fakeNode('input', { focusable: true })
  hidden.hidden = true
  const optedOut = fakeNode('select', { focusable: true, tabIndex: -1 })
  const dialog = fakeNode('div', { children: [ok, disabled, hidden, optedOut] })
  assert.deepEqual(scope.modalFocusables(dialog), [ok], 'only the plain focusable control may be in the ring')
})

test('U1 the modal focus trap wraps in both directions', () => {
  // Driven directly for every position that matters, including the dialog
  // container itself — which containment alone can never report as outside the
  // ring, because `dialog.contains(dialog)` is true (blind review, P0/P1 seat,
  // items 4 and 6: the previous version of this test never exercised the wrap).
  const scope = loadUiScope()
  const first = fakeNode('button', { focusable: true })
  const middle = fakeNode('input', { focusable: true })
  const last = fakeNode('button', { focusable: true })
  const dialog = fakeNode('div', { children: [first, middle, last] })
  const ring = [first, middle, last]
  const wrap = (active, shiftKey) => scope.modalTabWrapTarget({ focusables: ring, dialog, active, shiftKey })
  const outside = fakeNode('button', { focusable: true })

  assert.equal(wrap(first, true), last, 'Shift+Tab from the first control wraps to the last')
  assert.equal(wrap(last, false), first, 'Tab from the last control wraps to the first')
  assert.equal(wrap(middle, false), null, 'Tab in the middle is left to the browser')
  assert.equal(wrap(middle, true), null, 'Shift+Tab in the middle is left to the browser')
  assert.equal(wrap(dialog, false), first, 'Tab from the dialog container enters the ring')
  assert.equal(wrap(dialog, true), last, 'Shift+Tab from the dialog container enters the ring at the end')
  assert.equal(wrap(outside, false), first, 'Tab from outside the dialog is pulled back in')
  assert.equal(wrap(outside, true), last, 'Shift+Tab from outside the dialog is pulled back in')
  assert.equal(scope.modalTabWrapTarget({ focusables: [], dialog, active: first, shiftKey: false }), null,
    'an empty ring has nowhere to wrap to')
})

test('U1 Modal offers a close control and an actions footer', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Modal, {
    title: 't',
    onClose: () => {},
    children: 'body',
    actions: scope.Badge({ children: 'action' }),
  })
  const buttons = scope.mini.collect(tree, (node) => node.type === 'button')
  assert.equal(buttons.length, 1, 'the header close button')
  assert.equal(buttons[0].props['aria-label'], '关闭')
  const foot = scope.mini.collect(tree, (node) => String((node.props && node.props.className) || '') === 'dn-modal-foot')
  assert.equal(foot.length, 1, 'actions land in the footer')
})

test('U1 Modal omits the footer when there are no actions', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Modal, { title: 't', onClose: () => {}, children: 'body' })
  assert.equal(scope.mini.collect(tree, (node) => String((node.props && node.props.className) || '') === 'dn-modal-foot').length, 0)
})

// ── Progress ─────────────────────────────────────────────────────────────────

/** Read the single progressbar out of a rendered tree. */
function progressBar(scope, tree) {
  return scope.mini.collect(tree, (node) => node.props && node.props.role === 'progressbar')[0]
}

/** Read the progress fill element out of a rendered tree. */
function progressFill(scope, tree) {
  return scope.mini.collect(tree, (node) => String((node.props && node.props.className) || '').includes('dn-progress-fill'))[0]
}

test('U1 Progress exposes aria-valuenow / min / max', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Progress, { value: 7, max: 12, label: '已审阅 7 / 12' })
  const bar = progressBar(scope, tree)
  assert.equal(bar.props['aria-valuenow'], 7)
  assert.equal(bar.props['aria-valuemin'], 0)
  assert.equal(bar.props['aria-valuemax'], 12)
  assert.equal(bar.props['aria-label'], '已审阅 7 / 12')
})

test('U1 Progress clamps out-of-range and non-finite values', async () => {
  const scope = loadUiScope()
  assert.equal(progressBar(scope, await render(scope, scope.Progress, { value: 99, max: 12 })).props['aria-valuenow'], 12)
  assert.equal(progressBar(scope, await render(scope, scope.Progress, { value: -5, max: 12 })).props['aria-valuenow'], 0)
  assert.equal(progressBar(scope, await render(scope, scope.Progress, { value: Number.NaN, max: 12 })).props['aria-valuenow'], 0)
})

test('U1 Progress never divides by a non-positive max', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Progress, { value: 3, max: 0 })
  const bar = progressBar(scope, tree)
  assert.equal(bar.props['aria-valuemax'], 1)
  assert.equal(bar.props['aria-valuenow'], 1)
  assert.equal(progressFill(scope, tree).props.style.width, '100%')
})

test('U1 Progress fill width is the rounded percentage', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Progress, { value: 1, max: 3 })
  assert.equal(progressFill(scope, tree).props.style.width, '33.3%')
})

test('U1 Progress tones the fill without colouring the track', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Progress, { value: 1, max: 2, tone: 'warn' })
  assert.ok(String(progressFill(scope, tree).props.className).includes('is-warn'))
})

// ── Tree ─────────────────────────────────────────────────────────────────────

const TREE_NODES = [
  {
    id: 'loc_a',
    label: '大陆',
    children: [
      { id: 'loc_b', label: '王国', children: [{ id: 'loc_c', label: '村庄' }] },
      { id: 'loc_d', label: '海岛' },
    ],
  },
  { id: 'loc_e', label: '孤岛' },
]

/** Row keys of a rendered tree, in visual order. */
function treeRowKeys(scope, tree) {
  return scope.mini.collect(tree, (node) => node.props && node.props.role === 'treeitem').map((row) => row.props.key)
}

test('U1 Tree renders only expanded branches', async () => {
  const scope = loadUiScope()
  const collapsed = await render(scope, scope.Tree, { nodes: TREE_NODES, expandedIds: [] })
  assert.deepEqual(treeRowKeys(scope, collapsed), ['row:loc_a', 'row:loc_e'], 'a collapsed root hides its whole subtree')

  const open = await render(scope, scope.Tree, { nodes: TREE_NODES, expandedIds: ['loc_a'] })
  assert.deepEqual(
    treeRowKeys(scope, open),
    ['row:loc_a', 'row:loc_b', 'row:loc_d', 'row:loc_e'],
    'opening a node reveals only its direct children',
  )
})

test('U1 Tree indents by depth and reports aria-level', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Tree, { nodes: TREE_NODES, expandedIds: ['loc_a', 'loc_b'] })
  const rows = scope.mini.collect(tree, (node) => node.props && node.props.role === 'treeitem')
  const byKey = new Map(rows.map((row) => [row.props.key, row]))
  assert.equal(byKey.get('row:loc_a').props.style.paddingLeft, '8px')
  assert.equal(byKey.get('row:loc_b').props.style.paddingLeft, '24px')
  assert.equal(byKey.get('row:loc_c').props.style.paddingLeft, '40px')
  assert.equal(byKey.get('row:loc_a').props['aria-level'], 1)
  assert.equal(byKey.get('row:loc_c').props['aria-level'], 3)
})

test('U1 Tree draws a connector layer for every non-root row', async () => {
  // asks for 缩进 + 折叠 + 连接线 — the guides are what make a deep location or
  // faction chain readable, and nothing asserted them (blind review, P0/P1 seat,
  // item 7). The depth travels as a custom property so the rails work at any
  // depth, including the 50-deep chains `buildLocationTree` tolerates.
  const scope = loadUiScope()
  const tree = await render(scope, scope.Tree, { nodes: TREE_NODES, expandedIds: ['loc_a', 'loc_b'] })
  const rows = scope.mini.collect(tree, (node) => node.props && node.props.role === 'treeitem')
  const byKey = new Map(rows.map((row) => [row.props.key, row]))
  const guides = (key) => scope.mini.collect(byKey.get(key), (n) => n.props && n.props.className === 'dn-tree-guide')

  assert.equal(guides('row:loc_a').length, 0, 'a root row has no ancestor to connect to')
  assert.equal(guides('row:loc_b').length, 1, 'a child draws one connector layer')
  assert.equal(guides('row:loc_c').length, 1, 'a grandchild draws one connector layer too')
  assert.equal(guides('row:loc_b')[0].props['aria-hidden'], 'true', 'connector lines are decorative')

  assert.equal(byKey.get('row:loc_a').props.style['--dn-tree-depth'], 0)
  assert.equal(byKey.get('row:loc_b').props.style['--dn-tree-depth'], 1)
  assert.equal(byKey.get('row:loc_c').props.style['--dn-tree-depth'], 2)

  const source = readFileSync(resolve(CLIENT_DIR, 'styles.js'), 'utf8')
  assert.match(source,
    /\.dn-tree-guide\s*\{[^}]*repeating-linear-gradient\(to right,\s*var\(--dn-line-soft\)/,
    'the rails must be painted with the theme token, never a colour literal')
  assert.match(source, /\.dn-tree-guide::after\s*\{[^}]*var\(--dn-line-soft\)/,
    'the elbow must be painted with the theme token')
})

test('U1 Tree marks expansion state only where children exist', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Tree, { nodes: TREE_NODES, expandedIds: ['loc_a'] })
  const rows = scope.mini.collect(tree, (node) => node.props && node.props.role === 'treeitem')
  const byKey = new Map(rows.map((row) => [row.props.key, row]))
  assert.equal(byKey.get('row:loc_a').props['aria-expanded'], true)
  assert.equal(byKey.get('row:loc_e').props['aria-expanded'], undefined, 'a leaf has no expansion state')
  const leafToggle = scope.mini.collect(
    byKey.get('row:loc_e'),
    (node) => String((node.props && node.props.className) || '').includes('dn-tree-toggle'),
  )[0]
  assert.ok(String(leafToggle.props.className).includes('is-leaf'), 'a leaf toggle is inert')
})

test('U1 Tree toggle calls onToggle and does not also select', async () => {
  const scope = loadUiScope()
  const toggled = []
  const selected = []
  const tree = await render(scope, scope.Tree, {
    nodes: TREE_NODES,
    expandedIds: [],
    onToggle: (id) => toggled.push(id),
    onSelect: (node) => selected.push(node.id),
  })
  const rootRow = scope.mini.collect(tree, (node) => node.props && node.props.role === 'treeitem')
    .find((row) => row.props.key === 'row:loc_a')
  const toggle = scope.mini.collect(rootRow, (node) => node.type === 'button')[0]
  let stopped = 0
  toggle.props.onClick({ stopPropagation: () => { stopped += 1 } })
  assert.deepEqual(toggled, ['loc_a'])
  assert.equal(stopped, 1, 'expanding must not also select the row')
  assert.deepEqual(selected, [], 'the row click handler is a separate target')
})

test('U1 Tree row click selects', async () => {
  const scope = loadUiScope()
  const selected = []
  const tree = await render(scope, scope.Tree, {
    nodes: TREE_NODES,
    expandedIds: [],
    onSelect: (node) => selected.push(node.id),
  })
  const rows = scope.mini.collect(tree, (node) => node.props && node.props.role === 'treeitem')
  rows[0].props.onClick()
  assert.deepEqual(selected, ['loc_a'])
})

test('U1 Tree marks the selected row and its tone', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Tree, {
    nodes: [{ id: 'loc_a', label: '大陆', tone: 'danger' }],
    expandedIds: [],
    selectedId: 'loc_a',
  })
  const row = scope.mini.collect(tree, (node) => node.props && node.props.role === 'treeitem')[0]
  assert.ok(row.props.className.includes('is-selected'))
  assert.ok(row.props.className.includes('is-danger'))
  assert.equal(row.props['aria-selected'], true)
})

test('U1 allTreeIds walks depth-first and tolerates empty input', () => {
  const scope = loadUiScope()
  assert.deepEqual(scope.allTreeIds(TREE_NODES), ['loc_a', 'loc_b', 'loc_c', 'loc_d', 'loc_e'])
  assert.deepEqual(scope.allTreeIds([]), [])
  assert.deepEqual(scope.allTreeIds(undefined), [])
})

test('U1 Tree tolerates a null node and a missing children array', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Tree, { nodes: [null, { id: 'loc_a', label: 'A' }], expandedIds: [] })
  assert.deepEqual(treeRowKeys(scope, tree), ['row:loc_a'])
})

test('U1 Tree can own its expansion state when uncontrolled', async () => {
  const scope = loadUiScope()
  const toggled = []
  const tree = await render(scope, scope.Tree, { nodes: TREE_NODES, onToggle: (id) => toggled.push(id) })
  const rootRow = scope.mini.collect(tree, (node) => node.props && node.props.role === 'treeitem')
    .find((row) => row.props.key === 'row:loc_a')
  const toggle = scope.mini.collect(rootRow, (node) => node.type === 'button')[0]
  toggle.props.onClick({ stopPropagation: () => {} })
  assert.deepEqual(toggled, ['loc_a'], 'the caller still observes the toggle')
})

// ── Table ────────────────────────────────────────────────────────────────────

const COLUMNS = [
  { key: 'id', label: 'ID', mono: true },
  { key: 'name', label: '名称' },
  { key: 'count', label: '数量', align: 'right' },
]

/** Header labels of a rendered table. */
function tableHeaders(scope, tree) {
  return scope.mini.collect(tree, (node) => node.props && node.props.role === 'columnheader')
    .map((node) => scope.mini.text(node))
}

/** Body cells of a rendered table, in order. */
function tableCells(scope, tree) {
  return scope.mini.collect(tree, (node) => node.props && node.props.role === 'cell')
}

test('U1 Table renders a header row and one row per record', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Table, {
    columns: COLUMNS,
    rows: [
      { id: 'char_a', name: '甲', count: 2 },
      { id: 'char_b', name: '乙', count: 0 },
    ],
  })
  assert.deepEqual(tableHeaders(scope, tree), ['ID', '名称', '数量'])
  assert.equal(tableCells(scope, tree).length, 6, 'three columns by two rows')
})

test('U1 Table marks mono and alignment cells', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Table, { columns: COLUMNS, rows: [{ id: 'char_a', name: '甲', count: 2 }] })
  const cells = tableCells(scope, tree)
  assert.ok(cells[0].props.className.includes('is-mono'), 'the ID column uses the mono face')
  assert.ok(cells[2].props.className.includes('is-right'), 'the count column is right-aligned')
})

test('U1 Table falls back to a dash for a missing value', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Table, { columns: COLUMNS, rows: [{ id: 'char_a' }] })
  assert.equal(scope.mini.text(tableCells(scope, tree)[1]), '—')
})

test('U1 Table keeps a falsy-but-real value instead of dashing it', async () => {
  // `0` is a real count, and `??` is what keeps it: a `||` fallback would report
  // "no chapters" for an entity that appears in none.
  const scope = loadUiScope()
  const tree = await render(scope, scope.Table, { columns: COLUMNS, rows: [{ id: 'char_a', name: '甲', count: 0 }] })
  assert.equal(scope.mini.text(tableCells(scope, tree)[2]), '0')
})

test('U1 Table lets a column override its cell renderer', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Table, {
    columns: [
      { key: 'id', label: 'ID' },
      { key: 'tier', label: '层级', render: (value) => '【' + value + '】' },
    ],
    rows: [{ id: 'faction_a', tier: 'major' }],
  })
  assert.equal(scope.mini.text(tableCells(scope, tree)[1]), '【major】')
})

test('U1 Table can pin a column to a fixed width instead of an equal share', async () => {
  // Every cell is \`flex: 1 1 0\` by default, so a two-column table hands half the row
  // to a 序号 that holds one digit. A \`width\` opts that column out of the equal share
  // without inventing a class per table.
  const scope = loadUiScope()
  const tree = await render(scope, scope.Table, {
    columns: [
      { key: 'ordinal', label: '序号', width: '3em' },
      { key: 'name', label: '名称' },
    ],
    rows: [{ ordinal: '1', name: '甲' }],
  })
  const cells = tableCells(scope, tree)
  assert.equal(cells[0].props.style.flex, 'none', 'the pinned column does not grow')
  assert.equal(cells[0].props.style.width, '3em', 'the pinned column keeps its width')
  assert.equal(cells[1].props.style, undefined, 'an unpinned column keeps the equal share')
})

test('U1 Table renders an empty state rather than a bare header', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Table, { columns: COLUMNS, rows: [] })
  const empty = scope.mini.collect(tree, (node) => String((node.props && node.props.className) || '') === 'dn-table-empty')
  assert.equal(empty.length, 1)
  assert.equal(scope.mini.text(empty[0]), '暂无数据')
  assert.equal(tableCells(scope, tree).length, 0)
})

test('U1 Table tolerates a non-array rows prop', async () => {
  const scope = loadUiScope()
  const tree = await render(scope, scope.Table, { columns: COLUMNS, rows: null })
  assert.equal(
    scope.mini.collect(tree, (node) => String((node.props && node.props.className) || '') === 'dn-table-empty').length,
    1,
  )
})

// ── Cross-cutting: theme and registration ────────────────────────────────────

test('U1 no new primitive carries a literal hex colour', () => {
  // the workbench never carries a palette of its own. The check runs
  // over the primitive source, which is where a convenience hex would appear.
  const ui = readFileSync(resolve(CLIENT_DIR, 'ui.js'), 'utf8')
  const start = ui.indexOf('// ── Modal / Progress / Tree / Table')
  assert.notEqual(start, -1, 'the primitive block must exist')
  const hexes = (ui.slice(start).match(/#[0-9a-fA-F]{3,8}\b/g) || [])
  assert.deepEqual(hexes, [], `the primitive layer must not carry hex colours: ${hexes.join(', ')}`)
})

test('U1 every new primitive has a stylesheet rule', () => {
  const styles = readFileSync(resolve(CLIENT_DIR, 'styles.js'), 'utf8')
  for (const className of [
    'dn-modal-layer', 'dn-modal-scrim', 'dn-modal', 'dn-modal-head', 'dn-modal-title',
    'dn-modal-close', 'dn-modal-body', 'dn-modal-foot',
    'dn-progress', 'dn-progress-label', 'dn-progress-track', 'dn-progress-fill',
    'dn-tree', 'dn-tree-row', 'dn-tree-toggle', 'dn-tree-label',
    'dn-table', 'dn-table-head', 'dn-table-row', 'dn-table-cell', 'dn-table-empty',
  ]) {
    assert.ok(styles.includes('.' + className), 'the stylesheet must define .' + className)
  }
})

test('U1 a class used as a monospace marker actually renders monospace', () => {
  // Six views mark record ids, source paths and confirm tokens with `dn-mono`.
  // The class had no rule, so all of them silently inherited the body font; two
  // tests asserted the className string and stayed green while the screen was wrong.
  // This asserts the rule exists — which record headers carry the class is pinned in
  // `workbench-v2-overview.test.mjs`, not here.
  const styles = readFileSync(resolve(CLIENT_DIR, 'styles.js'), 'utf8')
  const rule = styles.match(/\.dn-mono\s*\{([^}]*)\}/)
  assert.ok(rule, 'the stylesheet must define .dn-mono')
  assert.match(rule[1], /font-family:\s*var\(--dn-mono\)/, '.dn-mono must select the monospace token')
})

test('U1 the primitive stylesheet keeps the design palette and the 8px radius', () => {
  const styles = readFileSync(resolve(CLIENT_DIR, 'styles.js'), 'utf8')
  const start = styles.indexOf('.dn-modal-layer')
  assert.notEqual(start, -1, 'the primitive stylesheet block must exist')
  const end = styles.indexOf('.dn-table-empty', start)
  const section = styles.slice(start, end === -1 ? undefined : end)
  assert.ok(section.includes('var(--dn-radius-md)'), 'cards use the shared 8px radius token')
  assert.ok(section.includes('var(--dn-line-soft)'), 'cards use the hairline border token')
  // The scrim is a role, not a literal wash: a light palette cannot borrow the dark
  // one's black — at 55% over a white panel it reads as a hole rather than as depth.
  assert.ok(section.includes('var(--dn-scrim)'), 'the scrim takes the scrim role')
  const hexes = section.match(/#[0-9a-fA-F]{3,8}\b/g) || []
  assert.deepEqual(hexes, [], `the primitive stylesheet must not carry hex colours: ${hexes.join(', ')}`)
})

test('U1 every --dn-* token the stylesheet reads is declared or injected', () => {
  // Found by reading the built CSS for frame 06's monospace id chip: a `var()` on a
  // custom property that nobody declares is not an error anywhere in the toolchain.
  // It is dropped at computed-value time, so `.dn-node-badge` silently rendered
  // square and `.dn-mono` silently rendered in the inherited font — while every DOM
  // assertion stayed green, because the DOM was perfectly correct.
  //
  // A bare reference is legitimate if the stylesheet declares the token, or if some
  // script injects it per element (the canvas writes `--dn-grid-size` each frame,
  // `dom-anchor.js` writes the chat width). A reference carrying its own fallback
  // degrades gracefully and is not a defect.
  //
  // Both carriers are scanned: the stylesheet, and the inline `style` objects the
  // views build. The second carrier is where the live defect hid — the 拓扑视界 /
  // 条目列表 toggles paint `var(--dn-accent-ink)` text on a `var(--dn-accent)` fill,
  // and with no such token declared the label came out the same near-white as its
  // own background, so the active toggle was legible in the DOM and invisible on
  // screen.
  const src = readFileSync(resolve(CLIENT_DIR, 'styles.js'), 'utf8')
  const start = src.indexOf('const WORKBENCH_CSS = `') + 'const WORKBENCH_CSS = `'.length
  const css = src.slice(start, src.lastIndexOf('`'))
  const declared = new Set([...css.matchAll(/(--dn-[a-z0-9-]+)\s*:/g)].map((m) => m[1]))

  const clientFiles = readdirSync(CLIENT_DIR, { recursive: true })
    .filter((name) => String(name).endsWith('.js') && name !== 'client.js')
  const injected = new Set()
  const inlineReferences = []
  for (const name of clientFiles) {
    const source = readFileSync(resolve(CLIENT_DIR, name), 'utf8')
    // A style-object key, a named constant, or an explicit setProperty target —
    // never a bare `var(--dn-…)` reference, which is the defect this test hunts.
    for (const m of source.matchAll(/['"](--dn-[a-z0-9-]+)['"]\s*:/g)) injected.add(m[1])
    for (const m of source.matchAll(/=\s*['"](--dn-[a-z0-9-]+)['"]/g)) injected.add(m[1])
    for (const m of source.matchAll(/setProperty\(\s*['"](--dn-[a-z0-9-]+)['"]/g)) injected.add(m[1])
    for (const m of source.matchAll(/var\((--dn-[a-z0-9-]+)\s*([,)])/g)) {
      if (m[2] === ')') inlineReferences.push({ file: name, token: m[1] })
    }
  }

  const dead = [...new Set([
    ...[...css.matchAll(/var\((--dn-[a-z0-9-]+)\s*([,)])/g)]
      .filter(([, , terminator]) => terminator === ')')
      .map(([, token]) => token),
    ...inlineReferences.map((reference) => reference.token),
  ])]
    .filter((token) => !declared.has(token) && !injected.has(token))
    .sort()
  assert.deepEqual(dead, [],
    `these custom properties are read with no fallback and are never declared nor `
    + `injected, so every rule using them is dropped at computed-value time: ${dead.join(', ')}`)
})

test('U1 a button class rule can actually set its own colour', () => {
  // Found by screenshotting the live relations graph: the active lens toggle was a
  // pale box whose label was the same colour as its own fill — legible in the DOM,
  // invisible on screen. The cause is a specificity collision, not a missing rule:
  //   .dn-root button { color: inherit }        -> 0-1-1
  //   .dn-btn-primary { color: var(--…) }       -> 0-1-0
  // The reset wins, so every single-class button rule below it is silently dead.
  // This is a whole-class defect: it hits .dn-btn-danger, .dn-icon-btn and the rest
  // equally, and no DOM assertion can see it because the DOM is perfectly correct.
  const src = readFileSync(resolve(CLIENT_DIR, 'styles.js'), 'utf8')
  const start = src.indexOf('const WORKBENCH_CSS = `') + 'const WORKBENCH_CSS = `'.length
  const css = src.slice(start, src.lastIndexOf('`')).replace(/\/\*[\s\S]*?\*\//g, '')

  const rules = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  // Split a selector list on top-level commas only: the commas inside :where(...)
  // are argument separators, not selector separators, and splitting them turns one
  // zero-specificity rule into four phantom ones.
  const splitSelectors = (list) => {
    const out = []
    let depth = 0
    let cur = ''
    for (const ch of list) {
      if (ch === '(') depth++
      else if (ch === ')') depth--
      if (ch === ',' && depth === 0) { out.push(cur); cur = '' } else { cur += ch }
    }
    out.push(cur)
    return out.map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean)
  }
  while ((m = re.exec(css))) {
    for (const sel of splitSelectors(m[1])) rules.push({ sel, body: m[2] })
  }
  const specOf = (sel) => {
    const s = sel.replace(/:where\([^)]*\)/g, '')
    return [
      (s.match(/#[\w-]+/g) || []).length,
      (s.match(/\.[\w-]+/g) || []).length
        + (s.match(/\[[^\]]*\]/g) || []).length
        + (s.match(/:(?!:)[\w-]+(\([^)]*\))?/g) || []).length,
      (s.match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) || []).length,
    ]
  }
  const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

  // The form-control reset must not carry element-level specificity. `:where()`
  // contributes nothing, so a reset wrapped in it can never outrank a class rule —
  // which is exactly the property this test exists to pin.
  const resets = rules.filter((r) => /(^|[\s>+~])(button|input|textarea|select)\b/.test(r.sel)
    && /(^|;)\s*color\s*:\s*inherit/.test(r.body))
  assert.ok(resets.length > 0, 'the form-control colour reset must exist')
  for (const r of resets) {
    assert.deepEqual(specOf(r.sel), [0, 0, 0],
      `the colour reset "${r.sel}" must contribute zero specificity (wrap it in :where()), `
      + 'or it silently overrides every single-class button colour rule')
  }

  // And the concrete rules this defect killed must now win.
  for (const cls of ['.dn-btn', '.dn-btn-primary', '.dn-btn-danger', '.dn-icon-btn']) {
    const rule = rules.find((r) => r.sel === cls)
    assert.ok(rule, `${cls} must be defined`)
    assert.match(rule.body, /(^|;)\s*color\s*:/, `${cls} must set its own colour`)
    assert.ok(cmp(specOf(cls), specOf(resets[0].sel)) > 0,
      `${cls} must outrank the reset, otherwise its colour never renders`)
  }
})

test('U1 the new primitives reached the built bundle', () => {
  const bundle = readFileSync(resolve(REPO_ROOT, '../../plugins/novel-workbench/runtime/server/dist/workbench-standalone.js'), 'utf8')
  for (const name of ['function Modal(', 'function Progress(', 'function Tree(', 'function Table(']) {
    assert.ok(bundle.includes(name), `${name} must be in the bundle ui.js contributes to`)
  }
})

test('EntityChipField picks an icon name that ICON_PATHS actually defines', async () => {
  // `Icon` silently falls back to `info` when handed an unknown name, so a chip that
  // passed the entity *prefix* (`char`) instead of the icon key (`character`) would
  // render a generic glyph on every character chip and nothing would fail. This pins
  // the mapping against the icon table itself rather than against a literal list.
  //
  // The cases are exactly `ENTITY_SPEC_BY_PREFIX`'s five keys (`story-schema.mjs:589`),
  // which is the frozen entity-prefix set. Foreshadowing is deliberately absent: its
  // records are not entity files, so no chip can carry an `fs_` reference.
  const scope = loadUiScope()
  const cases = [
    ['char_demo_lead', 'character'],
    ['faction_tian', 'faction'],
    ['loc_capital', 'location'],
    ['item_sword', 'item'],
    ['art_starfall', 'technique'],
  ]
  for (const [id, expectedIcon] of cases) {
    const tree = await render(scope, scope.EntityChipField, {
      label: '引用',
      value: id,
      onChange: () => {},
      options: [{ value: id, label: '某个实体' }],
      listId: `dn-list-${id}`,
    })
    const glyph = scope.mini.collect(tree, (node) => String((node.props || {}).className || '').includes('dn-entity-chip-glyph'))
    assert.equal(glyph.length, 1, `${id} renders one chip glyph`)
    const svg = scope.mini.collect(glyph[0], (node) => node.type === 'svg')[0]
    assert.ok(svg, `${id} renders an svg glyph`)
    assert.equal(
      svg.props['data-dn-icon'] || (svg.children[0] && svg.children[0].props.d),
      scope.ICON_PATHS[expectedIcon],
      `${id} must use the ${expectedIcon} glyph, not the info fallback`,
    )
    // The glyph's class carries the kind, which is what lets the stylesheet colour a
    // person's chip indigo and a place's emerald as frame 16 draws them.
    assert.equal(
      glyph[0].props['data-dn-chip-kind'],
      expectedIcon,
      `${id} must mark its glyph with the ${expectedIcon} kind`,
    )
  }
})

test('EntityChipField never renders an empty glyph for an unknown prefix', async () => {
  // An id outside the frozen prefix set must still get a real glyph rather than an
  // empty path — the fallback has to be a defined icon, not `undefined`.
  const scope = loadUiScope()
  const tree = await render(scope, scope.EntityChipField, {
    label: '引用',
    value: 'unknown_thing',
    onChange: () => {},
    options: [],
    listId: 'dn-list-unknown',
  })
  const svg = scope.mini.collect(tree, (node) => node.type === 'svg')[0]
  assert.ok(svg, 'an unknown prefix still renders a glyph')
  const d = svg.children[0] && svg.children[0].props.d
  assert.equal(d, scope.ICON_PATHS.reference, 'the fallback is the defined reference glyph')
})

test('EntityChip hides a resolved id but keeps an unresolved one typeable', async () => {
  // Two cases, one control. A reference the work defines prints its Chinese name, so
  // the field must draw NOTHING — a raw `char_demo_lead` beside the name is exactly the
  // identifier the panel is not allowed to show. A reference the work does NOT define
  // has no Chinese name, so its raw text is the chip's only label and has to stay in
  // the field: pinning the value to a literal `''` made every keystroke replace the
  // field, so a multi-character id could never be typed at all.
  const scope = loadUiScope()

  const resolved = await render(scope, scope.EntityChipField, {
    label: '引用',
    value: 'char_demo_lead',
    onChange: () => {},
    options: [{ value: 'char_demo_lead', label: '沈砚' }],
    listId: 'dn-list-resolved',
  })
  const resolvedInput = scope.mini.collect(resolved, (node) => node.type === 'input')[0]
  assert.equal(resolvedInput.props.value, '', 'a resolved reference leaves the field empty')
  assert.ok(
    !scope.mini.text(resolved).includes('char_demo_lead'),
    'a resolved reference prints its Chinese name and no raw id',
  )

  const stray = await render(scope, scope.EntityChipField, {
    label: '引用',
    value: 'char_being_typed',
    onChange: () => {},
    options: [],
    listId: 'dn-list-stray',
  })
  const strayInput = scope.mini.collect(stray, (node) => node.type === 'input')[0]
  assert.equal(
    strayInput.props.value,
    'char_being_typed',
    'an unresolved reference keeps its text in the field so it stays typeable',
  )
})

const propsOf = (node) => (node && node.props) || {}

test('ListRows edits, reorders, removes and appends rows without losing any', async () => {
  // Frames 06/16/20 draw these lists with a drag handle per row and a dashed add row.
  // Reordering is the operation most likely to lose or duplicate an entry, so it is
  // pinned directly: every mutation must be a permutation of the input plus or minus
  // exactly the row that was acted on.
  const scope = loadUiScope()
  const seen = []
  const tree = await render(scope, scope.ListRows, {
    label: '读者承诺',
    value: ['第一句', '第二句', '第三句'],
    onChange: (next) => seen.push(next),
    addLabel: '新增承诺',
  })

  const rows = scope.mini.collect(tree, (node) => propsOf(node)['data-dn-list-row'] !== undefined)
  assert.equal(rows.length, 3, 'one DOM row per entry')
  assert.equal(
    scope.mini.collect(tree, (node) => String(propsOf(node).className || '').includes('dn-list-grip')).length,
    3,
    'every row carries its own drag handle glyph',
  )

  // Match on a present attribute: comparing against an absent one would match every
  // node, since `undefined === undefined`.
  const moveBtn = (rowIndex, kind) => scope.mini.collect(
    rows[rowIndex],
    (node) => propsOf(node)['data-dn-list-move'] === kind,
  )[0]
  const removeBtn = (rowIndex) => scope.mini.collect(
    rows[rowIndex],
    (node) => propsOf(node)['data-dn-list-remove'] !== undefined,
  )[0]

  // Move the first row down one.
  moveBtn(0, 'down').props.onClick()
  assert.deepEqual(seen.at(-1), ['第二句', '第一句', '第三句'], 'down swaps with the next row')

  // Move the last row up one.
  moveBtn(2, 'up').props.onClick()
  assert.deepEqual(seen.at(-1), ['第一句', '第三句', '第二句'], 'up swaps with the previous row')

  // The ends cannot move past themselves; those controls are disabled rather than
  // silently doing nothing.
  assert.equal(moveBtn(0, 'up').props.disabled, true, 'the first row cannot move up')
  assert.equal(moveBtn(2, 'down').props.disabled, true, 'the last row cannot move down')

  // Remove the middle row.
  removeBtn(1).props.onClick()
  assert.deepEqual(seen.at(-1), ['第一句', '第三句'], 'remove drops exactly that row')

  // Edit one row in place.
  const input = scope.mini.collect(rows[1], (node) => node.type === 'input')[0]
  input.props.onChange({ target: { value: '改过的一句' } })
  assert.deepEqual(seen.at(-1), ['第一句', '改过的一句', '第三句'], 'editing replaces only that row')

  // Append via the dashed add row.
  const add = scope.mini.collect(tree, (node) => propsOf(node)['data-dn-list-add'] === 'true')[0]
  assert.match(scope.mini.text(add), /新增承诺/, 'the add row carries the caller\'s label')
  add.props.onClick()
  assert.deepEqual(seen.at(-1), ['第一句', '第二句', '第三句', ''], 'add appends one blank row')
})

test('ListRows renders an empty list as just the add row', async () => {
  // An empty list must not render a stray blank row: the dashed add row is the only
  // affordance, which is what the mockups draw for a list with nothing in it yet.
  const scope = loadUiScope()
  const tree = await render(scope, scope.ListRows, {
    label: '别名',
    value: [],
    onChange: () => {},
    addLabel: '新增别名',
  })
  assert.equal(
    scope.mini.collect(tree, (node) => propsOf(node)['data-dn-list-row'] !== undefined).length,
    0,
    'no rows for an empty list',
  )
  assert.equal(
    scope.mini.collect(tree, (node) => propsOf(node)['data-dn-list-add'] === 'true').length,
    1,
    'the add row is still offered',
  )
})

test('U1 stripLabelGloss has one owner and removes a trailing gloss', () => {
  // Three surfaces show a spec label to the writer and each wants just the Chinese
  // half of `名称 (name)`. They used to carry three copies of the pattern, and the one
  // in the entity form had drifted — it omitted the trailing `\s*`, so a label with a
  // space after the parenthesis kept its gloss. The helper is the single owner now.
  const scope = loadUiScope()
  assert.equal(typeof scope.stripLabelGloss, 'function', 'the helper is defined once, in constants.js')

  assert.equal(scope.stripLabelGloss('品阶 (tier)'), '品阶')
  assert.equal(scope.stripLabelGloss('品阶 (tier) '), '品阶', 'a trailing space must not defeat the strip')
  assert.equal(scope.stripLabelGloss('名称 (name)  '), '名称')
  assert.equal(scope.stripLabelGloss('世界法则 (rules)'), '世界法则')
  // A label with no gloss, or with parentheses that are not a trailing gloss, is
  // returned unchanged rather than truncated.
  assert.equal(scope.stripLabelGloss('阶次'), '阶次')
  assert.equal(scope.stripLabelGloss('强度 1-5 (strength)'), '强度 1-5')
  assert.equal(scope.stripLabelGloss('规则 (甲) 与 (乙)'), '规则 (甲) 与')
  assert.equal(scope.stripLabelGloss(''), '')
  assert.equal(scope.stripLabelGloss(null), '')
  assert.equal(scope.stripLabelGloss(undefined), '')

  // And no consumer keeps a private copy of the pattern.
  for (const file of ['ui.js', 'views/canon-entity.js', 'story/canon-topology.js']) {
    const source = readFileSync(resolve(CLIENT_DIR, file), 'utf8')
    assert.equal(
      /replace\(\/\\s\*\\\(\[\^\)\]\*\\\)/.test(source),
      false,
      `${file} must call stripLabelGloss rather than repeat the pattern`,
    )
  }
})
