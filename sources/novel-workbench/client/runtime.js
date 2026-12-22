// Novel Workbench workbench V2 — Host API access and shared presentation helpers.
// Transport stays on the Orca connection's authenticated `/api/novel/*`
// carrier; the workbench never talks to the Host through any other path.

const CATALOG_URL = '/api/novel/catalog'
const CONTEXT_URL = '/api/novel/context'
const FILE_URL = '/api/novel/file'
const MEDIA_URL = '/api/novel/media'
const JOBS_URL = '/api/novel/jobs'
const CHAT_COMMAND_URL = '/api/novel/chat-command'
const RESULTS_URL = '/api/novel/results'
const VOICE_BINDINGS_URL = '/api/novel/voice-bindings'
const STORY_INDEX_URL = '/api/novel/story-index'
const STORY_LINT_URL = '/api/novel/story-lint'
const UNIT_PROSE_URL = '/api/novel/unit-prose'
const CONTINUITY_COMMAND_URL = '/api/novel/continuity-command'
// Story Data V2 creation surface.
const SCAFFOLD_URL = '/api/novel/scaffold'
const CHAPTERS_URL = '/api/novel/chapters'
const STORY_SAVE_URL = '/api/novel/story-save'
// Summary batch review (frame 08). The Host has served this path since
// `story-review-route.mjs` landed; the client had no caller at all, which is
// exactly the gap this transport closes.
const STORY_REVIEW_URL = '/api/novel/review'
// The browsed work, published per session so the Host can hand it to the model.
const ACTIVE_PROJECT_URL = '/api/novel/active-project'

const REQUEST_TIMEOUT_MS = 12000
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const READ_ONLY_MESSAGE = '当前处于只读模式，不可修改文件'
// The one wording every local-only surface shows, so the server's 403 message and
// the front-end disabled state agree instead of each inventing its own.
const LOCAL_ONLY_MESSAGE = '仅支持在本机 Orca 中操作'
// Codes the local-only guard family emits as bare `error` values: the scope check
// sends `local_only`, the host allowlist sends `forbidden host`, and the origin
// check sends `forbidden origin`. None of these is something a writer can act on,
// so they all collapse to the same readable instruction.
const LOCAL_ONLY_ERROR_CODES = new Set(['local_only', 'forbidden host', 'forbidden_host', 'forbidden origin', 'forbidden_origin'])

/**
 * Decide whether the current browser is a LAN (non-loopback) view of the workbench.
 *
 * The context response's `scope` is authoritative when present. Before it arrives —
 * or if the server predates the field — the decision falls back to the page's own
 * hostname, loopback names read as local so the local first paint is never briefly
 * disabled, and every other host fails closed to a LAN (local-only) view. The
 * IPv4 test is a full dotted quad, not a bare `127.` prefix: `127.evil.com` is a
 * real hostname that resolves off-box, so it must read as LAN and fail closed.
 *
 * @param {?string} scope - the server's `scope` ('local' | 'lan'), or null/missing.
 * @param {?string} hostname - `location.hostname`, or null when unmeasurable.
 * @returns {boolean} true when only-local actions must be disabled.
 */
function resolveLanScope(scope, hostname) {
  if (scope === 'lan') return true
  if (scope === 'local') return false
  if (typeof hostname !== 'string' || hostname === '') return false
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host)) return false
  return true
}

/**
 * Whether the current workbench is being viewed from a LAN origin.
 *
 * The standalone shell sets `__NW_LAN_SCOPE` once it resolves the context; the
 * Orca plugin never defines it, so its in-IDE view stays fully local. Reading the
 * flag at render time is what lets every shared view disable its local-only entry
 * without threading a prop through six components.
 *
 * @returns {boolean} true only when the standalone shell marked this a LAN view.
 */
function lanScopeActive() {
  return typeof __NW_LAN_SCOPE !== 'undefined' && __NW_LAN_SCOPE === true
}

/**
 * Turn a failed response body into the one line a writer should read.
 *
 * The local-only 403 carries a human `message`; a bare `error: 'local_only'` code is
 * never shown raw. Any other failure keeps the Host's own `error` text, exactly as
 * before, so unrelated messages are not swallowed.
 *
 * @param {?object} value - the parsed response body.
 * @param {string} fallback - used when the body names nothing.
 * @returns {string} a readable message.
 */
function readableErrorFromValue(value, fallback = '请求失败') {
  if (value && typeof value === 'object') {
    if (typeof value.message === 'string' && value.message !== '') return value.message
    // A bare technical code from the local-only guard (the server sends `local_only`,
    // and its host check sends `forbidden host`) must read as the one instruction,
    // never as a token the writer cannot act on.
    if (typeof value.error === 'string' && LOCAL_ONLY_ERROR_CODES.has(value.error)) return LOCAL_ONLY_MESSAGE
    if (typeof value.error === 'string' && value.error !== '') return value.error
  }
  return fallback
}

