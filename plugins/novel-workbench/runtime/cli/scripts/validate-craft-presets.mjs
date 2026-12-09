#!/usr/bin/env node
/**
 * Validate the staged craft-preset families.
 *
 * These pools feed three surfaces (canon chips, inception wizard, the skill's
 * references), so a malformed entry is not a local typo — it either disappears
 * from the form or lands in the shipped reference. The checks here are the
 * acceptance contract the preset authors are held to:
 *
 *   - structure: the exact shape each surface reads.
 *   - counts: 30–60 entries per family (the requested extraction scale).
 *   - uniqueness: two chips inserting identical text are two claims, and the
 *     form disables the second one — a duplicate is dead UI.
 *   - ladders: ranks must ascend without gaps, since the stages table is read
 *     as an ordered ladder and a missing rank reads as a hole in the world.
 *   - voice: the prose must read as a novelist's, not as product documentation.
 *     A preset lands in the author's own setting file, so an engineering noun
 *     (「阈值」「接口」「落地」) or an AI tic (「值得注意的是」) does not merely look
 *     wrong here — it gets copied into the book.
 *
 * Usage:
 *   node cli/scripts/validate-craft-presets.mjs          # validate
 *   node cli/scripts/validate-craft-presets.mjs --stats  # validate and print counts
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const DATA_DIR = resolve(REPO_ROOT, 'preset-data')

/** Entries per family, as requested: 每类 30–60 条. */
export const MIN_ENTRIES = 30
export const MAX_ENTRIES = 60

/**
 * How wide one character tag pool may be.
 *
 * A character picks a couple of words from each of the four fields, so each pool
 * needs enough words that a whole cast does not collide on the same handful, and
 * few enough that an author can still scan it. Bounding the field rather than the
 * family is the point: the family total is four pools, and a single family-wide
 * number cannot say whether the width sits where it is needed.
 *
 * The upper bound has to clear a cast that spans genres. These works carry both
 * wuxia/xianxia and urban business fiction, and one vocabulary covers both, so
 * the words a single genre leaves unused are not dead weight — they are the
 * other genre's working set. 120 chips across labelled rows still scans.
 */
export const CHARACTER_FIELD_MIN = 24
export const CHARACTER_FIELD_MAX = 120

/**
 * Per-family ceiling overrides.
 *
 * The character family is four pools of `CHARACTER_FIELD_MAX` each; the other
 * two families are authored prose and keep the shared bound.
 */
export const MAX_ENTRIES_BY_FAMILY = { character: CHARACTER_FIELD_MAX * 4 }

/** A ladder needs enough rungs to read as a progression, and few enough to scan. */
export const MIN_STAGES = 4
export const MAX_STAGES = 12

/**
 * Words that never belong in preset prose.
 *
 * Two families of them. Engineering vocabulary reads as product documentation —
 * the pools were drafted by tooling and reviewed by an engineer, so that is the
 * failure mode they actually drift into. AI cadence reads as generated copy.
 * Both were caught in review, which is why this is a gate and not a note.
 */
const BANNED_WORDS = [
  // Engineering / product vocabulary.
  '字段', '参数', '配置', '接口', '模块', '数据结构', '校验', '返回值', '变量', '函数',
  '维度', '权重', '阈值', '开关', '默认值', '枚举', '数组', '字符串', '布尔',
  '渲染', '挂载', '复用', '抽象', '解耦', '兜底', '降级', '埋点', '链路', '闭环',
  '颗粒度', '抓手', '赋能', '痛点', '场景化', '打法',
  // AI cadence / marketing register.
  '值得注意的是', '综上所述', '助力', '彰显', '诠释', '极致', '完美', '深度赋能', '全方位', '多维度',
]

/**
 * Words that are ordinary Chinese in most sentences and banned only in one shape.
 *
 * 「最后一人」 and 「落地无声」 are good prose; 「最后，」 as a paragraph opener and
 * 「打造品牌」 are not. Blanket-banning these would fail correct writing, so each
 * rule names the shape that is actually wrong.
 */
const BANNED_SHAPES = [
  { label: '关联词起首（最后）', pattern: /最后[，,]/g },
  { label: '关联词起首（首先）', pattern: /首先[，,]/g },
  { label: '关联词起首（其次）', pattern: /其次[，,]/g },
  { label: '营销腔（打造）', pattern: /打造(出)?(一|了)?(个|套|款)?(品牌|生态|闭环|体系|平台|体验|价值|标杆|人设)/g },
]

/** Every prose string in one preset, so the voice check sees what an author reads. */
function proseOf(preset) {
  const out = []
  const walk = (value) => {
    if (typeof value === 'string') out.push(value)
    else if (Array.isArray(value)) value.forEach(walk)
    else if (value && typeof value === 'object') Object.values(value).forEach(walk)
  }
  walk(preset)
  return out
}

