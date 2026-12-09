/**
 * Story Data V2 schema contract.
 *
 * This module is the single source of truth for:
 *   - the closed top-level field set of every Spec;
 *   - the closed value vocabularies (enums) the plan fixes;
 * - the ID namespace contract;
 * - the canonical on-disk paths, replacing the retired "probe the
 *     first Markdown fence that contains `content`" Bible discovery.
 *
 * Nothing downstream may re-declare a field list or an enum: the validator, the
 * writer, the ledger and the scaffold all consume these tables so a field can
 * never be silently dropped or invented in one place only.
 * item 7 turns that into a hard assertion — "the number of own keys a Spec
 * declares equals the length of the static validator's whitelist" — which holds
 * by construction here because there is only one table.
 */

// ── Schema identifiers ───────────────────────────────────────────────────────
// every Spec uses the string-constant form, never a bare number.

export const SCHEMA_IDS = {
  project: 'novel.project.v2',
  book: 'novel.book.v2',
  world: 'novel.world.v2',
  character: 'novel.entity.character.v2',
  faction: 'novel.entity.faction.v2',
  location: 'novel.entity.location.v2',
  item: 'novel.entity.item.v2',
  technique: 'novel.entity.technique.v2',
  relations: 'novel.relations.v2',
  foreshadowing: 'novel.foreshadowing.v2',
  blueprint: 'novel.blueprint.v2',
  outline: 'novel.outline.v2',
  chapter: 'novel.chapter.v2',
  scene: 'novel.screenplay-scene.v2',
  event: 'novel.outline-event.v2',
}

// ── Historical schema compatibility ─────────────────────────────────────────
// The first generation of this workspace wrote `dsh-novel.<rest>` into every
// frontmatter. Those files are still the source of truth for existing works, so
// every reader normalizes the old prefix to `novel.` before comparing or
// indexing. Writers only ever emit the `novel.*` form: this is deliberately
// read-compatible and write-canonical, never the reverse.
const LEGACY_SCHEMA_PREFIX = 'dsh-novel.'
export const SCHEMA_PREFIX = 'novel.'

/**
 * Normalize a schema id for comparison.
 * @param {unknown} value - schema id read from a document or derived file.
 * @returns {string} the canonical `novel.*` id, or the value unchanged.
 */
export function normalizeSchemaId(value) {
  if (typeof value !== 'string') return value
  return value.startsWith(LEGACY_SCHEMA_PREFIX)
    ? `${SCHEMA_PREFIX}${value.slice(LEGACY_SCHEMA_PREFIX.length)}`
    : value
}

/**
 * Whether an actual schema id is equivalent to the expected canonical id.
 * @param {unknown} actual - value read from the document.
 * @param {string} expected - canonical `novel.*` id.
 * @returns {boolean} true when the ids are equal after normalization.
 */
export function isEquivalentSchemaId(actual, expected) {
  return normalizeSchemaId(actual) === normalizeSchemaId(expected)
}

// ── Issue codes ──────────────────────────────────────────────────────────────
// Three severities only. The contract fixes the reading: `error` may block a write,
// `warning` and `unknown` must be confirmed by a human, `info` is advisory.
// `unknown` is deliberately NOT folded into `warning`.

export const ISSUE_SEVERITY = { error: 'error', warning: 'warning', info: 'info' }

/**
 * The three-way verdict of a spatial-temporal judgement — a different
 * axis from the lint severities above.
 *
 * Canon's static `character -> faction -> location` relations cannot prove that
 * a character is physically present in a chapter. A presence judgement therefore
 * has three honest outcomes, and the plan is explicit that `unknown` is the
 * normal case and must never be folded into `warning`: folding it would report
 * a data gap as a suspected conflict and push a human to "fix" a non-problem.
 *
 * Only `error` may block an automatic write.
 */
export const PRESENCE_VERDICT = { error: 'error', warning: 'warning', unknown: 'unknown' }

