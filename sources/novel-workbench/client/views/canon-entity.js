// Novel Workbench workbench V3 — Canon directory and entity view.
//
// Replaces the defect where pure YAML settings files were treated as Markdown with
// an empty body. Structured read/edit forms driven by the Spec for that path.
// The Client operates on plain JSON objects and never serialises YAML.

function clientYamlSpecForPath(path) {
  const normalized = String(path ?? '').replaceAll('\\', '/')
  if (normalized.endsWith('canon/book.yaml') || normalized.endsWith('canon/book.yml')) return 'book'
  if (normalized.endsWith('canon/world.yaml') || normalized.endsWith('canon/world.yml')) return 'world'
  if (normalized.endsWith('canon/relations.yaml') || normalized.endsWith('canon/relations.yml')) return 'relations'
  if (normalized.endsWith('01_novel/outlines/blueprint.yaml') || normalized.endsWith('01_novel/outlines/blueprint.yml')) return 'blueprint'
  const entityMatch = normalized.match(/canon\/entities\/([A-Za-z0-9]+)_[^/]+\.ya?ml$/)
  if (entityMatch) {
    return ENTITY_SPEC_BY_PREFIX[entityMatch[1]] || null
  }
  if (/canon\/foreshadowing\/fs_[^/]+\.ya?ml$/.test(normalized)) return 'foreshadowing'
  return null
}

/**
 * The display name of one canon record kind — what the record IS, not what its
 * file is called. It titles the drawer head, and it is the last line of defence
 * against a machine identifier reaching the author: the spec id, the `novel.*`
 * schema and the `.yaml` file name are all plumbing.
 *
 * Chinese only. The English gloss it used to carry (`作品元数据 (Book)`) named the
 * same record twice, once in a language the UI is not written in.
 *
 * @param {string} spec - a spec id from `clientYamlSpecForPath`.
 * @returns {string} the record kind's display word.
 */
function specDisplayName(spec) {
  switch (spec) {
    case 'book': return '作品元数据'
    case 'world': return '世界设定与法则'
    case 'relations': return '人物关系网络'
    case 'blueprint': return '故事大纲分卷'
    case 'character': return '角色档案'
    case 'faction': return '势力组织'
    case 'location': return '地理空间'
    case 'foreshadowing': return '伏笔资产'
    case 'item': return '道具器物'
    case 'technique': return '功法秘籍'
    default: return '设定档案'
  }
}

// ── Descriptor Algebra & Path Helpers ──────────────────────

/**
 * Split a dot path into its segments.
 *
 * The name is deliberately module-specific: every client fragment is concatenated
 * into ONE scope by `build.mjs`, so a plain `normalizePath` here silently replaced
 * `gating.js`'s path normaliser for the whole bundle (a later top-level declaration
 * wins for everyone) and made `isWithinWorkspace` call `.startsWith` on an array.
 * The workbench then crashed on boot — invisible to every test, because no unit test
 * evaluates the concatenated scope. `tests/client-fragment-registration.test.mjs`
 * now guards against a repeat.
 *
 * @param {string|Array<string>} path - dot path or already-split segments.
 * @returns {Array<string>} path segments.
 */
function pathSegmentsForForm(path) {
  if (Array.isArray(path)) return path
  if (typeof path === 'string') return path.split('.').filter(Boolean)
  return []
}

function getByPath(obj, path) {
  const parts = pathSegmentsForForm(path)
  let curr = obj
  for (const part of parts) {
    if (curr === null || curr === undefined || typeof curr !== 'object') return undefined
    curr = curr[part]
  }
  return curr
}

function setByPath(obj, path, value) {
  const parts = pathSegmentsForForm(path)
  if (parts.length === 0) return value
  const [head, ...tail] = parts
  const isHeadIndex = Array.isArray(obj) || (!isNaN(head) && Number.isInteger(Number(head)))
  const base = obj && typeof obj === 'object'
    ? (Array.isArray(obj) ? [...obj] : { ...obj })
    : (isHeadIndex ? [] : {})
  if (tail.length === 0) {
    if (Array.isArray(base)) {
      base[Number(head)] = value
    } else {
      base[head] = value
    }
  } else {
    const nextHeadIsIndex = !isNaN(tail[0]) && Number.isInteger(Number(tail[0]))
    const currentChild = Array.isArray(base) ? base[Number(head)] : base[head]
    const nextChild = currentChild !== undefined && currentChild !== null
      ? currentChild
      : (nextHeadIsIndex ? [] : {})
    if (Array.isArray(base)) {
      base[Number(head)] = setByPath(nextChild, tail, value)
    } else {
      base[head] = setByPath(nextChild, tail, value)
    }
  }
  return base
}

/**
 * Remove a key from a nested form path, returning a new object.
 *
 * Clearing an optional field must delete it rather than write `null`: the Host's
 * Spec validator rejects `null` for a non-nullable field (`schema_type_mismatch`),
 * so a `null` write would leave the form holding a document that can never be
 * saved. An absent key is valid for every optional field.
 * @param {object} obj - the current form data.
 * @param {string} path - dotted/indexed path, as accepted by `setByPath`.
 * @returns {object} a copy without the leaf key.
 */
function unsetByPath(obj, path) {
  const parts = pathSegmentsForForm(path)
  if (parts.length === 0) return obj
  const [head, ...tail] = parts
  const base = obj && typeof obj === 'object'
    ? (Array.isArray(obj) ? [...obj] : { ...obj })
    : {}
  if (tail.length === 0) {
    if (Array.isArray(base)) base.splice(Number(head), 1)
    else delete base[head]
    return base
  }
  const currentChild = Array.isArray(base) ? base[Number(head)] : base[head]
  if (currentChild === undefined || currentChild === null || typeof currentChild !== 'object') return base
  const nextChild = unsetByPath(currentChild, tail)
  if (Array.isArray(base)) base[Number(head)] = nextChild
  else base[head] = nextChild
  return base
}

/**
 * The next free `prefix_N` id for a set of taken ids.
 *
 * Formerly two verbatim copies, `nextRuleId` and `nextRelId`, differing only in the
 * prefix literal — the same duplication `nextOrdinal` was introduced to remove.
 * @param {string} prefix - the id namespace, without the underscore.
 * @param {Iterable<string>} taken - existing ids.
 * @returns {string} e.g. `rel_3`.
 */
function nextPrefixedId(prefix, taken) {
  const set = new Set(taken || [])
  let i = 1
  while (set.has(prefix + '_' + i)) i++
  return prefix + '_' + i
}

/**
 * The next free 1-based ordinal for a `taken` list of existing ordinals.
 *
 * Formerly duplicated verbatim as `nextRank` and `nextStage`, which differed only in
 * the name of their local variable.
 * @param {Array<unknown>} taken - existing ordinals.
 * @returns {number} 1 when the list is empty, otherwise max + 1.
 */
function nextOrdinal(taken) {
  const ordinals = (taken || []).map((v) => Number(v)).filter(Number.isFinite)
  return ordinals.length > 0 ? Math.max(...ordinals) + 1 : 1
}

/**
 * Join a project-relative path onto the project root.
 *
 * Hoisted from two byte-identical `React.useCallback` bodies that had been written
 * separately into `CanonDirectoryView` and `CanonEntityView`.
 * @param {string} projectPath - absolute project root.
 * @param {string} relative - project-relative path.
 * @returns {string} the joined path.
 */
function resolveCanonPath(projectPath, relative) {
  return projectPath + '/' + String(relative || '').replace(/^\/+/, '')
}

/**
 * The reference documents the 世界与法则 category lists, in display order.
 *
 * The tab badge and the listing must agree — frame 13 states the badge "must not
 * contradict either" the row count or the footer total — so both read this one
 * list. The count is the number of documents, not the number of world rules inside
 * them: counting rules made the badge read 0 while three rows rendered.
 */
const CANON_WORLD_RULE_FILES = [
  {
    id: 'world_rules',
    relative: 'canon/world.yaml',
    section: 'rules',
    title: '世界规则',
    subtitle: (summary) => {
      const counts = (summary && summary.counts) || {}
      const rules = (summary && summary.worldRules) || []
      const total = counts.worldRules || rules.length
      return total > 0
        ? '世界的运行规则与例外边界，共 ' + total + ' 条法则定义。'
        : '世界的运行规则与例外边界，当前尚未登记。'
    },
  },
  {
    id: 'world_progression',
    relative: 'canon/world.yaml',
    section: 'progression',
    title: '境界阶段',
    subtitle: (summary) => {
      const counts = (summary && summary.counts) || {}
      const tracks = (summary && summary.worldProgression) || []
      const stages = counts.progressionStages || tracks.reduce((total, track) => total + (track.stage_count || 0), 0)
      if (tracks.length === 0) return '成长阶梯尚未登记。'
      const first = tracks[0].track_name || '未命名轨道'
      const named = tracks.length === 1 ? '「' + first + '」' : '「' + first + '」等 ' + tracks.length + ' 条轨道'
      return '成长阶梯' + named + '，共 ' + stages + ' 阶。'
    },
  },
]

/**
 * Count one Canon category from the catalogue's summary.
 *
 * `counts` is the Host's precomputed tally; the entity scan behind it is the
 * fallback for projects whose summary predates that field.
 *
 * @param {string} catId - one of `CANON_CATEGORIES[].id`.
 * @param {object} summary - the project's `bible_summary`.
 * @returns {number} the number of records in that category.
 */
function canonCategoryCount(catId, summary) {
  const counts = (summary && summary.counts) || {}
  const entities = (summary && summary.entities) || []
  const foreshadowing = (summary && summary.foreshadowing) || []
  const worldRules = (summary && summary.worldRules) || []
  if (catId === 'characters') {
    // The relations register is listed alongside the characters (see
    // `CanonDirectoryView`), so the badge counts it rather than contradicting
    // the row count below it — which is what frame 13 forbids.
    const characters = counts.characters || entities.filter((e) => e.type === 'character' || String(e.id).startsWith('char_')).length
    return characters + 1
  }
  if (catId === 'factions_locations') {
    return (counts.factions || 0) + (counts.locations || 0) ||
      entities.filter((e) => e.type === 'faction' || e.type === 'location' || String(e.id).startsWith('faction_') || String(e.id).startsWith('loc_')).length
  }
  if (catId === 'items_arts') {
    return (counts.items || 0) + (counts.techniques || 0) ||
      entities.filter((e) => e.type === 'item' || e.type === 'technique' || String(e.id).startsWith('item_') || String(e.id).startsWith('art_')).length
  }
  // 世界与法则 lists reference documents, not entities, so its badge counts those
  // documents — the same list the rows come from.
  if (catId === 'world_rules') return CANON_WORLD_RULE_FILES.length
  if (catId === 'foreshadowing') return counts.foreshadowing || foreshadowing.length
  return 0
}

/**
 * The category tab row shared by the directory layer and the detail layer.
 *
 * Keeping one component is what makes "one drawer, two layers" true rather than
 * aspirational: descending into a record must not strip the navigation that got
 * the author there.
 *
 * The row keeps no band of its own. At the drawer's width the stacked chrome rows
 * cost more vertical room than they explain, so the author asked for their boxed
 * containers to go and the tabs to read as part of the breadcrumb block above
 * them. `borderBottom` is set explicitly because `.dn-doc-tabs` is shared with
 * the overview document tabs, which keep their hairline.
 *
 * @param {{activeCategory: string, summary: object, onSelectCategory?: Function}} props - tab inputs.
 * @returns {object} React element.
 */
function CanonCategoryTabs({ activeCategory, summary, onSelectCategory }) {
  // Frame 03's tab row: an underline tab bar rather than the old chip row.
  return h('nav', {
    className: 'h-10 bg-bg border-b border-line px-4 md:px-6 flex items-center gap-4 md:gap-6 shrink-0 text-xs overflow-x-auto',
    role: 'tablist',
    'aria-label': '设定类目',
  },
  CANON_CATEGORIES.map((cat) => {
    const isActive = cat.id === activeCategory
    return h('button', {
      key: cat.id,
      type: 'button',
      role: 'tab',
      'aria-selected': isActive,
      'data-dn-category-tab': cat.id,
      className: 'appearance-none bg-transparent border-0 relative h-full flex flex-none items-center space-x-1.5 whitespace-nowrap focus:outline-none ' + (isActive
        ? 'text-ink font-medium border-b-2 border-accent'
        : 'text-ink-2 hover:text-ink transition-colors'),
      onClick: () => { if (typeof onSelectCategory === 'function') onSelectCategory(cat.id) },
    },
      h('span', null, cat.label),
      // Frame 13: "each tab carries a small count in parentheses at its right".
      // The count is derived from the same summary the listing itself uses, so a
      // badge can never contradict the rows below it. The mockup prints ASCII
      // parentheses here, while the footer total keeps the full-width pair.
      h('span', { className: (isActive ? 'text-ink-2' : 'text-ink-3') + ' font-normal' }, '(' + String(canonCategoryCount(cat.id, summary)) + ')'),
    )
  }),
  )
}

/**
 * The cataloguing route a Canon category maps to, derived from an entity id.
 *
 * The detail layer needs this to keep its own tab row in sync: opening
 * `char_lu_chen.yaml` must light the 角色谱系 tab, not the one before it.
 *
 * @param {string} filePath - an absolute or project-relative file path.
 * @returns {string|null} the category id, or null when the file is not a Canon entity.
 */
function canonCategoryForPath(filePath) {
  const base = String(filePath || '').split('/').pop() || ''
  // The relation register is a character-side document, not a world rule: it is
  // the file behind 角色谱系's own 关系画布. It used to be listed under 世界与法则,
  // which is why this line used to answer 'world_rules'; plan D2 took it out of
  // that listing, so 作品总览's canon form column is now the route that opens it.
  if (base === 'relations.yaml') return 'characters'
  if (/^char_/.test(base)) return 'characters'
  if (/^faction_/.test(base) || /^loc_/.test(base)) return 'factions_locations'
  if (/^item_/.test(base) || /^art_/.test(base)) return 'items_arts'
  if (base === 'book.yaml' || base === 'world.yaml') return 'world_rules'
  if (/^fs_/.test(base) || base === 'foreshadowing.yaml') return 'foreshadowing'
  return null
}

/**
 * The name the design prints as a record page's title.
 *
 * It is not the directory's label: 角色谱系's rows open a 角色档案, and 伏笔资产's
 * open a 伏笔档案. The two entity kinds that share one directory also need
 * separate names, so the answer is read from the file's own prefix.
 *
 * @param {string} filePath - an absolute or project-relative file path.
 * @returns {string} the page title.
 */
/**
 * The directory each Canon category's records are stored under.
 *
 * @param {string} category - a Canon category id.
 * @returns {string} the project-relative directory (or the file, for a one-file list).
 */
function canonDirectoryPath(category) {
  if (category === 'world_rules') return 'canon/world.yaml'
  if (category === 'foreshadowing') return 'canon/foreshadowing/'
  return 'canon/entities/'
}

function canonRecordTitle(filePath) {
  const base = String(filePath || '').split('/').pop() || ''
  if (base === 'relations.yaml') return '人物关系网络'
  if (/^char_/.test(base)) return '角色档案'
  if (/^faction_/.test(base)) return '势力档案'
  if (/^loc_/.test(base)) return '空间档案'
  if (/^item_/.test(base)) return '道具器物'
  if (/^art_/.test(base)) return '功法秘籍'
  if (/^fs_/.test(base) || base === 'foreshadowing.yaml') return '伏笔档案'
  if (base === 'book.yaml') return '作品信息'
  return canonCategoryLabel(canonCategoryForPath(filePath), '设定')
}

// `RELATION_TYPE_LABELS` lives in `constants.js`: the frame-14 network graph needs
// the same 14 names and is concatenated before this fragment, so one shared
// constant is the only way both can render the same vocabulary.

// `RELATION_SENTIMENT_LABELS` also lives in `constants.js` for the same reason as
// the type names above: frame 14's graph legend prints these five words next to
// the sentiment swatches, and the graph fragment is concatenated before this one.

// `RELATION_DIRECTION_LABELS` also lives in `constants.js`: frame 14's edge
// labels and selection card print the same three arrows this table does.


/**
 * The work's protagonist, or null when the marker cannot be read.
 *
 * `book.yaml`'s `lead_character` decides first when it names a character that is
 * actually present. It is the only way a work with several protagonists can pick one
 * anchor: `role` marks all of them 主角, and a scan necessarily returns whichever id
 * sorts first, which silently re-anchors the ranking and every row's derived stance.
 * A declared id that no character carries is ignored rather than honoured — the
 * declaration is a reference, and a dangling one is a typo, not a reason to blank the
 * listing.
 *
 * With no declaration, `role` doubles as the writer's free-text identity,
 * so the marker cannot be assumed: fall back to the only character when there is
 * exactly one, and otherwise refuse to invent an id — a relation pointing at
 * `char_protagonist` is a dangling reference, not a guess worth making.
 *
 * @param {Array<object>} entities - the summary's entity rows.
 * @param {string} [leadCharacter] - `book.yaml`'s declared first protagonist.
 * @returns {object|null} the protagonist entity.
 */
function resolveProtagonistEntity(entities, leadCharacter) {
  const characters = (Array.isArray(entities) ? entities : []).filter(
    (e) => e && (e.type === 'character' || String(e.id || '').startsWith('char_')),
  )
  const declared = String(leadCharacter || '')
  if (declared) {
    const named = characters.find((e) => String(e.id || '') === declared)
    if (named) return named
  }
  const marked = characters.find((e) => /protagonist|主角/.test(String(e.role || '')))
  if (marked) return marked
  return characters.length === 1 ? characters[0] : null
}

/**
 * Character prominence, most prominent first. Read from the same table the form's role
 * dropdown is built from, so the listing cannot drift from the form.
 *
 * 对立/反派 used to be a value of this ladder, which made a main antagonist who
 * carries the second-heaviest share of a work sort below every walk-on 重要配角.
 * Prominence decides the block; where a character stands is derived from the relation
 * register (`deriveStance`) and is a label, not a rank.
 */
const CHARACTER_ROLE_RANK = (ENUM_OPTIONS.role || []).map((option) => option.value)

/**
 * Rank the 角色谱系 listing: the whole 主角 block first, then 重要配角, then 次要角色, and
 * inside one role by the strength of the character's registered relation TO the
 * protagonist.
 *
 * Role outranks the counts because a count is not comparable across roles. Relation
 * strength answers "how close is this person to the protagonist", which only orders
 * people the author has already put in the same tier: a 次要角色 with several ties is
 * still a 次要角色, and letting its degree lift it above a 重要配角 would invert the
 * listing. So the role picks the block and the counts order within it.
 *
 * Strength is a count, not the relation register's optional `strength` rating: the
 * rating is 1..5 and optional, and most registered edges leave it unset, so ranking
 * by it would order nearly every row by the same absent default. What the register
 * does hold is how many relations tie a character to the protagonist, so a character
 * with a protagonist-facing relation outranks one without — 郑守成 carries 林绵绵's
 * 血亲通道 but has no relation to the protagonist at all, and a count of the
 * protagonist's own edges is what says so. Degree breaks the tie between characters
 * the protagonist relates to equally.
 *
 * The id is last and settles only two characters of the same role with the same
 * counts: it is a pinyin identifier, so letting it decide anything more is a spelling
 * accident — that is how a minor character once listed above a supporting one.
 *
 * @param {Array<object>} characters - character entity rows.
 * @param {Array<object>} relations - `canon/relations.yaml`'s `relations` array.
 * @param {string} [leadCharacter] - `book.yaml`'s declared first protagonist.
 * @returns {Array<object>} a new array; the input order is not mutated.
 */
function rankCharactersByProtagonist(characters, relations, leadCharacter) {
  const protagonist = resolveProtagonistEntity(characters, leadCharacter)
  if (!protagonist) return characters.slice()
  const edges = (Array.isArray(relations) ? relations : []).filter(Boolean)
  const protagonistId = String(protagonist.id)
  const scores = new Map()
  for (const character of characters) {
    let toProtagonist = 0
    let degree = 0
    const id = String(character.id)
    for (const relation of edges) {
      const from = String(relation.from || '')
      const to = String(relation.to || '')
      if (from !== id && to !== id) continue
      degree += 1
      if (from === protagonistId || to === protagonistId) toProtagonist += 1
    }
    const rank = CHARACTER_ROLE_RANK.indexOf(String(character.role || ''))
    scores.set(id, {
      toProtagonist,
      degree,
      roleRank: rank === -1 ? CHARACTER_ROLE_RANK.length : rank,
    })
  }
  return characters.slice().sort((a, b) => {
    const aId = String(a.id)
    const bId = String(b.id)
    if (aId === protagonistId) return -1
    if (bId === protagonistId) return 1
    const aScore = scores.get(aId)
    const bScore = scores.get(bId)
    if (aScore.roleRank !== bScore.roleRank) return aScore.roleRank - bScore.roleRank
    if (aScore.toProtagonist !== bScore.toProtagonist) return bScore.toProtagonist - aScore.toProtagonist
    if (aScore.degree !== bScore.degree) return bScore.degree - aScore.degree
    return aId.localeCompare(bId)
  })
}

/**
 * Filter entity candidates by ID prefix, sorted lexicographically by id (P5).
 * @param {Array<object>} entities
 * @param {string|null} prefix - e.g. 'char', 'loc', 'faction', or null/empty for all.
 * @returns {Array<{value: string, label: string}>}
 */
