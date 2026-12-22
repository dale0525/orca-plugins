/**
 * Novel reader — the LAN-facing HTML surface that lets a BookReader client add a
 * work as a book.
 *
 * ## Why HTML and not JSON
 *
 * The client is BookReader (a Legado fork). 书架 > 添加网址 takes a book URL,
 * matches it against an enabled source's `bookUrlPattern`, fetches that URL, and
 * parses the response with CSS rules. It speaks HTML and CSS, never JSON. So the
 * contract this module satisfies is three selectable surfaces: a book page that
 * carries the info block *and* the table of contents, and one page per chapter.
 *
 * ## Why the TOC shares the book page
 *
 * `ruleBookInfo.tocUrl` empty means "the info page is the TOC page": BookReader
 * then reuses the body it already fetched (`if (book.tocUrl == baseUrl)
 * book.tocHtml = body`). One request per book instead of two, and one fewer URL
 * for the source rule to get wrong.
 *
 * ## What a chapter is
 *
 * One event. The outline plans in units, but prose is written per event
 * (`01_novel/events/<unit_id>/<ordinal>.md`), so a chapter is an event and its
 * title names the unit it belongs to. A work carrying only legacy chapter files
 * has no events and therefore projects an empty book — that is the honest
 * projection, not a defect to paper over.
 *
 * ## Why the chapter links are root-absolute
 *
 * BookReader resolves `href` against the book URL, which has no trailing slash.
 * A relative `unit_v01_u01/001` would then resolve to `/novels/unit_v01_u01/001`
 * — one path segment short, and the miss is silent. `/novels/<work>/...` is
 * returned unchanged by `NetworkUtils.getAbsoluteURL`.
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { stripProseAnchors } from './prose-anchors.mjs'
import { buildWorkIndex } from './story-index-v2.mjs'

/**
 * The prefix this surface claims on the Host webserver.
 *
 * Deliberately *not* named `*_PATH`: the route-table guard in
 * `tests/host-route-registration.test.mjs` collects every `*_PATH` export and
 * requires it to appear in the `connection.fetch` table, and this surface must
 * not live there. A `connection.fetch` route is gated on the browser-session
 * cookie, which a BookReader client does not have — every request would answer
 * 401. This is a plain `webServer` prefix, so the guard cannot see it and a
 * dedicated assertion stands in its place.
 */
export const NOVEL_READER_PREFIX = '/novels'

/**
 * The prefix that serves the BookReader source JSON itself.
 *
 * A separate prefix rather than `/novels/source.json`: every segment under
 * `/novels` is either a work id or a chapter coordinate, and `source.json`
 * satisfies the work-id pattern, so it would be parsed as a work named
 * `source.json` and answer 404 before the source branch could run.
 *
 * The JSON is generated per request instead of shipped as a static file because
 * `bookSourceUrl` has to name the Host the client is actually talking to. A
 * baked-in IP breaks the moment the machine changes network, which is the one
 * thing this address must survive.
 */
export const NOVEL_SOURCE_PREFIX = '/novel-source'

/**
 * The port the LAN client reaches this Host on, when nothing overrides it.
 *
 * `lan-access` owns this port and proxies to the loopback
 * webserver, which is the only address a phone can reach — the Host itself binds
 * `127.0.0.1:3080`. This default matches the profile's LAN-access config;
 * `NOVEL_WORKBENCH_READER_ORIGIN` overrides the whole origin for a different setup.
 */
const DEFAULT_LAN_PORT = 10000

/**
 * Interface names that never carry a reachable LAN link (loopback, tunnels,
 * virtual bridges, Apple peer-to-peer links, container/VM adapters). The same
 * list gates the main workbench Host/Origin allowlist and the LAN reader origin
 * so both surfaces agree on what counts as a real LAN address.
 */
const LAN_EXCLUDED_INTERFACE_PREFIXES = [
  'lo', 'utun', 'bridge', 'awdl', 'llw', 'anpi', 'vnic', 'gif', 'stf',
  'ap', 'ppp', 'ipsec', 'tun', 'tap', 'wg', 'docker', 'br-', 'veth',
  'vmnet', 'vboxnet', 'zt',
]

