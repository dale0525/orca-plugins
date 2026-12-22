import { createReadStream, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { readdir, readFile, realpath, stat, mkdtemp, rm, writeFile, appendFile, mkdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FileVersionStore } from './workspace-version.mjs'
import { ProductionJobLedger } from './production-ledger.mjs'
import { prepareRef2VAShot } from './ref2va-shot.mjs'
import { parseProductionCommand, ProductionCommandError } from './production-command.mjs'
import { runPythonJson } from './host-python.mjs'
import { ingestProductionResult, ProductionResultError } from './production-result.mjs'
import { buildStoryIndex } from './story-index.mjs'
import { lintStory, lintUnavailableChecks } from './story-lint.mjs'
import { anchorIdsFromIndex, lintProseAnchors } from './prose-anchors.mjs'
import { parseContinuityCommand, parseModelAllowlist, validateRouting, ContinuityCommandError } from './continuity-command.mjs'
import { runScaffold } from './story-scaffold-payload.mjs'
import {
  CHAPTER_ALLOCATION_HISTORY,
  DELETE_STATUS,
  parseAllocationHistory,
  planCompactOrdinals,
  planCreateChapter,
  planDeleteChapter,
  planMoveChapters,
  planReorderChapters,
  serializeAllocationRecord,
} from './story-chapters.mjs'
import { applyBatch, previewBatch } from './story-batch-write.mjs'
import { composeChapterFile, parseDocumentFrontmatter, parseYaml, serializeYaml, splitFrontmatter } from './story-yaml.mjs'
import { countTextWords } from './word-count.mjs'
import { buildBibleSummary, createWorkIndexer, loadWork } from './story-index-v2.mjs'
import { PATHS, PROJECT_FILE_KINDS, normalizeSchemaId } from './story-schema.mjs'
import { buildUnitProse, projectOutlineEvents } from './story-events.mjs'
import { handleZhuque } from './zhuque-route.mjs'
import { handleStorySave, STORY_SAVE_PATH } from './story-save-route.mjs'
import { yamlSpecForPath } from './story-save.mjs'
import { handleStoryReview } from './story-review-route.mjs'
import { isNovelWorksRoot } from './workspace-detect.mjs'

const DEFAULT_ROOT = process.env.NOVEL_WORKBENCH_ROOT || process.env.NOVEL_WORKS_ROOT || process.cwd()
const MEDIA_PREFIXES = ['assets/voices/', 'works/']
const EDITABLE_PREFIXES = ['works/']
const JOBS_PREFIX = 'works/'
const MAX_EDITABLE_BYTES = 2 * 1024 * 1024
const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
const SOURCE_ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)))
const PROJECT_PATH_PATTERN = /^works\/[^/]+$/
const DEFAULT_DORMANT_THRESHOLD = 100
const VOICE_BINDINGS_PATH = '/api/novel/voice-bindings'

const MIME_TYPES = {
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
}