function canonEntityOptions(entities, prefix) {
  if (!Array.isArray(entities)) return []
  const valid = entities.filter((e) => e && typeof e.id === 'string' && e.id.length > 0)
  const filtered = prefix
    ? valid.filter((e) => e.id.startsWith(prefix + '_'))
    : valid
  const sorted = filtered.slice().sort((a, b) => a.id.localeCompare(b.id))
  return sorted.map((e) => ({
    value: e.id,
    label: `${e.name || e.title || e.id} (${e.id})`,
  }))
}

/**
 * The field table every canon spec form is rendered from.
 *
 * One entry per field, and every entry carries the path it writes to — a real
 * path, never a flattened `'a.b'` key, because the Host rejects an undeclared key
 * outright (`schema_unknown_field`).
 *
 * Scalar kinds: `text`, `textarea`, `lines`, `enum`, `number`, `bool`, `readonly`,
 * `pair`, `rating` (a bounded 1-`max` segmented scale, for a value the schema
 * constrains to a small integer range), `entity_select` (a chip picker holding one
 * entity id), `entity_chip_list` (a list of entity ids drawn as chips).
 *
 * Composite kinds:
 *
 *   `{ kind: 'object', path, label, fields, nullable?, defaultVal?, addLabel? }`
 *     a nested object group. `nullable` renders the "no value yet" affordance and
 *     the button takes its text from `addLabel`, falling back to the label.
 *   `{ kind: 'collection', path, label, itemFields, itemKey?, makeItem?, addLabel?,
 *     fixedCount?, layout?, hint?, cardLayout? }`
 *     an array of objects, with its own add/remove controls. `addLabel` sets the
 *     add row's wording where the derived `新增<first word>` would drift from the
 *     design's own wording. `layout: 'table'` draws the rows as an editable table
 *     instead of one card per row (frame 06's 成长阶梯 and frame 20's 境界阶梯);
 *     `hint` adds the rule line the design puts under the control. `cardLayout:
 *     'stacked'` makes the card a bare stacked form: it draws no head row at all
 *     and its body is one full-width field per line, instead of a head plus the
 *     uniform grid the other collections use (the 世界法则 rule card).
 *
 * Flags any entry may carry:
 *
 *   `half: true`      claim one column of the two-column field grid instead of
 *                     spanning both, which is how the design pairs short fields
 *                     (题材 beside 受众, the four relation descriptors).
 *   `quarter: true`   claim a quarter of the four-column grid (frame 06's 题材).
 *   `stacked: true`   put the label above the control rather than beside it.
 *   `segmented: true` draw a closed three-value `enum` as a segmented control
 *                     rather than a dropdown (frame 06's 层级). `'filled'` draws the
 *                     variant frame 10's 优先级 uses: equal full-width segments whose
 *                     active one is solid accent.
 *   `unit: '章'`      draw a `number` as the narrow centred box its frame draws,
 *                     followed by the unit word, instead of a full-width cell.
 *   `seeded: true`    the row's value is written by `makeItem`, not by the author,
 *                     so an untouched row still counts as empty in the completion
 *                     counter.
 *   `decorate`        compose a row's header text from the record (relations build
 *                     a readable sentence); without it the header is the id.
 *   `entityPrefix`    restrict an entity picker's candidates to one id prefix.
 *   `toneFrom`        take a `rating` cell's colour from a sibling field's value
 *                     rather than the panel accent (frame 06's 强度).
 *   `flatten: true`   a layout-only wrapper: drop this block's own frame and hoist
 *                     its children into the parent grid, keeping their data paths.
 *   `columns: N`      a collection's cards pack N across instead of stacking
 *                     (frame 06's three relation cards).
 *
 * Adding a spec here is what makes its fields exist; `tests/canon-entity-views.test.mjs`
 * compares this table against the Host's own spec declarations, so a field that is
 * in the contract but not in this table fails the suite instead of silently
 * degrading to the JSON fallback the way `world`, `relations` and `blueprint` did.
 */
/**
 * The muted footer line a canon form ends with, by spec.
 *
 * Frames 16 and 20 used to close the entity forms with a rule about the entity ids
 * their reference pickers store, and frame 12 drew a beside panel titled
 * 引用字段为什么必须是选择器. Both restated a guarantee the picker already keeps — it
 * only offers entities whose prefix matches the field — so they were removed. What
 * survives is frame 22, whose rule the controls genuinely cannot express: the thread
 * id is read by a person, so it must say what the thread is. A spec absent from this
 * table draws no footer, which is what the mockups show.
 */
const CANON_FORM_FOOTERS = {
  foreshadowing: '线索编号必须语义化，不能是机器哈希——它要让人一眼看出这条线索讲的是什么。',
}

/**
 * The unit each category's head states its tally in.
 *
 * Frame 10 reads `伏笔资产 · 2 条`, frame 06 `势力与空间 · 7 处`, frame 08
 * `宝物与功法 · 0 件` and frames 09/11/14 `世界与法则 · 2 个条目`. A category absent
 * from this table has no tally in its frame — 角色谱系's head states a completion
 * ratio (`角色谱系 · 6 / 8 已完成`) instead, which this view has no honest way to
 * compute, so it keeps the bare label rather than inventing a count.
 */
const CANON_COUNT_UNITS = {
  factions_locations: '处',
  items_arts: '件',
  world_rules: '个条目',
  foreshadowing: '条',
}

/**
 * The specs whose panel head carries the `N 个字段` badge.
 *
 * Frame 20 draws it on the 功法秘籍 panel and not on the 道具器物 panel beside it, so
 * the badge is a per-spec property rather than something every panel shows. An entry
 * here means "the design draws this badge on that panel"; a spec absent from the set
 * renders only the completion counter.
 */
const FIELD_COUNT_BADGE_SPEC = 'technique'

/**
 * The line frame 20 draws beneath its 境界阶梯 table: the 解锁能力 column names a newly
 * opened behaviour, not a numeric bonus. Only that table carries it — frame 06's
 * 成长阶梯 asks for no such line and the frame draws none (the panel is blank between
 * the last table row and its bottom border), so the hint is not shared with it.
 */
const UNLOCKED_OPTIONS_HINT = '提示：解锁能力请描述新增的行为或能力，而非数值加成。'

/**
 * How many cells wide a Spec's field grid is.
 *
 * Frame 06's 作品信息 panel packs four cells to a row — 书名 beside 副标题, then 前提
 * beside 题材 and 受众 — so its grid is four columns and its descriptors claim half
 * (2 of 4) or a quarter (1 of 4) of the row. Every other Spec keeps the default
 * two-column grid, where the same markers mean 1 of 2.
 */
const FORM_GRID_COLUMNS = { book: 4 }

const CANON_FORMS = {
  book: [
    { path: 'schema', kind: 'readonly', label: '模式 (schema)', hidden: true },
    // Frame 06 names this section's fields 书名 / 副标题 / 前提 / 题材 / 受众 verbatim.
    // The JSON keys are untouched (`title`/`subtitle`/`premise`/`genre`/`audience`);
    // only the display wording and the packing follow the mockup, and
    // the packing deviates from it for 题材 / 受众 as noted at those descriptors.
    { path: 'title', kind: 'text', half: true, label: '书名' },
    { path: 'subtitle', kind: 'text', half: true, label: '副标题' },
    { path: 'premise', kind: 'textarea', rows: 6, half: true, label: '前提' },
    // 题材 and 受众 carry no width marker at all. Frame 06 packed them as two
    // stacked quarter-width cells sharing a row, but at the drawer's width the
    // four-column grid degrades to two, and a quarter of two columns put them side
    // by side — the author asked for them on separate rows. A row with neither
    // `half` nor `quarter` spans the grid (`grid-column: 1 / -1`), so each owns a
    // full row in every grid this panel renders in. `stacked` went with the width:
    // it existed only because a quarter column is too narrow for the inline label.
    { path: 'genre', kind: 'text', label: '题材' },
    { path: 'audience', kind: 'text', label: '受众' },
    // Frame 06 draws 读者承诺 and 创作禁忌 side by side on the row right after 受众, so
    // they stay adjacent here. The fields the frame does not draw (战略主轴, 卖点,
    // 连续性备注) follow below rather than being dropped: they are real editable
    // data, and removing them would break R2 交互可达 for the very panel the frame
    // draws as the canon's editing surface.
    { path: 'reader_promises', kind: 'lines', addLabel: '新增承诺', half: true, label: '读者承诺' },
    {
      path: 'writing_constraints',
      kind: 'object',
      label: '创作约束 (writing_constraints)',
      // Frame 06 draws 创作禁忌 as a peer of 读者承诺 on the same row and gives the
      // wrapper no heading of its own, so the wrapper is flattened into the parent
      // grid. The nesting survives in the data path.
      flatten: true,
      fields: [
        { path: 'taboo', kind: 'lines', addLabel: '新增禁忌', half: true, label: '创作禁忌' },
      ],
    },
    // Frame 11 words these three 战略主轴 / 卖点 / 连续性备注. The parenthesised key
    // stays, as it does on every other descriptor here, so the JSON path remains
    // discoverable in the source; the render choke point strips it from the DOM.
    { path: 'strategic_spine', kind: 'textarea', rows: 4, label: '战略主轴 (strategic_spine)' },
    { path: 'selling_points', kind: 'lines', label: '卖点 (selling_points)' },
    { path: 'continuity_notes', kind: 'lines', label: '连续性备注 (continuity_notes)' },
    // 角色谱系 ranks every row against one character. A work with several
    // protagonists cannot name that one by scanning `role`, so the author names it
    // here. Clearing writes `''` (the EntityChipField spelling for "no reference"),
    // which the reader treats as undeclared and falls back to the scan.
    { path: 'lead_character', kind: 'entity_select', entityPrefix: 'char', label: '第一主角 (lead_character)' },
    // The one benchmark novel this work writes against ("一书一师"). Free text, not an
    // entity reference: the mentor is a book in `corpus/`, not a Canon record. It
    // used to be buried in `continuity_notes`, where no reader could pick it out.
    { path: 'mentor_book', kind: 'text', label: '主对标书 (mentor_book)' },
  ],
  world: [
    { path: 'schema', kind: 'readonly', label: '模式 (schema)', hidden: true },
    {
      path: 'rules',
      kind: 'collection',
      label: '世界法则 (rules)',
      fileLabel: 'canon/world.yaml',
      countNoun: '条法则定义',
      addLabel: '新增法则',
      itemKey: 'id',
      // 世界法则 and 成长阶梯 stack as two full-width rows. Frame 06 packed them
      // into one row (each half the panel grid), but the author found the pair too
      // cramped to edit at that width, so neither block claims a fraction here.

      // The author found the card too cramped to write in: 法则陈述's box was 548px
      // wide but only 58px tall, so a two-row statement already scrolled, 边界与例外
      // sat in a 400px column under an unlabelled box nobody could identify, and every
      // card spent a 40px head row printing `rule_1`. `stacked` drops the head and
      // gives each field the card's full width.
      cardLayout: 'stacked',
      makeItem: (taken) => ({ id: nextPrefixedId('rule', taken), statement: '', category: 'social_and_order', boundary: '' }),
      // Ready-made laws from the corpus. Each entry carries its own category and
      // boundary, so picking one lands a rule that is already bounded — the part a
      // writer most often leaves empty. `presetMatch` asks whether a rule already
      // present is this entry, so a chip dims once its law is in the record.
      presets: PRESET_WORLD.rules,
      presetMatch: (entry, item) => Boolean(item) && item.statement === entry.text,
      presetValue: (entry) => ({ statement: entry.text, category: entry.category, boundary: entry.boundary }),
      itemFields: [
        // The rule's identifier is plumbing the author never chose and cannot act on —
        // the card head used to print `rule_1`, which is why this row is hidden rather
        // than drawn. It stays declared because the Host Spec requires the key and the
        // contract test compares descriptor coverage against it.
        { path: 'id', kind: 'readonly', label: '法则 ID', hidden: true },
        { path: 'statement', kind: 'textarea', rows: 4, label: '法则陈述 (statement)' },
        // `makeItem` seeds this, so it is not author work until they change it.
        { path: 'category', kind: 'enum', enum: 'rule_category', label: '分类 (category)', seeded: true },
        { path: 'boundary', kind: 'textarea', rows: 4, label: '边界与例外 (boundary)' },
      ],
    },
    {
      path: 'progression',
      kind: 'collection',
      label: '成长阶梯 (progression)',
      fileLabel: 'canon/world.yaml',
      countNoun: '条成长轨道',
      // One card per 成长轨道. The world Spec allows several ladders side by side
      // (a work may track 修炼 and 商业 separately), so the block is a collection
      // of tracks and each card owns its own name and its own stage table.
      addLabel: '新增轨道',
      itemKey: 'track_name',
      cardLayout: 'stacked',
      makeItem: () => ({ track_name: '', stages: [] }),

      // Complete ladders from the corpus: a track name plus every rung with what it
      // unlocks and what breaking through costs. Picking one replaces the whole
      // object, because a track name without its stages describes nothing.
      presets: Array.from(new Set(PRESET_PROGRESSION.ladders.map((ladder) => ladder.family))).map((family) => ({
        group: family,
        items: PRESET_PROGRESSION.ladders
          .filter((ladder) => ladder.family === family)
          .map((ladder) => ({
            label: ladder.name,
            ladder,
          })),
      })),
      presetMatch: (entry, value) => Boolean(value) && value.track_name === entry.ladder.track_name,
      presetValue: (entry) => ({
        track_name: entry.ladder.track_name,
        stages: entry.ladder.stages.map((stage) => ({ ...stage })),
      }),

      itemFields: [
        { path: 'track_name', kind: 'text', label: '轨道名称 (track_name)' },
        {
          path: 'stages',
          kind: 'collection',
          label: '阶次 (stages)',
          itemKey: 'rank',
          // Frame 06 draws this one as a four-column table headed exactly
          // 阶次 / 阶段名称 / 解锁能力 / 突破代价. The frame states nothing beneath the
          // table — only frame 20's 境界阶梯 carries the 解锁能力 rule line.
          layout: 'table',
          addLabel: '新增阶段',
          makeItem: (taken) => ({ rank: nextOrdinal(taken), name: '', unlocked_options: '', breakthrough_cost: '' }),
          itemFields: [
            // Auto-assigned by `makeItem`, so an untouched row still reads as empty.
            { path: 'rank', kind: 'number', label: '阶次', seeded: true },
            { path: 'name', kind: 'text', label: '阶段名称' },
            { path: 'unlocked_options', kind: 'textarea', rows: 2, label: '解锁能力' },
            { path: 'breakthrough_cost', kind: 'textarea', rows: 2, label: '突破代价' },
          ],
        },
      ],
    },
  ],
  relations: [
    { path: 'schema', kind: 'readonly', label: '模式 (schema)', hidden: true },
    {
      path: 'relations',
      kind: 'collection',
      label: '关系列表 (relations)',
      addLabel: '新增关系',
      itemKey: 'id',
      // Frame 06 draws the relation cards as three side-by-side columns rather than
      // three stacked full-width cards. `columns` opts the collection into that row;
      // the other card collections keep the stacked treatment the frame gives them.
      columns: 3,
      makeItem: (taken) => ({
        id: nextPrefixedId('rel', taken),
        from: '',
        to: '',
        type: 'alliance',
        direction: 'mutual',
        sentiment: 'positive',
        strength: 3,
        label: '',
        summary: '',
        rationale: '',
        plot_function: '',
      }),
      decorate: (item, entityNameMap) => {
        const fromName = (entityNameMap && entityNameMap.get(item.from)) || item.from || '?'
        const toName = (entityNameMap && entityNameMap.get(item.to)) || item.to || '?'
        const typeLabel = RELATION_TYPE_LABELS[item.type] || item.type || '关联'
        const sentLabel = RELATION_SENTIMENT_LABELS[item.sentiment] || item.sentiment || '中性'
        // The arrow must agree with the relation's own direction: a fixed `──>` printed
        // a right-pointing shaft around a `←` label for `target_to_source`.
        const dirLabel = RELATION_DIRECTION_LABELS[item.direction] || item.direction || '→'
        const arrow = item.direction === 'target_to_source' ? '<──' : '──>'
        return `${fromName} ──[${typeLabel} · ${sentLabel} · ${dirLabel}]${arrow} ${toName}`
      },
      itemFields: [
        { path: 'id', kind: 'readonly', label: '关系 ID' },
        { path: 'from', kind: 'entity_select', label: '源实体 (from)' },
        { path: 'to', kind: 'entity_select', label: '目标实体 (to)' },
        // Frame 06 draws the four descriptors as one row of four cells directly
        // under the header sentence, so the card's grid is four columns wide and
        // each of these claims one. They stack their labels, because a quarter of
        // the card is far too narrow for the inline 8em label column.
        { path: 'type', kind: 'enum', enum: 'relation_type', quarter: true, stacked: true, label: '关系类型', seeded: true },
        { path: 'sentiment', kind: 'enum', enum: 'relation_sentiment', quarter: true, stacked: true, label: '情感倾向', seeded: true },
        { path: 'direction', kind: 'enum', enum: 'relation_direction', quarter: true, stacked: true, label: '方向', seeded: true },
        // The bars take their tone from the sentiment recorded beside them, so the
        // card reads as one judgement instead of a scale next to an unrelated word.
        { path: 'strength', kind: 'rating', max: 5, quarter: true, stacked: true, toneFrom: 'sentiment', label: '强度', seeded: true },
        // Frame 06 pairs these two to a row, each half the card wide.
        { path: 'label', kind: 'text', half: true, stacked: true, label: '显示标签' },
        // Frame 06 draws 关系概述 as a single-line field and only 创作理由 /
        // 情节功能 as the taller ones.
        { path: 'summary', kind: 'text', half: true, stacked: true, label: '关系概述' },
        { path: 'rationale', kind: 'textarea', rows: 2, half: true, stacked: true, label: '创作理由' },
        { path: 'plot_function', kind: 'textarea', rows: 2, half: true, stacked: true, label: '情节功能' },
      ],
    },
  ],
  blueprint: [
    { path: 'schema', kind: 'readonly', label: '模式 (schema)', hidden: true },
    {
      path: 'volumes',
      kind: 'collection',
      label: '分卷规划 (volumes)',
      itemKey: 'id',
      // explicitly rules volume add/remove out of scope: creating or deleting a
      // volume changes how chapters are assigned and renumbers `order`, which is a
      // separate acceptance line. The fields stay editable; the count does not move.
      fixedCount: true,
      itemFields: [
        { path: 'id', kind: 'readonly', label: '分卷 ID' },
        { path: 'order', kind: 'number', label: '分卷序号 (order)' },
        { path: 'status', kind: 'enum', enum: 'volume_status', label: '分卷状态 (status)' },
        { path: 'title', kind: 'text', label: '分卷卷名 (title)' },
        { path: 'summary', kind: 'textarea', rows: 3, label: '分卷摘要 (summary)' },
        { path: 'narrative_goal', kind: 'textarea', rows: 3, label: '叙事目标 (narrative_goal)' },
        { path: 'ending_hook', kind: 'textarea', rows: 2, label: '卷末钩子 (ending_hook)' },
        {
          path: 'climax_payoff',
          kind: 'object',
          nullable: true,
          label: '高潮兑现 (climax_payoff)',
          // names the empty-state affordance "+ 设置高潮兑现": the schema key
          // earns its place beside a field label, but a button that reads
          // "+ 设置高潮兑现 (climax_payoff)" is the schema leaking into an action.
          addLabel: '高潮兑现',
          defaultVal: { promise: '', stakes: '', target_chapter_range: [1, 10], status: 'active' },
          fields: [
            { path: 'promise', kind: 'textarea', rows: 2, label: '核心承诺 (promise)' },
            { path: 'stakes', kind: 'textarea', rows: 2, label: '筹码代价 (stakes)' },
            { path: 'target_chapter_range', kind: 'pair', label: '目标章区间 (target_chapter_range)' },
            { path: 'status', kind: 'enum', enum: 'climax_payoff_status', label: '兑现状态 (status)' },
          ],
        },
      ],
    },
  ],
  character: [
    { path: 'schema', kind: 'readonly', label: '模式 (schema)', hidden: true },
    { path: 'id', kind: 'readonly', label: '角色 ID', hidden: true },
    // The panel is the character's own form, so a readonly row printing 'character'
    // tells the writer nothing the head card has not already said. Hidden rather
    // than deleted: the Host schema marks 'type' required, and the descriptor table
    // must still name every Host field (see canon-entity-views test 2).
    { path: 'type', kind: 'readonly', label: '类型', hidden: true },
    { path: 'name', kind: 'text', label: '姓名 (name)' },
    { path: 'aliases', kind: 'lines', label: '别名 (aliases)' },
    { path: 'role', kind: 'enum', enum: 'role', label: '定位 (role)' },
    { path: 'identity', kind: 'textarea', rows: 2, label: '身份定位 (identity)' },
    {
      path: 'profile',
      kind: 'object',
      label: '档案画像 (profile)',
      // Frame 04 draws the profile as its own inset panel — the only nested block in
      // the mockups with a raised background, a ruled header and a two-column body —
      // and both its columns are tag lists with a picker above them.
      panel: true,
      columns: 2,
      fields: [
        // All four are closed tag vocabularies. The pools live in
        // `views/craft-presets.js`, generated from `scripts/preset-data/` so the
        // workbench, the inception wizard and the writing skill all quote one
        // source. A tag outside the pool cannot be written: the list has no text
        // box, only remove and reorder controls.
        {
          path: 'appearance',
          kind: 'tags',
          label: '外貌特征 (appearance)',
          presets: PRESET_CHARACTER.fields.appearance,
        },
        {
          path: 'speech_style',
          kind: 'tags',
          label: '语言风格 (speech_style)',
          presets: PRESET_CHARACTER.fields.speech_style,
        },
        {
          path: 'personality',
          kind: 'tags',
          label: '性格标签 (personality)',
          presets: PRESET_CHARACTER.fields.personality,
        },
        {
          path: 'capabilities',
          kind: 'tags',
          label: '能力特长 (capabilities)',
          // Both shapes the writer asked for: short nouns to drop in, and the
          // four-slot skeleton the existing records already follow.
          presets: PRESET_CHARACTER.fields.capabilities,
        },
      ],
    },
  ],
  faction: [
    { path: 'schema', kind: 'readonly', label: '模式 (schema)', hidden: true },
    { path: 'id', kind: 'readonly', label: '势力 ID', hidden: true },
    // Same reason as the character spec above: this panel is the entity's own
    // form, so a row printing its own type repeats the head card. Hidden, not deleted —
    // the Host schema marks 'type' required and the descriptor table must name every field.
    { path: 'type', kind: 'readonly', label: '类型', hidden: true },
    { path: 'name', kind: 'text', label: '名称 (name)' },
    { path: 'aliases', kind: 'lines', label: '别名 (aliases)' },
    { path: 'tier', kind: 'enum', enum: 'faction_tier', segmented: true, label: '层级' },
    // Frame 16 names this field 统领.
    { path: 'leader_id', kind: 'entity_select', entityPrefix: 'char', label: '统领' },
    { path: 'headquarters_id', kind: 'entity_select', entityPrefix: 'loc', label: '据点' },
    { path: 'description', kind: 'textarea', rows: 3, label: '势力描述 (description)' },
    { path: 'goals', kind: 'lines', addLabel: '新增目标', label: '核心目标 (goals)' },
  ],
  location: [
    { path: 'schema', kind: 'readonly', label: '模式 (schema)', hidden: true },
    { path: 'id', kind: 'readonly', label: '空间 ID', hidden: true },
    // Same reason as the character spec above: this panel is the entity's own
    // form, so a row printing its own type repeats the head card. Hidden, not deleted —
    // the Host schema marks 'type' required and the descriptor table must name every field.
    { path: 'type', kind: 'readonly', label: '类型', hidden: true },
    { path: 'name', kind: 'text', label: '名称 (name)' },
    { path: 'aliases', kind: 'lines', label: '别名 (aliases)' },
    { path: 'world_scope', kind: 'enum', enum: 'world_scope', segmented: true, label: '世界范畴' },
    { path: 'parent_location_id', kind: 'entity_select', entityPrefix: 'loc', label: '上级空间' },
    { path: 'controlling_faction_id', kind: 'entity_select', entityPrefix: 'faction', label: '所属势力' },
    { path: 'description', kind: 'textarea', rows: 3, label: '空间描述 (description)' },
    { path: 'environment', kind: 'textarea', rows: 2, label: '环境风貌 (environment)' },
  ],
  item: [
    { path: 'schema', kind: 'readonly', label: '模式 (schema)', hidden: true },
    { path: 'id', kind: 'readonly', label: '道具 ID', hidden: true },
    // Same reason as the character spec above: this panel is the entity's own
    // form, so a row printing its own type repeats the head card. Hidden, not deleted —
    // the Host schema marks 'type' required and the descriptor table must name every field.
    { path: 'type', kind: 'readonly', label: '类型', hidden: true },
    { path: 'name', kind: 'text', label: '名称 (name)' },
    { path: 'aliases', kind: 'lines', label: '别名 (aliases)' },
    { path: 'tier', kind: 'enum', enum: 'item_tier', half: true, label: '品阶 (tier)' },
    { path: 'category', kind: 'enum', enum: 'item_category', half: true, label: '类别 (category)' },
    { path: 'initial_owner', kind: 'entity_select', entityPrefix: 'char', label: '初始归属 (initial_owner)' },
    { path: 'faction_id', kind: 'entity_select', entityPrefix: 'faction', label: '归属势力 (faction_id)' },
    { path: 'capabilities', kind: 'lines', addLabel: '新增效用', label: '功能效用 (capabilities)' },
    { path: 'constraints', kind: 'lines', addLabel: '新增代价', label: '限制代价 (constraints)' },
    { path: 'description', kind: 'textarea', rows: 3, label: '器物描述 (description)' },
    { path: 'status', kind: 'enum', enum: 'item_status', label: '状态 (status)' },
  ],
  technique: [
    { path: 'schema', kind: 'readonly', label: '模式 (schema)', hidden: true },
    { path: 'id', kind: 'readonly', label: '功法 ID', hidden: true },
    // Same reason as the character spec above: this panel is the entity's own
    // form, so a row printing its own type repeats the head card. Hidden, not deleted —
    // the Host schema marks 'type' required and the descriptor table must name every field.
    { path: 'type', kind: 'readonly', label: '类型', hidden: true },
    { path: 'name', kind: 'text', label: '名称 (name)' },
    { path: 'aliases', kind: 'lines', label: '别名 (aliases)' },
    { path: 'tier', kind: 'enum', enum: 'technique_tier', label: '品阶 (tier)' },
    // Frame 20: "a 修习者 list of two entity chips each with an indigo circle glyph, a
    // Chinese character name, closed by a dashed add row". The field holds entity ids — the 战力与资产 panel resolves them to find who
    // practises this technique — so it is edited as references rather than as free
    // text, where one mistyped character would break that lookup silently.
    { path: 'practitioners', kind: 'entity_chip_list', entityPrefix: 'char', addLabel: '新增修习者', label: '修习者 (practitioners)' },
    {
      path: 'stages',
      kind: 'collection',
      label: '境界阶梯 (stages)',
      itemKey: 'stage',
      // Frame 20 draws this as "an editable table with three columns headed 阶次,
      // 名称, 解锁能力", each 解锁能力 cell describing a newly opened behaviour, with a
      // hint line beneath the table stating that rule.
      layout: 'table',
      addLabel: '新增境界',
      hint: UNLOCKED_OPTIONS_HINT,
      makeItem: (taken) => ({ stage: nextOrdinal(taken), name: '', unlocked_options: '' }),
      itemFields: [
        // Auto-assigned by `makeItem`, so an untouched row still reads as empty.
        { path: 'stage', kind: 'number', label: '阶次', seeded: true },
        { path: 'name', kind: 'text', label: '名称' },
        { path: 'unlocked_options', kind: 'textarea', rows: 2, label: '解锁能力' },
      ],
    },
    // Frame 20 names these 施展代价 and 克制机制.
    { path: 'cost', kind: 'lines', addLabel: '新增代价', label: '施展代价 (cost)' },
    { path: 'counter', kind: 'lines', addLabel: '新增克制', label: '克制机制 (counter)' },
    { path: 'description', kind: 'textarea', rows: 3, label: '功法心诀/描述 (description)' },
  ],
  foreshadowing: [
    { path: 'schema', kind: 'readonly', label: '模式 (schema)', hidden: true },
    // Frame 10 opens the 伏笔档案 body at 标题 and never draws the thread's own id as
    // a row; the id is on the record's panel head as its file path instead. The
    // descriptor stays declared because the Host SPECS alignment table requires every
    // spec field to have one, and a hidden descriptor draws no row.
    { path: 'id', kind: 'readonly', label: '伏笔 ID', hidden: true },
    { path: 'title', kind: 'text', label: '标题 (title)' },
    {
      path: 'description',
      kind: 'textarea',
      rows: 3,
      label: '描述 (description)',
    },
    // Frame 10 draws 优先级 as a three-way segmented control (低 / 中 / 高) whose active
    // segment is solid accent, and sets the 类别 dropdown beside it on the same row, so
    // each claims one column of the field grid rather than a full row.
    { path: 'priority', kind: 'enum', enum: 'foreshadowing_priority', segmented: 'filled', half: true, label: '优先级 (priority)' },
    { path: 'category', kind: 'enum', enum: 'foreshadowing_category', half: true, label: '类别 (category)' },
    // Frame 15 words the dashed row "+ 关联新实体" on this field; every other
    // multi-reference keeps the primitive's generic 新增引用.
    { path: 'related_entity_ids', kind: 'entity_select_multi', entityPrefix: null, addLabel: '关联新实体', label: '关联实体 (related_entity_ids)' },
    {
      path: 'target',
      kind: 'object',
      label: '闭合目标 (target)',
      // Frame 10 recesses this group into the page colour rather than the panel colour.
      inset: true,
      fields: [
        { path: 'expected_before_chapter', kind: 'number', unit: '章', label: '预期闭合章 (expected_before_chapter)' },
        // Frame 10 draws the payoff point as "a narrow number box followed by the
        // unit word 章"; the volume row is the same shape with 卷. A work whose
        // blueprint fixes no chapter numbers plans in volumes, so this is the row
        // it can actually fill in — the two are peers and either may stand alone.
        { path: 'expected_before_volume', kind: 'number', unit: '卷', label: '预期闭合卷 (expected_before_volume)' },
      ],
    },
    {
      path: 'declared_not_planted',
      kind: 'bool',
      label: '仅声明未铺设 (declared_not_planted)',
      rule: '当全书任何事件尚未提及此伏笔时，该项必须保持开启，否则校验巡检将报阻断；开启表示该伏笔属于有意未铺设的设定蓝图。',
    },
  ],
}

