import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  extractFromHeader,
  isNoReplyMarkdown,
  needsYouExplanationEntries,
  parseExplanationSpeaker,
  type NeedsYouSpeakerContext,
} from '../src/runtime.ts'

const speakerContext: NeedsYouSpeakerContext = {
  botIdForChat: (chatId) => {
    if (chatId === 'chat-root') return 'bot-orch'
    if (chatId === 'chat-pm') return 'bot-pm'
    return null
  },
  botNameForId: (botId) => {
    if (botId === 'bot-orch') return '编排助手'
    if (botId === 'bot-pm') return '产品经理'
    return undefined
  },
  sourceChatId: 'chat-root',
  sourceBotName: '编排助手',
  knownBots: [
    { id: 'bot-orch', name: '编排助手' },
    { id: 'bot-pm', name: '产品经理' },
  ],
}

test('extractFromHeader 解析 From 头可读标签', () => {
  assert.equal(extractFromHeader('──── From: plugin:task-flow ────\nSubject: 任务\n\n正文'), 'plugin:task-flow')
  assert.equal(extractFromHeader('From: 产品经理 (handoff)\n\n正文'), '产品经理')
  assert.equal(extractFromHeader('普通正文\n没有任何头部'), null)
  assert.equal(extractFromHeader(''), null)
})

test('parseExplanationSpeaker assistant 恒为来源会话 Bot', () => {
  const resolved = parseExplanationSpeaker('随便什么正文', 'assistant', speakerContext)
  assert.deepEqual(resolved, { speakerKind: 'bot', speakerName: '编排助手', speakerBotId: 'bot-orch' })

  // 来源 Bot 解析不到时回退 sourceBotName，且不臆造 speakerBotId。
  const fallbackCtx: NeedsYouSpeakerContext = {
    ...speakerContext,
    botIdForChat: () => null,
    sourceBotName: '来源兜底名',
  }
  const fallback = parseExplanationSpeaker('', 'assistant', fallbackCtx)
  assert.deepEqual(fallback, { speakerKind: 'bot', speakerName: '来源兜底名' })
  assert.equal('speakerBotId' in fallback, false)
})

test('parseExplanationSpeaker user 无 From 头恒为 owner/你', () => {
  assert.deepEqual(parseExplanationSpeaker('普通用户发言', 'user', speakerContext), {
    speakerKind: 'owner',
    speakerName: '你',
  })
})

test('parseExplanationSpeaker user 有 From 头按插件/Worker/Run/会话/已知 Bot 分类', () => {
  const plugin = parseExplanationSpeaker('──── From: plugin:task-flow ────\n正文', 'user', speakerContext)
  assert.deepEqual(plugin, { speakerKind: 'plugin', speakerName: 'task-flow' })

  const worker = parseExplanationSpeaker('──── From: STRUCTWORKER_abc ────\n正文', 'user', speakerContext)
  assert.deepEqual(worker, { speakerKind: 'worker', speakerName: 'STRUCTWORKER_abc' })

  const run = parseExplanationSpeaker('──── From: RUN:build-1 ────\n正文', 'user', speakerContext)
  assert.deepEqual(run, { speakerKind: 'run', speakerName: 'RUN:build-1' })

  const resolvedSession = parseExplanationSpeaker(
    '──── From: orca_session_id:chat-pm ────\n正文',
    'user',
    speakerContext,
  )
  assert.deepEqual(resolvedSession, { speakerKind: 'bot', speakerName: '产品经理', speakerBotId: 'bot-pm' })

  const unknownSession = parseExplanationSpeaker(
    '──── From: orca_session_id:ghost-chat-9 ────\n正文',
    'user',
    speakerContext,
  )
  assert.equal(unknownSession.speakerKind, 'unknown')
  // 原始会话句柄绝不当作 speakerName
  assert.equal('speakerName' in unknownSession, false)
  assert.equal('speakerBotId' in unknownSession, false)

  // 真实 Orca 规范头：唯一可解析的 orca_session_id 落在括号内，仍能解析出下游 Bot 及其展示名。
  const realOrcaHeader = parseExplanationSpeaker(
    '──── From: ORCA_SESSION_ID:ABCD-123 (orca_session_id:chat-pm) (handoff) ────\n正文',
    'user',
    speakerContext,
  )
  assert.deepEqual(realOrcaHeader, { speakerKind: 'bot', speakerName: '产品经理', speakerBotId: 'bot-pm' })

  // 同样格式但括号内无法解析时，退为 unknown 且绝不把 ORCA_SESSION_ID 句柄当作名字。
  const unresolvedRealHeader = parseExplanationSpeaker(
    '──── From: ORCA_SESSION_ID:ZZZ-999 (orca_session_id:ghost-chat-9) (handoff) ────\n正文',
    'user',
    speakerContext,
  )
  assert.equal(unresolvedRealHeader.speakerKind, 'unknown')
  assert.equal('speakerName' in unresolvedRealHeader, false)
  assert.equal('speakerBotId' in unresolvedRealHeader, false)

  const knownBot = parseExplanationSpeaker('──── From: 产品经理 ────\n正文', 'user', speakerContext)
  assert.deepEqual(knownBot, { speakerKind: 'bot', speakerName: '产品经理', speakerBotId: 'bot-pm' })

  const stranger = parseExplanationSpeaker('──── From: 陌生人 ────\n正文', 'user', speakerContext)
  assert.equal(stranger.speakerKind, 'unknown')
  assert.equal(stranger.speakerName, '陌生人')
  assert.equal('speakerBotId' in stranger, false)
})

