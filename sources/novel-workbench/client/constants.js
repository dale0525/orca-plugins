// Novel Workbench workbench V2 — geometry constants and shared vocabulary.
// This file is the single source of truth for the workbench's layout numbers.
// The layout numbers these constants feed are the canvas data-flow layout
// contract asserted by tests/workbench-v2-*.test.mjs.

// Horizontal space the Chat column occupies inside the centre column.
const CHAT_DEFAULT = 460
const CHAT_MIN = 360
const CHAT_MAX = 640
// Minimum clearance between the Chat column edge and the conversation content.
const CHAT_SIDE_CLEARANCE = 16
// Conversation content never narrows below this, whatever the column width.
const CHAT_CONTENT_MIN = 280

// Space the workbench main region insists on keeping.
const MAIN_FLOOR = 420
// The centre column must be at least this wide before the workbench takes over.
// It is the two floors the squeeze has to satisfy at once — the workbench's own
// region and the narrowest conversation content that is still legible — so the
// threshold cannot drift away from what computeGeometry can actually divide. A
// tighter centre is refused rather than handed a workbench whose content would
// be cut off, which is the only failure mode worse than not showing it.
const CENTER_ENGAGE_MIN = MAIN_FLOOR + CHAT_CONTENT_MIN

// A viewport at or below this width is the mobile form: the workbench and the
// conversation never share the screen. One is shown, the other is one control
// away — the composer entry opens the workbench, the workbench's top bar returns
// to the conversation.
//
// The number is the host theme's own mobile breakpoint, not a value derived from
// the workbench's own floors. It used to be `CENTER_ENGAGE_MIN + 56` = 756, which
// only answered "where does the desktop split stop fitting" — so every tablet
// between 757 and 900 still got the desktop split, 404px per column at 834px,
// while the theme around it had already switched to its mobile layout. Below
// 900px the window is a phone or a tablet in portrait; above it there is room
// for both panes. Asserted by tests/workbench-v2-geometry.test.mjs.
const MOBILE_MAX_WIDTH = 900

// Gap kept around the workbench so host drag handles stay reachable.
const WORKBENCH_GUTTER = 8

// Stage list. `library` is the pre-selection landing (a gallery of works) and is
// therefore not offered as a per-work stage. `overview` is where selecting a work
// lands: the work's own front page, which states what the work is and offers every
// other stage as an entry.
// The two relation-shaped pictures sit beside the main canvas rather than inside
// it: the main canvas describes the book's own layout, and a network of entities
// and a timeline of threads are different questions about the same book. Each is
// one stage, so the writer opens the picture they mean instead of opening the
// canvas and switching a layer on.
// `canon` is the setting stage: the world, its rules and its cast are a body of
// reference material with its own authoring loop, not a layer of the book's layout,
// so they get a stage of their own rather than five aggregate cards on the canvas.
const STAGE_ITEMS = [
  { id: 'library', label: '作品库', icon: 'library', perWork: false },
  { id: 'overview', label: '作品总览', icon: 'overview', perWork: true },
  { id: 'volumes', label: '卷与章', icon: 'canvas', perWork: true },
  { id: 'canon', label: '设定', icon: 'book', perWork: true },
  { id: 'relations', label: '关系画布', icon: 'relations', perWork: true },
  { id: 'foreshadowing', label: '伏笔画布', icon: 'foreshadowing', perWork: true },
  { id: 'novel', label: '小说', icon: 'novel', perWork: true },
  { id: 'screenplay', label: '剧本', icon: 'screenplay', perWork: true },
  { id: 'production', label: '镜头板', icon: 'production', perWork: true },
  { id: 'voices', label: '音色库', icon: 'voices', perWork: true },
]

/** Stages offered once a work is selected. */
const WORK_STAGE_ITEMS = STAGE_ITEMS.filter((item) => item.perWork)

// The panes 卷与章 can be showing. The stage hosts two views over the same book —
// the chapter list and the outline tree — and either one can open a document: a
// chapter, an outline event's prose, a unit's concatenated prose, or a volume's
// 卷纲. The breadcrumb routes between them, so which pane is open is workbench
// state rather than component state.
//
// `volume-outline` names the 卷纲 form, not the outline view: the outline view is
// the stage's own second view (`volumesView`), not a document opened from it.
const VOLUMES_PANES = ['list', 'chapter', 'event', 'unit', 'volume-outline']