export const ISSUE_CODES = {
  // YAML / structure
  yaml_parse_error: { severity: 'error', message: 'YAML 语法错误，已保留原始文本' },
  schema_id_invalid: { severity: 'error', message: 'schema 标识缺失或不是本 Spec 的字符串常量' },
  schema_unknown_field: { severity: 'error', message: '出现未登记的字段（Schema 顶层字段封闭）' },
  schema_missing_field: { severity: 'error', message: '缺少必填字段' },
  schema_type_mismatch: { severity: 'error', message: '字段类型不符合 Spec' },
  schema_enum_invalid: { severity: 'error', message: '取值不在封闭词表内' },
  schema_id_mismatch: { severity: 'error', message: '文件内 id 字段与文件名不一致' },
  schema_duplicate_id: { severity: 'error', message: '同一作品内 id 重复' },
  // ID namespace
  id_prefix_invalid: { severity: 'error', message: 'ID 前缀不在封闭命名空间内' },
  id_body_invalid: { severity: 'error', message: 'ID 主体只允许小写 ASCII 字母、数字与下划线' },
  id_colon_forbidden: { severity: 'error', message: 'ID 禁止含冒号（跨平台路径歧义）' },
  id_hash_suffix_forbidden: { severity: 'error', message: '伏笔 ID 禁止机器哈希派生命名' },
  id_type_mismatch: { severity: 'error', message: 'ID 前缀与实体 type 不一致' },
  // Chapters
  ordinal_duplicate: { severity: 'error', message: 'ordinal 重复，无法判定阅读顺序' },
  ordinal_gap: { severity: 'warning', message: 'ordinal 不连续，可用序号紧缩修复' },
  chapter_order_deprecated: { severity: 'warning', message: 'order 字段已废弃，请改用 ordinal' },
  chapter_state_delta_forbidden: { severity: 'error', message: '旧 state_delta 字段不得出现在 V2 中' },
  chapter_volume_unknown: { severity: 'error', message: 'volume_id 未在 blueprint.yaml 中声明' },
  unit_volume_unknown: { severity: 'error', message: '单元的 volume_id 未在 blueprint.yaml 中声明' },
  // makes `active` require a non-empty chapter set and lets
  // `planned` hold none. A planned volume that has acquired chapters is therefore
  // a contradiction: the declared status no longer describes the work. It is a
  // warning rather than an error because the work is still perfectly readable and
  // savable — the author simply has to promote the volume.
  volume_status_mismatch: { severity: 'warning', message: 'planned 卷已获得章节，应提升为 active' },
  chapter_id_reused: { severity: 'error', message: '新建章节复用了已删除章节的 id' },
  // Canon
  alias_collision: { severity: 'warning', message: 'name 或 alias 映射到多个实体，请人工消歧' },
  voice_id_forbidden: { severity: 'error', message: '实体文件不得出现 voice_id（唯一源是 bindings.yaml）' },
  relation_type_invalid: { severity: 'error', message: '关系类型不在封闭词表内' },
  reference_unregistered: { severity: 'warning', message: '引用的 ID 未在 Canon 声明，请补全' },
  foreshadowing_thread_unknown: { severity: 'error', message: 'thread_id 未命中 canon/foreshadowing/ 定义' },
  foreshadowing_action_invalid: { severity: 'error', message: 'foreshadowing.action 不在 5 阶枚举内' },
  foreshadowing_unplanted_undeclared: {
    severity: 'error',
    message: '伏笔既无事件也未声明 declared_not_planted',
  },
  foreshadowing_regression: { severity: 'error', message: '伏笔生命周期只能单向前进' },
  // A state change has no `canon/` file, so the index is the only place its id is
  // ever checked against anything.
  state_change_duplicate: { severity: 'error', message: '同一份文档内的状态变化 id 重复' },
  state_slot_arithmetic_mismatch: { severity: 'error', message: '状态槽位数值转移与前值加减不符' },
  // Project
  project_legacy_slug: { severity: 'warning', message: 'legacy_slug 无消费方，建议移除' },
  project_title_forbidden: { severity: 'error', message: 'project.yaml 不得含 title（书名唯一源是 canon/book.yaml）' },
  // Ledger / completeness
  field_needs_completion: { severity: 'info', message: '字段待补充' },
  chapter_summary_empty: { severity: 'info', message: '本章尚无摘要' },
  unknown_verdict: { severity: 'info', message: '现有数据不足，无法判定' },
}

// ── ID namespace ─────────────────────────────────────

