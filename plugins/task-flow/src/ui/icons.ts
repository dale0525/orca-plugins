// Inline SVG icon set. The Stitch design draws Material Symbols, which are a web font from a CDN;
// a plugin frame has no network and no font loading, so each glyph is inlined at the same optical
// size (14–20px) and inherits `currentColor` exactly as the design's font icons do.

export type IconName =
  | 'kanban'
  | 'search'
  | 'refresh'
  | 'settings'
  | 'chevron-down'
  | 'chevron-right'
  | 'warning'
  | 'arrow-right'
  | 'tree'
  | 'close'
  | 'folder'
  | 'check-circle'
  | 'check'
  | 'move-in'
  | 'robot'
  | 'plus'
  | 'edit'
  | 'trash'
  | 'terminal'
  | 'play'
  | 'external-link'
  | 'unfold-less'
  | 'github'
  | 'copy'

const PATHS: Record<IconName, string> = {
  kanban:
    '<rect x="3" y="4" width="5" height="16" rx="1.2"/><rect x="9.5" y="4" width="5" height="10" rx="1.2"/><rect x="16" y="4" width="5" height="13" rx="1.2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l4.5 4.5"/>',
  refresh:
    '<path d="M19.5 12a7.5 7.5 0 1 1-2.6-5.7"/><path d="M20 4.5V9h-4.5"/>',
  settings:
    '<circle cx="12" cy="12" r="3.2"/><path d="M19.3 14.2a7.7 7.7 0 0 0 0-4.4l1.8-1.4-1.9-3.2-2.2.9a7.6 7.6 0 0 0-3.8-2.2L12.8 1.7h-3.6L8.8 3.9A7.6 7.6 0 0 0 5 6.1l-2.2-.9-1.9 3.2 1.8 1.4a7.7 7.7 0 0 0 0 4.4l-1.8 1.4 1.9 3.2 2.2-.9a7.6 7.6 0 0 0 3.8 2.2l.4 2.2h3.6l.4-2.2a7.6 7.6 0 0 0 3.8-2.2l2.2.9 1.9-3.2z"/>',
  'chevron-down': '<path d="M6 9.5l6 6 6-6"/>',
  'chevron-right': '<path d="M9.5 6l6 6-6 6"/>',
  warning: '<path d="M12 3.2 2.6 20h18.8L12 3.2z"/><path d="M12 9.6v4.6"/><path d="M12 17h.01"/>',
  'arrow-right': '<path d="M4 12h15"/><path d="M13.5 6.5 19.5 12l-6 5.5"/>',
  tree: '<rect x="9" y="2.8" width="6" height="4.4" rx="1.2"/><rect x="2.6" y="16.8" width="6" height="4.4" rx="1.2"/><rect x="15.4" y="16.8" width="6" height="4.4" rx="1.2"/><path d="M12 7.2v4.6"/><path d="M5.6 16.8v-2.4a1.6 1.6 0 0 1 1.6-1.6h9.6a1.6 1.6 0 0 1 1.6 1.6v2.4"/>',
  close: '<path d="M6 6l12 12"/><path d="M18 6 6 18"/>',
  folder:
    '<path d="M3 8.2V6.4A1.4 1.4 0 0 1 4.4 5h4.2l1.8 2.2h9.2A1.4 1.4 0 0 1 21 8.6v9A1.4 1.4 0 0 1 19.6 19H4.4A1.4 1.4 0 0 1 3 17.6z"/>',
  'check-circle': '<circle cx="12" cy="12" r="8.6"/><path d="M8.4 12.2l2.6 2.6 4.8-5.2"/>',
  check: '<path d="M4.8 12.6l4.6 4.6 9.8-10.4"/>',
  'move-in': '<path d="M3.6 13.6v4.6a1.8 1.8 0 0 0 1.8 1.8h13.2a1.8 1.8 0 0 0 1.8-1.8v-4.6"/><path d="M12 3.6v9.8"/><path d="M8.4 9.8 12 13.4l3.6-3.6"/>',
  robot:
    '<rect x="3.6" y="7.4" width="16.8" height="11.4" rx="2.6"/><path d="M12 7.4V4.2"/><circle cx="12" cy="3.2" r="1.2"/><path d="M8.6 12v1.8"/><path d="M15.4 12v1.8"/><path d="M1.6 11.4v3.6"/><path d="M22.4 11.4v3.6"/>',
  plus: '<path d="M12 5.4v13.2"/><path d="M5.4 12h13.2"/>',
  edit:
    '<path d="M4 20h4.2l10.4-10.4a2 2 0 0 0 0-2.8l-1.4-1.4a2 2 0 0 0-2.8 0L4 15.8z"/><path d="M13.6 6.4l4 4"/>',
  trash:
    '<path d="M4 7h16"/><path d="M9.5 7V5.4A1.4 1.4 0 0 1 10.9 4h2.2a1.4 1.4 0 0 1 1.4 1.4V7"/><path d="M6.4 7l.8 12.1A1.6 1.6 0 0 0 8.8 20.6h6.4a1.6 1.6 0 0 0 1.6-1.5L17.6 7"/><path d="M10 11v5.6"/><path d="M14 11v5.6"/>',
  terminal:
    '<rect x="3" y="4.2" width="18" height="15.6" rx="2"/><path d="M7.2 9.2l3 2.8-3 2.8"/><path d="M12.6 15h4.2"/>',
  play: '<path d="M7.5 5.2 18.5 12 7.5 18.8z"/>',
  'external-link':
    '<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18.5 14v4.6A1.4 1.4 0 0 1 17.1 20H5.4A1.4 1.4 0 0 1 4 18.6V6.9A1.4 1.4 0 0 1 5.4 5.5H10"/>',
  'unfold-less':
    '<path d="M8 8.5 12 4.5l4 4"/><path d="M8 15.5 12 19.5l4-4"/>',
  github:
    '<path d="M12 2.2a9.8 9.8 0 0 0-3.1 19.1c.5.1.7-.2.7-.5v-1.8c-2.7.6-3.3-.7-3.5-1.3-.1-.3-.6-1.3-1.1-1.5-.4-.2-.9-.7 0-.7.8 0 1.4.8 1.6 1.1.9 1.6 2.5 1.1 3.1.9.1-.7.4-1.1.7-1.4-2.4-.3-4.9-1.2-4.9-5.3 0-1.2.4-2.1 1.1-2.9-.1-.3-.5-1.4.1-2.9 0 0 .9-.3 3 1.1a8.3 8.3 0 0 1 4.4 0c2.1-1.4 3-1.1 3-1.1.6 1.5.2 2.6.1 2.9.7.8 1.1 1.7 1.1 2.9 0 4.1-2.5 5-4.9 5.3.4.3.7 1 .7 2v2.9c0 .3.2.6.7.5A9.8 9.8 0 0 0 12 2.2z"/>',
  copy:
    '<rect x="8.5" y="8.5" width="11" height="11" rx="1.8"/><path d="M15.5 8.5V6.3a1.8 1.8 0 0 0-1.8-1.8H5.8A1.8 1.8 0 0 0 4 6.3v7.9a1.8 1.8 0 0 0 1.8 1.8h2.7"/>',
}

const FILLED: ReadonlySet<IconName> = new Set<IconName>(['warning'])

/** One inline SVG, sized in CSS pixels and coloured by `currentColor`. */
export function icon(name: IconName, size = 16, extraClass = ''): string {
  const filled = FILLED.has(name)
  return (
    `<svg class="tf-icon${extraClass ? ` ${extraClass}` : ''}" viewBox="0 0 24 24" width="${size}" height="${size}" ` +
    `aria-hidden="true" focusable="false" fill="${filled ? 'currentColor' : 'none'}" ` +
    `stroke="${filled ? 'none' : 'currentColor'}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">` +
    PATHS[name] +
    '</svg>'
  )
}
