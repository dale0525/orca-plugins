/**
 * Greenfield work scaffold.
 *
 * The plan makes creating a compliant work from zero the main entry point, and
 * attaches a hard automation contract to it:
 *
 *   1. every generated YAML passes its own V2 static validation;
 *   2. the seed chapter's frontmatter is complete, with
 *      `summary_status: empty` — the R12 state that breaks the create/Schema
 *      deadlock;
 *   3. the default volume mode is Flat: `volumes: []` and `volume_id: null`.
 *      A `--volumes <n>` preset is opt-in; the scaffold never guesses a length;
 *   4. it is idempotent: existing files are never overwritten, only missing
 *      ones are filled, and the caller gets a report;
 *   5. it refuses to write outside the workspace root;
 *   6. it refuses to initialise over a directory that already holds a non-empty
 *      `project.yaml`, unless an explicit overwrite flag is passed.
 *
 * Outputs are committed templates rather than serializer output: the generated
 * files read like something a person wrote, keep a stable field order, and stay
 * byte-identical across runs so `git diff` shows only real changes.
 */

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

import { PATHS, SCHEMA_IDS, SPECS } from './story-schema.mjs'
import { validateRecord, validateId } from './story-validate.mjs'
import { parseYaml, parseDocumentFrontmatter } from './story-yaml.mjs'

/** Directory skeleton that is created even when it holds no file yet. */
const SCAFFOLD_DIRECTORIES = [
  'canon/entities',
  'canon/foreshadowing',
  '01_novel/outlines',
  '01_novel/chapters',
  '01_novel/events',
  '02_screenplay/episodes',
  '03_production/voices',
  '.novel-workbench/cache',
]

/**
 * Reject any path that leaves the workspace root or contains an empty, `.` or
 * `..` segment. Mirrors the Host's `safeRelativePath` guard so the scaffold
 * obeys the same containment rule as every other writer.
 * @param {string} workspaceRoot - absolute workspace root.
 * @param {string} relativePath - candidate project-relative path.
 * @returns {{normalized: string, absolute: string}} resolved pair.
 */
export function safeScaffoldPath(workspaceRoot, relativePath) {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new Error('missing path')
  }
  const normalized = relativePath.replaceAll('\\', '/')
  if (
    normalized.startsWith('/') ||
    normalized.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new Error('invalid path')
  }
  const root = resolve(workspaceRoot)
  const absolute = resolve(root, normalized)
  if (absolute !== root && !absolute.startsWith(root + sep)) {
    throw new Error('path escapes workspace')
  }
  return { normalized, absolute }
}

/**
 * Make a title safe for a file name. Path separators and the colon (which has
 * `/` semantics on macOS) are removed rather than escaped.
 * @param {string} title - author-facing chapter title.
 * @param {string} [fallback] - used when nothing survives sanitisation.
 * @returns {string} a usable name segment.
 */