/**
 * Decide whether one descriptor's value is still empty.
 *
 * A nested `object` counts as empty when every field inside it is empty: the panel
 * renders the block either way, so treating a present-but-blank object as filled
 * would make the counter claim a field is complete while the form shows nothing in
 * it — the count and the amber strip would then contradict the visible form.
 *
 * @param {object} desc - the descriptor being measured.
 * @param {*} value - its current value.
 * @returns {boolean} true when nothing has been filled in.
 */
function isFieldEmpty(desc, value) {
  if (desc && desc.kind === 'object' && Array.isArray(desc.fields)) {
    return desc.fields.every((child) => isFieldEmpty(child, getByPath(value, child.path)))
  }
  // A tag field holds a list, but a record written before the field became one
  // holds a single string. Both mean "one tag chosen" here, and an empty string
  // still means nothing was chosen.
  if (desc && desc.kind === 'tags' && typeof value === 'string') return value.trim() === ''
  if (value === undefined || value === null || value === '') return true
  if (Array.isArray(value)) {
    // A collection is empty when it has no rows, and a row that exists but carries
    // nothing the author typed still counts as empty. Only the row's *editable* cells
    // are consulted: `makeItem` seeds the id (and a default enum) so the row has a
    // stable key, and counting those would report a freshly-added blank row as
    // finished the moment the add button was pressed.
    // `seeded` marks a cell the row is created with (an auto-assigned 阶次, a
    // defaulted 分类). Its presence is not evidence the author filled the row, so it
    // is skipped the same way a readonly cell is — otherwise pressing the add button
    // would immediately report the new row as finished.
    const editableFields = (desc && Array.isArray(desc.itemFields))
      ? desc.itemFields.filter((field) => field && field.kind !== 'readonly' && field.seeded !== true)
      : null
    return value.length === 0 || value.every((row) => {
      if (row === null || row === undefined || row === '') return true
      if (typeof row !== 'object') return false
      if (editableFields) return editableFields.every((field) => isFieldEmpty(field, getByPath(row, field.path)))
      return Object.values(row).every((cell) => (
        cell === '' || cell === null || (Array.isArray(cell) && cell.length === 0)
      ))
    })
  }
  return false
}

/**
 * Expand `flatten` wrappers into their children, rewriting each child's path to the
 * full one it writes to.
 *
 * A `flatten` descriptor is a layout-only wrapper: frame 06 draws 创作禁忌 as a peer
 * of 读者承诺, but the Spec nests it at `writing_constraints.taboo`. Flattening here
 * keeps the data path intact while letting the field sit in the parent grid.
 *
 * Both the renderer and the completion counter need the same expansion — the counter
 * must count what the panel shows, or the two disagree on `N / M 已完成` — so they
 * share this one function rather than each walking the list their own way.
 *
 * @param {Array<object>} fields - descriptors as declared by the Spec.
 * @returns {Array<object>} descriptors with wrappers replaced by their children.
 */
function flattenFieldDescriptors(fields) {
  const flat = []
  for (const desc of (Array.isArray(fields) ? fields : [])) {
    if (!desc) continue
    if (desc.flatten && Array.isArray(desc.fields)) {
      for (const child of desc.fields) flat.push({ ...child, path: `${desc.path}.${child.path}` })
    } else {
      flat.push(desc)
    }
  }
  return flat
}

/**
 * Count how many of a form's fields already carry a value, and name the first one
 * that does not (frames 16/20 draw `6 / 7 已完成` and an amber strip naming a field
 * that is genuinely still empty).
 *
 * Only fields the author can fill are counted: `readonly` descriptors (the schema
 * banner, the entity id, the type) are not the author's to complete, so including
 * them would inflate the numerator with values nobody wrote.
 *
 * @param {Array<object>} fields - the spec's top-level descriptors.
 * @param {object} formData - the record being edited.
 * @returns {{filled: number, total: number, missing: Array<string>}} counts and the
 *   labels of the empty fields, in form order.
 */
function countCompletion(fields, formData) {
  const all = flattenFieldDescriptors(fields)
  const editable = all.filter((desc) => desc.kind !== 'readonly')
  const missing = []
  let filled = 0
  for (const desc of editable) {
    // The strip names the field to the writer, so it uses the same label the form
    // draws — with the descriptor's `键名 (key)` gloss stripped, exactly as
    // `renderFormField` does. Pushing the raw label put `别名 (aliases)` on screen.
    if (isFieldEmpty(desc, getByPath(formData, desc.path))) missing.push(stripLabelGloss(desc.label || desc.path))
    else filled += 1
  }
  // `total` is what the counter divides by, so it counts only what the author can
  // fill. `fieldCount` is the panel's own size and includes the readonly rows (the
  // id, the type), because frame 20's badge reports how many fields the panel
  // carries rather than how much work is left. A hidden descriptor draws no row,
  // so it is not one of the fields the badge is counting.
  return { filled, total: editable.length, fieldCount: all.filter((desc) => !desc.hidden).length, missing }
}

/**
 * The preset chip rows themselves, with the used-state and the insertion left to the
 * caller. Every field that offers a vocabulary differs in what "already used" means
 * and in what pressing a chip does — a `lines` field appends a row, a textarea
 * replaces its text, a collection appends a whole record — so the chip's appearance
 * and the three callbacks that decide its behaviour are separated here.
 *
 * @param {Array<{group: string, items: Array<string|object>}>} groups - the vocabulary.
 * @param {(item: string|object) => boolean} isUsed - whether this chip is spent.
 * @param {(item: string|object) => void} onPick - what pressing an unspent chip does.
 * @param {string} fieldKey - the field path, exposed as `data-dn-preset` for tests.
 */
function renderPresetButtons(groups, isUsed, onPick, fieldKey) {
  return h('div', { className: 'flex flex-col gap-2', 'data-dn-preset': fieldKey },
    groups.map((group) => h('div', { key: group.group, className: 'flex flex-wrap items-center gap-1.5' },
      h('span', { className: 'text-[11px] text-ink-3 shrink-0' }, group.group),
      ...group.items.map((item) => {
        // A short tag is written as a bare string; only a skeleton needs the object
        // shape, because the words on its chip are not the words it inserts.
        const label = item.label || item
        const used = isUsed(item)
        return h('button', {
          key: label,
          type: 'button',
          className: 'appearance-none px-2 py-0.5 rounded border text-[11px] transition-colors ' + (used
            ? 'border-line bg-bg text-ink-4 cursor-not-allowed'
            : 'border-line bg-raised text-ink-2 hover:text-ink hover:border-line-strong'),
          disabled: used,
          'data-dn-preset-chip': label,
          title: used ? '已采用' : label,
          onClick: () => onPick(item),
        }, label)
      })
    ))
  )
}

/**
 * The preset chips a `lines` field offers above its rows. A chip appends its text as a
 * new row and disables itself once that text is in the list, because the list is the
 * record and two identical rows would be two claims. `item.text` is what gets appended
 * when the chip's own label would make a poor row: a skeleton template reads
 * 金手指（四段式） on the chip but inserts the four slots it stands for.
 */
function renderPresetChips(groups, rows, onChange, fieldKey) {
  const inserted = (item) => item.text || item.label || item
  return renderPresetButtons(
    groups,
    (item) => rows.indexOf(inserted(item)) !== -1,
    (item) => onChange(rows.concat([inserted(item)])),
    fieldKey,
  )
}

/**
 * The tag picker a profile field offers: the record's own tags pinned on top, the
 * whole pool below them behind folding group headers.
 *
 * Three things separate this from `renderPresetChips`. A selected word stays in
 * the pool and is drawn as selected, so the panel shows what the record already
 * carries without the author reading down to the list; pressing a selected word
 * takes it back out, because a tag that can be added but never removed is a trap;
 * and the pool is the only way in — there is no free-text row, so a word the pool
 * does not carry cannot enter the record.
 *
 * The pool is 88–95 words per field and every one of them used to be on screen at
 * once, which made two questions expensive to answer: what does this record say,
 * and where is the word I want. The pinned row answers the first — the record's
 * own tags are the only part of the control that is about this character, so they
 * sit above the fold rather than wherever in the pool they happen to fall. The
 * folding headers and the filter answer the second.
 *
 * The chip's resting and hover classes are frame 04's own (`px-2 py-0.5 rounded
 * border border-line bg-panel text-[11px] text-ink-2
 * hover:border-accent hover:text-accent`). The frame has no selected state
 * to copy — it draws a record that has no tags yet — so a selected chip fills with
 * the accent instead of only outlining it.
 *
 * @param {{groups: Array<{group: string, items: Array<string|object>}>, rows: string[], onChange: (next: string[]) => void, fieldKey: string}} props
 * @returns {object} React element.
 */
function TagPicker({ groups, rows, onChange, fieldKey }) {
  const inserted = (item) => item.text || item.label || item
  // Every pool value, so a chosen word is drawn where it was chosen.
  const poolValues = []
  for (const group of groups) for (const item of group.items) poolValues.push(inserted(item))
  // A record written before this field became a tag list holds prose here. It is
  // not in any pool, so no chip can represent it — but it is still in the file and
  // still saved, so hiding it would leave the author with content she cannot see
  // or take out. It gets its own group instead, drawn as the same selected chip,
  // so the field reads as one row of chips no matter how old the record is.
  const outside = rows.filter((row) => poolValues.indexOf(row) === -1)

  const [query, setQuery] = React.useState('')
  const [opened, setOpened] = React.useState({})
  const needle = query.trim()
  // A search opens every group: the matches are the answer, and leaving them
  // behind a closed header would hide the thing the author just asked for.
  const isOpen = (name) => (needle ? true : Boolean(opened[name]))
  const toggle = (name) => setOpened((prev) => ({ ...prev, [name]: !prev[name] }))

  const chip = (label, value, on) => h('button', {
    key: label,
    type: 'button',
    className: 'appearance-none px-2 py-0.5 rounded border text-[11px] transition-colors cursor-pointer '
      + (on
        ? 'border-accent bg-accent/10 text-accent'
        : 'border-line bg-panel text-ink-2 hover:border-accent hover:text-accent'),
    'data-dn-preset-chip': label,
    'data-dn-tag-selected': on ? 'true' : 'false',
    title: on ? '点击取消选择' : label,
    onClick: () => onChange(on
      ? rows.filter((row) => row !== value)
      : rows.concat([value])),
  }, label)

  // One group: a header that folds it, then its chips. The pairs are filtered
  // before the block is built so a group with no match drops out entirely instead
  // of leaving an empty box with a header on it.
  const groupBlock = (name, pairs) => {
    const shown = needle ? pairs.filter((pair) => pair.label.indexOf(needle) !== -1) : pairs
    if (!shown.length) return null
    const expanded = isOpen(name)
    // Counted over every pair, not over the matches, because the highlight is a
    // property of the group rather than of the search: a group that holds two of
    // the record's tags keeps saying so while a filter hides those two.
    const chosen = pairs.filter((pair) => pair.on).length
    return h('div', { key: name, className: 'flex flex-col', 'data-dn-preset-group': name },
      h('button', {
        type: 'button',
        className: 'appearance-none w-full flex items-center justify-between gap-2 text-left text-[11px] py-1 border-b border-line transition-colors cursor-pointer '
          + (chosen
            ? 'text-accent'
            : 'text-ink-2 hover:text-ink'),
        'data-dn-preset-group-header': name,
        // The folded state is where this earns its keep: with every group closed,
        // the accent name and the count are the only thing saying which groups
        // already hold part of this character.
        'data-dn-preset-group-chosen': String(chosen),
        'aria-expanded': expanded ? 'true' : 'false',
        onClick: () => toggle(name),
      },
        h('span', { className: 'flex items-center gap-1.5 min-w-0' },
          h('span', { className: 'truncate' }, name),
          chosen
            ? h('span', {
              className: 'shrink-0 rounded-full bg-accent/10 px-1.5 text-[10px] text-accent',
            }, '已选 ' + String(chosen))
            : null,
        ),
        h('span', { className: 'text-ink-3 shrink-0' }, String(shown.length)),
      ),
      // A folded group keeps its chips in the tree and hides them with layout
      // instead. That is what buys the height back, since a hidden box costs no
      // space, while the control stays one flat list of chips for anything that
      // walks the tree rather than looking at it.
      h('div', { className: expanded ? 'flex flex-wrap gap-1.5 pt-1.5 pb-1' : 'hidden' },
        ...shown.map((pair) => pair.node)),
    )
  }

  const pairsOf = (items) => items.map((item) => {
    const label = item.label || item
    const on = rows.indexOf(inserted(item)) !== -1
    return { label, on, node: chip(label, inserted(item), on) }
  })

  return h('div', { className: 'flex flex-col gap-1.5', 'data-dn-preset': fieldKey },
    // The record's own tags, pinned above the pool. This is the only part of the
    // control that answers what this character says, and at 88–95 words a field it
    // is the one part that must not be somewhere in the middle of the scroll.
    h('div', {
      className: 'flex flex-wrap items-center gap-1.5 pb-1.5 border-b border-line',
      'data-dn-preset-selected': String(rows.length),
    },
      h('span', { className: 'text-[11px] text-ink-3 shrink-0' }, '已选 ' + String(rows.length)),
      rows.length === 0
        ? h('span', { className: 'text-[11px] text-ink-4' }, '（未选）')
        : rows.map((row) => chip(row, row, true)),
    ),
    h('input', {
      type: 'text',
      className: 'w-full rounded border border-line bg-panel px-2 py-1 text-[11px] text-ink outline-none focus:border-accent transition-colors',
      placeholder: '筛选标签',
      value: query,
      'data-dn-preset-filter': fieldKey,
      onChange: (e) => setQuery(e.target.value),
    }),
    groups.map((entry) => groupBlock(entry.group, pairsOf(entry.items))),
    // Legacy prose is filed here rather than dropped, and it is also on the pinned
    // row above, so this group folds like any other and its header never lies.
    outside.length ? groupBlock('其他', pairsOf(outside)) : null,
  )
}

