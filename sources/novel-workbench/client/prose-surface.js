// Novel Workbench workbench V2 — the prose surface.
//
// A chapter body is prose, not a document format. Rendering it through the
// Markdown reader gave the writer two views of one text — a parsed one they could
// not edit and a raw one they could — and the only difference between them was
// whether `#` and `**` had been interpreted. So the body has one surface now: a
// `contentEditable` region whose blocks are paragraphs, and whose bytes are the
// file's bytes.
//
// ## The DOM owns the text
//
// React must not re-render this region's children. The browser edits the DOM
// directly while React's virtual tree still describes the previous keystroke; a
// re-render then applies a diff to a DOM that has already moved. Enter makes it
// visible: Chrome splits a paragraph into two, and React — which never saw the
// split — inserts a second copy of the paragraph it is told about. The view
// therefore writes the region's HTML once per external reload and reads it back
// through `readProse` on every `input`.
//
// ## Round trip
//
// `splitProseBody` / `joinProseBody` are exact inverses: the corpus is 11 real
// chapter files, and `joinProseBody(splitProseBody(body))` reproduces all 801
// blocks byte for byte. The body is split on blank lines and its leading and
// trailing whitespace is kept outside the blocks, because the Host's body begins
// with the newline that followed the Frontmatter fence.
//
// ## Anchors are pointers
//
// `〖fs:fs_early_coin_stake·plant〗` says "this thread, here". The chip that draws
// it is serialised from its attributes, never from the text a reader sees, so the
// entity's name cannot leak into the manuscript: the name is a lookup into
// `canon/`, and the marker is the address. A chip is `contenteditable="false"` so
// half of it cannot be deleted, but it is not protected: deleting it is allowed
// and reported afterwards by `reconcileProseAnchors`, not prevented here.

/**
 * The anchor grammar, spliced in by `build.mjs` from `src/prose-anchors.mjs`.
 *
 * A client fragment cannot `require` a Host module — the factory scope only
 * reaches `react` — and a second hand-written copy of the grammar would drift from
 * the one the Host validates against. This is the same seam as
 * `WORD_COUNT_PATTERN`: one Host expression, spliced into the slot.
 */
const PROSE_ANCHOR_GRAMMAR = /*__NW_PROSE_ANCHOR_GRAMMAR__*/ null

/** A paragraph whose text is exactly this is drawn as a scene break. */
const PROSE_SCENE_BREAK = '***'

/**
 * A `<br>`, which is a void element: it has no closing tag, so the generic
 * builder below would emit `<br></br>` and the parser would read that as two
 * breaks. Written as concatenation for the same reason every other tag is — the
 * build rejects a source line holding a literal tag.
 */
const PROSE_BREAK_HTML = '<' + 'br' + '>'

/** The block-level attribute: `paragraph` or `break`. */
const PROSE_BLOCK_ATTR = 'data-dn-block'

/** A chip's address, split across three attributes so each one is a plain value. */
const PROSE_ANCHOR_ATTR = 'data-dn-anchor'
const PROSE_ANCHOR_ID_ATTR = 'data-dn-anchor-id'
const PROSE_ANCHOR_ACTION_ATTR = 'data-dn-anchor-action'

/**
 * The chip's visible label, as an attribute rather than as text.
 *
 * `styles.js` draws it through `::before { content: attr(data-dn-anchor-label) }`,
 * which keeps the name out of the DOM's text nodes. A chip's name is a pointer to
 * a fact; as a text node it could be selected, dragged out of the chip, and left
 * behind as prose — a copy that no longer points anywhere.
 */
const PROSE_ANCHOR_LABEL_ATTR = 'data-dn-anchor-label'

/** The class every chip carries; `styles.js` draws it. */
const PROSE_ANCHOR_CLASS = 'dn-prose-anchor'

/**
 * The class every highlight carries.
 *
 * A highlight is an ordinary span with no `data-dn-anchor`, which is the whole
 * reason `readProse` stays byte-identical across a marking pass: the serializer
 * recurses into it and reads the characters it already held.
 */
const PROSE_HIGHLIGHT_CLASS = 'dn-prose-highlight'
const PROSE_HIGHLIGHT_ID_ATTR = 'data-dn-highlight-id'
const PROSE_HIGHLIGHT_REVISED_ATTR = 'data-dn-highlight-revised'