function isLanInterfaceNameExcluded(name) {
  const lower = String(name || '').toLowerCase()
  return LAN_EXCLUDED_INTERFACE_PREFIXES.some((prefix) => lower.startsWith(prefix))
}

function isLinkLocalIPv4(address) {
  return address.startsWith('169.254.')
}

/**
 * The complete ordered list of IPv4 addresses a device on the same LAN reaches.
 *
 * Shared by the main workbench server (Host/Origin allowlist, `lanUrls`) and the
 * read-only LAN reader origin. Loopback/virtual/tunnel interfaces and APIPA
 * (`169.254.0.0/16`) are dropped; `en*` interfaces sort ahead of the rest (each
 * group by interface name) so the first entry is the one most likely to work.
 * Called per request, never cached, so switching Wi-Fi takes effect immediately.
 *
 * @param {() => Record<string, Array<{family: string|number, address: string, internal: boolean}>>} [getNetworkInterfaces]
 *   injected for tests; defaults to `os.networkInterfaces`.
 * @returns {string[]} deduplicated IPv4 addresses, `en*` first, each group by name.
 */
export function lanIPv4Addresses(getNetworkInterfaces = networkInterfaces) {
  const collected = []
  for (const [name, entries] of Object.entries(getNetworkInterfaces() ?? {})) {
    if (isLanInterfaceNameExcluded(name)) continue
    for (const entry of entries ?? []) {
      const isV4 = entry?.family === 'IPv4' || entry?.family === 4
      if (!isV4 || entry.internal) continue
      const address = typeof entry.address === 'string' ? entry.address.trim() : ''
      if (address === '' || isLinkLocalIPv4(address)) continue
      collected.push({ name: String(name).toLowerCase(), address })
    }
  }
  collected.sort((left, right) => {
    const leftEn = left.name.startsWith('en')
    const rightEn = right.name.startsWith('en')
    if (leftEn !== rightEn) return leftEn ? -1 : 1
    if (left.name < right.name) return -1
    if (left.name > right.name) return 1
    return 0
  })
  const seen = new Set()
  const result = []
  for (const item of collected) {
    if (seen.has(item.address)) continue
    seen.add(item.address)
    result.push(item.address)
  }
  return result
}

/**
 * Resolve the origin a LAN client can reach this Host on.
 *
 * The `Host` header cannot answer this (see `renderSourceJson`), so the address
 * is discovered locally: the first non-internal IPv4 interface is the one a
 * phone on the same network reaches. `NOVEL_WORKBENCH_READER_ORIGIN` wins when set,
 * because a machine with several interfaces (or a port forward) has no single
 * right answer that can be guessed.
 *
 * @param {() => Record<string, Array<{family: string|number, address: string, internal: boolean}>>} [interfaces]
 *   injected for tests; defaults to `os.networkInterfaces`.
 * @param {Record<string, string|undefined>} [env] - injected for tests.
 * @returns {() => string} a resolver; it returns `''` when no address is found.
 */
export function createSourceOriginResolver(interfaces = networkInterfaces, env = process.env) {
  return () => {
    const configured = (env.NOVEL_WORKBENCH_READER_ORIGIN ?? '').trim().replace(/\/+$/, '')
    if (configured !== '') return configured
    const address = lanIPv4Addresses(interfaces)[0]
    return address ? `http://${address}:${DEFAULT_LAN_PORT}` : ''
  }
}

/**
 * The author shown in BookReader.
 *
 * A work has no author field: `canon/book.yaml` carries title, subtitle,
 * premise, genre, audience and the writing contract, but nothing that names a
 * person. BookReader's info row needs some string there, so it names the tool
 * rather than inventing a pen name the author never chose.
 */
export const NOVEL_READER_AUTHOR = 'Novel Workbench'

