/**
 * Story Data V2 static validator.
 *
 * Two layers:
 *
 *   1. `validateRecord` — a generic walk over the descriptor algebra declared in
 *      `story-schema.mjs`. Because the field set and the walk share one table,
 *      an unregistered field can never be silently dropped: closure is a
 *      property of the data, not of a hand-maintained second list.
 *
 *   2. `validateWork` — cross-file rules that a single record cannot decide:
 *      duplicate ids, entity/alias collisions, `volume_id` references, `ordinal`
 *      continuity, relation vocabulary, and the foreshadowing "has an event or
 *      declares itself unplanted" rule.
 *
 * Severity discipline: `error` may block a write; `warning` and `unknown`
 * require human confirmation; `info` is advisory. In particular an `ordinal`
 * gap is a `warning` (R12), never an `error`, and `unknown` is never folded
 * into `warning`.
 */

import {
  CHAPTER_ID_PATTERN,
  ENUMS,
  ID_PREFIXES,
  ISSUE_CODES,
  ISSUE_SEVERITY,
  LIFECYCLE_ORDER,
  PRESENCE_VERDICT,
  SCHEMA_IDS,
  SCENE_ID_PATTERN,
  SPECS,
  inspectId,
  isEquivalentSchemaId,
} from './story-schema.mjs'

function severityOf(code) {
  return ISSUE_CODES[code]?.severity ?? ISSUE_SEVERITY.error
}

/**
 * Build one issue.
 * @param {string} code - a key of ISSUE_CODES.
 * @param {string} path - dotted path inside the record, '' for the record itself.
 * @param {string} [detail] - extra, human-readable context.
 * @returns {{code: string, severity: string, path: string, message: string}} issue.
 */