// The two views 卷与章 offers. `outline` is the 卷 > 单元 > 事件 tree and is the
// stage's default reading — the plan the prose is written from; `chapters` is the
// volume-and-chapter list of what that plan has been cut into. Order matters: the
// first entry is the default, and the segmented control draws them in this order.
const VOLUMES_VIEWS = ['outline', 'chapters']

// Stage id used by the Host data model for each navigable view.
const VIEW_STAGE = {
  library: '01_novel',
  volumes: '01_novel',
  canon: '01_novel',
  relations: '01_novel',
  foreshadowing: '01_novel',
  overview: '01_novel',
  novel: '01_novel',
  screenplay: '02_screenplay',
  production: '03_production',
  voices: '01_novel',
}

const STAGE_TITLES = {
  '01_novel': '小说',
  '02_screenplay': '剧本',
  '03_production': '镜头板',
}

const NAV_VIEW_IDS = STAGE_ITEMS.map((item) => item.id)

function clampNumber(value, min, max) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return min
  if (numeric < min) return min
  if (numeric > max) return max
  return numeric
}

function stageIdForView(view) {
  return VIEW_STAGE[view] || '01_novel'
}

function stageTitle(stage) {
  return STAGE_TITLES[stage] || stage || '未开始'
}

/**
 * The Chinese wording for each reason the activation gate can refuse (frame 01
 * band 4).
 *
 * The five reason tokens are the gate's own closed vocabulary (gating.js:41-45).
 * The sentences live here — beside the other stage/reason vocabulary — so the
 * gate and anything reporting on it cannot drift apart, and so the diagnostic
 * never has to invent a phrase at the point of logging.
 *
 * The wording is the frame's own column, including the two that restate their
 * condition because the condition itself is the actionable part.
 */
const GATE_REASON_TEXT = {
  'host-anchors-missing': '未找到宿主锚点（DOM Container 无效或已被父框架注销）',
  'center-claimed': '中心列已被占用（全屏大纲编辑器或独立全景图正在独占渲染槽位）',
  collapsed: '作者已收起工作台（主画布降解为后台待命态）',
  'other-workspace': '当前会话不在本工作区（会话归属于非本作品的跨工程操作流）',
  'center-too-narrow': '中心列窄于 ' + CENTER_ENGAGE_MIN + 'px',
}

/**
 * Closed prefix -> spec mapping for canon entities.
 * Mirrors the frozen prefix set in story-schema.mjs (ENTITY_SPEC_BY_PREFIX).
 */
const ENTITY_SPEC_BY_PREFIX = {
  char: 'character',
  faction: 'faction',
  loc: 'location',
  item: 'item',
  art: 'technique',
}

/**
 * Strip a trailing ` (english)` gloss from a display label.
 *
 * The spec labels read `名称 (name)`, and every surface that shows one to the writer
 * wants just the Chinese half. Three call sites needed this and each had its own copy
 * of the pattern; one had drifted (it omitted the trailing `\s*`, so a label with a
 * space after the parenthesis kept its gloss). The pattern lives here — ahead of every
 * consumer in the fragment order — so the rule has one owner.
 *
 * @param {string} label - a spec label such as `品阶 (tier)`.
 * @returns {string} the label without its gloss.
 */
function stripLabelGloss(label) {
  return String(label ?? '').replace(/\s*\([^)]*\)\s*$/, '')
}

/**
 * Read one enum value's display label from `ENUM_OPTIONS`.
 *
 * The topology board's chips and the entity form's dropdowns print the same enums;
 * the table lives here so neither surface retypes a word. It sits beside
 * `stripLabelGloss`, whose rule it applies.
 *
 * @param {string} enumName - key into `ENUM_OPTIONS`, e.g. 'world_scope'.
 * @param {string} value - the stored value, e.g. 'ancient'.
 * @returns {string} the label without its parenthesised value, or the raw value when
 *   the table has no entry (an unknown value must still be shown, not blanked).
 */
