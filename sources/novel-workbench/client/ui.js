// Novel Workbench workbench V2 — shared presentation primitives.
// Views and shell chrome compose these so spacing, tone, and empty states stay
// consistent without every view restating class names.

/**
 * One workbench pane: optional header (title, subtitle, actions) plus a body.
 * @param {{title?: string, subtitle?: string, actions?: object, flush?: boolean,
 *   narrow?: boolean, ariaLabel?: string, children?: object}} props - pane inputs.
 * @returns {object} React element.
 */
function Pane({ title, subtitle, actions = null, flush = false, narrow = false, ariaLabel, children }) {
  const bodyClass = 'dn-pane-body' + (flush ? ' is-flush' : '') + (narrow ? ' is-narrow' : '')
  const hasHead = Boolean(title || actions)
  return h('section', { className: 'dn-pane', 'aria-label': ariaLabel || title || undefined },
    hasHead
      ? h('header', { className: 'dn-pane-head' },
        h('div', { style: { minWidth: 0 } },
          title ? h('div', { className: 'dn-pane-title' }, title) : null,
          subtitle ? h('div', { className: 'dn-pane-sub' }, subtitle) : null,
        ),
        actions ? h('div', { className: 'dn-row' }, actions) : null,
      )
      : null,
    h('div', { className: bodyClass }, children),
  )
}

/**
 * A toned message block.
 * @param {{tone?: 'ok'|'warn'|'danger'|'', icon?: string, children?: object}} props - note inputs.
 * @returns {object} React element.
 */
function Note({ tone = '', icon = '', children }) {
  const className = 'dn-note' + (tone ? ' is-' + tone : '')
  return h('div', { className },
    icon ? h('span', { style: { flex: 'none', marginTop: 1 } }, h(Icon, { name: icon })) : null,
    h('div', { style: { minWidth: 0 } }, children),
  )
}

/**
 * An empty state: what is missing, and what the user can do next.
 * @param {{icon?: string, title: string, hint?: string, action?: object}} props - empty inputs.
 * @returns {object} React element.
 */
function Empty({ icon = 'info', title, hint = '', action = null }) {
  return h('div', { className: 'dn-empty' },
    h(Icon, { name: icon, size: 20 }),
    h('div', { style: { color: 'var(--dn-ink-2)' } }, title),
    hint ? h('div', { className: 'dn-meta' }, hint) : null,
    action,
  )
}

/**
 * A small status pill.
 *
 * The optional `title` is what keeps a chip recoverable when a card had to
 * ellipsise it: the visible text is the first line, the tooltip is the whole thing.
 *
 * A text child is wrapped in its own element because a chip is a flex container:
 * its text becomes an anonymous flex item, and the chip's own `text-overflow`
 * cannot reach that item, so a shrinking chip would cut a word in half instead of
 * showing an ellipsis.
 *
 * @param {{tone?: 'ok'|'warn'|'danger'|'', title?: string, children?: object}} props - badge inputs.
 * @returns {object} React element.
 */
function Badge({ tone = '', title, children }) {
  const text = typeof children === 'string' || typeof children === 'number'
  return h('span', {
    className: 'dn-chip' + (tone ? ' is-' + tone : ''),
    title: title || undefined,
  }, text ? h('span', { className: 'dn-chip-text' }, children) : children)
}

/**
 * A labelled text input bound to a value.
 * @param {{label: string, value: string, onChange: Function, placeholder?: string,
 *   grow?: boolean, type?: string}} props - field inputs.
 * @returns {object} React element.
 */
function TextField({ label, value, onChange, placeholder = '', grow = false, type = 'text' }) {
  return h('input', {
    className: 'dn-field',
    type,
    style: { marginTop: 0, flex: grow ? '1 1 220px' : '0 1 160px' },
    value,
    placeholder,
    'aria-label': label,
    onChange: (event) => onChange(event.target.value),
  })
}

/**
 * A multi-line textarea bound to a string value.
 * @param {{label: string, value: string, onChange: Function, placeholder?: string,
 *   rows?: number, grow?: boolean}} props
 * @returns {object} React element.
 */
function TextArea({ label, value, onChange, placeholder = '', rows = 4, grow = false }) {
  return h('textarea', {
    className: 'dn-input',
    rows,
    style: { marginTop: 0, flex: grow ? '1 1 220px' : '1 1 100%' },
    value: value ?? '',
    placeholder,
    'aria-label': label,
    onChange: (event) => onChange(event.target.value),
  })
}

