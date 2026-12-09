/**
 * No-legacy-trace guard (non-goals 2 and 10).
 *
 * The plan removes the old data format outright: "不保留任何旧格式运行时解析或
 * 写回路径。解析器只读取 V2。" and Phase A4 closes with "搜索维护树，确认旧格式标识
 * 和不受支持的兼容代码已清除".
 *
 * A one-off cleanup cannot hold that line, because the identifiers come back
 * easily — a fallback spelling here, a compatibility branch there. This test is
 * the standing guard: it fails if a retired identifier appears anywhere in the
 * maintained tree except at the few sites where it is legitimately load-bearing.
 *
 * The allowlist below is deliberately **exact**. When those last sites are
 * removed the allowlist must shrink to nothing, and any new occurrence anywhere
 * fails immediately. That is what makes this a contract rather than a snapshot.
 */

import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'

const REPO_ROOT = resolve(import.meta.dirname, '..')

/**
 * Retired identifiers and the only places each may still appear.
 *
 * Every entry states why it is legitimate, so a reader can tell a sanctioned use
 * from a leak without reading the code.
 */
const RETIRED = {
  state_delta: {
    // The V2 validator's job is to REJECT this field, so it must name it.
    '../../plugins/novel-workbench/runtime/core/src/story-schema.mjs': 'the IssueCode and forbiddenFields rule that rejects the field',
  },
  bible_json: {},
  // These must have no occurrence at all: nothing legitimately needs them.
  business_state: {},
  needs_review: {},
  entity_aliases: {},
  extractBibleJson: {},
  deriveForeshadowingId: {},
  'derived:': {},
}

/** Directories whose contents are part of the maintained tree. */
const SCAN_ROOTS = ['../../plugins/novel-workbench/runtime/core/src', 'tests/fixtures']

/** Extensions worth scanning. */
const SCANNED = /\.(mjs|js|json|ya?ml|md)$/

/** Files and directories that are not part of the hand-maintained tree. */
const SKIPPED_DIRS = new Set(['vendor', 'node_modules', '__pycache__'])

/**
 * List every scannable file under a root.
 * @param {string} absoluteRoot - directory to walk.
 * @returns {string[]} absolute file paths.
 */
function walk(absoluteRoot) {
  const found = []
  const visit = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue
        visit(full)
        continue
      }
      if (!entry.isFile()) continue
      if (!SCANNED.test(entry.name)) continue
      try {
        if (statSync(full).size > 2 * 1024 * 1024) continue
      } catch {
        continue
      }
      found.push(full)
    }
  }
  visit(absoluteRoot)
  return found
}

const FILES = SCAN_ROOTS.flatMap((root) => walk(resolve(REPO_ROOT, root)))

test('the guard actually scans the maintained tree', () => {
  assert.ok(FILES.length > 50, `expected to scan the tree, saw ${FILES.length} files`)
  // The V2 modules and the fixtures are the two areas this must reach.
  const relatives = FILES.map((file) => relative(REPO_ROOT, file).replaceAll('\\', '/'))
  assert.ok(relatives.includes('../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'))
  assert.ok(relatives.some((path) => path.startsWith('tests/fixtures/')))
})

test('A4 item 6: no retired identifier survives outside its sanctioned site', () => {
  const violations = []

  for (const [identifier, allowed] of Object.entries(RETIRED)) {
    for (const file of FILES) {
      const relativePath = relative(REPO_ROOT, file).replaceAll('\\', '/')
      if (Object.prototype.hasOwnProperty.call(allowed, relativePath)) continue
      const text = readFileSync(file, 'utf8')
      if (!text.includes(identifier)) continue
      violations.push(`${relativePath}: contains "${identifier}"`)
    }
  }

  assert.deepEqual(violations, [], `retired identifiers found:\n  ${violations.join('\n  ')}`)
})

test('every allowlisted site still exists and still contains its identifier', () => {
  // An allowlist entry that no longer matches means the legacy code is gone and
  // the entry must be deleted. Without this check the allowlist would silently
  // become a permanent licence for the identifier to reappear.
  for (const [identifier, allowed] of Object.entries(RETIRED)) {
    for (const relativePath of Object.keys(allowed)) {
      const absolute = resolve(REPO_ROOT, relativePath)
      let text
      try {
        text = readFileSync(absolute, 'utf8')
      } catch {
        assert.fail(`allowlist names ${relativePath} for "${identifier}", but the file does not exist`)
      }
      assert.ok(
        text.includes(identifier),
        `${relativePath} no longer contains "${identifier}" — remove it from the allowlist`,
      )
    }
  }
})

test('the V2 modules never read the retired format', () => {
  // The strongest form of the rule for the modules that replaced the parser:
  // none of them may mention the old format at all, sanctioned or not.
  const v2Modules = [
    'story-schema.mjs', 'story-validate.mjs', 'story-yaml.mjs', 'story-scaffold.mjs',
    'story-chapters.mjs', 'story-ledger.mjs', 'story-index-v2.mjs', 'story-batch-write.mjs',
    'story-summary.mjs', 'story-save.mjs', 'story-save-route.mjs', 'word-count.mjs',
  ]
  const banned = ['extractBibleJson', 'deriveForeshadowingId', 'bible_json', 'business_state', 'needs_review']
  for (const name of v2Modules) {
    const text = readFileSync(resolve(REPO_ROOT, '../../plugins/novel-workbench/runtime/core/src', name), 'utf8')
    for (const identifier of banned) {
      // `story-schema` legitimately declares the rule that rejects `state_delta`,
      // so only the identifiers nothing needs are checked here.
      assert.equal(text.includes(identifier), false, `${name} must not reference ${identifier}`)
    }
  }
})

test('no fixture carries the retired chapter format', () => {
  const fixtures = FILES.filter((file) => relative(REPO_ROOT, file).startsWith('tests/fixtures'))
  const legacyMarkers = ['state_delta', 'source_files:', 'order:']
  const offenders = []
  for (const file of fixtures) {
    const relativePath = relative(REPO_ROOT, file).replaceAll('\\', '/')
    if (!relativePath.endsWith('.md') && !relativePath.endsWith('.yaml') && !relativePath.endsWith('.yml')) continue
    const text = readFileSync(file, 'utf8')
    for (const marker of legacyMarkers) {
      if (!text.includes(marker)) continue
      // `order:` is a live Blueprint volume field, so it only counts as legacy in
      // a chapter file, where the V2 field is `ordinal`.
      if (marker === 'order:' && !relativePath.includes('/chapters/')) continue
      offenders.push(`${relativePath}: ${marker}`)
    }
  }
  assert.deepEqual(offenders, [], `legacy format in fixtures:\n  ${offenders.join('\n  ')}`)
})