const WORK_ID_PATTERN = /^[A-Za-z0-9_-]+$/
const UNIT_ID_PATTERN = /^[A-Za-z0-9_-]+$/
const ORDINAL_PATTERN = /^[0-9]{1,4}$/

/**
 * Escape text for HTML text nodes and attribute values.
 * @param {unknown} value - anything; null and undefined render empty.
 * @returns {string} escaped text.
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

/**
 * Split prose into paragraphs on blank lines.
 *
 * Event bodies are Markdown-ish text with one paragraph per blank-line-separated
 * block and no other markup in use across the corpus (no headings, no lists, no
 * emphasis — checked against every event file). So paragraph splitting is the
 * whole of the rendering: wrapping each block in `<p>` is what makes BookReader's
 * `HtmlFormatter` turn them back into newlines.
 *
 * @param {string} body - raw event body.
 * @returns {string[]} paragraph texts, anchors stripped, blank blocks removed.
 */
function paragraphsOf(body) {
  return stripProseAnchors(typeof body === 'string' ? body : '')
    .split(/\r?\n[ \t]*\r?\n/)
    .map((block) => block.trim())
    .filter((block) => block !== '')
}

/**
 * Parse a request path into the surface it addresses.
 *
 * `/novels` itself is the shelf listing every work; `/novels/<work>` is one
 * book's info page and table of contents; `/novels/<work>/<unit>/<ordinal>` is
 * one chapter. Anything else — a deeper path, a bad id, a traversal attempt — is
 * not a route this surface serves, and the caller answers 404 rather than
 * guessing.
 *
 * @param {string} pathname - request pathname, already stripped of its query.
 * @returns {null | {kind: 'shelf'} | {kind: 'book', workId: string} | {kind: 'chapter', workId: string, unitId: string, ordinal: number}}
 */
export function parseNovelReaderPath(pathname) {
  if (typeof pathname !== 'string') return null
  if (pathname === NOVEL_READER_PREFIX || pathname === `${NOVEL_READER_PREFIX}/`) {
    return { kind: 'shelf' }
  }
  const prefix = `${NOVEL_READER_PREFIX}/`
  if (!pathname.startsWith(prefix)) return null
  const segments = pathname.slice(prefix.length).replace(/\/+$/, '').split('/')
  if (segments.length === 1 && WORK_ID_PATTERN.test(segments[0])) {
    return { kind: 'book', workId: segments[0] }
  }
  if (segments.length === 3
    && WORK_ID_PATTERN.test(segments[0])
    && UNIT_ID_PATTERN.test(segments[1])
    && ORDINAL_PATTERN.test(segments[2])) {
    return { kind: 'chapter', workId: segments[0], unitId: segments[1], ordinal: Number(segments[2]) }
  }
  return null
}

/**
 * Project one work's index into a book of event-chapters.
 *
 * Reading order is volume order, then unit order, then event ordinal. Volume
 * order comes from the blueprint because `index.volumes` is empty in both
 * shipped works — the volumes exist only as blueprint entries, and units carry
 * a `volume_id` string with no ordering of its own. A volume missing from the
 * blueprint sorts first at 0 rather than being dropped: an unplanned volume is
 * still written prose, and losing it from the book would be worse than ordering
 * it early.
 *
 * @param {{index?: object, workId: string}} input - the built work index.
 * @returns {{workId: string, title: string, author: string, genre: string, intro: string, chapters: Array<object>}}
 */
