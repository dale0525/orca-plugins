import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAgentDispatcher } from '../src/agent-dispatch.ts'

type Sent = { args: string[]; input?: string }

function memoryStorage(initial: Record<string, unknown> = {}) {
  const values = { ...initial }
  return {
    values,
    async get(key: string) { return values[key] },
    async set(key: string, value: unknown) { values[key] = value },
  }
}

const host = { async call() { throw new Error('host must not be called for bot dispatch') } }

test('bot dispatch opens a per-work chat, never the home chat, and reuses the mapping', async () => {
  const sent: Sent[] = []
  let chatCalls = 0
  const runCli = async (args: string[], options?: { input?: string }) => {
    if (args[0] === 'bot' && args[1] === 'chats') {
      chatCalls += 1
      const chats = chatCalls === 1
        ? []
        : [{ id: 'chat-work', title: '[十年一觉] 创作任务', home: false, closed: false }]
      return { ok: true, code: 0, stdout: JSON.stringify({ ok: true, result: { chats } }), stderr: '' }
    }
    sent.push({ args, input: options?.input })
    return { ok: true, code: 0, stdout: '{"ok":true}', stderr: '' }
  }
  const storage = memoryStorage()
  const dispatcher = createAgentDispatcher({
    host,
    runCli,
    storage,
    defaultDispatchTarget: 'bot',
    linkedBotName: '白金网络作家',
  })
  const request = {
    dispatchTarget: 'bot' as const,
    prompt: '请写第一章',
    workspaceId: 'ws',
    workspacePath: '/novel-works',
    worksRoot: '/novel-works',
    projectPath: 'works/ten-year',
    projectSlug: 'ten-year',
    workTitle: '十年一觉',
    subject: '写第一章',
  }
  const first = await dispatcher.dispatch(request)
  assert.equal(first.ok, true)
  assert.equal(first.dispatchTarget, 'bot')
  assert.equal(first.bot, '白金网络作家')
  assert.equal(first.chatId, 'chat-work')
  assert.deepEqual(sent[0].args, [
    'orchestration', 'send',
    '--to', 'bot:白金网络作家',
    '--chat', 'new',
    '--type', 'handoff',
    '--subject', '[十年一觉] 写第一章',
    '--body-file', '-',
    '--json',
  ])
  assert.match(sent[0].input ?? '', /worksRoot：\/novel-works/)
  assert.match(sent[0].input ?? '', /projectPath：works\/ten-year/)
  assert.deepEqual(storage.values.botChats, {
    '白金网络作家::ten-year': 'chat-work',
    '白金网络作家::title:十年一觉': 'chat-work',
  })

  const second = await dispatcher.dispatch(request)
  assert.equal(second.ok, true)
  assert.equal(second.chatId, 'chat-work')
  assert.equal(chatCalls, 2, 'the persisted mapping avoids another bot chats listing')
  assert.equal(sent[1].args[sent[1].args.indexOf('--chat') + 1], 'chat-work')
})

test('bot dispatch reuses an existing [title] chat and skips home and closed chats', async () => {
  const sent: Sent[] = []
  const runCli = async (args: string[], options?: { input?: string }) => {
    if (args[0] === 'bot' && args[1] === 'chats') {
      return {
        ok: true,
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          result: {
            chats: [
              { id: 'home', title: '[十年一觉] 创作任务', home: true },
              { id: 'closed', title: '[十年一觉] 创作任务', closed: true },
              { id: 'chat-old', title: '[十年一觉] 旧专题', home: false, closed: false },
            ],
          },
        }),
        stderr: '',
      }
    }
    sent.push({ args, input: options?.input })
    return { ok: true, code: 0, stdout: '{"ok":true}', stderr: '' }
  }
  const storage = memoryStorage()
  const dispatcher = createAgentDispatcher({
    host,
    runCli,
    storage,
    defaultDispatchTarget: 'bot',
    linkedBotName: '白金网络作家',
  })
  const result = await dispatcher.dispatch({
    dispatchTarget: 'bot',
    prompt: '继续',
    workspaceId: 'ws',
    workspacePath: '/novel-works',
    worksRoot: '/novel-works',
    projectPath: 'works/ten-year',
    workTitle: '十年一觉',
  })
  assert.equal(result.ok, true)
  assert.equal(result.chatId, 'chat-old')
  assert.equal(sent[0].args[sent[0].args.indexOf('--chat') + 1], 'chat-old')
  assert.equal(storage.values.botChats['白金网络作家::title:十年一觉'], 'chat-old')
})

