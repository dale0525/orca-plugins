import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AGENT_CLI_CATALOG } from '../src/agent-clis.ts'
import {
  commandArgsFor,
  createAgentCliManager,
  createSpawnProcess,
  detectPackageManagerFromPath,
  findAgentCliEntry,
  manualCommandFor,
  managerFile,
  managerOrderFor,
  parseVersionText,
  probeAgentCli,
  probePackageManagers,
  resolveAgentCliCommand,
  resolvePackageName,
  selectPackageManager,
  toolchainEnv,
  TOOLCHAIN_ENV_KEYS,
  type SpawnHooks,
  type SpawnProcess,
  type SpawnProcessFn,
} from '../src/agent-clis.ts'
import { planSpawn, type ExecFileFn, type ExecFileResult } from '../src/orca-cli.ts'

/* ------------------------------------------------------------------ catalog contract */

test('the static catalog covers Orca-managed agents and the external pi CLI', () => {
  const ids = AGENT_CLI_CATALOG.map((entry) => entry.id)
  for (const expected of [
    'claude',
    'codex',
    'grok',
    'opencode',
    'omp',
    'copilot',
    'kimi',
    'cursor',
    'aug',
    'kilo',
    'qwen-code',
    'codebuddy',
    'antigravity',
    'dsh',
    'pi',
  ]) {
    assert.ok(ids.includes(expected), `catalog is missing ${expected}`)
  }
  const pi = findAgentCliEntry('pi')
  assert.equal(pi?.source, 'external')
  assert.equal(pi?.packageName, '@earendil-works/pi-coding-agent')
  const claude = findAgentCliEntry('claude')
  assert.equal(claude?.source, 'orca')
  assert.equal(claude?.packageName, '@anthropic-ai/claude-code')
})

