import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  chatIdOf,
  ConcurrencyLimiter,
  containsSensitiveText,
  createOrcaCli,
  redactCredentialText,
  redactSensitiveText,
  CLOSE_CHATS_BATCH_SIZE,
  DEFAULT_MAX_CONCURRENT_CLI,
  describeCliFailure,
  describeCloseChatsFailure,
  escapeCmdArgument,
  escapeCmdCommand,
  hasAmbiguousUnquotedPathBoundary,
  hasNoReplyHint,
  withNoReplyHint,
  hasCommandControlChars,
  messageIdOf,
  parseBindingTable,
  parseBindingTableResult,
  parseCliErrorEnvelope,
  isUnsupportedCloseChatsAnswer,
  parseCloseChatOutcome,
  parsePorcelain,
  planSpawn,
  probeGit,
  resolveActiveTerminal,
  resolveComspec,
  resolveOrcaBinary,
  unquotePorcelainPath,
  type ExecFileFn,
  type ExecFileResult,
} from '../src/orca-cli.ts'
import type { WorkerReleaseResult } from '../src/protocol.ts'
import { NO_REPLY_HINT, buildReturnCommandHint, workerModelOf } from '../src/protocol.ts'

type CallOptions = { timeoutMs: number; maxBuffer?: number; env?: Record<string, string | undefined> }
type Call = { file: string; args: string[]; options: CallOptions }

function fakeExec(
  handler: (file: string, args: string[], options: CallOptions) => ExecFileResult | Promise<ExecFileResult>,
): { execFile: ExecFileFn; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    execFile: async (file, args, options) => {
      calls.push({ file, args, options })
      return handler(file, args, options)
    },
  }
}

function ok(stdout: string): ExecFileResult {
  return { stdout, stderr: '', code: 0 }
}

function fail(stderr: string, code = 1): ExecFileResult {
  return { stdout: '', stderr, code }
}

/** A real ExecFileFn: actually shells out, so `probeGit` exercises the true git binary. */
const realExecFile: ExecFileFn = async (file, args) => {
  try {
    const stdout = execFileSync(file, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
    return { stdout, stderr: '', code: 0 }
  } catch (error) {
    const thrown = error as { stdout?: Buffer | string; stderr?: string; status?: number }
    return {
      stdout: thrown.stdout ? thrown.stdout.toString() : '',
      stderr: thrown.stderr ?? '',
      code: typeof thrown.status === 'number' ? thrown.status : 1,
    }
  }
}

function runGit(cwd: string, args: string[]): void {
  execFileSync('git', ['-C', cwd, ...args], { stdio: ['ignore', 'ignore', 'pipe'] })
}

/** An initialised repo on a `main`-ish branch with one commit, so `git worktree add` has a base. */
function makeGitRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-git-'))
  runGit(root, ['init', '-q'])
  runGit(root, ['config', 'user.email', 'test@example.com'])
  runGit(root, ['config', 'user.name', 'Test'])
  writeFileSync(join(root, 'README.md'), 'hello\n')
  runGit(root, ['add', 'README.md'])
  runGit(root, ['commit', '-qm', 'init'])
  return root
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
    assert.equal(bodySeen, `${body}\n\n${NO_REPLY_HINT}`)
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

test('a handoff carrying the targeted return command lands in the body file byte for byte', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-cli-return-'))
  let bodySeen = ''
  const { execFile } = fakeExec((_file, args) => {
    const index = args.indexOf('--body-file')
    bodySeen = readFileSync(args[index + 1] ?? '', 'utf8')
    return ok(JSON.stringify({ ok: true, result: { chatId: 'chat-pm' } }))
  })
  const cli = createOrcaCli({ execFile, tmpDir: root })
  try {
    const body = `做调研\n\n${buildReturnCommandHint('orca_session_id:CHAT-ROOT')}`
    const result = await cli.sendHandoff({ bot: 'PM', chat: 'chat-pm', subject: '调研', body, type: 'handoff' })
    assert.equal(result.ok, true)
    assert.equal(bodySeen, body, 'the send layer transmits the directive verbatim')
    assert.match(bodySeen, /orca orchestration send --to orca_session_id:chat-root --type handoff/)
    assert.match(bodySeen, /terminal_not_found/)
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

test('agentSend probes --help once, writes the message to a 0600 temporary file and removes it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-agent-send-'))
  let seenPath = ''
  let seenText = ''
  let seenMode = 0
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args.includes('--help')) {
      return ok('Usage: orca agent send <id> <text>\nOptions:\n  --text-file <path>\n  --now\n  --json')
    }
    const index = args.indexOf('--text-file')
    seenPath = args[index + 1] ?? ''
    seenMode = statSync(seenPath).mode & 0o777
    seenText = readFileSync(seenPath, 'utf8')
    return ok(JSON.stringify({ ok: true, result: { requestId: 'req-1', delivery: 'admitted_queued' } }))
  })
  const cli = createOrcaCli({ execFile, tmpDir: root })
  try {
    const result = await cli.agentSend('orca_session_id:chat-1234', '第一行\n--json')
    assert.deepEqual(result, { ok: true, requestId: 'req-1', delivery: 'admitted_queued' })
    assert.equal(seenText, '第一行\n--json')
    assert.equal(seenMode, 0o600, 'the temporary message file is owner-only')
    assert.equal(existsSync(seenPath), false, 'the temporary message file is removed')
    assert.deepEqual(calls[0]?.args, ['agent', 'send', '--help'])
    assert.deepEqual(calls[1]?.args, [
      'agent',
      'send',
      'orca_session_id:chat-1234',
      '--text-file',
      seenPath,
      '--json',
    ])
    const second = await cli.agentSend('orca_session_id:chat-1234', '现在发', { now: true })
    assert.equal(second.ok, true)
    assert.equal(calls.length, 3, 'the --help probe is cached')
    assert.equal(calls[2]?.args.includes('--now'), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('agentSend caches an unsupported --text-file probe and uses one --text=<value> argument', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-agent-send-'))
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args.includes('--help')) return ok('Usage: orca agent send <id> <text>\nOptions:\n  --now\n  --json')
    return ok(JSON.stringify({ ok: true, result: { requestId: 'req-2', delivery: 'admitted_queued' } }))
  })
  const cli = createOrcaCli({ execFile, tmpDir: root })
  try {
    const text = '--json\nhello'
    const result = await cli.agentSend('chat-1234', text)
    assert.deepEqual(result, { ok: true, requestId: 'req-2', delivery: 'admitted_queued' })
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0]?.args, ['agent', 'send', '--help'])
    assert.deepEqual(calls[1]?.args, [
      'agent',
      'send',
      'orca_session_id:chat-1234',
      `--text=${text}`,
      '--json',
    ])
    assert.equal(calls[1]?.args.includes('--text'), false, 'the value is not a separate argv item')
    const again = await cli.agentSend('chat-1234', 'again')
    assert.equal(again.ok, true)
    assert.equal(calls.length, 3, 'the unsupported verdict is cached')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('agentSend probe failure falls back to try-then-fallback and caches the probe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-agent-send-'))
  let helpCalls = 0
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args.includes('--help')) {
      helpCalls += 1
      return fail('help failed')
    }
    if (args.includes('--text-file')) {
      return {
        stdout: JSON.stringify({
          ok: false,
          error: { code: 'invalid_argument', message: 'Unknown flag --text-file for command: agent send' },
        }),
        stderr: '',
        code: 1,
      }
    }
    return ok(JSON.stringify({ ok: true, result: { requestId: 'req-3', delivery: 'admitted_queued' } }))
  })
  const cli = createOrcaCli({ execFile, tmpDir: root })
  try {
    assert.equal((await cli.agentSend('chat-1234', 'hello')).ok, true)
    assert.equal((await cli.agentSend('chat-1234', 'again')).ok, true)
    assert.equal(helpCalls, 1, 'the probe result is cached even when --help failed')
    assert.equal(calls.length, 4)
    assert.deepEqual(calls[0]?.args, ['agent', 'send', '--help'])
    assert.equal(calls[1]?.args.includes('--text-file'), true)
    assert.equal(calls[2]?.args.includes('--text=hello'), true)
    assert.equal(calls[3]?.args.includes('--text=again'), true, 'fallback verdict is cached')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('concurrent first agentSend calls spawn the --help probe only once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-agent-send-'))
  let helpCalls = 0
  let releaseHelp: () => void = () => undefined
  const helpGate = new Promise<void>((resolve) => {
    releaseHelp = resolve
  })
  const { execFile, calls } = fakeExec(async (_file, args) => {
    if (args.includes('--help')) {
      helpCalls += 1
      await helpGate
      return ok('Usage: orca agent send <id> <text>\nOptions:\n  --text-file <path>\n  --json')
    }
    if (args.includes('--text-file')) {
      return ok(JSON.stringify({ ok: true, result: { requestId: 'req-c', delivery: 'admitted_queued' } }))
    }
    return fail('unexpected')
  })
  const cli = createOrcaCli({ execFile, tmpDir: root })
  try {
    const first = cli.agentSend('chat-1234', 'one')
    const second = cli.agentSend('chat-1234', 'two')
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(helpCalls, 1, 'the in-flight probe promise is shared by concurrent first sends')
    releaseHelp()
    const [firstResult, secondResult] = await Promise.all([first, second])
    assert.equal(firstResult.ok, true)
    assert.equal(secondResult.ok, true)
    assert.equal(helpCalls, 1)
    assert.equal(calls.filter((call) => call.args.includes('--help')).length, 1)
  } finally {
    releaseHelp()
    rmSync(root, { recursive: true, force: true })
  }
})

test('structuredFailureOf falls back to redacted non-empty stdout when stderr is empty', async () => {
  const { execFile } = fakeExec(() => ({ stdout: 'backend exploded at /Users/alice/private token=SECRET', stderr: '', code: 1 }))
  const cli = createOrcaCli({ execFile })
  const failed = await cli.agentRead('chat-1234')
  assert.equal(failed.ok, false)
  assert.match(failed.error ?? '', /backend exploded/)
  assert.equal((failed.error ?? '').includes('/Users/alice'), false, 'stdout fallback is redacted')
  assert.equal((failed.error ?? '').includes('SECRET'), false, 'credentials in stdout fallback are redacted')
  assert.equal(failed.errorCode, undefined)

  const plain = createOrcaCli({
    execFile: fakeExec(() => ({ stdout: 'plain backend failure', stderr: '', code: 2 })).execFile,
  })
  const plainRead = await plain.agentRead('chat-1234')
  assert.equal(plainRead.error, 'plain backend failure', 'stdout text beats bare exit code')
})

test('structured error messages and sendHandoff warnings redact credentials and paths', async () => {
  const bearer = 'sk-bearer-1234567890'
  const plainToken = 'plain-value'
  const apiToken = 'api-value'
  const raw = `auth failed Bearer ${bearer} token=${plainToken} API key: ${apiToken} /Users/alice/private`
  const { execFile } = fakeExec(() => ({
    stdout: JSON.stringify({ ok: false, error: { code: 'invalid_argument', message: raw } }),
    stderr: '',
    code: 1,
  }))
  const warnings: string[] = []
  const cli = createOrcaCli({ execFile, onWarning: (message) => warnings.push(message) })
  const sent = await cli.sendHandoff({ bot: 'PM', subject: 's', body: 'b' })
  assert.equal(sent.ok, false)
  for (const secret of [bearer, plainToken, apiToken, '/Users/alice']) {
    assert.equal(sent.message.includes(secret), false, `sendHandoff message must redact ${secret}`)
    assert.equal((sent.errorObject?.message ?? '').includes(secret), false, `errorObject.message must redact ${secret}`)
    assert.equal(warnings.some((line) => line.includes(secret)), false, `warn callback must redact ${secret}`)
  }
  assert.ok(warnings.some((line) => line.includes('orchestration send 失败')))
  assert.ok(warnings.some((line) => line.includes('[已脱敏]')))

  const read = await cli.agentRead('chat-1234')
  assert.equal(read.ok, false)
  assert.equal((read.error ?? '').includes(bearer), false)
  assert.equal((read.errorObject?.message ?? '').includes(bearer), false)
})

test('structured error.data is recursively redacted without losing non-sensitive fields', async () => {
  const sentinel = ['SECRET', 'SENTINEL', '123'].join('_')
  const apiSentinel = ['api', 'key', 'sentinel', '456'].join('-')
  const bearerSentinel = ['Bearer', 'abcdefghijklmnop'].join(' ')
  const payload = {
    ok: false,
    error: {
      code: 'foo',
      message: 'request failed',
      data: {
        token: sentinel,
        nested: { apiKey: apiSentinel, note: bearerSentinel },
        code: 'foo',
        count: 3,
        flags: { retry: true, absent: null },
      },
    },
  }
  const { execFile } = fakeExec(() => ({ stdout: JSON.stringify(payload), stderr: '', code: 1 }))
  const warnings: string[] = []
  const cli = createOrcaCli({ execFile, onWarning: (message) => warnings.push(message) })
  const sent = await cli.sendHandoff({ bot: 'PM', subject: 's', body: 'b' })
  assert.equal(sent.ok, false)
  assert.equal(sent.errorCode, 'foo')
  assert.equal(sent.errorObject?.code, 'foo')
  const data = sent.errorObject?.data as {
    token: string
    nested: { apiKey: string; note: string }
    code: string
    count: number
    flags: { retry: boolean; absent: null }
  }
  assert.equal(data.token, '[REDACTED]')
  assert.equal(data.nested.apiKey, '[REDACTED]')
  assert.equal(data.nested.note.includes('abcdefghijklmnop'), false)
  assert.equal(data.code, 'foo')
  assert.equal(data.count, 3)
  assert.deepEqual(data.flags, { retry: true, absent: null })
  const serialized = JSON.stringify({ sent, warnings })
  for (const secret of [sentinel, apiSentinel, 'abcdefghijklmnop']) {
    assert.equal(serialized.includes(secret), false, `complete failure result must not leak ${secret}`)
  }
  assert.ok(sent.message.length > 0)
  assert.equal(sent.message.includes(sentinel), false)

  const deepToken = ['deep', 'root', 'sentinel'].join('-')
  const deep: Record<string, unknown> = { token: deepToken }
  let cursor = deep
  for (let depth = 0; depth < 10; depth += 1) {
    const next: Record<string, unknown> = { token: `deep-token-sentinel-${depth}` }
    cursor.child = next
    cursor = next
  }
  const bigArray = Array.from({ length: 100 }, (_, index) => `item-${index}`)
  bigArray[80] = 'array-secret-sentinel-999'
  const bigObject: Record<string, string> = {}
  for (let index = 0; index < 100; index += 1) bigObject[`key${index}`] = `value-${index}`
  const bigObjectToken = ['big', 'object', 'token', 'sentinel'].join('-')
  bigObject.token = bigObjectToken
  const { execFile: deepExec } = fakeExec(() => ({
    stdout: JSON.stringify({
      ok: false,
      error: { code: 'deep_error', message: 'too deep', data: { deep, bigArray, bigObject } },
    }),
    stderr: '',
    code: 1,
  }))
  const deepCli = createOrcaCli({ execFile: deepExec })
  const deepFailure = await deepCli.agentRead('chat-1234')
  assert.equal(deepFailure.ok, false)
  assert.equal(deepFailure.errorCode, 'deep_error')
  const deepSerialized = JSON.stringify(deepFailure)
  assert.equal(deepSerialized.includes('deep-token-sentinel'), false)
  assert.equal(deepSerialized.includes('array-secret-sentinel'), false)
  assert.equal(deepSerialized.includes(bigObjectToken), false)
})

test('structured error without message never falls back to raw stdout data', async () => {
  const keySentinel = ['KEY', 'SENTINEL', '123'].join('_')
  const cookieSentinel = ['COOKIE', 'SENTINEL', '456'].join('_')
  const tokenArrSentinel = ['TOKEN', 'ARR', 'SENTINEL', '789'].join('_')
  const stdout = JSON.stringify({
    ok: false,
    error: {
      code: 'bad_request',
      data: { 'X-API-Key': keySentinel, cookie: cookieSentinel, tokens: ['a', tokenArrSentinel] },
    },
  })
  const warnings: string[] = []
  const { execFile } = fakeExec(() => ({ stdout, stderr: '', code: 1 }))
  const cli = createOrcaCli({ execFile, onWarning: (message) => warnings.push(message) })
  const sent = await cli.sendHandoff({ bot: 'PM', subject: 's', body: 'b' })
  assert.equal(sent.ok, false)
  assert.equal(sent.errorCode, 'bad_request')
  assert.ok(sent.message.length > 0)
  assert.match(sent.message, /Orca CLI error: bad_request/)
  const data = sent.errorObject?.data as Record<string, unknown>
  assert.equal(data['X-API-Key'], '[REDACTED]')
  assert.equal(data.cookie, '[REDACTED]')
  assert.equal(data.tokens, '[REDACTED]')
  const serialized = JSON.stringify({ sent, warnings })
  for (const secret of [keySentinel, cookieSentinel, tokenArrSentinel]) {
    assert.equal(serialized.includes(secret), false, `structured failure must not leak ${secret}`)
  }
  assert.ok(warnings.some((line) => line.includes('bad_request')))
})

test('structured error.data node budget counts sensitive-key replacements', async () => {
  const wide: Record<string, Record<string, string>> = {}
  for (let group = 0; group < 50; group += 1) {
    const inner: Record<string, string> = {}
    for (let item = 0; item < 50; item += 1) {
      inner[`token${item}`] = `sentinel-${group}-${item}`
    }
    wide[`group${group}`] = inner
  }
  const { execFile } = fakeExec(() => ({
    stdout: JSON.stringify({ ok: false, error: { code: 'wide', message: 'wide', data: wide } }),
    stderr: '',
    code: 1,
  }))
  const cli = createOrcaCli({ execFile })
  const failed = await cli.agentRead('chat-1234')
  assert.equal(failed.ok, false)
  const serialized = JSON.stringify(failed)
  assert.equal(serialized.includes('sentinel-'), false)
  const redactedCount = (serialized.match(/\[REDACTED\]/g) ?? []).length
  assert.ok(redactedCount > 0 && redactedCount < 1000, `node cap bounds redacted entries (${redactedCount})`)
})

test('agentWait clamps timeout to the CLI bounds and matches the subprocess timeout', async () => {
  const { execFile, calls } = fakeExec(() =>
    ok(JSON.stringify({ ok: true, result: { requestId: 'req-x', status: 'done', outcome: 'succeeded' } })),
  )
  const cli = createOrcaCli({ execFile })
  await cli.agentWait('req-x', { timeout: 9999 })
  assert.deepEqual(calls[0]?.args, ['agent', 'wait', 'req-x', '--timeout', '600', '--json'])
  assert.equal(calls[0]?.options.timeoutMs, 615_000)
  await cli.agentWait('req-x', { timeout: 0 })
  assert.deepEqual(calls[1]?.args, ['agent', 'wait', 'req-x', '--timeout', '1', '--json'])
  assert.equal(calls[1]?.options.timeoutMs, 16_000)
})