/**
 * Copy text to the clipboard, falling back to `execCommand` when the async API is
 * missing or refuses — the case on plain-HTTP LAN origins where `navigator.clipboard`
 * is unavailable or rejects. Returns whether the copy actually happened; callers own
 * the visible feedback.
 *
 * @param {string} text - the text to copy.
 * @returns {Promise<boolean>} true when a clipboard write succeeded.
 */
async function copyStandaloneText(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fall through to the legacy path: a rejected async copy on HTTP is exactly
      // the case this fallback exists for.
    }
  }
  try {
    if (typeof document !== 'undefined' && document.body && document.execCommand) {
      const fallback = document.createElement('textarea')
      fallback.value = text
      fallback.setAttribute('readonly', '')
      fallback.style.position = 'fixed'
      fallback.style.opacity = '0'
      document.body.appendChild(fallback)
      fallback.select()
      const copied = document.execCommand('copy')
      document.body.removeChild(fallback)
      return Boolean(copied)
    }
  } catch {
    return false
  }
  return false
}

// One Novel Workbench process serves every checkout, so a Host request cannot know which
// workspace it is for unless the caller says which session it serves. The session id
// therefore rides on every request: the JSON calls below, and the one URL builder
// whose result becomes a `src` attribute the browser fetches on its own.
//
// It is a parameter, never module state. The workbench panel outlives the open
// conversation (`shell.overlay` is root-scoped), so a remembered id belongs to
// whichever conversation wrote it last: a read issued afterwards then reports
// another checkout's outline — the same unit showing 9 events in a worktree
// conversation and 11 in a main-checkout one, depending on what ran before.
function withSession(url, sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return url
  return url + (url.indexOf('?') === -1 ? '?' : '&') + 'session_id=' + encodeURIComponent(sessionId)
}

function requestJson(sessionId, url, options = {}, label = '请求') {
  if (typeof __NW_READ_ONLY !== 'undefined' && __NW_READ_ONLY === true
    && WRITE_METHODS.has(String(options.method || 'GET').toUpperCase())) {
    return Promise.reject(Object.assign(new Error(READ_ONLY_MESSAGE), { code: 'read_only' }))
  }
  const scoped = withSession(url, sessionId)
  const requestUrl = typeof window !== 'undefined' && window.location && window.location.origin
    ? new URL(scoped, window.location.origin).toString()
    : scoped
  // The standalone shell tags every write with one tab's id so the SSE hub can
  // suppress that tab's own echo. Orca never defines the global, so the header is
  // absent there and the request is byte-identical to before.
  const headers = { ...(options.headers || {}) }
  if (typeof __NW_CLIENT_ID === 'string' && __NW_CLIENT_ID !== '') headers['x-dn-client-id'] = __NW_CLIENT_ID
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timeoutId = null
  if (controller && typeof setTimeout === 'function') timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  const request = typeof fetch === 'function'
    ? fetch(requestUrl, {
      ...options,
      headers,
      credentials: options.credentials || 'include',
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    }).then(async (response) => ({ response, value: await readResponseValue(response) }))
    : Promise.reject(new Error(label + '缺少浏览器 fetch'))
  return request
    .catch((reason) => {
      if (reason && reason.name === 'AbortError') throw new Error(label + '超时（12 秒）')
      throw reason
    })
    .finally(() => {
      if (timeoutId !== null && typeof clearTimeout === 'function') clearTimeout(timeoutId)
    })
}

async function readResponseValue(response) {
  const text = await response.text()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    return { error: text.slice(0, 200) }
  }
}

async function postJson(sessionId, url, value, label = 'POST 请求') {
  const { response, value: payload } = await requestJson(sessionId, url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(value),
  }, label)
  if (!response.ok) throw new Error(readableErrorFromValue(payload, 'request failed'))
  return payload
}

/**
 * Read the workspace context: the writable root plus the access scope the server
 * reports for this request.
 *
 * @param {string} sessionId - the conversation whose workspace to read.
 * @returns {Promise<{root: string, workspaceId?: string, readOnly?: boolean,
 *   scope?: string, lanEnabled?: boolean, lanUrls?: string[]}>} the full context
 *   value — the standalone shell reads `scope`/`lanEnabled`/`lanUrls` from it too.
 */
async function fetchWorkspaceContext(sessionId) {
  const { response, value } = await requestJson(sessionId, CONTEXT_URL, { headers: { accept: 'application/json' } }, '工作区上下文读取')
  if (!response.ok || typeof value.root !== 'string' || value.root === '') {
    throw new Error(readableErrorFromValue(value, 'workspace context unavailable'))
  }
  return value
}

