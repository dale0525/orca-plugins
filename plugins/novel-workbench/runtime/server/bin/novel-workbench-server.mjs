#!/usr/bin/env node
/**
 * CLI entry for the standalone workbench.
 *
 * On success it prints exactly one machine-readable `ready` line and then stays
 * alive until SIGINT/SIGTERM. The instance file is written by the server before
 * the line is printed, so a parent may use either signal without a race.
 */

import { resolve } from 'node:path'
import { findCheckoutRoot } from '../../core/src/novel-http-core.mjs'
import { createWorkbenchServer } from '../src/server.mjs'

for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error) => {
    if (error?.code !== 'EPIPE') throw error
  })
}

function parseArgs(argv) {
  const values = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) continue
    const equal = token.indexOf('=')
    if (equal !== -1) {
      values[token.slice(2, equal)] = token.slice(equal + 1)
      continue
    }
    const key = token.slice(2)
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('--')) {
      values[key] = next
      index += 1
    } else {
      values[key] = true
    }
  }
  return values
}

const args = parseArgs(process.argv.slice(2))

async function resolveRoot() {
  if (typeof args.root === 'string' && args.root !== '') return resolve(args.root)
  if (process.env.NOVEL_WORKBENCH_ROOT) return resolve(process.env.NOVEL_WORKBENCH_ROOT)
  return (await findCheckoutRoot(process.cwd())) || resolve(process.cwd())
}

const root = await resolveRoot()
function parsePort(value, fallback, label) {
  if (value === undefined || value === '') return fallback
  const raw = String(value)
  if (!/^\d+$/.test(raw)) throw new Error(`${label} must be an integer between 0 and 65535`)
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`${label} must be an integer between 0 and 65535`)
  }
  return parsed
}

let port
let lanPort
try {
  port = parsePort(args.port ?? process.env.NOVEL_WORKBENCH_PORT, 0, '--port')
  lanPort = parsePort(args['lan-port'], 10000, '--lan-port')
} catch (error) {
  process.stderr.write(`[novel-workbench-server] ${error.message}\n`)
  process.exit(2)
}
const host = typeof args.host === 'string'
  ? args.host
  : (process.env.NOVEL_WORKBENCH_HOST || undefined)
// An explicit host wins; otherwise `createWorkbenchServer` picks loopback, or
// 0.0.0.0 when `--lan-access` is set.
const probeHost = host || '127.0.0.1'
// Accept both `--lan-access` and `--lan-access=true` spellings.
const isFlagOn = (value) => value === true || value === 'true' || value === '1'
const lanAccess = isFlagOn(args['lan-access'])
const autoIncrementPort = isFlagOn(args['port-auto-increment'])
const workspaceId = typeof args['workspace-id'] === 'string' ? args['workspace-id'] : 'default'
const bridgeToken = typeof args['bridge-token'] === 'string'
  ? args['bridge-token']
  : (process.env.NOVEL_WORKBENCH_BRIDGE_TOKEN || undefined)
const bridgeUrl = typeof args['bridge-url'] === 'string' ? args['bridge-url'] : undefined

/**
 * Ask an already-listening server on this port who it is.
 *
 * @param {number} port - port that refused the bind.
 * @param {string} host - loopback host.
 * @returns {Promise<object|null>} the health document, or null.
 */
async function probeExisting(port, host) {
  const urlHost = host === '[::1]' || host === '::1' ? '[::1]' : host
  try {
    const response = await fetch(`http://${urlHost}:${port}/api/health`, { headers: { accept: 'application/json' } })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  }
}

let running = null
try {
  running = await createWorkbenchServer({
    root,
    host,
    port,
    lanAccess,
    autoIncrementPort,
    workspaceId,
    readOnly: args['read-only'] === true,
    lan: args.lan === true,
    lanPort,
    lanOrigin: typeof args['lan-origin'] === 'string'
      ? args['lan-origin']
      : (process.env.NOVEL_WORKBENCH_LAN_ORIGIN || undefined),
    bridgeToken,
    bridgeUrl,
  })
} catch (error) {
  if (error?.code === 'EADDRINUSE' && !error?.lanPort) {
    // A second launch for the same checkout is not a failure: report the
    // healthy instance already serving it. A different root is a real
    // conflict, because one server is deliberately bound to one tree.
    const existing = await probeExisting(port, probeHost)
    if (existing && existing.ok === true && typeof existing.root === 'string' && resolve(existing.root) === root) {
      process.stdout.write(`${JSON.stringify({
        event: 'ready',
        url: existing.url,
        port: existing.port,
        pid: existing.pid,
        root: existing.root,
        workspaceId: existing.workspaceId,
        lanEnabled: existing.lanEnabled === true,
        lanUrls: Array.isArray(existing.lanUrls) ? existing.lanUrls : [],
        reused: true,
      })}\n`)
      process.exit(0)
    }
    process.stderr.write(`[novel-workbench-server] port ${port} is already in use\n`)
    process.exit(1)
  }
  if (error?.code === 'EADDRINUSE' && error?.lanPort) {
    process.stderr.write(`[novel-workbench-server] --lan-port ${lanPort} is already in use\n`)
    process.exit(1)
  }
  process.stderr.write(`[novel-workbench-server] ${error?.message || error}\n`)
  process.exit(1)
}

process.stdout.write(`${JSON.stringify({
  event: 'ready',
  url: running.url,
  port: running.port,
  pid: process.pid,
  root: running.root,
  workspaceId: running.workspaceId,
  lanUrl: running.lanUrl,
  lanEnabled: running.lanEnabled === true,
  lanUrls: Array.isArray(running.lanUrls) ? running.lanUrls : [],
})}\n`)

let shuttingDown = false
async function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  try {
    await running.close()
  } finally {
    process.stdout.write(`${JSON.stringify({ event: 'stopped', signal })}\n`)
    process.exit(0)
  }
}

process.on('SIGINT', () => { void shutdown('SIGINT') })
process.on('SIGTERM', () => { void shutdown('SIGTERM') })
