/**
 * Story Data V2 unified index.
 *
 * This replaces the retired "probe the first Markdown fence that contains
 * `content`" Bible discovery with a **fixed path contract**: the
 * reader resolves `canon/book.yaml`, `canon/world.yaml`, `canon/entities/*.yaml`,
 * `canon/relations.yaml`, `canon/foreshadowing/*.yaml`, the blueprint and the
 * chapter directory by name. Nothing is guessed from file contents.
 *
 * Two fingerprint levels:
 *
 *   - a cheap `path + size + mtimeMs` signature decides "probably unchanged";
 *   - `sha256(content)` is the definitive value and the only one ever exposed as
 *     `source_fingerprint`.
 *
 * turns the first level into a testable promise: while the fast
 * signature holds, a request must not open a single chapter body. The indexer
 * therefore counts content reads and reuses its cache without touching a file.
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

import {
  CHAPTER_ID_PATTERN,
  ENTITY_SPEC_BY_PREFIX,
  PATHS,
  PROJECT_FILE_KINDS,
  SCENE_ID_PATTERN,
  SPECS,
  inspectId,
} from './story-schema.mjs'
import {
  buildLedger,
  computeFastSignature,
  computeSignature,
  ledgerFreshness,
  readLedgerCache,
  writeJsonAtomic,
} from './story-ledger.mjs'
import { parseDocumentFrontmatter, parseYaml } from './story-yaml.mjs'
import {
  findAliasCollisions,
  findDuplicateIds,
  findOrdinalIssues,
  findVolumeReferenceIssues,
  findVolumeStatusIssues,
  validateId,
  validateRecord,
} from './story-validate.mjs'

/** The index contract version. */
export const WORK_INDEX_SCHEMA = 'novel.work-index.v2'

/** Directory depth per area, replacing the old flat, `.md`-only listing. */
const SCAN_PLAN = [
  { dir: 'canon', maxDepth: 2 },
  { dir: '01_novel', maxDepth: 2 },
  { dir: '02_screenplay', maxDepth: 3 },
]

function kindForPath(relativePath) {
  const extension = relativePath.slice(relativePath.lastIndexOf('.'))
  return PROJECT_FILE_KINDS[extension] ?? 'other'
}

/**
 * Recursively list project files with a bounded depth.
 *
 * The old implementation was a single non-recursive `readdir` hardcoding `.md`,
 * which could not see `canon/entities/*.yaml`. This one walks to `maxDepth`,
 * accepts `.md`, `.yaml` and `.yml`, and tags each entry with its `kind`.
 *
 * @param {object} options - listing options.
 * @param {string} options.absoluteProject - absolute project directory.
 * @param {string} [options.relativeDir] - subdirectory to walk; defaults to the project root.
 * @param {number} [options.maxDepth] - recursion limit; 0 lists only the immediate directory.
 * @param {string[]} [options.extensions] - accepted lowercase extensions.
 * @param {object} [options.io] - injectable `readdir`.
 * @returns {Promise<Array<{path: string, kind: string, depth: number}>>} files, sorted by path.
 */