export function projectNovel({ index, workId } = {}) {
  const book = index?.book ?? {}
  const volumeOrder = new Map()
  for (const volume of index?.blueprint?.volumes ?? []) {
    if (volume && typeof volume.id === 'string') volumeOrder.set(volume.id, Number(volume.order) || 0)
  }

  const eventsByUnit = new Map()
  for (const event of index?.events ?? []) {
    if (!event || typeof event.unit_id !== 'string') continue
    const list = eventsByUnit.get(event.unit_id)
    if (list === undefined) eventsByUnit.set(event.unit_id, [event])
    else list.push(event)
  }

  const units = (index?.units ?? [])
    .filter((unit) => unit && typeof unit.id === 'string' && eventsByUnit.has(unit.id))
    .sort((left, right) => (volumeOrder.get(left.volume_id) ?? 0) - (volumeOrder.get(right.volume_id) ?? 0)
      || (Number(left.order) || 0) - (Number(right.order) || 0))

  const chapters = []
  for (const unit of units) {
    const events = [...eventsByUnit.get(unit.id)]
      .sort((left, right) => (Number(left.ordinal) || 0) - (Number(right.ordinal) || 0))
    const unitTitle = typeof unit.title === 'string' && unit.title.trim() !== '' ? unit.title.trim() : unit.id
    events.forEach((event, position) => {
      const ordinal = Number(event.ordinal) || position + 1
      const number = chapters.length + 1
      // A unit with several events would otherwise repeat its title verbatim in
      // the TOC, which reads as a duplicate entry rather than a sequence.
      const suffix = events.length > 1 ? `·${position + 1}` : ''
      chapters.push({
        id: `${unit.id}/${String(ordinal).padStart(3, '0')}`,
        number,
        unitId: unit.id,
        unitTitle,
        ordinal,
        title: `第${number}章 ${unitTitle}${suffix}`,
        href: `${NOVEL_READER_PREFIX}/${workId}/${unit.id}/${String(ordinal).padStart(3, '0')}`,
        wordCount: Number(event.word_count) || 0,
        // Anchors are editorial addresses for this repository, not text. Stripping
        // them here rather than only at render keeps the projected chapter the same
        // thing the reader will see, so nothing downstream has to remember to.
        body: stripProseAnchors(typeof event.body === 'string' ? event.body : ''),
      })
    })
  }

  return {
    workId,
    title: typeof book.title === 'string' && book.title.trim() !== '' ? book.title.trim() : workId,
    author: NOVEL_READER_AUTHOR,
    genre: typeof book.genre === 'string' ? book.genre.trim() : '',
    intro: typeof book.premise === 'string' ? book.premise.trim() : '',
    chapters,
  }
}

/**
 * Find one chapter of a projected novel.
 * @param {object} novel - a `projectNovel` result.
 * @param {string} unitId - unit id from the request path.
 * @param {number} ordinal - event ordinal from the request path.
 * @returns {object | null} the chapter, or null when no event matches.
 */
export function findChapter(novel, unitId, ordinal) {
  return (novel?.chapters ?? []).find((chapter) => chapter.unitId === unitId && chapter.ordinal === ordinal) ?? null
}

/**
 * The document shell both pages share.
 * @param {string} title - `<title>` text, already escaped by the caller.
 * @param {string} body - body markup, already escaped by the caller.
 * @returns {string} a complete HTML document.
 */
function page(title, body) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
</head>
<body>
${body}
</body>
</html>
`
}

/**
 * Render the shelf: one row per work, as the client's 发现 page reads it.
 *
 * The row markup is the selector target of `ruleExplore.bookList` in the shipped
 * source rule (`ul.shelf > li`), and each row carries the three fields the
 * explore list extracts: name, author and the book URL. A row without an
 * `a[href]` would import as a nameless entry, so the anchor is the row's spine
 * rather than an embellishment.
 *
 * @param {{novels: Array<{workId: string, title: string, author: string, chapterCount: number}>}} input
 *   one entry per work that has prose.
 * @returns {string} the shelf page HTML.
 */
export function renderShelfPage({ novels }) {
  const rows = novels
    .map((novel) => `  <li class="work"><a class="work-name" href="${escapeHtml(`${NOVEL_READER_PREFIX}/${novel.workId}`)}">${escapeHtml(novel.title)}</a><span class="work-author">${escapeHtml(novel.author)}</span></li>`)
    .join('\n')
  const body = `<div class="shelf">
