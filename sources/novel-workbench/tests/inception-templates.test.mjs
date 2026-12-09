// Preset quality contract.
//
// The point of 36 presets is that they are NOT interchangeable: each one has to
// name its own cast, spend its own six-segment premise, and set its own volume
// stakes. These assertions are the ones that fail when a preset degrades into a
// generic skeleton, which is the failure mode exists to prevent.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadInceptionCatalogue } from './inception-harness.mjs'

const { INCEPTION_TEMPLATES } = loadInceptionCatalogue()

const FULL_KEYS = [
  'id', 'title', 'tagline', 'depth', 'genreMain', 'genreTags', 'targetScale', 'batch',
  'differentiator', 'selling_points', 'reader_promises', 'taboo', 'strategic_spine',
  'premise', 'audience', 'grandHook', 'protagonist', 'starterItem', 'starterArt',
  'volumePlan', 'firstChapter',
]
const CONTRACT_KEYS = [
  'id', 'title', 'tagline', 'depth', 'genreMain', 'genreTags', 'targetScale', 'batch',
  'differentiator', 'selling_points', 'reader_promises', 'taboo', 'strategic_spine',
  'premise', 'audience', 'firstChapter',
]

const SIX_SEGMENTS = ['[诱因]', '[主角]', '[当下欲望]', '[特有策略]', '[核心阻力]', '[失败代价]']
/** The payload vocabulary a preset's `protagonist` may use (F7: no wizard state names). */
const PROTAGONIST_PAYLOAD_KEYS = [
  'id', 'name', 'role', 'aliases', 'capabilities', 'personality', 'appearance', 'speech_style',
]
const ITEM_TIERS = ['mortal', 'spiritual', 'mystery']
const ITEM_CATEGORIES = ['tool', 'legacy', 'consumable', 'artifact']
const ART_TIERS = ['yellow', 'mystery']