function issue(code, path, detail) {
  const base = ISSUE_CODES[code]?.message ?? code
  return {
    code,
    severity: severityOf(code),
    path,
    message: detail ? `${base}：${detail}` : base,
  }
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMissing(value) {
  return value === undefined
}

/**
 * Validate a value against one descriptor.
 * @param {object} descriptor - typed descriptor from the schema table.
 * @param {unknown} value - candidate value.
 * @param {string} path - dotted path, for messages.
 * @param {Array<object>} out - issue accumulator.
 */
function validateDescriptor(descriptor, value, path, out) {
  const { kind } = descriptor

  if (value === null) {
    if (descriptor.nullable === true) return
    out.push(issue('schema_type_mismatch', path, `不允许 null（期望 ${kind}）`))
    return
  }

  switch (kind) {
    case 'string': {
      if (typeof value !== 'string') {
        out.push(issue('schema_type_mismatch', path, `期望字符串，实际 ${typeof value}`))
        return
      }
      if (descriptor.const !== undefined && !isEquivalentSchemaId(value, descriptor.const)) {
        out.push(issue('schema_id_invalid', path, `期望常量 ${descriptor.const}，实际 ${value}`))
        return
      }
      if (descriptor.enum !== undefined && !descriptor.enum.includes(value)) {
        out.push(
          issue('schema_enum_invalid', path, `${value} 不在 ${descriptor.enumName || '封闭词表'} 内（${descriptor.enum.join(' | ')}）`),
        )
      }
      return
    }

    case 'integer': {
      if (!Number.isInteger(value)) {
        out.push(issue('schema_type_mismatch', path, `期望整数，实际 ${typeof value}`))
        return
      }
      if (descriptor.min !== undefined && value < descriptor.min) {
        out.push(issue('schema_type_mismatch', path, `不得小于 ${descriptor.min}`))
      }
      if (descriptor.max !== undefined && value > descriptor.max) {
        out.push(issue('schema_type_mismatch', path, `不得大于 ${descriptor.max}`))
      }
      return
    }

    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        out.push(issue('schema_type_mismatch', path, `期望有限数值，实际 ${typeof value}`))
      }
      return
    }

    case 'scalar': {
      const ok =
        typeof value === 'string' ||
        typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value))
      if (!ok) {
        out.push(issue('schema_type_mismatch', path, `期望标量（字符串、有限数值或布尔值），实际 ${Array.isArray(value) ? 'array' : typeof value}`))
      }
      return
    }

    case 'boolean': {
      if (typeof value !== 'boolean') {
        out.push(issue('schema_type_mismatch', path, `期望布尔值，实际 ${typeof value}`))
      }
      return
    }

    case 'string_or_string_array': {
      if (typeof value === 'string') return
      if (Array.isArray(value) && value.every((item) => typeof item === 'string')) return
      out.push(issue('schema_type_mismatch', path, '期望字符串或字符串数组'))
      return
    }

    case 'array': {
      if (!Array.isArray(value)) {
        out.push(issue('schema_type_mismatch', path, `期望数组，实际 ${typeof value}`))
        return
      }
      value.forEach((item, index) => validateDescriptor(descriptor.items, item, `${path}[${index}]`, out))
      return
    }

    case 'object': {
      if (!isPlainObject(value)) {
        out.push(issue('schema_type_mismatch', path, `期望对象，实际 ${Array.isArray(value) ? 'array' : typeof value}`))
        return
      }
      const declared = descriptor.fields
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(declared, key)) {
          out.push(issue('schema_unknown_field', path ? `${path}.${key}` : key, `未登记字段 ${key}`))
        }
      }
      for (const key of descriptor.required || []) {
        if (isMissing(value[key])) {
          out.push(issue('schema_missing_field', path ? `${path}.${key}` : key, `缺少必填字段 ${key}`))
        }
      }
      for (const [key, child] of Object.entries(declared)) {
        if (!isMissing(value[key])) {
          validateDescriptor(child, value[key], path ? `${path}.${key}` : key, out)
        }
      }
      return
    }

    case 'open_map': {
      // keys are author-owned but values stay type-constrained.
      // A nested object is rejected to keep the structure bounded.
      if (!isPlainObject(value)) {
        out.push(issue('schema_type_mismatch', path, `期望键值映射，实际 ${Array.isArray(value) ? 'array' : typeof value}`))
        return
      }
      for (const [key, child] of Object.entries(value)) {
        validateDescriptor(descriptor.value, child, path ? `${path}.${key}` : key, out)
      }
      return
    }

    default:
      out.push(issue('schema_type_mismatch', path, `未知的 Schema 描述符 ${kind}`))
  }
}

/**
 * Validate one record against its Spec.
 * @param {string} specName - key of SPECS.
 * @param {unknown} value - parsed YAML record.
 * @returns {Array<object>} issues, `error` first.
 */
export function validateRecord(specName, value) {
  const spec = SPECS[specName]
  if (spec === undefined) {
    throw new Error(`unknown spec: ${specName}`)
  }
  const out = []

  if (!isPlainObject(value)) {
    out.push(issue('schema_type_mismatch', '', '记录必须是 YAML 映射'))
    return out
  }

  for (const key of Object.keys(value)) {
    const declared = Object.prototype.hasOwnProperty.call(spec.fields, key)
    const forbidden = spec.forbiddenFields && Object.prototype.hasOwnProperty.call(spec.forbiddenFields, key)
    const warnOnly = spec.warnOnlyFields && Object.prototype.hasOwnProperty.call(spec.warnOnlyFields, key)

    if (forbidden) {
      out.push(issue(spec.forbiddenFields[key], key))
      continue
    }
    if (warnOnly) {
      out.push(issue(spec.warnOnlyFields[key], key))
      continue
    }
    if (!declared) {
      // an unregistered top-level field is an error.
      const code = specName === 'project' && key === 'title' ? 'project_title_forbidden' : 'schema_unknown_field'
      out.push(issue(code, key, `未登记字段 ${key}`))
    }
  }

  for (const key of spec.required) {
    if (isMissing(value[key])) {
      out.push(issue('schema_missing_field', key, `缺少必填字段 ${key}`))
    }
  }

  for (const [key, descriptor] of Object.entries(spec.fields)) {
    if (!isMissing(value[key])) {
      validateDescriptor(descriptor, value[key], key, out)
    }
  }

  return out.sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
}