/**
 * A bordered list of short strings, one editable row each, with a drag handle at
 * every row's left and a dashed add row at the bottom.
 *
 * Frames 06, 16 and 20 all draw the same control for the same kind of data (读者承诺,
 * 创作禁忌, 别名, 目标, 功用, 代价与限制, 施展代价, 克制机制, 修炼者) and each asks for
 * "a tiny drag handle glyph at its left". A single textarea splitting on newlines
 * cannot give a row its own DOM node and so could never carry a handle or a per-row
 * remove control, which is why this replaced that approach rather than wrapping it.
 *
 * Reordering is done with explicit up/down buttons rather than HTML5 drag-and-drop:
 * the design's handle is a visual affordance, and pointer dragging is neither
 * keyboard reachable nor testable in the harness, so buttons are the honest control.
 * The handle glyph stays as the row's leading marker.
 *
 * @param {{label: string, value: string[], onChange: Function, addLabel?: string,
 *   placeholder?: string, grow?: boolean}} props
 * @returns {object} React element.
 */
function ListRows({ label, value, onChange, addLabel = '添加', placeholder = '', grow = false }) {
  const rows = Array.isArray(value) ? value : (value ? [String(value)] : [])
  const replace = (index, next) => onChange(rows.map((row, i) => (i === index ? next : row)))
  const remove = (index) => onChange(rows.filter((_, i) => i !== index))
  const move = (index, delta) => {
    const target = index + delta
    if (target < 0 || target >= rows.length) return
    const next = rows.slice()
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    onChange(next)
  }
  return h('div', {
    className: 'dn-list-rows',
    role: 'group',
    'aria-label': label,
    style: { flex: grow ? '1 1 220px' : '1 1 100%', minWidth: 0 },
  },
    rows.map((row, index) => h('div', { key: index, className: 'dn-list-row', 'data-dn-list-row': index },
      h('span', { className: 'dn-list-grip', 'aria-hidden': 'true', title: '拖动调整次序' }, '⠿'),
      h('input', {
        className: 'dn-list-input',
        type: 'text',
        value: row ?? '',
        placeholder,
        'aria-label': `${label} 第 ${index + 1} 行`,
        onChange: (event) => replace(index, event.target.value),
      }),
      h('button', {
        type: 'button',
        className: 'dn-list-row-btn',
        'data-dn-list-move': 'up',
        disabled: index === 0,
        title: '上移',
        'aria-label': `${label} 第 ${index + 1} 行上移`,
        onClick: () => move(index, -1),
      }, '↑'),
      h('button', {
        type: 'button',
        className: 'dn-list-row-btn',
        'data-dn-list-move': 'down',
        disabled: index === rows.length - 1,
        title: '下移',
        'aria-label': `${label} 第 ${index + 1} 行下移`,
        onClick: () => move(index, 1),
      }, '↓'),
      h('button', {
        type: 'button',
        className: 'dn-list-row-btn',
        'data-dn-list-remove': String(index),
        title: '删除本行',
        'aria-label': `${label} 第 ${index + 1} 行删除`,
        onClick: () => remove(index),
      }, '×'),
    )),
    h('button', {
      type: 'button',
      className: 'dn-btn is-dashed dn-list-add',
      'data-dn-list-add': 'true',
      onClick: () => onChange([...rows, '']),
    }, `+ ${addLabel}`),
  )
}

/**
 * A reference picker drawn as an entity chip (frames 16/20).
 *
 * The mockups ask for "a small searchable entity chip field showing an indigo
 * circle glyph plus the Chinese name ... with a tiny clear glyph at its right". The
 * muted monospace id the mockups also draw is deliberately NOT printed: the writer
 * reads this panel, and `char_chen_xu` is not a word they type. The id still rides on
 * `data-dn-entity-value` and the input beside the name keeps the raw value editable —
 * the candidate list is a convenience, and a record that references an id the current
 * work does not define must remain editable rather than silently snap to the first
 * option. The glyph is chosen from the id's own prefix, so a chip can never show the
 * wrong kind.
 *
 * @param {{label: string, value: string, onChange: Function, options: Array,
 *   listId: string}} props - `options` are `{value, label}`.
 * @returns {object} React element.
 */
