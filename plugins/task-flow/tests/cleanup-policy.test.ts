import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CLEANUP_RETRY_BACKOFF_MS,
  MAX_CLEANUP_ATTEMPTS,
  MINIMAL_CLEANUP_RETRY_BACKOFF_MS,
  WAIT_ITEMS_GRACE_MS,
  backoffDelayMs,
  classifyCloseRefusalV2,
  decideCardConvergence,
  decideTargetAction,
  legacyReasonKindForCategory,
  minimalCleanupFingerprint,
  reasonTextForCategory,
  sanitizeReasonText,
  safetyRedlineReasons,
} from '../src/cleanup-policy.ts'
import {
  CLEANUP_PROGRESS_ITEMS_LIMIT,
  type CardConvergenceTarget,
  type ChatCloseReadiness,
} from '../src/protocol.ts'

const NOW = 1_700_000_000_000

function readiness(patch: Partial<ChatCloseReadiness> = {}): ChatCloseReadiness {
  return {
    chatId: 'chat-a',
    closed: false,
    openItemsCount: 0,
    itemsUnknown: false,
    openItemIds: [],
    activeWorkerCount: 0,
    runningOrWaitingAgent: false,
    pendingNeedsYouItemIds: [],
    unreadCount: 0,
    unreadUnknown: false,
    ...patch,
  }
}

function target(patch: Partial<CardConvergenceTarget> = {}): CardConvergenceTarget {
  return { chatId: 'chat-a', state: 'closed', ...patch }
}

/* ---------------------------------------------------------------- 快路径与精准关项 */

test('快路径：0 open / 0 worker / 非 running-waiting / 无未读 / 非 unknown → close_now', () => {
  const action = decideTargetAction({
    readiness: readiness(),
    attempts: 0,
    now: NOW,
    startedAt: NOW,
  })
  assert.deepEqual(action, { action: 'close_now' })
})

test('已关闭目标直接返回 close_now（alreadyClosed 标记）', () => {
  const action = decideTargetAction({
    readiness: readiness({ closed: true, openItemsCount: 1 }),
    attempts: 0,
    now: NOW,
    startedAt: NOW,
  })
  assert.deepEqual(action, { action: 'close_now', alreadyClosed: true })
})

test('精准关项：0 worker / 无 needs-you 且仍有开放 Item → send_minimal_cleanup 携带残留 itemIds', () => {
  const action = decideTargetAction({
    readiness: readiness({ openItemsCount: 2, openItemIds: ['item-1', 'item-2'] }),
    attempts: 0,
    now: NOW,
    startedAt: NOW,
  })
  assert.deepEqual(action, { action: 'send_minimal_cleanup', itemIds: ['item-1', 'item-2'] })
})

test('精准关项：历史 attempts=0 但带已发送时间时不立即盲发，先等退避窗口', () => {
  const pending = readiness({ openItemsCount: 1, openItemIds: ['item-9'] })
  const waiting = decideTargetAction({
    readiness: pending,
    attempts: 0,
    cleanupSentAt: NOW,
    now: NOW + 1_000,
    startedAt: NOW,
  })
  assert.equal(waiting.action, 'wait_items')
  assert.equal(waiting.action === 'wait_items' ? waiting.nextCheckAt : 0, NOW + 5 * 60_000)
  const resend = decideTargetAction({
    readiness: pending,
    attempts: 0,
    cleanupSentAt: NOW,
    now: NOW + 5 * 60_000,
    startedAt: NOW,
  })
  assert.deepEqual(resend, { action: 'send_minimal_cleanup', itemIds: ['item-9'] })
})

test('精准关项：同 itemIds 60s 内不重发，5 分钟退避期满才允许第 2 次发送', () => {
  const pending = readiness({ openItemsCount: 1, openItemIds: ['item-9'] })
  const fingerprint = minimalCleanupFingerprint(['item-9'])
  assert.deepEqual([...MINIMAL_CLEANUP_RETRY_BACKOFF_MS], [5 * 60_000, 15 * 60_000])

  for (const delta of [WAIT_ITEMS_GRACE_MS - 1, WAIT_ITEMS_GRACE_MS, 5 * 60_000 - 1]) {
    const waiting = decideTargetAction({
      readiness: pending,
      attempts: 1,
      cleanupItemFingerprint: fingerprint,
      cleanupSentAt: NOW,
      now: NOW + delta,
      startedAt: NOW,
    })
    assert.equal(waiting.action, 'wait_items', `delta=${delta}`)
    assert.deepEqual(waiting.action === 'wait_items' ? waiting.itemIds : [], ['item-9'])
    assert.equal(waiting.action === 'wait_items' ? waiting.nextCheckAt : 0, NOW + 5 * 60_000)
  }

  const resend = decideTargetAction({
    readiness: pending,
    attempts: 1,
    cleanupItemFingerprint: fingerprint,
    cleanupSentAt: NOW,
    now: NOW + 5 * 60_000,
    startedAt: NOW,
  })
  assert.deepEqual(resend, { action: 'send_minimal_cleanup', itemIds: ['item-9'] })
})

