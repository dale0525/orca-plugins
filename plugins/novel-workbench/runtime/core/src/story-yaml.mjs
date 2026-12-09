/**
 * Host-side YAML service.
 *
 * YAML parsing, validation and AST-faithful serialisation are Host-exclusive.
 * The Client never parses YAML and never serialises it: it submits plain JSON
 * (`{ frontmatterData, body, baseVersion }`) and this module is the only place
 * that writes YAML text.
 *
 * The engine is the vendored single-file `yaml` 2.x bundle. Using it as a
 * *Document AST* rather than a plain value is what makes a save non-destructive:
 *
 *   - comments (block and inline) survive a write;
 *   - key order survives a write;
 *   - only the keys the caller actually supplied change.
 *
 * The Markdown body is never re-serialised — it is split off before the YAML
 * work and concatenated back verbatim, so prose stays byte-exact.
 *
 * A syntax error in the existing YAML is a hard stop: the original text is left
 * untouched and the issue carries the 1-based line numbers so the UI can point
 * at the problem instead of silently emptying the file.
 */

import { parseDocument, stringify as stringifyYamlValue } from './vendor/yaml.mjs'

/** The frontmatter fence. */
const FENCE = '---'

/**
 * Split a Markdown document into its frontmatter block and its body.
 * The returned `frontmatter` keeps the delimiters, so
 * `frontmatter + body` reproduces the input byte for byte.
 * @param {string} content - full document text.
 * @returns {{frontmatter: string, body: string, hasFrontmatter: boolean}} the split.
 */
export function splitFrontmatter(content) {
  const text = typeof content === 'string' ? content.replace(/^\uFEFF/, '') : ''
  if (!text.startsWith(FENCE)) {
    return { frontmatter: '', body: text, hasFrontmatter: false }
  }
  const lines = text.split('\n')
  if (lines[0].trim() !== FENCE) {
    return { frontmatter: '', body: text, hasFrontmatter: false }
  }
  for (let index = 1; index < lines.length; index += 1) {
    const trimmed = lines[index].trim()
    if (trimmed === FENCE || trimmed === '...') {
      // Keep the closing delimiter and its newline inside the frontmatter.
      const frontmatter = `${lines.slice(0, index + 1).join('\n')}\n`
      return { frontmatter, body: lines.slice(index + 1).join('\n'), hasFrontmatter: true }
    }
  }
  return { frontmatter: '', body: text, hasFrontmatter: false }
}

/**
 * Recombine a frontmatter block and a body.
 * @param {string} frontmatter - block from `splitFrontmatter`, delimiters included.
 * @param {string} body - verbatim body.
 * @returns {string} the document.
 */
export function joinFrontmatter(frontmatter, body) {
  return `${frontmatter}${body}`
}

/**
 * Extract the YAML source of a frontmatter block, delimiters removed.
 * @param {string} frontmatter - block from `splitFrontmatter`.
 * @returns {string} YAML text.
 */
export function frontmatterYamlSource(frontmatter) {
  if (typeof frontmatter !== 'string' || frontmatter.length === 0) return ''
  const lines = frontmatter.split('\n')
  if (lines.length > 0 && lines[0].trim() === FENCE) lines.shift()
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()
  if (lines.length > 0 && (lines[lines.length - 1].trim() === FENCE || lines[lines.length - 1].trim() === '...')) {
    lines.pop()
  }
  return lines.join('\n')
}

/**
 * Parse YAML text into a plain value.
 * @param {string} text - YAML source.
 * @returns {{ok: boolean, value: unknown, errors: Array<{message: string, line: number|null, column: number|null}>}} result.
 */
export function parseYaml(text) {
  const document = parseDocument(typeof text === 'string' ? text : '', { keepSourceTokens: false })
  const errors = [...document.errors, ...document.warnings].map(normalizeYamlError)
  if (document.errors.length > 0) {
    return { ok: false, value: null, errors }
  }
  let value
  try {
    value = document.toJS({ maxAliasCount: 100 })
  } catch (error) {
    return {
      ok: false,
      value: null,
      errors: [{ message: error.message, line: null, column: null }],
    }
  }
  return { ok: true, value, errors }
}

function normalizeYamlError(error) {
  const linePos = error.linePos?.[0]
  return {
    message: error.message,
    line: linePos ? linePos.line : null,
    column: linePos ? linePos.col : null,
  }
}

/**
 * Parse a document's frontmatter, reporting syntax errors with line numbers
 * relative to the whole file (so the UI can jump straight there).
 * @param {string} content - full Markdown document.
 * @returns {{ok: boolean, hasFrontmatter: boolean, frontmatter: object|null, body: string, yaml: string, errors: Array<object>}} result.
 */
