/**
 * The Zhuque detection route: one endpoint, two verbs.
 *
 * `GET`  answers the stored result for one event plus the month's remaining allowance.
 *        It never spends tokens, so the panel can call it on every mount.
 * `POST` runs a detection and stores what came back.
 *
 * ## What the Host owns and what the Client owns
 *
 * The Client sends the text it is showing, because the draft in the editor may be
 * newer than the file on disk and the writer expects the buttons to score what they
 * see. The Host strips the inline markers (`〖char:...〗`) before sending anything to
 * the provider — a marker is navigation, not prose, and the provider would score it as
 * content. Offsets in the answer are therefore relative to the *marker-stripped* body,
 * which is also the string the Client gets by walking its own text nodes while
 * skipping chips. Both sides count the same characters without ever comparing DOM.
 *
 * ## Why results are cached on disk
 *
 * The allowance is 500k tokens a month and cannot be bought. A detection result is
 * worth keeping across page loads, across Host restarts, and across the writer editing
 * the body — `zhuque-detect.mjs` relocates the stored segments against the current text
 * instead of asking the provider again. The cache is per work, under
 * `works/<work>/.novel-workbench/cache/zhuque/`.
 *
 * Unlike the rest of `.novel-workbench/cache/`, these files are versioned. A story ledger can be
 * rebuilt from the prose in a second; a verdict cannot be rebuilt at all — it is an
 * answer someone paid for out of an allowance that cannot be topped up. So a writer
 * who moves to another machine should still see what was already detected, and the
 * `.gitignore` re-includes this one subdirectory for that reason.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { stripProseAnchors } from './prose-anchors.mjs'
import { ZHUQUE_API_KEY, ZHUQUE_ENDPOINT } from './zhuque-key.mjs'
import { quotaPath, readQuota, recordUsage } from './zhuque-quota.mjs'
import { ratioOf, relocateSegments, segmentRecord } from './zhuque-detect.mjs'

/** The exact path this handler is registered under. */
export const ZHUQUE_PATH = '/api/novel/zhuque'

/** Refuse a selection shorter than this: the provider's own segments run ~270 characters
 *  and a handful of characters produces a meaningless verdict that still costs tokens. */
const MIN_SELECTION_CHARS = 60

/** A body longer than this is refused rather than silently truncated. The provider has
 *  no documented limit, but a full-length event is ~5,000 characters and anything far
 *  past that is a mistake worth reporting. */
const MAX_BODY_CHARS = 30000

/**
 * Reduce an event path to `01_novel/events/<单元>/<序号>.md`, or null if it is not one.
 *
 * Both forms arrive here. The context route ships each outline event's `path` as
 * `works/<作品>/01_novel/events/…`, because the client hands that same string to
 * `/file`, which only accepts the prefixed form; the panel passes it on unchanged.
 * The bare form is what the cache layout and the on-disk read expect. Accepting only
 * one of them made every request from the page a 422 that never reached the provider.
 *
 * A prefix naming a different work is refused rather than stripped: it would point
 * the read at another work's body while the meter and cache stayed on this one.
 *
 * @param {unknown} value - the `event_path` as received.
 * @param {string} projectPath - `works/<作品>` this request is about.
 * @returns {string|null} the bare event path, or null when it is not one.
 */
function normalizeEventPath(value, projectPath) {
  if (typeof value !== 'string' || value === '') return null
  const prefixed = projectPath + '/'
  const bare = value.startsWith(prefixed) ? value.slice(prefixed.length) : value
  return /^01_novel\/events\/[A-Za-z0-9_]+\/\d+\.md$/.test(bare) ? bare : null
}

/**
 * Where one event's stored result lives.
 *
 * The event path is `01_novel/events/<unit>/<ordinal>.md`; flattening it keeps the
 * cache browsable (`unit_v01_u01__002.json`) instead of one hash per file.
 *
 * @param {string} workspaceRoot - absolute workspace root.
 * @param {string} projectPath - `works/<作品>`.
 * @param {string} eventPath - project-relative event file path.
 * @returns {string} absolute path of the cache file.
 */
