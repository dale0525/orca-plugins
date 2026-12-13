import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  chatIdOf,
  createOrcaCli,
  messageIdOf,
  parseBindingTable,
  parsePorcelain,
  probeGit,
  resolveActiveTerminal,
  type ExecFileFn,
  type ExecFileResult,
} from '../src/orca-cli.ts'

type Call = { file: string; args: string[] }

function fakeExec(
  handler: (file: string, args: string[]) => ExecFileResult | Promise<ExecFileResult>,
): { execFile: ExecFileFn; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    execFile: async (file, args) => {
      calls.push({ file, args })
      return handler(file, args)
    },
  }
}

function ok(stdout: string): ExecFileResult {
  return { stdout, stderr: '', code: 0 }
}

function fail(stderr: string, code = 1): ExecFileResult {
  return { stdout: '', stderr, code }
}

test('every probe runs the real subcommand as an argument array, never a shell string', async () => {
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args[0] === 'bot' && args[1] === 'list') return ok(JSON.stringify({ ok: true, result: { bots: [{ id: 'b1', name: 'B1' }] } }))
    if (args[0] === 'bot' && args[1] === 'chats') return ok(JSON.stringify({ ok: true, result: { chats: [{ id: 'c1', title: 'T' }] } }))
    if (args[0] === 'bot' && args[1] === 'item') return ok(JSON.stringify({ ok: true, result: { items: [{ uid: 'i1', title: 'I', status: 'planned' }] } }))
    if (args[0] === 'bot' && args[1] === 'work') return ok(JSON.stringify({ ok: true, result: { items: [{ id: 'w1', title: 'W', state: 'working' }] } }))
    if (args[0] === 'worktree') return ok(JSON.stringify({ ok: true, result: { worktrees: [{ worktreeId: 'wt', path: '/r' }] } }))
    if (args[1] === 'worker-list') return ok(JSON.stringify({ ok: true, result: { workers: [{ dispatchId: 'ctx_1', state: 'working' }] } }))
    if (args[1] === 'worker-show') {
      return args[3] === 'ctx_1'
        ? ok(JSON.stringify({ ok: true, result: { dispatch: { id: 'ctx_1' } } }))
        : fail('no such dispatch')
    }
    if (args[0] === 'agent') return ok(JSON.stringify({ ok: true, result: { agents: [{ orcaSessionId: 's1', state: 'working' }] } }))
    return ok(JSON.stringify({ ok: true, result: { messages: [{ id: 'm1' }] } }))
  })
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })

  assert.deepEqual((await cli.botList()).map((bot) => bot.id), ['b1'])
  assert.deepEqual((await cli.botChats('b1')).map((chat) => chat.id), ['c1'])
  assert.deepEqual((await cli.botItems('b1')).map((item) => item.uid), ['i1'])
  assert.deepEqual((await cli.botWork('b1')).map((work) => work.id), ['w1'])
  assert.deepEqual((await cli.worktreePs(300)).map((worktree) => worktree.worktreeId), ['wt'])
  assert.deepEqual((await cli.orchestrationWorkerList()).map((worker) => worker.dispatchId), ['ctx_1'])
  assert.deepEqual((await cli.orchestrationWorkerShow('ctx_1'))?.dispatch?.id, 'ctx_1')
  assert.deepEqual((await cli.agentList()).map((agent) => agent.orcaSessionId), ['s1'])
  assert.deepEqual((await cli.orchestrationInbox(60)).map((message) => message.id), ['m1'])

  for (const call of calls) assert.equal(call.file, '/opt/orca')
  assert.deepEqual(calls[0]?.args, ['bot', 'list', '--json'])
  assert.deepEqual(calls[1]?.args, ['bot', 'chats', '--bot', 'b1', '--all', '--json'])
  assert.deepEqual(calls[2]?.args, ['bot', 'item', 'list', '--bot', 'b1', '--all', '--json'])
  assert.deepEqual(calls[4]?.args, ['worktree', 'ps', '--limit', '300', '--json'])
  assert.deepEqual(calls[6]?.args, ['orchestration', 'worker-show', '--dispatch', 'ctx_1', '--full', '--json'])
  assert.deepEqual(calls[8]?.args, ['orchestration', 'inbox', '--limit', '60', '--full', '--json'])
  assert.ok(calls.every((call) => !call.args.some((arg) => arg.includes('|') || arg.includes('&&'))))
})

test('a failing probe yields an empty list and one warning instead of throwing', async () => {
  const warnings: string[] = []
  const { execFile } = fakeExec(() => fail('no such bot'))
  const cli = createOrcaCli({ execFile, onWarning: (message) => warnings.push(message) })
  assert.deepEqual(await cli.botList(), [])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? '', /orca bot list 失败/)
  // A dispatch an old item links to may be gone; that is a fallback, not a warning.
  assert.equal(await cli.orchestrationWorkerShow('ctx_gone'), null)
  assert.equal(warnings.length, 1)
})

