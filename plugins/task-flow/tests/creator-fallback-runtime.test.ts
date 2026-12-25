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
    return { ok: true, creatorOrcaSessionId: 'chat-exp' }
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
    return { ok: true, creatorOrcaSessionId: 'chat-exp' }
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
  const fetchCreator = async () => ({ ok: true, creatorOrcaSessionId: 'chat-exp' })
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
