/**
 * The LAN reader surface, and the BookReader source rule that consumes it.
 *
 * Two things can break this feature, and only one of them shows up as a failed
 * assertion somewhere else:
 *
 * 1. The projection stops being right — chapters come out in the wrong order, or
 *    an event is dropped. Ordinary unit tests cover that.
 * 2. The markup and the shipped source rule drift apart. Renaming `h1.book-name`
 *    in the renderer leaves the rule matching nothing; BookReader then imports a
 *    book with a blank name and an empty TOC, and **nothing on the Host side
 *    reports an error** — the response was a perfectly valid HTML page. So the
 *    rule is parsed out of `docs/bookreader-source.json` and every one of its
 *    selectors is matched against the real rendered HTML here, with a small
 *    matcher that supports exactly the CSS the rule uses.
 *
 * The rule is read from the shipped file rather than restated in the test on
 * purpose: a copy in the test would drift in lockstep with nothing.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import {
  NOVEL_READER_PREFIX,
  NOVEL_SOURCE_PREFIX,
  createNovelReaderHandler,
  createSourceOriginResolver,
  findChapter,
  parseNovelReaderPath,
  projectNovel,
  renderBookPage,
  renderChapterPage,
  renderNotFoundPage,
  renderShelfPage,
  renderSourceJson,
} from '../../../plugins/novel-workbench/runtime/core/src/novel-reader.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const SOURCE_RULE = JSON.parse(readFileSync(resolve(REPO_ROOT, 'docs/bookreader-source.json'), 'utf8'))[0]

/**
 * A fixture work in the shape `buildWorkIndex` produces.
 *
 * Two volumes, deliberately out of blueprint order in `units` and out of event
 * order inside the second unit, so a projection that ignores either sort key
 * fails instead of accidentally passing.
 *
 * @returns {object} an index.
 */
function fixtureIndex() {
  const event = (unitId, ordinal, text) => ({
    unit_id: unitId,
    ordinal,
    outline_text: `outline ${ordinal}`,
    word_count: [...text].length,
    body: `\n${text}\n`,
  })
  return {
    book: { title: '试作', genre: '都市', premise: '一句简介。\n\n第二段简介。' },
    blueprint: { volumes: [{ id: 'vol_b', order: 2 }, { id: 'vol_a', order: 1 }] },
    units: [
      { id: 'unit_b1', volume_id: 'vol_b', order: 1, title: '乙卷第一单元' },
      { id: 'unit_a2', volume_id: 'vol_a', order: 2, title: '甲卷第二单元' },
      { id: 'unit_a1', volume_id: 'vol_a', order: 1, title: '甲卷第一单元' },
      { id: 'unit_empty', volume_id: 'vol_a', order: 3, title: '未落笔' },
    ],
    events: [
      event('unit_b1', 1, '乙卷正文。'),
      event('unit_a2', 2, '甲二之二。'),
      event('unit_a2', 1, '甲二之一。'),
      event('unit_a1', 1, '甲一正文。'),
    ],
  }
}

// ---------------------------------------------------------------------------
// A minimal CSS matcher: exactly the subset the source rule uses.
//
// Supported: `tag`, `.class`, `#id`, compounds of those, descendant (space) and
// child (`>`) combinators, and `:last-child`. Anything else throws, so a rule
// that starts using a selector this matcher cannot check fails loudly instead of
// being silently waved through.
// ---------------------------------------------------------------------------

/**
 * Parse the generated HTML into a flat element list with parent links.
 *
 * Void elements are tracked because the pages carry `<meta>` in `<head>`; a
 * parser that pushed them onto the stack would never pop them and every element
 * after would end up nested inside a meta tag.
 *
 * @param {string} html - markup produced by the renderers.
 * @returns {Array<object>} elements in document order.
 */