function severityRank(severity) {
  if (severity === 'error') return 0
  if (severity === 'warning') return 1
  return 2
}

/**
 * The number of own keys a Spec declares. The contract asserts this
 * equals the validator's whitelist length; here they are the same table, and the
 * contract test pins the count so an accidental field addition is visible.
 * @param {string} specName - key of SPECS.
 * @param {boolean} [includeTolerated] - also count warning-only and forbidden fields.
 * @returns {number} key count.
 */
export function specKeyCount(specName, includeTolerated = false) {
  const spec = SPECS[specName]
  if (spec === undefined) {
    throw new Error(`unknown spec: ${specName}`)
  }
  if (!includeTolerated) {
    return Object.keys(spec.fields).length
  }
  return (
    Object.keys(spec.fields).length +
    Object.keys(spec.warnOnlyFields || {}).length +
    Object.keys(spec.forbiddenFields || {}).length
  )
}

/** The whitelist the validator actually accepts for a Spec, plus tolerated keys. */
export function specWhitelist(specName) {
  const spec = SPECS[specName]
  if (spec === undefined) {
    throw new Error(`unknown spec: ${specName}`)
  }
  return {
    accepted: Object.keys(spec.fields),
    required: [...spec.required],
    warnOnly: Object.keys(spec.warnOnlyFields || {}),
    forbidden: Object.keys(spec.forbiddenFields || {}),
  }
}

// ── Cross-record rules ───────────────────────────────────────────────────────

/**
 * Validate one ID and, when the Spec names an entity prefix, that the prefix
 * agrees with the `type` field and the declaring file name.
 * @param {string} specName - SPECS key.
 * @param {object} record - parsed record.
 * @param {object} [options] - extra context.
 * @param {string} [options.fileBasename] - file name without extension, when known.
 * @returns {Array<object>} issues.
 */
export function validateId(specName, record, options = {}) {
  const spec = SPECS[specName]
  const out = []
  if (spec === undefined) throw new Error(`unknown spec: ${specName}`)
  const id = record?.id
  if (typeof id !== 'string' || id.length === 0) return out

  if (spec === SPECS.chapter) {
    if (!CHAPTER_ID_PATTERN.test(id)) out.push(issue('id_body_invalid', 'id', id))
  } else if (spec === SPECS.scene) {
    if (!SCENE_ID_PATTERN.test(id)) out.push(issue('id_body_invalid', 'id', id))
  } else {
    const verdict = inspectId(id)
    if (!verdict.ok) {
      out.push(issue(verdict.code, 'id', id))
    } else if (spec.entityPrefix !== undefined && verdict.prefix !== spec.entityPrefix) {
      out.push(issue('id_prefix_invalid', 'id', `${id} 不属于 ${spec.entityPrefix}_ 命名空间`))
    }
  }

  // the entity ID prefix and the `type` field must agree.
  if (spec.entityPrefix !== undefined && typeof id === 'string') {
    const expectedType = ID_PREFIXES[spec.entityPrefix]?.type
    if (expectedType !== undefined && expectedType !== null && record.type !== expectedType) {
      out.push(issue('id_type_mismatch', 'type', `${id} 的 type 应为 ${expectedType}，实际 ${record.type}`))
    }
  }

  // the file name must equal the id, with no second prefix.
  if (options.fileBasename !== undefined && options.fileBasename !== null) {
    if (options.fileBasename !== id) {
      out.push(
        issue('schema_id_mismatch', 'id', `文件名 ${options.fileBasename} 与 id ${id} 不一致（文件名必须等于 id）`),
      )
    }
  }

  return out
}

