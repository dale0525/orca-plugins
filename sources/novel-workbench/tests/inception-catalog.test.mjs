// Inception catalogue contract.
//
// These assertions run against the four shipped fragments through
// `tests/inception-harness.mjs`, so a catalogue that drifts from the plan is
// caught here rather than in the wizard where the symptom would be a bad default.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadInceptionCatalogue } from './inception-harness.mjs'

const catalogue = loadInceptionCatalogue()
const {
  MAIN_GENRES, GENRE_SUBGENRES, GENRE_TAG_POOLS, GLOBAL_TAG_POOLS,
  SKILL_ROUTE_BY_GENRE, resolveSkillRoute, tagsForMainGenre, toggleTag,
  INCEPTION_TEMPLATES, TEMPLATE_BY_ID, SCALE_SUGGESTIONS, volumesRangeFor,
} = catalogue

const MAIN_NAMES = MAIN_GENRES.map((genre) => genre.name)
const byId = new Map(INCEPTION_TEMPLATES.map((tpl) => [tpl.id, tpl]))

test('exactly 13 main categories, each unique and documented in one line', () => {
  assert.equal(MAIN_GENRES.length, 13)
  assert.equal(new Set(MAIN_NAMES).size, 13, 'main category names must be unique')
  for (const genre of MAIN_GENRES) {
    assert.equal(typeof genre.name, 'string')
    assert.ok(genre.name.trim().length > 0)
    assert.ok(genre.desc.trim().length > 0, `${genre.name} needs a reader-facing one-liner`)
  }
  // The plan's roster, verbatim — a rename would silently break skill routing.
  assert.deepEqual(MAIN_NAMES, [
    '玄幻仙侠', '都市', '科幻', '无限流·规则怪谈', '悬疑', '历史', '群像战争·争霸',
    '游戏竞技', '同人', '女性复仇', '年代重生', '言情', '喜剧·轻小说',
  ])
})

test('every main category offers a sub-genre chip set of at most six', () => {
  for (const name of MAIN_NAMES) {
    const subs = GENRE_SUBGENRES[name]
    assert.ok(Array.isArray(subs) && subs.length > 0, `${name} needs sub-genre suggestions`)
    assert.ok(subs.length <= 6, `${name} must keep the chip row short (<= 6), saw ${subs.length}`)
    assert.equal(new Set(subs).size, subs.length, `${name} sub-genres must be unique`)
  }
})

test('the four-dimension pool is complete and tone/pov are shared globally', () => {
  for (const name of MAIN_NAMES) {
    const pools = tagsForMainGenre(name)
    for (const key of ['mechanic', 'trope', 'tone', 'pov']) {
      assert.ok(Array.isArray(pools[key]) && pools[key].length > 0, `${name}.${key} must offer candidates`)
      assert.equal(new Set(pools[key]).size, pools[key].length, `${name}.${key} must not repeat a tag`)
    }
    // tone / pov are the cross-category dimensions, so they are the global ones.
    assert.deepEqual(pools.tone, GLOBAL_TAG_POOLS.tone)
    assert.deepEqual(pools.pov, GLOBAL_TAG_POOLS.pov)
  }
  // Only tone / pov are global, so only they live in one shared pool.
  assert.deepEqual(Object.keys(GLOBAL_TAG_POOLS).sort(), ['pov', 'tone'])
  for (const key of ['tone', 'pov']) {
    assert.ok(Array.isArray(GLOBAL_TAG_POOLS[key]) && GLOBAL_TAG_POOLS[key].length > 0)
  }
  // A category's own pools exist and are category-specific.
  assert.equal(Object.keys(GENRE_TAG_POOLS).length, 13)
})