/**
 * Publish the work the writer is browsing, so the Host can name it to the model.
 *
 * A null project clears the selection. Failures are swallowed: the selection is a
 * convenience for the conversation, never a gate on using the workbench.
 *
 * @param {string} sessionId - the session whose workbench is reporting.
 * @param {?{project_id: string, path: string, title: string, stage?: string, file?: string|null}} project - the browsed work, or null.
 * @returns {Promise<void>} resolves once the Host has been told.
 */
async function publishActiveProject(sessionId, project) {
  if (typeof sessionId !== 'string' || sessionId === '') return
  // A read-only server refuses this write. The selection lives in the client's own
  // state anyway, so skipping the report loses nothing and keeps the console clean.
  if (typeof __NW_READ_ONLY !== 'undefined' && __NW_READ_ONLY === true) return
  await requestJson(sessionId, ACTIVE_PROJECT_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      project_id: project ? project.project_id : null,
      // The catalogue's `path` is the directory; `project_id` is an opaque generated
      // id that names no file, so the Host needs both to say where the work lives.
      path: project ? project.path : null,
      title: project ? project.title : null,
      stage: project && typeof project.stage === 'string' ? project.stage : null,
      file: project && typeof project.file === 'string' ? project.file : null,
    }),
  }, '当前作品上报').catch(() => {})
}

// `mediaUrl` is the one builder whose result the browser fetches on its own, as an
// element's `src`, so it takes the session itself rather than relying on the
// request wrapper. The other builders are only ever handed to `requestJson`.
function mediaUrl(sessionId, path) {
  return withSession(MEDIA_URL + '?path=' + encodeURIComponent(path), sessionId)
}

function fileUrl(path) {
  return FILE_URL + '?path=' + encodeURIComponent(path)
}

function chaptersUrl(projectPath) {
  return CHAPTERS_URL + '?project_path=' + encodeURIComponent(projectPath)
}

function storySaveUrl() {
  return STORY_SAVE_URL
}

function jobsUrl(path) {
  return JOBS_URL + '?path=' + encodeURIComponent(path)
}

function voiceBindingsUrl(projectPath) {
  return VOICE_BINDINGS_URL + '?project_path=' + encodeURIComponent(projectPath)
}

function pathBasename(value) {
  const normalized = String(value || '').replaceAll('\\', '/')
  const segment = normalized.split('/').filter(Boolean).pop()
  return segment || '未知'
}

function videoMediaPath(projectPath, outputPath, episodeId = 'ep01') {
  const cleanProject = String(projectPath || '').replace(/^\/+|\/+$/g, '')
  const cleanEpisode = String(episodeId || 'ep01').replace(/^\/+|\/+$/g, '')
  const cleanOutput = String(outputPath || '').replace(/^\/+/, '')
  if (cleanOutput.startsWith('works/')) return cleanOutput
  if (cleanOutput.startsWith('03_production/')) return cleanProject + '/' + cleanOutput
  if (cleanOutput.startsWith(cleanEpisode + '/')) return cleanProject + '/03_production/' + cleanOutput
  return cleanProject + '/03_production/' + cleanEpisode + '/' + cleanOutput
}

async function fetchVoiceBindings(sessionId, projectPath) {
  const { response, value } = await requestJson(sessionId, voiceBindingsUrl(projectPath), { headers: { accept: 'application/json' } }, '角色绑定读取')
  if (!response.ok) throw new Error(value.error || 'voice binding request failed')
  return value
}

async function saveVoiceBinding(sessionId, projectPath, value) {
  const { response, value: payload } = await requestJson(sessionId, VOICE_BINDINGS_URL, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ project_path: projectPath, ...value }),
  }, '角色绑定保存')
  if (!response.ok) throw new Error(payload.error || 'voice binding save failed')
  return payload
}

/**
 * Read the work's read-only story index.
 *
 * Everything the continuity features show is a projection of this one payload:
 * the Canon assets, every chapter's `story_events`, and the joins between them.
 * A work with no Canon still answers — with a completeness list that says what is
 * missing and how to add it.
 *
 * @param {string} projectPath - `works/作品目录` handle.
 * @returns {Promise} the StoryIndex.
 */
async function fetchStoryIndex(sessionId, projectPath) {
  const url = STORY_INDEX_URL + '?project_path=' + encodeURIComponent(projectPath)
  const { response, value } = await requestJson(sessionId, url, { headers: { accept: 'application/json' } }, '故事索引读取')
  if (!response.ok || !value.index) throw new Error(value.error || 'story index request failed')
  return value.index
}

/**
 * Run the deterministic continuity lint for one work.
 * @param {string} projectPath - `works/作品目录` handle.
 * @param {number} [dormantThreshold] - chapter count before a thread counts as dormant.
 * @returns {Promise} resolves to `{findings, unavailable}`.
 */
