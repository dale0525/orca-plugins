import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// The plugin manifest is the contract Orca installs and authorises. These assertions lock the
// capability the middle-bar jump needs, the settings 0.5.x ships, and the 0.5.2 decision to keep one
// global board: no `newFiles`, so a person can never spawn a second `.taskflow` window by accident.
const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')) as {
  version: string
  description: string
  capabilities: { kind: string }[]
  contributes: {
    settings: { key: string; type?: string; default?: unknown; description?: string; title?: string }[]
    panels?: unknown[]
    customEditors?: { id: string; entry: string }[]
    newFiles?: unknown[]
    commands?: { id: string }[]
    statusBarItems?: { id: string; command: string }[]
    hooks?: { event: string }[]
    mcpServers?: { name: string; url: string }[]
  }
}

test('the manifest is 0.11.0 and declares workspace:write so terminal.focus can work', () => {
  assert.equal(manifest.version, '0.11.0')
  assert.ok(
    manifest.capabilities.some((capability) => capability.kind === 'workspace:write'),
    'without workspace:write the host denies terminal.focus / workspace.open',
  )
  assert.ok(manifest.capabilities.some((capability) => capability.kind === 'workspace:read'))
})

test('0.8.0 adds zero capabilities: the exact 0.6.0 capability set stays unchanged', () => {
  assert.deepEqual(
    manifest.capabilities.map((capability) => capability.kind).sort(),
    [
      'agent:read',
      'notifications:show',
      'settings:own',
      'storage:own',
      'workspace:read',
      'workspace:write',
    ],
  )
})

test('0.7.0 declares the two GitHub Issues repo settings (strings, empty defaults)', () => {
  for (const key of ['githubIssueExtraRepos', 'githubIssueExcludedRepos']) {
    const setting = manifest.contributes.settings.find((entry) => entry.key === key)
    assert.ok(setting, `${key} is declared`)
    assert.equal(setting?.type, 'string')
    assert.equal(setting?.default, '')
  }
})

test('the right-hand panel is gone: one full-width board, two commands', () => {
  assert.equal(manifest.contributes.panels, undefined, 'no right-hand panel is registered any more')
  const commandIds = (manifest.contributes.commands ?? []).map((command) => command.id)
  assert.deepEqual(commandIds.sort(), ['taskFlow.openBoard', 'taskFlow.refresh'])
  assert.equal(commandIds.includes('taskFlow.showPanel'), false)
  assert.deepEqual(
    (manifest.contributes.customEditors ?? []).map((editor) => editor.entry),
    ['src/editor/index.html'],
  )
  // The description now names the board only; the deleted panel must not survive in prose either.
  assert.match(manifest.description, /全宽 5 列/)
  assert.doesNotMatch(manifest.description, /面板/)
})

test('there is exactly one board: no newFiles template can create a second .taskflow window', () => {
  assert.equal(manifest.contributes.newFiles, undefined, 'contributes.newFiles is removed in 0.5.2')
})

test('the status bar and the prompt hook keep the reduce-and-keep-warm contract', () => {
  assert.deepEqual(
    manifest.contributes.statusBarItems?.map((item) => [item.id, item.command]),
    [['task-flow-status', 'taskFlow.openBoard']],
  )
  assert.deepEqual(
    manifest.contributes.hooks?.map((hook) => hook.event),
    ['agent.prompt.before'],
  )
})

test('the showHomeChat setting is a boolean that defaults to false', () => {
  const setting = manifest.contributes.settings.find((entry) => entry.key === 'showHomeChat')
  assert.ok(setting, 'the setting is declared')
  assert.equal(setting?.type, 'boolean')
  assert.equal(setting?.default, false)
})

test('编排/收尾 Bot 的设置说明指向看板内可视化下拉，而非手填', () => {
  for (const key of ['orchestratorBot', 'closeoutBot']) {
    const setting = manifest.contributes.settings.find((entry) => entry.key === key)
    assert.ok(setting, `${key} is declared`)
    assert.match(setting?.description ?? '', /可视化下拉/, `${key} points at the in-board picker`)
    assert.match(setting?.description ?? '', /高级手动覆写/, `${key} marks the field as an advanced override`)
  }
})

test('the showBoardProjectInSidebar setting is a boolean that defaults to false (auto-hide)', () => {
  const setting = manifest.contributes.settings.find((entry) => entry.key === 'showBoardProjectInSidebar')
  assert.ok(setting, 'the setting is declared')
  assert.equal(setting?.type, 'boolean')
  assert.equal(setting?.default, false)
})

test('0.6.0 declares the loopback MCP server and the closeOrchestratorOnReclaim setting (default true)', () => {
  assert.deepEqual(manifest.contributes.mcpServers, [
    { name: 'task-flow', url: 'http://127.0.0.1:41743/mcp' },
  ])
  const setting = manifest.contributes.settings.find((entry) => entry.key === 'closeOrchestratorOnReclaim')
  assert.ok(setting, 'the setting is declared')
  assert.equal(setting?.type, 'boolean')
  assert.equal(setting?.default, true)
  assert.equal(setting?.title, '收尾完成后自动关闭编排会话')
})

test('0.8.0 declares the two mobile web settings with the contract defaults and bounds', () => {
  const settings = manifest.contributes.settings
  const enable = settings.find((entry) => entry.key === 'enableMobileWeb') as
    | { type?: string; default?: unknown; title?: string; description?: string }
    | undefined
  assert.ok(enable, 'enableMobileWeb is declared')
  assert.equal(enable?.type, 'boolean')
  assert.equal(enable?.default, false)
  assert.match(enable?.title ?? '', /手机网页版看板/)
  assert.match(enable?.description ?? '', /局域网|Tailscale/)

  const port = settings.find((entry) => entry.key === 'mobileWebPort') as
    | {
        type?: string
        default?: unknown
        minimum?: number
        maximum?: number
        title?: string
        description?: string
      }
    | undefined
  assert.ok(port, 'mobileWebPort is declared')
  assert.equal(port?.type, 'integer')
  assert.equal(port?.default, 41744)
  assert.equal(port?.minimum, 1024)
  assert.equal(port?.maximum, 65535)
  assert.match(port?.title ?? '', /端口/)
  assert.match(port?.description ?? '', /41744/)
})