function enumLabel(enumName, value) {
  const table = ENUM_OPTIONS[enumName]
  const found = Array.isArray(table) ? table.find((option) => option.value === value) : null
  if (!found) return String(value)
  return stripLabelGloss(found.label)
}

/**
 * The Chinese name of each of the 14 closed `relation_type` values.
 *
 * This lives here, and not in a view, because two surfaces render the same
 * vocabulary: the relation form's type column and the frame-14 network graph's
 * legend and edge labels. `story/relations-graph.js` is concatenated BEFORE
 * `views/canon-entity.js`, so a copy kept in the view is not even in scope for the
 * graph — a second copy would be the only alternative, and the legend would then
 * be able to name a relation the form cannot produce.
 *
 * The keys are the contract's closed set; the values are the words frame 14 prints.
 */
const RELATION_TYPE_LABELS = {
  leads: '统领',
  member_of: '成员',
  controls: '控制',
  alliance: '同盟',
  opposes: '对立',
  contests: '争夺',
  rivalry: '竞争',
  family: '亲族',
  relationship: '情感',
  tension: '张力',
  secret_at: '秘密所在',
  base_at: '据点所在',
  event_at: '事件发生地',
  active_at: '活动于',
}

/**
 * The relation type each fixed entity tie is drawn as (plan D1).
 *
 * A fixed tie has no type of its own — `faction.leader_id` means 统领, not a
 * string the entity carries — so the mapping has to live somewhere. It lives
 * here beside the vocabulary it draws from: `story/relations-graph.js` may not
 * name a relation literal (one closed set, one owner), and deriving the type by
 * reverse-looking-up a Chinese label silently breaks the day a label is reworded.
 */
const FIXED_RELATION_TYPES = {
  leader: 'leads',
  headquarters: 'base_at',
  parent_location: 'member_of',
  controller: 'controls',
  owner: 'controls',
  faction: 'controls',
  practitioner: 'controls',
}

/**
 * The two relation types that state membership of a faction. The graph draws these as
 * containment — the faction becomes a box around the member — so it needs the set by
 * name, and the vocabulary keeps one owner.
 */
const MEMBERSHIP_RELATION_TYPES = new Set(['leads', 'member_of'])

/**
 * The word each fixed tie prints, beside `FIXED_RELATION_TYPES` for the same reason.
 *
 * Several ties collapse onto one type — `owner`, `faction` and `practitioner` are all
 * `controls` — so the type label alone cannot say which tie a dashed edge is. These
 * are relation display words, so they belong with the rest of the vocabulary here
 * rather than in the graph, which may not own any of it.
 */
const FIXED_RELATION_LABELS = {
  leader: '统领',
  headquarters: '据点所在',
  parent_location: '上级空间',
  controller: '控制',
  owner: '初始归属',
  faction: '归属势力',
  practitioner: '修习者',
}

/**
 * The Chinese name of each of the five closed `sentiment` values.
 *
 * Shared for the same reason as `RELATION_TYPE_LABELS`: the relation form labels
 * its sentiment column with these words and frame 14's graph legend prints them
 * beside the colour swatches. Both read this one map, so the legend cannot name a
 * tone the form is unable to record.
 */
const RELATION_SENTIMENT_LABELS = {
  positive: '正面',
  neutral: '中性',
  conflict: '冲突',
  mixed: '混合',
  unstable: '不稳定',
}

/**
 * The glyph each of the three closed `direction` values prints as.
 *
 * Shared for the same reason again: frame 14's edge labels and its selection
 * context card both state which way a relation points, and the list form states it
 * in a table cell. One map keeps all three from disagreeing about which arrow
 * means "from the selected entity outwards".
 */
const RELATION_DIRECTION_LABELS = {
  source_to_target: '→',
  target_to_source: '←',
  mutual: '相互',
}

/**
 * Which family each relation type belongs to (frame 14).
 *
 * This lives in `constants.js` because three surfaces need the split and they sit in
 * three different fragments: the drawer's footprint list (`views/canon-entity.js`,
 * fragment 108), the canvas ego lens (`canvas/model.js`, fragment 11) and the graph's
 * legend and edge colour (`story/relations-graph.js`, fragment 21). Only this file
 * precedes all three, so a copy anywhere else could not be read by the others — and
 * the legend would then be able to colour a relation the form cannot produce.
 */