test('a multi-line handoff body travels through a temporary --body-file that is removed after', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-cli-'))
  let bodySeen = ''
  let bodyPath = ''
  let bodyMode = 0
  const { execFile, calls } = fakeExec((_file, args) => {
    const index = args.indexOf('--body-file')
    bodyPath = args[index + 1] ?? ''
    bodyMode = statSync(bodyPath).mode & 0o777
    bodySeen = readFileSync(bodyPath, 'utf8')
    return ok(JSON.stringify({ ok: true, result: { chatId: 'chat-new' } }))
  })
  const cli = createOrcaCli({ execFile, tmpDir: root })
  try {
    const body = '第一行\n第二行 `with code`\n第三行'
    const result = await cli.sendHandoff({ bot: 'Bot Name', chat: 'new', subject: '主题', body, type: 'handoff' })
    assert.equal(result.ok, true)
    assert.equal(result.message, 'chat-new')
    assert.equal(bodySeen, body)
    assert.equal(bodyMode, 0o600, 'the temporary body file is owner-only')
    assert.ok(existsSync(bodyPath) === false, 'the temporary body file is removed')
    const args = calls[0]?.args ?? []
    assert.deepEqual(
      args.slice(0, 4),
      ['orchestration', 'send', '--from', 'plugin:task-flow'],
      'the plugin identity is explicit: a worker has no terminal for the CLI to infer',
    )
    assert.equal(args[args.indexOf('--chat') + 1], 'new')
    assert.ok(args.includes('--body-file'))
    assert.ok(args.includes('bot:Bot Name'))
    assert.equal(args[args.indexOf('--type') + 1], 'handoff')
    assert.ok(args.includes('--json'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a handoff without a chat lands in the bot home chat', async () => {
  const { execFile, calls } = fakeExec(() => ok(JSON.stringify({ ok: true, result: {} })))
  const cli = createOrcaCli({ execFile, tmpDir: tmpdir() })
  const result = await cli.sendHandoff({ bot: 'b1', subject: 's', body: 'b' })
  assert.equal(result.ok, true)
  assert.equal(result.message, '', 'a send with no chat id reports no chat id')
  assert.ok(!calls[0]?.args.includes('--chat'))
  assert.equal(calls[0]?.args[calls[0].args.indexOf('--type') + 1], 'handoff')
  assert.equal(
    calls[0]?.args[calls[0].args.indexOf('--from') + 1],
    'plugin:task-flow',
    'a send without a chat still carries the plugin sender identity',
  )
})

test('the chat a handoff landed in is read from every spelling the CLI has used', async () => {
  const cases: [{ [key: string]: unknown }, string][] = [
    [{ chatId: 'chat-a' }, 'chat-a'],
    [{ chat_id: 'chat-b' }, 'chat-b'],
    [{ targetChatId: 'chat-c' }, 'chat-c'],
    [{ chat: 'chat-d' }, 'chat-d'],
    [{ chat: { id: 'chat-e' } }, 'chat-e'],
    [{ chat: {} }, ''],
  ]
  for (const [result, expected] of cases) {
    const cli = createOrcaCli({ execFile: fakeExec(() => ok(JSON.stringify({ ok: true, result }))).execFile })
    const sent = await cli.sendHandoff({ bot: 'b1', chat: 'new', subject: 's', body: 'b' })
    assert.equal(sent.message, expected, JSON.stringify(result))
  }
  assert.equal(chatIdOf(null), '')
})

test('worker stop, release and chat open are plain argument arrays with their exit code', async () => {
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args.includes('worker-stop')) return ok('{"ok":true}')
    if (args.includes('worker-release')) return fail('already released')
    return ok('{"ok":true}')
  })
  const cli = createOrcaCli({ execFile })
  assert.equal(await cli.stopWorker('ctx_1'), true)
  assert.equal(await cli.releaseWorker('ctx_2'), false)
  assert.equal(await cli.openChat('b1', 'c1'), true)
  assert.deepEqual(calls[0]?.args, ['orchestration', 'worker-stop', '--dispatch', 'ctx_1', '--json'])
  assert.deepEqual(calls[2]?.args, ['bot', 'chats', 'open', 'c1', '--focus', '--json', '--bot', 'b1'])
})

