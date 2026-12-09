/**
 * Workspace detection for a pure novel-works repository.
 *
 * A works repository is identified by an explicit `.novel-repo.json` marker or a
 * `works/` directory. It does not need the workbench's own `packages/` tree, so
 * an author's standalone repo is a first-class target.
 */

import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * @param {string} dirPath - candidate directory.
 * @returns {boolean} true when the directory is a novel works repository.
 */
export function isNovelWorksRoot(dirPath) {
  if (typeof dirPath !== 'string' || dirPath === '') return false
  if (existsSync(join(dirPath, '.novel-repo.json'))) return true
  return isDirectory(join(dirPath, 'works'))
}
