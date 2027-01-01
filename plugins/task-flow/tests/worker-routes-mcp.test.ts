// Part C tests (#51): the two read-only route MCP tools. The tool surface must expose exactly the
// frozen names, forward a validated input to the route service, return the contract payload (flat
// `cliArgs`, `resolvedFrom`, `warnings`) and never reach any dispatching tool.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  createMcpMessageHandler,
  MCP_TOOL_NAMES,
  validateWorkerRouteListInput,
  validateWorkerRouteResolveInput,
  type TaskFlowMcpTools,
  type ToolResult,
} from '../src/mcp.ts'
import {
  WORKER_ROUTES_MCP_TOOL_NAMES,
  WORKER_ROUTES_V1_EXAMPLE_JSON,
  type WorkerRoutesProbeState,
} from '../src/protocol.ts'
import { createWorkerRoutesService, type WorkerRoutesProbe } from '../src/worker-routes-service.ts'

type Call = { tool: string; input?: unknown }

const DISPATCH_TOOLS = ['dispatch', 'report', 'requestDecision', 'answerDecision', 'closeDownstream'] as const

function recordingTools(
  routeTools: Pick<TaskFlowMcpTools, 'resolveWorkerRoute' | 'listWorkerRoutes'> = {},
): TaskFlowMcpTools & { calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    async dispatch(input) {
      calls.push({ tool: 'dispatch', input })
      return { ok: true }
    },
    async report(input) {
      calls.push({ tool: 'report', input })
      return { ok: true }
    },
    async requestDecision(input) {
      calls.push({ tool: 'requestDecision', input })
      return { ok: true }
    },
    async answerDecision(input) {
      calls.push({ tool: 'answerDecision', input })
      return { ok: true }
    },
    async closeDownstream(input) {
      calls.push({ tool: 'closeDownstream', input })
      return { ok: true }
    },
    ...routeTools,
  }
}

async function call(handle: (message: unknown) => Promise<unknown>, name: string, args?: unknown) {
  return (await handle({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name, ...(args === undefined ? {} : { arguments: args }) },
  })) as {
    result?: { content: { type: string; text: string }[]; isError?: boolean }
    error?: { code: number; message: string }
  }
}

function payload(response: Awaited<ReturnType<typeof call>>): ToolResult {
  const text = response.result?.content?.[0]?.text
  assert.ok(typeof text === 'string', 'a tool call always answers with one text block')
  return JSON.parse(text) as ToolResult
}

test('tools/list exposes both read-only route tools with a closed input schema', async () => {
  const handle = createMcpMessageHandler({ tools: recordingTools() })
  const listed = (await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
    result: { tools: { name: string; inputSchema: Record<string, unknown> }[] }
  }
  const names = listed.result.tools.map((tool) => tool.name)
  for (const name of WORKER_ROUTES_MCP_TOOL_NAMES) {
    assert.ok(names.includes(name), `${name} is listed`)
  }
  assert.deepEqual(
    names.filter((name) => name.includes('worker_route')),
    [...WORKER_ROUTES_MCP_TOOL_NAMES],
  )
  for (const name of WORKER_ROUTES_MCP_TOOL_NAMES) assert.ok((MCP_TOOL_NAMES as readonly string[]).includes(name))

  const byName = new Map(listed.result.tools.map((tool) => [tool.name, tool.inputSchema]))
  const resolve = byName.get('taskflow_resolve_worker_route')!
  assert.deepEqual(resolve.required, ['profile'])
  assert.equal(resolve.additionalProperties, false)
  const resolveProps = resolve.properties as Record<string, Record<string, unknown>>
  assert.equal(resolveProps.profile?.type, 'string')
  assert.equal(resolveProps.worktree?.type, 'string')
  const resolveTool = listed.result.tools.find((tool) => tool.name === 'taskflow_resolve_worker_route') as {
    description?: string
  }
  assert.ok(resolveTool.description?.includes('--terminal'), 'resolve description warns cliArgs cannot pair with --terminal')
  const list = byName.get('taskflow_list_worker_routes')!
  assert.equal(list.required, undefined, 'listing takes no required input')
  assert.equal(list.additionalProperties, false)
  const listProps = list.properties as Record<string, Record<string, unknown>>
  assert.equal(listProps.worktree?.type, 'string')
  assert.equal(listProps.worktree?.minLength, 1)
  assert.equal(listProps.worktree?.maxLength, 512)
})

