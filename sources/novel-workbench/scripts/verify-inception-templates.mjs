#!/usr/bin/env node
/**
 * Structural verifier for the 36 inception presets.
 *
 * Usage:
 *   node cli/scripts/verify-inception-templates.mjs                 # verify templates.js
 *   node cli/scripts/verify-inception-templates.mjs --staging       # verify data-src/*.js
 *   node cli/scripts/verify-inception-templates.mjs --families A B  # limit to families
 *
 * The same assertions run in `tests/inception-templates.test.mjs`; this script
 * exists so a template author gets the verdict before the file is assembled.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const INCEPTION_DIR = resolve(REPO_ROOT, 'client', 'views', 'inception')
export const STAGING_DIR = resolve(REPO_ROOT, '../../plugins/novel-workbench/runtime/cli/inception-template-data')

/** All 36 presets, in order. */
export const TEMPLATE_PLAN = [
  { id: 'revenge_upgrade', family: 'A', title: '退婚逆袭 / 传统升级', genreMain: '玄幻仙侠', depth: 'full', scale: 'epic', batch: 1 },
  { id: 'cyber_cultivation', family: 'A', title: '赛博仙侠 / 工业化宗门', genreMain: '玄幻仙侠', depth: 'full', scale: 'standard', batch: 1 },
  { id: 'xianxia_longevity', family: 'A', title: '长生苟道 / 稳健散修', genreMain: '玄幻仙侠', depth: 'full', scale: 'saga', batch: 1 },
  { id: 'xianxia_clan', family: 'A', title: '家族修仙 / 资源经营', genreMain: '玄幻仙侠', depth: 'full', scale: 'epic', batch: 2 },
  { id: 'western_occult', family: 'A', title: '诡秘西幻 / 序列晋升', genreMain: '玄幻仙侠', depth: 'full', scale: 'standard', batch: 2 },
  { id: 'xianxia_sword', family: 'A', title: '剑修求道 / 极于情极于剑', genreMain: '玄幻仙侠', depth: 'contract', scale: 'standard', batch: 2 },
  { id: 'immortal_bureaucracy', family: 'A', title: '仙庭官场 / 飞升后打工人', genreMain: '玄幻仙侠', depth: 'contract', scale: 'epic', batch: 2 },
  { id: 'urban_system', family: 'B', title: '都市异能 / 系统脑洞', genreMain: '都市', depth: 'full', scale: 'medium', batch: 1 },
  { id: 'urban_tycoon', family: 'B', title: '都市商战 / 资本崛起', genreMain: '都市', depth: 'full', scale: 'standard', batch: 1 },
  { id: 'urban_entertainment', family: 'B', title: '文娱登顶 / 抄歌抄剧', genreMain: '都市', depth: 'full', scale: 'standard', batch: 2 },
  { id: 'urban_medical', family: 'B', title: '都市神医 / 绝症圣手', genreMain: '都市', depth: 'contract', scale: 'medium', batch: 2 },
  { id: 'urban_hardtech', family: 'B', title: '硬核科技 / 学霸创业', genreMain: '都市', depth: 'contract', scale: 'standard', batch: 2 },
  { id: 'apocalypse_hoard', family: 'C', title: '末日天灾 / 安全屋囤货', genreMain: '科幻', depth: 'full', scale: 'standard', batch: 1 },
  { id: 'scifi_fleet', family: 'C', title: '星际舰队 / 文明拓荒', genreMain: '科幻', depth: 'full', scale: 'epic', batch: 2 },
  { id: 'cyberpunk_noir', family: 'C', title: '赛博朋克 / 义体黑帮', genreMain: '科幻', depth: 'full', scale: 'standard', batch: 2 },
  { id: 'global_datatization', family: 'C', title: '全球数据化 / 概念成神', genreMain: '科幻', depth: 'contract', scale: 'standard', batch: 2 },
  { id: 'time_simulation', family: 'C', title: '时间推演 / 循环回溯', genreMain: '科幻', depth: 'contract', scale: 'standard', batch: 2 },
  { id: 'infinite_mystery', family: 'D', title: '无限悬疑 / 规则怪谈', genreMain: '无限流·规则怪谈', depth: 'full', scale: 'standard', batch: 1 },
  { id: 'folk_horror', family: 'D', title: '民俗克苏鲁 / 纸扎风水', genreMain: '悬疑', depth: 'full', scale: 'standard', batch: 1 },
  { id: 'crime_profiling', family: 'D', title: '刑侦侧写 / 连环命案', genreMain: '悬疑', depth: 'full', scale: 'standard', batch: 2 },
  { id: 'death_game', family: 'D', title: '生死游戏 / 大逃杀竞技', genreMain: '无限流·规则怪谈', depth: 'contract', scale: 'medium', batch: 2 },
  { id: 'office_rules', family: 'D', title: '公司怪谈 / 职场规则流', genreMain: '无限流·规则怪谈', depth: 'contract', scale: 'short', batch: 2 },
  { id: 'fourth_calamity', family: 'E', title: '第四天灾 / 幕后制作人', genreMain: '游戏竞技', depth: 'full', scale: 'epic', batch: 1 },
  { id: 'lord_kingdom', family: 'E', title: '领主建设 / 万国争霸', genreMain: '群像战争·争霸', depth: 'full', scale: 'saga', batch: 1 },
  { id: 'historical_industry', family: 'E', title: '科技穿古 / 工业强国', genreMain: '历史', depth: 'full', scale: 'epic', batch: 1 },
  { id: 'historical_intrigue', family: 'E', title: '权谋朝堂 / 争霸篡位', genreMain: '历史', depth: 'contract', scale: 'epic', batch: 2 },
  { id: 'esports_arena', family: 'E', title: '电竞竞技 / 全球赛事', genreMain: '游戏竞技', depth: 'contract', scale: 'medium', batch: 2 },
  { id: 'true_daughter', family: 'F', title: '真假千金 / 绝不原谅虐渣', genreMain: '女性复仇', depth: 'full', scale: 'standard', batch: 1 },
  { id: 'ancient_divorce', family: 'F', title: '弃妇休夫 / 医毒双绝', genreMain: '女性复仇', depth: 'full', scale: 'standard', batch: 2 },
  { id: 'book_villainess', family: 'F', title: '穿书女配 / 苟命搞钱', genreMain: '女性复仇', depth: 'full', scale: 'standard', batch: 2 },
  { id: 'era_rich', family: 'F', title: '年代致富 / 七零知青', genreMain: '年代重生', depth: 'full', scale: 'standard', batch: 1 },
  { id: 'contract_marriage', family: 'F', title: '先婚后爱 / 契约豪门', genreMain: '言情', depth: 'full', scale: 'standard', batch: 1 },
  { id: 'comedy_delusion', family: 'G', title: '反向迪化 / 我真不是高人', genreMain: '喜剧·轻小说', depth: 'full', scale: 'standard', batch: 1 },
  { id: 'fanfiction_crossover', family: 'G', title: '同人综漫 / 影视改写', genreMain: '同人', depth: 'full', scale: 'standard', batch: 1 },
  { id: 'zhihu_short', family: 'G', title: '知乎体短篇 / 极限反转', genreMain: '喜剧·轻小说', depth: 'full', scale: 'short', batch: 2 },
  { id: 'healing_daily', family: 'G', title: '治愈日常 / 小镇经营', genreMain: '喜剧·轻小说', depth: 'contract', scale: 'short', batch: 2 },
]