test('精准关项：第 2 次发送后同集合 15 分钟内不重发，期满才允许第 3 次发送', () => {
  const pending = readiness({ openItemsCount: 1, openItemIds: ['item-9'] })
  const fingerprint = minimalCleanupFingerprint(['item-9'])
  const waiting = decideTargetAction({
    readiness: pending,
    attempts: 2,
    cleanupItemFingerprint: fingerprint,
    cleanupSentAt: NOW,
    now: NOW + 15 * 60_000 - 1,
    startedAt: NOW,
  })
  assert.equal(waiting.action, 'wait_items')
  assert.equal(waiting.action === 'wait_items' ? waiting.nextCheckAt : 0, NOW + 15 * 60_000)
  const resend = decideTargetAction({
    readiness: pending,
    attempts: 2,
    cleanupItemFingerprint: fingerprint,
    cleanupSentAt: NOW,
    now: NOW + 15 * 60_000,
    startedAt: NOW,
  })
  assert.deepEqual(resend, { action: 'send_minimal_cleanup', itemIds: ['item-9'] })
})

test('精准关项：itemIds 集合变化（忽略顺序/重复）可立即重发', () => {
  const before = minimalCleanupFingerprint(['item-9'])
  assert.equal(minimalCleanupFingerprint(['item-9', 'item-9']), before, 'duplicates do not change the set')
  const changed = decideTargetAction({
    readiness: readiness({ openItemsCount: 2, openItemIds: ['item-10', 'item-9'] }),
    attempts: 1,
    cleanupItemFingerprint: before,
    cleanupSentAt: NOW,
    now: NOW + 1_000,
    startedAt: NOW,
  })
  assert.deepEqual(changed, {
    action: 'send_minimal_cleanup',
    itemIds: ['item-10', 'item-9'],
  })
  const reordered = decideTargetAction({
    readiness: readiness({ openItemsCount: 2, openItemIds: ['item-9', 'item-10'] }),
    attempts: 1,
    cleanupItemFingerprint: minimalCleanupFingerprint(['item-10', 'item-9']),
    cleanupSentAt: NOW,
    now: NOW + 1_000,
    startedAt: NOW,
  })
  assert.equal(reordered.action, 'wait_items', 'a reordered same set is not a change')
})

test('精准关项：3 次耗尽仍持有开放 Item → block_safety', () => {
  const pending = readiness({ openItemsCount: 1, openItemIds: ['item-9'] })
  const fingerprint = minimalCleanupFingerprint(['item-9'])
  const inGrace = decideTargetAction({
    readiness: pending,
    attempts: MAX_CLEANUP_ATTEMPTS,
    cleanupItemFingerprint: fingerprint,
    cleanupSentAt: NOW,
    now: NOW + WAIT_ITEMS_GRACE_MS - 1,
    startedAt: NOW,
  })
  assert.equal(inGrace.action, 'wait_items')
  const exhausted = decideTargetAction({
    readiness: pending,
    attempts: MAX_CLEANUP_ATTEMPTS,
    cleanupItemFingerprint: fingerprint,
    cleanupSentAt: NOW,
    now: NOW + WAIT_ITEMS_GRACE_MS,
    startedAt: NOW,
  })
  assert.equal(exhausted.action, 'block_safety')
  assert.match(exhausted.action === 'block_safety' ? exhausted.reasonText : '', /未关闭 Item/)
})

