/**
 * The detector is off until someone fills the plugin setting in.
 *
 * `zhuque-key.mjs` reads the environment once, when it is first evaluated, so this file
 * clears `NOVEL_ZHUQUE_API_KEY` before importing the route. The provider is replaced by a
 * fetch that records being reached: an unconfigured detector must refuse before it can
 * spend any of the allowance that cannot be topped up.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const PROJECT = { normalized: 'works/demo' }
const EVENT = '01_novel/events/unit_v01_u01/001.md'

test('without a configured key the route answers 503 and points at the plugin setting', async () => {
  delete process.env.NOVEL_ZHUQUE_API_KEY
  const { handleZhuque } = await import('../runtime/core/src/zhuque-route.mjs')
  const root = await mkdtemp(join(tmpdir(), 'zhuque-unconfigured-'))
  await mkdir(join(root, PROJECT.normalized, '01_novel/events/unit_v01_u01'), { recursive: true })
  await writeFile(join(root, PROJECT.normalized, EVENT), '正文。', 'utf8')
  const realFetch = globalThis.fetch
  let reached = false
  globalThis.fetch = (async () => {
    reached = true
    throw new Error('an unconfigured detector must never reach the provider')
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
    assert.equal(answer.status, 503)
    assert.equal(answer.body.code, 'provider_failed')
    assert.match(answer.body.error, /朱雀检测密钥/)
    assert.match(answer.body.error, /插件设置/)
    assert.doesNotMatch(answer.body.error, /环境变量/)
    assert.equal(reached, false, 'nothing was sent to the provider')
  } finally {
    globalThis.fetch = realFetch
    await rm(root, { recursive: true, force: true })
  }
})
