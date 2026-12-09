// V2 document shape: chapter frontmatter must be separable from prose and
// recombined losslessly. A real chapter file carries a frontmatter block whose
// `story_events` object is many lines of structured metadata, which is why
// rendering the raw file buries the prose — these helpers are what fix it.

import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { loadClientSource, CLIENT_DIR } from "./workbench-v2-harness.mjs"
import { spliceProseAnchorGrammar, spliceWordCountRule } from "../../../plugins/novel-workbench/runtime/cli/lib/client-build.mjs"
import { countTextWords } from "../../../plugins/novel-workbench/runtime/core/src/word-count.mjs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../..")
const FIXTURE_CHAPTERS = resolve(REPO_ROOT, "tests/fixtures/work_multi_volume/01_novel/chapters")

const SOURCE = await loadClientSource()
// The editor counter is spliced in by the build, so the fragments are spliced here
// too; without them this test would evaluate the unfilled slots. `countWords`
// strips inline markers before counting, so the anchor grammar is one of them.
const documentFns = new Function(
  spliceProseAnchorGrammar(spliceWordCountRule(
    (await readFile(join(CLIENT_DIR, "prose-surface.js"), "utf8")) +
      (await readFile(join(CLIENT_DIR, "document.js"), "utf8")),
  )) + "\nreturn { splitFrontmatter, countWords }\n",
)()

test("V2 splits a real chapter into frontmatter and prose", async () => {
  const chapter = await readFile(
    resolve(FIXTURE_CHAPTERS, "chapter_001_云隐初试.md"),
    "utf8",
  )
  const split = documentFns.splitFrontmatter(chapter)
  assert.equal(split.hasFrontmatter, true, "a real chapter carries frontmatter")
  // The prose must start at the chapter heading, not at the metadata.
  assert.match(split.body.split("\n")[0], /^# Chapter 1/, "the body starts at the chapter heading")
  assert.match(split.frontmatter, /^---\n/, "the frontmatter keeps its opening delimiter")
  assert.match(split.frontmatter, /\n---\n$/, "the frontmatter keeps its closing delimiter")
  // The structured metadata must be out of the editable body.
  assert.ok(!split.body.includes("story_events"), "metadata is not part of the prose body")
  assert.ok(!split.body.includes("summary_status"), "no frontmatter field leaks into the prose")
  assert.ok(split.body.length > 2000, "the body is the substantial part of the file")
})

test("V2 the split is lossless, so the Host's body can be used as-is", async () => {
  // The Client no longer recombines a document — the Host composes it on save
  // What still matters here is that the split loses nothing, which
  // is what lets the editor edit the Host-provided body directly.
  for (const name of ["chapter_001_云隐初试.md", "chapter_002_后山秘辛.md"]) {
    const chapter = await readFile(resolve(FIXTURE_CHAPTERS, name), "utf8")
    const { frontmatter, body } = documentFns.splitFrontmatter(chapter)
    assert.equal(frontmatter + body, chapter, `${name} splits without loss`)
  }
})

test("V2 splits CRLF documents without corrupting them", () => {
  const crlf = "---\r\ntitle: \"x\"\r\n---\r\nbody line\r\n"
  const split = documentFns.splitFrontmatter(crlf)
  assert.equal(split.hasFrontmatter, true)
  assert.equal(split.frontmatter + split.body, crlf, "CRLF splits without loss")
  assert.ok(!split.body.includes("title:"), "the metadata leaves the body under CRLF too")
})

test("V2 treats a document without frontmatter as all body", () => {
  const plain = "# 标题\n\n正文内容。\n"
  const split = documentFns.splitFrontmatter(plain)
  assert.equal(split.hasFrontmatter, false)
  assert.equal(split.frontmatter, "")
  assert.equal(split.body, plain, "the whole document stays editable")
  assert.equal(split.frontmatter + split.body, plain)
})

test("V2 does not mistake a horizontal rule or an unterminated block for frontmatter", () => {
  // A rule later in the prose must not be read as a closing delimiter.
  const rule = "# 标题\n\n---\n\n后来的一段。\n"
  assert.equal(documentFns.splitFrontmatter(rule).hasFrontmatter, false)
  // An opening delimiter with no closer leaves the document intact.
  const unterminated = "---\ntitle: \"x\"\n\n正文\n"
  const split = documentFns.splitFrontmatter(unterminated)
  assert.equal(split.hasFrontmatter, false)
  assert.equal(split.body, unterminated, "an unterminated block is never dropped")
})

test("the client has no YAML parser and no YAML serialiser", () => {
  // The Host serves parsed Frontmatter and composes the file on write, so these
  // helpers must not exist in the client at all. Asserting the absence keeps a
  // future editor from reintroducing one: a regex field reader or a fence
  // composition here is exactly what the rule forbids.
  const source = readFileSync(join(CLIENT_DIR, "document.js"), "utf8")
  for (const gone of ["function joinFrontmatter", "function frontmatterEntries", "function summarizeValue"]) {
    assert.equal(source.includes(gone), false, `${gone} must not exist in the client`)
  }
  assert.equal(typeof documentFns.joinFrontmatter, "undefined")
  assert.equal(typeof documentFns.frontmatterEntries, "undefined")
  assert.equal(typeof documentFns.summarizeValue, "undefined")
  // What remains is text handling only.
  assert.equal(typeof documentFns.splitFrontmatter, "function")
  assert.equal(typeof documentFns.countWords, "function")
})

test("V2 counts words by the Host's rule, not by characters", () => {
  // The editor shows the same number the Host records in `word_count`, so the
  // assertion is equality with the canonical rule rather than a hard-coded value:
  // a drifting second implementation fails here instead of shipping.
  for (const sample of [
    "## 正文\n\n失业第一百零八天。\n",
    "hello world",
    "state_delta don't well-known",
    "",
  ]) {
    assert.equal(documentFns.countWords(sample), countTextWords(sample), sample)
  }
  // Markdown markers and punctuation are not words, which is where a character
  // count and this count diverge.
  assert.equal(documentFns.countWords("## 正文\n\n失业第一百零八天。\n"), 10)
  assert.equal(documentFns.countWords(undefined), 0)
})

test("V2 exposes the surviving document helpers to the client fragments", () => {
  assert.match(SOURCE, /function splitFrontmatter\(/)
  assert.match(SOURCE, /function countWords\(/)
  // The retired helpers must not reappear in the bundled client either.
  assert.doesNotMatch(SOURCE, /function joinFrontmatter\(/)
  assert.doesNotMatch(SOURCE, /function frontmatterEntries\(/)
})
