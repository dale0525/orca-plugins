// Novel Workbench workbench — Backup Helpers
//
// Retains the file backup helpers required by the workbench and batch write-back.
// Legacy manuscript and setting rewriters have been retired per
// and non-goals 2 & 10.
// All setting and manuscript writes now go through Story Data V2 (STORY_SAVE_PATH).

import { mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'

export const BACKUP_DIR_NAME = '.novel-workbench-backups'

/**
 * Escape a relative path into a single safe directory name.
 *
 * @param {string} relativePath
 * @returns {string}
 */
export function escapeBackupSegment(relativePath) {
  if (typeof relativePath !== 'string') return ''
  const normalized = relativePath.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')
  return normalized
    .split('/')
    .filter(Boolean)
    .join('__')
    .replace(/[:*?"<>|]/g, '_')
}

/**
 * Compute the relative backup path for a file.
 *
 * @param {string} relativePath
 * @param {string} [timestamp]
 * @returns {string} `<BACKUP_DIR_NAME>/<escaped>/<ts>-<basename>`
 */
export function backupRelativePath(relativePath, timestamp) {
  const ts = typeof timestamp === 'string' && timestamp.trim()
    ? timestamp.trim()
    : new Date().toISOString()
  const escaped = escapeBackupSegment(relativePath)
  const base = basename(relativePath)
  return `${BACKUP_DIR_NAME}/${escaped}/${ts}-${base}`
}

/**
 * Write a file backup to disk. Throws on failure.
 *
 * @param {{ workspaceRoot: string, backupRelative: string, content: string|Buffer }} options
 * @returns {Promise<{ relativePath: string, absolutePath: string, bytes: number }>}
 */
export async function writeBackup({ workspaceRoot, backupRelative, content }) {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot) {
    throw new TypeError('workspaceRoot must be a non-empty string')
  }
  if (typeof backupRelative !== 'string' || !backupRelative) {
    throw new TypeError('backupRelative must be a non-empty string')
  }
  const absolutePath = resolve(workspaceRoot, backupRelative)
  await mkdir(dirname(absolutePath), { recursive: true })
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content ?? '', 'utf8')
  await writeFile(absolutePath, buffer, { flag: 'wx' })
  return {
    relativePath: backupRelative.replaceAll('\\', '/'),
    absolutePath,
    bytes: buffer.byteLength,
  }
}
