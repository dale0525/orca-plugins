import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCreatorProbeCache, resolveCreatorFallbacks } from '../src/runtime.ts'
import type { RawWorker } from '../src/protocol.ts'

function worker(patch: Partial<RawWorker> & { dispatchId: string }): RawWorker {
  return { state: 'working', liveness: 'live', ...patch } as RawWorker
}

const NEVER = new Set<string>()

test('resolveCreatorFallbacks 只对无 item.links 的活 Worker 查询，且跨轮询命中缓存不重复调用', async () => {
  const calls: string[] = []
  const fetchCreator = async (taskId: string) => {
    calls.push(taskId)
    return { ok: true, creatorOrcaSessionId: 'chat-exp', dispatchId: null }
  }
  const cache = createCreatorProbeCache()
  const workers: RawWorker[] = [
    worker({ dispatchId: 'ctx_linked', taskId: 't-linked' }), // item.links 已有 owner → 不查
    worker({ dispatchId: 'ctx_bare', taskId: 't-bare' }), // 无链接活 Worker → 查一次
    worker({ dispatchId: 'ctx_exited', taskId: 't-exited', liveness: 'exited' }), // 非活 → 不查
    worker({ dispatchId: 'ctx_notask' }), // 无 taskId → 不查
  ]
  const itemLinkedDispatchIds = new Set(['ctx_linked'])

  const first = await resolveCreatorFallbacks({ workers, itemLinkedDispatchIds, cache, now: 1000, fetchCreator })
  assert.deepEqual(calls, ['t-bare'], '仅对无链接的活 Worker 查询一次')
  assert.deepEqual(first, { ctx_bare: 'chat-exp' })

  const second = await resolveCreatorFallbacks({
    workers,
    itemLinkedDispatchIds,
    cache,
    now: 1000 + 15_000,
    fetchCreator,
  })
  assert.deepEqual(calls, ['t-bare'], '第二次轮询命中缓存，零重复 CLI 调用')
  assert.deepEqual(second, { ctx_bare: 'chat-exp' })
})

test('resolveCreatorFallbacks 失败/超时按短 TTL 退避重试，绝不抛异常', async () => {
  const cache = createCreatorProbeCache()
  let attempts = 0
  const failing = async () => {
    attempts += 1
    throw new Error('orca orchestration dispatch-show timed out')
  }
  const workers = [worker({ dispatchId: 'ctx_bare', taskId: 't-bare' })]

  const first = await resolveCreatorFallbacks({ workers, itemLinkedDispatchIds: NEVER, cache, now: 1000, fetchCreator: failing })
  assert.deepEqual(first, {}, '失败不产生归属也不抛')
  assert.equal(attempts, 1)

  const during = await resolveCreatorFallbacks({
    workers,
    itemLinkedDispatchIds: NEVER,
    cache,
    now: 1000 + 15_000,
    fetchCreator: failing,
  })
  assert.deepEqual(during, {})
  assert.equal(attempts, 1, '退避窗口内不重试（15s < 30s）')

  const after = await resolveCreatorFallbacks({
    workers,
    itemLinkedDispatchIds: NEVER,
    cache,
    now: 1000 + 31_000,
    fetchCreator: failing,
  })
  assert.deepEqual(after, {})
  assert.equal(attempts, 2, '退避结束后重试')
})

test('resolveCreatorFallbacks 命中后按 dispatchId 持久缓存（creator 不可变，与 taskId 无关）', async () => {
  const cache = createCreatorProbeCache()
  const calls: string[] = []
  const fetchCreator = async (taskId: string) => {
    calls.push(taskId)
    return { ok: true, creatorOrcaSessionId: 'chat-exp', dispatchId: null }
  }
  await resolveCreatorFallbacks({
    workers: [worker({ dispatchId: 'ctx_bare', taskId: 't-bare' })],
    itemLinkedDispatchIds: NEVER,
    cache,
    now: 1000,
    fetchCreator,
  })
  // 同一个 dispatch（创建者不可变）换了 taskId 也不得重复查询。
  const again = await resolveCreatorFallbacks({
    workers: [worker({ dispatchId: 'ctx_bare', taskId: 't-other' })],
    itemLinkedDispatchIds: NEVER,
    cache,
    now: 1000 + 60_000,
    fetchCreator,
  })
  assert.deepEqual(calls, ['t-bare'])
  assert.deepEqual(again, { ctx_bare: 'chat-exp' })
})

