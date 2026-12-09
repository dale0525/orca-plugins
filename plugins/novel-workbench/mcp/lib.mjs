import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export class ToolError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.code = code
    this.details = details
  }
}

const PROJECT_PATH_PATTERN = /^works\/[^/]+$/

// Domain modules are always loaded from this plugin's own trusted checkout.
// A target workspace is pure data passed as `workspaceRoot`; it is never used as
// an import base, so opening a third-party repository cannot execute its code.
const TRUSTED_SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../runtime/core/src')
const moduleCache = new Map()
const indexerCache = new Map()
const storyIndexCache = new Map()

// Static imports outside the plugin directory are rejected by Orca's plugin
// test loader. The trusted core module is loaded lazily by file URL instead.
let isNovelWorksRootFn = null

async function isNovelWorksRoot(path) {
  if (isNovelWorksRootFn === null) {
    const module = await import(pathToFileURL(join(TRUSTED_SRC, 'workspace-detect.mjs')).href)
    isNovelWorksRootFn = module.isNovelWorksRoot
  }
  return isNovelWorksRootFn(path)
}

function expandHome(value) {
  if (value === '~') return process.env.HOME || value
  if (value.startsWith('~/')) return join(process.env.HOME || '', value.slice(2))
  return value
}

async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

async function findCheckoutRoot(start) {
  let current = resolve(start)
  for (;;) {
    if (await isNovelWorksRoot(current)) return current
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

export async function resolveWorkspace(input = {}) {
  const explicit = typeof input.workspace_root === 'string' && input.workspace_root.trim() !== ''
    ? expandHome(input.workspace_root.trim())
    : null
  if (explicit !== null) {
    const absolute = resolve(explicit)
    if (!(await isNovelWorksRoot(absolute))) {
      throw new ToolError('not_novel_works_workspace', `${absolute} is not a novel works repository`, {
        workspace_root: absolute,
        required: ['works/', '.novel-repo.json'],
      })
    }
    return realpath(absolute)
  }
  const found = await findCheckoutRoot(process.cwd())
  if (found !== null) return realpath(found)
  const envRoot = [process.env.NOVEL_WORKS_ROOT, process.env.NOVEL_WORKBENCH_REPO_PATH]
    .find((value) => typeof value === 'string' && value.trim() !== '')
  if (envRoot) {
    const absolute = resolve(expandHome(envRoot.trim()))
    if (await isNovelWorksRoot(absolute)) return realpath(absolute)
  }
  throw new ToolError('not_novel_works_workspace', 'No novel works repository was found', {
    cwd: process.cwd(),
    required: ['works/', '.novel-repo.json'],
    configured: envRoot ?? null,
  })
}

export function normalizeRelative(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ToolError('invalid_path', 'path must be a non-empty string')
  }
  const normalized = value.replaceAll('\\', '/')
  if (normalized.startsWith('/') || normalized.includes('\0')) {
    throw new ToolError('invalid_path', `path must be relative: ${value}`)
  }
  if (normalized.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new ToolError('invalid_path', `path escapes or is not canonical: ${value}`)
  }
  return normalized
}

async function nearestRealPath(path) {
  let current = path
  for (;;) {
    try {
      return await realpath(current)
    } catch {
      const parent = dirname(current)
      if (parent === current) return null
      current = parent
    }
  }
}

async function lstatOrNull(path) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
    throw error
  }
}

async function assertNoDanglingLinks(boundaryAbsolute, targetAbsolute, normalized) {
  const remainder = relative(boundaryAbsolute, targetAbsolute)
  if (remainder === '') return
  if (remainder.startsWith('..') || isAbsolute(remainder)) {
    throw new ToolError('path_outside_works', `path escapes its boundary: ${normalized}`)
  }
  let current = boundaryAbsolute
  for (const segment of remainder.split(sep)) {
    if (segment === '') continue
    current = join(current, segment)
    const info = await lstatOrNull(current)
    if (info === null) return
    if (info.isSymbolicLink()) {
      try {
        await realpath(current)
      } catch {
        throw new ToolError('path_outside_works', `path traverses a dangling symbolic link: ${normalized}`)
      }
    }
  }
}

