import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// The plugin manifest is the contract Orca installs and authorises. These assertions lock the
// capability the middle-bar jump needs and the new setting that ships with 0.4.0.
const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')) as {
  version: string
  capabilities: { kind: string }[]
  contributes: { settings: { key: string; type?: string; default?: unknown }[] }
}

test('the manifest is 0.4.1 and declares workspace:write so terminal.focus can work', () => {
  assert.equal(manifest.version, '0.4.1')
  assert.ok(
    manifest.capabilities.some((capability) => capability.kind === 'workspace:write'),
    'without workspace:write the host denies terminal.focus / workspace.open',
  )
  assert.ok(manifest.capabilities.some((capability) => capability.kind === 'workspace:read'))
})

test('the showHomeChat setting is a boolean that defaults to false', () => {
  const setting = manifest.contributes.settings.find((entry) => entry.key === 'showHomeChat')
  assert.ok(setting, 'the setting is declared')
  assert.equal(setting?.type, 'boolean')
  assert.equal(setting?.default, false)
})
