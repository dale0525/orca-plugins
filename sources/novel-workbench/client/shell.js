// Novel Workbench workbench V2 — shell chrome: top bar and status line.
// These components render the workbench frame only; every stage's content lives
// under views/ and receives its data from the root component.

/**
 * The single workbench top bar: the navigation chain, live status, and pane controls.
 *
 * Frame 01/02/03/04/05/06 draw the same 40px bar: a book glyph (or a way back),
 * a hairline, the breadcrumb chain read left to right, then a status pill and the
 * collapse control at the right. The bar is deliberately thin — it is chrome
 * around the workbench, not a second header — so it states location and state and
 * gets out of the way.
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
    className: 'text-ink-3 flex-none flex items-center justify-center',
    'data-dn-crumb-sep': 'true',
    'aria-hidden': 'true',
  }, h(Icon, { name: 'chevronRight', size: 12 }))
}

function WorkbenchTopBar({ project, stageLabelText, fileLabel, status, chatCollapsed, canToggleChat, onToggleChat, onCollapse, onOpenLibrary, onOpenOverview, onOpenStage, back, mobile, extraActions = null }) {
  // The capsule always states something: the idle wording is a statement that the
  // workbench is mounted and readable, not a claim about a save.
  const statusLabel = status && status.label ? status.label : '已就绪'
  const statusTone = status && status.tone ? status.tone : 'ok'

  // Frame 02's chain: an ancestor is `text-on-surface-variant hover:text-on-surface`
  // and the page the writer is on is `text-on-surface font-medium`. The frame draws
  // every crumb as a span, so a crumb that has to be a control sheds the UA button
  // face first. `truncate` is what keeps a deep chain from wrapping the bar into two
  // lines at mobile width.
  const CRUMB_BTN = 'appearance-none bg-transparent border-0 p-0 m-0 text-label-md font-label-md truncate '
    + 'cursor-pointer transition-colors'
  const CRUMB = CRUMB_BTN + ' text-ink-2 hover:text-ink'
  const CRUMB_CURRENT = 'text-label-md font-label-md text-ink font-medium truncate'
  const CRUMB_CURRENT_BTN = CRUMB_BTN + ' text-ink font-medium'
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
      // A file is one layer below its stage, so the stage is a control that returns
      // to the list it owns, and the file is the page the writer is on.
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

  // The mobile form has room for roughly one character per level, so the bar names
  // the page the writer is on and nothing else; the back control beside it navigates.
  const chain = mobile ? crumbs.slice(-1) : crumbs

  // Frame 02's capsule is one shape; the workbench keeps three tones on it, so the
  // tone swaps the colour triple and nothing else.
  const CAPSULE_TONE = {
    ok: 'border-ok/25 bg-ok/10 text-ok',
    warn: 'border-warn/30 bg-warn/10 text-warn',
    danger: 'border-danger/30 bg-danger/10 text-danger',
    error: 'border-danger/30 bg-danger/10 text-danger',
  }
  const ICON_BTN = 'w-6 h-6 rounded flex items-center justify-center flex-none '
    + 'text-ink-2 hover:text-ink hover:bg-hover transition-colors'

  return h('header', { className: 'h-10 flex-none flex items-center justify-between gap-3 px-6 border-b border-line bg-raised z-50' },
    h('div', { className: 'flex items-center gap-3 min-w-0 flex-1' },
      // Frame 02 gives the identity slot to the way back whenever there is a parent
      // to return to; the gallery is the root, so there it states who this is with
      // the open-book glyph the frames draw. 导航不能依赖读面包屑,所以返回键常驻.
      back
        ? h('button', {
          type: 'button',
          className: ICON_BTN,
          'data-dn-back': 'true',
          'aria-label': back.label,
          title: back.label,
          onClick: back.onClick,
        }, h(Icon, { name: 'back', size: 16 }))
        : h('span', {
          className: 'w-6 h-6 flex items-center justify-center text-ink-2 flex-none',
          'aria-hidden': 'true',
          'data-dn-mark': 'book',
        }, h(Icon, { name: 'library', size: 17 })),
      h('span', { className: 'h-3.5 w-px bg-line flex-none', 'aria-hidden': 'true' }),
      h('nav', { className: 'flex items-center gap-1.5 min-w-0 truncate', 'aria-label': '当前位置' }, chain),
    ),
    h('div', { className: 'flex items-center gap-2.5 flex-none' },
      extraActions,
      h('span', {
        className: 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border font-label-sm text-label-sm '
          + (CAPSULE_TONE[statusTone] || CAPSULE_TONE.ok),
      },
        h('span', { className: 'w-1.5 h-1.5 rounded-full bg-current', 'aria-hidden': 'true' }),
        h('span', null, statusLabel),
      ),
      // On the mobile form the two panes never share the screen, so "收起对话列" has
      // nothing to collapse; the collapse button below is the way back to the chat.
      canToggleChat && !mobile
        ? h('button', {
          type: 'button',
          className: ICON_BTN,
          onClick: onToggleChat,
          'aria-label': chatCollapsed ? '展开对话列' : '收起对话列',
          title: chatCollapsed ? '展开对话列' : '收起对话列（把宽度让给工作台）',
        }, h(Icon, { name: 'chat', size: 15 }))
        : null,
      typeof onCollapse === 'function'
        ? h('button', {
          type: 'button',
          className: ICON_BTN,
          onClick: onCollapse,
          'aria-label': '收起 网文创作工作台',
          title: '收起工作台，返回 Orca 默认界面',
        }, h(Icon, { name: 'collapse', size: 15 }))
        : null,
    ),
  )
}


/**
 * The bottom status line; the caller renders it only when there is real state.
 *
 * Frames 01–06 draw this as ONE 28px left-aligned monospace run led by a state
 * dot and joined by interpuncts — 已加载 · 42 章 · 12.8 万字 · 已连 Orca. It is a
 * read, not a control row, so it holds nothing at the right edge; the old
 * trailing English ("Synced") was a DSH leftover with no meaning here.
 *
 * @param {{items: Array}} props - status inputs; items are strings.
 * @returns {object} React element.
 */