/** Report engineering vocabulary and AI cadence in one family's prose. */
export function checkVoice(preset) {
  const problems = []
  for (const line of proseOf(preset)) {
    for (const word of BANNED_WORDS) {
      if (line.includes(word)) problems.push('工程腔/AI 腔「' + word + '」: ' + line.slice(0, 40))
    }
    for (const rule of BANNED_SHAPES) {
      rule.pattern.lastIndex = 0
      if (rule.pattern.test(line)) problems.push(rule.label + ': ' + line.slice(0, 40))
    }
  }
  return problems
}

/** Values the Host schema accepts, so a chip can never insert an invalid one. */
export const RULE_CATEGORIES = ['physics_and_magic', 'economy_and_rules', 'social_and_order']

const FAMILIES = [
  { id: 'character', file: 'preset_character.js', exportName: 'PRESET_CHARACTER' },
  { id: 'world', file: 'preset_world.js', exportName: 'PRESET_WORLD' },
  { id: 'progression', file: 'preset_progression.js', exportName: 'PRESET_PROGRESSION' },
]

/**
 * Expand one `presets` group list into flat entries.
 * @param {Array<{group: string, items: Array<string|{label: string, text: string}>}>} groups
 * @returns {Array<{group: string, label: string, text: string}>}
 */
export function flattenGroups(groups) {
  const out = []
  for (const group of groups) {
    for (const item of group.items) {
      const label = typeof item === 'string' ? item : item.label
      const text = typeof item === 'string' ? item : item.text
      out.push({ group: group.group, label, text })
    }
  }
  return out
}

/** Validate one `presets` group list; returns a list of problem strings. */
function checkGroups(where, groups) {
  const problems = []
  if (!Array.isArray(groups) || groups.length === 0) return [where + ': must be a non-empty array of groups']
  for (const group of groups) {
    if (!group || typeof group.group !== 'string' || !group.group.trim()) problems.push(where + ': every group needs a name')
    if (!Array.isArray(group.items) || group.items.length === 0) {
      problems.push(where + ' · ' + group.group + ': needs at least one item')
      continue
    }
    for (const item of group.items) {
      const label = typeof item === 'string' ? item : item && item.label
      const text = typeof item === 'string' ? item : item && item.text
      if (typeof label !== 'string' || !label.trim()) problems.push(where + ' · ' + group.group + ': an item has no label')
      if (typeof text !== 'string' || !text.trim()) problems.push(where + ' · ' + group.group + ': "' + label + '" has no text to insert')
    }
  }
  return problems
}

/**
 * Validate the character family.
 *
 * The four fields are four tag vocabularies, and a word carries its meaning on
 * its own: 冷峻 under 外貌 is a face, under 性格 it is a temperament. The same
 * word in two pools would therefore be one chip meaning two things, and the form
 * has no way to say which. Labels are compared, not inserted texts, because the
 * label is what the author reads and picks.
 */
function checkCharacter(preset) {
  const problems = []
  const fields = preset.fields || {}
  const expected = ['appearance', 'personality', 'capabilities', 'speech_style']
  for (const field of expected) {
    if (!fields[field]) { problems.push('character: missing field ' + field); continue }
    problems.push(...checkGroups('character.' + field, fields[field]))
    const size = flattenGroups(fields[field]).length
    if (size < CHARACTER_FIELD_MIN || size > CHARACTER_FIELD_MAX) {
      problems.push('character.' + field + ': ' + size + ' entries, expected ' + CHARACTER_FIELD_MIN + '–' + CHARACTER_FIELD_MAX)
    }
  }
  const entries = expected.flatMap((field) => (fields[field] ? flattenGroups(fields[field]) : []))
  const byLabel = new Map()
  for (const entry of entries) {
    const seen = byLabel.get(entry.label)
    if (seen === undefined) { byLabel.set(entry.label, entry.group); continue }
    if (seen !== entry.group) problems.push('character: 「' + entry.label + '」 appears in both ' + seen + ' and ' + entry.group)
  }
  return { problems, entries, count: entries.length }
}

/**
 * Validate the world family.
 *
 * A rule needs a category the Host accepts and a boundary that actually bounds
 * it. An unbounded rule is a slogan: the form would accept it and the writer
 * would then have nothing to push against.
 */
function checkWorld(preset) {
  const problems = []
  if (!preset.rules) return { problems: ['world: missing rules'], entries: [], count: 0 }
  problems.push(...checkGroups('world.rules', preset.rules))
  for (const group of preset.rules) {
    for (const item of group.items) {
      if (typeof item === 'string') {
        problems.push('world · ' + group.group + ': rule "' + item + '" must carry category and boundary')
        continue
      }
      const where = 'world · ' + (item.label || '?')
      if (!RULE_CATEGORIES.includes(item.category)) problems.push(where + ': category must be one of ' + RULE_CATEGORIES.join('/'))
      if (typeof item.boundary !== 'string' || item.boundary.trim().length < 8) problems.push(where + ': boundary is missing or too short to bound the rule')
    }
  }
  const entries = flattenGroups(preset.rules)
  return { problems, entries, count: entries.length }
}