function parseHtml(html) {
  const VOID_TAGS = new Set(['meta', 'link', 'br', 'hr', 'img', 'input'])
  const elements = []
  const stack = []
  const tagPattern = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z-]+\s*=\s*"[^"]*")*)\s*(\/?)>/g
  let match
  while ((match = tagPattern.exec(html)) !== null) {
    const [, closing, tag, attributes, selfClosing] = match
    if (closing === '/') {
      stack.pop()
      continue
    }
    const id = /\bid\s*=\s*"([^"]*)"/.exec(attributes)
    const className = /\bclass\s*=\s*"([^"]*)"/.exec(attributes)
    const attrs = {}
    for (const attribute of attributes.matchAll(/([a-zA-Z-]+)\s*=\s*"([^"]*)"/g)) attrs[attribute[1]] = attribute[2]
    const node = {
      tag: tag.toLowerCase(),
      id: id === null ? '' : id[1],
      classes: className === null ? [] : className[1].split(/\s+/).filter(Boolean),
      attrs,
      parent: stack.length === 0 ? null : stack[stack.length - 1],
      children: [],
    }
    if (node.parent !== null) node.parent.children.push(node)
    elements.push(node)
    if (selfClosing !== '/' && !VOID_TAGS.has(node.tag)) stack.push(node)
  }
  return elements
}

/**
 * Does one compound selector (`h1.book-name`) match this element?
 * @param {object} element - parsed element.
 * @param {string} compound - the compound.
 * @returns {boolean} whether it matches.
 */
