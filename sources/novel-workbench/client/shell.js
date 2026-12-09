// Novel Workbench workbench V2 — shell chrome: top bar, left navigation, status line.
// These components render the workbench frame only; every stage's content lives
// under views/ and receives its data from the root component.

/**
 * The single workbench top bar: the navigation chain, live status, and pane controls.
 *
 * The chain IS the navigation now that the left 工作区导航 column is gone. It is a
 * hierarchy rather than a list of equals, so it is separated by '›' and read from
 * the left: 作品库 › 作品 › 阶段 › 文件. Every ancestor is a control and the last
 * crumb is the page the writer is already on, which is why it is stated rather than
 * offered.
 *
 * @param {{project: object|null, stageLabelText: string, fileLabel: string, status: object|null,
 *   chatCollapsed: boolean, canToggleChat: boolean, onToggleChat: Function,
 *   onCollapse: Function, onOpenLibrary: Function, onOpenOverview: Function,
 *   onOpenStage?: Function}} props - top bar inputs.
 * @returns {object} React element.
 */
function crumbSeparator(key) {
  return h('span', {
    key,
    className: 'w-3 h-3 text-muted flex-none flex items-center justify-center',
    'data-dn-crumb-sep': 'true',
    'aria-hidden': 'true',
  }, h(Icon, { name: 'chevronRight', size: 12 }))
}

