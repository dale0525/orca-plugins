// Acceptance contract for the single prose surface.
//
// The surface holds the chapter's prose as an editable region, so its two jobs
// are to write a body out as blocks and to read those blocks back unchanged. A
// round trip that loses a byte is a save that rewrites the author's file, which
// is why the round trip is pinned against the real corpus rather than a sample.
//
//   1. every real chapter body splits and rejoins byte for byte;
//   2. reading the region back is the same round trip, not a second serializer;
//   3. a marker survives as a marker, and its chip text never enters the body;
//   4. a `***` block is a scene break, not three asterisks in the prose.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { CLIENT_DIR, fakeElement, loadClientSource } from './workbench-v2-harness.mjs'
import { spliceProseAnchorGrammar, spliceWordCountRule } from '../../../plugins/novel-workbench/runtime/cli/lib/client-build.mjs'
import { stripFrontmatter } from '../../../plugins/novel-workbench/runtime/core/src/word-count.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '..')

// `proseAnchorElement` builds its chip through the global `document`, as it must in
// the browser. The fragment is evaluated outside a page here, so the harness's fake
// element factory stands in for it.
globalThis.document = { createElement: (tag) => fakeElement(tag) }

// The fragments are evaluated on their own: these are pure functions over text and
// nodes, so the rest of the client (and its Host API) is not needed to test them.
// `document.js` comes along because it declares the word-count slot, and the count
// has to agree with the surface's own view of what a marker is.
const surface = new Function(
  'h',
  spliceProseAnchorGrammar(spliceWordCountRule(
    readFileSync(join(CLIENT_DIR, 'prose-surface.js'), 'utf8') +
      readFileSync(join(CLIENT_DIR, 'document.js'), 'utf8'),
  )) + `
return {
  splitProseBody, joinProseBody, proseBodyHtml, readProse, proseInlineNodes,
  serializeProseInline, formatProseAnchor, proseAnchorElement, isProseBreak,
  stripProseAnchors, proseSpeechBlocks, PROSE_SCENE_BREAK, countWords,
}
`,
)((type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }))

/** Every chapter document in the workspace. */
/**
 * Every prose file in the corpus, chapter or event.
 *
 * Prose is stored one file per event (`01_novel/events/<unit>/<ordinal>.md`) and a
 * chapter is cut from it afterwards, so a corpus walk that only looks in
 * `chapters/` sees whichever works have not migrated yet and nothing else. The
 * round trip has to hold for both shapes: they are the same document format, and
 * a splitter that only survives one of them would corrupt the other on save.
 */
