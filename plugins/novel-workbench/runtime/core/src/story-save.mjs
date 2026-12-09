/**
 * Story Data V2 save preparation.
 *
 * The Focus Drawer submits **plain JSON** and the Host composes the file. Two
 * shapes, per
 *
 *   chapter  -> `{ path, frontmatterData, body, baseVersion }`
 *   yaml     -> `{ path, data, baseVersion }`
 *
 * The Client never serialises YAML (it has no parser by design), and the body is
 * never re-serialised: it is split off before the YAML work and concatenated back
 * verbatim, so prose stays byte-exact.
 *
 * This module decides what a save *should* contain; it does not write anything.
 * Its output is a batch entry for `story-batch-write.mjs`, so a save inherits the
 * existing preview / typed-token / backup / CAS / stop-on-failure semantics
 * rather than inventing a second write path.
 *
 * Three Host-side rules are enforced here because the Client cannot be trusted
 * with them, and states each as an invariant:
 *
 * - **`word_count` is recomputed and never accepted**. A
 *     Client-submitted value is ignored outright.
 * - **`id` is immutable**. A save that would change a chapter's
 *     id is refused, because every `adapted_from` reference and every persisted
 *     canvas coordinate is keyed by it.
 * - **a YAML syntax error blocks the write and preserves the file**. The
 *     error carries the file line number so the UI can point at it
 *     instead of silently emptying a manuscript.
 */

import { countTextWords } from './word-count.mjs'
import { composeChapterFile, composeYamlFile, parseDocumentFrontmatter, parseYaml } from './story-yaml.mjs'
import { validateRecord, validateId } from './story-validate.mjs'
import { ENTITY_SPEC_BY_PREFIX, SCHEMA_IDS, SPECS, normalizeSchemaId } from './story-schema.mjs'

/**
 * What a save targets.
 *
 * `scene` exists because a screenplay scene is Frontmatter plus prose, exactly
 * like a chapter, but validated against the Scene Spec. Without it a scene editor
 * would have to compose the YAML itself, which forbids.
 *
 * `event` is the third such document: the prose of one outline event, validated
 * against the Event Spec. It is the writing entry point — a chapter is what the
 * prose is sliced into afterwards.
 */
export const SAVE_KIND = { chapter: 'chapter', scene: 'scene', event: 'event', yaml: 'yaml' }

/** Specs whose document is Frontmatter plus a Markdown body. */
const DOCUMENT_SPECS = {
  [SAVE_KIND.chapter]: { spec: 'chapter', recomputeWordCount: true },
  [SAVE_KIND.scene]: { spec: 'scene', recomputeWordCount: false },
  [SAVE_KIND.event]: { spec: 'event', recomputeWordCount: true },
}

/**
 * `01_novel/events/<unit_id>/<ordinal>.md`.
 *
 * The directory names the unit and the file name is the ordinal, so the path is a
 * second copy of two record fields. It is checked rather than derived because
 * nothing downstream re-derives one from the other: a mismatch would file the
 * prose under a unit it does not belong to, with no validator positioned to see
 * it. The ordinal is zero-padded to at least three digits for a readable sort.
 */
const EVENT_PATH_PATTERN = /(?:^|\/)01_novel\/events\/(unit_[A-Za-z0-9_]+)\/(\d{3,})\.md$/

/** Spec id to validate a `canon/**` settings file against, by path. */
const YAML_SPEC_BY_SUFFIX = [
  ['canon/book.yaml', 'book'],
  ['canon/world.yaml', 'world'],
  ['canon/relations.yaml', 'relations'],
  ['01_novel/outlines/blueprint.yaml', 'blueprint'],
  ['01_novel/outlines/outline.yaml', 'outline'],
]

/**
 * Match `project.yaml`, which sits at the work root rather than under `canon/`.
 *
 * A plain suffix entry would be wrong here: `endsWith('project.yaml')` also claims
 * `works/w/nested/project.yaml` and `works/w/my_project.yaml`. The Project Spec is
 * exactly `works/<work_slug>/project.yaml`, so the work segment is anchored.
 */
const PROJECT_YAML_PATH = /^works\/[^/]+\/project\.ya?ml$/