export function sanitizeTitleForFileName(title, fallback = 'untitled') {
  const cleaned = String(title ?? '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
  return cleaned.length > 0 ? cleaned : fallback
}

/** A new chapter id is `chapter_` plus the zero-padded ordinal. */
export function chapterIdForOrdinal(ordinal) {
  return `chapter_${String(ordinal).padStart(3, '0')}`
}

/**
 * The canonical chapter file name: `<id>_<title>.md`.
 * The id already carries the `chapter_` prefix, so the result is
 * `chapter_001_序章.md` and never `chapter_chapter_001_序章.md`.
 */
export function chapterFileName(id, title) {
  return `${id}_${sanitizeTitleForFileName(title)}.md`
}

/** A stable, immutable project identifier. */
export function newProjectId() {
  return `project_${randomBytes(4).toString('hex')}`
}

function yamlQuote(value) {
  if (value === '') return '""'
  // Quote only when the scalar could be misread (leading indicator, colon,
  // hash, or surrounding whitespace).
  if (/^[\s]|[\s]$|^[-?:,[\]{}#&*!|>'"%@`]|:\s|#/.test(value)) {
    return JSON.stringify(value)
  }
  return value
}

function projectYaml({ projectId, aspectRatio, videoOrientation, defaultEngine }) {
  return `# Project Spec V2 — 工程级元数据。顶层字段封闭，表外键判 error。
# 书名的唯一权威源是 canon/book.yaml，本文件刻意不含 title。
schema: ${SCHEMA_IDS.project}
project_id: ${projectId}
current_stage: 01_novel
aspect_ratio: "${aspectRatio}"
video_orientation: ${videoOrientation}
default_engine: ${defaultEngine}
`
}

function formatStrArray(arr, indent = '') {
  if (!Array.isArray(arr) || arr.length === 0) return '[]'
  return '\n' + arr.map((item) => `${indent}  - ${yamlQuote(String(item))}`).join('\n')
}

/**
 * A profile field that reads as one prose string in older records and as a tag
 * list in the form. Emitting a list when the caller gave one keeps both shapes
 * round-tripping; a lone string stays a string so an untouched record is not
 * rewritten into a different shape.
 */
function formatTagList(value, indent = '') {
  if (Array.isArray(value)) return formatStrArray(value, indent)
  return yamlQuote(value ?? '')
}

function toEntityId(prefix, rawId, name, fallback) {
  if (typeof rawId === 'string' && rawId.length > 0) {
    if (rawId.startsWith(`${prefix}_`)) return rawId
    return `${prefix}_${rawId}`
  }
  if (typeof name === 'string') {
    const slug = name.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '')
    if (slug.length > 0) return `${prefix}_${slug}`
  }
  return `${prefix}_${fallback}`
}

function bookYaml({ title, book = null }) {
  const subtitle = book?.subtitle ?? ''
  const premise = book?.premise ?? ''
  const genre = book?.genre ?? ''
  const audience = book?.audience ?? ''
  const strategicSpine = book?.strategic_spine ?? ''
  const readerPromises = Array.isArray(book?.reader_promises) ? book.reader_promises : []
  const sellingPoints = Array.isArray(book?.selling_points) ? book.selling_points : []
  const continuityNotes = Array.isArray(book?.continuity_notes) ? book.continuity_notes : []
  const taboo = Array.isArray(book?.writing_constraints?.taboo)
    ? book.writing_constraints.taboo
    : Array.isArray(book?.taboo)
      ? book.taboo
      : []

  return `# Book Spec V2 — 书级元数据。书名只在此处维护。
schema: ${SCHEMA_IDS.book}
title: ${yamlQuote(title)}
subtitle: ${yamlQuote(subtitle)}
premise: ${yamlQuote(premise)}
genre: ${yamlQuote(genre)}
audience: ${yamlQuote(audience)}
strategic_spine: ${yamlQuote(strategicSpine)}
reader_promises: ${formatStrArray(readerPromises)}
selling_points: ${formatStrArray(sellingPoints)}
continuity_notes: ${formatStrArray(continuityNotes)}
writing_constraints:
  taboo: ${formatStrArray(taboo, '  ')}
`
}

function worldYaml(progression = null) {
  let content = `# World Spec V2 — 世界规则。
# rules 初始为空数组；每条规则的 id 全局唯一、category 三值封闭。
schema: ${SCHEMA_IDS.world}
rules: []
`
  if (Array.isArray(progression) && progression.length > 0) {
    const lines = ['progression:']
    for (const track of progression) {
      lines.push(`  - track_name: ${yamlQuote(track.track_name ?? '')}`)
      if (Array.isArray(track.stages) && track.stages.length > 0) {
        lines.push('    stages:')
        for (const s of track.stages) {
          lines.push(`      - rank: ${s.rank}`)
          lines.push(`        name: ${yamlQuote(s.name ?? '')}`)
          lines.push(`        unlocked_options: ${yamlQuote(s.unlocked_options ?? '')}`)
          lines.push(`        breakthrough_cost: ${yamlQuote(s.breakthrough_cost ?? '')}`)
        }
      } else {
        lines.push('    stages: []')
      }
    }
    content += `${lines.join('\n')}\n`
  }
  return content
}

function relationsYaml() {
  return `# Relations Spec V2 — 实体关系。
# 必填：id, from, to, type；其余 7 个描述字段可选但完整保真。
schema: ${SCHEMA_IDS.relations}
relations: []
`
}

function voiceBindingsYaml() {
  return `# 音色绑定（生产配置，非创作事实）。
# 本文件是音色绑定的唯一权威源：实体文件中不得出现 voice_id。
schema: novel.voice-bindings.v2
characters: []
`
}

function blueprintYaml({ volumes }) {
  const lines = [
    '# Blueprint Spec V2 — 分卷定义。',
    '# volume_id 一经创建即不可修改；本文件不保存章节列表，避免与章节 volume_id 双重真源。',
    `schema: ${SCHEMA_IDS.blueprint}`,
  ]
  if (volumes.length === 0) {
    lines.push('# Flat 模式：全书章节直属于主干流，volume_id 为 null。')
    lines.push('volumes: []')
  } else {
    lines.push('volumes:')
    for (const volume of volumes) {
      lines.push(`  - id: ${volume.id}`)
      lines.push(`    order: ${volume.order}`)
      lines.push(`    status: ${volume.status}`)
      lines.push(`    title: ${yamlQuote(volume.title)}`)
      lines.push(`    summary: ${yamlQuote(volume.summary ?? '')}`)
      lines.push(`    narrative_goal: ${yamlQuote(volume.narrative_goal ?? '')}`)
      lines.push(`    ending_hook: ${yamlQuote(volume.ending_hook ?? '')}`)
      if (volume.climax_payoff && typeof volume.climax_payoff === 'object') {
        lines.push('    climax_payoff:')
        lines.push(`      promise: ${yamlQuote(volume.climax_payoff.promise ?? '')}`)
        lines.push(`      stakes: ${yamlQuote(volume.climax_payoff.stakes ?? '')}`)
        const range = Array.isArray(volume.climax_payoff.target_chapter_range)
          ? `[${volume.climax_payoff.target_chapter_range.join(', ')}]`
          : '[]'
        lines.push(`      target_chapter_range: ${range}`)
        lines.push(`      status: ${volume.climax_payoff.status ?? 'active'}`)
      }
    }
  }
  return `${lines.join('\n')}\n`
}

function characterYaml(record) {
  const lines = [
    `schema: ${SCHEMA_IDS.character}`,
    `id: ${record.id}`,
    `type: character`,
    `name: ${yamlQuote(record.name ?? '')}`,
    `aliases: ${formatStrArray(record.aliases)}`,
    `role: ${yamlQuote(record.role ?? '')}`,
    `identity: ${yamlQuote(record.identity ?? '')}`,
    'profile:',
    `  appearance: ${formatTagList(record.profile?.appearance, '  ')}`,
    `  personality: ${formatStrArray(record.profile?.personality, '  ')}`,
    `  capabilities: ${formatStrArray(record.profile?.capabilities, '  ')}`,
    `  speech_style: ${formatTagList(record.profile?.speech_style, '  ')}`,
  ]
  return `${lines.join('\n')}\n`
}

function itemYaml(record) {
  const lines = [
    `schema: ${SCHEMA_IDS.item}`,
    `id: ${record.id}`,
    `type: item`,
    `name: ${yamlQuote(record.name ?? '')}`,
    `aliases: ${formatStrArray(record.aliases)}`,
    `tier: ${record.tier ?? 'mortal'}`,
    `category: ${record.category ?? 'tool'}`,
    `initial_owner: ${record.initial_owner ? yamlQuote(record.initial_owner) : 'null'}`,
    `capabilities: ${formatStrArray(record.capabilities)}`,
    `constraints: ${formatStrArray(record.constraints)}`,
    `description: ${yamlQuote(record.description ?? '')}`,
    `status: ${record.status ?? 'active'}`,
  ]
  return `${lines.join('\n')}\n`
}

function techniqueYaml(record) {
  const lines = [
    `schema: ${SCHEMA_IDS.technique}`,
    `id: ${record.id}`,
    `type: technique`,
    `name: ${yamlQuote(record.name ?? '')}`,
    `aliases: ${formatStrArray(record.aliases)}`,
    `tier: ${record.tier ?? 'yellow'}`,
    `practitioners: ${formatStrArray(record.practitioners)}`,
  ]
  if (Array.isArray(record.stages) && record.stages.length > 0) {
    lines.push('stages:')
    for (const s of record.stages) {
      lines.push(`  - stage: ${Number.isInteger(s.stage) ? s.stage : 1}`)
      lines.push(`    name: ${yamlQuote(s.name ?? '')}`)
      lines.push(`    unlocked_options: ${yamlQuote(s.unlocked_options ?? '')}`)
    }
  } else {
    lines.push('stages: []')
  }
  lines.push(`cost: ${formatStrArray(record.cost)}`)
  lines.push(`counter: ${formatStrArray(record.counter)}`)
  lines.push(`description: ${yamlQuote(record.description ?? '')}`)
  return `${lines.join('\n')}\n`
}

function foreshadowingYaml(record) {
  const lines = [
    `schema: ${SCHEMA_IDS.foreshadowing}`,
    `id: ${record.id}`,
    `title: ${yamlQuote(record.title ?? '')}`,
    `description: ${yamlQuote(record.description ?? '')}`,
    `priority: ${record.priority ?? 'high'}`,
    `category: ${record.category ?? 'mystery'}`,
    `related_entity_ids: ${formatStrArray(record.related_entity_ids)}`,
  ]
  // The payoff point may be stated in chapters, in volumes, or both — a work whose
  // blueprint fixes no chapter numbers plans in volumes. Written in a fixed order so
  // the output stays byte-identical across runs.
  const targetChapter = record.target?.expected_before_chapter
  const targetVolume = record.target?.expected_before_volume
  if (record.target && typeof record.target === 'object'
    && (Number.isInteger(targetChapter) || Number.isInteger(targetVolume))) {
    lines.push('target:')
    if (Number.isInteger(targetChapter)) lines.push(`  expected_before_chapter: ${targetChapter}`)
    if (Number.isInteger(targetVolume)) lines.push(`  expected_before_volume: ${targetVolume}`)
  }
  lines.push(`declared_not_planted: ${record.declared_not_planted === false ? 'false' : 'true'}`)
  return `${lines.join('\n')}\n`
}

/**
 * The seed chapter, in the standard V2 template.
 * Every `story_events` key is present with its correct empty type, so the file
 * validates without the author touching it.
 */
function seedChapter({ id, ordinal, volumeId, title, followGoal = '' }) {
  const volumeValue = volumeId === null ? 'null' : volumeId
  return `---
schema: ${SCHEMA_IDS.chapter}
id: ${id}
ordinal: ${ordinal}
volume_id: ${volumeValue}
title: ${yamlQuote(title)}
word_count: 0
summary: ""
summary_status: empty
follow_goal: ${yamlQuote(followGoal)}

story_events:
  entities_active: []
  locations_active: []
  state_changes: []
  character_state_changes: {}
  relationship_changes: []
  domain_state: {}
  resources_changed: []
  open_threads: []
  continuity_updates: []
  foreshadowing: []
  plot_notes: []
  context: ""
---

# ${title}

`
}

function screenplayPlanMarkdown({ title }) {
  return `# ${title} · 剧本改编总规划

> 本文件是保留的规划文档。场次资产位于 \`02_screenplay/episodes/\`，
> 由脚手架初始化为空目录；本轮不生成真实场次数据。

## 改编范围

（待填写）

## 集数与场次规划

（待填写）
`
}

function productionReadmeMarkdown() {
  return `# 03_production

生产阶段的落库目录。

- \`voices/bindings.yaml\` — 音色绑定的唯一权威源（非创作事实）。
- 分镜、镜头与视频产物由生产流程写入本目录。
`
}

function historyReadmeMarkdown() {
  return `# .novel-workbench/history

受控审计记录，**纳入版本控制**。

\`.novel-workbench/cache/\` 下大多是可删除、可重建的缓存，已加入 Git ignore；
\`.novel-workbench/history/\` 与之相反，必须提交，因此 \`.gitignore\` 写的是
\`.novel-workbench/cache/\` 而不是整个 \`.novel-workbench/\`。

一个例外：\`cache/zhuque/\` 里的朱雀检测结论**要提交**。它不是重建出来的，
每一条都花掉了买不到的检测额度，换设备后应当还在。

- \`acceptance.jsonl\` — 保留有价值的历史验收记录。它不参与 Canon、
  故事状态或 AI Context。
`
}

/**
 * Build the volume preset for `--volumes <n>`.
 * Volume 1 is `active` (it owns the seed chapter); later volumes are `planned`
 * because an outline-only volume may hold no chapters — the
 * "纲先于文" case — while an `active` volume must not be empty.
 * @param {number} count - requested volume count.
 * @returns {Array<object>} volume records.
 */
function buildVolumePreset(count) {
  const volumes = []
  for (let index = 1; index <= count; index += 1) {
    volumes.push({
      id: `vol_part_${index}`,
      order: index,
      status: index === 1 ? 'active' : 'planned',
      title: `第${index}卷`,
    })
  }
  return volumes
}

/**
 * Create a compliant work skeleton.
 *
 * @param {object} options - scaffold options.
 * @param {string} options.workspaceRoot - absolute workspace root.
 * @param {string} options.slug - directory name under `works/`.
 * @param {string} [options.title] - book title, defaults to the slug.
 * @param {number} [options.volumes] - `--volumes <n>` preset; `0`/absent means Flat.
 * @param {boolean} [options.overwrite] - allow re-initialising a non-empty project.yaml.
 * @param {string} [options.projectId] - fixed project id (tests); generated when absent.
 * @param {string} [options.aspectRatio] - defaults to `16:9`.
 * @param {string} [options.videoOrientation] - `landscape` | `portrait`.
 * @param {string} [options.defaultEngine] - defaults to `minimax-h3-ref2va`.
 * @param {object} [options.fs] - injectable fs surface for tests.
 * @returns {{projectPath: string, created: string[], skipped: string[], directories: string[], volumes: Array<object>, firstChapter: {id: string, path: string, ordinal: number, title: string}}} report.
 */
export function scaffoldWork(options) {
  const {
    workspaceRoot,
    slug,
    title,
    volumes: volumeCount = 0,
    overwrite = false,
    projectId = newProjectId(),
    aspectRatio = '16:9',
    videoOrientation = 'landscape',
    defaultEngine = 'minimax-h3-ref2va',
    fs = null,
    book = null,
    protagonist = null,
    starterItem = null,
    starterArt = null,
    grandHook = null,
    volumePlan = null,
    firstChapter = null,
    progression = null,
  } = options

  if (typeof workspaceRoot !== 'string' || workspaceRoot.length === 0) {
    throw new Error('scaffoldWork: workspaceRoot is required')
  }
  if (typeof slug !== 'string' || slug.length === 0) {
    throw new Error('scaffoldWork: slug is required')
  }
  if (!Number.isInteger(volumeCount) || volumeCount < 0) {
    throw new Error('scaffoldWork: volumes must be a non-negative integer')
  }
  if (volumePlan !== null && volumePlan !== undefined && !Array.isArray(volumePlan)) {
    const error = new Error('scaffoldWork: volumePlan must be an array')
    error.code = 'invalid_volume_plan'
    throw error
  }

  const io = {
    existsSync: fs?.existsSync ?? existsSync,
    mkdirSync: fs?.mkdirSync ?? mkdirSync,
    readFileSync: fs?.readFileSync ?? readFileSync,
    writeFileSync: fs?.writeFileSync ?? writeFileSync,
  }

  const projectPath = `works/${slug}`
  // Containment check first: nothing below may compute a path outside the root.
  const projectRoot = safeScaffoldPath(workspaceRoot, projectPath).absolute

  const bookTitle = typeof title === 'string' && title.length > 0
    ? title
    : typeof book?.title === 'string' && book.title.length > 0
      ? book.title
      : slug

  // Refuse to initialise over a non-empty project.yaml.
  const projectConfigAbsolute = safeScaffoldPath(workspaceRoot, `${projectPath}/${PATHS.project}`).absolute
  if (io.existsSync(projectConfigAbsolute) && !overwrite) {
    const existing = String(io.readFileSync(projectConfigAbsolute, 'utf8')).trim()
    if (existing.length > 0) {
      throw new Error(
        `scaffoldWork: ${projectPath}/${PATHS.project} already exists and is not empty; pass overwrite to re-initialise`,
      )
    }
  }

  const volumes = Array.isArray(volumePlan)
    ? volumePlan.map((vol, idx) => {
        const index = idx + 1
        return {
          id: vol.id || `vol_part_${index}`,
          order: Number.isInteger(vol.order) ? vol.order : index,
          status: vol.status || (index === 1 ? 'active' : 'planned'),
          title: vol.title || `第${index}卷`,
          summary: vol.summary || '',
          narrative_goal: vol.narrative_goal || '',
          ending_hook: vol.ending_hook || '',
          ...(vol.climax_payoff && typeof vol.climax_payoff === 'object'
            ? { climax_payoff: vol.climax_payoff }
            : {}),
        }
      })
    : volumeCount > 0
      ? buildVolumePreset(volumeCount)
      : []

  const firstChapterTitle = firstChapter?.title || '序章'
  const firstChapterFollowGoal = firstChapter?.follow_goal || ''
  const firstChapterId = chapterIdForOrdinal(1)
  const firstChapterVolumeId = volumes.length > 0 ? volumes[0].id : null
  const firstChapterFileName = chapterFileName(firstChapterId, firstChapterTitle)

  // Generate file contents
  const projectContent = projectYaml({ projectId, aspectRatio, videoOrientation, defaultEngine })
  const bookContent = bookYaml({ title: bookTitle, book })
  const worldContent = worldYaml(progression)
  const relationsContent = relationsYaml()
  const blueprintContent = blueprintYaml({ volumes })
  const voiceBindingsContent = voiceBindingsYaml()
  const screenplayPlanContent = screenplayPlanMarkdown({ title: bookTitle })
  const productionReadmeContent = productionReadmeMarkdown()
  const historyReadmeContent = historyReadmeMarkdown()
  const seedChapterContent = seedChapter({
    id: firstChapterId,
    ordinal: 1,
    volumeId: firstChapterVolumeId,
    title: firstChapterTitle,
    followGoal: firstChapterFollowGoal,
  })

  let protagonistRecord = null
  let protagonistContent = null
  let protagonistId = null
  if (protagonist && typeof protagonist === 'object') {
    protagonistId = toEntityId('char', protagonist.id, protagonist.name, 'protagonist')
    protagonistRecord = {
      ...protagonist,
      id: protagonistId,
      type: 'character',
      // The wizard collects a free-text 身份定位 and only ever creates the
      // protagonist, so the prose goes to `identity` and the marker is fixed.
      identity: protagonist.role ?? '',
      role: 'protagonist',
    }
    protagonistContent = characterYaml(protagonistRecord)
  }

  let itemRecord = null
  let itemContent = null
  let itemId = null
  if (starterItem && typeof starterItem === 'object') {
    itemId = toEntityId('item', starterItem.id, starterItem.name, 'starter_item')
    itemRecord = {
      ...starterItem,
      id: itemId,
      type: 'item',
      initial_owner:
        starterItem.initial_owner !== undefined && starterItem.initial_owner !== null
          ? starterItem.initial_owner
          : (protagonistId ?? null),
    }
    itemContent = itemYaml(itemRecord)
  }

  let artRecord = null
  let artContent = null
  let artId = null
  if (starterArt && typeof starterArt === 'object') {
    artId = toEntityId('art', starterArt.id, starterArt.name, 'starter_art')
    artRecord = {
      ...starterArt,
      id: artId,
      type: 'technique',
      practitioners:
        Array.isArray(starterArt.practitioners) && starterArt.practitioners.length > 0
          ? starterArt.practitioners
          : (protagonistId ? [protagonistId] : []),
    }
    artContent = techniqueYaml(artRecord)
  }

  let hookRecord = null
  let hookContent = null
  let hookId = null
  if (grandHook) {
    const rawHook = typeof grandHook === 'string'
      ? { title: grandHook, description: grandHook }
      : grandHook
    hookId = toEntityId('fs', rawHook.id, rawHook.title, 'grand_hook')
    hookRecord = {
      ...rawHook,
      id: hookId,
      declared_not_planted: rawHook.declared_not_planted === false ? false : true,
      category: rawHook.category ?? 'mystery',
      priority: rawHook.priority ?? 'high',
      related_entity_ids: Array.isArray(rawHook.related_entity_ids)
        ? rawHook.related_entity_ids
        : (protagonistId ? [protagonistId, ...(itemId ? [itemId] : [])] : []),
    }
    hookContent = foreshadowingYaml(hookRecord)
  }

  // Pre-write validation gate: any error-level issue aborts with 0 files written
  const pendingValidations = [
    { spec: 'project', content: projectContent },
    { spec: 'book', content: bookContent },
    { spec: 'world', content: worldContent },
    { spec: 'relations', content: relationsContent },
    { spec: 'blueprint', content: blueprintContent },
    { spec: 'chapter', content: seedChapterContent, isChapter: true },
  ]
  if (protagonistRecord) pendingValidations.push({ spec: 'character', content: protagonistContent, id: protagonistId })
  if (itemRecord) pendingValidations.push({ spec: 'item', content: itemContent, id: itemId })
  if (artRecord) pendingValidations.push({ spec: 'technique', content: artContent, id: artId })
  if (hookRecord) pendingValidations.push({ spec: 'foreshadowing', content: hookContent, id: hookId })

  const validationErrors = []
  for (const item of pendingValidations) {
    let data
    if (item.isChapter) {
      const parsed = parseDocumentFrontmatter(item.content)
      if (!parsed.ok) {
        validationErrors.push({ code: 'yaml_parse_error', severity: 'error', message: 'seed chapter frontmatter parse error' })
        continue
      }
      data = parsed.frontmatter
    } else {
      const parsed = parseYaml(item.content)
      if (!parsed.ok) {
        validationErrors.push({ code: 'yaml_parse_error', severity: 'error', message: `${item.spec} parse error` })
        continue
      }
      data = parsed.value
    }
    const issues = validateRecord(item.spec, data)
    for (const issue of issues) {
      if (issue.severity === 'error') validationErrors.push(issue)
    }
    if (item.id && SPECS[item.spec]?.entityPrefix) {
      const idIssues = validateId(item.spec, data, { fileBasename: item.id })
      for (const issue of idIssues) {
        if (issue.severity === 'error') validationErrors.push(issue)
      }
    }
  }

  if (validationErrors.length > 0) {
    const error = new Error(`scaffoldWork: 静态校验未通过，已中止写入：${validationErrors[0].message}`)
    error.code = 'scaffold_invalid'
    error.issues = validationErrors
    throw error
  }

  const created = []
  const skipped = []
  const directories = []

  const ensureDirectory = (relativeDir) => {
    const { absolute } = safeScaffoldPath(workspaceRoot, `${projectPath}/${relativeDir}`)
    if (!io.existsSync(absolute)) {
      io.mkdirSync(absolute, { recursive: true })
      directories.push(`${projectPath}/${relativeDir}`)
    }
  }

  for (const relativeDir of SCAFFOLD_DIRECTORIES) {
    ensureDirectory(relativeDir)
  }

  const writeIfAbsent = (relativePath, content) => {
    const { absolute } = safeScaffoldPath(workspaceRoot, `${projectPath}/${relativePath}`)
    if (io.existsSync(absolute)) {
      // Idempotent — never overwrite, only report.
      skipped.push(`${projectPath}/${relativePath}`)
      return
    }
    io.mkdirSync(dirname(absolute), { recursive: true })
    io.writeFileSync(absolute, content, 'utf8')
    created.push(`${projectPath}/${relativePath}`)
  }

  // The seed chapter's allocation must be recorded, or its id is not
  // protected. Without this, deleting the seed chapter externally and creating a
  // new one re-issues `chapter_001`, because both the live set and the audit log
  // would be empty — the scaffold would hand out the one id it can no longer see.
  writeIfAbsent(
    `${PATHS.historyDir}/chapter-allocations.jsonl`,
    `${JSON.stringify({ id: firstChapterId, event: 'created', ordinal: 1, recorded_at: new Date().toISOString() })}\n`,
  )

  writeIfAbsent(PATHS.project, projectContent)
  writeIfAbsent(PATHS.book, bookContent)
  writeIfAbsent(PATHS.world, worldContent)
  writeIfAbsent(PATHS.relations, relationsContent)
  writeIfAbsent(PATHS.blueprint, blueprintContent)
  writeIfAbsent(PATHS.voiceBindings, voiceBindingsContent)
  writeIfAbsent(PATHS.screenplayPlan, screenplayPlanContent)
  writeIfAbsent(PATHS.productionReadme, productionReadmeContent)
  writeIfAbsent(`${PATHS.historyDir}/README.md`, historyReadmeContent)
  writeIfAbsent(`${PATHS.chaptersDir}/${firstChapterFileName}`, seedChapterContent)

  if (protagonistRecord) {
    writeIfAbsent(`canon/entities/${protagonistId}.yaml`, protagonistContent)
  }
  if (itemRecord) {
    writeIfAbsent(`canon/entities/${itemId}.yaml`, itemContent)
  }
  if (artRecord) {
    writeIfAbsent(`canon/entities/${artId}.yaml`, artContent)
  }
  if (hookRecord) {
    writeIfAbsent(`canon/foreshadowing/${hookId}.yaml`, hookContent)
  }

  return {
    projectPath,
    projectId,
    created,
    skipped,
    directories,
    volumes,
    firstChapter: {
      id: firstChapterId,
      ordinal: 1,
      title: firstChapterTitle,
      volumeId: firstChapterVolumeId,
      path: `${projectPath}/${PATHS.chaptersDir}/${firstChapterFileName}`,
    },
  }
}
