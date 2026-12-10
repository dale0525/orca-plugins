// One containment rule for every path that comes from a Bot, a manifest or a person's choices.
// Lexical containment alone is not enough: a committed symlink inside the clone would otherwise let a
// "relative" path read or delete something outside the cache, so every existing ancestor is also
// checked with `lstat` and `realpath`.
import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const WINDOWS_ABSOLUTE_RE = /^[A-Za-z]:[\\/]/

/**
 * Resolves `relPath` under `root`, or returns null when the result would leave the root, cross a
 * symbolic link, or be absolute in any platform's spelling.
 */
export function resolveContainedPath(root: string, relPath: string): string | null {
  if (typeof relPath !== 'string' || relPath.length === 0) return null
  if (relPath.includes('\0')) return null
  if (isAbsolute(relPath) || WINDOWS_ABSOLUTE_RE.test(relPath) || /^[\\/]/.test(relPath)) return null

  const rootAbs = resolve(root)
  const target = resolve(rootAbs, relPath)
  const rel = relative(rootAbs, target)
  if (rel === '' || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return null

  let realRoot: string
  try {
    realRoot = realpathSync(rootAbs)
  } catch {
    realRoot = rootAbs
  }

  let current = rootAbs
  for (const segment of rel.split(sep)) {
    current = join(current, segment)
    // `existsSync` follows symlinks and reports a dangling one as missing, which would let the loop
    // `break` before `lstat` ever sees it. `lstat` is the only check that cannot be fooled here.
    let stat
    try {
      stat = lstatSync(current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') break
      return null
    }
    if (stat.isSymbolicLink()) return null
    let real: string
    try {
      real = realpathSync(current)
    } catch {
      return null
    }
    if (real !== realRoot && !real.startsWith(`${realRoot}${sep}`)) return null
  }
  return target
}
