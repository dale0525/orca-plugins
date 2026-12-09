// ── Inception catalogue · prompt compiler ──────────────────────────
// The single source of truth for the inception task text and for how the
// author's already-filled fields are rendered into it.
//
// The instruction's reader is a model, not another program: it is one string of
// natural language, not a JSON contract. Compilation is a pure function
// Same input, same output, no clock, no randomness, no network, no
// `localStorage` — so it can be unit-tested and so the Agent always receives the
// same task for the same idea.
//
// This fragment is ordered after `genres.js` and before `inception-wizard.js`,
// so it consumes `asText` / `normalizeTagList` as ordinary forward dependencies.

const INCEPTION_PROMPT_TITLE = '请帮我立项一部新的网络小说。我会和你一起把设定定下来，最后由你直接把项目建好。'

/** The one command the Agent needs to persist a finished project. */
const SCAFFOLD_CLI_COMMAND = 'node scripts/scaffold-inception.mjs --payload <你写好的 payload.json>'

/**
 * The five target tiers, listed for the Agent's own judgement.
 *
 * Deliberately the plan's frozen wording rather than a projection of
 * `SCALE_SUGGESTIONS.label`, which says `短篇精炼` / `中篇紧凑` for the first two.
 * The difference is not an oversight and not the same case as the genre menu
 * below: no payload field carries a tier name, so nothing downstream keys on it —
 * the Agent only uses the tier to decide the volume count. The genre menu had to
 * match the catalogue because `resolveSkillRoute` looks names up by exact key and
 * silently returns no genre pages on a miss. Here the frozen text is accurate
 * enough and is the contract, so it stands.
 */
const INCEPTION_SCALE_CHOICES = '短篇 / 中篇 / 标准长篇 / 宏篇连载 / 巨构鸿篇'

/**
 * The 13 main categories, listed for the Agent's own judgement.
 *
 * Projected from `MAIN_GENRES` rather than hand-copied: this is the same F14
 * lesson the payload enums follow. A hand-written copy had already
 * drifted — it said `群像战争` while the catalogue's own routing key is
 * `群像战争·争霸` — so the Agent could have echoed a category name that matches
 * no `SKILL_ROUTE_BY_GENRE` entry. `genres.js` is the first fragment, so
 * `MAIN_GENRES` is in scope here.
 */
const INCEPTION_GENRE_CHOICES = MAIN_GENRES.map((genre) => genre.name).join(' / ')

// ── known rendering (a testable contract rather than a style choice) ───

/** Ordered list display: `a\nb` and `a, b` both mean two items. */
function parseTextList(value) {
  if (Array.isArray(value)) return normalizeTagList(value)
  const text = String(value === null || value === undefined ? '' : value)
  return normalizeTagList(text.replace(/\n/g, ','))
}

/**
 * Read a chapter range as a `[start, end]` integer pair, which is the shape the
 * payload's `climax_payoff.target_chapter_range` requires. `"12 - 16"`, `"12-16"`,
 * `"12,16"` and `[12,16]` all yield `[12, 16]`; anything unreadable or inverted
 * yields `null` so the caller can omit the field rather than invent a range.
 * @param {*} value - raw range from the wizard form.
 * @returns {number[]|null} the pair, or null.
 */
function climaxRangePair(value) {
  if (Array.isArray(value)) {
    if (value.length < 2) return null
    const start = Number.parseInt(value[0], 10)
    const end = Number.parseInt(value[1], 10)
    if (!Number.isInteger(start) || !Number.isInteger(end) || end < start) return null
    return [start, end]
  }
  const text = asText(value).replace(/[～~—–]/g, '-').replace(/[,，]/g, '-')
  const match = /^(\d+)\s*-\s*(\d+)$/.exec(text)
  if (!match) return null
  const start = Number.parseInt(match[1], 10)
  const end = Number.parseInt(match[2], 10)
  if (end < start) return null
  return [start, end]
}

