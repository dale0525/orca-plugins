// Novel Workbench workbench V2 — document text helpers.
//
// What remains here is text handling, not document shape. Splitting a document on
// its `---` fences is a fence split and measuring words is a text measure;
// neither reads or writes YAML, which keeps Host-exclusive.
//
// The Host decides what a document *is*: the file route serves parsed Frontmatter
// and the body beside the raw text, and `story-save` composes the file on write.
// The Client therefore carries no YAML parser and no YAML serialiser.

const FRONTMATTER_DELIMITER = '---'

/**
 * Split a Markdown document into frontmatter and body.
 * The frontmatter is the leading `---` block, delimiters included. A document
 * without a well-formed leading block is returned whole as the body, so unusual
 * files are still editable rather than silently truncated.
 * @param {unknown} content - raw file content.
 * @returns {{frontmatter: string, body: string, hasFrontmatter: boolean}} the split.
 */
function splitFrontmatter(content) {
  const text = typeof content === 'string' ? content : ''
  if (!text.startsWith(FRONTMATTER_DELIMITER)) {
    return { frontmatter: '', body: text, hasFrontmatter: false }
  }
  const lines = text.split('\n')
  // The opener must be a delimiter line on its own.
  if (lines[0].trim() !== FRONTMATTER_DELIMITER) {
    return { frontmatter: '', body: text, hasFrontmatter: false }
  }
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() !== FRONTMATTER_DELIMITER) continue
    // Keep the closing delimiter and its newline inside the frontmatter so that
    // frontmatter + body reproduces the original bytes exactly.
    const frontmatter = lines.slice(0, index + 1).join('\n') + '\n'
    const body = lines.slice(index + 1).join('\n')
    return { frontmatter, body, hasFrontmatter: true }
  }
  return { frontmatter: '', body: text, hasFrontmatter: false }
}

/**
 * The Host's own `word_count` rule, spliced in by `build.mjs` from
 * `src/word-count.mjs`. It is deliberately not restated here: a second copy would
 * let the editor's live number drift from the value the Host records on save.
 */
const WORD_COUNT_PATTERN = /*__NW_WORD_COUNT_PATTERN__*/ null

/**
 * Count the words of a chapter body under the Host's rule, so the editor's live
 * number and the saved `word_count` are always the same measurement.
 *
 * Inline anchors are stripped first, exactly as the Host's `countTextWords` does:
 * a marker is navigation, not prose. Without this the live number would climb
 * every time the writer inserted a chip and then drop back to the Host's value on
 * save, so the two numbers would disagree in front of the author.
 * @param {unknown} body - the document body.
 * @returns {number} word count.
 */
function countWords(body) {
  if (typeof body !== 'string' || body.length === 0) {
    return 0
  }
  const matches = stripProseAnchors(body).match(WORD_COUNT_PATTERN)
  return matches === null ? 0 : matches.length
}