/**
 * Decide whether a foreshadowing definition satisfies
 * it must either have at least one lifecycle event or explicitly declare
 * `declared_not_planted: true`.
 * @param {object} definition - a foreshadowing record.
 * @param {boolean} hasEvent - whether any chapter emits an event for this thread.
 * @returns {boolean} true when the definition is legally unplanted.
 */
export function isLegallyUnplanted(definition, hasEvent) {
  if (hasEvent) return true
  return definition?.declared_not_planted === true
}

/**
 * Collect the lifecycle regressions in a per-thread event stream.
 *
 * Only three things are intercepted, exactly as the plan enumerates them:
 *   - a reverse step after `resolve` (and any other backward move);
 *   - `resolve` with no preceding `plant` ("未 plant 凭空 resolve");
 *   - a second `plant` for the same thread.
 *
 * Jumping forward is NOT a warning: `plant -> resolve` is a first-class legal
 * path for an immediate local sub-thread.
 *
 * @param {Array<{action: string, chapter_ordinal?: number}>} events - in chapter order.
 * @returns {Array<{code: string, from: string, to: string, index: number}>} regressions.
 */
export function findLifecycleRegressions(events) {
  const regressions = []
  let highest = -1
  let plantCount = 0

  events.forEach((event, index) => {
    const action = event?.action
    const state = lifecycleStateForAction(action)
    const rank = LIFECYCLE_ORDER.indexOf(state)

    if (rank < 0) {
      if (action !== undefined) {
        regressions.push({ code: 'foreshadowing_action_invalid', from: String(action), to: '', index })
      }
      return
    }

    if (action === 'plant') {
      plantCount += 1
      if (plantCount > 1) {
        regressions.push({ code: 'foreshadowing_regression', from: 'planted', to: 'plant(duplicate)', index })
      }
    }

    // a `resolve` that was never preceded by a `plant` is an error.
    if (action === 'resolve' && plantCount === 0) {
      regressions.push({ code: 'foreshadowing_regression', from: 'none', to: 'resolve', index })
      return
    }

    // the lifecycle may only move forward. This also covers
    // "任何推进事件出现在 resolve 之后".
    if (rank < highest) {
      regressions.push({
        code: 'foreshadowing_regression',
        from: LIFECYCLE_ORDER[highest],
        to: state,
        index,
      })
      return
    }

    highest = rank
  })

  return regressions
}

function lifecycleStateForAction(action) {
  return { plant: 'planted', advance: 'advancing', escalate: 'escalating', trigger: 'triggered', resolve: 'resolved' }[action]
}

/**
 * Judge whether an entity can plausibly be present in a chapter.
 *
 * The inputs are deliberately only the three the plan allows: Canon's static
 * constraints, the chapter's explicit active entities/locations, and the
 * ledger-derived most-recent-known state. Nothing is inferred from prose.
 *
 * Returns `null` when the chapter states an explicit presence and nothing
 * contradicts it — an absent finding, not a fourth verdict.
 *
 * `unknown` is expected to dominate. V2 Canon records an entity's identity and
 * attributes but no location association, so in most cases there is simply
 * nothing to weigh a chapter against. That is the plan's own observation —
 * "在仅有 Canon 与章节事件的输入下，大量在场性判断本就无法确定" — and the reason it
 * forbids folding `unknown` into `warning`: a report that cannot tell a data gap
 * from a real conflict trains its reader to ignore it.
 *
 * @param {object} options - judgement inputs.
 * @param {string} options.entityId - the entity in question.
 * @param {object} [options.chapterProjection] - one ledger chapter projection.
 * @param {object|null} [options.entity] - the Canon entity record, if declared.
 * @param {ReadonlySet<string>} [options.knownEntityIds] - ids Canon declares.
 * @returns {{verdict: string, reason: string}|null} the judgement, or null when consistent.
 */