/**
 * Canonical chapter range: `"12 - 16"`, `"12-16"`, `[12,16]` and `"12,16"` all
 * become `"12-16"`. Returns '' when the value cannot be read as two numbers.
 * @param {*} value - raw range from the wizard form.
 * @returns {string} canonical `start-end` text, or ''.
 */
function normalizeClimaxRange(value) {
  const pair = climaxRangePair(value)
  return pair ? `${pair[0]}-${pair[1]}` : ''
}

/** Read the volume plan half of the wizard state without inventing values. */
function readVolumePlan(form) {
  if (asText(form.volumeMode) === 'flat') return []
  const volumes = Array.isArray(form.volumes) ? form.volumes : []
  return volumes.map((volume, index) => {
    const out = { title: asText(volume && volume.title) || `第${index + 1}卷` }
    const goal = asText(volume && volume.narrative_goal)
    const hook = asText(volume && volume.ending_hook)
    if (goal) out.narrative_goal = goal
    if (hook) out.ending_hook = hook
    // The payoff is nested and the range is an integer pair because that is the
    // shape `sanitizeVolumePlanPayload` reads (`climax_payoff.target_chapter_range`).
    // The wizard's own `climax_promise`/`climax_stakes`/`climax_range` state names
    // must not leak here: an Agent echoing them would lose the whole payoff.
    const promise = asText(volume && volume.climax_promise)
    const stakes = asText(volume && volume.climax_stakes)
    const range = climaxRangePair(volume && volume.climax_range)
    const payoff = {}
    if (promise) payoff.promise = promise
    if (stakes) payoff.stakes = stakes
    if (range) payoff.target_chapter_range = range
    if (Object.keys(payoff).length) out.climax_payoff = payoff
    return out
  })
}

/**
 * The `known` block: every field the author already wrote, in the shape of the
 * payload the Agent will eventually produce. Field names are the落盘
 * contract's snake_case names, never the wizard's internal state names, so the
 * vocabulary the Agent reads matches the vocabulary it must write.
 * @param {object} form - the wizard's form snapshot (`wizardState()`).
 * @returns {object} only the non-empty fields.
 */
function readKnownFields(form) {
  const state = form || {}
  const known = {}
  const title = asText(state.bookTitle)
  if (title) known.title = title
  const premise = asText(state.premise)
  if (premise) known.premise = premise
  const spine = asText(state.strategicSpine)
  if (spine) known.strategic_spine = spine
  const audience = asText(state.audience)
  if (audience) known.audience = audience
  const selling = parseTextList(state.sellingPoints)
  if (selling.length) known.selling_points = selling
  const promises = parseTextList(state.readerPromises)
  if (promises.length) known.reader_promises = promises
  const taboo = parseTextList(state.taboo)
  if (taboo.length) known.taboo = taboo

  if (state.grandHookEnabled) {
    const hookTitle = asText(state.grandHookTitle)
    const hookDescription = asText(state.grandHookDescription)
    if (hookTitle || hookDescription) known.grandHook = { title: hookTitle, description: hookDescription }
  }

  const protagonist = {}
  const name = asText(state.protagonistName)
  const role = asText(state.protagonistRole)
  const aliases = parseTextList(state.protagonistAliases)
  if (name) protagonist.name = name
  if (role) protagonist.role = role
  if (aliases.length) protagonist.aliases = aliases
  // `profile` is nested because that is where `sanitizeProtagonistPayload` reads
  // these four fields from. Flattening them here — as this used to — told the
  // Agent a shape the payload silently discards, which would have erased the
  // protagonist's golden finger from the created entity. The contract requires the
  // vocabulary the Agent reads to be the vocabulary it must write.
  const profile = {}
  const capabilities = parseTextList(state.protagonistCapabilities)
  const personality = parseTextList(state.protagonistPersonality)
  const appearance = asText(state.protagonistAppearance)
  const speechStyle = asText(state.protagonistSpeechStyle)
  if (capabilities.length) profile.capabilities = capabilities
  if (personality.length) profile.personality = personality
  if (appearance) profile.appearance = appearance
  if (speechStyle) profile.speech_style = speechStyle
  if (Object.keys(profile).length) protagonist.profile = profile
  if (Object.keys(protagonist).length) known.protagonist = protagonist

  if (state.starterItemEnabled && asText(state.starterItemName)) {
    const item = { name: asText(state.starterItemName), tier: asText(state.starterItemTier), category: asText(state.starterItemCategory) }
    const caps = parseTextList(state.starterItemCaps)
    const constraints = parseTextList(state.starterItemConstraints)
    const description = asText(state.starterItemDesc)
    if (caps.length) item.capabilities = caps
    if (constraints.length) item.constraints = constraints
    if (description) item.description = description
    known.starterItem = item
  }

  if (state.starterArtEnabled && asText(state.starterArtName)) {
    const art = { name: asText(state.starterArtName), tier: asText(state.starterArtTier) }
    const cost = parseTextList(state.starterArtCost)
    const counter = parseTextList(state.starterArtCounter)
    const description = asText(state.starterArtDesc)
    if (cost.length) art.cost = cost
    if (counter.length) art.counter = counter
    if (description) art.description = description
    known.starterArt = art
  }

  const volumePlan = readVolumePlan(state)
  if (volumePlan.length) known.volumePlan = volumePlan

  const chapterTitle = asText(state.firstChapterTitle)
  const chapterGoal = asText(state.firstChapterGoal)
  if (chapterTitle || chapterGoal) known.firstChapter = { title: chapterTitle, follow_goal: chapterGoal }

  return known
}