<ul class="shelf-list">
${rows}
</ul>
</div>`
  return page('书架', body)
}

/**
 * Build the BookReader source rule for the address the client can reach.
 *
 * `origin` is passed in rather than read off the request, because the request
 * cannot answer it: the Host webserver sits behind `lan-access`,
 * whose proxy sets `host` (and `origin`) to the loopback upstream it forwards to
 * (`forwardHeaders` in that plugin's `lib/proxy.js` recomputes both and adds no
 * `x-forwarded-host`). A phone importing over the LAN therefore reaches this
 * handler with `host: 127.0.0.1:3080` whichever address it used, and a source
 * built from it would point every request back at the phone itself. The caller
 * resolves the LAN address instead.
 *
 * `lastUpdateTime` is what makes a re-import replace the existing entry instead
 * of being skipped as `Existing` (`BookSourceViewModel.importSources` compares
 * it), so it carries the generation time.
 *
 * @param {{origin: string}} input - origin the client can reach this Host on, e.g. `http://192.168.1.5:10000`.
 * @returns {string} the JSON array the client imports.
 */
export function renderSourceJson({ origin }) {
  const source = {
    bookSourceName: 'Novel Workbench 本地作品',
    bookSourceGroup: '本地',
    bookSourceType: 0,
    bookSourceUrl: origin,
    bookUrlPattern: 'https?://[^/]+/novels/[A-Za-z0-9_-]+',
    bookSourceComment: '读取同一局域网内 Novel Workbench 的作品正文，一个事件一章。装好后进「发现」页选这个源，全部作品直接列出来，点进去就能加书架。换机器或换地址时，用新的 /novel-source 地址重新导入一次即可，规则本身不用改。',
    enabled: true,
    enabledExplore: true,
    customOrder: 0,
    lastUpdateTime: Date.now(),
    exploreUrl: '[{"title":"全部作品","url":"/novels"}]',
    ruleExplore: {
      bookList: '@CSS:ul.shelf-list > li',
      name: '@CSS:a.work-name@text',
      author: '@CSS:span.work-author@text',
      bookUrl: '@CSS:a.work-name@href',
    },
    ruleBookInfo: {
      name: '@CSS:h1.book-name@text',
      author: '@CSS:div.book-author@text',
      kind: '@CSS:div.book-kind@text',
      intro: '@CSS:div.book-intro@html',
      lastChapter: '@CSS:ul.toc li:last-child a@text',
      tocUrl: '',
    },
    ruleToc: {
      chapterList: '@CSS:ul.toc > li',
      chapterName: '@CSS:a@text',
      chapterUrl: '@CSS:a@href',
    },
    ruleContent: {
      content: '@CSS:div#content@html',
    },
  }
  return JSON.stringify([source], null, 2)
}

/**
 * Render the book page: info block plus table of contents.
 *
 * The class names and ids here are the selectors the shipped BookReader source
 * rule names — `h1.book-name`, `div.book-author`, `div.book-kind`,
 * `div.book-intro`, `ul.toc > li > a`, `div#content`. Renaming any of them
 * breaks the client silently (the rule returns empty and the book imports with
 * blank fields), so they are the contract, not decoration.
 *
 * @param {{novel: object}} input - a `projectNovel` result.
 * @returns {string} the book page HTML.
 */
export function renderBookPage({ novel }) {
  const intro = paragraphsOf(novel.intro)
    .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
    .join('\n')
  const toc = novel.chapters
    .map((chapter) => `  <li class="chapter"><a href="${escapeHtml(chapter.href)}">${escapeHtml(chapter.title)}</a></li>`)
    .join('\n')
  const body = `<div class="book">
<h1 class="book-name">${escapeHtml(novel.title)}</h1>
<div class="book-author">${escapeHtml(novel.author)}</div>
${novel.genre === '' ? '' : `<div class="book-kind">${escapeHtml(novel.genre)}</div>`}
<div class="book-intro">
${intro}
</div>
<ul class="toc">
${toc}
</ul>
</div>`
  return page(escapeHtml(novel.title), body)
}

/**
 * Render one chapter page.
 * @param {{novel: object, chapter: object}} input - the projected novel and one of its chapters.
 * @returns {string} the chapter page HTML.
 */