test('toggleTag appends in click order and strips without leaving residue', () => {
  assert.equal(toggleTag('', '系统'), '系统')
  assert.equal(toggleTag('系统', '苟道流'), '系统, 苟道流')
  assert.equal(toggleTag('系统, 苟道流', '系统'), '苟道流')
  assert.equal(toggleTag('系统, 苟道流', '苟道流'), '系统')
  assert.equal(toggleTag('系统', '系统'), '')
  // Full-width commas, stray spaces and duplicate entries normalise first.
  assert.equal(toggleTag('系统，苟道流', '系统'), '苟道流')
  assert.equal(toggleTag('系统,  系统', '苟道流'), '系统, 苟道流')
  // Matching ignores case and surrounding space, display keeps the author's word.
  assert.equal(toggleTag('System', 'system'), '')
})

test('every category resolves to at least one real skill page', () => {
  assert.equal(Object.keys(SKILL_ROUTE_BY_GENRE).length, 13)
  for (const name of MAIN_NAMES) {
    // the two common pages are read first for every category.
    const route = resolveSkillRoute(name, 'standard')
    assert.equal(route.primary, '$web-novel-genre-craft')
    const pages = route.genre_pages
    assert.ok(Array.isArray(pages) && pages.length >= 1, `${name} must resolve to >= 1 genre page`)
    for (const page of pages) assert.match(page, /^[a-z0-9-]+\.md$/, `${name} page "${page}" must be a markdown file name`)
    assert.deepEqual(route.required_first, ['narrative-effect-contract.md', 'genre-craft.md'])
    // Only 游戏竞技 lacks a dedicated page, and it must say so.
    assert.equal(route.dedicated_page, SKILL_ROUTE_BY_GENRE[name].dedicated_page)
  }
  assert.equal(SKILL_ROUTE_BY_GENRE['游戏竞技'].dedicated_page, false)
  const dedicated = MAIN_NAMES.filter((name) => SKILL_ROUTE_BY_GENRE[name].dedicated_page !== false)
  assert.equal(dedicated.length, 12, 'exactly one category may lack a dedicated page')
})

test('long-form-endings.md is appended only for epic and saga', () => {
  for (const name of MAIN_NAMES) {
    for (const scale of SCALE_SUGGESTIONS) {
      const route = resolveSkillRoute(name, scale.id)
      const longForm = scale.id === 'epic' || scale.id === 'saga'
      assert.deepEqual(
        route.extra,
        longForm ? ['long-form-endings.md'] : [],
        `${name} at ${scale.id} must ${longForm ? '' : 'not '}carry the long-form page`,
      )
    }
  }
})

test('the matrix holds 36 presets with globally unique ids', () => {
  assert.equal(INCEPTION_TEMPLATES.length, 36)
  const ids = INCEPTION_TEMPLATES.map((tpl) => tpl.id)
  assert.equal(new Set(ids).size, 36, 'template ids must be globally unique')
  assert.equal(Object.keys(TEMPLATE_BY_ID).length, 36)
  for (const id of ids) assert.equal(TEMPLATE_BY_ID[id].id, id)
})

test('depth split is 25 full + 11 contract', () => {
  const full = INCEPTION_TEMPLATES.filter((tpl) => tpl.depth === 'full')
  const contract = INCEPTION_TEMPLATES.filter((tpl) => tpl.depth === 'contract')
  assert.equal(full.length, 25)
  assert.equal(contract.length, 11)
  for (const tpl of INCEPTION_TEMPLATES) {
    assert.ok(['full', 'contract'].includes(tpl.depth), `${tpl.id} has depth "${tpl.depth}"`)
  }
})

test('every genreMain is one of the 13 main categories', () => {
  for (const tpl of INCEPTION_TEMPLATES) {
    assert.ok(MAIN_NAMES.includes(tpl.genreMain), `${tpl.id} genreMain "${tpl.genreMain}" is not a main category`)
  }
})

test('13/13 main categories each have at least one full preset', () => {
  const withFull = new Set(INCEPTION_TEMPLATES.filter((tpl) => tpl.depth === 'full').map((tpl) => tpl.genreMain))
  const uncovered = MAIN_NAMES.filter((name) => !withFull.has(name))
  assert.deepEqual(uncovered, [], `categories with no full preset: ${uncovered.join(', ')}`)
})

