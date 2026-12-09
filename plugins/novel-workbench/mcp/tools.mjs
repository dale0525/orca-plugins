import { dirname, extname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  ToolError,
  assertInsideWorks,
  loadModule,
  normalizeRelative,
  readActiveWork,
  listWorks,
  resolveProject,
  resolveProjectForTool,
  resolveWorkspace,
  snapshotOf,
  storyIndex,
  workIndex,
} from './lib.mjs'

const READABLE_EXTENSIONS = new Set(['.md', '.markdown', '.yaml', '.yml', '.json', '.txt'])
const SAVE_KINDS = new Set(['chapter', 'scene', 'event', 'yaml'])
const FORBIDDEN_WRITE_DIRS = new Set([
  '.novel-workbench-backups',
  '.dsh-novel-backups',
  '.novel-workbench',
  '.dsh',
])

// The CLI and the MCP server share one implementation. Orca's plugin test
// loader refuses static imports outside the plugin directory, so the shared
// modules are loaded lazily through a file URL: same source, no duplicate copy.
const CLI_LIB = resolve(dirname(fileURLToPath(import.meta.url)), '../runtime/cli/lib')
const cliModuleCache = new Map()

function loadCliModule(name) {
  let pending = cliModuleCache.get(name)
  if (!pending) {
    pending = import(pathToFileURL(resolve(CLI_LIB, name)).href)
    cliModuleCache.set(name, pending)
  }
  return pending
}

function asToolError(error, fallbackCode) {
  if (error instanceof ToolError) return error
  const message = String(error?.message || error)
  if (typeof error?.code === 'string' && error.code !== '') return new ToolError(error.code, message)
  if (message.startsWith('invalid sample name')) return new ToolError('invalid_path', message)
  if (message.startsWith('sample escapes')) return new ToolError('path_outside_works', message)
  return new ToolError(fallbackCode, message)
}

const FILE_SCHEMA = {
  type: 'object',
  properties: {
    path: { type: 'string' },
    kind: { type: 'string', enum: ['chapter', 'scene', 'event', 'yaml'] },
    frontmatterData: { type: 'object' },
    body: { type: 'string' },
    data: { type: 'object' },
    baseVersion: { type: ['string', 'null'] },
  },
  required: ['path', 'kind'],
  additionalProperties: false,
}

const TOOL_OBJECT = (properties, required = []) => ({
  type: 'object',
  properties: {
    workspace_root: { type: 'string' },
    ...properties,
  },
  ...(required.length > 0 ? { required } : {}),
  additionalProperties: false,
})