/** The chip that names a marked block's verdict, drawn at the block's start. */
const PROSE_FLAG_LABEL_CLASS = 'dn-prose-flag-label'

/** Carries the verdict word. Its presence is also what tells the reader to skip the node. */
const PROSE_FLAG_LABEL_ATTR = 'data-dn-highlight-label'

/**
 * The five closed lifecycle steps a `fs` anchor can name, worded as the Canon
 * foreshadowing form words them.
 *
 * The steps are part of the anchor's grammar — `〖fs:id·action〗` — so the
 * vocabulary lives beside it rather than in the view that happens to print it.
 */
const PROSE_ANCHOR_ACTIONS = {
  plant: '埋设',
  advance: '推进',
  escalate: '升级',
  trigger: '触发',
  resolve: '闭合',
}

/** A fresh global expression per scan: `lastIndex` on a shared one is a bug farm. */
function proseAnchorExpression() {
  return new RegExp(PROSE_ANCHOR_GRAMMAR.pattern.source, PROSE_ANCHOR_GRAMMAR.pattern.flags)
}

/**
 * Remove every marker from a text run.
 *
 * A marker is navigation, not prose, so it must not count toward `word_count` —
 * the same rule the Host applies in `countTextWords`, which is why `countWords`
 * calls this before matching.
 * @param {string} text - body text.
 * @returns {string} the text with markers removed.
 */
function stripProseAnchors(text) {
  if (typeof text !== 'string' || text.length === 0) return text
  return text.replace(proseAnchorExpression(), '')
}

/**
 * Every marker in a body, one row per distinct kind+id, in first-appearance order.
 *
 * The sidebar's 关系与伏笔 card answers "what does this event touch" — and the only
 * record of that is the prose itself: an event file has no `story_events` block, so
 * the writer's own inline markers are the statement of which threads and relations
 * this event moves. Scanning the body here rather than shipping a second projection
 * keeps one authority for what an event references.
 *
 * A repeated marker counts once: the card lists what the event touches, not how many
 * times it says so. The lifecycle action is the LAST one seen for that id, because a
 * thread that is planted and later closed inside one event ends closed.
 *
 * @param {string} body - the event's prose.
 * @returns {Array<{kind: string, id: string, action: ?string, count: number}>} rows.
 */
function proseAnchorSummary(body) {
  const source = typeof body === 'string' ? body : ''
  const expression = proseAnchorExpression()
  const rows = []
  const byKey = new Map()
  let match
  while ((match = expression.exec(source)) !== null) {
    const kind = match[1]
    const id = match[2]
    const action = match[3] === undefined ? null : match[3]
    const key = kind + ':' + id
    const existing = byKey.get(key)
    if (existing) {
      existing.count += 1
      if (action) existing.action = action
      continue
    }
    const row = { kind, id, action, count: 1 }
    byKey.set(key, row)
    rows.push(row)
  }
  return rows
}

/**
 * Render one anchor back to its source form.
 * @param {{kind: string, id: string, action: ?string}} anchor - the anchor.
 * @returns {string} the marker text.
 */
function formatProseAnchor(anchor) {
  const action = anchor && typeof anchor.action === 'string' && anchor.action.length > 0
    ? '·' + anchor.action
    : ''
  return '〖' + anchor.kind + ':' + anchor.id + action + '〗'
}

/**
 * Split one block of prose into literal text runs and anchors.
 *
 * The markers stay in the body, so this is the only place that turns text into
 * nodes. A bracket that does not parse stays literal text: prose belongs to the
 * author, and an unterminated bracket is a typo rather than a document to reject.
 * @param {string} text - one block's text.
 * @returns {Array<{type: string, text?: string, anchor?: object}>} inline nodes.
 */
function proseInlineNodes(text) {
  const source = typeof text === 'string' ? text : ''
  const nodes = []
  const expression = proseAnchorExpression()
  let cursor = 0
  let match
  while ((match = expression.exec(source)) !== null) {
    if (match.index > cursor) nodes.push({ type: 'text', text: source.slice(cursor, match.index) })
    nodes.push({
      type: 'anchor',
      anchor: { kind: match[1], id: match[2], action: match[3] === undefined ? null : match[3] },
    })
    cursor = match.index + match[0].length
  }
  if (cursor < source.length) nodes.push({ type: 'text', text: source.slice(cursor) })
  return nodes
}

