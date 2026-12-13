// Keyed local DOM patching for the board's card lists. Instead of re-parsing the whole board on every
// push (`columns.innerHTML = …`), a lane keeps its `<section>`/`<div class="tf-column__body">`/list
// nodes forever and only the individual `<article>` cards whose HTML actually changed are replaced.
// Unchanged cards keep their DOM identity, so a scrolled column never jumps, a decoded avatar `<img>`
// is never re-decoded, and hover/focus/drag state survives an update.
//
// The module is deliberately tiny and DOM-agnostic (it only uses `insertBefore`/`replaceChild`/
// `removeChild`/`children`/`getAttribute`/`setAttribute`), so it runs unchanged against a real
// document and against a hand-rolled mock in the unit tests.

export type KeyedItem = { key: string; html: string }

export type PatchStats = { created: number; updated: number; removed: number; moved: number }

/** The attribute each keyed node carries so the patcher can find it across renders. */
export const KEY_ATTR = 'data-card-id'

/** The HTML string each node was last created from, so an unchanged card is not rebuilt. */
const lastHtml = new WeakMap<object, string>()

/** Build one detached node from an HTML string (its top-level element). */
export type NodeFactory = (html: string) => HTMLElement

/**
 * Reconcile `parent`'s keyed children (identified by `KEY_ATTR`) to `items`, in order, reusing every
 * node whose HTML is unchanged. Cards that disappeared are removed; reordered cards are moved with
 * `insertBefore`; only a card whose HTML string changed is replaced. Non-keyed siblings (none today)
 * are left untouched.
 */
export function patchKeyedList(
  parent: HTMLElement,
  items: readonly KeyedItem[],
  create: NodeFactory,
): PatchStats {
  const stats: PatchStats = { created: 0, updated: 0, removed: 0, moved: 0 }
  const existing = new Map<string, HTMLElement>()
  for (const child of Array.from(parent.children) as HTMLElement[]) {
    const key = child.getAttribute(KEY_ATTR)
    if (key && !existing.has(key)) existing.set(key, child)
  }

  const desired: HTMLElement[] = []
  for (const item of items) {
    const current = existing.get(item.key)
    if (!current) {
      const node = create(item.html)
      node.setAttribute(KEY_ATTR, item.key)
      lastHtml.set(node, item.html)
      desired.push(node)
      stats.created += 1
      continue
    }
    if (lastHtml.get(current) !== item.html) {
      const node = create(item.html)
      node.setAttribute(KEY_ATTR, item.key)
      lastHtml.set(node, item.html)
      parent.replaceChild(node, current)
      desired.push(node)
      stats.updated += 1
      continue
    }
    desired.push(current)
  }

  // Ordered placement: walk the desired nodes against the live child sequence and insertBefore the
  // ones that are out of position (a detached new node, or a moved existing one).
  let cursor: Node | null = parent.firstChild
  for (const node of desired) {
    if (node === cursor) {
      cursor = cursor.nextSibling
      continue
    }
    const before = cursor
    if (node.parentNode === parent) stats.moved += 1
    parent.insertBefore(node, before)
  }

  // Drop every keyed child that is not wanted any more (including a replaced stale node).
  const keep = new Set(desired)
  for (const child of Array.from(parent.children) as HTMLElement[]) {
    if (child.getAttribute(KEY_ATTR) && !keep.has(child)) {
      parent.removeChild(child)
      stats.removed += 1
    }
  }

  return stats
}