/**
 * Pick the Spec for a workspace YAML file from its path.
 *
 * `yaml` and `yml` are the same document: the catalogue lists both
 * extensions, so both must resolve to the Spec. Resolving one and not the other
 * would let a `.yml` save reach `validateRecord` with no Spec at all.
 *
 * Entity and foreshadowing files are matched by their ID prefix, because they are
 * one-file-per-record and the file name *is* the id. `project.yaml`
 * is anchored to the work root; the rest are matched by suffix.
 *
 * @param {string} path - workspace-relative path.
 * @returns {string|null} a SPECS key, or null when the path carries no Spec.
 */
export function yamlSpecForPath(path) {
  const normalized = String(path ?? '').replaceAll('\\', '/')
  if (PROJECT_YAML_PATH.test(normalized)) return 'project'
  const withoutExtension = normalized.replace(/\.ya?ml$/, '.yaml')
  for (const [suffix, spec] of YAML_SPEC_BY_SUFFIX) {
    if (withoutExtension.endsWith(suffix)) return spec
  }
  const entityMatch = normalized.match(/canon\/entities\/([a-z0-9]+)_[^/]+\.ya?ml$/)
  if (entityMatch) {
    const prefix = entityMatch[1]
    if (ENTITY_SPEC_BY_PREFIX[prefix]) return ENTITY_SPEC_BY_PREFIX[prefix]
  }
  if (/canon\/foreshadowing\/fs_[^/]+\.ya?ml$/.test(normalized)) return 'foreshadowing'
  return null
}

function fail(code, message, extra = {}) {
  return { ok: false, code, message, errors: [], ...extra }
}

/**
 * Prepare one chapter save.
 *
 * @param {object} options - save inputs.
 * @param {string} options.path - workspace-relative chapter path.
 * @param {object} options.frontmatterData - the complete desired frontmatter.
 * @param {string} options.body - the desired body, verbatim.
 * @param {string} options.baseVersion - the version the Client last read.
 * @param {string} [options.existingContent] - current file content, when it exists.
 * @param {string} [options.existingVersion] - current file version, when it exists.
 * @returns {{ok: boolean, write?: object, code?: string, message?: string, errors?: Array<object>, warnings?: Array<object>}} the result.
 */
export function prepareChapterSave(options) {
  return prepareDocumentSave({ ...options, kind: SAVE_KIND.chapter })
}

/**
 * Prepare one screenplay-scene save.
 *
 * A scene is Frontmatter plus prose validated against the Scene Spec
 * (`adapted_from` is what the scene owns, per). It is a separate
 * entry point from a chapter because the two Specs differ — a scene carries no
 * `word_count`, no `summary_status` and no `story_events` — and because keeping
 * them apart stops either Spec's fields from being silently accepted for the
 * other.
 *
 * @param {object} options - the same shape as {@link prepareChapterSave}.
 * @returns {{ok: boolean, write?: object, code?: string, message?: string, errors?: Array<object>, warnings?: Array<object>}} the result.
 */
export function prepareSceneSave(options) {
  return prepareDocumentSave({ ...options, kind: SAVE_KIND.scene })
}

/**
 * Prepare one outline-event save.
 *
 * The event's prose is the writing entry point; a unit's prose is the
 * concatenation of its events' prose, so nothing here writes a unit file.
 *
 * @param {object} options - the same shape as {@link prepareChapterSave}.
 * @returns {{ok: boolean, write?: object, code?: string, message?: string, errors?: Array<object>, warnings?: Array<object>}} the result.
 */
export function prepareEventSave(options) {
  return prepareDocumentSave({ ...options, kind: SAVE_KIND.event })
}

/**
 * Compose a Frontmatter-plus-body document save and validate it against its Spec.
 *
 * @param {object} options - save inputs, plus `kind`.
 * @returns {{ok: boolean, write?: object, code?: string, message?: string, errors?: Array<object>, warnings?: Array<object>}} the result.
 */