function EntityChip({ value, label, options, listId, onChange, removable = true }) {
  // The entity prefix (`char`, `loc`, `art`) is NOT the icon name: `ICON_PATHS`
  // defines `character`/`location`/`technique`. Passing the prefix straight to `Icon`
  // made every such chip fall back to the generic `info` glyph silently, so the mapping
  // goes through `ENTITY_SPEC_BY_PREFIX` — the same frozen table the directory rows use
  // — and falls back to `reference` only for an id outside that set.
  const current = options.find((option) => option.value === value) || null
  const prefix = String(value || '').split('_')[0]
  const kind = typeof ENTITY_SPEC_BY_PREFIX === 'object' && ENTITY_SPEC_BY_PREFIX
    ? ENTITY_SPEC_BY_PREFIX[prefix]
    : null
  const glyph = kind && ICON_PATHS[kind] ? kind : 'reference'
  const name = current ? stripLabelGloss(current.label) : (value || '')
  // One chip, as the mockups draw it: kind glyph + Chinese name + a clear glyph. The
  // chip used to print the stored id in monospace beside the name; it no longer does,
  // because the writer reads this panel and `char_chen_xu` is not a word they type. The
  // id still travels on `data-dn-entity-value`, and the input beside the name stays as
  // the free-entry control — it offers the candidate datalist and writes back whatever
  // the writer types, so a mistyped or since-removed reference can still be corrected
  // without clearing the chip first. It draws the raw text only while that text resolves
  // to no known entity, which is what keeps a resolved identifier off the screen without
  // breaking the typing of one that is still being entered.
  return h('div', {
    className: 'dn-entity-chip',
    'data-dn-entity-value': value,
  },
    // Frame 16 colours the glyph by the kind it points at: "an indigo circle glyph" for
    // a person and "an emerald map-pin glyph" for a place. The class carries the kind so
    // the stylesheet owns the colour, which keeps it themeable.
    h('span', {
      className: 'dn-entity-chip-glyph' + (kind ? ` is-${kind}` : ''),
      'data-dn-chip-kind': kind || 'reference',
      'aria-hidden': 'true',
    }, h(Icon, { name: glyph, size: 13 })),
    h('span', { className: 'dn-entity-chip-name' }, name),
    h('input', {
      className: 'dn-entity-chip-id dn-mono',
      type: 'text',
      list: listId,
      // The text is the stored value only while it resolves to nothing: a partial id
      // being typed must keep its characters (a fixed `''` made every keystroke replace
      // the field, so a multi-character id could never be entered), while a reference
      // that DOES resolve prints its Chinese name and hides the identifier entirely.
      value: current ? '' : String(value || ''),
      placeholder: '更换',
      // `size` only keeps the intrinsic width from dominating the row before the
      // stylesheet's fixed width applies; `.dn-entity-chip-id` is what sizes it.
      size: 4,
      'aria-label': `${label}编号`,
      onChange: (event) => onChange(event.target.value),
    }),
    removable
      ? h('button', {
        type: 'button',
        className: 'dn-entity-chip-clear',
        'data-dn-entity-clear': 'true',
        title: '清除',
        'aria-label': `清除${label}`,
        onClick: () => onChange(''),
      }, '×')
      : null,
  )
}

function EntityChipField({ label, value, onChange, options, listId }) {
  return h('div', { className: 'dn-entity-chip-field', 'data-dn-entity-select': label },
    value
      ? h(EntityChip, { value, label, options, listId, onChange })
      : h('input', {
        className: 'dn-input dn-entity-input',
        type: 'text',
        list: listId,
        value: '',
        placeholder: '搜索或输入实体编号',
        'aria-label': label,
        onChange: (event) => onChange(event.target.value),
      }),
    h('datalist', { id: listId },
      options.map((option) => h('option', { key: option.value, value: option.value }, option.label))),
  )
}

/**
 * A list of entity references drawn as chips (frame 20's 修习者 field).
 *
 * The mockups ask for "a 修习者 list of two entity chips each with an indigo circle
 * glyph, a Chinese character name ... closed by a dashed add row"; the monospace id
 * they also draw is not printed (see `EntityChip`). Unlike `entity_select_multi`,
 * which offers every entity in the work as a
 * toggle, this renders only the ids the record actually holds — a list field whose
 * value is consumed as an id set elsewhere (the reverse 修习者 lookup) must not be
 * editable as free text, or a single mistyped character silently breaks the lookup.
 *
 * @param {{label: string, values: Array<string>, onChange: Function, options: Array,
 *   listId: string, addLabel: string}} props - `options` are `{value, label}`.
 * @returns {object} React element.
 */