async function fetchStoryLint(sessionId, projectPath, dormantThreshold) {
  let url = STORY_LINT_URL + '?project_path=' + encodeURIComponent(projectPath)
  if (Number.isFinite(dormantThreshold)) url += '&dormant_threshold=' + encodeURIComponent(String(dormantThreshold))
  const { response, value } = await requestJson(sessionId, url, { headers: { accept: 'application/json' } }, '连续性巡检读取')
  if (!response.ok) throw new Error(value.error || 'story lint request failed')
  return { findings: Array.isArray(value.findings) ? value.findings : [], unavailable: Array.isArray(value.unavailable) ? value.unavailable : [] }
}

/**
 * Read one unit's prose: its events' bodies joined in outline order.
 *
 * Its own request rather than a field of the story index, because the text of a
 * whole outline is megabytes and a unit is read one at a time.
 *
 * @param {string} projectPath - `works/作品目录` handle.
 * @param {string} unitId - the unit to read, e.g. `unit_v01_u01`.
 * @returns {Promise} resolves to `{unit, blocks}`.
 */
async function fetchUnitProse(sessionId, projectPath, unitId) {
  const url = UNIT_PROSE_URL + '?project_path=' + encodeURIComponent(projectPath)
    + '&unit_id=' + encodeURIComponent(unitId)
  const { response, value } = await requestJson(sessionId, url, { headers: { accept: 'application/json' } }, '单元正文读取')
  if (!response.ok) throw new Error(value.error || 'unit prose request failed')
  return { unit: value.unit || null, blocks: Array.isArray(value.blocks) ? value.blocks : [] }
}

/**
 * Ask the Host to validate and preview (or dispatch) one AI continuity review.
 *
 * The Host validates the routing against the workspace's real model allowlist and
 * hands back a bounded dispatch payload; the Agent, not the Host, runs the model.
 * A rejection throws with the Host's own code so the panel can explain it instead
 * of quietly running on a different model.
 *
 * @param {object} payload - command fields plus `confirm`.
 * @returns {Promise} `{ command, dispatch, routing_note, degraded }` or a dispatch status.
 */
async function postContinuityCommand(sessionId, payload) {
  const { response, value } = await requestJson(sessionId, CONTINUITY_COMMAND_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(payload),
  }, 'AI 巡检指令')
  if (!response.ok) {
    const error = new Error(readableErrorFromValue(value, 'continuity command rejected'))
    error.code = value.code || 'continuity_command_failed'
    throw error
  }
  return value
}

/**
 * Preview or apply a Story Data V2 save.
 * Omitting confirm_token only previews; providing confirm_token applies.
 * @param {object} payload - `{project_path, files, confirm_token?}`.
 * @returns {Promise<object>} the preview or the apply result.
 */
async function postStorySave(sessionId, payload) {
  const { response, value } = await requestJson(sessionId, STORY_SAVE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(payload),
  }, 'V2 保存请求')
  if (!response.ok) {
    const error = new Error(value.error || 'story save rejected')
    error.code = value.code || 'story_save_failed'
    error.status = response.status
    error.details = value
    error.rejected = value.rejected || []
    error.warnings = value.warnings || []
    throw error
  }
  return value
}

/** The typed confirmation requires before a batch write-back runs. */
function writeConfirmationToken(fileCount) {
  return 'WRITE ' + Number(fileCount || 0) + ' FILES'
}

/**
 * Read the summary review queue for one work (frame 08).
 *
 * The batching rule is the Host's: review follows the work's **actual** blueprint
 * volumes, and a Flat work is one whole-book batch. The client must not re-batch,
 * or it would ask the author to judge a unit of the book that does not exist.
 *
 * @param {string} projectPath - `works/作品目录` handle.
 * @param {string|null} [filter] - one of `empty` / `generated` / `reviewed`, or null.
 * @returns {Promise<object>} `{mode, batch_rule, total, counts, filter, batches}`.
 */
async function fetchReviewQueue(sessionId, projectPath, filter = null) {
  let url = STORY_REVIEW_URL + '?project_path=' + encodeURIComponent(projectPath)
  if (filter) url += '&filter=' + encodeURIComponent(filter)
  const { response, value } = await requestJson(sessionId, url, { headers: { accept: 'application/json' } }, '摘要审阅队列读取')
  if (!response.ok) throw new Error(value.error || 'review queue request failed')
  return value
}

/**
 * Submit summary review decisions.
 *
 * Two-phase, like every other write on this transport: omitting `confirm_token`
 * previews and returns the typed `WRITE N FILES` token; supplying it applies.
 *
 * The client never sends an `actor`, and must not: `story-summary.mjs:53-62`
 * rejects a non-human `to: 'reviewed'` with `review_requires_human`, and the
 * route deliberately does not forward one. That is what makes "AI 与脚本
 * 不得自行标记 reviewed" structural rather than a convention.
 *
 * @param {object} payload - `{project_path, decisions, confirm_token?}`.
 * @returns {Promise<object>} the preview or the apply result.
 */