/** A value that renders as nothing: empty text, empty array, empty object, null. */
function knownValueIsEmpty(value) {
  if (value === null || value === undefined) return true
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'object') return Object.keys(value).length === 0
  return asText(value).length === 0
}

/** ` key：value`, using the author-facing full-width colon. */
function knownScalarLine(key, value) {
  return `- ${key}：${asText(value)}`
}

/**
 * Render one nested block: the parent line is given verbatim, and each child
 * field gets its own line indented two spaces.
 * @param {string} parentLine - the complete parent line, e.g. `- protagonist：`.
 * @param {object} object - child fields.
 * @param {number} depth - indentation level, 1 = two spaces.
 * @returns {string[]} rendered lines.
 */
function renderKnownObject(parentLine, object, depth) {
  const pad = '  '.repeat(depth)
  const lines = [parentLine]
  for (const [key, value] of Object.entries(object)) {
    if (knownValueIsEmpty(value)) continue
    if (Array.isArray(value)) lines.push(`${pad}- ${key}：${value.map((item) => asText(item)).join('、')}`)
    else if (typeof value === 'object') lines.push(...renderKnownObject(`${pad}- ${key}：`, value, depth + 1))
    else lines.push(`${pad}${knownScalarLine(key, value)}`)
  }
  return lines
}

/**
 * Render the `known` object into the compact text the prompt embeds.
 * Empty values produce no line at all — no blank line, no `（未填写）` filler.
 * @param {object} known - the output of `readKnownFields`.
 * @returns {string} the rendered block, `''` when nothing was filled.
 */
function renderKnownFields(known) {
  const source = known || {}
  const lines = []
  for (const [key, value] of Object.entries(source)) {
    if (knownValueIsEmpty(value)) continue
    if (Array.isArray(value)) {
      if (key === 'volumePlan') {
        value.forEach((volume, index) => {
          const volumeObject = volume && typeof volume === 'object' ? volume : {}
          // `renderKnownObject` appends the colon itself, so the label stops at
          // the volume title.
          const parentLine = `- ${key}[${index + 1}]：${asText(volumeObject.title)}`
          const children = { ...volumeObject }
          delete children.title
          lines.push(...renderKnownObject(parentLine, children, 1))
        })
      } else {
        lines.push(`${knownScalarLine(key, value.map((item) => asText(item)).join('、'))}`)
      }
    } else if (typeof value === 'object') {
      lines.push(...renderKnownObject(`- ${key}：`, value, 1))
    } else {
      lines.push(knownScalarLine(key, value))
    }
  }
  return lines.join('\n')
}

