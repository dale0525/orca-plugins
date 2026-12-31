import assert from 'node:assert/strict'
import { request as httpRequest } from 'node:http'
import { test } from 'node:test'
import {
  buildDecisionHandoffBody,
  createMcpMessageHandler,
  MAX_MCP_BODY_BYTES,
  MCP_HEADERS_TIMEOUT_MS,
  MCP_REQUEST_TIMEOUT_MS,
  MCP_TOOL_NAMES,
  parseQuestionForDecision,
  startTaskFlowMcpHttpServer,
  validateAnswerDecisionInput,
  validateCloseDownstreamInput,
  validateDismissDecisionInput,
  validateDispatchInput,
  validateListDecisionsInput,
  validateReportInput,
  validateRequestDecisionInput,
  type TaskFlowMcpTools,
  type ToolResult,
} from '../src/mcp.ts'
import { NO_REPLY_HINT } from '../src/protocol.ts'

function fakeTools(overrides: Partial<TaskFlowMcpTools> = {}): TaskFlowMcpTools & { calls: unknown[] } {
  const calls: unknown[] = []
  return {
    calls,
    async dispatch(input) {
      calls.push({ tool: 'dispatch', input })
      return { ok: true, chatId: 'chat-target', messageId: 'msg-1' }
    },
    async report(input) {
      calls.push({ tool: 'report', input })
      return { ok: true, messageId: 'msg-report-1', binding: { targetChatId: input.chatId } }
    },
    async requestDecision(input) {
      calls.push({ tool: 'requestDecision', input })
      return { ok: true, decisionId: 'dec-1', status: 'open' }
    },
    async answerDecision(input) {
      calls.push({ tool: 'answerDecision', input })
      return { ok: true, decisionId: input.decisionId, status: 'resolved' }
    },
    async closeDownstream(input) {
      calls.push({ tool: 'closeDownstream', input })
      return { ok: true, chatId: input.chatId, status: 'closed' }
    },
    ...overrides,
  }
}

test('dispatch validation rejects missing fields, unknown keys, oversized strings and control chars', () => {
  assert.equal(
    validateDispatchInput({ sessionId: 'chat-root', targetBot: 'PM', roleTopic: '调研', body: '做调研' }).ok,
    true,
  )
  assert.equal(validateDispatchInput({ sessionId: 'chat-root' }).ok, false)
  assert.equal(
    validateDispatchInput({
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '调研',
      body: '做调研',
      extra: true,
    }).ok,
    false,
  )
  assert.equal(
    validateDispatchInput({
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: 'x'.repeat(201),
      body: '做调研',
    }).ok,
    false,
  )
  assert.equal(
    validateDispatchInput({
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '调研',
      body: 'bad\0body',
    }).ok,
    false,
  )
  assert.equal(
    validateDispatchInput({
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '调研',
      body: '多行正文\n第二行\t缩进\r\n结束',
    }).ok,
    true,
    'multi-line body allows newline/tab/CR',
  )
  assert.equal(
    validateDispatchInput({
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '调\n研',
      body: '做调研',
    }).ok,
    false,
    'single-line roleTopic rejects newlines',
  )
  assert.equal(
    validateDispatchInput({
      sessionId: 'chat-root',
      targetBot: 'PM',
      roleTopic: '调研',
      body: 'bad\u0007bell',
    }).ok,
    false,
    'unprintable control chars are rejected even in multi-line fields',
  )
  const oversized = validateDispatchInput({
    sessionId: 'chat-root',
    targetBot: 'PM',
    roleTopic: '调研',
    body: 'x'.repeat(8001),
  })
  assert.equal(oversized.ok, false)
  assert.match(oversized.ok ? '' : oversized.error, /安全投递上限.*压缩正文或落盘/)
})

