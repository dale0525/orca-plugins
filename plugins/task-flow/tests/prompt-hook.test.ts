import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  appendOrchestratorStateHint,
  buildCleanupBlock,
  buildOrchestratorStateHint,
  buildOwnerAnswerBlock,
  buildProtocolBlock,
  decidePromptHook,
  detectOwnerAnswerPrompt,
  extractOriginSessionIds,
  injectBlock,
  isCleanupDispatch,
  isReportRelayPrompt,
  shouldAppendOrchestratorHint,
  type PromptHookContext,
  type PromptHookEvent,
} from '../src/prompt-hook.ts'
import { buildOwnerAnswerMessage } from '../src/mobile-chat.ts'
import { CLEANUP_MARKER, CLEANUP_PROTOCOL_MARKER, DOWNGRADE_MARKER, ORCHESTRATOR_STATE_MARKER, OWNER_ANSWER_MARKER, OWNER_ANSWER_PROTOCOL_MARKER, PROTOCOL_MARKER, REPORT_MARKER, WATCHDOG_ESCALATE_MARKER, WATCHDOG_MARKER, buildReturnCommandHint, buildReturnGuidance } from '../src/protocol.ts'

const DISPATCH = [
  '──── From: ORCA_SESSION_ID:1111-2222 (orca_session_id:chat-root) (handoff) ────',
  'Subject: 开发任务',
  '',
  '请实现 task-flow 后端。',
].join('\n')

function event(prompt: string, inputKind: PromptHookEvent['inputKind'] = 'orchestration'): PromptHookEvent {
  return { agent: 'pi', terminalId: 'term-1', prompt, inputKind }
}

function context(patch: Partial<PromptHookContext> = {}): PromptHookContext {
  return {
    enabled: true,
    orchestratorBot: 'Orch',
    orchestratorChatIds: ['chat-root'],
    chainChatIds: ['chat-pm'],
    ...patch,
  }
}

test('origin session ids are read from either spelling in the dispatch preamble', () => {
  assert.deepEqual(extractOriginSessionIds(DISPATCH), ['chat-root'])
  assert.deepEqual(
    extractOriginSessionIds('From: ORCA_SESSION_ID:ABC-123 (orca_session_id:abc-123)'),
    ['abc-123'],
  )
  assert.deepEqual(extractOriginSessionIds('没有会话标记'), [])
})

test('cleanup dispatches are recognised by their deterministic marker only', () => {
  assert.equal(isCleanupDispatch(`${CLEANUP_MARKER} 关闭会话`), true)
  assert.equal(isCleanupDispatch('──── From: PLUGIN:TASK-FLOW (plugin:task-flow) (handoff) ────\nSubject: [上游清理] 关闭会话\n正文'), true)
  assert.equal(isCleanupDispatch('[小秘书清理] 关闭会话'), true)
  assert.equal(isCleanupDispatch('[task-flow:cleanup] 关闭会话'), true)
  assert.equal(isCleanupDispatch('[orchestrator:cleanup] 关闭会话'), true)
  assert.equal(isCleanupDispatch('请关闭本会话'), false, 'prose without a marker is never cleanup')
  assert.equal(
    isCleanupDispatch('──── From: X (orca_session_id:chat-root) (handoff) ────\nSubject: [orchestrator:cleanup] 关闭会话\n正文'),
    true,
  )
  assert.equal(
    isCleanupDispatch('──── From: X (orca_session_id:chat-root) (handoff) ────\nSubject: 开发任务\n\n请关闭本会话名下所有未关闭的 Item'),
    false,
    'prose alone never marks a cleanup dispatch',
  )
  assert.equal(isCleanupDispatch('请实现 task-flow 后端。'), false)
})

test('the two protocol blocks are deterministic and marked', () => {
  assert.equal(buildProtocolBlock(), buildProtocolBlock())
  assert.ok(buildProtocolBlock().startsWith(PROTOCOL_MARKER))
  const protocolBlock = buildProtocolBlock('chat-root')
  assert.match(protocolBlock, /orca orchestration send --to orca_session_id:chat-root/)
  assert.match(protocolBlock, /若来信方为 plugin:task-flow/)
  assert.match(protocolBlock, /terminal_not_found/)
  assert.doesNotMatch(protocolBlock, /必须用 `orca orchestration reply`/, 'the block never tells a downstream bot to reply to the plugin')
  assert.match(protocolBlock, /planned/)
  for (const tool of [
    'taskflow_request_decision',
    'taskflow_dispatch',
    'taskflow_answer_decision',
    'taskflow_close_downstream',
  ]) {
    assert.ok(protocolBlock.includes(tool), `protocol names ${tool}`)
  }
  assert.ok(protocolBlock.includes(DOWNGRADE_MARKER))
  const cleanupBlock = buildCleanupBlock('chat-root')
  assert.ok(cleanupBlock.startsWith(CLEANUP_PROTOCOL_MARKER))
  assert.match(cleanupBlock, /orca orchestration send --to orca_session_id:chat-root/)
  assert.match(cleanupBlock, /若来信方为 plugin:task-flow/)
  assert.match(cleanupBlock, /terminal_not_found/)
  assert.match(cleanupBlock, /orca bot item done/)
  assert.match(cleanupBlock, /结束本轮/)
})

