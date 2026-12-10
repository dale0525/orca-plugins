// A deliberately small `.gitignore` reader: no dependency, no subprocess, the same answer on every
// platform. A Bot folder is usually not a Git repository, so `git check-ignore` cannot be asked, and
// two machines must agree on the answer without sharing a global `core.excludesFile`.
//
// Patterns are matched by a deterministic dynamic program — segment-by-segment over the path for
// `**`, and character-by-character inside a segment for `*` / `?` / `[...]`. Nothing here is
// compiled into a regular expression, so a hostile `.gitignore` can neither blow up the matcher with
// catastrophic backtracking nor make it throw a `SyntaxError` on an invalid character class.
import { lstatSync, readFileSync } from 'node:fs'

/** A `.gitignore` larger than this is ignored instead of being loaded into memory. */
export const MAX_GITIGNORE_BYTES = 256 * 1024
/** Rules beyond this count are ignored: a real ignore file never needs thousands. */
export const MAX_GITIGNORE_RULES = 2000
/** A single rule longer than this is ignored. */
export const MAX_GITIGNORE_RULE_LENGTH = 1024

/** One matcher token inside a single path segment. A class never matches `/`. */
type SegmentToken =
  | { kind: 'literal'; char: string }
  | { kind: 'any' }
  | { kind: 'star' }
  | { kind: 'class'; negated: boolean; singles: string[]; ranges: [string, string][] }

/** What the tokenizer emits: a run of stars is kept as one token with its length. */
type PatternToken =
  | { kind: 'literal'; char: string }
  | { kind: 'any' }
  | { kind: 'stars'; count: number }
  | { kind: 'class'; negated: boolean; singles: string[]; ranges: [string, string][] }

/** A whole-segment `**`, or the tokens of one ordinary segment. */
type GlobSegment = { kind: 'globstar' } | { kind: 'tokens'; tokens: SegmentToken[]; literal: string | null }

export interface GitignoreRule {
  /** The pattern after unescaping; kept for diagnostics only. */
  pattern: string
  negated: boolean
  /** A trailing `/`: the pattern only matches directories. */
  dirOnly: boolean
  /** A leading `/` or an inner `/`: the pattern is relative to the directory holding the file. */
  anchored: boolean
  /** `**` is a whole-segment wildcard; an unanchored pattern starts with one. */
  segments: GlobSegment[]
}

export interface GitignoreLayer {
  /** POSIX path of the directory that holds this `.gitignore`, relative to the scan root (`''`). */
  base: string
  rules: GitignoreRule[]
}

export function toPosixPath(value: string): string {
  return value.replace(/\\/g, '/')
}

function normalizeBase(base: string): string {
  return toPosixPath(base)
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/')
}

function parseClass(pattern: string, start: number): { token: PatternToken; next: number } | null {
  let index = start + 1
  let negated = false
  if (pattern[index] === '!' || pattern[index] === '^') {
    negated = true
    index += 1
  }
  const singles: string[] = []
  const ranges: [string, string][] = []
  let first = true
  while (index < pattern.length) {
    const char = pattern[index]
    if (char === ']' && !first) {
      return { token: { kind: 'class', negated, singles, ranges }, next: index + 1 }
    }
    first = false
    if (char === '\\' && index + 1 < pattern.length) {
      singles.push(pattern[index + 1])
      index += 2
      continue
    }
    if (pattern[index + 1] === '-' && index + 2 < pattern.length && pattern[index + 2] !== ']') {
      const from = char
      const to = pattern[index + 2]
      // An out-of-order range (`[z-a]`) is not a class at all: the caller then reads `[` literally.
      if (from.charCodeAt(0) > to.charCodeAt(0)) return null
      ranges.push([from, to])
      index += 3
      continue
    }
    singles.push(char)
    index += 1
  }
  // An unterminated `[` is a literal `[`, never an error.
  return null
}

function tokenizePattern(pattern: string): PatternToken[][] {
  const segments: PatternToken[][] = []
  let current: PatternToken[] = []
  let index = 0
  while (index < pattern.length) {
    const char = pattern[index]
    if (char === '\\' && index + 1 < pattern.length) {
      current.push({ kind: 'literal', char: pattern[index + 1] })
      index += 2
      continue
    }
    if (char === '/') {
      segments.push(current)
      current = []
      index += 1
      continue
    }
    if (char === '*') {
      // A run of stars is one wildcard token; `**` only means "any depth" when it fills a segment.
      let end = index
      while (pattern[end] === '*') end += 1
      current.push({ kind: 'stars', count: end - index })
      index = end
      continue
    }
    if (char === '?') {
      current.push({ kind: 'any' })
      index += 1
      continue
    }
    if (char === '[') {
      const parsed = parseClass(pattern, index)
      if (parsed) {
        current.push(parsed.token)
        index = parsed.next
        continue
      }
      current.push({ kind: 'literal', char: '[' })
      index += 1
      continue
    }
    current.push({ kind: 'literal', char })
    index += 1
  }
  segments.push(current)
  return segments
}

