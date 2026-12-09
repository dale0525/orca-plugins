/**
 * Shared `word_count` measurement.
 *
 * The plan fixes a single counting rule and forbids a second implementation:
 *
 *   r"[\u4e00-\u9fff]|[A-Za-z0-9]+(?:[_'-][A-Za-z0-9]+)*"
 *
 * i.e. every CJK ideograph counts as 1 and every contiguous ASCII
 * word/number (which may carry internal `_`, `'` or `-`) counts as 1.
 *
 * `scripts/migrate_legacy_work.py::count_text_words` is the historical
 * reference for that rule. The regex below is character-for-character the same
 * expression, so the JS writer and the Python script agree on a count.
 *
 * Scope rules from
 *   - the Frontmatter block is excluded;
 *   - Markdown headings inside the body DO count;
 *   - inline prose anchors (`〖fs:id·action〗`) are navigation, not prose, and
 *     are stripped before counting;
 *   - the Host recomputes the value on every save. A Client-submitted
 *     `word_count` is never accepted.
 */

import { stripProseAnchors } from './prose-anchors.mjs'

/** The canonical counting expression, identical to the Python reference. */
export const WORD_COUNT_PATTERN = /[\u4e00-\u9fff]|[A-Za-z0-9]+(?:[_'-][A-Za-z0-9]+)*/g

/**
 * Count CJK characters and contiguous latin/number terms in a text run.
 * @param {string} text - text to measure. Non-strings count as 0.
 * @returns {number} the word count.
 */
export function countTextWords(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return 0
  }
  const matches = stripProseAnchors(text).match(WORD_COUNT_PATTERN)
  return matches === null ? 0 : matches.length
}

/**
 * Remove a leading YAML frontmatter block, delimiters included.
 * A document without a well-formed leading block is returned unchanged, which
 * matches how the readers treat a file whose frontmatter is missing or broken.
 * @param {string} content - full document text.
 * @returns {string} the body only.
 */
export function stripFrontmatter(content) {
  if (typeof content !== 'string') {
    return ''
  }
  const text = content.replace(/^\uFEFF/, '')
  const lines = text.split('\n')
  if (lines.length === 0 || lines[0].trim() !== '---') {
    return text
  }
  for (let index = 1; index < lines.length; index += 1) {
    const trimmed = lines[index].trim()
    if (trimmed === '---' || trimmed === '...') {
      return lines.slice(index + 1).join('\n')
    }
  }
  return text
}

/**
 * Count the words of a chapter document under the scope rules.
 * @param {string} content - full Markdown document, frontmatter included.
 * @returns {number} the word count of the body.
 */
export function countDocumentWords(content) {
  return countTextWords(stripFrontmatter(content))
}
