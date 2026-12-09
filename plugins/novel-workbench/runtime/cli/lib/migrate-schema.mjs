/**
 * Deterministic schema-id migration.
 *
 * Upgrades `schema: dsh-novel.<rest>` to `schema: novel.<rest>` in every YAML
 * file and Markdown frontmatter under `works/`. It is:
 *   - exact: only a `schema:` value carrying the historical prefix is touched;
 *   - scoped: cache directories and orphan work directories are skipped;
 *   - idempotent: a second run reports zero changes;
 *   - previewable: `dryRun` reports the same list without writing.
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, relative, resolve, sep } from 'node:path'

const SKIP_DIRS = new Set([
  '.git',
  '.dsh',
  '.dsh-novel-backups',
  '.novel-workbench',
  '.novel-workbench-backups',
  'node_modules',
])
const YAML_EXTENSIONS = new Set(['.yaml', '.yml'])
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown'])
const LEGACY_LINE = /^(schema:\s*['"]?)dsh-novel\.([^\s#'"]+)(['"]?\s*(?:#.*)?)$/

function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** A work directory is valid when it carries either project.yaml or canon/book.yaml. */
export function isWorkDirectory(path) {
  return isFile(join(path, 'project.yaml')) || isFile(join(path, 'canon', 'book.yaml'))
}

function splitFrontmatterLines(lines) {
  if (lines.length === 0 || lines[0].replace(/^\uFEFF/, '').trim() !== '---') return null
  for (let index = 1; index < lines.length; index += 1) {
    const trimmed = lines[index].trim()
    if (trimmed === '---' || trimmed === '...') {
      return { start: 1, end: index }
    }
  }
  return null
}

/**
 * Rewrite the legacy schema prefix in one file's text.
 * @param {string} text - file content.
 * @param {string} extension - lower-case file extension.
 * @returns {{text: string, changes: Array<{line: number, from: string, to: string}>}}
 */
export function migrateText(text, extension) {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  const lines = (bom ? text.slice(1) : text).split('\n')
  const changes = []
  const rewrite = (start, end) => {
    for (let index = start; index < end; index += 1) {
      const match = LEGACY_LINE.exec(lines[index])
      if (!match) continue
      const from = `dsh-novel.${match[2]}`
      const to = `novel.${match[2]}`
      lines[index] = `${match[1]}${to}${match[3]}`
      changes.push({ line: index + 1, from, to })
    }
  }
  if (YAML_EXTENSIONS.has(extension)) {
    rewrite(0, lines.length)
  } else if (MARKDOWN_EXTENSIONS.has(extension)) {
    const block = splitFrontmatterLines(lines)
    if (block) rewrite(block.start, block.end)
  }
  return { text: bom + lines.join('\n'), changes }
}

function walkFiles(dir, out) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walkFiles(join(dir, entry.name), out)
    } else if (entry.isFile()) {
      out.push(join(dir, entry.name))
    }
  }
}

/**
 * Run the migration.
 *
 * @param {object} options - options.
 * @param {string} options.root - works repository root.
 * @param {boolean} [options.apply] - write changes; default is dry-run.
 * @returns {{root: string, mode: string, worksScanned: number, filesScanned: number, filesChanged: number, changes: Array<object>, skipped: Array<string>}}
 */
export function migrateSchema({ root, apply = false }) {
  const absoluteRoot = resolve(root)
  const worksDir = join(absoluteRoot, 'works')
  if (!isDirectory(worksDir)) {
    const error = new Error(`works/ does not exist under ${absoluteRoot}`)
    error.code = 'not_novel_works_workspace'
    throw error
  }
  const workEntries = readdirSync(worksDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !SKIP_DIRS.has(entry.name))
  const skipped = []
  const changes = []
  let filesScanned = 0
  let worksScanned = 0

  for (const entry of workEntries) {
    const workDir = join(worksDir, entry.name)
    if (!isWorkDirectory(workDir)) {
      skipped.push(`works/${entry.name}`)
      continue
    }
    worksScanned += 1
    const files = []
    walkFiles(workDir, files)
    for (const file of files) {
      const extension = extname(file).toLowerCase()
      if (!YAML_EXTENSIONS.has(extension) && !MARKDOWN_EXTENSIONS.has(extension)) continue
      filesScanned += 1
      const text = readFileSync(file, 'utf8')
      const migrated = migrateText(text, extension)
      if (migrated.changes.length === 0) continue
      if (apply) writeFileSync(file, migrated.text, 'utf8')
      changes.push({
        file: relative(absoluteRoot, file).split(sep).join('/'),
        changes: migrated.changes,
      })
    }
  }

  return {
    root: absoluteRoot,
    mode: apply ? 'apply' : 'dry-run',
    worksScanned,
    filesScanned,
    filesChanged: changes.length,
    changes,
    skipped,
  }
}