/** The `[特有策略] || [核心阻力]` slice used for the sibling-duplication check. */
function strategyKey(premise) {
  const strategy = /\[特有策略\](.*?)(?=\[|$)/.exec(premise)
  const obstacle = /\[核心阻力\](.*?)(?=\[|$)/.exec(premise)
  return `${strategy ? strategy[1].trim() : ''}||${obstacle ? obstacle[1].trim() : ''}`
}

test('every preset carries exactly the keys its declared depth defines', () => {
  for (const tpl of INCEPTION_TEMPLATES) {
    const expected = tpl.depth === 'full' ? FULL_KEYS : CONTRACT_KEYS
    assert.deepEqual(
      Object.keys(tpl).sort(),
      [...expected].sort(),
      `${tpl.id} (${tpl.depth}) key shape drifted`,
    )
  }
})

test('every premise is a complete six-segment statement', () => {
  for (const tpl of INCEPTION_TEMPLATES) {
    assert.equal(typeof tpl.premise, 'string', `${tpl.id} premise must be a string`)
    for (const mark of SIX_SEGMENTS) {
      assert.ok(tpl.premise.includes(mark), `${tpl.id} premise is missing ${mark}`)
    }
    // Order matters: the six segments are a causal chain, not a set.
    const positions = SIX_SEGMENTS.map((mark) => tpl.premise.indexOf(mark))
    const sorted = [...positions].sort((a, b) => a - b)
    assert.deepEqual(positions, sorted, `${tpl.id} premise segments are out of order`)
    assert.ok(tpl.premise.length >= 80, `${tpl.id} premise is too thin (${tpl.premise.length} chars)`)
    // The named anti-pattern from.
    assert.equal(/强大的敌人|强大的对手|未知的敌人/.test(tpl.premise), false, `${tpl.id} uses a placeholder obstacle`)
  }
})

test('every preset lists at least three concrete taboo items', () => {
  for (const tpl of INCEPTION_TEMPLATES) {
    assert.ok(Array.isArray(tpl.taboo), `${tpl.id} taboo must be an array`)
    assert.ok(tpl.taboo.length >= 3, `${tpl.id} has ${tpl.taboo.length} taboo items`)
    for (const item of tpl.taboo) assert.ok(item.trim().length > 0, `${tpl.id} has an empty taboo item`)
  }
})

test('every preset lists at least three observable reader promises', () => {
  for (const tpl of INCEPTION_TEMPLATES) {
    assert.ok(Array.isArray(tpl.reader_promises), `${tpl.id} reader_promises must be an array`)
    assert.ok(tpl.reader_promises.length >= 3, `${tpl.id} has ${tpl.reader_promises.length} reader promises`)
    for (const item of tpl.reader_promises) {
      assert.ok(item.trim().length > 0, `${tpl.id} has an empty reader promise`)
      // "故事很精彩" is the named anti-pattern: a promise must name an outcome.
      assert.equal(/^(很精彩|很好看|有意思|吸引人)$/.test(item.trim()), false, `${tpl.id} promise "${item}" is not observable`)
    }
  }
})

test('every full preset gives each volume concrete climax stakes', () => {
  for (const tpl of INCEPTION_TEMPLATES) {
    if (tpl.depth !== 'full') continue
    assert.ok(Array.isArray(tpl.volumePlan) && tpl.volumePlan.length > 0, `${tpl.id} needs a volume plan`)
    tpl.volumePlan.forEach((volume, index) => {
      const at = `${tpl.id} volume ${index + 1}`
      for (const key of ['title', 'narrative_goal', 'ending_hook', 'climax_promise', 'climax_stakes', 'climax_range']) {
        assert.ok(typeof volume[key] === 'string' && volume[key].trim().length > 0, `${at} is missing ${key}`)
      }
      assert.match(volume.climax_stakes, /赢则.*输则/s, `${at} climax_stakes must state both outcomes`)
    })
  }
})

test('volume counts follow the targetScale mapping', () => {
  const range = {
    short: [1, 1], medium: [2, 3], standard: [4, 5], epic: [8, 8], saga: [10, 12],
  }
  for (const tpl of INCEPTION_TEMPLATES) {
    if (tpl.depth !== 'full') continue
    const [min, max] = range[tpl.targetScale]
    const count = tpl.volumePlan.length
    assert.ok(count >= min && count <= max, `${tpl.id} (${tpl.targetScale}) has ${count} volumes, expected ${min}-${max}`)
    // Chapter ranges must advance across the plan, or the volumes overlap.
    const ranges = tpl.volumePlan.map((volume) => {
      const match = /^(\d+)-(\d+)$/.exec(volume.climax_range.trim())
      assert.ok(match, `${tpl.id} climax_range "${volume.climax_range}" must look like "12-16"`)
      return [Number(match[1]), Number(match[2])]
    })
    ranges.forEach(([start, end], index) => {
      assert.ok(start < end, `${tpl.id} volume ${index + 1} range must be increasing`)
      if (index > 0) assert.ok(start > ranges[index - 1][0], `${tpl.id} volume ${index + 1} must start after the previous one`)
    })
  }
})

test('every full preset names its protagonist, item, and technique', () => {
  for (const tpl of INCEPTION_TEMPLATES) {
    if (tpl.depth !== 'full') continue
    const { protagonist, starterItem, starterArt } = tpl
    assert.match(protagonist.id, /^[a-z][a-z0-9_]*$/, `${tpl.id} protagonist.id must be a lowercase ASCII slug`)
    assert.ok(protagonist.name.trim().length > 0, `${tpl.id} protagonist needs a name`)
    assert.ok(protagonist.role.trim().length > 0, `${tpl.id} protagonist needs a role`)
    assert.ok(Array.isArray(protagonist.capabilities) && protagonist.capabilities.length >= 1, `${tpl.id} protagonist needs capabilities`)
    assert.ok(starterItem.name.trim().length > 0, `${tpl.id} starterItem needs a name`)
    assert.ok(starterItem.description.trim().length > 0, `${tpl.id} starterItem needs a description`)
    assert.ok(ITEM_TIERS.includes(starterItem.tier), `${tpl.id} starterItem.tier "${starterItem.tier}"`)
    assert.ok(ITEM_CATEGORIES.includes(starterItem.category), `${tpl.id} starterItem.category "${starterItem.category}"`)
    assert.ok(starterArt.name.trim().length > 0, `${tpl.id} starterArt needs a name`)
    assert.ok(starterArt.description.trim().length > 0, `${tpl.id} starterArt needs a description`)
    assert.ok(ART_TIERS.includes(starterArt.tier), `${tpl.id} starterArt.tier "${starterArt.tier}"`)
  }
})

test('no two presets share both their strategy and their obstacle', () => {
  const owners = new Map()
  for (const tpl of INCEPTION_TEMPLATES) {
    const key = strategyKey(tpl.premise)
    assert.equal(owners.has(key), false, `${tpl.id} repeats the strategy/obstacle of ${owners.get(key)}`)
    owners.set(key, tpl.id)
  }
  assert.equal(owners.size, 36)
})

test('every preset states how it differs and keeps its first chapter concrete', () => {
  for (const tpl of INCEPTION_TEMPLATES) {
    assert.ok(tpl.differentiator.trim().length >= 20, `${tpl.id} differentiator is not a usable selection hint`)
    assert.ok(tpl.firstChapter.title.trim().length > 0, `${tpl.id} firstChapter needs a title`)
    assert.ok(tpl.firstChapter.follow_goal.trim().length > 0, `${tpl.id} firstChapter needs a follow_goal`)
    assert.ok(tpl.tagline.trim().length > 0, `${tpl.id} needs a tagline`)
    assert.ok(tpl.strategic_spine.trim().length > 0, `${tpl.id} needs a strategic spine`)
    assert.ok(tpl.audience.trim().length > 0, `${tpl.id} needs an audience`)
    assert.ok(typeof tpl.genreTags === 'string' && tpl.genreTags.trim().length > 0, `${tpl.id} needs genre tags`)
    assert.ok(Array.isArray(tpl.selling_points) && tpl.selling_points.length >= 3, `${tpl.id} needs >= 3 selling points`)
    if (tpl.depth === 'full') {
      assert.ok(tpl.grandHook.title.trim().length > 0, `${tpl.id} grandHook needs a title`)
      assert.ok(tpl.grandHook.description.trim().length > 0, `${tpl.id} grandHook needs a description`)
    }
  }
})

test('template protagonist ids are unique, so a hint can never be shared', () => {
  const ids = INCEPTION_TEMPLATES
    .filter((tpl) => tpl.depth === 'full')
    .map((tpl) => tpl.protagonist.id)
  assert.equal(new Set(ids).size, ids.length, `duplicate protagonist ids: ${ids.join(', ')}`)
  // A preset must not pre-bake a wizard state field: the template carries only
  // the payload shape the wizard maps into its own state. The specific state
  // field this guard once named was removed with the draft-import path, so the
  // rule is now stated against the declared payload vocabulary instead.
  for (const tpl of INCEPTION_TEMPLATES) {
    if (tpl.depth !== 'full') continue
    for (const key of Object.keys(tpl.protagonist)) {
      assert.ok(PROTAGONIST_PAYLOAD_KEYS.includes(key), `${tpl.id} protagonist.${key} is not a payload field`)
    }
  }
})