/**
 * Write inline nodes back as text.
 *
 * `readProse` ends here for every block, so a chip that came from the file and a
 * chip the writer inserted are written by the same function.
 * @param {Array<object>} nodes - inline nodes from `proseInlineNodes` or the DOM.
 * @returns {string} the block's text.
 */
function serializeProseInline(nodes) {
  const list = Array.isArray(nodes) ? nodes : []
  return list.map((node) => (node.type === 'anchor' ? formatProseAnchor(node.anchor) : node.text)).join('')
}

/**
 * Whether a block is the scene break rather than a paragraph.
 * @param {string} text - one block's text.
 * @returns {boolean} true when the block is `***`.
 */
function isProseBreak(text) {
  return typeof text === 'string' && text.trim() === PROSE_SCENE_BREAK
}

/**
 * Split a body into its leading whitespace, its blocks, and its trailing
 * whitespace.
 *
 * The Host serves the body starting at the newline after the Frontmatter fence, so
 * a body's first character is normally `\n`. That whitespace is not a block and is
 * carried beside them, which is what makes the join exact.
 * @param {string} body - the document body.
 * @returns {{lead: string, trail: string, blocks: string[]}} the split.
 */
function splitProseBody(body) {
  const text = typeof body === 'string' ? body : ''
  const lead = /^\s*/.exec(text)[0]
  const rest = text.slice(lead.length)
  const trail = /\s*$/.exec(rest)[0]
  const core = rest.slice(0, rest.length - trail.length)
  return { lead, trail, blocks: core === '' ? [] : core.split('\n\n') }
}

/**
 * Compose a body from its parts; the inverse of `splitProseBody`.
 * @param {{lead: string, trail: string, blocks: string[]}} parts - the parts.
 * @returns {string} the document body.
 */
function joinProseBody(parts) {
  const lead = parts && typeof parts.lead === 'string' ? parts.lead : ''
  const trail = parts && typeof parts.trail === 'string' ? parts.trail : ''
  const blocks = parts && Array.isArray(parts.blocks) ? parts.blocks : []
  return lead + blocks.join('\n\n') + trail
}

/**
 * Escape text for the surface's HTML.
 *
 * The region is written as an HTML string rather than as React children (see the
 * header), so the escaping Markdown's renderer got for free is this function's
 * job: document text must never become markup.
 * @param {unknown} value - text.
 * @returns {string} escaped text.
 */
