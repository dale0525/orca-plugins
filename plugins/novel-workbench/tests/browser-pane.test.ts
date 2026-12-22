import assert from 'node:assert/strict'
import { test } from 'orca/testing'
import { closeStaleWorkbenchTabs, openWorkbench, type CliResult } from '../src/browser-pane.ts'

type Run = (args: string[]) => Promise<CliResult>

function ok(stdout: string): CliResult {
  return { ok: true, code: 0, stdout, stderr: '' }
}

function fail(stderr = 'boom'): CliResult {
  return { ok: false, code: 1, stdout: '', stderr }
}

function listResult(tabs: unknown[]): CliResult {
  return ok(JSON.stringify({ ok: true, result: { tabs } }))
}

const base = {
  workspaceId: 'ws-1',
  workspacePath: '/repo',
  splitDirection: 'right' as const,
}

test('an existing tab on port 41730 is not reused for a server on port 4173', async () => {
  const calls: string[][] = []
  const run: Run = async (args) => {
    calls.push(args)
    if (args[1] === 'list') {
      return listResult([{ url: 'http://127.0.0.1:41730/?workspace_id=other', browserPageId: 'page-other' }])
    }
    return ok(JSON.stringify({ ok: true, result: { browserPageId: 'page-new' } }))
  }
  const result = await openWorkbench({ ...base, serverUrl: 'http://127.0.0.1:4173', run })
  assert.equal(result.ok, true)
  assert.equal(result.reused, false)
  assert.equal(result.browserPageId, 'page-new')
  assert.equal(calls.some((args) => args[1] === 'switch'), false)
  assert.equal(calls.filter((args) => args[1] === 'create').length, 1)
})

test('an existing same origin tab is switched instead of duplicated', async () => {
  const calls: string[][] = []
  const run: Run = async (args) => {
    calls.push(args)
    if (args[1] === 'list') {
      return listResult([{ url: 'http://127.0.0.1:4173/?workspace_id=ws-1&theme=dark', browserPageId: 'page-1' }])
    }
    return ok(JSON.stringify({ ok: true, result: {} }))
  }
  const result = await openWorkbench({ ...base, serverUrl: 'http://127.0.0.1:4173/', run })
  assert.equal(result.ok, true)
  assert.equal(result.reused, true)
  assert.equal(result.browserPageId, 'page-1')
  const switched = calls.find((args) => args[1] === 'switch')
  if (!switched) throw new Error('expected a tab switch call')
  assert.equal(switched[switched.indexOf('--page') + 1], 'page-1')
  assert.equal(calls.some((args) => args[1] === 'create'), false)
})

test('a same origin tab for a different workspace is not reused', async () => {
  const calls: string[][] = []
  const run: Run = async (args) => {
    calls.push(args)
    if (args[1] === 'list') {
      return listResult([{
        url: 'http://127.0.0.1:4173/?workspace_id=ws-other',
        browserPageId: 'page-other',
      }])
    }
    return ok(JSON.stringify({ ok: true, result: { browserPageId: 'page-new' } }))
  }
  const result = await openWorkbench({ ...base, serverUrl: 'http://127.0.0.1:4173', run })
  assert.equal(result.ok, true)
  assert.equal(result.reused, false)
  assert.equal(result.browserPageId, 'page-new')
  assert.equal(calls.some((args) => args[1] === 'switch'), false)
  assert.equal(calls.filter((args) => args[1] === 'create').length, 1)
})

test('a same origin tab without workspace_id is not reused', async () => {
  const calls: string[][] = []
  const run: Run = async (args) => {
    calls.push(args)
    if (args[1] === 'list') {
      return listResult([{ url: 'http://127.0.0.1:4173/', browserPageId: 'page-manual' }])
    }
    return ok(JSON.stringify({ ok: true, result: { browserPageId: 'page-new' } }))
  }
  const result = await openWorkbench({ ...base, serverUrl: 'http://127.0.0.1:4173', run })
  assert.equal(result.ok, true)
  assert.equal(result.reused, false)
  assert.equal(result.browserPageId, 'page-new')
  assert.equal(calls.some((args) => args[1] === 'switch'), false)
  assert.equal(calls.filter((args) => args[1] === 'create').length, 1)
})