test('a failed bot send falls back to the clipboard instead of claiming success', async () => {
  const runCli = async (args: string[]) => {
    if (args[0] === 'bot' && args[1] === 'chats') {
      return { ok: true, code: 0, stdout: '{"ok":true,"result":{"chats":[]}}', stderr: '' }
    }
    return { ok: false, code: 1, stdout: '', stderr: 'not logged in' }
  }
  const dispatcher = createAgentDispatcher({
    host,
    runCli,
    defaultDispatchTarget: 'bot',
    linkedBotName: '白金网络作家',
  })
  const result = await dispatcher.dispatch({
    dispatchTarget: 'bot',
    prompt: '写',
    workspaceId: 'ws',
    workspacePath: '/novel-works',
    worksRoot: '/novel-works',
    projectPath: 'works/ten-year',
    workTitle: '十年一觉',
  })
  assert.equal(result.ok, false)
  assert.equal(result.fallback, 'clipboard')
  assert.equal(result.reason, 'bot_send_failed')
})

test('bot chat mappings are isolated per Bot and reused chats report reusedChat', async () => {
  const sent: Sent[] = []
  const runCli = async (args: string[]) => {
    if (args[0] === 'bot' && args[1] === 'chats') {
      return { ok: true, code: 0, stdout: '{"ok":true,"result":{"chats":[]}}', stderr: '' }
    }
    sent.push({ args })
    return { ok: true, code: 0, stdout: '{"ok":true,"result":{"chatId":"chat-new"}}', stderr: '' }
  }
  const storage = memoryStorage()
  const dispatcher = createAgentDispatcher({
    host,
    runCli,
    storage,
    defaultDispatchTarget: 'bot',
    linkedBotName: '白金网络作家',
  })
  const base = {
    dispatchTarget: 'bot' as const,
    prompt: '写',
    workspaceId: 'ws',
    workspacePath: '/novel-works',
    worksRoot: '/novel-works',
    projectPath: 'works/ten-year',
    workTitle: '十年一觉',
  }
  const first = await dispatcher.dispatch(base)
  assert.equal(first.chatId, 'chat-new')
  assert.equal(first.reusedChat, false, 'a freshly created chat is not a reuse')
  assert.deepEqual(storage.values.botChats, {
    '白金网络作家::ten-year': 'chat-new',
    '白金网络作家::title:十年一觉': 'chat-new',
  })

  const otherBot = await dispatcher.dispatch({ ...base, botName: '另一位 Bot' })
  assert.equal(otherBot.chatId, 'chat-new')
  assert.deepEqual(storage.values.botChats, {
    '白金网络作家::ten-year': 'chat-new',
    '白金网络作家::title:十年一觉': 'chat-new',
    '另一位 Bot::ten-year': 'chat-new',
    '另一位 Bot::title:十年一觉': 'chat-new',
  })

  const reused = await dispatcher.dispatch(base)
  assert.equal(reused.chatId, 'chat-new')
  assert.equal(reused.reusedChat, true)
  assert.equal(sent.at(-1)?.args[sent.at(-1)!.args.indexOf('--chat') + 1], 'chat-new')
})

test('a stale cached chatId is cleared and retried once against a fresh chat list', async () => {
  const sent: Sent[] = []
  let chatCalls = 0
  const runCli = async (args: string[]) => {
    if (args[0] === 'bot' && args[1] === 'chats') {
      chatCalls += 1
      return {
        ok: true,
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          result: {
            chats: chatCalls === 1
              ? [{ id: 'chat-fresh', title: '[十年一觉] 创作任务', home: false, closed: false }]
              : [],
          },
        }),
        stderr: '',
      }
    }
    sent.push({ args })
    const chat = args[args.indexOf('--chat') + 1]
    if (chat === 'chat-stale') {
      return { ok: false, code: 1, stdout: '{"ok":false,"error":"chat not found"}', stderr: '' }
    }
    return { ok: true, code: 0, stdout: '{"ok":true}', stderr: '' }
  }
  const storage = memoryStorage({
    botChats: {
      '白金网络作家::ten-year': 'chat-stale',
      '白金网络作家::title:十年一觉': 'chat-stale',
    },
  })
  const dispatcher = createAgentDispatcher({
    host,
    runCli,
    storage,
    defaultDispatchTarget: 'bot',
    linkedBotName: '白金网络作家',
  })
  const result = await dispatcher.dispatch({
    dispatchTarget: 'bot',
    prompt: '继续',
    workspaceId: 'ws',
    workspacePath: '/novel-works',
    worksRoot: '/novel-works',
    projectPath: 'works/ten-year',
    workTitle: '十年一觉',
  })
  assert.equal(result.ok, true)
  assert.equal(result.chatId, 'chat-fresh')
  assert.equal(sent.length, 2, 'the stale send is retried exactly once')
  assert.equal(sent[0].args[sent[0].args.indexOf('--chat') + 1], 'chat-stale')
  assert.equal(sent[1].args[sent[1].args.indexOf('--chat') + 1], 'chat-fresh')
  assert.deepEqual(storage.values.botChats, {
    '白金网络作家::ten-year': 'chat-fresh',
    '白金网络作家::title:十年一觉': 'chat-fresh',
  })
})

