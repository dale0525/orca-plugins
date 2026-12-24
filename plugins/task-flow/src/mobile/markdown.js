// Safe, dependency-free Markdown renderer for the Task Flow mobile chat bubbles.
//
// Security model (the whole point of this file):
//  - Every user/assistant character that reaches the output goes through `escapeHtml`, so `<`, `>`,
//    `&`, `"`, `'` are always emitted as inert entities. Raw `<script>`, `<img onerror=…>`,
//    `<iframe>` and inline event attributes can never appear: they are escaped text, not markup.
//  - The only tags this module ever emits are the fixed, controlled ones defined in the render
//    functions below. User text is never concatenated straight into HTML.
//  - Links pass a protocol whitelist first (`http`, `https`, `mailto`) after normalization, and
//    their `href` value is attribute-escaped. Anything else is degraded to inert plain text.
//  - No `eval`, no dynamic `<script>`, no event-attribute passthrough.
//
// The renderer is intentionally small: headings (h1–h4), bold/italic/strikethrough, inline code,
// fenced code blocks, ordered/unordered lists (with nesting and `- [ ]`/`- [x]` task items),
// blockquotes, GFM tables, horizontal rules, `[text](url)` links, bare `https://…` links and
// single-newline soft breaks (chat style). It is not a CommonMark implementation and does not try
// to be one.

/** HTML-escape one text run. This is the single choke point every literal character passes. */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })
}

/** Attribute-safe escaping for `href` values (quotes included, so an attribute cannot break out). */
function escapeAttr(value) {
  return escapeHtml(value)
}

const ALLOWED_SCHEMES = ['http', 'https', 'mailto']

// C0/C1 controls plus the Unicode spaces/line separators that browsers may fold into a scheme.
const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f-\u009f\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/g
const CONTROL_ONLY = /[\u0000-\u001f\u007f-\u009f]/g

/**
 * Normalize a URL for use as an `href`: strip control characters and surrounding whitespace.
 * Used only AFTER the scheme has been validated, so it never lets a blocked scheme through.
 */
export function normalizeUrl(raw) {
  return String(raw ?? '')
    .replace(CONTROL_ONLY, '')
    .trim()
}

/**
 * Extract the lowercased scheme of a raw URL after removing every space/control character.
 * Removing the separators is what defeats `java\tscript:`, `java script:`, `\njavascript:` and
 * friends: once collapsed they all read back as the deadly scheme and get rejected.
 */
export function schemeOf(raw) {
  const collapsed = String(raw ?? '').replace(CONTROL_OR_SPACE, '').toLowerCase()
  const match = /^([a-z][a-z0-9+.-]*):/.exec(collapsed)
  return match ? match[1] : ''
}

/**
 * Whether a raw link target is on the protocol whitelist. Beyond the scheme whitelist this also
 * requires the normalized string to carry the real separator form (`https://`/`http://`/`mailto:`),
 * so a space shoved inside the scheme (`ht tp://…`, `http :foo`, `http\u00a0://…`) or a missing
 * authority (`https:alert(1)`, `http://`) never passes. HTML-entity obfuscation is rejected the
 * same way. Fail-closed: any doubt returns false.
 */