test('request_decision validation enforces ask <= 140, option limits, unique labels and recommended', () => {
  const base = {
    sessionId: 'chat-root',
    chatId: 'chat-pm',
    ask: '要不要合并',
    options: [{ label: '合并', detail: '直接合并' }, { label: '先观察' }],
  }
  assert.equal(validateRequestDecisionInput(base).ok, true)
  assert.equal(validateRequestDecisionInput({ ...base, ask: 'x'.repeat(141) }).ok, false)
  assert.equal(
    validateRequestDecisionInput({ ...base, ask: 'a' + '😀'.repeat(70) }).ok,
    false,
    'ask keeps the UTF-16 cap shared with runtime.sanitizeDecisions (no lone surrogate on reload)',
  )
  assert.equal(validateRequestDecisionInput({ ...base, ask: 'a' + '😀'.repeat(69) }).ok, true)
  assert.equal(validateRequestDecisionInput({ ...base, options: [] }).ok, false)
  assert.equal(
    validateRequestDecisionInput({ ...base, options: Array.from({ length: 9 }, (_, i) => ({ label: `o${i}` })) }).ok,
    false,
  )
  assert.equal(
    validateRequestDecisionInput({ ...base, options: [{ label: 'A' }, { label: 'A' }] }).ok,
    false,
  )
  assert.equal(validateRequestDecisionInput({ ...base, recommended: '不存在' }).ok, false)
  assert.equal(validateRequestDecisionInput({ ...base, recommended: '合并' }).ok, true)
  assert.equal(validateRequestDecisionInput({ ...base, multi: 'yes' }).ok, false)
  assert.equal(validateRequestDecisionInput({ ...base, context: 'x'.repeat(2001) }).ok, false)
  const fullContext = '背'.repeat(2000)
  const contextResult = validateRequestDecisionInput({ ...base, context: ` ${fullContext} ` })
  assert.equal(contextResult.ok, true)
  assert.equal(contextResult.ok && contextResult.value.context, fullContext)
  const emoji1001 = '😀'.repeat(1001)
  const emoji2000 = '😀'.repeat(2000)
  const emoji2001 = '😀'.repeat(2001)
  assert.equal(validateRequestDecisionInput({ ...base, context: emoji1001 }).ok, true, '1001 emoji = 1001 code points')
  const emojiContext = validateRequestDecisionInput({ ...base, context: emoji2000 })
  assert.equal(emojiContext.ok, true)
  assert.equal(emojiContext.ok && emojiContext.value.context, emoji2000, '2000 emoji are not truncated')
  assert.equal(validateRequestDecisionInput({ ...base, context: emoji2001 }).ok, false, '2001 emoji rejected')
  assert.equal(validateRequestDecisionInput({ ...base, unknown: 1 }).ok, false)
  assert.equal(
    validateRequestDecisionInput({ ...base, context: '第一行\n第二行\t补充' }).ok,
    true,
    'multi-line context allows newline/tab',
  )
  assert.equal(validateRequestDecisionInput({ ...base, context: 'bad\0context' }).ok, false)
  assert.equal(validateRequestDecisionInput({ ...base, ask: '要不要\n合并' }).ok, false)
})