function EntityChipList({ label, values, onChange, options, listId, addLabel = '新增引用' }) {
  const rows = Array.isArray(values) ? values : []
  const writeAt = (index, next) => {
    const copy = rows.slice()
    copy[index] = next
    onChange(copy)
  }
  return h('div', { className: 'dn-entity-chip-list', 'data-dn-entity-chip-list': label },
    rows.map((value, index) => h(EntityChip, {
      key: index,
      value,
      label,
      options,
      listId,
      onChange: (next) => writeAt(index, next),
    })),
    h('button', {
      type: 'button',
      className: 'dn-btn is-dashed',
      'data-dn-entity-chip-add': 'true',
      onClick: () => onChange([...rows, '']),
    }, `+ ${addLabel}`),
    h('datalist', { id: listId },
      options.map((option) => h('option', { key: option.value, value: option.value }, option.label))),
  )
}

/**
 * A labelled select bound to a value.
 * Appends unknown current value as an extra option to avoid display distortion.
 * @param {{label: string, value: string, onChange: Function, options: Array,
 *   grow?: boolean}} props - select inputs; options are `{value, label}`.
 * @returns {object} React element.
 */
function SelectField({ label, value, onChange, options, grow = false }) {
  const hasMatch = options.some((option) => option.value === value)
  const effectiveOptions = hasMatch || value === undefined || value === null || value === ''
    ? options
    : [...options, { value, label: `${value}（当前）` }]
  return h('select', {
    className: 'dn-field',
    style: { marginTop: 0, flex: grow ? '1 1 160px' : '0 1 150px' },
    value: value ?? '',
    'aria-label': label,
    onChange: (event) => onChange(event.target.value),
  }, effectiveOptions.map((option) => h('option', { key: option.value, value: option.value }, option.label)))
}

// ── Modal / Progress / Tree / Table ─────────────────────────────────────────
// The four primitives the design mockups ask for that the workbench had no
// carrier for (B6). They follow the same rule as every other colour
// in the workbench: host theme aliases only, never a literal hex.

/** Everything a modal is allowed to move focus to, in DOM order. */
const DN_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/**
 * Collect the focusable descendants of one element, in DOM order.
 *
 * The modal traps Tab inside itself, so it needs this list at keydown time
 * rather than at mount: a dialog whose body swaps a text field for a button must
 * trap against the fields that exist now.
 *
 * @param {object|null} root - the dialog element.
 * @returns {object[]} focusable elements (empty when the DOM is unavailable).
 */
function modalFocusables(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return []
  return Array.from(root.querySelectorAll(DN_FOCUSABLE_SELECTOR))
    // `tabIndex === -1` is filtered in JS, not only in the selector: the selector
    // is a comma union, so `button:not([disabled])` still matches a
    // `<button tabindex="-1">`, and no clause can subtract it. Native controls
    // report `tabIndex` 0 unless explicitly opted out, so this check is what
    // actually keeps programmatically-focusable controls out of the ring
    // (blind review, P0/P1 seat, item 5).
    .filter((element) => element && element.disabled !== true && element.hidden !== true && element.tabIndex !== -1)
}

/**
 * Where Tab inside an open dialog must send focus, or `null` to leave the
 * browser's own default alone.
 *
 * This is the trap's whole decision, extracted so it can be driven directly
 * instead of only through a rendered dialog (blind review, P0/P1 seat, item 4:
 * the previous test named the wrap "both directions" but never exercised it).
 *
 * The ring is `focusables` in DOM order. Two positions count as "outside" it and
 * must therefore wrap: anything not contained by the dialog, and the dialog
 * container itself. The container needs naming because it is the mount-time focus
 * target (`dialog.tabIndex = -1; dialog.focus()`) and `dialog.contains(dialog)` is
 * true, so containment alone can never report it as outside.
 *
 * @param {{focusables: object[], dialog: object, active: object|null, shiftKey: boolean}} input
 * @returns {object|null} the element to focus, or null to leave the default alone.
 */