const RELATION_TYPE_FAMILIES = {
  // Social
  leads: 'social',
  member_of: 'social',
  controls: 'social',
  alliance: 'social',
  opposes: 'social',
  contests: 'social',
  rivalry: 'social',
  family: 'social',
  relationship: 'social',
  tension: 'social',
  // Spatiotemporal
  secret_at: 'spatiotemporal',
  base_at: 'spatiotemporal',
  event_at: 'spatiotemporal',
  active_at: 'spatiotemporal',
}

/**
 * Which side of the protagonist each social relation type puts a character on.
 *
 * 立场 is derived, not stored (see `deriveStance`), so the register's own type is the
 * only place the direction of a two-sided relation is written down. The three values
 * mirror the derived stances; a type with no entry states no side, which is why
 * membership and the four spatiotemporal types are absent rather than mapped to 中立 —
 * "has no opinion" and "says nothing about sides" are different facts.
 *
 * The membership types (`leads`, `member_of`) are absent for the reason above: they
 * point at a faction, not at the protagonist, so they never appear on a protagonist-facing
 * edge and cannot state a side. The four spatiotemporal types are absent for the same
 * reason — 活动于 and 据点所在 locate a character, they do not take sides.
 */
const RELATION_STANCE_SIDES = {
  alliance: 'ally',
  relationship: 'ally',
  family: 'ally',
  opposes: 'opponent',
  contests: 'opponent',
  rivalry: 'opponent',
  tension: 'opponent',
  controls: 'opponent',
}

/**
 * The Chinese word each derived stance prints, and the closed set `deriveStance` returns.
 *
 * Not an `ENUM_OPTIONS` entry: nothing stores a stance, so no form may offer it as a
 * dropdown value. The 角色谱系 row is the only surface that prints these words.
 */
const STANCE_LABELS = {
  ally: '盟友',
  neutral: '中立',
  opponent: '对立/反派',
}

/**
 * Where a character stands relative to the protagonist, derived from the relation
 * register. Never stored: a stored stance is a second copy of a fact the edges already
 * hold, and it goes stale the moment an author edits one (see the module comment in
 * `tests/canon-stance-derivation.test.mjs`).
 *
 * Only edges between this character and the protagonist count. An edge to a third party
 * says nothing about where this character stands with the protagonist, and a membership
 * edge says nothing about sides at all.
 *
 * Opposition wins when a character carries both kinds of protagonist-facing edge:
 * a character can genuinely hold 对立 and 同盟 edges at once, so letting the last
 * row win would flip the label with the register's order.
 *
 * The type alone decides. `sentiment` is deliberately not consulted: measured against
 * both works' registers, gating the ally side on the tone changes no character's outcome
 * (the tones that would matter are not stored), so reading it would be a branch no data
 * reaches.
 *
 * @param {unknown} characterId - the character whose stance is wanted.
 * @param {unknown} protagonistId - the work's protagonist, or a falsy value.
 * @param {Array<object>} relations - `canon/relations.yaml`'s `relations` array.
 * @returns {'ally'|'neutral'|'opponent'} the derived stance.
 */
function deriveStance(characterId, protagonistId, relations) {
  const id = String(characterId || '')
  const protagonist = String(protagonistId || '')
  // The protagonist's own stance is measured against themselves, so there is nothing to
  // derive. Returning 中立 keeps the function total rather than making every caller
  // special-case the first row.
  if (id === '' || protagonist === '' || id === protagonist) return 'neutral'
  let ally = false
  for (const relation of Array.isArray(relations) ? relations : []) {
    if (!relation) continue
    const from = String(relation.from || '')
    const to = String(relation.to || '')
    const other = from === id ? to : (to === id ? from : '')
    // Either direction counts: the register may write 主角 → 角色 or the reverse, and
    // both state the same tie.
    if (other !== protagonist) continue
    const side = RELATION_STANCE_SIDES[String(relation.type || '')]
    if (!side) continue
    if (side === 'opponent') return 'opponent'
    ally = true
  }
  return ally ? 'ally' : 'neutral'
}