test('orchestrationDeny requires an explicit affirmative result and rejects weak receipts', async () => {
  const responses: Record<string, string> = {
    ctx_ok: JSON.stringify({ ok: true, result: { denied: true, approvalId: 'apr_1' } }),
    ctx_status_denied: JSON.stringify({ ok: true, result: { status: 'denied' } }),
    ctx_result_ok: JSON.stringify({ ok: true, result: { ok: true } }),
    ctx_decision_deny: JSON.stringify({
      ok: true,
      result: {
        approvalId: 'apr_1',
        dispatchId: 'ctx_x',
        decision: 'deny',
        option: 'Deny',
        reasonMessageId: 'msg_1',
      },
    }),
    ctx_empty: '',
    ctx_no_result: JSON.stringify({ ok: true }),
    ctx_empty_result: JSON.stringify({ ok: true, result: {} }),
    ctx_null_result: JSON.stringify({ ok: true, result: null }),
    ctx_id_meta: JSON.stringify({ id: 'req_1', ok: true, _meta: { at: 1 } }),
    ctx_top_level: JSON.stringify({ ok: true, denied: true, approvalId: 'apr_2' }),
    ctx_denied_false: JSON.stringify({ ok: true, result: { denied: false } }),
    ctx_foo: JSON.stringify({ ok: true, result: { foo: 1 } }),
    ctx_negative_ok: JSON.stringify({ ok: true, result: { ok: true, denied: false } }),
    ctx_status_failed: JSON.stringify({ ok: true, result: { status: 'failed' } }),
  }
  const { execFile, calls } = fakeExec((_file, args) => {
    const dispatch = args[args.indexOf('--dispatch') + 1] ?? ''
    return ok(responses[dispatch] ?? JSON.stringify({ ok: true }))
  })
  const cli = createOrcaCli({ execFile })
  const accepted = await cli.orchestrationDeny({ dispatchId: 'ctx_ok', promptId: 'apr_1', reason: '改用别的方案' })
  assert.equal(accepted.ok, true)
  assert.deepEqual(accepted.result, { denied: true, approvalId: 'apr_1' })
  assert.equal(
    (await cli.orchestrationDeny({ dispatchId: 'ctx_status_denied', promptId: 'apr_1', reason: '改用别的方案' })).ok,
    true,
  )
  assert.equal(
    (await cli.orchestrationDeny({ dispatchId: 'ctx_result_ok', promptId: 'apr_1', reason: '改用别的方案' })).ok,
    true,
  )
  assert.equal(
    (await cli.orchestrationDeny({ dispatchId: 'ctx_decision_deny', promptId: 'apr_1', reason: '改用别的方案' })).ok,
    true,
    'real Orca 1.4.326 approvalAnswer receipt carries result.decision = deny',
  )
  for (const dispatchId of [
    'ctx_empty',
    'ctx_no_result',
    'ctx_empty_result',
    'ctx_null_result',
    'ctx_id_meta',
    'ctx_top_level',
    'ctx_denied_false',
    'ctx_foo',
    'ctx_negative_ok',
    'ctx_status_failed',
  ]) {
    const denied = await cli.orchestrationDeny({ dispatchId, promptId: 'apr_1', reason: '改用别的方案' })
    assert.equal(denied.ok, false, `${dispatchId} must not look successful`)
    assert.ok(denied.error)
  }
  assert.equal(calls.length, 14)
})

test('agentRead and agentSend reject malformed chat ids without invoking the CLI', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-agent-send-'))
  const { execFile, calls } = fakeExec(() => ok(JSON.stringify({ ok: true, result: {} })))
  const cli = createOrcaCli({ execFile, tmpDir: root })
  try {
    for (const chatId of [
      '',
      'orca_session_id:abc',
      'orca_session_id:abcd efgh',
      'orca_session_id:abcd/efgh',
      'orca_session_id:abcd\nefgh',
      'orca_session_id:abcd:efgh',
      `orca_session_id:${'a'.repeat(129)}`,
    ]) {
      const read = await cli.agentRead(chatId)
      assert.equal(read.ok, false, `read ${JSON.stringify(chatId)}`)
      assert.ok(read.error)
      const send = await cli.agentSend(chatId, 'hello')
      assert.equal(send.ok, false, `send ${JSON.stringify(chatId)}`)
      assert.ok(send.error)
    }
    assert.equal(calls.length, 0, 'invalid ids never spawn the CLI')
    const valid = await cli.agentRead('orca_session_id:chat-1234')
    assert.equal(valid.ok, true)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0]?.args, [
      'agent',
      'read',
      'orca_session_id:chat-1234',
      '--limit',
      '50',
      '--json',
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('worker stop, release and chat open are plain argument arrays with their exit code', async () => {
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args.includes('worker-stop')) return ok('{"ok":true}')
    if (args.includes('worker-release')) return fail('already released')
    return ok('{"ok":true}')
  })
  const cli = createOrcaCli({ execFile })
  assert.equal(await cli.stopWorker('ctx_1'), true)
  // A non-zero exit with no JSON payload is an error, never a silent「released」.
  assert.deepEqual(await cli.releaseWorker('ctx_2'), {
    ok: false,
    state: 'error',
    error: 'already released',
  })
  assert.equal(await cli.openChat('b1', 'c1'), true)
  assert.deepEqual(calls[0]?.args, ['orchestration', 'worker-stop', '--dispatch', 'ctx_1', '--json'])
  assert.deepEqual(calls[1]?.args, ['orchestration', 'worker-release', '--dispatch', 'ctx_2', '--json'])
  assert.deepEqual(calls[2]?.args, ['bot', 'chats', 'open', 'c1', '--focus', '--json', '--bot', 'b1'])
})

test('parseCliErrorEnvelope reads structured error code/message/data and tolerates non-JSON', () => {
  assert.deepEqual(
    parseCliErrorEnvelope(
      JSON.stringify({
        ok: false,
        error: { code: 'dispatch_not_found', message: 'dispatch not found', data: { dispatchId: 'ctx_x' } },
      }),
    ),
    { code: 'dispatch_not_found', message: 'dispatch not found', data: { dispatchId: 'ctx_x' } },
  )
  assert.deepEqual(parseCliErrorEnvelope('{"ok":false,"error":"plain failure"}'), { message: 'plain failure' })
  assert.equal(parseCliErrorEnvelope('not json'), null)
  assert.equal(parseCliErrorEnvelope('{"ok":true}'), null)
})

test('agentWait, orchestrationDeny and orchestrationRequestShow parse structured envelopes', async () => {
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args[0] === 'agent' && args[1] === 'wait') {
      if (args[2] === 'req-done') {
        return ok(JSON.stringify({ ok: true, result: { requestId: 'req-done', status: 'done', outcome: 'succeeded' } }))
      }
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { requestId: 'req-unproven', status: 'unproven', reason: 'receipt_unavailable' },
        }),
        stderr: '',
        code: 1,
      }
    }
    if (args[0] === 'orchestration' && args[1] === 'deny') {
      return {
        stdout: JSON.stringify({
          ok: false,
          error: { code: 'dispatch_inactive', message: 'dispatch is no longer active' },
        }),
        stderr: '',
        code: 1,
      }
    }
    if (args[0] === 'orchestration' && args[1] === 'request-show') {
      if (args.includes('req-absent')) {
        return ok(
          JSON.stringify({
            ok: true,
            result: { requestId: 'req-absent', state: 'absent', interpretation: 'never seen' },
          }),
        )
      }
      return fail('server unreachable')
    }
    return fail('unexpected')
  })
  const cli = createOrcaCli({ execFile })

  assert.deepEqual(await cli.agentWait('req-done', { timeout: 30 }), {
    ok: true,
    requestId: 'req-done',
    status: 'done',
    outcome: 'succeeded',
    reason: null,
  })
  assert.deepEqual(calls[0]?.args, ['agent', 'wait', 'req-done', '--timeout', '30', '--json'])
  assert.equal(calls[0]?.options.timeoutMs, 45_000, 'subprocess timeout covers the 30s wait plus margin')

  const unproven = await cli.agentWait('req-unproven')
  assert.equal(unproven.ok, false)
  assert.equal(unproven.status, 'unproven')
  assert.equal(unproven.reason, 'receipt_unavailable')
  assert.equal(unproven.requestId, 'req-unproven')
  assert.equal(calls[1]?.options.timeoutMs, 75_000, 'default 60s wait gets a 15s spawn margin')

  const denied = await cli.orchestrationDeny({ dispatchId: 'ctx_1', promptId: 'apr_1', reason: '不需要' })
  assert.equal(denied.ok, false)
  assert.equal(denied.errorCode, 'dispatch_inactive')
  assert.match(denied.error ?? '', /dispatch_inactive/)
  assert.deepEqual(calls[2]?.args, [
    'orchestration',
    'deny',
    '--dispatch',
    'ctx_1',
    '--prompt',
    'apr_1',
    '--reason',
    '不需要',
    '--json',
  ])
  const missingDeny = await cli.orchestrationDeny({ dispatchId: 'ctx_1', promptId: '', reason: 'x' })
  assert.equal(missingDeny.ok, false)
  assert.equal(calls.length, 3, 'missing deny fields never spawn the CLI')

  assert.deepEqual(await cli.orchestrationRequestShow('req-absent'), {
    ok: true,
    requestId: 'req-absent',
    state: 'absent',
    interpretation: 'never seen',
  })
  const unreachable = await cli.orchestrationRequestShow('req-other')
  assert.equal(unreachable.ok, false)
  assert.equal(unreachable.error, 'server unreachable')
})

test('worktreePs keeps truncated and supports agentWait, and agentList supports state', async () => {
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args[0] === 'worktree') {
      return ok(
        JSON.stringify({
          ok: true,
          result: { worktrees: [{ worktreeId: 'wt-1' }, { worktreeId: 'wt-2' }], truncated: true },
        }),
      )
    }
    return ok(JSON.stringify({ ok: true, result: { agents: [{ orcaSessionId: 's1' }] } }))
  })
  const cli = createOrcaCli({ execFile })
  const rows = await cli.worktreePs(1, { agentWait: true })
  assert.equal(rows.truncated, true)
  assert.deepEqual(rows.map((row) => row.worktreeId), ['wt-1', 'wt-2'])
  assert.deepEqual(calls[0]?.args, ['worktree', 'ps', '--limit', '1', '--agent-wait', '--json'])
  const agents = await cli.agentList({ state: 'working' })
  assert.equal(agents.length, 1)
  assert.deepEqual(calls[1]?.args, ['agent', 'list', '--state', 'working', '--json'])
})

test('sendHandoff and worker mutations pass requestId/payload and reject structured conflicts', async () => {
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args[0] === 'orchestration' && args[1] === 'send') {
      return ok(JSON.stringify({ ok: true, result: { chatId: 'chat-pm', messageId: 'msg-1' } }))
    }
    if (args.includes('worker-stop') || args.includes('worker-release') || args.includes('worker-abandon')) {
      return ok(JSON.stringify({ ok: true, result: { state: 'released' } }))
    }
    return fail('unexpected')
  })
  const cli = createOrcaCli({ execFile })

  const sent = await cli.sendHandoff({
    bot: 'PM',
    chat: 'chat-pm',
    subject: 's',
    body: 'b',
    type: 'handoff',
    requestId: 'req-1',
  })
  assert.equal(sent.ok, true)
  const sendArgs = calls[0]?.args ?? []
  assert.equal(sendArgs[sendArgs.indexOf('--retry-request') + 1], 'req-1')
  assert.equal(sendArgs[sendArgs.indexOf('--type') + 1], 'handoff')

  const payloadSent = await cli.sendHandoff({
    bot: 'PM',
    chat: 'chat-pm',
    subject: 's',
    body: 'b',
    payload: '{"kind":"status"}',
  })
  assert.equal(payloadSent.ok, true)
  const payloadArgs = calls[1]?.args ?? []
  assert.equal(payloadArgs[payloadArgs.indexOf('--payload') + 1], '{"kind":"status"}')
  assert.equal(payloadArgs.includes('--task-id'), false)

  const structuredSent = await cli.sendHandoff({
    bot: 'PM',
    chat: 'chat-pm',
    subject: 's',
    body: 'b',
    type: 'handoff',
    taskId: 'task_1',
    dispatchId: 'ctx_1',
    requestId: 'req-2',
  })
  assert.equal(structuredSent.ok, true)
  const structuredArgs = calls[2]?.args ?? []
  assert.equal(structuredArgs[structuredArgs.indexOf('--task-id') + 1], 'task_1')
  assert.equal(structuredArgs[structuredArgs.indexOf('--dispatch-id') + 1], 'ctx_1')
  assert.equal(structuredArgs[structuredArgs.indexOf('--retry-request') + 1], 'req-2')
  assert.equal(structuredArgs.includes('--outcome'), false, 'bot-target handoff does not send worker-only --outcome')

  const before = calls.length
  for (const conflict of [{ taskId: 'task_1' }, { dispatchId: 'ctx_1' }, { outcome: 'failed' as const }]) {
    await assert.rejects(
      () => cli.sendHandoff({ bot: 'PM', subject: 's', body: 'b', payload: '{}', ...conflict }),
      /--payload 不能与/,
    )
  }
  assert.equal(calls.length, before, 'conflicting payload never spawns the CLI')

  assert.equal(await cli.stopWorker('ctx_1', { requestId: 'req-s' }), true)
  assert.equal(await cli.abandonWorker('ctx_2', { requestId: 'req-a' }), true)
  const released = await cli.releaseWorker('ctx_3', { requestId: 'req-r' })
  assert.equal(released.ok, true)
  assert.equal(calls[before]?.args[calls[before]!.args.indexOf('--retry-request') + 1], 'req-s')
  assert.equal(calls[before + 1]?.args[calls[before + 1]!.args.indexOf('--retry-request') + 1], 'req-a')
  assert.equal(calls[before + 2]?.args[calls[before + 2]!.args.indexOf('--retry-request') + 1], 'req-r')

  const beforeReject = calls.length
  for (const call of [
    () => cli.stopWorker('ctx_1', { payload: '{"a":1}' }),
    () => cli.abandonWorker('ctx_2', { payload: '{"a":2}' }),
    () => cli.releaseWorker('ctx_3', { payload: '{"a":3}' }),
  ]) {
    await assert.rejects(call, (error: unknown) => {
      assert.equal((error as { errorCode?: string }).errorCode, 'capability_unsupported')
      assert.match((error as Error).message, /不支持 --payload/)
      return true
    })
  }
  assert.equal(calls.length, beforeReject, 'payload on worker mutations never spawns the CLI')
})

test('a dirty worktree reports every changed file, the branch and the unpushed count', async () => {
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args[2] === 'status') return ok(' M src/a.ts\n?? notes.md\nA  src/b.ts\n')
    if (args[2] === 'worktree') return ok('')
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
  assert.deepEqual(
    calls.find((call) => call.args[2] === 'rev-list')?.args,
    ['-C', '/repo/wt', 'rev-list', '--left-right', '--count', '@{u}...HEAD'],
  )
})

test('a worktree without an upstream degrades to hasUpstream false and zero ahead', async () => {
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args[2] === 'status') return ok('')
    if (args[2] === 'rev-parse' && args[4] === '@{u}') return fail('fatal: no upstream configured')
    if (args[2] === 'rev-parse' && args[4] === 'HEAD') return ok('main\n')
    // No remote-tracking ref for this branch and no remote at all: a purely local branch.
    if (args[2] === 'rev-parse') return fail('fatal: Needed a single revision')
    if (args[2] === 'remote') return ok('')
    return fail('unexpected git call')
  })
  const probe = await probeGit(execFile, '/repo/wt')
  assert.equal(probe.hasUpstream, false)
  assert.equal(probe.aheadCount, 0)
  assert.equal(probe.isDirty, false)
  assert.equal(probe.error, undefined)
  assert.equal(
    calls.some((call) => call.args[2] === 'rev-list'),
    false,
    'no rev-list is attempted without an upstream',
  )
})

/** A git fake where `@{u}` is unset and only the given remote-tracking refs exist. */
function fakeUnconfiguredUpstream(
  options: { branch: string; trackingRef?: string; remotes: string[]; revList?: ExecFileResult },
): { execFile: ExecFileFn; calls: Call[] } {
  return fakeExec((_file, args) => {
    if (args[2] === 'status') return ok('')
    if (args[2] === 'rev-parse' && args[4] === '@{u}') return fail('fatal: no upstream configured for branch')
    if (args[2] === 'rev-parse' && args[4] === 'HEAD') return ok(`${options.branch}\n`)
    if (args[2] === 'rev-parse' && options.trackingRef && args[5] === options.trackingRef) return ok('abc123\n')
    if (args[2] === 'rev-parse') return fail('fatal: Needed a single revision')
    if (args[2] === 'remote') return ok(`${options.remotes.join('\n')}\n`)
    if (args[2] === 'rev-list') return options.revList ?? ok('0\t0\n')
    return fail('unexpected git call')
  })
}

test('a branch pushed without -u counts as having an upstream through refs/remotes/origin/<branch>', async () => {
  // `git push origin main` leaves `refs/remotes/origin/main` behind without any `branch.main.merge`
  // config, so `@{u}` fails on a repo that is in fact fully pushed. Blocking that card was the bug.
  const { execFile, calls } = fakeUnconfiguredUpstream({
    branch: 'main',
    trackingRef: 'refs/remotes/origin/main',
    remotes: ['origin'],
  })
  const probe = await probeGit(execFile, '/repo/main')
  assert.equal(probe.hasUpstream, true)
  assert.equal(probe.aheadCount, 0)
  assert.equal(probe.isDirty, false)
  assert.equal(probe.error, undefined)
  assert.deepEqual(
    calls.find((call) => call.args[2] === 'rev-list')?.args,
    ['-C', '/repo/main', 'rev-list', '--left-right', '--count', 'refs/remotes/origin/main...HEAD'],
  )
})

test('the remote-tracking fallback still counts the commits the remote does not have', async () => {
  const { execFile } = fakeUnconfiguredUpstream({
    branch: 'main',
    trackingRef: 'refs/remotes/origin/main',
    remotes: ['origin'],
    revList: ok('0\t2\n'),
  })
  const probe = await probeGit(execFile, '/repo/main')
  assert.equal(probe.hasUpstream, true)
  assert.equal(probe.aheadCount, 2)
})

test('a single non-origin remote is used as the tracking fallback', async () => {
  const { execFile, calls } = fakeUnconfiguredUpstream({
    branch: 'main',
    trackingRef: 'refs/remotes/upstream/main',
    remotes: ['upstream'],
  })
  const probe = await probeGit(execFile, '/repo/main')
  assert.equal(probe.hasUpstream, true)
  assert.equal(probe.aheadCount, 0)
  assert.deepEqual(
    calls.find((call) => call.args[2] === 'rev-list')?.args,
    ['-C', '/repo/main', 'rev-list', '--left-right', '--count', 'refs/remotes/upstream/main...HEAD'],
  )
})