function escapeProseText(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Escape an attribute value; quotes included, because it sits inside `"`. */
function escapeProseAttribute(value) {
  return escapeProseText(value).replace(/"/g, '&quot;')
}

/** One element, built by concatenation so no source line holds a literal tag. */
function proseHtmlElement(name, attributes, inner) {
  return '<' + name + attributes + '>' + inner + '</' + name + '>'
}

/** Render `[name, value]` pairs as an attribute string. */
function proseHtmlAttributes(pairs) {
  return pairs
    .filter((pair) => pair[1] !== null && pair[1] !== undefined && pair[1] !== '')
    .map((pair) => ' ' + pair[0] + '="' + escapeProseAttribute(pair[1]) + '"')
    .join('')
}

/**
 * The name one anchor points at, resolved from the catalogue's reference index.
 *
 * An id the index cannot resolve prints as itself: `buildBibleSummary` caps its
 * lists, so a long work legitimately holds ids the summary does not carry, and an
 * id the writer can search for beats a chip that reads blank.
 * @param {object} anchor - the anchor.
 * @param {object} [catalog] - `{names: {entities: Map, threads: Map, changes: Map}}`.
 * @returns {string} the name, or the id.
 */
function proseAnchorName(anchor, catalog) {
  const names = (catalog && catalog.names) || {}
  // A state change's "name" is the statement it makes, which lives in the document
  // that declares it, so the view collects those pairs into their own map.
  const table = anchor.kind === 'fs' ? names.threads : (anchor.kind === 'state' ? names.changes : names.entities)
  const resolved = table instanceof Map ? table.get(anchor.id) : undefined
  return resolved ? String(resolved) : String(anchor.id)
}

/**
 * The chip's visible label: the kind, then the name it points at.
 *
 * A state change is the one exception. Its statement is a whole sentence, and a
 * sentence inside a chip would push the prose apart; the chip therefore reads just
 * 「状态」 and the statement is in the tooltip, where there is room for it.
 */
function proseAnchorLabel(anchor, catalog) {
  const definition = PROSE_ANCHOR_GRAMMAR.kinds[anchor.kind]
  const kindLabel = definition ? definition.label : anchor.kind
  if (anchor.kind === 'state') return kindLabel
  return kindLabel + '·' + proseAnchorName(anchor, catalog)
}

/**
 * The chip's tooltip: the kind and the name, the lifecycle step when there is one,
 * and the marker as stored. The marker is included because it is what the file
 * holds, and a writer who wants to fix a wrong anchor needs to see the address, not
 * just the name. For a state change this is the one place its statement is readable,
 * because the chip itself only says 状态.
 */
function proseAnchorTitle(anchor, catalog) {
  const definition = PROSE_ANCHOR_GRAMMAR.kinds[anchor.kind]
  const kindLabel = definition ? definition.label : anchor.kind
  const action = anchor.action ? '（' + (PROSE_ANCHOR_ACTIONS[anchor.action] || anchor.action) + '）' : ''
  return kindLabel + '·' + proseAnchorName(anchor, catalog) + action + ' · ' + formatProseAnchor(anchor)
}

/**
 * One chip as HTML. Used both for the initial render and — through
 * `proseAnchorElement` — for a chip inserted at the caret, so the two cannot
 * disagree about attributes.
 *
 * The chip holds no text node. Its label is drawn by `styles.js` from
 * `data-dn-anchor-label` through `::before`, so selecting a chip and dragging it
 * elsewhere cannot carry its name into the manuscript as prose: a copy of the
 * fact would be indistinguishable from the fact. The tooltip keeps the kind, the
 * lifecycle step, and the marker as stored, which is where the name is readable.
 * @param {object} anchor - the anchor.
 * @param {object} [catalog] - the reference index.
 * @returns {string} the chip's HTML.
 */
function proseAnchorHtml(anchor, catalog) {
  const attributes = proseHtmlAttributes([
    ['class', PROSE_ANCHOR_CLASS],
    [PROSE_ANCHOR_ATTR, anchor.kind],
    [PROSE_ANCHOR_ID_ATTR, anchor.id],
    [PROSE_ANCHOR_ACTION_ATTR, anchor.action || ''],
    [PROSE_ANCHOR_LABEL_ATTR, proseAnchorLabel(anchor, catalog)],
    ['contenteditable', 'false'],
    ['title', proseAnchorTitle(anchor, catalog)],
  ])
  return proseHtmlElement('span', attributes, '')
}

/**
 * The surface's inner HTML for a list of blocks.
 *
 * One `<p data-dn-block="paragraph">` per paragraph and one
 * `<div data-dn-block="break">` per scene break. The break carries no text: its
 * `***` is drawn by `styles.js` through `::before`, so the three asterisks never
 * enter the DOM and can never be serialised back as prose.
 *
 * A newline inside one block becomes a `<br>`. Exactly one block in the corpus has
 * one — a block of five consecutive machine-boot lines in
 * `demo-novel/chapter_002` — and a paragraph that cannot hold a soft break
 * would turn those five lines into one line on the round trip.
 * @param {string[]} blocks - the block list.
 * @param {object} [catalog] - the reference index.
 * @returns {string} the HTML.
 */
function proseBodyHtml(blocks, catalog) {
  const list = Array.isArray(blocks) ? blocks : []
  return list.map((block) => {
    if (isProseBreak(block)) {
      return proseHtmlElement('div', proseHtmlAttributes([[PROSE_BLOCK_ATTR, 'break']]), '')
    }
    const inline = proseInlineNodes(block).map((node) => (node.type === 'anchor'
      ? proseAnchorHtml(node.anchor, catalog)
      : node.text.split('\n').map(escapeProseText).join(PROSE_BREAK_HTML))).join('')
    return proseHtmlElement('p', proseHtmlAttributes([[PROSE_BLOCK_ATTR, 'paragraph']]), inline)
  }).join('')
}

/**
 * Read inline nodes out of one DOM subtree.
 *
 * The walk is explicit because `innerText` is the wrong answer twice over: it
 * would write each chip's visible name into the manuscript — turning a pointer
 * into a copy of the fact — and the test harness has no `innerText` at all. A
 * chip is recognised by its attribute and contributes its marker; a `<br>` is a
 * soft line break; anything else contributes its children.
 * @param {object} node - a DOM node.
 * @returns {Array<object>} inline nodes.
 */
function proseInlineNodesOfDom(node) {
  const nodes = []
  const walk = (current) => {
    if (!current) return
    if (current.nodeType === 3) {
      nodes.push({ type: 'text', text: String(current.nodeValue || '') })
      return
    }
    if (current.nodeType !== 1) return
    const tag = String(current.tagName || '').toLowerCase()
    if (tag === 'br') {
      nodes.push({ type: 'text', text: '\n' })
      return
    }
    // A verdict label holds no text; its word is drawn by CSS from the attribute. It
    // must contribute nothing to the body, exactly like a chip, but it is not a chip
    // and cannot claim a chip's kind.
    if (typeof current.getAttribute === 'function' && current.getAttribute(PROSE_FLAG_LABEL_ATTR) !== null) return
    const kind = typeof current.getAttribute === 'function' ? current.getAttribute(PROSE_ANCHOR_ATTR) : null
    if (kind) {
      const id = current.getAttribute(PROSE_ANCHOR_ID_ATTR) || ''
      const action = current.getAttribute(PROSE_ANCHOR_ACTION_ATTR) || null
      nodes.push({ type: 'anchor', anchor: { kind, id, action } })
      return
    }
    const children = current.childNodes || []
    for (let index = 0; index < children.length; index += 1) walk(children[index])
  }
  walk(node)
  return nodes
}

/**
 * Read the editable region back as blocks.
 *
 * Blocks are the region's element children. A break whose content is empty is
 * written back as `***`; a break the writer has typed into is written back as the
 * paragraph it became, which is why the content decides rather than the attribute.
 *
 * A paragraph Chrome has only just created holds a single `<br>` placeholder and
 * no text. That is an empty paragraph, not a soft break: the writer pressed Enter
 * and has not written the sentence yet.
 * @param {object} root - the `contenteditable` element.
 * @returns {string[]} the block list.
 */
function readProse(root) {
  if (!root) return []
  const children = root.childNodes || []
  const blocks = []
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]
    if (child.nodeType === 3) {
      // Chrome leaves text directly under the editable root when the last block is
      // deleted; it is a paragraph, not something to drop.
      const text = String(child.nodeValue || '')
      if (text.trim() !== '') blocks.push(text)
      continue
    }
    if (child.nodeType !== 1) continue
    const kind = typeof child.getAttribute === 'function' ? child.getAttribute(PROSE_BLOCK_ATTR) : null
    // An empty line is marked by Chrome with a single `<br>` and nothing else. That
    // placeholder is not a soft break: the writer pressed Enter and has not written
    // the paragraph yet. Read as a break it becomes a `\n` in the block, so pausing
    // two seconds on a fresh empty paragraph would append a blank line to the file.
    // A `<br>` between two lines of text is still a soft break, which is why the
    // shape is tested rather than the tag alone.
    const placeholder = child.childNodes && child.childNodes.length === 1 && child.childNodes[0]
      && child.childNodes[0].nodeType === 1
      && String(child.childNodes[0].tagName || '').toLowerCase() === 'br'
    const text = placeholder ? '' : serializeProseInline(proseInlineNodesOfDom(child))
    if (kind === 'break' && text.trim() === '') {
      blocks.push(PROSE_SCENE_BREAK)
      continue
    }
    blocks.push(text)
  }
  return blocks
}