/**
 * The five Canon categories, in the order the drawer renders them.
 *
 * One list, two consumers: the directory layer and the detail layer both draw the
 * same tab row, because the design requires the two layers to behave as one
 * drawer. Duplicating the list is what let them drift apart.
 */
// `views/canon-entity.js` draws the quick-summon buttons for a category, both in the
// directory layer and on frame 15's topology panel. Only this file precedes it, so the
// words live here rather than in a second table beside the view's own copy.
// Enum value -> display label, shared by the entity forms and frame 15's topology
// chips. Both surfaces print the same enum (a faction's `tier`, a location's
// `world_scope`), so the words live in one table rather than being retyped: two
// copies would let the board and the form call one tier two different things.
//
// This file is concatenated before both consumers (`story/canon-topology.js` and
// `views/canon-entity.js`), which is why the table is here and not beside the form.
const ENUM_OPTIONS = {
  rule_category: [
    { value: 'physics_and_magic', label: '物理与超凡 (physics_and_magic)' },
    { value: 'economy_and_rules', label: '经济与规则 (economy_and_rules)' },
    { value: 'social_and_order', label: '社会与秩序 (social_and_order)' },
  ],
  // Projected from the shared map rather than re-typed: this list, the graph legend
  // and the graph's edge labels must name the same 14 types, and four hand-kept
  // copies of one closed set is four chances to disagree.
  relation_type: Object.keys(RELATION_TYPE_LABELS).map((type) => ({
    value: type,
    label: RELATION_TYPE_LABELS[type] + ' (' + type + ')',
  })),
  // Same shape as its two siblings: the shared map owns the wording, so the option the
  // writer picks and the glyph the card head prints are the same three words. Spelling
  // two of the three values out as `from → to` / `to → from` here made the dropdown
  // disagree with the sentence directly above it about one field.
  relation_direction: Object.keys(RELATION_DIRECTION_LABELS).map((value) => ({
    value,
    label: RELATION_DIRECTION_LABELS[value] + ' (' + value + ')',
  })),
  relation_sentiment: Object.keys(RELATION_SENTIMENT_LABELS).map((value) => ({
    value,
    label: RELATION_SENTIMENT_LABELS[value] + ' (' + value + ')',
  })),
  volume_status: [
    { value: 'active', label: '进行中 (active)' },
    { value: 'planned', label: '规划中 (planned)' },
  ],
  climax_payoff_status: [
    { value: 'active', label: '生效 (active)' },
    { value: 'fulfilled', label: '已兑现 (fulfilled)' },
    { value: 'transformed', label: '已转化 (transformed)' },
  ],
  faction_tier: [
    { value: 'major', label: '主要 (major)' },
    { value: 'minor', label: '次要 (minor)' },
    { value: 'background', label: '背景 (background)' },
  ],
  world_scope: [
    { value: 'modern', label: '现代 (modern)' },
    { value: 'ancient', label: '古代 (ancient)' },
    { value: 'special', label: '特殊 (special)' },
  ],
  item_tier: [
    { value: 'mortal', label: '凡品 (mortal)' },
    { value: 'spiritual', label: '灵品 (spiritual)' },
    { value: 'magic_treasure', label: '法宝 (magic_treasure)' },
    { value: 'artifact', label: '灵宝 (artifact)' },
    { value: 'divine', label: '仙器 (divine)' },
  ],
  item_category: [
    { value: 'weapon', label: '兵器 (weapon)' },
    { value: 'armor', label: '防具 (armor)' },
    { value: 'tool', label: '器物 (tool)' },
    { value: 'consumable', label: '消耗品 (consumable)' },
    { value: 'legacy', label: '传承 (legacy)' },
  ],
  item_status: [
    { value: 'active', label: '可用 (active)' },
    { value: 'dormant', label: '沉寂 (dormant)' },
    { value: 'damaged', label: '受损 (damaged)' },
    { value: 'destroyed', label: '已毁 (destroyed)' },
  ],
  technique_tier: [
    { value: 'yellow', label: '黄阶 (yellow)' },
    { value: 'mystery', label: '玄阶 (mystery)' },
    { value: 'earth', label: '地阶 (earth)' },
    { value: 'heaven', label: '天阶 (heaven)' },
    { value: 'immortal', label: '仙阶 (immortal)' },
  ],
  // Frame 10 draws this enum as a three-way segmented control reading 低 / 中 / 高 from
  // left to right, one word per segment, so the table carries those short words in
  // that order. No other surface prints this enum: the story panel's ripple chips
  // name the same three values 高/中/低, so nothing loses a longer label.
  foreshadowing_priority: [
    { value: 'low', label: '低' },
    { value: 'medium', label: '中' },
    { value: 'high', label: '高' },
  ],
  foreshadowing_category: [
    { value: 'mystery', label: '悬念 (mystery)' },
    { value: 'promise', label: '承诺 (promise)' },
    { value: 'cost', label: '代价 (cost)' },
  ],
  // The prominence ladder the 角色谱系 listing ranks by. Where a character stands
  // relative to the protagonist (盟友 / 中立 / 对立) is not a stored value and so has no
  // entry here: it is derived from the relation register by `deriveStance`, which
  // reads the same words this table would have held.
  role: [
    { value: 'protagonist', label: '主角 (protagonist)' },
    { value: 'supporting', label: '重要配角 (supporting)' },
    { value: 'minor', label: '次要角色 (minor)' },
  ],
}