function matchesCompound(element, compound) {
  const lastChild = compound.endsWith(':last-child')
  const body = lastChild ? compound.slice(0, -':last-child'.length) : compound
  if (!/^[a-zA-Z0-9.#_-]*$/.test(body)) throw new Error(`unsupported selector: ${compound}`)
  const parts = body.match(/^([a-zA-Z][a-zA-Z0-9]*)?((?:[.#][A-Za-z0-9_-]+)*)$/)
  if (parts === null) throw new Error(`unsupported selector: ${compound}`)
  if (parts[1] !== undefined && element.tag !== parts[1].toLowerCase()) return false
  for (const token of parts[2].match(/[.#][A-Za-z0-9_-]+/g) ?? []) {
    if (token.startsWith('#') && element.id !== token.slice(1)) return false
    if (token.startsWith('.') && !element.classes.includes(token.slice(1))) return false
  }
  if (lastChild && element.parent !== null
    && element.parent.children[element.parent.children.length - 1] !== element) return false
  return true
}

/**
 * Split a selector into compounds plus the combinator joining each pair.
 * @param {string} selector - e.g. `ul.toc > li` or `ul.toc li:last-child a`.
 * @returns {{compounds: string[], combinators: string[]}} the parsed form.
 */
function splitSelector(selector) {
  const tokens = selector.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/)
  const compounds = []
  const combinators = []
  for (const token of tokens) {
    if (token === '>') {
      combinators[compounds.length - 1] = '>'
      continue
    }
    if (compounds.length > 0) combinators[compounds.length - 1] ??= ' '
    compounds.push(token)
  }
  return { compounds, combinators }
}

/**
 * Match a selector against a root element's subtree.
 * @param {object} root - parsed element acting as the scope.
 * @param {string} selector - the selector.
 * @returns {object[]} matching elements in document order.
 */
function selectAll(root, selector) {
  const { compounds, combinators } = splitSelector(selector)
  const descendants = []
  const walk = (node) => {
    for (const child of node.children) {
      descendants.push(child)
      walk(child)
    }
  }
  walk(root)

  let current = descendants.filter((element) => matchesCompound(element, compounds[compounds.length - 1]))
  for (let index = compounds.length - 2; index >= 0; index -= 1) {
    const combinator = combinators[index] ?? ' '
    const parentSelector = compounds[index]
    current = current.filter((element) => {
      let candidate = element.parent
      while (candidate !== null && candidate !== root) {
        if (matchesCompound(candidate, parentSelector)) return true
        if (combinator === '>') return false
        candidate = candidate.parent
      }
      return false
    })
  }
  // Restore document order: the backward walk above does not preserve it.
  return descendants.filter((element) => current.includes(element))
}

/** The parsed `<body>` of a rendered page. */
function bodyOf(html) {
  const elements = parseHtml(html)
  const body = elements.find((element) => element.tag === 'body')
  assert.notEqual(body, undefined, 'every rendered page must have a body')
  return body
}

/**
 * Split one `@CSS:<selector>@<last>` rule.
 *
 * A rule read by `getElements` (the TOC list rule) has no trailing field: the
 * whole remainder is the selector. A rule read by `getString` (name, URL, intro)
 * must name one, because BookReader splits at the last `@` and treats what
 * follows as the field to extract from each matched element.
 *
 * @param {string} rule - the rule text from the source JSON.
 * @returns {{selector: string, last: string}} its two halves; `last` is empty for a list rule.
 */
function parseCssRule(rule) {
  assert.ok(rule.startsWith('@CSS:'), `source rule must use @CSS:, saw ${rule}`)
  const body = rule.slice('@CSS:'.length)
  const at = body.lastIndexOf('@')
  if (at === -1) return { selector: body, last: '' }
  return { selector: body.slice(0, at), last: body.slice(at + 1) }
}

// ---------------------------------------------------------------------------
// Path parsing
// ---------------------------------------------------------------------------

test('a book path and a chapter path are recognised, and nothing else is', () => {
  assert.deepEqual(parseNovelReaderPath('/novels/demo-novel'), { kind: 'book', workId: 'demo-novel' })
  assert.deepEqual(
    parseNovelReaderPath('/novels/demo-novel/unit_v01_u01/001'),
    { kind: 'chapter', workId: 'demo-novel', unitId: 'unit_v01_u01', ordinal: 1 },
  )
  // A trailing slash is the same book: a reader pasting the URL must not 404.
  assert.deepEqual(parseNovelReaderPath('/novels/demo-novel/'), { kind: 'book', workId: 'demo-novel' })
})

test('the shelf path is recognised, with or without a trailing slash', () => {
  assert.deepEqual(parseNovelReaderPath('/novels'), { kind: 'shelf' })
  assert.deepEqual(parseNovelReaderPath('/novels/'), { kind: 'shelf' })
})

test('paths that could escape the works directory are refused, not sanitised', () => {
  for (const pathname of [
    '/novels//',
    '/novels/..',
    '/novels/../works',
    '/novels/demo-novel/../../etc/passwd',
    '/novels/demo-novel/unit_v01_u01',
    '/novels/demo-novel/unit_v01_u01/001/extra',
    '/novels/demo-novel/unit_v01_u01/abc',
    '/novels/示例作品',
    '/other/demo-novel',
  ]) {
    assert.equal(parseNovelReaderPath(pathname), null, `${pathname} must not resolve to a surface`)
  }
})

// ---------------------------------------------------------------------------
// Projection
// ---------------------------------------------------------------------------

test('chapters follow volume order, then unit order, then event ordinal', () => {
  const novel = projectNovel({ index: fixtureIndex(), workId: 'demo' })
  assert.deepEqual(
    novel.chapters.map((chapter) => `${chapter.unitId}/${chapter.ordinal}`),
    ['unit_a1/1', 'unit_a2/1', 'unit_a2/2', 'unit_b1/1'],
  )
  assert.deepEqual(novel.chapters.map((chapter) => chapter.number), [1, 2, 3, 4])
})

test('a unit with no prose contributes no chapter', () => {
  const novel = projectNovel({ index: fixtureIndex(), workId: 'demo' })
  assert.equal(novel.chapters.some((chapter) => chapter.unitId === 'unit_empty'), false)
})

test('chapter links are root-absolute so the client cannot resolve them one segment short', () => {
  const novel = projectNovel({ index: fixtureIndex(), workId: 'demo' })
  for (const chapter of novel.chapters) {
    assert.ok(chapter.href.startsWith(`${NOVEL_READER_PREFIX}/demo/`), chapter.href)
  }
  assert.equal(novel.chapters[0].href, '/novels/demo/unit_a1/001')
})

test('prose anchors are stripped from the served text', () => {
  const index = fixtureIndex()
  index.events[0].body = '\n开场。〖char:char_lead〗\n\n收尾。〖fs:fs_one·plant〗\n'
  const novel = projectNovel({ index, workId: 'demo' })
  const chapter = findChapter(novel, 'unit_b1', 1)
  assert.equal(chapter.body.includes('〖'), false)
  assert.equal(chapter.body.includes('开场。'), true)
})

test('a work with no canon title falls back to its directory name, and carries no chapters', () => {
  const novel = projectNovel({ index: {}, workId: 'demo' })
  assert.equal(novel.title, 'demo')
  assert.deepEqual(novel.chapters, [])
})

// ---------------------------------------------------------------------------
// The rendered pages, against the shipped source rule
// ---------------------------------------------------------------------------

test('the book page answers every selector the info rule names', () => {
  const novel = projectNovel({ index: fixtureIndex(), workId: 'demo' })
  const body = bodyOf(renderBookPage({ novel }))
  const info = SOURCE_RULE.ruleBookInfo
  for (const field of ['name', 'author', 'kind', 'intro', 'lastChapter']) {
    const { selector, last } = parseCssRule(info[field])
    // An info field is read with `getString`, which splits at the last `@`; a rule
    // with no trailing field would be read as a bare selector and return nothing.
    assert.notEqual(last, '', `ruleBookInfo.${field} must name a field to extract`)
    assert.equal(selectAll(body, selector).length > 0, true, `ruleBookInfo.${field} matched nothing: ${selector}`)
  }
})

test('the book page is also the TOC page, so tocUrl stays empty', () => {
  const novel = projectNovel({ index: fixtureIndex(), workId: 'demo' })
  const body = bodyOf(renderBookPage({ novel }))
  // BookReader reuses the info response as the TOC only when tocUrl resolves back
  // to the info URL, which an empty rule does. A non-empty tocUrl would make the
  // client fetch a second page this surface does not serve.
  assert.equal(SOURCE_RULE.ruleBookInfo.tocUrl, '')

  const listRule = parseCssRule(SOURCE_RULE.ruleToc.chapterList)
  const rows = selectAll(body, listRule.selector)
  assert.equal(rows.length, novel.chapters.length, 'every chapter needs exactly one TOC row')

  // The name and URL rules are evaluated per row, not against the whole document.
  const nameRule = parseCssRule(SOURCE_RULE.ruleToc.chapterName)
  const urlRule = parseCssRule(SOURCE_RULE.ruleToc.chapterUrl)
  const parsed = rows.map((row) => ({
    title: selectAll(row, nameRule.selector)[0]?.tag,
    href: selectAll(row, urlRule.selector)[0],
  }))
  for (const row of parsed) {
    assert.equal(row.title, 'a', 'each row must expose an anchor for the name rule')
    assert.notEqual(row.href, undefined, 'each row must expose an anchor for the URL rule')
  }
})

test('every TOC row points at a chapter page that renders its own prose', () => {
  const novel = projectNovel({ index: fixtureIndex(), workId: 'demo' })
  const bookBody = bodyOf(renderBookPage({ novel }))
  const listRule = parseCssRule(SOURCE_RULE.ruleToc.chapterList)
  const urlRule = parseCssRule(SOURCE_RULE.ruleToc.chapterUrl)
  const contentRule = parseCssRule(SOURCE_RULE.ruleContent.content)

  const rows = selectAll(bookBody, listRule.selector)
  assert.equal(rows.length, 4)
  for (const [index, row] of rows.entries()) {
    const target = parseNovelReaderPath(selectAll(row, urlRule.selector)[0].attrs.href)
    assert.notEqual(target, null, `TOC row ${index} href does not address a chapter`)
    assert.equal(target.kind, 'chapter')
    const chapter = findChapter(novel, target.unitId, target.ordinal)
    assert.notEqual(chapter, null, `TOC row ${index} points at a chapter that does not exist`)
    const chapterBody = bodyOf(renderChapterPage({ novel, chapter }))
    const content = selectAll(chapterBody, contentRule.selector)
    assert.equal(content.length, 1, 'the content rule must match exactly one block')
    assert.ok(content[0].children.length > 0, 'the content block must carry paragraphs')
  }
})

test('a missing chapter renders a page that carries no prose', () => {
  const html = renderNotFoundPage('没有这一章。')
  assert.ok(html.includes('没有这一章。'))
  assert.equal(html.includes('id="content"'), false)
})

// ---------------------------------------------------------------------------
// The shelf, which is how the client finds books without adding a URL by hand
// ---------------------------------------------------------------------------

test('the shelf page answers every selector the explore rule names', () => {
  const novels = [
    projectNovel({ index: fixtureIndex(), workId: 'demo' }),
    { ...projectNovel({ index: fixtureIndex(), workId: 'other' }), title: '另一本' },
  ]
  const body = bodyOf(renderShelfPage({ novels }))
  const html = renderShelfPage({ novels })
  const explore = SOURCE_RULE.ruleExplore

  const listRule = parseCssRule(explore.bookList)
  const rows = selectAll(body, listRule.selector)
  assert.equal(rows.length, novels.length, 'every work needs exactly one shelf row')

  // Name, author and URL are evaluated per row, the same way `getSearchItem` does.
  const nameRule = parseCssRule(explore.name)
  const authorRule = parseCssRule(explore.author)
  const urlRule = parseCssRule(explore.bookUrl)
  for (const [index, row] of rows.entries()) {
    const name = selectAll(row, nameRule.selector)[0]
    const author = selectAll(row, authorRule.selector)[0]
    const href = selectAll(row, urlRule.selector)[0]
    assert.equal(name?.tag, 'a', `shelf row ${index} must expose an anchor for the name rule`)
    // The matcher keeps no text nodes, so the title is checked against the markup.
    assert.ok(html.includes(`>${novels[index].title}</a>`), `shelf row ${index} must carry its title as anchor text`)
    assert.notEqual(author, undefined, `shelf row ${index} must expose the author`)
    assert.notEqual(href?.attrs.href, undefined, `shelf row ${index} must expose a book URL`)
  }
})

test('every shelf row points at a book page that the info rule can read', () => {
  const novel = projectNovel({ index: fixtureIndex(), workId: 'demo' })
  const body = bodyOf(renderShelfPage({ novels: [novel] }))
  const urlRule = parseCssRule(SOURCE_RULE.ruleExplore.bookUrl)
  const href = selectAll(body, urlRule.selector)[0].attrs.href

  const target = parseNovelReaderPath(href)
  assert.notEqual(target, null, `shelf href ${href} does not address a book`)
  assert.equal(target.kind, 'book')
  assert.equal(target.workId, 'demo')

  // The explore row hands the client a URL; the book page is what it opens next.
  const bookBody = bodyOf(renderBookPage({ novel: projectNovel({ index: fixtureIndex(), workId: 'demo' }) }))
  const nameRule = parseCssRule(SOURCE_RULE.ruleBookInfo.name)
  assert.equal(selectAll(bookBody, nameRule.selector).length > 0, true)
})

test('the explore rule is a JSON kind list, so the client needs no script to list it', () => {
  // `BookSource.exploreKinds()` parses a JSON array of kinds directly; anything
  // else it treats as `title::url` text or a script. A bare string here would
  // silently produce one kind per line with no URL.
  const kinds = JSON.parse(SOURCE_RULE.exploreUrl)
  assert.ok(Array.isArray(kinds) && kinds.length > 0, 'exploreUrl must be a non-empty JSON array')
  for (const kind of kinds) {
    assert.equal(typeof kind.title, 'string')
    assert.equal(typeof kind.url, 'string')
    // A relative URL is resolved against `bookSourceUrl` by `AnalyzeUrl`, so it
    // stays correct when the Host moves to another address.
    assert.ok(kind.url.startsWith('/'), `kind url should be root-relative: ${kind.url}`)
  }
  assert.equal(SOURCE_RULE.enabledExplore, true, 'the source must be listed on the 发现 page')
})

// ---------------------------------------------------------------------------
// The served source JSON, which is what makes the address importable
// ---------------------------------------------------------------------------

test('the served source names the origin it was given, and keeps every path relative', () => {
  const served = JSON.parse(renderSourceJson({ origin: 'http://192.168.1.5:10000' }))[0]
  assert.equal(served.bookSourceUrl, 'http://192.168.1.5:10000')
  // Everything the client resolves against the source URL must stay relative, or
  // a re-import from another address would still fetch the old host.
  assert.equal(served.ruleBookInfo.tocUrl, '')
  for (const kind of JSON.parse(served.exploreUrl)) {
    assert.ok(kind.url.startsWith('/'), `kind url must be relative: ${kind.url}`)
  }
})

test('the served source carries every rule the shipped file carries', () => {
  // The shipped file is the readable reference; the served copy is what clients
  // actually import. A field added to one and not the other means the reference
  // describes a source nobody installs. `bookSourceUrl` and `lastUpdateTime` are
  // excluded: both are per-request by design.
  const served = JSON.parse(renderSourceJson({ origin: 'http://host:1' }))[0]
  for (const field of ['bookSourceName', 'bookUrlPattern', 'exploreUrl', 'enabledExplore']) {
    assert.equal(served[field], SOURCE_RULE[field], `${field} drifted from docs/bookreader-source.json`)
  }
  for (const rule of ['ruleExplore', 'ruleBookInfo', 'ruleToc', 'ruleContent']) {
    assert.deepEqual(served[rule], SOURCE_RULE[rule], `${rule} drifted from docs/bookreader-source.json`)
  }
})

test('the served source is newer on every request, so re-importing replaces the old entry', () => {
  // `importSources` marks a source `Existing` (unselected) unless its
  // `lastUpdateTime` is newer than the stored one, which would make re-importing
  // after an address change silently do nothing.
  const first = JSON.parse(renderSourceJson({ origin: 'http://a:1' }))[0]
  const second = JSON.parse(renderSourceJson({ origin: 'http://b:2' }))[0]
  assert.ok(second.lastUpdateTime >= first.lastUpdateTime)
  assert.equal(typeof second.lastUpdateTime, 'number')
})

test('the source route bakes in the LAN origin, not the request Host', async () => {
  // The Host header names the loopback upstream here: `lan-access`
  // rewrites it (`forwardHeaders` sets `host = upstreamAuthority`) and adds no
  // `x-forwarded-host`. Baking it in would point every client request back at the
  // phone itself, which is exactly the failure this test guards.
  const handler = createNovelReaderHandler({
    workspaceRoot: () => REPO_ROOT,
    sourceOrigin: () => 'http://192.168.1.5:10000',
  })
  const call = (headers) => new Promise((resolve) => {
    const res = {
      status: 0, headers: {}, body: '',
      writeHead(status, responseHeaders) { this.status = status; this.headers = responseHeaders ?? {} },
      end(body) { this.body = body ?? ''; resolve(this) },
    }
    handler({ method: 'GET', url: NOVEL_SOURCE_PREFIX, headers }, res)
  })

  const served = await call({ host: '127.0.0.1:3080' })
  assert.equal(served.status, 200)
  assert.match(served.headers['content-type'], /application\/json/)
  assert.equal(JSON.parse(served.body)[0].bookSourceUrl, 'http://192.168.1.5:10000')
})

test('the source route refuses to answer when no LAN origin is resolvable', async () => {
  const handler = createNovelReaderHandler({ workspaceRoot: () => REPO_ROOT, sourceOrigin: () => '' })
  const res = {
    status: 0, body: '',
    writeHead(status) { this.status = status },
    end(body) { this.body = body ?? '' },
  }
  await handler({ method: 'GET', url: NOVEL_SOURCE_PREFIX, headers: { host: '127.0.0.1:3080' } }, res)
  // A source whose `bookSourceUrl` is empty imports as an unusable entry; failing
  // loudly here is what makes the misconfiguration visible.
  assert.equal(res.status, 500)
})

test('the origin resolver prefers the override, then the first non-internal IPv4', () => {
  const ifaces = () => ({
    lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    en0: [
      { family: 'IPv6', address: 'fe80::1', internal: false },
      { family: 'IPv4', address: '192.168.123.230', internal: false },
    ],
  })
  assert.equal(createSourceOriginResolver(ifaces, {})(), 'http://192.168.123.230:10000')
  assert.equal(
    createSourceOriginResolver(ifaces, { NOVEL_WORKBENCH_READER_ORIGIN: 'http://10.0.0.9:8080/' })(),
    'http://10.0.0.9:8080',
    'the override wins and loses its trailing slash',
  )
  assert.equal(
    createSourceOriginResolver(() => ({ lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }] }), {})(),
    '',
    'no LAN interface means no answer, rather than a loopback address a phone cannot reach',
  )
})

// ---------------------------------------------------------------------------
// Which checkout a work is read from
//
// Prose is often written in a linked worktree, and a worktree holds its own copy
// of the same work. Reading only the main checkout serves a stale manuscript and
// says nothing about it, so the surface reads whichever copy is newest — per work,
// because worktrees are per-work branches.
// ---------------------------------------------------------------------------

/**
 * Build a throwaway checkout tree with prose files of controlled mtimes.
 *
 * @param {Record<string, number>} works - work id to the mtime of its newest prose.
 * @returns {Promise<string>} the tree root.
 */
async function fixtureCheckout(works) {
  const root = await mkdtemp(join(tmpdir(), 'dn-reader-'))
  for (const [workId, mtime] of Object.entries(works)) {
    const unitDir = join(root, 'works', workId, '01_novel', 'events', 'unit_v01_u01')
    await mkdir(unitDir, { recursive: true })
    const file = join(unitDir, '001.md')
    await writeFile(file, `---\nordinal: 1\n---\n\n${workId} 的正文。\n`)
    await utimes(file, mtime / 1000, mtime / 1000)
  }
  return root
}

test('the newest copy of a work wins, and each work is decided on its own', async () => {
  // demo-novel's newest prose is in the worktree; demo-two's is in the main checkout.
  const main = await fixtureCheckout({ 'demo-novel': 1_000, 'demo-two': 5_000 })
  const worktree = await fixtureCheckout({ 'demo-novel': 9_000, 'demo-two': 2_000 })
  const readFrom = []
  const handler = createNovelReaderHandler({
    workspaceRoot: () => main,
    sourceOrigin: () => 'http://host:1',
    listCheckouts: async () => [main, worktree],
    // Record which checkout each work was read from, then answer "no prose" so the
    // shelf stays cheap; the assertion is about the choice, not the projection.
    buildIndex: async ({ workspaceRoot: checkout, absoluteProject }) => {
      readFrom.push([absoluteProject.slice(checkout.length), checkout === main ? 'main' : 'worktree'])
      return { index: {} }
    },
  })
  const res = {
    status: 0, body: '',
    writeHead(status) { this.status = status },
    end(body) { this.body = body ?? '' },
  }
  await handler({ method: 'GET', url: '/novels', headers: {} }, res)

  assert.deepEqual(readFrom.sort(), [
    ['/works/demo-novel', 'worktree'],
    ['/works/demo-two', 'main'],
  ])
})

test('a work that exists only in a worktree still reaches the shelf', async () => {
  // A book being written before it is merged must be visible while it is newest.
  const main = await fixtureCheckout({ 'demo-novel': 1_000 })
  const worktree = await fixtureCheckout({ 'demo-two': 9_000 })
  const handler = createNovelReaderHandler({
    workspaceRoot: () => main,
    sourceOrigin: () => 'http://host:1',
    listCheckouts: async () => [main, worktree],
    buildIndex: async ({ absoluteProject }) => ({
      index: {
        book: { title: absoluteProject.split('/').pop() },
        blueprint: { volumes: [] },
        units: [{ id: 'unit_v01_u01', volume_id: 'vol_1', order: 1, title: '第一单元' }],
        events: [{
          unit_id: 'unit_v01_u01',
          ordinal: 1,
          outline_text: 'outline 1',
          word_count: 4,
          body: '\n正文一段。\n',
        }],
      },
    }),
  })
  const res = {
    status: 0, body: '',
    writeHead(status) { this.status = status },
    end(body) { this.body = body ?? '' },
  }
  await handler({ method: 'GET', url: '/novels', headers: {} }, res)

  assert.equal(res.status, 200)
  assert.ok(res.body.includes('demo-two'), 'a worktree-only work must appear on the shelf')
  assert.ok(res.body.includes('demo-novel'))
})

test('the main checkout wins a tie, so a merged work reads the same either way', async () => {
  // After a merge the two copies are identical; preferring the main checkout keeps
  // the choice stable instead of depending on directory iteration order.
  const main = await fixtureCheckout({ 'demo-novel': 7_000 })
  const worktree = await fixtureCheckout({ 'demo-novel': 7_000 })
  const seen = []
  const handler = createNovelReaderHandler({
    workspaceRoot: () => main,
    sourceOrigin: () => 'http://host:1',
    listCheckouts: async () => [main, worktree],
    buildIndex: async ({ workspaceRoot: checkout }) => {
      seen.push(checkout === main ? 'main' : 'worktree')
      return { index: {} }
    },
  })
  const res = { status: 0, body: '', writeHead(s) { this.status = s }, end(b) { this.body = b ?? '' } }
  await handler({ method: 'GET', url: '/novels', headers: {} }, res)
  assert.deepEqual(seen, ['main'])
})

test('the default resolver reads the main checkout and its worktrees from git metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-reader-git-'))
  try {
    await mkdir(join(root, '.git', 'worktrees', 'wt-1'), { recursive: true })
    await mkdir(join(root, 'works', 'demo'), { recursive: true })
    const worktree = join(root, '.worktrees', 'wt-1')
    await mkdir(join(worktree, 'works', 'demo'), { recursive: true })
    await writeFile(join(worktree, '.git'), `gitdir: ${join(root, '.git', 'worktrees', 'wt-1')}\n`)
    await writeFile(join(root, '.git', 'worktrees', 'wt-1', 'gitdir'), join(worktree, '.git') + '\n')

    const handler = createNovelReaderHandler({
      workspaceRoot: () => root,
      sourceOrigin: () => 'http://host:1',
      listWorks: async () => ['demo'],
      buildIndex: async () => ({ index: fixtureIndex() }),
    })
    const res = {
      status: 0, body: '',
      writeHead(status) { this.status = status },
      end(body) { this.body = body ?? '' },
    }
    await handler({ method: 'GET', url: '/novels', headers: {} }, res)
    assert.equal(res.status, 200)
    const rows = [...res.body.matchAll(/<li class="work">/g)]
    assert.ok(rows.length > 0, 'the default checkout resolver must reach the works tree')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
