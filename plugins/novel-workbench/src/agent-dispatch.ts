import { spawn } from 'node:child_process'

export type DispatchMode = 'chat' | 'orchestrated'
export type DispatchTarget = 'bot' | 'workspace-agent'

export type DispatchRequest = {
  mode?: DispatchMode
  dispatchTarget?: DispatchTarget
  prompt?: string
  workspaceId: string
  workspacePath: string
  worksRoot?: string
  projectPath?: string
  projectSlug?: string
  workTitle?: string
  subject?: string
  botName?: string
  agent?: string | null
  model?: string | null
  effort?: string | null
  spec?: unknown
  task?: unknown
  routing?: {
    agent?: string | null
    model?: string | null
    effort?: string | null
    reasoning_effort?: string | null
  } | null
}

type AgentRow = {
  terminalId: string | null
  title?: string | null
  agent: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done'
  stateStartedAt?: number
  workspaceId?: string | null
}

type HostLike = {
  call: (...args: any[]) => Promise<any>
}

export type CliResult = {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
}

export type RunCli = (args: string[], options?: { input?: string; timeoutMs?: number }) => Promise<CliResult>

export type AgentDispatcherOptions = {
  host: HostLike
  runCli?: RunCli
  defaultAgent?: string | (() => string)
  defaultDispatchTarget?: DispatchTarget | (() => DispatchTarget)
  linkedBotName?: string | (() => string)
  storage?: {
    get: (key: string) => Promise<unknown>
    set: (key: string, value: unknown) => Promise<unknown>
  }
  apiMinor?: number | (() => number)
  log?: (message: string) => void
}

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/

