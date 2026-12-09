import assert from 'node:assert/strict'
import { test } from 'orca/testing'
import { createAgentDispatcher, selectAgent } from '../src/agent-dispatch.ts'

function hostWith(agents: unknown[], launched: unknown[] = []) {
  const calls: { method: string; params: any }[] = []
  return {
    calls,
    async call(method: string, params?: unknown) {
      calls.push({ method, params })
      if (method === 'agents.list') return { agents }
      if (method === 'agent.launch') {
        launched.push(params)
        return { terminalId: 't-launched' }
      }
      throw new Error(`unexpected host call ${method}`)
    },
  }
}

test('chat dispatch skips plain shells and prefers the configured agent', async () => {
  const sent: { args: string[]; input?: string }[] = []
  const runCli = async (args: string[], options?: { input?: string }) => {
    sent.push({ args, input: options?.input })
    return { ok: true, code: 0, stdout: '{"ok":true}', stderr: '' }
  }
  const host = hostWith([
    { terminalId: 't-shell', agent: null, state: 'waiting', stateStartedAt: 9 },
    { terminalId: 't-codex', agent: 'codex', state: 'waiting', stateStartedAt: 1 },
    { terminalId: 't-claude', agent: 'claude', state: 'done', stateStartedAt: 2 },
  ])
  const dispatcher = createAgentDispatcher({ host, runCli, defaultAgent: 'codex' })
  const result = await dispatcher.dispatch({
    mode: 'chat',
    prompt: '第一行\n第二行：改这一章',
    workspaceId: 'ws',
    workspacePath: '/repo',
  })
  assert.equal(result.ok, true)
  assert.equal(result.terminalId, 't-codex')
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].args, [
    'terminal', 'send',
    '--terminal=t-codex',
    '--text=第一行\n第二行：改这一章',
    '--enter',
    '--json',
  ])
})

test('chat dispatch passes leading-dash prompts as one bound argument', async () => {
  const sent: string[][] = []
  const runCli = async (args: string[]) => {
    sent.push(args)
    return { ok: true, code: 0, stdout: '{"ok":true}', stderr: '' }
  }
  const dispatcher = createAgentDispatcher({
    host: hostWith([{ terminalId: 't1', agent: 'codex', state: 'waiting' }]),
    runCli,
  })
  for (const prompt of ['---\ntitle: test\n---', '- 要点一\n- 要点二', '--help']) {
    const result = await dispatcher.dispatch({
      mode: 'chat',
      prompt,
      workspaceId: 'ws',
      workspacePath: '/repo',
    })
    assert.equal(result.ok, true)
  }
  assert.equal(sent.length, 3)
  for (const [index, prompt] of ['---\ntitle: test\n---', '- 要点一\n- 要点二', '--help'].entries()) {
    const args = sent[index]
    assert.equal(args.filter((arg) => arg.startsWith('--text')).length, 1)
    assert.ok(args.includes(`--text=${prompt}`))
    assert.equal(args.includes('--help'), false)
  }
})