// label is the only display word a category has: the tab draws it and the pane's
// accessible name is built from it plus a tally. The table used to carry an en field
// that no surface ever read, holding a word the UI is not written in.
const CANON_CATEGORIES = [
  { id: 'characters', label: '角色谱系', quickSlots: ['+ 核心对手', '+ 关键盟友'] },
  { id: 'factions_locations', label: '势力与空间', quickSlots: ['+ 起始地点', '+ 核心势力'] },
  { id: 'items_arts', label: '宝物与功法', quickSlots: ['+ 宝物', '+ 功法'] },
  // 世界与法则 has no quick slot: its two entries are fixed records inside one file,
  // not new entities to create. The other four categories create a record per slot.
  { id: 'world_rules', label: '世界与法则', quickSlots: [] },
  { id: 'foreshadowing', label: '伏笔资产', quickSlots: ['+ 新伏笔'] },
]

/**
 * Display words for the canon sections that are NOT entries in `CANON_CATEGORIES`.
 *
 * The 作品总览 stage draws three panels that the canon category table has no id for:
 * the book itself (this stage's own subject) and the relations file (not a canon
 * category). They still need one home, because two surfaces name them — the panel
 * head and the 世界与法则 directory listing — and a literal in each could drift with
 * no test noticing, since each surface renders only its own copy.
 */
const CANON_SECTION_LABELS = {
  book: '作品信息',
  relations: '人物关系网络',
}

/**
 * The display word for one canon category, read from the table above.
 *
 * Several surfaces name a canon section — the 设定 stage's tabs, the drawer head, and
 * the 作品总览 panel — and a literal at any one of them can drift from the others with
 * no test noticing, because each surface only ever renders its own copy.
 * `fallback` covers the ids the table does not carry (the 作品总览 stage's own book
 * panel and the relations file, which is not a canon category).
 *
 * @param {string} categoryId - one of `CANON_CATEGORIES[].id`.
 * @param {string} [fallback] - word to use when the table has no such id.
 * @returns {string} the category's display label.
 */
function canonCategoryLabel(categoryId, fallback) {
  const found = CANON_CATEGORIES.find((category) => category.id === categoryId)
  return (found && found.label) || fallback || categoryId
}

/**
 * The quick-summon slots for one canon category.
 *
 * The directory layer and frame 15's topology panel both offer these buttons, so the
 * words live on `CANON_CATEGORIES` itself — the list both already read — rather than
 * in a second table beside it.
 *
 * @param {string} categoryId - one of `CANON_CATEGORIES[].id`.
 * @returns {Array<string>|null} the slot labels, or null for an unknown category.
 */
function canonQuickSlotsForCategory(categoryId) {
  const cat = CANON_CATEGORIES.find((c) => c.id === categoryId)
  return cat ? cat.quickSlots : null
}