async function postReviewDecisions(sessionId, payload) {
  const { response, value } = await requestJson(sessionId, STORY_REVIEW_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(payload),
  }, '摘要审阅提交')
  if (!response.ok) {
    const error = new Error(value.error || 'review rejected')
    error.code = value.code || 'review_failed'
    error.status = response.status
    error.details = value
    error.rejected = value.rejected || []
    throw error
  }
  return value
}

/**
 * The instruction handed to Chat for one continuity review.
 *
 * Chat stays the only executor: this text carries the already-validated
 * routing so the Agent delegates to a subagent with the exact provider, model and
 * reasoning effort the writer chose — rather than re-deciding them.
 *
 * @param {object} command - the Host-validated continuity command.
 * @param {object} [dispatch] - the bounded dispatch payload the Host returned.
 * @returns {string} a paste-ready instruction.
 */
function continuityInstructionFor(command, dispatch) {
  const routing = (command && command.routing) || (dispatch && dispatch.routing) || {}
  const hasExplicitRoute = Boolean(routing.provider && routing.model)
  return JSON.stringify({
    command: 'continuity_review',
    project_path: command ? command.project_path : null,
    scope: command ? command.scope : null,
    chapters: command ? command.chapters : [],
    entity_ids: command ? command.entity_ids : [],
    thread_ids: command ? command.thread_ids : [],
    routing: {
      tier: routing.tier || null,
      provider: routing.provider || null,
      model: routing.model || null,
      reasoning_effort: routing.reasoning_effort || null,
    },
    delegation: {
      transport: 'subagent',
      pass_through: hasExplicitRoute ? ['provider', 'model', 'reasoning_effort'] : ['reasoning_effort'],
      note: hasExplicitRoute
        ? '请以 subagent 方式委派，并原样传入 routing 中的 provider / model / reasoning_effort。'
        : '请以 subagent 方式委派，省略 provider 与 model 以继承当前会话路由。',
    },
    output_contract: {
      shape: '{ findings: [{ code, severity, chapters, entityIds, threadId?, rule?, message, evidence }] }',
      evidence_required: true,
      read_only: true,
    },
  }, null, 2)
}

const STORY_SETTINGS_KEY_PREFIX = 'NOVEL_WORKBENCH_CONTINUITY_V1::'

/** The continuity panels' persisted settings key for one work. */
function storySettingsKey(projectId) {
  return STORY_SETTINGS_KEY_PREFIX + String(projectId || 'default')
}

/**
 * Load the continuity panel settings for one work.
 * @param {string} projectId - project identity.
 * @returns {object} settings with defaults filled in.
 */
function readStorySettings(projectId) {
  const fallback = {
    dormantThreshold: 100,
    overdueEnabled: true,
    tier: 't1',
    // Every story layer starts hidden: the canvas stays clean until the writer
    // asks for one, which is the same principle the canvas layout follows. Plan D5
    // keeps the change marker in this set rather than showing it by default.
    toggles: { changes: false, radar: false, lint: false, ripple: false },
    overrides: { t1: {}, t2: {} },
  }
  try {
    if (typeof localStorage === 'undefined') return fallback
    const raw = localStorage.getItem(storySettingsKey(projectId))
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return fallback
    return {
      ...fallback,
      ...parsed,
      toggles: { ...fallback.toggles, ...(parsed.toggles || {}) },
      overrides: { ...fallback.overrides, ...(parsed.overrides || {}) },
    }
  } catch {
    return fallback
  }
}

/**
 * Persist the continuity panel settings for one work.
 * @param {string} projectId - project identity.
 * @param {object} settings - settings to store.
 * @returns {void}
 */
function writeStorySettings(projectId, settings) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(storySettingsKey(projectId), JSON.stringify(settings))
  } catch {
    // A full or blocked localStorage must not break the canvas.
  }
}


/** The instruction handed to Chat for one prepared shot; Chat remains the only executor. */
function chatInstructionForJob(job) {
  if (!job) return ''
  const spec = job.shot_spec
  if (!spec) {
    return JSON.stringify({
      command: 'H3 Ref2VA',
      shot_id: job.shot_id,
      production_status: job.production_status || 'diagnostic_preview',
      rendered_prompt: job.prompt || '请补充镜头 Prompt。',
      input_hash: job.input_hash || null,
    }, null, 2)
  }
  return JSON.stringify({
    command: 'H3 Ref2VA',
    shot_id: job.shot_id,
    production_status: spec.production_status,
    prompt_ir: spec.prompt_ir,
    rendered_prompt: job.h3_preflight && job.h3_preflight.compiled_prompt ? job.h3_preflight.compiled_prompt : spec.rendered_prompt,
    reference_inputs_expected: spec.reference_inputs_expected,
    reference_inputs_attached: spec.reference_inputs_attached,
    output_contract: spec.output_contract,
    preflight: job.h3_preflight ? { production_ready: job.h3_preflight.production_ready, missing_references: job.h3_preflight.missing_references, generation_frames: job.h3_preflight.generation_frames } : null,
    input_hash: spec.input_hash,
  }, null, 2)
}