test('a stale cached chatId that cannot be found again falls back to a new chat and reports no reuse', async () => {
  const sent: Sent[] = []
  const runCli = async (args: string[]) => {
    if (args[0] === 'bot' && args[1] === 'chats') {
      return { ok: true, code: 0, stdout: '{"ok":true,"result":{"chats":[]}}', stderr: '' }
    }
    sent.push({ args })
    const chat = args[args.indexOf('--chat') + 1]
    if (chat === 'chat-stale') {
      return { ok: false, code: 1, stdout: '{"ok":false,"error":"chat not found"}', stderr: '' }
    }
    return { ok: true, code: 0, stdout: '{"ok":true,"result":{"chatId":"chat-created"}}', stderr: '' }
  }
  const storage = memoryStorage({
    botChats: {
      '白金网络作家::ten-year': 'chat-stale',
      '白金网络作家::title:十年一觉': 'chat-stale',
    },
  })
  const dispatcher = createAgentDispatcher({
    host,
    runCli,
    storage,
    defaultDispatchTarget: 'bot',
    linkedBotName: '白金网络作家',
  })
  const result = await dispatcher.dispatch({
    dispatchTarget: 'bot',
    prompt: '继续',
    workspaceId: 'ws',
    workspacePath: '/novel-works',
    worksRoot: '/novel-works',
    projectPath: 'works/ten-year',
    workTitle: '十年一觉',
  })
  assert.equal(result.ok, true)
  assert.equal(result.chatId, 'chat-created')
  assert.equal(result.reusedChat, false, 'falling back to a new chat is not a reuse')
  assert.equal(sent.length, 2, 'the stale send is retried exactly once')
  assert.equal(sent[1].args[sent[1].args.indexOf('--chat') + 1], 'new')
  assert.deepEqual(storage.values.botChats, {
    '白金网络作家::ten-year': 'chat-created',
    '白金网络作家::title:十年一觉': 'chat-created',
  })
})

test('a dispatch without a selected work always opens a new chat and never touches the generic mapping', async () => {
  const sent: Sent[] = []
  const runCli = async (args: string[]) => {
    if (args[0] === 'bot' && args[1] === 'chats') {
      throw new Error('a generic dispatch must not list chats')
    }
    sent.push({ args })
    return { ok: true, code: 0, stdout: '{"ok":true,"result":{"chatId":"chat-generic"}}', stderr: '' }
  }
  const storage = memoryStorage({
    botChats: { '白金网络作家::work': 'chat-work', '白金网络作家::title:作品': 'chat-work' },
  })
  const dispatcher = createAgentDispatcher({
    host,
    runCli,
    storage,
    defaultDispatchTarget: 'bot',
    linkedBotName: '白金网络作家',
  })
  const result = await dispatcher.dispatch({
    dispatchTarget: 'bot',
    prompt: '帮我立项',
    workspaceId: 'ws',
    workspacePath: '/novel-works',
    worksRoot: '/novel-works',
  })
  assert.equal(result.ok, true)
  assert.equal(result.chatId, 'chat-generic')
  assert.equal(sent[0].args[sent[0].args.indexOf('--chat') + 1], 'new')
  assert.deepEqual(storage.values.botChats, {
    '白金网络作家::work': 'chat-work',
    '白金网络作家::title:作品': 'chat-work',
  })
})