test('a dirty worktree reports every changed file, the branch and the unpushed count', async () => {
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args[2] === 'status') return ok(' M src/a.ts\n?? notes.md\nA  src/b.ts\n')
    if (args[2] === 'rev-parse' && args[4] === '@{u}') return ok('origin/feat/x\n')
    if (args[2] === 'rev-parse') return ok('feat/x\n')
    return ok('2\t3\n')
  })
  const probe = await probeGit(execFile, '/repo/wt')
  assert.equal(probe.isRepo, true)
  assert.equal(probe.branch, 'feat/x')
  assert.equal(probe.hasUpstream, true)
  assert.equal(probe.aheadCount, 3)
  assert.equal(probe.isDirty, true)
  assert.deepEqual(probe.changedFiles, [
    { code: 'M', path: 'src/a.ts' },
    { code: '??', path: 'notes.md' },
    { code: 'A', path: 'src/b.ts' },
  ])
  assert.deepEqual(calls[0]?.args, ['-C', '/repo/wt', 'status', '--porcelain=v1', '-uall'])
  assert.deepEqual(calls[3]?.args, ['-C', '/repo/wt', 'rev-list', '--left-right', '--count', '@{u}...HEAD'])
})

test('a worktree without an upstream degrades to hasUpstream false and zero ahead', async () => {
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args[2] === 'status') return ok('')
    if (args[2] === 'rev-parse' && args[4] === '@{u}') return fail('fatal: no upstream configured')
    if (args[2] === 'rev-parse') return ok('main\n')
    return fail('unexpected git call')
  })
  const probe = await probeGit(execFile, '/repo/wt')
  assert.equal(probe.hasUpstream, false)
  assert.equal(probe.aheadCount, 0)
  assert.equal(probe.isDirty, false)
  assert.equal(probe.error, undefined)
  assert.equal(calls.length, 3, 'no rev-list is attempted without an upstream')
})

test('a path that is not a repository reports the reason instead of throwing', async () => {
  const { execFile } = fakeExec(() => fail('fatal: not a git repository (or any of the parent directories)'))
  const probe = await probeGit(execFile, '/tmp/not-a-repo')
  assert.equal(probe.isRepo, false)
  assert.match(probe.error ?? '', /not a git repository/)
})

test('porcelain parsing keeps rename targets and strips quotes', () => {
  assert.deepEqual(parsePorcelain('R  old.ts -> new.ts\nD  gone.ts\n'), [
    { code: 'R', path: 'new.ts' },
    { code: 'D', path: 'gone.ts' },
  ])
  assert.deepEqual(parsePorcelain('?? "with space.md"\n'), [{ code: '??', path: 'with space.md' }])
  assert.deepEqual(parsePorcelain(''), [])
})

test('the binding table parser reads a Markdown table and skips anything else', () => {
  const markdown = [
    '# 会话绑定',
    '',
    '| session_id | status | target_address | target_chat_id | subject | note |',
    '| --- | --- | --- | --- | --- | --- |',
    '| `chat-root` | waiting_user | bot:pm | `chat-pm` | 任务 A | 备注 |',
    '| chat-root2 | active | bot:exp | chat-exp | 任务 B | - |',
    '|  | active | bot:x | chat-y | 无会话 | 跳过 |',
    '',
    '随便一行文字',
  ].join('\n')
  const rows = parseBindingTable(markdown)
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[0], {
    sessionId: 'chat-root',
    status: 'waiting_user',
    targetAddress: 'bot:pm',
    targetChatId: 'chat-pm',
    subject: '任务 A',
    note: '备注',
  })
  assert.equal(rows[1]?.note, undefined)
  assert.deepEqual(parseBindingTable('没有表格'), [])
})

test('the 1:N binding table parses its new header and normalises waiting_bot to working', () => {
  const markdown = [
    '| session_id | target_chat_id | target_bot | is_active_focus | status | role_topic | current_action | updated_at |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    '| chat-root | chat-pm | 项目经理 | true | waiting_bot | 方案调研 | 正在核对竞品 | 2026-12-13T10:00:00Z |',
    '| chat-root | chat-exp | 调研专家 | false | waiting_user | 视觉稿 | 等你拍板配色 | 2026-12-13T11:00:00Z |',
  ].join('\n')
  const rows = parseBindingTable(markdown)
  assert.equal(rows.length, 2, 'the same session_id may carry multiple 1:N branches')
  assert.equal(rows[0]?.sessionId, 'chat-root')
  assert.equal(rows[0]?.targetChatId, 'chat-pm')
  assert.equal(rows[0]?.targetBot, '项目经理')
  assert.equal(rows[0]?.isActiveFocus, true)
  assert.equal(rows[0]?.status, 'working', 'waiting_bot is normalised to working')
  assert.equal(rows[0]?.roleTopic, '方案调研')
  assert.equal(rows[0]?.currentAction, '正在核对竞品')
  assert.equal(rows[0]?.updatedAt, '2026-12-13T10:00:00Z')
  assert.equal(rows[1]?.isActiveFocus, false)
  assert.equal(rows[1]?.status, 'waiting_user')
})

test('a missing binding file is skipped safely', async () => {
  const cli = createOrcaCli({ execFile: fakeExec(() => ok('')).execFile })
  assert.deepEqual(await cli.readBindings('/definitely/not/here/session-bindings.md'), [])
})