function renderFormField(desc, formData, updateField, context, prefix = '') {
  // A descriptor the author must not see is declared but never drawn. The table
  // is the Host-SPECS alignment contract, so the record's own schema row cannot be
  // deleted from it — and `novel.book.v2` is plumbing the author neither reads
  // nor edits, which is why it is hidden rather than drawn as a readonly row.
  if (desc.hidden) return null
  const fullPath = prefix ? `${prefix}.${desc.path}` : desc.path
  const val = getByPath(formData, fullPath)
  // Frame 06 labels its fields with the bare Chinese noun (`书名`, `前提`, `强度`);
  // no frame in `prompts.json` writes a `键名 (key)` gloss. The descriptors carry the
  // gloss so the JSON key stays discoverable in the source, and it is stripped here —
  // the one place every label reaches the DOM through — rather than at 192 call sites.
  const label = stripLabelGloss(desc.label || desc.path)
  const key = fullPath

  // Field packing follows frame 06, which sizes a cell by how much of the ROW it
  // takes (书名 half) and separately decides where the label sits. The two are
  // independent markers — 前提 keeps an inline label at half width — so
  // `half`/`quarter` only set the width and `stacked` only moves the label above
  // the control. Which grid those fractions resolve against is the host list's
  // business: half a row is 1 of 2 columns by default and 2 of 4 in the
  // four-column grid. A cell with neither marker spans every column, which is how
  // 题材 and 受众 are held on separate rows.
  // Frame 04/08/09/10/13/14 draw every field as a label above its control, so the row
  // is a column: the frame's own cell class. The legacy placement markers stay because
  // they are what the surrounding grid resolves the cell's width against — the row's own
  // display does not affect where the grid puts it.
  const rowClass = 'dn-chapter-meta-row flex flex-col items-stretch gap-1.5'
    + (desc.quarter ? ' is-quarter' : desc.half ? ' is-half' : '')
    + (desc.stacked ? ' is-stacked' : '')

  // The frame's field label: 12px, medium, secondary. The stylesheet's own dt rule is
  // overridden by these utilities rather than deleted, so the list container's column
  // maths (which reads the dt width) still resolves.
  const labelClass = 'w-auto text-xs font-medium text-ink-2'

  if (desc.kind === 'readonly') {
    return h('div', { key, className: rowClass },
      h('dt', { className: labelClass }, label),
      h('dd', null, h('span', { className: 'dn-meta' }, String(val ?? '')))
    )
  }

  if (desc.kind === 'text') {
    return h('div', { key, className: rowClass },
      h('dt', { className: labelClass }, label),
      h('dd', null, h(TextField, {
        label,
        value: val ?? '',
        onChange: (v) => updateField(fullPath, v),
        grow: true,
      }))
    )
  }

  if (desc.kind === 'number') {
    const input = h(TextField, {
      label,
      type: 'number',
      value: (val !== undefined && val !== null) ? String(val) : '',
      // Emptying the box removes the key rather than writing `null`. For the one
      // genuinely optional integer (`target.expected_before_chapter`) the Host
      // accepts both, but an absent key is the honest representation of "not set"
      // and keeps the written YAML free of `null`s the Spec never asked for.
      // Every other number this editor renders is a *required* Spec field
      // (`progression.stages[].rank`, `volumes[].order`, `stages[].stage`) and is
      // rejected either way — `schema_type_mismatch` for `null`,
      // `schema_missing_field` for absent — so clearing one cannot save; the
      // editor offers no way to unset a value the Spec requires.
      onChange: (v) => (v === '' ? context.clearField(fullPath) : updateField(fullPath, Number(v) || 0)),
      grow: !desc.unit,
    })
    // Frame 10 draws 预期闭合章 as "a narrow number box followed by the unit word 章",
    // not as a full-width cell: the quantity is a chapter ordinal, so the unit belongs
    // beside the box rather than in the label.
    if (desc.unit) {
      return h('div', { key, className: rowClass },
        h('dt', { className: labelClass }, label),
        h('dd', null, h('div', { className: 'flex items-center gap-2' },
          h('span', { className: 'w-20 flex-none' }, input),
          h('span', { className: 'text-xs text-ink-2' }, desc.unit))))
    }
    return h('div', { key, className: rowClass },
      h('dt', { className: labelClass }, label),
      h('dd', null, input))
  }

  if (desc.kind === 'rating') {
    // Frame 06 draws 强度 as five segmented bars rather than a number box, and it
    // is a bounded 1-5 scale, so the segments are the control: clicking the nth bar
    // sets n, clicking the bar already holding the current value clears the field.
    // The clear deletes the key rather than writing `null`, because the Host
    // rejects `null` for this non-nullable integer field (see `unsetByPath`).
    // The bars carry the label as their group name so the scale stays reachable to
    // assistive tech, which a bare row of divs would not be.
    const max = desc.max || 5
    const current = Number(val) || 0
    // Frame 06 paints the five bars teal / amber / red per card, following the card's
    // 情感倾向. The map already exists — the relation network draws its edges and its
    // legend from it — so this reads that single source rather than declaring a
    // second palette that could drift from it.
    const tone = desc.toneFrom ? getByPath(formData, prefix ? `${prefix}.${desc.toneFrom}` : desc.toneFrom) : null
    const toneColor = tone && typeof SENTIMENT_COLORS === 'object' ? SENTIMENT_COLORS[tone] : null
    return h('div', { key, className: rowClass },
      h('dt', { className: labelClass }, label),
      h('dd', null, h('div', {
        className: 'flex items-center gap-1',
        role: 'group',
        'aria-label': label,
        'data-dn-rating': String(current),
        ...(toneColor ? { 'data-dn-rating-tone': tone } : {}),
        style: toneColor ? { '--dn-rating-tone': toneColor } : undefined,
      }, Array.from({ length: max }, (_, index) => {
        const step = index + 1
        return h('button', {
          key: `${key}.${step}`,
          type: 'button',
          className: 'appearance-none w-6 h-6 rounded text-[11px] border transition-colors ' + (step <= current
            ? 'border-accent bg-accent text-accent-ink font-semibold'
            : 'border-line bg-raised text-ink-3 hover:border-line-strong'),
          'aria-label': `${label} ${step}`,
          'aria-pressed': step <= current ? 'true' : 'false',
          onClick: () => (step === current ? context.clearField(fullPath) : updateField(fullPath, step)),
        })
      })))
    )
  }

  if (desc.kind === 'bool') {
    const isChecked = Boolean(val)
    const ruleSentence = desc.rule
      || '当全书任何事件尚未提及此伏笔时，该项必须保持开启，否则校验巡检将报阻断；开启表示该伏笔属于有意未铺设的设定蓝图。'

    return h('div', {
      key,
      className: 'dn-span-all my-3 p-2.5 border border-line rounded-[6px] bg-panel flex flex-col gap-1.5',
    },
      h('div', { className: 'flex items-center justify-between' },
        h('span', { className: 'text-xs font-semibold text-ink' }, label),
        h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': isChecked ? 'true' : 'false',
          'aria-label': label,
          onClick: () => updateField(fullPath, !isChecked),
          className: 'appearance-none w-8 h-[18px] rounded-full p-0.5 box-border inline-flex items-center cursor-pointer transition-colors duration-150 ' + (isChecked ? 'bg-accent justify-end' : 'bg-line justify-start'),
        },
          h('span', {
            className: 'w-3.5 h-3.5 rounded-full pointer-events-none ' + (isChecked ? 'bg-bg' : 'bg-ink-2'),
            style: { boxShadow: '0 1px 2px rgba(0, 0, 0, 0.25)' },
          })
        )
      ),
      ruleSentence
        ? h('div', { className: 'text-[11px] leading-snug text-ink-2' }, ruleSentence)
        : null
    )
  }

  if (desc.kind === 'pair') {
    const arr = Array.isArray(val) ? val : [0, 0]
    return h('div', { key, className: rowClass },
      h('dt', { className: labelClass }, label),
      h('dd', null, h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
        h(TextField, {
          label: `${label} 起始`,
          type: 'number',
          value: arr[0] !== undefined ? String(arr[0]) : '',
          onChange: (v) => updateField(fullPath, [v === '' ? 0 : Number(v), arr[1] ?? 0]),
          grow: true,
        }),
        h('span', null, '至'),
        h(TextField, {
          label: `${label} 结束`,
          type: 'number',
          value: arr[1] !== undefined ? String(arr[1]) : '',
          onChange: (v) => updateField(fullPath, [arr[0] ?? 0, v === '' ? 0 : Number(v)]),
          grow: true,
        }),
      ))
    )
  }

  if (desc.kind === 'textarea') {
    // A prose field (外貌, 对白声线, 伏笔描述) has no rows to append to, so its chips
    // write the whole value: a skeleton the author then edits in place.
    //
    // A preset may also be a whole record rather than one field: a 伏笔 template is
    // a title, a description, a category and a priority at once. Such an entry
    // carries `record` — sibling fields keyed relative to the record — and picking
    // it writes them together, so the form never shows a template's description
    // under the previous title. Sibling paths are derived from this field's own
    // path, which keeps the descriptor working whether the record is top level or
    // nested inside another object.
    const text = val ?? ''
    const siblingPath = (key) => (fullPath.includes('.')
      ? fullPath.slice(0, fullPath.lastIndexOf('.') + 1) + key
      : key)
    const isUsed = (item) => (item.record
      ? Object.entries(item.record).every(([key, value]) => getByPath(formData, siblingPath(key)) === value)
      : text === (item.text || item.label || item))
    const onPick = (item) => {
      if (item.record) {
        context.updateFields(Object.entries(item.record).map(([key, value]) => [siblingPath(key), value]))
        return
      }
      updateField(fullPath, item.text || item.label || item)
    }
    return h('div', { key, className: rowClass },
      h('dt', { className: labelClass }, label),
      h('dd', null,
        desc.presets
          ? renderPresetButtons(desc.presets, isUsed, onPick, fullPath)
          : null,
        h(TextArea, {
          label,
          value: text,
          onChange: (v) => updateField(fullPath, v),
          rows: desc.rows || 4,
          grow: true,
        })
      )
    )
  }

  if (desc.kind === 'tags') {
    // The four profile fields. The pool is the whole control: pressing a chip
    // selects it, pressing it again takes it back out. There is no second list
    // below, because a tag shown twice — once as a chip and once as a row — asks
    // the author to check two places to answer "what does this record say".
    //
    // A record written before this kind existed holds one prose string. It is
    // carried as a tag in the picker's 其他 group so the author can still see and
    // remove it, and it is saved back as a string until the list is actually
    // changed — an untouched record must not be rewritten into a different shape
    // just because it was opened.
    const rows = Array.isArray(val) ? val : (val ? [String(val)] : [])
    return h('div', { key, className: rowClass },
      h('dt', { className: labelClass }, label),
      h('dd', null,
        desc.presets
          ? h(TagPicker, {
            groups: desc.presets,
            rows,
            onChange: (next) => updateField(fullPath, next),
            fieldKey: fullPath,
          })
          : null
      )
    )
  }

  if (desc.kind === 'lines') {
    // Frames 06/16/20 render these as one row per line, each with a drag handle at
    // its left, closed by a dashed add row. `desc.addLabel` names that row; it falls
    // back to the field's own noun so no list is left with a generic button.
    const rows = Array.isArray(val) ? val : (val ? [String(val)] : [])
    return h('div', { key, className: rowClass },
      h('dt', { className: labelClass }, label),
      h('dd', null,
        desc.presets
          ? renderPresetChips(desc.presets, rows, (next) => updateField(fullPath, next), fullPath)
          : null,
        h(ListRows, {
          label,
          value: rows,
          onChange: (v) => updateField(fullPath, v),
          addLabel: desc.addLabel || `新增${label.split(' ')[0]}`,
          grow: true,
        })
      )
    )
  }

  if (desc.kind === 'enum') {
    // Frame 16/20 draw the option words without their English gloss: the 层级 control
    // reads 主要/次要/背景, and frame 20's dropdowns read "exactly one of the five
    // labels 凡品, 灵品, 法宝, 灵宝, 仙器". The gloss is stripped once here so both
    // control families — segmented and dropdown — word one enum the same way; leaving
    // it on the dropdown made a panel print `凡品 (mortal)` beside a segmented `主要`.
    const options = (ENUM_OPTIONS[desc.enum] || [])
      .map((option) => ({ ...option, label: stripLabelGloss(option.label) }))
    // Frame 06 draws its two three-value enums (层级, 世界范畴) as segmented controls
    // so every option is visible and the active one is filled. A longer enum stays a
    // dropdown — the mockup only ever segments a closed set of three.
    if (desc.segmented === 'filled') {
      // Frame 10's variant: the three words share the control's full width and the
      // active one is a solid accent chip with inverted text, so the current value
      // reads at a glance from across the panel.
      return h('div', { key, className: rowClass },
        h('dt', { className: labelClass }, label),
        h('dd', null, h('div', {
          className: 'flex h-8 w-full items-center rounded border border-workbench-border bg-workbench-bg p-0.5 text-xs',
          role: 'group',
          'aria-label': label,
          'data-dn-segmented': desc.path,
        },
          options.map((option) => h('button', {
            key: option.value,
            type: 'button',
            className: 'flex h-full flex-1 items-center justify-center rounded transition-colors duration-150 ' + (val === option.value
              ? 'bg-workbench-teal font-semibold text-workbench-bg'
              : 'text-workbench-dim hover:text-workbench-primary'),
            'aria-pressed': val === option.value ? 'true' : 'false',
            'data-dn-segmented-value': option.value,
            onClick: () => updateField(fullPath, option.value),
          }, option.label))
        ))
      )
    }
    if (desc.segmented) {
      return h('div', { key, className: rowClass },
        h('dt', { className: labelClass }, label),
        h('dd', null, h('div', {
          className: 'inline-flex items-center rounded border border-line bg-bg overflow-hidden',
          role: 'group',
          'aria-label': label,
          'data-dn-segmented': desc.path,
        },
          options.map((option) => h('button', {
            key: option.value,
            type: 'button',
            className: 'appearance-none px-2.5 py-1.5 text-xs transition-colors duration-150 ' + (val === option.value
              ? 'bg-raised text-ink font-medium'
              : 'bg-transparent text-ink-2 hover:text-ink'),
            'aria-pressed': val === option.value ? 'true' : 'false',
            'data-dn-segmented-value': option.value,
            onClick: () => updateField(fullPath, option.value),
          }, option.label))
        ))
      )
    }
    return h('div', { key, className: rowClass },
      h('dt', { className: labelClass }, label),
      // `grow` is off for a stacked cell: its inline `flex: 1 1 160px` basis is wider
      // than the quarter-width column frame 06 packs these enums into, which clipped
      // the option text. A stacked cell stretches the control to its own width instead.
      h('dd', null, h(SelectField, {
        label,
        value: val ?? '',
        onChange: (v) => updateField(fullPath, v),
        options,
        grow: !desc.stacked,
      }))
    )
  }

  if (desc.kind === 'entity_select') {
    // Frame 16 draws these as "a small searchable entity chip field showing an
    // indigo circle glyph plus the Chinese name, with a tiny clear glyph at its
    // right" — not a dropdown beside a free-text box. The
    // picker still accepts any id (the candidate list is a convenience, and a value
    // outside it must stay editable), so the datalist keeps free entry.
    const entityOptions = canonEntityOptions(context.allEntities || [], desc.entityPrefix)
    return h('div', { key, className: rowClass },
      h('dt', { className: labelClass }, label),
      h('dd', null, h(EntityChipField, {
        label,
        value: val ?? '',
        // Clearing writes `''`, not `null` and not an absent key. Both alternatives are
        // rejected for the required references (`relations[].from`/`.to` are non-nullable
        // AND required, so `null` is `schema_type_mismatch` and an absent key is
        // `schema_missing_field`); `''` is accepted by the required ones and equally by
        // the nullable optional ones (`leader_id`, `parent_location_id`, …), so one
        // spelling clears every entity reference without a per-field branch.
        onChange: (v) => updateField(fullPath, v || ''),
        options: entityOptions,
        listId: `dn-entity-list-${fullPath.replace(/[^A-Za-z0-9_-]/g, '-')}`,
      }))
    )
  }

  if (desc.kind === 'entity_select_multi') {
    // Frame 15 draws 关联实体 as "a list of entity chips … closed by a dashed add
    // row", which is exactly the `EntityChipList` primitive the 修习者 field uses —
    // each stored id is a chip, and the dashed row adds the next one. The toggle
    // grid this replaced showed every entity at once, which read as a picker rather
    // than as the record's own list, and it grew with the cast instead of with the
    // record. Candidate ids stay reachable through the chip's own datalist, which is
    // populated from the same `canonEntityOptions` call the grid used, so nothing a
    // writer could pick before is unreachable now.
    const listId = `dn-entity-chips-${String(fullPath).replace(/[^A-Za-z0-9_-]/g, '-')}`
    return h('div', { key, className: rowClass },
      h('dt', { className: labelClass }, label),
      h('dd', null,
        h(EntityChipList, {
          label,
          values: Array.isArray(val) ? val : [],
          onChange: (next) => updateField(fullPath, next),
          options: canonEntityOptions(context.allEntities || [], desc.entityPrefix),
          listId,
          addLabel: desc.addLabel || '关联新实体',
        })
      )
    )
  }

  if (desc.kind === 'entity_chip_list') {
    const listId = `dn-entity-chips-${String(fullPath).replace(/[^A-Za-z0-9_-]/g, '-')}`
    return h('div', { key, className: rowClass },
      h('dt', { className: labelClass }, label),
      h('dd', null,
        h(EntityChipList, {
          label,
          values: Array.isArray(val) ? val : [],
          onChange: (next) => updateField(fullPath, next),
          options: canonEntityOptions(context.allEntities || [], desc.entityPrefix),
          listId,
          addLabel: desc.addLabel || '新增引用',
        })
      )
    )
  }

  if (desc.kind === 'object') {
    if (desc.nullable && (!val || typeof val !== 'object')) {
      return h('div', { key, className: 'dn-span-all my-3 p-2.5 bg-raised rounded' },
        h('div', { className: 'text-xs font-semibold mb-1.5 text-ink' }, label),
        h('button', {
          type: 'button',
          className: 'appearance-none px-2.5 py-1 rounded text-xs border border-dashed border-accent/60 bg-accent/5 text-accent hover:bg-accent/10 transition-colors',
          onClick: () => updateField(fullPath, desc.defaultVal || {}),
        }, '+ 设置' + (desc.addLabel || label))
      )
    }

    // Frame 04 draws the character's profile as an inset panel: a raised background,
    // a ruled header, and a two-column body. Every other nested object in the mockups
    // is a plain card, so the panel treatment is opt-in rather than the default.
    const children = (desc.fields || []).map((childDesc) => renderFormField(childDesc, formData, updateField, context, fullPath))
    if (desc.panel) {
      return h('div', { key, className: (desc.half ? '' : 'dn-span-all ') + 'w-full rounded border border-line bg-raised/40 p-4 space-y-5' },
        h('div', { className: 'flex items-center justify-between border-b border-line pb-2.5' },
          h('span', { className: 'text-xs font-bold text-ink' }, label),
          desc.nullable
            ? h('button', {
              type: 'button',
              className: 'appearance-none px-2 py-0.5 rounded text-[11px] border border-line bg-raised text-ink-2 hover:text-ink hover:border-line-strong transition-colors',
              onClick: () => updateField(fullPath, null),
            }, '移除设置')
            : null
        ),
        // Each child sits in its own plain cell. The field rows carry
        // `grid-column: 1 / -1` for the parent form's grid; a plain wrapper means the
        // property has no grid to resolve against, so the panel's own two columns
        // decide the layout instead of every row claiming the full width.
        h('div', {
          className: desc.columns === 2
            ? 'grid grid-cols-1 gap-4 md:grid-cols-2 md:gap-6'
            : 'dn-chapter-meta-list',
        },
          desc.columns === 2
            ? children.map((child, index) => h('div', { key: index, className: 'min-w-0' }, child))
            : children
        )
      )
    }

    // Frame 10 draws 闭合目标 as an inset sub-card: the page colour rather than the
    // panel colour, so it reads as a recess inside the panel it sits in. Every other
    // nested object in the mockups uses the panel colour, so this is opt-in.
    return h('div', { key, className: (desc.half ? '' : 'dn-span-all ') + (desc.inset
      ? 'my-3 rounded border border-workbench-border bg-workbench-bg p-3.5 space-y-2'
      : 'my-3 p-2.5 border border-line rounded bg-panel') },
      h('div', { className: desc.inset ? 'flex items-center justify-between' : 'flex items-center justify-between mb-2' },
        h('span', { className: 'text-xs font-semibold text-ink' }, label),
        desc.nullable
          ? h('button', {
            type: 'button',
            className: 'appearance-none px-2 py-0.5 rounded text-[11px] border border-line bg-raised text-ink-2 hover:text-ink hover:border-line-strong transition-colors',
            onClick: () => updateField(fullPath, null),
          }, '移除设置')
          : null
      ),
      // A whole-object preset (成长阶梯 offers complete ladders): picking one
      // replaces the object's fields at once, because a ladder is only meaningful as
      // a set — a track name without its stages describes nothing. `presetMatch`
      // decides whether the current object already came from this entry, so the chip
      // dims instead of offering to overwrite the author's own edits with itself.
      desc.presets
        ? renderPresetButtons(
          desc.presets,
          (item) => Boolean(desc.presetMatch && desc.presetMatch(item, val)),
          (item) => updateField(fullPath, desc.presetValue(item)),
          fullPath,
        )
        : null,
      h('div', { className: 'dn-chapter-meta-list' }, children)
    )
  }

  if (desc.kind === 'collection') {
    const items = Array.isArray(val) ? val : []
    const isBlueprint = context.spec === 'blueprint' || desc.path === 'volumes'

    // Both layouts (the stacked cards and frame 06's 成长阶梯 table) close with the
    // same dashed add row. It is built once here: two copies of the taken-id scan and
    // the `makeItem` call would let one layout stop honouring `fixedCount` or start
    // seeding a different ordinal without the other noticing.
    const addRow = desc.fixedCount
      ? null
      : h('button', {
        type: 'button',
        className: 'appearance-none w-full py-1.5 rounded border border-dashed border-line text-ink-3 hover:text-ink hover:border-line-strong text-[11px] text-center cursor-pointer transition-colors',
        onClick: () => {
          const taken = items.map((it) => it && (it[desc.itemKey] || it.id)).filter(Boolean)
          const newItem = typeof desc.makeItem === 'function' ? desc.makeItem(taken) : {}
          updateField(fullPath, [...items, newItem])
        },
      }, `+ ${desc.addLabel || `新增${label.split(' ')[0]}`}`)

    // Frame 06 heads the collection with the bare label (`世界法则`, `阶次`) and never
    // draws a row count beside it, so neither layout prints one. The count is still
    // reachable — the panel's own `N / M 已完成` counter and the amber strip are the
    // frame's way of reporting progress.
    // The design stacks the block's own head: the file the rows live in, the block's
    // name, then how many the author has written so far.
    const heading = h('div', { className: 'flex flex-col gap-0.5' },
      h('div', { className: 'text-[11px] font-mono text-ink-3' }, desc.fileLabel || ''),
      h('div', { className: 'text-xs font-semibold text-ink' }, label),
      h('div', { className: 'text-[11px] text-ink-2' }, '共 ' + items.length + ' ' + (desc.countNoun || '条')),
    )
    // Frame 06 draws the add row at the BOTTOM of the block, full width and dashed
    // (`below the cards a dashed add row labelled 新增法则`; `A small dashed add row
    // labelled 新增关系 sits at the bottom`). It used to sit in the heading line,
    // which put it beside the label instead of under the rows it adds to. `addRow`
    // already honours `fixedCount`, so the bottom row inherits that rule.
    const addRowBottom = addRow
      ? h('div', { className: 'mt-2', 'data-dn-collection-add-row': desc.path }, addRow)
      : null

    // A whole-record preset (世界法则 offers ready-made rules). A chip here inserts a
    // complete item rather than appending text, so "already used" is asked of the
    // records present: `presetMatch` compares an existing item against the entry. The
    // inserted record is built through `makeItem` so the chip cannot bypass the id
    // allocation or the ordinal seeding the dashed row also goes through.
    const presetRow = desc.presets
      ? renderPresetButtons(
        desc.presets,
        (entry) => items.some((item) => desc.presetMatch(entry, item)),
        (entry) => {
          const taken = items.map((it) => it && (it[desc.itemKey] || it.id)).filter(Boolean)
          const base = typeof desc.makeItem === 'function' ? desc.makeItem(taken) : {}
          updateField(fullPath, items.concat([{ ...base, ...desc.presetValue(entry) }]))
        },
        fullPath,
      )
      : null

    // Frame 06 draws 成长阶梯 as "a compact editable table with ... table rows of four
    // columns headed 阶次, 阶段名称, 解锁能力, 突破代价", not as one stacked card per
    // stage. The layout is opt-in per descriptor so the other collections (rules,
    // relations, volumes) keep the card treatment the same frame draws for them.
    if (desc.layout === 'table' && Array.isArray(desc.itemFields)) {
      const columns = desc.itemFields
      return h('div', { key, className: 'dn-span-all my-4', 'data-dn-collection-table': desc.path },
        h('table', { className: 'w-full text-left border-collapse text-xs' },
          h('thead', null,
            h('tr', null,
              columns.map((col) => h('th', { key: col.path, scope: 'col' }, stripLabelGloss(col.label))),
              // The remove control lives in its own unlabelled cell. Frame 20 specifies
              // "three columns headed 阶次, 名称, 解锁能力", so the header cell carries no
              // text and is not a column of the table the frame draws.
              h('th', { key: '__actions', scope: 'col', className: 'w-8', 'aria-label': '操作' }),
            )
          ),
          h('tbody', null,
            items.map((item, idx) => h('tr', { key: `${fullPath}.${idx}`, 'data-dn-collection-row': String(idx) },
              columns.map((col) => h('td', { key: col.path },
                renderFormField(
                  { ...col, half: false, quarter: false },
                  formData,
                  updateField,
                  context,
                  `${fullPath}.${idx}`,
                )
              )),
              h('td', { className: 'w-8 text-right' },
                h('button', {
                  type: 'button',
                  className: 'appearance-none p-1 rounded border border-transparent text-ink-3 hover:text-danger hover:border-danger/40 hover:bg-danger/10 transition-colors',
                  'data-dn-collection-remove': String(idx),
                  title: '删除本行',
                  'aria-label': `${label} 第 ${idx + 1} 行删除`,
                  onClick: () => updateField(fullPath, items.filter((_, i) => i !== idx)),
                }, h(Icon, { name: 'trash', size: 13 }))
              ),
            ))
          )
        ),
        presetRow,
        addRowBottom,
        desc.hint ? h('div', { className: 'text-xs text-ink-2 mt-1.5' }, desc.hint) : null,
      )
    }

    return h('div', { key, className: desc.half ? undefined : 'dn-span-all', style: { margin: '16px 0' } },
      h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' } },
        heading,
        null,
      ),
      presetRow,
      // Frame 06 draws the relation cards as three side-by-side columns, so the card
      // host is the grid that carries them; the card itself widens its own field grid
      // to four columns to match. The count travels as a custom property rather than a
      // class per count, so the stylesheet's single grid rule stays the one owner of
      // the track list and `columns: N` means what its doc block says.
      h('div', {
        className: desc.columns ? 'dn-canon-card-row' : undefined,
        style: desc.columns ? { '--dn-card-columns': String(desc.columns) } : undefined,
      },
        items.map((item, idx) => {
        const itemId = item ? (item[desc.itemKey] || item.id || String(idx)) : String(idx)
        const isFocused = isBlueprint && context.focusVolumeId && itemId === context.focusVolumeId

        // `stacked` is the author's own ruling over the mockup: the frame heads a rule
        // card with its identifier and splits the body into two unequal columns, and
        // both made the card harder to write in than the space they saved.
        const isStacked = desc.cardLayout === 'stacked'

        // A decorated header is prose the Spec composed (relations build a
        // human-readable sentence); the undecorated fallback is an identifier, which
        // frame 06 asks for in monospace (`a greyed read-only identifier in
        // monospace such as rule_1`). `itemId` falls back to the row index when the
        // record has no identifier at all, which keeps such a row distinguishable.
        // The author overruled that fallback for the 世界法则 card alone: it headed
        // every rule with its own `rule_1`, an id they neither chose nor can act on,
        // and the card is identified by what they wrote in it.
        const headerText = typeof desc.decorate === 'function'
          ? desc.decorate(item, context.entityNameMap || new Map((context.allEntities || []).map((e) => [e.id, e.name || e.id])))
          : (isStacked ? null : `${itemId}${item && item.title ? ` (${item.title})` : ''}`)

        // A headless card with a remove control needs no head band: the button moves to
        // the card's corner, which reclaims the 28px the band cost on every rule card.
        // A headless card with no remove control keeps its row, because that row is
        // where the focus chip is drawn.
        const canRemove = !desc.fixedCount
        const hasHeadText = headerText !== null
        const floatingRemove = !hasHeadText && canRemove && !isFocused

        const cardProps = {
          key: `${fullPath}.${itemId}.${idx}`,
          // dn-canon-collection-item / is-focused stay as the card's identity markers:
          // the stylesheet scopes the stacked-row grid to the card, and the focused
          // volume is addressed by that class from outside this view.
          className: 'dn-canon-collection-item relative my-2 p-3 rounded-[6px] ' + (isFocused
            ? 'is-focused border-2 border-accent bg-accent/5'
            : 'border border-line bg-panel'),
        }
        if (isBlueprint) {
          cardProps['data-dn-volume-item'] = itemId
        }

        const headRow = (!hasHeadText && !canRemove && !isFocused)
          ? null
          : h('div', {
            // The corner placement itself is the stylesheet's, so the hover reveal and
            // the position stay in one place.
            className: floatingRemove
              ? 'dn-canon-item-remove absolute top-2 right-2 flex'
              : 'flex items-center justify-between' + (hasHeadText ? ' mb-2 pb-1.5 border-b border-line/60' : ' mb-1.5'),
          },
            h('div', { className: 'flex items-center gap-2' },
              hasHeadText
                ? h('span', { className: 'text-xs font-semibold ' + (isFocused ? 'text-accent' : 'text-ink') }, headerText)
                : null,
              isFocused ? h('span', { className: 'text-[11px] px-1.5 py-px rounded border border-accent/40 bg-accent/10 text-accent' }, `已锚定 ${item && item.title ? item.title : itemId}`) : null,
            ),
            // Same reason as the add control: a fixed-count collection keeps its rows.
            canRemove
              ? h('button', {
                type: 'button',
                // The head row's control was 28px; in the corner it only has to be
                // reachable, and the smaller square keeps it clear of the first box.
                className: 'appearance-none p-1 rounded border border-transparent text-ink-3 hover:text-danger hover:border-danger/40 hover:bg-danger/10 transition-colors',
                'data-dn-collection-remove': String(idx),
                title: '删除本行',
                'aria-label': `${label} 第 ${idx + 1} 行删除`,
                onClick: () => {
                  const next = items.filter((_, i) => i !== idx)
                  updateField(fullPath, next)
                },
              }, h(Icon, { name: 'trash', size: 13 }))
              : null
          )

        return h('div', cardProps,
          headRow,
          h('div', {
            className: 'dn-chapter-meta-list'
              + (desc.columns ? ' is-cols-4' : '')
              + (isStacked ? ' is-stacked-rows' : ''),
          },
            (desc.itemFields || []).map((childDesc) =>
              renderFormField(childDesc, formData, updateField, context, `${fullPath}.${idx}`)
            )
          )
        )
      })),
      addRowBottom,
      // The hint belongs to the collection, not to one of its layouts: rendering it
      // only in the table branch meant a card-layout collection silently dropped the
      // rule the descriptor declares.
      desc.hint ? h('div', { className: 'text-xs text-ink-2 mt-1.5' }, desc.hint) : null,
    )
  }

  return null
}