test('several non-origin remotes are ambiguous, so no tracking ref is guessed', async () => {
  const { execFile, calls } = fakeUnconfiguredUpstream({
    branch: 'main',
    trackingRef: 'refs/remotes/foo/main',
    remotes: ['foo', 'bar'],
  })
  const probe = await probeGit(execFile, '/repo/main')
  assert.equal(probe.hasUpstream, false)
  assert.equal(probe.aheadCount, 0)
  assert.equal(calls.some((call) => call.args[2] === 'rev-list'), false)
})

test('an unpushed local branch stays without an upstream even when origin exists', async () => {
  const { execFile } = fakeUnconfiguredUpstream({ branch: 'feat-local', remotes: ['origin'] })
  const probe = await probeGit(execFile, '/repo/wt')
  assert.equal(probe.hasUpstream, false)
  assert.equal(probe.aheadCount, 0)
})

test('a detached HEAD never looks up refs/remotes/origin/HEAD', async () => {
  const { execFile, calls } = fakeUnconfiguredUpstream({
    branch: 'HEAD',
    trackingRef: 'refs/remotes/origin/HEAD',
    remotes: ['origin'],
  })
  const probe = await probeGit(execFile, '/repo/wt')
  assert.equal(probe.hasUpstream, false)
  assert.equal(probe.aheadCount, 0)
  assert.equal(
    calls.some((call) => call.args[5] === 'refs/remotes/origin/HEAD'),
    false,
    'a detached HEAD has no branch to track',
  )
})

test('a failing rev-list keeps the conservative hasUpstream false', async () => {
  const { execFile } = fakeUnconfiguredUpstream({
    branch: 'main',
    trackingRef: 'refs/remotes/origin/main',
    remotes: ['origin'],
    revList: fail('fatal: bad revision'),
  })
  const probe = await probeGit(execFile, '/repo/main')
  assert.equal(probe.hasUpstream, false)
  assert.equal(probe.aheadCount, 0)
})

for (const malformed of ['', '   ', '3', 'foo\tbar', '0\t2\t9']) {
  test(`a rev-list exit 0 with malformed output ${JSON.stringify(malformed)} is never trusted`, async () => {
    // `code === 0` alone proves nothing: an unparsable count must not be read as「pushed」.
    const { execFile } = fakeUnconfiguredUpstream({
      branch: 'main',
      trackingRef: 'refs/remotes/origin/main',
      remotes: ['origin'],
      revList: ok(`${malformed}\n`),
    })
    const probe = await probeGit(execFile, '/repo/main')
    assert.equal(probe.hasUpstream, false)
    assert.equal(probe.aheadCount, 0)
  })
}

test('origin plus another remote never falls back to the second one', async () => {
  // With two remotes there is no way to know which one this branch belongs to: an existing
  // `upstream/main` must not be borrowed just because `origin/main` is missing.
  const { execFile, calls } = fakeUnconfiguredUpstream({
    branch: 'main',
    trackingRef: 'refs/remotes/upstream/main',
    remotes: ['origin', 'upstream'],
  })
  const probe = await probeGit(execFile, '/repo/main')
  assert.equal(probe.hasUpstream, false)
  assert.equal(probe.aheadCount, 0)
  assert.equal(calls.some((call) => call.args[2] === 'rev-list'), false)
})

test('a branch name with a slash resolves its own remote-tracking ref', async () => {
  const { execFile, calls } = fakeUnconfiguredUpstream({
    branch: 'feat/foo',
    trackingRef: 'refs/remotes/origin/feat/foo',
    remotes: ['origin'],
  })
  const probe = await probeGit(execFile, '/repo/wt')
  assert.equal(probe.hasUpstream, true)
  assert.equal(probe.aheadCount, 0)
  assert.deepEqual(
    calls.find((call) => call.args[2] === 'rev-list')?.args,
    ['-C', '/repo/wt', 'rev-list', '--left-right', '--count', 'refs/remotes/origin/feat/foo...HEAD'],
  )
})