function projectChapters(project) {
  if (project && Array.isArray(project.chapters)) return project.chapters
  if (project && project.first_chapter_path) {
    const id = project.first_chapter_path.split('/').pop()
    return [{ id, ordinal: 1, title: id.replace(/\.md$/i, ''), path: project.first_chapter_path }]
  }
  return []
}

function stageLabel(stage) {
  // Frame 04's 最近编辑 panel labels each row with its stage. `canon` is its own
  // stage — a settings file is not prose — and falling through to the default
  // labelled every entity as 小说正文.
  if (stage === 'canon') return '设定'
  if (stage === '02_screenplay') return '剧本改编'
  if (stage === '03_production') return '视频生产'
  return '小说正文'
}

/**
 * The work's own lifecycle word for frame 01's sidebar row.
 *
 * The contract has no lifecycle field: `project.yaml` declares only
 * `current_stage` (story-schema.mjs:181), so the word is DERIVED from what the
 * catalogue actually reports rather than invented. A work with no chapter yet is
 * still being planned; one with chapters is being written. Deriving it here — and
 * not in the nav — keeps the two sidebar entry points (expanded and overlay) from
 * disagreeing, and keeps the rule beside `stageLabel`, which reads the same field
 * for a different purpose.
 *
 * @param {object|null} project - catalogue row.
 * @returns {string} 连载中 or 待规划.
 */
function projectLifecycleLabel(project) {
  return project && Number(project.chapter_count) > 0 ? '连载中' : '待规划'
}

/**
 * Sum the catalogue's per-chapter word counts.
 *
 * `word_count` is Host-owned and read-only (story-save.mjs:22): the client may
 * only add up the values it was handed, never recompute them from prose.
 *
 * @param {Array|null} chapters - catalogue chapter rows.
 * @returns {number} total words, 0 when nothing is countable.
 */
function totalChapterWords(chapters) {
  if (!Array.isArray(chapters)) return 0
  return chapters.reduce((sum, chapter) => {
    const words = Number(chapter && chapter.word_count)
    return sum + (Number.isFinite(words) && words > 0 ? words : 0)
  }, 0)
}

/**
 * Format a word count the way frame 01's status line prints it (34 200 字).
 *
 * Uses a narrow no-break space as the thousands separator because the mockup's
 * status line is a monospace run: a plain space would let the number wrap.
 *
 * @param {number} value - word count.
 * @returns {string} grouped digits.
 */
function formatWordCount(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return '0'
  return Math.round(numeric).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f')
}

/**
 * Decide what a live file event means for the editor that is currently open.
 *
 * The server already suppresses the same tab's echo; this is the second and third
 * layer. A content hash equal to the snapshot is the same file by definition, and
 * an IME composition or an in-flight save must never be interrupted. The three
 * remaining outcomes are deliberately distinct: a clean buffer reloads silently, a
 * dirty buffer only gets a non-blocking banner, and a busy editor defers until the
 * composition/save finishes and re-runs this decision.
 *
 * @param {{sameClient?: boolean, sameHash?: boolean, composing?: boolean, autosaving?: boolean, busy?: boolean, dirty?: boolean, recovery?: boolean}} input - editor and event state.
 * @returns {'ignore'|'defer'|'reload'|'banner'} the safe response.
 */
function decideExternalFileRefresh(input) {
  const state = input || {}
  if (state.sameClient === true) return 'ignore'
  if (state.sameHash === true) return 'ignore'
  if (state.composing === true || state.autosaving === true || state.busy === true) return 'defer'
  if (state.dirty !== true && !state.recovery) return 'reload'
  return 'banner'
}

/** Shot production status → presentation tone, so state reads without colour alone. */
const SHOT_STATUS_LABELS = {
  prepared: '已登记',
  running: '生成中',
  completed: '已完成',
  failed: '失败',
}

function shotStatusLabel(job) {
  const status = job && job.production_status ? job.production_status : 'prepared'
  return SHOT_STATUS_LABELS[status] || status
}

// ── Icons ────────────────────────────────────────────────────────────────────
// Inline 16px stroke icons replace the old ASCII glyph rail. Paths are static,
// so they render without any external asset request.

