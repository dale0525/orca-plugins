import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentCliStatus, canRunAgentCli, runningFromActiveRun } from '../src/ui/agent-cli-panel.ts'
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
