// V2 Markdown rendering. The renderer exists because the previous reading
// surfaces showed raw Markdown, and it is deliberately limited to the syntax the
// workspace's own documents use. Raw HTML is never honoured, so a document
// cannot inject markup into the shell.

import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { CLIENT_DIR } from "./workbench-v2-harness.mjs"

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../..")
const FIXTURES_ROOT = resolve(REPO_ROOT, "tests/fixtures")

const SOURCE = await readFile(join(CLIENT_DIR, "markdown.js"), "utf8")
const md = new Function(
  "h",
  SOURCE + "\nreturn { renderMarkdown, renderInline, countMarkdownText }\n",
)((type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined) }))

/** Collect every element of a type in the tree. */
function collect(node, type, out = []) {
  if (!node || typeof node !== "object") return out
  if (node.type === type) out.push(node)
  for (const child of node.children || []) collect(child, type, out)
  return out
}
/** Flatten a subtree to its text. */
function text(node) {
  if (node === null || node === undefined) return ""
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(text).join("")
  return (node.children || []).map(text).join("")
}

test("V2 renders ATX headings at every level used", () => {
  const tree = md.renderMarkdown("# 一级\n\n## 二级\n\n### 三级\n\n###### 六级\n")
  assert.equal(collect(tree, "h1").length, 1)
  assert.equal(collect(tree, "h2").length, 1)
  assert.equal(collect(tree, "h3").length, 1)
  assert.equal(collect(tree, "h6").length, 1)
  assert.equal(text(collect(tree, "h1")[0]), "一级")
})

test("V2 renders paragraphs and joins soft-wrapped lines", () => {
  const tree = md.renderMarkdown("第一行\n第二行\n\n另一个段落\n")
  const paragraphs = collect(tree, "p")
  assert.equal(paragraphs.length, 2, "a blank line starts a new paragraph")
  assert.equal(text(paragraphs[0]), "第一行\n第二行", "a soft wrap stays one paragraph")
})

test("V2 renders unordered and ordered lists, including nesting", () => {
  const tree = md.renderMarkdown("- 一\n- 二\n  - 二点一\n  - 二点二\n- 三\n")
  const uls = collect(tree, "ul")
  assert.ok(uls.length >= 1, "a list renders")
  assert.equal(collect(tree, "li").length, 5, "every item renders, nested ones included")
  const nestedLists = (uls[0].children || []).flatMap((child) => collect(child, "ul"))
  assert.equal(nestedLists.length, 1, "the indented items form a nested list")

  const ordered = md.renderMarkdown("1. 甲\n2. 乙\n")
  assert.equal(collect(ordered, "ol").length, 1)
  assert.equal(collect(ordered, "li").length, 2)
})

test("V2 starts an ordered list at its stated number", () => {
  const tree = md.renderMarkdown("3. 丙\n4. 丁\n")
  assert.equal(collect(tree, "ol")[0].props.start, 3, "the list keeps its starting number")
  const fromOne = md.renderMarkdown("1. 甲\n2. 乙\n")
  assert.equal(collect(fromOne, "ol")[0].props.start, undefined, "a list from one needs no start")
})

test("V2 renders blockquotes and horizontal rules", () => {
  const tree = md.renderMarkdown("> 引用第一行\n> 引用第二行\n\n---\n")
  assert.equal(collect(tree, "blockquote").length, 1)
  assert.match(text(collect(tree, "blockquote")[0]), /引用第一行/)
  assert.match(text(collect(tree, "blockquote")[0]), /引用第二行/, "consecutive quoted lines join")
  assert.equal(collect(tree, "hr").length, 1)
})

test("V2 renders fenced code as literal text without interpreting it", () => {
  const tree = md.renderMarkdown("```json\n{\"a\": 1}\n**not bold**\n```\n")
  const pres = collect(tree, "pre")
  assert.equal(pres.length, 1)
  assert.equal(text(pres[0]), "{\"a\": 1}\n**not bold**", "code content is not re-parsed")
  assert.equal(collect(tree, "strong").length, 0, "markers inside code stay literal")
  assert.equal(collect(pres[0], "code")[0].props["data-language"], "json", "the fence language is kept")
})

