import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mountWorker, mockHost, test } from 'orca/testing'
import * as workerModule from '../src/worker.ts'
import { createPromptHook, renderActiveWorkContext } from '../src/prompt-hook.ts'

const active = { project_id: 'demo-novel', path: 'works/demo-novel', title: '示例作品' }
const event = { agent: 'codex', terminalId: 't1', prompt: '继续写下一章', inputKind: 'driving' as const }

test('prompt hook prepends the active work context', () => {
  const hook = createPromptHook({
    isEnabled: () => true,
    getActiveProject: (terminalId) => (terminalId === 't1' ? active : null),
  })
  let forwarded: any = null
  const result = hook(event, ((next: any) => {
    forwarded = next
    return { kind: 'continue', event: next }
  }) as any)
  assert.equal(forwarded.prompt, `${renderActiveWorkContext(active)}\n\n继续写下一章`)
  assert.equal((result as any).kind, 'continue')
})

test('prompt hook does not inject twice', () => {
  const hook = createPromptHook({
    isEnabled: () => true,
    getActiveProject: () => active,
  })
  let forwarded = false
  const result = hook({ ...event, prompt: '请改 works/demo-novel/01_novel/chapters/001.md' }, (() => {
    forwarded = true
    return { kind: 'continue' }
  }) as any)
  assert.equal(result, undefined)
  assert.equal(forwarded, false)
})

test('prompt hook passes through when disabled or the terminal is unknown', () => {
  let forwarded = false
  const disabled = createPromptHook({ isEnabled: () => false, getActiveProject: () => active })
  assert.equal(disabled(event, (() => { forwarded = true; return { kind: 'continue' } }) as any), undefined)
  const unknown = createPromptHook({ isEnabled: () => true, getActiveProject: () => null })
  assert.equal(unknown(event, (() => { forwarded = true; return { kind: 'continue' } }) as any), undefined)
  assert.equal(forwarded, false)
})

test('worker hook reads the active work file and injects for a known terminal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-m2-prompt-'))
  mkdirSync(join(root, 'works'), { recursive: true })
  mkdirSync(join(root, 'packages', 'core'), { recursive: true })
  mkdirSync(join(root, '.novel-workbench'), { recursive: true })
  writeFileSync(join(root, '.novel-workbench', 'active-work.json'), JSON.stringify({
    project_id: 'demo-novel',
    path: 'works/demo-novel',
    title: '示例作品',
    updated_at: '2026-01-01T00:00:00.000Z',
  }))
  const host = mockHost({
    settings: { autoStartServer: false },
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-prompt',
        branch: 'main',
        displayName: 'prompt-test',
        terminals: [{ id: 't1' }],
      },
      'workspace.list': {
        workspaces: [{
          id: 'ws-prompt',
          path: root,
          hostId: 'local',
          kind: 'worktree',
          branch: 'main',
          name: 'prompt-test',
        }],
        truncated: false,
      },
    },
  })
  const worker = await mountWorker(workerModule, {
    host,
    events: ['workspace.changed', 'workspace.removed', 'agent.status.changed'],
    commands: ['novelWorkbench.open', 'novelWorkbench.restartServer', 'novelWorkbench.showStatus'],
    hooks: ['agent.prompt.before'],
  })
  try {
    const decision = await worker.hooks.fire('agent.prompt.before', {
      agent: 'codex',
      terminalId: 't1',
      prompt: '继续写下一章',
      inputKind: 'driving',
    })
    assert.equal(decision.kind, 'continue')
    assert.match((decision as any).event.prompt, /works\/demo-novel/)
    assert.match((decision as any).event.prompt, /继续写下一章/)

    const duplicate = await worker.hooks.fire('agent.prompt.before', {
      agent: 'codex',
      terminalId: 't1',
      prompt: '请改 works/demo-novel/01_novel/chapters/001.md',
      inputKind: 'driving',
    })
    assert.equal(duplicate.kind, 'continue')
    assert.equal((duplicate as any).event.prompt, '请改 works/demo-novel/01_novel/chapters/001.md')
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})