test('Batch 1 is exactly 16 presets and covers all 13 categories', () => {
  const batch1 = INCEPTION_TEMPLATES.filter((tpl) => tpl.batch === 1)
  const batch2 = INCEPTION_TEMPLATES.filter((tpl) => tpl.batch === 2)
  assert.equal(batch1.length, 16)
  assert.equal(batch2.length, 20)
  assert.equal(batch1.length + batch2.length, 36)
  // Batch 1 is the launch deliverable, so it must stand alone per category.
  const covered = new Set(batch1.map((tpl) => tpl.genreMain))
  const missing = MAIN_NAMES.filter((name) => !covered.has(name))
  assert.deepEqual(missing, [], `Batch 1 does not cover: ${missing.join(', ')}`)
  for (const tpl of INCEPTION_TEMPLATES) assert.ok([1, 2].includes(tpl.batch), `${tpl.id} has batch ${tpl.batch}`)
})

test('the scale distribution is short 3 / medium 4 / standard 20 / epic 7 / saga 2', () => {
  const counts = {}
  for (const tpl of INCEPTION_TEMPLATES) counts[tpl.targetScale] = (counts[tpl.targetScale] || 0) + 1
  assert.deepEqual(counts, { short: 3, medium: 4, standard: 20, epic: 7, saga: 2 })
  const sagas = INCEPTION_TEMPLATES.filter((tpl) => tpl.targetScale === 'saga').map((tpl) => tpl.id).sort()
  assert.deepEqual(sagas, ['lord_kingdom', 'xianxia_longevity'])
})

test('a full preset volume count matches its targetScale mapping', () => {
  for (const tpl of INCEPTION_TEMPLATES) {
    if (tpl.depth !== 'full') continue
    const [min, max] = volumesRangeFor(tpl.targetScale)
    const count = tpl.volumePlan.length
    assert.ok(
      count >= min && count <= max,
      `${tpl.id} (${tpl.targetScale}) has ${count} volumes, expected ${min}-${max}`,
    )
  }
})

test('every preset has an ASCII protagonist id paired with its name', () => {
  for (const tpl of INCEPTION_TEMPLATES) {
    if (tpl.depth !== 'full') continue
    assert.match(tpl.protagonist.id, /^[a-z][a-z0-9_]*$/, `${tpl.id} protagonist.id must be an ASCII slug`)
    assert.ok(tpl.protagonist.name.trim().length > 0, `${tpl.id} protagonist.name must be non-empty`)
  }
})

test('every preset carries a non-empty differentiator', () => {
  for (const tpl of INCEPTION_TEMPLATES) {
    assert.equal(typeof tpl.differentiator, 'string', `${tpl.id} needs a differentiator`)
    assert.ok(tpl.differentiator.trim().length >= 20, `${tpl.id} differentiator is too short to explain a choice`)
  }
})

test('contract presets carry no cast, starter assets, or volume plan', () => {
  const forbidden = ['grandHook', 'protagonist', 'starterItem', 'starterArt', 'volumePlan']
  for (const tpl of INCEPTION_TEMPLATES) {
    if (tpl.depth !== 'contract') continue
    for (const key of forbidden) {
      assert.equal(key in tpl, false, `${tpl.id} is contract depth but carries ${key}`)
    }
  }
  for (const tpl of INCEPTION_TEMPLATES) {
    if (tpl.depth !== 'full') continue
    for (const key of forbidden) {
      assert.ok(key in tpl, `${tpl.id} is full depth but is missing ${key}`)
    }
  }
})

test('templates do not carry a skillRoute — routing has one source', () => {
  for (const tpl of INCEPTION_TEMPLATES) {
    assert.equal('skillRoute' in tpl, false, `${tpl.id} must not embed a skill route`)
    assert.equal('skill_route' in tpl, false, `${tpl.id} must not embed a skill route`)
  }
})