function parseJson(text: string): Record<string, any> | null {
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

function clipboardFallback(reason: string, detail?: unknown): Record<string, unknown> {
  return {
    ok: false,
    fallback: 'clipboard',
    reason,
    ...(detail === undefined ? {} : { detail }),
  }
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function isIllegalChoice(value: string): boolean {
  return value.startsWith('-') || CONTROL_CHARACTERS.test(value)
}

export function createCliRunner(options: {
  cli?: string
  env?: NodeJS.ProcessEnv
  defaultTimeoutMs?: number
} = {}): RunCli {
  const cli = options.cli || process.env.ORCA_CLI_COMMAND || 'orca'
  const env = options.env || process.env
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 30000
  return (args, runOptions = {}) => new Promise<CliResult>((resolve) => {
    const child = spawn(cli, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (result: CliResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM') } catch { /* best effort */ }
      finish({ ok: false, code: null, stdout, stderr: `${stderr}\ntimeout` })
    }, runOptions.timeoutMs ?? defaultTimeoutMs)
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => { stdout += chunk })
    child.stderr?.on('data', (chunk: string) => { stderr += chunk })
    child.once('error', (error) => {
      finish({ ok: false, code: null, stdout, stderr: `${stderr}\n${String(error)}` })
    })
    child.once('close', (code) => {
      finish({ ok: code === 0, code, stdout, stderr })
    })
    child.stdin?.on('error', () => {})
    if (runOptions.input !== undefined) child.stdin?.end(runOptions.input)
    else child.stdin?.end()
  })
}

export function selectAgent(agents: AgentRow[], preferred: string | undefined): AgentRow | null {
  const running = (Array.isArray(agents) ? agents : []).filter((row) => (
    row && typeof row.agent === 'string' && row.agent !== '' && typeof row.terminalId === 'string' && row.terminalId !== ''
  ))
  const idle = running.filter((row) => row.state === 'waiting' || row.state === 'done')
  if (idle.length === 0) return null
  const sorted = [...idle].sort((left, right) => (
    Number(right.stateStartedAt ?? 0) - Number(left.stateStartedAt ?? 0)
  ))
  if (preferred && preferred !== 'auto') {
    const match = sorted.find((row) => row.agent === preferred)
    if (match) return match
  }
  return sorted[0] ?? null
}

export function createAgentDispatcher(options: AgentDispatcherOptions) {
  const host = options.host
  const runCli = options.runCli ?? createCliRunner()
  const log = options.log ?? (() => {})

  function currentDefaultAgent(): string {
    const value = typeof options.defaultAgent === 'function' ? options.defaultAgent() : options.defaultAgent
    return value || 'auto'
  }

  function currentDispatchTarget(): DispatchTarget {
    const value = typeof options.defaultDispatchTarget === 'function'
      ? options.defaultDispatchTarget()
      : options.defaultDispatchTarget
    // The library keeps its historical workspace-agent behaviour when no
    // preference is supplied. The plugin always supplies its setting, whose
    // documented default is 'bot'.
    if (value === undefined) return 'workspace-agent'
    return value === 'workspace-agent' ? 'workspace-agent' : 'bot'
  }

  function currentBotName(): string {
    const value = typeof options.linkedBotName === 'function' ? options.linkedBotName() : options.linkedBotName
    return value && value.trim() !== '' ? value.trim() : '白金网络作家'
  }

  function currentApiMinor(): number {
    const value = typeof options.apiMinor === 'function' ? options.apiMinor() : options.apiMinor
    return Number.isFinite(value) ? Number(value) : 10
  }

  function resolvedAgent(request: DispatchRequest): string | null {
    const requested = nonEmpty(request.agent) ?? nonEmpty(request.routing?.agent) ?? currentDefaultAgent()
    const agent = requested !== 'auto' ? requested : 'codex'
    return isIllegalChoice(agent) ? null : agent
  }

  async function listAgents(workspaceId: string): Promise<AgentRow[]> {
    const minor = currentApiMinor()
    const listed = minor >= 10
      ? await host.call('agents.list', { workspaceId })
      : await host.call('agents.list')
    const agents: AgentRow[] = Array.isArray(listed?.agents) ? listed.agents : []
    if (minor >= 10) return agents
    return agents.filter((row) => (
      !row || row.workspaceId === undefined || row.workspaceId === null || row.workspaceId === workspaceId
    ))
  }

  async function dispatchChat(request: DispatchRequest): Promise<Record<string, unknown>> {
    const prompt = typeof request.prompt === 'string' ? request.prompt : ''
    if (prompt === '') return clipboardFallback('empty_prompt')
    const requestedAgent = nonEmpty(request.agent) ?? nonEmpty(request.routing?.agent)
    if (requestedAgent && isIllegalChoice(requestedAgent)) {
      return clipboardFallback('invalid_agent', requestedAgent)
    }
    let agents: AgentRow[]
    try {
      agents = await listAgents(request.workspaceId)
    } catch (error) {
      log(`agents.list failed: ${String(error)}`)
      return clipboardFallback('agents_unavailable', String(error))
    }

    const idle = selectAgent(agents, requestedAgent ?? currentDefaultAgent())
    if (idle) {
      const sent = await runCli([
        'terminal', 'send',
        `--terminal=${idle.terminalId as string}`,
        `--text=${prompt}`,
        '--enter',
        '--json',
      ], { timeoutMs: 15000 })
      const payload = parseJson(sent.stdout)
      if (sent.ok && payload?.ok === true) {
        return {
          ok: true,
          mode: 'chat',
          delivered: true,
          agent: idle.agent,
          terminalId: idle.terminalId,
        }
      }
      return clipboardFallback('terminal_send_failed', sent.stderr.trim() || sent.stdout.trim())
    }

    const busy = agents.filter((row) => (
      row && typeof row.agent === 'string' && row.agent !== ''
      && typeof row.terminalId === 'string' && row.terminalId !== ''
      && (row.state === 'working' || row.state === 'blocked')
    ))
    if (busy.length > 0) {
      return {
        ok: false,
        code: 'agent_busy',
        canLaunchNew: true,
        agents: busy.map((row) => ({ agent: row.agent, terminalId: row.terminalId, state: row.state })),
      }
    }

    const agent = resolvedAgent(request)
    if (!agent) return clipboardFallback('invalid_agent', requestedAgent ?? String(currentDefaultAgent()))
    try {
      const launched = await host.call('agent.launch', {
        workspaceId: request.workspaceId,
        agent,
        prompt,
      })
      return {
        ok: true,
        mode: 'chat',
        launched: true,
        agent,
        terminalId: launched?.terminalId ?? null,
      }
    } catch (error) {
      log(`agent.launch failed: ${String(error)}`)
      return clipboardFallback('agent_launch_failed', String(error))
    }
  }

  async function dispatchOrchestrated(request: DispatchRequest): Promise<Record<string, unknown>> {
    const rawSpec = request.spec ?? request.task ?? request.prompt
    const spec = typeof rawSpec === 'string' ? rawSpec : JSON.stringify(rawSpec, null, 2)
    if (!spec || spec === 'null' || spec.trim() === '') return clipboardFallback('empty_spec')

    const agent = resolvedAgent(request)
    if (!agent) return clipboardFallback('invalid_agent', nonEmpty(request.agent) ?? nonEmpty(request.routing?.agent) ?? '')

    const model = nonEmpty(request.model) ?? nonEmpty(request.routing?.model)
    const explicitEffort = nonEmpty(request.effort) ?? nonEmpty(request.routing?.effort)
    if (explicitEffort && !model) return clipboardFallback('effort_requires_model')
    const effort = model ? (explicitEffort ?? nonEmpty(request.routing?.reasoning_effort)) : null
    if (model && isIllegalChoice(model)) return clipboardFallback('invalid_model', model)
    if (effort && isIllegalChoice(effort)) return clipboardFallback('invalid_effort', effort)

    const args = [
      'orchestration', 'worker-start',
      '--spec-file', '-',
      `--worktree=path:${request.workspacePath}`,
      `--agent=${agent}`,
      '--keep-open',
      '--json',
    ]
    if (model) args.push(`--model=${model}`)
    if (effort) args.push(`--effort=${effort}`)

    const started = await runCli(args, { input: spec, timeoutMs: 120000 })
    const payload = parseJson(started.stdout)
    if (!started.ok || payload?.ok !== true) {
      return clipboardFallback(
        'orchestration_failed',
        payload?.error || started.stderr.trim() || started.stdout.trim(),
      )
    }
    const result = payload?.result ?? payload ?? {}
    return {
      ok: true,
      mode: 'orchestrated',
      taskId: result.taskId ?? result.task_id ?? null,
      dispatchId: result.dispatchId ?? result.dispatch_id ?? null,
      terminalId: result.terminalId ?? result.terminal_id ?? null,
    }
  }

  function projectKey(request: DispatchRequest): string {
    if (typeof request.projectSlug === 'string' && request.projectSlug !== '') return request.projectSlug
    if (typeof request.projectPath === 'string' && request.projectPath !== '') {
      return request.projectPath.replace(/\/+$/, '').split('/').pop() || 'work'
    }
    if (typeof request.workTitle === 'string' && request.workTitle !== '') return request.workTitle
    return 'work'
  }

  function displayTitle(request: DispatchRequest): string {
    if (typeof request.workTitle === 'string' && request.workTitle !== '') return request.workTitle
    if (typeof request.projectPath === 'string' && request.projectPath !== '') {
      return request.projectPath.replace(/\/+$/, '').split('/').pop() || '作品'
    }
    return '作品'
  }

  function hasSelectedWork(request: DispatchRequest): boolean {
    const slug = typeof request.projectSlug === 'string' ? request.projectSlug.trim() : ''
    const path = typeof request.projectPath === 'string' ? request.projectPath.trim() : ''
    if (path !== '') return true
    return slug !== '' && slug !== 'work'
  }

  function chatIdFromSendPayload(payload: Record<string, any> | null): string | null {
    const result = payload?.result && typeof payload.result === 'object' ? payload.result : payload
    for (const value of [result?.chatId, result?.chat_id, result?.chat?.id]) {
      if (typeof value === 'string' && value !== '') return value
    }
    return null
  }

  async function readChatMapping(): Promise<Record<string, string>> {
    if (!options.storage) return {}
    try {
      const value = await options.storage.get('botChats')
      return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, string>
        : {}
    } catch {
      return {}
    }
  }

  async function writeChatMapping(mapping: Record<string, string>): Promise<void> {
    if (!options.storage) return
    try {
      await options.storage.set('botChats', mapping)
    } catch (error) {
      log(`could not persist bot chat mapping: ${String(error)}`)
    }
  }

  async function listBotChats(botName: string): Promise<Array<Record<string, unknown>>> {
    const listed = await runCli(['bot', 'chats', '--bot', botName, '--json'], { timeoutMs: 15000 })
    const payload = parseJson(listed.stdout)
    const chats = payload?.result?.chats
    return Array.isArray(chats) ? chats as Array<Record<string, unknown>> : []
  }

  function matchingChat(chats: Array<Record<string, unknown>>, title: string, slug: string): string | null {
    for (const chat of chats) {
      if (!chat || chat.home === true || chat.closed === true) continue
      const chatTitle = typeof chat.title === 'string' ? chat.title : ''
      if (chatTitle.includes(`[${title}]`) || chatTitle.includes(`[${slug}]`)) {
        return typeof chat.id === 'string' ? chat.id : null
      }
    }
    return null
  }

  function composeBotBody(request: DispatchRequest): string {
    const worksRoot = request.worksRoot || request.workspacePath
    const projectPath = request.projectPath || ''
    const title = displayTitle(request)
    return [
      `作品：${title}`,
      `worksRoot：${worksRoot}`,
      projectPath ? `projectPath：${projectPath}` : null,
      '',
      request.prompt || '',
    ].filter((line) => line !== null).join('\n')
  }

  async function dispatchBot(request: DispatchRequest): Promise<Record<string, unknown>> {
    const botName = request.botName || currentBotName()
    const prompt = typeof request.prompt === 'string' ? request.prompt : ''
    if (prompt.trim() === '') return clipboardFallback('empty_prompt')
    const title = displayTitle(request)
    const slug = projectKey(request)
    const selected = hasSelectedWork(request)
    const slugKey = `${botName}::${slug}`
    const titleKey = `${botName}::title:${title}`
    const taskSubject = typeof request.subject === 'string' && request.subject.trim() !== ''
      ? request.subject.trim()
      : '创作任务'
    const subject = `[${title}] ${taskSubject}`.replace(/[\r\n]+/g, ' ').slice(0, 180)
    const mapping = await readChatMapping()
    let chatId = selected ? (mapping[slugKey] || mapping[titleKey] || null) : null
    if (selected && !chatId) {
      try {
        chatId = matchingChat(await listBotChats(botName), title, slug)
      } catch {
        chatId = null
      }
    }
    let reusedExisting = Boolean(chatId)
    const send = (targetChatId: string | null) => runCli([
      'orchestration', 'send',
      '--to', `bot:${botName}`,
      '--chat', targetChatId || 'new',
      '--type', 'handoff',
      '--subject', subject,
      '--body-file', '-',
      '--json',
    ], { input: composeBotBody(request), timeoutMs: 120000 })
    let sent = await send(chatId)
    let payload = parseJson(sent.stdout)
    if ((!sent.ok || payload?.ok !== true) && chatId) {
      delete mapping[slugKey]
      delete mapping[titleKey]
      await writeChatMapping(mapping)
      let retryChatId: string | null = null
      try {
        retryChatId = matchingChat(await listBotChats(botName), title, slug)
      } catch {
        retryChatId = null
      }
      chatId = retryChatId
      // The stale cached chat was not reused: the retry either found a different
      // existing chat or fell back to `--chat new`. Report which one actually ran.
      reusedExisting = Boolean(chatId)
      sent = await send(chatId)
      payload = parseJson(sent.stdout)
    }
    if (!sent.ok || payload?.ok !== true) {
      return clipboardFallback(
        'bot_send_failed',
        payload?.error || sent.stderr.trim() || sent.stdout.trim(),
      )
    }
    if (!chatId) {
      chatId = chatIdFromSendPayload(payload)
      if (!chatId) {
        try {
          chatId = matchingChat(await listBotChats(botName), title, slug)
        } catch {
          chatId = null
        }
      }
    }
    if (chatId && selected) {
      mapping[slugKey] = chatId
      mapping[titleKey] = chatId
      await writeChatMapping(mapping)
    }
    return {
      ok: true,
      mode: 'bot',
      dispatchTarget: 'bot',
      bot: botName,
      chatId,
      subject,
      delivered: true,
      reusedChat: reusedExisting,
    }
  }

  async function dispatch(request: DispatchRequest): Promise<Record<string, unknown>> {
    const mode = request.mode === 'orchestrated' ? 'orchestrated' : 'chat'
    const target = request.dispatchTarget || currentDispatchTarget()
    try {
      if (target === 'bot') return await dispatchBot(request)
      return mode === 'orchestrated'
        ? await dispatchOrchestrated(request)
        : await dispatchChat(request)
    } catch (error) {
      log(`dispatch failed: ${String(error)}`)
      return clipboardFallback('dispatch_failed', String(error))
    }
  }

  return { dispatch, dispatchChat, dispatchOrchestrated }
}
