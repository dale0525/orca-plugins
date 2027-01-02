import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { mountWorker, type TestWorker } from 'orca/testing'
import * as workerModule from '../src/worker.ts'

const COMMANDS = ['botSync.refresh', 'botSync.showStatus', 'botSync.checkHealth']
const RESPONSE_BUDGET = 512 * 1024

/**
 * Points the worker at a throwaway user-data folder and home so no test ever reads the real Orca
 * profile or the real magpie runtime file.
 */
async function mount(): Promise<{ worker: TestWorker; root: string; cleanup: () => void }> {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-worker-'))
  const previousUserData = process.env.ORCA_USER_DATA_PATH
  const previousHome = process.env.HOME
  process.env.ORCA_USER_DATA_PATH = join(root, 'user-data')
  process.env.HOME = join(root, 'home')
  const worker = await mountWorker(workerModule, { commands: COMMANDS })
  return {
    worker,
    root,
    cleanup: () => {
      if (previousUserData === undefined) delete process.env.ORCA_USER_DATA_PATH
      else process.env.ORCA_USER_DATA_PATH = previousUserData
      if (previousHome === undefined) delete process.env.HOME
      else process.env.HOME = previousHome
      rmSync(root, { recursive: true, force: true })
    },
  }
}

test('a fresh install reports itself unconfigured without refusing anything', async () => {
  const { worker, cleanup } = await mount()
  try {
    const bootstrap = await worker.request('sync.getBootstrap')
    assert.equal(bootstrap.configured, false)
    assert.equal(bootstrap.tokenConfigured, false)
    assert.deepEqual(bootstrap.config, { owner: '', repo: '', branch: 'main', folder: '' })
    assert.equal(bootstrap.secretProtection, 'os-keyring')
    assert.equal(bootstrap.git.available, true)
    assert.ok(bootstrap.git.version)
    assert.equal(bootstrap.magpie.found, false)
    assert.equal(bootstrap.magpie.source, 'none')
    assert.deepEqual(bootstrap.bots, [])
    assert.deepEqual(bootstrap.pendingOps, [])
    assert.equal(bootstrap.lastApplyResult, null)
    assert.equal(bootstrap.activeJob, null)
    assert.equal(bootstrap.conflict.active, false)
    assert.ok(Buffer.byteLength(JSON.stringify(bootstrap)) < RESPONSE_BUDGET)

    assert.deepEqual(worker.refusals, [])
    assert.ok(worker.host.callsOf('statusBar.update').length > 0, 'the status bar is kept current')
    assert.ok(worker.host.callsOf('secrets.protection').length > 0)
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test('saving the configuration writes settings and stores the token as a secret', async () => {
  const { worker, cleanup } = await mount()
  try {
    const saved = await worker.request('config.save', {
      owner: 'example-owner',
      repo: 'example-repo',
      branch: 'main',
      folder: '/bots/',
      token: 'ghp_example_placeholder_value',
    })
    assert.equal(saved.ok, true)
    assert.equal(saved.tokenConfigured, true)
    assert.equal(saved.config.owner, 'example-owner')
    assert.equal(saved.config.folder, 'bots', 'leading and trailing slashes are normalised away')

    const data = worker.host.data()
    assert.equal(data.settings.owner, 'example-owner')
    assert.equal(data.settings.folder, 'bots')
    assert.equal(data.secrets.github_pat, 'ghp_example_placeholder_value')
    assert.ok(!JSON.stringify(data.settings).includes('ghp_example_placeholder_value'), 'never a setting')

    const bootstrap = await worker.request('sync.getBootstrap')
    assert.equal(bootstrap.configured, true)
    assert.equal(bootstrap.tokenConfigured, true)

    const cleared = await worker.request('config.save', {
      owner: 'example-owner',
      repo: 'example-repo',
      branch: 'main',
      folder: '',
      clearToken: true,
    })
    assert.equal(cleared.tokenConfigured, false)
    assert.equal(worker.host.data().secrets.github_pat, undefined)

    await assert.rejects(
      () => worker.request('config.save', { owner: 'bad owner!', repo: 'x', branch: 'main', folder: '' }),
      /GitHub 用户名或组织名不合法/,
    )
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test('clearing the stored token never depends on a complete configuration', async () => {
  const { worker, cleanup } = await mount()
  try {
    await worker.request('config.save', {
      owner: 'example-owner',
      repo: 'example-repo',
      branch: 'main',
      folder: '',
      token: 'ghp_example_placeholder_value',
    })
    const cleared = await worker.request('config.save', {
      owner: '',
      repo: '',
      branch: '',
      folder: '',
      clearToken: true,
    })
    assert.equal(cleared.ok, true)
    assert.equal(cleared.tokenConfigured, false)
    const data = worker.host.data()
    assert.equal(data.secrets.github_pat, undefined)
    assert.equal(data.settings.owner, 'example-owner', 'a token clear writes no settings')
    assert.equal(data.settings.branch, 'main')
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test('every declared request is answered, and none of them is unknown_method', async () => {
  const { worker, cleanup } = await mount()
  try {
    const bootstrap = await worker.request('sync.getBootstrap')
    assert.ok(Buffer.byteLength(JSON.stringify(bootstrap)) < RESPONSE_BUDGET)

    const connection = await worker.request('config.testConnection', {})
    assert.equal(connection.ok, false)
    assert.equal(connection.errorCode, 'invalid_config')

    const refreshed = await worker.request('sync.refresh', { forceFetch: false })
    assert.equal(refreshed.status, 'done')
    assert.deepEqual(refreshed.result?.bots, [])
    assert.ok(Buffer.byteLength(JSON.stringify(refreshed)) < RESPONSE_BUDGET)

    const status = await worker.request('sync.getJobStatus', { jobId: refreshed.jobId })
    assert.equal(status.status, 'done')
    assert.equal(status.jobId, refreshed.jobId)

    const missing = await worker.request('sync.getJobStatus', { jobId: 'no-such-job' })
    assert.equal(missing.status, 'failed')
    assert.equal(missing.error?.code, 'unknown_method')

    const unknownKey = 'f'.repeat(64)
    for (const call of [
      () => worker.request('diff.getOverview', { identityKey: unknownKey }),
      () => worker.request('diff.getFilePage', { identityKey: unknownKey, offset: 0, limit: 10 }),
      () => worker.request('diff.getFilePreview', { identityKey: unknownKey, relPath: 'SOUL.md' }),
      () => worker.request('diff.getAvatarChunk', { identityKey: unknownKey, side: 'local', chunkIndex: 0 }),
      () => worker.request('duplicate.getOverview', { identityKey: unknownKey }),
      () =>
        worker.request('duplicate.compare', {
          identityKey: unknownKey,
          leftCopyId: 'local:a',
          rightCopyId: 'local:b',
        }),
      () => worker.request('sync.setBotEnabled', { identityKey: unknownKey, enabled: true }),
      () => worker.request('pending.triggerSafeRestart', { confirm: true }),
    ]) {
      await assert.rejects(call, (error: unknown) => {
        const code = (error as { code?: string }).code
        assert.notEqual(code, 'unknown_method')
        return true
      })
    }

    for (const envelope of [
      await worker.request('sync.applyDiffSelection', {
        identityKey: unknownKey,
        soulChoices: {},
        fileChoices: {},
        metaChoices: {
          agent: 'skip',
          'launch.model': 'skip',
          'launch.options': 'skip',
          itemsStale: 'skip',
          lookAround: 'skip',
        },
        avatarChoice: 'skip',
        mcpChoices: {},
      }),
      await worker.request('sync.publishLocalBot', { identityKey: unknownKey }),
      await worker.request('sync.deleteRemoteBot', { identityKey: unknownKey, confirmDeleteRemote: true }),
      await worker.request('sync.resolveConflict', { strategy: 'abort' }),
      await worker.request('duplicate.resolveRemote', {
        identityKey: unknownKey,
        keepCopyId: 'local:a',
        removeRemoteDirs: ['bots/a'],
      }),
    ]) {
      assert.equal(envelope.status, 'failed')
      assert.ok(envelope.error)
      assert.notEqual(envelope.error?.code, 'unknown_method')
    }

    const cancelled = await worker.request('pending.cancel', { opId: 'missing-op' })
    assert.equal(cancelled.ok, true)
    assert.deepEqual(cancelled.pendingOps, [])

    const dismissed = await worker.request('pending.dismissLastResult')
    assert.equal(dismissed.ok, true)

    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test('the three commands report usable text and keep the status bar current', async () => {
  const { worker, cleanup } = await mount()
  try {
    const refreshed = await worker.command('botSync.refresh')
    assert.equal(typeof refreshed, 'string')
    assert.match(String(refreshed), /Bot 同步/)

    const status = await worker.command('botSync.showStatus')
    assert.match(String(status), /仓库：未配置/)
    assert.match(String(status), /待应用：0 项/)

    const health = await worker.command('botSync.checkHealth')
    assert.match(String(health), /Git：/)
    assert.match(String(health), /Magpie：/)
    assert.match(String(health), /钥匙串：/)

    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test('Git option injection and traversal are refused before Git runs', async () => {
  const { worker, cleanup } = await mount()
  try {
    await assert.rejects(
      () =>
        worker.request('config.save', {
          owner: 'example-owner',
          repo: 'example-repo',
          branch: '--upload-pack=evil',
          folder: '',
        }),
      /Git 分支名不合法/,
    )
    await assert.rejects(
      () =>
        worker.request('config.save', {
          owner: 'example-owner',
          repo: '..',
          branch: 'main',
          folder: '',
        }),
      /GitHub 仓库名不合法/,
    )
    await assert.rejects(
      () =>
        worker.request('config.save', {
          owner: 'example-owner',
          repo: 'example-repo',
          branch: 'main',
          folder: '../../outside',
        }),
      /子目录路径不合法/,
    )

    const injected = await worker.request('config.testConnection', {
      owner: 'example-owner',
      repo: 'example-repo',
      branch: '--upload-pack=evil',
    })
    assert.equal(injected.ok, false)
    assert.equal(injected.errorCode, 'invalid_config')

    const traversal = await worker.request('config.testConnection', {
      owner: 'example-owner',
      repo: '..',
      branch: 'main',
    })
    assert.equal(traversal.ok, false)
    assert.equal(traversal.errorCode, 'invalid_config')
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test('a safe restart without an explicit confirmation is refused', async () => {
  const { worker, cleanup } = await mount()
  try {
    await assert.rejects(
      () => worker.request('pending.triggerSafeRestart', {} as never),
      (error: unknown) => {
        const candidate = error as { code?: string; message?: string }
        assert.equal(candidate.code, 'invalid_params')
        assert.match(candidate.message ?? '', /显式确认/)
        return true
      },
    )
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test('the worker serves a real Mascot SVG and refuses anything outside the whitelist', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-worker-mascot-'))
  const assets = join(root, 'app.asar.unpacked', 'out', 'renderer', 'assets')
  mkdirSync(assets, { recursive: true })
  writeFileSync(
    join(assets, 'R3-abc12345.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="var(--avatar-bg,#b3dbf4)"/><circle cx="32" cy="32" r="12" stroke-width="var(--avatar-rim,0)"/></svg>',
  )
  const proc = process as NodeJS.Process & { resourcesPath?: string }
  const previousResourcesPath = proc.resourcesPath
  proc.resourcesPath = root
  const { worker, cleanup } = await mount()
  try {
    const answer = await worker.request('avatar.getMascotSvg', { mascotId: 'R3', color: '#b5e3d8' })
    assert.equal(answer.available, true)
    assert.equal(answer.mimeType, 'image/svg+xml')
    assert.match(answer.svg ?? '', /fill="#b5e3d8"/)
    assert.ok(Buffer.byteLength(answer.svg ?? '') < RESPONSE_BUDGET, 'one Mascot fits the answer budget')

    assert.equal((await worker.request('avatar.getMascotSvg', { mascotId: 'Z9' })).available, false)
    for (const input of [
      { mascotId: '../R3' },
      { mascotId: 'r3' },
      { mascotId: '' },
      { mascotId: 'R3', color: 'red' },
      { mascotId: 'R3', color: '#12345' },
    ]) {
      assert.equal((await worker.request('avatar.getMascotSvg', input)).available, false)
    }
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    cleanup()
    if (previousResourcesPath === undefined) delete proc.resourcesPath
    else proc.resourcesPath = previousResourcesPath
    rmSync(root, { recursive: true, force: true })
  }
})

test('the sync-header requests refuse bad input with a readable error instead of crashing', async () => {
  const { worker, cleanup } = await mount()
  try {
    const unknownKey = 'f'.repeat(64)
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ['mcp.getSyncHeaders', {}, /缺少 Bot 标识/],
      ['mcp.getSyncHeaders', { identityKey: '   ' }, /缺少 Bot 标识/],
      ['mcp.getSyncHeaders', { identityKey: 42 }, /缺少 Bot 标识/],
      ['mcp.getSyncHeaders', { identityKey: unknownKey }, /unknown Bot/],
      ['mcp.saveSyncHeaders', { serverName: 'x', headers: {} }, /缺少 Bot 标识/],
      ['mcp.saveSyncHeaders', { identityKey: unknownKey, headers: {} }, /缺少 MCP Server 名称/],
      [
        'mcp.saveSyncHeaders',
        { identityKey: unknownKey, serverName: 'x', headers: ['a'] },
        /请求头必须是键值对象/,
      ],
      ['mcp.saveSyncHeaders', { identityKey: unknownKey, serverName: 'x' }, /请求头必须是键值对象/],
      [
        'mcp.saveSyncHeaders',
        { identityKey: unknownKey, serverName: 'x', headers: { Authorization: 'Bearer x' } },
        /unknown Bot/,
      ],
    ]
    for (const [name, input, pattern] of cases) {
      await assert.rejects(
        () => worker.request(name as never, input as never),
        (error: unknown) => {
          const candidate = error as { code?: string; message?: string }
          assert.equal(candidate.code, 'invalid_params', `${name} ${JSON.stringify(input)}`)
          assert.match(candidate.message ?? '', pattern)
          return true
        },
      )
    }
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    cleanup()
  }
})

test('sync.getBootstrap probes the local magpie gateway only once', async () => {
  let fingerprints = 0
  const server = createServer((_req, res) => {
    fingerprints += 1
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ name: 'magpie', mcp_hub: true }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { worker, root, cleanup } = await mount()
  try {
    const port = (server.address() as AddressInfo).port
    const magpieDir = join(root, 'home', '.config', 'magpie')
    mkdirSync(magpieDir, { recursive: true })
    writeFileSync(join(magpieDir, 'gateway.json'), JSON.stringify({ addr: `127.0.0.1:${port}` }))
    const bootstrap = await worker.request('sync.getBootstrap')
    assert.equal(bootstrap.magpie.found, true)
    assert.equal(fingerprints, 1, 'planner extras and worker bootstrap must share one magpie probe')
  } finally {
    await worker.deactivate()
    cleanup()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