function renderFormByDescriptors(descriptors, formData, updateField, context) {
  const columns = FORM_GRID_COLUMNS[context.spec] || 2
  return h('div', { className: 'dn-chapter-meta-list' + (columns === 4 ? ' is-cols-4' : '') },
    flattenFieldDescriptors(descriptors).map((desc) => renderFormField(desc, formData, updateField, context))
  )
}

function renderDefaultFields(data, updateField, prefix = '') {
  if (!data || typeof data !== 'object') return null
  return h('div', { className: 'dn-chapter-meta-list' },
    h('div', { className: 'dn-meta dn-span-all', style: { marginBottom: '8px', color: 'var(--dn-ink-2)' } }, '该文件没有专用表单'),
    Object.keys(data).map((key) => {
      const fullPath = prefix ? `${prefix}.${key}` : key
      const val = data[key]
      if (val !== null && typeof val === 'object') {
        if (Array.isArray(val)) {
          return h('div', { key: fullPath, className: 'dn-chapter-meta-row' },
            h('dt', null, key),
            h('dd', null,
              h('ul', { style: { margin: 0, paddingLeft: '16px' } },
                val.map((item, idx) => h('li', { key: idx }, typeof item === 'object' ? Object.entries(item || {}).map(([k, v]) => `${k}: ${v}`).join(', ') : String(item ?? '')))
              )
            )
          )
        }
        return h('div', { key: fullPath, className: 'dn-span-all', style: { marginLeft: '12px', borderLeft: '1px solid var(--dn-line-soft)', paddingLeft: '8px' } },
          h('div', { style: { fontWeight: 600, fontSize: '11px', margin: '4px 0' } }, key),
          renderDefaultFields(val, updateField, fullPath)
        )
      }
      return h('div', { key: fullPath, className: 'dn-chapter-meta-row' },
        h('dt', null, key),
        h('dd', null, h(TextField, {
          label: key,
          value: String(val ?? ''),
          onChange: (v) => updateField(fullPath, v),
          grow: true,
        }))
      )
    })
  )
}


/**
 * Mint a `prefix_base`, then `_2`, `_3`… id that no id in `taken` collides with.
 *
 * A timestamp suffix reads as a hash and is exactly what the ID rules exist to
 * prevent, so the counter is derived from the ids already in the work.
 *
 * @param {string} prefix - `char` or `rel`.
 * @param {string} base - the semantic half, e.g. `ally` or `opposes`.
 * @param {Set<string>} taken - mutated in place with the minted id.
 * @returns {string} the minted id.
 */
function mintRecordId(prefix, base, taken) {
  let candidate = prefix + '_' + base
  let n = 2
  while (taken.has(candidate)) {
    candidate = prefix + '_' + base + '_' + n
    n += 1
  }
  taken.add(candidate)
  return candidate
}

/**
 * Build the two-file save payload that creates a character AND registers its first
 * relation edge, anchored on the character the author was looking at.
 *
 * The anchor is the caller's context, not a work-wide default. The directory layer
 * anchors to the work's declared 第一主角 because that is what the listing is ranked
 * by; a character's own page anchors to that character. Filing every new character
 * under the lead would misstate the register for anyone not introduced through the
 * lead — 洪霁霁's new acquaintance is not 洪溪苒's.
 *
 * @param {object} args - inputs.
 * @param {Function} args.resolvePath - project-relative to absolute resolver.
 * @param {string} args.anchorId - the character the new edge is written FROM.
 * @param {boolean} args.isRival - true mints 核心对手 (opposes), false 关键盟友 (alliance).
 * @param {Array<string>} args.takenIds - ids already in the work, for collision-free minting.
 * @returns {Promise<{filePath: string, fileData: object, fileList: Array<object>, newRecordId: string, anchored: boolean}>} the payload.
 */
async function buildRelatedCharacterFiles({ sessionId, resolvePath, anchorId, isRival, takenIds }) {
  const taken = new Set(takenIds || [])
  const newRecordId = mintRecordId('char', isRival ? 'rival' : 'ally', taken)
  const filePath = resolvePath('canon/entities/' + newRecordId + '.yaml')
  const fileData = {
    schema: 'novel.entity.character.v2',
    id: newRecordId,
    type: 'character',
    name: isRival ? '未命名宿敌' : '未命名盟友',
    role: 'supporting',
    aliases: [],
    profile: { appearance: '', personality: [], capabilities: [], speech_style: '' },
  }
  const fileList = [{ path: filePath, kind: 'yaml', data: fileData, baseVersion: '' }]

  let relationsData = { schema: 'novel.relations.v2', relations: [] }
  let relVersion = ''
  const relPath = resolvePath('canon/relations.yaml')
  try {
    const { value: relVal } = await requestJson(sessionId, fileUrl(relPath), { headers: { accept: 'application/json' } })
    if (relVal && relVal.data && Array.isArray(relVal.data.relations)) {
      relationsData = relVal.data
      relVersion = relVal.version || ''
    }
  } catch {}

  const anchor = String(anchorId || '')
  const anchored = anchor !== ''
  if (anchored) {
    const relTaken = new Set(relationsData.relations.map((r) => String(r && r.id)))
    const newRel = {
      id: mintRecordId('rel', isRival ? 'opposes' : 'alliance', relTaken),
      from: anchor,
      to: newRecordId,
      type: isRival ? 'opposes' : 'alliance',
      sentiment: isRival ? 'conflict' : 'positive',
    }
    relationsData.relations = [...relationsData.relations, newRel]
    fileList.push({ path: relPath, kind: 'yaml', data: relationsData, baseVersion: relVersion })
  }

  return { filePath, fileData, fileList, newRecordId, anchored }
}

/**
 * CanonDirectoryView — the listing for one settings category.
 * Sourced entirely from the catalogue's `bible_summary`, never scanning the fs.
 */
