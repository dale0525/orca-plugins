import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  agentCliStatus,
  canRunAgentCli,
  isOrcaManagedAgentCli,
  mountAgentCliPanel,
  runningFromActiveRun,
} from '../src/ui/agent-cli-panel.ts'
import type { AgentCliItemView } from '../src/protocol.ts'

test('agent CLI row status and action availability are pure presentation rules', () => {
  const base: AgentCliItemView = {
    id: 'pi',
    name: 'Pi',
    command: 'pi',
    source: 'external',
    installed: true,
    version: '1.8.0',
    orcaRecognized: true,
    action: 'update',
    manager: 'npm',
    commandPlan: {
      manager: 'npm',
      file: 'npm',
      args: ['install', '-g', '@earendil-works/pi-coding-agent@latest'],
      display: 'npm install -g @earendil-works/pi-coding-agent@latest',
    },
    manualCommand: 'npm install -g @earendil-works/pi-coding-agent@latest',
  }
  assert.deepEqual(agentCliStatus(base), { label: 'v1.8.0', tone: 'success' })
  assert.equal(canRunAgentCli(base), true)
  assert.deepEqual(agentCliStatus({ ...base, installed: false, version: null }), {
    label: '未安装',
    tone: 'idle',
  })
  assert.equal(canRunAgentCli({ ...base, commandPlan: null }), false)
})

test('runningFromActiveRun restores a remounted panel into the live running state', () => {
  assert.equal(runningFromActiveRun(null), null)
  assert.equal(runningFromActiveRun(undefined), null)
  assert.deepEqual(
    runningFromActiveRun({
      cliId: 'opencode',
      runId: 'mock-opencode-1',
      commandDisplay: 'npm install -g opencode-ai@latest',
      tail: ['added 1 package'],
    }),
    {
      cliId: 'opencode',
      runId: 'mock-opencode-1',
      commandDisplay: 'npm install -g opencode-ai@latest',
      tail: ['added 1 package'],
      local: false,
    },
  )
})


test('Orca-managed CLI rows demote the primary update action', () => {
  const managed: AgentCliItemView = {
    id: 'opencode2',
    name: 'OpenCode 2',
    command: 'opencode2',
    source: 'orca',
    installed: true,
    version: '2.0.0',
    orcaRecognized: true,
    action: 'update',
    manager: 'npm',
    commandPlan: {
      manager: 'npm',
      file: 'npm',
      args: ['install', '-g', '@opencode/cli@latest'],
      display: 'npm install -g @opencode/cli@latest',
    },
    manualCommand: 'npm install -g @opencode/cli@latest',
  }
  assert.equal(isOrcaManagedAgentCli(managed), true)
  assert.equal(canRunAgentCli(managed), false, 'managed rows never expose the primary auto-update button')
})

test('agent CLI panel shows the effective commandPlan and never invents npm guidance for native installs', async () => {
  const container = {
    innerHTML: '',
    addEventListener() {},
    querySelector() {
      return null
    },
  }
  const managedOpencode: AgentCliItemView = {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    source: 'orca',
    installed: true,
    version: '2.0.0',
    orcaRecognized: true,
    action: 'update',
    manager: 'brew',
    commandPlan: {
      manager: 'brew',
      file: 'brew',
      args: ['upgrade', 'opencode'],
      display: 'brew upgrade opencode',
    },
    // Deliberately stale/misleading fallback: the UI must prefer the effective plan.
    manualCommand: 'npm install -g opencode-ai@latest',
  }
  const nativePi: AgentCliItemView = {
    id: 'pi',
    name: 'Pi',
    command: 'pi',
    source: 'external',
    installed: true,
    version: '1.8.0',
    orcaRecognized: true,
    action: 'update',
    manager: null,
    commandPlan: null,
    // Stale/misleading npm fallback must be normalized by the UI for a native/unknown install.
    manualCommand: 'npm install -g @earendil-works/pi-coding-agent@latest',
  }
  const previous = (globalThis as unknown as { orca?: unknown }).orca
  ;(globalThis as unknown as { orca?: unknown }).orca = {
    plugin: {
      async request(name: string) {
        if (name !== 'taskflow.listAgentClis') throw new Error(`unexpected RPC ${name}`)
        return {
          ok: true,
          items: [managedOpencode, nativePi],
          managers: [{ id: 'npm', available: true }, { id: 'brew', available: true }],
          checkedAt: 1,
          partial: false,
          activeRun: null,
        }
      },
      on() {
        return { dispose() {} }
      },
    },
  }
  try {
    const panel = mountAgentCliPanel(container as unknown as HTMLElement)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const html = container.innerHTML
    assert.ok(html.includes('brew upgrade opencode'), 'effective brew plan is shown')
    assert.equal(html.includes('npm install -g opencode-ai@latest'), false, 'stale npm fallback is not shown')
    assert.ok(html.includes('Orca 托管，自动更新'))
    assert.equal(html.includes('data-role="cli-action" data-cli-id="opencode"'), false)
    assert.ok(html.includes('请通过 Pi 官方安装指引或原安装渠道更新（pi）'))
    assert.equal(html.includes('npm install -g @earendil-works/pi-coding-agent@latest'), false)
    panel.dispose()
  } finally {
    ;(globalThis as unknown as { orca?: unknown }).orca = previous
  }
})
