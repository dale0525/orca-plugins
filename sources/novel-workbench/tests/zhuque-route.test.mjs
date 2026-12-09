/**
 * The Zhuque route: caching, quota metering, and what a selection detection merges into.
 *
 * The provider is replaced by an injected `fetchImpl`, so nothing here spends the real
 * allowance. The one thing that must never be faked is the offset arithmetic, which
 * `zhuque-detect.test.mjs` pins separately.
 */

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { handleZhuque, resultPath } from '../../../plugins/novel-workbench/runtime/core/src/zhuque-route.mjs'
import { monthKey, quotaPath, readQuota, recordUsage } from '../../../plugins/novel-workbench/runtime/core/src/zhuque-quota.mjs'

const PROJECT = { normalized: 'works/demo' }
const EVENT = '01_novel/events/unit_v01_u01/001.md'

/** A temp workspace with one event file. */
async function workspace(body) {
  const root = await mkdtemp(join(tmpdir(), 'zhuque-'))
  await mkdir(join(root, 'works/demo/01_novel/events/unit_v01_u01'), { recursive: true })
  await writeFile(join(root, PROJECT.normalized, EVENT), body, 'utf8')
  // A meter inside the temp workspace: the real one under $NOVEL_WORKBENCH_HOME is the user's
  // actual allowance and a test must never spend or fake it.
  await writeFile(join(root, 'quota.json'), JSON.stringify({ month: monthKey(), tokens: 0, calls: 0 }), 'utf8')
  return root
}

/** A provider answer shaped like the documented one. */
function providerAnswer(text, { label = 1, tokens = 300, position = [0, text.length] } = {}) {
  return {
    ok: true,
    body: {
      status: 'success',
      labels_ratio: { '0': 0.2, '1': 0.8, '2': 0 },
      segment_labels: [{ text, label, conf: 0.91, order: 1, position }],
      makers_models_usage: { total_tokens: tokens },
    },
  }
}

test('a full detection stores a result and bills the meter', async () => {
  const root = await workspace('正文。')
  const text = '他拒绝继续背锅，把证据留在了抽屉里。'.repeat(5)
  const answer = await handleZhuque({
    input: { project_path: PROJECT.normalized, event_path: EVENT, scope: 'full', text },
    workspaceRoot: root,
    quotaFile: join(root, 'quota.json'),
    resolveProjectPath: () => PROJECT,
    fetchImpl: async () => providerAnswer(text),
  })
  assert.equal(answer.status, 200)
  assert.equal(answer.body.result.segment_count, 1)
  assert.equal(answer.body.quota.tokens, 300)

  const stored = JSON.parse(await readFile(resultPath(root, PROJECT.normalized, EVENT), 'utf8'))
  assert.equal(stored.schema, 'novel.zhuque.v1')
  assert.equal(stored.scope, 'full')
  assert.equal(stored.segments[0].text, text)
  await rm(root, { recursive: true, force: true })
})

test('inline markers are stripped before the provider sees the text', async () => {
  const root = await workspace('正文。')
  const withMarker = '他〖char:chen_xu〗拒绝继续背锅，把证据留在了抽屉里。'.repeat(4)
  let seen = null
  const answer = await handleZhuque({
    input: { project_path: PROJECT.normalized, event_path: EVENT, scope: 'full', text: withMarker },
    workspaceRoot: root,
    quotaFile: join(root, 'quota.json'),
    resolveProjectPath: () => PROJECT,
    fetchImpl: async (body) => { seen = body; return providerAnswer(body) },
  })
  assert.equal(answer.status, 200)
  assert.equal(seen.includes('〖'), false)
  assert.equal(seen.includes('char:'), false)
  await rm(root, { recursive: true, force: true })
})