test('a real binding file is read read-only', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-bindings-'))
  try {
    const path = join(root, 'session-bindings.md')
    writeFileSync(
      path,
      '| session_id | status | target_chat_id |\n| --- | --- | --- |\n| chat-a | active | chat-b |\n',
      'utf8',
    )
    const cli = createOrcaCli({ execFile: fakeExec(() => ok('')).execFile })
    const rows = await cli.readBindings(path)
    assert.deepEqual(rows, [{ sessionId: 'chat-a', status: 'active', targetChatId: 'chat-b' }])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('opening the board goes through `orca plugin open --editor`, not a workspace path', async () => {
  const { execFile, calls } = fakeExec(() => ok('{"ok":true}'))
  const cli = createOrcaCli({ execFile })
  assert.equal(await cli.openEditor('pub.plugin', '/data/board.taskflow'), true)
  assert.deepEqual(calls[0]?.args, [
    'plugin',
    'open',
    'pub.plugin',
    '--editor',
    '/data/board.taskflow',
    '--json',
  ])
})

// --- active middle-bar session -------------------------------------------------------------

const layouts = [
  {
    worktreeId: 'wt-a',
    worktreePath: '/repo/a',
    root: {
      type: 'group' as const,
      groupId: null,
      activeTabId: 'tab-1',
      tabs: [
        {
          tabId: 'tab-1',
          title: 'worker 面板',
          activeLeafId: 'leaf-2',
          panes: {
            type: 'pane-split' as const,
            direction: 'horizontal',
            first: { type: 'terminal' as const, handle: 'term-left', tabId: 'tab-1', leafId: 'leaf-1', active: false },
            second: { type: 'terminal' as const, handle: 'structworker_abc', tabId: 'tab-1', leafId: 'leaf-2', active: true },
          },
        },
      ],
    },
  },
]

test('the active terminal is read through group.activeTabId → tab.activeLeafId → pane.active', () => {
  const active = resolveActiveTerminal(layouts, 'wt-a', [
    { handle: 'structworker_abc', orcaSessionId: 'orca_session_id:chat-worker' },
  ])
  assert.ok(active)
  assert.equal(active?.handles[0], 'structworker_abc')
  assert.ok(active?.sessionIds.includes('chat-worker'))
  assert.equal(active?.tabTitle, 'worker 面板')
})

test('a focused workspace that is unknown resolves to null', () => {
  assert.equal(resolveActiveTerminal(layouts, 'wt-other'), null)
  assert.equal(resolveActiveTerminal(layouts, ''), null)
  assert.equal(resolveActiveTerminal([], 'wt-a'), null)
})

test('a workspace id suffix still matches its layout', () => {
  const active = resolveActiveTerminal(layouts, 'repo-id::wt-a')
  assert.equal(active?.handles[0], 'structworker_abc')
})

test('terminal list visual layouts is a fail-open read', async () => {
  const { execFile, calls } = fakeExec((_file, args) =>
    args[0] === 'terminal'
      ? ok(JSON.stringify({ ok: true, result: { terminals: [{ handle: 't1' }], visualLayouts: layouts } }))
      : fail('boom'),
  )
  const cli = createOrcaCli({ execFile })
  const topology = await cli.terminalListVisualLayouts()
  assert.equal(topology.terminals[0]?.handle, 't1')
  assert.equal(topology.visualLayouts.length, 1)
  assert.deepEqual(calls[0]?.args, ['terminal', 'list', '--include-visual-layouts', '--json'])

  const failing = createOrcaCli({ execFile: fakeExec(() => fail('nope')).execFile })
  assert.equal(await failing.terminalListVisualLayouts(), null, 'a failed probe is null, not an empty map')
})

test('terminal switch uses the --terminal flag, never a bare positional id', async () => {
  const { execFile, calls } = fakeExec(() => ok('{"ok":true}'))
  const cli = createOrcaCli({ execFile })
  assert.equal(await cli.switchTerminal('term-1'), true)
  assert.deepEqual(calls[0]?.args, ['terminal', 'switch', '--terminal', 'term-1', '--json'])
})

test('a send reports the message id alongside the chat id', async () => {
  const cli = createOrcaCli({
    execFile: fakeExec(() => ok(JSON.stringify({ ok: true, result: { id: 'msg-1', chatId: 'chat-new' } }))).execFile,
  })
  const sent = await cli.sendHandoff({ bot: 'b1', chat: 'new', subject: 's', body: 'b' })
  assert.equal(sent.message, 'chat-new')
  assert.equal(sent.messageId, 'msg-1')
  assert.equal(messageIdOf({ messageId: 'm2' }), 'm2')
  assert.equal(messageIdOf({ id: 'm3' }), 'm3')
  assert.equal(messageIdOf(null), '')
})