export const TOOLS = [
  {
    name: 'get_active_work',
    description: 'Read the workbench active work and list every work under works/ as a fallback. Read-only.',
    inputSchema: TOOL_OBJECT({}),
  },
  {
    name: 'get_work_overview',
    description: 'Authoritative work overview: metadata, volume/unit/event completion, chapter directory, canon summary and schema issues. No prose bodies. Read-only.',
    inputSchema: TOOL_OBJECT({ project_path: { type: 'string' } }),
  },
  {
    name: 'query_story_ledger',
    description: 'Query the derived story ledger: summary, entities, foreshadowing, relations, states, diagnostics or deterministic lint. Read-only.',
    inputSchema: TOOL_OBJECT({
      project_path: { type: 'string' },
      section: { type: 'string', enum: ['summary', 'entities', 'foreshadowing', 'relations', 'states', 'diagnostics', 'lint'] },
      entity_id: { type: 'string' },
      thread_id: { type: 'string' },
      dormant_threshold: { type: 'integer', minimum: 0 },
    }),
  },
  {
    name: 'read_story_file',
    description: 'Read one story file with its exact sha256 version, parsed YAML/frontmatter data and body. Read-only.',
    inputSchema: TOOL_OBJECT({ path: { type: 'string' } }, ['path']),
  },
  {
    name: 'story_save_preview',
    description: 'Dry-run a V2 save: schema closure, inline anchor checks, word_count recomputation and CAS preflight. Returns a WRITE N FILES token. Read-only.',
    inputSchema: TOOL_OBJECT({
      project_path: { type: 'string' },
      files: { type: 'array', items: FILE_SCHEMA, minItems: 1, maxItems: 64 },
    }, ['project_path', 'files']),
  },
  {
    name: 'story_save_apply',
    description: 'Apply a previewed V2 save with the exact WRITE N FILES token: backup, per-file CAS atomic rename, stop on first failure. Protected write.',
    inputSchema: TOOL_OBJECT({
      project_path: { type: 'string' },
      files: { type: 'array', items: FILE_SCHEMA, minItems: 1, maxItems: 64 },
      confirm_token: { type: 'string' },
    }, ['project_path', 'files', 'confirm_token']),
  },
  {
    name: 'extract_mentor_sample',
    description: 'Extract deterministic mentor passages, either from one corpus book (一书一师) or from the five-axis style-sample library. Read-only.',
    inputSchema: TOOL_OBJECT({
      mode: { type: 'string', enum: ['book', 'axes', 'auto'] },
      corpus_dir: { type: 'string' },
      samples_dir: { type: 'string' },
      book: { type: 'string' },
      query: { type: 'string' },
      chapter_hint: { type: 'string' },
      count: { type: 'integer', minimum: 1, maximum: 5 },
      max_chars: { type: 'integer', minimum: 1, maximum: 8000 },
      genre: { type: ['array', 'string'], items: { type: 'string' } },
      elements: { type: ['array', 'string'], items: { type: 'string' } },
      scenes: { type: ['array', 'string'], items: { type: 'string' } },
      industries: { type: ['array', 'string'], items: { type: 'string' } },
      objects: { type: ['array', 'string'], items: { type: 'string' } },
      per_file: { type: 'integer', minimum: 1, maximum: 5 },
      list: { type: 'boolean' },
      audit: { type: 'boolean' },
    }),
  },
  {
    name: 'audit_event_prose',
    description: 'Run the deterministic prose audit, function-word gate and rhythm comparison for one event or chapter in a single read-only call. Returns the naked-sentence table and pre-event state snapshot.',
    inputSchema: TOOL_OBJECT({
      path: { type: 'string' },
      project_path: { type: 'string' },
      mentor: { type: 'array', items: { type: 'string' } },
      naked: { type: 'boolean' },
      floor: { type: 'string', enum: ['p10', 'p25', 'p50'] },
      corpus_dir: { type: 'string' },
      samples_dir: { type: 'string' },
    }, ['path']),
  },
]

async function toolGetActiveWork(args) {
  const root = await resolveWorkspace(args)
  const active = await readActiveWork(root)
  return {
    active_work: active.record,
    available_works: await listWorks(root),
    ...(active.warning ? { warning: active.warning } : {}),
  }
}

async function toolGetWorkOverview(args) {
  const root = await resolveWorkspace(args)
  const project = await resolveProjectForTool(root, args.project_path)
  const { index, issues } = await workIndex(root, project)
  const { projectOutlineEvents } = await loadModule('story-events.mjs')
  const { buildBibleSummary } = await loadModule('story-index-v2.mjs')
  const outline = projectOutlineEvents({
    units: Array.isArray(index.units) ? index.units : [],
    files: Array.isArray(index.events) ? index.events : [],
    pathPrefix: project.normalized,
  })
  const bibleSummary = buildBibleSummary({ loaded: snapshotOf({ ...index, issues }), ledger: index.ledger })
  const chapters = (Array.isArray(index.chapters) ? index.chapters : []).map((chapter) => ({
    id: chapter.id,
    ordinal: chapter.ordinal,
    volume_id: chapter.volume_id ?? null,
    title: chapter.title,
    word_count: Number.isInteger(chapter.word_count) ? chapter.word_count : 0,
    summary_status: chapter.summary_status ?? 'empty',
    summary: typeof chapter.summary === 'string' ? chapter.summary : '',
    path: `${project.normalized}/${chapter.path}`,
  }))
  return {
    meta: {
      project_id: index.project?.project_id ?? project.normalized,
      title: index.book?.title ?? project.normalized.split('/')[1],
      path: project.normalized,
      current_stage: index.project?.current_stage ?? '01_novel',
      chapter_count: chapters.length,
      volume_count: Array.isArray(index.blueprint?.volumes) ? index.blueprint.volumes.length : 0,
      unit_count: Array.isArray(index.units) ? index.units.length : 0,
      event_count: outline.units.reduce((sum, unit) => sum + unit.events.length, 0),
    },
    volumes: Array.isArray(index.blueprint?.volumes) ? index.blueprint.volumes : [],
    units: outline.units,
    chapters,
    bible_summary: bibleSummary,
    issues: Array.isArray(issues) ? issues : [],
  }
}

