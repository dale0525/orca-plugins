import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'orca/testing'
import { resolveNodeExecutable } from '../src/server-manager.ts'

test('resolveNodeExecutable prefers a trimmed NOVEL_WORKBENCH_NODE override', () => {
  assert.equal(
    resolveNodeExecutable({ env: { NOVEL_WORKBENCH_NODE: '  /custom/node  ' }, execPath: '/usr/bin/node' }),
    '/custom/node',
  )
  assert.equal(
    resolveNodeExecutable({ env: { NOVEL_WORKBENCH_NODE: '' }, execPath: '/opt/node/bin/node' }),
    '/opt/node/bin/node',
  )
})

test('resolveNodeExecutable reuses the current Node runtime unchanged', () => {
  assert.equal(resolveNodeExecutable({ env: {}, execPath: '/opt/node/bin/node' }), '/opt/node/bin/node')
  assert.equal(resolveNodeExecutable({ env: {}, execPath: 'C:\\nodejs\\node.exe', platform: 'win32' }), 'C:\\nodejs\\node.exe')
})

test('resolveNodeExecutable finds node on PATH when the host is not Node', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-node-path-'))
  try {
    const fakeNode = join(dir, 'node')
    writeFileSync(fakeNode, '#!/bin/sh\n', { mode: 0o755 })
    assert.equal(
      resolveNodeExecutable({ env: { PATH: `${dir}:/nonexistent` }, execPath: '/Applications/Orca.app/orca-runtime', platform: 'darwin' }),
      fakeNode,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveNodeExecutable probes node.exe on Windows PATH', () => {
  const found = resolveNodeExecutable({
    env: { PATH: 'C:\\tools' },
    execPath: 'C:\\Orca\\orca-runtime.exe',
    platform: 'win32',
    exists: (path) => path === join('C:\\tools', 'node.exe'),
  })
  assert.equal(found, join('C:\\tools', 'node.exe'))
})

test('resolveNodeExecutable throws an actionable server_node_missing error when no Node exists', () => {
  assert.throws(
    () => resolveNodeExecutable({
      env: { PATH: '/nowhere:/also-nowhere' },
      execPath: '/Applications/Orca.app/orca-runtime',
      platform: 'darwin',
      exists: () => false,
    }),
    (error: any) => {
      assert.equal(error.code, 'server_node_missing')
      assert.match(error.message, /Node\.js/)
      assert.match(error.message, /NOVEL_WORKBENCH_NODE/)
      return true
    },
  )
})
