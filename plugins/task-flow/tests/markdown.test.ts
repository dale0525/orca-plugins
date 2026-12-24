import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  escapeHtml,
  isSafeUrl,
  normalizeUrl,
  renderMarkdown,
  schemeOf,
} from '../src/mobile/markdown.js'

// Every `<` in the output must begin one of the fixed, controlled tags. A stray `<` would mean raw
// user markup leaked into the HTML string.
const ALLOWED_TAG = /^<\/?(?:div|p|br|h[1-4]|strong|em|del|code|pre|span|ul|ol|li|blockquote|table|thead|tbody|tr|th|td|hr|a)\b/

function assertOnlySafeTags(html: string): void {
  let index = html.indexOf('<')
  while (index !== -1) {
    const rest = html.slice(index)
    assert.match(rest, ALLOWED_TAG, `unexpected raw tag / stray '<' at: ${rest.slice(0, 40)}`)
    index = html.indexOf('<', index + 1)
  }
  assert.doesNotMatch(html, /href\s*=\s*["']?\s*(?:javascript|data|vbscript):/i, 'dangerous scheme in href')
  // Inline event attributes must never reach a tag. Strip quoted attribute values first so a
  // legitimate escaped quote inside an href (`&quot; onx=&quot;`) is not a false positive.
  const tagsOnly = html.replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, "''")
  assert.doesNotMatch(tagsOnly, /<[a-z][^>]*\son[a-z]+\s*=/i, 'no inline event attribute may reach a tag')
  // Any anchor we did emit must be hardened.
  for (const match of html.matchAll(/<a\b[^>]*>/gi)) {
    assert.match(match[0], /target="_blank"/)
    assert.match(match[0], /rel="noopener noreferrer"/)
  }
}

function assertNoRawDangerousTags(html: string): void {
  assert.doesNotMatch(html, /<(?:script|img|iframe|object|embed|svg)\b/i)
  assertOnlySafeTags(html)
}

test('escapeHtml escapes the five HTML-significant characters', () => {
  assert.equal(escapeHtml(`<a href="x">&'</a>`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;')
  assert.equal(escapeHtml('plain 中文 123'), 'plain 中文 123')
  assert.equal(escapeHtml(undefined as never), '')
})

test('renderMarkdown covers headings h1–h4 with restrained levels', () => {
  const html = renderMarkdown('# 一级\n## 二级\n### 三级\n#### 四级')
  assert.match(html, /<h1 class="md-h md-h1">一级<\/h1>/)
  assert.match(html, /<h2 class="md-h md-h2">二级<\/h2>/)
  assert.match(html, /<h3 class="md-h md-h3">三级<\/h3>/)
  assert.match(html, /<h4 class="md-h md-h4">四级<\/h4>/)
})

test('renderMarkdown covers bold, italic and strikethrough', () => {
  const html = renderMarkdown('**粗体** *斜体* ~~删除~~ __粗体2__ _斜体2_')
  assert.match(html, /<strong>粗体<\/strong>/)
  assert.match(html, /<em>斜体<\/em>/)
  assert.match(html, /<del>删除<\/del>/)
  assert.match(html, /<strong>粗体2<\/strong>/)
  assert.match(html, /<em>斜体2<\/em>/)
})

test('renderMarkdown does not mangle snake_case identifiers', () => {
  const html = renderMarkdown('变量 user_id 与 2_000_000 保持原样')
  assert.match(html, /user_id/)
  assert.match(html, /2_000_000/)
  assert.doesNotMatch(html, /<em>/)
})

test('renderMarkdown renders inline code with escaped contents', () => {
  const html = renderMarkdown('调用 `readFile("a<b>")` 即可')
  assert.match(html, /<code class="md-code-inline">readFile\(&quot;a&lt;b&gt;&quot;\)<\/code>/)
  assertOnlySafeTags(html)
})

test('renderMarkdown renders fenced code blocks with lang badge and escaped body', () => {
  const html = renderMarkdown('```ts\nconst x = 1 < 2 && "ok"\n```')
  assert.match(html, /<div class="md-codeblock">/)
  assert.match(html, /<span class="md-code-lang">ts<\/span>/)
  assert.match(html, /<pre class="md-pre"><code class="md-code">const x = 1 &lt; 2 &amp;&amp; &quot;ok&quot;<\/code><\/pre>/)
  assertOnlySafeTags(html)
})

test('renderMarkdown keeps unclosed fence content as a code block (no crash)', () => {
  const html = renderMarkdown('```\nline one\nline two')
  assert.match(html, /<code class="md-code">line one\nline two<\/code>/)
})

test('renderMarkdown renders unordered, ordered and nested lists', () => {
  const html = renderMarkdown('- a\n- b\n  - b1\n  - b2\n- c')
  assert.match(html, /<ul class="md-ul"><li class="md-li">a<\/li><li class="md-li">b<ul class="md-ul"><li class="md-li">b1<\/li><li class="md-li">b2<\/li><\/ul><\/li><li class="md-li">c<\/li><\/ul>/)
  const ordered = renderMarkdown('1. 一\n2. 二')
  assert.match(ordered, /<ol class="md-oll"><li class="md-li">一<\/li><li class="md-li">二<\/li><\/ol>/)
})

test('renderMarkdown renders task list checkboxes', () => {
  const html = renderMarkdown('- [ ] 待办\n- [x] 已完成\n- [X] 也完成')
  assert.match(html, /<span class="md-task" role="img" aria-label="未完成">☐<\/span> 待办/)
  assert.match(html, /<span class="md-task is-checked" role="img" aria-label="已完成">☑<\/span> 已完成/)
  assert.match(html, /aria-label="已完成">☑<\/span> 也完成/)
})

test('renderMarkdown renders blockquotes', () => {
  const html = renderMarkdown('> 引用一\n> 引用二')
  assert.match(html, /<blockquote class="md-quote"><p class="md-p">引用一<br>引用二<\/p><\/blockquote>/)
})

test('renderMarkdown renders a GFM table wrapped in a scroll container with alignment', () => {
  const html = renderMarkdown('| 名称 | 值 | 说明 |\n| :--- | ---: | :---: |\n| a | 1 | 说明一 |\n| b | 2 | 说明二 |')
  assert.match(html, /<div class="md-table-wrap"><table class="md-table">/)
  assert.match(html, /<th style="text-align:left">名称<\/th>/)
  assert.match(html, /<th style="text-align:right">值<\/th>/)
  assert.match(html, /<th style="text-align:center">说明<\/th>/)
  assert.match(html, /<td style="text-align:left">a<\/td>/)
  assert.match(html, /说明二/)
})

test('renderMarkdown renders horizontal rules', () => {
  assert.match(renderMarkdown('a\n\n---\n\nb'), /<hr class="md-hr" \/>/)
  assert.match(renderMarkdown('***'), /<hr class="md-hr" \/>/)
})

test('renderMarkdown renders safe http/https/mailto links with hardened attributes', () => {
  const html = renderMarkdown('看看 [文档](https://example.com/a?b=1&c=2) 和 [邮箱](mailto:a@b.com) 和 [内网](http://10.0.0.1/x)')
  assert.match(html, /<a class="md-link" href="https:\/\/example\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">文档<\/a>/)
  assert.match(html, /href="mailto:a@b\.com" target="_blank" rel="noopener noreferrer">邮箱<\/a>/)
  assert.match(html, /href="http:\/\/10\.0\.0\.1\/x" target="_blank" rel="noopener noreferrer">内网<\/a>/)
  assertOnlySafeTags(html)
})

test('renderMarkdown linkifies bare https URLs and trims trailing punctuation', () => {
  const html = renderMarkdown('参见 https://example.org/docs. 然后结束')
  assert.match(html, /<a class="md-link" href="https:\/\/example\.org\/docs" target="_blank" rel="noopener noreferrer">https:\/\/example\.org\/docs<\/a>\./)
  assertOnlySafeTags(html)
})

test('renderMarkdown preserves single newlines as <br> and blank lines as paragraphs', () => {
  const html = renderMarkdown('第一行\n第二行\n\n新段落')
  assert.match(html, /第一行<br>第二行/)
  assert.equal((html.match(/<p class="md-p">/g) || []).length, 2)
})

test('renderMarkdown renders [图片]/[image] placeholders without breaking links', () => {
  assert.match(renderMarkdown('[图片]'), /<span class="img-placeholder">\[图片\]<\/span>/)
  assert.match(renderMarkdown('[image]'), /<span class="img-placeholder">\[图片\]<\/span>/)
  assert.match(renderMarkdown('[文档](https://ok.com)'), /<a class="md-link" href="https:\/\/ok\.com"/)
})

test('renderMarkdown handles mixed block + inline nesting', () => {
  const html = renderMarkdown('## 标题 **加粗**\n\n1. 第一步 `npm test`\n2. 第二步 [链接](https://ok.com)\n\n> 引用 **重点**')
  assert.match(html, /<h2 class="md-h md-h2">标题 <strong>加粗<\/strong><\/h2>/)
  assert.match(html, /<li class="md-li">第一步 <code class="md-code-inline">npm test<\/code><\/li>/)
  assert.match(html, /<blockquote class="md-quote">.*<strong>重点<\/strong>.*<\/blockquote>/)
  assertOnlySafeTags(html)
})

test('raw <script> is escaped and never becomes an executable tag', () => {
  const html = renderMarkdown('前 <script>alert("xss")</script> 后')
  assert.doesNotMatch(html, /<script/i)
  assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/)
  assertNoRawDangerousTags(html)
})

test('raw <img onerror>, <iframe> and event attributes stay inert text', () => {
  const html = renderMarkdown('<img src=x onerror="alert(1)"><iframe src="https://evil"></iframe><div onclick="x()">hi</div>')
  assert.doesNotMatch(html, /<img|<iframe|<div onclick/i)
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/)
  assert.match(html, /&lt;iframe src=&quot;/)
  assert.match(html, /&lt;div onclick=&quot;x\(\)&quot;&gt;hi&lt;\/div&gt;/)
  assertNoRawDangerousTags(html)
})

test('javascript:, data: and vbscript: links degrade to plain text (no <a>)', () => {
  for (const scheme of ['javascript:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=', 'vbscript:msgbox(1)']) {
    const html = renderMarkdown(`[点我](${scheme})`)
    assert.doesNotMatch(html, /<a\b/i, scheme)
    assert.doesNotMatch(html, /href=/i, scheme)
    assert.match(html, /点我/, scheme)
    assertOnlySafeTags(html)
  }
})

test('protocol obfuscation is normalized away before the whitelist check', () => {
  const attacks = [
    'java\tscript:alert(1)',
    'java script:alert(1)',
    '\njavascript:alert(1)',
    '\t JAVASCRIPT:alert(1)',
    'jAvAsCrIpT:alert(1)',
    '&#106;avascript:alert(1)',
    'jav&#x61;script:alert(1)',
    'java\u0000script:alert(1)',
  ]
  for (const attack of attacks) {
    const html = renderMarkdown(`[x](${attack})`)
    assert.doesNotMatch(html, /<a\b/i, attack)
    assert.doesNotMatch(html, /href\s*=\s*["']?\s*javascript:/i, attack)
    assertOnlySafeTags(html)
  }
})

test('schemeOf collapses spaces/controls and isSafeUrl only allows the three schemes', () => {
  assert.equal(schemeOf('  HTTPS://Example.com '), 'https')
  assert.equal(schemeOf('java\tscript:alert(1)'), 'javascript')
  assert.equal(schemeOf('java script:alert(1)'), 'javascript')
  assert.equal(schemeOf('\u0000javascript:alert(1)'), 'javascript')
  assert.equal(schemeOf('mailto:a@b.com'), 'mailto')
  assert.equal(isSafeUrl('https://ok.com'), true)
  assert.equal(isSafeUrl('http://ok.com'), true)
  assert.equal(isSafeUrl('mailto:a@b.com'), true)
  assert.equal(isSafeUrl('javascript:alert(1)'), false)
  assert.equal(isSafeUrl('data:text/html,x'), false)
  assert.equal(isSafeUrl('vbscript:x'), false)
  assert.equal(isSafeUrl('/relative/path'), false)
  assert.equal(isSafeUrl('ftp://x'), false)
})

test('normalizeUrl strips control characters and surrounding whitespace', () => {
  assert.equal(normalizeUrl('  https://ok.com/a \n'), 'https://ok.com/a')
  assert.equal(normalizeUrl('https://ok.com/\u0001x'), 'https://ok.com/x')
})

test('a link label carrying raw markup is escaped inside a safe anchor', () => {
  const html = renderMarkdown('[<script>alert(1)</script>](https://ok.com)')
  assert.doesNotMatch(html, /<script/i)
  assert.match(html, /<a class="md-link" href="https:\/\/ok\.com"[^>]*>&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/a>/)
  assertOnlySafeTags(html)
})

test('dangerous scheme hidden in an escaped label link stays safe', () => {
  const html = renderMarkdown('[<img src=x onerror=alert(1)>](javascript:alert(1))')
  assert.doesNotMatch(html, /<img|<a\b/i)
  assertNoRawDangerousTags(html)
})

test('long code lines, long URLs and wide tables render without throwing', () => {
  const longLine = 'x'.repeat(2000)
  const longUrl = `https://example.com/${'a'.repeat(1500)}`
  const html = renderMarkdown(
    ['```', longLine, '```', '', `[长链接](${longUrl})`, '', `| ${'列'.repeat(50)} | 值 |`, '| --- | --- |', `| ${longLine} | 1 |`].join('\n'),
  )
  assert.match(html, /md-codeblock/)
  assert.match(html, /md-table-wrap/)
  assert.match(html, /<a class="md-link"/)
  assertOnlySafeTags(html)
})

test('empty and whitespace-only messages render an empty md-body', () => {
  assert.equal(renderMarkdown(''), '<div class="md-body"></div>')
  assert.equal(renderMarkdown('   \n\n  '), '<div class="md-body"></div>')
})

test('link URL with an embedded quote cannot break out of the href attribute', () => {
  const html = renderMarkdown('[x](https://ok.com/" onmouseover="alert(1))')
  const tag = /<a\b[^>]*>/.exec(html)
  assert.ok(tag, 'an anchor was rendered')
  const matches = /^<a class="md-link" href="([^"]*)" target="_blank" rel="noopener noreferrer">$/.exec(tag[0])
  assert.ok(matches, `anchor carries only the controlled attributes, got: ${tag[0]}`)
  assert.doesNotMatch(matches[1], /["<>]/, 'the href value contains no raw quote or tag delimiters')
  assertOnlySafeTags(html)
})

test('P1-1 irregular list indentation never drops items', () => {
  const shallow = renderMarkdown('  - a\n- b')
  assert.match(shallow, /<li class="md-li">a<\/li>/)
  assert.match(shallow, /<li class="md-li">b<\/li>/)

  const irregular = renderMarkdown('- a\n    - deep\n  - mid\n- b')
  for (const text of ['a', 'deep', 'mid', 'b']) assert.ok(irregular.includes(text), `${text} survived`)
  assert.match(irregular, /<li class="md-li">deep<\/li>/)
  assert.match(irregular, /<li class="md-li">mid<\/li>/)
  assert.match(irregular, /<li class="md-li">b<\/li>/)

  const messy = renderMarkdown('- a\n      - x\n  - y\n    - z\n- b')
  for (const text of ['a', 'x', 'y', 'z', 'b']) assert.ok(messy.includes(text), `${text} survived`)
  assert.equal((messy.match(/<li class="md-li">/g) || []).length, 5, 'every list line is emitted')

  assertOnlySafeTags(shallow)
  assertOnlySafeTags(irregular)
  assertOnlySafeTags(messy)
})

test('P1-2 bare URL excludes CJK/full-width punctuation and keeps following prose', () => {
  // Exact mock string (mobile-mock.js seedChat chat-root).
  const mock = renderMarkdown(
    '参考 [断点续传规范](https://example.com/specs/resume) 与裸链接 https://example.com/docs/retry。',
  )
  assert.match(mock, /href="https:\/\/example\.com\/docs\/retry"/)
  assert.match(mock, /<\/a>。/)
  assert.doesNotMatch(mock, /href="[^"]*[。，、；：！？][^"]*"/)

  const prose = renderMarkdown('https://example.com/a，后面是正文')
  assert.match(prose, /href="https:\/\/example\.com\/a"/)
  assert.match(prose, /<\/a>，后面是正文/)

  const empty = renderMarkdown('http://')
  assert.doesNotMatch(empty, /<a\b/)
  assert.match(empty, /http:\/\//)

  assertOnlySafeTags(mock)
  assertOnlySafeTags(prose)
  assertOnlySafeTags(empty)
})

test('P1-3 a link label containing a bare URL does not nest anchors', () => {
  const html = renderMarkdown('[参考 https://b.com](https://a.com)')
  assert.equal((html.match(/<a\b/g) || []).length, 1)
  assert.match(html, /href="https:\/\/a\.com"[^>]*>参考 https:\/\/b\.com<\/a>/)
  assert.doesNotMatch(html, /<a\b[^>]*>[^<]*<a\b/)
  assertOnlySafeTags(html)
})

test('P2-1 isSafeUrl rejects space-split schemes and empty authorities', () => {
  assert.equal(isSafeUrl('ht tp://example.com'), false)
  assert.equal(isSafeUrl('http :foo'), false)
  assert.equal(isSafeUrl('http\u00a0://evil.com'), false)
  assert.equal(isSafeUrl('https:alert(1)'), false)
  assert.equal(isSafeUrl('http://'), false)
  // reviewer-requested direct assertions plus the obfuscation family
  assert.equal(isSafeUrl('\njavascript:alert(1)'), false)
  assert.equal(isSafeUrl('&#106;avascript:alert(1)'), false)
  assert.equal(isSafeUrl('jav&#x61;script:alert(1)'), false)
  assert.equal(isSafeUrl(' https://ok.com '), true)
  assert.equal(isSafeUrl('HTTP://OK.COM'), true)
  assert.equal(isSafeUrl('mailto:a@b.com'), true)
})

test('P2-2 extremely deep blockquote does not overflow the stack', () => {
  let html: string | undefined
  assert.doesNotThrow(() => {
    html = renderMarkdown('> '.repeat(15000) + 'hi')
  })
  assert.ok(html !== undefined)
  assert.ok(html.includes('hi'))
  assert.ok((html.match(/<blockquote/g) || []).length <= 16, 'nesting is capped at 16')
  assertOnlySafeTags(html)
})