test('chat dispatch refuses an injected agent name', async () => {
  let called = false
  const dispatcher = createAgentDispatcher({
    host: hostWith([{ terminalId: 't1', agent: 'codex', state: 'waiting' }]),
    runCli: async () => {
      called = true
      return { ok: true, code: 0, stdout: '{"ok":true}', stderr: '' }
    },
  })
  for (const agent of ['--help', '-x', 'codex\u0000']) {
    const result = await dispatcher.dispatch({
      mode: 'chat',
      prompt: '继续',
      workspaceId: 'ws',
      workspacePath: '/repo',
      agent,
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'invalid_agent')
  }
  assert.equal(called, false)
})

test('selectAgent skips shell terminals and busy agents', () => {
  const selected = selectAgent([
    { terminalId: 't-shell', agent: null, state: 'waiting' },
    { terminalId: 't-busy', agent: 'codex', state: 'working' },
    { terminalId: 't-idle', agent: 'claude', state: 'done', stateStartedAt: 4 },
  ], 'auto')
  assert.equal(selected?.terminalId, 't-idle')
})

test('chat dispatch refuses to interrupt a busy agent', async () => {
  const sent: string[][] = []
  const runCli = async (args: string[]) => {
    sent.push(args)
    return { ok: true, code: 0, stdout: '{"ok":true}', stderr: '' }
  }
  const host = hostWith([
    { terminalId: 't-busy', agent: 'codex', state: 'working', stateStartedAt: 1 },
    { terminalId: '', agent: 'claude', state: 'working', stateStartedAt: 1 },
  ])
  const dispatcher = createAgentDispatcher({ host, runCli })
  const result = await dispatcher.dispatch({
    mode: 'chat',
    prompt: '不要强插',
    workspaceId: 'ws',
    workspacePath: '/repo',
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'agent_busy')
  assert.equal(result.canLaunchNew, true)
  assert.equal(sent.length, 0)
  assert.equal(host.calls.some((call) => call.method === 'agent.launch'), false)
})

test('chat dispatch launches a new agent when no agent runs', async () => {
  const launched: any[] = []
  const host = hostWith([], launched)
  const dispatcher = createAgentDispatcher({
    host,
    runCli: async () => ({ ok: true, code: 0, stdout: '{}', stderr: '' }),
    defaultAgent: 'claude',
  })
  const result = await dispatcher.dispatch({
    mode: 'chat',
    prompt: '立项指令',
    workspaceId: 'ws',
    workspacePath: '/repo',
  })
  assert.equal(result.ok, true)
  assert.equal(result.launched, true)
  assert.equal(result.agent, 'claude')
  assert.equal(result.terminalId, 't-launched')
  assert.equal(launched.length, 1)
  assert.deepEqual(launched[0], { workspaceId: 'ws', agent: 'claude', prompt: '立项指令' })
})

test('chat dispatch reads the default agent through a getter at dispatch time', async () => {
  let preferred = 'codex'
  const launched: any[] = []
  const dispatcher = createAgentDispatcher({
    host: hostWith([], launched),
    defaultAgent: () => preferred,
  })
  const request = { mode: 'chat' as const, prompt: '派发', workspaceId: 'ws', workspacePath: '/repo' }
  await dispatcher.dispatch(request)
  preferred = 'claude'
  await dispatcher.dispatch(request)
  assert.deepEqual(launched.map((row) => row.agent), ['codex', 'claude'])
})

test('chat dispatch omits workspaceId on older host APIs and filters rows', async () => {
  const host = hostWith([
    { terminalId: 't-other', agent: 'codex', state: 'waiting', workspaceId: 'other' },
    { terminalId: 't-here', agent: 'codex', state: 'waiting', workspaceId: 'ws' },
  ])
  const sent: string[][] = []
  const dispatcher = createAgentDispatcher({
    host,
    apiMinor: 9,
    runCli: async (args: string[]) => {
      sent.push(args)
      return { ok: true, code: 0, stdout: '{"ok":true}', stderr: '' }
    },
  })
  const result = await dispatcher.dispatch({
    mode: 'chat',
    prompt: '继续',
    workspaceId: 'ws',
    workspacePath: '/repo',
  })
  assert.equal(result.terminalId, 't-here')
  assert.deepEqual(host.calls.find((call) => call.method === 'agents.list')?.params, undefined)
  assert.ok(sent[0].includes('--terminal=t-here'))
})

test('chat dispatch does not report success for a non JSON exit 0', async () => {
  const dispatcher = createAgentDispatcher({
    host: hostWith([{ terminalId: 't1', agent: 'codex', state: 'waiting' }]),
    runCli: async () => ({ ok: true, code: 0, stdout: 'orca terminal send help text', stderr: '' }),
  })
  const result = await dispatcher.dispatch({
    mode: 'chat',
    prompt: '--help',
    workspaceId: 'ws',
    workspacePath: '/repo',
  })
  assert.equal(result.ok, false)
  assert.equal(result.fallback, 'clipboard')
  assert.equal(result.reason, 'terminal_send_failed')
})

test('orchestrated dispatch feeds the spec on stdin and routes model with effort', async () => {
  const runs: { args: string[]; input?: string }[] = []
  const runCli = async (args: string[], options?: { input?: string }) => {
    runs.push({ args, input: options?.input })
    return {
      ok: true,
      code: 0,
      stdout: '{"ok":true,"result":{"taskId":"job-1","dispatchId":"dispatch-1","terminalId":"t-9"}}',
      stderr: '',
    }
  }
  const dispatcher = createAgentDispatcher({ host: hostWith([]), runCli })
  const result = await dispatcher.dispatch({
    mode: 'orchestrated',
    workspaceId: 'ws',
    workspacePath: '/repo',
    agent: 'claude',
    model: 'claude-opus',
    effort: 'high',
    spec: '{"task":"巡检"}',
  })
  assert.equal(result.ok, true)
  assert.equal(result.taskId, 'job-1')
  assert.equal(result.dispatchId, 'dispatch-1')
  assert.equal(runs.length, 1)
  assert.deepEqual(runs[0].args, [
    'orchestration', 'worker-start',
    '--spec-file', '-',
    '--worktree=path:/repo',
    '--agent=claude',
    '--keep-open',
    '--json',
    '--model=claude-opus',
    '--effort=high',
  ])
  assert.equal(runs[0].input, '{"task":"巡检"}')
})

test('orchestrated dispatch reads reasoning_effort when a model is chosen', async () => {
  const runs: string[][] = []
  const dispatcher = createAgentDispatcher({
    host: hostWith([]),
    runCli: async (args: string[]) => {
      runs.push(args)
      return { ok: true, code: 0, stdout: '{"ok":true,"result":{}}', stderr: '' }
    },
  })
  const result = await dispatcher.dispatch({
    mode: 'orchestrated',
    workspaceId: 'ws',
    workspacePath: '/repo',
    agent: 'codex',
    model: 'gpt-5.3-codex',
    routing: { reasoning_effort: 'high' },
    spec: 'continuity instruction',
  })
  assert.equal(result.ok, true)
  assert.ok(runs[0].includes('--effort=high'))
})

test('orchestrated dispatch ignores a default reasoning_effort when no model is chosen', async () => {
  const runs: string[][] = []
  const dispatcher = createAgentDispatcher({
    host: hostWith([]),
    runCli: async (args: string[]) => {
      runs.push(args)
      return { ok: true, code: 0, stdout: '{"ok":true,"result":{}}', stderr: '' }
    },
  })
  const result = await dispatcher.dispatch({
    mode: 'orchestrated',
    workspaceId: 'ws',
    workspacePath: '/repo',
    agent: 'codex',
    routing: { reasoning_effort: 'medium' },
    spec: 'continuity instruction',
  })
  assert.equal(result.ok, true)
  assert.equal(runs[0].some((arg) => arg.startsWith('--effort')), false)
})

test('orchestrated dispatch refuses effort without a model', async () => {
  let called = false
  const dispatcher = createAgentDispatcher({
    host: hostWith([]),
    runCli: async () => {
      called = true
      return { ok: true, code: 0, stdout: '{}', stderr: '' }
    },
  })
  const result = await dispatcher.dispatch({
    mode: 'orchestrated',
    workspaceId: 'ws',
    workspacePath: '/repo',
    agent: 'claude',
    effort: 'high',
    spec: 'task',
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'effort_requires_model')
  assert.equal(called, false)
})

test('orchestrated dispatch refuses injected model and effort values', async () => {
  let called = false
  const dispatcher = createAgentDispatcher({
    host: hostWith([]),
    runCli: async () => {
      called = true
      return { ok: true, code: 0, stdout: '{"ok":true}', stderr: '' }
    },
  })
  const base = { mode: 'orchestrated' as const, workspaceId: 'ws', workspacePath: '/repo', agent: 'codex', spec: 'task' }
  const model = await dispatcher.dispatch({ ...base, model: '--help' })
  assert.equal(model.reason, 'invalid_model')
  const effort = await dispatcher.dispatch({ ...base, model: 'gpt-5', effort: '-x' })
  assert.equal(effort.reason, 'invalid_effort')
  assert.equal(called, false)
})

test('orchestrated dispatch does not report success for a non JSON exit 0', async () => {
  const dispatcher = createAgentDispatcher({
    host: hostWith([]),
    runCli: async () => ({ ok: true, code: 0, stdout: 'worker-start help', stderr: '' }),
  })
  const result = await dispatcher.dispatch({
    mode: 'orchestrated',
    workspaceId: 'ws',
    workspacePath: '/repo',
    agent: 'codex',
    spec: 'task',
  })
  assert.equal(result.ok, false)
  assert.equal(result.fallback, 'clipboard')
  assert.equal(result.reason, 'orchestration_failed')
})

test('dispatch falls back to the clipboard when the CLI fails', async () => {
  const dispatcher = createAgentDispatcher({
    host: hostWith([{ terminalId: 't1', agent: 'codex', state: 'waiting' }]),
    runCli: async () => ({ ok: false, code: 1, stdout: '', stderr: 'boom' }),
  })
  const result = await dispatcher.dispatch({
    mode: 'chat',
    prompt: '继续',
    workspaceId: 'ws',
    workspacePath: '/repo',
  })
  assert.equal(result.ok, false)
  assert.equal(result.fallback, 'clipboard')
  assert.equal(result.reason, 'terminal_send_failed')
})