/**
 * The blocks a speech service should read, with the index of the block they sit
 * at in the surface.
 *
 * A scene break and an empty paragraph are structure, not prose, so they are
 * skipped — but the reader still has to know which element to mark, and the mark
 * is drawn on the element the text lives in. Carrying `at` is what keeps the
 * voice's block number and the page's block number from being two different
 * numbers.
 * @param {string[]} blocks - the block list.
 * @returns {Array<{at: number, text: string}>} speakable blocks in reading order.
 */
function proseSpeechBlocks(blocks) {
  const list = Array.isArray(blocks) ? blocks : []
  const rows = []
  for (let index = 0; index < list.length; index += 1) {
    const block = list[index]
    if (isProseBreak(block)) continue
    const text = stripProseAnchors(String(block || '')).replace(/\s+/g, ' ').trim()
    if (text === '') continue
    rows.push({ at: index, text })
  }
  return rows
}

/**
 * The block element a caret sits in.
 *
 * 听书 starts where the writer left the caret, and the voice reads blocks: the bridge
 * between the two is this index. It walks up from the selection's container to the
 * region's direct child, because a caret inside a paragraph starts on a text node one
 * or more levels down.
 * @param {object} root - the editable region.
 * @param {object} node - the selection's `startContainer`, or any node inside it.
 * @returns {number} zero-based block index, or -1 when the node is outside the region.
 */