function toGlobSegments(raw: PatternToken[][]): GlobSegment[] {
  return raw.map((tokens) => {
    if (tokens.length === 1 && tokens[0].kind === 'stars' && tokens[0].count >= 2) {
      return { kind: 'globstar' as const }
    }
    const flat: SegmentToken[] = tokens.map((token) =>
      token.kind === 'stars' ? { kind: 'star' as const } : token,
    )
    const literal = flat.every((token) => token.kind === 'literal')
      ? flat.map((token) => (token as { kind: 'literal'; char: string }).char).join('')
      : null
    return { kind: 'tokens' as const, tokens: flat, literal }
  })
}

function compileRule(rawLine: string): GitignoreRule | null {
  // Trailing spaces are not part of a pattern unless the last one is escaped with a backslash.
  let line = rawLine.replace(/(?<!\\)\s+$/, '')
  if (line.length === 0 || line.length > MAX_GITIGNORE_RULE_LENGTH) return null
  if (line.startsWith('#')) return null
  if (line.startsWith('\\#')) line = line.slice(1)
  let negated = false
  if (line.startsWith('!')) {
    negated = true
    line = line.slice(1)
  } else if (line.startsWith('\\!')) {
    line = line.slice(1)
  }
  if (line.length === 0) return null
  let dirOnly = false
  if (line.endsWith('/') && !line.endsWith('\\/')) {
    dirOnly = true
    line = line.slice(0, -1)
  }
  if (line.length === 0) return null
  let anchored = false
  if (line.startsWith('/')) {
    anchored = true
    line = line.slice(1)
  } else if (line.includes('/')) {
    anchored = true
  }
  if (line.length === 0) return null
  const segments = toGlobSegments(tokenizePattern(line))
  if (segments.length === 0) return null
  // Without an anchor a pattern matches at any depth below the `.gitignore` directory.
  if (!anchored) segments.unshift({ kind: 'globstar' })
  return { pattern: line, negated, dirOnly, anchored, segments }
}

export function parseGitignore(text: string, base = ''): GitignoreLayer {
  const rules: GitignoreRule[] = []
  for (const line of text.split(/\r?\n/)) {
    if (rules.length >= MAX_GITIGNORE_RULES) break
    const rule = compileRule(line)
    if (rule) rules.push(rule)
  }
  return { base: normalizeBase(base), rules }
}

/**
 * Reads a `.gitignore` only when it is a plain file inside the scanned tree: a symlink would let a
 * Bot (or a repository) read a rule file from outside its folder, and an oversized or special file
 * would stall the scan. Anything else is silently treated as "no ignore file".
 */