test('resolve forwards the validated profile and returns the contract payload unchanged', async () => {
  const calls: Call[] = []
  const tools = recordingTools({
    async resolveWorkerRoute(input) {
      calls.push({ tool: 'resolveWorkerRoute', input })
      return {
        ok: true,
        profile: input.profile,
        resolvedFrom: 'review',
        agent: 'example',
        model: 'provider/model',
        effort: 'high',
        cliArgs: ['--agent=example', '--model=provider/model', '--effort=high'],
        warnings: [],
      }
    },
    async listWorkerRoutes() {
      calls.push({ tool: 'listWorkerRoutes' })
      return { ok: true, routes: [], revision: 'absent', warnings: [] }
    },
  })
  const handle = createMcpMessageHandler({ tools })

  const response = await call(handle, 'taskflow_resolve_worker_route', { profile: 'review' })
  const result = payload(response)
  assert.equal(response.result?.isError, undefined)
  assert.deepEqual(calls, [{ tool: 'resolveWorkerRoute', input: { profile: 'review' } }], 'the profile is forwarded verbatim')
  assert.equal(result.ok, true)
  assert.equal(result.resolvedFrom, 'review')
  assert.deepEqual(result.cliArgs, ['--agent=example', '--model=provider/model', '--effort=high'])
  assert.deepEqual(result.warnings, [])

  const listed = payload(await call(handle, 'taskflow_list_worker_routes'))
  assert.equal(listed.ok, true)
  assert.deepEqual(
    calls.map((entry: Call) => entry.tool),
    ['resolveWorkerRoute', 'listWorkerRoutes'],
  )
})

test('both route tools reject malformed input without reaching the service', async () => {
  const calls: Call[] = []
  const tools = recordingTools({
    async resolveWorkerRoute(input) {
      calls.push({ tool: 'resolveWorkerRoute', input })
      return { ok: true }
    },
    async listWorkerRoutes() {
      calls.push({ tool: 'listWorkerRoutes' })
      return { ok: true }
    },
  })
  const handle = createMcpMessageHandler({ tools })

  const invalid = [
    { name: 'taskflow_resolve_worker_route', args: undefined },
    { name: 'taskflow_resolve_worker_route', args: {} },
    { name: 'taskflow_resolve_worker_route', args: { profile: '' } },
    { name: 'taskflow_resolve_worker_route', args: { profile: 'x'.repeat(129) } },
    { name: 'taskflow_resolve_worker_route', args: { profile: 'review', extra: true } },
    { name: 'taskflow_resolve_worker_route', args: { profile: 're\nview' } },
    // 不 trim：首尾空白永远无法与文档键精确命中，必须在入参层拒绕。
    { name: 'taskflow_resolve_worker_route', args: { profile: ' review' } },
    { name: 'taskflow_resolve_worker_route', args: { profile: 'review ' } },
    { name: 'taskflow_resolve_worker_route', args: { profile: '--flag' } },
    { name: 'taskflow_resolve_worker_route', args: { profile: 'a/b' } },
    { name: 'taskflow_list_worker_routes', args: { profile: 'review' } },
    { name: 'taskflow_list_worker_routes', args: null },
    { name: 'taskflow_list_worker_routes', args: { worktree: '' } },
    { name: 'taskflow_list_worker_routes', args: { worktree: ' current' } },
    { name: 'taskflow_list_worker_routes', args: { worktree: '--flag' } },
    { name: 'taskflow_list_worker_routes', args: { worktree: null } },
    { name: 'taskflow_list_worker_routes', args: { worktree: 7 } },
    { name: 'taskflow_list_worker_routes', args: { worktree: 'x'.repeat(513) } },
    { name: 'taskflow_list_worker_routes', args: { worktree: '😀'.repeat(513) } },
    { name: 'taskflow_list_worker_routes', args: 'not-an-object' },
  ]
  for (const entry of invalid) {
    const response = await call(handle, entry.name, entry.args)
    assert.equal(response.result?.isError, true, `${entry.name} rejects ${JSON.stringify(entry.args)}`)
    assert.equal(payload(response).ok, false)
  }
  assert.deepEqual(calls, [], 'invalid input never reaches the route service')

  assert.equal(validateWorkerRouteResolveInput({ profile: 'default' }).ok, true)
  assert.equal(validateWorkerRouteListInput(undefined).ok, true)
  assert.equal(validateWorkerRouteListInput({}).ok, true)
  assert.equal(validateWorkerRouteListInput(null).ok, false, 'explicit null is not omitted input')
  const listedScope = validateWorkerRouteListInput({ worktree: 'path:/repo/wt' })
  assert.equal(listedScope.ok, true)
  if (listedScope.ok) assert.equal(listedScope.value.worktree, 'path:/repo/wt')
  const astral300 = '😀'.repeat(300)
  assert.equal(validateWorkerRouteListInput({ worktree: astral300 }).ok, true, '300 astral chars = 300 code points')
  assert.equal(validateWorkerRouteResolveInput({ profile: 'default', worktree: astral300 }).ok, true)
})