function filterEntity(rows, entityId) {
  if (typeof entityId !== 'string' || entityId === '') return rows
  return rows.filter((row) => row?.id === entityId || row?.entity_id === entityId || row?.subject === entityId)
}

async function toolQueryStoryLedger(args) {
  const root = await resolveWorkspace(args)
  const project = await resolveProjectForTool(root, args.project_path)
  const { index, issues } = await workIndex(root, project)
  const ledger = index.ledger ?? {}
  const section = typeof args.section === 'string' && args.section !== '' ? args.section : 'summary'
  const entityId = typeof args.entity_id === 'string' ? args.entity_id : ''
  const threadId = typeof args.thread_id === 'string' ? args.thread_id : ''

  if (section === 'summary') {
    return {
      project_path: project.normalized,
      section,
      statistics: ledger.statistics ?? {},
      counts: {
        entities: Object.keys(ledger.entities ?? {}).length,
        threads: Object.keys(ledger.threads ?? {}).length,
        relations: Array.isArray(ledger.relations) ? ledger.relations.length : 0,
        chapters: Array.isArray(index.chapters) ? index.chapters.length : 0,
        events: Array.isArray(index.events) ? index.events.length : 0,
        units: Array.isArray(index.units) ? index.units.length : 0,
        volumes: Array.isArray(index.blueprint?.volumes) ? index.blueprint.volumes.length : 0,
      },
      diagnostics: ledger.diagnostics ?? {},
    }
  }
  if (section === 'entities') {
    return { project_path: project.normalized, section, entities: filterEntity(Object.values(ledger.entities ?? {}), entityId) }
  }
  if (section === 'foreshadowing') {
    const rows = Object.values(ledger.threads ?? {})
    return {
      project_path: project.normalized,
      section,
      foreshadowing: threadId === '' ? rows : rows.filter((row) => row?.id === threadId),
    }
  }
  if (section === 'relations') {
    const relations = Array.isArray(ledger.relations) ? ledger.relations : []
    const relationStates = Object.values(ledger.relation_states ?? {})
    return {
      project_path: project.normalized,
      section,
      relations: entityId === '' ? relations : relations.filter((row) => row?.from === entityId || row?.to === entityId),
      relation_states: entityId === ''
        ? relationStates
        : relationStates.filter((row) => row?.from === entityId || row?.to === entityId),
    }
  }
  if (section === 'states') {
    const stateSlots = Object.entries(ledger.state_slots ?? {})
      .filter(([subject]) => entityId === '' || subject === entityId)
      .map(([subject, slots]) => ({ subject, slots }))
    return {
      project_path: project.normalized,
      section,
      entity_states: filterEntity(Object.values(ledger.entity_states ?? {}), entityId),
      state_slots: stateSlots,
    }
  }
  if (section === 'diagnostics') {
    return {
      project_path: project.normalized,
      section,
      diagnostics: ledger.diagnostics ?? {},
      issues: Array.isArray(issues) ? issues : [],
    }
  }
  if (section === 'lint') {
    const story = await storyIndex(root, project)
    const { lintStory, lintUnavailableChecks } = await loadModule('story-lint.mjs')
    const { lintProseAnchors } = await loadModule('prose-anchors.mjs')
    const threshold = Number.isFinite(args.dormant_threshold) ? Number(args.dormant_threshold) : 100
    const { findings } = lintStory(story, { dormantThreshold: threshold })
    return {
      project_path: project.normalized,
      section,
      findings: [...findings, ...lintProseAnchors(story)],
      unavailable: lintUnavailableChecks(story),
    }
  }
  throw new ToolError('invalid_section', `unknown ledger section: ${section}`)
}