function modalTabWrapTarget(input) {
  const focusables = input && Array.isArray(input.focusables) ? input.focusables : []
  if (focusables.length === 0) return null
  const dialog = input.dialog
  const active = input.active
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  const contained = Boolean(dialog && typeof dialog.contains === 'function' && dialog.contains(active))
  const outside = active === dialog || !contained
  if (input.shiftKey) return (active === first || outside) ? last : null
  return (active === last || outside) ? first : null
}

/**
 * A modal dialog.
 *
 * Three behaviours are load-bearing rather than cosmetic:
 *
 * 1. **Escape is consumed in the capture phase and does not bubble.** The canvas
 *    already gives Escape three meanings (cancel a drag, close the drawer, exit a
 *    probe) through a `window` bubble listener. A dialog that let the key through
 *    would close the probe behind itself on the same press.
 * 2. **Focus enters the dialog and stays there.** Without the trap, Tab walks out
 *    into the page behind the scrim, which is still fully rendered.
 * 3. **Focus is restored to whatever opened it**, so closing a dialog does not
 *    dump the writer at the top of the document.
 *
 * @param {{title: string, onClose: Function, children?: object, actions?: object,
 *   width?: number, label?: string, closeOnBackdrop?: boolean}} props
 * @returns {object} React element.
 */
function Modal({ title, onClose, children, actions = null, width = 520, label, closeOnBackdrop = true }) {
  const dialogRef = React.useRef(null)
  const restoreRef = React.useRef(null)
  const onCloseRef = React.useRef(onClose)
  onCloseRef.current = onClose

  React.useEffect(() => {
    if (typeof document === 'undefined') return undefined
    restoreRef.current = document.activeElement || null
    const dialog = dialogRef.current
    // Focus the dialog itself rather than its first control: a destructive
    // confirmation must not open with the delete button already armed under the
    // writer's next keypress.
    if (dialog && typeof dialog.focus === 'function') {
      if (dialog.tabIndex === undefined || dialog.tabIndex < 0) dialog.tabIndex = -1
      dialog.focus()
    }
    return () => {
      const restore = restoreRef.current
      if (restore && typeof restore.focus === 'function' && restore.isConnected !== false) restore.focus()
    }
  }, [])

  React.useEffect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        // Capture phase: stop the event before any bubble listener on `window`
        // can read it, so the canvas probe survives the dialog's dismissal.
        if (typeof event.stopPropagation === 'function') event.stopPropagation()
        if (typeof event.preventDefault === 'function') event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const dialog = dialogRef.current
      const focusables = modalFocusables(dialog)
      if (focusables.length === 0) {
        if (typeof event.preventDefault === 'function') event.preventDefault()
        return
      }
      const target = modalTabWrapTarget({
        focusables,
        dialog,
        active: typeof document.activeElement === 'undefined' ? null : document.activeElement,
        shiftKey: Boolean(event.shiftKey),
      })
      if (!target) return
      if (typeof event.preventDefault === 'function') event.preventDefault()
      if (typeof target.focus === 'function') target.focus()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [])

  const scrim = h('div', {
    className: 'dn-modal-scrim',
    onMouseDown: closeOnBackdrop ? (event) => { if (event.target === event.currentTarget) onCloseRef.current() } : undefined,
  })

  return h('div', { className: 'dn-modal-layer' },
    scrim,
    h('div', {
      className: 'dn-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': label || title,
      ref: dialogRef,
      style: { width: typeof width === 'number' ? width + 'px' : width },
    },
      h('header', { className: 'dn-modal-head' },
        h('div', { className: 'dn-modal-title' }, title),
        h('button', {
          type: 'button',
          className: 'dn-modal-close',
          'aria-label': '关闭',
          onClick: () => onCloseRef.current(),
        }, h(Icon, { name: 'plus', size: 14 })),
      ),
      h('div', { className: 'dn-modal-body' }, children),
      actions ? h('footer', { className: 'dn-modal-foot' }, actions) : null,
    ),
  )
}

/**
 * A linear progress bar with its count text.
 *
 * `aria-valuenow` is the whole point: a review surface reports "已审阅 7 / 12",
 * and a screen reader has to be able to read the same thing the bar draws.
 *
 * @param {{value: number, max?: number, label?: string, tone?: 'ok'|'warn'|'danger'|''}} props
 * @returns {object} React element.
 */