function WorkbenchStatus({ items }) {
  const list = Array.isArray(items) ? items.filter(Boolean) : []
  return h('footer', { className: 'h-7 flex-none flex items-center gap-2 px-6 border-t border-line bg-raised font-mono-sm text-mono-sm text-ink-2' },
    h('span', { className: 'w-1.5 h-1.5 rounded-full bg-ok flex-none', 'aria-hidden': 'true' }),
    h('span', { className: 'truncate' }, list.join(' · ')),
  )
}

/**
 * The top-bar LAN access chip: the local network link, its copy control, and the
 * friendly "no address yet" state.
 *
 * It renders nothing while LAN access is off, so the bar stays exactly as it was and
 * the chip never becomes background noise. When the server reports addresses it shows
 * the first one with a copy button (the URL itself is selectable), and a small toggle
 * reveals every address for a multi-NIC machine. When LAN access is on but no usable
 * address was found it shows a lightweight "not ready" pill whose tooltip and click
 * both explain the fix — and it never prints `0.0.0.0` or a down/virtual address,
 * because the server has already filtered those out.
 *
 * @param {{lanEnabled?: boolean, lanUrls?: string[], onStatus?: Function}} props - chip inputs.
 * @returns {object|null} the chip, or null when LAN access is off.
 */
function LanStatusChip({ lanEnabled = false, lanUrls = [], onStatus = null }) {
  const urls = Array.isArray(lanUrls) ? lanUrls.filter((url) => typeof url === 'string' && url !== '') : []
  const [expanded, setExpanded] = React.useState(false)
  if (!lanEnabled) return null
  const notify = (tone, label) => { if (typeof onStatus === 'function') onStatus({ tone, label }) }
  const copyUrl = async (url) => {
    const copied = await copyStandaloneText(url)
    if (copied) notify('ok', '已复制局域网链接：' + url)
    else notify('danger', '复制失败，请手动选择链接：' + url)
  }
  if (urls.length === 0) {
    const tip = '未检测到可用局域网地址，请检查网络连接'
    return h('button', {
      type: 'button',
      className: 'dn-lan-chip is-pending',
      'data-dn-lan-chip': 'pending',
      title: tip,
      onClick: () => notify('warn', tip),
    }, '局域网未就绪')
  }
  const primary = urls[0]
  return h('div', { className: 'dn-lan-chip', 'data-dn-lan-chip': 'ready' },
    h('span', { className: 'dn-lan-chip-label' }, '局域网'),
    h('span', { className: 'dn-lan-chip-url', title: primary, 'data-dn-lan-url': primary }, primary),
    h('button', {
      type: 'button',
      className: 'dn-lan-chip-btn',
      'data-dn-lan-copy': primary,
      title: '复制完整局域网链接',
      'aria-label': '复制局域网链接 ' + primary,
      onClick: () => copyUrl(primary),
    }, '复制'),
    urls.length > 1
      ? h('button', {
        type: 'button',
        className: 'dn-lan-chip-btn',
        'data-dn-lan-toggle': 'true',
        'aria-expanded': expanded ? 'true' : 'false',
        onClick: () => setExpanded((value) => !value),
      }, expanded ? '收起' : '更多(' + urls.length + ')')
      : null,
    expanded
      ? h('div', { className: 'dn-lan-chip-list', 'data-dn-lan-list': 'true' },
        urls.map((url) => h('div', { className: 'dn-lan-chip-row', key: url },
          h('span', { className: 'dn-lan-chip-url', title: url }, url),
          h('button', {
            type: 'button',
            className: 'dn-lan-chip-btn',
            'aria-label': '复制局域网链接 ' + url,
            onClick: () => copyUrl(url),
          }, '复制'),
        )),
      )
      : null,
  )
}