/** Closed ID prefix set. Anything else is `id_prefix_invalid`. */
export const ID_PREFIXES = {
  char: { kind: 'entity', type: 'character' },
  faction: { kind: 'entity', type: 'faction' },
  loc: { kind: 'entity', type: 'location' },
  item: { kind: 'entity', type: 'item' },
  art: { kind: 'entity', type: 'technique' },
  fs: { kind: 'foreshadowing', type: null },
  rel: { kind: 'relation', type: null },
  // A state change is declared by the document that records it, never by `canon/`:
  // the id exists so a prose marker can address one statement out of
  // `story_events.state_changes`, and for nothing else.
  state: { kind: 'state_change', type: null },
  rule: { kind: 'world_rule', type: null },
  vol: { kind: 'volume', type: null },
  unit: { kind: 'unit', type: null },
}

/** Chapter ids share the `chapter_` prefix but are opaque and immutable. */
export const CHAPTER_ID_PREFIX = 'chapter'
export const CHAPTER_ID_PATTERN = /^chapter_[A-Za-z0-9_]+$/
export const SCENE_ID_PREFIX = 'scene'
export const SCENE_ID_PATTERN = /^scene_[A-Za-z0-9_]+$/

/**
 * Validate an ID against the closed namespace.
 * @param {string} id - candidate ID.
 * @returns {{ok: boolean, code?: string, prefix?: string, body?: string, kind?: string, type?: string|null}} verdict.
 */
export function inspectId(id) {
  if (typeof id !== 'string' || id.length === 0) {
    return { ok: false, code: 'id_prefix_invalid' }
  }
  if (id.includes(':')) {
    return { ok: false, code: 'id_colon_forbidden' }
  }
  if (id.startsWith(`${CHAPTER_ID_PREFIX}_`)) {
    if (!CHAPTER_ID_PATTERN.test(id)) {
      return { ok: false, code: 'id_body_invalid' }
    }
    return { ok: true, prefix: CHAPTER_ID_PREFIX, body: id.slice(CHAPTER_ID_PREFIX.length + 1), kind: 'chapter', type: null }
  }
  if (id.startsWith(`${SCENE_ID_PREFIX}_`)) {
    if (!SCENE_ID_PATTERN.test(id)) {
      return { ok: false, code: 'id_body_invalid' }
    }
    return { ok: true, prefix: SCENE_ID_PREFIX, body: id.slice(SCENE_ID_PREFIX.length + 1), kind: 'scene', type: null }
  }
  const separator = id.indexOf('_')
  if (separator <= 0) {
    return { ok: false, code: 'id_prefix_invalid' }
  }
  const prefix = id.slice(0, separator)
  const body = id.slice(separator + 1)
  const entry = ID_PREFIXES[prefix]
  if (entry === undefined) {
    return { ok: false, code: 'id_prefix_invalid' }
  }
  // Body: lowercase ASCII letters, digits and underscores only.
  if (!/^[a-z0-9_]+$/.test(body)) {
    return { ok: false, code: 'id_body_invalid' }
  }
  // forbids stacking a second layer of the same prefix: the file is
  // already `canon/entities/<id>.yaml` with `<id>` carrying the prefix, so an id
  // such as `char_char_lu` would mean the prefix is written twice.
  if (body.startsWith(`${prefix}_`)) {
    return { ok: false, code: 'id_prefix_invalid' }
  }
  return { ok: true, prefix, body, kind: entry.kind, type: entry.type }
}

// ── Closed value vocabularies ────────────────────────────────────────────────