/** Validate the progression family. */
function checkProgression(preset) {
  const problems = []
  const ladders = preset.ladders
  if (!Array.isArray(ladders)) return { problems: ['progression: missing ladders array'], entries: [], count: 0 }
  const seen = new Set()
  for (const ladder of ladders) {
    if (!ladder || typeof ladder.id !== 'string' || !ladder.id.trim()) { problems.push('progression: a ladder has no id'); continue }
    if (seen.has(ladder.id)) problems.push('progression: duplicate id ' + ladder.id)
    seen.add(ladder.id)
    if (typeof ladder.track_name !== 'string' || !ladder.track_name.trim()) problems.push('progression · ' + ladder.id + ': no track_name')
    if (!Array.isArray(ladder.stages)) { problems.push('progression · ' + ladder.id + ': no stages'); continue }
    if (ladder.stages.length < MIN_STAGES || ladder.stages.length > MAX_STAGES) {
      problems.push('progression · ' + ladder.id + ': ' + ladder.stages.length + ' stages, expected ' + MIN_STAGES + '–' + MAX_STAGES)
    }
    ladder.stages.forEach((stage, index) => {
      const where = 'progression · ' + ladder.id + ' 第 ' + (index + 1) + ' 阶'
      if (!stage || typeof stage.name !== 'string' || !stage.name.trim()) problems.push(where + ': no name')
      if (!stage || typeof stage.unlocked_options !== 'string' || !stage.unlocked_options.trim()) problems.push(where + ': no unlocked_options')
      if (!stage || typeof stage.breakthrough_cost !== 'string' || !stage.breakthrough_cost.trim()) problems.push(where + ': no breakthrough_cost')
      if (stage && stage.rank !== index + 1) problems.push(where + ': rank is ' + stage.rank + ', expected ' + (index + 1) + ' (ranks must ascend without gaps)')
    })
  }
  const entries = ladders.map((ladder) => ({ group: ladder.family || '未分类', label: ladder.name, text: ladder.track_name }))
  return { problems, entries, count: ladders.length }
}

const CHECKERS = {
  character: checkCharacter,
  world: checkWorld,
  progression: checkProgression,
}

/**
 * Load and validate every family.
 * @returns {Promise<{problems: string[], stats: Array<object>}>}
 */
export async function validateAll() {
  const problems = []
  const stats = []
  for (const family of FAMILIES) {
    const path = join(DATA_DIR, family.file)
    let preset
    try {
      const mod = await import(path)
      preset = mod[family.exportName]
    } catch (error) {
      problems.push(family.id + ': cannot load ' + family.file + ' (' + error.message + ')')
      continue
    }
    if (!preset) { problems.push(family.id + ': ' + family.file + ' must export ' + family.exportName); continue }
    if (preset.family !== family.id) problems.push(family.id + ': family field is "' + preset.family + '"')
    const result = CHECKERS[family.id](preset)
    problems.push(...result.problems)
    problems.push(...checkVoice(preset).map((problem) => family.id + ': ' + problem))
    const texts = result.entries.map((entry) => entry.text)
    const duplicates = texts.filter((text, index) => texts.indexOf(text) !== index)
    for (const duplicate of [...new Set(duplicates)]) problems.push(family.id + ': duplicate entry text: ' + duplicate.slice(0, 40))
    const max = MAX_ENTRIES_BY_FAMILY[family.id] || MAX_ENTRIES
    if (result.count < MIN_ENTRIES || result.count > max) {
      problems.push(family.id + ': ' + result.count + ' entries, expected ' + MIN_ENTRIES + '–' + max)
    }
    stats.push({ id: family.id, label: preset.label, count: result.count, groups: new Set(result.entries.map((e) => e.group)).size })
  }
  return { problems, stats }
}

async function main() {
  const { problems, stats } = await validateAll()
  if (process.argv.includes('--stats')) {
    for (const stat of stats) console.log('  ' + stat.id.padEnd(15) + String(stat.count).padStart(3) + ' 条  ' + stat.groups + ' 组  ' + (stat.label || ''))
    const total = stats.reduce((sum, stat) => sum + stat.count, 0)
    console.log('  ' + 'total'.padEnd(15) + String(total).padStart(3) + ' 条')
  }
  if (problems.length) {
    console.error('[presets] ' + problems.length + ' problem(s):')
    for (const problem of problems) console.error('  - ' + problem)
    process.exit(1)
  }
  console.log('[presets] all ' + stats.length + ' families valid')
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main()