function proseFiles() {
  const found = []
  const fixturesRoot = join(REPO_ROOT, 'tests', 'fixtures')
  for (const entry of readdirSync(fixturesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const root = join(fixturesRoot, entry.name, '01_novel')
    const chapters = join(root, 'chapters')
    let names = []
    try {
      names = readdirSync(chapters)
    } catch {
      names = []
    }
    for (const name of names) if (name.endsWith('.md')) found.push(join(chapters, name))
    const events = join(root, 'events')
    let units = []
    try {
      units = readdirSync(events, { withFileTypes: true })
    } catch {
      units = []
    }
    for (const unit of units) {
      if (!unit.isDirectory()) continue
      for (const name of readdirSync(join(events, unit.name))) {
        if (name.endsWith('.md')) found.push(join(events, unit.name, name))
      }
    }
  }
  return found.sort()
}

/**
 * Build the region the surface renders for a body, the way the browser would.
 *
 * `proseBodyHtml` writes one paragraph element per block with the marker chips
 * inside it; this assembles that same shape as nodes, so `readProse` is exercised
 * on what the browser actually holds. Building it from the HTML string is not
 * possible here — the harness has no parser — but the shape is the contract, and
 * `proseBodyHtml` is asserted against it separately.
 * @param {string[]} blocks - the block list.
 * @returns {object} the region root.
 */
function regionFor(blocks) {
  const root = fakeElement('div')
  for (const block of blocks) {
    if (surface.isProseBreak(block)) {
      const sceneBreak = fakeElement('div')
      sceneBreak.setAttribute('data-dn-block', 'break')
      root.appendChild(sceneBreak)
      continue
    }
    const paragraph = fakeElement('p')
    paragraph.setAttribute('data-dn-block', 'paragraph')
    root.appendChild(paragraph)
    const lines = String(block).split('\n')
    lines.forEach((line, index) => {
      if (index > 0) paragraph.appendChild(fakeElement('br'))
      for (const node of surface.proseInlineNodes(line)) {
        if (node.type === 'anchor') {
          // The chip is built by the fragment itself, so the test exercises the same
          // element the browser gets rather than a hand-copied shape of it.
          paragraph.appendChild(surface.proseAnchorElement(node.anchor, { names: { entities: new Map(), threads: new Map() } }))
        } else {
          paragraph.appendChild({ nodeType: 3, nodeValue: node.text, parentNode: paragraph, parentElement: paragraph })
        }
      }
    })
  }
  return root
}

test('every real prose body round-trips byte for byte', () => {
  const files = proseFiles()
  assert.ok(files.length >= 7, 'the corpus must be present: found ' + files.length + ' prose files')
  let blocks = 0
  for (const file of files) {
    const body = stripFrontmatter(readFileSync(file, 'utf8'))
    const parts = surface.splitProseBody(body)
    blocks += parts.blocks.length
    assert.equal(surface.joinProseBody(parts), body, file + ' must split and rejoin unchanged')
  }
  // A round trip that produced no blocks would pass vacuously. The floor tracks the
  // corpus as it stands, not the largest it has ever been: it only has to prove the
  // splitter ran over real prose.
  assert.ok(blocks > 40, 'the splitter produced the corpus blocks: ' + blocks)
})

test('reading the region back is the same round trip as joining the blocks', () => {
  // The save path does not re-join the block list it split: it reads the region.
  // Both have to land on the same bytes, or editing one paragraph would rewrite
  // the rest of the file.
  for (const file of proseFiles()) {
    const body = stripFrontmatter(readFileSync(file, 'utf8'))
    const parts = surface.splitProseBody(body)
    const region = regionFor(parts.blocks)
    const read = surface.readProse(region)
    assert.deepEqual(read, parts.blocks, file + ' must read back as the same blocks')
  }
})

test('a scene break is a break, not three asterisks in the prose', () => {
  const body = '\n第一段。\n\n***\n\n第二段。\n'
  const parts = surface.splitProseBody(body)
  assert.deepEqual(parts.blocks, ['第一段。', '***', '第二段。'])
  assert.equal(surface.isProseBreak(parts.blocks[1]), true)
  // Read back from the region the asterisks are drawn by CSS, so the element holds
  // no text at all — and the serializer still has to restore the marker.
  const region = regionFor(parts.blocks)
  assert.equal(region.children[1].children.length, 0, 'the break element holds no text')
  assert.equal(surface.joinProseBody({ ...parts, blocks: surface.readProse(region) }), body)
  // A paragraph that merely contains asterisks is prose, not a break.
  assert.equal(surface.isProseBreak('他写了 *** 三个字。'), false)
})

test('a marker survives as a marker and its chip text never enters the body', () => {
  const body = '\n他把棋子按回去。〖fs:fs_early_coin_stake·plant〗窗外起风了。\n'
  const parts = surface.splitProseBody(body)
  const region = regionFor(parts.blocks)
  // The chip carries its label as an attribute for CSS to draw, never as a text
  // node: a text node would be read back into the prose, turning a pointer into a
  // copy of the setting it points at.
  const chip = region.children[0].children.find((child) => child.nodeType === 1)
  assert.ok(chip, 'the marker is an element')
  assert.equal(chip.getAttribute('data-dn-anchor'), 'fs')
  assert.equal(chip.getAttribute('data-dn-anchor-id'), 'fs_early_coin_stake')
  assert.equal(chip.getAttribute('data-dn-anchor-action'), 'plant')
  assert.equal(chip.getAttribute('contenteditable'), 'false', 'the caret cannot enter a marker')
  assert.equal(chip.children.length, 0, 'the chip holds no text')
  assert.equal(surface.joinProseBody({ ...parts, blocks: surface.readProse(region) }), body)
})

test('the rendered HTML is one block element per paragraph, with the chip inline', () => {
  const html = surface.proseBodyHtml(['他把棋子按回去。〖fs:fs_a·plant〗窗外起风了。', '***', '第二段。'], {
    names: { entities: new Map(), threads: new Map([['fs_a', '旧印信物']]) },
  })
  assert.match(html, /data-dn-block="paragraph"/, 'a paragraph carries its block kind')
  assert.match(html, /data-dn-anchor="fs"/, 'the marker renders as a chip')
  assert.match(html, /data-dn-anchor-label="[^"]*旧印信物/, 'the chip label comes from the canon name')
  assert.match(html, /data-dn-block="break"/, 'the scene break is its own block')
  // The marker text itself must not be written as text: the chip replaces it. It
  // does appear in the chip's `title`, which is the one place the exact source form
  // is useful — a writer who wants to know what was inserted can read it.
  assert.equal(html.replace(/<[^>]*>/g, '').includes('〖'), false, 'no raw marker survives as visible text')
})

test('an unbalanced bracket stays literal text', () => {
  // The author typed a bracket by accident. Prose belongs to the author, so it is
  // written out as typed and no marker is claimed.
  const block = '他说〖这不是标记然后走了。'
  assert.deepEqual(surface.proseInlineNodes(block), [{ type: 'text', text: block }])
  const region = regionFor([block])
  assert.deepEqual(surface.readProse(region), [block])
})

test('a marker does not count toward the word count', () => {
  const plain = '\n沈砚把筹码推过去。\n'
  const tagged = '\n沈砚把筹码推过去。〖fs:fs_early_coin_stake·plant〗\n'
  assert.equal(surface.countWords(tagged), surface.countWords(plain))
})

test('a state chip reads 状态 and keeps the statement in its tooltip', () => {
  // The statement is a whole sentence. Drawing it inside the chip would push the
  // prose apart, so the chip is only the kind and the tooltip carries the words —
  // plus the marker as stored, like every other kind.
  const html = surface.proseBodyHtml(['她当面退了伙。〖state:state_broke_with_gu〗'], {
    names: {
      entities: new Map(),
      threads: new Map(),
      changes: new Map([['state_broke_with_gu', '示例主角当面退伙，与示例乙切割']]),
    },
  })
  assert.match(html, /data-dn-anchor-label="状态"/, 'the chip label is the kind alone')
  assert.match(html, /title="[^"]*示例主角当面退伙，与示例乙切割/, 'the statement is in the tooltip')
  assert.match(html, /〖state:state_broke_with_gu〗/, 'the tooltip still shows the marker as stored')
})