function Progress({ value, max = 100, label = '', tone = '' }) {
  const ceiling = Number(max) > 0 ? Number(max) : 1
  const raw = Number(value)
  const current = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), ceiling) : 0
  const percent = Math.round((current / ceiling) * 1000) / 10
  return h('div', { className: 'dn-progress' },
    label ? h('div', { className: 'dn-progress-label' }, label) : null,
    h('div', {
      className: 'dn-progress-track',
      role: 'progressbar',
      'aria-valuenow': current,
      'aria-valuemin': 0,
      'aria-valuemax': ceiling,
      'aria-label': label || '进度',
    }, h('div', {
      className: 'dn-progress-fill' + (tone ? ' is-' + tone : ''),
      style: { width: percent + '%' },
    })),
  )
}

/**
 * Flatten tree nodes into the rows to render, honouring which are collapsed.
 *
 * A plain function rather than a component: it holds no state, and calling it
 * during the parent's render keeps the whole tree in one hook region.
 *
 * @param {Array<object>} nodes - `{id, label, tone?, children?}`.
 * @param {object} ctx - `{depth, expanded, selectedId, onSelect, renderMeta}`.
 * @returns {object[]} React elements in visual order.
 */
function treeRows(nodes, ctx) {
  const rows = []
  for (const node of nodes || []) {
    if (!node) continue
    const children = Array.isArray(node.children) ? node.children : []
    const isOpen = ctx.expanded.includes(node.id)
    const hasChildren = children.length > 0
    rows.push(h('div', {
      key: 'row:' + node.id,
      className: 'dn-tree-row'
        + (ctx.selectedId === node.id ? ' is-selected' : '')
        + (node.tone ? ' is-' + node.tone : ''),
      style: { paddingLeft: (8 + ctx.depth * 16) + 'px', '--dn-tree-depth': ctx.depth },
      role: 'treeitem',
      'aria-level': ctx.depth + 1,
      'aria-expanded': hasChildren ? isOpen : undefined,
      'aria-selected': ctx.selectedId === node.id,
      onClick: ctx.onSelect ? () => ctx.onSelect(node) : undefined,
    },
      // asks the tree for 缩进 + 折叠 + 连接线, not indentation alone. A
      // non-root row carries one decorative layer that paints its ancestor rails
      // and the elbow into this node; `--dn-tree-depth` tells the stylesheet how
      // wide that rail box is, so no per-level class or rule is needed and the
      // depth may be unbounded (locations nest up to 50 deep).
      ctx.depth > 0 ? h('span', { className: 'dn-tree-guide', 'aria-hidden': 'true' }) : null,
      hasChildren
        ? h('button', {
          type: 'button',
          className: 'dn-tree-toggle',
          'aria-label': (isOpen ? '折叠 ' : '展开 ') + (node.label || node.id),
          onClick: (event) => { event.stopPropagation(); ctx.onToggle(node.id) },
        }, h(Icon, { name: isOpen ? 'chevronDown' : 'chevronRight', size: 12 }))
        : h('span', { className: 'dn-tree-toggle is-leaf' }),
      h('span', { className: 'dn-tree-label' }, node.label || node.id),
      ctx.renderMeta ? ctx.renderMeta(node) : null,
    ))
    if (hasChildren && isOpen) {
      // Frame 15 draws "a thin teal bracket [that] spans the grandchild and its parent
      // with a tiny caption making the containment relation explicit". A node that
      // declares one gets a bracket element ahead of its children, sized to the
      // subtree it spans, so the relation is stated rather than merely implied by
      // indentation. Nodes without `bracket` are unaffected.
      if (node.bracket) {
        rows.push(h('div', {
          key: 'bracket:' + node.id,
          className: 'dn-tree-bracket',
          'data-dn-tree-bracket': node.id,
          style: { '--dn-tree-depth': ctx.depth, '--dn-tree-span': String(children.length) },
        },
          h('span', { className: 'dn-tree-bracket-rail', 'aria-hidden': 'true' }),
          h('span', { className: 'dn-tree-bracket-caption' }, node.bracket),
        ))
      }
      rows.push(...treeRows(children, { ...ctx, depth: ctx.depth + 1 }))
    }
  }
  return rows
}