test('a real repo pushed without -u is clean and counts only the commits after that push', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-pushed-'))
  try {
    const remote = join(root, 'origin.git')
    const local = join(root, 'local')
    runGit(root, ['init', '--bare', '-q', remote])
    mkdirSync(local)
    runGit(local, ['init', '-q', '-b', 'main'])
    runGit(local, ['config', 'user.email', 'test@example.com'])
    runGit(local, ['config', 'user.name', 'Test'])
    writeFileSync(join(local, 'README.md'), 'hello\n')
    runGit(local, ['add', 'README.md'])
    runGit(local, ['commit', '-qm', 'init'])
    runGit(local, ['remote', 'add', 'origin', remote])
    // Deliberately no `-u`: this is the exact shape that used to be judged「没有上游分支」.
    runGit(local, ['push', '-q', 'origin', 'main'])

    const pushed = await probeGit(realExecFile, local)
    assert.equal(pushed.branch, 'main')
    assert.equal(pushed.hasUpstream, true)
    assert.equal(pushed.aheadCount, 0)
    assert.equal(pushed.isDirty, false)

    writeFileSync(join(local, 'README.md'), 'hello\nmore\n')
    runGit(local, ['commit', '-qam', 'local only'])
    const ahead = await probeGit(realExecFile, local)
    assert.equal(ahead.hasUpstream, true)
    assert.equal(ahead.aheadCount, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a path that is not a repository is reported as non-Git with no probe error', async () => {
  // A folder that exists but is not a Git repo has no Git changes to protect: `isRepo: false`, no
  // `probeError`, so the closeout passes it instead of blocking on a fake「Git 变动」.
  const { execFile } = fakeExec(() => fail('fatal: not a git repository (or any of the parent directories)'))
  const probe = await probeGit(execFile, '/tmp/not-a-repo')
  assert.equal(probe.isRepo, false)
  assert.equal(probe.error, undefined)
  assert.equal(probe.missing, undefined)
})

test('a path gone from disk is a ghost (missing), never a probe error', async () => {
  // ENOENT from `git -C <path>` names 「No such file or directory」: an externally reclaimed ghost.
  const { execFile } = fakeExec(() =>
    fail("fatal: cannot change to '/repo/.worktrees/gone': No such file or directory"),
  )
  const probe = await probeGit(execFile, '/repo/.worktrees/gone')
  assert.equal(probe.missing, true)
  assert.equal(probe.error, undefined)
  assert.equal(probe.isRepo, false)
})

test('a permission failure stays a real probe error, never mistaken for a missing path', async () => {
  // A real existing directory so `pathPresenceOf` reports「present」— a permission error must stay an
  // error, never be downgraded to a deleted ghost.
  const dir = mkdtempSync(join(tmpdir(), 'task-flow-eacces-'))
  try {
    const { execFile } = fakeExec(() => fail(`fatal: cannot change to '${dir}': Permission denied`))
    const probe = await probeGit(execFile, dir)
    assert.equal(probe.missing, undefined, 'EACCES must not be read as ENOENT')
    assert.match(probe.error ?? '', /Permission denied/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a missing git binary (spawn ENOENT) stays a real probe error, never a deleted worktree', async () => {
  // `spawn git ENOENT` has nothing to do with the worktree path: it must NOT be waved through as a
  // ghost, or a broken git install would silently disable the dirty-state protection.
  const { execFile } = fakeExec(() => fail('spawn git ENOENT'))
  const probe = await probeGit(execFile, '/repo/.worktrees/pm')
  assert.notEqual(probe.missing, true, 'a missing git binary is not a missing worktree')
  assert.match(probe.error ?? '', /ENOENT|spawn git/i)
})

test('a corrupted linked worktree is a probe error, not a non-Git folder', async () => {
  // `fatal: not a git repository: /old/.git/worktrees/x` lacks the「or any of the parent」clause that
  // marks a genuine non-Git folder, so it must stay a `probeError` (never `isRepo: false` clean).
  const { execFile } = fakeExec(() => fail('fatal: not a git repository: /old/.git/worktrees/x'))
  const probe = await probeGit(execFile, '/repo/.worktrees/broken')
  assert.equal(probe.isRepo, false)
  assert.ok(probe.error, 'a corrupted linked worktree reports a probe error')
  assert.equal(probe.missing, undefined)
})

test('probeGit runs git under a stable C locale so its diagnostics are always matchable', async () => {
  const seen: { env?: Record<string, string | undefined> }[] = []
  const execFile: ExecFileFn = async (_file, args, options) => {
    seen.push(options)
    if (args[2] === 'status') return ok('')
    if (args[2] === 'rev-parse' && args[4] === '@{u}') return fail('no upstream')
    if (args[2] === 'rev-parse') return ok('main\n')
    return fail('unexpected')
  }
  await probeGit(execFile, '/repo/wt')
  assert.equal(seen[0]?.env?.LC_ALL, 'C')
  assert.equal(seen[0]?.env?.LANG, 'C')
  assert.equal(seen[0]?.env?.LANGUAGE, 'C')
})

test('porcelain parsing keeps rename targets and strips quotes', () => {
  assert.deepEqual(parsePorcelain('R  old.ts -> new.ts\nD  gone.ts\n'), [
    { code: 'R', path: 'new.ts' },
    { code: 'D', path: 'gone.ts' },
  ])
  assert.deepEqual(parsePorcelain('?? "with space.md"\n'), [{ code: '??', path: 'with space.md' }])
  assert.deepEqual(parsePorcelain(''), [])
})

test('probeGit ignores a registered nested worktree the repo does not gitignore', async () => {
  const repo = makeGitRepo()
  try {
    runGit(repo, ['worktree', 'add', '.worktrees/feature-a', '-b', 'feature-a', '-q'])
    const probe = await probeGit(realExecFile, repo)
    assert.equal(probe.isRepo, true)
    assert.equal(probe.isDirty, false)
    assert.deepEqual(probe.changedFiles, [])
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('probeGit still flags an ordinary untracked file beside a nested worktree', async () => {
  const repo = makeGitRepo()
  try {
    runGit(repo, ['worktree', 'add', '.worktrees/feature-a', '-b', 'feature-a', '-q'])
    writeFileSync(join(repo, '.worktrees', 'stray.txt'), 'stray\n')
    const probe = await probeGit(realExecFile, repo)
    assert.equal(probe.isDirty, true)
    assert.ok(probe.changedFiles.some((file) => file.code === '??' && file.path === '.worktrees/stray.txt'))
    assert.equal(probe.changedFiles.some((file) => file.path.startsWith('.worktrees/feature-a')), false)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('probeGit ignores a nested worktree whose name has a space and Chinese characters', async () => {
  const repo = makeGitRepo()
  try {
    // Force octal C-style quoting so the escape-decoding path is genuinely exercised, not bypassed.
    runGit(repo, ['config', 'core.quotePath', 'true'])
    runGit(repo, ['worktree', 'add', '.worktrees/feat 中文', '-b', 'feat-zh', '-q'])
    const rawStatus = execFileSync('git', ['-C', repo, 'status', '--porcelain=v1', '-uall'], { encoding: 'utf8' })
    assert.match(rawStatus, /\\[0-7]{3}/, 'core.quotePath makes git emit an octal-escaped UTF-8 path')
    const probe = await probeGit(realExecFile, repo)
    assert.equal(probe.isDirty, false)
    assert.deepEqual(probe.changedFiles, [])
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('probeGit still reports a real change on the main worktree beside a nested worktree', async () => {
  const repo = makeGitRepo()
  try {
    runGit(repo, ['worktree', 'add', '.worktrees/feature-a', '-b', 'feature-a', '-q'])
    writeFileSync(join(repo, 'README.md'), 'hello\nmore\n')
    writeFileSync(join(repo, 'plain.txt'), 'plain\n')
    const probe = await probeGit(realExecFile, repo)
    assert.equal(probe.isDirty, true)
    assert.deepEqual(probe.changedFiles.map((file) => file.path).sort(), ['README.md', 'plain.txt'])
    assert.equal(probe.changedFiles.some((file) => file.path.startsWith('.worktrees/')), false)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('probeGit never filters the probed worktree\'s own untracked files', async () => {
  const repo = makeGitRepo()
  try {
    const child = join(repo, '.worktrees', 'feature-a')
    runGit(repo, ['worktree', 'add', '.worktrees/feature-a', '-b', 'feature-a', '-q'])
    writeFileSync(join(child, 'child-new.txt'), 'x\n')
    const probe = await probeGit(realExecFile, child)
    assert.equal(probe.isDirty, true)
    assert.ok(probe.changedFiles.some((file) => file.path === 'child-new.txt'))
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('probeGit never whitelists an untracked symlink that points at a nested worktree', async () => {
  const repo = makeGitRepo()
  try {
    runGit(repo, ['worktree', 'add', '.worktrees/feature-a', '-b', 'feature-a', '-q'])
    // A lexical match must not dereference this symlink into the registered worktree.
    symlinkSync(join('.worktrees', 'feature-a'), join(repo, 'link-to-wt'))
    const probe = await probeGit(realExecFile, repo)
    assert.equal(probe.isDirty, true)
    assert.ok(probe.changedFiles.some((file) => file.code === '??' && file.path === 'link-to-wt'))
    assert.equal(probe.changedFiles.some((file) => file.path.startsWith('.worktrees/feature-a')), false)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('probeGit does not whitelist a prunable worktree whose old path was recreated as a plain dir', async () => {
  const repo = makeGitRepo()
  try {
    const wt = join(repo, '.worktrees', 'feature-a')
    runGit(repo, ['worktree', 'add', '.worktrees/feature-a', '-b', 'feature-a', '-q'])
    // Delete the worktree directory WITHOUT `git worktree prune`, then recreate it as a plain dir.
    rmSync(wt, { recursive: true, force: true })
    mkdirSync(wt, { recursive: true })
    writeFileSync(join(wt, 'file.txt'), 'stray\n')
    const probe = await probeGit(realExecFile, repo)
    assert.equal(probe.isDirty, true)
    assert.ok(probe.changedFiles.some((file) => file.path === '.worktrees/feature-a/file.txt'))
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('probeGit keeps an untracked .worktrees/foobar dir beside a registered .worktrees/foo', async () => {
  const repo = makeGitRepo()
  try {
    runGit(repo, ['worktree', 'add', '.worktrees/foo', '-b', 'foo', '-q'])
    mkdirSync(join(repo, '.worktrees', 'foobar'), { recursive: true })
    writeFileSync(join(repo, '.worktrees', 'foobar', 'a.txt'), 'x\n')
    const probe = await probeGit(realExecFile, repo)
    assert.equal(probe.isDirty, true)
    assert.ok(probe.changedFiles.some((file) => file.path === '.worktrees/foobar/a.txt'))
    assert.equal(probe.changedFiles.some((file) => file.path.startsWith('.worktrees/foo/')), false)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('probeGit degrades to no filtering when git worktree list fails', async () => {
  const { execFile } = fakeExec((_file, args) => {
    if (args[2] === 'status') return ok('?? .worktrees/feature-a/\n')
    if (args[2] === 'worktree') return fail('worktree list exploded')
    if (args[2] === 'rev-parse' && args[4] === '@{u}') return fail('no upstream')
    if (args[2] === 'rev-parse') return ok('main\n')
    return fail('unexpected git call')
  })
  const probe = await probeGit(execFile, '/repo/wt')
  assert.equal(probe.isDirty, true)
  assert.ok(probe.changedFiles.some((file) => file.code === '??' && file.path === '.worktrees/feature-a/'))
})

test('unquotePorcelainPath decodes quotes, backslashes, tabs and octal UTF-8', () => {
  assert.equal(unquotePorcelainPath('plain/path'), 'plain/path')
  assert.equal(unquotePorcelainPath('"a b/c.txt"'), 'a b/c.txt')
  assert.equal(unquotePorcelainPath('"quote\\"inside"'), 'quote"inside')
  assert.equal(unquotePorcelainPath('"back\\\\slash"'), 'back\\slash')
  assert.equal(unquotePorcelainPath('"tab\\there"'), 'tab\there')
  // Octal UTF-8 for 中 (e4 b8 ad) and 文 (e6 96 87).
  assert.equal(unquotePorcelainPath('".worktrees/feat \\344\\270\\255\\346\\226\\207/"'), '.worktrees/feat 中文/')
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
  const checked = await cli.readBindingsChecked?.('/definitely/not/here/session-bindings.md')
  assert.equal(checked?.ok, false, 'a missing file is a failed probe, not an empty table')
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
    const checked = await cli.readBindingsChecked?.(path)
    assert.equal(checked?.ok, true)
    assert.deepEqual(checked?.rows, rows)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('readBindings caches by path + mtime + size and hands out uncoupled copies', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-bindings-cache-'))
  try {
    const path = join(root, 'session-bindings.md')
    const table = (chatId: string) =>
      `| session_id | status | target_chat_id |\n| --- | --- | --- |\n| ${chatId} | active | chat-b |\n`
    writeFileSync(path, table('chat-a'), 'utf8')
    utimesSync(path, new Date(1_000_000), new Date(1_000_000))
    const cli = createOrcaCli({ execFile: fakeExec(() => ok('')).execFile })

    const first = await cli.readBindings(path)
    assert.equal(first[0]?.sessionId, 'chat-a')
    first[0]!.sessionId = 'mutated'
    const cached = await cli.readBindings(path)
    assert.equal(cached[0]?.sessionId, 'chat-a', 'mutating the returned rows never poisons the cache')

    // Same byte size, different mtime: the cache must invalidate on the stat change alone.
    writeFileSync(path, table('chat-c'), 'utf8')
    utimesSync(path, new Date(2_000_000), new Date(2_000_000))
    const mtimeChanged = await cli.readBindings(path)
    assert.equal(mtimeChanged[0]?.sessionId, 'chat-c')

    // Different size, same mtime: size alone also invalidates.
    writeFileSync(path, `${table('chat-d')}\n`, 'utf8')
    utimesSync(path, new Date(2_000_000), new Date(2_000_000))
    const sizeChanged = await cli.readBindings(path)
    assert.equal(sizeChanged[0]?.sessionId, 'chat-d')

    rmSync(path)
    assert.deepEqual(await cli.readBindings(path), [], 'a vanished file returns [] and drops the cache')
    writeFileSync(path, table('chat-e'), 'utf8')
    const recreated = await cli.readBindings(path)
    assert.equal(recreated[0]?.sessionId, 'chat-e', 'a re-created file is read fresh, never from the dropped cache')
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

// --- where the `orca` binary comes from -----------------------------------------------------
// The plugin must run with zero configuration on a fresh install, so the binary is found without a
// person pasting a path — and a wrong guess must be reportable, never silent.

test('an explicit orcaCli setting wins over the environment and every platform guess', () => {
  const binary = resolveOrcaBinary({
    orcaCli: '  /custom/bin/orca  ',
    env: { ORCA_CLI_COMMAND: '/env/orca' },
    platform: 'darwin',
    exists: () => true,
  })
  assert.equal(binary, '/custom/bin/orca', 'the trimmed explicit path is used as-is')
})

test('ORCA_CLI_COMMAND is used when no explicit path is set', () => {
  const binary = resolveOrcaBinary({ env: { ORCA_CLI_COMMAND: '/session/orca' }, platform: 'darwin', exists: () => true })
  assert.equal(binary, '/session/orca')
})

test('ORCA_CLI_COMMAND path must be an executable regular file or it warns and falls back', () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-orca-bin-'))
  try {
    const executable = join(root, 'orca')
    writeFileSync(executable, '#!/bin/sh\nexit 0\n')
    chmodSync(executable, 0o755)
    const acceptedWarnings: string[] = []
    assert.equal(
      resolveOrcaBinary({
        env: { ORCA_CLI_COMMAND: executable },
        platform: 'linux',
        warn: (message) => acceptedWarnings.push(message),
      }),
      executable,
      'a valid executable path is used directly',
    )
    assert.equal(acceptedWarnings.length, 0)

    const directory = join(root, 'directory')
    mkdirSync(directory)
    const nonExecutable = join(root, 'plain-file')
    writeFileSync(nonExecutable, '#!/bin/sh\n')
    chmodSync(nonExecutable, 0o644)
    const missingWithSecret = join(root, 'missing-secret-token-abc123')
    const home = join(root, 'home')
    mkdirSync(home)
    for (const [label, raw] of [
      ['nonexistent', missingWithSecret],
      ['directory', directory],
      ['non-executable', nonExecutable],
    ] as const) {
      const warnings: string[] = []
      let binary = ''
      assert.doesNotThrow(() => {
        binary = resolveOrcaBinary({
          env: { ORCA_CLI_COMMAND: raw, HOME: home },
          platform: 'linux',
          warn: (message) => warnings.push(message),
        })
      })
      assert.notEqual(binary, raw, `${label} path is rejected`)
      assert.ok(binary === 'orca' || binary.startsWith('/'), `${label} falls back to a known path or PATH`)
      assert.equal(warnings.length, 1, `${label} emits one safe warning`)
      assert.match(warnings[0] ?? '', /ORCA_CLI_COMMAND/)
      assert.equal(warnings[0]?.includes(raw), false, `${label} warning omits the raw env value`)
      assert.equal(warnings[0]?.includes('missing-secret-token-abc123'), false)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('explicitly blank ORCA_CLI_COMMAND warns once; an unset value stays silent', () => {
  const home = '/nonexistent-home-for-orca-test'
  for (const raw of ['', '   ']) {
    const warnings: string[] = []
    const binary = resolveOrcaBinary({
      env: { ORCA_CLI_COMMAND: raw, HOME: home },
      platform: 'linux',
      exists: () => false,
      warn: (message) => warnings.push(message),
    })
    assert.equal(binary, 'orca', 'explicit empty/whitespace falls back to PATH')
    assert.equal(warnings.length, 1, 'explicit empty/whitespace emits exactly one safe warning')
    assert.match(warnings[0] ?? '', /ORCA_CLI_COMMAND/)
    if (raw.length > 0) assert.equal(warnings[0]?.includes(raw), false, 'the warning omits the raw env value')
  }

  const unsetWarnings: string[] = []
  assert.equal(
    resolveOrcaBinary({
      env: { HOME: home },
      platform: 'linux',
      exists: () => false,
      warn: (message) => unsetWarnings.push(message),
    }),
    'orca',
  )
  assert.equal(unsetWarnings.length, 0, 'an unset ORCA_CLI_COMMAND is silent')
})

test('a bare ORCA_CLI_COMMAND only wins when PATH really resolves it', () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-orca-bare-'))
  try {
    const home = join(root, 'home')
    mkdirSync(home)
    const missingWarnings: string[] = []
    assert.equal(
      resolveOrcaBinary({
        env: { ORCA_CLI_COMMAND: 'missing-orca-59', PATH: '', HOME: home },
        platform: 'linux',
        exists: () => false,
        warn: (message) => missingWarnings.push(message),
      }),
      'orca',
      'a bare command absent from PATH falls back',
    )
    assert.equal(missingWarnings.length, 1)
    assert.match(missingWarnings[0] ?? '', /ORCA_CLI_COMMAND/)
    assert.equal(missingWarnings[0]?.includes('missing-orca-59'), false)

    const binDir = join(root, 'bin')
    mkdirSync(binDir)
    const executable = join(binDir, 'missing-orca-59')
    writeFileSync(executable, '#!/bin/sh\nexit 0\n')
    chmodSync(executable, 0o755)
    const hitWarnings: string[] = []
    assert.equal(
      resolveOrcaBinary({
        env: { ORCA_CLI_COMMAND: 'missing-orca-59', PATH: binDir, HOME: home },
        platform: 'linux',
        warn: (message) => hitWarnings.push(message),
      }),
      'missing-orca-59',
      'a bare command found on PATH is used as the bare name',
    )
    assert.equal(hitWarnings.length, 0)

    const seamWarnings: string[] = []
    assert.equal(
      resolveOrcaBinary({
        env: { ORCA_CLI_COMMAND: 'missing-orca-59', PATH: '/injected/bin', HOME: home },
        platform: 'linux',
        isExecutable: (path) => path === join('/injected/bin', 'missing-orca-59'),
        warn: (message) => seamWarnings.push(message),
      }),
      'missing-orca-59',
      'an injected isExecutable keeps the PATH probe deterministic',
    )
    assert.equal(seamWarnings.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a rejected ORCA_CLI_COMMAND path is never reselected from known install paths', () => {
  const home = '/nonexistent-home-for-orca-test'
  const rejected = '/usr/local/bin/orca'
  const warnings: string[] = []
  const binary = resolveOrcaBinary({
    env: { ORCA_CLI_COMMAND: rejected, HOME: home },
    platform: 'linux',
    exists: () => true,
    isExecutable: (path) => path !== rejected,
    warn: (message) => warnings.push(message),
  })
  assert.notEqual(binary, rejected, 'the rejected ORCA_CLI_COMMAND path must not be selected again')
  assert.equal(binary, join(home, '.local', 'bin', 'orca'), 'the next known install path wins')
  assert.equal(warnings.length, 1)
})

test('a rejected bare orca is not reselected through knownInstallPaths exists()', () => {
  const home = '/nonexistent-home-for-orca-test'
  const warnings: string[] = []
  assert.equal(
    resolveOrcaBinary({
      env: { ORCA_CLI_COMMAND: 'orca', PATH: '/usr/local/bin', HOME: home },
      platform: 'linux',
      exists: () => true,
      isExecutable: () => false,
      warn: (message) => warnings.push(message),
    }),
    'orca',
    'the rejected PATH candidate must not be resurrected by a bare exists() known path',
  )
  assert.equal(warnings.length, 1)
})

test('a rejected symlink alias is not reselected through knownInstallPaths', () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-orca-alias-'))
  try {
    const home = join(root, 'home')
    const target = join(home, '.local', 'bin', 'orca')
    mkdirSync(join(home, '.local', 'bin'), { recursive: true })
    writeFileSync(target, '#!/bin/sh\nexit 0\n')
    chmodSync(target, 0o755)
    const alias = join(root, 'orca-alias')
    symlinkSync(target, alias)
    const warnings: string[] = []
    assert.equal(
      resolveOrcaBinary({
        env: { ORCA_CLI_COMMAND: alias, HOME: home },
        platform: 'linux',
        isExecutable: (path) => path === target,
        warn: (message) => warnings.push(message),
      }),
      'orca',
      'the realpath alias of the rejected symlink must not be selected',
    )
    assert.equal(warnings.length, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a Windows case variant of the rejected path is skipped', () => {
  const env = {
    LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
    USERPROFILE: 'C:\\Users\\u',
    SYSTEMDRIVE: 'C:',
  }
  const exe = join(env.LOCALAPPDATA, 'Programs', 'Orca', 'resources', 'bin', 'orca.exe')
  const cmd = join(env.LOCALAPPDATA, 'Programs', 'Orca', 'resources', 'bin', 'orca.cmd')
  const upper = exe.toUpperCase()
  const warnings: string[] = []
  assert.equal(
    resolveOrcaBinary({
      env: { ...env, ORCA_CLI_COMMAND: upper },
      platform: 'win32',
      exists: () => true,
      isExecutable: (path) => path !== upper,
      warn: (message) => warnings.push(message),
    }),
    cmd,
    'the case-insensitive rejected path is skipped and the next known candidate wins',
  )
  assert.equal(warnings.length, 1)
})

test('planSpawn ignores a directory named orca.exe beside a valid orca.cmd', () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-orca-exe-dir-'))
  try {
    const localAppData = join(root, 'local')
    const bin = join(localAppData, 'Programs', 'Orca', 'resources', 'bin')
    mkdirSync(bin, { recursive: true })
    const exeDirectory = join(bin, 'orca.exe')
    mkdirSync(exeDirectory)
    const cmdFile = join(bin, 'orca.cmd')
    writeFileSync(cmdFile, '@echo off\r\n')

    const warnings: string[] = []
    const binary = resolveOrcaBinary({
      env: {
        LOCALAPPDATA: localAppData,
        USERPROFILE: root,
        SYSTEMDRIVE: 'C:',
        ORCA_CLI_COMMAND: exeDirectory.toUpperCase(),
      },
      platform: 'win32',
      warn: (message) => warnings.push(message),
    })
    assert.equal(binary, cmdFile, 'the directory named orca.exe is rejected and orca.cmd is selected')
    assert.equal(warnings.length, 1)

    // Deliberately omit `exists`: planSpawn must use its default regular-file check and reject
    // the sibling directory, falling back to the cmd.exe wrapper for the real orca.cmd file.
    const plan = planSpawn(binary, ['--version'], {
      platform: 'win32',
      env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    })
    assert.equal(plan.ok, true)
    if (plan.ok) {
      assert.notEqual(plan.file, exeDirectory, 'the orca.exe directory must never be executed')
      assert.equal(plan.file, 'C:\\Windows\\System32\\cmd.exe')
      assert.equal(plan.windowsVerbatimArguments, true)
      assert.match(plan.args.join(' '), /orca\.cmd/, 'the command line still targets the real shim')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Windows PATH returns the matched full .cmd path and planSpawn wraps it', () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-orca-pathex-'))
  try {
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const matched = join(bin, 'demo.CmD')
    writeFileSync(matched, '@echo off\r\n')
    chmodSync(matched, 0o755)
    const warnings: string[] = []
    const binary = resolveOrcaBinary({
      env: { ORCA_CLI_COMMAND: 'demo', PATH: bin, PATHEXT: '.EXE;.CmD;.TXT' },
      platform: 'win32',
      warn: (message) => warnings.push(message),
    })
    assert.equal(binary, matched, 'the actual matched file path is used, not the bare name')
    assert.equal(warnings.length, 0)
    const plan = planSpawn(binary, ['--version'], {
      platform: 'win32',
      env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      exists: () => false,
    })
    assert.equal(plan.ok, true)
    if (plan.ok) {
      assert.equal(plan.file, 'C:\\Windows\\System32\\cmd.exe', 'a .CmD hit is wrapped through cmd.exe')
      assert.equal(plan.windowsVerbatimArguments, true)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Windows rejects .txt candidates even when PATHEXT lists them', () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-orca-txt-'))
  try {
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const textFile = join(bin, 'demo.txt')
    writeFileSync(textFile, 'not an executable\n')
    for (const name of ['demo.txt', 'demo']) {
      const warnings: string[] = []
      const binary = resolveOrcaBinary({
        env: { ORCA_CLI_COMMAND: name, PATH: bin, PATHEXT: '.TXT', HOME: join(root, 'home') },
        platform: 'win32',
        exists: () => false,
        warn: (message) => warnings.push(message),
      })
      assert.notEqual(binary, textFile, `${name} must not resolve to a .txt file`)
      assert.equal(binary, 'orca.exe')
      assert.equal(warnings.length, 1)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('darwin falls back to the app bundle and package-manager locations in order', () => {
  const home = '/Users/someone'
  const firstLocal = join(home, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca')
  const found = resolveOrcaBinary({
    env: { HOME: home },
    platform: 'darwin',
    exists: (path) => path === firstLocal,
  })
  assert.equal(found, firstLocal)
  assert.equal(
    resolveOrcaBinary({ env: { HOME: home }, platform: 'darwin', exists: () => false }),
    'orca',
    'nothing installed → a bare orca from PATH',
  )
})

test('linux probes /usr/local/bin, ~/.local/bin and /usr/bin', () => {
  const home = '/home/someone'
  assert.equal(
    resolveOrcaBinary({ env: { HOME: home }, platform: 'linux', exists: (p) => p === join(home, '.local', 'bin', 'orca') }),
    join(home, '.local', 'bin', 'orca'),
  )
  assert.equal(
    resolveOrcaBinary({ env: { HOME: home }, platform: 'linux', exists: (p) => p === '/usr/bin/orca' }),
    '/usr/bin/orca',
  )
})

test('win32 probes LOCALAPPDATA/USERPROFILE/SYSTEMDRIVE and prefers a native .exe over .cmd', () => {
  const env = {
    LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
    USERPROFILE: 'C:\\Users\\u',
    SYSTEMDRIVE: 'D:',
  }
  const exe = join(env.LOCALAPPDATA, 'Programs', 'Orca', 'resources', 'bin', 'orca.exe')
  const cmd = join(env.LOCALAPPDATA, 'Programs', 'Orca', 'resources', 'bin', 'orca.cmd')
  // Both shims exist: the native .exe is chosen so no cmd.exe hop is paid.
  assert.equal(resolveOrcaBinary({ env, platform: 'win32', exists: () => true }), exe)
  // Only the .cmd shim exists: it is still found (and later run through cmd.exe).
  assert.equal(resolveOrcaBinary({ env, platform: 'win32', exists: (p) => p === cmd }), cmd)
  // The per-user .orca/bin fallback is reachable when nothing under LOCALAPPDATA exists.
  const userFallback = join(env.USERPROFILE, '.orca', 'bin', 'orca.exe')
  assert.equal(resolveOrcaBinary({ env, platform: 'win32', exists: (p) => p === userFallback }), userFallback)
  // Only whitelisted variables are read: a stripped PROGRAMFILES must not decide anything.
  const programFilesGuess = join('D:\\', 'Program Files', 'Orca', 'resources', 'bin', 'orca.exe')
  assert.equal(
    resolveOrcaBinary({ env, platform: 'win32', exists: (p) => p === programFilesGuess }),
    programFilesGuess,
    'the system drive comes from SYSTEMDRIVE, never from PROGRAMFILES',
  )
  // Nothing on disk: the PATH fallback names the native .exe so a batch shim is never even considered.
  assert.equal(resolveOrcaBinary({ env, platform: 'win32', exists: () => false }), 'orca.exe')
})

test('a Windows .cmd shim is planned through cmd.exe /d /s /c with a fully escaped command line', () => {
  const exeSibling = 'C:\\Orca\\resources\\bin\\orca.exe'
  const cmd = 'C:\\Orca\\resources\\bin\\orca.cmd'
  // A native .exe beside the shim is always run directly: no shell, no escaping surface at all.
  const preferred = planSpawn(cmd, ['bot', 'list', '--json'], {
    platform: 'win32',
    env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    exists: (p) => p === exeSibling,
  })
  assert.deepEqual(preferred, { ok: true, file: exeSibling, args: ['bot', 'list', '--json'] })

  const plan = planSpawn(cmd, ['bot', 'list', '--json'], {
    platform: 'win32',
    env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    exists: () => false,
  })
  assert.equal(plan.ok, true)
  if (!plan.ok) return
  assert.equal(plan.file, 'C:\\Windows\\System32\\cmd.exe')
  assert.equal(plan.windowsVerbatimArguments, true, 'Node must not quote the line we already escaped')
  assert.deepEqual(plan.args.slice(0, 3), ['/d', '/s', '/c'])
  assert.match(plan.args[3] ?? '', /^".*"$/, 'the whole command line is the one quoted /c argument')
  assert.match(plan.args[3] ?? '', /orca\.cmd/)

  // Off Windows, and for a native executable, arguments go straight to execFile with no shell.
  assert.deepEqual(planSpawn('/usr/local/bin/orca', ['x'], { platform: 'darwin' }), {
    ok: true,
    file: '/usr/local/bin/orca',
    args: ['x'],
  })
  assert.deepEqual(planSpawn('C:\\Orca\\orca.exe', ['x'], { platform: 'win32', exists: () => false }), {
    ok: true,
    file: 'C:\\Orca\\orca.exe',
    args: ['x'],
  })
})

test('ComSpec falls back to SystemRoot, then the system drive, never a bare cmd.exe guess', () => {
  assert.equal(resolveComspec({ ComSpec: 'C:\\Windows\\System32\\cmd.exe' }), 'C:\\Windows\\System32\\cmd.exe')
  assert.match(resolveComspec({ SystemRoot: 'D:\\Windows' }), /System32[\\/]cmd\.exe$/)
  assert.match(resolveComspec({ SYSTEMDRIVE: 'E:' }), /System32[\\/]cmd\.exe$/)
})

test('createOrcaCli runs the auto-detected binary and exposes the last bot-list error', async () => {
  const { execFile, calls } = fakeExec((_file, args) =>
    args[0] === 'bot' ? ok(JSON.stringify({ ok: true, result: { bots: [{ id: 'b1', name: 'B1' }] } })) : fail('x'),
  )
  const cli = createOrcaCli({ execFile, env: { ORCA_CLI_COMMAND: '/auto/orca' }, platform: 'linux', isExecutable: () => true })
  assert.deepEqual((await cli.botList()).map((bot) => bot.id), ['b1'])
  assert.equal(calls[0]?.file, '/auto/orca', 'the resolved binary is what actually runs')
  assert.equal(cli.binaryPath?.(), '/auto/orca')
  assert.equal(cli.lastError?.(), null, 'a successful bot list clears the diagnostic')
})

test('a failed bot list carries a Chinese diagnostic naming the tried path', async () => {
  const cli = createOrcaCli({
    execFile: fakeExec(() => fail('spawn /missing/orca ENOENT')).execFile,
    orcaCli: '/missing/orca',
  })
  assert.deepEqual(await cli.botList(), [])
  const message = cli.lastError?.() ?? ''
  assert.match(message, /找不到可执行的 orca CLI/)
  assert.match(message, /\/missing\/orca/)
  assert.match(message, /orca 命令路径/, 'it points at the setting a person can fix')

  // The same words, without a live probe: a pure function over an ExecFileResult.
  const described = describeCliFailure('/x/orca', { stdout: '', stderr: 'boom', code: 3 })
  assert.match(described, /调用 orca CLI 失败/)
  assert.match(described, /尝试路径：\/x\/orca/)
  assert.match(described, /boom/)
})

// --- P0: Windows batch shims (CVE-2024-27980 / BatBadBut) -------------------------------------
// A `.cmd`/`.bat` cannot be spawned directly, and a naive `cmd.exe /c file args` lets an argument
// break out (`&calc.exe`, `"` quote escapes, `%VAR%` expansion). These tests pin the hardening.

/** Every cmd.exe/batch metacharacter in `text` must be preceded by a caret escape. Spaces are
 *  excluded: they separate the tokens of a joined command line (each token's own spaces are covered
 *  by the per-argument test below). */
function assertAllMetacharsEscaped(text: string): void {
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (!'&|<>()!"'.includes(char!)) continue
    assert.equal(text[index - 1], '^', `metacharacter ${JSON.stringify(char)} at ${index} is not caret-escaped in ${JSON.stringify(text)}`)
  }
}

test('a .cmd path with spaces stays one escaped token, so "Task Flow/board.taskflow" survives', () => {
  const cmdPath = 'C:\\Program Files\\Orca\\resources\\bin\\orca.cmd'
  const boardPath = 'Task Flow/board.taskflow'
  const plan = planSpawn(cmdPath, ['plugin', 'open', 'task-flow', '--editor', boardPath], {
    platform: 'win32',
    env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    exists: () => false,
  })
  assert.equal(plan.ok, true)
  if (!plan.ok) return
  const line = plan.args[3] ?? ''
  assert.match(line, /Program\^ Files/, 'the space in the binary path is caret-escaped')
  assert.match(line, /Orca\\resources\\bin\\orca\.cmd/, 'the rest of the path is untouched')
  assert.match(line, /Task\^+ Flow\/board\.taskflow/, 'the spaced board path is escaped, not split')
  // Strip our own /c wrapper quotes, then nothing may be able to break out.
  const inner = line.slice(1, -1)
  assertAllMetacharsEscaped(inner)
})

test('every cmd.exe metacharacter in an argument is caret-escaped, including quotes', () => {
  for (const raw of ['&calc.exe', 'a|b', 'a^b', 'a>b', 'a<b', 'a(b)', 'a!b', 'a b', 'a\\"b']) {
    const escaped = escapeCmdArgument(raw)
    assertAllMetacharsEscaped(escaped)
    // A space inside one token must stay inside that token: caret-escaped, never a separator.
    for (let index = 0; index < escaped.length; index += 1) {
      if (escaped[index] === ' ') assert.equal(escaped[index - 1], '^', 'a space inside a token is escaped')
    }
    assert.ok(escaped.includes('^'), `${JSON.stringify(raw)} is escaped`)
  }
  // A quote cannot escape its own quoting: it is always preceded by a caret, never left raw.
  const quoted = escapeCmdArgument('x" & calc.exe')
  assertAllMetacharsEscaped(quoted)
  assert.equal(/[^\\^]"[^\\^]/.test(quoted.slice(2, -2)), false, 'no unescaped quote inside the token')
})

test('a backslash before a quote is doubled, so the quote cannot close the token', () => {
  const escaped = escapeCmdArgument('a\\"b')
  assert.match(escaped, /a\\\\/, 'the backslash before the quote is doubled')
})

test('control characters in a batch path or argument are refused outright, never executed', () => {
  assert.equal(hasCommandControlChars('a\rb'), true)
  assert.equal(hasCommandControlChars('a\nb'), true)
  assert.equal(hasCommandControlChars('a\0b'), true)
  assert.equal(hasCommandControlChars('a b'), false)

  for (const evil of ['x\r\n&calc.exe', 'x\ncalc', 'x\0y']) {
    const plan = planSpawn('C:\\Orca\\orca.cmd', [evil], { platform: 'win32', exists: () => false })
    assert.equal(plan.ok, false, 'a control character never reaches cmd.exe')
    if (plan.ok) continue
    assert.match(plan.error, /控制字符|拒绝执行/)
  }
})

test('%VAR% is refused rather than half-escaped: it cannot be made safe through cmd.exe + %*', () => {
  for (const evil of ['%PATH%', '%USERPROFILE%\\evil.exe', 'a%b']) {
    const plan = planSpawn('C:\\Orca\\orca.cmd', [evil], { platform: 'win32', exists: () => false })
    assert.equal(plan.ok, false, `${evil} is refused`)
    if (plan.ok) continue
    assert.match(plan.error, /%/)
  }
})

test('escapeCmdCommand caret-escapes a spaced command and leaves ordinary characters alone', () => {
  assert.equal(escapeCmdCommand('C:\\Orca\\orca.cmd'), 'C:\\Orca\\orca.cmd')
  assert.match(escapeCmdCommand('C:\\Program Files\\Orca\\orca.cmd'), /Program\^ Files/)
  assertAllMetacharsEscaped(escapeCmdCommand('C:\\Program Files (x86)\\Orca\\orca.cmd'))
})

test('botItems treats a non-array items payload as a failed fetch, never as an empty Bot', async () => {
  const { execFile } = fakeExec((_file, args) => {
    if (args[0] === 'bot' && args[1] === 'item') return ok(JSON.stringify({ ok: true, result: { items: 'nope' } }))
    return ok(JSON.stringify({ ok: true, result: {} }))
  })
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })
  assert.deepEqual(await cli.botItems('b1'), [])
  assert.equal(
    cli.botItemsFailedBots?.()?.has('b1'),
    true,
    'a malformed items payload is remembered as a failure, so its chats are「未知」not「零」',
  )
})

test('botItems treats a real empty items array as known (not a failed fetch)', async () => {
  const { execFile } = fakeExec(() => ok(JSON.stringify({ ok: true, result: { items: [] } })))
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })
  assert.deepEqual(await cli.botItems('b1'), [])
  assert.equal(cli.botItemsFailedBots?.()?.has('b1'), false, 'an empty array is a real answer, not a failure')
})

test('botItems follows nextCursor across pages and merges every item', async () => {
  const { execFile, calls } = fakeExec((_file, args) => {
    const cursorAt = args.indexOf('--cursor')
    if (cursorAt === -1) {
      return ok(
        JSON.stringify({
          ok: true,
          result: {
            items: [{ uid: 'i1', title: 'A', status: 'planned' }],
            nextCursor: 'page-2',
          },
        }),
      )
    }
    assert.equal(args[cursorAt + 1], 'page-2')
    return ok(
      JSON.stringify({
        ok: true,
        result: {
          items: [{ uid: 'i2', title: 'B', status: 'in_progress' }],
          nextCursor: null,
        },
      }),
    )
  })
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })
  const items = await cli.botItems('b1')
  assert.deepEqual(items.map((item) => item.uid), ['i1', 'i2'])
  assert.equal(cli.botItemsFailedBots?.().has('b1'), false)
  assert.deepEqual(calls[0]?.args, ['bot', 'item', 'list', '--bot', 'b1', '--all', '--json'])
  assert.deepEqual(calls[1]?.args, [
    'bot',
    'item',
    'list',
    '--bot',
    'b1',
    '--all',
    '--cursor',
    'page-2',
    '--json',
  ])
})

test('botItems marks the bot failed when a later page fails or is unparsable', async () => {
  const failedPage = fakeExec((_file, args) => {
    if (!args.includes('--cursor')) {
      return ok(
        JSON.stringify({
          ok: true,
          result: {
            items: [{ uid: 'i1', title: 'A', status: 'planned' }],
            nextCursor: 'page-2',
          },
        }),
      )
    }
    return fail('page 2 exploded')
  })
  const cli = createOrcaCli({ execFile: failedPage.execFile, orcaCli: '/opt/orca' })
  assert.deepEqual(await cli.botItems('b1'), [])
  assert.equal(cli.botItemsFailedBots?.().has('b1'), true)
  assert.deepEqual(cli.probeFailures().botItemsBots, ['b1'])

  const malformedPage = fakeExec((_file, args) => {
    if (!args.includes('--cursor')) {
      return ok(
        JSON.stringify({
          ok: true,
          result: { items: [{ uid: 'i1', title: 'A', status: 'planned' }], nextCursor: 'page-2' },
        }),
      )
    }
    return ok(JSON.stringify({ ok: true, result: { items: 'nope' } }))
  })
  const cli2 = createOrcaCli({ execFile: malformedPage.execFile, orcaCli: '/opt/orca' })
  assert.deepEqual(await cli2.botItems('b1'), [])
  assert.equal(cli2.botItemsFailedBots?.().has('b1'), true)
})

test('botItemsForChat passes --chat and follows nextCursor without marking the global bot fetch failed', async () => {
  const { execFile, calls } = fakeExec((_file, args) => {
    const cursorAt = args.indexOf('--cursor')
    if (cursorAt === -1) {
      return ok(
        JSON.stringify({
          ok: true,
          result: {
            items: [{ uid: 'c1', title: 'C1', status: 'in_progress', chat: { id: 'chat-a' } }],
            nextCursor: 'n2',
          },
        }),
      )
    }
    assert.equal(args[cursorAt + 1], 'n2')
    return ok(
      JSON.stringify({
        ok: true,
        result: {
          items: [{ uid: 'c2', title: 'C2', status: 'needs-you', chat: { id: 'chat-a' } }],
        },
      }),
    )
  })
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })
  const result = await cli.botItemsForChat('b1', 'chat-a')
  assert.equal(result.ok, true)
  assert.equal(result.unknown, false)
  assert.deepEqual(result.items.map((item) => item.uid), ['c1', 'c2'])
  assert.deepEqual(calls[0]?.args, ['bot', 'item', 'list', '--bot', 'b1', '--chat', 'chat-a', '--json'])
  assert.deepEqual(calls[1]?.args, [
    'bot',
    'item',
    'list',
    '--bot',
    'b1',
    '--chat',
    'chat-a',
    '--cursor',
    'n2',
    '--json',
  ])
  assert.equal(cli.botItemsFailedBots?.().has('b1'), false)
})

test('botItemsForChat returns unknown on a failed or unparsable page, never an empty success', async () => {
  const { execFile } = fakeExec((_file, args) => {
    if (!args.includes('--cursor')) {
      return ok(
        JSON.stringify({
          ok: true,
          result: {
            items: [{ uid: 'i1', title: 'A', status: 'planned' }],
            nextCursor: 'page-2',
          },
        }),
      )
    }
    return ok(JSON.stringify({ ok: true, result: { items: 'nope' } }))
  })
  const cli = createOrcaCli({ execFile })
  const result = await cli.botItemsForChat('b1', 'chat-a')
  assert.equal(result.ok, false)
  assert.equal(result.unknown, true)
  assert.deepEqual(result.items.map((item) => item.uid), ['i1'])

  const failing = createOrcaCli({ execFile: fakeExec(() => fail('boom')).execFile })
  const failed = await failing.botItemsForChat('b1', 'chat-a')
  assert.equal(failed.ok, false)
  assert.equal(failed.unknown, true)
  assert.deepEqual(failed.items, [])
})

test('orchestrationInboxForChat queries one terminal and reports failures unknown', async () => {
  const message = { id: 'm1', to_handle: 'orca_session_id:chat-a', read: 0 }
  const { execFile, calls } = fakeExec(() =>
    ok(JSON.stringify({ ok: true, result: { messages: [message] } })),
  )
  const cli = createOrcaCli({ execFile })
  const result = await cli.orchestrationInboxForChat('chat-a')
  assert.deepEqual(result, { ok: true, messages: [message], unknown: false })
  assert.deepEqual(calls[0]?.args, [
    'orchestration',
    'inbox',
    '--terminal',
    'orca_session_id:chat-a',
    '--limit',
    '50',
    '--full',
    '--json',
  ])
  await cli.orchestrationInboxForChat('orca_session_id:chat-b', 7)
  assert.deepEqual(calls[1]?.args, [
    'orchestration',
    'inbox',
    '--terminal',
    'orca_session_id:chat-b',
    '--limit',
    '7',
    '--full',
    '--json',
  ])

  const failing = createOrcaCli({ execFile: fakeExec(() => fail('boom')).execFile })
  const failed = await failing.orchestrationInboxForChat('chat-a')
  assert.equal(failed.ok, false)
  assert.equal(failed.unknown, true)
  assert.deepEqual(failed.messages, [])

  const malformed = createOrcaCli({ execFile: fakeExec(() => ok('not json')).execFile })
  const bad = await malformed.orchestrationInboxForChat('chat-a')
  assert.equal(bad.ok, false)
  assert.equal(bad.unknown, true)
  assert.deepEqual(bad.messages, [])
})

test('the CLI concurrency limiter never runs more than MAX background processes at once', async () => {
  let active = 0
  let peak = 0
  const { execFile } = fakeExec(async () => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise((resolve) => setTimeout(resolve, 5))
    active -= 1
    return ok(JSON.stringify({ ok: true, result: { bots: [] } }))
  })
  const cli = createOrcaCli({ execFile, orcaCli: '/x/orca', maxConcurrent: 3 })
  await Promise.all(Array.from({ length: 20 }, () => cli.botList()))
  assert.ok(peak <= 3, `peak in-flight CLI processes (${peak}) must be <= MAX (3)`)
  assert.ok(peak >= 2, 'the bound is genuinely exercised (more than one runs in parallel)')
})

test('the default CLI concurrency bound is the documented MAX_CONCURRENT_CLI', async () => {
  assert.equal(DEFAULT_MAX_CONCURRENT_CLI, 4)
})

test('an interactive call jumps ahead of queued background calls', async () => {
  const limiter = new ConcurrencyLimiter(2)
  const order: string[] = []
  const gates: Array<() => void> = []
  const hold = (): Promise<void> => new Promise((resolve) => gates.push(resolve))
  // Occupy both slots with background holders.
  const holders = [
    limiter.run('background', async () => {
      order.push('h1')
      await hold()
    }),
    limiter.run('background', async () => {
      order.push('h2')
      await hold()
    }),
  ]
  // Queue two background tasks, then one interactive task behind them.
  const bg1 = limiter.run('background', async () => {
    order.push('bg1')
  })
  const bg2 = limiter.run('background', async () => {
    order.push('bg2')
  })
  const hi = limiter.run('interactive', async () => {
    order.push('hi')
  })
  // Let the two holders actually start and register their release gates.
  await new Promise((resolve) => setTimeout(resolve, 5))
  // Free one slot: the interactive task must claim it before either background waiter.
  gates.shift()!()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(order.includes('hi'), 'the interactive task ran')
  assert.ok(
    order.indexOf('hi') < order.indexOf('bg1') && order.indexOf('hi') < order.indexOf('bg2'),
    'the interactive task ran ahead of the queued background tasks',
  )
  gates.splice(0).forEach((release) => release())
  await Promise.all([...holders, bg1, bg2, hi])
})

test('bot chats / items drop --all in a Fast Poll and include it by default', async () => {
  const { execFile, calls } = fakeExec(() => ok(JSON.stringify({ ok: true, result: { chats: [], items: [] } })))
  const cli = createOrcaCli({ execFile, orcaCli: '/x/orca' })
  await cli.botChats('b1')
  await cli.botChats('b1', { all: false })
  await cli.botItems('b1')
  await cli.botItems('b1', { all: false })
  assert.deepEqual(calls[0]?.args, ['bot', 'chats', '--bot', 'b1', '--all', '--json'])
  assert.deepEqual(calls[1]?.args, ['bot', 'chats', '--bot', 'b1', '--json'])
  assert.deepEqual(calls[2]?.args, ['bot', 'item', 'list', '--bot', 'b1', '--all', '--json'])
  assert.deepEqual(calls[3]?.args, ['bot', 'item', 'list', '--bot', 'b1', '--json'])
})

test('repoList runs `orca repo list --json` and returns the parsed repos', async () => {
  const { execFile, calls } = fakeExec(() =>
    ok(
      JSON.stringify({
        ok: true,
        result: {
          repos: [
            { id: 'repo-a', displayName: 'acme-web', kind: 'git', path: '/work/acme-web', hiddenAt: null },
            { id: 'repo-b', displayName: 'acme-api', kind: 'git', path: '/work/acme-api', hiddenAt: 123 },
          ],
        },
      }),
    ),
  )
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })
  const repos = await cli.repoList()
  assert.ok(repos !== null)
  assert.deepEqual(repos.map((repo) => repo.id), ['repo-a', 'repo-b'])
  assert.equal(repos[0]?.displayName, 'acme-web')
  assert.equal(repos[1]?.hiddenAt, 123)
  assert.deepEqual(calls[0]?.args, ['repo', 'list', '--json'])
})

test('repoList returns null on a failed probe or junk, but [] for a genuinely empty list', async () => {
  const warnings: string[] = []
  const failing = fakeExec(() => fail('no such command'))
  const cli = createOrcaCli({ execFile: failing.execFile, orcaCli: '/opt/orca', onWarning: (m) => warnings.push(m) })
  assert.equal(await cli.repoList(), null)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? '', /orca repo list 失败/)

  const junk = fakeExec(() => ok('not json'))
  const cli2 = createOrcaCli({ execFile: junk.execFile, orcaCli: '/opt/orca', onWarning: (m) => warnings.push(m) })
  assert.equal(await cli2.repoList(), null)
  assert.equal(warnings.length, 2)
  assert.match(warnings[1] ?? '', /orca repo list 没有返回可解析的 JSON/)

  const wrongShape = fakeExec(() => ok(JSON.stringify({ ok: true, result: { repos: 'nope' } })))
  const cli3 = createOrcaCli({ execFile: wrongShape.execFile, orcaCli: '/opt/orca' })
  assert.equal(await cli3.repoList(), null, 'a non-array repos payload is a failed probe, not an empty list')

  const empty = fakeExec(() => ok(JSON.stringify({ ok: true, result: { repos: [] } })))
  const cli4 = createOrcaCli({ execFile: empty.execFile, orcaCli: '/opt/orca' })
  assert.deepEqual(await cli4.repoList(), [], 'a real empty repos array stays []')
})

// --- worker-list --full, inbox/show passthrough, release semantics and probe failures --------

test('worker-list --full --json extracts runId, workerState, retention and the projection', async () => {
  const { execFile, calls } = fakeExec(() =>
    ok(
      JSON.stringify({
        ok: true,
        result: {
          workers: [
            {
              dispatchId: 'ctx_full',
              taskId: 'task_full',
              runId: 'run_full',
              workerState: 'succeeded',
              dispatchStatus: 'completed',
              agentTerminalHandle: 'term_full',
              terminalState: 'reclaimable',
              resource: {
                ownershipState: 'owned',
                releaseState: 'retained',
                retainedReason: 'user_kept',
                autoReleaseAt: '2026-12-17 07:00:00',
                worktreeId: 'wt::/repo/wt',
              },
              projection: {
                provider: { id: 'pi', model: 'magpie/remote-magpie/group/deepseek-flash' },
                host: { kind: 'local', id: 'local' },
                workspace: { id: 'wt::/repo/wt' },
                outcome: 'succeeded',
                liveness: {
                  verdict: 'exited',
                  reason: 'settled',
                  observedAt: 1797489005149,
                  source: 'resource_release',
                },
                resource: { state: 'owned' },
                evidence: { durable: true, liveStatus: 'unavailable', lastObservedAt: 1797488985887 },
                attention: { categories: ['root_completion'], requiresAction: false },
              },
            },
          ],
        },
      }),
    ),
  )
  const cli = createOrcaCli({ execFile })
  const workers = await cli.orchestrationWorkerList()
  assert.deepEqual(calls[0]?.args, ['orchestration', 'worker-list', '--full', '--json'])
  assert.equal(workers.length, 1)
  const worker = workers[0]!
  assert.equal(worker.dispatchId, 'ctx_full')
  assert.equal(worker.taskId, 'task_full')
  assert.equal(worker.runId, 'run_full')
  assert.equal(worker.workerState, 'succeeded')
  assert.equal(worker.dispatchStatus, 'completed')
  assert.equal(worker.state, 'succeeded')
  assert.equal(worker.liveness, 'exited')
  // The CLI's release-state verdict stays `terminalState`; projection.resource.state is ownership.
  assert.equal(worker.terminalState, 'reclaimable')
  assert.equal(worker.retainedReason, 'user_kept')
  assert.equal(worker.autoReleaseAt, '2026-12-17 07:00:00')
  assert.equal(worker.terminal, 'term_full')
  assert.equal(worker.agent, 'pi/magpie/remote-magpie/group/deepseek-flash')
  assert.equal(worker.workspace, 'wt::/repo/wt')
  assert.equal(worker.host, 'local')
  assert.equal(worker.projection?.liveness?.verdict, 'exited')
  assert.equal(worker.projection?.resource?.state, 'owned')
  assert.equal(worker.projection?.evidence?.liveStatus, 'unavailable')
  assert.deepEqual(worker.projection?.attention?.categories, ['root_completion'])
  assert.equal(cli.probeFailures().workerList, false)
})

test('worker-show --full --json preserves the 1.4.326 nested launch fields for model reading', async () => {
  const { execFile } = fakeExec(() =>
    ok(
      JSON.stringify({
        ok: true,
        result: {
          dispatch: { id: 'ctx_show' },
          worker: {
            dispatchId: 'ctx_show',
            startOptions: {
              launch: { effective: { agent: 'pi', model: 'provider/model', effort: 'high' } },
              runtime: { source: 'admitted', model: 'provider/model', effort: 'high' },
            },
          },
          projection: { provider: { id: 'pi', model: 'provider/model' } },
        },
      }),
    ),
  )
  const detail = await createOrcaCli({ execFile }).orchestrationWorkerShow('ctx_show')
  assert.equal(detail?.worker?.startOptions?.launch?.effective?.model, 'provider/model')
  assert.equal(workerModelOf(detail), 'provider/model')
})

test('worker-list nested fallbacks fill retention and timestamps without a top-level field', async () => {
  const { execFile } = fakeExec(() =>
    ok(
      JSON.stringify({
        ok: true,
        result: {
          workers: [
            {
              dispatchId: 'ctx_nested',
              state: 'succeeded',
              workerState: 'succeeded',
              dispatch: { dispatchedAt: '2026-12-17T06:00:00Z' },
              worker: { createdAt: '2026-12-17T05:59:00Z' },
              projection: {
                resource: {
                  state: 'retained',
                  retainedReason: 'identity_unproven',
                  autoReleaseAt: '2026-12-17T07:00:00Z',
                },
              },
            },
          ],
        },
      }),
    ),
  )
  const workers = await createOrcaCli({ execFile }).orchestrationWorkerList()
  const worker = workers[0]!
  assert.equal(worker.state, 'succeeded')
  assert.equal(worker.terminalState, 'retained')
  assert.equal(worker.retainedReason, 'identity_unproven')
  assert.equal(worker.autoReleaseAt, '2026-12-17T07:00:00Z')
  assert.equal(worker.dispatchedAt, '2026-12-17T06:00:00Z')
  assert.equal(worker.createdAt, '2026-12-17T05:59:00Z')
})

test('an older concise worker-list row still maps without throwing', async () => {
  const { execFile } = fakeExec(() =>
    ok(
      JSON.stringify({
        ok: true,
        result: {
          workers: [
            {
              dispatchId: 'ctx_old',
              taskId: 'task_old',
              state: 'working',
              outcome: 'in_progress',
              liveness: 'live',
              agent: 'pi/magpie',
              terminal: 'term_old',
              terminalState: 'active',
              workspace: 'wt::/repo/old',
              host: 'local',
            },
            { dispatchId: 'ctx_bare' },
          ],
        },
      }),
    ),
  )
  const workers = await createOrcaCli({ execFile }).orchestrationWorkerList()
  assert.equal(workers.length, 2)
  const old = workers[0]!
  assert.equal(old.state, 'working')
  assert.equal(old.outcome, 'in_progress')
  assert.equal(old.liveness, 'live')
  assert.equal(old.agent, 'pi/magpie')
  assert.equal(old.terminal, 'term_old')
  assert.equal(old.terminalState, 'active')
  assert.equal(old.workspace, 'wt::/repo/old')
  assert.equal(old.host, 'local')
  assert.equal(old.runId, null)
  assert.equal(old.workerState, null)
  assert.equal(old.dispatchStatus, null)
  assert.equal(old.retainedReason, null)
  assert.equal(old.autoReleaseAt, null)
  assert.equal(old.dispatchedAt, null)
  assert.equal(old.createdAt, null)
  assert.equal(old.projection, null)
  const bare = workers[1]!
  assert.equal(bare.dispatchId, 'ctx_bare')
  assert.equal(bare.state, '')
  assert.equal(bare.liveness, null)
  assert.equal(bare.terminalState, null)
  assert.equal(bare.agent, null)
})

test('orchestrationInbox passes run_id and payload through untouched', async () => {
  const payload = { taskId: 'task_1', dispatchId: 'ctx_1', outcome: 'succeeded' }
  const { execFile, calls } = fakeExec(() =>
    ok(
      JSON.stringify({
        ok: true,
        result: {
          messages: [
            {
              id: 'msg_1',
              run_id: 'run_1',
              from_handle: 'structworker_1',
              to_handle: 'run:run_1',
              type: 'worker_done',
              payload,
              created_at: '2026-12-17T06:00:00Z',
              read: 1,
            },
          ],
        },
      }),
    ),
  )
  const messages = await createOrcaCli({ execFile }).orchestrationInbox(60)
  assert.deepEqual(calls[0]?.args, ['orchestration', 'inbox', '--limit', '60', '--full', '--json'])
  assert.equal(messages.length, 1)
  assert.equal(messages[0]?.run_id, 'run_1')
  assert.deepEqual(messages[0]?.payload, payload)
  assert.equal(messages[0]?.type, 'worker_done')
})

test('orchestrationWorkerShow passes observation.agentWait through untouched', async () => {
  const agentWait = { kind: 'prompt', evidence: 'hook', since: '2026-12-17T06:00:00Z' }
  const { execFile, calls } = fakeExec(() =>
    ok(
      JSON.stringify({
        ok: true,
        result: {
          dispatch: { id: 'ctx_obs' },
          observation: { status: 'live', exactWorker: true, addressable: true, agentWait },
        },
      }),
    ),
  )
  const show = await createOrcaCli({ execFile }).orchestrationWorkerShow('ctx_obs')
  assert.deepEqual(calls[0]?.args, [
    'orchestration',
    'worker-show',
    '--dispatch',
    'ctx_obs',
    '--full',
    '--json',
  ])
  assert.equal(show?.observation?.status, 'live')
  assert.equal(show?.observation?.exactWorker, true)
  assert.equal(show?.observation?.addressable, true)
  assert.deepEqual(show?.observation?.agentWait, agentWait)
})

test('releaseWorker reads the CLI state, not just the exit code', async () => {
  const cases: { name: string; response: ExecFileResult; expected: WorkerReleaseResult }[] = [
    {
      name: 'released',
      response: ok(
        JSON.stringify({
          ok: true,
          result: { dispatchId: 'ctx_r', state: 'released', reason: null, processAction: 'closed' },
        }),
      ),
      expected: { ok: true, state: 'released', reason: null, processAction: 'closed' },
    },
    {
      name: 'already_released (top-level shape)',
      response: ok(
        JSON.stringify({ state: 'already_released', reason: 'released_before', processAction: 'none' }),
      ),
      expected: { ok: true, state: 'already_released', reason: 'released_before', processAction: 'none' },
    },
    {
      name: 'release_pending',
      response: ok(
        JSON.stringify({
          ok: true,
          result: { state: 'release_pending', reason: 'releasing', processAction: 'pending' },
        }),
      ),
      expected: { ok: true, state: 'release_pending', reason: 'releasing', processAction: 'pending' },
    },
    {
      // Orca exits 0 for a retained terminal: a boolean exit-code read would call this「released」.
      name: 'retained exits 0 but did not release',
      response: ok(
        JSON.stringify({
          ok: true,
          result: { state: 'retained', reason: 'identity_unproven', processAction: 'none' },
        }),
      ),
      expected: { ok: false, state: 'retained', reason: 'identity_unproven', processAction: 'none' },
    },
    {
      name: 'release_unknown exits 1 inside an ok:false envelope',
      response: {
        stdout: JSON.stringify({
          ok: false,
          result: {
            state: 'release_unknown',
            reason: 'timeout',
            processAction: 'close',
            lastError: 'no answer from host',
          },
        }),
        stderr: 'release_unknown: Release of ctx_r is unconfirmed.',
        code: 1,
      },
      expected: {
        ok: false,
        state: 'release_unknown',
        reason: 'timeout',
        processAction: 'close',
        error: 'no answer from host',
      },
    },
    {
      name: 'non-zero exit with no JSON is an error',
      response: fail('spawn orca ENOENT'),
      expected: { ok: false, state: 'error', error: 'spawn orca ENOENT' },
    },
    {
      name: 'an older CLI that prints plain text on exit 0 counts as released',
      response: ok('Worker ctx_r terminal [released]'),
      expected: { ok: true, state: 'released' },
    },
  ]
  for (const item of cases) {
    const { execFile, calls } = fakeExec(() => item.response)
    const cli = createOrcaCli({ execFile })
    assert.deepEqual(await cli.releaseWorker('ctx_r'), item.expected, item.name)
    assert.deepEqual(
      calls[0]?.args,
      ['orchestration', 'worker-release', '--dispatch', 'ctx_r', '--json'],
      item.name,
    )
  }
})

test('probeFailures flags a failed probe and clears once it answers again', async () => {
  let mode: 'fail' | 'malformed' | 'ok' = 'fail'
  const { execFile } = fakeExec((_file, args) => {
    if (mode === 'fail') return fail('boom')
    if (mode === 'malformed') return ok('not json')
    if (args[0] === 'bot' && args[1] === 'list') {
      return ok(JSON.stringify({ ok: true, result: { bots: [{ id: 'b1', name: 'B1' }] } }))
    }
    if (args[0] === 'worktree') {
      return ok(JSON.stringify({ ok: true, result: { worktrees: [{ worktreeId: 'wt', path: '/r' }] } }))
    }
    if (args[1] === 'worker-list') {
      return ok(JSON.stringify({ ok: true, result: { workers: [{ dispatchId: 'ctx_1', workerState: 'ready' }] } }))
    }
    if (args[1] === 'inbox') return ok(JSON.stringify({ ok: true, result: { messages: [{ id: 'm1' }] } }))
    return ok(JSON.stringify({ ok: true, result: {} }))
  })
  const cli = createOrcaCli({ execFile })

  // Fresh snapshot: nothing has failed before the first call.
  assert.deepEqual(cli.probeFailures(), {
    workerList: false,
    inbox: false,
    worktreePs: false,
    botList: false,
    botItemsBots: [],
  })
  assert.notEqual(cli.probeFailures(), cli.probeFailures(), 'each call returns a fresh snapshot')

  // Every probe fails (non-zero exit): all four flags turn true.
  await cli.orchestrationWorkerList()
  await cli.orchestrationInbox(60)
  await cli.worktreePs(300)
  await cli.botList()
  assert.deepEqual(cli.probeFailures(), {
    workerList: true,
    inbox: true,
    worktreePs: true,
    botList: true,
    botItemsBots: [],
  })

  // An unparsable answer is still a failure, never an empty success.
  mode = 'malformed'
  await cli.orchestrationWorkerList()
  await cli.orchestrationInbox(60)
  await cli.worktreePs(300)
  await cli.botList()
  assert.deepEqual(cli.probeFailures(), {
    workerList: true,
    inbox: true,
    worktreePs: true,
    botList: true,
    botItemsBots: [],
  })

  // Each probe answers again: its flag clears on its own, independently of the others.
  mode = 'ok'
  await cli.orchestrationWorkerList()
  assert.deepEqual(cli.probeFailures(), {
    workerList: false,
    inbox: true,
    worktreePs: true,
    botList: true,
    botItemsBots: [],
  })
  await cli.orchestrationInbox(60)
  assert.deepEqual(cli.probeFailures(), {
    workerList: false,
    inbox: false,
    worktreePs: true,
    botList: true,
    botItemsBots: [],
  })
  await cli.worktreePs(300)
  assert.deepEqual(cli.probeFailures(), {
    workerList: false,
    inbox: false,
    worktreePs: false,
    botList: true,
    botItemsBots: [],
  })
  await cli.botList()
  assert.deepEqual(cli.probeFailures(), {
    workerList: false,
    inbox: false,
    worktreePs: false,
    botList: false,
    botItemsBots: [],
  })
})

test('an unreadable payload counts as a probe failure while a real empty list does not', async () => {
  const wrongShape = fakeExec(() => ok(JSON.stringify({ ok: true, result: {} }))).execFile
  const cliWrong = createOrcaCli({ execFile: wrongShape })
  assert.deepEqual(await cliWrong.orchestrationWorkerList(), [])
  assert.equal(
    cliWrong.probeFailures().workerList,
    true,
    'a payload with no workers array is a failed read, not「0 个 Worker」',
  )

  const empty = fakeExec(() => ok(JSON.stringify({ ok: true, result: { workers: [] } }))).execFile
  const cliEmpty = createOrcaCli({ execFile: empty })
  assert.deepEqual(await cliEmpty.orchestrationWorkerList(), [])
  assert.equal(cliEmpty.probeFailures().workerList, false, 'a real empty array is a successful read')
})

test('probeFailures reports the bots whose item fetch failed alongside the probes', async () => {
  const { execFile } = fakeExec((_file, args) => {
    if (args[0] === 'bot' && args[1] === 'item') return fail('items exploded')
    return ok(JSON.stringify({ ok: true, result: { bots: [] } }))
  })
  const cli = createOrcaCli({ execFile })
  await cli.botItems('b1')
  assert.deepEqual(cli.probeFailures().botItemsBots, ['b1'])
})

test('P2-5: terminalState falls back through resource and projection resource before ownership state', async () => {
  const { execFile } = fakeExec(() =>
    ok(
      JSON.stringify({
        ok: true,
        result: {
          workers: [
            {
              dispatchId: 'ctx_resource',
              state: 'succeeded',
              resource: { state: 'owned', terminalState: 'retained' },
              projection: { resource: { state: 'owned', terminalState: 'reclaimable' } },
            },
            {
              dispatchId: 'ctx_projection',
              state: 'succeeded',
              projection: { resource: { state: 'owned', terminalState: 'retained' } },
            },
            {
              dispatchId: 'ctx_state',
              state: 'succeeded',
              projection: { resource: { state: 'retained' } },
            },
          ],
        },
      }),
    ),
  )
  const workers = await createOrcaCli({ execFile }).orchestrationWorkerList()
  assert.equal(workers.find((worker) => worker.dispatchId === 'ctx_resource')?.terminalState, 'retained')
  assert.equal(workers.find((worker) => worker.dispatchId === 'ctx_projection')?.terminalState, 'retained')
  assert.equal(workers.find((worker) => worker.dispatchId === 'ctx_state')?.terminalState, 'retained')
})

test('closeChats parses closed/already-closed/refused rows and never treats a refusal as closed', async () => {
  // The real CLI contract: a batch with any refused chat exits 1 while still printing a parseable
  // `{ ok: true, result: { chats: [...] } }`. That normal answer must keep every row.
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'close') {
      return {
        code: 1,
        stderr: 'chat-c: Someone is looking at it.\nCommand failed: /Applications/Orca.app/Contents/Resources/bin/orca bot chats close',
        stdout: JSON.stringify({
          ok: true,
          result: {
            bot: { id: 'bot-pm', name: 'PM' },
            chats: [
              { chatId: 'chat-a', title: 'A', status: 'closed' },
              { chatId: 'chat-b', title: 'B', status: 'already-closed' },
              { chatId: 'chat-c', title: 'C', status: 'refused', reason: 'Someone is looking at it.' },
            ],
          },
        }),
      }
    }
    return fail('unexpected call')
  })
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })
  const result = await cli.closeChats('bot-pm', ['chat-a', 'chat-b', 'chat-c', 'chat-a'])
  assert.equal(result.ok, true, 'exit 1 with a parseable ok:true envelope is a normal answer, not a failure')
  assert.equal(result.supported, true)
  assert.deepEqual(
    result.chats.map((chat) => [chat.chatId, chat.status, chat.reason ?? null]),
    [
      ['chat-a', 'closed', null],
      ['chat-b', 'already-closed', null],
      ['chat-c', 'refused', 'Someone is looking at it.'],
    ],
  )
  // No user-facing text may carry the raw stderr / command line.
  const visible = [result.error ?? '', ...result.chats.map((chat) => chat.reason ?? '')].join('\n')
  assert.doesNotMatch(visible, /Command failed/)
  assert.doesNotMatch(visible, /\/Applications/)
  assert.deepEqual(calls[0]?.args, [
    'bot',
    'chats',
    'close',
    'chat-a',
    'chat-b',
    'chat-c',
    '--bot',
    'bot-pm',
    '--json',
  ])
})

test('closeChats reports a real failure in plain Chinese, never leaking the path or raw command', async () => {
  const { execFile } = fakeExec(() => ({
    code: 1,
    stdout: '',
    stderr: 'Command failed: /Applications/Orca.app/Contents/Resources/bin/orca bot chats close --bot x',
  }))
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })
  const result = await cli.closeChats('bot-pm', ['chat-a'])
  assert.equal(result.ok, false)
  assert.equal(result.supported, true)
  assert.doesNotMatch(result.error ?? '', /Command failed/)
  assert.doesNotMatch(result.error ?? '', /\/Applications/)
  assert.match(result.error ?? '', /Orca 未返回可解析的关闭结果|Orca 拒绝关闭该会话/)
})

test('closeChats batches more than 100 chats and keeps every outcome', async () => {
  const batches: string[][] = []
  const { execFile } = fakeExec((_file, args) => {
    if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'close') {
      const ids = args.slice(3, args.indexOf('--bot'))
      batches.push(ids)
      return ok(
        JSON.stringify({
          ok: true,
          result: { chats: ids.map((chatId) => ({ chatId, title: chatId, status: 'closed' })) },
        }),
      )
    }
    return fail('unexpected call')
  })
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })
  const ids = Array.from({ length: CLOSE_CHATS_BATCH_SIZE + 5 }, (_, index) => `chat-${index}`)
  const result = await cli.closeChats('bot-pm', ids)
  assert.equal(result.ok, true)
  assert.equal(batches.length, 2)
  assert.equal(batches[0]?.length, CLOSE_CHATS_BATCH_SIZE)
  assert.equal(batches[1]?.length, 5)
  assert.equal(result.chats.length, ids.length)
})

test('closeChats degrades and caches unsupported on an older CLI (unknown command), without spawning again', async () => {
  const { execFile, calls } = fakeExec(() =>
    fail(
      JSON.stringify({
        ok: false,
        error: { code: 'invalid_argument', message: 'Unknown command: bot chats close' },
      }),
    ),
  )
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })
  const first = await cli.closeChats('bot-pm', ['chat-a'])
  assert.equal(first.ok, false)
  assert.equal(first.supported, false)
  assert.equal(cli.closeChatsSupported?.(), false)
  assert.equal(calls.length, 1)
  const second = await cli.closeChats('bot-pm', ['chat-b'])
  assert.equal(second.ok, false)
  assert.equal(second.supported, false)
  assert.equal(calls.length, 1, 'the unsupported result is cached and never spawns again')
})

test('closeChats handles exit 0 with ok:false as a failure, not success', async () => {
  const { execFile } = fakeExec(() =>
    ok(JSON.stringify({ ok: false, error: { code: 'action_failed', message: 'close failed' } })),
  )
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })
  const result = await cli.closeChats('bot-pm', ['chat-a'])
  assert.equal(result.ok, false)
  assert.equal(result.supported, true)
  assert.match(result.error ?? '', /close failed/)
})

test('parseCloseChatOutcome accepts only closed/already-closed/refused and rejects missing/unknown status', () => {
  assert.deepEqual(parseCloseChatOutcome({ chatId: 'c1', status: 'closed' }), {
    chatId: 'c1',
    title: null,
    status: 'closed',
  })
  assert.deepEqual(parseCloseChatOutcome({ chatId: 'c2', status: 'already-closed', title: 'T' }), {
    chatId: 'c2',
    title: 'T',
    status: 'already-closed',
  })
  assert.deepEqual(parseCloseChatOutcome({ chatId: 'c3', status: 'refused', reason: 'no' }), {
    chatId: 'c3',
    title: null,
    status: 'refused',
    reason: 'no',
  })
  assert.equal(parseCloseChatOutcome({ chatId: 'c4', status: 'weird' }), null)
  assert.equal(parseCloseChatOutcome({ chatId: 'c5' }), null, 'missing status is not treated as refused')
  assert.equal(parseCloseChatOutcome({ status: 'closed' }), null)
})

test('parseCloseChatOutcome maps a refused「no such chat」to gone but never a real refusal', () => {
  // A chat that no longer exists is `gone` (treated as closed), so a cleanup target is dropped at once.
  assert.deepEqual(parseCloseChatOutcome({ chatId: 'g1', status: 'refused', reason: 'bot has no such chat' }), {
    chatId: 'g1',
    title: null,
    status: 'gone',
    reason: 'bot has no such chat',
  })
  assert.equal(parseCloseChatOutcome({ chatId: 'g2', status: 'refused', reason: 'chat not found' })?.status, 'gone')
  assert.equal(parseCloseChatOutcome({ chatId: 'g3', status: 'refused', reason: 'this bot has no chat 42' })?.status, 'gone')
  // A refusal that proves the chat still exists must stay `refused` (never mislabelled gone).
  for (const reason of [
    'This is a Home chat.',
    'It belongs to a group chat.',
    'It answers a conversation in another app, such as Slack.',
    'It is the chat you are asking from.',
    'Someone is looking at it.',
  ]) {
    assert.equal(parseCloseChatOutcome({ chatId: 'r', status: 'refused', reason })?.status, 'refused', reason)
  }
})

test('isUnsupportedCloseChatsAnswer only matches an answer about missing bot chats close', () => {
  const answer = (code: number, message: string) => ({
    code,
    stdout: JSON.stringify({ ok: false, error: { code: 'invalid_argument', message } }),
    stderr: '',
  })
  assert.equal(
    isUnsupportedCloseChatsAnswer(answer(1, 'Unknown command: bot chats close')),
    true,
  )
  assert.equal(
    isUnsupportedCloseChatsAnswer(answer(1, 'Unknown command: bot chats bogus')),
    false,
    'a different unknown chats subcommand must not flip closeChats into degraded mode',
  )
  assert.equal(
    isUnsupportedCloseChatsAnswer(answer(1, 'Unknown command: worktree ps')),
    false,
  )
  assert.equal(
    isUnsupportedCloseChatsAnswer(answer(1, 'chat-a was not found')),
    false,
  )
  assert.equal(
    isUnsupportedCloseChatsAnswer(answer(0, 'Unknown command: bot chats close')),
    false,
    'a successful exit is never an unsupported answer',
  )
})

/* ------------------------------------------------------------------ wave 1B follow-up hardening */

test('createExecFile does not misclassify a maxBuffer overflow as a timeout', async () => {
  const { createExecFile } = await import('../src/orca-cli.ts')
  const execFile = createExecFile(process.platform, process.env)
  const overflow = await execFile(
    process.execPath,
    ['-e', 'process.stdout.write("x".repeat(200000))'],
    { timeoutMs: 5_000, maxBuffer: 1024 },
  )
  assert.notEqual(overflow.code, 0)
  assert.notEqual(overflow.timedOut, true, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER is not a timeout')
  const timedOut = await execFile(
    process.execPath,
    ['-e', 'setTimeout(() => {}, 5000)'],
    { timeoutMs: 80, maxBuffer: 1024 },
  )
  assert.notEqual(timedOut.code, 0)
  assert.equal(timedOut.timedOut, true, 'a real execFile timeout still carries the flag')
})


test('P0-3: closeChats routes raw stderr to onLog only, never onWarning (no path leak)', async () => {
  const warnings: string[] = []
  const logs: string[] = []
  const { execFile } = fakeExec(() => ({
    code: 1,
    stdout: '',
    stderr: 'Command failed: /Applications/Orca.app/Contents/Resources/bin/orca bot chats close',
  }))
  const cli = createOrcaCli({
    execFile,
    orcaCli: '/opt/orca',
    onWarning: (message) => warnings.push(message),
    onLog: (message) => logs.push(message),
  })
  const result = await cli.closeChats('bot-pm', ['chat-a'])
  assert.equal(result.ok, false)
  assert.equal(warnings.length, 0, 'raw stderr never reaches onWarning / snapshot.warnings')
  assert.ok(logs.some((line) => line.includes('/Applications')), 'raw stderr goes to onLog for diagnosis')
  assert.doesNotMatch(result.error ?? '', /Applications|Command failed/)
})

test('P0-3/P1-5: describeCloseChatsFailure strips a leaked path and closeChats keeps an error envelope without ok:false', async () => {
  assert.equal(
    describeCloseChatsFailure(
      { ok: false, error: { message: 'Command failed: /Applications/Orca.app/bin/orca' } },
      { code: 1, stdout: '', stderr: '' },
    ),
    'Orca 拒绝关闭该会话',
  )
  assert.equal(
    describeCloseChatsFailure(
      { ok: false, error: { message: 'close failed' } },
      { code: 1, stdout: '', stderr: '' },
    ),
    'Orca 拒绝关闭该会话：close failed',
  )
  const { execFile } = fakeExec(() => ({
    code: 1,
    stdout: JSON.stringify({ error: { message: 'close failed' } }),
    stderr: '',
  }))
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })
  const result = await cli.closeChats('bot-pm', ['chat-a'])
  assert.equal(result.ok, false, 'non-zero exit + error envelope is a failure even without ok:false')
  assert.match(result.error ?? '', /close failed/)
})

test('P0-3: parseCloseChatOutcome drops a refusal reason that leaks a raw path or command line', () => {
  assert.deepEqual(
    parseCloseChatOutcome({
      chatId: 'c9',
      status: 'refused',
      reason: 'Command failed: /Applications/Orca.app/Contents/Resources/bin/orca',
    }),
    { chatId: 'c9', title: null, status: 'refused' },
  )
})

test('orchestrationDispatchShow 解析两种 creator 拼写，失败/超时/坏 JSON 一律 ok:false', async () => {
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args[0] === 'orchestration' && args[1] === 'dispatch-show') {
      const task = args[args.indexOf('--task') + 1]
      if (task === 'task-nested') {
        return ok(JSON.stringify({ ok: true, result: { dispatch: { creator_orca_session_id: 'chat-exp' } } }))
      }
      if (task === 'task-flat') {
        return ok(JSON.stringify({ ok: true, result: { creatorOrcaSessionId: 'chat-pm' } }))
      }
      if (task === 'task-with-id') {
        return ok(JSON.stringify({ ok: true, result: { dispatch: { id: 'ctx_123', creator_orca_session_id: 'chat-exp' } } }))
      }
      if (task === 'task-none') return ok(JSON.stringify({ ok: true, result: { dispatch: { id: 'd1' } } }))
      if (task === 'task-timeout') {
        return { stdout: '', stderr: 'Command failed: orca orchestration dispatch-show', code: 1, timedOut: true }
      }
      if (task === 'task-bad-json') return ok('not-json')
      return fail('boom')
    }
    return ok('{}')
  })
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })

  assert.deepEqual(await cli.orchestrationDispatchShow('task-nested'), {
    ok: true,
    creatorOrcaSessionId: 'chat-exp',
    dispatchId: null,
  })
  assert.deepEqual(await cli.orchestrationDispatchShow('task-flat'), {
    ok: true,
    creatorOrcaSessionId: 'chat-pm',
    dispatchId: null,
  })
  assert.deepEqual(await cli.orchestrationDispatchShow('task-with-id'), {
    ok: true,
    creatorOrcaSessionId: 'chat-exp',
    dispatchId: 'ctx_123',
  })
  assert.deepEqual(await cli.orchestrationDispatchShow('task-none'), {
    ok: true,
    creatorOrcaSessionId: null,
    dispatchId: 'd1',
  })
  assert.deepEqual(await cli.orchestrationDispatchShow('task-timeout'), {
    ok: false,
    creatorOrcaSessionId: null,
    dispatchId: null,
  })
  assert.deepEqual(await cli.orchestrationDispatchShow('task-bad-json'), {
    ok: false,
    creatorOrcaSessionId: null,
    dispatchId: null,
  })
  assert.deepEqual(await cli.orchestrationDispatchShow('task-fail'), {
    ok: false,
    creatorOrcaSessionId: null,
    dispatchId: null,
  })
  assert.deepEqual(await cli.orchestrationDispatchShow(''), {
    ok: false,
    creatorOrcaSessionId: null,
    dispatchId: null,
  })

  const dispatchCall = calls.find((call) => call.args[1] === 'dispatch-show')!
  assert.deepEqual(dispatchCall.args, ['orchestration', 'dispatch-show', '--task', 'task-nested', '--json'])
  assert.equal(dispatchCall.file, '/opt/orca', 'runs the real subcommand as an argument array')
})

test('orchestrationWorkerList 经 workerOf 透传 creator 两种拼写，空白不误报（P1-1）', async () => {
  const { execFile } = fakeExec((_file, args) => {
    if (args[1] === 'worker-list') {
      return ok(
        JSON.stringify({
          ok: true,
          result: {
            workers: [
              { dispatchId: 'ctx_camel', taskId: 't1', state: 'working', creatorOrcaSessionId: 'chat-exp' },
              { dispatchId: 'ctx_snake', taskId: 't2', state: 'working', creator_orca_session_id: 'chat-pm' },
              { dispatchId: 'ctx_blank', taskId: 't3', state: 'working', creatorOrcaSessionId: '   ' },
              { dispatchId: 'ctx_absent', taskId: 't4', state: 'working' },
            ],
          },
        }),
      )
    }
    return ok('{}')
  })
  const cli = createOrcaCli({ execFile, orcaCli: '/opt/orca' })
  const workers = await cli.orchestrationWorkerList()
  const byId = new Map(workers.map((worker) => [worker.dispatchId, worker]))
  assert.equal(byId.get('ctx_camel')?.creatorOrcaSessionId, 'chat-exp', 'camelCase 拼写透传')
  assert.equal(byId.get('ctx_snake')?.creator_orca_session_id, 'chat-pm', 'snake_case 拼写透传')
  assert.equal(byId.get('ctx_blank')?.creatorOrcaSessionId, null, '纯空白字段不属于有效 creator')
  assert.equal(byId.get('ctx_absent')?.creatorOrcaSessionId, null, '缺字段为 null 而非 undefined')
})

test('worker abandon is `orchestration worker-abandon --dispatch <id> --json` and reports the exit code', async () => {
  const { execFile, calls } = fakeExec(() => ok('{"ok":true}'))
  const cli = createOrcaCli({ execFile })
  assert.equal(await cli.abandonWorker('ctx_9'), true)
  assert.deepEqual(calls[0]?.args, ['orchestration', 'worker-abandon', '--dispatch', 'ctx_9', '--json'])

  const { execFile: failExec } = fakeExec(() => fail('fence refused'))
  assert.equal(await createOrcaCli({ execFile: failExec }).abandonWorker('ctx_x'), false)
})


test('#70 sensitive helper redacts = fields, Chinese punctuation, paths and plain tokens while keeping prose', () => {
  assert.equal(containsSensitiveText('普通中文说明，没有凭据'), false)
  assert.equal(containsSensitiveText('token=PLAIN_SECRET'), true)
  assert.equal(containsSensitiveText('密码：PUNCT_SECRET'), true)
  assert.equal(containsSensitiveText('路径为/Users/alice/private'), true)
  assert.equal(containsSensitiveText(['ghp', 'synthetic123456'].join('_')), true)
  assert.equal(containsSensitiveText('Bearer ' + 'syntheticToken'), true)
  assert.equal(containsSensitiveText('决策已作废/由 owner 新消息替代'), false, 'prose slash is not a path')

  const redacted = redactSensitiveText(
    '说明：token=PLAIN_SECRET，密码：PUNCT_SECRET，路径：/Users/alice/private，Token：X',
  )
  assert.equal(redacted.includes('PLAIN_SECRET'), false)
  assert.equal(redacted.includes('PUNCT_SECRET'), false)
  assert.equal(redacted.includes('/Users/alice/private'), false)
  assert.equal(redacted.includes('Token：X'), false)
  assert.match(redacted, /说明：token=\[已脱敏\]，密码：\[已脱敏\]，路径：\[已脱敏\]/)
  assert.equal(redactSensitiveText('决策已作废/由 owner 新消息替代'), '决策已作废/由 owner 新消息替代')

  // R2 C: quoted/JSON fields, complete auth headers and global JWT replacement never leave a value.
  const quoted = ['syn', 'thetic', 'SecretValue123'].join('')
  const jwtA = ['eyJ', 'syntheticHeaderA'].join('') + '.' + ['syntheticPayloadA', '123'].join('') + '.' + ['syntheticSigA', '123'].join('')
  const jwtB = ['eyJ', 'syntheticHeaderB'].join('') + '.' + ['syntheticPayloadB', '123'].join('') + '.' + ['syntheticSigB', '123'].join('')
  const quotedText = `token="${quoted}" and token='${quoted}'`
  const quotedOut = redactSensitiveText(quotedText)
  assert.equal(quotedOut.includes(quoted), false)
  assert.equal(containsSensitiveText(quotedText), true)
  const jsonText = JSON.stringify({ token: quoted, api_key: quoted, password: quoted, secret: quoted })
  const jsonOut = redactSensitiveText(jsonText)
  assert.equal(jsonOut.includes(quoted), false)
  assert.equal(containsSensitiveText(jsonText), true)
  assert.match(jsonOut, /"token":"\[已脱敏\]"/)
  const authText = `Authorization: Bearer ${quoted}`
  const authOut = redactSensitiveText(authText)
  assert.equal(authOut.includes(quoted), false)
  assert.equal(authOut.toLowerCase().includes('bearer'), false)
  assert.equal(containsSensitiveText(authText), true)
  const proxyAuth = `proxy-authorization: basic ${quoted}`
  assert.equal(redactSensitiveText(proxyAuth).includes(quoted), false)
  const jwtOut = redactSensitiveText(`first ${jwtA} second ${jwtB}`)
  assert.equal(jwtOut.includes(jwtA), false)
  assert.equal(jwtOut.includes(jwtB), false)
  assert.equal(containsSensitiveText(`first ${jwtA} second ${jwtB}`), true)
  assert.equal((jwtOut.match(/\[凭据已脱敏\]/g) ?? []).length, 2)

  // R2 D: Chinese slash enumerations are prose, while explicit paths after Chinese punctuation stay redacted.
  const prose = '按开发/测试/上线顺序执行，不得跳过测试。'
  assert.equal(containsSensitiveText(prose), false)
  assert.equal(redactSensitiveText(prose), prose)
  const pathSentence = '路径：/tmp/example.db 文件=/Users/foo/bar.json 及 按开发/测试/上线顺序执行。'
  const pathOut = redactSensitiveText(pathSentence)
  assert.equal(pathOut.includes('/tmp/example.db'), false)
  assert.equal(pathOut.includes('/Users/foo/bar.json'), false)
  assert.match(pathOut, /路径：\[已脱敏\]/)
  assert.match(pathOut, /文件=\[路径已脱敏\]/)
  assert.match(pathOut, /按开发\/测试\/上线顺序执行。/)
})

test('R3 P1-2/P2-6 Chinese-adjacent credentials, quoted auth, full Unicode paths and idempotent redaction', () => {
  const tokenSecret = 'SYN_TOKEN_CASE'
  const passSecret = 'SYN_PASS_CASE'
  const authSecret = 'SYN_AUTH_CASE'
  const prose = '按开发/测试/上线顺序执行，不得跳过测试。'
  const input = `请用token="${tokenSecret}" 配置password='${passSecret}' Authorization: Bearer "${authSecret}" 文件=/tmp/配置.json 路径为/Users/foo/项目/配置.json ${prose}`
  assert.equal(containsSensitiveText(input), true)
  const once = redactSensitiveText(input)
  for (const secret of [tokenSecret, passSecret, authSecret]) {
    assert.equal(once.includes(secret), false, `raw value ${secret} must be gone`)
  }
  assert.equal(once.includes('配置.json'), false, 'full Unicode filename must be consumed')
  assert.equal(once.includes('/tmp/配置'), false)
  assert.equal(once.includes('/Users/foo'), false)
  assert.equal(once.includes('"SYN_AUTH_CASE"'), false)
  assert.match(once, /请用token=\[已脱敏\]/)
  assert.match(once, /配置password=\[已脱敏\]/)
  assert.match(once, /Authorization: \[已脱敏\]/)
  assert.match(once, /文件=\[路径已脱敏\]/)
  assert.match(once, /路径为\[路径已脱敏\]/)
  assert.ok(once.includes(prose), 'Chinese slash enumeration stays intact')
  const twice = redactSensitiveText(once)
  const thrice = redactSensitiveText(twice)
  assert.equal(twice, once, 'second redaction is identical (no extra right bracket)')
  assert.equal(thrice, once, 'third redaction is identical')
  assert.equal(containsSensitiveText(once), false)
  assert.equal(containsSensitiveText(twice), false)

  const samples = [
    `Authorization: Bearer ${tokenSecret}`,
    `Authorization: Bearer "${tokenSecret}"`,
    `Authorization: Bearer '${tokenSecret}'`,
    `proxy-authorization: Basic "${tokenSecret}"`,
    `token=${tokenSecret}`,
    `token="${tokenSecret}"`,
    `请用token='${tokenSecret}'`,
    JSON.stringify({ token: tokenSecret, password: passSecret }),
    `文件=/tmp/配置.json ${prose}`,
    `路径：/Users/foo/项目/配置.json ${prose}`,
    'Bearer syntheticTokenValue',
  ]
  for (const sample of samples) {
    const redacted = redactSensitiveText(sample)
    assert.equal(redactSensitiveText(redacted), redacted, `redaction idempotent for ${sample}`)
    assert.equal(redactSensitiveText(redactSensitiveText(redacted)), redacted)
    assert.equal(redacted.includes(']]'), false, `no accumulated brackets for ${sample}`)
  }
})

test('R4 B/C paired quotes and curly quotes redact whole paths idempotently and ambiguous boundaries are detected', () => {
  assert.equal(hasAmbiguousUnquotedPathBoundary('同意清理，但文件 /tmp/a.db不要删除。'), true)
  assert.equal(hasAmbiguousUnquotedPathBoundary('同意清理，但文件 "/tmp/a.db" 不要删除。'), false)
  assert.equal(hasAmbiguousUnquotedPathBoundary('同意清理，但文件 /tmp/a.db 不要删除。'), false)
  assert.equal(hasAmbiguousUnquotedPathBoundary('同意清理，文件=/tmp/配置.json。'), false)
  const cases: [string, string][] = [
    ['访问“/tmp/配置.json”', '访问“[路径已脱敏]”'],
    ['访问‘/tmp/配置.json’', '访问‘[路径已脱敏]’'],
    ['文件="/tmp/项目 甲/配置.json"', '文件="[路径已脱敏]"'],
    ["文件='/tmp/项目 甲/配置.json'", "文件='[路径已脱敏]'"],
    ['同意清理，但文件 "/tmp/a.db" 不要删除。', '同意清理，但文件 "[路径已脱敏]" 不要删除。'],
    ['文件=/tmp/配置.json', '文件=[路径已脱敏]'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(containsSensitiveText(input), true, `sensitive: ${input}`)
    const once = redactSensitiveText(input)
    assert.equal(once, expected)
    assert.equal(once.includes('配置.json'), false)
    assert.equal(once.includes('甲/配置.json'), false)
    assert.equal(once.includes('/tmp/a.db'), false)
    const twice = redactSensitiveText(once)
    const thrice = redactSensitiveText(twice)
    assert.equal(twice, once, `idempotent second pass: ${input}`)
    assert.equal(thrice, once, `idempotent third pass: ${input}`)
    assert.equal(containsSensitiveText(once), false, `redacted text not sensitive: ${once}`)
  }
  assert.equal(redactSensitiveText(redactSensitiveText(redactSensitiveText('访问“/tmp/配置.json”'))), '访问“[路径已脱敏]”')
})

test('R1 P1-2: both redaction entry points cover PEM blocks, URL query credentials, Basic assignment and short JWTs', () => {
  const pem = ['-----BEGIN ', 'SYNTHETIC', ' PRIVATE KEY-----', '\nMIIE_synthetic_body\n', '-----END ', 'SYNTHETIC', ' PRIVATE KEY-----'].join('')
  const querySecret = 'SYN_QUERY_SECRET'
  const apiSecret = 'SYN_API_SECRET'
  const basicSecret = 'SYN_BASIC_SECRET'
  const shortJwt = ['eyJ', 'short'].join('') + '.' + ['eyJ', 'payload'].join('') + '.' + 'sig'
  const input = [
    'before',
    pem,
    `after https://example.org/path?x=1&token=${querySecret}&api_key=${apiSecret}#frag`,
    `authorization=Basic ${basicSecret}`,
    `jwt ${shortJwt}`,
  ].join('\n')
  for (const redact of [redactSensitiveText, redactCredentialText]) {
    const out = redact(input)
    for (const secret of [pem, querySecret, apiSecret, basicSecret, shortJwt]) {
      assert.equal(out.includes(secret), false, `${redact.name} must remove ${secret.slice(0, 20)}`)
    }
    assert.match(out, /https:\/\/example\.org\/path\?x=1&token=\[已脱敏\]&api_key=\[已脱敏\]#frag/)
    assert.match(out, /authorization=\[已脱敏\]/)
    assert.ok(out.includes('before') && out.includes('after'))
  }
  assert.equal(containsSensitiveText(input), true)
})

test('R1 P2-2: credential/redaction boundaries keep Chinese prose, recovery numbers, URLs and legitimate project paths', () => {
  assert.equal(
    redactSensitiveText('修复 /tmp/test.ts后完成了全部检查。'),
    '修复 [路径已脱敏]后完成了全部检查。',
  )
  const command = redactSensitiveText('Command failed: orca bot chats close --json，但已恢复成功（3 次重试，exit 0）。')
  assert.equal(command.includes('Command failed'), false)
  assert.equal(command.includes('但已恢复成功（3 次重试，exit 0）。'), true)
  const url = 'https://example.org/Applications/demo'
  assert.equal(redactSensitiveText(url), url, 'a URL path is not a local Applications install path')
  const projectPath = '/workspace/sk-exampleproject/src'
  assert.equal(redactCredentialText(projectPath), projectPath, 'dispatch credential redaction keeps repo paths')
  const full = redactSensitiveText(projectPath)
  assert.equal(full, '[路径已脱敏]')
  assert.equal(full.includes('sk-[凭据已脱敏]'), false)
})

test('R1 P1-7: checked binding parse tells a valid empty table apart from a malformed/skipped table', () => {
  assert.deepEqual(parseBindingTableResult(''), { ok: true, rows: [] })
  assert.equal(parseBindingTableResult('没有表格').ok, false)
  const missingHeader = parseBindingTableResult('| chat-a | active | chat-b |\n| --- | --- | --- |')
  assert.equal(missingHeader.ok, false)
  const skippedRow = parseBindingTableResult(
    '| session_id | status |\n| --- | --- |\n|  | active |\n| 随便一行文字 |',
  )
  assert.equal(skippedRow.ok, false)
  const good = parseBindingTableResult(
    '| session_id | status | target_chat_id |\n| --- | --- | --- |\n| chat-a | active | chat-b |\n',
  )
  assert.equal(good.ok, true)
  assert.equal(good.rows.length, 1)
})

test('report redaction preserves prose while removing paths, secrets and failed-command lines', () => {
  const input = [
    '任务主体：接口已修复，详见 /workspace/orca-plugins/plugins/task-flow。',
    '配置 token=SENSITIVE_TOKEN_VALUE 密码：SYN_PW_VALUE',
    'Command failed: orca bot chats close --json /Applications/Orca.app/Contents/MacOS/orca',
    '裸目录 /Applications 也需要脱敏',
    '结尾：请继续验收。',
  ].join('\n')
  const redacted = redactSensitiveText(input)
  assert.ok(redacted.includes('任务主体：接口已修复'), 'prose survives in-place redaction')
  assert.ok(redacted.includes('结尾：请继续验收。'))
  for (const secret of [
    'SENSITIVE_TOKEN_VALUE',
    'SYN_PW_VALUE',
    '/workspace/orca-plugins',
    '/Applications',
    'Command failed',
  ]) {
    assert.equal(redacted.includes(secret), false, `redaction removes ${secret}`)
  }
  assert.match(redacted, /\[路径已脱敏\]/)
  assert.match(redacted, /\[命令已脱敏\]/)
  assert.equal(containsSensitiveText(redacted), false)
  assert.equal(redactSensitiveText(redacted), redacted, 'redaction is idempotent')
})

test('dispatch credential redaction never erases legitimate repository paths', () => {
  const body =
    '请在 /workspace/orca-plugins 修复，路径：/Users/alice/private/repo；token=DISPATCH_SECRET，Authorization: Bearer BEARER_SECRET，{"password":"JSON_SECRET"}'
  const redacted = redactCredentialText(body)
  assert.ok(redacted.includes('/workspace/orca-plugins'), 'legal project path is preserved')
  assert.ok(redacted.includes('/Users/alice/private/repo'), 'path key-value is preserved for dispatch')
  for (const secret of ['DISPATCH_SECRET', 'BEARER_SECRET', 'JSON_SECRET']) {
    assert.equal(redacted.includes(secret), false, `credential ${secret} is redacted`)
  }
  assert.equal(redactCredentialText(redacted), redacted, 'credential redaction is idempotent')
  assert.ok(
    redactSensitiveText(body).includes('路径已脱敏'),
    'full redaction still removes paths for person-facing surfaces',
  )
})

test('sendHandoff appends NO_REPLY_HINT idempotently only to plugin handoffs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-cli-hint-'))
  const bodies: string[] = []
  const { execFile, calls } = fakeExec((_file, args) => {
    const index = args.indexOf('--body-file')
    if (index >= 0) bodies.push(readFileSync(args[index + 1] ?? '', 'utf8'))
    const textIndex = args.indexOf('--text')
    if (textIndex >= 0) bodies.push(args[textIndex + 1] ?? '')
    return ok(JSON.stringify({ ok: true, result: { chatId: 'chat-pm' } }))
  })
  const cli = createOrcaCli({ execFile, tmpDir: root })
  try {
    await cli.sendHandoff({ bot: 'PM', chat: 'chat-pm', subject: 's', body: '普通正文', type: 'handoff' })
    assert.equal(bodies[0], `普通正文\n\n${NO_REPLY_HINT}`)

    await cli.sendHandoff({ bot: 'PM', chat: 'chat-pm', subject: 's', body: `已有\n\n${NO_REPLY_HINT}` })
    assert.equal(bodies[1], `已有\n\n${NO_REPLY_HINT}`, 'canonical hint is never duplicated')

    const dispatchBody = `做调研\n\n${buildReturnCommandHint('orca_session_id:CHAT-ROOT')}`
    await cli.sendHandoff({ bot: 'PM', chat: 'chat-pm', subject: 's', body: dispatchBody })
    assert.equal(bodies[2], dispatchBody, 'equivalent dispatch guidance is left untouched')
    assert.ok(hasNoReplyHint(dispatchBody))
    assert.equal(withNoReplyHint(withNoReplyHint('正文')), withNoReplyHint('正文'))

    const sent = await cli.agentSend('chat-pm', '普通 Bot 间消息')
    assert.equal(sent.ok, true)
    assert.equal(
      calls.every((call) =>
        call.args.every((arg) => !arg.includes('请勿对本来信') && !arg.includes(NO_REPLY_HINT)),
      ),
      true,
      'ordinary bot-to-bot mail never gets the plugin no-reply hint',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('R4 E botListChecked validates strict bots array rows', async () => {
  const valid = createOrcaCli({
    execFile: fakeExec(() =>
      ok(JSON.stringify({ ok: true, result: { bots: [{ id: 'bot-orch', name: 'Orch' }] } })),
    ).execFile,
    orcaCli: '/opt/orca',
  })
  const validResult = await valid.botListChecked?.()
  assert.equal(validResult?.ok, true)
  assert.deepEqual(validResult?.ok ? validResult.bots.map((bot) => bot.id) : [], ['bot-orch'])
  const empty = createOrcaCli({
    execFile: fakeExec(() => ok(JSON.stringify({ ok: true, result: { bots: [] } }))).execFile,
    orcaCli: '/opt/orca',
  })
  assert.equal((await empty.botListChecked?.())?.ok, true)
  for (const malformed of (
    [
      {},
      { bots: null },
      { bots: [null] },
      { bots: [{ id: 'orch' }] },
      { bots: [{ id: '   ', name: 'Orch' }] },
      { bots: [{ id: 'orch', name: 123 }] },
    ] as unknown[]
  )) {
    const cli = createOrcaCli({
      execFile: fakeExec(() => ok(JSON.stringify({ ok: true, result: malformed }))).execFile,
      orcaCli: '/opt/orca',
    })
    const result = await cli.botListChecked?.()
    assert.equal(result?.ok, false, `malformed bot list ${JSON.stringify(malformed)} must fail closed`)
  }
})

test('#70 botChatsChecked distinguishes a failed query from a genuinely empty chat list', async () => {
  const failed = createOrcaCli({
    execFile: fakeExec(() => fail('boom')).execFile,
    orcaCli: '/opt/orca',
  })
  const empty = createOrcaCli({
    execFile: fakeExec(() => ok(JSON.stringify({ ok: true, result: { chats: [] } }))).execFile,
    orcaCli: '/opt/orca',
  })
  assert.equal((await failed.botChatsChecked?.('b1'))?.ok, false)
  const emptyResult = await empty.botChatsChecked?.('b1')
  assert.equal(emptyResult?.ok, true)
  assert.deepEqual(emptyResult?.ok ? emptyResult.chats : null, [])
  for (const malformed of [[null], [{}], [{ id: '   ' }], [{ id: 123 }]]) {
    const cli = createOrcaCli({
      execFile: fakeExec(() => ok(JSON.stringify({ ok: true, result: { chats: malformed } }))).execFile,
      orcaCli: '/opt/orca',
    })
    const checked = await cli.botChatsChecked?.('b1')
    assert.equal(checked?.ok, false, `malformed chats ${JSON.stringify(malformed)} must be query_failed`)
    assert.deepEqual(await cli.botChats('b1'), [])
  }
})

test('R2 P2-1: unquoted credential values stop at Chinese punctuation and keep trailing prose/numbers', () => {
  for (const redact of [redactSensitiveText, redactCredentialText]) {
    assert.equal(redact('token=DEMO。已验证完成'), 'token=[已脱敏]。已验证完成')
    assert.equal(
      redact('https://example.org/path?x=1&token=DEMO，已完成 42 项'),
      'https://example.org/path?x=1&token=[已脱敏]，已完成 42 项',
    )
    assert.equal(
      redact('authorization=Basic DEMO，已完成 42 项'),
      'authorization=[已脱敏]，已完成 42 项',
    )
    assert.equal(
      redact(`Authorization: Bearer DEMO，已完成 42 项`),
      'Authorization: [已脱敏]，已完成 42 项',
    )
  }
})

test('R2 P1-3/P1-4: ordinary read keeps rows from a Markdown-titled table while checked rejects malformed shapes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-flow-bindings-r2-'))
  try {
    const path = join(root, 'session-bindings.md')
    writeFileSync(
      path,
      [
        '# 绑定表',
        '',
        '| session_id | status | target_chat_id |',
        '| --- | --- | --- |',
        '| chat-root | active | chat-pm |',
        '',
      ].join('\n'),
      'utf8',
    )
    const cli = createOrcaCli({ execFile: fakeExec(() => ok('')).execFile })
    const rows = await cli.readBindings(path)
    assert.equal(rows.length, 1, 'ordinary read stays tolerant of a Markdown heading')
    assert.equal(rows[0]?.sessionId, 'chat-root')
    const checked = await cli.readBindingsChecked?.(path)
    assert.equal(checked?.ok, false, 'checked refuses the titled file as untrusted')
    assert.equal(checked?.rows[0]?.sessionId, 'chat-root', 'checked still returns the partial rows for diagnostics')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('R3 P1-2: checked binding parse rejects EOF-truncated header and a second misaligned table', () => {
  const headerOnly = parseBindingTableResult('| session_id | status |')
  assert.equal(headerOnly.ok, false, 'EOF while still expecting the separator is untrusted')
  assert.equal(headerOnly.rows.length, 0)
  const secondTable = parseBindingTableResult(
    [
      '| session_id | status |',
      '| --- | --- |',
      '| chat-a | active |',
      '| status | session_id |',
      '| --- | --- |',
      '| active | chat-root |',
    ].join('\n'),
  )
  assert.equal(secondTable.ok, false, 'a second table/header in the data region is untrusted')
  assert.equal(parseBindingTable('| session_id | status |').length, 0, 'ordinary read stays tolerant')
})

test('R2 P1-4: checked binding parse rejects truncated rows, wrong-width rows, duplicate columns and missing separator', () => {
  const truncated = parseBindingTableResult(
    '| session_id | status |\n| --- | --- |\n| chat-ro',
  )
  assert.equal(truncated.ok, false)
  const misaligned = parseBindingTableResult(
    '| session_id | status |\n| --- | --- |\n| active | chat-root | extra |',
  )
  assert.equal(misaligned.ok, false)
  const duplicate = parseBindingTableResult(
    '| session_id | session |\n| --- | --- |\n| chat-a | chat-b |',
  )
  assert.equal(duplicate.ok, false)
  const missingSeparator = parseBindingTableResult(
    '| session_id | status |\n| chat-a | active |',
  )
  assert.equal(missingSeparator.ok, false)
  assert.equal(parseBindingTable('| session_id | status |\n| --- | --- |\n| chat-ro').length, 1, 'ordinary parse stays tolerant')
})

test('R2 P1-2: chatIdOf rejects routing placeholders and request-show full receipt can expose a real chat id', async () => {
  assert.equal(chatIdOf({ chat: 'new' }), '')
  assert.equal(chatIdOf({ chatId: 'orca_session_id:new' }), '')
  assert.equal(chatIdOf({ chatId: 'orca_session_id:chat:new' }), '')
  assert.equal(chatIdOf({ chatId: 'chat-real' }), 'chat-real')
  const { execFile, calls } = fakeExec((_file, args) => {
    if (args[0] === 'orchestration' && args[1] === 'request-show') {
      return ok(
        JSON.stringify({
          ok: true,
          result: { requestId: 'req-1', state: 'completed', interpretation: 'done', result: { chatId: 'chat-real' } },
        }),
      )
    }
    return fail('unexpected')
  })
  const cli = createOrcaCli({ execFile })
  const shown = await cli.orchestrationRequestShow('req-1')
  assert.equal(shown.chatId, 'chat-real')
  assert.ok(calls[0]?.args.includes('--full'))
})


test('R3 P1-1: request-show exposes a chat id only for the exact completed request', async () => {
  const reply = (payload: Record<string, unknown>) =>
    fakeExec((_file, args) => {
      if (args[0] === 'orchestration' && args[1] === 'request-show') {
        return ok(JSON.stringify({ ok: true, result: payload }))
      }
      return fail('unexpected')
    })
  const completed = reply({
    requestId: 'req-123',
    state: 'completed',
    interpretation: 'done',
    receipt: { chatId: 'chat-real' },
  })
  const shownCompleted = await createOrcaCli({ execFile: completed.execFile }).orchestrationRequestShow('req-123')
  assert.equal(shownCompleted.chatId, 'chat-real')
  const pending = reply({
    requestId: 'req-123',
    state: 'pending',
    interpretation: 'working',
    receipt: { chatId: 'chat-pending' },
  })
  const shownPending = await createOrcaCli({ execFile: pending.execFile }).orchestrationRequestShow('req-123')
  assert.equal(shownPending.chatId, undefined, 'a pending receipt never names a real chat')
  const wrongId = reply({
    requestId: 'req-other',
    state: 'completed',
    interpretation: 'done',
    receipt: { chatId: 'chat-other' },
  })
  const shownWrong = await createOrcaCli({ execFile: wrongId.execFile }).orchestrationRequestShow('req-123')
  assert.equal(shownWrong.chatId, undefined, 'a different request id is not this receipt')
})