export async function findCheckoutRoot(startDir) {
  let current = resolve(startDir)
  for (;;) {
    if (isNovelWorksRoot(current)) return current
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/**
 * Render the workbench's current selection as runtime context.
 *
 * @param {{project_id: string, title: string, path: string}} active - the browsed work.
 * @returns {string} the context section body.
 */
export function renderActiveWorkContext(active) {
  return [
    'Current Novel Workbench workbench selection. This snapshot supersedes earlier workbench selections.',
    '',
    `The writer is browsing the work "${active.title}" (project_id: ${active.project_id}), whose files are at ${active.path}.`,
    `Unless the message names another work, treat this one as the work being discussed and read its files under ${active.path}/.`,
  ].join('\n')
}

/**
 * The most recently modified authoring files in one work (frame 04's 最近编辑).
 *
 * @param {string} projectRoot - absolute path to the work.
 * @param {number} [limit] - how many rows to keep.
 * @returns {Promise<Array<{path: string, name: string, stage: string, mtime_ms: number}>>} newest first.
 */
export async function listRecentEdits(projectRoot, limit = 4) {
  const roots = [
    ['01_novel/chapters', '01_novel', ['.md']],
    // The whole `02_screenplay` subtree, not just `episodes`: the adaptation plan
    // (`02_screenplay/改编总规划.md`) is a document the author edits directly and
    // was invisible to this panel.
    ['02_screenplay', '02_screenplay', ['.md']],
    ['canon', 'canon', ['.yaml', '.yml', '.md']],
    ['01_novel/outlines', '01_novel', ['.md', '.yaml', '.yml']],
  ]
  const rows = []
  for (const [relativeDir, stage, extensions] of roots) {
    const base = join(projectRoot, relativeDir)
    const entries = await readdir(base, { withFileTypes: true, recursive: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const extension = extname(entry.name).toLowerCase()
      if (!extensions.includes(extension)) continue
      // The path must be derived from where the file ACTUALLY is. `recursive:
      // true` reports each child's own name, so `${relativeDir}/${entry.name}`
      // silently dropped every nested directory and produced paths that do not
      // exist — `canon/char_chen_xu.yaml` for `canon/entities/char_chen_xu.yaml`
      // — which the file route would then answer with a 404.
      const absolute = join(entry.parentPath || base, entry.name)
      let info = null
      try {
        info = await stat(absolute)
      } catch {
        continue
      }
      rows.push({
        path: relative(projectRoot, absolute).replaceAll('\\', '/'),
        name: entry.name.replace(/\.[^.]+$/, ''),
        stage,
        mtime_ms: Math.round(info.mtimeMs),
      })
    }
  }
  rows.sort((a, b) => b.mtime_ms - a.mtime_ms || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return rows.slice(0, limit)
}

/**
 * Create the host-neutral Novel Workbench business core.
 *
 * Every mutable cache is per-instance: one process can serve several checkouts
 * (the Orca plugin) or exactly one (standalone), and a shared module-level map would let one
 * workspace answer for another.
 *
 * @param {object} options - core options.
 * @param {() => string} options.resolveWorkspaceRoot - returns the current absolute root.
 * @param {(scopeId: string, record: object|null) => void|Promise<void>} [options.onActiveProjectChange] - selection callback.
 * @param {(event: {root: string, paths: string[], versions: Record<string,string|null>, clientId: string|null}) => void} [options.onFileMutated] - self-write callback.
 * @param {(req: object) => string|null} [options.scopeIdFromRequest] - selection scope resolver.
 * @param {(req: object) => {scope?: string, lanEnabled?: boolean, lanUrls?: string[]}} [options.getRequestMeta] - per-request access metadata reported by /context (scope, LAN status).
 * @param {string} [options.workspaceId] - stable workspace id reported by /context.
 * @param {() => Promise<{enabled: boolean, allowedModels: Array<object>}|string>} [options.resolveModelAllowlist] - optional allowlist resolver.
 * @param {object} [options.routeDeps] - injectable route dependencies.
 * @returns {object} handlers and cache accessors.
 */
export function createNovelCore(options = {}) {
  const resolveRoot = typeof options.resolveWorkspaceRoot === 'function'
    ? options.resolveWorkspaceRoot
    : () => process.env.NOVEL_WORKBENCH_ROOT || DEFAULT_ROOT
  const persistLedger = options.persistLedger !== false
  const routeDeps = {
    runScaffold,
    handleStorySave,
    handleStoryReview,
    handleZhuque,
    ...(options.routeDeps || {}),
  }

  const stores = new Map()
  const ledgers = new Map()
  const activeProjects = new Map()
  const storyIndexCache = new Map()
  const workIndexers = new Map()

  function workspaceRoot() {
    return resolve(resolveRoot())
  }

  function clientIdOf(req) {
    const raw = req && req.headers ? req.headers['x-dn-client-id'] : null
    return typeof raw === 'string' && raw !== '' ? raw : null
  }

  // The request's access scope reported by the host (`local` when it did not
  // inject the seam, so the plugin host is unchanged). `/context` and the
  // local-only write routes below share it.
  function requestMetaOf(req) {
    return typeof options.getRequestMeta === 'function' ? (options.getRequestMeta(req) || {}) : {}
  }

  function requestScopeOf(req) {
    return requestMetaOf(req).scope === 'lan' ? 'lan' : 'local'
  }

  function notifyMutation(root, entries, clientId) {
    if (typeof options.onFileMutated !== 'function') return
    const list = Array.isArray(entries) ? entries.filter((entry) => entry && typeof entry.path === 'string') : []
    if (list.length === 0) return
    const versions = {}
    for (const entry of list) {
      versions[entry.path] = typeof entry.version === 'string' ? entry.version : null
    }
    try {
      options.onFileMutated({ root, paths: list.map((entry) => entry.path), versions, clientId })
    } catch {
      // A notification is an observer; it must never fail a write that landed.
    }
  }

function sendJson(res, status, value) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(value))
}

function parseScalar(raw) {
  const value = raw.trim()
  if (!value) return ''
  if (value.startsWith('"') && value.endsWith('"')) {
    try { return JSON.parse(value) } catch { return value.slice(1, -1) }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'")
  return value
}

function parseProjectYaml(text) {
  const result = {}
  for (const line of text.split(/\r?\n/)) {
    if (!line || /^\s/.test(line) || /^\s*#/.test(line)) continue
    const match = /^([A-Za-z_][A-Za-z0-9_-]*):(?:\s*(.*))?$/.exec(line)
    if (match) result[match[1]] = parseScalar(match[2] || '')
  }
  return result
}

function safeRelativePath(value) {
  if (typeof value !== 'string' || value.length === 0) throw new Error('missing path')
  const normalized = value.replaceAll('\\', '/')
  if (normalized.startsWith('/') || normalized.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) throw new Error('invalid path')
  const root = workspaceRoot()
  const absolute = resolve(root, normalized)
  if (absolute !== root && !absolute.startsWith(root + sep)) throw new Error('path escapes workspace')
  return { normalized, absolute }
}

function isAllowedMediaPath(normalized) {
  const extension = extname(normalized).toLowerCase()
  return MEDIA_PREFIXES.some((prefix) => normalized.startsWith(prefix))
    && ['.mp3', '.wav', '.mp4', '.webm', '.png', '.jpg', '.jpeg', '.gif'].includes(extension)
}

function isAllowedReferencePath(normalized, field) {
  const extension = extname(normalized).toLowerCase()
  const allowedExtensions = field === 'picture'
    ? ['.png', '.jpg', '.jpeg', '.gif']
    : ['.mp3', '.wav']
  return MEDIA_PREFIXES.some((prefix) => normalized.startsWith(prefix)) && allowedExtensions.includes(extension)
}

function isAllowedAudioPath(normalized) {
  return isAllowedReferencePath(normalized, 'audio')
}

async function assertWorkspaceRealPath(absolutePath) {
  const root = await realpath(resolve(workspaceRoot()))
  const actual = await realpath(absolutePath)
  if (actual !== root && !actual.startsWith(root + sep)) {
    throw Object.assign(new Error('path escapes workspace'), { code: 'path_escape' })
  }
  return actual
}

/**
 * List the readable files in one project subdirectory.
 *
 * The catalogue is how the Client discovers a work's outline and canon
 * documents, so planning material is reachable without the Client guessing
 * filenames. The index requires this to recurse (bounded to depth 2) and to
 * accept `.yaml`/`.yml` as well as `.md`, tagging each entry with its `kind` —
 * the previous version was a single non-recursive `readdir` hardcoding `.md`,
 * which could not see `canon/entities/*.yaml` at all.
 *
 * @param {string} projectRoot - absolute project directory.
 * @param {string} relativeDir - project-relative directory, e.g. `01_novel/outlines`.
 * @param {string[]} extensions - accepted lowercase extensions.
 * @param {number} [maxDepth] - recursion limit; 0 lists only the immediate directory.
 * @returns {Promise<Array<{title: string, path: string, kind: string}>>} files in display order.
 */
async function listProjectFiles(projectRoot, relativeDir, extensions, maxDepth = 2) {
  const files = await listProjectFilesRecursive(projectRoot, relativeDir, extensions, maxDepth, 0)
  return files
    .map((file) => ({
      title: file.path.slice(file.path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, ''),
      path: `${relativeDir}/${file.path}`,
      kind: file.kind,
    }))
    // Plain code-point order: a listing order must not depend on the host's ICU
    // collation data, and the canvas sorts chapters by `ordinal` regardless.
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/**
 * Walk a project subdirectory to a bounded depth.
 * @returns {Promise<Array<{path: string, kind: string}>>} project-subdir-relative files.
 */
async function listProjectFilesRecursive(projectRoot, relativeDir, extensions, maxDepth, depth) {
  const base = join(projectRoot, relativeDir)
  const entries = await readdir(base, { withFileTypes: true }).catch(() => [])
  const found = []
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (depth < maxDepth) {
        const nested = await listProjectFilesRecursive(
          projectRoot, `${relativeDir}/${entry.name}`, extensions, maxDepth, depth + 1,
        )
        for (const file of nested) found.push({ path: `${entry.name}/${file.path}`, kind: file.kind })
      }
      continue
    }
    if (!entry.isFile()) continue
    const extension = extname(entry.name).toLowerCase()
    if (!extensions.includes(extension)) continue
    found.push({ path: entry.name, kind: PROJECT_FILE_KINDS[extension] ?? 'other' })
  }
  return found
}

/**
 * Read one work into the catalogue record.
 *
 * fixes the source of every display field: `id`, `ordinal`,
 * `volume_id`, `summary`, `summary_status`, `word_count` come from the chapter
 * Frontmatter, and only `path` is composed by the Host. The previous version
 * derived `id` from the file name and `ordinal` from the sort position, which
 * silently disagreed with the canvas as soon as a chapter was reordered.
 *
 * makes `ordinal` the single ordering truth — never the file name —
 * and makes `canon/book.yaml` the sole source of the book title,
 * falling back to the directory name only when it is absent or empty.
 *
 * @param {string} root - workspace root.
 * @param {object} entry - a `works/` directory entry.
 * @returns {Promise<object|null>} the catalogue record, or null when unreadable.
 */
async function readProject(root, entry) {
  const projectRoot = join(root, 'works', entry.name)
  const projectPath = `works/${entry.name}`
  const configPath = join(projectRoot, 'project.yaml')
  try {
    const config = parseProjectYaml(await readFile(configPath, 'utf8'))

    // Read the work through the V2 index so the catalogue and the canvas cannot
    // disagree: one reader, one ordering rule, one validation result.
    //
    // requires the catalogue to be cached on the same two-level
    // fingerprint the ledger uses, and makes it a testable claim: a request
    // inside the stable window must not open a single chapter body. Calling
    // `loadWork` directly here re-read and re-parsed every file on every request,
    // which is the behaviour that rule exists to remove.
    const indexed = await workIndexerFor(root).get({ absoluteProject: projectRoot, projectPath })
    const index = indexed.index
    // Rebuild the `loaded` shape the summary builder takes, from the cached index
    // rather than from a fresh scan.
    const loaded = {
      snapshot: {
        project: index.project,
        book: index.book,
        world: index.world,
        entities: index.entities,
        relations: index.relations,
        foreshadowing: index.foreshadowing,
        blueprint: index.blueprint,
        outline: index.outline,
        units: index.units,
        chapters: index.chapters,
        events: index.events,
        scenes: index.scenes,
      },
      issues: indexed.issues,
    }
    // the current lifecycle state, the last-advanced chapter and the
    // closure rate exist ONLY in the Ledger projection, which the index already
    // carries.
    const ledger = index.ledger
    const book = loaded.snapshot.book
    const chapters = loaded.snapshot.chapters.map((chapter) => ({
      id: chapter.id,
      ordinal: chapter.ordinal,
      volume_id: chapter.volume_id ?? null,
      title: chapter.title,
      word_count: Number.isInteger(chapter.word_count) ? chapter.word_count : 0,
      summary: typeof chapter.summary === 'string' ? chapter.summary : '',
      summary_status: chapter.summary_status ?? 'empty',
      follow_goal: typeof chapter.follow_goal === 'string' ? chapter.follow_goal : '',
      path: `${projectPath}/${chapter.path}`,
    }))

    const screenplayRoot = join(projectRoot, '02_screenplay', 'episodes')
    const episodeEntries = await readdir(screenplayRoot, { withFileTypes: true }).catch(() => [])
    // Planning documents a writer opens before touching prose. Canon is YAML now,
    // so the listing accepts both extensions and reports each file's kind.
    const outlineFiles = await listProjectFiles(projectRoot, '01_novel/outlines', ['.md', '.yaml', '.yml'])
    const canonFiles = await listProjectFiles(projectRoot, 'canon', ['.md', '.yaml', '.yml'])
    const screenplayPath = `${projectPath}/${PATHS.screenplayPlan}`
    const hasScreenplay = existsSync(join(root, screenplayPath))
    const blueprintVolumes = Array.isArray(loaded.snapshot.blueprint?.volumes) ? loaded.snapshot.blueprint.volumes : []
    // Frame 04: the library's 最近编辑 panel. Best-effort — a work whose files
    // cannot be stat'd still renders, just without the panel.
    const recentEdits = await listRecentEdits(projectRoot, 4)

    return {
      project_id: config.project_id || entry.name,
      // the title has exactly one authority — canon/book.yaml.
      title: (typeof book?.title === 'string' && book.title.length > 0) ? book.title : entry.name,
      path: projectPath,
      current_stage: config.current_stage || '01_novel',
      aspect_ratio: config.aspect_ratio || '16:9',
      video_orientation: config.video_orientation || 'landscape',
      chapter_count: chapters.length,
      chapters,
      // volumes come from the blueprint; the canvas needs them for layout.
      volumes: blueprintVolumes,
      // The 卷与章 stage's 大纲 view draws 卷 > 单元 > 事件 from the outline, and
      // each event carries whether its prose exists yet. Chapters are deliberately
      // absent from that picture: a chapter is a slice of prose taken afterwards,
      // not a level of the plan. Event bodies are not shipped here — a long work
      // holds thousands of events and the text is read one unit at a time.
      units: Array.isArray(index.units) ? index.units : [],
      outline_events: projectOutlineEvents({
        units: Array.isArray(index.units) ? index.units : [],
        files: Array.isArray(index.events) ? index.events : [],
        // The same prefix the sibling collections get below: the client hands an
        // event's path straight back to `/file`, which only accepts `works/<作品>/…`.
        pathPrefix: projectPath,
      }),
      first_chapter_path: chapters[0] ? chapters[0].path : null,
      episode_count: episodeEntries.filter((item) => item.isDirectory()).length,
      outline_files: outlineFiles.map((file) => ({ ...file, path: `${projectPath}/${file.path}` })),
      canon_files: canonFiles.map((file) => ({ ...file, path: `${projectPath}/${file.path}` })),
      screenplay_path: hasScreenplay ? screenplayPath : null,
      // the Overview consumes this structured summary instead of
      // probing a Markdown file for a JSON fence. Canon is typed YAML now, so the
      // Host is the only place that can assemble the whole picture.
      bible_summary: buildBibleSummary({ loaded, ledger }),
      // Schema issues travel with the record so the UI can surface them rather
      // than silently rendering an invalid work as if it were fine.
      issues: loaded.issues,
      // Raw project.yaml scalars, so 作品信息 reflects the file rather than a guess.
      config,
      // Frame 04: newest-first authoring files, for the library landing panel.
      recent_edits: recentEdits,
    }
  } catch {
    return null
  }
}

async function readVoiceLibraryRecords(root) {
  try {
    const value = JSON.parse(await readFile(join(root, 'assets', 'voices', 'library.json'), 'utf8'))
    return Array.isArray(value.assets) ? value.assets : []
  } catch {
    return []
  }
}

async function readVoiceLibrary(root) {
  const assets = await readVoiceLibraryRecords(root)
  return assets.map((asset) => ({
    id: asset.id || asset.voice_id || asset.name || 'unknown',
    name: asset.name || '未命名音色',
    gender: asset.voice_gender || '',
    style: asset.voice_style || '',
    tags: Array.isArray(asset.voice_tags) ? asset.voice_tags : [],
    sample_path: typeof asset.audio_asset_path === 'string' ? asset.audio_asset_path : '',
    sample_exists: asset.audio_asset_exists === true,
    reference_prompt: asset.reference_prompt_text || '',
  }))
}

/**
 * The voice-binding document path.
 *
 * make `03_production/voices/bindings.yaml` the sole authority for
 * voice binding — it is production configuration, not a creative fact, so it
 * must not live under `canon/`. The route deliberately rejects any `project_path`
 * that points into `canon/` for the same reason.
 *
 * @param {string} projectPath - `works/<work>` handle.
 * @returns {{normalized: string, absolute: string}} the resolved path.
 */
function voiceBindingPath(projectPath) {
  const project = safeRelativePath(projectPath)
  if (!project.normalized.startsWith('works/') || project.normalized.includes('/canon/')) {
    throw new Error('invalid project path')
  }
  return safeRelativePath(`${project.normalized}/${PATHS.voiceBindings}`)
}

/**
 * Parse a voice-binding document.
 *
 * The file is YAML: it used to be JSON text inside a `yaml` file, which
 * made the extension lie. Both forms are accepted on read so an existing file
 * keeps working, and every write emits YAML.
 *
 * @param {string} text - file contents.
 * @returns {object} the parsed document.
 */
function parseVoiceBindingDocument(text) {
  const trimmed = String(text ?? '').trim()
  if (trimmed.length === 0) return { characters: [] }
  const parsed = parseYaml(trimmed)
  if (parsed.ok && parsed.value !== null && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
    return parsed.value
  }
  // A leading `{` means the file predates the YAML switch; a JSON parse keeps it
  // readable instead of failing the author's whole voice panel.
  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed)
  }
  throw Object.assign(new Error('invalid voice binding document'), { code: 'invalid_binding_yaml' })
}

/** Serialise a voice-binding document as YAML (never JSON). */
function serializeVoiceBindingDocument(binding) {
  const { status: _status, ...document } = binding
  return serializeYaml(document)
}

function normalizeBinding(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.characters)) throw new Error('invalid voice binding document')
  return {
    ...value,
    status: value.characters.some((character) => character?.voice_status === 'assigned') ? 'assigned' : 'unassigned',
    characters: value.characters.map((character) => ({
      ...character,
      resolved_voice: character?.resolved_voice && typeof character.resolved_voice === 'object' ? character.resolved_voice : { selection_status: 'unassigned' },
    })),
  }
}