async function toolReadStoryFile(args) {
  const root = await resolveWorkspace(args)
  const normalized = normalizeRelative(args.path)
  const segments = normalized.split('/')
  if (segments.length < 3 || segments[0] !== 'works') {
    throw new ToolError('invalid_path', 'path must live under works/<作品目录>/')
  }
  const target = await assertInsideWorks(root, args.path, `${segments[0]}/${segments[1]}`)
  const extension = extname(target.normalized).toLowerCase()
  if (!READABLE_EXTENSIONS.has(extension)) {
    throw new ToolError('unsupported_file_type', `unsupported story file type: ${extension || '(none)'}`)
  }
  const { FileVersionStore } = await loadModule('workspace-version.mjs')
  let snapshot
  try {
    snapshot = await new FileVersionStore(root).read(target.normalized)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new ToolError('file_not_found', `story file does not exist: ${target.normalized}`)
    }
    if (error?.code === 'EISDIR') {
      throw new ToolError('not_a_file', `path is a directory: ${target.normalized}`)
    }
    throw error
  }
  const base = { path: target.normalized, version: snapshot.version, content: snapshot.content }
  if (extension === '.yaml' || extension === '.yml') {
    const { parseYaml } = await loadModule('story-yaml.mjs')
    const parsed = parseYaml(snapshot.content)
    return { ...base, data: parsed.ok ? parsed.value : null, body: null, errors: parsed.errors }
  }
  if (extension === '.json') {
    try {
      return { ...base, data: JSON.parse(snapshot.content), body: null, errors: [] }
    } catch (error) {
      return { ...base, data: null, body: null, errors: [{ message: error.message, line: null, column: null }] }
    }
  }
  if (extension === '.txt') return { ...base, data: null, body: snapshot.content, errors: [] }
  const { parseDocumentFrontmatter } = await loadModule('story-yaml.mjs')
  const parsed = parseDocumentFrontmatter(snapshot.content)
  return { ...base, data: parsed.frontmatter, body: parsed.body, yaml: parsed.yaml, errors: parsed.errors }
}

async function readExistingFile(store, normalized) {
  try {
    return await store.read(normalized)
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    if (error?.code === 'EISDIR') throw new ToolError('not_a_file', `path is a directory: ${normalized}`)
    throw error
  }
}

function assertWritableTarget(normalized, project) {
  const segments = normalized.split('/')
  const workRelative = segments.slice(2)
  if (workRelative.length === 0) {
    throw new ToolError('invalid_path', `file path must name a file inside ${project.normalized}: ${normalized}`)
  }
  if (FORBIDDEN_WRITE_DIRS.has(workRelative[0])) {
    throw new ToolError('invalid_path', `file path may not target ${workRelative[0]}/: ${normalized}`)
  }
}

async function toolStorySave(args, { apply }) {
  const root = await resolveWorkspace(args)
  const project = await resolveProject(root, args.project_path)
  if (!Array.isArray(args.files) || args.files.length === 0) {
    throw new ToolError('missing_files', 'files must be a non-empty array')
  }
  const targets = []
  for (const file of args.files) {
    if (!file || typeof file.path !== 'string') {
      throw new ToolError('invalid_path', 'every files[] entry needs a path')
    }
    if (!SAVE_KINDS.has(file.kind)) {
      throw new ToolError('invalid_kind', `unknown save kind: ${String(file.kind)}`)
    }
    const resolved = await assertInsideWorks(root, file.path, project.normalized)
    assertWritableTarget(resolved.normalized, project)
    targets.push(resolved.normalized)
  }
  if (apply && (typeof args.confirm_token !== 'string' || args.confirm_token.trim() === '')) {
    throw new ToolError('missing_confirm_token', 'story_save_apply requires the exact WRITE N FILES token')
  }
  const { handleStorySave } = await loadModule('story-save-route.mjs')
  const { FileVersionStore } = await loadModule('workspace-version.mjs')
  const { anchorIdsFromIndex } = await loadModule('prose-anchors.mjs')
  const { parseDocumentFrontmatter } = await loadModule('story-yaml.mjs')
  const { nextSummaryState } = await loadModule('story-summary.mjs')
  const store = new FileVersionStore(root)

  for (let index = 0; index < args.files.length; index += 1) {
    const file = args.files[index]
    const normalized = targets[index]
    const existing = await readExistingFile(store, normalized)
    if (existing !== null && !(typeof file.baseVersion === 'string' && file.baseVersion.trim() !== '')) {
      throw new ToolError(
        'missing_base_version',
        `existing file ${normalized} requires its exact baseVersion`,
        { path: normalized },
      )
    }
    if (file.kind !== 'chapter' || file.frontmatterData === null || typeof file.frontmatterData !== 'object') continue
    const requested = file.frontmatterData.summary_status
    if (requested === undefined) continue
    let from = 'empty'
    if (existing !== null) {
      const parsed = parseDocumentFrontmatter(existing.content)
      if (parsed.ok) from = parsed.frontmatter?.summary_status ?? 'empty'
    }
    if (requested === from) continue
    const verdict = nextSummaryState({ from, to: requested, actor: 'ai' })
    if (!verdict.ok) {
      throw new ToolError(verdict.code, verdict.message, { path: normalized, from, to: requested })
    }
  }

  let result
  try {
    result = await handleStorySave({
      input: {
        project_path: project.normalized,
        files: args.files,
        ...(apply ? { confirm_token: args.confirm_token } : {}),
      },
      workspaceRoot: root,
      resolveProjectPath: (value) => {
        if (value !== project.normalized) {
          throw new ToolError('invalid_project_path', `project_path must be ${project.normalized}`)
        }
        return { normalized: project.normalized, absolute: project.absolute, workspaceRoot: root }
      },
      store,
      resolveKnownIds: async () => anchorIdsFromIndex(await storyIndex(root, project)),
    })
  } catch (error) {
    if (error?.code === 'confirmation_required') {
      throw new ToolError('confirmation_required', error.message, { confirm_token: args.confirm_token ?? null })
    }
    throw error
  }
  if (result.status >= 400) {
    const failure = Array.isArray(result.body?.unwritten) ? result.body.unwritten[0] : null
    throw new ToolError(
      result.body?.code ?? failure?.code ?? 'save_rejected',
      result.body?.error ?? failure?.message ?? 'save rejected',
      result.body,
    )
  }
  return result.body
}