test('isNoReplyMarkdown 过滤 NO_REPLY 及 Markdown 包裹变体、纯空白', () => {
  for (const value of ['NO_REPLY', '`NO_REPLY`', '*NO_REPLY*', '_NO_REPLY_', 'NO_REPLY.', 'NO_REPLY。', 'no_reply', 'NO_REPLY!', '  `NO_REPLY`  ']) {
    assert.equal(isNoReplyMarkdown(value), true, `${value} 应判定为 NO_REPLY`)
  }
  for (const value of ['', '   ', '\n\t']) {
    assert.equal(isNoReplyMarkdown(value), true, '纯空白应判定为 NO_REPLY')
  }
  for (const value of ['正常说明文字', 'NO_REPLY 后面还有正文', '这是 NO_REPLY 解释', 'NO_REPLYx']) {
    assert.equal(isNoReplyMarkdown(value), false, `${value} 不应被误杀`)
  }
})

test('needsYouExplanationEntries 保留 user、丢弃 system/tool/question 与 NO_REPLY，顺序与标记正确', () => {
  const raw = [
    { kind: 'message', role: 'assistant', text: '第一段说明' },
    { kind: 'message', role: 'user', text: '用户的追问' },
    { kind: 'message', role: 'system', text: 'SYSTEM_NOISE' },
    { kind: 'message', role: 'tool', text: 'TOOL_NOISE' },
    { kind: 'question', text: '问题一' },
    { kind: 'message', role: 'assistant', text: 'NO_REPLY' },
    { kind: 'message', role: 'assistant', text: '最新核心说明', timestamp: '2024-01-01T00:00:00.000Z' },
  ]
  const { entries, hasMore } = needsYouExplanationEntries(raw, 10, { speakerContext })
  assert.equal(hasMore, false)
  assert.deepEqual(entries.map((entry) => entry.markdown), ['第一段说明', '用户的追问', '最新核心说明'])
  assert.deepEqual(entries.map((entry) => entry.role), ['assistant', 'user', 'assistant'])
  assert.deepEqual(entries.map((entry) => entry.index), [0, 1, 2])
  assert.deepEqual(entries.map((entry) => entry.isLatest), [false, false, true])
  assert.deepEqual(entries.map((entry) => entry.isCore), [false, false, true])
  // user 发言识别为 owner/你，assistant 识别为来源 Bot。
  assert.equal(entries[1]!.speakerKind, 'owner')
  assert.equal(entries[1]!.speakerName, '你')
  assert.equal(entries[0]!.speakerKind, 'bot')
  assert.equal(entries[0]!.speakerName, '编排助手')
  // timestamp 原样透传，缺失不补。
  assert.equal(entries[2]!.timestamp, '2024-01-01T00:00:00.000Z')
  assert.equal('timestamp' in entries[0]!, false)
})

test('needsYouExplanationEntries 无 assistant 时 isCore 全为 false', () => {
  const raw = [
    { kind: 'message', role: 'user', text: '只有用户一' },
    { kind: 'message', role: 'user', text: '只有用户二' },
  ]
  const { entries } = needsYouExplanationEntries(raw, 10, { speakerContext })
  assert.deepEqual(entries.map((entry) => entry.role), ['user', 'user'])
  assert.deepEqual(entries.map((entry) => entry.isCore), [false, false])
  assert.deepEqual(entries.map((entry) => entry.isLatest), [false, true])
})

test('needsYouExplanationEntries 保持向后兼容：无 speakerContext 时旧调用不破', () => {
  const raw = [
    { kind: 'message', role: 'assistant', text: '旧调用解释' },
    { kind: 'message', role: 'user', text: '旧调用用户' },
  ]
  const { entries } = needsYouExplanationEntries(raw, 10)
  assert.deepEqual(entries.map((entry) => entry.markdown), ['旧调用解释', '旧调用用户'])
  assert.equal(entries[0]!.speakerKind, 'bot')
  assert.equal('speakerBotId' in entries[0]!, false)
})