function proseBlockIndexOfNode(root, node) {
  if (!root || !node) return -1
  const children = root.children || []
  let current = node
  while (current && current !== root) {
    for (let index = 0; index < children.length; index += 1) {
      if (children[index] === current) return index
    }
    current = current.parentNode
  }
  return -1
}

/**
 * Mark the block a speech service is reading, and clear the previous mark.
 *
 * Written imperatively because the surface's DOM is the browser's: a re-render is
 * exactly what this module exists to avoid. Returns the marked element so the
 * caller can scroll it into view — the reading is hands-free, so the paragraph
 * being read can be below the fold.
 * @param {object} root - the editable region.
 * @param {number} at - zero-based block index in the region.
 * @returns {?object} the marked element, or null.
 */
function markProseBlock(root, at) {
  if (!root) return null
  const children = root.children || []
  let target = null
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]
    if (index === at) {
      child.setAttribute('data-dn-speaking', 'true')
      target = child
    } else {
      child.removeAttribute('data-dn-speaking')
    }
  }
  return target
}

/**
 * Build a chip as a DOM node, carrying the same attributes the initial render
 * writes.
 *
 * Built attribute by attribute rather than by assigning `innerHTML`: the region is
 * already live, so parsing a string into it would be a second code path that can
 * drift from `proseAnchorHtml`. The chip holds no text node either way — its name
 * is drawn from `data-dn-anchor-label` — so this is the whole of it.
 * @param {object} anchor - the anchor.
 * @param {object} [catalog] - the reference index.
 * @returns {?object} the chip element.
 */
function proseAnchorElement(anchor, catalog) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null
  const chip = document.createElement('span')
  if (!chip || typeof chip.setAttribute !== 'function') return null
  chip.setAttribute('class', PROSE_ANCHOR_CLASS)
  chip.setAttribute(PROSE_ANCHOR_ATTR, anchor.kind)
  chip.setAttribute(PROSE_ANCHOR_ID_ATTR, anchor.id)
  chip.setAttribute(PROSE_ANCHOR_ACTION_ATTR, anchor.action || '')
  chip.setAttribute(PROSE_ANCHOR_LABEL_ATTR, proseAnchorLabel(anchor, catalog))
  chip.setAttribute('contenteditable', 'false')
  chip.setAttribute('title', proseAnchorTitle(anchor, catalog))
  return chip
}

// --- AI detection highlights -------------------------------------------------
//
// A highlight is an inline span over existing text. It is NOT a chip: a chip holds no
// text and is skipped by the reader, whereas a highlight has to wrap the prose the
// detector scored and stay editable, so the writer can go on typing inside it.
//
// The two offsets that matter are therefore different from the chip's. The detector
// never sees a chip (it would score a marker as content), so it reports positions in
// the marker-free text. `blockVisibleText` is that same text for one block, and
// `rangeFromBlockOffsets` maps it back onto real DOM text nodes.

/**
 * The text of one block as the detector counts it.
 *
 * Chips contribute nothing — the detector is sent text without markers, so an offset
 * it returns is an offset in this string and nowhere else. A `<br>` is a newline
 * because that is what it becomes on the way to the provider.
 * @param {object} blockEl - one block element.
 * @returns {string} the marker-free visible text.
 */
function blockVisibleText(blockEl) {
  if (!blockEl) return ''
  // An event written from empty holds its first characters in a bare text node, and
  // that node IS the block. Walking its children would report zero characters for a
  // paragraph full of prose.
  if (blockEl.nodeType === 3) return String(blockEl.nodeValue || '')
  let out = ''
  const walk = (node) => {
    const children = node.childNodes || []
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index]
      if (child.nodeType === 3) { out += String(child.nodeValue || ''); continue }
      if (child.nodeType !== 1) continue
      if (typeof child.getAttribute === 'function' && child.getAttribute(PROSE_ANCHOR_ATTR)) continue
      if (String(child.tagName || '').toLowerCase() === 'br') { out += '\n'; continue }
      walk(child)
    }
  }
  walk(blockEl)
  return out
}