test('return guidance prefers taskflow_report and keeps the send --to command as the fallback', () => {
  const protocolBlock = buildProtocolBlock('chat-root')
  assert.match(protocolBlock, /taskflow_report/, 'the protocol names taskflow_report first')
  assert.match(protocolBlock, /仅当工具不可用时/, 'the protocol states the fallback condition')
  assert.match(protocolBlock, /orca orchestration send --to orca_session_id:chat-root/, 'the fallback send command is kept')

  const cleanupBlock = buildCleanupBlock('chat-root')
  assert.match(cleanupBlock, /taskflow_report/)
  assert.match(cleanupBlock, /orca orchestration send --to orca_session_id:chat-root/)

  const hint = buildReturnCommandHint('chat-root')
  assert.match(hint, /taskflow_report\(sessionId='chat-root'/, 'the dispatch hint steers downstream to taskflow_report')
  assert.match(hint, /仅当 MCP 工具不可用时/, 'the hint names the fallback condition')
  assert.match(hint, /orca orchestration send --to orca_session_id:chat-root --type handoff/, 'the fallback send command is preserved')
  assert.match(hint, /terminal_not_found/)
  assert.match(hint, /ORCA_AGENT_SESSION_ID/, 'the hint prefers the platform-injected session id env')
  assert.match(hint, /orca bot chats --json/, 'the hint explains the CLI fallback to verify the chat id')
  assert.match(hint, /^【回传与勿回复（先读）】/, 'guidance is a compact head block, not a tail paragraph')
})

test('a plugin-relayed taskflow_report is treated as a downstream relay, not a new dispatch', () => {
  const report = [
    '──── From: PLUGIN:TASK-FLOW (plugin:task-flow) (handoff) ────',
    `Subject: ${REPORT_MARKER} 来自「PM」：最终交付`,
    '',
    '最终交付',
    '来源 Bot：PM',
    '',
    '任务已完成。',
  ].join('\n')
  const decision = decidePromptHook(event(report), context())
  assert.equal(decision.action, 'pass', 'the report never receives the downstream protocol block')
  if (decision.action === 'pass') assert.match(decision.reason, /回传转达/)
  assert.equal(shouldAppendOrchestratorHint(report), true, 'the orchestrator still records the relay with the three-state hint')
})

test('isReportRelayPrompt keys on the Subject marker, so prose mentioning the marker never misfires', () => {
  const report = [
    '──── From: PLUGIN:TASK-FLOW (plugin:task-flow) (handoff) ────',
    `Subject: ${REPORT_MARKER} 来自「PM」：阶段进展`,
    '',
    '阶段进展·后台继续',
  ].join('\n')
  assert.equal(isReportRelayPrompt(report), true)

  // A normal in-chain dispatch whose BODY merely mentions the report marker is not a relay.
  const proseMention = [
    '──── From: ORCA_SESSION_ID:1111 (orca_session_id:chat-root) (handoff) ────',
    'Subject: 开发任务',
    '',
    `请实现后端，交付时可用 ${REPORT_MARKER} 回传。`,
  ].join('\n')
  assert.equal(isReportRelayPrompt(proseMention), false, 'a body-only mention is not a report relay')
  assert.equal(shouldAppendOrchestratorHint(proseMention), false, 'a body-only mention never gets the report hint')
  const decision = decidePromptHook(event(proseMention), context())
  assert.equal(decision.action, 'inject', 'a real in-chain dispatch still gets the protocol block')
  if (decision.action === 'inject') assert.equal(decision.kind, 'protocol')

  // A plugin:task-flow cleanup dispatch is not a report relay either.
  const cleanup = [
    '──── From: PLUGIN:TASK-FLOW (plugin:task-flow) (handoff) ────',
    'Subject: [task-flow:cleanup] 关闭会话',
    '',
    '请关闭本会话名下所有未关闭的 Item。',
  ].join('\n')
  assert.equal(isReportRelayPrompt(cleanup), false)
})

test('injection is idempotent and keeps the original prompt byte for byte', () => {
  const block = buildProtocolBlock()
  const once = injectBlock(DISPATCH, block)
  assert.ok(once.startsWith(DISPATCH.trimEnd()))
  assert.equal(injectBlock(once, block), once)
})

test('the hook stays out of the way when it is off, unconfigured, or not a dispatch', () => {
  assert.equal(decidePromptHook(event(DISPATCH), context({ enabled: false })).action, 'pass')
  assert.equal(decidePromptHook(event(DISPATCH), context({ orchestratorBot: '   ' })).action, 'pass')
  assert.equal(decidePromptHook(event(DISPATCH, 'driving'), context()).action, 'pass')
  assert.equal(decidePromptHook(event(DISPATCH, 'launch'), context()).action, 'pass')
  assert.equal(decidePromptHook(event('随便一句话'), context()).action, 'pass')
  assert.equal(
    decidePromptHook(
      event('──── From: ORCA_SESSION_ID:9999 (orca_session_id:chat-other) (handoff) ────\n任务'),
      context(),
    ).action,
    'pass',
  )
  assert.equal(
    decidePromptHook(event(DISPATCH), context({ orchestratorChatIds: [], chainChatIds: [] })).action,
    'pass',
    'without a known chain the hook must not guess',
  )
})

test('a chain dispatch gets the keep-alive protocol block', () => {
  const decision = decidePromptHook(event(DISPATCH), context())
  assert.equal(decision.action, 'inject')
  if (decision.action !== 'inject') return
  assert.equal(decision.kind, 'protocol')
  assert.ok(decision.prompt.includes(PROTOCOL_MARKER))
  assert.ok(decision.prompt.includes('请实现 task-flow 后端。'))
  assert.match(decision.prompt, /orca orchestration send --to orca_session_id:chat-root/)
  assert.match(decision.prompt, /若来信方为 plugin:task-flow/)
  assert.match(decision.prompt, /terminal_not_found/)
})

test('a chain dispatch from a known downstream session also gets the block', () => {
  const prompt = '──── From: ORCA_SESSION_ID:3333 (orca_session_id:chat-pm) (handoff) ────\n继续'
  const decision = decidePromptHook(event(prompt), context())
  assert.equal(decision.action, 'inject')
})

test('a cleanup dispatch gets the cleanup block instead', () => {
  const prompt = `──── From: ORCA_SESSION_ID:1111 (orca_session_id:chat-root) (handoff) ────\n${CLEANUP_MARKER} 关闭会话\n请关闭名下所有未关闭的 Item。`
  const decision = decidePromptHook(event(prompt), context())
  assert.equal(decision.action, 'inject')
  if (decision.action !== 'inject') return
  assert.equal(decision.kind, 'cleanup')
  assert.ok(decision.prompt.includes(CLEANUP_MARKER))
  assert.ok(decision.prompt.includes('立即结束本轮回复'))
  assert.match(decision.prompt, /orca orchestration send --to orca_session_id:chat-root/)
  assert.match(decision.prompt, /若来信方为 plugin:task-flow/)
})

test('a plugin:task-flow cleanup dispatch gets the plugin cleanup block, with no reply --id instruction', () => {
  const pluginBlock = buildCleanupBlock(undefined, { senderIsPlugin: true })
  assert.match(pluginBlock, /请勿[^。]*orca orchestration reply/)
  assert.match(pluginBlock, /terminal_not_found/)
  assert.doesNotMatch(pluginBlock, /orca orchestration reply --id/)
  assert.doesNotMatch(pluginBlock, /已回收/)

  const prompt = [
    '──── From: PLUGIN:TASK-FLOW (plugin:task-flow) (handoff) ────',
    'Subject: [task-flow:cleanup] 关闭会话',
    '',
    '请关闭本会话名下所有未关闭的 Item。',
    "[Reply: orca orchestration reply --id msg-plugin-1 --from orca_session_id:chat-down --body '...']",
  ].join('\n')
  const decision = decidePromptHook(event(prompt), context())
  assert.equal(decision.action, 'inject')
  if (decision.action !== 'inject') return
  assert.equal(decision.kind, 'cleanup')
  assert.ok(decision.prompt.includes(CLEANUP_PROTOCOL_MARKER))
  assert.match(decision.prompt, /请勿[^。]*orca orchestration reply/)
})

test('an ordinary Bot cleanup quoting marker+intro lines or the old plugin block still gets reply --id', () => {
  const oldPluginBlock = buildCleanupBlock(undefined, { senderIsPlugin: true })
  const prompt = [
    '──── From: ORCA_SESSION_ID:2222 (orca_session_id:chat-root) (handoff) ────',
    'Subject: [上游清理] 关闭会话',
    '',
    '转引旧协议块：',
    CLEANUP_PROTOCOL_MARKER,
    '本次派发是清理关闭指令，请按以下确定性顺序执行，然后结束本轮：',
    oldPluginBlock,
    "[Reply: orca orchestration reply --id msg-current-88 --from orca_session_id:chat-down --body '...']",
  ].join('\n')
  const decision = decidePromptHook(event(prompt), context())
  assert.equal(decision.action, 'inject')
  if (decision.action !== 'inject') return
  assert.equal(decision.kind, 'cleanup')
  assert.match(decision.prompt, /orca orchestration reply --id msg-current-88 --body '已回收'/)
  const botBlock = buildCleanupBlock('chat-root', { senderIsPlugin: false, messageId: 'msg-current-88' })
  const quotedTail = `${DISPATCH}\n\n${oldPluginBlock}`
  assert.notEqual(injectBlock(quotedTail, botBlock), quotedTail, 'a different old block at the tail is not the expected current block')
  const quotedMiddle = `${DISPATCH}\n\n${oldPluginBlock}\n\n尾注`
  assert.notEqual(injectBlock(quotedMiddle, oldPluginBlock), quotedMiddle, 'a block in the middle never suppresses injection')
})

test('an ordinary Bot forwarding a cleanup protocol marker still gets the reply --id cleanup block', () => {
  const prompt = [
    '──── From: ORCA_SESSION_ID:2222 (orca_session_id:chat-root) (handoff) ────',
    'Subject: [上游清理] 关闭会话',
    '',
    `${CLEANUP_PROTOCOL_MARKER} 这是下游转来的清理日志`,
    '1. 把本会话名下所有未关闭的 Item 逐个关闭。',
    "[Reply: orca orchestration reply --id msg-quoted-9 --from orca_session_id:chat-down --body '...']",
  ].join('\n')
  const decision = decidePromptHook(event(prompt), context())
  assert.equal(decision.action, 'inject')
  if (decision.action !== 'inject') return
  assert.equal(decision.kind, 'cleanup')
  assert.match(decision.prompt, /orca orchestration reply --id msg-quoted-9 --body '已回收'/)
  assert.match(decision.prompt, /已回收/)
  const quoted = `${DISPATCH}\n\n日志引用：${CLEANUP_PROTOCOL_MARKER}`
  assert.notEqual(injectBlock(quoted, buildCleanupBlock('chat-root')), quoted, 'injectBlock keys on the complete block, not a prose quote')
})

test('a canonical cleanup body carrying the cleanup protocol marker is not re-injected', () => {
  const prompt = [
    '──── From: PLUGIN:TASK-FLOW (plugin:task-flow) (handoff) ────',
    'Subject: [task-flow:cleanup] 关闭会话',
    '',
    `${CLEANUP_MARKER} ${CLEANUP_PROTOCOL_MARKER} 关闭会话`,
    '1. 把本会话名下所有未关闭的 Item 逐个关闭。',
  ].join('\n')
  const decision = decidePromptHook(event(prompt), context())
  assert.equal(decision.action, 'pass')
  if (decision.action === 'pass') assert.match(decision.reason, /已包含协议标记/)
})

test('a bot-originated cleanup dispatch requires an in-session reply --id to settle open_bot_requests', () => {
  const prompt = [
    '──── From: ORCA_SESSION_ID:2222 (orca_session_id:chat-root) (handoff) ────',
    'Subject: [上游清理] 关闭会话',
    '',
    '请关闭本会话名下所有未关闭的 Item。',
    "[Reply: orca orchestration reply --id msg-cleanup-77 --from orca_session_id:chat-down --body '...']",
  ].join('\n')
  const decision = decidePromptHook(event(prompt), context())
  assert.equal(decision.action, 'inject')
  if (decision.action !== 'inject') return
  assert.equal(decision.kind, 'cleanup')
  assert.match(decision.prompt, /orca orchestration reply --id msg-cleanup-77 --body '已回收'/)
  assert.match(decision.prompt, /已回收/)
  assert.match(decision.prompt, /必须由本会话发出/)
})

test('a bot cleanup dispatch without a message id falls back to the inbox lookup', () => {
  const prompt = [
    '──── From: ORCA_SESSION_ID:2222 (orca_session_id:chat-root) (handoff) ────',
    'Subject: [小秘书清理] 关闭会话',
    '',
    '关闭本会话。',
  ].join('\n')
  const decision = decidePromptHook(event(prompt), context())
  assert.equal(decision.action, 'inject')
  if (decision.action !== 'inject') return
  assert.match(decision.prompt, /orca orchestration inbox --limit 20 --json/)
  assert.match(decision.prompt, /orca orchestration reply --id/)
  assert.match(decision.prompt, /已回收/)
})

test('a From header naming several sessions targets the one in the chain', () => {
  const prompt =
    '──── From: ORCA_SESSION_ID:9999 (orca_session_id:chat-other) (orca_session_id:chat-root) (handoff) ────\n继续'
  const decision = decidePromptHook(event(prompt), context())
  assert.equal(decision.action, 'inject')
  if (decision.action !== 'inject') return
  assert.match(decision.prompt, /orca orchestration send --to orca_session_id:chat-root/)
  assert.doesNotMatch(decision.prompt, /orca orchestration send --to orca_session_id:chat-other/)
})

test('an already-marked prompt passes through untouched', () => {
  const injected = injectBlock(DISPATCH, buildProtocolBlock('chat-root'))
  const decision = decidePromptHook(event(injected), context())
  assert.equal(decision.action, 'pass')
  if (decision.action !== 'pass') return
  assert.match(decision.reason, /已包含协议标记/)
})

test('a downstream reply back to the orchestrator is never gated', () => {
  for (const type of ['reply', 'status', 'worker_done']) {
    const prompt = `──── From: ORCA_SESSION_ID:3333 (orca_session_id:chat-pm) (${type}) ────\nSubject: 交付完成\n\n做完了。`
    const decision = decidePromptHook(event(prompt), context())
    assert.equal(decision.action, 'pass', type)
    if (decision.action !== 'pass') continue
    assert.match(decision.reason, new RegExp(type))
  }
})

test('a session id quoted in the body does not make the prompt a chain dispatch', () => {
  const prompt = [
    '──── From: ORCA_SESSION_ID:9999 (orca_session_id:chat-other) (handoff) ────',
    'Subject: 外部任务',
    '',
    '请参考 orca_session_id:chat-root 的历史实现。',
  ].join('\n')
  assert.deepEqual(extractOriginSessionIds(prompt), ['chat-other'])
  assert.equal(decidePromptHook(event(prompt), context()).action, 'pass')
})

test('a normal task that merely says「关闭本会话」gets the protocol block, not the cleanup one', () => {
  const prompt = [
    '──── From: ORCA_SESSION_ID:1111 (orca_session_id:chat-root) (handoff) ────',
    'Subject: 重构收尾流程',
    '',
    '重构时注意：不要真的去关闭本会话，也不要清理并关闭下游。',
  ].join('\n')
  const decision = decidePromptHook(event(prompt), context())
  assert.equal(decision.action, 'inject')
  if (decision.action !== 'inject') return
  assert.equal(decision.kind, 'protocol')
  assert.ok(!decision.prompt.includes(CLEANUP_PROTOCOL_MARKER))
})

test('a health-watchdog instruction addressed to the orchestrator always passes untouched', () => {
  for (const marker of [WATCHDOG_MARKER, WATCHDOG_ESCALATE_MARKER]) {
    const prompt = [
      '──── From: ORCA_SESSION_ID:1111 (orca_session_id:chat-root) (handoff) ────',
      `Subject: ${marker} 自治处置：残留下游会话`,
      '',
      '请关闭 chat-pm 的保活 Item 并回收该会话。',
    ].join('\n')
    const decision = decidePromptHook(event(prompt), context())
    assert.equal(decision.action, 'pass', `${marker} must never be read as a downstream dispatch`)
  }
})

test('only a downstream (status)/(reply) report carries the three-state hint', () => {
  const status = DISPATCH.replace('(handoff)', '(status)')
  const reply = DISPATCH.replace('(handoff)', '(reply)')
  assert.equal(shouldAppendOrchestratorHint(status), true)
  assert.equal(shouldAppendOrchestratorHint(reply), true)
  assert.equal(shouldAppendOrchestratorHint(DISPATCH), false, 'a handoff is a dispatch, not a report')
  assert.equal(
    shouldAppendOrchestratorHint(`${WATCHDOG_MARKER} ${status}`),
    false,
    'the watchdog mail is not a downstream reply',
  )
  assert.equal(
    shouldAppendOrchestratorHint(`${WATCHDOG_ESCALATE_MARKER} ${status}`),
    false,
  )
  assert.equal(shouldAppendOrchestratorHint('没有派发头'), false)
  const cleanupReply = [
    '──── From: ORCA_SESSION_ID:1111 (orca_session_id:chat-root) (status) ────',
    `Subject: ${CLEANUP_MARKER} 关闭会话`,
    '',
    '已关闭。',
  ].join('\n')
  assert.equal(shouldAppendOrchestratorHint(cleanupReply), false, 'cleanup never gets the reply/state reminder')
})

test('a non-cleanup status whose body opens with quoted From/Subject/cleanup markers keeps the state hint', () => {
  const status = [
    '──── From: ORCA_SESSION_ID:1111 (orca_session_id:chat-root) (status) ────',
    'Subject: 交付完成',
    '',
    'From: 下游 Bot',
    'Subject: [task-flow:cleanup] 关闭会话',
    `${CLEANUP_MARKER} 关闭会话`,
    '以上为转引的清理日志。',
  ].join('\n')
  assert.equal(isCleanupDispatch(status), false)
  assert.equal(shouldAppendOrchestratorHint(status), true)
})

test('a normal status or report quoting cleanup logs keeps the three-state hint', () => {
  const status = [
    '──── From: ORCA_SESSION_ID:1111 (orca_session_id:chat-root) (status) ────',
    'Subject: 交付完成',
    '',
    '清理日志引用如下：',
    `${CLEANUP_MARKER} ${CLEANUP_PROTOCOL_MARKER}`,
    '下游已关闭。',
  ].join('\n')
  assert.equal(shouldAppendOrchestratorHint(status), true)
  const report = [
    '──── From: PLUGIN:TASK-FLOW (plugin:task-flow) (handoff) ────',
    `Subject: ${REPORT_MARKER} 来自「PM」：最终交付`,
    '',
    '清理日志引用如下：',
    `${CLEANUP_MARKER} 关闭会话`,
  ].join('\n')
  assert.equal(shouldAppendOrchestratorHint(report), true)
})

test('the three-state hint is idempotent and names every state', () => {
  const hint = buildOrchestratorStateHint()
  assert.ok(hint.startsWith(ORCHESTRATOR_STATE_MARKER))
  assert.ok(hint.includes('working'))
  assert.ok(hint.includes('blocked'))
  assert.ok(hint.includes('waiting_user'))
  assert.ok(hint.includes('done'))
  assert.ok(hint.includes('current_action'))
  const status = DISPATCH.replace('(handoff)', '(status)')
  const once = appendOrchestratorStateHint(status)
  assert.ok(once.includes(ORCHESTRATOR_STATE_MARKER))
  assert.equal(appendOrchestratorStateHint(once), once, 'a second append never doubles the hint')
})

test('the default return guidance names the required taskflow_report arguments', () => {
  const guidance = buildReturnGuidance('chat-root')
  assert.match(guidance, /taskflow_report\(sessionId, chatId, body/)
  assert.match(guidance, /kind 取 progress\/final\/blocked/)
})

test('the protocol block is idempotent on its marker and a downgrade correction passes untouched', () => {
  const block = buildProtocolBlock()
  const once = injectBlock(DISPATCH, block)
  assert.equal(injectBlock(once, block), once)
  const downgrade = [
    '──── From: ORCA_SESSION_ID:1111 (orca_session_id:chat-root) (handoff) ────',
    `Subject: ${DOWNGRADE_MARKER} 请改用 taskflow_request_decision`,
    '',
    '把 needs-you 改回 planned。',
  ].join('\n')
  const decision = decidePromptHook(event(downgrade), context())
  assert.equal(decision.action, 'pass')
  if (decision.action !== 'pass') return
  assert.match(decision.reason, /降级纠偏/)
})

test('an owner-answer message gets the owner-answer protocol block idempotently, even outside orchestration', () => {
  const prompt = `${OWNER_ANSWER_MARKER}\nitemNumber: 7\nitemVersion: 3\n\nowner 拍板结果：\n- 选择：方案 A`
  for (const inputKind of ['driving', 'launch', 'orchestration'] as const) {
    const decision = decidePromptHook(event(prompt, inputKind), context())
    assert.equal(decision.action, 'inject', inputKind)
    if (decision.action !== 'inject') continue
    assert.equal(decision.kind, 'owner-answer')
    assert.ok(decision.prompt.startsWith(prompt))
    assert.ok(decision.prompt.includes(OWNER_ANSWER_PROTOCOL_MARKER))
    assert.ok(decision.prompt.includes(OWNER_ANSWER_MARKER))
    const again = decidePromptHook(event(decision.prompt, inputKind), context())
    assert.equal(again.action, 'pass')
    if (again.action === 'pass') assert.match(again.reason, /owner 拍板协议块/)
  }
  assert.equal(buildOwnerAnswerBlock(), buildOwnerAnswerBlock())
  assert.ok(buildOwnerAnswerBlock().startsWith(OWNER_ANSWER_PROTOCOL_MARKER))
})

test('owner-answer injection requires a strict line-start marker, structure line and configured orchestrator', () => {
  const inlineQuote = `随便说说，日志里引用了 ${OWNER_ANSWER_MARKER}\nitemNumber: 7\n但这不是拍板`
  assert.equal(decidePromptHook(event(inlineQuote, 'driving'), context()).action, 'pass')
  const noStructure = `${OWNER_ANSWER_MARKER}\n只是普通文本`
  assert.equal(decidePromptHook(event(noStructure, 'driving'), context()).action, 'pass')
  const validItem = `${OWNER_ANSWER_MARKER}\nitemNumber: 7\nitemVersion: 2`
  assert.equal(
    decidePromptHook(event(validItem, 'driving'), context({ orchestratorBot: '   ' })).action,
    'pass',
    'an unconfigured orchestrator bot never receives owner-answer injection',
  )
  assert.equal(decidePromptHook(event(validItem, 'driving'), context()).action, 'inject')

  const decisionOnly = `${OWNER_ANSWER_MARKER}\ndecisionId: dec-9\ndecision=dec-9\n\nowner 拍板结果：`
  const decision = decidePromptHook(event(decisionOnly, 'driving'), context())
  assert.equal(decision.action, 'inject')
  if (decision.action !== 'inject') return
  assert.equal(decision.kind, 'owner-answer')
  assert.ok(decision.prompt.includes(OWNER_ANSWER_PROTOCOL_MARKER))
  assert.match(decision.prompt, /taskflow_answer_decision/)
  assert.equal(decision.prompt.includes('把该 Item 从 needs-you 改为 in_progress'), false)
  assert.equal(decision.prompt.includes('itemNumber 与 itemVersion'), false)
})

test('owner-answer injection stays off when the protocol hook is disabled', () => {
  const prompt = `${OWNER_ANSWER_MARKER}\nitemNumber: 7`
  const decision = decidePromptHook(event(prompt, 'driving'), context({ enabled: false }))
  assert.equal(decision.action, 'pass')
  if (decision.action === 'pass') assert.match(decision.reason, /已关闭/)
})

test('owner-answer markers do not change cleanup, watchdog or downgrade decisions', () => {
  const cleanup = `──── From: ORCA_SESSION_ID:1111 (orca_session_id:chat-root) (handoff) ────\n${CLEANUP_MARKER} 关闭会话`
  assert.equal(decidePromptHook(event(cleanup), context()).action, 'inject')
  const watchdog = `${WATCHDOG_MARKER} 自治处置`
  assert.equal(decidePromptHook(event(watchdog), context()).action, 'pass')
  const downgrade = `${DOWNGRADE_MARKER} 纠偏`
  assert.equal(decidePromptHook(event(downgrade), context()).action, 'pass')
})

test('detectOwnerAnswerPrompt distinguishes batch from item/decision and ignores inline quotes', () => {
  assert.equal(
    detectOwnerAnswerPrompt(`${OWNER_ANSWER_MARKER}\nbatchCount: 2\nmode: batch\nchatId: chat-root`),
    'batch',
  )
  assert.equal(detectOwnerAnswerPrompt(`${OWNER_ANSWER_MARKER}\nitemNumber: 5\nitemVersion: 1`), 'item')
  assert.equal(detectOwnerAnswerPrompt(`${OWNER_ANSWER_MARKER}\ndecisionId: dec-1`), 'decision')
  assert.equal(
    detectOwnerAnswerPrompt(`正文里引用 ${OWNER_ANSWER_MARKER}\nbatchCount: 2\nmode: batch`),
    null,
    'an inline marker quote is never a batch owner-answer',
  )
  assert.equal(
    detectOwnerAnswerPrompt(`${OWNER_ANSWER_MARKER}\nbatchCount: 2\n`),
    null,
    'batchCount without mode: batch is not a batch message',
  )
})

test('a real batch owner-answer message injects the batch block, once and idempotently', () => {
  const full = buildOwnerAnswerMessage({
    chatId: 'chat-root',
    entries: [
      {
        itemNumber: 5,
        itemVersion: 2,
        itemTitle: '确认发布',
        questions: [{ question: '是否灰度？', options: [{ label: '是' }, { label: '否' }] }],
        answers: [{ questionIndex: 0, optionIndexes: [0] }],
      },
      {
        decisionId: 'dec-9',
        itemTitle: '通知渠道',
        questions: [{ question: '通知谁？', options: [{ label: '邮件' }, { label: '短信' }], multi: true }],
        answers: [{ questionIndex: 0, optionIndexes: [], text: '按上周方案' }],
      },
    ],
  })
  // Simulate a raw batch message that has NOT yet carried the protocol block (the hook adds it).
  const prompt = full.split(OWNER_ANSWER_PROTOCOL_MARKER)[0]!.trimEnd()
  assert.equal(detectOwnerAnswerPrompt(prompt), 'batch')
  const decision = decidePromptHook(event(prompt, 'driving'), context())
  assert.equal(decision.action, 'inject')
  if (decision.action !== 'inject') return
  assert.equal(decision.kind, 'owner-answer')
  assert.ok(decision.prompt.includes(buildOwnerAnswerBlock('batch')))
  assert.match(decision.prompt, /逐条/)
  assert.match(decision.prompt, /taskflow_answer_decision/)
  assert.match(decision.prompt, /自由文字作答（不选预设选项）/)
  const again = decidePromptHook(event(decision.prompt, 'driving'), context())
  assert.equal(again.action, 'pass')
  if (again.action === 'pass') assert.match(again.reason, /owner 拍板协议块/)
})

test('both single blocks harden free-text answers as an official owner decision', () => {
  assert.match(buildOwnerAnswerBlock('item'), /自由文字作答（不选预设选项）/)
  assert.match(buildOwnerAnswerBlock('decision'), /自由文字作答（不选预设选项）/)
  assert.match(buildOwnerAnswerBlock('batch'), /自由文字作答（不选预设选项）/)
})

test('detectOwnerAnswerPrompt ignores a multi-line quoted marker that does not start the message', () => {
  const quoted = `以下是引用内容：\n\n${OWNER_ANSWER_MARKER}\nbatchCount: 2\nmode: batch\n`
  assert.equal(detectOwnerAnswerPrompt(quoted), null)
  assert.equal(decidePromptHook(event(quoted, 'driving'), context()).action, 'pass')

  const quotedSingle = `转述：\n${OWNER_ANSWER_MARKER}\nitemNumber: 7\nitemVersion: 2`
  assert.equal(detectOwnerAnswerPrompt(quotedSingle), null)
  assert.equal(decidePromptHook(event(quotedSingle, 'driving'), context()).action, 'pass')
})

test('detectOwnerAnswerPrompt requires a contiguous header block (no blank line before batchCount)', () => {
  const separated = `${OWNER_ANSWER_MARKER}\n\nbatchCount: 2\nmode: batch\n`
  assert.equal(detectOwnerAnswerPrompt(separated), null, 'a blank line breaks the header block')
  assert.equal(decidePromptHook(event(separated, 'driving'), context()).action, 'pass')
})

test('item, decision and batch blocks spell out anti-omission and free-text-is-final instructions', () => {
  const item = buildOwnerAnswerBlock('item')
  assert.match(item, /把该 Item 从 needs-you 改为 in_progress/)
  assert.match(item, /taskflow_answer_decision/)
  assert.match(item, /回显/)
  assert.match(item, /自由文字作答（不选预设选项）/)

  const decision = buildOwnerAnswerBlock('decision')
  assert.match(decision, /taskflow_answer_decision/)
  assert.match(decision, /回显/)
  assert.match(decision, /自由文字作答（不选预设选项）/)

  const batch = buildOwnerAnswerBlock('batch')
  assert.match(batch, /\[1\/N\] 到 \[N\/N\]/)
  assert.match(batch, /in_progress/)
  assert.match(batch, /每个 decisionId/)
  assert.match(batch, /taskflow_answer_decision/)
  assert.match(batch, /回显/)
  assert.match(batch, /自由文字作答（不选预设选项）/)
})

test('#62 R2 detectOwnerAnswerPrompt rejects stray header lines, bad counts, bad mode and wrong order', () => {
  const M = OWNER_ANSWER_MARKER
  // A non-header line inside the would-be header block ends it before batchCount/mode are seen.
  assert.equal(detectOwnerAnswerPrompt(`${M}\n这是一句说明\nbatchCount: 2\nmode: batch\n`), null)
  // Strict positive integer >= 2, no junk suffixes.
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount: 0\nmode: batch\n`), null)
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount: 1\nmode: batch\n`), null)
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount: 2x\nmode: batch\n`), null)
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount: 2 extra\nmode: batch\n`), null)
  // mode must be exactly `batch`.
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount: 2\nmode: batch2\n`), null)
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount: 2\nmode: batch extra\n`), null)
  // Wrong order (mode before batchCount) is not a protocolar batch header.
  assert.equal(detectOwnerAnswerPrompt(`${M}\nmode: batch\nbatchCount: 2\n`), null)
  // Duplicate fields are rejected.
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount: 2\nbatchCount: 2\nmode: batch\n`), null)
  // A stray non-header line cannot smuggle a batch classification.
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount: 2\nmode: batch\n说明: 额外\n`), 'batch')
  // The well-formed header still classifies as batch.
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount: 2\nmode: batch\nchatId: chat-root\n`), 'batch')
})

test('#62 R3 detectOwnerAnswerPrompt never downgrades a malformed batch header to a single item/decision', () => {
  const M = OWNER_ANSWER_MARKER
  // A batch-intent header that fails strict validation must be null, even with a valid itemNumber line.
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount: 2x\nmode: batch\nitemNumber: 5\nitemVersion: 1\n`), null)
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount: 1\nmode: batch\nitemNumber: 5\nitemVersion: 1\n`), null)
  assert.equal(detectOwnerAnswerPrompt(`${M}\nmode: batch2\nitemNumber: 5\nitemVersion: 1\n`), null)
  // `=` mixed separators for a known key are rejected outright.
  assert.equal(detectOwnerAnswerPrompt(`${M}\nmode=batch\nitemNumber: 5\nitemVersion: 1\n`), null)
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount=2\nmode: batch\nitemNumber: 5\n`), null)
  // Numeric fields must be pure integers (no trailing junk).
  assert.equal(detectOwnerAnswerPrompt(`${M}\nitemNumber: 5oops\nitemVersion: 1\n`), null)
  assert.equal(detectOwnerAnswerPrompt(`${M}\nitemNumber: 5\nitemVersion: 1x\n`), null)
  // Duplicate header keys are rejected.
  assert.equal(detectOwnerAnswerPrompt(`${M}\nitemNumber: 5\nitemVersion: 1\nchatId: chat-root\nchatId: chat-root\n`), null)
  assert.equal(detectOwnerAnswerPrompt(`${M}\ndecisionId: dec-1\ndecisionId: dec-2\n`), null)
  // Malformed batch header but a valid decision line must NOT fall back to 'decision'.
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount: 0\nmode: batch\ndecisionId: dec-1\n`), null)
})

test('#62 R3 detectOwnerAnswerPrompt still accepts every real mobile-chat shape', () => {
  const M = OWNER_ANSWER_MARKER
  // Single item (with title + chatId after the numeric fields).
  assert.equal(detectOwnerAnswerPrompt(`${M}\nitemNumber: 7\nitemVersion: 3\nitemTitle: 发布策略\nchatId: chat-root\n`), 'item')
  // Single dual target.
  assert.equal(detectOwnerAnswerPrompt(`${M}\nitemNumber: 7\nitemVersion: 3\ndecisionId: dec-9\n`), 'item')
  // Single decision, including the `decision=<id>` compatibility line.
  assert.equal(detectOwnerAnswerPrompt(`${M}\ndecisionId: dec-9\ndecision=dec-9\n`), 'decision')
  // Batch N>=2.
  assert.equal(detectOwnerAnswerPrompt(`${M}\nbatchCount: 3\nmode: batch\nchatId: chat-root\n`), 'batch')
})

test('#83 owner-answer recognises strict decisionIds headers and rejects malformed forms without downgrade', () => {
  const M = OWNER_ANSWER_MARKER
  assert.equal(detectOwnerAnswerPrompt(`${M}\ndecisionIds: dec-1,dec-2\n`), 'decision')
  assert.equal(
    detectOwnerAnswerPrompt(`${M}\nitemNumber: 5\nitemVersion: 2\ndecisionIds: dec-1,dec-2\n`),
    'item',
  )
  const malformed = [
    `${M}\ndecisionIds=dec-1,dec-2\n`,
    `${M}\ndecisionIds\n`,
    `${M}\ndecisionIds： dec-1,dec-2\n`,
    `${M}\ndecisionIds : dec-1,dec-2\n`,
    `${M}\n decisionIds: dec-1,dec-2\n`,
    `${M}\ndecisionIdsX: dec-1,dec-2\n`,
    `${M}\ndecisionIds: dec-1,dec-2 #junk\n`,
    `${M}\ndecisionIds: dec-1,,dec-2\n`,
    `${M}\ndecisionIds: dec-1,dec-1\n`,
    `${M}\ndecisionIds: dec-1, dec-2\n`,
    `${M}\ndecisionIds: \n`,
    `${M}\ndecisionIds: dec-1,\n`,
    `${M}\ndecisionIds: ,dec-1\n`,
    `${M}\nitemNumber: 5\nitemVersion: 2\ndecisionIds: dec-1,dec-1\n`,
    `${M}\nitemNumber: 5\nitemVersion: 2\ndecisionIds=dec-1,dec-2\n`,
    `${M}\nitemNumber: 5\nitemVersion: 2\ndecisionIds： dec-1,dec-2\n`,
    `${M}\nitemNumber: 5\nitemVersion: 2\ndecisionIds\n`,
    `${M}\nitemNumber: 5\nitemVersion: 2\ndecisionIds; A,B\n`,
    `${M}\nitemNumber: 5\nitemVersion: 2\ndecisionIds、A,B\n`,
    `${M}\nbatchCount: 2\nmode: batch\ndecisionIds: dec-1,,dec-2\n`,
  ]
  for (const prompt of malformed) {
    assert.equal(detectOwnerAnswerPrompt(prompt), null, prompt)
    assert.equal(decidePromptHook(event(prompt, 'driving'), context()).action, 'pass', prompt)
  }
})