export async function assertInsideWorks(root, value, boundaryRelative = 'works') {
  const normalized = normalizeRelative(value)
  const boundary = normalizeRelative(boundaryRelative)
  if (boundary !== 'works' && !boundary.startsWith('works/')) {
    throw new ToolError('invalid_path', `boundary must live under works/: ${boundary}`)
  }
  if (!normalized.startsWith('works/')) {
    throw new ToolError('path_outside_works', `path must live under works/: ${normalized}`)
  }
  if (normalized !== boundary && !normalized.startsWith(`${boundary}/`)) {
    throw new ToolError('path_outside_works', `path must live inside ${boundary}: ${normalized}`)
  }
  const absolute = resolve(root, normalized)
  const boundaryAbsolute = resolve(root, boundary)
  const boundaryReal = await nearestRealPath(boundaryAbsolute)
  if (boundaryReal === null) {
    throw new ToolError('path_outside_works', `boundary does not exist: ${boundary}`)
  }
  if (boundary !== 'works') {
    const worksReal = await nearestRealPath(resolve(root, 'works'))
    if (
      worksReal === null
      || (boundaryReal !== worksReal && !boundaryReal.startsWith(worksReal + sep))
    ) {
      throw new ToolError('path_outside_works', `boundary escapes works/: ${boundary}`)
    }
  }
  await assertNoDanglingLinks(boundaryAbsolute, absolute, normalized)
  const actual = await nearestRealPath(absolute)
  if (actual === null || (actual !== boundaryReal && !actual.startsWith(boundaryReal + sep))) {
    throw new ToolError('path_outside_works', `path escapes ${boundary} through a link: ${normalized}`)
  }
  return { normalized, absolute }
}

export async function resolveProject(root, value) {
  if (typeof value !== 'string' || !PROJECT_PATH_PATTERN.test(value)) {
    throw new ToolError('invalid_project_path', 'project_path must look like works/<作品目录>')
  }
  const resolved = await assertInsideWorks(root, value, 'works')
  if (!(await isDirectory(resolved.absolute))) {
    throw new ToolError('unknown_project', `project does not exist: ${value}`)
  }
  return resolved
}

export async function readActiveWork(root) {
  try {
    const raw = await readFile(join(root, '.novel-workbench', 'active-work.json'), 'utf8')
    const value = JSON.parse(raw)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { record: null, warning: 'invalid_active_work' }
    }
    return { record: value }
  } catch (error) {
    if (error?.code === 'ENOENT') return { record: null }
    return { record: null, warning: 'invalid_active_work' }
  }
}

async function readYamlValue(absolute) {
  try {
    const text = await readFile(absolute, 'utf8')
    const { parseYaml } = await loadModule('story-yaml.mjs')
    const parsed = parseYaml(text)
    return parsed.ok && parsed.value !== null && typeof parsed.value === 'object' ? parsed.value : {}
  } catch {
    return {}
  }
}

export async function listWorks(root) {
  const entries = await readdir(join(root, 'works'), { withFileTypes: true }).catch(() => [])
  const works = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const projectPath = `works/${entry.name}`
    const absolute = join(root, projectPath)
    const config = await readYamlValue(join(absolute, 'project.yaml'))
    const book = await readYamlValue(join(absolute, 'canon', 'book.yaml'))
    works.push({
      project_id: typeof config.project_id === 'string' ? config.project_id : projectPath,
      path: projectPath,
      title: typeof book.title === 'string' && book.title !== '' ? book.title : entry.name,
      current_stage: typeof config.current_stage === 'string' ? config.current_stage : '01_novel',
    })
  }
  return works.sort((left, right) => left.path.localeCompare(right.path, 'zh-Hans'))
}

export async function resolveProjectForTool(root, value) {
  if (typeof value === 'string' && value.trim() !== '') return resolveProject(root, value)
  const active = await readActiveWork(root)
  const candidate = active.record?.path
  if (typeof candidate === 'string' && candidate.trim() !== '') {
    try {
      return await resolveProject(root, candidate)
    } catch {
      // Fall through to the explicit error below.
    }
  }
  throw new ToolError('missing_project_path', 'project_path is required when no valid active work is recorded', {
    available_works: await listWorks(root),
  })
}

export async function loadModule(name) {
  if (!moduleCache.has(name)) {
    const pending = import(pathToFileURL(join(TRUSTED_SRC, name)).href)
    moduleCache.set(name, pending)
    pending.catch(() => {
      moduleCache.delete(name)
    })
  }
  return moduleCache.get(name)
}

export async function workIndex(root, project) {
  const { createWorkIndexer } = await loadModule('story-index-v2.mjs')
  let indexer = indexerCache.get(root)
  if (indexer === undefined) {
    indexer = createWorkIndexer({ persistLedger: false })
    indexerCache.set(root, indexer)
  }
  return indexer.get({ absoluteProject: project.absolute, projectPath: project.normalized })
}

/**
 * Build the `novel.story-index.v2` projection the anchor and lint modules
 * consume. The work indexer only supplies the cheap stat signature used to
 * decide whether the previous projection can be reused.
 */
export async function storyIndex(root, project) {
  const work = await workIndex(root, project)
  const cached = storyIndexCache.get(project.normalized)
  if (cached !== undefined && cached.root === root && cached.fast === work.fast) {
    return cached.index
  }
  const { buildStoryIndex } = await loadModule('story-index.mjs')
  const index = await buildStoryIndex({ workspaceRoot: root, projectPath: project.normalized })
  storyIndexCache.set(project.normalized, { root, fast: work.fast, index })
  return index
}

export function snapshotOf(index) {
  return {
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
    issues: index.issues ?? [],
  }
}