function prepareDocumentSave({
  kind = SAVE_KIND.chapter,
  path,
  frontmatterData,
  body,
  baseVersion,
  existingContent = null,
  existingVersion = null,
}) {
  const target = DOCUMENT_SPECS[kind]
  if (target === undefined) return fail('invalid_kind', `未知的保存类型：${kind}`)
  const { spec, recomputeWordCount } = target

  if (typeof path !== 'string' || path.length === 0) return fail('invalid_path', '缺少文件路径')
  if (typeof body !== 'string') return fail('invalid_body', '正文必须是字符串')
  if (frontmatterData === null || typeof frontmatterData !== 'object' || Array.isArray(frontmatterData)) {
    return fail('invalid_frontmatter', 'Frontmatter 必须是对象')
  }

  // An event file's path repeats two of its own fields. A path that disagrees with
  // the record would file the prose under the wrong unit or ordinal, so it is
  // refused here rather than trusted.
  if (kind === SAVE_KIND.event) {
    const match = EVENT_PATH_PATTERN.exec(String(path).replaceAll('\\', '/'))
    if (match === null) {
      return fail('invalid_path', `事件正文路径必须是 01_novel/events/<单元 id>/<序号>.md：${path}`)
    }
    if (frontmatterData.unit_id !== match[1]) {
      return fail('invalid_path', `路径中的单元 ${match[1]} 与 unit_id ${frontmatterData.unit_id} 不一致`)
    }
    if (Number(frontmatterData.ordinal) !== Number(match[2])) {
      return fail('invalid_path', `文件名 ${match[2]} 与 ordinal ${frontmatterData.ordinal} 不一致`)
    }
  }

  const isNew = existingContent === null || existingContent === undefined

  if (!isNew) {
    const existing = parseDocumentFrontmatter(existingContent)
    if (!existing.ok) {
      // never overwrite a document whose YAML cannot be parsed.
      return fail('yaml_parse_error', '现有 Frontmatter 无法解析，已保留原文件', {
        errors: existing.errors,
      })
    }
    const currentId = existing.frontmatter?.id
    if (typeof currentId === 'string' && typeof frontmatterData.id === 'string' && frontmatterData.id !== currentId) {
      // `id` is opaque and immutable.
      // The code names the Spec so a caller can tell which document kind it must
      // re-read rather than retrying blindly.
      return fail(
        `${spec}_id_immutable`,
        `${spec} 的 id 不可修改（${currentId} → ${frontmatterData.id}）`,
      )
    }
  }

  // the Host owns the value; a Client-submitted one is discarded.
  const desired = recomputeWordCount
    ? { ...frontmatterData, word_count: countTextWords(body) }
    : { ...frontmatterData }
  if (typeof desired.schema === 'string') desired.schema = normalizeSchemaId(desired.schema)

  const issues = validateRecord(spec, desired)
  const blocking = issues.filter((issue) => issue.severity === 'error')
  if (blocking.length > 0) {
    return fail('schema_invalid', `未通过 ${spec} Spec 校验：${blocking[0].message}`, {
      errors: blocking,
    })
  }
  const idIssues = validateId(spec, desired).filter((issue) => issue.severity === 'error')
  if (idIssues.length > 0) {
    return fail('schema_invalid', idIssues[0].message, { errors: idIssues })
  }

  const composed = composeChapterFile({
    content: isNew ? '' : existingContent,
    frontmatterData: desired,
    body,
    hasExistingFile: !isNew,
  })
  if (!composed.ok) {
    return fail('yaml_parse_error', 'Frontmatter 无法写入，已保留原文件', { errors: composed.errors })
  }

  return {
    ok: true,
    write: {
      path,
      content: composed.content,
      baseVersion: isNew ? null : (baseVersion ?? existingVersion ?? null),
    },
    warnings: issues.filter((issue) => issue.severity !== 'error'),
    ...(recomputeWordCount ? { word_count: desired.word_count } : {}),
  }
}

/**
 * Prepare one `canon/**` settings save.
 *
 * @param {object} options - save inputs.
 * @param {string} options.path - workspace-relative path.
 * @param {object} options.data - the complete desired top-level mapping.
 * @param {string} [options.baseVersion] - the version the Client last read.
 * @param {string} [options.existingContent] - current file content, when it exists.
 * @param {string} [options.existingVersion] - current file version, when it exists.
 * @returns {{ok: boolean, write?: object, code?: string, message?: string, errors?: Array<object>, warnings?: Array<object>}} the result.
 */