export async function listProjectFiles({
  absoluteProject,
  relativeDir = '',
  maxDepth = 2,
  extensions = ['.md', '.yaml', '.yml'],
  io = {},
} = {}) {
  const readDir = io.readdir ?? readdir
  const found = []

  async function walk(relative, depth) {
    const absolute = relative.length === 0 ? absoluteProject : join(absoluteProject, relative)
    const entries = await readDir(absolute, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const childRelative = relative.length === 0 ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory()) {
        if (depth < maxDepth) await walk(childRelative, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      if (!extensions.some((extension) => entry.name.toLowerCase().endsWith(extension))) continue
      found.push({ path: childRelative, kind: kindForPath(childRelative), depth })
    }
  }

  await walk(relativeDir, 0)
  return found.sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * Classify a project-relative path into the asset it represents.
 * @param {string} relativePath - e.g. `canon/entities/char_a.yaml`.
 * @returns {{role: string, id: string|null, spec: string|null}} classification.
 */
export function classifyPath(relativePath) {
  const path = String(relativePath ?? '')
  const base = path.slice(path.lastIndexOf('/') + 1)
  const stem = base.replace(/\.[^.]+$/, '')

  if (path === PATHS.project) return { role: 'project', id: null, spec: 'project' }
  if (path === PATHS.book) return { role: 'book', id: null, spec: 'book' }
  if (path === PATHS.world) return { role: 'world', id: null, spec: 'world' }
  if (path === PATHS.relations) return { role: 'relations', id: null, spec: 'relations' }
  if (path === PATHS.blueprint) return { role: 'blueprint', id: null, spec: 'blueprint' }
  if (path === PATHS.outline) return { role: 'outline', id: null, spec: 'outline' }
  if (path === PATHS.voiceBindings) return { role: 'voice_bindings', id: null, spec: null }

  if (path.startsWith(`${PATHS.entitiesDir}/`)) {
    const separator = stem.indexOf('_')
    const prefix = separator > 0 ? stem.slice(0, separator) : ''
    const spec = ENTITY_SPEC_BY_PREFIX[prefix] ?? null
    return { role: 'entity', id: stem, spec }
  }
  if (path.startsWith(`${PATHS.foreshadowingDir}/`)) {
    return { role: 'foreshadowing', id: stem, spec: 'foreshadowing' }
  }
  if (path.startsWith(`${PATHS.chaptersDir}/`)) {
    // `chapter_001_序章.md` -> `chapter_001`; the id is the immutable prefix,
    // so the trailing title segment is not part of it.
    const match = /^(chapter_[A-Za-z0-9]+)_/.exec(stem)
    return { role: 'chapter', id: match ? match[1] : stem, spec: 'chapter' }
  }
  if (path.startsWith(`${PATHS.eventsDir}/`)) {
    // `01_novel/events/<unit_id>/<ordinal>.md`. The directory names the unit and
    // the file name is the ordinal, so neither alone identifies the record: the
    // id is the pair, and the binding to an outline sentence is `outline_text`.
    const match = /^01_novel\/events\/(unit_[A-Za-z0-9_]+)\/(\d+)\.md$/.exec(path)
    if (match) return { role: 'event', id: `${match[1]}/${match[2]}`, spec: 'event' }
    return { role: 'other', id: null, spec: null }
  }
  if (path.startsWith(`${PATHS.episodesDir}/`) && /\/scenes\/[^/]+\.md$/.test(path)) {
    return { role: 'scene', id: stem, spec: 'scene' }
  }

  return { role: 'other', id: null, spec: null }
}

/**
 * Read and validate every asset of one work.
 *
 * @param {object} options - load options.
 * @param {string} options.absoluteProject - absolute project directory.
 * @param {string} options.projectPath - `works/<work>` handle.
 * @param {object} [options.io] - injectable async fs surface.
 * @returns {Promise<{snapshot: object, issues: Array<object>, files: Array<object>, contentReads: number, yamlByPath: Map<string, string>}>} the load result.
 */
export async function loadWork({ absoluteProject, projectPath, io = {} } = {}) {
  const readText = io.readFile ?? ((path) => readFile(path, 'utf8'))
  const issues = []
  const yamlByPath = new Map()
  const readFailures = []
  let contentReads = 0

  const files = []
  for (const plan of SCAN_PLAN) {
    files.push(
      ...(await listProjectFiles({
        absoluteProject,
        relativeDir: plan.dir,
        maxDepth: plan.maxDepth,
        io,
      })),
    )
  }

  const readAsset = async (relativePath) => {
    contentReads += 1
    try {
      return await readText(join(absoluteProject, relativePath))
    } catch (error) {
      // The reason is carried, not discarded: a file that exists but cannot be
      // read (permissions, a broken symlink, a vanished mount) is a different
      // situation from one that was deleted between the listing and the read, and
      // only one of them is safe to ignore.
      readFailures.push({ path: relativePath, code: error?.code ?? 'read_failed', message: error?.message ?? '读取失败' })
      return null
    }
  }

  /** The recorded failure for one path, so an issue can name the real reason. */
  const lastReadFailure = (relativePath) => readFailures.find((entry) => entry.path === relativePath) ?? null

  const parseYamlAsset = async (relativePath, specName) => {
    const text = await readAsset(relativePath)
    if (text === null) return null
    yamlByPath.set(relativePath, text)
    const parsed = parseYaml(text)
    if (!parsed.ok) {
      for (const error of parsed.errors) {
        issues.push({
          code: 'yaml_parse_error',
          severity: 'error',
          path: relativePath,
          line: error.line,
          column: error.column,
          message: `YAML 语法错误：${error.message}`,
        })
      }
      return null
    }
    const record = parsed.value
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
      issues.push({
        code: 'schema_type_mismatch', severity: 'error', path: relativePath, line: 1,
        message: '顶层必须是 YAML 映射',
      })
      return null
    }
    for (const found of validateRecord(specName, record)) {
      issues.push({ ...found, path: relativePath, detail: found.path })
    }
    return record
  }

  // ── singleton YAML assets ─────────────────────────────────────────────────
  const project = await parseYamlAsset(PATHS.project, 'project')
  const book = await parseYamlAsset(PATHS.book, 'book')
  const world = await parseYamlAsset(PATHS.world, 'world')
  const relations = await parseYamlAsset(PATHS.relations, 'relations')
  const blueprint = await parseYamlAsset(PATHS.blueprint, 'blueprint')
  const outline = await parseYamlAsset(PATHS.outline, 'outline')

  // ── entities: one file per entity, file name must equal the id ─────────────
  const entities = []
  for (const file of files.filter((entry) => classifyPath(entry.path).role === 'entity')) {
    const classification = classifyPath(file.path)
    if (classification.spec === null) {
      issues.push({
        code: 'id_prefix_invalid', severity: 'error', path: file.path,
        message: `实体文件的 ID 前缀不在封闭命名空间内：${classification.id}`,
      })
      continue
    }
    const record = await parseYamlAsset(file.path, classification.spec)
    if (record === null) continue
    for (const found of validateId(classification.spec, record, { fileBasename: classification.id })) {
      issues.push({ ...found, path: file.path, detail: found.path })
    }
    entities.push({ ...record, path: file.path })
  }

  // ── foreshadowing definitions ─────────────────────────────────────────────
  const foreshadowing = []
  for (const file of files.filter((entry) => classifyPath(entry.path).role === 'foreshadowing')) {
    const classification = classifyPath(file.path)
    const record = await parseYamlAsset(file.path, 'foreshadowing')
    if (record === null) continue
    // no machine-derived naming. A hash suffix (`fs_ab12cd34ef56`)
    // is the shape the retired deriver produced.
    if (typeof classification.id === 'string' && /^fs_[0-9a-f]{8,}$/.test(classification.id)) {
      issues.push({
        code: 'id_hash_suffix_forbidden', severity: 'error', path: file.path,
        message: `伏笔 ID 疑似机器哈希派生命名：${classification.id}`,
      })
    }
    for (const found of validateId('foreshadowing', record, { fileBasename: classification.id })) {
      issues.push({ ...found, path: file.path, detail: found.path })
    }
    foreshadowing.push({ ...record, path: file.path })
  }

  // ── chapters ──────────────────────────────────────────────────────────────
  const chapters = []
  for (const file of files.filter((entry) => classifyPath(entry.path).role === 'chapter')) {
    const classification = classifyPath(file.path)
    const text = await readAsset(file.path)
    if (text === null) {
      // a missing or unreadable chapter must be reported, never silently
      // dropped. Dropping it made the chapter vanish from the catalogue and the
      // canvas with no explanation the author could act on.
      issues.push({
        code: 'chapter_unreadable', severity: 'error', path: file.path,
        message: `章节文件无法读取：${lastReadFailure(file.path)?.message ?? '未知原因'}`,
      })
      continue
    }
    const parsed = parseDocumentFrontmatter(text)
    if (!parsed.hasFrontmatter) {
      issues.push({
        code: 'schema_missing_field', severity: 'error', path: file.path,
        message: '章节文件缺少 Frontmatter 块',
      })
      continue
    }
    if (!parsed.ok) {
      for (const error of parsed.errors) {
        issues.push({
          code: 'yaml_parse_error', severity: 'error', path: file.path, line: error.line,
          column: error.column, message: `Frontmatter YAML 语法错误：${error.message}`,
        })
      }
      continue
    }
    const record = parsed.frontmatter
    yamlByPath.set(file.path, text)
    for (const found of validateRecord('chapter', record)) {
      issues.push({ ...found, path: file.path, detail: found.path })
    }
    if (typeof record.id === 'string' && classification.id !== null && record.id !== classification.id) {
      issues.push({
        code: 'schema_id_mismatch', severity: 'error', path: file.path, detail: 'id',
        message: `文件名前缀 ${classification.id} 与 id ${record.id} 不一致`,
      })
    }
    if (typeof record.id === 'string' && !CHAPTER_ID_PATTERN.test(record.id)) {
      issues.push({ code: 'id_body_invalid', severity: 'error', path: file.path, detail: 'id', message: `非法章节 ID ${record.id}` })
    }
    chapters.push({
      ...record,
      path: file.path,
      body: parsed.body,
      // The Host owns `word_count`; the raw body is kept so the
      // writer can recompute it without re-reading the file.
      _bodyBytes: parsed.body.length,
    })
  }

  // ── outline-event prose ───────────────────────────────────────────────────
  // Each file is the prose of one outline event. Reading them here is what puts
  // them in `yamlByPath`, and so in the content fingerprint: an edit to a single
  // event's prose must change the fingerprint, or the cache would serve a stale
  // index and the writer's own words would appear to have vanished.
  const events = []
  for (const file of files.filter((entry) => classifyPath(entry.path).role === 'event')) {
    const text = await readAsset(file.path)
    if (text === null) {
      issues.push({
        code: 'event_unreadable', severity: 'error', path: file.path,
        message: `事件正文无法读取：${lastReadFailure(file.path)?.message ?? '未知原因'}`,
      })
      continue
    }
    const parsed = parseDocumentFrontmatter(text)
    if (!parsed.ok || !parsed.hasFrontmatter) {
      issues.push({
        code: parsed.ok ? 'schema_missing_field' : 'yaml_parse_error',
        severity: 'error', path: file.path,
        message: parsed.ok ? '事件正文缺少 Frontmatter 块' : '事件正文 Frontmatter YAML 语法错误',
        line: parsed.errors[0]?.line ?? null,
      })
      continue
    }
    const record = parsed.frontmatter
    yamlByPath.set(file.path, text)
    for (const found of validateRecord('event', record)) {
      issues.push({ ...found, path: file.path, detail: found.path })
    }
    // The path repeats the record's own unit and ordinal. A mismatch files the
    // prose under a unit it does not belong to, so it is reported here. The two
    // agree numerically, not textually: the file name pads the ordinal to three
    // digits (`001`) while the record stores the number itself, so a string
    // comparison reported a mismatch on every event below ordinal 100.
    const classification = classifyPath(file.path)
    const [pathUnitId, pathOrdinal] = String(classification.id).split('/')
    if (pathUnitId !== record.unit_id || Number(pathOrdinal) !== Number(record.ordinal)) {
      issues.push({
        code: 'schema_id_mismatch', severity: 'error', path: file.path, detail: 'unit_id',
        message: `路径 ${classification.id} 与 unit_id/ordinal ${record.unit_id}/${record.ordinal} 不一致`,
      })
    }
    events.push({ ...record, path: file.path, body: parsed.body })
  }

  // ── scenes ────────────────────────────────────────────────────────────────
  const scenes = []
  for (const file of files.filter((entry) => classifyPath(entry.path).role === 'scene')) {
    const classification = classifyPath(file.path)
    const text = await readAsset(file.path)
    if (text === null) {
      issues.push({
        code: 'scene_unreadable', severity: 'error', path: file.path,
        message: `场次文件无法读取：${lastReadFailure(file.path)?.message ?? '未知原因'}`,
      })
      continue
    }
    const parsed = parseDocumentFrontmatter(text)
    if (!parsed.ok || !parsed.hasFrontmatter) {
      issues.push({
        code: parsed.ok ? 'schema_missing_field' : 'yaml_parse_error',
        severity: 'error', path: file.path,
        message: parsed.ok ? '场次文件缺少 Frontmatter 块' : '场次 Frontmatter YAML 语法错误',
        line: parsed.errors[0]?.line ?? null,
      })
      continue
    }
    const record = parsed.frontmatter
    yamlByPath.set(file.path, text)
    for (const found of validateRecord('scene', record)) {
      issues.push({ ...found, path: file.path, detail: found.path })
    }
    if (typeof record.id === 'string' && !SCENE_ID_PATTERN.test(record.id)) {
      issues.push({ code: 'id_body_invalid', severity: 'error', path: file.path, detail: 'id', message: `非法场次 ID ${record.id}` })
    }
    scenes.push({ ...record, path: file.path })
  }

  // ── cross-file rules ──────────────────────────────────────────────────────
  // Reading order is `ordinal`, never the file name and never the scan order
  // Sorting here means every consumer — the route layer, the
  // planners, the ledger input — sees one canonical order. The id breaks ties so
  // the result stays deterministic while duplicate ordinals are being repaired.
  chapters.sort(
    (a, b) => (a.ordinal ?? Number.MAX_SAFE_INTEGER) - (b.ordinal ?? Number.MAX_SAFE_INTEGER)
      || String(a.id).localeCompare(String(b.id)),
  )
  scenes.sort(
    (a, b) => String(a.episode_id ?? '').localeCompare(String(b.episode_id ?? ''))
      || (a.ordinal ?? Number.MAX_SAFE_INTEGER) - (b.ordinal ?? Number.MAX_SAFE_INTEGER)
      || String(a.id).localeCompare(String(b.id)),
  )

  const allRecords = [
    ...entities.map((record) => ({ spec: 'entity', record })),
    ...foreshadowing.map((record) => ({ spec: 'foreshadowing', record })),
    ...chapters.map((record) => ({ spec: 'chapter', record })),
    ...scenes.map((record) => ({ spec: 'scene', record })),
  ]
  const duplicateIssues = findDuplicateIds(allRecords)
  const aliasIssues = findAliasCollisions(entities)
  const ordinalIssues = findOrdinalIssues(chapters)
  const volumes = Array.isArray(blueprint?.volumes) ? blueprint.volumes : []
  const volumeIssues = [
    ...findVolumeReferenceIssues(chapters, volumes),
    ...findVolumeStatusIssues(volumes, chapters),
  ]

  // Duplicate volume ids would make `volume_id` ambiguous.
  const seenVolumes = new Set()
  const volumeDuplicateIssues = []
  for (const volume of volumes) {
    if (typeof volume?.id !== 'string') continue
    const verdict = inspectId(volume.id)
    if (!verdict.ok) {
      volumeDuplicateIssues.push({ code: verdict.code, severity: 'error', path: PATHS.blueprint, detail: 'volumes[].id', message: `非法卷 ID ${volume.id}` })
    } else if (verdict.prefix !== 'vol') {
      volumeDuplicateIssues.push({ code: 'id_prefix_invalid', severity: 'error', path: PATHS.blueprint, detail: 'volumes[].id', message: `${volume.id} 不属于 vol_ 命名空间` })
    }
    if (seenVolumes.has(volume.id)) {
      volumeDuplicateIssues.push({ code: 'schema_duplicate_id', severity: 'error', path: PATHS.blueprint, detail: 'volumes[].id', message: `卷 ID 重复：${volume.id}` })
    }
    seenVolumes.add(volume.id)
  }

  // Unit ids share the `unit_` namespace, and every unit must point at a declared
  // volume. `volume_id` is a hard reference here, not a hint: an outline whose
  // unit belongs to no volume cannot be drawn as a tree.
  const units = Array.isArray(outline?.units) ? outline.units : []
  const seenUnits = new Set()
  const knownVolumeIds = new Set(volumes.map((volume) => volume?.id).filter((id) => typeof id === 'string'))
  for (const unit of units) {
    if (typeof unit?.id !== 'string') continue
    const verdict = inspectId(unit.id)
    if (!verdict.ok) {
      issues.push({ code: verdict.code, severity: 'error', path: PATHS.outline, detail: 'units[].id', message: `非法单元 ID ${unit.id}` })
    } else if (verdict.prefix !== 'unit') {
      issues.push({ code: 'id_prefix_invalid', severity: 'error', path: PATHS.outline, detail: 'units[].id', message: `${unit.id} 不属于 unit_ 命名空间` })
    }
    if (seenUnits.has(unit.id)) {
      issues.push({ code: 'schema_duplicate_id', severity: 'error', path: PATHS.outline, detail: 'units[].id', message: `单元 ID 重复：${unit.id}` })
    }
    seenUnits.add(unit.id)
    if (typeof unit.volume_id === 'string' && !knownVolumeIds.has(unit.volume_id)) {
      issues.push({ code: 'unit_volume_unknown', severity: 'error', path: PATHS.outline, detail: 'units[].volume_id', message: `${unit.id} 引用未声明的卷 ${unit.volume_id}` })
    }
  }

  // World rules share the `rule_` namespace and must be globally unique.
  const seenRules = new Set()
  for (const rule of Array.isArray(world?.rules) ? world.rules : []) {
    if (typeof rule?.id !== 'string') continue
    const verdict = inspectId(rule.id)
    if (!verdict.ok || verdict.prefix !== 'rule') {
      issues.push({ code: 'id_prefix_invalid', severity: 'error', path: PATHS.world, detail: 'rules[].id', message: `世界规则 ID 非法：${rule.id}` })
    }
    if (seenRules.has(rule.id)) {
      issues.push({ code: 'schema_duplicate_id', severity: 'error', path: PATHS.world, detail: 'rules[].id', message: `世界规则 ID 重复：${rule.id}` })
    }
    seenRules.add(rule.id)
  }

  // Relation ids share the `rel_` namespace.
  for (const relation of Array.isArray(relations?.relations) ? relations.relations : []) {
    if (typeof relation?.id !== 'string') continue
    const verdict = inspectId(relation.id)
    if (!verdict.ok || verdict.prefix !== 'rel') {
      issues.push({ code: 'id_prefix_invalid', severity: 'error', path: PATHS.relations, detail: 'relations[].id', message: `关系 ID 非法：${relation.id}` })
    }
  }

  // ── foreshadowing: unknown threads and illegal lifecycle steps ────────────
  const threadIds = new Set(foreshadowing.map((record) => record.id))
  for (const document of [...chapters, ...events]) {
    for (const event of document.story_events?.foreshadowing || []) {
      const threadId = event?.thread_id
      if (typeof threadId !== 'string' || threadId.length === 0) continue
      if (!threadIds.has(threadId)) {
        issues.push({
          code: 'foreshadowing_thread_unknown', severity: 'error', path: document.path,
          detail: 'story_events.foreshadowing[].thread_id',
          message: `thread_id ${threadId} 未命中 canon/foreshadowing/ 定义`,
        })
      }
      if (!SPECS.chapter.fields.story_events.fields.foreshadowing.items.fields.action.enum.includes(event.action)) {
        issues.push({
          code: 'foreshadowing_action_invalid', severity: 'error', path: document.path,
          detail: 'story_events.foreshadowing[].action', message: `action ${event.action} 不在 5 阶枚举内`,
        })
      }
    }
  }

  // ── state changes: id namespace and per-document uniqueness ───────────────
  // A state change is the one `story_events` member with an id but no `canon/` file,
  // so nothing else in the pipeline ever validates it. Both documents that can carry
  // one are walked: chapters (the legacy shape) and event prose files (the shape new
  // works are written in).
  for (const document of [...chapters, ...events]) {
    const seenStates = new Set()
    for (const change of document.story_events?.state_changes || []) {
      const stateId = change?.id
      if (typeof stateId !== 'string' || stateId.length === 0) continue
      const verdict = inspectId(stateId)
      if (!verdict.ok || verdict.prefix !== 'state') {
        issues.push({
          code: 'id_prefix_invalid', severity: 'error', path: document.path,
          detail: 'story_events.state_changes[].id', message: `状态变化 ID 非法：${stateId}`,
        })
      }
      if (seenStates.has(stateId)) {
        issues.push({
          code: 'state_change_duplicate', severity: 'error', path: document.path,
          detail: 'story_events.state_changes[].id', message: `状态变化 ID 重复：${stateId}`,
        })
      }
      seenStates.add(stateId)
    }
  }

  const snapshot = {
    projectPath,
    project,
    book,
    world,
    entities,
    relations,
    foreshadowing,
    blueprint,
    outline,
    units,
    chapters,
    events,
    scenes,
    volumes,
  }

  for (const found of [
    ...duplicateIssues, ...aliasIssues, ...ordinalIssues, ...volumeIssues, ...volumeDuplicateIssues,
  ]) {
    issues.push({ ...found, path: found.path && found.path.startsWith('works/') ? found.path : 'work', detail: found.path })
  }

  return {
    snapshot,
    issues: issues.map((entry) => ({ ...entry, severity: entry.severity ?? 'error' })),
    files: files.map((file) => ({ ...file, role: classifyPath(file.path).role })),
    contentReads,
    readFailures,
    yamlByPath,
  }
}

/**
 * Read only `stat` information for every file in fingerprint scope — no content
 * is opened. This is the fast path.
 * @param {object} options - options.
 * @returns {Promise<{rows: Array<object>, files: Array<object>}>} stat rows and the file list.
 */
export async function statWorkFiles({ absoluteProject, io = {} } = {}) {
  const statFile = io.stat ?? stat
  const files = []
  for (const plan of SCAN_PLAN) {
    files.push(...(await listProjectFiles({ absoluteProject, relativeDir: plan.dir, maxDepth: plan.maxDepth, io })))
  }
  const rows = []
  for (const file of files) {
    try {
      const info = await statFile(join(absoluteProject, file.path))
      rows.push({ path: file.path, size: info.size, mtimeMs: info.mtimeMs })
    } catch {
      // A file that vanished between listing and stat leaves the scope.
    }
  }
  return { rows, files }
}

/**
 * Build the full ledger input from a loaded snapshot, computing both
 * fingerprint levels.
 * @param {object} options - options.
 * @param {object} options.loaded - result of {@link loadWork}.
 * @param {Array<object>} [options.statRows] - stat rows for the fast signature.
 * @returns {{ledger: object, fingerprint: string, fast: string}} the ledger.
 */
export function ledgerFromLoaded({ loaded, statRows = [] }) {
  const contentRows = [...loaded.yamlByPath.entries()].map(([path, content]) => ({ path, content }))
  const signature = computeSignature(contentRows)
  const fast = computeFastSignature(statRows.map((row) => ({ path: row.path, size: row.size, mtimeMs: row.mtimeMs })))

  const ledger = buildLedger({
    ...loaded.snapshot,
    sourceFingerprint: signature.fingerprint,
    fastSignature: fast,
  })
  return { ledger, fingerprint: signature.fingerprint, fast }
}

/**
 * Create a caching indexer for one workspace.
 *
 * The cache holds both levels of signature. A request whose fast signature
 * matches the cached one returns immediately and opens **no** file content,
 * which is the behaviour assert.
 *
 * @param {object} [options] - indexer options.
 * @param {object} [options.io] - injectable readdir/stat/readFile (async) and ledger write surface (sync).
 * @param {boolean} [options.persistLedger] - write `.novel-workbench/cache/story-ledger.v2.json`.
 * @returns {object} the indexer.
 */
export function createWorkIndexer({ io = {}, persistLedger = true } = {}) {
  const cache = new Map()
  const stats = { contentReads: 0, rebuilds: 0, fastHits: 0 }

  /**
   * Return the index for one work, rebuilding only when the fast signature
   * misses or the cache is stale.
   * @param {object} options - request options.
   * @param {string} options.absoluteProject - absolute project directory.
   * @param {string} options.projectPath - `works/<work>` handle.
   * @returns {Promise<object>} `{ index, issues, contentReads, reused }`.
   */
  async function get({ absoluteProject, projectPath }) {
    const { rows, files } = await statWorkFiles({ absoluteProject, io })
    const fast = computeFastSignature(rows)
    const cached = cache.get(projectPath)

    if (cached !== undefined && cached.fast === fast) {
      const verdict = ledgerFreshness(
        { schema_version: cached.ledger.schema_version, builder_version: cached.ledger.builder_version, fast_signature: cached.fast },
        { fast },
      )
      if (verdict.reuse) {
        stats.fastHits += 1
        return {
          index: cached.index,
          issues: cached.issues,
          contentReads: 0,
          reused: true,
          files,
          fingerprint: cached.fingerprint,
          fast,
        }
      }
    }

    const loaded = await loadWork({ absoluteProject, projectPath, io })
    stats.contentReads += loaded.contentReads
    stats.rebuilds += 1
    const { ledger, fingerprint } = ledgerFromLoaded({ loaded, statRows: rows })

    const index = {
      schema: WORK_INDEX_SCHEMA,
      projectPath,
      source_fingerprint: fingerprint,
      fast_signature: fast,
      ledger,
      files: loaded.files,
      project: loaded.snapshot.project,
      book: loaded.snapshot.book,
      world: loaded.snapshot.world,
      entities: loaded.snapshot.entities,
      relations: loaded.snapshot.relations,
      foreshadowing: loaded.snapshot.foreshadowing,
      blueprint: loaded.snapshot.blueprint,
      outline: loaded.snapshot.outline,
      units: loaded.snapshot.units,
      chapters: loaded.snapshot.chapters,
      events: loaded.snapshot.events,
      scenes: loaded.snapshot.scenes,
    }

    // Ledger diagnostics become index issues, so one response carries everything.
    const issues = [...loaded.issues]
    for (const dangling of ledger.diagnostics.dangling_adaptation_source) {
      issues.push({
        code: 'dangling_adaptation_source', severity: 'warning', path: '02_screenplay',
        message: `场次 ${dangling.scene_id} 引用的来源章节 ${dangling.chapter_id} 不存在`,
      })
    }
    for (const id of ledger.diagnostics.unplanted_undeclared) {
      issues.push({
        code: 'foreshadowing_unplanted_undeclared', severity: 'error', path: PATHS.foreshadowingDir,
        message: `伏笔 ${id} 既无事件，也未声明 declared_not_planted`,
      })
    }
    for (const entry of ledger.diagnostics.unregistered_references) {
      issues.push({
        code: 'reference_unregistered',
        severity: 'warning',
        path: entry.path || '01_novel/chapters',
        message: `${entry.chapter_id} 引用了未在 Canon 声明的 ${entry.kind} ${entry.id}`,
      })
    }
    for (const issueEntry of ledger.diagnostics.state_slot_issues || []) {
      issues.push({
        code: 'state_slot_arithmetic_mismatch',
        severity: 'error',
        path: issueEntry.path || '01_novel/events',
        message: `${issueEntry.subject}.${issueEntry.slot} 算术转移不符：前值 ${issueEntry.prev} + (${issueEntry.delta}) 应为 ${issueEntry.expected}，实写 ${issueEntry.actual}`,
      })
    }

    cache.set(projectPath, { fast, fingerprint, index, issues, ledger })

    if (persistLedger) {
      try {
        writeJsonAtomic(join(absoluteProject, PATHS.ledgerCacheFile), ledger, io)
      } catch {
        // The cache is disposable: a failed write must not fail the request.
      }
    }

    return { index, issues, contentReads: loaded.contentReads, reused: false, files, fingerprint, fast }
  }

  /** Drop one work (or all works) from the cache; the next request rebuilds. */
  function invalidate(projectPath = null) {
    if (projectPath === null) cache.clear()
    else cache.delete(projectPath)
  }

  /** Read a previously persisted ledger without rebuilding. */
  function readPersisted(absoluteProject) {
    return readLedgerCache(join(absoluteProject, PATHS.ledgerCacheFile), io)
  }

  return { get, invalidate, readPersisted, stats, cache }
}

/**
 * Build the structured `BibleSummary` the Overview consumes.
 *
 * The Client used to probe a Markdown file for a `json` fence and treat the
 * first fence containing a `content` object as the story bible. That mechanism
 * is gone: Canon is now a set of typed YAML files, so the summary is derived
 * here from the index and injected with the catalogue record. The Client does no
 * detection at all and never parses a document to decide what it is looking at.
 *
 * Every count comes from data; nothing is hardcoded.
 *
 * @param {object} options - summary inputs.
 * @param {object} options.loaded - result of {@link loadWork}.
 * @param {object} [options.ledger] - the work ledger, for foreshadowing state.
 * @param {number} [options.listLimit] - cap for the register lists.
 * @returns {object} `novel.bible-summary.v2`.
 */
export function buildBibleSummary({ loaded, ledger = null, listLimit = 50 }) {
  const { book, world, entities, relations, foreshadowing } = loaded.snapshot
  const threads = ledger?.threads ?? {}

  const byType = (type) => entities.filter((entity) => entity.type === type)
  const rules = Array.isArray(world?.rules) ? world.rules : []
  // 世界与法则 names each 成长轨道 and counts its rungs, so the summary carries the
  // track names rather than only a total: the Client cannot name a track it was
  // never told about, and reading world.yaml again would duplicate a parse the
  // index has already done.
  const tracks = Array.isArray(world?.progression) ? world.progression : []
  const trackStages = (track) => (Array.isArray(track?.stages) ? track.stages.length : 0)
  const relationRows = Array.isArray(relations?.relations) ? relations.relations : []

  // The 成员 edges of plan D1's second ledger, projected on their own because the
  // 从属关系一览 band draws membership from them. `faction.leader_id` can only ever
  // name one person per faction, so a family faction whose son belongs to it too had
  // no way to say so: the band showed the leader and silently dropped everyone else.
  // Only `member_of` is carried — the band's vocabulary — so the Client does not have
  // to re-apply the relation-type table it deliberately does not own.
  const membershipRows = relationRows
    .filter((relation) => relation && relation.type === 'member_of')
    .map((relation) => ({ from: relation.from, to: relation.to }))

  const register = [...foreshadowing]
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map((definition) => {
      const thread = threads[definition.id] ?? null
      return {
        id: definition.id,
        text: definition.title ?? definition.id,
        priority: definition.priority ?? null,
        category: definition.category ?? null,
        // the 承诺与因果 lens and the Drawer's holographic column
        // match a thread to an entity by this list, and they read only the
        // summary — without it that column is silently empty.
        related_entity_ids: Array.isArray(definition.related_entity_ids) ? [...definition.related_entity_ids] : [],
        // the lifecycle state and chapter anchors live only in the ledger
        // projection; the Canon definition never carries them.
        state: thread?.state ?? 'unplanted',
        declared_not_planted: definition.declared_not_planted === true,
        introducedChapter: thread?.first_planted_chapter ?? null,
        resolvedChapter: thread?.state === 'resolved' ? (thread?.last_advanced_chapter ?? null) : null,
        description: typeof definition.description === 'string' ? definition.description : '',
      }
    })

  const entityRows = [...entities]
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map((entity) => ({
      id: entity.id,
      name: entity.name ?? entity.id,
      type: entity.type ?? null,
      aliases: Array.isArray(entity.aliases) ? entity.aliases : [],
      // needs 主角/配角 counts, and `role` is the only field that
      // distinguishes them. It is carried here rather than re-read from disk by
      // the Client, which has no YAML parser by design.
      role: typeof entity.role === 'string' ? entity.role : null,
      // 战力与资产 lens matches an item by `initial_owner` and a
      // technique by `practitioners`. A field that stops at the Canon file is
      // invisible to the canvas, so both are projected here.
      tier: typeof entity.tier === 'string' ? entity.tier : null,
      // The fixed ties the relation canvas draws as dashed edges. The whole point
      // of the second ledger (plan D1) is that these fields already hold relations
      // — 势力↔地点, 地点↔地点, 人物↔势力, 宝物↔人物, 功法↔人物 — so a field that
      // stops at the Canon file makes the merged picture silently miss that pair
      // `initial_owner` and `faction_id` were projected first; the other
      // four were read by the graph and never reached it.
      initial_owner: typeof entity.initial_owner === 'string' ? entity.initial_owner : null,
      faction_id: typeof entity.faction_id === 'string' ? entity.faction_id : null,
      leader_id: typeof entity.leader_id === 'string' ? entity.leader_id : null,
      headquarters_id: typeof entity.headquarters_id === 'string' ? entity.headquarters_id : null,
      parent_location_id: typeof entity.parent_location_id === 'string' ? entity.parent_location_id : null,
      controlling_faction_id: typeof entity.controlling_faction_id === 'string' ? entity.controlling_faction_id : null,
      practitioners: Array.isArray(entity.practitioners) ? [...entity.practitioners] : [],
    }))

  const stateCounts = register.reduce((counts, row) => {
    counts[row.state] = (counts[row.state] ?? 0) + 1
    return counts
  }, {})

  // The ledger projects one entry per subject, keyed by id. The Client reads a list
  // and looks its own record up in it, so the map is flattened here rather than
  // shipped as an object whose keys are ids.
  const entityStateRows = Object.values(ledger?.entity_states ?? {})
    .sort((a, b) => String(a.subject).localeCompare(String(b.subject)))
    .map((entry) => ({
      subject: entry.subject,
      latest: entry.latest
        ? { id: entry.latest.id, text: entry.latest.text, where: entry.latest.where }
        : null,
      changes: (Array.isArray(entry.changes) ? entry.changes : []).map((change) => ({
        id: change.id,
        text: change.text,
        where: change.where,
        path: change.path,
        // Which channel wrote the row. `character_state_changes` predates the
        // addressable one and cannot carry an id the prose points at, so a reader
        // that shows the two in one list has to be able to tell them apart.
        source: change.source ?? 'state_changes',
        ...(change.slot !== undefined ? { slot: change.slot } : {}),
        ...(change.delta !== undefined ? { delta: change.delta } : {}),
        ...(change.after !== undefined ? { after: change.after } : {}),
      })),
    }))

  return {
    schema: 'novel.bible-summary.v2',
    source: 'host-injected',
    book: {
      title: book?.title ?? null,
      subtitle: book?.subtitle ?? null,
      genre: book?.genre ?? null,
      audience: book?.audience ?? null,
      premise: book?.premise ?? null,
      // The four contract fields the Agent needs in order to judge whether a
      // chapter kept its promises. They were writable but had no
      // downstream reader before this. `writing_constraints` keeps the exact
      // scaffold payload shape, so nothing has to unwrap a second representation.
      strategic_spine: book?.strategic_spine ?? null,
      reader_promises: Array.isArray(book?.reader_promises) ? [...book.reader_promises] : [],
      selling_points: Array.isArray(book?.selling_points) ? [...book.selling_points] : [],
      writing_constraints: {
        taboo: Array.isArray(book?.writing_constraints?.taboo) ? [...book.writing_constraints.taboo] : [],
      },
      // Carried so the Client can anchor 角色谱系 without re-reading book.yaml. Empty
      // string is the form's "cleared" spelling, so it is normalised to null: the
      // reader's contract is one falsy value meaning "not declared".
      lead_character: book?.lead_character ? String(book.lead_character) : null,
      // The work's benchmark novel, carried so the dispatch and audit tooling can find
      // it without parsing the author's prose in `continuity_notes`.
      mentor_book: book?.mentor_book ? String(book.mentor_book) : null,
    },
    counts: {
      chapters: Array.isArray(loaded.snapshot.chapters) ? loaded.snapshot.chapters.length : 0,
      events: Array.isArray(loaded.snapshot.events) ? loaded.snapshot.events.length : 0,
      foreshadowing: register.length,
      resolved: stateCounts.resolved ?? 0,
      advancing: (stateCounts.planted ?? 0) + (stateCounts.advancing ?? 0) + (stateCounts.escalating ?? 0) + (stateCounts.triggered ?? 0),
      unplanted: stateCounts.unplanted ?? 0,
      entities: entityRows.length,
      characters: byType('character').length,
      factions: byType('faction').length,
      locations: byType('location').length,
      items: byType('item').length,
      techniques: byType('technique').length,
      relations: relationRows.length,
      worldRules: rules.length,
      progressionTracks: tracks.length,
      progressionStages: tracks.reduce((total, track) => total + trackStages(track), 0),
      continuityNotes: Array.isArray(book?.continuity_notes) ? book.continuity_notes.length : 0,
      needsCompletion: ledger?.statistics?.needs_completion_count ?? 0,
    },
    // Lists are capped: the summary is an index into the data, not a copy of it.
    worldRules: rules.slice(0, listLimit).map((rule) => rule?.statement ?? ''),
    worldProgression: tracks.slice(0, listLimit).map((track) => ({
      track_name: String(track?.track_name ?? ''),
      stage_count: trackStages(track),
    })),
    continuityNotes: (Array.isArray(book?.continuity_notes) ? book.continuity_notes : [])
      .slice(0, listLimit)
      .map((note) => String(note)),
    foreshadowing: register.slice(0, listLimit),
    entities: entityRows.slice(0, listLimit),
    memberships: membershipRows.slice(0, listLimit),
    // What happened to each entity the prose gave a state change to. The Canon file
    // holds one current value per record; the changes that produced it live in the
    // prose, and the ledger is the only place they are joined. The Client has no
    // YAML parser and cannot walk events itself, so the join is shipped here.
    entityStates: entityStateRows.slice(0, listLimit),
    truncated: {
      foreshadowing: Math.max(0, register.length - listLimit),
      entities: Math.max(0, entityRows.length - listLimit),
      memberships: Math.max(0, membershipRows.length - listLimit),
      entityStates: Math.max(0, entityStateRows.length - listLimit),
      worldRules: Math.max(0, rules.length - listLimit),
      continuityNotes: Math.max(0, (Array.isArray(book?.continuity_notes) ? book.continuity_notes.length : 0) - listLimit),
    },
  }
}

/**
 * One-shot index build, for callers that do not hold a long-lived indexer.
 * @param {object} options - options.
 * @returns {Promise<object>} `{ index, issues }`.
 */
export async function buildWorkIndex({ absoluteProject, projectPath, io = {} }) {
  const indexer = createWorkIndexer({ io, persistLedger: false })
  const result = await indexer.get({ absoluteProject, projectPath })
  return { index: result.index, issues: result.issues, contentReads: result.contentReads }
}