test('精准关项：第 3 次发送后宽限期内保持 wait_items，宽限期满仍持有开放 Item 才 block_safety', () => {
  const pending = readiness({ openItemsCount: 1, openItemIds: ['item-9'] })
  const inGrace = decideTargetAction({
    readiness: pending,
    attempts: MAX_CLEANUP_ATTEMPTS,
    now: NOW + WAIT_ITEMS_GRACE_MS - 1,
    startedAt: NOW,
  })
  assert.equal(inGrace.action, 'wait_items')
  assert.equal(inGrace.action === 'wait_items' ? inGrace.nextCheckAt : 0, NOW + WAIT_ITEMS_GRACE_MS)

  const afterGrace = decideTargetAction({
    readiness: pending,
    attempts: MAX_CLEANUP_ATTEMPTS,
    now: NOW + WAIT_ITEMS_GRACE_MS,
    startedAt: NOW,
  })
  assert.equal(afterGrace.action, 'block_safety')
  assert.match(afterGrace.action === 'block_safety' ? afterGrace.reasonText : '', /未关闭 Item/)
})

/* ---------------------------------------------------------------- 有界重试与隔离 */

test('looking 可恢复拒绝：3 次有界退避 30s/90s/180s，达 3 次且安全红线已清 → quarantine', () => {
  assert.equal(MAX_CLEANUP_ATTEMPTS, 3)
  assert.deepEqual([...CLEANUP_RETRY_BACKOFF_MS], [30_000, 90_000, 180_000])

  const delays = [0, 1, 2].map((attempts) => {
    const action = decideTargetAction({
      readiness: readiness(),
      refusal: { category: 'looking' },
      attempts,
      now: NOW,
      startedAt: NOW,
    })
    assert.equal(action.action, 'retry_backoff')
    if (action.action !== 'retry_backoff') throw new Error('unreachable')
    assert.equal(action.nextRetryAt, NOW + [30_000, 90_000, 180_000][attempts])
    assert.equal(action.attempts, attempts + 1)
    assert.equal(action.category, 'looking')
    assert.doesNotMatch(action.reasonText, /Command failed|\/Users\/|\/Applications\//)
    return action.nextRetryAt - NOW
  })
  assert.deepEqual(delays, [30_000, 90_000, 180_000])
  assert.equal(backoffDelayMs(0), 30_000)
  assert.equal(backoffDelayMs(1), 90_000)
  assert.equal(backoffDelayMs(2), 180_000)

  const quarantined = decideTargetAction({
    readiness: readiness(),
    refusal: { category: 'looking' },
    attempts: 3,
    now: NOW,
    startedAt: NOW,
  })
  assert.equal(quarantined.action, 'quarantine')
  if (quarantined.action !== 'quarantine') throw new Error('unreachable')
  assert.equal(quarantined.reasonKind, 'unknown')
  assert.equal(quarantined.category, 'looking')
  assert.match(quarantined.reasonText, /标签页正被查看/)
})

test('temporary（busy/unread）走同样的 3 次退避，3 次后隔离', () => {
  for (const attempts of [0, 1, 2]) {
    const action = decideTargetAction({
      readiness: readiness(),
      refusal: { category: 'temporary' },
      attempts,
      now: NOW,
      startedAt: NOW,
    })
    assert.equal(action.action, 'retry_backoff')
  }
  const done = decideTargetAction({
    readiness: readiness(),
    refusal: { category: 'temporary' },
    attempts: 3,
    now: NOW,
    startedAt: NOW,
  })
  assert.equal(done.action, 'quarantine')
})

test('未读邮件 > 0 按临时拦截处理：可重试，3 次后隔离（不归档误判为已清净）', () => {
  const first = decideTargetAction({
    readiness: readiness({ unreadCount: 2 }),
    attempts: 0,
    now: NOW,
    startedAt: NOW,
  })
  assert.equal(first.action, 'retry_backoff')
  const last = decideTargetAction({
    readiness: readiness({ unreadCount: 2 }),
    attempts: 3,
    now: NOW,
    startedAt: NOW,
  })
  assert.equal(last.action, 'quarantine')
})

test('硬拦截：manual 直接隔离；hard_platform/unknown 经 3 次有界退避后隔离', () => {
  const manual = decideTargetAction({
    readiness: readiness(),
    refusal: { category: 'manual' },
    attempts: 0,
    now: NOW,
    startedAt: NOW,
  })
  assert.equal(manual.action, 'quarantine')
  if (manual.action === 'quarantine') {
    assert.equal(manual.reasonKind, 'manual')
    assert.match(manual.reasonText, /需人工处理/)
  }

  for (const category of ['hard_platform', 'unknown'] as const) {
    for (const attempts of [0, 1, 2]) {
      const action = decideTargetAction({
        readiness: readiness(),
        refusal: { category },
        attempts,
        now: NOW,
        startedAt: NOW,
      })
      assert.equal(action.action, 'retry_backoff', `${category}@${attempts}`)
    }
    const done = decideTargetAction({
      readiness: readiness(),
      refusal: { category },
      attempts: 3,
      now: NOW,
      startedAt: NOW,
    })
    assert.equal(done.action, 'quarantine', category)
    if (done.action === 'quarantine') {
      assert.equal(done.reasonKind, category === 'hard_platform' ? 'platform_locked' : 'unknown')
    }
  }
  assert.equal(legacyReasonKindForCategory('hard_platform'), 'platform_locked')
  assert.equal(legacyReasonKindForCategory('open_items'), 'blocked')
  assert.equal(legacyReasonKindForCategory('manual'), 'manual')
})

/* ---------------------------------------------------------------- 安全红线 */

test('安全红线逐项命中 → block_safety（worker / running-waiting / needs-you / unknown）', () => {
  const cases: { label: string; ready: ChatCloseReadiness; pattern: RegExp }[] = [
    { label: 'activeWorker', ready: readiness({ activeWorkerCount: 2 }), pattern: /活跃 Worker/ },
    { label: 'runningAgent', ready: readiness({ runningOrWaitingAgent: true }), pattern: /运行中或等待回复的 Agent/ },
    {
      label: 'needsYou',
      ready: readiness({ openItemsCount: 1, pendingNeedsYouItemIds: ['item-3'] }),
      pattern: /待你拍板/,
    },
    { label: 'itemsUnknown', ready: readiness({ openItemsCount: null, itemsUnknown: true }), pattern: /开放 Item 探针失败/ },
    { label: 'unreadUnknown', ready: readiness({ unreadCount: null, unreadUnknown: true }), pattern: /未读邮件探针失败/ },
    { label: 'openItemsExhausted', ready: readiness({ openItemsCount: 1, openItemIds: ['i'] }), pattern: /未关闭 Item/ },
  ]
  for (const entry of cases) {
    const attempts = entry.label === 'openItemsExhausted' ? 3 : 0
    const action = decideTargetAction({
      readiness: entry.ready,
      attempts,
      now: entry.label === 'openItemsExhausted' ? NOW + WAIT_ITEMS_GRACE_MS : NOW,
      startedAt: NOW,
    })
    assert.equal(action.action, 'block_safety', entry.label)
    if (action.action !== 'block_safety') throw new Error('unreachable')
    assert.ok(action.reasons.length > 0, entry.label)
    assert.match(action.reasonText, entry.pattern, entry.label)
    assert.doesNotMatch(action.reasonText, /Command failed|\/Users\/|\/Applications\//)
  }
})

test('refusal 分类为 safety 时即使 readiness 看似干净也 block_safety', () => {
  const action = decideTargetAction({
    readiness: readiness(),
    refusal: { category: 'safety' },
    attempts: 0,
    now: NOW,
    startedAt: NOW,
  })
  assert.equal(action.action, 'block_safety')
})

test('safetyRedlineReasons 对干净就绪度返回空数组', () => {
  assert.deepEqual(safetyRedlineReasons(readiness()), [])
})

/* ---------------------------------------------------------------- 拒绝原因分类（含合并串细分） */

test('classifyCloseRefusalV2：looking / open_items / automation / manual / worker / 无法识别', () => {
  assert.equal(classifyCloseRefusalV2('Someone is looking at it.'), 'looking')
  assert.equal(classifyCloseRefusalV2('It has open items.'), 'open_items')
  assert.equal(classifyCloseRefusalV2('An automation runs in it.'), 'hard_platform')
  assert.equal(classifyCloseRefusalV2('It is a Home Chat.'), 'manual')
  assert.equal(classifyCloseRefusalV2('It belongs to a group chat.'), 'manual')
  assert.equal(classifyCloseRefusalV2('It answers a conversation in another app, such as Slack.'), 'manual')
  assert.equal(classifyCloseRefusalV2('A teammate has it open.'), 'manual')
  assert.equal(classifyCloseRefusalV2('It is a teammate\'s chat.'), 'manual')
  assert.equal(classifyCloseRefusalV2('It is the chat you are asking from.'), 'manual')
  assert.equal(classifyCloseRefusalV2('Reviewer has no such chat here.'), 'manual')
  assert.equal(classifyCloseRefusalV2('It is a worker.'), 'safety')
  assert.equal(classifyCloseRefusalV2('It is a worker terminal.'), 'safety')
  assert.equal(classifyCloseRefusalV2('Something unexpected.'), 'unknown')
  assert.equal(classifyCloseRefusalV2(''), 'unknown')
  assert.equal(classifyCloseRefusalV2('Command failed: /Applications/Orca.app/bin/orca bot chats close'), 'unknown')
})

test('合并拒绝串按 readiness 细分：worker→safety；unread→temporary；干净→hard_platform；unknown→unknown', () => {
  const merged = 'It has running workers, unread mail or an unanswered request.'
  assert.equal(classifyCloseRefusalV2(merged, readiness({ activeWorkerCount: 1 })), 'safety')
  assert.equal(classifyCloseRefusalV2(merged, readiness({ runningOrWaitingAgent: true })), 'safety')
  assert.equal(classifyCloseRefusalV2(merged, readiness({ pendingNeedsYouItemIds: ['i1'] })), 'safety')
  assert.equal(classifyCloseRefusalV2(merged, readiness({ unreadCount: 3 })), 'temporary')
  assert.equal(classifyCloseRefusalV2(merged, readiness()), 'hard_platform')
  assert.equal(classifyCloseRefusalV2(merged, readiness({ itemsUnknown: true, openItemsCount: null })), 'unknown')
  assert.equal(classifyCloseRefusalV2(merged, readiness({ unreadUnknown: true, unreadCount: null })), 'unknown')
  assert.equal(classifyCloseRefusalV2(merged), 'hard_platform')
})

test('busy 串按 readiness 区分：worker→safety；干净/未读→temporary；无 readiness→safety', () => {
  const busy = 'It is working, has a message waiting, or waits for an answer.'
  assert.equal(classifyCloseRefusalV2(busy, readiness({ activeWorkerCount: 1 })), 'safety')
  assert.equal(classifyCloseRefusalV2(busy, readiness({ runningOrWaitingAgent: true })), 'safety')
  assert.equal(classifyCloseRefusalV2(busy, readiness({ unreadCount: 1 })), 'temporary')
  assert.equal(classifyCloseRefusalV2(busy, readiness()), 'temporary')
  assert.equal(classifyCloseRefusalV2(busy, readiness({ itemsUnknown: true, openItemsCount: null })), 'unknown')
  assert.equal(classifyCloseRefusalV2(busy), 'safety')
})

test('分类与文案输出脱敏：不携带路径、英文裸错或 chatId', () => {
  const categories = [
    'looking',
    'temporary',
    'open_items',
    'hard_platform',
    'safety',
    'manual',
    'unknown',
  ] as const
  for (const category of categories) {
    const text = reasonTextForCategory(category)
    assert.ok(text.length > 0)
    assert.match(text, /[\u4e00-\u9fff]/)
    assert.doesNotMatch(text, /\/Users\/|\/Applications\/|Command failed|orca_session_id:|chat-a/)
  }
  // classify 只返回分类枚举，不返回原文。
  const result = classifyCloseRefusalV2('Command failed: /Users/alice/repo/orca bot chats close')
  assert.equal(result, 'unknown')
})

/* ---------------------------------------------------------------- 脱敏辅助 */

test('sanitizeReasonText 剥离本机路径 / 英文裸错 / chatId 裸串，输出纯中文', () => {
  const chatId = 'orca_session_id:11111111-2222-3333-4444-555555555555'
  const samples = [
    'Command failed: /Applications/Orca.app/Contents/Resources/bin/orca bot chats close',
    '无法关闭 /Users/alice/project/plugins/task-flow 的窗口',
    'ENOENT: no such file or directory, open /Volumes/LogicExt/repo',
    `会话 ${chatId} 拒绝关闭`,
    'C:\\Users\\alice\\orca\\bin\\orca.exe refused',
    '   ',
  ]
  for (const sample of samples) {
    const cleaned = sanitizeReasonText(sample, chatId)
    assert.ok(cleaned.length > 0, sample)
    assert.match(cleaned, /[\u4e00-\u9fff]/, sample)
    assert.doesNotMatch(cleaned, /Command failed|\/Users\/|\/Applications\/|\/Volumes\/|C:\\\\|ENOENT/i, sample)
    assert.doesNotMatch(cleaned, /11111111-2222-3333-4444-555555555555/, sample)
  }
  assert.equal(sanitizeReasonText('标签页正被查看，切离后自动完成'), '标签页正被查看，切离后自动完成')

  const bare = sanitizeReasonText('无法关闭 chat-abc_123、session_xyz 与 ctx-999 的窗口')
  assert.match(bare, /[\u4e00-\u9fff]/)
  assert.doesNotMatch(bare, /chat-abc_123|session_xyz|ctx-999/)
})

/* ---------------------------------------------------------------- 卡片级收敛与归档解耦 */

test('归档解耦：安全红线已清且仅剩 quarantine → archived + 隔离项', () => {
  const decision = decideCardConvergence({
    targets: [
      target({ chatId: 'chat-1', state: 'closed' }),
      target({ chatId: 'chat-2', state: 'closed' }),
      target({
        chatId: 'chat-3',
        state: 'quarantined',
        botName: 'Reviewer',
        lastReasonKind: 'platform_locked',
        lastReasonText: '该窗口被宿主系统锁死',
      }),
    ],
    safety: { activeWorkerCount: 0, openItemsCount: 0, unreadUnknown: false },
    now: NOW,
  })
  assert.equal(decision.blockedSafety, false)
  assert.equal(decision.canArchive, true)
  assert.equal(decision.archivedAt, NOW)
  assert.equal(decision.nextState, 'archived')
  assert.deepEqual(decision.quarantineChatIds, ['chat-3'])
  assert.equal(decision.isolatedItems.length, 1)
  assert.equal(decision.isolatedItems[0].reasonKind, 'platform_locked')
  assert.equal(decision.isolatedItems[0].botName, 'Reviewer')
  assert.equal(decision.cleanupProgress.total, 3)
  assert.equal(decision.cleanupProgress.closed, 2)
  assert.equal(decision.cleanupProgress.pending, 0)
  assert.equal(decision.needsWait, false)
  assert.equal(decision.needsRetry, false)
})

test('全部 closed 归档时无隔离项', () => {
  const decision = decideCardConvergence({
    targets: [target({ chatId: 'chat-1' }), target({ chatId: 'chat-2' })],
    safety: {},
    now: NOW,
  })
  assert.equal(decision.canArchive, true)
  assert.equal(decision.isolatedItems.length, 0)
  assert.equal(decision.nextState, 'archived')
})

test('安全红线汇总命中 → 阻断归档，逐项中文原因，仍需重试', () => {
  const decision = decideCardConvergence({
    targets: [target({ chatId: 'chat-1', state: 'closed' })],
    safety: {
      activeWorkerCount: 2,
      runningOrWaitingAgent: true,
      pendingNeedsYouItemIds: ['i1', 'i2'],
      openItemsCount: 1,
      itemsUnknown: false,
      unreadUnknown: true,
    },
    now: NOW,
  })
  assert.equal(decision.blockedSafety, true)
  assert.equal(decision.canArchive, false)
  assert.equal(decision.archivedAt, undefined)
  assert.equal(decision.nextState, 'blocked')
  assert.equal(decision.needsRetry, true)
  const joined = decision.blockedReasons.join('；')
  assert.match(joined, /2 个活跃 Worker/)
  assert.match(joined, /运行中或等待回复的 Agent/)
  assert.match(joined, /2 项待你拍板/)
  assert.match(joined, /1 个未关闭 Item/)
  assert.match(joined, /未读邮件探针失败/)
  assert.doesNotMatch(joined, /Command failed|\/Users\/|\/Applications\//)
})

test('探针 unknown 严格 fail-safe：itemsUnknown / unreadUnknown 均阻断归档', () => {
  const items = decideCardConvergence({
    targets: [target()],
    safety: { openItemsCount: null, itemsUnknown: true },
    now: NOW,
  })
  assert.equal(items.blockedSafety, true)
  assert.equal(items.canArchive, false)
  const unread = decideCardConvergence({
    targets: [target()],
    safety: { unreadUnknown: true },
    now: NOW,
  })
  assert.equal(unread.blockedSafety, true)
  assert.equal(unread.canArchive, false)
})

test('旧 blocked 卡片：安全红线已清且仅剩平台锁死窗口 → 自动收敛归档并隔离', () => {
  const decision = decideCardConvergence({
    previousState: 'blocked',
    targets: [
      target({ chatId: 'chat-old-1', state: 'closed' }),
      target({
        chatId: 'chat-old-2',
        state: 'blocked_safety',
        botName: 'Worker Bot',
        lastReasonKind: 'platform_locked',
        lastReasonText: 'Command failed: /Applications/Orca.app/bin/orca bot chats close',
      }),
    ],
    safety: { activeWorkerCount: 0, openItemsCount: 0 },
    now: NOW,
  })
  assert.equal(decision.blockedSafety, false)
  assert.equal(decision.canArchive, true)
  assert.equal(decision.convergedFromBlocked, true)
  assert.equal(decision.isolatedItems.length, 1)
  assert.deepEqual(decision.quarantineChatIds, ['chat-old-2'])
  assert.doesNotMatch(decision.isolatedItems[0].reasonText, /Command failed|\/Applications\//)
})

test('旧 blocked 卡片若仍有安全红线或开放 Item 目标 → 不归档，回到阻断/继续推进', () => {
  const stillRed = decideCardConvergence({
    previousState: 'blocked',
    targets: [target({ chatId: 'chat-old', state: 'blocked_safety', lastReasonKind: 'platform_locked' })],
    safety: { activeWorkerCount: 1 },
    now: NOW,
  })
  assert.equal(stillRed.blockedSafety, true)
  assert.equal(stillRed.canArchive, false)
  assert.equal(stillRed.convergedFromBlocked, false)

  const stillOpenItems = decideCardConvergence({
    previousState: 'blocked',
    targets: [
      target({
        chatId: 'chat-old',
        state: 'blocked_safety',
        lastReasonKind: 'open_items',
        lastReasonText: '仍有未关闭 Item',
      }),
    ],
    safety: { openItemsCount: 0 },
    now: NOW,
  })
  assert.equal(stillOpenItems.blockedSafety, true)
  assert.equal(stillOpenItems.canArchive, false)
  assert.equal(stillOpenItems.isolatedItems.length, 0)
})

test('仍有非隔离目标在推进 → 不归档但非红线，保持 cleaning 并等待/重试', () => {
  const decision = decideCardConvergence({
    targets: [
      target({ chatId: 'chat-1', state: 'closed' }),
      target({ chatId: 'chat-2', state: 'retrying', lastReasonKind: 'looking' }),
    ],
    safety: {},
    now: NOW,
  })
  assert.equal(decision.blockedSafety, false)
  assert.equal(decision.canArchive, false)
  assert.equal(decision.nextState, 'cleaning')
  assert.equal(decision.needsWait, true)
  assert.equal(decision.needsRetry, true)
  assert.deepEqual(decision.pendingChatIds, ['chat-2'])
  assert.equal(decision.cleanupProgress.closed, 1)
  assert.equal(decision.cleanupProgress.pending, 1)
  assert.equal(decision.cleanupProgress.items?.[1].state, 'looking')
})

test('cleanupProgress.items 上限 20，超出只保留计数', () => {
  const targets = Array.from({ length: 25 }, (_, index) =>
    target({ chatId: `chat-${index}`, state: 'closed' }),
  )
  const decision = decideCardConvergence({ targets, safety: {}, now: NOW })
  assert.equal(decision.cleanupProgress.total, 25)
  assert.equal(decision.cleanupProgress.closed, 25)
  assert.equal(decision.cleanupProgress.items?.length, CLEANUP_PROGRESS_ITEMS_LIMIT)
  assert.equal(CLEANUP_PROGRESS_ITEMS_LIMIT, 20)
})

test('blocked_safety 的 cleanupProgress 投影为 retryable=true，closed/quarantined 为 false', () => {
  const decision = decideCardConvergence({
    targets: [
      target({
        chatId: 'chat-blocked',
        state: 'blocked_safety',
        lastReasonKind: 'blocked',
        lastReasonText: '仍有 1 个未关闭 Item',
      }),
      target({ chatId: 'chat-closed', state: 'closed' }),
      target({ chatId: 'chat-quarantined', state: 'quarantined', lastReasonKind: 'platform_locked' }),
    ],
    safety: {},
    now: NOW,
  })
  const items = decision.cleanupProgress.items ?? []
  const blocked = items.find((item) => item.chatId === 'chat-blocked')
  assert.equal(blocked?.state, 'blocked')
  assert.equal(blocked?.retryable, true)
  assert.equal(items.find((item) => item.chatId === 'chat-closed')?.retryable, false)
  assert.equal(items.find((item) => item.chatId === 'chat-quarantined')?.retryable, false)
})