test("V2 renders inline emphasis and inline code", () => {
  const tree = md.renderMarkdown("这是 **加粗** 与 *斜体* 与 `代码`。\n")
  assert.equal(text(collect(tree, "strong")[0]), "加粗")
  assert.equal(text(collect(tree, "em")[0]), "斜体")
  assert.equal(text(collect(tree, "code")[0]), "代码")
})

test("V2 never honours raw HTML in a document", () => {
  const tree = md.renderMarkdown("<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n")
  // No element may be produced from the document's own markup.
  const tags = new Set()
  const walk = (node) => {
    if (!node || typeof node !== "object") return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (typeof node.type === "string") tags.add(node.type)
    for (const child of node.children || []) walk(child)
  }
  walk(tree)
  assert.equal(tags.has("script"), false, "no script element is created")
  assert.equal(tags.has("img"), false, "no element from raw HTML is created")
  const shown = text(tree)
  assert.match(shown, /<script>/, "the markup is shown as literal text")
  assert.match(shown, /onerror/, "and so are its attributes")
})

test("V2 treats an empty or non-string document as empty output", () => {
  assert.equal(text(md.renderMarkdown("")), "")
  assert.equal(text(md.renderMarkdown(null)), "")
  assert.equal(text(md.renderMarkdown(undefined)), "")
  assert.equal(collect(md.renderMarkdown(""), "p").length, 0)
})

test("V2 normalises CRLF documents", () => {
  const tree = md.renderMarkdown("# 标题\r\n\r\n正文\r\n")
  assert.equal(text(collect(tree, "h1")[0]), "标题")
  assert.match(text(tree), /正文/)
})

test("V2 renders a real planning document without leaving markers in the text", async () => {
  // retains 02_screenplay/改编总规划.md as a planning document, so it is the
  // real outline-shaped Markdown a work tree actually holds.
  const source = await readFile(
    resolve(FIXTURES_ROOT, "work_multi_volume/02_screenplay/改编总规划.md"),
    "utf8",
  )
  const tree = md.renderMarkdown(source)
  assert.ok(collect(tree, "h1").length + collect(tree, "h2").length + collect(tree, "h3").length > 0, "headings render")
  const shown = text(tree)
  assert.ok(!shown.includes("##"), "heading markers are no longer visible as syntax")
  assert.ok(!shown.includes("**"), "bold markers are no longer visible as syntax")
  assert.ok(collect(tree, "li").length > 0, "the outline bullets render as list items")
  assert.ok(shown.length > 500, "the whole document is rendered, not a prefix")
})

test("V2 renders the retained planning document's nested lists", async () => {
  const source = await readFile(
    resolve(FIXTURES_ROOT, "work_multi_volume/02_screenplay/改编总规划.md"),
    "utf8",
  )
  const tree = md.renderMarkdown(source)
  const shown = text(tree)
  assert.ok(!shown.includes("##"), "no heading syntax survives")
  assert.ok(!shown.includes("**"), "no emphasis syntax survives")
  assert.ok(shown.length > 200, "the document renders in full")
  // The nested shape this guards: a sub-item under a top-level bullet.
  assert.ok(collect(tree, "li").length >= 4, "both nesting levels render as list items")
})

test("V2 renders real chapter prose in full", async () => {
  const source = await readFile(
    resolve(FIXTURES_ROOT, "work_multi_volume/01_novel/chapters/chapter_001_云隐初试.md"),
    "utf8",
  )
  const tree = md.renderMarkdown(source)
  const shown = text(tree)
  assert.ok(collect(tree, "h1").length >= 1, "the chapter heading renders")
  assert.ok(!shown.includes("##"), "no heading syntax survives")
  assert.ok(shown.length > 500, "the whole chapter renders, not a prefix")
  assert.ok(collect(tree, "li").length > 0, "the chapter's list lines render as items")
})