const ICON_PATHS = {
  library: 'M3 4.5h5v11H3zM11 4.5h4.5v11H11z',
  canvas: 'M3.5 3.5h9v9h-9zM6.5 6.5h3v3h-3zM3.5 6h-1.2M3.5 10h-1.2M13.7 6h1.2M13.7 10h1.2',
  overview: 'M3.5 3.5h9v9h-9zM6 6.5h4M6 9h4',
  novel: 'M4 3.5h8a2 2 0 0 1 2 2v11H6a2 2 0 0 0-2 2zM4 3.5v13M7 7h4M7 10h4',
  screenplay: 'M3.5 4.5h13v11h-13zM3.5 8h13M8 8v7.5',
  production: 'M3.5 5.5h9v9h-9zM12.5 9l4-2.5v7L12.5 11z',
  voices: 'M8 3.5v6a2.5 2.5 0 0 0 5 0v-6M4 8.5v1a4.5 4.5 0 0 0 9 0v-1M8.5 14.5h4',
  save: 'M4 3.5h8l3 3v10H4zM6.5 3.5v4h5v-4M6.5 12.5h6',
  refresh: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3.2h-3.2',
  conflict: 'M8 3.5 14 13H2zM8 7v3M8 11.6v.6',
  collapse: 'M10.5 4.5 6 8l4.5 3.5',
  // A detail page is dismissed, not collapsed sideways: the chevron above reads as
  // "fold this away", which is the wrong promise for a page that covers the column.
  close: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  back: 'M13 8H3.2M6.7 4.5 3.2 8l3.5 3.5',
  chat: 'M3.5 4.5h11v7h-6l-3 3v-3h-2z',
  chevronRight: 'M6.5 4.5 10 8l-3.5 3.5',
  // The 翻篇 band steps both ways, so the left chevron is its mirror rather than a
  // second name for `back` (which is a page-level return, not a step).
  chevronLeft: 'M9.5 4.5 6 8l3.5 3.5',
  chevronDown: 'M4.5 6.5 8 10l3.5-3.5',
  // The jump pair steps through flagged paragraphs, which run down the page, so it
  // takes the vertical chevrons rather than the horizontal ones the 翻篇 band uses.
  chevronUp: 'M4.5 9.5 8 6l3.5 3.5',
  plus: 'M8 4v8M4 8h8',
  minus: 'M4 8h8',
  fit: 'M3 6V3.5h2.5M13 6V3.5h-2.5M3 10v2.5h2.5M13 10v2.5h-2.5',
  layout: 'M3 4h3v8H3zM7.5 4h3v8h-3zM12 4h1.5v8H12z',
  search: 'M7 3.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM9.6 9.6 13 13',
  play: 'M5.5 3.8 12 8l-6.5 4.2z',
  // 听书 reads a chapter straight through, so the reader needs the transport pair
  // the play triangle implies: hold it, and drop it.
  pause: 'M6 3.8v8.4M10 3.8v8.4',
  stop: 'M4.5 4.5h7v7h-7z',
  check: 'M3.5 8.5 6.5 11.5 12.5 5',
  alert: 'M8 3.5 14 13H2zM8 7v3M8 11.6v.6',
  info: 'M8 3.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM8 7.2v3.4M8 5.6v.5',
  reference: 'M3.5 3.5h11v11h-11zM3.5 6.5h11M6 9.5h6M6 11.5h4',
  slate: 'M3.5 5.5h13v9h-13zM3.5 8.5h13M6 5.5 7.5 8.5M10 5.5 11.5 8.5',
  // Canon entity kinds. These names are what `CanonDirectoryView` passes, so
  // without them every entity row silently fell back to `info` (F18).
  character: 'M8 3.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM3.5 13.5c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4',
  faction: 'M4 2.5v11M4 3.5h7.5l-2 3.5 2 3.5H4',
  location: 'M8 2.5a3.5 3.5 0 0 0-3.5 3.5c0 2.5 3.5 7.5 3.5 7.5s3.5-5 3.5-7.5a3.5 3.5 0 0 0-3.5-3.5zM8 7a1 1 0 1 1 0-2 1 1 0 0 1 0 2z',
  foreshadowing: 'M8 2.5l1.5 3.5 3.5 1.5-3.5 1.5L8 12.5 6.5 9 3 7.5l3.5-1.5z',
  // 卷与章's 大纲 view: one root branching into two levels, which is what the tree
  // draws (卷 > 单元 > 事件).
  outline: 'M2.5 8h3M5.5 8V4h3M5.5 8v4h3M8.5 4h5M8.5 8h5M8.5 12h5',
  // Frame 10 heads the 伏笔档案 panel with an hourglass: a thread planted now and
  // paid off later. The directory rows keep the spark above — this name is the
  // record panel's own heading mark.
  hourglass: 'M3 2.5h10M3 13.5h10M4.5 2.5v3.1L8 8l3.5-2.4V2.5M4.5 13.5v-3.1L8 8l3.5 2.4v3.1',
  item: 'M4.5 3.5h7l2.5 4-6 6-6-6zM4.5 3.5l3.5 4 3.5-4',
  technique: 'M3.5 3.5h7a2 2 0 0 1 2 2v7.5a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5v-8a1 1 0 0 1 1-1zm0 2h7',
  // Frame 06 heads each canon panel with "a small section label" preceded by a
  // kind glyph, so the three sections are distinguishable before the label is read.
  book: 'M3.5 3.5h9v9h-9zM6 6.5h4M6 9h4',
  world: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM2.5 8h11M8 2.5c1.6 1.7 2.4 3.6 2.4 5.5S9.6 12.3 8 13.5M8 2.5C6.4 4.2 5.6 6.1 5.6 8s.8 3.8 2.4 5.5',
  relations: 'M5.5 4.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM11 7.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM7.4 6.9l1.8 1.7',
  // Frame 15 heads the timeline with a timeline glyph; without this name the
  // icon fell back to the "i" circle.
  timeline: 'M3 8h2.5M10.5 8H13M5.5 8a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0zM4 4.5h8M4 11.5h8',
  // Frame 06 draws the collection remove control as "a small remove glyph" at the
  // card's top right; both canon collection layouts render this instead of text.
  trash: 'M3.5 5h9M6.5 5V3.5h3V5M5 5l.6 8h4.8L11 5M7 7.5v3M9 7.5v3',
  // The composer entry opens a writing workbench, so it carries what one writes with:
  // a quill — feather, shaft, and the nib meeting the paper. The 作品库 shelf it
  // replaced named one stage inside the workbench rather than the workbench itself,
  // and the page-plus-pen it carried next read as "edit this document"; a quill is
  // the act of writing, which is what the workbench is for.
  quill: 'M2.8 13.2c-.2-4.4 2.8-8.4 8.2-10.4 1.2-.4 2.2-.5 2.6-.3.2.4 0 1.4-.4 2.6-2 5.4-6 8.2-10.4 8.1zM2.8 13.2L9 7M2.8 13.2l-1 1',
}