test('a failed split create retries without --split', async () => {
  const calls: string[][] = []
  const run: Run = async (args) => {
    calls.push(args)
    if (args[1] === 'list') return listResult([])
    if (args.includes('--split')) return fail('split unsupported')
    return ok(JSON.stringify({ ok: true, result: { browserPageId: 'page-retry' } }))
  }
  const result = await openWorkbench({ ...base, serverUrl: 'http://127.0.0.1:4173', run })
  assert.equal(result.ok, true)
  assert.equal(result.split, null)
  assert.equal(result.browserPageId, 'page-retry')
  const creates = calls.filter((args) => args[1] === 'create')
  assert.equal(creates.length, 2)
  assert.ok(creates[0].includes('--split'))
  assert.equal(creates[1].includes('--split'), false)
})

test('both create attempts failing returns tab_create_failed', async () => {
  const run: Run = async (args) => {
    if (args[1] === 'list') return listResult([])
    return fail('create failed')
  }
  const result = await openWorkbench({ ...base, serverUrl: 'http://127.0.0.1:4173', run })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'tab_create_failed')
  assert.match(String(result.stderr), /create failed/)
})

test('non JSON and ok:false output never reports success', async () => {
  const run: Run = async (args) => {
    if (args[1] === 'list') return listResult([])
    if (args.includes('--split')) return ok(JSON.stringify({ ok: false, error: { code: 'no_split' } }))
    return ok('plain text help')
  }
  const result = await openWorkbench({ ...base, serverUrl: 'http://127.0.0.1:4173', run })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'tab_create_failed')
})

test('a failed tab list is reported instead of opening a duplicate', async () => {
  const calls: string[][] = []
  const run: Run = async (args) => {
    calls.push(args)
    return ok(JSON.stringify({ ok: false, error: { code: 'selector_not_found' } }))
  }
  const result = await openWorkbench({ ...base, serverUrl: 'http://127.0.0.1:4173', run })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'tab_list_failed')
  assert.equal(calls.some((args) => args[1] === 'create'), false)
})

test('a failed tab switch is reported', async () => {
  const run: Run = async (args) => {
    if (args[1] === 'list') {
      return listResult([{ url: 'http://127.0.0.1:4173/?workspace_id=ws-1', browserPageId: 'page-1' }])
    }
    return ok(JSON.stringify({ ok: false, error: { code: 'action_failed' } }))
  }
  const result = await openWorkbench({ ...base, serverUrl: 'http://127.0.0.1:4173', run })
  assert.equal(result.ok, false)
  assert.equal(result.reused, true)
  assert.equal(result.reason, 'tab_switch_failed')
})

test('a nested worktree path is passed through to every tab selector unchanged', async () => {
  const worktreePath = '/repo/.worktrees/nested-branch'
  const calls: string[][] = []
  const run: Run = async (args) => {
    calls.push(args)
    if (args[1] === 'list') return listResult([])
    return ok(JSON.stringify({ ok: true, result: { browserPageId: 'page-nested' } }))
  }
  const result = await openWorkbench({
    ...base,
    workspaceId: 'ws-nested',
    workspacePath: worktreePath,
    serverUrl: 'http://127.0.0.1:41730',
    run,
  })
  assert.equal(result.ok, true)
  assert.equal(calls.length, 2)
  for (const args of calls) {
    assert.equal(args[args.indexOf('--worktree') + 1], `path:${worktreePath}`)
  }
  const create = calls.find((args) => args[1] === 'create')
  if (!create) throw new Error('expected a tab create call')
  const url = new URL(create[create.indexOf('--url') + 1])
  assert.equal(url.origin, 'http://127.0.0.1:41730')
  assert.equal(url.searchParams.get('workspace_id'), 'ws-nested')
})