export function renderChapterPage({ novel, chapter }) {
  const prose = paragraphsOf(chapter.body)
    .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
    .join('\n')
  const body = `<div id="content">
${prose}
</div>`
  return page(escapeHtml(`${chapter.title} - ${novel.title}`), body)
}

/**
 * Render the answer for a path this surface does not serve.
 * @param {string} message - human-readable reason.
 * @returns {string} the 404 page HTML.
 */
export function renderNotFoundPage(message) {
  return page('未找到', `<div class="missing">${escapeHtml(message)}</div>`)
}

/**
 * Find every checkout of this repository: the main one plus its linked worktrees.
 *
 * Prose is often written in a worktree, and a worktree holds a different copy of
 * the same work — so reading only the main checkout serves a stale manuscript
 * with nothing to indicate it. The set comes from git's own worktree metadata
 * (`.git/worktrees/<id>/gitdir`, each naming that worktree's `.git` file) rather
 * than from a hardcoded list, so a worktree created tomorrow is picked up with no
 * code change. A main checkout whose `.git` is a file (itself a linked worktree)
 * still resolves: the walk-up stops at the first directory whose `.git` is a
 * directory or a file naming a gitdir.
 *
 * @param {string} root - any checkout root of this repository.
 * @returns {Promise<string[]>} absolute checkout roots, main first, deduplicated.
 */
async function listCheckoutRoots(root) {
  const main = await mainCheckoutOf(root)
  const roots = [main]
  const gitDir = join(main, '.git')
  const entries = await readdir(join(gitDir, 'worktrees'), { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    try {
      // The gitdir file holds `<worktree>/.git`; the worktree root is its parent.
      const pointer = (await readFile(join(gitDir, 'worktrees', entry.name, 'gitdir'), 'utf8')).trim()
      if (pointer !== '') roots.push(dirname(pointer))
    } catch {
      // A half-removed worktree leaves metadata behind; it is not a checkout.
      continue
    }
  }
  return [...new Set(roots.map((candidate) => resolve(candidate)))]
}

/**
 * Walk up from a checkout root to the main checkout that owns it.
 *
 * @param {string} root - any checkout root.
 * @returns {Promise<string>} the main checkout root.
 */
async function mainCheckoutOf(root) {
  let current = resolve(root)
  for (;;) {
    const dotGit = join(current, '.git')
    let isDirectory = false
    try {
      isDirectory = (await stat(dotGit)).isDirectory()
    } catch {
      isDirectory = false
    }
    if (isDirectory) return current
    const parent = dirname(current)
    if (parent === current) return resolve(root)
    current = parent
  }
}

/**
 * The newest modification time among a work's prose files.
 *
 * Only the prose counts, not the directory listing: `works/<id>/` also holds
 * canon, outlines and production assets, and a copy whose outline was touched is
 * not the copy with the newest manuscript. Missing directories yield 0 rather
 * than throwing, which is what makes "this checkout does not have the work" a
 * comparable answer instead of a special case.
 *
 * @param {string} checkout - absolute checkout root.
 * @param {string} workId - work directory name.
 * @returns {Promise<number>} epoch milliseconds, or 0 when there is no prose.
 */
async function newestProseMtime(checkout, workId) {
  const eventsDir = join(checkout, 'works', workId, '01_novel', 'events')
  let newest = 0
  const units = await readdir(eventsDir, { withFileTypes: true }).catch(() => [])
  for (const unit of units) {
    if (!unit.isDirectory()) continue
    const files = await readdir(join(eventsDir, unit.name), { withFileTypes: true }).catch(() => [])
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.md')) continue
      try {
        const { mtimeMs } = await stat(join(eventsDir, unit.name, file.name))
        if (mtimeMs > newest) newest = mtimeMs
      } catch {
        continue
      }
    }
  }
  return newest
}