async function enrichVoiceBinding(root, binding) {
  const voices = await readVoiceLibraryRecords(root)
  const byId = new Map(voices.map((voice) => [String(voice.id || voice.voice_id || voice.name), voice]))
  const characters = []
  for (const character of binding.characters) {
    const resolved = character.resolved_voice || {}
    if (resolved.voice_id && !byId.has(String(resolved.voice_id))) throw Object.assign(new Error('voice_id does not exist in voice library'), { code: 'voice_not_found' })
    let enriched = character
    if (resolved.voice_id) {
      const voice = byId.get(String(resolved.voice_id))
      const samplePath = typeof voice.audio_asset_path === 'string' ? voice.audio_asset_path : ''
      if (!samplePath) throw Object.assign(new Error('voice sample path is missing'), { code: 'voice_sample_missing' })
      const requested = safeRelativePath(samplePath)
      if (!isAllowedAudioPath(requested.normalized)) throw Object.assign(new Error('voice sample path is not allowed'), { code: 'voice_sample_invalid' })
      const actualPath = await assertWorkspaceRealPath(requested.absolute)
      const sampleBytes = await readFile(actualPath).catch(() => null)
      if (!sampleBytes || sampleBytes.length === 0) throw Object.assign(new Error('voice sample file is missing'), { code: 'voice_sample_missing' })
      enriched = {
        ...character,
        voice_status: 'assigned',
        resolved_voice: {
          ...resolved,
          selection_status: 'assigned',
          voice_id: String(resolved.voice_id),
          voice_name: voice.name || String(resolved.voice_id),
          sample_path: requested.normalized,
          sample_sha256: createHash('sha256').update(sampleBytes).digest('hex'),
        },
      }
    }
    characters.push(enriched)
  }
  return normalizeBinding({ ...binding, characters })
}

async function readVoiceBinding(root, projectPath) {
  const requested = voiceBindingPath(projectPath)
  await assertWorkspaceRealPath(requested.absolute)
  const store = storeForRoot(root)
  const snapshot = await store.read(requested.normalized)
  const binding = await enrichVoiceBinding(root, normalizeBinding(parseVoiceBindingDocument(snapshot.content)))
  return { path: requested.normalized, version: snapshot.version, binding, voices: await readVoiceLibrary(root) }
}

async function handleVoiceBindings(req, res) {
  try {
    const inputUrl = new URL(req.url || '/', 'http://novel.internal')
    const root = workspaceRoot()
    if (req.method === 'GET') {
      const projectPath = inputUrl.searchParams.get('project_path')
      if (typeof projectPath !== 'string' || projectPath.length === 0) return sendJson(res, 400, { error: 'missing project_path' })
      return sendJson(res, 200, await readVoiceBinding(root, projectPath))
    }
    if (req.method !== 'PUT') {
      res.writeHead(405, { allow: 'GET, PUT' })
      res.end()
      return
    }
    const input = await readJsonBody(req)
    const projectPath = inputUrl.searchParams.get('project_path') || input.project_path
    if (typeof projectPath !== 'string' || projectPath.length === 0) return sendJson(res, 400, { error: 'missing project_path' })
    const requested = voiceBindingPath(projectPath)
    await assertWorkspaceRealPath(requested.absolute)
    const store = storeForRoot(root)
    if (input.project_path && input.project_path !== projectPath || typeof input.baseVersion !== 'string' || typeof input.character_name !== 'string' || typeof input.voice_id !== 'string') {
      return sendJson(res, 400, { error: 'project_path, baseVersion, character_name, and voice_id are required' })
    }
    const current = await store.read(requested.normalized)
    const binding = normalizeBinding(parseVoiceBindingDocument(current.content))
    const character = binding.characters.find((item) => item && item.name === input.character_name)
    if (!character) return sendJson(res, 422, { error: 'character does not exist', code: 'character_not_found' })
    const voices = await readVoiceLibraryRecords(root)
    const voice = voices.find((item) => String(item.id || item.voice_id || item.name) === input.voice_id)
    if (!voice) return sendJson(res, 422, { error: 'voice_id does not exist in voice library', code: 'voice_not_found' })
    const samplePath = typeof voice.audio_asset_path === 'string' ? voice.audio_asset_path : ''
    if (!samplePath) return sendJson(res, 422, { error: 'voice sample path is missing', code: 'voice_sample_missing' })
    const sample = safeRelativePath(samplePath)
    if (!isAllowedAudioPath(sample.normalized)) return sendJson(res, 422, { error: 'voice sample path is not allowed', code: 'voice_sample_invalid' })
    const actualSamplePath = await assertWorkspaceRealPath(sample.absolute)
    const sampleBytes = await readFile(actualSamplePath).catch(() => null)
    if (!sampleBytes || sampleBytes.length === 0) return sendJson(res, 422, { error: 'voice sample file is missing', code: 'voice_sample_missing' })
    character.voice_status = 'assigned'
    character.resolved_voice = {
      ...(character.resolved_voice || {}),
      selection_status: 'assigned',
      voice_id: input.voice_id,
      voice_name: voice.name || input.voice_id,
      sample_path: sample.normalized,
      sample_sha256: createHash('sha256').update(sampleBytes).digest('hex'),
    }
    const outcome = await store.replaceIfVersion(requested.normalized, input.baseVersion, serializeVoiceBindingDocument(normalizeBinding(binding)))
    if (!outcome.ok) return sendJson(res, 412, { path: requested.normalized, error: 'file changed on disk', current: outcome.current })
    notifyMutation(root, [{ path: requested.normalized, version: outcome.version }], clientIdOf(req))
    return sendJson(res, 200, await readVoiceBinding(root, projectPath))
  } catch (error) {
    const code = error?.code === 'path_escape' ? 'voice_sample_invalid' : error?.code
    const status = error?.code === 'ENOENT' ? 404 : code === 'voice_not_found' || code === 'voice_sample_missing' || code === 'voice_sample_invalid' ? 422 : 400
    sendJson(res, status, { error: status === 404 ? 'voice binding file not found' : error?.message || 'invalid voice binding request', ...(code ? { code } : {}) })
  }
}

async function catalog() {
  const root = workspaceRoot()
  const worksRoot = join(root, 'works')
  const entries = await readdir(worksRoot, { withFileTypes: true }).catch(() => [])
  const projects = (await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans'))
      .map((entry) => readProject(root, entry)),
  )).filter(Boolean)
  return {
    schema_version: 1,
    projects,
    voices: await readVoiceLibrary(root),
  }
}

function storeForRoot(root) {
  const key = resolve(root)
  let store = stores.get(key)
  if (!store) {
    store = new FileVersionStore(key)
    stores.set(key, store)
  }
  return store
}

function ledgerForPath(rawPath) {
  const requested = safeRelativePath(rawPath)
  if (!requested.normalized.startsWith(JOBS_PREFIX)
    || !requested.normalized.includes('/03_production/')
    || !requested.normalized.endsWith('/jobs.jsonl')) {
    throw new Error('invalid jobs path')
  }
  let ledger = ledgers.get(requested.absolute)
  if (!ledger) {
    ledger = new ProductionJobLedger(requested.absolute)
    ledgers.set(requested.absolute, ledger)
  }
  return { requested, ledger }
}

function episodeFromJobsPath(normalized) {
  const match = normalized.match(/\/03_production\/(ep[0-9]+)\/jobs\.jsonl$/)
  return match ? match[1] : null
}

function assertShotEpisodeMatch(normalizedPath, shotId) {
  const episode = episodeFromJobsPath(normalizedPath)
  if (!episode || typeof shotId !== 'string') return
  const shotEpisode = shotId.match(/^(ep[0-9]+)-/)
  if (shotEpisode && shotEpisode[1] !== episode) {
    const error = new Error('shot_id episode does not match jobs path')
    error.code = 'episode_mismatch'
    throw error
  }
}

function assertShotIdentityMatch(topLevelShotId, ref2vaShotId, { requireBoth = false } = {}) {
  const hasTopLevel = typeof topLevelShotId === 'string' && topLevelShotId.trim() !== ''
  const hasRef2VA = typeof ref2vaShotId === 'string' && ref2vaShotId.trim() !== ''
  if ((requireBoth && (!hasTopLevel || !hasRef2VA)) || (hasTopLevel && hasRef2VA && topLevelShotId !== ref2vaShotId)) {
    const error = new Error('shot_id does not match Ref2VA shot_id')
    error.code = 'shot_id_mismatch'
    throw error
  }
}

function isEditablePath(normalized) {
  return EDITABLE_PREFIXES.some((prefix) => normalized.startsWith(prefix))
    && ['.md', '.markdown', '.json', '.yaml', '.yml', '.txt'].includes(extname(normalized).toLowerCase())
}

/**
 * Parse a settings document for a Client that has no YAML parser.
 *
 * Only `.yaml`/`.yml` are parsed: a Markdown file's meaning is the body itself,
 * and parsing one would invite the Client to branch on content rather than on the path.
 *
 * A syntax error is reported as `yaml_error` with its line, and `data` is
 * `null`, so the editor can show the problem rather than a partially-parsed form
 * that would write back a damaged document.
 *
 * @param {string} normalizedPath - workspace-relative path.
 * @param {string} content - raw file text.
 * @returns {{data?: unknown, yaml_error?: Array<object>}} fields to merge into the response.
 */
/**
 * Whether a path is a Frontmatter-plus-body Spec record.
 *
 * Recognised by where the file lives, never by what it contains, so the Client
 * cannot come to depend on content probing.
 *
 * A chapter (`01_novel/chapters/`), an outline event's prose
 * (`01_novel/events/<unit_id>/<ordinal>.md`) and a screenplay scene (a `.md` under
 * `02_screenplay/episodes/<episode>/scenes/`) are Spec records and carry
 * Frontmatter.
 * `02_screenplay/改编总规划.md` deliberately does not: retains it as a plain
 * planning document, so it is served as ordinary prose rather than being reported
 * as a record with an empty field set.
 *
 * @param {string} normalizedPath - workspace-relative path.
 * @returns {boolean} true for a Spec'd Frontmatter document.
 */
function isFrontmatterDocument(normalizedPath) {
  if (normalizedPath.includes('/01_novel/chapters/')) return true
  if (/\/01_novel\/events\/unit_[A-Za-z0-9_]+\/\d+\.md$/.test(normalizedPath)) return true
  return /\/02_screenplay\/episodes\/[^/]+\/scenes\/[^/]+\.md$/.test(normalizedPath)
}

/**
 * Whether a path carries a registered Spec, and so has a closed field set.
 *
 * `GET /file` serves every editable path, because the editor needs the raw text of
 * any document. Writing is different: this route does no Spec validation, so a raw
 * PUT to a Spec record would let a caller persist a `project.yaml` with an illegal
 * enum or the forbidden `title`, walking straight around `story-save`. Spec records
 * therefore have exactly one writer, and it is the validating one.
 *
 * Deliberately reuses the same predicates `story-save` uses to pick a Spec, so the
 * two routes can never disagree about which files are Spec'd.
 *
 * @param {string} normalizedPath - workspace-relative path.
 * @returns {boolean} true when the file is a Spec record that must go via story-save.
 */
function isSpecRecordPath(normalizedPath) {
  return yamlSpecForPath(normalizedPath) !== null || isFrontmatterDocument(normalizedPath)
}

/**
 * Match the authoritative voice-bindings document of a work.
 *
 * Like `PROJECT_YAML_PATH` in `story-save.mjs`, this anchors to `works/<work_slug>/`
 * rather than matching on a suffix alone. A plain suffix check like
 * `endsWith(PATHS.voiceBindings)` would mis-claim nested paths such as
 * `works/w/nested/03_production/voices/bindings.yaml` or alternate files like
 * `my_bindings.yaml`.
 *
 * Voice bindings are production configuration and governed exclusively by
 * `VOICE_BINDINGS_PATH` (`/api/novel/voice-bindings`). They carry no Spec in
 * `story-save` because `story-save` does not validate voice assignments.
 */