test("V2 survives a blank line before a list at any depth", () => {
  // Regression: the blank-line lookahead tested an unordered and an ordered
  // match with `||` and then indexed the second one, which is null whenever the
  // first matched. A throw here crashed the slot entry and removed the whole
  // workbench, and 11 of the 24 real documents in this workspace have this shape.
  const shapes = [
    "- 一\n\n  - 一甲\n",
    "- 一\n\n  1. 一甲\n",
    "- 一\n\n- 二\n",
    "- 一\n  - 甲\n\n- 二\n",
    "1. 甲\n\n   - 甲一\n",
    "1. 甲\n\n2. 乙\n",
    "- 一\n\n\n- 二\n",
    "* 甲\n\n* 乙\n",
  ]
  for (const shape of shapes) {
    assert.doesNotThrow(() => md.renderMarkdown(shape), `must not throw for ${JSON.stringify(shape)}`)
  }
  // The items are still rendered, not silently dropped.
  const tree = md.renderMarkdown("- 一\n\n- 二\n")
  assert.equal(collect(tree, "li").length, 2, "both items survive the blank line")
})

test("V2 renders every real planning document in the workspace without throwing", async () => {
  const { readdir } = await import("node:fs/promises")
  const works = await readdir(FIXTURES_ROOT, { withFileTypes: true })
  let scanned = 0
  for (const work of works) {
    if (!work.isDirectory()) continue
    // Chapters are the primary Markdown a V2 work holds, so they are scanned
    // alongside the retained planning documents.
    for (const relative of ["canon", "01_novel/outlines", "01_novel/chapters", "02_screenplay"]) {
      let entries = []
      try {
        entries = await readdir(join(FIXTURES_ROOT, work.name, relative), { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".md")) continue
        const source = await readFile(join(FIXTURES_ROOT, work.name, relative, entry.name), "utf8")
        const label = work.name + "/" + relative + "/" + entry.name
        let tree = null
        assert.doesNotThrow(() => { tree = md.renderMarkdown(source) }, `must render ${label}`)
        assert.ok(collect(tree, "div").length >= 1, `${label} produces a tree`)
        scanned += 1
      }
    }
  }
  assert.ok(scanned > 0, `expected to scan the workspace documents, scanned ${scanned}`)
})

test("V2 falls back to plain text instead of throwing if parsing ever fails", async () => {
  // Defensive contract: the shell must never be taken down by document content.
  const guarded = new Function(
    "h",
    SOURCE.replace("function parseBlocks(lines, options = {}) {", "function parseBlocks(lines, options = {}) { throw new Error(\"boom\")") +
      "\nreturn { renderMarkdown }\n",
  )((type, props, ...children) => ({ type, props: props || {}, children: children.flat() }))
  let tree = null
  assert.doesNotThrow(() => { tree = guarded.renderMarkdown("# 标题\n") })
  assert.equal(collect(tree, "pre").length, 1, "the content is shown as plain text")
  assert.equal(tree.props["data-dn-md-fallback"], "true", "the fallback is marked")
})

test("V2 counts rendered text without markup markers", () => {
  assert.equal(md.countMarkdownText("## 标题\n\n**正文**\n"), "标题正文".length)
  assert.equal(md.countMarkdownText(""), 0)
})

test("V2 breaks prose into one paragraph per line only when asked", () => {
  // Chapter and scene bodies are authored one paragraph per line (the same
  // convention the source corpus uses), so their surfaces opt into breakOnLine.
  // Everywhere else the standard soft-wrap rule still applies.
  const source = "第一段。\n第二段。\n第三段。\n\n另一块。\n"

  assert.equal(collect(md.renderMarkdown(source), "p").length, 2, "default keeps soft wrap")
  assert.equal(text(collect(md.renderMarkdown(source), "p")[0]), "第一段。\n第二段。\n第三段。")

  const prose = md.renderMarkdown(source, { breakOnLine: true })
  const paragraphs = collect(prose, "p")
  assert.equal(paragraphs.length, 4, "every line becomes its own paragraph")
  assert.equal(text(paragraphs[0]), "第一段。")
  assert.equal(text(paragraphs[3]), "另一块。")
})

test("V2 prose mode still recognises headings and lists", () => {
  const tree = md.renderMarkdown("# 标题\n正文一。\n正文二。\n\n- 甲\n- 乙\n", { breakOnLine: true })
  assert.equal(collect(tree, "h1").length, 1, "a heading is not folded into prose")
  assert.equal(collect(tree, "p").length, 2, "the two prose lines stay separate")
  assert.equal(collect(tree, "li").length, 2, "a list is not swallowed by prose mode")
})