/**
 * Render one workbench icon.
 * @param {{name: string, size?: number, strokeWidth?: number}} props - icon name,
 *   pixel size, and stroke width. The width is a prop because the composer entry
 *   lives in the host's tool row, whose own icons are drawn at 1; every icon inside
 *   the workbench keeps the 1.4 the frames were drawn with.
 * @returns {object} React element.
 */
function Icon({ name, size = 16, strokeWidth = 1.4 }) {
  const path = ICON_PATHS[name] || ICON_PATHS.info
  return React.createElement('svg', {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  }, React.createElement('path', { d: path }))
}

/**
 * Build the chapter DELETE URL for either phase of the two-phase delete.
 *
 * The preview pass runs without a token (and with `confirm_references` when the
 * writer has accepted the screenplay references); the apply pass repeats it with
 * the token the Host issued.
 *
 * @param {string} projectPath - `works/<作品目录>` the chapter belongs to.
 * @param {string} chapterId - chapter being removed.
 * @param {?string} token - confirmation token, or null for the preview pass.
 * @param {boolean} confirmed - whether the reference refusal was accepted.
 * @returns {string} the request URL.
 */
function chapterDeleteUrl(projectPath, chapterId, token, confirmed) {
  const base = chaptersUrl(projectPath) + '&chapter_id=' + encodeURIComponent(chapterId)
  const withRefs = confirmed ? base + '&confirm_references=true' : base
  return token ? withRefs + '&confirm_token=' + encodeURIComponent(token) : withRefs
}

/**
 * Issue one phase of the chapter delete.
 * @param {string} sessionId - the conversation whose workspace the chapter lives in.
 * @param {string} projectPath - `works/<作品目录>` the chapter belongs to.
 * @param {string} chapterId - chapter being removed.
 * @param {?string} token - confirmation token, or null for the preview pass.
 * @param {boolean} confirmed - whether the reference refusal was accepted.
 * @returns {Promise<{ok: boolean, value: object}>} transport outcome.
 */
async function requestChapterDelete(sessionId, projectPath, chapterId, token, confirmed) {
  const { response, value } = await requestJson(
    sessionId,
    chapterDeleteUrl(projectPath, chapterId, token, confirmed),
    { method: 'DELETE', headers: { accept: 'application/json' } },
    '删除章节'
  )
  return { ok: response.ok, value }
}

/**
 * Turn a non-written delete response into the error the writer should see.
 *
 * A partial write is the interesting case: the Host reports which files it did write
 * before failing, and that list is more useful than a bare status.
 *
 * @param {object} applied - the response value from the apply pass.
 * @returns {?string} an error message, or null when the delete was written.
 */
function chapterDeleteFailure(applied) {
  if (applied.ok && applied.value.status === 'written') return null
  const unwritten = (applied.value && applied.value.unwritten) || []
  if (unwritten.length > 0) {
    const writtenList = ((applied.value && applied.value.written) || []).map((w) => w.path || w.id).join(', ')
    return writtenList
      ? `部分写入失败。已完成写入：${writtenList}；失败：${unwritten[0].message || '写入被拒绝'}`
      : (unwritten[0].message || '删除未完成')
  }
  return applied.value.error || '删除未完成'
}