test('closeStaleWorkbenchTabs closes only tabs on the old origin for this workspace', async () => {
  const calls: string[][] = []
  const run: Run = async (args) => {
    calls.push(args)
    if (args[1] === 'list') {
      return listResult([
        { url: 'http://127.0.0.1:4173/?workspace_id=ws-1&theme=auto', browserPageId: 'page-stale-1' },
        { url: 'http://127.0.0.1:4173/?workspace_id=ws-1', browserPageId: 'page-stale-2' },
        { url: 'http://127.0.0.1:4173/?workspace_id=ws-other', browserPageId: 'page-other-workspace' },
        { url: 'http://127.0.0.1:4174/?workspace_id=ws-1', browserPageId: 'page-new-origin' },
        { url: 'http://127.0.0.1:4173/', browserPageId: 'page-manual' },
      ])
    }
    return ok(JSON.stringify({ ok: true, result: {} }))
  }
  const result = await closeStaleWorkbenchTabs('http://127.0.0.1:4173', 'ws-1', { run })
  assert.equal(result.ok, true)
  assert.deepEqual(result.closed, ['page-stale-1', 'page-stale-2'])
  const closes = calls.filter((args) => args[1] === 'close')
  assert.equal(closes.length, 2)
  assert.equal(closes[0][closes[0].indexOf('--page') + 1], 'page-stale-1')
  assert.equal(closes[1][closes[1].indexOf('--page') + 1], 'page-stale-2')
  assert.equal(closes.some((args) => args.includes('page-other-workspace')), false)
  assert.equal(closes.some((args) => args.includes('page-new-origin')), false)
  assert.equal(closes.some((args) => args.includes('page-manual')), false)
})

test('closeStaleWorkbenchTabs passes the worktree selector to both list and close', async () => {
  const calls: string[][] = []
  const run: Run = async (args) => {
    calls.push(args)
    if (args[1] === 'list') {
      return listResult([
        { url: 'http://127.0.0.1:4173/?workspace_id=ws-1', browserPageId: 'page-stale' },
      ])
    }
    return ok(JSON.stringify({ ok: true, result: {} }))
  }
  const result = await closeStaleWorkbenchTabs('http://127.0.0.1:4173', 'ws-1', {
    worktreeSelector: 'folder:bot-1',
    run,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.closed, ['page-stale'])
  const list = calls.find((args) => args[1] === 'list')
  if (!list) throw new Error('expected a tab list call')
  assert.equal(list[list.indexOf('--worktree') + 1], 'folder:bot-1')
  const close = calls.find((args) => args[1] === 'close')
  if (!close) throw new Error('expected a tab close call')
  assert.equal(close[close.indexOf('--worktree') + 1], 'folder:bot-1')
})

test('closeStaleWorkbenchTabs reports a failed list and keeps closing after one close fails', async () => {
  const run: Run = async (args) => {
    if (args[1] === 'list') {
      return listResult([
        { url: 'http://127.0.0.1:4173/?workspace_id=ws-1', browserPageId: 'page-fail' },
        { url: 'http://127.0.0.1:4173/?workspace_id=ws-1', browserPageId: 'page-ok' },
      ])
    }
    if (args.includes('page-fail')) return fail('close failed')
    return ok(JSON.stringify({ ok: true, result: {} }))
  }
  const result = await closeStaleWorkbenchTabs('http://127.0.0.1:4173', 'ws-1', { run })
  assert.equal(result.ok, true)
  assert.deepEqual(result.closed, ['page-ok'])

  const failedList = await closeStaleWorkbenchTabs('http://127.0.0.1:4173', 'ws-1', { run: async () => fail('no cli') })
  assert.equal(failedList.ok, false)
  assert.equal(failedList.reason, 'tab_list_failed')
})