export const ENUMS = {
  /** */
  current_stage: ['01_novel', '02_screenplay', '03_production'],
  video_orientation: ['landscape', 'portrait'],
  /** — `empty` is the new-chapter state that R12 added to break the
   *  create/Schema deadlock. */
  summary_status: ['empty', 'generated', 'reviewed'],
  /** Character prominence — how much of the book the character carries. The wizard's
   *  free-text 身份定位 lives in `identity`; this closed set is the machine-readable
   *  marker the overview counts.
   *
   *  Prominence is its own axis, and it is the only character axis stored here. Where a
   *  character stands relative to the protagonist (盟友 / 中立 / 对立) is derived from
   *  `canon/relations.yaml` at render time, never stored: a stored stance drifts the
   *  moment a relation changes. A main antagonist who carries the second-heaviest
   *  share of a work is a 重要配角; a protagonist's parent is a 次要角色. Ranking
   *  needs one comparable scale, so this field holds prominence alone. */
  role: ['protagonist', 'supporting', 'minor'],
  /** — faction tier */
  faction_tier: ['major', 'minor', 'background'],
  /** — location world scope */
  world_scope: ['modern', 'ancient', 'special'],
  /** — world rule category, three values, closed */
  rule_category: ['physics_and_magic', 'economy_and_rules', 'social_and_order'],
  /** — relation type vocabulary, closed (table additions must extend this list) */
  relation_type: [
    'leads',
    'member_of',
    'controls',
    'alliance',
    'opposes',
    'contests',
    'rivalry',
    'family',
    'relationship',
    'tension',
    'secret_at',
    'base_at',
    'event_at',
    'active_at',
  ],
  /** relation optional fields */
  relation_direction: ['source_to_target', 'target_to_source', 'mutual'],
  relation_sentiment: ['positive', 'neutral', 'conflict', 'mixed', 'unstable'],
  /** — foreshadowing priority */
  foreshadowing_priority: ['low', 'medium', 'high'],
  /** Active vs. outline-planned volume. */
  volume_status: ['active', 'planned'],
  /** — the five lifecycle steps */
  foreshadowing_action: ['plant', 'advance', 'escalate', 'trigger', 'resolve'],
  /** */
  scene_role: ['primary', 'supporting'],
  scene_coverage: ['full', 'partial', 'inspired'],
  item_tier: ['mortal', 'spiritual', 'magic_treasure', 'artifact', 'divine'],
  item_category: ['weapon', 'armor', 'tool', 'consumable', 'legacy'],
  item_status: ['active', 'dormant', 'damaged', 'destroyed'],
  technique_tier: ['yellow', 'mystery', 'earth', 'heaven', 'immortal'],
  climax_payoff_status: ['active', 'fulfilled', 'transformed'],
  foreshadowing_category: ['mystery', 'promise', 'cost'],
}

/** Event action -> projected lifecycle state. */
export const LIFECYCLE_STATE_BY_ACTION = {
  plant: 'planted',
  advance: 'advancing',
  escalate: 'escalating',
  trigger: 'triggered',
  resolve: 'resolved',
}

/** The projection may only move forward along this order. */
export const LIFECYCLE_ORDER = ['planted', 'advancing', 'escalating', 'triggered', 'resolved']

// ── Field descriptors ────────────────────────────────────────────────────────
// A small typed-descriptor algebra; `validateRecord` walks it generically so the
// validator can never drift from the declared field set.

const STR = { kind: 'string' }
const NULLABLE_STR = { kind: 'string', nullable: true }
/** Optional-and-may-be-absent nullable string (e.g. `volume_id` in Flat mode). */
const OPTIONAL_NULLABLE_STR = { kind: 'string', nullable: true, optional: true }
const INT = { kind: 'integer' }
const NUM = { kind: 'number' }
const SCALAR = { kind: 'scalar' }
const NON_NEG_INT = { kind: 'integer', min: 0 }
const BOOL = { kind: 'boolean' }
const STR_OR_STR_ARRAY = { kind: 'string_or_string_array' }
const strArray = () => ({ kind: 'array', items: STR })
const intArray = () => ({ kind: 'array', items: INT })
/** A keyed map whose key names the author owns; values are type-constrained. */
const openMap = (value) => ({ kind: 'open_map', value })
const enumOf = (name) => ({ kind: 'string', enum: ENUMS[name], enumName: name })
const object = (fields, required = []) => ({ kind: 'object', fields, required })
const objectArray = (fields, required = []) => ({ kind: 'array', items: object(fields, required) })
const constString = (value) => ({ kind: 'string', const: value })

/** The 12-key closed `story_events` type system. */
export const STORY_EVENT_KEYS = {
  entities_active: strArray(),
  locations_active: strArray(),
  // `id` is what a `〖state:…〗` marker addresses; `text` is the statement itself.
  // A bare string list has no addressable member, which is why this key was the one
  // declaration the marker grammar could not locate in the manuscript.
  // `subject` names the entity whose state moved. Optional `slot`, `delta`, and `after`
  // turn discrete containers (cash, bank card, location, item status, knowledge) into
  // replayable state slots while keeping every existing `{id, text}` document valid.
  state_changes: objectArray({ id: STR, text: STR, subject: STR, slot: STR, delta: NUM, after: SCALAR }, ['id', 'text']),
  character_state_changes: openMap(STR),
  // `rel_id` names the edge that moved, so a `〖rel:…〗` marker can point at it and
  // the relations canvas need not re-derive the edge from the pair. `from`/`to` stay
  // required beside it: a relation change happens between two parties by definition,
  // and six readers consume the pair as bare ids without loading `canon/relations.yaml`.
  // An unregistered edge is `rel_id: ''`, not a record without endpoints.
  // The three channels below say what the edge moved TO. They are the same three a
  // relation instance encodes (family, tone, tier), and without them a chapter can
  // only answer "did something change here", never "what did the network look like as
  // of this chapter". Those three are optional, so every chapter written before this
  // round still validates.
  relationship_changes: objectArray(
    {
      rel_id: STR,
      from: STR,
      to: STR,
      change: STR,
      type: enumOf('relation_type'),
      sentiment: enumOf('relation_sentiment'),
      strength: { kind: 'integer', min: 1, max: 5 },
    },
    ['rel_id', 'from', 'to', 'change'],
  ),
  domain_state: openMap(STR_OR_STR_ARRAY),
  resources_changed: strArray(),
  open_threads: strArray(),
  continuity_updates: strArray(),
  foreshadowing: objectArray(
    { thread_id: STR, action: enumOf('foreshadowing_action'), description: STR },
    ['thread_id', 'action'],
  ),
  plot_notes: strArray(),
  context: STR,
}