export function readSafeGitignoreFile(filePath: string): string | null {
  let stat
  try {
    stat = lstatSync(filePath)
  } catch {
    return null
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_GITIGNORE_BYTES) return null
  try {
    return readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}

function tokenMatches(token: SegmentToken, char: string): boolean {
  if (char === '/') return false
  if (token.kind === 'literal') return token.char === char
  if (token.kind === 'any') return true
  if (token.kind === 'star') return true
  const code = char.charCodeAt(0)
  for (const [from, to] of token.ranges) {
    if (code >= from.charCodeAt(0) && code <= to.charCodeAt(0)) return !token.negated
  }
  if (token.singles.includes(char)) return !token.negated
  return token.negated
}

/** O(tokens × name) wildcard match for one path segment. No recursion, no backtracking. */
function matchSegment(segment: GlobSegment, name: string): boolean {
  if (segment.kind === 'globstar') return true
  if (segment.literal !== null) return segment.literal === name
  const tokens = segment.tokens
  const width = name.length
  let previous = new Uint8Array(width + 1)
  previous[0] = 1
  for (let i = 1; i <= tokens.length; i += 1) {
    const current = new Uint8Array(width + 1)
    const token = tokens[i - 1]
    if (token.kind === 'star') current[0] = previous[0]
    for (let j = 1; j <= width; j += 1) {
      if (token.kind === 'star') {
        current[j] = previous[j] === 1 || current[j - 1] === 1 ? 1 : 0
      } else {
        current[j] = previous[j - 1] === 1 && tokenMatches(token, name[j - 1]) ? 1 : 0
      }
    }
    previous = current
  }
  return previous[width] === 1
}

/**
 * Forward dynamic program over (pattern segment, path segment).
 * `matrix[pi][si] === 1` means the first `pi` pattern segments consume exactly the first `si` path
 * segments. Every cell is visited once, so the cost is O(segments²) per rule and path.
 */
function matchMatrix(segments: readonly GlobSegment[], path: readonly string[]): Uint8Array[] {
  const patternCount = segments.length
  const pathCount = path.length
  const matrix: Uint8Array[] = Array.from({ length: patternCount + 1 }, () => new Uint8Array(pathCount + 1))
  matrix[0][0] = 1
  for (let pi = 0; pi <= patternCount; pi += 1) {
    const row = matrix[pi]
    for (let si = 0; si <= pathCount; si += 1) {
      if (row[si] !== 1 || pi === patternCount) continue
      const segment = segments[pi]
      if (segment.kind === 'globstar') {
        // `**` matches zero segments, or one more and then the same pattern position again.
        matrix[pi + 1][si] = 1
        if (si < pathCount) row[si + 1] = 1
        continue
      }
      if (si < pathCount && matchSegment(segment, path[si])) matrix[pi + 1][si + 1] = 1
    }
  }
  return matrix
}

function ruleMatches(rule: GitignoreRule, path: readonly string[], isDir: boolean): boolean {
  const matrix = matchMatrix(rule.segments, path)
  const last = matrix[rule.segments.length]
  if (last[path.length] === 1 && (!rule.dirOnly || isDir)) return true
  // A negation only ever cancels the ignored entry itself: `!dir/` re-includes the directory, never
  // everything inside it (that is what `!dir/**` is for).
  if (rule.negated) return false
  // A positive rule also ignores everything below a matched path, because that prefix is a directory.
  for (let si = 1; si < path.length; si += 1) {
    if (last[si] === 1) return true
  }
  return false
}

/** The path relative to a layer base, or `null` when the layer does not govern this path. */
function relativeToBase(base: string, relPath: string): string | null {
  if (base === '') return relPath
  if (relPath === base) return ''
  if (relPath.startsWith(`${base}/`)) return relPath.slice(base.length + 1)
  return null
}

function splitSegments(relPath: string): string[] {
  return relPath.split('/').filter((segment) => segment !== '')
}

function depthOf(layer: GitignoreLayer): number {
  return layer.base === '' ? 0 : layer.base.split('/').length
}

/** Layers that govern `relPath`, shallowest first so a deeper file overrides a shallower one. */
export function applicableLayers(layers: readonly GitignoreLayer[], relPath: string): GitignoreLayer[] {
  const path = toPosixPath(relPath)
  return layers
    .filter((layer) => relativeToBase(layer.base, path) !== null)
    .map((layer, index) => ({ layer, index }))
    .sort((a, b) => depthOf(a.layer) - depthOf(b.layer) || a.index - b.index)
    .map((entry) => entry.layer)
}

/** The last matching rule wins, and `!` can undo an earlier ignore. */
export function isIgnoredPath(
  layers: readonly GitignoreLayer[],
  relPath: string,
  isDir: boolean,
): boolean {
  const path = toPosixPath(relPath)
  if (!path) return false
  let ignored = false
  for (const layer of applicableLayers(layers, path)) {
    const rel = relativeToBase(layer.base, path)
    if (rel === null || rel === '') continue
    const segments = splitSegments(rel)
    if (segments.length === 0) continue
    for (const rule of layer.rules) {
      if (ruleMatches(rule, segments, isDir)) ignored = !rule.negated
    }
  }
  return ignored
}

/**
 * Could this negation re-include something *below* `dirSegments`? Reached by replaying the pattern
 * against the directory and asking whether a pattern position is left that can still consume at
 * least one more segment (or whether the pattern ends on a `**` that can consume more).
 */
function couldMatchBelow(rule: GitignoreRule, dirSegments: readonly string[]): boolean {
  const segments = rule.segments
  const patternCount = segments.length
  const matrix = matchMatrix(segments, dirSegments)
  const depth = dirSegments.length
  for (let pi = 0; pi <= patternCount; pi += 1) {
    if (matrix[pi][depth] !== 1) continue
    if (pi < patternCount) return true
    if (patternCount > 0 && segments[patternCount - 1].kind === 'globstar') return true
  }
  return false
}

/**
 * An ignored directory is only skipped when no negation in the current stack could re-include
 * something below it; otherwise the walk must descend to find the re-included paths. Being
 * conservative here keeps the local walk and the repository scan in exact agreement.
 */
export function shouldPruneIgnoredDir(layers: readonly GitignoreLayer[], relPath: string): boolean {
  const path = toPosixPath(relPath)
  if (!isIgnoredPath(layers, path, true)) return false
  for (const layer of applicableLayers(layers, path)) {
    const rel = relativeToBase(layer.base, path)
    if (rel === null || rel === '') continue
    const segments = splitSegments(rel)
    for (const rule of layer.rules) {
      if (rule.negated && couldMatchBelow(rule, segments)) return false
    }
  }
  return true
}
