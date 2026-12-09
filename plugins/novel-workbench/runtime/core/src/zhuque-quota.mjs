/**
 * Monthly token meter for the Zhuque detector.
 *
 * The provider exposes no endpoint that reports the remaining allowance, so the only
 * honest way to show it is to remember what this machine spent. Every response
 * carries `makers_models_usage.total_tokens` — the field the provider itself bills
 * against — and that is the number accumulated here.
 *
 * The window is the calendar month in local time, because that is how the allowance
 * resets. Stored under `$NOVEL_WORKBENCH_HOME/novel/zhuque-quota.json`: machine state, not
 * work state, so two works share one meter, which is what the provider does too.
 *
 * `MONTHLY_ALLOWANCE_TOKENS` is 500,000 — the documented free allowance. It is a
 * display denominator only; nothing here refuses a call when the meter reads past it,
 * because the provider is the authority on whether a call is admitted.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const MONTHLY_ALLOWANCE_TOKENS = 500000

/**
 * The month a timestamp belongs to, as `YYYY-MM` in local time.
 * @param {Date} [now] - the instant to name.
 * @returns {string} the month key.
 */
export function monthKey(now = new Date()) {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  return `${now.getFullYear()}-${month}`
}

/**
 * Where the meter lives.
 * @returns {string} absolute path.
 */
export function quotaPath() {
  const home = process.env.NOVEL_WORKBENCH_HOME || join(homedir(), '.novel-workbench')
  return join(home, 'novel', 'zhuque-quota.json')
}

/**
 * Read the meter, tolerating absence and an unreadable file.
 *
 * A corrupt meter must not stop the detector from running: the worst it can do is
 * misreport a number that is already only an estimate.
 *
 * @param {string} [path] - override for tests.
 * @returns {Promise<{month: string, tokens: number, calls: number}>} the current month's usage.
 */
export async function readQuota(path = quotaPath()) {
  const month = monthKey()
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8'))
    // A stored month other than this one means the allowance reset since.
    if (parsed && parsed.month === month) {
      return {
        month,
        tokens: Number.isFinite(Number(parsed.tokens)) ? Number(parsed.tokens) : 0,
        calls: Number.isFinite(Number(parsed.calls)) ? Number(parsed.calls) : 0,
      }
    }
  } catch {
    // No meter yet, or unreadable: this month starts at zero.
  }
  return { month, tokens: 0, calls: 0 }
}

/**
 * Add one call's billed tokens to the meter.
 *
 * @param {number} tokens - `makers_models_usage.total_tokens` from the response.
 * @param {string} [path] - override for tests.
 * @returns {Promise<{month: string, tokens: number, calls: number, remaining: number, allowance: number}>} the updated meter.
 */
export async function recordUsage(tokens, path = quotaPath()) {
  const current = await readQuota(path)
  const spent = Number.isFinite(Number(tokens)) ? Number(tokens) : 0
  const next = { month: current.month, tokens: current.tokens + spent, calls: current.calls + 1 }
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(next, null, 2) + '\n', 'utf8')
  return { ...next, remaining: Math.max(0, MONTHLY_ALLOWANCE_TOKENS - next.tokens), allowance: MONTHLY_ALLOWANCE_TOKENS }
}