test('the read-only route tools never touch a dispatching tool', async () => {
  const tools = recordingTools({
    async resolveWorkerRoute() {
      return { ok: true, profile: 'default', resolvedFrom: 'default', agent: 'example', cliArgs: ['--agent=example'], warnings: [] }
    },
    async listWorkerRoutes() {
      return { ok: true, routes: [{ profile: 'default', agent: 'example', valid: true }], revision: 'absent', warnings: [] }
    },
  })
  const handle = createMcpMessageHandler({ tools })
  await call(handle, 'taskflow_resolve_worker_route', { profile: 'default' })
  await call(handle, 'taskflow_list_worker_routes')
  const recorded: Call[] = tools.calls
  assert.deepEqual(
    recorded.map((entry) => entry.tool),
    [],
    'lookups dispatch nothing',
  )
  for (const tool of DISPATCH_TOOLS) assert.equal(recorded.some((entry) => entry.tool === tool), false)
})

test('an unwired route tool answers a clear error instead of a silent success', async () => {
  const handle = createMcpMessageHandler({ tools: recordingTools() })
  for (const [name, args] of [
    ['taskflow_resolve_worker_route', { profile: 'default' }],
    ['taskflow_list_worker_routes', undefined],
  ] as const) {
    const response = await call(handle, name, args)
    assert.equal(response.result?.isError, true)
    assert.match(payload(response).error as string, /未接线/)
  }
})

test('a route-service throw is answered with bounded raw error text and logged', async () => {
  // The marker plays the role of a private path / raw probe diagnostic an exception could carry.
  const marker = 'SYNTHETIC_PRIVATE_ROUTE_SENTINEL'
  const tail = 'SYNTHETIC_ROUTE_TAIL_BEYOND_BOUND'
  const logs: string[] = []
  const tools = recordingTools({
    async resolveWorkerRoute() {
      throw new Error(`probe exploded at /Users/${marker}/worker-routes.json ${'x'.repeat(400)} ${tail}`)
    },
    async listWorkerRoutes() {
      throw new Error(`cannot read ${marker} ${'y'.repeat(400)} ${tail}`)
    },
  })
  const handle = createMcpMessageHandler({ tools, log: (message: string) => logs.push(message) })

  const resolved = await call(handle, 'taskflow_resolve_worker_route', { profile: 'default' })
  assert.equal(resolved.result?.isError, true)
  const resolveText = JSON.stringify(resolved)
  assert.equal(resolveText.includes(marker), true, 'the response carries the raw exception text')
  assert.equal(resolveText.includes('/Users/'), true, 'the raw path is preserved')
  assert.equal(resolveText.includes(tail), false, 'the error text is length-capped')
  assert.match(payload(resolved).error as string, /路由查询失败/)

  const listed = await call(handle, 'taskflow_list_worker_routes')
  assert.equal(listed.result?.isError, true)
  assert.equal(JSON.stringify(listed).includes(marker), true)
  assert.equal(JSON.stringify(listed).includes(tail), false)
  assert.match(payload(listed).error as string, /路由列表失败/)

  assert.ok(logs.length >= 2, 'both failures are logged inside the plugin')
  assert.ok(
    logs.some((line) => line.includes(marker) && line.includes('/Users/')),
    'the local log carries the bounded raw diagnostic',
  )
  assert.ok(logs.every((line) => line.length <= 400), 'logged diagnostics are length-capped')
  assert.equal(logs.some((line) => line.includes(tail)), false, 'text past the bound is not logged')
})

function probeState(overrides: Partial<WorkerRoutesProbeState> = {}): WorkerRoutesProbeState {
  return { source: 'live', stale: false, ...overrides }
}