function CanonDirectoryView({ sessionId, project, category, onSelectRecord, onStatus, onActivateProbe, onSelectCategory }) {
  const [activeCategory, setActiveCategory] = React.useState(category || 'characters')
  const [factionsLocationsViewMode, setFactionsLocationsViewMode] = React.useState('topology')
  React.useEffect(() => {
    if (category) setActiveCategory(category)
  }, [category])
  const currentCategory = activeCategory || 'characters'
  const currentCategoryLabel = (CANON_CATEGORIES.find((c) => c.id === currentCategory) || {}).label || ''

  const [filterQuery, setFilterQuery] = React.useState('')
  // 角色谱系 is ranked by the protagonist, and the ranking needs the relation
  // register: the Host's `bible_summary` carries entity rows but not relation rows, so
  // without this fetch the listing can only fall back to the summary's own id order.
  // An empty register keeps that fallback rather than blanking the listing.
  const [relationEdges, setRelationEdges] = React.useState([])
  const summary = (project && project.bible_summary) || {}
  const entities = summary.entities || []
  const foreshadowing = summary.foreshadowing || []
  const worldRules = summary.worldRules || []
  const counts = summary.counts || {}
  const projectPath = (project && project.path) || 'works'

  const resolvePath = React.useCallback((relative) => resolveCanonPath(projectPath, relative), [projectPath])

  React.useEffect(() => {
    let cancelled = false
    requestJson(sessionId, fileUrl(resolvePath('canon/relations.yaml')), { headers: { accept: 'application/json' } })
      .then(({ value }) => {
        if (cancelled) return
        if (value && value.data && Array.isArray(value.data.relations)) setRelationEdges(value.data.relations)
      })
      // A work without a relation register is a legal work: the listing keeps the
      // summary's own order instead of failing to render.
      .catch(() => {})
    return () => { cancelled = true }
  }, [resolvePath])

  // The tally alone. It used to be prefixed with the category in English
  // (`Characters · 10 位`), which named the same category twice: the pane already
  // carries the Chinese category as its own accessible name, and the English half was
  // a language the UI is not written in.
  let titleDetail = ''
  let rows = []

  if (currentCategory === 'characters') {
    titleDetail = (counts.characters || 0) + ' 位'
    // One filter, two readers: the ranking takes the same character rows, and the
    // protagonist it resolves is what every row's derived stance is measured against.
    const characters = entities.filter((e) => e.type === 'character' || String(e.id).startsWith('char_'))
    // `summary.book.lead_character` is the work's declared first protagonist; the
    // listing and the form below both anchor to it so a multi-protagonist work does
    // not silently re-anchor to whichever id sorts first.
    const leadCharacter = (summary.book && summary.book.lead_character) || ''
    const protagonistEntity = resolveProtagonistEntity(characters, leadCharacter)
    const protagonistId = protagonistEntity ? String(protagonistEntity.id) : ''
    rows = rankCharactersByProtagonist(characters, relationEdges, leadCharacter)
      .map((e) => ({
        id: e.id,
        title: e.name || e.id,
        // Prominence is stored; the stance beside it is derived from the register, so
        // editing a relation changes the label with no second edit. An antagonist reads
        // 「重要配角 · 对立/反派」. The protagonist's own stance is measured against
        // themselves, so it is omitted rather than printed as a bare 中立.
        subtitle: [e.role ? enumLabel('role', e.role) : '', e.id === protagonistId ? '' : STANCE_LABELS[deriveStance(e.id, protagonistId, relationEdges)]]
          .filter(Boolean).join(' · ')
          + (e.aliases && e.aliases.length ? ' · 别名：' + e.aliases.join(', ') : ''),
        path: resolvePath('canon/entities/' + e.id + '.yaml'),
        icon: 'character',
      }))
    // 人物关系网络 is not an entity: it is the register that describes how the
    // characters above relate. Frame 06 gave it its own canon panel, so it belongs to
    // this category's listing too — otherwise the 关系画布 has no editable home once
    // the overview stops drawing the form, and the register becomes read-only.
    rows = rows.concat([{
      id: 'relations',
      title: CANON_SECTION_LABELS.relations,
      subtitle: '角色之间的关系登记（' + (counts.relations || 0) + ' 条）',
      path: resolvePath('canon/relations.yaml'),
      icon: 'relations',
    }])
  } else if (currentCategory === 'factions_locations') {
    titleDetail = ((counts.factions || 0) + (counts.locations || 0)) + ' 处'
    rows = entities
      .filter((e) => e.type === 'faction' || e.type === 'location' || String(e.id).startsWith('faction_') || String(e.id).startsWith('loc_'))
      .map((e) => ({
        id: e.id,
        title: e.name || e.id,
        subtitle: (e.type === 'faction' ? '势力组织' : '地理空间') + (e.aliases && e.aliases.length ? ' · 别名：' + e.aliases.join(', ') : ''),
        path: resolvePath('canon/entities/' + e.id + '.yaml'),
        icon: e.type === 'faction' ? 'faction' : 'location',
      }))
  } else if (currentCategory === 'items_arts') {
    titleDetail = ((counts.items || 0) + (counts.techniques || 0)) + ' 件'
    rows = entities
      .filter((e) => e.type === 'item' || e.type === 'technique' || String(e.id).startsWith('item_') || String(e.id).startsWith('art_'))
      .map((e) => {
        const isItem = e.type === 'item' || String(e.id).startsWith('item_')
        return {
          id: e.id,
          title: e.name || e.id,
          // 品阶 is an enum, so the row prints the same Chinese word the form's
          // control offers; the raw value (`mortal`, `heaven`) is the stored key.
          subtitle: (isItem ? '道具器物' : '功法秘籍')
            + (e.tier ? ' · 品阶：' + enumLabel(isItem ? 'item_tier' : 'technique_tier', e.tier) : '')
            + (e.aliases && e.aliases.length ? ' · 别名：' + e.aliases.join(', ') : ''),
          path: resolvePath('canon/entities/' + e.id + '.yaml'),
          icon: isItem ? 'item' : 'technique',
        }
      })
  } else if (currentCategory === 'world_rules') {
    titleDetail = (counts.worldRules || worldRules.length) + ' 条法则'
    // Rendered from the same constant the tab badge counts, so the badge, the rows
    // and the footer total cannot drift apart.
    rows = CANON_WORLD_RULE_FILES.map((file) => ({
      id: file.id,
      title: file.title,
      subtitle: file.subtitle(summary),
      path: resolvePath(file.relative),
      section: file.section,
      icon: 'reference',
    }))
  } else if (currentCategory === 'foreshadowing') {
    titleDetail = (counts.foreshadowing || foreshadowing.length) + ' 条'
    rows = foreshadowing.map((f) => ({
      id: f.id,
      title: f.text || f.id,
      subtitle: '状态：' + (f.state === 'resolved' ? '已闭合' : f.state === 'unplanted' ? '待埋设' : '推进中') + (f.priority ? ' · 优先级：' + f.priority : '') + (f.description ? ' · ' + f.description : ''),
      path: resolvePath('canon/foreshadowing/' + f.id + '.yaml'),
      icon: 'foreshadowing',
    }))
  }

  const quickSlots = canonQuickSlotsForCategory(currentCategory) || []

  // A deterministic, semantic, collision-free id: `prefix_base`, then `_2`, `_3`…
  // A timestamp suffix reads as a hash and is exactly what the ID rules exist to
  // prevent, so the counter is derived from the ids already in the work.
  const nextRecordId = (prefix, base, takenIds) => {
    let candidate = prefix + '_' + base
    let n = 2
    while (takenIds.has(candidate)) {
      candidate = prefix + '_' + base + '_' + n
      n += 1
    }
    takenIds.add(candidate)
    return candidate
  }

  const handleQuickSummon = React.useCallback(async (slot) => {
    try {
      if (slot === '+ 世界规则' || slot === '+ 境界阶段') {
        onSelectRecord({ path: resolvePath('canon/world.yaml'), title: '世界设定与法则' })
        return
      }
      const takenIds = new Set([
        ...entities.map((e) => String(e.id || '')),
        ...foreshadowing.map((f) => String(f.id || '')),
      ])
      let filePath = ''
      let fileData = null
      let newRecordId = ''

      if (slot === '+ 核心对手' || slot === '+ 关键盟友') {
        // The directory layer has no character in hand, so it anchors on the work's
        // declared 第一主角 — the same character the listing above is ranked by.
        const protag = resolveProtagonistEntity(entities, (summary.book && summary.book.lead_character) || '')
        const built = await buildRelatedCharacterFiles({
          sessionId,
          resolvePath,
          anchorId: protag ? protag.id : '',
          isRival: slot === '+ 核心对手',
          takenIds,
        })
        filePath = built.filePath
        fileData = built.fileData
        newRecordId = built.newRecordId

        const p1 = await postStorySave(sessionId, { project_path: projectPath, files: built.fileList })
        await postStorySave(sessionId, { project_path: projectPath, files: built.fileList, confirm_token: p1.confirm_token })
        if (onStatus) {
          onStatus(built.anchored
            ? '已创建角色并登记关系'
            : '已创建角色；未能识别主角，关系未登记（请在角色档案里把 role 设为 protagonist）')
        }
        onSelectRecord({ path: filePath, title: fileData.name })
        return
      }

      if (slot === '+ 起始地点') {
        newRecordId = nextRecordId('loc', 'start', takenIds)
        filePath = resolvePath('canon/entities/' + newRecordId + '.yaml')
        fileData = {
          schema: 'novel.entity.location.v2',
          id: newRecordId,
          type: 'location',
          name: '起始地点',
          aliases: [],
          world_scope: 'ancient',
          parent_location_id: null,
          controlling_faction_id: null,
          description: '',
          environment: '',
        }
      } else if (slot === '+ 核心势力') {
        newRecordId = nextRecordId('faction', 'core', takenIds)
        filePath = resolvePath('canon/entities/' + newRecordId + '.yaml')
        fileData = {
          schema: 'novel.entity.faction.v2',
          id: newRecordId,
          type: 'faction',
          name: '核心势力',
          aliases: [],
          tier: 'minor',
          leader_id: null,
          headquarters_id: null,
          description: '',
          goals: [],
        }
      } else if (slot === '+ 宝物') {
        newRecordId = nextRecordId('item', 'artifact', takenIds)
        filePath = resolvePath('canon/entities/' + newRecordId + '.yaml')
        fileData = {
          schema: 'novel.entity.item.v2',
          id: newRecordId,
          type: 'item',
          name: '新宝物',
          aliases: [],
          tier: 'mortal',
          category: 'weapon',
          initial_owner: null,
          faction_id: null,
          capabilities: [],
          constraints: [],
          description: '',
          status: 'active',
        }
      } else if (slot === '+ 功法') {
        newRecordId = nextRecordId('art', 'skill', takenIds)
        filePath = resolvePath('canon/entities/' + newRecordId + '.yaml')
        fileData = {
          schema: 'novel.entity.technique.v2',
          id: newRecordId,
          type: 'technique',
          name: '新功法',
          aliases: [],
          tier: 'yellow',
          practitioners: [],
          stages: [],
          cost: [],
          counter: [],
          description: '',
        }
      } else if (slot === '+ 新伏笔') {
        newRecordId = nextRecordId('fs', 'thread', takenIds)
        filePath = resolvePath('canon/foreshadowing/' + newRecordId + '.yaml')
        fileData = {
          schema: 'novel.foreshadowing.v2',
          id: newRecordId,
          title: '新伏笔',
          description: '待补充伏笔描述',
          priority: 'medium',
          category: 'promise',
          related_entity_ids: [],
          // the legal "declared, not yet planted" form; without it a
          // brand-new thread would trip `foreshadowing_unplanted_undeclared`.
          declared_not_planted: true,
        }
      }

      if (filePath && fileData) {
        const preview = await postStorySave(sessionId, {
          project_path: projectPath,
          files: [{ path: filePath, kind: 'yaml', data: fileData, baseVersion: '' }],
        })
        await postStorySave(sessionId, {
          project_path: projectPath,
          files: [{ path: filePath, kind: 'yaml', data: fileData, baseVersion: '' }],
          confirm_token: preview.confirm_token,
        })
        if (onStatus) onStatus('已创建设定：' + (fileData.name || fileData.title))
        onSelectRecord({ path: filePath, title: fileData.name || fileData.title })
      }
    } catch (err) {
      if (onStatus) onStatus('快捷创建失败：' + (err && err.message ? err.message : String(err)))
    }
  }, [projectPath, entities, foreshadowing, onSelectRecord, onStatus, resolvePath])

  const filteredRows = React.useMemo(() => {
    if (!filterQuery.trim()) return rows
    const q = filterQuery.trim().toLowerCase()
    return rows.filter((r) => r.title.toLowerCase().includes(q) || (r.subtitle && r.subtitle.toLowerCase().includes(q)))
  }, [rows, filterQuery])

  // The pane's accessible name keeps the category and its tally, which is what
  // `title` used to carry before the visible row became a breadcrumb: the row
  // shows them as a crumb and a meta, but a screen reader gets one name for the
  // whole pane and cannot reassemble it from two separate spans. The parenthetical
  // is a Chinese full-width bracket, so the name reads as one Chinese sentence.
  return h(Pane, { flush: true, ariaLabel: currentCategoryLabel + '（' + titleDetail + '）' },
    // The design puts a bar above the tabs naming where the listing lives: a 目录
    // chip, the drawer's own title, its relative path, and the active category's
    // tally on the right. It is the drawer head, so it sits above the tabs.
    h('div', { className: 'h-12 bg-bg border-b border-line px-4 md:px-6 flex items-center justify-between gap-3 shrink-0' },
      h('div', { className: 'flex items-center space-x-3 min-w-0' },
        h('span', { className: 'hidden md:inline-block px-1.5 py-0.5 rounded text-[11px] font-bold bg-accent/15 border border-accent/30 text-accent' }, '目录'),
        h('h1', { className: 'text-sm font-bold text-ink tracking-wide whitespace-nowrap' }, '设定目录'),
        h('span', { className: 'hidden md:inline text-xs font-mono text-ink-2' }, 'canon/'),
      ),
      h('div', { className: 'flex items-center space-x-3 text-xs' },
        h('span', { className: 'text-ink-2 whitespace-nowrap' }, currentCategoryLabel + ' · ' + rows.length + ' 个条目'),
      ),
    ),
    h(CanonCategoryTabs, {
      activeCategory: currentCategory,
      summary,
      onSelectCategory: (catId) => {
        setActiveCategory(catId)
        if (typeof onSelectCategory === 'function') onSelectCategory(catId)
      },
    }),
    // Where the author is standing is named in the DRAWER head (its sub-line reads
    // canon/ under the 设定目录 title) and by the active tab, so the body keeps no
    // breadcrumb of its own. What is left of this row is the topology/list switch
    // for 势力与空间.
    h('div', { className: 'flex items-center justify-end gap-1 px-6 pt-3' },
      currentCategory === 'factions_locations' && typeof CanonTopologyView !== 'undefined'
        ? h('div', {
          className: 'flex items-center rounded border border-line bg-bg overflow-hidden',
          'data-dn-view-toggle': 'factions-locations',
        },
          h('button', {
            type: 'button',
            className: 'appearance-none px-2.5 py-1.5 text-xs transition-colors duration-150 ' + (factionsLocationsViewMode === 'topology'
              ? 'bg-raised text-ink font-medium'
              : 'bg-transparent text-ink-2 hover:text-ink'),
            onClick: () => setFactionsLocationsViewMode('topology'),
          }, '拓扑视界'),
          h('button', {
            type: 'button',
            className: 'appearance-none px-2.5 py-1.5 text-xs transition-colors duration-150 ' + (factionsLocationsViewMode === 'list'
              ? 'bg-raised text-ink font-medium'
              : 'bg-transparent text-ink-2 hover:text-ink'),
            onClick: () => setFactionsLocationsViewMode('list'),
          }, '条目列表'),
        )
        : null,
    ),
    // 分类目录 names the file the rows below come from. The design prints the
    // category and its relative path as a heading block rather than leaving the
    // rows to speak for themselves.
    h('div', { className: 'px-6 pt-5' },
      h('div', { className: 'flex items-baseline space-x-2.5' },
        h('h2', { className: 'text-sm font-bold text-ink tracking-wide' }, '分类目录'),
        h('span', { className: 'text-xs text-ink-2 font-mono' }, currentCategoryLabel + ' · ' + canonDirectoryPath(currentCategory)),
      ),
    ),
    quickSlots.length > 0
      ? h('div', { className: 'flex items-center space-x-3 px-6 pt-4' },
        quickSlots.map((slot) => h('button', {
          key: slot,
          type: 'button',
          className: 'appearance-none h-7 px-3 rounded border border-dashed border-accent/60 bg-accent/5 text-accent text-xs font-medium flex items-center space-x-1.5 hover:bg-accent/10 transition-colors',
          onClick: () => handleQuickSummon(slot),
        }, h(Icon, { name: 'plus', size: 12 }), h('span', null, slot.replace(/^\+\s*/, ''))))
      )
      : null,
    currentCategory === 'factions_locations' && factionsLocationsViewMode === 'topology' && typeof CanonTopologyView !== 'undefined'
      ? h('div', { className: 'flex-1 min-h-0 overflow-y-auto' },
        h(CanonTopologyView, {
          project,
          allEntities: entities,
          onSelectRecord,
          // Frame 15's two dashed action rows are the same quick-summon slots this
          // view's directory layer offers, so they run the same handler rather than a
          // second creation path that could write a different record.
          onQuickSummon: handleQuickSummon,
          // 关系探针 is the same action the 条目列表 rows and the entity form offer;
          // threading the drawer's own handler is what keeps one route into the graph.
          onActivateProbe,
        })
      )
      : [
        h('div', { key: 'filter', className: 'w-full flex items-center space-x-3 px-4 md:px-6 pt-4' },
          // The phone frame gives the field the whole row and drops the label, which
          // had nothing left to name once the field filled the width.
          h('span', { className: 'hidden md:inline text-xs text-ink-2 shrink-0 font-medium' }, '筛选条目'),
          h(TextField, {
            label: '筛选条目',
            value: filterQuery,
            onChange: setFilterQuery,
            // Frame 13 prints 搜索条目... as the field's own text; the label stays
            // the descriptive one that the accessible name and existing tests use.
            placeholder: '搜索条目...',
            grow: true,
          }),
        ),
        h('div', { key: 'list', className: 'flex-1 min-h-0 overflow-y-auto px-4 md:px-6 py-4' },
          filteredRows.length === 0
            ? h('div', { className: 'text-xs text-ink-3 py-6 text-center' }, '暂无匹配的设定条目。')
            : h('div', { className: 'space-y-2 pt-1' },
              filteredRows.map((row) => {
                const isEntityRow = currentCategory !== 'world_rules' && (currentCategory === 'characters' || currentCategory === 'factions_locations' || currentCategory === 'items_arts' || row.id.startsWith('char_') || row.id.startsWith('loc_') || row.id.startsWith('faction_') || row.id.startsWith('item_') || row.id.startsWith('art_'))
                // Every row carries `data-dn-row-id` on the row element itself, which
                // is the machine-readable identity the listing needs; no row prints the
                // id to the writer. A 世界与法则 row is a reference DOCUMENT titled by
                // what it holds, and an entity row is titled by its name, so an id chip
                // beside either only repeated something the row already said.
                return h('div', {
                  key: row.id,
                  role: 'button',
                  tabIndex: 0,
                  className: 'h-16 px-4 rounded-[6px] bg-panel border border-line hover:border-line-strong flex items-center justify-between transition-colors cursor-pointer',
                  'data-dn-row-id': row.id,
                  onClick: () => onSelectRecord(row),
                  onKeyDown: (e) => { if (e.key === 'Enter') onSelectRecord(row) },
                },
                // The directory row is a card with a leading glyph tile, the title and
                // its one-line digest stacked beside it, and a trailing chevron. The
                // glyph gets its own tile because the design sets it apart from the
                // text rather than running it inline with the title.
                h('div', { className: 'flex items-start space-x-3.5 py-1 min-w-0' },
                  h('div', { className: 'mt-0.5 text-accent flex', 'aria-hidden': 'true' },
                    h(Icon, { name: row.icon || 'reference', size: 16 })),
                  h('div', { className: 'flex flex-col justify-center min-w-0' },
                    h('div', { className: 'text-sm font-bold text-ink leading-none mb-1.5 truncate' }, row.title),
                    row.subtitle ? h('div', { className: 'text-xs text-ink-2 leading-none truncate' }, row.subtitle) : null,
                  ),
                ),
                onActivateProbe && isEntityRow
                  ? h('button', {
                    type: 'button',
                    className: 'appearance-none h-6 px-2.5 rounded border border-line bg-raised text-[11px] text-ink-2 hover:text-ink hover:border-line-strong transition-colors flex-none',
                    // One button serves every entity category, so the tooltip names
                    // no kind: it read 该角色 on a faction row too. The topology
                    // board's two probes are panel-bound and do name theirs.
                    title: '在关系画布中查看该实体的关系',
                    onClick: (e) => {
                      if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
                      onActivateProbe(row.id)
                    },
                  }, '关系探针')
                  : null,
                )
              }),
            ),
          h('div', { className: 'text-xs text-ink-3 font-mono pt-3' }, '共 ' + filteredRows.length + ' 个条目'),
        ),
      ],
  )
}

/**
 * CanonEntityView — structured read/edit form for YAML settings files.
 * Submits plain JSON { path, kind: 'yaml', data, baseVersion } to STORY_SAVE_PATH.
 *
 * `initialRelationsView` picks which of the two views `relations.yaml` opens in.
 * The Focus Drawer opens the network graph; 作品总览 opens the card form, because
 * frame 06 draws the three relation cards there and a graph would hide every
 * editable field behind a toggle.
 *
 * `omitFileHeading` is set by a host that already draws the panel's own head
 * (frame 06's canon panel header), so the section glyph is not printed twice.
 * @param {object} props - the work, the file, and the optional host callbacks.
 * @returns {object} React element.
 */