export function parseDocumentFrontmatter(content) {
  const { frontmatter, body, hasFrontmatter } = splitFrontmatter(content)
  if (!hasFrontmatter) {
    return { ok: true, hasFrontmatter: false, frontmatter: null, body, yaml: '', errors: [] }
  }
  const yamlSource = frontmatterYamlSource(frontmatter)
  const parsed = parseYaml(yamlSource)
  // The block starts on line 1, so a YAML line N sits on file line N + 1.
  const errors = parsed.errors.map((error) => ({
    ...error,
    line: error.line === null ? null : error.line + 1,
  }))
  if (!parsed.ok) {
    return { ok: false, hasFrontmatter: true, frontmatter: null, body, yaml: yamlSource, errors }
  }
  const value = parsed.value
  if (value !== null && (typeof value !== 'object' || Array.isArray(value))) {
    return {
      ok: false,
      hasFrontmatter: true,
      frontmatter: null,
      body,
      yaml: yamlSource,
      errors: [{ message: 'Frontmatter 必须是 YAML 映射', line: 1, column: 1 }],
    }
  }
  return { ok: true, hasFrontmatter: true, frontmatter: value ?? {}, body, yaml: yamlSource, errors }
}

/** Serialise a plain value to YAML (`yaml` 2.x default formatting). */
export function serializeYaml(value) {
  return stringifyYamlValue(value, { lineWidth: 0 })
}

/**
 * Merge `next` into the existing frontmatter AST, preserving comments and the
 * order of keys that already exist. Keys absent from `next` are removed; keys
 * new in `next` are appended in their own order.
 * @param {string} existingYaml - current YAML source (delimiters stripped).
 * @param {object} next - the caller's desired frontmatter map.
 * @returns {{ok: boolean, yaml: string, errors: Array<object>}} result.
 */
export function mergeFrontmatterYaml(existingYaml, next) {
  const document = parseDocument(typeof existingYaml === 'string' ? existingYaml : '')
  if (document.errors.length > 0) {
    return { ok: false, yaml: existingYaml, errors: document.errors.map(normalizeYamlError) }
  }
  if (document.contents === null) {
    document.contents = document.createNode({})
  }

  const desired = next && typeof next === 'object' && !Array.isArray(next) ? next : {}

  if (document.contents.items === undefined) {
    // Replace a non-map root (e.g. a bare scalar) with a fresh mapping.
    document.contents = document.createNode({ ...desired })
    return { ok: true, yaml: String(document), errors: [] }
  }

  // 1. Remove keys the caller dropped.
  for (const pair of [...document.contents.items]) {
    const key = String(pair.key.value ?? pair.key)
    if (!Object.prototype.hasOwnProperty.call(desired, key)) {
      document.delete(key)
    }
  }
  // 2. Set every supplied key. `YAMLMap.set` updates an existing pair in place
  //    (keeping its comment and position) and appends a new pair at the end.
  for (const [key, value] of Object.entries(desired)) {
    document.set(key, value)
  }

  return { ok: true, yaml: String(document), errors: [] }
}

/**
 * The write path fixes: update only the frontmatter, keep the body
 * exactly as it arrived.
 *
 * @param {object} options - write options.
 * @param {string} options.content - current file content, when it exists.
 * @param {object} options.frontmatterData - the complete desired frontmatter.
 * @param {string} options.body - the desired body, verbatim.
 * @param {boolean} [options.hasExistingFile] - whether `content` is a real file.
 * @returns {{ok: boolean, content?: string, errors: Array<object>}} result. On a
 *   YAML syntax error `content` is absent and the caller must not write.
 */
export function composeChapterFile({ content = '', frontmatterData, body, hasExistingFile = true }) {
  if (!hasExistingFile || typeof content !== 'string' || content.length === 0) {
    const yaml = serializeYaml(frontmatterData ?? {})
    return { ok: true, content: `${FENCE}\n${yaml}${FENCE}\n${body ?? ''}`, errors: [] }
  }

  const split = splitFrontmatter(content)
  if (!split.hasFrontmatter) {
    const yaml = serializeYaml(frontmatterData ?? {})
    return { ok: true, content: `${FENCE}\n${yaml}${FENCE}\n${body ?? ''}`, errors: [] }
  }

  const existingYaml = frontmatterYamlSource(split.frontmatter)
  const merged = mergeFrontmatterYaml(existingYaml, frontmatterData ?? {})
  if (!merged.ok) {
    // never overwrite a document whose YAML cannot be parsed.
    return { ok: false, errors: merged.errors.map((error) => ({ ...error, line: error.line === null ? null : error.line + 1 })) }
  }
  const trailingNewline = merged.yaml.endsWith('\n') ? '' : '\n'
  return { ok: true, content: `${FENCE}\n${merged.yaml}${trailingNewline}${FENCE}\n${body ?? ''}`, errors: [] }
}

/**
 * Rewrite one key inside a YAML file while preserving every comment and the key
 * order (used for `canon/**\/*.yaml` settings files).
 * @param {string} content - current file content.
 * @param {object} data - the complete desired top-level mapping.
 * @returns {{ok: boolean, content?: string, errors: Array<object>}} result.
 */
export function composeYamlFile({ content = '', data, hasExistingFile = true }) {
  if (!hasExistingFile || typeof content !== 'string' || content.trim().length === 0) {
    return { ok: true, content: serializeYaml(data ?? {}), errors: [] }
  }
  const merged = mergeFrontmatterYaml(content, data ?? {})
  if (!merged.ok) {
    return { ok: false, errors: merged.errors }
  }
  const trailingNewline = merged.yaml.endsWith('\n') ? '' : '\n'
  return { ok: true, content: `${merged.yaml}${trailingNewline}`, errors: [] }
}