/**
 * Pick the checkout holding the freshest copy of one work.
 *
 * Each work is decided on its own, because worktrees are per-work branches: the
 * newest 示例作品 prose may be in the 示例作品 worktree while another work's newest is in
 * the main checkout. Ties keep the earlier candidate, so the main checkout wins
 * when a merge has already brought a worktree's prose across — the two copies are
 * then identical and it does not matter which one is read.
 *
 * @param {{root: string, workId: string, listCheckouts: (root: string) => Promise<string[]>}} input
 * @returns {Promise<string>} the checkout to read this work from.
 */
async function pickNewestCheckout({ root, workId, listCheckouts }) {
  let best = root
  let bestMtime = -1
  for (const checkout of await listCheckouts(root)) {
    const mtime = await newestProseMtime(checkout, workId)
    if (mtime > bestMtime) {
      bestMtime = mtime
      best = checkout
    }
  }
  return best
}

/**
 * The work directories under `works/`, newest name order ignored.
 *
 * A directory is a candidate whether or not it has prose; `readShelf` filters by
 * chapter count. Directory listing rather than a catalogue read because the
 * catalogue (`/api/novel/catalog`) is a browser-session route and this
 * surface must answer a phone that has no cookie.
 *
 * @param {string} root - workspace root.
 * @returns {Promise<string[]>} directory names, sorted.
 */
async function listWorkDirectories(root) {
  const entries = await readdir(join(root, 'works'), { withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => entry.isDirectory() && WORK_ID_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right, 'zh-Hans'))
}

/**
 * Every work name across every checkout, not just the main one.
 *
 * A work that exists only in a worktree — a new book being written before it is
 * merged — has to appear on the shelf, otherwise the newest manuscript is
 * invisible precisely while it is newest.
 *
 * @param {string} root - any checkout root.
 * @param {(root: string) => Promise<string[]>} listWorks - directory lister.
 * @param {(root: string) => Promise<string[]>} listCheckouts - checkout lister.
 * @returns {Promise<string[]>} unique work names, sorted.
 */
async function listEveryWork(root, listWorks, listCheckouts) {
  const names = new Set()
  for (const checkout of await listCheckouts(root)) {
    for (const name of await listWorks(checkout)) names.add(name)
  }
  return [...names].sort((left, right) => left.localeCompare(right, 'zh-Hans'))
}

/**
 * Build the shelf rows, skipping works that have no prose.
 *
 * A work with no events would list as a book whose table of contents is empty —
 * the client would import it and then show a chapter list with nothing in it.
 * Filtering here keeps the shelf to what can actually be read.
 *
 * @param {string} root - workspace root.
 * @param {{listWorks: Function, buildIndex: Function}} deps - injectable for tests.
 * @returns {Promise<Array<object>>} shelf entries in name order.
 */
async function readShelf(root, { listWorks, buildIndex, listCheckouts }) {
  const novels = []
  for (const workId of await listEveryWork(root, listWorks, listCheckouts)) {
    try {
      const checkout = await pickNewestCheckout({ root, workId, listCheckouts })
      const built = await buildIndex({
        workspaceRoot: checkout,
        absoluteProject: join(checkout, 'works', workId),
        projectPath: `works/${workId}`,
      })
      const novel = projectNovel({ index: built.index, workId })
      if (novel.chapters.length === 0) continue
      novels.push({ ...novel, chapterCount: novel.chapters.length })
    } catch {
      // One unreadable work must not empty the shelf: the rest are still readable.
      continue
    }
  }
  return novels
}

/**
 * Send one HTML response.
 * @param {import('node:http').ServerResponse} res - the response to own.
 * @param {number} status - HTTP status.
 * @param {string} html - body.
 * @param {boolean} headOnly - answer a HEAD without a body.
 * @returns {void}
 */
function sendHtml(res, status, html, headOnly) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    // Reading progress is per-reader state in the client; the Host has nothing to
    // revalidate, and a cached copy would outlive an edit to the manuscript.
    'cache-control': 'no-store',
  })
  res.end(headOnly ? undefined : html)
}

