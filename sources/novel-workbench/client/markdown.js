// Novel Workbench workbench V2 — Markdown rendering.
//
// A small, dependency-free renderer for the subset this workspace actually uses.
// Across the 42 Markdown documents in `works/` the syntax present is: ATX
// headings, horizontal rules, unordered and ordered lists (including indented
// nesting), blockquotes, fenced code, inline code, and emphasis. Nothing else is
// implemented, and raw HTML is never honoured — document text is escaped and
// emitted as text nodes, so a document cannot inject markup into the shell.
//
// `renderMarkdown` is pure: it returns a plain React element tree, which makes
// the parser directly testable without a DOM.

const MD_HEADING = /^(#{1,6})\s+(.*)$/
const MD_HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
const MD_FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([^`]*)$/
const MD_UL = /^(\s*)([-*+])\s+(.*)$/
const MD_OL = /^(\s*)(\d{1,9})[.)]\s+(.*)$/
const MD_QUOTE = /^\s{0,3}>\s?(.*)$/
const MD_BLANK = /^\s*$/

/** Indentation width that starts a nested list level. */
const LIST_INDENT_STEP = 2

/**
 * Split one line into inline Markdown nodes.
 * Text is emitted verbatim as string children, so HTML in a document renders as
 * visible text rather than markup.
 * @param {string} text - one line of inline Markdown.
 * @returns {Array} React children: element objects and literal strings.
 */
function renderInline(text) {
  const nodes = []
  let buffer = ''
  let index = 0

  const flush = () => {
    if (buffer) {
      nodes.push(buffer)
      buffer = ''
    }
  }

  while (index < text.length) {
    const rest = text.slice(index)

    // Inline code wins over every other marker, and its content is literal.
    const code = /^`([^`]+)`/.exec(rest)
    if (code) {
      flush()
      nodes.push(h('code', { key: 'c' + index, className: 'dn-md-code' }, code[1]))
      index += code[0].length
      continue
    }

    const strong = /^\*\*([\s\S]+?)\*\*/.exec(rest)
    if (strong) {
      flush()
      nodes.push(h('strong', { key: 'b' + index }, renderInline(strong[1])))
      index += strong[0].length
      continue
    }

    const em = /^(?:\*([^*\n]+?)\*|_([^_\n]+?)_)/.exec(rest)
    if (em) {
      flush()
      nodes.push(h('em', { key: 'i' + index }, renderInline(em[1] !== undefined ? em[1] : em[2])))
      index += em[0].length
      continue
    }

    // Two trailing spaces or a trailing backslash is an explicit line break.
    const hard = /^( {2,}|\\)\n/.exec(rest)
    if (hard) {
      flush()
      nodes.push(h('br', { key: 'br' + index }))
      index += hard[0].length
      continue
    }

    buffer += text[index]
    index += 1
  }

  flush()
  return nodes
}


/**
 * Read a list marker from one line.
 * Returning a single object avoids the null-match pitfall of testing an
 * unordered and an ordered match with `||` and then indexing the wrong one.
 * @param {string} line - one document line.
 * @returns {{indent: number, ordered: boolean, text: string, number: number}|null} marker info.
 */
function listMarkerOf(line) {
  const unordered = MD_UL.exec(line)
  if (unordered) return { indent: unordered[1].length, ordered: false, text: unordered[3], number: 0 }
  const ordered = MD_OL.exec(line)
  if (ordered) return { indent: ordered[1].length, ordered: true, text: ordered[3], number: Number(ordered[2]) }
  return null
}

/**
 * Parse list items at one indentation level.
 * @param {string[]} lines - document lines.
 * @param {number} start - index to read from.
 * @param {number} indent - indentation width of this level.
 * @returns {{node: object, next: number}|null} the list element and the next unconsumed line index.
 */
function parseList(lines, start, indent) {
  const first = listMarkerOf(lines[start])
  if (first === null) return null
  const ordered = first.ordered
  const items = []
  let index = start

  while (index < lines.length) {
    const item = listMarkerOf(lines[index])
    if (item === null) break
    // A different marker kind, or a different indentation, ends this list.
    if (item.ordered !== ordered) break
    if (item.indent !== indent) break

    const content = item.text
    const children = [h('span', { key: 't' }, renderInline(content))]
    index += 1

    // Continuation lines and deeper lists belong to this item.
    const nested = []
    while (index < lines.length) {
      if (MD_BLANK.test(lines[index])) {
        // A blank line only continues the item when a deeper list follows.
        // Both markers are captured once: testing the second with `||` would
        // dereference a null match whenever the first one is the match.
        const next = lines[index + 1] === undefined ? null : listMarkerOf(lines[index + 1])
        if (next !== null && next.indent > indent) {
          index += 1
          continue
        }
        break
      }
      const marker = listMarkerOf(lines[index])
      if (marker !== null && marker.indent > indent) {
        const sub = parseList(lines, index, marker.indent)
        if (sub) {
          nested.push(sub.node)
          index = sub.next
          continue
        }
      }
      // A plain continuation line is appended to the item text.
      if (marker === null && !MD_HEADING.test(lines[index]) && lines[index].trim() !== '') {
        children.push(h('span', { key: 'cont' + index }, ' ', renderInline(lines[index].trim())))
        index += 1
        continue
      }
      break
    }

    items.push(h('li', { key: 'li' + index }, children, nested.length > 0 ? nested : null))
  }

  return {
    node: ordered
      ? h('ol', { key: 'ol' + start, className: 'dn-md-list', start: Number(MD_OL.exec(lines[start])[2]) === 1 ? undefined : Number(MD_OL.exec(lines[start])[2]) }, items)
      : h('ul', { key: 'ul' + start, className: 'dn-md-list' }, items),
    next: index,
  }
}

/**
 * Parse block-level Markdown into a list of React elements.
 * @param {string[]} lines - document lines.
 * @param {object} [options] - parse options.
 * @param {boolean} [options.breakOnLine] - treat every line as its own paragraph.
 * @returns {Array} block elements.
 */
function parseBlocks(lines, options = {}) {
  const blocks = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index]

    if (MD_BLANK.test(line)) {
      index += 1
      continue
    }

    const fence = MD_FENCE.exec(line)
    if (fence) {
      const marker = fence[1][0]
      const language = (fence[2] || '').trim()
      const body = []
      index += 1
      while (index < lines.length && !new RegExp('^\\s{0,3}' + marker + '{3,}\\s*$').test(lines[index])) {
        body.push(lines[index])
        index += 1
      }
      index += 1
      blocks.push(h('pre', { key: 'pre' + index, className: 'dn-md-pre' },
        h('code', { className: 'dn-md-code', 'data-language': language || undefined }, body.join('\n')),
      ))
      continue
    }

    const heading = MD_HEADING.exec(line)
    if (heading) {
      const level = heading[1].length
      blocks.push(h('h' + String(level), { key: 'h' + index, className: 'dn-md-h dn-md-h' + String(level) }, renderInline(heading[2].trim())))
      index += 1
      continue
    }

    if (MD_HR.test(line)) {
      blocks.push(h('hr', { key: 'hr' + index, className: 'dn-md-hr' }))
      index += 1
      continue
    }

    const list = MD_UL.exec(line) || MD_OL.exec(line)
    if (list) {
      const parsed = parseList(lines, index, list[1].length)
      if (parsed) {
        blocks.push(parsed.node)
        index = parsed.next
        continue
      }
    }

    const quote = MD_QUOTE.exec(line)
    if (quote) {
      const body = []
      while (index < lines.length) {
        const quoted = MD_QUOTE.exec(lines[index])
        if (!quoted) break
        body.push(quoted[1])
        index += 1
      }
      blocks.push(h('blockquote', { key: 'bq' + index, className: 'dn-md-quote' }, parseBlocks(body, options)))
      continue
    }

    // Paragraph: consecutive plain lines. Standard Markdown soft-wraps them into
    // one paragraph; prose surfaces (chapter and scene bodies) opt into
    // `breakOnLine` instead, because those files are authored one paragraph per
    // line — the same convention the source corpus uses.
    const paragraph = []
    while (index < lines.length
      && !MD_BLANK.test(lines[index])
      && !MD_HEADING.test(lines[index])
      && !MD_HR.test(lines[index])
      && !MD_FENCE.test(lines[index])
      && !MD_UL.test(lines[index])
      && !MD_OL.test(lines[index])
      && !MD_QUOTE.test(lines[index])) {
      paragraph.push(lines[index])
      index += 1
      if (options.breakOnLine) break
    }
    blocks.push(h('p', { key: 'p' + index, className: 'dn-md-p' }, renderInline(paragraph.join('\n'))))
  }

  return blocks
}

/**
 * Render Markdown source into a React element tree.
 * @param {unknown} source - document text.
 * @param {object} [options] - parse options, forwarded to `parseBlocks`.
 * @returns {object} a container element; an empty document yields an empty one.
 */
function renderMarkdown(source, options = {}) {
  const text = typeof source === 'string' ? source.replace(/\r\n?/g, '\n') : ''
  try {
    return h('div', { className: 'dn-md' }, parseBlocks(text.split('\n'), options))
  } catch (error) {
    // Document content must never take the shell down. A parser failure here
    // would crash the slot entry and remove the whole workbench, so it degrades
    // to readable plain text instead and reports once.
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn('[novel] markdown render failed; showing plain text.', error)
    }
    return h('div', { className: 'dn-md', 'data-dn-md-fallback': 'true' },
      h('pre', { className: 'dn-md-pre' }, h('code', { className: 'dn-md-code' }, text)),
    )
  }
}

/**
 * The number of characters a reader would count as content, used for document
 * summaries. Markdown markers are excluded.
 * @param {unknown} source - document text.
 * @returns {number} character count.
 */
function countMarkdownText(source) {
  return String(source || '').replace(/[#>*_`~\-\[\]()!]/g, '').replace(/\s+/g, '').length
}