/**
 * An indented, collapsible tree.
 *
 * `expandedIds` makes it controlled; omit it and the tree keeps its own state
 * seeded from `defaultExpandedIds`. Both are supported because the location tree
 * wants "everything open" while a future caller may want to own the state.
 *
 * @param {{nodes: Array<object>, expandedIds?: string[], defaultExpandedIds?: string[],
 *   onToggle?: Function, selectedId?: string|null, onSelect?: Function,
 *   ariaLabel?: string, renderMeta?: Function}} props
 * @returns {object} React element.
 */
function Tree({ nodes, expandedIds, defaultExpandedIds = [], onToggle, selectedId = null, onSelect = null, ariaLabel = '树', renderMeta = null }) {
  const controlled = Array.isArray(expandedIds)
  const [internal, setInternal] = React.useState(() => (defaultExpandedIds || []).slice())
  const expanded = controlled ? expandedIds : internal
  const toggle = (id) => {
    if (!controlled) {
      setInternal((previous) => (previous.includes(id) ? previous.filter((value) => value !== id) : previous.concat([id])))
    }
    if (typeof onToggle === 'function') onToggle(id)
  }
  return h('div', { className: 'dn-tree', role: 'tree', 'aria-label': ariaLabel },
    treeRows(nodes, { depth: 0, expanded, selectedId, onSelect, onToggle: toggle, renderMeta }),
  )
}

/**
 * Every node id in a tree, depth-first — the "expand all" seed for `Tree`.
 * @param {Array<object>} nodes - tree nodes.
 * @returns {string[]} ids in document order.
 */
function allTreeIds(nodes) {
  const ids = []
  const walk = (list) => {
    for (const node of list || []) {
      if (!node) continue
      ids.push(node.id)
      walk(node.children)
    }
  }
  walk(nodes)
  return ids
}

/**
 * A column-defined table.
 *
 * `columns[].render(value, row)` overrides the default text cell, which is what
 * lets the belonging-chain table put a badge in one column without the primitive
 * knowing anything about badges.
 *
 * `separator` draws a small glyph between adjacent body cells — frame 15's
 * belonging chain reads left to right as a sequence, and a chevron is what states
 * that. It is drawn between cells rather than after every cell so the row does not
 * end on a dangling arrow, and it is decorative: the header stays unseparated and
 * the glyph is hidden from assistive technology.
 *
 * A column's `width` pins it out of the equal share — the 序号 column of a
 * structured-events table holds one digit and has no business owning half the row.
 *
 * @param {{columns: Array<{key: string, label: string, align?: string, mono?: boolean,
 *   width?: string, render?: Function}>, rows: Array<object>, ariaLabel?: string,
 *   empty?: string, separator?: string}} props
 * @returns {object} React element.
 */
function Table({ columns, rows, ariaLabel = '表格', empty = '暂无数据', separator = null }) {
  const list = Array.isArray(rows) ? rows : []
  // A column is an equal share of the row unless it names a width. That default is
  // what makes a two-column table hand half the row to a 序号 holding one digit, so a
  // column whose content is bounded sets `width` and opts out of the share.
  const cellStyle = (column) => (column.width ? { flex: 'none', width: column.width } : undefined)
  const bodyCells = (row) => columns.flatMap((column, index) => {
    const cell = h('div', {
      key: column.key,
      className: 'dn-table-cell' + (column.align ? ' is-' + column.align : '') + (column.mono ? ' is-mono' : ''),
      style: cellStyle(column),
      role: 'cell',
    }, column.render ? column.render(row[column.key], row) : (row[column.key] ?? '—'))
    if (!separator || index === columns.length - 1) return [cell]
    return [cell, h('span', {
      key: column.key + ':sep',
      className: 'dn-table-sep',
      'aria-hidden': 'true',
    }, separator)]
  })
  return h('div', { className: 'dn-table', role: 'table', 'aria-label': ariaLabel },
    h('div', { className: 'dn-table-head', role: 'row' },
      columns.map((column) => h('div', {
        key: column.key,
        className: 'dn-table-cell is-head' + (column.align ? ' is-' + column.align : ''),
        style: cellStyle(column),
        role: 'columnheader',
      }, column.label)),
    ),
    list.length === 0
      ? h('div', { className: 'dn-table-empty' }, empty)
      : list.map((row, index) => h('div', {
        key: row.id || index,
        className: 'dn-table-row',
        role: 'row',
      }, bodyCells(row))),
  )
}