export function resultPath(workspaceRoot, projectPath, eventPath) {
  const flat = String(eventPath).replace(/^01_novel\/events\//, '').replace(/\.md$/, '').replaceAll('/', '__')
  return join(workspaceRoot, projectPath, '.novel-workbench', 'cache', 'zhuque', `${flat}.json`)
}

/**
 * Read one event's stored result.
 *
 * @param {string} file - absolute cache path.
 * @returns {Promise<object|null>} the stored record, or null when there is none.
 */
async function readResult(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

/**
 * Ask the provider to score one block of text.
 *
 * @param {string} text - the text to score, markers already removed.
 * @returns {Promise<{ok: boolean, body?: object, status?: number, message?: string}>} the provider's answer.
 */
async function callProvider(text) {
  if (ZHUQUE_API_KEY === '') {
    return {
      ok: false,
      status: 503,
      message: '未配置朱雀检测密钥：请在 Orca 插件设置中填写「朱雀检测密钥」，保存后自动加密并重启服务生效',
    }
  }
  let response
  try {
    response = await fetch(ZHUQUE_ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ZHUQUE_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ text, is_merge: true }),
    })
  } catch (error) {
    return { ok: false, status: 502, message: `检测服务连接失败：${error?.message ?? '未知原因'}` }
  }
  const raw = await response.text()
  if (!response.ok) {
    return { ok: false, status: 502, message: `检测服务返回 ${response.status}：${raw.slice(0, 200)}` }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, status: 502, message: '检测服务返回了无法解析的内容' }
  }
  if (parsed?.status !== 'success') {
    return { ok: false, status: 502, message: `检测未成功：${String(parsed?.msg || '未知原因')}` }
  }
  return { ok: true, body: parsed }
}

/**
 * Merge freshly scored segments into a stored result.
 *
 * A selection detection only covers part of the body, so its segments replace the
 * stored ones they overlap and leave the rest alone. That is what makes "detect the
 * selection, then detect it again after editing it" behave the way the writer expects:
 * the span's verdict is replaced, its neighbours keep theirs.
 *
 * @param {Array<object>} existing - stored segments.
 * @param {Array<object>} incoming - segments from this detection, body-absolute.
 * @returns {Array<object>} merged segments in body order.
 */
function mergeSegments(existing, incoming) {
  if (incoming.length === 0) return existing
  const low = incoming[0].start
  const high = incoming.reduce((max, segment) => Math.max(max, segment.end), incoming[0].end)
  const kept = existing.filter((segment) => segment.end <= low || segment.start >= high)
  return [...kept, ...incoming].sort((a, b) => a.start - b.start)
}

/**
 * Handle one request.
 *
 * Body: `{ project_path, event_path, scope: 'full'|'selection', text, offset? }`.
 * `text` is what the Client is showing; `offset` is where it starts inside the
 * marker-stripped body (only meaningful for a selection).
 *
 * @param {object} options - handler options.
 * @param {'read'|'detect'} options.mode - `read` answers the stored verdict and never
 *   spends tokens; `detect` runs a detection. An explicit mode rather than "no body
 *   means GET": a GET still carries `project_path` and `event_path`.
 * @param {object|null} options.input - parsed request body; for `read` it only carries
 *   the two path parameters.
 * @param {string} options.workspaceRoot - absolute workspace root.
 * @param {Function} options.resolveProjectPath - validates and resolves `project_path`.
 * @param {Function} [options.fetchImpl] - injectable fetch for tests.
 * @param {string} [options.quotaFile] - injectable meter path for tests; without it the
 *   meter is the machine-wide one under `$NOVEL_WORKBENCH_HOME`, which is what the allowance is.
 * @returns {Promise<{status: number, body: object}>} the HTTP response.
 */