/** Volumes a preset of each depth may carry, derived from. */
const VOLUME_RANGE = {
  short: [1, 1],
  medium: [2, 3],
  standard: [4, 5],
  epic: [8, 8],
  saga: [10, 12],
}

const SIX_SEGMENTS = ['[诱因]', '[主角]', '[当下欲望]', '[特有策略]', '[核心阻力]', '[失败代价]']
const FULL_KEYS = [
  'id', 'title', 'tagline', 'depth', 'genreMain', 'genreTags', 'targetScale',
  'differentiator', 'selling_points', 'reader_promises', 'taboo', 'strategic_spine',
  'premise', 'audience', 'grandHook', 'protagonist', 'starterItem', 'starterArt',
  'volumePlan', 'firstChapter',
]
const CONTRACT_KEYS = [
  'id', 'title', 'tagline', 'depth', 'genreMain', 'genreTags', 'targetScale',
  'differentiator', 'selling_points', 'reader_promises', 'taboo', 'strategic_spine',
  'premise', 'audience', 'firstChapter',
]

/** Read templates out of a staging directory, one `TEMPLATE_*.js` per preset. */
export function loadStagedTemplates() {
  const templates = {}
  const sources = readdirSync(STAGING_DIR)
    .sort()
    .filter((name) => /^TEMPLATE_[a-z0-9_]+\.js$/.test(name))
    .map((name) => readFileSync(join(STAGING_DIR, name), 'utf8'))
  if (!sources.length) return templates
  // The staged files share the assembled fragment's scope, so the accumulator is
  // declared once, ahead of every `INCEPTION_TEMPLATES.push(...)`.
  const ctx = vm.createContext({})
  vm.runInContext(['const INCEPTION_TEMPLATES = [];', ...sources, 'globalThis.__staged = INCEPTION_TEMPLATES;'].join('\n'), ctx, { filename: 'staged-templates.js' })
  for (const item of ctx.__staged) templates[item.id] = item
  return templates
}