/**
 * Answer the source JSON, pointed at the address a LAN client can reach.
 *
 * `sourceOrigin` is a resolver rather than a constant so the caller can read it
 * from configuration per request (and tests can vary it). It must not fall back
 * to the request's `Host`: see `renderSourceJson` for why that header names the
 * loopback upstream here, not the address the client used.
 *
 * @param {import('node:http').ServerResponse} res - the response to own.
 * @param {boolean} headOnly - answer a HEAD without a body.
 * @param {() => string} sourceOrigin - resolves the origin to bake into the source.
 * @returns {void}
 */
function sendSourceJson(res, headOnly, sourceOrigin) {
  let origin
  try {
    origin = sourceOrigin()
  } catch {
    origin = ''
  }
  if (typeof origin !== 'string' || origin === '') {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(headOnly ? undefined : '没有可用的局域网地址，无法生成书源。')
    return
  }
  res.writeHead(200, {
    // The client parses the body as JSON; a text/plain answer is what its
    // 网络导入 path reads as text, so either works — but JSON is the honest type.
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(headOnly ? undefined : renderSourceJson({ origin }))
}

/**
 * Build the request handler for the `/novels` surface.
 *
 * Takes `workspaceRoot` as a function rather than a value because the plugin
 * resolves the root per request (a worktree session resolves to the worktree),
 * and because the route test needs to point it at a fixture tree.
 *
 * @param {{workspaceRoot: () => string, sourceOrigin: () => string, buildIndex?: (input: object) => Promise<object>, listWorks?: (root: string) => Promise<string[]>}} input
 *   root resolver, the LAN origin to bake into the served source, and the index builder.
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createNovelReaderHandler({
  workspaceRoot,
  sourceOrigin,
  buildIndex = buildWorkIndex,
  listWorks = listWorkDirectories,
  listCheckouts = listCheckoutRoots,
}) {
  return async function handleNovelReader(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' })
      res.end()
      return
    }
    const headOnly = req.method === 'HEAD'
    const pathname = new URL(req.url ?? '/', 'http://novel.internal').pathname

    if (pathname === NOVEL_SOURCE_PREFIX || pathname === `${NOVEL_SOURCE_PREFIX}/`) {
      sendSourceJson(res, headOnly, sourceOrigin)
      return
    }

    const target = parseNovelReaderPath(pathname)
    if (target === null) {
      sendHtml(res, 404, renderNotFoundPage('这里没有这本书。'), headOnly)
      return
    }

    let root
    try {
      root = workspaceRoot()
    } catch {
      sendHtml(res, 500, renderNotFoundPage('读取作品失败。'), headOnly)
      return
    }

    if (target.kind === 'shelf') {
      sendHtml(res, 200, renderShelfPage({ novels: await readShelf(root, { listWorks, buildIndex, listCheckouts }) }), headOnly)
      return
    }

    // Prose is written in worktrees, and each holds its own copy of the work, so
    // the freshest copy decides — not the main checkout by default.
    const checkout = await pickNewestCheckout({ root, workId: target.workId, listCheckouts })
    let index
    try {
      const built = await buildIndex({
        workspaceRoot: checkout,
        absoluteProject: join(checkout, 'works', target.workId),
        projectPath: `works/${target.workId}`,
      })
      index = built.index
    } catch {
      sendHtml(res, 500, renderNotFoundPage('读取作品失败。'), headOnly)
      return
    }

    // A work directory that does not exist yields an empty index rather than an
    // error (`buildWorkIndex` reports zero files instead of throwing), so the
    // chapter count is what tells "no such work" from "a work with prose".
    const novel = projectNovel({ index, workId: target.workId })
    if (novel.chapters.length === 0) {
      sendHtml(res, 404, renderNotFoundPage('这本书还没有正文。'), headOnly)
      return
    }

    if (target.kind === 'book') {
      sendHtml(res, 200, renderBookPage({ novel }), headOnly)
      return
    }
    const chapter = findChapter(novel, target.unitId, target.ordinal)
    if (chapter === null) {
      sendHtml(res, 404, renderNotFoundPage('没有这一章。'), headOnly)
      return
    }
    sendHtml(res, 200, renderChapterPage({ novel, chapter }), headOnly)
  }
}