test('creator 缓存按容量上限淘汰，不会随轮询无限增长', async () => {
  const cache = createCreatorProbeCache()
  const fetchCreator = async () => ({ ok: true, creatorOrcaSessionId: 'chat-exp', dispatchId: null })
  for (let index = 0; index < 520; index += 1) {
    await resolveCreatorFallbacks({
      workers: [worker({ dispatchId: `ctx_${index}`, taskId: `t_${index}` })],
      itemLinkedDispatchIds: NEVER,
      cache,
      now: 1000,
      fetchCreator,
    })
  }
  assert.ok(cache.creatorChat.size <= 500, `缓存被限制在上限内（实际 ${cache.creatorChat.size}）`)
})

test('空白 creator 字段不关闭兜底探测，也不被当作 owner（P2-1）', async () => {
  const cache = createCreatorProbeCache()
  let calls = 0
  const fetchCreator = async () => {
    calls += 1
    return { ok: true, creatorOrcaSessionId: 'chat-exp', dispatchId: null }
  }
  const workers = [
    worker({ dispatchId: 'ctx_blank', taskId: 't-blank', creatorOrcaSessionId: '   ', creator_orca_session_id: '' }),
  ]
  const result = await resolveCreatorFallbacks({ workers, itemLinkedDispatchIds: NEVER, cache, now: 1000, fetchCreator })
  assert.equal(calls, 1, '空白/仅空白字段仍触发一次 dispatch-show 探测')
  assert.deepEqual(result, { ctx_blank: 'chat-exp' }, '探测结果正常生效')
})

test('dispatch-show 返回的 dispatch.id 与当前 dispatchId 不同时放弃采用（不缓存不挂接，P2-3）', async () => {
  const cache = createCreatorProbeCache()
  let calls = 0
  const fetchCreator = async () => {
    calls += 1
    return { ok: true, creatorOrcaSessionId: 'chat-exp', dispatchId: 'ctx_other' }
  }
  const workers = [worker({ dispatchId: 'ctx_bare', taskId: 't-bare' })]
  const first = await resolveCreatorFallbacks({ workers, itemLinkedDispatchIds: NEVER, cache, now: 1000, fetchCreator })
  assert.deepEqual(first, {}, '错谱系响应不产生归属')
  assert.equal(cache.creatorChat.has('ctx_bare'), false, '错谱系响应不写入 creator 缓存')
  // 已进入短暂退避，避免下一轮立即重复探测错误答案。
  const during = await resolveCreatorFallbacks({
    workers,
    itemLinkedDispatchIds: NEVER,
    cache,
    now: 1000 + 15_000,
    fetchCreator,
  })
  assert.deepEqual(during, {})
  assert.equal(calls, 1)
})

test('dispatch-show 返回的 dispatch.id 与当前 dispatchId 一致时正常采用（P2-3）', async () => {
  const cache = createCreatorProbeCache()
  const fetchCreator = async () => ({ ok: true, creatorOrcaSessionId: 'chat-exp', dispatchId: 'ctx_bare' })
  const workers = [worker({ dispatchId: 'ctx_bare', taskId: 't-bare' })]
  const result = await resolveCreatorFallbacks({ workers, itemLinkedDispatchIds: NEVER, cache, now: 1000, fetchCreator })
  assert.deepEqual(result, { ctx_bare: 'chat-exp' })
  assert.equal(cache.creatorChat.get('ctx_bare'), 'chat-exp')
})

test('超出总时间预算的探测留待下一轮：不阻塞刷新、不缓存、不写退避（P2-2）', async () => {
  const cache = createCreatorProbeCache()
  let calls = 0
  const hanging = () =>
    new Promise<never>(() => {
      // 永不 resolve，模拟 CLI 挂起
    }).finally(() => {
      calls += 1
    })
  const workers = [worker({ dispatchId: 'ctx_bare', taskId: 't-bare' })]
  const started = Date.now()
  const result = await resolveCreatorFallbacks({
    workers,
    itemLinkedDispatchIds: NEVER,
    cache,
    now: 1000,
    fetchCreator: hanging as unknown as () => Promise<{ ok: boolean; creatorOrcaSessionId: string | null; dispatchId: string | null }>,
    budgetMs: 40,
    concurrency: 1,
  })
  const elapsed = Date.now() - started
  assert.deepEqual(result, {}, '挂起探测不产生归属')
  assert.ok(elapsed < 1_000, `按总时间预算提前返回（耗时 ${elapsed}ms）`)
  assert.equal(cache.creatorChat.has('ctx_bare'), false, '未解析结果不缓存')
  assert.equal(cache.backoffUntil.has('ctx_bare'), false, '预算超时不写失败退避，下一轮可重试')
  assert.equal(calls, 0, '挂起探测尚未结算')
})