export async function callTool(name, args) {
  if (name === 'get_active_work') return toolGetActiveWork(args)
  if (name === 'get_work_overview') return toolGetWorkOverview(args)
  if (name === 'query_story_ledger') return toolQueryStoryLedger(args)
  if (name === 'read_story_file') return toolReadStoryFile(args)
  if (name === 'story_save_preview') return toolStorySave(args, { apply: false })
  if (name === 'story_save_apply') return toolStorySave(args, { apply: true })
  if (name === 'extract_mentor_sample') return toolExtractMentorSample(args)
  if (name === 'audit_event_prose') return toolAuditEventProse(args)
  throw new ToolError('unknown_tool', `unknown tool: ${name}`)
}

async function toolExtractMentorSample(args) {
  const hasSelector = typeof args.book === 'string'
    || ['genre', 'elements', 'scenes', 'industries', 'objects'].some((key) => args[key] !== undefined)
    || args.list === true
  if (!hasSelector) {
    throw new ToolError(
      'missing_sample_selector',
      'provide book, at least one five-axis filter, or list: true',
    )
  }
  const { extractMentorSample } = await loadCliModule('mentor-samples.mjs')
  try {
    return extractMentorSample(args)
  } catch (error) {
    throw asToolError(error, 'extract_failed')
  }
}

async function toolAuditEventProse(args) {
  const root = await resolveWorkspace(args)
  const target = await assertInsideWorks(root, args.path)
  let projectPath
  if (typeof args.project_path === 'string' && args.project_path.trim() !== '') {
    projectPath = (await resolveProject(root, args.project_path.trim())).normalized
  }
  const { auditEventProse, assertMentorPathInside } = await loadCliModule('prose-audit-bundle.mjs')
  const { resolveCorpusDir, resolveSamplesDir } = await loadCliModule('mentor-samples.mjs')
  const corpusDir = resolveCorpusDir({ corpus_dir: args.corpus_dir })
  const samplesDir = resolveSamplesDir({ corpus_dir: args.corpus_dir, samples_dir: args.samples_dir })
  const mentor = []
  for (const entry of Array.isArray(args.mentor) ? args.mentor : []) {
    const absolute = isAbsolute(entry) ? resolve(entry) : resolve(root, entry)
    try {
      mentor.push(assertMentorPathInside({ workspaceRoot: root, corpusDir, samplesDir, value: absolute }))
    } catch (error) {
      throw asToolError(error, 'invalid_path')
    }
  }
  try {
    return await auditEventProse({
      workspaceRoot: root,
      path: target.normalized,
      projectPath,
      mentor,
      naked: args.naked !== false,
      floor: typeof args.floor === 'string' ? args.floor : 'p10',
      corpusDir: typeof args.corpus_dir === 'string' ? args.corpus_dir : undefined,
      samplesDir: typeof args.samples_dir === 'string' ? args.samples_dir : undefined,
    })
  } catch (error) {
    throw asToolError(error, 'audit_failed')
  }
}