/** Read templates out of the assembled fragment. */
export function loadAssembledTemplates() {
  const source = readFileSync(join(INCEPTION_DIR, 'templates.js'), 'utf8')
  const ctx = vm.createContext({})
  vm.runInContext(source, ctx, { filename: 'templates.js' })
  const list = ctx.INCEPTION_TEMPLATES
  if (!Array.isArray(list)) throw new Error('templates.js must declare INCEPTION_TEMPLATES as an array')
  const byId = {}
  for (const item of list) byId[item.id] = item
  return byId
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function isStringArray(value, min) {
  return Array.isArray(value) && value.length >= min && value.every((item) => isNonEmptyString(item))
}

/** [特有策略] / [核心阻力] slice of a six-segment premise, for the duplicate check. */
function strategyAndObstacle(premise) {
  const strategy = /\[特有策略\](.*?)(?=\[|$)/.exec(premise)
  const obstacle = /\[核心阻力\](.*?)(?=\[|$)/.exec(premise)
  return [strategy ? strategy[1].trim() : '', obstacle ? obstacle[1].trim() : ''].join('||')
}

/**
 * Verify a map of id → template.
 * @param {object} templates presets keyed by id.
 * @param {object} [options] `{ families?: string[], requireAll?: boolean }`.
 * @returns {{errors: string[], warnings: string[], checked: number}}
 */
export function verifyTemplates(templates, options = {}) {
  const errors = []
  const warnings = []
  const families = options.families
  const expected = TEMPLATE_PLAN.filter((plan) => !families || families.includes(plan.family))
  const seenIds = new Set(Object.keys(templates))
  const strategyKeys = new Map()

  for (const plan of expected) {
    const tpl = templates[plan.id]
    const label = plan.id
    if (!tpl) {
      errors.push(`${label}: missing preset`)
      continue
    }
    const keys = tpl.depth === 'full' ? FULL_KEYS : CONTRACT_KEYS
    for (const key of keys) {
      if (!(key in tpl)) errors.push(`${label}: missing key ${key}`)
    }
    if (tpl.title !== plan.title) errors.push(`${label}: title "${tpl.title}" != plan "${plan.title}"`)
    if (tpl.genreMain !== plan.genreMain) errors.push(`${label}: genreMain "${tpl.genreMain}" != plan "${plan.genreMain}"`)
    if (tpl.depth !== plan.depth) errors.push(`${label}: depth "${tpl.depth}" != plan "${plan.depth}"`)
    if (tpl.targetScale !== plan.scale) errors.push(`${label}: targetScale "${tpl.targetScale}" != plan "${plan.scale}"`)
    if (!isNonEmptyString(tpl.tagline)) errors.push(`${label}: tagline must be non-empty`)
    if (!isNonEmptyString(tpl.genreTags)) errors.push(`${label}: genreTags must be a non-empty string`)
    if (!isNonEmptyString(tpl.differentiator)) {
      errors.push(`${label}: differentiator must be non-empty`)
    } else if (tpl.differentiator.trim().length < 20) {
      warnings.push(`${label}: differentiator looks too short (${tpl.differentiator.trim().length} chars)`)
    }
    if (!isNonEmptyString(tpl.strategic_spine)) errors.push(`${label}: strategic_spine must be non-empty`)
    if (!isNonEmptyString(tpl.audience)) errors.push(`${label}: audience must be non-empty`)

    // six-segment premise, no placeholder obstacle.
    if (!isNonEmptyString(tpl.premise)) {
      errors.push(`${label}: premise must be non-empty`)
    } else {
      for (const segment of SIX_SEGMENTS) {
        if (!tpl.premise.includes(segment)) errors.push(`${label}: premise is missing ${segment}`)
      }
      if (/强大的敌人|强大的对手|未知的敌人/.test(tpl.premise)) {
        errors.push(`${label}: premise uses a generic [核心阻力] placeholder`)
      }
      if (tpl.premise.length < 80) warnings.push(`${label}: premise is short (${tpl.premise.length} chars)`)
    }

    // concrete taboo and observable reader promises.
    if (!isStringArray(tpl.taboo, 3)) errors.push(`${label}: taboo needs >= 3 non-empty items, saw ${Array.isArray(tpl.taboo) ? tpl.taboo.length : 'n/a'}`)
    if (!isStringArray(tpl.reader_promises, 3)) errors.push(`${label}: reader_promises needs >= 3 non-empty items, saw ${Array.isArray(tpl.reader_promises) ? tpl.reader_promises.length : 'n/a'}`)
    if (!isStringArray(tpl.selling_points, 3)) errors.push(`${label}: selling_points needs >= 3 non-empty items, saw ${Array.isArray(tpl.selling_points) ? tpl.selling_points.length : 'n/a'}`)
    for (const item of tpl.reader_promises || []) {
      if (/很精彩|很好看|有意思|吸引人$/.test(item)) warnings.push(`${label}: reader_promise "${item}" is not observable`)
    }

    // sibling presets must not share both strategy and obstacle.
    if (isNonEmptyString(tpl.premise)) {
      const key = strategyAndObstacle(tpl.premise)
      const owner = strategyKeys.get(key)
      if (owner) errors.push(`${label}: [特有策略]/[核心阻力] duplicates ${owner}`)
      else strategyKeys.set(key, label)
    }

    if (tpl.depth === 'full') {
      // named protagonist, item, and art.
      const protag = tpl.protagonist
      if (!protag || typeof protag !== 'object') {
        errors.push(`${label}: full preset needs a protagonist object`)
      } else {
        if (!/^[a-z][a-z0-9_]*$/.test(String(protag.id || ''))) errors.push(`${label}: protagonist.id "${protag.id}" is not a lowercase ASCII id`)
        if (!isNonEmptyString(protag.name)) errors.push(`${label}: protagonist.name must be non-empty`)
        if (!isNonEmptyString(protag.role)) errors.push(`${label}: protagonist.role must be non-empty`)
        if (!isStringArray(protag.capabilities, 1)) errors.push(`${label}: protagonist.capabilities needs >= 1 item`)
      }
      for (const [key, tiers] of [['starterItem', ['mortal', 'spiritual', 'mystery']], ['starterArt', ['yellow', 'mystery']]]) {
        const block = tpl[key]
        if (!block || typeof block !== 'object') {
          errors.push(`${label}: full preset needs a ${key} object`)
          continue
        }
        if (!isNonEmptyString(block.name)) errors.push(`${label}: ${key}.name must be non-empty`)
        if (!tiers.includes(block.tier)) errors.push(`${label}: ${key}.tier "${block.tier}" not in ${tiers.join('|')}`)
        if (key === 'starterItem' && !['tool', 'legacy', 'consumable', 'artifact'].includes(block.category)) {
          errors.push(`${label}: starterItem.category "${block.category}" not in tool|legacy|consumable|artifact`)
        }
        if (!isNonEmptyString(block.description)) errors.push(`${label}: ${key}.description must be non-empty`)
      }

      // volume count and per-volume climax_stakes.
      const [minVolumes, maxVolumes] = VOLUME_RANGE[plan.scale]
      const volumes = tpl.volumePlan
      if (!Array.isArray(volumes) || volumes.length < minVolumes || volumes.length > maxVolumes) {
        errors.push(`${label}: volumePlan must hold ${minVolumes}-${maxVolumes} volumes for ${plan.scale}, saw ${Array.isArray(volumes) ? volumes.length : 'n/a'}`)
      } else {
        volumes.forEach((volume, index) => {
          const at = `${label} volume ${index + 1}`
          for (const key of ['title', 'narrative_goal', 'ending_hook', 'climax_promise', 'climax_stakes', 'climax_range']) {
            if (!isNonEmptyString(volume[key])) errors.push(`${at}: missing ${key}`)
          }
          if (isNonEmptyString(volume.climax_stakes) && !/赢则.*输则/.test(volume.climax_stakes)) {
            errors.push(`${at}: climax_stakes must read "赢则…，输则…"`)
          }
          if (isNonEmptyString(volume.climax_range) && !/^\d+\s*-\s*\d+$/.test(volume.climax_range.trim())) {
            errors.push(`${at}: climax_range "${volume.climax_range}" must look like "12-16"`)
          }
        })
      }
      if (!tpl.grandHook || !isNonEmptyString(tpl.grandHook.title) || !isNonEmptyString(tpl.grandHook.description)) {
        errors.push(`${label}: grandHook needs title + description`)
      }
    }

    if (!tpl.firstChapter || !isNonEmptyString(tpl.firstChapter.title) || !isNonEmptyString(tpl.firstChapter.follow_goal)) {
      errors.push(`${label}: firstChapter needs title + follow_goal`)
    }
  }

  // Cross-preset invariants.
  for (const plan of TEMPLATE_PLAN) {
    if (families && !families.includes(plan.family)) continue
    if (!seenIds.has(plan.id)) continue
  }
  const unexpected = [...seenIds].filter((id) => !TEMPLATE_PLAN.some((plan) => plan.id === id))
  for (const id of unexpected) errors.push(`${id}: not part of the 36-preset plan`)
  if (!families) {
    for (const plan of TEMPLATE_PLAN) {
      if (!seenIds.has(plan.id)) errors.push(`${plan.id}: missing from the assembled list`)
    }
  }

  return { errors, warnings, checked: expected.filter((plan) => seenIds.has(plan.id)).length }
}

function main() {
  const args = process.argv.slice(2)
  const staged = args.includes('--staging')
  const familyFlag = args.indexOf('--families')
  const families = familyFlag === -1 ? undefined : args.slice(familyFlag + 1).filter((item) => /^[A-G]$/.test(item))
  const templates = staged ? loadStagedTemplates() : loadAssembledTemplates()
  const { errors, warnings, checked } = verifyTemplates(templates, { families: families && families.length ? families : undefined })
  for (const warning of warnings) console.log(`WARN  ${warning}`)
  for (const error of errors) console.log(`ERROR ${error}`)
  const scope = families && families.length ? `families ${families.join(',')}` : 'all families'
  console.log(`\n${checked} preset(s) checked (${scope}); ${errors.length} error(s), ${warnings.length} warning(s)`)
  process.exit(errors.length ? 1 : 0)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main()