export async function handleZhuque({ mode = 'detect', input, workspaceRoot, resolveProjectPath, fetchImpl = callProvider, quotaFile = quotaPath() }) {
  const project = resolveProjectPath(input?.project_path)
  const eventPath = normalizeEventPath(input?.event_path, project.normalized)
  if (eventPath === null) {
    return { status: 422, body: { error: '事件路径必须是 01_novel/events/<单元>/<序号>.md', code: 'invalid_event_path' } }
  }
  const file = resultPath(workspaceRoot, project.normalized, eventPath)

  // ── GET: the stored verdict, re-anchored against the body on disk ──
  //
  // Relocation reads the file rather than trusting the stored copy, because the case
  // this exists for is an agent rewriting the prose between two detections. The editor
  // draft is deliberately not consulted: a highlight is a display layer over the file,
  // and the file is what the agent changed.
  if (mode === 'read') {
    const stored = await readResult(file)
    const quota = await readQuota(quotaFile)
    let spans = []
    if (stored !== null) {
      let diskBody = null
      try {
        diskBody = stripProseAnchors(await readFile(join(workspaceRoot, project.normalized, eventPath), 'utf8'))
      } catch {
        diskBody = null
      }
      // Without a readable file the stored body is the only thing to compare against,
      // which at worst reports every segment as unchanged.
      spans = relocateSegments(stored.segments, diskBody ?? stored.body ?? '')
    }
    return {
      status: 200,
      body: {
        event_path: eventPath,
        quota: { month: quota.month, tokens: quota.tokens, calls: quota.calls },
        result: stored === null
          ? null
          : {
            detected_at: stored.detected_at,
            ratio: stored.ratio,
            spans,
            segment_count: Array.isArray(stored.segments) ? stored.segments.length : 0,
          },
      },
    }
  }

  const scope = input.scope === 'selection' ? 'selection' : 'full'
  const submitted = typeof input.text === 'string' ? input.text : ''
  const body = stripProseAnchors(submitted)
  if (body.trim() === '') {
    return { status: 422, body: { error: '没有可检测的正文', code: 'empty_body' } }
  }
  if (scope === 'full' && body.length > MAX_BODY_CHARS) {
    return { status: 413, body: { error: `正文超过 ${MAX_BODY_CHARS} 字，暂不支持整篇检测`, code: 'body_too_long' } }
  }
  if (scope === 'selection' && body.length < MIN_SELECTION_CHARS) {
    return {
      status: 422,
      body: { error: `所选内容不足 ${MIN_SELECTION_CHARS} 字，检测结果没有意义`, code: 'selection_too_short' },
    }
  }

  // Where this text sits inside the whole body. A full detection starts at zero; a
  // selection carries its own start offset so its segments land in body coordinates.
  const baseOffset = scope === 'full' ? 0 : Math.max(0, Number(input.offset) || 0)

  const answer = await fetchImpl(body)
  if (!answer.ok) return { status: answer.status ?? 502, body: { error: answer.message, code: 'provider_failed' } }

  const usage = Number(answer.body?.makers_models_usage?.total_tokens) || 0
  const quota = await recordUsage(usage, quotaFile)

  const segments = (Array.isArray(answer.body.segment_labels) ? answer.body.segment_labels : [])
    .map((segment) => segmentRecord(segment, baseOffset, body))

  // A full detection replaces the whole record; a selection merges into it. The body
  // stored alongside is the full body for a full detection, and the previous one (or
  // the submitted text) for a selection — relocation only needs *a* body to compare
  // against, and the next GET supplies the live one.
  const previous = await readResult(file)
  const storedBody = scope === 'full' ? body : (previous?.body ?? body)
  const merged = scope === 'full' ? segments : mergeSegments(previous?.segments ?? [], segments)

  const record = {
    schema: 'novel.zhuque.v1',
    event_path: eventPath,
    detected_at: new Date().toISOString(),
    scope,
    body: storedBody,
    ratio: ratioOf(answer.body.labels_ratio),
    segments: merged,
    usage_tokens: usage,
  }
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(record, null, 2) + '\n', 'utf8')

  return {
    status: 200,
    body: {
      event_path: eventPath,
      quota: { month: quota.month, tokens: quota.tokens, calls: quota.calls },
      result: {
        detected_at: record.detected_at,
        ratio: record.ratio,
        // Spans are reported against the file on disk, the same body the next GET will
        // use, so the panel draws one coordinate system no matter which verb filled it.
        spans: relocateSegments(merged, await readDiskBody(workspaceRoot, project.normalized, eventPath) ?? body),
        segment_count: merged.length,
      },
    },
  }
}

/**
 * The marker-stripped prose of one event file, or null when it cannot be read.
 *
 * Markers are stripped because the provider never saw them and the offsets it returns
 * are relative to marker-free text.
 *
 * @param {string} workspaceRoot - absolute workspace root.
 * @param {string} projectPath - `works/<作品>`.
 * @param {string} eventPath - project-relative event file path.
 * @returns {Promise<string|null>} the body, or null.
 */
async function readDiskBody(workspaceRoot, projectPath, eventPath) {
  try {
    return stripProseAnchors(await readFile(join(workspaceRoot, projectPath, eventPath), 'utf8'))
  } catch {
    return null
  }
}