export function isSafeUrl(raw) {
  const url = normalizeUrl(raw)
  if (!/^(?:https?:\/\/|mailto:)/i.test(url)) return false
  const scheme = schemeOf(raw)
  if (!ALLOWED_SCHEMES.includes(scheme)) return false
  if (scheme === 'http' || scheme === 'https') {
    const host = /^https?:\/\/([^\s/?#]*)/i.exec(url)
    if (!host || !/[A-Za-z0-9]/.test(host[1])) return false
  }
  return true
}

function safeAnchor(rawUrl, labelHtml) {
  const href = escapeAttr(normalizeUrl(rawUrl))
  return `<a class="md-link" href="${href}" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`
}

// --- inline ------------------------------------------------------------------------------------

function matchLink(source, index) {
  const close = source.indexOf(']', index + 1)
  if (close === -1) return null
  if (source[close + 1] !== '(') return null
  const end = source.indexOf(')', close + 2)
  if (end === -1) return null
  const label = source.slice(index + 1, close)
  const url = source.slice(close + 2, end)
  return { label, url, end: end + 1 }
}

function matchEmphasis(source, index, insideLink) {
  const ch = source[index]
  const double = ch + ch
  if (source.startsWith(double, index)) {
    const close = source.indexOf(double, index + 2)
    if (close > index + 2) {
      const inner = source.slice(index + 2, close)
      if (inner.trim().length > 0) {
        const tag = ch === '~' ? 'del' : 'strong'
        return { html: `<${tag}>${renderInline(inner, insideLink)}</${tag}>`, end: close + 2 }
      }
    }
    // A lone `~~` that did not close falls through so single-char handling can still try.
    if (ch === '~') return null
  }
  if (ch === '*' || ch === '_') {
    const close = source.indexOf(ch, index + 1)
    if (close > index + 1) {
      const inner = source.slice(index + 1, close)
      if (inner.trim().length > 0 && !/^\s/.test(inner) && !/\s$/.test(inner)) {
        if (ch === '_') {
          // Keep snake_case and 2_000_000 intact: emphasis needs word boundaries.
          const before = index === 0 ? ' ' : source[index - 1]
          const after = close + 1 < source.length ? source[close + 1] : ' '
          if (/[A-Za-z0-9]/.test(before) || /[A-Za-z0-9]/.test(after)) return null
        }
        return { html: `<em>${renderInline(inner, insideLink)}</em>`, end: close + 1 }
      }
    }
  }
  return null
}

// Bare URLs stop at whitespace, tag delimiters, quotes, CJK and full-width punctuation so a
// trailing Chinese period/comma plus the following prose is never swallowed into the href.
const BARE_URL_RE = /^https?:\/\/[^\s<>"'\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]+/i
const URL_TRAILING_PUNCT = /[.,;:!?)\]}'"。，、；：！？）】》」』…]+$/u

function trimTrailingUrlPunctuation(url) {
  return url.replace(URL_TRAILING_PUNCT, '')
}

function renderInline(raw, insideLink = false) {
  const source = String(raw ?? '')
  const length = source.length
  let out = ''
  let text = ''
  const flush = () => {
    if (text) {
      out += escapeHtml(text)
      text = ''
    }
  }
  let i = 0
  while (i < length) {
    const ch = source[i]
    if (ch === '`') {
      const end = source.indexOf('`', i + 1)
      if (end !== -1) {
        flush()
        out += `<code class="md-code-inline">${escapeHtml(source.slice(i + 1, end))}</code>`
        i = end + 1
        continue
      }
    }
    if (ch === '[') {
      const placeholder = /^\[(?:图片|image)\]/i.exec(source.slice(i))
      if (placeholder) {
        flush()
        out += '<span class="img-placeholder">[图片]</span>'
        i += placeholder[0].length
        continue
      }
      const link = matchLink(source, i)
      if (link) {
        flush()
        if (insideLink) {
          // Nested anchors are illegal HTML; keep only the label as inline text.
          out +=
            link.label.length > 0
              ? renderInline(link.label, true)
              : escapeHtml(normalizeUrl(link.url))
        } else {
          const labelHtml = link.label.length > 0 ? renderInline(link.label, true) : ''
          if (isSafeUrl(link.url)) {
            const safeLabel = labelHtml || escapeHtml(normalizeUrl(link.url))
            out += safeAnchor(link.url, safeLabel)
          } else {
            // Dangerous/unknown scheme: degrade to plain text, never emit an anchor.
            out += labelHtml || escapeHtml(normalizeUrl(link.url))
          }
        }
        i = link.end
        continue
      }
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      const emphasis = matchEmphasis(source, i, insideLink)
      if (emphasis) {
        flush()
        out += emphasis.html
        i = emphasis.end
        continue
      }
    }
    if (!insideLink && (ch === 'h' || ch === 'H') && /^https?:\/\//i.test(source.slice(i))) {
      const bare = BARE_URL_RE.exec(source.slice(i))
      if (bare) {
        const url = trimTrailingUrlPunctuation(bare[0])
        if (url.length > 0 && isSafeUrl(url)) {
          flush()
          out += safeAnchor(url, escapeHtml(url))
          i += url.length
          continue
        }
      }
    }
    text += ch
    i += 1
  }
  flush()
  return out
}

// --- block -------------------------------------------------------------------------------------

function renderCodeBlock(code, lang) {
  const langBadge = lang ? `<span class="md-code-lang">${escapeHtml(lang)}</span>` : ''
  return (
    '<div class="md-codeblock">' +
    langBadge +
    `<pre class="md-pre"><code class="md-code">${escapeHtml(code)}</code></pre>` +
    '</div>'
  )
}

function isFence(line) {
  return /^\s*(?:```|~~~)/.test(line)
}

const HEADING_RE = /^(#{1,4})\s+(.*)$/
const HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/
const QUOTE_RE = /^\s*>/
const LIST_RE = /^(\s*)([-*+]|\d+\.)\s+(.*)$/

function isTableSeparator(line) {
  return /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes('-')
}

function isTableStart(lines, index) {
  if (index + 1 >= lines.length) return false
  if (!lines[index].includes('|')) return false
  return isTableSeparator(lines[index + 1])
}

function stopsParagraph(lines, index) {
  const line = lines[index]
  if (/^\s*$/.test(line)) return true
  return (
    isFence(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    QUOTE_RE.test(line) ||
    LIST_RE.test(line) ||
    isTableStart(lines, index)
  )
}

function renderTable(lines, start) {
  const splitRow = (line) => {
    let trimmed = line.trim()
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
    return trimmed.split('|').map((cell) => cell.trim())
  }
  const header = splitRow(lines[start])
  const align = splitRow(lines[start + 1]).map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return ''
  })
  let index = start + 2
  const body = []
  while (index < lines.length && !/^\s*$/.test(lines[index]) && lines[index].includes('|')) {
    body.push(splitRow(lines[index]))
    index += 1
  }
  const cell = (tag, text, column) => {
    const style = align[column] ? ` style="text-align:${align[column]}"` : ''
    return `<${tag}${style}>${renderInline(text)}</${tag}>`
  }
  const head = `<thead><tr>${header.map((text, column) => cell('th', text, column)).join('')}</tr></thead>`
  const rows = body
    .map((row) => `<tr>${row.map((text, column) => cell('td', text, column)).join('')}</tr>`)
    .join('')
  const tbody = rows ? `<tbody>${rows}</tbody>` : ''
  return {
    html: `<div class="md-table-wrap"><table class="md-table">${head}${tbody}</table></div>`,
    next: index,
  }
}

function buildListTree(items) {
  // Turning the flat item stream into a tree by indent keeps every item, no matter how irregular
  // the indentation is: an item only ever pops the open ancestors whose indent is >= its own, so
  // nothing is silently dropped (the previous stack-free version could lose whole runs of items).
  const root = { children: [] }
  const stack = [{ indent: -1, node: root }]
  for (const item of items) {
    while (stack.length > 1 && stack[stack.length - 1].indent >= item.indent) stack.pop()
    const parent = stack[stack.length - 1].node
    const node = { item, children: [] }
    parent.children.push(node)
    stack.push({ indent: item.indent, node })
  }
  return root.children
}

function renderListChildren(children) {
  let html = ''
  let index = 0
  while (index < children.length) {
    const ordered = children[index].item.ordered
    html += ordered ? '<ol class="md-oll">' : '<ul class="md-ul">'
    while (index < children.length && children[index].item.ordered === ordered) {
      const node = children[index]
      let content = renderInline(node.item.content)
      if (node.item.task !== null) {
        content =
          `<span class="md-task${node.item.task ? ' is-checked' : ''}" role="img" aria-label="${node.item.task ? '已完成' : '未完成'}">${node.item.task ? '☑' : '☐'}</span> ` +
          content
      }
      if (node.children.length > 0) content += renderListChildren(node.children)
      html += `<li class="md-li">${content}</li>`
      index += 1
    }
    html += ordered ? '</ol>' : '</ul>'
  }
  return html
}

function renderList(lines, start) {
  const items = []
  let index = start
  while (index < lines.length) {
    const match = LIST_RE.exec(lines[index])
    if (!match) break
    const indent = match[1].replace(/\t/g, '  ').length
    const ordered = /\d+\./.test(match[2])
    let content = match[3]
    let task = null
    const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(content)
    if (taskMatch) {
      task = taskMatch[1].toLowerCase() === 'x'
      content = taskMatch[2]
    }
    items.push({ indent, ordered, content, task })
    index += 1
  }
  const tree = buildListTree(items)
  return { html: renderListChildren(tree), next: index }
}

const MAX_BLOCK_DEPTH = 16

function renderBlocks(lines, depth = 0) {
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (/^\s*$/.test(line)) {
      i += 1
      continue
    }
    if (isFence(line)) {
      const fenceChar = line.trim()[0]
      const lang = (/^\s*(?:```+|~~~+)\s*([\w+#.-]*)/.exec(line) || [])[1] || ''
      const code = []
      i += 1
      while (i < lines.length && !new RegExp(`^\\s*${fenceChar}{3,}\\s*$`).test(lines[i])) {
        code.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1 // consume the closing fence
      out.push(renderCodeBlock(code.join('\n'), lang))
      continue
    }
    const heading = HEADING_RE.exec(line)
    if (heading) {
      const level = heading[1].length
      out.push(`<h${level} class="md-h md-h${level}">${renderInline(heading[2].trim())}</h${level}>`)
      i += 1
      continue
    }
    if (HR_RE.test(line)) {
      out.push('<hr class="md-hr" />')
      i += 1
      continue
    }
    if (QUOTE_RE.test(line)) {
      const inner = []
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        inner.push(lines[i].replace(/^\s*>\s?/, ''))
        i += 1
      }
      if (depth >= MAX_BLOCK_DEPTH) {
        // Guard against a pathological `> > > …` stack: stop recursing and emit the leftover as text.
        out.push(`<p class="md-p">${inner.map((value) => renderInline(value)).join('<br>')}</p>`)
      } else {
        out.push(`<blockquote class="md-quote">${renderBlocks(inner, depth + 1)}</blockquote>`)
      }
      continue
    }
    if (isTableStart(lines, i)) {
      const table = renderTable(lines, i)
      out.push(table.html)
      i = table.next
      continue
    }
    if (LIST_RE.test(line)) {
      const list = renderList(lines, i)
      out.push(list.html)
      i = list.next
      continue
    }
    const paragraph = []
    while (i < lines.length && !stopsParagraph(lines, i)) {
      paragraph.push(lines[i].trim())
      i += 1
    }
    if (paragraph.length === 0) {
      // A line that stops a paragraph but matched no block above: emit it verbatim so nothing loops.
      paragraph.push(line.trim())
      i += 1
    }
    out.push(`<p class="md-p">${paragraph.map(renderInline).join('<br>')}</p>`)
  }
  return out.join('')
}

/**
 * Render a chat message body to safe HTML wrapped in `.md-body`.
 * @param raw the assistant/user message text.
 * @returns a string containing only escaped text and the controlled tags defined above.
 */
export function renderMarkdown(raw) {
  const source = String(raw ?? '').replace(/\r\n?/g, '\n')
  const body = renderBlocks(source.split('\n'))
  return `<div class="md-body">${body}</div>`
}