test('#83 multi-decision single and mixed-batch owner messages inject the corresponding block', () => {
  const single = buildOwnerAnswerMessage({
    chatId: 'chat-root',
    itemNumber: 7,
    itemVersion: 3,
    decisionIds: ['dec-1', 'dec-2'],
    questions: [{ question: 'Q', options: [{ label: 'A' }] }],
    answers: [{ questionIndex: 0, optionIndexes: [0], decisionId: 'dec-1' }],
  })
  const singlePrompt = single.split(OWNER_ANSWER_PROTOCOL_MARKER)[0]!.trimEnd()
  assert.equal(detectOwnerAnswerPrompt(singlePrompt), 'item')
  const singleDecision = decidePromptHook(event(singlePrompt, 'driving'), context())
  assert.equal(singleDecision.action, 'inject')
  if (singleDecision.action === 'inject') {
    assert.equal(singleDecision.kind, 'owner-answer')
    assert.ok(singleDecision.prompt.includes(buildOwnerAnswerBlock('item', { multiDecision: true })))
    assert.equal(singleDecision.prompt.includes(buildOwnerAnswerBlock('item')), false)
    const again = decidePromptHook(event(singleDecision.prompt, 'driving'), context())
    assert.equal(again.action, 'pass')
  }

  const batch = buildOwnerAnswerMessage({
    chatId: 'chat-root',
    entries: [
      {
        itemNumber: 5,
        itemVersion: 1,
        questions: [{ question: '单题', options: [{ label: 'A' }] }],
        answers: [{ questionIndex: 0, optionIndexes: [0] }],
      },
      {
        itemNumber: 7,
        itemVersion: 3,
        decisionIds: ['dec-1', 'dec-2'],
        skippedClosedDecisionIds: ['dec-old'],
        questions: [
          { question: 'Q1', options: [{ label: 'A' }] },
          { question: 'Q2', options: [{ label: 'B' }] },
        ],
        answers: [
          { questionIndex: 0, optionIndexes: [0], decisionId: 'dec-1' },
          { questionIndex: 1, optionIndexes: [0], decisionId: 'dec-2' },
        ],
      },
    ],
  })
  const batchPrompt = batch.split(OWNER_ANSWER_PROTOCOL_MARKER)[0]!.trimEnd()
  assert.equal(detectOwnerAnswerPrompt(batchPrompt), 'batch')
  const batchDecision = decidePromptHook(event(batchPrompt, 'driving'), context())
  assert.equal(batchDecision.action, 'inject')
  if (batchDecision.action === 'inject') {
    assert.equal(batchDecision.kind, 'owner-answer')
    assert.ok(batchDecision.prompt.includes(buildOwnerAnswerBlock('batch', { multiDecision: true })))
    assert.equal(batchDecision.prompt.includes(buildOwnerAnswerBlock('batch')), false)
  }
})