export function judgePresence({ entityId, chapterProjection, entity = null, knownEntityIds = null }) {
  if (typeof entityId !== 'string' || entityId.length === 0) {
    return { verdict: PRESENCE_VERDICT.unknown, reason: '缺少实体 ID，无法判定' }
  }

  const events = chapterProjection?.story_events ?? {}
  const active = new Set([
    ...(Array.isArray(events.entities_active) ? events.entities_active : []),
    ...(Array.isArray(events.locations_active) ? events.locations_active : []),
  ])

  // An explicit presence claim is consistent with itself: no finding.
  if (active.has(entityId)) return null

  const declared = entity !== null && entity !== undefined
    ? true
    : (knownEntityIds === null ? false : knownEntityIds.has(entityId))

  if (!declared) {
    // Nothing in Canon describes this entity, so no presence claim is checkable.
    return { verdict: PRESENCE_VERDICT.unknown, reason: `Canon 未声明 ${entityId}，无法判定在场性` }
  }

  const hasLocationContext = Array.isArray(events.locations_active) && events.locations_active.length > 0
  if (!hasLocationContext) {
    // The chapter records neither this entity nor any location, so there is no
    // evidence either way. Reporting `warning` here would be an invented conflict.
    return { verdict: PRESENCE_VERDICT.unknown, reason: '本章既未声明该实体在场，也未给出地点上下文' }
  }

  // A chapter that names locations but omits a Canon-declared entity is the one
  // case where the most-recent-known state and the chapter can be contrasted.
  return {
    verdict: PRESENCE_VERDICT.warning,
    reason: `本章声明了地点 ${events.locations_active.join('、')} 但未声明 ${entityId}，与最近已知状态不一致，需人工确认`,
  }
}

/**
 * Detect duplicate ids across one work./**
 * Detect duplicate ids across one work.
 * @param {Array<{spec: string, record: object}>} records - every indexed record.
 * @returns {Array<object>} issues.
 */
export function findDuplicateIds(records) {
  const seen = new Map()
  const out = []
  for (const { record } of records) {
    const id = record?.id
    if (typeof id !== 'string' || id.length === 0) continue
    if (seen.has(id)) {
      out.push(issue('schema_duplicate_id', 'id', id))
    } else {
      seen.set(id, true)
    }
  }
  return out
}

/**
 * Find `ordinal` duplicates (`error`) and gaps (`warning`) (R12).
 * @param {Array<{id: string, ordinal: number}>} chapters - chapters of one work.
 * @returns {Array<object>} issues.
 */
export function findOrdinalIssues(chapters) {
  const out = []
  const ordinals = chapters
    .map((chapter) => chapter?.ordinal)
    .filter((value) => Number.isInteger(value))
    .sort((a, b) => a - b)

  const counts = new Map()
  for (const ordinal of ordinals) {
    counts.set(ordinal, (counts.get(ordinal) ?? 0) + 1)
  }
  for (const [ordinal, count] of counts) {
    if (count > 1) out.push(issue('ordinal_duplicate', 'ordinal', `${ordinal} 出现 ${count} 次`))
  }

  const unique = [...counts.keys()]
  for (let index = 1; index < unique.length; index += 1) {
    const previous = unique[index - 1]
    const current = unique[index]
    if (current !== previous + 1) {
      out.push(issue('ordinal_gap', 'ordinal', `${previous} 与 ${current} 之间缺少 ${current - previous - 1} 个序号`))
    }
  }
  if (unique.length > 0 && unique[0] !== 1) {
    out.push(issue('ordinal_gap', 'ordinal', `首个 ordinal 是 ${unique[0]}，不是 1`))
  }

  return out
}