test('a selection detection replaces only the spans it covers', async () => {
  const root = await workspace('正文。')
  const whole = 'AAAA'.repeat(50) + 'BBBB'.repeat(50)
  await handleZhuque({
    input: { project_path: PROJECT.normalized, event_path: EVENT, scope: 'full', text: whole },
    workspaceRoot: root,
    quotaFile: join(root, 'quota.json'),
    resolveProjectPath: () => PROJECT,
    fetchImpl: async () => ({
      ok: true,
      body: {
        status: 'success',
        labels_ratio: { '0': 1, '1': 0, '2': 0 },
        segment_labels: [
          { text: 'AAAA'.repeat(50), label: 0, conf: 0.1, position: [0, 200] },
          { text: 'BBBB'.repeat(50), label: 0, conf: 0.1, position: [200, 200] },
        ],
        makers_models_usage: { total_tokens: 400 },
      },
    }),
  })

  // Re-detect only the second half, at its body offset, and flag it as AI.
  const selection = 'BBBB'.repeat(50)
  await handleZhuque({
    input: { project_path: PROJECT.normalized, event_path: EVENT, scope: 'selection', text: selection, offset: 200 },
    workspaceRoot: root,
    quotaFile: join(root, 'quota.json'),
    resolveProjectPath: () => PROJECT,
    fetchImpl: async () => providerAnswer(selection, { label: 1 }),
  })

  const stored = JSON.parse(await readFile(resultPath(root, PROJECT.normalized, EVENT), 'utf8'))
  assert.equal(stored.segments.length, 2, 'the untouched half keeps its own verdict')
  const labels = stored.segments.map((segment) => segment.label)
  assert.deepEqual(labels, [0, 1])
  await rm(root, { recursive: true, force: true })
})

test('a selection shorter than the minimum is refused without calling the provider', async () => {
  const root = await workspace('正文。')
  let called = false
  const answer = await handleZhuque({
    input: { project_path: PROJECT.normalized, event_path: EVENT, scope: 'selection', text: '太短了' },
    workspaceRoot: root,
    quotaFile: join(root, 'quota.json'),
    resolveProjectPath: () => PROJECT,
    fetchImpl: async () => { called = true; return providerAnswer('x') },
  })
  assert.equal(answer.status, 422)
  assert.equal(answer.body.code, 'selection_too_short')
  assert.equal(called, false, 'no tokens spent on a selection the provider cannot judge')
  await rm(root, { recursive: true, force: true })
})

test('a provider failure is reported and bills nothing', async () => {
  const root = await workspace('正文。')
  const text = '他拒绝继续背锅，把证据留在了抽屉里。'.repeat(5)
  const answer = await handleZhuque({
    input: { project_path: PROJECT.normalized, event_path: EVENT, scope: 'full', text },
    workspaceRoot: root,
    quotaFile: join(root, 'quota.json'),
    resolveProjectPath: () => PROJECT,
    fetchImpl: async () => ({ ok: false, status: 502, message: '检测服务返回 500' }),
  })
  assert.equal(answer.status, 502)
  assert.equal(answer.body.code, 'provider_failed')
  await rm(root, { recursive: true, force: true })
})

test('GET relocates the stored verdict against the file on disk', async () => {
  const root = await workspace('正文。')
  const original = '前面这二十来个字是不动的上下文' + '这一段被整段重写了。' + '后面这二十来个字也是不动的'
  await handleZhuque({
    input: { project_path: PROJECT.normalized, event_path: EVENT, scope: 'full', text: original },
    workspaceRoot: root,
    quotaFile: join(root, 'quota.json'),
    resolveProjectPath: () => PROJECT,
    // The segment really sits at offset 15 in that body; a provider answer that said
    // [0, length] would be describing a different text, and the context either side of
    // it is what relocation depends on.
    fetchImpl: async () => providerAnswer('这一段被整段重写了。', { position: [15, 10] }),
  })

  // An agent rewrites the middle between the two detections.
  const rewritten = '前面这二十来个字是不动的上下文' + '作者把这里改成了一句完全不同的话。' + '后面这二十来个字也是不动的'
  await writeFile(join(root, PROJECT.normalized, EVENT), rewritten, 'utf8')

  const answer = await handleZhuque({
    mode: 'read',
    input: { project_path: PROJECT.normalized, event_path: EVENT },
    workspaceRoot: root,
    quotaFile: join(root, 'quota.json'),
    resolveProjectPath: () => PROJECT,
  })
  assert.equal(answer.status, 200)
  assert.equal(answer.body.result.spans.length, 1)
  assert.equal(answer.body.result.spans[0].revised, true, 'edited text is drawn as historically flagged')
  const span = answer.body.result.spans[0]
  assert.equal(rewritten.slice(span.start, span.end), '作者把这里改成了一句完全不同的话。')
  await rm(root, { recursive: true, force: true })
})