test('answer_decision and close_downstream validation reject bad shapes', () => {
  assert.equal(validateAnswerDecisionInput({ decisionId: 'dec-1', answer: '合并' }).ok, true)
  assert.equal(validateAnswerDecisionInput({ decisionId: '', answer: '合并' }).ok, false)
  assert.equal(validateAnswerDecisionInput({ decisionId: 'dec-1' }).ok, false)
  assert.equal(validateAnswerDecisionInput({ decisionId: 'dec-1', answer: '合并', extra: 1 }).ok, false)
  assert.equal(validateAnswerDecisionInput({ decisionId: 'dec-1', answer: '第一行\n第二行\t补充' }).ok, true)
  const oversizedAnswer = validateAnswerDecisionInput({ decisionId: 'dec-1', answer: 'x'.repeat(2001) })
  assert.equal(oversizedAnswer.ok, false)
  assert.match(oversizedAnswer.ok ? '' : oversizedAnswer.error, /安全投递上限.*压缩正文或落盘/)
  const fullAnswer = '答'.repeat(2000)
  const answerResult = validateAnswerDecisionInput({ decisionId: 'dec-1', answer: ` ${fullAnswer} ` })
  assert.equal(answerResult.ok, true)
  assert.equal(answerResult.ok && answerResult.value.answer, fullAnswer)
  assert.equal(validateAnswerDecisionInput({ decisionId: 'dec-1', answer: '😀'.repeat(1001) }).ok, true)
  const emojiAnswer = validateAnswerDecisionInput({ decisionId: 'dec-1', answer: '😀'.repeat(2000) })
  assert.equal(emojiAnswer.ok, true)
  assert.equal(emojiAnswer.ok && emojiAnswer.value.answer, '😀'.repeat(2000))
  assert.equal(validateAnswerDecisionInput({ decisionId: 'dec-1', answer: '😀'.repeat(2001) }).ok, false)
  assert.equal(validateAnswerDecisionInput({ decisionId: 'dec-1', answer: 'bad\0answer' }).ok, false)
  assert.equal(validateAnswerDecisionInput({ decisionId: 'dec-1', answer: 'bad\u0007answer' }).ok, false)
  assert.equal(validateCloseDownstreamInput({ chatId: 'chat-pm' }).ok, true)
  assert.equal(validateCloseDownstreamInput({ chatId: '' }).ok, false)
  assert.equal(validateCloseDownstreamInput({ chatId: 'chat-pm', bogus: true }).ok, false)
})

