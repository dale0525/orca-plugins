import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AGENT_CLI_CATALOG } from '../src/agent-clis.ts'
import {
  commandArgsFor,
  createAgentCliManager,
  findAgentCliEntry,
  managerFile,
  managerOrderFor,
  parseVersionText,
  probeAgentCli,
  probePackageManagers,
  resolveAgentCliCommand,
  selectPackageManager,
  toolchainEnv,
  TOOLCHAIN_ENV_KEYS,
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

function fakeSpawnFactory(): { spawns: FakeProcess[]; spawn: SpawnProcessFn } {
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
        for (const callback of exitCbs) callback(null, (signal ?? 'SIGTERM') as NodeJS.Signals)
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
    cliId: 'opencode',
    action: 'install',
    // Extra fields a tampered client might send must never reach the spawn.
    ...({ args: ['; rm -rf /'], command: 'sh -c evil', manager: 'evil' } as object),
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(spawns.length, 1)
  assert.equal(spawns[0]?.file, 'npm')
  assert.deepEqual(spawns[0]?.args, ['install', '-g', 'opencode-ai@latest'])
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
    cliId: 'codex',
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
  const running = manager.run({ cliId: 'opencode', action: 'install' })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(spawns.length, 1)
  const cancelled = manager.cancel({ cliId: 'opencode' })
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
    if (args[0] === '--version' && file === 'opencode' && installed) return { stdout: '2.0.0' }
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
  const running = manager.run({ cliId: 'opencode', action: 'install' })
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