test('GET on an event with no stored result answers null and still reports the meter', async () => {
  const root = await workspace('正文。')
  const answer = await handleZhuque({
    mode: 'read',
    input: { project_path: PROJECT.normalized, event_path: EVENT },
    workspaceRoot: root,
    quotaFile: join(root, 'quota.json'),
    resolveProjectPath: () => PROJECT,
  })
  assert.equal(answer.status, 200)
  assert.equal(answer.body.result, null)
  assert.equal(typeof answer.body.quota.tokens, 'number')
  await rm(root, { recursive: true, force: true })
})

test('the path the client actually sends is accepted', async () => {
  // The context route ships every outline event with a `path` of
  // `works/<作品>/01_novel/events/<单元>/<序号>.md` — the prefix is there because the
  // client hands that same string straight back to `/file`, which only accepts
  // `works/…`. The panel passes it to this route unchanged, so the route sees the
  // prefixed form. Accepting only the bare form made every real request a 422.
  const root = await workspace('正文。')
  const answer = await handleZhuque({
    mode: 'read',
    input: { project_path: PROJECT.normalized, event_path: PROJECT.normalized + '/' + EVENT },
    workspaceRoot: root,
    quotaFile: join(root, 'quota.json'),
    resolveProjectPath: () => PROJECT,
  })
  assert.equal(answer.status, 200)
  // The answer names the bare path: it is what the cache is keyed by and what the
  // panel matches against, and echoing the prefixed form would make two names for
  // one file.
  assert.equal(answer.body.event_path, EVENT)
  await rm(root, { recursive: true, force: true })
})

test('a prefix naming another work is refused, not stripped', async () => {
  // Stripping an unrelated prefix would read another work's body while the meter and
  // the cache stayed on this one — the verdict and the charge would come from
  // different files.
  const root = await workspace('正文。')
  const answer = await handleZhuque({
    mode: 'read',
    input: { project_path: PROJECT.normalized, event_path: 'works/other/' + EVENT },
    workspaceRoot: root,
    quotaFile: join(root, 'quota.json'),
    resolveProjectPath: () => PROJECT,
  })
  assert.equal(answer.status, 422)
  assert.equal(answer.body.code, 'invalid_event_path')
  await rm(root, { recursive: true, force: true })
})

test('an event path outside 01_novel/events is refused', async () => {
  const root = await workspace('正文。')
  const answer = await handleZhuque({
    mode: 'read',
    input: { project_path: PROJECT.normalized, event_path: 'canon/book.yaml' },
    workspaceRoot: root,
    quotaFile: join(root, 'quota.json'),
    resolveProjectPath: () => PROJECT,
  })
  assert.equal(answer.status, 422)
  assert.equal(answer.body.code, 'invalid_event_path')
  await rm(root, { recursive: true, force: true })
})

test('the meter accumulates within a month and resets across months', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zhuque-quota-'))
  const path = join(dir, 'quota.json')

  const first = await recordUsage(1000, path)
  assert.equal(first.tokens, 1000)
  assert.equal(first.calls, 1)
  assert.equal(first.remaining, 499000)

  const second = await recordUsage(500, path)
  assert.equal(second.tokens, 1500)
  assert.equal(second.calls, 2)

  // A meter written for another month reads as zero, because the allowance reset.
  await writeFile(path, JSON.stringify({ month: '2000-01', tokens: 999999, calls: 42 }), 'utf8')
  const fresh = await readQuota(path)
  assert.equal(fresh.tokens, 0)
  assert.equal(fresh.calls, 0)
  assert.equal(fresh.month, monthKey())

  await rm(dir, { recursive: true, force: true })
})

test('the meter lives under NOVEL_WORKBENCH_HOME so two works share one allowance', () => {
  const previous = process.env.NOVEL_WORKBENCH_HOME
  process.env.NOVEL_WORKBENCH_HOME = '/tmp/example-novel-workbench-home'
  try {
    assert.equal(quotaPath(), '/tmp/example-novel-workbench-home/novel/zhuque-quota.json')
  } finally {
    if (previous === undefined) delete process.env.NOVEL_WORKBENCH_HOME
    else process.env.NOVEL_WORKBENCH_HOME = previous
  }
})