export function prepareYamlSave({
  path,
  data,
  baseVersion,
  existingContent = null,
  existingVersion = null,
}) {
  if (typeof path !== 'string' || path.length === 0) return fail('invalid_path', '缺少文件路径')
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return fail('invalid_data', '设定文件内容必须是对象')
  }
  const isNew = existingContent === null || existingContent === undefined
  let existingData = null

  if (!isNew) {
    const parsed = parseYaml(existingContent)
    if (!parsed.ok) {
      return fail('yaml_parse_error', '现有 YAML 无法解析，已保留原文件', { errors: parsed.errors })
    }
    existingData = parsed.value ?? null
  }

  const specName = yamlSpecForPath(path)
  const desiredData = specName !== null && typeof data.schema === 'string'
    ? { ...data, schema: normalizeSchemaId(data.schema) }
    : data
  let warnings = []
  if (specName !== null) {
    // `project_id` is the work's stable identity and is immutable
    // once created. It is not a Spec field constraint (the type is just a string),
    // so it is enforced here by comparing against the file already on disk.
    if (specName === 'project' && existingData !== null) {
      const currentId = existingData.project_id
      if (typeof currentId === 'string' && typeof data.project_id === 'string' && data.project_id !== currentId) {
        return fail(
          'project_id_immutable',
          `project.yaml 的 project_id 不可修改（${currentId} → ${data.project_id}）`,
        )
      }
    }

    const issues = validateRecord(specName, desiredData)
    const blocking = issues.filter((issue) => issue.severity === 'error')
    if (blocking.length > 0) {
      return fail('schema_invalid', `${specName} 未通过 Spec 校验：${blocking[0].message}`, { errors: blocking })
    }
    warnings = issues.filter((issue) => issue.severity !== 'error')

    // the file name must equal the record id, with no second prefix.
    if (Boolean(SPECS[specName]?.entityPrefix)) {
      const stem = path.slice(path.lastIndexOf('/') + 1).replace(/\.ya?ml$/, '')
      const idIssues = validateId(specName, desiredData, { fileBasename: stem }).filter((issue) => issue.severity === 'error')
      if (idIssues.length > 0) {
        return fail('schema_invalid', idIssues[0].message, { errors: idIssues })
      }
    }
  }

  const composed = composeYamlFile({
    content: isNew ? '' : existingContent,
    data: desiredData,
    hasExistingFile: !isNew,
  })
  if (!composed.ok) {
    return fail('yaml_parse_error', 'YAML 无法写入，已保留原文件', { errors: composed.errors })
  }

  return {
    ok: true,
    write: {
      path,
      content: composed.content,
      baseVersion: isNew ? null : (baseVersion ?? existingVersion ?? null),
    },
    warnings,
  }
}

/**
 * Prepare a mixed batch of saves into entries `previewBatch`/`applyBatch` accept.
 *
 * Every file is prepared independently; the caller decides whether a single
 * failure should abort the batch. The returned `rejected` list is what makes that
 * decision visible rather than silent.
 *
 * @param {object} options - batch inputs.
 * @param {Array<object>} options.files - `{ path, kind, ... }` entries, each also
 *   carrying `existingContent` and `existingVersion` when the file already exists.
 * @returns {{writes: Array<object>, rejected: Array<object>, warnings: Array<object>}} the result.
 */
export function prepareSaveBatch({ files = [] }) {
  const writes = []
  const rejected = []
  const warnings = []

  for (const file of files) {
    const kind = file?.kind ?? SAVE_KIND.chapter
    const result = kind === SAVE_KIND.yaml
      ? prepareYamlSave(file)
      : (kind === SAVE_KIND.scene
        ? prepareSceneSave(file)
        : (kind === SAVE_KIND.event ? prepareEventSave(file) : prepareChapterSave(file)))
    if (result.ok) {
      writes.push(result.write)
      for (const warning of result.warnings ?? []) {
        warnings.push({ path: file.path, ...warning })
      }
    } else {
      rejected.push({ path: file?.path ?? null, code: result.code, message: result.message, errors: result.errors ?? [] })
    }
  }

  return { writes, rejected, warnings }
}

export { SCHEMA_IDS, SPECS }