/**
 * Map a marker-free offset range in one block back onto a real DOM range.
 *
 * Walks the block's text nodes keeping a running count of marker-free characters, and
 * records the (node, offset) pair at each end of the requested range. Returns null
 * rather than clamping when the range falls outside the block: a highlight drawn at
 * the wrong place is worse than a missing one.
 * @param {object} blockEl - the block.
 * @param {number} start - start offset in {@link blockVisibleText} terms.
 * @param {number} end - end offset, exclusive.
 * @returns {?object} a DOM Range, or null when it cannot be built.
 */
function rangeFromBlockOffsets(blockEl, start, end) {
  if (!blockEl || !(end > start)) return null
  if (typeof document === 'undefined' || typeof document.createRange !== 'function') return null
  const from = Number(start)
  const to = Number(end)
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0) return null

  let position = 0
  let head = null
  let tail = null
  // Same reason as blockVisibleText: the block may be the text node itself.
  if (blockEl.nodeType === 3) {
    const length = String(blockEl.nodeValue || '').length
    if (to > length || from > length) return null
    const range = document.createRange()
    range.setStart(blockEl, from)
    range.setEnd(blockEl, to)
    return range
  }
  const walk = (node) => {
    const children = node.childNodes || []
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index]
      if (child.nodeType === 3) {
        const length = String(child.nodeValue || '').length
        if (head === null && from <= position + length) head = { node: child, offset: from - position }
        if (tail === null && to <= position + length) tail = { node: child, offset: to - position }
        position += length
        continue
      }
      if (child.nodeType !== 1) continue
      if (typeof child.getAttribute === 'function' && child.getAttribute(PROSE_ANCHOR_ATTR)) continue
      if (String(child.tagName || '').toLowerCase() === 'br') {
        // A break is one character of the visible text but has no text node to sit
        // in. A range that starts or ends exactly on it is anchored to the adjacent
        // text instead, which is what the writer sees.
        position += 1
        continue
      }
      walk(child)
    }
  }
  walk(blockEl)
  if (head === null || tail === null) return null

  const range = document.createRange()
  range.setStart(head.node, head.offset)
  range.setEnd(tail.node, tail.offset)
  return range
}

/**
 * Remove every detection highlight, restoring the plain text.
 *
 * `normalize()` matters: wrapping a span splits the surrounding text node in three, and
 * leaving those fragments behind would let the next detection's offset walk count them
 * as separate runs and mis-place a highlight.
 * @param {object} root - the editable surface.
 * @returns {number} how many highlights were removed.
 */
function clearProseHighlights(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return 0
  // The labels go with the marks: a label naming a span that is no longer drawn would
  // claim a verdict about text nobody can see.
  const labels = root.querySelectorAll('.' + PROSE_FLAG_LABEL_CLASS)
  for (let index = 0; index < labels.length; index += 1) {
    const label = labels[index]
    if (label.parentNode) label.parentNode.removeChild(label)
  }
  const marks = root.querySelectorAll('.' + PROSE_HIGHLIGHT_CLASS)
  const parents = new Set()
  let removed = 0
  for (let index = 0; index < marks.length; index += 1) {
    const mark = marks[index]
    const parent = mark.parentNode
    if (!parent) continue
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark)
    parent.removeChild(mark)
    parents.add(parent)
    removed += 1
  }
  parents.forEach((parent) => { if (typeof parent.normalize === 'function') parent.normalize() })
  return removed
}

/**
 * Whether a span carries a verdict worth drawing.
 *
 * A highlight is a claim about the text under it, so only a flagged span makes one.
 * The detector scores the whole body and clears most of it, and those cleared spans
 * arrive here with an empty label: drawing them marked the writer's own paragraphs as
 * if the detector had called them AI.
 *
 * @param {object} span - one span from the mapper.
 * @returns {boolean} true when the span names a verdict.
 */
function shouldDrawProseSpan(span) {
  return Boolean(span && typeof span.label === 'string' && span.label !== '')
}