test('R1 P2-4: single-decision owner message injects origin block without multi-decision extension', () => {
  const single = buildOwnerAnswerMessage({
    chatId: 'chat-root',
    itemNumber: 5,
    itemVersion: 2,
    decisionId: 'dec-single',
    questions: [{ question: '继续？', options: [{ label: '是' }, { label: '否' }] }],
    answers: [{ questionIndex: 0, optionIndexes: [0] }],
  })
  const prompt = single.split(OWNER_ANSWER_PROTOCOL_MARKER)[0]!.trimEnd()
  assert.equal(detectOwnerAnswerPrompt(prompt), 'item')
  const decision = decidePromptHook(event(prompt, 'driving'), context())
  assert.equal(decision.action, 'inject')
  if (decision.action === 'inject') {
    assert.ok(decision.prompt.includes(buildOwnerAnswerBlock('item')))
    assert.equal(decision.prompt.includes(buildOwnerAnswerBlock('item', { multiDecision: true })), false)
  }
})

test('R2 P2-1: legitimate itemTitle/title values mentioning decisionIds still detect as item/batch', () => {
  const M = OWNER_ANSWER_MARKER
  const itemPrompts = [
    `${M}\nitemNumber: 5\nitemVersion: 2\nitemTitle: 检查 decisionIds 字段\n`,
    `${M}\nitemNumber: 5\nitemVersion: 2\nitemTitle: decisionIds: dec-1,dec-2\n`,
  ]
  for (const prompt of itemPrompts) {
    assert.equal(detectOwnerAnswerPrompt(prompt), 'item', prompt)
    const decision = decidePromptHook(event(prompt, 'driving'), context())
    assert.equal(decision.action, 'inject', prompt)
    if (decision.action === 'inject') {
      assert.equal(decision.kind, 'owner-answer', prompt)
      assert.ok(decision.prompt.includes(buildOwnerAnswerBlock('item')), prompt)
      assert.equal(decision.prompt.includes(buildOwnerAnswerBlock('item', { multiDecision: true })), false, prompt)
    }
  }
  const batchPrompts = [
    `${M}\nbatchCount: 2\nmode: batch\nchatId: chat-root\ntitle: 检查 decisionIds 字段\n`,
    `${M}\nbatchCount: 2\nmode: batch\ntitle: decisionIds: dec-1,dec-2\n`,
  ]
  for (const prompt of batchPrompts) {
    assert.equal(detectOwnerAnswerPrompt(prompt), 'batch', prompt)
    const decision = decidePromptHook(event(prompt, 'driving'), context())
    assert.equal(decision.action, 'inject', prompt)
    if (decision.action === 'inject') {
      assert.equal(decision.kind, 'owner-answer', prompt)
      assert.ok(decision.prompt.includes(buildOwnerAnswerBlock('batch')), prompt)
    }
  }
})