test('every static command template is shell-free and never uses sudo or personal paths', () => {
  for (const entry of AGENT_CLI_CATALOG) {
    assert.doesNotMatch(entry.manualCommand, /sudo|\/Users\/|\/home\/[a-z]/i, `${entry.id} manual command must stay generic`)
    for (const manager of ['npm', 'pnpm', 'yarn', 'brew', 'mise', 'winget'] as const) {
      const args = commandArgsFor(entry, manager, 'install')
      if (!args) continue
      for (const arg of args) {
        assert.doesNotMatch(arg, /[;&|`$<>]/, `${entry.id} ${manager} arg must not be a shell fragment: ${arg}`)
        assert.notEqual(arg, 'sudo')
      }
    }
  }
})

/* ------------------------------------------------------------------ manager selection & command plan */

test('manager order and executable names are platform-specific', () => {
  assert.deepEqual(managerOrderFor('darwin'), ['npm', 'pnpm', 'yarn', 'brew', 'mise', 'winget'])
  assert.deepEqual(managerOrderFor('win32'), ['npm', 'pnpm', 'yarn', 'winget', 'mise', 'brew'])
  assert.equal(managerFile('npm', 'win32'), 'npm.cmd')
  assert.equal(managerFile('winget', 'win32'), 'winget.exe')
  assert.equal(managerFile('npm', 'darwin'), 'npm')
})

test('commandArgsFor / resolveAgentCliCommand generate immutable whitelist plans', () => {
  const opencode = findAgentCliEntry('opencode')!
  assert.deepEqual(commandArgsFor(opencode, 'npm', 'install'), ['install', '-g', 'opencode-ai@latest'])
  assert.deepEqual(commandArgsFor(opencode, 'pnpm', 'update'), ['add', '-g', 'opencode-ai@latest'])
  assert.deepEqual(commandArgsFor(opencode, 'yarn', 'install'), ['global', 'add', 'opencode-ai@latest'])
  assert.deepEqual(commandArgsFor(opencode, 'mise', 'install'), ['use', '-g', 'npm:opencode-ai@latest'])
  assert.deepEqual(commandArgsFor(opencode, 'brew', 'install'), ['install', 'opencode'])
  assert.deepEqual(commandArgsFor(opencode, 'brew', 'update'), ['upgrade', 'opencode'])
  assert.equal(commandArgsFor(opencode, 'winget', 'install'), null)
  const plan = resolveAgentCliCommand(opencode, 'npm', 'install', 'darwin')!
  assert.equal(plan.display, 'npm install -g opencode-ai@latest')
  assert.equal(plan.file, 'npm')
  assert.deepEqual(plan.args, ['install', '-g', 'opencode-ai@latest'])
  const winPlan = resolveAgentCliCommand(opencode, 'npm', 'install', 'win32')!
  assert.equal(winPlan.file, 'npm.cmd')
})

test('selectPackageManager picks the first available manager with a static template', () => {
  const opencode = findAgentCliEntry('opencode')!
  const managers = [
    { id: 'npm' as const, available: false },
    { id: 'pnpm' as const, available: true },
    { id: 'yarn' as const, available: true },
    { id: 'brew' as const, available: true },
    { id: 'mise' as const, available: false },
    { id: 'winget' as const, available: false },
  ]
  assert.equal(selectPackageManager(opencode, managers, 'darwin'), 'pnpm')
  const cursor = findAgentCliEntry('cursor')!
  assert.equal(selectPackageManager(cursor, managers, 'darwin'), null, 'cursor has no whitelisted package-manager template')
})

test('toolchainEnv keeps only whitelisted variables and appends common bin dirs', () => {
  const env = toolchainEnv({ PATH: '/usr/bin', HOME: '/home/tester', SECRET_TOKEN: 'nope', NPM_CONFIG_PREFIX: '/x' }, '/home/tester', 'linux')
  assert.equal(env.SECRET_TOKEN, undefined)
  assert.equal(env.NPM_CONFIG_PREFIX, '/x')
  assert.ok((env.PATH ?? '').startsWith('/usr/bin:'))
  assert.ok((env.PATH ?? '').includes('/home/tester/.local/bin'))
  assert.equal(TOOLCHAIN_ENV_KEYS.includes('SECRET_TOKEN'), false)
})

/* ------------------------------------------------------------------ probes with fake ExecFileFn */

function fakeExec(handler: (file: string, args: string[]) => Partial<ExecFileResult>): { calls: { file: string; args: string[] }[]; execFile: ExecFileFn } {
  const calls: { file: string; args: string[] }[] = []
  const execFile: ExecFileFn = async (file, args) => {
    calls.push({ file, args: [...args] })
    const result = handler(file, args)
    return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', code: result.code ?? 0, ...(result.timedOut ? { timedOut: true } : {}) }
  }
  return { calls, execFile }
}

test('probePackageManagers detects installed managers and parses versions', async () => {
  const { execFile } = fakeExec((file) => {
    if (file === 'npm') return { stdout: '11.19.1\n' }
    if (file === 'brew') return { stdout: 'Homebrew 4.6.0\n' }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const managers = await probePackageManagers({ execFile, platform: 'darwin', env: { PATH: '/usr/bin' }, home: '/home/tester', exists: () => false })
  const available = managers.filter((manager) => manager.available).map((manager) => manager.id)
  assert.deepEqual(available, ['npm', 'brew'])
  assert.equal(managers.find((manager) => manager.id === 'npm')?.version, '11.19.1')
  assert.equal(parseVersionText('v1.8.0'), '1.8.0')
})

test('probeAgentCli falls back to catalog common paths and reports the version', async () => {
  const { execFile, calls } = fakeExec((file) => {
    if (file.endsWith('/.pi/agent/bin/pi')) return { stdout: '1.8.0\n' }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const pi = findAgentCliEntry('pi')!
  const result = await probeAgentCli(pi, {
    execFile,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: (path) => path.endsWith('/.pi/agent/bin/pi'),
  })
  assert.equal(result.installed, true)
  assert.equal(result.version, '1.8.0')
  assert.ok(calls.some((call) => call.file.endsWith('/.pi/agent/bin/pi')))
})

/* ------------------------------------------------------------------ streaming manager + cancel */

type FakeProcess = SpawnProcess & {
  file: string
  args: string[]
  killed: string[]
  emit: (stream: 'stdout' | 'stderr', text: string) => void
  exit: (code: number | null) => void
}

function fakeSpawnFactory(autoExitOnKill = true): { spawns: FakeProcess[]; spawn: SpawnProcessFn } {
  const spawns: FakeProcess[] = []
  const spawn: SpawnProcessFn = (file, args) => {
    const dataCbs: ((chunk: { stream: 'stdout' | 'stderr'; text: string }) => void)[] = []
    const exitCbs: ((code: number | null, signal: NodeJS.Signals | null) => void)[] = []
    const proc: FakeProcess = {
      file,
      args: [...args],
      killed: [],
      onData(callback) {
        dataCbs.push(callback)
      },
      onExit(callback) {
        exitCbs.push(callback)
      },
      kill(signal) {
        proc.killed.push(signal ?? 'SIGTERM')
        if (autoExitOnKill) for (const callback of exitCbs) callback(null, (signal ?? 'SIGTERM') as NodeJS.Signals)
      },
      emit(stream, text) {
        for (const callback of dataCbs) callback({ stream, text })
      },
      exit(code) {
        for (const callback of exitCbs) callback(code, null)
      },
    }
    spawns.push(proc)
    return proc
  }
  return { spawns, spawn }
}

test('manager.list marks installed/missing, version, source and command plan', async () => {
  const { execFile } = fakeExec((file, args) => {
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0' }
    if (args[0] === '--version' && file === 'pi') return { stdout: '1.8.0' }
    if (args[0] === '--version' && file === 'claude') return { stdout: '1.2.0' }
    if (file === 'which' && args[0] === 'pi') {
      return { stdout: '/home/tester/.local/lib/node_modules/@earendil-works/pi-coding-agent/bin/pi' }
    }
    if (file === 'which' && args[0] === 'claude') {
      return { stdout: '/opt/homebrew/Cellar/claude-code/1.2.0/bin/claude' }
    }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const manager = createAgentCliManager({
    execFile,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    listOrcaInstalled: async () => [{ id: 'pi', name: 'Pi' }, { id: 'claude', name: 'Claude Code' }],
  })
  const listed = await manager.list()
  const pi = listed.items.find((item) => item.id === 'pi')!
  assert.equal(pi.installed, true)
  assert.equal(pi.orcaRecognized, true)
  assert.equal(pi.version, '1.8.0')
  assert.equal(pi.source, 'external')
  assert.equal(pi.action, 'update')
  assert.equal(pi.commandPlan?.display, 'npm install -g @earendil-works/pi-coding-agent@latest')
  const opencode = listed.items.find((item) => item.id === 'opencode')!
  assert.equal(opencode.installed, false)
  assert.equal(opencode.action, 'install')
  assert.equal(opencode.commandPlan?.display, 'npm install -g opencode-ai@latest')
  assert.equal(listed.managers.find((entry) => entry.id === 'npm')?.available, true)
})

test('runAgentCliAction refuses unknown CLI ids and ignores caller-supplied extra fields', async () => {
  const { execFile } = fakeExec((file, args) => {
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0' }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const { spawns, spawn } = fakeSpawnFactory()
  const manager = createAgentCliManager({
    execFile,
    spawn,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    listOrcaInstalled: async () => [],
  })
  const unknown = await manager.run({ cliId: 'not-a-cli' })
  assert.equal(unknown.ok, false)
  assert.equal(spawns.length, 0)

  const running = manager.run({
    cliId: 'pi',
    action: 'install',
    // Extra fields a tampered client might send must never reach the spawn.
    ...({ args: ['; rm -rf /'], command: 'sh -c evil', manager: 'evil' } as object),
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(spawns.length, 1)
  assert.equal(spawns[0]?.file, 'npm')
  assert.deepEqual(spawns[0]?.args, ['install', '-g', '@earendil-works/pi-coding-agent@latest'])
  spawns[0]!.exit(0)
  await running
})

test('runAgentCliAction streams stdout/stderr tail and reports exit code + Chinese failure', async () => {
  const { execFile } = fakeExec((file, args) => {
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0' }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const { spawns, spawn } = fakeSpawnFactory()
  const manager = createAgentCliManager({
    execFile,
    spawn,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    listOrcaInstalled: async () => [],
  })
  const progress: { phase: string; line?: string; tail: string[] }[] = []
  const running = manager.run({
    cliId: 'pi',
    action: 'install',
    onProgress: (event) => progress.push({ phase: event.phase, line: event.line, tail: event.tail }),
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const child = spawns[0]!
  child.emit('stdout', 'npm WARN notice\n')
  child.emit('stderr', 'npm ERR! code EACCES\nsecond line\n')
  child.exit(1)
  const result = await running
  assert.equal(result.ok, false)
  assert.equal(result.exitCode, 1)
  assert.equal(result.message, '安装失败（退出码 1）')
  assert.deepEqual(result.tail, ['npm WARN notice', 'npm ERR! code EACCES', 'second line'])
  assert.ok(progress.some((event) => event.phase === 'output' && event.line === 'npm ERR! code EACCES'))
  assert.equal(progress.at(-1)?.phase, 'error')
})

test('cancel kills the child, resolves cancelled and restores an actionable state', async () => {
  const { execFile } = fakeExec((file, args) => {
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0' }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const { spawns, spawn } = fakeSpawnFactory()
  const manager = createAgentCliManager({
    execFile,
    spawn,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    listOrcaInstalled: async () => [],
  })
  const running = manager.run({ cliId: 'pi', action: 'install' })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(spawns.length, 1)
  const cancelled = manager.cancel({ cliId: 'pi' })
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.message, '已取消执行')
  const result = await running
  assert.equal(result.ok, false)
  assert.equal(result.cancelled, true)
  assert.equal(result.message, '已取消执行')
  assert.deepEqual(spawns[0]?.killed, ['SIGTERM'])
})

test('no package manager returns a manual-command hint without spawning anything', async () => {
  const { execFile } = fakeExec(() => ({ stderr: 'spawn ENOENT', code: 1 }))
  const { spawns, spawn } = fakeSpawnFactory()
  const manager = createAgentCliManager({
    execFile,
    spawn,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    listOrcaInstalled: async () => [],
  })
  const result = await manager.run({ cliId: 'pi', action: 'install' })
  assert.equal(result.ok, false)
  assert.equal(result.command, null)
  assert.equal(spawns.length, 0)
  assert.match(result.message, /未检测到可用的包管理器/)
  assert.match(result.message, /npm install -g @earendil-works\/pi-coding-agent@latest/)
})

test('install success but Orca not recognising the CLI returns a reopen/PATH hint', async () => {
  let installed = false
  const { execFile } = fakeExec((file, args) => {
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0' }
    if (args[0] === '--version' && file === 'pi' && installed) return { stdout: '1.8.0' }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const { spawns, spawn } = fakeSpawnFactory()
  const manager = createAgentCliManager({
    execFile,
    spawn,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    listOrcaInstalled: async () => [],
  })
  const running = manager.run({ cliId: 'pi', action: 'install' })
  await new Promise((resolve) => setTimeout(resolve, 0))
  installed = true
  spawns[0]!.exit(0)
  const result = await running
  assert.equal(result.ok, true)
  assert.equal(result.installed, true)
  assert.equal(result.orcaRecognized, false)
  assert.equal(result.needsOrcaRestart, true)
  assert.match(result.message, /重开 Orca|检查 PATH/)
})

test('planSpawn keeps Windows batch shims escaped and rejects control characters', () => {
  const plan = planSpawn('npm.cmd', ['install', '-g', 'opencode-ai@latest'], {
    platform: 'win32',
    exists: () => false,
    env: { SystemRoot: 'C:\\Windows' },
  })
  assert.equal(plan.ok, true)
  if (!plan.ok) return
  assert.match(plan.file, /cmd\.exe$/i)
  assert.equal(plan.windowsVerbatimArguments, true)
  assert.ok(plan.args.includes('/d'))
  assert.ok(plan.args.includes('/s'))
  assert.ok(plan.args.includes('/c'))
  const rejected = planSpawn('npm.cmd', ['install', '-g', 'bad\narg'], {
    platform: 'win32',
    exists: () => false,
    env: { SystemRoot: 'C:\\Windows' },
  })
  assert.equal(rejected.ok, false)
  const percent = planSpawn('npm.cmd', ['install', '-g', '%PATH%'], {
    platform: 'win32',
    exists: () => false,
    env: { SystemRoot: 'C:\\Windows' },
  })
  assert.equal(percent.ok, false)
})

/* ------------------------------------------------------------------ wave 1B follow-up fixes */

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('toolchainEnv merges PATH and Path on Windows without duplicate keys', () => {
  const env = toolchainEnv(
    {
      PATH: 'C:\\Tools\\a;C:\\Shared',
      Path: 'c:\\shared;C:\\Tools\\b',
      SystemRoot: 'C:\\Windows',
    },
    'C:\\Users\\tester',
    'win32',
  )
  assert.equal(env.PATH, undefined)
  const entries = (env.Path ?? '').split(';').map((entry) => entry.toLowerCase())
  assert.ok(entries.includes('c:\\tools\\a'))
  assert.ok(entries.includes('c:\\tools\\b'))
  assert.ok(entries.includes('c:\\shared'))
  assert.equal(entries.filter((entry) => entry === 'c:\\shared').length, 1)
  assert.equal(new Set(entries).size, entries.length)
})

test('createSpawnProcess keeps windowsVerbatimArguments for npm.cmd/pnpm.cmd plans and never plans twice', () => {
  const spawnCalls: {
    file: string
    args: string[]
    options: { windowsVerbatimArguments?: boolean; detached?: boolean }
  }[] = []
  const child = () => ({
    pid: 4242,
    stdout: { setEncoding() {}, on() {} },
    stderr: { setEncoding() {}, on() {} },
    on() {},
    kill() {
      return true
    },
  })
  const hooks: SpawnHooks = {
    spawn: (file, args, options) => {
      spawnCalls.push({ file, args: [...args], options })
      return child()
    },
  }
  for (const manager of ['npm.cmd', 'pnpm.cmd']) {
    const plan = planSpawn(manager, ['install', '-g', 'opencode-ai@latest'], {
      platform: 'win32',
      exists: () => false,
      env: { SystemRoot: 'C:\\Windows' },
    })
    assert.equal(plan.ok, true)
    if (!plan.ok) continue
    const spawnProcess = createSpawnProcess('win32', { SystemRoot: 'C:\\Windows' }, hooks)
    spawnProcess(plan.file, plan.args, {
      env: { Path: 'C:\\Windows' },
      windowsVerbatimArguments: plan.windowsVerbatimArguments,
      planned: true,
    })
    const call = spawnCalls.at(-1)!
    assert.match(call.file, /cmd\.exe$/i)
    assert.ok(call.args.includes('/d') && call.args.includes('/s') && call.args.includes('/c'))
    assert.equal(call.options.windowsVerbatimArguments, true)
  }
  // A direct raw `npm.cmd` call (without `planned`) still goes through planSpawn once.
  const direct = createSpawnProcess('win32', { SystemRoot: 'C:\\Windows' }, hooks)
  direct('npm.cmd', ['--version'], { env: {} })
  const rawCall = spawnCalls.at(-1)!
  assert.match(rawCall.file, /cmd\.exe$/i)
  assert.equal(rawCall.options.windowsVerbatimArguments, true)
})

test('createSpawnProcess detaches POSIX children and kills only their process group', () => {
  const spawnCalls: {
    file: string
    args: string[]
    options: { windowsVerbatimArguments?: boolean; detached?: boolean }
  }[] = []
  const kills: { pid: number; signal?: NodeJS.Signals }[] = []
  let closeCb: ((code: number | null, signal: NodeJS.Signals | null) => void) | null = null
  const spawnProcess = createSpawnProcess('darwin', { PATH: '/usr/bin' }, {
    spawn: (file, args, options) => {
      spawnCalls.push({ file, args: [...args], options })
      return {
        pid: 5151,
        stdout: { setEncoding() {}, on() {} },
        stderr: { setEncoding() {}, on() {} },
        on(event: string, listener: (...args: any[]) => void) {
          if (event === 'close') closeCb = listener as typeof closeCb
        },
        kill() {
          return true
        },
      }
    },
    killProcess: (pid, signal) => {
      kills.push({ pid, signal })
    },
  })
  const proc = spawnProcess('npm', ['install', '-g', 'opencode-ai@latest'], { env: { PATH: '/usr/bin' } })
  assert.equal(spawnCalls[0]?.options.detached, true)
  assert.equal(spawnCalls[0]?.options.windowsVerbatimArguments, undefined)
  proc.kill('SIGTERM')
  assert.deepEqual(kills, [{ pid: -5151, signal: 'SIGTERM' }])
  closeCb?.(0, null)
  // After exit the process group is never touched again.
  proc.kill('SIGKILL')
  assert.equal(kills.length, 1)
})

test('createSpawnProcess terminates the Windows tree with taskkill /PID /T /F', () => {
  const taskkills: number[] = []
  const spawnProcess = createSpawnProcess('win32', { SystemRoot: 'C:\\Windows' }, {
    spawn: () => ({
      pid: 6262,
      stdout: { setEncoding() {}, on() {} },
      stderr: { setEncoding() {}, on() {} },
      on() {},
      kill() {
        return true
      },
    }),
    taskkill: (pid) => taskkills.push(pid),
  })
  const proc = spawnProcess('npm.cmd', ['--version'], { env: {} })
  proc.kill('SIGTERM')
  assert.deepEqual(taskkills, [6262])
})

test('the manager takes a single-active lock synchronously and can cancel during probing', async () => {
  let releaseProbe: (() => void) | null = null
  let probeStarted = false
  const execFile: ExecFileFn = async (file, args) => {
    if (!probeStarted && args[0] === '--version') {
      probeStarted = true
      await new Promise<void>((resolve) => {
        releaseProbe = resolve
      })
    }
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0', stderr: '', code: 0 }
    return { stdout: '', stderr: 'spawn ENOENT', code: 1 }
  }
  const { spawns, spawn } = fakeSpawnFactory()
  const manager = createAgentCliManager({
    execFile,
    spawn,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    listOrcaInstalled: async () => [],
  })
  const first = manager.run({ cliId: 'pi', action: 'install' })
  const second = await manager.run({ cliId: 'pi', action: 'install' })
  assert.equal(second.ok, false)
  assert.match(second.message, /已有 Agent CLI 安装任务正在执行/)
  assert.equal(spawns.length, 0)
  const listed = await manager.list()
  assert.equal(listed.activeRun?.cliId, 'pi')
  assert.equal(listed.activeRun?.runId.startsWith('cli-'), true)
  const cancelled = manager.cancel({})
  assert.equal(cancelled.ok, true)
  releaseProbe!()
  const firstResult = await first
  assert.equal(firstResult.ok, false)
  assert.equal(firstResult.cancelled, true)
  assert.equal(firstResult.message, '已取消执行')
  assert.equal(spawns.length, 0)
  const after = await manager.list()
  assert.equal(after.activeRun, null)
})

test('manager.list exposes the live activeRun tail and blocks a duplicate run', async () => {
  const { execFile } = fakeExec((file, args) => {
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0' }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const { spawns, spawn } = fakeSpawnFactory()
  const manager = createAgentCliManager({
    execFile,
    spawn,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    listOrcaInstalled: async () => [],
  })
  const running = manager.run({ cliId: 'pi', action: 'install' })
  await tick()
  const child = spawns[0]!
  child.emit('stdout', 'fetching package\n')
  const listed = await manager.list()
  assert.equal(listed.activeRun?.cliId, 'pi')
  assert.equal(listed.activeRun?.commandDisplay, 'npm install -g @earendil-works/pi-coding-agent@latest')
  assert.deepEqual(listed.activeRun?.tail, ['fetching package'])
  const duplicate = await manager.run({ cliId: 'pi', action: 'install' })
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.message, /已有 Agent CLI 安装任务正在执行/)
  child.exit(0)
  await running
  assert.equal((await manager.list()).activeRun, null)
})

test('timeout is distinct from cancel, escalates SIGTERM to SIGKILL and keeps the log tail', async () => {
  const { execFile } = fakeExec((file, args) => {
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0' }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const { spawns, spawn } = fakeSpawnFactory(false)
  const manager = createAgentCliManager({
    execFile,
    spawn,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    listOrcaInstalled: async () => [],
    runTimeoutMs: 20,
    killGraceMs: 60,
  })
  const progress: { phase: string; timedOut?: boolean; message?: string }[] = []
  const running = manager.run({
    cliId: 'pi',
    action: 'install',
    onProgress: (event) => progress.push({ phase: event.phase, timedOut: event.timedOut, message: event.message }),
  })
  await tick()
  const child = spawns[0]!
  child.emit('stdout', 'partial output\n')
  await tick(35)
  assert.deepEqual(child.killed, ['SIGTERM'])
  await tick(60)
  assert.deepEqual(child.killed, ['SIGTERM', 'SIGKILL'])
  child.exit(null)
  const result = await running
  assert.equal(result.ok, false)
  assert.equal(result.timedOut, true)
  assert.equal(result.cancelled, undefined)
  assert.match(result.message, /超时/)
  assert.ok(result.tail.includes('partial output'))
  assert.equal(progress.at(-1)?.phase, 'error')
  assert.equal(progress.at(-1)?.timedOut, true)
})

test('a normal exit clears the timeout timer so no stray kill fires later', async () => {
  const { execFile } = fakeExec((file, args) => {
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0' }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const { spawns, spawn } = fakeSpawnFactory(false)
  const manager = createAgentCliManager({
    execFile,
    spawn,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    listOrcaInstalled: async () => [],
    runTimeoutMs: 30,
    killGraceMs: 10,
  })
  const running = manager.run({ cliId: 'pi', action: 'install' })
  await tick()
  const child = spawns[0]!
  child.exit(0)
  await running
  await tick(60)
  assert.deepEqual(child.killed, [])
})

test('CLI output splits on CR/LF progress lines and hard-caps buffer, lines and tail', async () => {
  const { execFile } = fakeExec((file, args) => {
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0' }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const { spawns, spawn } = fakeSpawnFactory()
  const manager = createAgentCliManager({
    execFile,
    spawn,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    listOrcaInstalled: async () => [],
  })
  const outputLines: string[] = []
  const running = manager.run({
    cliId: 'pi',
    action: 'install',
    onProgress: (event) => {
      if (event.phase === 'output' && typeof event.line === 'string') outputLines.push(event.line)
      if (event.phase === 'output') {
        assert.ok(event.tail.length <= 40)
        assert.ok(event.tail.every((line) => line.length <= 500))
      }
    },
  })
  await tick()
  const child = spawns[0]!
  child.emit('stdout', 'x'.repeat(700) + '\rstep 1\rstep 2\n')
  child.emit('stdout', 'y'.repeat(20000) + '\n')
  child.emit('stdout', Array.from({ length: 60 }, (_, index) => `row-${index}`).join('\n') + '\n')
  child.exit(0)
  const result = await running
  assert.ok(outputLines.includes('step 1'))
  assert.ok(outputLines.includes('step 2'))
  assert.ok(outputLines.some((line) => line === 'x'.repeat(500)))
  assert.ok(outputLines.some((line) => line === 'y'.repeat(500)))
  assert.ok(outputLines.every((line) => line.length <= 500))
  assert.ok(result.tail.length <= 40)
  assert.ok(result.tail.every((line) => line.length <= 500))
  assert.equal(result.tail.at(-1), 'row-59')
})


/* ------------------------------------------------------------------ T3 #75 new tools & routing */

test('catalog preserves all 16 baseline tools plus the five new native tools (21 entries)', () => {
  const expectedIds = [
    'claude',
    'codex',
    'grok',
    'opencode',
    'opencode2',
    'omp',
    'copilot',
    'kimi',
    'cursor',
    'aug',
    'kilo',
    'mimo-code',
    'qwen-code',
    'codebuddy',
    'antigravity',
    'dsh',
    'zcode',
    'muse',
    'minimax-code',
    'hermes',
    'pi',
  ]
  assert.equal(AGENT_CLI_CATALOG.length, 21)
  assert.deepEqual(AGENT_CLI_CATALOG.map((entry) => entry.id), expectedIds)
  for (const id of ['zcode', 'muse', 'minimax-code', 'opencode2', 'hermes', 'mimo-code']) {
    assert.ok(findAgentCliEntry(id), `missing catalog entry ${id}`)
  }
  assert.equal(findAgentCliEntry('minimax-code')?.command, 'mcode')
  assert.equal(findAgentCliEntry('opencode2')?.packageName, '@opencode/cli')
  assert.equal(findAgentCliEntry('hermes')?.manualCommand, 'hermes update')
  assert.equal(findAgentCliEntry('mimo-code')?.packageName, '@mimo-ai/cli')
  assert.deepEqual(findAgentCliEntry('dsh')?.fallbackCommands, ['dsh-tui'])
  assert.ok(findAgentCliEntry('grok')?.commonPaths?.includes('.grok/bin/grok'))
  assert.ok(findAgentCliEntry('minimax-code')?.commonPaths?.includes('.minimax-code/bin/mcode'))
})

test('tools without an authoritative public package name never fabricate npm package commands', () => {
  for (const id of ['zcode', 'muse', 'minimax-code']) {
    const entry = findAgentCliEntry(id)!
    assert.equal(entry.packageName, undefined, `${id} must not invent a packageName`)
    assert.doesNotMatch(entry.manualCommand, /npm|pnpm|yarn|brew|mise|winget/i)
    for (const manager of ['npm', 'pnpm', 'yarn', 'brew', 'mise', 'winget'] as const) {
      assert.equal(commandArgsFor(entry, manager, 'install'), null, `${id} must not offer ${manager} install`)
    }
  }
})

test('opencode package name is version-aware: <2 uses opencode-ai and >=2 uses @opencode/cli', () => {
  const opencode = findAgentCliEntry('opencode')!
  assert.equal(resolvePackageName(opencode, '1.18.3'), 'opencode-ai')
  assert.equal(resolvePackageName(opencode, '2.0.0'), '@opencode/cli')
  assert.equal(resolvePackageName(opencode, null), 'opencode-ai')
  assert.deepEqual(commandArgsFor(opencode, 'npm', 'install', { version: '2.1.0' }), [
    'install',
    '-g',
    '@opencode/cli@latest',
  ])
  assert.equal(manualCommandFor(opencode, '2.1.0'), 'npm install -g @opencode/cli@latest')
  assert.equal(manualCommandFor(opencode, '1.9.0'), 'npm install -g opencode-ai')
  const plan = resolveAgentCliCommand(opencode, 'npm', 'update', 'darwin', { version: '2.0.0' })!
  assert.equal(plan.display, 'npm install -g @opencode/cli@latest')
})

test('package manager selection follows the real binary install path so npm cannot shadow brew/native', () => {
  const opencode = findAgentCliEntry('opencode')!
  const managers = [
    { id: 'npm' as const, available: true },
    { id: 'pnpm' as const, available: true },
    { id: 'yarn' as const, available: true },
    { id: 'brew' as const, available: true },
    { id: 'mise' as const, available: true },
    { id: 'winget' as const, available: true },
  ]
  assert.equal(detectPackageManagerFromPath('/opt/homebrew/Cellar/opencode/2.0.0/bin/opencode', 'darwin'), 'brew')
  assert.equal(detectPackageManagerFromPath('/home/tester/.local/share/pnpm/opencode', 'linux'), 'pnpm')
  assert.equal(detectPackageManagerFromPath('/home/tester/.opencode/bin/opencode', 'linux'), 'native')
  assert.equal(
    selectPackageManager(opencode, managers, 'darwin', {
      binaryPath: '/opt/homebrew/Cellar/opencode/2.0.0/bin/opencode',
    }),
    'brew',
  )
  assert.equal(
    selectPackageManager(opencode, managers, 'darwin', { binaryPath: '/home/tester/.opencode/bin/opencode' }),
    null,
    'a native install must not be updated through npm',
  )
  assert.equal(
    selectPackageManager(opencode, managers, 'linux', {
      binaryPath: '/home/tester/.local/share/pnpm/global/opencode',
    }),
    'pnpm',
  )
})

test('probeAgentCli falls back to dsh-tui and resolves the real binary path', async () => {
  const { execFile } = fakeExec((file, args) => {
    if (file === 'dsh-tui' && args[0] === '--version') return { stdout: '0.16.0\n' }
    if (file === 'which' && args[0] === 'dsh-tui') return { stdout: '/opt/homebrew/bin/dsh-tui\n' }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const dsh = findAgentCliEntry('dsh')!
  const result = await probeAgentCli(dsh, {
    execFile,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    realpath: (path) => path.replace('/bin/dsh-tui', '/Cellar/dsh/0.16.0/bin/dsh-tui'),
  })
  assert.equal(result.installed, true)
  assert.equal(result.version, '0.16.0')
  assert.equal(result.path, '/opt/homebrew/Cellar/dsh/0.16.0/bin/dsh-tui')
})

test('manager list renders fast from agent installed, then caches full probes for the TTL', async () => {
  let clock = 1000
  let versionProbes = 0
  const { execFile } = fakeExec((file, args) => {
    if (args[0] === '--version') {
      versionProbes += 1
      if (file === 'npm') return { stdout: '11.0.0' }
      if (file === 'brew') return { stdout: 'Homebrew 4.6.0' }
      if (file === 'opencode') return { stdout: '2.0.0' }
      if (file === 'which' && args[0] === 'opencode') return { stdout: '/opt/homebrew/bin/opencode' }
    }
    if (file === 'which' && args[0] === 'opencode') return { stdout: '/opt/homebrew/bin/opencode' }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const manager = createAgentCliManager({
    execFile,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    now: () => clock,
    probeTtlMs: 60_000,
    listOrcaInstalled: async () => [{ id: 'claude', name: 'Claude Code' }],
  })
  const fast = await manager.list({ fast: true })
  assert.equal(fast.partial, true)
  assert.equal(fast.items.length, 21)
  assert.equal(fast.items.find((item) => item.id === 'claude')?.installed, true)
  assert.equal(fast.items.find((item) => item.id === 'claude')?.version, null)
  assert.equal(versionProbes, 0, 'fast render never waits for version probes')

  const full = await manager.list()
  assert.equal(full.partial, undefined)
  const probesAfterFull = versionProbes
  assert.ok(probesAfterFull > 0)
  const opencode = full.items.find((item) => item.id === 'opencode')!
  assert.equal(opencode.version, '2.0.0')
  assert.equal(opencode.commandPlan?.display, 'brew upgrade opencode')

  const cached = await manager.list()
  assert.equal(versionProbes, probesAfterFull, 'repeated tab switches within TTL hit cache')
  assert.equal(cached.items.find((item) => item.id === 'opencode')?.version, '2.0.0')
  const fastCached = await manager.list({ fast: true })
  assert.equal(fastCached.partial, undefined, 'a warm cache answers even the fast request fully')
  assert.equal(versionProbes, probesAfterFull)

  clock += 60_001
  await manager.list()
  assert.ok(versionProbes > probesAfterFull, 'TTL expiry rescans')
})

test('backend refuses Orca-managed install and update before probing or spawning', async () => {
  const spawns: string[] = []
  let execCalls = 0
  const manager = createAgentCliManager({
    execFile: async () => {
      execCalls += 1
      return { stdout: '', stderr: 'unexpected probe', code: 1 }
    },
    spawn: (file, args) => {
      spawns.push(`${file} ${args.join(' ')}`)
      throw new Error('must not spawn')
    },
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    listOrcaInstalled: async () => [{ id: 'opencode', name: 'OpenCode' }],
  })
  for (const action of ['update', 'install'] as const) {
    const result = await manager.run({ cliId: 'opencode', action })
    assert.equal(result.ok, false)
    assert.equal(result.error, 'orca_managed')
    assert.match(result.message, /Orca/)
    assert.match(result.message, /托管|自动更新/)
    assert.match(result.message, /禁止/)
    assert.equal(result.command, null)
    assert.deepEqual(result.tail, [])
    assert.equal(result.exitCode, null)
  }
  assert.deepEqual(spawns, [], 'managed rows must never spawn package-manager processes')
  assert.equal(execCalls, 0, 'managed refusal happens before any package-manager or version probe')
})

test('path ownership resolves package dirs before Homebrew and keeps native/manual guidance npm-free', async () => {
  const opencode = findAgentCliEntry('opencode')!
  const managers = [
    { id: 'npm' as const, available: true },
    { id: 'pnpm' as const, available: true },
    { id: 'yarn' as const, available: true },
    { id: 'brew' as const, available: true },
    { id: 'mise' as const, available: true },
    { id: 'winget' as const, available: true },
  ]
  assert.equal(
    detectPackageManagerFromPath('/opt/homebrew/lib/node_modules/opencode-ai/bin/opencode', 'darwin'),
    'npm',
    'Homebrew-prefixed node_modules still belongs to npm',
  )
  assert.equal(
    selectPackageManager(opencode, managers, 'darwin', {
      binaryPath: '/opt/homebrew/lib/node_modules/opencode-ai/bin/opencode',
    }),
    'npm',
  )
  const { execFile } = fakeExec((file, args) => {
    if (args[0] === '--version') {
      if (file === 'npm') return { stdout: '11.0.0' }
      if (file === 'brew') return { stdout: 'Homebrew 4.6.0' }
      if (file === 'opencode') return { stdout: '2.0.0' }
      if (file === 'pi') return { stdout: '1.8.0' }
    }
    if (file === 'which' && args[0] === 'opencode') return { stdout: '/opt/homebrew/Cellar/opencode/2.0.0/bin/opencode' }
    if (file === 'which' && args[0] === 'pi') return { stdout: '/usr/local/bin/pi' }
    return { stderr: 'spawn ENOENT', code: 1 }
  })
  const manager = createAgentCliManager({
    execFile,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    realpath: (path) => (path.includes('/pi') ? '/home/tester/.pi/agent/bin/pi' : path),
  })
  const listed = await manager.list()
  const brewed = listed.items.find((item) => item.id === 'opencode')!
  assert.equal(brewed.manager, 'brew')
  assert.equal(brewed.commandPlan?.display, 'brew upgrade opencode')
  assert.equal(brewed.manualCommand, 'brew upgrade opencode')
  assert.doesNotMatch(brewed.manualCommand, /npm/)
  const native = listed.items.find((item) => item.id === 'pi')!
  assert.equal(native.manager, null)
  assert.equal(native.commandPlan, null)
  assert.match(native.manualCommand, /官方|原安装渠道/)
  assert.doesNotMatch(native.manualCommand, /npm|pnpm|yarn|brew|mise|winget/i)
})

test('manager list dedupes concurrent full probes into one in-flight scan', async () => {
  let opencodeVersionCalls = 0
  let releaseGate!: () => void
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve
  })
  const execFile: ExecFileFn = async (file, args) => {
    if (args[0] === '--version') {
      if (file === 'npm') return { stdout: '11.0.0', stderr: '', code: 0 }
      if (file === 'brew') return { stdout: 'Homebrew 4.6.0', stderr: '', code: 0 }
      if (file === 'opencode') {
        opencodeVersionCalls += 1
        await gate
        return { stdout: '2.0.0', stderr: '', code: 0 }
      }
    }
    if (file === 'which' && args[0] === 'opencode') {
      return { stdout: '/opt/homebrew/bin/opencode', stderr: '', code: 0 }
    }
    return { stdout: '', stderr: 'spawn ENOENT', code: 1 }
  }
  const manager = createAgentCliManager({
    execFile,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
  })
  const first = manager.list()
  const second = manager.list()
  releaseGate()
  const [a, b] = await Promise.all([first, second])
  assert.equal(opencodeVersionCalls, 1, 'concurrent full list calls share one in-flight probe')
  assert.equal(a.items.find((item) => item.id === 'opencode')?.version, '2.0.0')
  assert.equal(b.items.find((item) => item.id === 'opencode')?.version, '2.0.0')
})

test('a slow older probe is discarded after refresh so it cannot overwrite fresh cache', async () => {
  let opencodeVersionCalls = 0
  let signalOldStarted!: () => void
  const oldStarted = new Promise<void>((resolve) => {
    signalOldStarted = resolve
  })
  let releaseOld!: () => void
  const oldGate = new Promise<void>((resolve) => {
    releaseOld = resolve
  })
  const execFile: ExecFileFn = async (file, args) => {
    if (args[0] === '--version') {
      if (file === 'npm') return { stdout: '11.0.0', stderr: '', code: 0 }
      if (file === 'brew') return { stdout: 'Homebrew 4.6.0', stderr: '', code: 0 }
      if (file === 'opencode') {
        opencodeVersionCalls += 1
        if (opencodeVersionCalls === 1) {
          signalOldStarted()
          await oldGate
          return { stdout: '1.0.0', stderr: '', code: 0 }
        }
        return { stdout: '2.0.0', stderr: '', code: 0 }
      }
    }
    if (file === 'which' && args[0] === 'opencode') {
      return { stdout: '/opt/homebrew/bin/opencode', stderr: '', code: 0 }
    }
    return { stdout: '', stderr: 'spawn ENOENT', code: 1 }
  }
  const manager = createAgentCliManager({
    execFile,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
  })
  const older = manager.list()
  await oldStarted
  const fresh = await manager.list({ refresh: true })
  assert.equal(fresh.items.find((item) => item.id === 'opencode')?.version, '2.0.0')
  releaseOld()
  const olderResult = await older
  assert.equal(olderResult.items.find((item) => item.id === 'opencode')?.version, '2.0.0', 'stale probe resolves to newer data')
  const probesAfterFresh = opencodeVersionCalls
  const cached = await manager.list()
  assert.equal(cached.items.find((item) => item.id === 'opencode')?.version, '2.0.0')
  assert.equal(opencodeVersionCalls, probesAfterFresh, 'newer cache was not overwritten by the old probe')
})

test('run refuses installed tools with unknown ownership instead of falling back to npm', async () => {
  const runRefusal = async (input: {
    execFile: ExecFileFn
    installed: { id: string; name: string }[]
  }) => {
    const { spawns, spawn } = fakeSpawnFactory()
    const manager = createAgentCliManager({
      execFile: input.execFile,
      spawn,
      platform: 'darwin',
      env: { PATH: '/usr/bin', HOME: '/home/tester' },
      home: '/home/tester',
      exists: () => false,
      listOrcaInstalled: async () => input.installed,
    })
    for (const action of ['update', 'install'] as const) {
      const result = await manager.run({ cliId: 'pi', action })
      assert.equal(result.ok, false)
      assert.equal(result.command, null)
      assert.equal(result.exitCode, null)
      assert.match(result.message, /已安装/)
      assert.match(result.message, /真实路径|安装归属|受信任/)
      assert.match(result.message, /官方|原安装渠道/)
      assert.equal(result.tail.length, 0)
    }
    assert.equal(spawns.length, 0, 'installed tools with unknown ownership must never spawn npm')
  }

  // 1. Orca recognizes pi but version/path probing fails (list has no plan; run must not bypass).
  const orcaProbeFails = fakeExec((file, args) => {
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0' }
    return { stderr: 'spawn ENOENT', code: 1 }
  }).execFile
  const listedManager = createAgentCliManager({
    execFile: orcaProbeFails,
    platform: 'darwin',
    env: { PATH: '/usr/bin', HOME: '/home/tester' },
    home: '/home/tester',
    exists: () => false,
    listOrcaInstalled: async () => [{ id: 'pi', name: 'Pi' }],
  })
  const listed = await listedManager.list()
  const pi = listed.items.find((item) => item.id === 'pi')!
  assert.equal(pi.installed, true)
  assert.equal(pi.commandPlan, null)
  await runRefusal({ execFile: orcaProbeFails, installed: [{ id: 'pi', name: 'Pi' }] })

  // 2. Version answers but the real binary path cannot be resolved.
  const pathUnknown = fakeExec((file, args) => {
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0' }
    if (args[0] === '--version' && file === 'pi') return { stdout: '1.8.0' }
    return { stderr: 'spawn ENOENT', code: 1 }
  }).execFile
  await runRefusal({ execFile: pathUnknown, installed: [] })

  // 3. Real path exists but is native, so there is no trusted package-manager plan.
  const nativePath = fakeExec((file, args) => {
    if (args[0] === '--version' && file === 'npm') return { stdout: '11.0.0' }
    if (args[0] === '--version' && file === 'pi') return { stdout: '1.8.0' }
    if (file === 'which' && args[0] === 'pi') return { stdout: '/usr/local/bin/pi' }
    return { stderr: 'spawn ENOENT', code: 1 }
  }).execFile
  await runRefusal({ execFile: nativePath, installed: [{ id: 'pi', name: 'Pi' }] })
})
