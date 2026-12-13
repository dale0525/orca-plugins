import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// The plugin manifest is the contract Orca installs and authorises. These assertions lock the
// capability the middle-bar jump needs, the new setting that ships with 0.4.0, and the 0.5.1
// decision to drop the right-hand panel in favour of the full-width board alone.
const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')) as {
  version: string
  description: string
  capabilities: { kind: string }[]
  contributes: {
    settings: { key: string; type?: string; default?: unknown; description?: string }[]
    panels?: unknown[]
    customEditors?: { id: string; entry: string }[]
    commands?: { id: string }[]
    statusBarItems?: { id: string; command: string }[]
    hooks?: { event: string }[]
  }
}

test('the manifest is 0.5.1 and declares workspace:write so terminal.focus can work', () => {
  assert.equal(manifest.version, '0.5.1')
  assert.ok(
    manifest.capabilities.some((capability) => capability.kind === 'workspace:write'),
    'without workspace:write the host denies terminal.focus / workspace.open',
  )
  assert.ok(manifest.capabilities.some((capability) => capability.kind === 'workspace:read'))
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