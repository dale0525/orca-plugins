/**
 * A configured key is the only thing the provider ever sees.
 *
 * The key reaches the runtime as `NOVEL_ZHUQUE_API_KEY`, put there by the worker from the
 * plugin setting; this file pins the runtime half of that chain: the variable set before
 * the module is evaluated becomes a `Bearer` header on the one documented endpoint.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const PROJECT = { normalized: 'works/demo' }
const EVENT = '01_novel/events/unit_v01_u01/001.md'
const KEY = 'zhuque-fake-key'
const ENDPOINT = 'https://ai-gateway.edgeone.link/v1/providers/zhuque-text/classify'

test('a configured key is sent as a Bearer token to the one documented endpoint', async () => {
  process.env.NOVEL_ZHUQUE_API_KEY = KEY
  const { handleZhuque } = await import('../runtime/core/src/zhuque-route.mjs')
  const root = await mkdtemp(join(tmpdir(), 'zhuque-configured-'))
  await mkdir(join(root, PROJECT.normalized, '01_novel/events/unit_v01_u01'), { recursive: true })
  await writeFile(join(root, PROJECT.normalized, EVENT), '正文。', 'utf8')
  const realFetch = globalThis.fetch
  let seen = null
  globalThis.fetch = (async (url, init) => {
    seen = { url, init }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        status: 'success',
        labels_ratio: { '0': 0.2, '1': 0.8, '2': 0 },
        segment_labels: [{ text: '', label: 1, conf: 0.9, order: 1, position: [0, 1] }],
        makers_models_usage: { total_tokens: 300 },
      }),
    }
  })
  try {
    const answer = await handleZhuque({
      input: {
        project_path: PROJECT.normalized,
        event_path: EVENT,
        scope: 'full',
        text: '他拒绝继续背锅，把证据留在了抽屉里。'.repeat(5),
      },
      workspaceRoot: root,
      quotaFile: join(root, 'quota.json'),
      resolveProjectPath: () => PROJECT,
    })
    assert.equal(answer.status, 200)
    assert.equal(seen.url, ENDPOINT)
    assert.equal(seen.init.method, 'POST')
    assert.equal(seen.init.headers.authorization, `Bearer ${KEY}`)
    assert.equal(answer.body.quota.tokens, 300, 'the call was metered')
  } finally {
    globalThis.fetch = realFetch
    delete process.env.NOVEL_ZHUQUE_API_KEY
    await rm(root, { recursive: true, force: true })
  }
})