/**
 * The compact (紧缩) repair requires: renumber `ordinal` to a
 * contiguous `1..N` following the current ordinal order. Only `ordinal` moves —
 * `id` and the file name are untouched.
 * @param {Array<{id: string, ordinal: number}>} chapters - chapters of one work.
 * @returns {Array<{id: string, from: number, to: number}>} the renumbering plan.
 */
export function planOrdinalCompaction(chapters) {
  const ordered = [...chapters]
    .filter((chapter) => chapter && typeof chapter.id === 'string')
    .sort((a, b) => (a.ordinal ?? Number.MAX_SAFE_INTEGER) - (b.ordinal ?? Number.MAX_SAFE_INTEGER))

  return ordered.map((chapter, index) => ({
    id: chapter.id,
    from: chapter.ordinal,
    to: index + 1,
  }))
}

/**
 * Check every `volume_id` reference against the declared blueprint volumes.
 * @param {Array<{id: string, volume_id?: string|null}>} chapters - chapters.
 * @param {Array<{id: string}>} volumes - declared volumes.
 * @returns {Array<object>} issues.
 */
export function findVolumeReferenceIssues(chapters, volumes) {
  const known = new Set(volumes.map((volume) => volume?.id).filter((id) => typeof id === 'string'))
  const out = []
  for (const chapter of chapters) {
    const volumeId = chapter?.volume_id
    if (volumeId === null || volumeId === undefined) continue
    if (!known.has(volumeId)) {
      out.push(issue('chapter_volume_unknown', 'volume_id', `${chapter.id} 引用未声明的卷 ${volumeId}`))
    }
  }
  return out
}

/**
 * Report volumes whose declared status no longer matches their contents.
 *
 * defines `active` as a volume with chapters and `planned` as an
 * outline that holds none. A `planned` volume that has acquired chapters
 * contradicts its own declaration, and the author needs to know so they can
 * promote it — the canvas deliberately still renders its chapters rather than
 * hiding real work behind a status label.
 *
 * @param {Array<{id: string, status?: string, title?: string}>} volumes - blueprint volumes.
 * @param {Array<{id: string, volume_id?: string|null}>} chapters - chapters.
 * @returns {Array<object>} issues.
 */
export function findVolumeStatusIssues(volumes, chapters) {
  const counts = new Map()
  for (const chapter of chapters) {
    const volumeId = chapter?.volume_id
    if (typeof volumeId !== 'string' || volumeId.length === 0) continue
    counts.set(volumeId, (counts.get(volumeId) ?? 0) + 1)
  }

  const out = []
  for (const volume of volumes) {
    if (volume?.status !== 'planned') continue
    const held = counts.get(volume.id) ?? 0
    if (held > 0) {
      out.push(
        issue('volume_status_mismatch', 'volumes[].status', `${volume.id}（${volume.title ?? ''}）已持有 ${held} 章`),
      )
    }
  }
  return out
}

/**
 * Group entity/alias strings by the IDs that claim them and report collisions.
 * a collision is a `warning` asking for human disambiguation — the
 * two objects are kept, never merged automatically.
 * @param {Array<{id: string, name?: string, aliases?: string[]}>} entities - entity records.
 * @returns {Array<object>} issues.
 */
export function findAliasCollisions(entities) {
  const owners = new Map()
  const claim = (label, id) => {
    if (typeof label !== 'string' || label.length === 0) return
    if (!owners.has(label)) owners.set(label, new Set())
    owners.get(label).add(id)
  }
  for (const entity of entities) {
    claim(entity?.name, entity?.id)
    for (const alias of entity?.aliases || []) claim(alias, entity?.id)
  }

  const out = []
  for (const [label, ids] of owners) {
    if (ids.size > 1) {
      out.push(issue('alias_collision', 'name', `${label} 同时指向 ${[...ids].join(', ')}`))
    }
  }
  return out
}

export { ISSUE_CODES, ISSUE_SEVERITY, PRESENCE_VERDICT } from './story-schema.mjs'
export { SCHEMA_IDS }