function CanonEntityView({ sessionId, project, filePath, onStatus, onActivateProbe, onOpenRecord = null, focusVolumeId = null, initialRelationsView = 'graph', omitFileHeading = false, section = null }) {
  const formContainerRef = React.useRef(null)
  const [snapshot, setSnapshot] = React.useState(null)
  const [formData, setFormData] = React.useState({})
  const [initialData, setInitialData] = React.useState({})
  const [yamlError, setYamlError] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  const [status, setStatus] = React.useState('')
  const [recovery, setRecovery] = React.useState(null)
  const [relationsViewMode, setRelationsViewMode] = React.useState(initialRelationsView)
  const spec = clientYamlSpecForPath(filePath)
  const projectPath = (project && (project.path || project.project_id)) || (filePath ? filePath.split('/').slice(0, 2).join('/') : '')

  React.useEffect(() => {
    if (!focusVolumeId || spec !== 'blueprint' || !formData || !Array.isArray(formData.volumes)) return
    const matched = formData.volumes.some((vol) => vol && vol.id === focusVolumeId)
    if (!matched) return

    const container = formContainerRef.current
    if (!container || typeof container.querySelector !== 'function') return
    const targetElement = container.querySelector(`[data-dn-volume-item="${focusVolumeId}"]`)
    if (targetElement && typeof targetElement.scrollIntoView === 'function') {
      targetElement.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }, [formData, focusVolumeId])

  const resolvePath = React.useCallback((relative) => resolveCanonPath(projectPath, relative), [projectPath])

  const entityId = formData.id || pathBasename(filePath).replace(/\.ya?ml$/, '')
  const isEntitySpec = spec === 'character' || spec === 'faction' || spec === 'location' || spec === 'item' || spec === 'technique'

  const summary = (project && project.bible_summary) || {}
  const allEntities = summary.entities || []

  const entityNameById = React.useMemo(() => {
    const map = new Map()
    for (const e of allEntities) {
      if (e && e.id) map.set(e.id, e.name || e.title || e.id)
    }
    return map
  }, [allEntities])

  const isDirty = React.useMemo(() => {
    return JSON.stringify(formData) !== JSON.stringify(initialData)
  }, [formData, initialData])

  const loadData = React.useCallback(async () => {
    if (!filePath) return
    setBusy(true)
    setStatus('读取设定中…')
    try {
      const { response, value } = await requestJson(sessionId, fileUrl(filePath), { headers: { accept: 'application/json' } }, '设定文件读取')
      if (!response.ok) throw new Error(value.error || '文件读取失败')
      setSnapshot(value)
      if (value.yaml_error && Array.isArray(value.yaml_error) && value.yaml_error.length > 0) {
        setYamlError(value.yaml_error)
        setFormData({})
        setInitialData({})
        setRecovery(null)
        setStatus('YAML 语法错误')
        return
      }
      if (value.data === undefined || value.data === null) {
        setYamlError([{ message: 'this Host cannot serve parsed settings', line: null }])
        setFormData({})
        setInitialData({})
        setRecovery(null)
        setStatus('this Host cannot serve parsed settings')
        return
      }
      setYamlError(null)
      const parsed = value.data
      setFormData(parsed)
      setInitialData(parsed)
      setRecovery(null)
      setStatus('已加载')
    } catch (err) {
      setStatus('读取失败：' + String(err && err.message ? err.message : err))
    } finally {
      setBusy(false)
    }
  }, [filePath])

  React.useEffect(() => {
    loadData()
  }, [filePath])

  const updateField = (path, val) => {
    setFormData((prev) => setByPath(prev, path, val))
  }

  // A preset that describes a whole record writes several fields at once: a
  // foreshadowing template is a title, a description, a category and a priority,
  // and applying them one at a time would leave a record that is briefly half a
  // template. One state update keeps the form from rendering the intermediate.
  const updateFields = (entries) => {
    setFormData((prev) => entries.reduce((acc, [path, value]) => setByPath(acc, path, value), prev))
  }

  const clearField = (path) => {
    setFormData((prev) => unsetByPath(prev, path))
  }

  // Frames 16/20 carry `6 / 7 已完成` at the panel's right and an amber strip naming
  // a field that is genuinely still empty. Derived from the same descriptor list the
  // form renders, so the count can never name a field the panel does not show.
  const completion = React.useMemo(
    () => (formData && CANON_FORMS[spec] ? countCompletion(CANON_FORMS[spec], formData) : null),
    [formData, spec],
  )

  async function save() {
    if (!snapshot || busy || recovery || yamlError) return

    // 「指向谁」is one of the three questions a hook must answer, so a 伏笔 with no
    // 关联实体 is refused at the write gate rather than merely reported afterwards.
    // The Host's Spec check cannot do this: `related_entity_ids` is required, but
    // `required` rejects only a MISSING key, and the form always supplies the key —
    // an empty list would sail through and land on disk. The lint rule
    // `foreshadowing_entities_missing` catches it too, but only after the fact; this
    // stops the record from being written at all. Scoped to 伏笔 on purpose: it is the
    // one Spec whose required field is a list, so it is the one the `required` gate
    // cannot cover. (The empty-`name` case on 角色 is a separate, pre-existing gap.)
    if (spec === 'foreshadowing') {
      const linked = getByPath(formData, 'related_entity_ids')
      if (!Array.isArray(linked) || linked.length === 0) {
        setStatus('保存失败：请先填写「关联实体」，伏笔必须指向具体的人物、物品或势力。')
        return
      }
    }

    setBusy(true)
    setStatus('保存中…')

    const filePayload = {
      path: filePath,
      kind: 'yaml',
      data: formData,
      baseVersion: snapshot.version,
    }

    try {
      // Two-phase save: preview first
      const preview = await postStorySave(sessionId, {
        project_path: projectPath,
        files: [filePayload],
      })

      if (preview.blocking && preview.blocking.length > 0) {
        let remoteContent = ''
        let remoteVersion = ''
        let remoteData = null
        try {
          const { value: fileVal } = await requestJson(sessionId, fileUrl(filePath), { headers: { accept: 'application/json' } })
          remoteContent = fileVal.content || ''
          remoteVersion = fileVal.version || ''
          remoteData = fileVal.data ?? null
        } catch {}
        setRecovery({
          local: formData,
          remoteData,
          remoteContent,
          remoteVersion,
          diff: preview.files?.[0]?.diff || [],
          message: preview.blocking[0].message || '文件已在磁盘上被修改',
        })
        setStatus('检测到并发修改，未覆盖磁盘文件。')
        return
      }

      // Apply with confirm token
      const applied = await postStorySave(sessionId, {
        project_path: projectPath,
        files: [filePayload],
        confirm_token: preview.confirm_token,
      })

      const written = applied.written && applied.written[0]
      const newVersion = written ? written.version : snapshot.version
      const newContent = written ? written.content : snapshot.content
      setSnapshot({ path: filePath, content: newContent, version: newVersion, data: formData })
      setInitialData(formData)
      setStatus('已保存')
    } catch (err) {
      if (err && (err.status === 412 || err.code === 'version_mismatch')) {
        let remoteContent = ''
        let remoteVersion = ''
        let remoteData = null
        if (err.details && err.details.current && err.details.current.data !== undefined) {
          remoteData = err.details.current.data
          remoteVersion = err.details.current.version || ''
          remoteContent = err.details.current.content || ''
        } else {
          try {
            const { value: fileVal } = await requestJson(sessionId, fileUrl(filePath), { headers: { accept: 'application/json' } })
            remoteContent = fileVal.content || ''
            remoteVersion = fileVal.version || ''
            remoteData = fileVal.data ?? null
          } catch {}
        }
        setRecovery({
          local: formData,
          remoteData,
          remoteContent,
          remoteVersion,
          message: err.message || '文件已在磁盘上被修改',
        })
        setStatus('检测到并发修改，未覆盖磁盘文件。')
        return
      }
      const errDetail = (err.rejected && err.rejected[0]) || err.details
      const firstErr = errDetail && errDetail.errors && errDetail.errors[0]
      const line = firstErr && firstErr.line
      const lineMsg = line ? ('（第 ' + line + ' 行）') : ''
      setStatus('保存失败' + lineMsg + '：' + (err.message || '未知错误'))
    } finally {
      setBusy(false)
    }
  }

  /**
   * Create a character from THIS character's page and file the new edge under this
   * character, not under the work's 第一主角.
   *
   * The anchor is the author's context. Someone introduced while reading 洪霁霁's
   * page is 洪霁霁's acquaintance; filing it under 洪溪苒 because she leads the
   * listing would write a relation the author never stated.
   *
   * @param {boolean} isRival - true creates 核心对手 (opposes), false 关键盟友 (alliance).
   */
  async function createRelatedCharacter(isRival) {
    if (busy) return
    setBusy(true)
    setStatus('创建中…')
    try {
      const built = await buildRelatedCharacterFiles({
        sessionId,
        resolvePath,
        anchorId: entityId,
        isRival,
        takenIds: [
          ...allEntities.map((e) => String(e.id || '')),
          ...(Array.isArray(summary.foreshadowing) ? summary.foreshadowing.map((f) => String(f.id || '')) : []),
        ],
      })
      const p1 = await postStorySave(sessionId, { project_path: projectPath, files: built.fileList })
      await postStorySave(sessionId, { project_path: projectPath, files: built.fileList, confirm_token: p1.confirm_token })
      setStatus('已创建角色并登记关系')
      if (typeof onOpenRecord === 'function') onOpenRecord(built.filePath)
    } catch (err) {
      setStatus('创建失败：' + (err && err.message ? err.message : String(err)))
    } finally {
      setBusy(false)
    }
  }

  function acceptRemote() {
    if (!recovery) return
    const remote = recovery.remoteData || {}
    setSnapshot({ path: filePath, content: recovery.remoteContent, version: recovery.remoteVersion, data: recovery.remoteData })
    setFormData(remote)
    setInitialData(remote)
    setRecovery(null)
    setStatus('已采用磁盘版本')
  }

  function keepLocal() {
    if (!recovery) return
    setSnapshot((prev) => ({ ...prev, version: recovery.remoteVersion, content: recovery.remoteContent, data: recovery.remoteData }))
    setRecovery(null)
    setStatus('保留本地修改；下一次保存将以最新磁盘版本为基线。')
  }

  const renderSpecFields = () => {
    // A two-part record draws one part at a time: 世界规则 and 境界阶段 are separate
    // directory entries over the same world.yaml, so the form is narrowed to the
    // entry the author opened rather than showing both halves side by side.
    const all = CANON_FORMS[spec]
    const descriptors = section && Array.isArray(all)
      ? all.filter((descriptor) => descriptor.path === section)
      : all
    if (descriptors && Array.isArray(descriptors)) {
      return [
        renderFormByDescriptors(descriptors, formData, updateField, {
          focusVolumeId,
          allEntities,
          setFormData,
          clearField,
          updateFields,
          spec,
          entityNameMap: entityNameById,
        }),
        // Frame 16 closes the panel with "a thin amber inline strip ... one short
        // Chinese completion hint that agrees with the visible field state — it must
        // name a field that is genuinely still empty, never one that is already
        // filled". The name comes from the same pass that produced the counter, so
        // the strip cannot point at a field the panel does not render.
        completion && completion.missing.length > 0
          ? h('div', {
            className: 'px-3 py-2 rounded border border-warn/40 bg-warn/10 text-warn text-xs',
            'data-dn-completion-hint': 'true',
            key: 'completion-hint',
          }, `仍有 ${completion.missing.length} 项未完成：${completion.missing[0]} 还未填写。`)
          : null,
        // Frame 22 is the only frame left whose form closes with "a small muted footer
        // line": its rule is about what the thread id must MEAN, which no control can
        // enforce. Frames 16/20's rule and frame 12's beside panel are gone — both
        // restated what the picker already guarantees.
        CANON_FORM_FOOTERS[spec]
          ? h('div', {
            className: 'mt-3 pt-2 border-t border-line/60 text-ink-3 text-xs leading-relaxed',
            'data-dn-form-footer': spec,
            key: 'form-footer',
          }, CANON_FORM_FOOTERS[spec])
          : null,
      ]
    }
    return renderDefaultFields(formData, updateField)
  }

  const threadProjection = React.useMemo(() => {
    if (spec !== 'foreshadowing') return null
    if (project && project.ledger && project.ledger.threads) {
      const threads = project.ledger.threads
      const t = threads[entityId] || (threads instanceof Map ? threads.get(entityId) : null)
      if (t) return t
    }
    if (project && project.index && Array.isArray(project.index.threads)) {
      const t = project.index.threads.find((it) => it && (it.id === entityId || it.threadId === entityId))
      if (t) return t
    }
    if (project && Array.isArray(project.threads)) {
      const t = project.threads.find((it) => it && (it.id === entityId || it.threadId === entityId))
      if (t) return t
    }
    if (project && project.bible_summary && Array.isArray(project.bible_summary.foreshadowing)) {
      const t = project.bible_summary.foreshadowing.find((it) => it && it.id === entityId)
      if (t) return t
    }
    return null
  }, [project, spec, entityId])

  // What the prose has recorded about this record's state, in reading order.
  // The form's own `status` field holds the value the author typed; this holds the
  // changes that produced it, which live only in the prose and are joined to the
  // record by the Ledger. The Client cannot walk events itself (no YAML parser), so
  // the join arrives in `bible_summary` and the ledger is the fallback for a payload
  // that carries one.
  const stateHistory = React.useMemo(() => {
    if (!isEntitySpec) return null
    const rows = summary && Array.isArray(summary.entityStates) ? summary.entityStates : null
    const fromSummary = rows ? rows.find((entry) => entry && entry.subject === entityId) : null
    if (fromSummary) return fromSummary
    const ledgerStates = project && project.ledger && project.ledger.entity_states
    if (ledgerStates) {
      const found = ledgerStates[entityId] || (ledgerStates instanceof Map ? ledgerStates.get(entityId) : null)
      if (found) return found
    }
    return null
  }, [project, spec, entityId])

  const renderForeshadowingLifecycle = () => {
    const thread = threadProjection || {}
    const state = thread.state || 'unplanted'
    const events = Array.isArray(thread.events) ? thread.events : []

    // Frame 15 names the five stages 埋下伏笔 / 发展推进 / 冲突升级 / 接近解决 /
    // 正式闭环 and prints each stage's own contract state in monospace on the row's
    // right (`planted`, `advancing`, …). The state IS the contract key, so the word
    // on the left and the id on the right are read from one entry rather than two
    // lists that could drift. `key` stays the Ledger's event action name.
    const STAGES = [
      { key: 'plant', state: 'planted', name: '埋下伏笔', desc: '首次铺设伏笔线索' },
      { key: 'advance', state: 'advancing', name: '发展推进', desc: '线索推进、加深或出现次级影响' },
      { key: 'escalate', state: 'escalating', name: '冲突升级', desc: '矛盾激化，进入关键叙事节点' },
      { key: 'trigger', state: 'triggered', name: '接近解决', desc: '伏笔触发，触发展开与爆发' },
      { key: 'resolve', state: 'resolved', name: '正式闭环', desc: '伏笔彻底收束回收，兑现剧情' },
    ]

    const LIFECYCLE_RANKS = {
      unplanted: 0,
      planted: 1,
      advancing: 2,
      escalating: 3,
      triggered: 4,
      resolved: 5,
    }

    const currentRank = LIFECYCLE_RANKS[state] || 0

    // Frame 10 draws this column as five identically built rows — a diamond, the
    // stage's name over its one-line contract, and the contract state in monospace at
    // the right — with the current stage alone marked by a teal left edge and a filled
    // teal diamond. Nothing else distinguishes them, so there is no dashed "not yet
    // reached" variant: the state badge in the panel head is what spells the position
    // out as a word, and a row's own dimming is decoration on top of it.
    //
    // The blocking rule is explained once, by the 仅声明未铺设 toggle's own
    // rule line in the form beside this panel. This column used to repeat it as a
    // second note and to add a third "deriving" note for the ordinary case; the frame
    // draws neither, and a second copy of a rule is a second thing to keep true.
    return h('div', { className: 'flex-1 min-h-0 overflow-y-auto p-4 flex flex-col' },
      h('div', { className: 'flex flex-col gap-2' },
        STAGES.map((st, idx) => {
          const stageRank = idx + 1
          const isCurrent = currentRank === stageRank
          const stageEvents = events.filter((ev) => ev && (ev.action === st.key || (st.key === 'plant' && ev.action === 'planted')))

          return h('div', {
            key: st.key,
            'data-dn-lifecycle-stage': st.key,
            className: 'p-3 rounded bg-bg border border-line flex items-start justify-between'
              + (isCurrent ? ' border-l-4 border-l-accent' : ' opacity-80'),
          },
            h('div', { className: 'flex items-start space-x-2.5 min-w-0' },
              // The filled diamond is the current stage's own mark; the rest are
              // drawn as outlines, which is the only difference the frame gives them.
              h('span', { className: 'mt-0.5 flex-none', 'aria-hidden': 'true' },
                h('svg', {
                  className: 'w-3 h-3 ' + (isCurrent ? 'text-accent' : 'text-ink-3'),
                  viewBox: '0 0 24 24',
                  fill: isCurrent ? 'currentColor' : 'none',
                  stroke: 'currentColor',
                  strokeWidth: 2,
                }, h('path', { d: 'M12 2L2 12l10 10 10-10L12 2z' }))),
              h('div', { className: 'space-y-0.5 min-w-0' },
                h('div', { className: 'text-xs ' + (isCurrent ? 'font-semibold' : 'font-medium') + ' text-ink' }, st.name),
                h('div', { className: 'text-[11px] text-ink-2' }, st.desc),
                // The chapters this stage actually happened in. The frame's own thread
                // has no events yet, so it draws none; a thread that has been advanced
                // shows them under the stage they belong to rather than in a list apart.
                stageEvents.length > 0
                  ? h('div', { className: 'flex flex-col gap-1 pt-1.5' },
                    stageEvents.map((ev, evIdx) => h('div', { key: evIdx, className: 'text-[11px] text-ink' },
                      h('span', { className: 'text-accent font-semibold mr-1.5' },
                        ev.chapter_ordinal ? `第 ${ev.chapter_ordinal} 章` : (ev.chapter_id || '章节事件')
                      ),
                      ev.description || '（无事件描述）'
                    ))
                  )
                  : null
              ),
            ),
            h('div', {
              className: 'text-xs font-mono pl-2 flex-none ' + (isCurrent ? 'text-accent font-medium' : 'text-ink-3'),
              'data-dn-lifecycle-state': st.state,
            }, st.state),
          )
        })
      ),

      h('div', { className: 'mt-auto pt-3 border-t border-line/60' },
        h('p', { className: 'text-xs text-ink-3 leading-normal' }, '生命周期由章节事件自动推进，不在此处编辑。'),
      )
    )
  }

  // The record's own state history, drawn the way the 伏笔 record draws its
  // lifecycle: a read-only column beside the form, current row marked by a teal left
  // edge, everything else dimmed. The form's `status` field is what the author
  // declared; these rows are what the prose actually did, so the two are shown side
  // by side instead of one overwriting the other.
  const renderStateHistory = () => {
    const changes = Array.isArray(stateHistory?.changes) ? stateHistory.changes : []

    return h('div', { className: 'flex-1 min-h-0 overflow-y-auto p-4 flex flex-col' },
      changes.length === 0
        // The empty state names what is missing in the record's own words: a 道具 is a
        // thing, the other three kinds are not, and one sentence cannot serve both.
        ? h('p', { className: 'text-xs text-ink-3 leading-normal' },
          spec === 'item' ? '正文里还没有记录这件东西的状态变更。' : '正文里还没有记录它的状态变更。')
        : h('div', { className: 'flex flex-col gap-2' },
          changes.map((change, idx) => {
            // The current row is the last one in reading order. It is compared by
            // position rather than by id: a row written through the older
            // `character_state_changes` map has an id this view never sees elsewhere,
            // and two channels can otherwise hand the same id to two rows.
            const isCurrent = idx === changes.length - 1
            return h('div', {
              key: change.id || String(idx),
              'data-dn-state-change': change.id || String(idx),
              'data-dn-state-source': change.source || 'state_changes',
              className: 'p-3 rounded bg-bg border border-line flex items-start justify-between'
                + (isCurrent ? ' border-l-4 border-l-accent' : ' opacity-80'),
            },
              h('div', { className: 'flex items-start space-x-2.5 min-w-0' },
                h('span', { className: 'mt-0.5 flex-none', 'aria-hidden': 'true' },
                  h('svg', {
                    className: 'w-3 h-3 ' + (isCurrent ? 'text-accent' : 'text-ink-3'),
                    viewBox: '0 0 24 24',
                    fill: isCurrent ? 'currentColor' : 'none',
                    stroke: 'currentColor',
                    strokeWidth: 2,
                  }, h('path', { d: 'M12 2L2 12l10 10 10-10L12 2z' }))),
                h('div', { className: 'space-y-0.5 min-w-0' },
                  h('div', { className: 'text-xs ' + (isCurrent ? 'font-semibold' : 'font-medium') + ' text-ink' }, change.text || '（无变更描述）'),
                  h('div', { className: 'text-[11px] text-ink-2' }, change.where || '章节事件'),
                ),
              ),
            )
          })
        ),
      h('div', { className: 'mt-auto pt-3 border-t border-line/60' },
        h('p', { className: 'text-xs text-ink-3 leading-normal' }, '状态变更由章节事件自动推进，不在此处编辑。'),
      ),
    )
  }

  const conflictNote = recovery ? h(Note, { tone: 'danger', icon: 'conflict' },
    h('div', null, '磁盘版本与本地修改冲突（' + (recovery.message || '并发修改') + '）。选择后才会继续保存：'),
    recovery.diff && recovery.diff.length > 0
      ? h('div', { className: 'text-xs text-ink-2 my-1' },
        '差异：' + recovery.diff.filter((d) => d.type !== 'context').length + ' 处变动')
      : null,
    h('div', { className: 'flex items-center gap-2 mt-2' },
      h('button', {
        type: 'button',
        className: 'appearance-none px-2.5 py-1 rounded text-xs border border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 font-medium transition-colors disabled:opacity-50',
        disabled: busy,
        onClick: acceptRemote,
      }, '采用远端版本'),
      h('button', {
        type: 'button',
        className: 'appearance-none px-2.5 py-1 rounded text-xs border border-line bg-panel text-ink-2 hover:text-ink hover:bg-raised transition-colors disabled:opacity-50',
        disabled: busy,
        onClick: keepLocal,
      }, '保留本地修改'),
    ),
  ) : null

  // / frame 13: the directory and the record are two layers of ONE
  // drawer, so a record reached from the directory still has a layer above it and
  // says so. That layer is named in the DRAWER head, whose sub-line carries the
  // breadcrumb hierarchy (设定目录 › 分类); this layer therefore renders no
  // breadcrumb of its own. The category tab row is directory-only too: the record
  // layer is not a navigation layer, and the drawer's back control returns to the
  // listing.
  //
  // Frame 10 draws the record itself as two side-by-side panels, each a bordered
  // card with its own head — 伏笔档案 carrying the file path under its head, and
  // 生命周期（只读） carrying the derived state. The form is not a stack of fields on
  // the page background: it is the left panel's body, and the record's two halves are
  // told apart by their frames rather than by a heading over both.
  const formPanel = (panelTitle, panelGlyph, body, panelBadge, panelAttrs = null) => h('section', {
    className: 'min-w-0 flex flex-col rounded-[8px] border border-line bg-panel overflow-hidden',
    ...(panelAttrs || {}),
  },
    // `gap-3` is what keeps the title and the badge apart once the title is told not to
    // wrap: with `justify-between` alone the two collapse into each other the moment a
    // title is wide enough to fill the head, which is what 状态沿革（只读）did. The
    // title half is `flex-none` rather than `min-w-0`: a shrinking box plus a nowrap
    // title lets the words overflow their own box, which reads as a title touching the
    // badge even though the two boxes are far apart.
    h('div', { className: 'h-11 flex-none px-5 border-b border-line flex items-center justify-between gap-3' },
      h('div', { className: 'flex items-center gap-2 flex-none' },
        panelGlyph,
        // The head is one line at a fixed height, so a title that wraps would push the
        // panel's own head taller than its badge and split the word across two lines.
        h('h2', { className: 'text-sm font-bold text-ink whitespace-nowrap' }, panelTitle),
      ),
      panelBadge ? h('div', { className: 'ml-auto flex-none flex items-center' }, panelBadge) : null,
    ),
    body,
  )

  const completionBadge = completion && completion.total > 0
    ? h('span', {
      className: 'px-2 py-0.5 rounded border text-xs font-mono ' + (completion.filled === completion.total
        ? 'border-ok/30 bg-ok/10 text-ok'
        : 'border-accent/30 bg-accent/10 text-accent'),
      'data-dn-completion': `${completion.filled}/${completion.total}`,
    }, `${completion.filled} / ${completion.total} 已完成`)
    : null

  if (spec === 'foreshadowing') {
    // The panel head's badge is the derived state spelled out as a word. The stage
    // list marks the current stage with colour alone, which a screen reader cannot
    // read, so the state is named once here as well.
    const threadState = (threadProjection && threadProjection.state) || 'unplanted'
    const stateWord = threadState === 'unplanted' ? '待铺设' : threadState === 'planted' ? '已埋设' : threadState === 'advancing' ? '推进中' : threadState === 'escalating' ? '升级中' : threadState === 'triggered' ? '已触发' : '已闭合'

    return h('div', { className: 'flex-1 min-h-0 flex flex-col px-6 py-4 gap-3' },
      h('div', { className: 'flex-1 min-h-0 grid grid-cols-1 gap-5 md:grid-cols-[68fr_32fr]', 'data-dn-two-column': 'true' },
        formPanel('伏笔档案',
          h('span', { className: 'w-4 h-4 flex-none text-accent flex items-center justify-center', 'data-dn-spec-glyph': 'foreshadowing', 'aria-hidden': 'true' },
            h(Icon, { name: 'hourglass', size: 16 })),
          h('div', { className: 'flex-1 min-h-0 flex flex-col' },
            // The file the panel edits, on its own hairline-separated strip under the
            // head. The head names the record's KIND, so the path is the one place the
            // record says which file it came from — and the author can act on that.
            h('div', { className: 'flex-none px-5 py-2 bg-bg/50 border-b border-line/60' },
              h('span', { className: 'text-xs font-mono text-ink-3' },
                String(filePath || '').replace(/^.*\/(canon\/)/, '$1'))),
            conflictNote,
            status && !recovery && status.includes('失败')
              ? h(Note, { tone: 'danger', icon: 'alert' }, status)
              : null,
            h('div', { ref: formContainerRef, className: 'flex-1 min-h-0 overflow-y-auto p-5 space-y-5' }, renderSpecFields()),
          ),
          completionBadge),
        formPanel('生命周期（只读）', null,
          renderForeshadowingLifecycle(),
          h(Badge, null, stateWord),
          { 'data-dn-col-relations': 'true' }),
      ),
      // Frame 10 draws no action control in either panel head — the left head carries
      // the badge and the right one the state, and nothing else. The record still has
      // to be savable, so the two actions sit in their own bar under the panels rather
      // than inside a head the frame draws clean.
      h('div', { className: 'flex-none flex items-center justify-end gap-2' },
        isDirty ? h(Badge, { tone: 'warn' }, '未保存') : null,
        h('button', {
          type: 'button',
          className: 'appearance-none flex-none px-2.5 py-1 rounded text-xs border transition-colors ' + (isDirty && !busy && !yamlError
            ? 'border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 font-medium'
            : 'border-line bg-panel text-ink-3 cursor-not-allowed'),
          disabled: busy || !isDirty || Boolean(recovery) || Boolean(yamlError),
          onClick: save,
        }, '保存设定'),
        h('button', {
          type: 'button',
          className: 'appearance-none flex-none px-2.5 py-1 rounded text-xs border border-line bg-panel text-ink-2 hover:text-ink hover:bg-raised transition-colors disabled:opacity-50',
          disabled: busy,
          onClick: loadData,
        }, '刷新'),
      ),
    )
  }

  return h(Pane, { flush: true, ariaLabel: '设定档案编辑器' },
    h('div', { className: 'flex-none flex items-center gap-2 px-5 pt-3.5 flex-wrap gap-y-1.5' },
      // A host that already draws the panel header (frame 06's section label plus
      // the source path) owns the file's name, so the editor must not print it a
      // second time. The dirty and completion markers stay: they say something the
      // header cannot.
      // Frame 12 heads each form with "a small rounded box carrying the section's
      // kind glyph" before the name, so two stacked forms are told apart before the
      // title is read. The glyph key is the spec id, which is what `ICON_PATHS`
      // already declares for every canon kind; a spec without one falls back to the
      // generic reference mark rather than to `info`. Suppressed alongside the
      // title when the caller draws its own panel head — frame 06's head already
      // carries this exact glyph, and printing it twice is the defect the
      // `omitFileHeading` branch exists to prevent.
      omitFileHeading
        ? null
        : h('span', { className: 'w-5 h-5 rounded text-accent flex items-center justify-center', 'data-dn-spec-glyph': spec, 'aria-hidden': 'true' },
          h(Icon, { name: ICON_PATHS[spec] ? spec : 'reference', size: 16 })),
      // The record is named by its KIND in the drawer head, which reads it from the
      // same spec table — so this panel prints neither the `.yaml` file name nor a
      // second copy of the kind. `omitFileHeading` therefore now gates the glyph
      // alone: it is still the editor's own heading mark, and a host that draws its
      // own head (frame 06's canon panel) already carries this exact glyph.
      isDirty ? h(Badge, { tone: 'warn' }, '未保存') : null,
      // Frame 16 puts `6 / 7 已完成` at the panel's right, and the amber strip beneath
      // the form names a genuinely empty field. Those two are the panel's whole
      // completeness surface: a third header marker used to sit here, driven by its own
      // hand-written per-spec list that disagreed with the strip's descriptor list (it
      // wanted only `name` for a faction where the strip also wanted 描述 and 目标), so
      // one panel could report "nothing outstanding" and "3 fields empty" at once. No
      // mockup draws that marker, so it is removed rather than given a third source.
      // Frame 20 draws "a small muted badge reading 11 个字段" on the 功法秘籍 panel
      // only — the 道具器物 panel beside it carries the counter but no badge. The
      // number is the panel's own field count (readonly rows included, since they are
      // fields the panel shows), which is why it differs from the counter's
      // denominator. It is derived, never hardcoded: a spec that gains a field updates
      // the badge without anyone editing a literal.
      spec === FIELD_COUNT_BADGE_SPEC && completion && completion.fieldCount > 0
        ? h('span', {
          className: 'text-[11px] text-ink-3 font-mono',
          'data-dn-field-count': String(completion.fieldCount),
        }, `${completion.fieldCount} 个字段`)
        : null,
      completion && completion.total > 0
        ? h('span', {
          className: 'px-2 py-0.5 rounded border text-xs font-mono ' + (completion.filled === completion.total
            ? 'border-ok/30 bg-ok/10 text-ok'
            : 'border-accent/30 bg-accent/10 text-accent'),
          'data-dn-completion': `${completion.filled}/${completion.total}`,
        }, `${completion.filled} / ${completion.total} 已完成`)
        : null,
      h('div', { className: 'flex-1' }),
      spec === 'relations'
        ? h('div', { className: 'flex items-center gap-1 mr-2' },
          h('button', {
            type: 'button',
            'data-dn-view-toggle': 'graph',
            className: 'appearance-none px-2.5 py-1 rounded text-xs border transition-colors ' + (relationsViewMode === 'graph'
              ? 'border-accent/40 bg-accent/10 text-accent font-medium'
              : 'border-line bg-panel text-ink-2 hover:text-ink hover:bg-raised'),
            onClick: () => setRelationsViewMode('graph'),
          }, '关系图谱'),
          h('button', {
            type: 'button',
            'data-dn-view-toggle': 'form',
            className: 'appearance-none px-2.5 py-1 rounded text-xs border transition-colors ' + (relationsViewMode === 'form'
              ? 'border-accent/40 bg-accent/10 text-accent font-medium'
              : 'border-line bg-panel text-ink-2 hover:text-ink hover:bg-raised'),
            onClick: () => setRelationsViewMode('form'),
          }, '列表表单'),
        )
        : null,
      // A character's own page is where its new acquaintances are created, so the
      // edge lands on this character. The directory layer's identical pair anchors on
      // the 第一主角 instead, because it has no character in hand.
      spec === 'character'
        ? h('div', { className: 'flex items-center gap-1 mr-2' },
          h('button', {
            type: 'button',
            'data-dn-create-related': 'ally',
            disabled: busy,
            className: 'appearance-none px-2.5 py-1 rounded text-xs border border-line bg-panel text-ink-2 hover:text-ink hover:bg-raised transition-colors disabled:opacity-50',
            title: '新建一个与' + (formData.name || entityId) + '关联的角色，关系登记在该角色名下',
            onClick: () => createRelatedCharacter(false),
          }, '+ 关联盟友'),
          h('button', {
            type: 'button',
            'data-dn-create-related': 'rival',
            disabled: busy,
            className: 'appearance-none px-2.5 py-1 rounded text-xs border border-line bg-panel text-ink-2 hover:text-ink hover:bg-raised transition-colors disabled:opacity-50',
            title: '新建一个与' + (formData.name || entityId) + '对立的角色，关系登记在该角色名下',
            onClick: () => createRelatedCharacter(true),
          }, '+ 关联对手'),
        )
        : null,
      onActivateProbe && isEntitySpec
        ? h('button', {
          type: 'button',
          className: 'appearance-none px-2.5 py-1 rounded text-xs border border-line bg-panel text-ink-2 hover:text-ink hover:bg-raised transition-colors mr-2',
          // Same wording rule as the listing row's probe: this one button is drawn
          // on all five entity forms, so it names no kind either.
          title: '在关系画布中查看该实体的关系',
          onClick: () => onActivateProbe(entityId),
        }, '关系探针')
        : null,
      ),
      h('header', {
        className: 'flex items-center gap-2 px-5 py-2 flex-wrap gap-y-1.5',
        // Only the two actions a record offers live here; every marker that used to
        // share this band moved up into the flat top bar.
      },
        h('button', {
          type: 'button',
          className: 'appearance-none ml-auto flex-none px-2.5 py-1 rounded text-xs border transition-colors ' + (isDirty && !busy && !yamlError
            ? 'border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 font-medium'
            : 'border-line bg-panel text-ink-3 cursor-not-allowed'),
          disabled: busy || !isDirty || Boolean(recovery) || Boolean(yamlError),
          onClick: save,
        }, '保存设定'),
        h('button', {
          type: 'button',
          className: 'appearance-none flex-none px-2.5 py-1 rounded text-xs border border-line bg-panel text-ink-2 hover:text-ink hover:bg-raised transition-colors disabled:opacity-50',
          disabled: busy,
          onClick: loadData,
        }, '刷新'),
      ),
    conflictNote,
    status && !recovery
      ? (status.includes('失败')
        ? h(Note, { tone: 'danger', icon: 'alert' }, status)
        : status.includes('已保存')
          ? h(Note, { tone: 'ok', icon: 'check' }, status)
          : null)
      : null,
    yamlError
      ? h('div', { className: 'flex-1 min-h-0 overflow-y-auto p-4' },
        h(Note, { tone: 'danger', icon: 'alert' },
          h('div', { style: { fontWeight: 600, marginBottom: '8px' } }, '设定文件语法错误：'),
          h('ul', { style: { margin: 0, paddingLeft: '20px' } },
            yamlError.map((item, idx) =>
              h('li', { key: idx }, (item.line ? '第 ' + item.line + ' 行：' : '') + (item.message || '语法错误'))
            )
          )
        )
      )
      : isEntitySpec
        // Every entity record is two halves like the 伏笔 record: the editable form on
        // the left, and the history the prose wrote on the right. A 道具 form's `status`
        // field is one current value the author typed; the right column is what the
        // manuscript actually did to this thing, which no field can hold. 角色 / 势力 /
        // 空间 have no status field at all, so for them this column is the only place
        // their history is readable anywhere.
        ? h('div', {
          className: 'flex-1 min-h-0 grid grid-cols-1 gap-5 md:grid-cols-[68fr_32fr] px-6 py-4',
          'data-dn-two-column': 'true',
        },
          formPanel(specDisplayName(spec),
            h('span', { className: 'w-4 h-4 flex-none text-accent flex items-center justify-center', 'data-dn-spec-glyph': spec, 'aria-hidden': 'true' },
              h(Icon, { name: ICON_PATHS[spec] ? spec : 'reference', size: 16 })),
            h('div', { ref: formContainerRef, className: 'flex-1 min-h-0 overflow-y-auto p-5 space-y-5' },
              renderSpecFields(),
            ),
            // The completion counter stays in the one flat top bar above this row: a
            // second copy in the panel head would be two signals that can disagree.
            null),
          formPanel('状态沿革（只读）', null,
            renderStateHistory(),
            // The head's badge is the one word the record itself can state: a 道具
            // form's `status`. The other three kinds declare no status field, so they
            // get no badge — a derived "N 次变更" counter was tried and removed: the
            // right column is ~171px wide, the title alone is ~112px, and the counter
            // pushed the head's content past its edge and was clipped.
            typeof formData.status === 'string' && formData.status.length > 0
              ? h(Badge, null, enumLabel('item_status', formData.status))
              : null,
            { 'data-dn-col-relations': 'true' }),
        )
        : spec === 'relations' && relationsViewMode === 'graph'
          ? h('div', { ref: formContainerRef, className: 'flex-1 min-h-0 overflow-y-auto space-y-5', style: { padding: '0' } },
            h(RelationsGraphView, {
              relations: formData.relations || [],
              allEntities: allEntities,
              // The graph's own header states the file it reads, so it must be told
              // which file this drawer actually resolved rather than assume one.
              filePath: resolvePath('canon/relations.yaml'),
              onOpenForm: () => setRelationsViewMode('form'),
            })
          )
          : h('div', { ref: formContainerRef, className: 'flex-1 min-h-0 overflow-y-auto p-5 space-y-5' },
            renderSpecFields(),
          ),
  )
}

/**
 * The 设定 stage: the whole canon directory as a first-class workbench stage.
 *
 * The canon used to be a column of five aggregate cards on the canvas, and its
 * forms were a stack inside 作品总览. Both were the wrong home: the canvas draws the
 * book's own layout (volumes, chapters, scenes, shots), and the overview is a glance
 * plus a set of doorways. The settings are reference material with their own
 * authoring loop — browse a category, open a record, edit it, come back — so they
 * get a stage of their own and both other surfaces link here.
 *
 * Two layers in one stage, the same shape the canvas Focus Drawer uses: the
 * directory lists a category, and choosing a record replaces the listing with that
 * record's form. The back control returns to the listing, so the stage never stacks
 * a second surface on top of the first.
 *
 * @param {{project: object, onStatus?: Function, onSelectStage?: Function}} props - stage inputs.
 * @returns {object} React element.
 */
function SettingStageView({ sessionId, project, onStatus, onSelectStage, initialRecordPath = null, onInitialRecordPathConsumed }) {
  const [category, setCategory] = React.useState('characters')
  // The request names a project-relative record; the stage stores resolved paths,
  // because an unresolved one made the form read a file outside the work.
  const [recordPath, setRecordPath] = React.useState(
    initialRecordPath ? resolveCanonPath((project && project.path) || 'works', initialRecordPath) : null,
  )
  // Which half of a two-part record is open. 世界与法则 lists 世界规则 and 境界阶段 as
  // separate entries even though both live in world.yaml, so the form has to draw
  // only the half the author chose.
  const [recordSection, setRecordSection] = React.useState(null)

  // The overview's 编辑作品信息 entry is a one-shot request: it names the record to
  // open, and the stage clears it so a later visit does not replay it.
  React.useEffect(() => {
    if (!initialRecordPath) return
    setRecordPath(resolveCanonPath((project && project.path) || 'works', initialRecordPath))
    if (typeof onInitialRecordPathConsumed === 'function') onInitialRecordPathConsumed()
  }, [initialRecordPath, onInitialRecordPathConsumed])

  // 关系探针 is the same action the drawer's rows and the entity form offer; it hands
  // the entity to the relations stage rather than opening a second detail surface.
  const activateProbe = (entityId) => {
    if (typeof onSelectStage === 'function') onSelectStage('relations', { focusEntityId: entityId })
  }

  if (recordPath) {
    // Each record kind has its own page name in the design, and two of them do not
    // match their directory's label (角色谱系 lists 角色档案, 伏笔资产 opens 伏笔档案),
    // so the title is read from the file rather than from the category.
    const recordTitle = recordSection === 'rules'
      ? '世界规则'
      : recordSection === 'progression'
        ? '境界阶段'
        : canonRecordTitle(recordPath)
    // The design keeps the drawer head and the category tabs on screen while a record is
    // open — only the body below them changes — so the form draws the same shell the
    // directory does, with the tab row lighting the category the open file belongs to.
    const recordCategory = canonCategoryForPath(recordPath) || category
    // A record drawn as two bordered panels carries its own name in the left panel's
    // head, so the page band above it would print that name a second time. Every
    // entity record is two panels now (form + 状态沿革), plus 伏笔 which already was.
    const twoPanelEntityFile = /^(char|faction|loc|item|art)_/.test(String(recordPath || '').split('/').pop() || '')
    const isTwoPanelRecord = recordCategory === 'foreshadowing' || twoPanelEntityFile
    return h('div', { className: 'dn-canon-stage', 'data-dn-canon-stage': 'true' },
      h('div', { className: 'h-12 bg-bg border-b border-line px-4 md:px-6 flex items-center justify-between gap-3 shrink-0' },
        h('div', { className: 'flex items-center space-x-3 min-w-0' },
          h('span', { className: 'hidden md:inline-block px-1.5 py-0.5 rounded text-[11px] font-bold bg-accent/15 border border-accent/30 text-accent' }, '目录'),
          h('h1', { className: 'text-sm font-bold text-ink tracking-wide whitespace-nowrap' }, '设定目录'),
          h('span', { className: 'hidden md:inline text-xs font-mono text-ink-2' }, 'canon/'),
        ),
        h('div', { className: 'flex items-center space-x-3 text-xs' },
          // Frame 10 states the open category and its tally on this side of the head:
          // 伏笔资产 · 2 条. Each category's unit is the one its own frame prints
          // (势力与空间 · 7 处, 宝物与功法 · 0 件, 世界与法则 · 2 个条目), so the head never
          // counts threads in characters. 角色谱系's frame states a completion ratio
          // instead of a tally, so it keeps the bare label rather than inventing one.
          h('span', { className: 'text-ink-2 whitespace-nowrap' },
            CANON_COUNT_UNITS[recordCategory]
              ? canonCategoryLabel(recordCategory, '设定') + ' · ' + canonCategoryCount(recordCategory, (project && project.bible_summary) || {}) + ' ' + CANON_COUNT_UNITS[recordCategory]
              : canonCategoryLabel(recordCategory, '设定')),
        ),
      ),
      h(CanonCategoryTabs, {
        activeCategory: recordCategory,
        summary: (project && project.bible_summary) || {},
        onSelectCategory: (catId) => {
          setCategory(catId)
          setRecordPath(null)
          setRecordSection(null)
        },
      }),
      h('div', { className: 'h-9 px-4 md:px-6 flex items-center justify-between shrink-0 bg-bg text-xs' },
        h('button', {
          type: 'button',
          className: 'appearance-none bg-transparent border-0 p-0 m-0 flex items-center space-x-1.5 text-ink-2 hover:text-accent transition-colors group cursor-pointer',
          'data-dn-canon-back': 'true',
          onClick: () => { setRecordPath(null); setRecordSection(null) },
        },
          h('span', { className: 'group-hover:-translate-x-0.5 transition-transform' }, '←'),
          h('span', { className: 'hidden md:inline' }, '返回设定目录'),
        ),
        // Frames 04/06/08/09/13 name where the open record lives on this side of the
        // back control: the category, then the file it came from in monospace. Frame
        // 10 draws only the category, because its record's own panel head carries the
        // path — so printing it here too would put the same path on screen twice.
        h('span', { className: 'text-ink-3 text-[11px] truncate' },
          recordCategory === 'foreshadowing'
            ? canonCategoryLabel(canonCategoryForPath(recordPath), '设定')
            : h('span', { className: 'font-mono' },
              canonCategoryLabel(canonCategoryForPath(recordPath), '设定') + ' · ' +
              String(recordPath).replace(/^.*\/canon\//, 'canon/'))),
      ),
      // The record's own name is the page title under that bar (世界规则, 境界阶段,
      // 角色档案 …); a two-part record is titled by the half the author opened. The
      // 伏笔 record draws that name in its own panel head instead (frame 10 heads the
      // left panel 伏笔档案), so the band is suppressed for it rather than printing
      // the same name twice. A 道具 record is now a two-panel record too and heads its
      // left panel with the same word, so it is suppressed on the same rule — a 功法
      // record is still one flat form and keeps its band.
      isTwoPanelRecord
        ? null
        : h('div', { className: 'flex items-center justify-between px-5 pt-4' },
          h('h2', { className: 'text-sm font-bold text-ink tracking-tight' }, recordTitle),
          h('div', { className: 'dn-spacer' }),
        ),
      h(CanonEntityView, {
        key: project.project_id + ':canon-stage:' + recordPath + ':' + (recordSection || ''),
        sessionId,
        project,
        filePath: recordPath,
        section: recordSection,
        onStatus,
        onActivateProbe: activateProbe,
        // 新建关联角色 lands on the character it just made, so the stage swaps to
        // that record instead of leaving the author on the one they came from.
        onOpenRecord: (path) => { setRecordPath(path); setRecordSection(null) },
        // The 关系画布 stage draws the network graph, so this stage's route into the
        // register is the editable card form. Two stages, two views of one file.
        initialRelationsView: 'form',
      }),
    )
  }

  return h('div', { className: 'dn-canon-stage', 'data-dn-canon-stage': 'true' },
    h(CanonDirectoryView, {
      key: project.project_id + ':canon-stage-dir:' + category,
      sessionId,
      project,
      category,
      onSelectRecord: (record) => {
        if (!record || !record.path) return
        setRecordPath(record.path)
        setRecordSection(record.section || null)
      },
      onStatus,
      onActivateProbe: activateProbe,
      onSelectCategory: setCategory,
    }),
  )
}