function WorkbenchTopBar({ project, stageLabelText, fileLabel, status, chatCollapsed, canToggleChat, onToggleChat, onCollapse, onOpenLibrary, onOpenOverview, onOpenStage, back, mobile, extraActions = null }) {
  // Frame 01 draws the capsule with a leading dot and a short label, and band 3
  // specs the resting text as 已就绪. The capsule used to disappear whenever no
  // stage had reported anything, which left the top bar's right cluster looking
  // like it had lost a control; the idle wording is a statement about the
  // workbench being mounted and readable, not a claim about a save.
  const statusLabel = status && status.label ? status.label : '已就绪'
  const statusTone = status && status.tone ? status.tone : 'ok'

  // Without a work the chain is the gallery alone: naming a work the writer has not
  // opened would be misleading.
  // Frame 02 writes the chain as spans in a `space-x-1.5 text-xs text-secondary` nav:
  // an ancestor is `hover:text-primary cursor-pointer transition-colors` and the page
  // the writer is on is `text-primary font-medium`.
  // The frame draws every crumb as a span, so a crumb that has to be a control (the
  // ancestors, and 作品库 when it is the only one) sheds the UA button face first.
  // `truncate` is what keeps a deep chain from wrapping the bar into two lines at
  // mobile width. Without it every crumb is `white-space: normal`, and the longest
  // chain renders 53px of content into a 48px bar, where `.dn-root`'s
  // `overflow: hidden` clips it silently.
  const CRUMB_BTN = 'appearance-none bg-transparent border-0 p-0 m-0 text-xs truncate '
    + 'cursor-pointer transition-colors'
  const CRUMB = CRUMB_BTN + ' text-secondary hover:text-primary'
  // The crumb the writer is on is drawn as a span, not a button, so it does not
  // inherit CRUMB_BTN and needs the same treatment on its own.
  const CRUMB_CURRENT = 'text-primary font-medium truncate'
  const CRUMB_CURRENT_BTN = CRUMB_BTN + ' ' + CRUMB_CURRENT
  const crumbs = [h('button', {
    key: 'library',
    type: 'button',
    className: project ? CRUMB : CRUMB_CURRENT_BTN,
    'data-dn-crumb': 'library',
    onClick: onOpenLibrary,
    title: '返回作品库',
  }, '作品库')]

  if (project) {
    crumbs.push(crumbSeparator('sep-1'))
    // The work's own name opens its overview: that page is the work's front page,
    // and it is the one route every other stage can return to.
    crumbs.push(h('button', {
      key: 'project',
      type: 'button',
      className: CRUMB,
      'data-dn-crumb': 'project',
      onClick: onOpenOverview,
      title: '打开作品总览',
    }, project.title))
    crumbs.push(crumbSeparator('sep-2'))
    if (fileLabel) {
      // A file is one layer below its stage, so the stage names where the writer is
      // and the file names which document, and only the file is the page itself.
      //
      // The stage crumb is a control, not a label: opening a chapter used to be a
      // one-way trip, because the only route back to the list was the left
      // navigation and the chapter row had already moved the writer off 卷与章. The
      // ancestor that owns the list has to be clickable or the list is unreachable.
      crumbs.push(h('button', {
        key: 'stage',
        type: 'button',
        className: CRUMB,
        'data-dn-crumb': 'stage',
        onClick: () => { if (onOpenStage) onOpenStage() },
        title: '返回' + stageLabelText,
      }, stageLabelText))
      crumbs.push(crumbSeparator('sep-3'))
      crumbs.push(h('span', { key: 'file', className: CRUMB_CURRENT, 'data-dn-crumb': 'file', 'aria-current': 'page' }, fileLabel))
    } else {
      crumbs.push(h('span', { key: 'stage', className: CRUMB_CURRENT, 'data-dn-crumb': 'stage-current', 'aria-current': 'page' }, stageLabelText))
    }
  }

  // The mobile form has room for roughly one character per level — the back control
  // beside the chain is what navigates — so the bar names the page the writer is on
  // and nothing else. The last crumb is that page by construction, so collapsing to
  // it cannot drift from what the desktop chain names.
  const chain = mobile ? crumbs.slice(-1) : crumbs

  // Frame 02's capsule is one shape; the workbench keeps three tones on it, so the
  // tone swaps the colour triple and nothing else.
  const CAPSULE_TONE = {
    ok: 'bg-teal-glow border-teal/30 text-teal',
    warn: 'bg-amber-500/10 border-amber-500/30 text-amber-500',
    error: 'bg-red-500/10 border-red-500/30 text-red-500',
  }
  const ICON_BTN = 'p-1.5 border border-border hover:border-slate-600 rounded bg-raised '
    + 'text-secondary hover:text-primary transition-colors'

  return h('header', { className: 'h-12 border-b border-border bg-panel flex-none flex items-center justify-between px-4 z-50' },
    h('div', { className: 'flex items-center space-x-3 min-w-0 flex-1' },
      // The identity mark's slot carries the way back. At mobile width the chain
      // truncates, so the writer can tell there are ancestors above without always
      // being able to read them; navigation must not depend on reading the chain.
      // The gallery is the root, so there the mark states who this is instead.
      back
        ? h('button', {
          type: 'button',
          className: 'w-6 h-6 border border-border rounded flex items-center justify-center '
            + 'text-secondary hover:text-primary hover:border-slate-600 transition-colors flex-none',
          'data-dn-back': 'true',
          'aria-label': back.label,
          title: back.label,
          onClick: back.onClick,
        }, h(Icon, { name: 'back', size: 14 }))
        : h('div', {
          className: 'w-6 h-6 border border-border rounded flex items-center justify-center '
            + 'font-bold text-xs text-primary font-mono bg-raised flex-none',
          'aria-hidden': 'true',
        }, 'DN'),
      // The design separates the identity mark from the chain with a hairline, so the
      // bar reads as identity | location | state | controls rather than one run.
      h('div', { className: 'h-4 w-[1px] bg-border', 'aria-hidden': 'true' }),
      h('nav', { className: 'flex items-center space-x-1.5 text-xs text-secondary min-w-0', 'aria-label': '当前位置' }, chain),
    ),
    h('div', { className: 'flex items-center space-x-3' },
      extraActions,
      h('div', {
        className: 'flex items-center space-x-1.5 px-2.5 py-1 border rounded-full text-xs font-medium '
          + (CAPSULE_TONE[statusTone] || CAPSULE_TONE.ok),
      },
        h('span', { className: 'w-1.5 h-1.5 rounded-full bg-current', 'aria-hidden': 'true' }),
        h('span', null, statusLabel),
      ),
      // On the mobile form the two panes never share the screen, so "收起对话列"
      // has nothing to collapse — the workbench already owns the whole column and
      // the chat is not beside it. The control that returns to the conversation is
      // the collapse button below, and the way back in is the composer entry, so
      // this toggle is drawn only where a split actually exists.
      canToggleChat && !mobile
        ? h('button', {
          type: 'button',
          className: ICON_BTN,
          onClick: onToggleChat,
          'aria-label': chatCollapsed ? '展开对话列' : '收起对话列',
          title: chatCollapsed ? '展开对话列' : '收起对话列（把宽度让给工作台）',
        }, h(Icon, { name: 'chat', size: 14 }))
        : null,
      typeof onCollapse === 'function'
        ? h('button', {
          type: 'button',
          className: ICON_BTN,
          onClick: onCollapse,
          'aria-label': '收起 网文创作工作台',
          title: '收起工作台，返回 Orca 默认界面',
        }, h(Icon, { name: 'collapse', size: 14 }))
        : null,
    ),
  )
}


/**
 * The bottom status line; the caller renders it only when there is real state.
 *
 * Frame 01 band 3 draws this as ONE left-aligned monospace run led by a state
 * dot and joined by interpuncts — 已加载 · 12 章 · 34 200 字. It used to spread
 * the items across the full width by giving the last one `margin-left: auto`,
 * which broke the run apart and left the separator semantics to the reader.
 *
 * @param {{items: Array}} props - status inputs; items are strings.
 * @returns {object} React element.
 */
function WorkbenchStatus({ items }) {
  const list = Array.isArray(items) ? items.filter(Boolean) : []
  const parts = []
  list.forEach((item, index) => {
    if (index > 0) parts.push(h('span', { key: 'sep-' + index, className: 'text-border' }, '·'))
    parts.push(h('span', { key: String(item) + index }, item))
  })
  return h('footer', { className: 'flex items-center space-x-2 px-4 py-2 text-[11px] text-muted font-mono border-t border-border bg-panel' },
    h('span', { className: 'w-1.5 h-1.5 rounded-full bg-teal', 'aria-hidden': 'true' }),
    parts,
  )
}