/** The three actions every inception task asks for, shared by both modes. */
function renderInceptionTasks() {
  return [
    '## 你要做的事',
    '1. 先加载 web-novel-craft 技能，并按 references/narrative-effect-contract.md 校准读者体验。',
    '2. 由你判定这部书的题材与体量：',
    `   - 主类目与细分标签（${INCEPTION_GENRE_CHOICES}）；`,
    `   - 目标体量（${INCEPTION_SCALE_CHOICES}）与建议分卷数。`,
    '   - 我的灵感里如果已经写了题材、字数或风格要求，直接采纳它；**没写就由你判断，不要反过来问我该选哪个类目**。',
    '3. 产出立项草案：',
    '   - 书名 2–3 个候选，并给出各自的核心卖点；',
    '   - 六段式故事前提：[诱因] → [主角] → [当下欲望] → [特有策略] → [核心阻力] → [失败代价]；',
    '   - 全书战略主轴（靠什么持续往前推）；',
    '   - 主角：姓名、身份定位、金手指能力机制，以及能力的**获得代价与升级限制**；',
    '   - 卖点（≥3 条）：读者为什么选这本而不是同类里的另一本。写成与同类对照的差异句，不写剧情梗概、机制说明或爽点清单；',
    '   - 读者承诺（可观察的情绪兑现，≥3 条）与写作禁忌 taboo（≥3 条）；',
    '   - 连续性备注 continuity_notes（0–8 条）：只写**跨卷生效、违反了前后文就会打架**的硬口径——时间线锚点、人物活动范围、规则例外、篇幅与结构前提。**人物设定、关系弧光、单卷剧情、世界规则条文、写作纪律都不写在这里**，它们分别属于 canon 实体、relations.yaml、分卷摘要、world.yaml 与 taboo。',
    '   - 前 3–4 卷：每卷的核心矛盾、卷末钩子与高潮对赌。',
    '4. 若有 1–2 处关键分歧会影响全书走向（例如主角道德底线、力量体系天花板、感情线权重），先问我，我们定下来再落盘；不要为了推进而替我拍板。',
    '5. 定稿后由你直接建项目，不要手写 canon 文件：',
    '',
    `   ${SCAFFOLD_CLI_COMMAND}`,
    '',
    '   先用 `--print-schema` 查看接受的载荷字段。建好后把返回的 projectPath 告诉我。',
  ].join('\n')
}

/**
 * Compile the inception instruction the Agent receives.
 *
 * Mode A passes `known: null` unconditionally. The wizard always holds a default
 * `genreMain` / `targetScale`, and feeding those to the compiler would smuggle a
 * choice the author never made into the task (invariant, F3).
 * @param {{inspirationText?: string, known?: object|null}} input - author input.
 * @returns {string} the task text.
 */
function compileInceptionPrompt(input) {
  const source = input || {}
  const inspiration = String(source.inspirationText === null || source.inspirationText === undefined ? '' : source.inspirationText)
  const knownBlock = source.known ? renderKnownFields(source.known) : ''

  const sections = [
    INCEPTION_PROMPT_TITLE,
    '',
    '## 我的灵感',
    '"""',
    inspiration,
    '"""',
  ]

  if (knownBlock) {
    sections.push(
      '',
      '## 作者已经定下来的部分',
      '（以下字段作者已填写，请沿用；未列出的字段由你推演补全，不要改动已填内容）',
      knownBlock,
    )
  }

  sections.push('', renderInceptionTasks(), '')
  return sections.join('\n')
}