test('report validation enforces required fields, kind enum, length caps and control chars', () => {
  assert.equal(validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm', body: '完成了' }).ok, true)
  const withDefault = validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm', body: '完成了' })
  assert.equal(withDefault.ok && withDefault.value.kind, 'final', 'kind defaults to final')
  assert.equal(validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm' }).ok, false)
  assert.equal(validateReportInput({ sessionId: '', chatId: 'chat-pm', body: 'x' }).ok, false)
  assert.equal(validateReportInput({ sessionId: 'chat-root', chatId: '', body: 'x' }).ok, false)
  assert.equal(validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm', body: '' }).ok, false)
  assert.equal(
    validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm', body: 'x'.repeat(8001) }).ok,
    false,
  )
  assert.equal(
    validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm', body: 'x', kind: 'done' }).ok,
    false,
    'kind must be one of progress/final/blocked',
  )
  assert.equal(
    validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm', body: 'x', kind: 'progress' }).ok,
    true,
  )
  assert.equal(
    validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm', body: 'x', subject: 'x'.repeat(201) }).ok,
    false,
  )
  assert.equal(
    validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm', body: 'x', sourceBot: 'x'.repeat(129) }).ok,
    false,
  )
  assert.equal(
    validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm', body: 'x', notify: 'yes' }).ok,
    false,
    'notify must be a boolean',
  )
  assert.equal(
    validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm', body: 'x', notify: null }).ok,
    false,
    'notify:null is rejected like multi is, not coerced to undefined',
  )
  const progressNotify = validateReportInput({
    sessionId: 'chat-root',
    chatId: 'chat-pm',
    body: 'x',
    kind: 'progress',
    notify: true,
  })
  assert.equal(progressNotify.ok, true)
  assert.equal(progressNotify.ok && progressNotify.value.notify, true)
  assert.equal(
    validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm', body: 'x', extra: 1 }).ok,
    false,
  )
  assert.equal(
    validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm', body: '第一行\n第二行\t补充' }).ok,
    true,
    'multi-line body allows newline/tab',
  )
  assert.equal(
    validateReportInput({ sessionId: 'chat-root', chatId: 'chat-pm', body: 'bad\0body' }).ok,
    false,
  )
})

test('parseQuestionForDecision reads the needs-you question card structure', () => {
  const parsed = parseQuestionForDecision(
    {
      text: '请选择发布策略',
      decisions: [
        {
          question: '是否切换灰度方案？',
          multi: true,
          replies: [
            { label: '切换', detail: '先 10% 流量', recommended: true },
            { label: '保持'},
            { label: '切换' },
          ],
        },
      ],
    },
    'fallback title',
  )
  assert.equal(parsed.ask, '是否切换灰度方案？')
  assert.deepEqual(parsed.options, [
    { label: '切换', detail: '先 10% 流量' },
    { label: '保持' },
  ])
  assert.equal(parsed.recommended, '切换')
  assert.equal(parsed.multi, true)
  assert.equal(parsed.context, '请选择发布策略')
  const fallback = parseQuestionForDecision(null, '只有标题')
  assert.equal(fallback.ask, '只有标题')
  assert.deepEqual(fallback.options, [])
})

test('parseQuestionForDecision truncates 2001 emoji to 2000 code points without splitting surrogates', () => {
  const parsed = parseQuestionForDecision(
    {
      text: '😀'.repeat(2001),
      decisions: [{ question: '要不要合并', replies: [{ label: '合并' }] }],
    },
    'fallback',
  )
  assert.equal(parsed.context, '😀'.repeat(2000))
  assert.equal(parsed.context?.length, 4000)
})

test('decision handoff body carries the machine-readable payload and standard card steps', () => {
  const body = buildDecisionHandoffBody({
    decisionId: 'dec-1',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '要不要合并',
    options: [{ label: '合并', detail: '直接合并' }, { label: '先观察' }],
    recommended: '合并',
    context: '测试背景',
  })
  assert.match(body, /\[task-flow:decision\]/)
  assert.match(body, /orca bot item add/)
  assert.match(body, /orca bot item set <n> --status needs-you/)
  assert.match(body, /taskflow_answer_decision/)
  assert.equal((body.match(/```json/g) ?? []).length, 1, 'one JSON block only, never double-written')
  const jsonMatch = body.match(/```json\n([^\n]+)\n```/)
  assert.ok(jsonMatch, 'the compact JSON payload is present')
  const payload = JSON.parse(jsonMatch![1]!) as Record<string, unknown>
  assert.deepEqual(payload, {
    decisionId: 'dec-1',
    sessionId: 'chat-root',
    sourceBot: 'PM',
    sourceChatId: 'chat-pm',
    ask: '要不要合并',
    options: [{ label: '合并', detail: '直接合并' }, { label: '先观察' }],
    recommended: '合并',
    context: '测试背景',
  })
  assert.equal(body.includes('来源下游会话：'), false, 'the old prose duplicate is gone')
  assert.doesNotMatch(body, /\n\s+"decisionId"/, 'no pretty-printed duplicate JSON')
})

test('decision handoff card steps use placeholders instead of repeating ask/context/option labels', () => {
  const body = buildDecisionHandoffBody({
    decisionId: 'dec-slim',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '是否采用方案甲',
    options: [{ label: '方案甲A', detail: '细节甲' }, { label: '方案甲B' }],
    recommended: '方案甲A',
    multi: true,
    context: '背景摘要ZZZ',
  })
  const jsonMatch = body.match(/```json\n([^\n]+)\n```/)
  assert.ok(jsonMatch, 'compact JSON payload present')
  assert.deepEqual(JSON.parse(jsonMatch![1]!), {
    decisionId: 'dec-slim',
    sessionId: 'chat-root',
    sourceBot: 'PM',
    sourceChatId: 'chat-pm',
    ask: '是否采用方案甲',
    options: [{ label: '方案甲A', detail: '细节甲' }, { label: '方案甲B' }],
    recommended: '方案甲A',
    multi: true,
    context: '背景摘要ZZZ',
  })
  const steps = body.slice((jsonMatch!.index ?? 0) + jsonMatch![0]!.length)
  assert.match(steps, /<ask>/)
  assert.match(steps, /<context摘要>/)
  assert.match(steps, /<option\.label>/)
  assert.match(steps, /\[--recommended <1-based>\]/)
  assert.match(steps, /\[--multi\]/)
  assert.match(steps, /recommended/)
  assert.match(steps, /multi: true/)
  assert.ok(
    steps.includes('不要把 `(recommended)` 写进 option label'),
    'card steps explicitly forbid writing (recommended) into option labels',
  )
  assert.equal(
    body.includes(NO_REPLY_HINT),
    false,
    'the central send layer appends the no-reply hint; the body must not duplicate it',
  )
  assert.equal(steps.includes('是否采用方案甲'), false, 'card steps do not repeat ask')
  assert.equal(steps.includes('背景摘要ZZZ'), false, 'card steps do not repeat context')
  assert.equal(steps.includes('方案甲A'), false, 'card steps do not repeat option labels')
  assert.equal(steps.includes('方案甲B'), false, 'card steps do not repeat option labels')
  assert.match(steps, /1 decisionId = 1 Item/)
  assert.match(steps, /taskflow_answer_decision/)
  assert.match(steps, /decisionId 与 answer/)
})

test('dispatch/answer_decision tool descriptions point downstream at a targeted send --to, never reply', async () => {
  const handle = createMcpMessageHandler({ tools: fakeTools() })
  const list = (await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
    result: { tools: { name: string; description: string }[] }
  }
  const byName = new Map(list.result.tools.map((tool) => [tool.name, tool.description]))
  for (const name of ['taskflow_dispatch', 'taskflow_answer_decision']) {
    const description = byName.get(name) ?? ''
    assert.match(description, /orca orchestration send --to orca_session_id:/, `${name} names the targeted return command`)
    assert.match(description, /terminal_not_found/, `${name} warns that reply fails`)
    assert.match(description, /请勿[^。]*orca orchestration reply/, `${name} tells downstream not to reply to the plugin`)
  }
})

test('report description states the downstream chatId must match/bind the sessionId', async () => {
  const handle = createMcpMessageHandler({ tools: fakeTools() })
  const list = (await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
    result: { tools: { name: string; description: string }[] }
  }
  const description = list.result.tools.find((tool) => tool.name === 'taskflow_report')?.description ?? ''
  assert.match(description, /当前下游 chatId 须命中\/绑定该 sessionId/)
})

test('JSON-RPC handler answers initialize/tools/list and rejects invalid tool input', async () => {
  const tools = fakeTools()
  const handle = createMcpMessageHandler({ tools })
  const init = (await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })) as {
    result: { serverInfo: { name: string; version: string } }
  }
  assert.equal(init.result.serverInfo.name, 'task-flow')
  assert.equal(init.result.serverInfo.version, '0.6.0')
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
  const list = (await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as {
    result: { tools: { name: string; inputSchema: { additionalProperties: boolean } }[] }
  }
  assert.deepEqual(
    list.result.tools.map((tool) => tool.name).sort(),
    [...MCP_TOOL_NAMES].sort(),
  )
  assert.ok(list.result.tools.every((tool) => tool.inputSchema.additionalProperties === false))

  const unknown = (await handle({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'nope', arguments: {} },
  })) as { error?: { code: number } }
  assert.equal(unknown.error?.code, -32602)

  const invalid = (await handle({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'taskflow_request_decision',
      arguments: { sessionId: 'chat-root', chatId: 'chat-pm', ask: 'x'.repeat(141), options: [{ label: 'A' }] },
    },
  })) as { result: { isError?: boolean; content: { text: string }[] } }
  assert.equal(invalid.result.isError, true)
  assert.equal(JSON.parse(invalid.result.content[0]!.text).ok, false)
  assert.equal(tools.calls.length, 0, 'invalid input never reaches the tool handler')

  const valid = (await handle({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: {
      name: 'taskflow_dispatch',
      arguments: { sessionId: 'chat-root', targetBot: 'PM', roleTopic: '调研', body: '做调研' },
    },
  })) as { result: { content: { text: string }[]; isError?: boolean } }
  assert.equal(valid.result.isError, undefined)
  assert.deepEqual(JSON.parse(valid.result.content[0]!.text), {
    ok: true,
    chatId: 'chat-target',
    messageId: 'msg-1',
  })
  assert.equal(tools.calls.length, 1)
})

test('decision context/answer cap is 2000 chars end-to-end through the MCP handler', async () => {
  const tools = fakeTools()
  const handle = createMcpMessageHandler({ tools })
  const list = (await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
    result: { tools: { name: string; inputSchema: { properties: Record<string, { maxLength?: number }> } }[] }
  }
  const requestTool = list.result.tools.find((tool) => tool.name === 'taskflow_request_decision')
  const answerTool = list.result.tools.find((tool) => tool.name === 'taskflow_answer_decision')
  assert.equal(requestTool?.inputSchema.properties.context?.maxLength, 2000)
  assert.equal(answerTool?.inputSchema.properties.answer?.maxLength, 2000)

  const context = '😀'.repeat(2000)
  const requestOk = (await handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'taskflow_request_decision',
      arguments: {
        sessionId: 'chat-root',
        chatId: 'chat-pm',
        ask: '要不要合并',
        options: [{ label: '合并' }],
        context: ` ${context} `,
      },
    },
  })) as { result: { isError?: boolean; content: { text: string }[] } }
  assert.equal(requestOk.result.isError, undefined)
  assert.equal((tools.calls[0] as { input: { context?: string } }).input.context, context)

  const requestTooLong = (await handle({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'taskflow_request_decision',
      arguments: {
        sessionId: 'chat-root',
        chatId: 'chat-pm',
        ask: '要不要合并',
        options: [{ label: '合并' }],
        context: '😀'.repeat(2001),
      },
    },
  })) as { result: { isError?: boolean; content: { text: string }[] } }
  assert.equal(requestTooLong.result.isError, true)
  assert.equal(JSON.parse(requestTooLong.result.content[0]!.text).ok, false)

  const answer = '😀'.repeat(2000)
  const answerOk = (await handle({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'taskflow_answer_decision',
      arguments: { decisionId: 'dec-1', answer: ` ${answer} ` },
    },
  })) as { result: { isError?: boolean; content: { text: string }[] } }
  assert.equal(answerOk.result.isError, undefined)
  assert.equal((tools.calls[1] as { input: { answer?: string } }).input.answer, answer)

  const answerTooLong = (await handle({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: {
      name: 'taskflow_answer_decision',
      arguments: { decisionId: 'dec-1', answer: '😀'.repeat(2001) },
    },
  })) as { result: { isError?: boolean; content: { text: string }[] } }
  assert.equal(answerTooLong.result.isError, true)
  assert.equal(JSON.parse(answerTooLong.result.content[0]!.text).ok, false)
  assert.equal(tools.calls.length, 2, 'oversized input never reaches the tool handler')
})

test('a tool that throws is reported as an isError result, not a crash', async () => {
  const tools = fakeTools({
    async dispatch(): Promise<ToolResult> {
      throw new Error('boom')
    },
  })
  const handle = createMcpMessageHandler({ tools })
  const answer = (await handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'taskflow_dispatch',
      arguments: { sessionId: 'chat-root', targetBot: 'PM', roleTopic: '调研', body: '做调研' },
    },
  })) as { result: { isError?: boolean; content: { text: string }[] } }
  assert.equal(answer.result.isError, true)
  assert.match(answer.result.content[0]!.text, /boom/)
})

test('taskflow_report is exposed and a valid call routes to the report handler', async () => {
  const tools = fakeTools()
  const handle = createMcpMessageHandler({ tools })
  const list = (await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
    result: { tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[] }
  }
  const reportDef = list.result.tools.find((tool) => tool.name === 'taskflow_report')
  assert.ok(reportDef, 'taskflow_report is listed')
  assert.ok('kind' in reportDef!.inputSchema.properties, 'report schema exposes kind')
  assert.ok('notify' in reportDef!.inputSchema.properties, 'report schema exposes notify')

  const answered = (await handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'taskflow_report',
      arguments: { sessionId: 'chat-root', chatId: 'chat-pm', body: '完成', kind: 'progress' },
    },
  })) as { result: { content: { text: string }[]; isError?: boolean } }
  assert.equal(answered.result.isError, undefined)
  assert.equal(JSON.parse(answered.result.content[0]!.text).ok, true)
  assert.deepEqual(tools.calls, [
    { tool: 'report', input: { sessionId: 'chat-root', chatId: 'chat-pm', body: '完成', kind: 'progress' } },
  ])

  const badKind = (await handle({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'taskflow_report', arguments: { sessionId: 'chat-root', chatId: 'chat-pm', body: 'x', kind: 'nope' } },
  })) as { result: { isError?: boolean } }
  assert.equal(badKind.result.isError, true, 'invalid kind never reaches the handler')
  assert.equal(tools.calls.length, 1)
})

test('the loopback HTTP host answers JSON-RPC, 202 for notifications and 405 for GET/DELETE', async () => {
  const tools = fakeTools()
  const server = await startTaskFlowMcpHttpServer({
    port: 0,
    handleMessage: createMcpMessageHandler({ tools }),
  })
  assert.ok(server)
  if (!server) return
  try {
    const post = (body: unknown) =>
      fetch(server.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    assert.equal(init.status, 200)
    assert.equal(((await init.json()) as { result: { serverInfo: { name: string } } }).result.serverInfo.name, 'task-flow')
    const notification = await post({ jsonrpc: '2.0', method: 'notifications/initialized' })
    assert.equal(notification.status, 202)
    const get = await fetch(server.url, { method: 'GET' })
    assert.equal(get.status, 405)
    assert.equal(get.headers.get('allow'), 'POST')
  } finally {
    await server.close()
  }
})


test('the loopback HTTP host enforces JSON content type, body cap and request timeouts', async () => {
  assert.ok(MCP_HEADERS_TIMEOUT_MS > 0 && MCP_REQUEST_TIMEOUT_MS > 0)
  const server = await startTaskFlowMcpHttpServer({
    port: 0,
    handleMessage: createMcpMessageHandler({ tools: fakeTools() }),
  })
  assert.ok(server)
  if (!server) return
  try {
    const initBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    const wrongType = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: initBody,
    })
    assert.equal(wrongType.status, 415)
    const missingType = await fetch(server.url, { method: 'POST', body: initBody })
    assert.equal(missingType.status, 415)
    const withCharset = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: initBody,
    })
    assert.equal(withCharset.status, 200)

    // A client that declares/writes more than the cap gets 413 immediately without finishing the body.
    const url = new URL(server.url)
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: url.hostname,
          port: Number(url.port),
          path: url.pathname,
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': String(MAX_MCP_BODY_BYTES + 1024),
          },
        },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
          req.destroy()
        },
      )
      req.on('error', (error) => {
        // The server may destroy the socket right after flushing 413; either way it must not hang.
        if ((error as NodeJS.ErrnoException).code === 'ECONNRESET') resolve(413)
        else reject(error)
      })
      req.write(Buffer.alloc(MAX_MCP_BODY_BYTES + 10, 0x20))
      // Deliberately never call req.end(): the server must answer before the body completes.
    })
    assert.equal(status, 413)
  } finally {
    await server.close()
  }
})


test('v0.15.0 decision tools: strict schemas and unwired validation for list/dismiss', async () => {
  assert.ok(MCP_TOOL_NAMES.includes('taskflow_list_decisions'))
  assert.ok(MCP_TOOL_NAMES.includes('taskflow_dismiss_decision'))
  assert.deepEqual(validateListDecisionsInput({ sessionId: 'chat-root' }), {
    ok: true,
    value: { sessionId: 'chat-root' },
  })
  assert.equal(validateListDecisionsInput({ sessionId: 'chat-root', extra: 1 }).ok, false)
  assert.equal(validateListDecisionsInput({}).ok, false)
  assert.equal(validateListDecisionsInput({ sessionId: '' }).ok, false)

  assert.deepEqual(
    validateDismissDecisionInput({ decisionId: 'dec-1', reason: '已被新消息替代' }),
    { ok: true, value: { decisionId: 'dec-1', reason: '已被新消息替代' } },
  )
  assert.deepEqual(
    validateDismissDecisionInput({
      decisionId: 'dec-1',
      reason: '原因',
      sessionId: 'chat-root',
      notifyDownstream: false,
    }),
    {
      ok: true,
      value: { decisionId: 'dec-1', reason: '原因', sessionId: 'chat-root', notifyDownstream: false },
    },
  )
  assert.equal(validateDismissDecisionInput({ decisionId: 'dec-1' }).ok, false)
  assert.equal(validateDismissDecisionInput({ decisionId: 'dec-1', reason: 'x'.repeat(501) }).ok, false)
  assert.equal(
    validateDismissDecisionInput({ decisionId: 'dec-1', reason: '原因', notifyDownstream: 'yes' }).ok,
    false,
  )
  assert.equal(
    validateDismissDecisionInput({ decisionId: 'dec-1', reason: '原因', extra: true }).ok,
    false,
  )

  const handle = createMcpMessageHandler({ tools: fakeTools() })
  const listed = (await handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'taskflow_list_decisions', arguments: { sessionId: 'chat-root' } },
  })) as { result: { isError?: boolean; content: { text: string }[] } }
  assert.equal(listed.result.isError, true)
  assert.match(listed.result.content[0]!.text, /决策查询服务未接线/)

  const dismissed = (await handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'taskflow_dismiss_decision', arguments: { decisionId: 'dec-1', reason: '替代' } },
  })) as { result: { isError?: boolean; content: { text: string }[] } }
  assert.equal(dismissed.result.isError, true)
  assert.match(dismissed.result.content[0]!.text, /决策作废服务未接线/)
})

test('v0.15.0 decision tools route valid calls to wired handlers without sending upstream on invalid input', async () => {
  const calls: unknown[] = []
  const tools = fakeTools({
    async listDecisions(input) {
      calls.push({ tool: 'list', input })
      return { ok: true, decisions: [] }
    },
    async dismissDecision(input) {
      calls.push({ tool: 'dismiss', input })
      return { ok: true, decisionId: input.decisionId, status: 'dismissed' }
    },
  })
  const handle = createMcpMessageHandler({ tools })
  const listed = (await handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'taskflow_list_decisions', arguments: { sessionId: 'chat-root' } },
  })) as { result: { isError?: boolean; content: { text: string }[] } }
  assert.equal(listed.result.isError, undefined)
  assert.deepEqual(JSON.parse(listed.result.content[0]!.text), { ok: true, decisions: [] })

  const invalid = (await handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'taskflow_dismiss_decision', arguments: { decisionId: 'dec-1' } },
  })) as { result: { isError?: boolean; content: { text: string }[] } }
  assert.equal(invalid.result.isError, true)
  assert.equal(calls.length, 1, 'invalid input never reaches dismissDecision')

  const dismissed = (await handle({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'taskflow_dismiss_decision',
      arguments: { decisionId: 'dec-1', reason: '已被替代', notifyDownstream: false },
    },
  })) as { result: { content: { text: string }[]; isError?: boolean } }
  assert.equal(dismissed.result.isError, undefined)
  assert.deepEqual(calls.at(-1), {
    tool: 'dismiss',
    input: { decisionId: 'dec-1', reason: '已被替代', notifyDownstream: false },
  })
})

test('#83 decision handoff explicitly forbids merging multiple decisions into one existing item', () => {
  const body = buildDecisionHandoffBody({
    decisionId: 'dec-merge',
    sessionId: 'chat-root',
    targetChatId: 'chat-pm',
    targetBot: 'PM',
    ask: '要不要合并',
    options: [{ label: '合并' }],
  })
  assert.ok(
    body.includes(
      '每条 decisionId 必须单独新建 1 条独立 Item（1 decisionId = 1 Item）；严禁将多条决策合并为多个 --ask 写入已有主 Item。',
    ),
  )
  assert.match(body, /1 decisionId = 1 Item/)
  assert.match(body, /严禁将多条决策合并为多个 --ask 写入已有主 Item/)
})
