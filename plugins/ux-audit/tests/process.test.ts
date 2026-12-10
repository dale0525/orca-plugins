/**
 * The child-process layer: `windowsHide` on every call, the `cmd.exe` wrapper for batch files,
 * and a process-tree kill that actually reaps `adb logcat` on both platforms.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createProcessTools,
  planInvocation,
  validateDeviceId,
  type ChildLike,
  type ExecFileImpl,
} from '../src/core/process.ts'

type ExecCall = { file: string; args: readonly string[]; options: Record<string, unknown> }

const COMSPEC_ENV = { COMSPEC: 'C:\\Windows\\system32\\cmd.exe' }

function recordingExec(result: { stdout?: Buffer; stderr?: string } = {}): { calls: ExecCall[]; execFile: ExecFileImpl } {
  const calls: ExecCall[] = []
  return {
    calls,
    execFile: async (file, args, options) => {
      calls.push({ file, args, options })
      return { stdout: result.stdout ?? Buffer.from(''), stderr: result.stderr ?? '' }
    },
  }
}

function fakeChild(
  pid = 4_242,
  state: { exitCode?: number | null; signalCode?: NodeJS.Signals | null } = {},
): ChildLike & { signals: (NodeJS.Signals | number | undefined)[]; destroyed: string[] } {
  const signals: (NodeJS.Signals | number | undefined)[] = []
  const destroyed: string[] = []
  return {
    pid,
    ...state,
    signals,
    destroyed,
    kill(signal) {
      signals.push(signal)
      return true
    },
    once() {
      return undefined
    },
    removeListener() {
      return undefined
    },
    stdout: { destroy: () => destroyed.push('stdout'), on: () => undefined },
    stderr: { destroy: () => destroyed.push('stderr'), on: () => undefined },
    on() {
      return undefined
    },
  }
}

/**
 * Whether every `& | < > ^ ( )` in a command line sits inside a double-quoted segment.
 *
 * That is the whole safety property of the wrapper: cmd.exe reads those characters literally
 * between quotes and as command syntax outside them.
 */
function metacharactersAreQuoted(line: string): boolean {
  let quoted = false
  for (const character of line) {
    if (character === '"') quoted = !quoted
    else if (!quoted && /[&|<>^()]/u.test(character)) return false
  }
  return true
}