test('the plan roster is present verbatim, id by id', () => {
  const expected = {
    revenge_upgrade: ['玄幻仙侠', 'full', 'epic', 1],
    cyber_cultivation: ['玄幻仙侠', 'full', 'standard', 1],
    xianxia_longevity: ['玄幻仙侠', 'full', 'saga', 1],
    xianxia_clan: ['玄幻仙侠', 'full', 'epic', 2],
    western_occult: ['玄幻仙侠', 'full', 'standard', 2],
    xianxia_sword: ['玄幻仙侠', 'contract', 'standard', 2],
    immortal_bureaucracy: ['玄幻仙侠', 'contract', 'epic', 2],
    urban_system: ['都市', 'full', 'medium', 1],
    urban_tycoon: ['都市', 'full', 'standard', 1],
    urban_entertainment: ['都市', 'full', 'standard', 2],
    urban_medical: ['都市', 'contract', 'medium', 2],
    urban_hardtech: ['都市', 'contract', 'standard', 2],
    apocalypse_hoard: ['科幻', 'full', 'standard', 1],
    scifi_fleet: ['科幻', 'full', 'epic', 2],
    cyberpunk_noir: ['科幻', 'full', 'standard', 2],
    global_datatization: ['科幻', 'contract', 'standard', 2],
    time_simulation: ['科幻', 'contract', 'standard', 2],
    infinite_mystery: ['无限流·规则怪谈', 'full', 'standard', 1],
    folk_horror: ['悬疑', 'full', 'standard', 1],
    crime_profiling: ['悬疑', 'full', 'standard', 2],
    death_game: ['无限流·规则怪谈', 'contract', 'medium', 2],
    office_rules: ['无限流·规则怪谈', 'contract', 'short', 2],
    fourth_calamity: ['游戏竞技', 'full', 'epic', 1],
    lord_kingdom: ['群像战争·争霸', 'full', 'saga', 1],
    historical_industry: ['历史', 'full', 'epic', 1],
    historical_intrigue: ['历史', 'contract', 'epic', 2],
    esports_arena: ['游戏竞技', 'contract', 'medium', 2],
    true_daughter: ['女性复仇', 'full', 'standard', 1],
    ancient_divorce: ['女性复仇', 'full', 'standard', 2],
    book_villainess: ['女性复仇', 'full', 'standard', 2],
    era_rich: ['年代重生', 'full', 'standard', 1],
    contract_marriage: ['言情', 'full', 'standard', 1],
    comedy_delusion: ['喜剧·轻小说', 'full', 'standard', 1],
    fanfiction_crossover: ['同人', 'full', 'standard', 1],
    zhihu_short: ['喜剧·轻小说', 'full', 'short', 2],
    healing_daily: ['喜剧·轻小说', 'contract', 'short', 2],
  }
  assert.equal(Object.keys(expected).length, 36)
  for (const [id, [genreMain, depth, scale, batch]] of Object.entries(expected)) {
    const tpl = byId.get(id)
    assert.ok(tpl, `${id} is missing from the matrix`)
    assert.equal(tpl.genreMain, genreMain, `${id} genreMain`)
    assert.equal(tpl.depth, depth, `${id} depth`)
    assert.equal(tpl.targetScale, scale, `${id} targetScale`)
    assert.equal(tpl.batch, batch, `${id} batch`)
  }
})

test('normalizeTagList is the single tag normaliser', () => {
  const { normalizeTagList } = catalogue
  assert.deepEqual(normalizeTagList('系统，苟道流,  系统 ,'), ['系统', '苟道流'])
  assert.deepEqual(normalizeTagList(''), [])
  assert.deepEqual(normalizeTagList(['系统', '系统', ' 苟道流 ']), ['系统', '苟道流'])
  // Case-insensitive de-duplication, first spelling wins.
  assert.deepEqual(normalizeTagList('System, system'), ['System'])
  // The normaliser and its `asText` dependency live in this fragment, so a later
  // fragment (prompt.js) may consume them as an ordinary forward dependency.
  assert.equal(typeof catalogue.asText, 'function')
  assert.equal(catalogue.asText(null), '')
  assert.equal(catalogue.asText('  x  '), 'x')
})