// ── Spec table ───────────────────────────────────────────────────────────────

/**
 * Every Spec: its schema constant, on-disk location rule, closed field set and
 * required subset.
 */
export const SPECS = {
  project: {
    schema: SCHEMA_IDS.project,
    path: 'project.yaml',
    fields: {
      schema: constString(SCHEMA_IDS.project),
      project_id: STR,
      current_stage: enumOf('current_stage'),
      aspect_ratio: STR,
      video_orientation: enumOf('video_orientation'),
      default_engine: STR,
    },
    required: ['schema', 'project_id', 'current_stage'],
    /** a warning with a removal suggestion, not a hard error. */
    warnOnlyFields: { legacy_slug: 'project_legacy_slug' },
  },

  book: {
    schema: SCHEMA_IDS.book,
    path: 'canon/book.yaml',
    fields: {
      schema: constString(SCHEMA_IDS.book),
      title: STR,
      subtitle: STR,
      premise: STR,
      genre: STR,
      audience: STR,
      strategic_spine: STR,
      reader_promises: strArray(),
      selling_points: strArray(),
      continuity_notes: strArray(),
      writing_constraints: object({ taboo: strArray() }, []),
      // Which character the 角色谱系 listing measures everyone against. Optional: a
      // work with one protagonist needs no declaration, and the Client falls back to
      // scanning `role`. It exists because several works have more than one
      // protagonist, and a scan can only ever return the first — leaving the ranking
      // and every row's derived stance anchored to whichever id sorts first.
      lead_character: STR,
      // The one benchmark novel a work writes against ("一书一师"). Optional: a work
      // may write without a mentor, and the earlier convention was to bury the
      // choice in `continuity_notes`, which is prose for the author and unreadable
      // to any script. Naming it here lets the dispatch and audit tooling find the
      // mentor without parsing free text.
      mentor_book: STR,
    },
    required: ['schema', 'title'],
  },

  world: {
    schema: SCHEMA_IDS.world,
    path: 'canon/world.yaml',
    fields: {
      schema: constString(SCHEMA_IDS.world),
      rules: objectArray(
        {
          id: STR,
          statement: STR,
          category: enumOf('rule_category'),
          boundary: STR,
        },
        ['id', 'statement', 'category'],
      ),
      progression: objectArray(
        {
          track_name: STR,
          stages: objectArray(
            { rank: INT, name: STR, unlocked_options: STR, breakthrough_cost: STR },
            ['rank', 'name'],
          ),
        },
        ['track_name'],
      ),
    },
    required: ['schema', 'rules'],
  },

  character: {
    schema: SCHEMA_IDS.character,
    path: 'canon/entities/<id>.yaml',
    entityPrefix: 'char',
    fields: {
      schema: constString(SCHEMA_IDS.character),
      id: STR,
      type: { kind: 'string', const: 'character' },
      name: STR,
      aliases: strArray(),
      role: enumOf('role'),
      identity: STR,
      profile: object(
        {
          // All four are tag lists in the form. A record written before the tag
          // lists existed holds one prose string here, and it must keep reading
          // and saving unchanged, so these two accept either shape.
          appearance: STR_OR_STR_ARRAY,
          personality: strArray(),
          capabilities: strArray(),
          speech_style: STR_OR_STR_ARRAY,
        },
        [],
      ),
    },
    required: ['schema', 'id', 'type', 'name', 'role'],
    /** the only authority for voice binding is 03_production/voices/bindings.yaml. */
    forbiddenFields: { voice_id: 'voice_id_forbidden' },
  },

  faction: {
    schema: SCHEMA_IDS.faction,
    path: 'canon/entities/<id>.yaml',
    entityPrefix: 'faction',
    fields: {
      schema: constString(SCHEMA_IDS.faction),
      id: STR,
      type: { kind: 'string', const: 'faction' },
      name: STR,
      aliases: strArray(),
      tier: enumOf('faction_tier'),
      leader_id: NULLABLE_STR,
      headquarters_id: NULLABLE_STR,
      description: STR,
      goals: strArray(),
    },
    required: ['schema', 'id', 'type', 'name'],
    forbiddenFields: { voice_id: 'voice_id_forbidden' },
  },

  location: {
    schema: SCHEMA_IDS.location,
    path: 'canon/entities/<id>.yaml',
    entityPrefix: 'loc',
    fields: {
      schema: constString(SCHEMA_IDS.location),
      id: STR,
      type: { kind: 'string', const: 'location' },
      name: STR,
      aliases: strArray(),
      world_scope: enumOf('world_scope'),
      parent_location_id: NULLABLE_STR,
      controlling_faction_id: NULLABLE_STR,
      description: STR,
      environment: STR,
    },
    required: ['schema', 'id', 'type', 'name'],
    forbiddenFields: { voice_id: 'voice_id_forbidden' },
  },

  item: {
    schema: SCHEMA_IDS.item,
    path: 'canon/entities/<id>.yaml',
    entityPrefix: 'item',
    fields: {
      schema: constString(SCHEMA_IDS.item),
      id: STR,
      type: { kind: 'string', const: 'item' },
      name: STR,
      aliases: strArray(),
      tier: enumOf('item_tier'),
      category: enumOf('item_category'),
      initial_owner: NULLABLE_STR,
      // relation vocabulary can already name a thing-to-party tie, but the
      // item record had no field to state one: `initial_owner` points at a character
      // only. Nullable and optional, so existing items are unaffected.
      faction_id: NULLABLE_STR,
      capabilities: strArray(),
      constraints: strArray(),
      description: STR,
      status: enumOf('item_status'),
    },
    required: ['schema', 'id', 'type', 'name'],
    forbiddenFields: { voice_id: 'voice_id_forbidden' },
  },

  technique: {
    schema: SCHEMA_IDS.technique,
    path: 'canon/entities/<id>.yaml',
    entityPrefix: 'art',
    fields: {
      schema: constString(SCHEMA_IDS.technique),
      id: STR,
      type: { kind: 'string', const: 'technique' },
      name: STR,
      aliases: strArray(),
      tier: enumOf('technique_tier'),
      practitioners: strArray(),
      stages: objectArray(
        { stage: INT, name: STR, unlocked_options: STR },
        ['stage', 'name'],
      ),
      cost: strArray(),
      counter: strArray(),
      description: STR,
    },
    required: ['schema', 'id', 'type', 'name'],
    forbiddenFields: { voice_id: 'voice_id_forbidden' },
  },

  relations: {
    schema: SCHEMA_IDS.relations,
    path: 'canon/relations.yaml',
    fields: {
      schema: constString(SCHEMA_IDS.relations),
      relations: objectArray(
        {
          id: STR,
          from: STR,
          to: STR,
          type: enumOf('relation_type'),
          // only {id, from, to, type} are required. The remaining
          // seven fields are optional at the instance level but MUST stay in the
          // Schema so the writer can round-trip them faithfully.
          direction: enumOf('relation_direction'),
          sentiment: enumOf('relation_sentiment'),
          strength: { kind: 'integer', min: 1, max: 5 },
          label: STR,
          summary: STR,
          rationale: STR,
          plot_function: STR,
        },
        ['id', 'from', 'to', 'type'],
      ),
    },
    required: ['schema', 'relations'],
  },

  foreshadowing: {
    schema: SCHEMA_IDS.foreshadowing,
    path: 'canon/foreshadowing/<id>.yaml',
    entityPrefix: 'fs',
    fields: {
      schema: constString(SCHEMA_IDS.foreshadowing),
      id: STR,
      title: STR,
      description: STR,
      priority: enumOf('foreshadowing_priority'),
      category: enumOf('foreshadowing_category'),
      related_entity_ids: strArray(),
      // Two peer ordinals for one promise. `expected_before_chapter` is the finer
      // unit and stays the only one the radar can compare against a written
      // chapter count; `expected_before_volume` is the planning unit a work whose
      // blueprint fixes no chapter numbers can actually honour. Either may stand
      // alone — a work that plans by volume must not have to invent chapter
      // numbers to name a payoff point.
      target: object({ expected_before_chapter: INT, expected_before_volume: INT }, []),
      /** the legal "declared but not yet planted" form. */
      declared_not_planted: BOOL,
    },
    // / the three questions a hook must answer: 在哪儿埋的 / 指向谁 /
    // 准备还什么. 「指向谁」is `related_entity_ids`, so a record that never names an
    // entity is not a foreshadowing — it is a note about the story. The key is
    // therefore required; an *empty* list passes this gate (the validator only
    // rejects a missing key), which is why the linter carries the second half.
    required: ['schema', 'id', 'title', 'related_entity_ids'],
  },

  blueprint: {
    schema: SCHEMA_IDS.blueprint,
    path: '01_novel/outlines/blueprint.yaml',
    fields: {
      schema: constString(SCHEMA_IDS.blueprint),
      volumes: objectArray(
        {
          id: STR,
          order: INT,
          status: enumOf('volume_status'),
          title: STR,
          summary: STR,
          narrative_goal: STR,
          ending_hook: STR,
          climax_payoff: {
            ...object(
              {
                promise: STR,
                stakes: STR,
                target_chapter_range: intArray(),
                status: enumOf('climax_payoff_status'),
              },
              [],
            ),
            nullable: true,
          },
        },
        ['id', 'order', 'status', 'title'],
      ),
    },
    required: ['schema', 'volumes'],
  },

  outline: {
    schema: SCHEMA_IDS.outline,
    path: '01_novel/outlines/outline.yaml',
    fields: {
      schema: constString(SCHEMA_IDS.outline),
      units: objectArray(
        {
          id: STR,
          volume_id: STR,
          /** Order within its own volume, so inserting a unit never renumbers
           *  another volume's units. */
          order: INT,
          title: STR,
          summary: STR,
          /** The unit's discrete happenings, in reading order. Plain strings:
           *  a unit holds dozens of them, and the sentence itself is the event's
           *  name. Each one now anchors a prose file under `01_novel/events/`,
           *  which binds to it by storing this sentence verbatim. */
          events: strArray(),
          /** What must NOT happen here. The retired chapter outline carried this
           *  per chapter (3136 entries across 1028 chapters) and it was the only
           *  brake on a scene expanding past its causal job. Dropping the chapter
           *  boundary would otherwise drop the brake with it. */
          excludes: strArray(),
        },
        ['id', 'volume_id', 'order', 'title', 'summary', 'events', 'excludes'],
      ),
    },
    required: ['schema', 'units'],
  },

  chapter: {
    schema: SCHEMA_IDS.chapter,
    path: '01_novel/chapters/chapter_<id>_<title>.md',
    fields: {
      schema: constString(SCHEMA_IDS.chapter),
      id: STR,
      ordinal: { kind: 'integer', min: 1 },
      /** Flat mode uses `null`; the key may also be absent. */
      volume_id: OPTIONAL_NULLABLE_STR,
      title: STR,
      word_count: NON_NEG_INT,
      summary: STR,
      summary_status: enumOf('summary_status'),
      follow_goal: STR,
      story_events: object(STORY_EVENT_KEYS, []),
    },
    required: ['schema', 'id', 'ordinal', 'title', 'word_count', 'summary', 'summary_status', 'story_events'],
    /** tolerated on read, removed on write, never a validation basis. */
    warnOnlyFields: { order: 'chapter_order_deprecated' },
    forbiddenFields: { state_delta: 'chapter_state_delta_forbidden' },
  },

  scene: {
    schema: SCHEMA_IDS.scene,
    path: '02_screenplay/episodes/<episode>/scenes/<id>.md',
    fields: {
      schema: constString(SCHEMA_IDS.scene),
      id: STR,
      episode_id: STR,
      ordinal: { kind: 'integer', min: 1 },
      title: STR,
      adapted_from: objectArray(
        {
          chapter_id: STR,
          role: enumOf('scene_role'),
          coverage: enumOf('scene_coverage'),
          note: STR,
        },
        ['chapter_id'],
      ),
    },
    required: ['schema', 'id', 'episode_id', 'ordinal', 'title'],
  },

  event: {
    schema: SCHEMA_IDS.event,
    path: '01_novel/events/<unit_id>/<ordinal>.md',
    fields: {
      schema: constString(SCHEMA_IDS.event),
      /** The unit whose `events` list this file belongs to. */
      unit_id: STR,
      /** Position within the unit's own directory, allocated max+1 and never
       *  reused. It is a stable handle for the file, NOT the binding: binding
       *  is by `outline_text`, so inserting an event in the outline cannot
       *  silently move this file's meaning onto a different happening. */
      ordinal: { kind: 'integer', min: 1 },
      /** The outline sentence this prose was written for, stored verbatim.
       *  A deliberate second copy: it is the binding key. A file whose snapshot
       *  no longer matches any event in its unit is reported as 待重新挂接
       *  rather than re-attached to whatever now sits at its ordinal. */
      outline_text: STR,
      /** A short name for the event, shown as the page heading.
       *  `outline_text` is a whole sentence (111 characters in the first event of
       *  示例作品) and reads badly as a heading. Optional on purpose: every event
       *  written before this field existed still validates, and those fall back
       *  to the outline sentence. */
      short_title: { kind: 'string', optional: true },
      word_count: NON_NEG_INT,
      /**
       * What this event moved in the story, declared by whoever wrote it.
       *
       * The same twelve-key type a chapter carries, because an event is the unit the
       * writing is actually dispatched in: the outline splits a book into events, an
       * agent is handed one event at a time, and the chapter is cut from the prose
       * afterwards. Without this block an event's consequences existed only as inline
       * markers the author had to remember to type, and a writer who stated a
       * relationship change in prose but no marker left the reference panel empty.
       *
       * Optional: every event written before this field existed still validates, and
       * its prose remains the only record of what it touched.
       */
      story_events: object(STORY_EVENT_KEYS, []),
    },
    required: ['schema', 'unit_id', 'ordinal', 'outline_text', 'word_count'],
  },
}