const VOICE_BINDINGS_PATH_PATTERN = new RegExp(
  `^works/[^/]+/${PATHS.voiceBindings.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
)

function isVoiceBindingsRecordPath(normalizedPath) {
  return VOICE_BINDINGS_PATH_PATTERN.test(normalizedPath)
}


function yamlDocumentFor(normalizedPath, content) {
  const extension = extname(normalizedPath).toLowerCase()
  if (extension === '.yaml' || extension === '.yml') {
    const parsed = parseYaml(content)
    if (!parsed.ok) {
      return { data: null, yaml_error: parsed.errors.map((error) => ({ message: error.message, line: error.line })) }
    }
    return { data: parsed.value }
  }
  // A Frontmatter-plus-body document: a chapter or a screenplay scene. The Client
  // edits the prose and the metadata separately, and requires it to
  // submit the metadata as structured JSON and let the Host compose the file — so
  // the Host must be the one that parses the Frontmatter in the first place.
  if (extension === '.md' && isFrontmatterDocument(normalizedPath)) {
    const parsed = parseDocumentFrontmatter(content)
    if (!parsed.ok) {
      return { data: null, yaml_error: parsed.errors.map((error) => ({ message: error.message, line: error.line })) }
    }
    // `body` travels beside `data` so the editor never has to re-split the text
    // to find the prose it is supposed to be editing.
    //
    // A document with no Frontmatter block yields `data: {}` rather than `null`:
    // it is an invalid V2 chapter, but the author must be able to open it and give
    // it one. Refusing to edit it would leave the defect unfixable in the UI, and
    // the writer already composes a fresh block for that case.
    return {
      data: parsed.hasFrontmatter ? parsed.frontmatter : {},
      body: parsed.body,
      has_frontmatter: parsed.hasFrontmatter,
    }
  }
  return {}
}

function readJsonBody(request) {
  return (async () => {
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      const value = Buffer.from(chunk)
      size += value.length
      if (size > MAX_EDITABLE_BYTES * 2) throw new Error('request too large')
      chunks.push(value)
    }
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('body must be an object')
    return parsed
  })()
}


async function handleFile(req, res) {
  try {
    const url = new URL(req.url || '/', 'http://novel.internal')
    const rawPath = url.searchParams.get('path')
    if (rawPath === null) return sendJson(res, 400, { error: 'missing path' })
    const requested = safeRelativePath(rawPath)
    if (!isEditablePath(requested.normalized)) return sendJson(res, 415, { error: 'file is not editable' })
    const store = storeForRoot(workspaceRoot())
    if (req.method === 'GET') {
      const snapshot = await store.read(requested.normalized)
      if (Buffer.byteLength(snapshot.content, 'utf8') > MAX_EDITABLE_BYTES) return sendJson(res, 413, { error: 'file too large' })
      // YAML parsing is Host-exclusive and the Client may not carry
      // a parser at all. A settings file is therefore served twice over: the raw
      // `content` (so the editor can keep byte-exactness and show line numbers)
      // and a Host-parsed `data` value the Client renders as plain JSON. A client
      // that parsed the text itself would need its own YAML implementation, and a
      // partial one silently corrupts a canon file on the next save.
      const parsed = yamlDocumentFor(requested.normalized, snapshot.content)
      return sendJson(res, 200, { path: requested.normalized, ...snapshot, ...parsed })
    }
    if (req.method === 'PUT') {
      // this route is a generic single-file CAS primitive and performs no
      // Spec validation. A file whose field set is closed must not be writable
      // here, or `story-save` (with its validation, word_count recompute and
      // immutable-id checks) becomes optional rather than mandatory.
      if (isSpecRecordPath(requested.normalized)) {
        return sendJson(res, 422, {
          error: `Spec 记录必须经 ${STORY_SAVE_PATH} 写入，本路由不做字段校验：${requested.normalized}`,
          code: 'spec_record_requires_story_save',
        })
      }
      if (isVoiceBindingsRecordPath(requested.normalized)) {
        return sendJson(res, 422, {
          error: `音色绑定配置必须经 ${VOICE_BINDINGS_PATH} 写入，本路由不做绑定校验：${requested.normalized}`,
          code: 'binding_config_requires_voice_route',
        })
      }
      const input = await readJsonBody(req)
      if (typeof input.content !== 'string' || typeof input.baseVersion !== 'string' || input.baseVersion.length === 0) {
        return sendJson(res, 400, { error: 'content and baseVersion are required' })
      }
      if (Buffer.byteLength(input.content, 'utf8') > MAX_EDITABLE_BYTES) return sendJson(res, 413, { error: 'file too large' })
      const outcome = await store.replaceIfVersion(requested.normalized, input.baseVersion, input.content)
      if (!outcome.ok) {
        // A conflict hands back the current file. A YAML consumer needs the parsed
        // form here too, or resolving the conflict would require the very parser
        // forbids it to have.
        return sendJson(res, 412, {
          path: requested.normalized,
          error: 'file changed on disk',
          current: { ...outcome.current, ...yamlDocumentFor(requested.normalized, outcome.current.content) },
        })
      }
      notifyMutation(workspaceRoot(), [{ path: requested.normalized, version: outcome.version }], clientIdOf(req))
      return sendJson(res, 200, { path: requested.normalized, content: input.content, version: outcome.version })
    }
    res.writeHead(405, { allow: 'GET, PUT' })
    res.end()
  } catch (error) {
    const status = error?.code === 'ENOENT' ? 404 : error?.message === 'request too large' ? 413 : 400
    sendJson(res, status, { error: status === 404 ? 'file not found' : 'invalid file request' })
  }
}

function parseRange(header, size) {
  if (header === undefined) return null
  if (!Number.isInteger(size) || size <= 0) return 'invalid'
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim())
  if (!match || (match[1] === '' && match[2] === '')) return 'invalid'
  let start
  let end
  if (match[1] === '') {
    const suffixLength = Number(match[2])
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) return 'invalid'
    start = Math.max(0, size - suffixLength)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? size - 1 : Number(match[2])
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= size) return 'invalid'
  end = Math.min(end, size - 1)
  return { start, end }
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

function materialHash(value) {
  const canonical = typeof value === 'string' ? value : stableJson(value)
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

async function verifyRef2VAReferences(input) {
  if (!input || typeof input !== 'object') return
  for (const field of ['picture', 'audio']) {
    const reference = input[field]
    if (!reference || typeof reference !== 'object' || !reference.path) continue
    if (String(reference.path).startsWith('待绑定/')) continue
    if (!/^[0-9a-f]{64}$/i.test(String(reference.sha256 || ''))) {
      throw new Error('Ref2VA reference sha256 is required for ' + field)
    }
    const requested = safeRelativePath(reference.path)
    if (!isAllowedReferencePath(requested.normalized, field)) throw new Error(field + ' path is not an allowed media path')
    const actualReferencePath = await assertWorkspaceRealPath(requested.absolute)
    const bytes = await readFile(actualReferencePath)
    const actual = createHash('sha256').update(bytes).digest('hex')
    if (actual !== String(reference.sha256).toLowerCase()) {
      throw new Error('Ref2VA reference hash mismatch for ' + field)
    }
  }
}

function sanitizeJobPatch(input) {
  const source = input && input.patch && typeof input.patch === 'object' ? input.patch : input
  const forbidden = new Set(['job_id', 'jobId', 'shot_id', 'shotId', 'input_hash', 'inputHash', 'status', 'next_status', 'nextStatus', 'patch'])
  return Object.fromEntries(Object.entries(source || {}).filter(([key]) => !forbidden.has(key)))
}

function resolveH3AdapterPath() {
  const configured = process.env.NOVEL_WORKBENCH_ADAPTER_SCRIPT
  const candidates = [
    configured ? (configured.startsWith('/') ? configured : resolve(workspaceRoot(), configured)) : null,
    join(workspaceRoot(), 'scripts', 'h3_adapter.py'),
    join(MODULE_DIR, 'h3_adapter.py'),
    join(SOURCE_ROOT, 'scripts', 'h3_adapter.py'),
  ].filter(Boolean)
  return candidates.find((candidate) => existsSync(candidate)) || null
}

async function runH3DryRun(shotSpec) {
  const adapterPath = resolveH3AdapterPath()
  // The workbench core has no Python dependency. When a checkout ships the
  // optional adapter the dry-run is authoritative; without it the job is still
  // prepared and the preflight records that it was skipped.
  if (adapterPath === null) {
    return {
      adapter: 'unavailable',
      production_ready: false,
      production_status: shotSpec.production_status,
      warnings: ['H3 adapter script unavailable; dry-run skipped'],
    }
  }
  const tempRoot = await mkdtemp(join(tmpdir(), 'novel-h3-'))
  const specPath = join(tempRoot, 'shot-spec.json')
  try {
    await writeFile(specPath, JSON.stringify(shotSpec), 'utf8')
    return await runPythonJson({
      script: adapterPath,
      args: ['dry-run', '--spec-file', specPath],
      cwd: SOURCE_ROOT,
    })
  } finally {
    await rm(tempRoot, { recursive: true, force: true })
  }
}

async function prepareRef2VAJob(input, ledger) {
  if (!input || typeof input !== 'object' || !input.ref2va || typeof input.ref2va !== 'object') {
    throw new Error('shot spec must include ref2va')
  }
  await verifyRef2VAReferences(input.ref2va)
  const shotSpec = prepareRef2VAShot(input.ref2va)
  const payload = { ...input, status: 'prepared', input_material: shotSpec.input_material, input_hash: shotSpec.input_hash, shot_spec: shotSpec }
  delete payload.ref2va
  const reusable = await ledger.findByInputHash(payload.input_hash)
  if (reusable && ['prepared', 'running', 'completed'].includes(reusable.status)) {
    return { job: reusable, reused: true }
  }
  payload.h3_preflight = await runH3DryRun(shotSpec)
  payload.production_status = payload.h3_preflight.production_status || shotSpec.production_status
  return { job: await ledger.upsert(payload), reused: false }
}

async function handleChatCommand(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' })
    res.end()
    return
  }
  try {
    const input = await readJsonBody(req)
    if (typeof input.text !== 'string' || input.text.length > 4096) return sendJson(res, 413, { error: 'Chat command text is required and must be at most 4096 characters' })
    const command = parseProductionCommand(input.text)
    const dispatch = {
      action: 'prepare_h3_ref2va_jobs',
      episode_id: command.episode_id,
      shot_ids: command.shot_ids,
      confirmation_required: command.confirmation_required,
    }
    if (!input.confirm) return sendJson(res, 200, { command, dispatch })
    if (!Array.isArray(input.shot_specs) || input.shot_specs.length !== command.shot_ids.length) {
      return sendJson(res, 422, { error: 'confirmed Chat command requires one shot spec per selected shot', code: 'missing_shot_specs' })
    }
    const shotIds = new Set(command.shot_ids)
    const specShotIds = new Set(input.shot_specs.map((spec) => spec && spec.shot_id))
    if (input.shot_specs.some((spec) => !spec || !shotIds.has(spec.shot_id)) || specShotIds.size !== command.shot_ids.length || command.shot_ids.some((shotId) => !specShotIds.has(shotId))) {
      return sendJson(res, 422, { error: 'shot specs must match selected shot IDs 1:1', code: 'shot_spec_mismatch' })
    }
    const jobsPath = input.jobs_path || `works/${input.project_id || 'unknown'}/03_production/${command.episode_id}/jobs.jsonl`
    const { requested, ledger } = ledgerForPath(jobsPath)
    const expectedEpisodePath = '/03_production/' + command.episode_id + '/jobs.jsonl'
    if (!requested.normalized.endsWith(expectedEpisodePath)) {
      return sendJson(res, 422, { error: 'jobs_path episode does not match Chat command', code: 'episode_mismatch' })
    }
    const jobs = []
    for (const spec of input.shot_specs) jobs.push(await prepareRef2VAJob(spec, ledger))
    return sendJson(res, 200, { status: 'prepared', command, dispatch, jobs })
  } catch (error) {
    if (error instanceof ProductionCommandError) return sendJson(res, 422, { error: error.message, code: error.code })
    return sendJson(res, 400, { error: 'invalid Chat command' })
  }
}

async function handleProductionResult(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' })
    res.end()
    return
  }
  try {
    const input = await readJsonBody(req)
    const rawJobsPath = input.jobs_path
    if (typeof rawJobsPath !== 'string') return sendJson(res, 400, { error: 'missing jobs_path' })
    const { requested } = ledgerForPath(rawJobsPath)
    const result = await ingestProductionResult({
      workspaceRoot: workspaceRoot(),
      jobsPath: requested.absolute,
      job: input.job,
      status: input.status,
      output_path: input.output_path,
      output_hash: input.output_hash,
      duration_sec: input.duration_sec,
      remote_task_id: input.remote_task_id,
      error: input.error,
    })
    return sendJson(res, 200, result)
  } catch (error) {
    const status = error instanceof ProductionResultError ? 422 : 400
    const safe = error instanceof ProductionResultError ? { error: error.message, code: error.code || 'invalid_result' } : { error: 'invalid production result', code: 'invalid_result' }
    return sendJson(res, status, safe)
  }
}

async function handleJobs(req, res, requestScope = 'local') {
  const scope = requestScope === 'lan' ? 'lan' : 'local'
  try {
    const url = new URL(req.url || '/', 'http://novel.internal')
    const rawPath = url.searchParams.get('path')
    if (rawPath === null) return sendJson(res, 400, { error: 'missing jobs path' })
    const { requested, ledger } = ledgerForPath(rawPath)
    if (req.method === 'GET') {
      const inputHash = url.searchParams.get('input_hash')
      const matching = inputHash ? await ledger.findByInputHash(inputHash) : null
      const jobs = inputHash ? (matching ? [matching] : []) : await ledger.list()
      return sendJson(res, 200, { path: requested.normalized, jobs })
    }
    if (req.method === 'POST') {
      const input = await readJsonBody(req)
      // A shot spec with `ref2va` walks the optional Python adapter
      // (`runPythonJson` / `h3_adapter.py`). That child-process surface stays on
      // the machine running Orca; plain ledger writes still work on the LAN.
      if (scope !== 'local' && input && typeof input === 'object'
        && input.ref2va && typeof input.ref2va === 'object') {
        return sendJson(res, 403, { error: 'local_only', message: '该功能仅支持在本机 Orca 中操作' })
      }
      assertShotIdentityMatch(input.shot_id || input.shotId, input.ref2va?.shot_id || input.ref2va?.shotId, { requireBoth: Boolean(input.ref2va) })
      assertShotEpisodeMatch(requested.normalized, input.shot_id || input.shotId || input.ref2va?.shot_id || input.ref2va?.shotId)
      let reusable = null
      let shotSpec = null
      if (input.ref2va && typeof input.ref2va === 'object') {
        await verifyRef2VAReferences(input.ref2va)
        shotSpec = prepareRef2VAShot(input.ref2va)
        input.input_material = shotSpec.input_material
        input.input_hash = shotSpec.input_hash
        input.shot_spec = shotSpec
        delete input.ref2va
        reusable = await ledger.findByInputHash(input.input_hash)
        if (reusable && ['prepared', 'running', 'completed'].includes(reusable.status)) {
          return sendJson(res, 200, { path: requested.normalized, job: reusable, reused: true })
        }
        input.h3_preflight = await runH3DryRun(shotSpec)
        input.production_status = input.h3_preflight.production_status || shotSpec.production_status
      } else if (input.input_material !== undefined) {
        input.input_hash = materialHash(input.input_material)
      }
      reusable ||= input.input_hash ? await ledger.findByInputHash(input.input_hash) : null
      if (reusable && ['prepared', 'running', 'completed'].includes(reusable.status)) {
        return sendJson(res, 200, { path: requested.normalized, job: reusable, reused: true })
      }
      const record = await ledger.upsert(input)
      return sendJson(res, 201, { path: requested.normalized, job: record, reused: false })
    }
    if (req.method === 'PATCH') {
      const input = await readJsonBody(req)
      assertShotEpisodeMatch(requested.normalized, input.patch?.shot_id || input.patch?.shotId || input.shot_id || input.shotId)
      const jobId = input.job_id || input.jobId
      const nextStatus = input.status || input.next_status || input.nextStatus
      const patch = sanitizeJobPatch(input)
      const record = await ledger.transition(jobId, nextStatus, patch)
      return sendJson(res, 200, { path: requested.normalized, job: record })
    }
    res.writeHead(405, { allow: 'GET, POST, PATCH' })
    res.end()
  } catch (error) {
    const status = error?.code === 'episode_mismatch' || error?.code === 'shot_id_mismatch' ? 422 : error?.name === 'IllegalTransitionError' ? 409 : error?.name === 'ValidationError' ? 400 : 400
    const safeMessage = error?.code === 'episode_mismatch' || error?.code === 'shot_id_mismatch' || error?.name === 'IllegalTransitionError' || error?.name === 'ValidationError' || error?.name === 'H3_PREFLIGHT' || /Ref2VA reference (hash mismatch|path|sha256)|(?:picture|audio) path is not an allowed media path/.test(String(error?.message || '')) ? error.message : 'invalid jobs request'
    sendJson(res, status, { error: safeMessage, ...(error?.code ? { code: error.code } : {}) })
  }
}

/**
 * Resolve a `works/<work>` handle to its absolute directory, refusing anything
 * that is not exactly one project directory name.
 * @param {unknown} value - requested project path.
 * @returns {{normalized: string, absolute: string}} resolved project.
 */
function storyProjectPath(value) {
  if (typeof value !== 'string' || !PROJECT_PATH_PATTERN.test(value)) {
    throw Object.assign(new Error('project_path must look like works/<作品目录>'), { code: 'invalid_project_path' })
  }
  return safeRelativePath(value)
}

/**
 * The project's build signature: every input file's size and mtime.
 *
 * Rebuilding the story index parses a 10k-line JSON bible plus 150 chapter
 * frontmatter blocks, and the canvas asks for it repeatedly. The signature is
 * cheap to compute and changes on the only events that can invalidate the
 * index — a prose save or a canon edit — so the expensive parse runs once.
 *
 * `01_novel/events` is walked recursively and has to be: event prose lives one
 * directory deeper (`events/<unit_id>/<ordinal>.md`), so a non-recursive listing
 * sees the unit directories and reports zero files. Leaving it out entirely made
 * every event edit invisible to the cache, and the lint then reported the stale
 * index — a clean result over prose the writer had already broken.
 *
 * @param {string} absoluteProject - absolute project directory.
 * @returns {Promise<string>} opaque signature; equal signatures mean an equal index.
 */
async function storyProjectSignature(absoluteProject) {
  const parts = []
  for (const [relativeDir, recursive] of [['canon', false], ['01_novel/chapters', false], ['01_novel/events', true]]) {
    const directory = join(absoluteProject, relativeDir)
    const entries = await readdir(directory, { withFileTypes: true, recursive }).catch(() => [])
    const names = entries
      .filter((item) => item.isFile())
      // A recursive listing reports `parentPath` relative to the directory it was
      // asked about, so the relative name is the part below it — joining the two
      // absolute paths would look for the file inside itself.
      .map((item) => (recursive ? relative(directory, join(item.parentPath || item.path, item.name)) : item.name))
      .sort()
    parts.push(relativeDir + ':' + names.length)
    for (const name of names) {
      const info = await stat(join(directory, name)).catch(() => null)
      // Length and mtime are tracked together: a same-length rewrite within the
      // filesystem's timestamp granularity is the only case this could miss, and
      // it is rarer than the cost of hashing every chapter on every request.
      parts.push(name + ':' + (info ? info.size + '@' + info.mtimeMs : 'missing'))
    }
  }
  return parts.join('\n')
}

/**
 * One cached indexer per workspace root.
 *
 * Keyed by root because the workspace can change (the route resolves it per
 * request), and a single shared cache would then serve one workspace's chapters
 * for another's request.
 */
function workIndexerFor(root) {
  const key = resolve(root)
  let indexer = workIndexers.get(key)
  if (indexer === undefined) {
    indexer = createWorkIndexer({ persistLedger })
    workIndexers.set(key, indexer)
  }
  return indexer
}

/**
 * Build (or reuse) the read-only story index for one work.
 * @param {string} projectPath - `works/<work>` handle.
 * @returns {Promise<object>} the StoryIndex.
 */
async function storyIndexFor(projectPath) {
  const requested = storyProjectPath(projectPath)
  const root = workspaceRoot()
  const signature = await storyProjectSignature(requested.absolute)
  // The cache key carries the workspace root as well as the project handle: a
  // main checkout and a worktree both hold `works/<same-name>`, and one root's
  // index must never answer a request for the other's.
  const cacheKey = root + '\0' + requested.normalized
  const cached = storyIndexCache.get(cacheKey)
  if (cached && cached.signature === signature) return cached.index
  const index = await buildStoryIndex({ workspaceRoot: root, projectPath: requested.normalized })
  storyIndexCache.set(cacheKey, { signature, index })
  return index
}

/**
 * The model allowlist the workspace's own settings declare.
 *
 * A shell may supply its own resolver (the standalone server does not read
 * `$NOVEL_WORKBENCH_HOME`); otherwise the host settings file is the source of truth.
 *
 * @param {Function} [resolver] - optional `() => Promise<object|string>`.
 * @returns {Promise<object>} the parsed allowlist.
 */
async function modelAllowlist(resolver) {
  if (typeof resolver === 'function') {
    const resolved = await resolver()
    if (typeof resolved === 'string') return parseModelAllowlist(resolved)
    if (resolved && typeof resolved === 'object') return resolved
  }
  const settingsPath = join(process.env.NOVEL_WORKBENCH_HOME || join(homedir(), '.novel-workbench'), 'settings.yaml')
  const text = await readFile(settingsPath, 'utf8').catch(() => '')
  return parseModelAllowlist(text)
}

/**
 * `GET /api/novel/story-index?project_path=works/<work>`
 *
 * One read-only V2 continuity projection of the work's story state: the Canon
 * assets, chapter story_events, and the Ledger joins between them.
 */
async function handleStoryIndex(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' })
    res.end()
    return
  }
  try {
    const url = new URL(req.url || '/', 'http://novel.internal')
    const index = await storyIndexFor(url.searchParams.get('project_path') || '')
    sendJson(res, 200, { index })
  } catch (error) {
    const code = error?.code === 'invalid_project_path' ? 'invalid_project_path' : 'story_index_unavailable'
    sendJson(res, code === 'invalid_project_path' ? 422 : 500, {
      error: code === 'invalid_project_path' ? 'project_path must look like works/<作品目录>' : 'story index unavailable',
      code,
    })
  }
}

/**
 * `GET /api/novel/unit-prose?project_path=works/<work>&unit_id=unit_...`
 *
 * One unit's prose: its events' bodies concatenated in outline order.
 *
 * This is its own route rather than a field of the catalogue because a unit's text
 * is only ever needed one unit at a time, while a long work holds thousands of
 * events — shipping every body in the catalogue would send megabytes to render one
 * page. The join itself is `buildUnitProse`'s, so the page cannot disagree with the
 * projection about which event a block is.
 */
async function handleUnitProse(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' })
    res.end()
    return
  }
  try {
    const url = new URL(req.url || '/', 'http://novel.internal')
    const unitId = url.searchParams.get('unit_id') || ''
    if (unitId === '') {
      sendJson(res, 400, { error: 'unit_id is required', code: 'missing_unit_id' })
      return
    }
    const requested = storyProjectPath(url.searchParams.get('project_path') || '')
    // The V2 index is the reader that carries event prose; the V1 continuity
    // projection deliberately holds only chapters and Canon. Reading the wrong one
    // would serve an empty page for a unit whose events are all written.
    const indexed = await workIndexerFor(workspaceRoot()).get({
      absoluteProject: requested.absolute,
      projectPath: requested.normalized,
    })
    const index = indexed.index
    const projection = projectOutlineEvents({
      units: Array.isArray(index.units) ? index.units : [],
      files: Array.isArray(index.events) ? index.events : [],
      // Addressed the same way the catalogue addresses events, because this page's
      // 「编辑正文」 hands the block's path back to `/file`.
      pathPrefix: requested.normalized,
    })
    const unit = projection.units.find((entry) => entry.id === unitId)
    if (unit === undefined) {
      sendJson(res, 404, { error: `单元 ${unitId} 不在本作品的大纲里`, code: 'unknown_unit' })
      return
    }
    sendJson(res, 200, { unit, blocks: buildUnitProse(unit, index.events, requested.normalized) })
  } catch (error) {
    const code = error?.code === 'invalid_project_path' ? 'invalid_project_path' : 'unit_prose_unavailable'
    sendJson(res, code === 'invalid_project_path' ? 422 : 500, {
      error: code === 'invalid_project_path' ? 'project_path must look like works/<作品目录>' : 'unit prose unavailable',
      code,
    })
  }
}

/**
 * `GET /api/novel/story-lint?project_path=works/<work>&dormant_threshold=100`
 *
 * The deterministic continuity rules. Read-only by construction: the handler has
 * no write path and every finding must carry its own evidence.
 */
async function handleStoryLint(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' })
    res.end()
    return
  }
  try {
    const url = new URL(req.url || '/', 'http://novel.internal')
    const index = await storyIndexFor(url.searchParams.get('project_path') || '')
    const rawThreshold = url.searchParams.get('dormant_threshold')
    const threshold = rawThreshold === null ? DEFAULT_DORMANT_THRESHOLD : Number(rawThreshold)
    const { findings } = lintStory(index, { dormantThreshold: Number.isFinite(threshold) ? threshold : DEFAULT_DORMANT_THRESHOLD })
    sendJson(res, 200, {
      // Inline markers are the one continuity rule that reads the prose itself, so
      // its findings join the deterministic set rather than a separate report.
      findings: [...findings, ...lintProseAnchors(index)],
      // Optional checks that cannot run are reported as "not enabled with this
      // reason", never omitted and never rendered as a pass.
      unavailable: lintUnavailableChecks(index),
    })
  } catch (error) {
    const code = error?.code === 'invalid_project_path' ? 'invalid_project_path' : 'story_lint_unavailable'
    sendJson(res, code === 'invalid_project_path' ? 422 : 500, {
      error: code === 'invalid_project_path' ? 'project_path must look like works/<作品目录>' : 'story lint unavailable',
      code,
    })
  }
}

/**
 * `POST /api/novel/continuity-command`
 *
 * The same two-phase contract the production Chat command uses: this endpoint
 * validates, resolves the routing against the workspace's real model allowlist,
 * and returns a bounded dispatch payload. The Agent remains the only executor —
 * the Host never calls a model itself.
 */
async function handleContinuityCommand(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' })
    res.end()
    return
  }
  try {
    const input = await readJsonBody(req)
    const command = parseContinuityCommand(input)
    const allowlist = await modelAllowlist(options.resolveModelAllowlist)
    const routing = validateRouting(command.routing, allowlist)
    if (!routing.ok) return sendJson(res, 422, { error: routing.error, code: routing.code })
    const resolved = { ...command, routing: routing.routing }
    // carry the book contract the author wrote in the inception wizard.
    // It is advisory context for the Agent — no validator enforces it, and a
    // conflict with the existing prose is reported, never silently rewritten.
    // A missing or unreadable book.yaml yields the empty block, because the
    // command contract must not fail merely because a work has no canon yet.
    let book = {}
    try {
      const requested = storyProjectPath(command.project_path)
      await assertWorkspaceRealPath(requested.absolute)
      const loaded = await loadWork({ absoluteProject: requested.absolute, projectPath: requested.normalized })
      book = loaded.snapshot.book ?? {}
    } catch {
      book = {}
    }
    const bookContract = {
      strategic_spine: book.strategic_spine ?? null,
      reader_promises: Array.isArray(book.reader_promises) ? [...book.reader_promises] : [],
      selling_points: Array.isArray(book.selling_points) ? [...book.selling_points] : [],
      writing_constraints: {
        taboo: Array.isArray(book.writing_constraints?.taboo) ? [...book.writing_constraints.taboo] : [],
      },
    }
    const dispatch = {
      action: command.action,
      scope: command.scope,
      project_path: command.project_path,
      chapters: command.chapters,
      entity_ids: command.entity_ids,
      thread_ids: command.thread_ids,
      routing: routing.routing,
      book_contract: bookContract,
      confirmation_required: true,
    }
    if (!input.confirm) return sendJson(res, 200, { command: resolved, dispatch, routing_note: routing.note, degraded: routing.degraded })
    return sendJson(res, 200, { status: 'dispatched', command: resolved, dispatch, routing_note: routing.note, degraded: routing.degraded })
  } catch (error) {
    if (error instanceof ContinuityCommandError) return sendJson(res, 422, { error: error.message, code: error.code })
    return sendJson(res, 400, { error: 'invalid continuity command', code: 'invalid_continuity_command' })
  }
}

async function handleMedia(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' })
    res.end()
    return
  }
  try {
    const url = new URL(req.url || '/', 'http://novel.internal')
    const requested = safeRelativePath(url.searchParams.get('path') || '')
    if (!isAllowedMediaPath(requested.normalized)) throw new Error('media path is not allowed')
    const actualMediaPath = await assertWorkspaceRealPath(requested.absolute)
    const workspaceReal = await realpath(resolve(workspaceRoot()))
    const actualRelative = relative(workspaceReal, actualMediaPath)
    if (actualRelative === '' || actualRelative.startsWith('..')) throw new Error('media path is not allowed')
    const normalizedActual = actualRelative.split(sep).join('/')
    if (!isAllowedMediaPath(normalizedActual)) throw new Error('media path is not allowed')
    const fileStat = await stat(actualMediaPath)
    if (!fileStat.isFile()) throw new Error('media path is not a file')
    const range = parseRange(req.headers?.range, fileStat.size)
    if (range === 'invalid') {
      res.writeHead(416, {
        'content-range': `bytes */${fileStat.size}`,
        'accept-ranges': 'bytes',
      })
      res.end()
      return
    }
    const start = range ? range.start : 0
    const end = range ? range.end : fileStat.size - 1
    const headers = {
      'content-type': MIME_TYPES[extname(actualMediaPath).toLowerCase()] || 'application/octet-stream',
      'content-length': String(Math.max(0, end - start + 1)),
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    }
    if (range) {
      headers['content-range'] = `bytes ${start}-${end}/${fileStat.size}`
      res.writeHead(206, headers)
    } else {
      res.writeHead(200, headers)
    }
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    createReadStream(actualMediaPath, { start, end }).pipe(res)
  } catch {
    sendJson(res, 404, { error: 'media not found' })
  }
}


  const catalogHandler = async (_req, res) => {
    try {
      sendJson(res, 200, await catalog())
    } catch {
      sendJson(res, 500, { error: 'catalog unavailable' })
    }
  }
  // Read-only activation context for the Client workbench: the same workspace root the
  // data routes resolve against, so the Client never hardcodes a path to decide whether
  // the current session belongs to this workspace.
  const contextHandler = async (req, res) => {
    const meta = requestMetaOf(req)
    sendJson(res, 200, {
      root: workspaceRoot(),
      readOnly: options.readOnly === true,
      scope: meta.scope === 'lan' ? 'lan' : 'local',
      lanEnabled: meta.lanEnabled === true,
      lanUrls: Array.isArray(meta.lanUrls) ? meta.lanUrls : [],
      ...(typeof options.workspaceId === 'string' && options.workspaceId !== '' ? { workspaceId: options.workspaceId } : {}),
    })
  }

  // The work the writer is currently browsing, per session. The Client reports it on
  // every selection change; the runtime context below reads it back, so the writer can
  // say "改这一章" without naming the work.
  const activeProjectHandler = async (req, res) => {
    const url = new URL(req.url || '/', 'http://novel.internal')
    const sessionId = typeof options.scopeIdFromRequest === 'function'
      ? options.scopeIdFromRequest(req)
      : url.searchParams.get('session_id')
    if (sessionId === null || sessionId === undefined || sessionId === '') return sendJson(res, 400, { error: 'missing session_id' })
    if (req.method === 'GET') return sendJson(res, 200, { active_project: activeProjects.get(sessionId) ?? null })
    if (req.method !== 'POST' && req.method !== 'PUT') return sendJson(res, 405, { error: 'method not allowed' })
    // Moving the browsing selection is a local action: a LAN peer may read it
    // (GET above) but must not change the local Orca state or prompt context.
    const scope = requestScopeOf(req)
    if (scope !== 'local') {
      return sendJson(res, 403, { error: 'local_only', message: '该功能仅支持在本机 Orca 中操作' })
    }
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return sendJson(res, 400, { error: 'invalid body' })
    }
    const projectId = body.project_id
    if (projectId === null || projectId === undefined || projectId === '') {
      activeProjects.delete(sessionId)
      try {
        await options.onActiveProjectChange?.(sessionId, null, scope)
      } catch {
        // See above.
      }
      return sendJson(res, 200, { active_project: null })
    }
    // `project_id` is an opaque generated identifier (`project_3ce6a091`), NOT the
    // directory. The directory is the work's `path`, and it is the only thing a
    // reader can open, so it is what the context has to name — carrying the id alone
    // sent the model to `works/project_3ce6a091`, which does not exist.
    const projectPath = body.path
    if (typeof projectId !== 'string' || projectId === ''
      || typeof projectPath !== 'string' || !PROJECT_PATH_PATTERN.test(projectPath)) {
      return sendJson(res, 422, { error: 'invalid project' })
    }
    const record = {
      project_id: projectId,
      path: projectPath,
      title: typeof body.title === 'string' && body.title !== '' ? body.title : projectPath,
    }
    if (typeof body.stage === 'string' && body.stage !== '') record.stage = body.stage
    if (typeof body.file === 'string' && body.file !== '') record.file = body.file
    activeProjects.set(sessionId, record)
    try {
      await options.onActiveProjectChange?.(sessionId, record, scope)
    } catch {
      // Selection reporting is a convenience; the response is still authoritative.
    }
    return sendJson(res, 200, { active_project: record })
  }

/**
 * Read the chapter allocation audit log.
 *
 * forbids reusing a deleted chapter id, which needs a watermark that
 * outlives the chapter file. The log lives in `.novel-workbench/history/` — the plan's
 * controlled, versioned directory — rather than in the deletable cache, so
 * wiping `.novel-workbench/cache/` cannot cause an id to be handed out twice.
 *
 * @param {string} projectPath - `works/<work>` handle.
 * @returns {Promise<Array<object>>} allocation records; an absent log is empty.
 */
async function readAllocationHistory(projectPath) {
  const requested = safeRelativePath(`${projectPath}/${CHAPTER_ALLOCATION_HISTORY}`)
  const text = await readFile(requested.absolute, 'utf8').catch(() => '')
  return parseAllocationHistory(text)
}

/**
 * Append one allocation record. Best effort: the audit log is a safety net, and
 * failing to append must not fail an otherwise-correct chapter write.
 * @param {string} projectPath - `works/<work>` handle.
 * @param {object} record - the record to append.
 */
async function appendAllocationRecord(projectPath, record) {
  if (record === null || record === undefined) return
  try {
    const requested = safeRelativePath(`${projectPath}/${CHAPTER_ALLOCATION_HISTORY}`)
    await mkdir(dirname(requested.absolute), { recursive: true })
    await appendFile(requested.absolute, serializeAllocationRecord({ ...record, recorded_at: new Date().toISOString() }), 'utf8')
  } catch {
    // Never block a chapter write on audit bookkeeping.
  }
}

/**
 * Load the chapter records the lifecycle planners operate on.
 * @param {string} projectPath - `works/<work>` handle.
 * @returns {Promise<{requested: object, volumes: Array<object>, chapters: Array<object>, issues: Array<object>}>} planner input.
 */
async function chapterPlannerInput(projectPath) {
  const requested = storyProjectPath(projectPath)
  await assertWorkspaceRealPath(requested.absolute)
  const loaded = await loadWork({ absoluteProject: requested.absolute, projectPath: requested.normalized })
  const chapters = loaded.snapshot.chapters.map((chapter) => {
    const { path: relativePath, body, _bodyBytes, ...frontmatter } = chapter
    return {
      id: chapter.id,
      ordinal: chapter.ordinal,
      volume_id: chapter.volume_id ?? null,
      title: chapter.title,
      // Planner paths are workspace-relative, matching every writer in this Host.
      path: `${requested.normalized}/${relativePath}`,
      relative_path: relativePath,
      frontmatter,
      body,
    }
  })
  return {
    requested,
    volumes: Array.isArray(loaded.snapshot.blueprint?.volumes) ? loaded.snapshot.blueprint.volumes : [],
    chapters,
    issues: loaded.issues,
  }
}

/**
 * Turn planner write entries into byte-exact file contents.
 *
 * The body is taken from the file as it is on disk right now — never from the
 * planner's copy — so prose cannot be clobbered by a stale read, and
 * `word_count` is recomputed from that body (the Host owns the
 * value and a Client-submitted one is never accepted).
 *
 * @param {FileVersionStore} store - the workspace store.
 * @param {Array<object>} entries - planner write entries.
 * @returns {Promise<Array<{path: string, content: string, baseVersion: string}>>} batch write entries.
 */
async function composeChapterWrites(store, entries) {
  const writes = []
  for (const entry of entries) {
    const snapshot = await store.read(entry.path)
    const split = splitFrontmatter(snapshot.content)
    const frontmatterData = { ...entry.frontmatterData, word_count: countTextWords(split.body) }
    if (typeof frontmatterData.schema === 'string') frontmatterData.schema = normalizeSchemaId(frontmatterData.schema)
    const composed = composeChapterFile({
      content: snapshot.content,
      frontmatterData,
      body: split.body,
      hasExistingFile: true,
    })
    if (!composed.ok) {
      const error = new Error(`章节 ${entry.id} 的 Frontmatter 无法解析，已保留原文件`)
      error.code = 'yaml_parse_error'
      error.details = composed.errors
      throw error
    }
    writes.push({ path: entry.path, content: composed.content, baseVersion: snapshot.version })
  }
  return writes
}

/**
 * Run a preview/apply pair for a chapter batch, honouring the typed token.
 * @returns {Promise<boolean>} true when the response was already sent.
 */
async function respondBatch({ res, root, projectPath, writes, deletes, confirmToken, extras = {}, clientId = null }) {
  if (typeof confirmToken !== 'string' || confirmToken.length === 0) {
    const preview = await previewBatch({ workspaceRoot: root, projectPath, writes, deletes })
    sendJson(res, 200, { ...extras, ...preview, confirmation_required: true })
    // A preview writes nothing, so it is explicitly not an applied batch. The
    // caller must not record an audit entry on the strength of having answered.
    return { responded: true, applied: false, status: 'preview' }
  }
  const result = await applyBatch({
    workspaceRoot: root,
    projectPath,
    writes,
    deletes,
    confirmToken,
    store: storeForRoot(root),
  })
  const status = result.status === 'written' ? 200 : result.status === 'partial' ? 409 : 422
  sendJson(res, status, { ...extras, ...result })
  notifyMutation(root, result.written, clientId)
  // `applied` is the fact a caller needs, not `responded`. Returning a bare
  // `true` here told the caller only that a response had been sent, so a failed
  // or partially applied batch still recorded its audit entry — which wrote a
  // phantom allocation into a log whose whole purpose is to be truthful.
  //
  // `written` is returned too, because a partially applied batch can still have
  // landed the one file an audit entry describes; the caller checks the specific
  // path rather than the batch's overall verdict.
  return { responded: true, applied: result.status === 'written', status: result.status, written: result.written }
}

/**
 * Whether an applied batch actually landed one specific change.
 *
 * keys the audit log on reality: the caller must be able to tell not
 * merely that the request was answered, and not merely that the batch succeeded as
 * a whole, but that this particular file was created or deleted. A batch that
 * stopped partway can satisfy any of the weaker conditions while leaving the
 * audited change unapplied.
 *
 * @param {{responded: boolean, applied: boolean, written?: Array<object>}} handled - the batch outcome.
 * @param {string} path - the workspace-relative path the entry describes.
 * @param {'create'|'delete'} action - the action the entry describes.
 * @returns {boolean} true when that exact change landed.
 */
function batchWrote(handled, path, action) {
  if (!handled || handled.responded !== true || handled.applied !== true) return false
  const written = Array.isArray(handled.written) ? handled.written : []
  return written.some((entry) => entry.path === path && entry.action === action)
}

/**
 * Greenfield scaffold route. Creates a compliant work from zero;
 * refuses to leave the workspace, and refuses to re-initialise a non-empty
 * `project.yaml` without an explicit overwrite flag.
 *
 * Validation, execution and error normalisation live in the shared module (D7);
 * this handler only maps the outcome onto an HTTP status, exactly as it did when
 * the rules were inline.
 */
async function handleScaffold(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' })
    res.end()
    return
  }
  let input
  try {
    input = await readJsonBody(req)
  } catch (error) {
    return sendJson(res, 400, { error: error?.message ?? '请求体解析失败', code: 'scaffold_failed' })
  }

  const result = routeDeps.runScaffold(input, { workspaceRoot: workspaceRoot() })
  if (result.ok) return sendJson(res, 201, result.report)

  const status = result.code === 'project_exists'
    ? 409
    : (result.code === 'invalid_slug'
      || result.code === 'invalid_volumes'
      || result.code === 'invalid_volume_plan'
      || result.code === 'missing_protagonist')
      ? 422
      : 400
  return sendJson(res, status, {
    error: result.error,
    code: result.code,
    ...(result.issues ? { issues: result.issues } : {}),
  })
}

/**
 * Chapter CRUD, reorder, move, compact and delete.
 *
 * Every mutating branch previews first and applies only against the typed
 * `WRITE N FILES` token, so the Client cannot write by accident. A delete that
 * would break a screenplay reference returns the reference list and requires a
 * separate explicit confirmation.
 */
async function handleChapters(req, res) {
  const url = new URL(req.url || '/', 'http://novel.internal')
  const projectPath = url.searchParams.get('project_path')
  const root = workspaceRoot()
  const store = storeForRoot(root)

  try {
    if (typeof projectPath !== 'string' || projectPath.length === 0) {
      return sendJson(res, 400, { error: 'missing project_path' })
    }

    if (req.method === 'GET') {
      const input = await chapterPlannerInput(projectPath)
      return sendJson(res, 200, {
        project_path: input.requested.normalized,
        volumes: input.volumes,
        chapters: input.chapters.map((chapter) => ({
          id: chapter.id,
          ordinal: chapter.ordinal,
          volume_id: chapter.volume_id,
          title: chapter.title,
          path: chapter.path,
        })),
        issues: input.issues,
      })
    }

    if (req.method === 'POST') {
      const input = await readJsonBody(req)
      const planner = await chapterPlannerInput(projectPath)
      const title = typeof input.title === 'string' && input.title.trim().length > 0 ? input.title.trim() : '新章'
      const volumeId = typeof input.volume_id === 'string' ? input.volume_id : null
      if (volumeId !== null && !planner.volumes.some((volume) => volume?.id === volumeId)) {
        return sendJson(res, 422, { error: `卷 ${volumeId} 未在 blueprint.yaml 中声明`, code: 'unknown_volume' })
      }

      const allocationHistory = await readAllocationHistory(planner.requested.normalized)
      const plan = planCreateChapter({ chapters: planner.chapters, volumeId, title, allocationHistory })
      const composed = composeChapterFile({ frontmatterData: plan.write.frontmatterData, body: plan.write.body, hasExistingFile: false })
      const path = `${planner.requested.normalized}/${plan.write.path}`

      const handled = await respondBatch({
        res, root, projectPath: planner.requested.normalized,
        // `mustCreate` states the intent explicitly. Without it the writer cannot
        // tell this from an update that omitted its version, and would overwrite
        // whatever occupies the path — which for a chapter id that is no longer
        // free means destroying a manuscript.
        writes: [{ path, content: composed.content, mustCreate: true }],
        deletes: [],
        confirmToken: input.confirm_token,
        clientId: clientIdOf(req),
        extras: { action: 'create', chapter: { id: plan.allocation.id, ordinal: plan.write.frontmatterData.ordinal, path } },
      })
      // the allocation log is the watermark that makes "a deleted id
      // is never reused" enforceable, so it may only record an allocation that
      // actually happened. A failed batch leaves the id unallocated, and recording
      // it anyway would both falsify the log and burn an id.
      if (batchWrote(handled, path, 'create')) {
        await appendAllocationRecord(planner.requested.normalized, plan.record)
      }
      return undefined
    }

    if (req.method === 'PATCH') {
      const input = await readJsonBody(req)
      const action = input.action
      const planner = await chapterPlannerInput(projectPath)

      if (action === 'compact') {
        const plan = planCompactOrdinals({ chapters: planner.chapters })
        const writes = await composeChapterWrites(store, plan.writes)
        return respondBatch({
          res, root, projectPath: planner.requested.normalized, writes, deletes: [],
          confirmToken: input.confirm_token,
          clientId: clientIdOf(req),
          extras: { action: 'compact', rewritten: plan.writes.map((entry) => entry.id), unchanged: plan.unchanged },
        })
      }

      if (action === 'reorder') {
        const plan = planReorderChapters({ chapters: planner.chapters, chapterIds: input.chapter_ids })
        if (plan.error !== null) return sendJson(res, 422, { error: plan.error, code: 'invalid_reorder' })
        const writes = await composeChapterWrites(store, plan.writes)
        return respondBatch({
          res, root, projectPath: planner.requested.normalized, writes, deletes: [],
          confirmToken: input.confirm_token,
          clientId: clientIdOf(req),
          extras: { action: 'reorder', order: input.chapter_ids, unchanged: plan.unchanged },
        })
      }

      if (action === 'move') {
        const volumeId = typeof input.volume_id === 'string' ? input.volume_id : null
        if (volumeId !== null && !planner.volumes.some((volume) => volume?.id === volumeId)) {
          return sendJson(res, 422, { error: `卷 ${volumeId} 未在 blueprint.yaml 中声明`, code: 'unknown_volume' })
        }
        const plan = planMoveChapters({
          chapters: planner.chapters,
          chapterIds: input.chapter_ids,
          volumeId,
          volumes: planner.volumes,
        })
        if (plan.error !== null) return sendJson(res, 422, { error: plan.error, code: 'invalid_move' })
        const writes = await composeChapterWrites(store, plan.writes)
        return respondBatch({
          res, root, projectPath: planner.requested.normalized, writes, deletes: [],
          confirmToken: input.confirm_token,
          clientId: clientIdOf(req),
          extras: { action: 'move', order: plan.order, unchanged: plan.unchanged },
        })
      }

      return sendJson(res, 422, { error: `未知 action：${action}`, code: 'invalid_action' })
    }

    if (req.method === 'DELETE') {
      const chapterId = url.searchParams.get('chapter_id')
      if (typeof chapterId !== 'string' || chapterId.length === 0) {
        return sendJson(res, 400, { error: 'missing chapter_id' })
      }
      const planner = await chapterPlannerInput(projectPath)

      // gather the referencing scenes, then require explicit
      // confirmation. The scene files themselves are never rewritten.
      const loaded = await loadWork({ absoluteProject: planner.requested.absolute, projectPath: planner.requested.normalized })
      const references = loaded.snapshot.scenes.flatMap((scene) =>
        (scene.adapted_from || [])
          .filter((entry) => entry?.chapter_id === chapterId)
          .map((entry) => ({
            scene_id: scene.id,
            episode_id: scene.episode_id ?? null,
            role: entry.role ?? null,
            coverage: entry.coverage ?? null,
            note: entry.note ?? '',
          })),
      )

      const plan = planDeleteChapter({
        chapters: planner.chapters,
        chapterId,
        references,
        confirmed: url.searchParams.get('confirm_references') === 'true',
      })

      if (plan.status === DELETE_STATUS.notFound) {
        return sendJson(res, 404, { error: `章节 ${chapterId} 不存在`, code: 'chapter_not_found' })
      }
      if (plan.status === DELETE_STATUS.needsConfirmation) {
        return sendJson(res, 200, {
          action: 'delete',
          status: 'needs_confirmation',
          references: plan.references,
          reference_count: plan.references.length,
          confirmation_required: true,
          confirm_token: null,
          message: '该章节被剧本场次引用，确认后删除；场次保留原值并标记 dangling_adaptation_source',
        })
      }

      const writes = await composeChapterWrites(store, plan.writes)
      const handled = await respondBatch({
        res, root, projectPath: planner.requested.normalized,
        writes,
        deletes: [{ path: plan.deleted.path }],
        confirmToken: url.searchParams.get('confirm_token') ?? undefined,
        clientId: clientIdOf(req),
        extras: { action: 'delete', deleted: plan.deleted, compacted: plan.writes.map((entry) => entry.id) },
      })
      // The same rule for a deletion: only record it once the file was actually
      // removed. Checking the specific path matters because a delete batch also
      // carries the same-batch ordinal compacts, so the batch can be `partial`
      // while the deletion itself either did or did not land.
      if (batchWrote(handled, plan.deleted.path, 'delete')) {
        await appendAllocationRecord(planner.requested.normalized, plan.history)
      }
      return undefined
    }

    res.writeHead(405, { allow: 'GET, POST, PATCH, DELETE' })
    res.end()
    return undefined
  } catch (error) {
    const code = error?.code ?? 'chapter_request_failed'
    const status = code === 'invalid_project_path' || code === 'invalid_path' ? 422
      : code === 'ENOENT' ? 404
      : code === 'confirmation_required' ? 422
      : code === 'yaml_parse_error' ? 422
      : 400
    sendJson(res, status, { error: error?.message ?? '章节请求失败', code, ...(error?.details ? { details: error.details } : {}) })
    return undefined
  }
}

async function handleStorySaveRoute(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' })
    res.end()
    return undefined
  }
  try {
    const input = await readJsonBody(req)
    const requested = storyProjectPath(input?.project_path)
    const result = await routeDeps.handleStorySave({
      input,
      workspaceRoot: workspaceRoot(),
      resolveProjectPath: storyProjectPath,
      store: storeForRoot(workspaceRoot()),
      // An inline marker is an address into `canon/`, so the save has to know what
      // `canon/` currently declares. The projection is already cached per work and
      // invalidated by the same file signature a save changes.
      resolveKnownIds: async () => anchorIdsFromIndex(await storyIndexFor(requested.normalized)),
    })
    if (Array.isArray(result.body?.written)) {
      notifyMutation(workspaceRoot(), result.body.written, clientIdOf(req))
    }
    return sendJson(res, result.status, result.body)
  } catch (error) {
    const code = error?.code || 'story_save_failed'
    const status = (code === 'invalid_project_path' || code === 'invalid_path') ? 422 : 400
    return sendJson(res, status, { error: error?.message || 'story save failed', code })
  }
}

  /**
   * `GET|POST /api/novel/review?project_path=works/<work>`
   *
   * The summary review surface. A GET returns the queue, batched by the
   * work's real blueprint volumes; a POST applies review decisions through the
   * same two-phase preview-then-token flow as every other write route. The route
   * deliberately does not forward an actor, so "AI 与脚本不得自行标记
   * reviewed" holds here rather than only inside the state machine.
   */
  const reviewHandler = async (req, res) => {
    const url = new URL(req.url || '/', 'http://novel.internal')
    const projectPath = url.searchParams.get('project_path')
    const filter = url.searchParams.get('filter')
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        const result = await routeDeps.handleStoryReview({
          input: null,
          projectPathFromQuery: projectPath,
          filter,
          workspaceRoot: workspaceRoot(),
          resolveProjectPath: storyProjectPath,
        })
        return sendJson(res, result.status, result.body)
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'GET, HEAD, POST' })
        res.end()
        return undefined
      }
      const input = await readJsonBody(req)
      const result = await routeDeps.handleStoryReview({
        input: { ...input, project_path: projectPath || input.project_path },
        projectPathFromQuery: projectPath,
        filter,
        workspaceRoot: workspaceRoot(),
        resolveProjectPath: storyProjectPath,
        store: storeForRoot(workspaceRoot()),
      })
      if (Array.isArray(result.body?.written)) {
        notifyMutation(workspaceRoot(), result.body.written, clientIdOf(req))
      }
      return sendJson(res, result.status, result.body)
    } catch (error) {
      const code = error?.code ?? 'review_request_failed'
      const status = code === 'invalid_project_path' || code === 'invalid_path' ? 422 : 400
      return sendJson(res, status, { error: error?.message ?? '审阅请求失败', code })
    }
  }

  /**
   * Zhuque AIGC detection for one event's prose.
   *
   * `GET` never spends tokens: it answers the stored verdict (re-anchored against the
   * file on disk, so an agent's rewrite is visible as edits rather than as a lost
   * result) plus the month's remaining allowance. `POST` runs a detection and is the
   * only place in this plugin that costs money.
   */
  const zhuqueHandler = async (req, res) => {
    const url = new URL(req.url || '/', 'http://novel.internal')
    const projectPath = url.searchParams.get('project_path')
    const eventPath = url.searchParams.get('event_path')
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        const result = await routeDeps.handleZhuque({
          mode: 'read',
          input: { project_path: projectPath, event_path: eventPath },
          workspaceRoot: workspaceRoot(),
          resolveProjectPath: storyProjectPath,
        })
        return sendJson(res, result.status, result.body)
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'GET, HEAD, POST' })
        res.end()
        return undefined
      }
      const input = await readJsonBody(req)
      const result = await routeDeps.handleZhuque({
        input: { ...input, project_path: projectPath || input.project_path, event_path: eventPath || input.event_path },
        workspaceRoot: workspaceRoot(),
        resolveProjectPath: storyProjectPath,
      })
      return sendJson(res, result.status, result.body)
    } catch (error) {
      const code = error?.code ?? 'zhuque_request_failed'
      const status = code === 'invalid_project_path' || code === 'invalid_path' ? 422 : 400
      return sendJson(res, status, { error: error?.message ?? 'AI 检测请求失败', code })
    }
  }

  const handlers = {
    catalog: catalogHandler,
    context: contextHandler,
    scaffold: handleScaffold,
    chapters: handleChapters,
    media: handleMedia,
    file: handleFile,
    jobs: (req, res) => handleJobs(req, res, requestScopeOf(req)),
    chatCommand: handleChatCommand,
    productionResult: handleProductionResult,
    voiceBindings: handleVoiceBindings,
    storyIndex: handleStoryIndex,
    storyLint: handleStoryLint,
    unitProse: handleUnitProse,
    continuityCommand: handleContinuityCommand,
    storySave: handleStorySaveRoute,
    review: reviewHandler,
    zhuque: zhuqueHandler,
    activeProject: activeProjectHandler,
  }

  return {
    handlers,
    getActiveProject(scopeId) {
      return activeProjects.get(scopeId) ?? null
    },
    setActiveProject(scopeId, record) {
      if (record === null || record === undefined) activeProjects.delete(scopeId)
      else activeProjects.set(scopeId, record)
    },
    getStore(root) {
      return storeForRoot(root)
    },
    getWorkIndexer(root) {
      return workIndexerFor(root)
    },
    invalidateCaches(root, projectPath = null) {
      const keyRoot = resolve(root)
      if (projectPath === null) {
        for (const key of storyIndexCache.keys()) {
          if (key.startsWith(keyRoot + '\0')) storyIndexCache.delete(key)
        }
      } else {
        storyIndexCache.delete(keyRoot + '\0' + projectPath)
      }
      workIndexers.get(keyRoot)?.invalidate(projectPath)
    },
  }
}

/** The 18 route paths, in the order the Orca adapter mounts them. */
export const CORE_ROUTE_PATHS = {
  catalog: '/api/novel/catalog',
  context: '/api/novel/context',
  scaffold: '/api/novel/scaffold',
  chapters: '/api/novel/chapters',
  media: '/api/novel/media',
  file: '/api/novel/file',
  jobs: '/api/novel/jobs',
  chatCommand: '/api/novel/chat-command',
  productionResult: '/api/novel/results',
  voiceBindings: '/api/novel/voice-bindings',
  storyIndex: '/api/novel/story-index',
  storyLint: '/api/novel/story-lint',
  unitProse: '/api/novel/unit-prose',
  continuityCommand: '/api/novel/continuity-command',
  storySave: '/api/novel/story-save',
  review: '/api/novel/review',
  zhuque: '/api/novel/zhuque',
  activeProject: '/api/novel/active-project',
}