/**
 * Draw detection highlights over the prose.
 *
 * Spans carry `blockIndex` because the detector works per block and the view counts
 * blocks the same way `readProse` does — element children of the surface.
 * @param {object} root - the editable surface.
 * @param {Array<{blockIndex: number, start: number, end: number, id: string, revised: boolean}>} spans - the spans to draw.
 * @returns {number} how many were drawn.
 */
function applyProseHighlight(root, spans) {
  if (!root || !Array.isArray(spans) || spans.length === 0) return 0
  clearProseHighlights(root)
  // A bare text node under the editable root is read as a paragraph, but it is not an
  // element, so wrapping part of it splits it into three text siblings — and three
  // siblings read back as three paragraphs. Give it the element it should have had
  // first; the block list below is then the same before and after.
  const canBuild = typeof document !== 'undefined' && typeof document.createElement === 'function'
  if (canBuild) Array.from(root.childNodes || [])
    .filter((node) => node.nodeType === 3 && String(node.nodeValue || '').trim() !== '')
    .forEach((node) => {
      const paragraph = document.createElement('p')
      paragraph.setAttribute(PROSE_BLOCK_ATTR, 'paragraph')
      root.insertBefore(paragraph, node)
      paragraph.appendChild(node)
    })
  // The block list has to be the same one `readProse` counts, which includes a bare
  // text node: when an event is written from empty, the first characters land directly
  // under the editable root rather than inside a paragraph. Counting elements only
  // would shift every block index by one on exactly those documents.
  const blocks = Array.from(root.childNodes || []).filter((node) => node.nodeType === 1 || (node.nodeType === 3 && String(node.nodeValue || '').trim() !== ''))
  let drawn = 0
  const labelled = new Set()
  spans.forEach((span) => {
    // Only a verdict is drawn; see `shouldDrawProseSpan`.
    if (!shouldDrawProseSpan(span)) return
    const block = blocks[Number(span.blockIndex)]
    if (!block) return
    // One label per block, at its start. The verdict belongs to the block — that is
    // the granularity the detector scores at — so a second span in the same block
    // would repeat the same word twice in one paragraph.
    if (span.label && !labelled.has(span.blockIndex) && canBuild) {
      const label = document.createElement('span')
      label.setAttribute('class', PROSE_FLAG_LABEL_CLASS)
      // The label carries no text of its own — the word is drawn from an attribute by
      // CSS — so the serializer must not descend into it. It cannot borrow
      // `data-dn-anchor` for that: the anchor kinds are a closed set validated against
      // the document, and a `flag` kind would be written into the file as a literal
      // marker. `data-dn-highlight-label` is this module's own signal instead.
      label.setAttribute(PROSE_FLAG_LABEL_ATTR, span.label)
      label.setAttribute(PROSE_HIGHLIGHT_REVISED_ATTR, span.revised ? 'true' : 'false')
      label.setAttribute('contenteditable', 'false')
      block.insertBefore(label, block.firstChild)
      labelled.add(span.blockIndex)
    }
    const range = rangeFromBlockOffsets(block, span.start, span.end)
    if (!range) return
    const mark = document.createElement('span')
    mark.setAttribute('class', PROSE_HIGHLIGHT_CLASS)
    mark.setAttribute(PROSE_HIGHLIGHT_ID_ATTR, String(span.id || ''))
    mark.setAttribute(PROSE_HIGHLIGHT_REVISED_ATTR, span.revised ? 'true' : 'false')
    // surroundContents throws when the range straddles a chip or a partial node
    // boundary; extract + insert handles those cases and is the same operation.
    try {
      range.surroundContents(mark)
      drawn += 1
    } catch {
      const fragment = range.extractContents()
      mark.appendChild(fragment)
      range.insertNode(mark)
      drawn += 1
    }
  })
  return drawn
}

// The client bundle is concatenated into one script scope, so nothing here is reachable
// from the console or from a verification script. Exposing the four highlight functions
// is what lets a real-browser driver exercise the real range mapping — the one thing
// the fake DOM cannot. It exposes functions only, no
// state, and the surface it operates on is passed in.
if (typeof window !== 'undefined') {
  window.__dnProse = { readProse, blockVisibleText, rangeFromBlockOffsets, applyProseHighlight, clearProseHighlights, splitProseBody, joinProseBody, shouldDrawProseSpan }
}