test('every command runs hidden so Windows shows no console window', async () => {
  const { calls, execFile } = recordingExec()
  const tools = createProcessTools({ platform: 'darwin', env: {}, execFile })
  await tools.run('adb', ['devices'], { timeoutMs: 1_000 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.file, 'adb')
  assert.deepEqual(calls[0]?.args, ['devices'])
  assert.equal(calls[0]?.options.windowsHide, true)
  assert.equal(calls[0]?.options.timeout, 1_000)
})

test('a .cmd shim is wrapped in COMSPEC /d /s /c and keeps the arguments', () => {
  const plan = planInvocation('C:\\Program Files\\platform-tools\\adb.cmd', ['devices', '-l'], {
    platform: 'win32',
    env: COMSPEC_ENV,
  })
  assert.equal(plan.viaCmd, true)
  assert.equal(plan.command, 'C:\\Windows\\system32\\cmd.exe')
  // cmd.exe /d /s /c strips the first and the last quote it is given, so the batch line carries
  // one wrapper pair around the already-quoted arguments. Without it the closing quote of the
  // executable path would be eaten and the path would split.
  assert.deepEqual(plan.args, [
    '/d',
    '/s',
    '/c',
    '""C:\\Program Files\\platform-tools\\adb.cmd" devices -l"',
  ])
})

test('a .bat shim falls back to cmd.exe when COMSPEC is missing', () => {
  const plan = planInvocation('adb.bat', ['devices'], { platform: 'win32', env: {} })
  assert.equal(plan.command, 'cmd.exe')
  assert.equal(plan.viaCmd, true)
})

test('an .exe is executed directly with no shell', async () => {
  const { calls, execFile } = recordingExec()
  const tools = createProcessTools({ platform: 'win32', env: {}, execFile })
  await tools.run('C:\\sdk\\platform-tools\\adb.exe', ['devices'])
  assert.equal(calls[0]?.file, 'C:\\sdk\\platform-tools\\adb.exe')
  assert.deepEqual(calls[0]?.args, ['devices'])
  assert.equal(calls[0]?.options.windowsHide, true)
  assert.equal(calls[0]?.options.windowsVerbatimArguments, undefined, 'a direct exec needs no verbatim line')
})

test('a batch target on POSIX is not wrapped', () => {
  const plan = planInvocation('/opt/tools/adb.cmd', ['devices'], { platform: 'darwin', env: {} })
  assert.equal(plan.viaCmd, false)
  assert.equal(plan.command, '/opt/tools/adb.cmd')
})

test('cmd.exe is handed the batch line verbatim, never re-quoted by Node', async () => {
  const { calls, execFile } = recordingExec()
  const tools = createProcessTools({ platform: 'win32', env: COMSPEC_ENV, execFile })
  await tools.run('C:\\Program Files\\Android\\adb.cmd', ['devices'])
  assert.equal(calls[0]?.file, 'C:\\Windows\\system32\\cmd.exe')
  assert.equal(calls[0]?.options.windowsVerbatimArguments, true)

  const spawnCalls: { file: string; args: readonly string[]; options: Record<string, unknown> }[] = []
  const spawning = createProcessTools({
    platform: 'win32',
    env: COMSPEC_ENV,
    spawn: (file, args, options) => {
      spawnCalls.push({ file, args, options: options as Record<string, unknown> })
      return fakeChild()
    },
  })
  spawning.spawn('C:\\Program Files\\Android\\adb.cmd', ['-s', 'emulator-5554', 'logcat'])
  assert.equal(spawnCalls[0]?.options.windowsVerbatimArguments, true)
  assert.equal(spawnCalls[0]?.options.windowsHide, true)
})

test('a value cmd.exe cannot express is refused instead of guessed at', () => {
  const info = { platform: 'win32' as const, env: COMSPEC_ENV }
  // A double quote closes the quoted argument (cmd.exe has no `\"` escape), `%` is expanded even
  // inside quotes, `!` is expanded under delayed expansion, and CR/LF/NUL end the command line.
  const payloads = ['foo"&calc.exe&"', '%COMSPEC%', '!VAR!', 'line\nwhoami', 'line\rwhoami', 'nul\u0000byte']
  for (const payload of payloads) {
    assert.throws(
      () => planInvocation('C:\\tools\\adb.cmd', [payload], info),
      /cmd\.exe cannot escape safely/u,
      `payload ${JSON.stringify(payload)} must be refused`,
    )
  }
  assert.throws(
    () => planInvocation('C:\\to%ols\\adb.cmd', [], info),
    /cmd\.exe cannot escape safely/u,
    'the command path is refused too',
  )
})

test('a shell metacharacter in an argument stays literal inside the quotes', () => {
  const plan = planInvocation('C:\\tools\\adb.cmd', ['a&b|c>d<e^f(g)h'], { platform: 'win32', env: COMSPEC_ENV })
  const line = plan.args[3] ?? ''
  assert.ok(line.startsWith('"') && line.endsWith('"'), line)
  // cmd.exe /d /s /c strips the wrapper pair before it parses, so the inner line is what has to
  // keep every metacharacter between quotes.
  const batchLine = line.slice(1, -1)
  assert.equal(batchLine, 'C:\\tools\\adb.cmd "a&b|c>d<e^f(g)h"')
  assert.ok(metacharactersAreQuoted(batchLine), `no metacharacter may sit outside quotes: ${batchLine}`)
})

test('a path with spaces survives the wrapper as one argument', () => {
  const plan = planInvocation('C:\\Program Files\\Android\\adb.cmd', ['shell', 'input text', 'hello world'], {
    platform: 'win32',
    env: COMSPEC_ENV,
  })
  const line = plan.args[3] ?? ''
  assert.equal(line, '""C:\\Program Files\\Android\\adb.cmd" shell "input text" "hello world""')
  assert.ok(metacharactersAreQuoted(line.slice(1, -1)))
})

test('an Android device serial is validated before it can become an adb option', () => {
  assert.equal(validateDeviceId('emulator-5554'), 'emulator-5554')
  assert.equal(validateDeviceId('R58M12ABCDE'), 'R58M12ABCDE')
  assert.equal(validateDeviceId('192.168.0.2:5555'), '192.168.0.2:5555')
  for (const bad of ['-s', '-P', 'a b', 'x&y', '', 'a'.repeat(129)]) {
    assert.throws(() => validateDeviceId(bad), /invalid shape/u, `"${bad}" must be refused`)
  }
})

test('killing a tree on Windows uses taskkill /PID <pid> /T /F', async () => {
  const { calls, execFile } = recordingExec()
  const tools = createProcessTools({ platform: 'win32', env: {}, execFile })
  const child = fakeChild(7_001)
  await tools.killTree(child)
  const taskkill = calls.find((call) => call.file === 'taskkill')
  assert.ok(taskkill, 'taskkill was invoked')
  assert.deepEqual(taskkill?.args, ['/PID', '7001', '/T', '/F'])
  assert.equal(taskkill?.options.windowsHide, true)
  assert.deepEqual(child.signals, [undefined], 'the direct kill is only a fallback')
  assert.deepEqual(child.destroyed, ['stdout', 'stderr'], 'the pipes are released')
})

test('killing a tree on POSIX escalates SIGTERM to SIGKILL', async () => {
  const tools = createProcessTools({ platform: 'darwin', env: {}, killGraceMs: 10 })
  const child = fakeChild(11)
  await tools.killTree(child)
  assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL'])
})

test('an already exited child is reaped without waiting out the grace period', async () => {
  const tools = createProcessTools({ platform: 'darwin', env: {}, killGraceMs: 5_000 })
  const child = fakeChild(12, { exitCode: 0 })
  const started = Date.now()
  await tools.killTree(child)
  assert.ok(Date.now() - started < 1_000, 'no 5s grace period is burned on a child that is already gone')
  assert.deepEqual(child.signals, [], 'nothing is signalled')
  assert.deepEqual(child.destroyed, ['stdout', 'stderr'], 'the pipes are still released')

  const signalled = fakeChild(13, { signalCode: 'SIGKILL' })
  const windowsCalls: ExecCall[] = []
  const windows = createProcessTools({
    platform: 'win32',
    env: {},
    execFile: async (file, args, options) => {
      windowsCalls.push({ file, args, options })
      return { stdout: Buffer.from(''), stderr: '' }
    },
  })
  await windows.killTree(signalled)
  assert.deepEqual(windowsCalls, [], 'taskkill is pointless for a dead child')
})

test('spawned children are hidden too', () => {
  const spawnCalls: { file: string; args: readonly string[]; options: Record<string, unknown> }[] = []
  const tools = createProcessTools({
    platform: 'win32',
    env: {},
    spawn: (file, args, options) => {
      spawnCalls.push({ file, args, options: options as Record<string, unknown> })
      return fakeChild()
    },
  })
  tools.spawn('adb', ['-s', 'emulator-5554', 'logcat', '-T', '1'])
  assert.equal(spawnCalls[0]?.options.windowsHide, true)
  assert.deepEqual(spawnCalls[0]?.args, ['-s', 'emulator-5554', 'logcat', '-T', '1'])
})