/** Spec id of every entity file, keyed by ID prefix. */
export const ENTITY_SPEC_BY_PREFIX = {
  char: 'character',
  faction: 'faction',
  loc: 'location',
  item: 'item',
  art: 'technique',
}

/**
 * Fields whose emptiness raises `needs_completion`.
 * The marker is derived by the Ledger, never stored in the asset: an author who
 * fills the field makes the marker disappear with no extra bookkeeping.
 */
export const NEEDS_COMPLETION_FIELDS = {
  book: ['premise', 'genre', 'audience'],
  character: ['role', 'profile.appearance', 'profile.speech_style', 'profile.personality', 'profile.capabilities'],
  faction: ['tier', 'description', 'goals'],
  location: ['world_scope', 'description', 'environment'],
  item: ['tier', 'category', 'description', 'capabilities'],
  technique: ['tier', 'description', 'cost'],
  world: [],
  foreshadowing: ['description', 'priority'],
  relations: [],
  chapter: ['summary'],
  scene: [],
  blueprint: [],
  project: [],
}

/**
 * Canonical on-disk layout. Fixed paths replaced the retired Markdown
 * fence probe: the index resolves these names instead of scanning for a fence
 * that happens to contain a `content` key.
 */
export const PATHS = {
  project: 'project.yaml',
  book: 'canon/book.yaml',
  world: 'canon/world.yaml',
  entitiesDir: 'canon/entities',
  relations: 'canon/relations.yaml',
  foreshadowingDir: 'canon/foreshadowing',
  blueprint: '01_novel/outlines/blueprint.yaml',
  outline: '01_novel/outlines/outline.yaml',
  chaptersDir: '01_novel/chapters',
  eventsDir: '01_novel/events',
  screenplayPlan: '02_screenplay/改编总规划.md',
  episodesDir: '02_screenplay/episodes',
  productionReadme: '03_production/README.md',
  voiceBindings: '03_production/voices/bindings.yaml',
  ledgerCacheDir: '.novel-workbench/cache',
  ledgerCacheFile: '.novel-workbench/cache/story-ledger.v2.json',
  historyDir: '.novel-workbench/history',
}

/** Read-enum for `listProjectFiles`. */
export const PROJECT_FILE_KINDS = {
  '.md': 'markdown',
  '.yaml': 'yaml',
  '.yml': 'yaml',
}