test('end to end: the real service answers both tools with the configured route and revision', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tf-worker-routes-mcp-'))
  const path = join(dir, 'worker-routes.json')
  await writeFile(path, WORKER_ROUTES_V1_EXAMPLE_JSON, 'utf8')
  const probe: WorkerRoutesProbe = {
    async listInstalledAgents() {
      return { agents: [{ id: 'example', installed: true }], probe: probeState(), defaultAgent: 'example' }
    },
    async listAgentModels() {
      return {
        models: [{ id: 'provider/model', efforts: [{ value: 'high' }], effortsKnown: true }],
        probe: probeState(),
      }
    },
  }
  const service = createWorkerRoutesService({ path, probe })
  const tools = recordingTools({
    resolveWorkerRoute: (input) => service.resolveWorkerRoute(input),
    listWorkerRoutes: () => service.listWorkerRoutes(),
  })
  const handle = createMcpMessageHandler({ tools })

  const resolved = payload(await call(handle, 'taskflow_resolve_worker_route', { profile: 'review' }))
  assert.equal(resolved.ok, true)
  assert.equal(resolved.resolvedFrom, 'review')
  assert.deepEqual(resolved.cliArgs, ['--agent=example', '--model=provider/model', '--effort=high'])
  assert.match(resolved.revision as string, /^[0-9a-f]{64}$/)
  assert.ok(String(resolved.usageNote ?? '').includes('--terminal'))
  assert.deepEqual(resolved.warnings, [])

  const fallback = payload(await call(handle, 'taskflow_resolve_worker_route', { profile: 'unknown-profile' }))
  assert.equal(fallback.resolvedFrom, 'default')
  assert.deepEqual(fallback.cliArgs, ['--agent=example'])
  assert.ok((fallback.warnings as { code: string }[]).some((warning) => warning.code === 'profile_fallback_default'))

  const listed = payload(await call(handle, 'taskflow_list_worker_routes'))
  assert.equal(listed.ok, true)
  assert.deepEqual(
    (listed.routes as { profile: string }[]).map((route) => route.profile),
    ['default', 'review'],
  )
  assert.match(listed.revision as string, /^[0-9a-f]{64}$/)
  assert.deepEqual(tools.calls, [], 'neither lookup dispatched anything')
  assert.equal(await readFile(path, 'utf8'), WORKER_ROUTES_V1_EXAMPLE_JSON, 'read tools never write the file')
})

test('resolve accepts an optional validated worktree scope and forwards it verbatim', async () => {
  const calls: Call[] = []
  const tools = recordingTools({
    async resolveWorkerRoute(input) {
      calls.push({ tool: 'resolveWorkerRoute', input })
      return { ok: true, profile: input.profile, resolvedFrom: 'default', cliArgs: ['--agent=example'], warnings: [] }
    },
  })
  const handle = createMcpMessageHandler({ tools })
  const response = await call(handle, 'taskflow_resolve_worker_route', {
    profile: 'default',
    worktree: 'current',
  })
  assert.equal(response.result?.isError, undefined)
  assert.deepEqual(calls, [{ tool: 'resolveWorkerRoute', input: { profile: 'default', worktree: 'current' } }])

  const invalid = [
    { profile: 'default', worktree: '' },
    { profile: 'default', worktree: '   ' },
    { profile: 'default', worktree: ' current' },
    { profile: 'default', worktree: 'current ' },
    { profile: 'default', worktree: '--flag' },
    { profile: 'default', worktree: 'a\nb' },
    { profile: 'default', worktree: 7 },
    { profile: 'default', worktree: null },
    { profile: 'default', worktree: 'x'.repeat(513) },
  ]
  const before = calls.length
  for (const args of invalid) {
    const rejected = await call(handle, 'taskflow_resolve_worker_route', args)
    assert.equal(rejected.result?.isError, true, `worktree ${JSON.stringify(args.worktree)} must be rejected`)
  }
  assert.equal(calls.length, before, 'invalid worktree never reaches the service')
  const valid = validateWorkerRouteResolveInput({ profile: 'default', worktree: 'path:/repo/wt' })
  assert.equal(valid.ok, true)
  if (valid.ok) assert.equal(valid.value.worktree, 'path:/repo/wt')
})

test('list accepts an optional validated worktree scope and forwards it verbatim', async () => {
  const calls: Call[] = []
  const tools = recordingTools({
    async listWorkerRoutes(input) {
      calls.push({ tool: 'listWorkerRoutes', input })
      return { ok: true, routes: [], revision: 'absent', warnings: [] }
    },
  })
  const handle = createMcpMessageHandler({ tools })
  const response = await call(handle, 'taskflow_list_worker_routes', { worktree: 'current' })
  assert.equal(response.result?.isError, undefined)
  assert.deepEqual(calls, [{ tool: 'listWorkerRoutes', input: { worktree: 'current' } }])

  const empty = await call(handle, 'taskflow_list_worker_routes')
  assert.equal(empty.result?.isError, undefined)
  assert.deepEqual(calls[1], { tool: 'listWorkerRoutes', input: {} }, 'empty args stay an empty object')
})
