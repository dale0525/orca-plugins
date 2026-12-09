/**
 * Canon data integrity for a real work on disk.
 *
 * The plan's shows the failure this covers: a work can have a complete set of
 * *forms* and still be unusable, because the data behind them is not there.
 * `demo-novel` shipped with one character and one placeholder ally, so the
 * canvas could only ever draw the protagonist — the female lead the inception spec
 * had picked out existed in `continuity_notes` prose and nowhere else (U4).
 *
 * These assertions are deliberately about the FILES, not about the UI: froze
 * the decision to edit `canon/**` directly instead of walking three drawers and
 * forty fields, which makes the files the deliverable and this test its acceptance.
 *
 * The whole group is skipped when the work directory is absent, so a renamed or
 * removed work cannot turn into a pile of false failures (the plan asks for exactly
 * this: no assertions hardcoded to a work outside the repository's own catalogue).
 */

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { createWorkIndexer } from '../../../plugins/novel-workbench/runtime/core/src/story-index-v2.mjs'
import { validateRecord } from '../../../plugins/novel-workbench/runtime/core/src/story-validate.mjs'
import { parseDocument } from '../../../plugins/novel-workbench/runtime/core/src/vendor/yaml.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const WORK = 'demo-novel'
const PROJECT_PATH = `works/${WORK}`
const WORK_DIR = resolve(REPO_ROOT, 'tests/fixtures', PROJECT_PATH)
const ENTITIES_DIR = join(WORK_DIR, 'canon/entities')

// Only a missing *work* skips this group (a renamed or removed work must not
// become a pile of false failures). A work that exists without its `canon/entities`
// directory is a broken work, not an absent one: skipping there would turn the very
// deletion these tests guard against into a green run, so that case has to run and
// fail loudly instead.
const SKIP = existsSync(WORK_DIR) ? false : `${PROJECT_PATH} 不存在，跳过该作品的正典数据检查`

/** Parse one YAML file with the Host's own vendored engine. */
function readYaml(absolutePath) {
  const document = parseDocument(readFileSync(absolutePath, 'utf8'))
  assert.equal(document.errors.length, 0, `${absolutePath} 必须是合法 YAML：${document.errors.map((e) => e.message).join('; ')}`)
  return document.toJS()
}

/** Every entity file in the work, as `{ id, file, data }`. */
function readEntities() {
  return readdirSync(ENTITIES_DIR)
    .filter((name) => name.endsWith('.yaml'))
    .map((name) => {
      const data = readYaml(join(ENTITIES_DIR, name))
      return { id: data.id, file: name, data }
    })
}

/**
 * Index the work through the real Host indexer, which is what the canvas reads.
 * The ledger cache is not persisted: a test must not write into the work it checks.
 */
async function indexWork() {
  return createWorkIndexer({ persistLedger: false }).get({ absoluteProject: WORK_DIR, projectPath: PROJECT_PATH })
}

test('canon/relations.yaml only points at entities that exist', { skip: SKIP }, () => {
  // This is the link the canvas draws from. A relation whose `from` or `to` names a
  // missing entity is not a cosmetic problem: the wire is dropped and the node the
  // writer expected to see simply is not on the canvas (the U4 symptom).
  assert.ok(existsSync(ENTITIES_DIR), '作品存在时 canon/entities/ 必须存在：整个正典视图都以它为数据源')
  const entities = readEntities()
  const ids = new Set(entities.map((entity) => entity.id))
  const relations = readYaml(join(WORK_DIR, 'canon/relations.yaml'))

  assert.ok(Array.isArray(relations.relations) && relations.relations.length > 0, '该作品必须至少有一条关系')
  for (const relation of relations.relations) {
    for (const end of ['from', 'to']) {
      assert.ok(
        ids.has(relation[end]),
        `关系 ${relation.id} 的 ${end}=${relation[end]} 在 canon/entities/ 里没有对应实体`,
      )
    }
  }

  // Every entity file is named after its id and declares the same id, so a rename in
  // one place cannot leave a dangling file behind.
  for (const entity of entities) {
    assert.equal(`${entity.id}.yaml`, entity.file, `${entity.file} 的文件名必须等于实体 id`)
  }
})

test('the placeholder ally and its relation are gone', { skip: SKIP }, async () => {
  // `char_ally` was the artefact of a quick-summon button: an entity called
  // "未命名盟友" with an empty profile and one `rel_alliance` edge. It is not part of
  // the work's settings, and leaving it in would make the canvas lie about the cast.
  const entities = readEntities()
  assert.equal(entities.some((entity) => entity.id === 'char_ally'), false, 'char_ally.yaml 必须已删除')
  assert.equal(
    entities.some((entity) => String(entity.data.name || '') === '未命名盟友'),
    false,
    '占位实体「未命名盟友」必须已删除',
  )

  const relations = readYaml(join(WORK_DIR, 'canon/relations.yaml'))
  assert.equal(relations.relations.some((relation) => relation.id === 'rel_alliance'), false, 'rel_alliance 必须已删除')

  // And the real data must be what replaced it, read back through the Host indexer
  // the canvas itself uses — deleting the placeholder without adding the cast would
  // pass every assertion above and still leave U4 unfixed.
  const { index, issues } = await indexWork()
  assert.deepEqual(issues, [], '该作品不应有索引问题')
  const names = new Map(index.entities.map((entity) => [entity.id, entity.name]))
  for (const id of ['char_demo_lead', 'char_demo_partner', 'char_demo_rival', 'char_demo_parent']) {
    assert.ok(names.has(id), `${id} 必须在索引里，否则画布看不到这个角色`)
  }
  // the relation row shows a Chinese name, never a raw `char_*` id.
  for (const relation of index.relations.relations) {
    assert.ok(names.get(relation.from), `关系 ${relation.id} 的源实体必须有姓名（而不是裸 id）`)
    assert.ok(names.get(relation.to), `关系 ${relation.id} 的目标实体必须有姓名（而不是裸 id）`)
  }
})

test('the new records pass the Host validators and the id rules', { skip: SKIP }, async () => {
  const expected = {
    char_demo_partner: { name: '林小满' },
    char_demo_rival: { name: '韩越' },
    char_demo_parent: { name: '示例父亲' },
  }
  const entities = readEntities()

  for (const [id, want] of Object.entries(expected)) {
    const entity = entities.find((candidate) => candidate.id === id)
    assert.ok(entity, `${id}.yaml 必须存在`)
    assert.deepEqual(validateRecord('character', entity.data), [], `${id} 必须通过 Host 的 character 校验`)
    assert.equal(entity.data.name, want.name)
    assert.equal(entity.data.type, 'character')
    // These three once carried no profile, and identity had to cite where each line
    // came from. The work later expanded to a full eleven-character cast whose
    // appearance / personality / speech_style are all written out (see the
    // eleven-characters test below), so the "empty profile + 据 canon/" rule no longer
    // describes these records. What still has to hold is that identity is a real
    // descriptive line rather than a blank or a bare id.
    assert.ok(
      typeof entity.data.identity === 'string' && entity.data.identity.trim().length > 0,
      `${id}.identity 必须是一句非空的身份定位`,
    )
    assert.ok(
      !entity.data.identity.includes(id),
      `${id}.identity 不能写成裸 id，要写人看得懂的身份`,
    )
  }

  const relations = readYaml(join(WORK_DIR, 'canon/relations.yaml'))
  assert.deepEqual(validateRecord('relations', relations), [], 'relations.yaml 必须通过 Host 校验')
  const byId = new Map(relations.relations.map((relation) => [relation.id, relation]))
  // The four edges must all still be here, and each keeps the frozen shape the
  // three assertions below pin. The register may hold MORE than these four: it is a
  // living setting file, and a later round may add a character's edge to the
  // protagonist. An exact-set assertion here would fail on every such addition for no
  // reason — it is not what this test is checking.
  for (const id of ['rel_demo_family_member', 'rel_demo_parent', 'rel_demo_partner', 'rel_demo_rival']) {
    assert.ok(byId.has(id), `方案冻结的关系 ${id} 必须存在`)
  }
  // The three edges the plan fixed, field for field. These are the values the canvas
  // colours and labels a wire with, so a change here is a visible change.
  assert.deepEqual(
    { from: byId.get('rel_demo_partner').from, to: byId.get('rel_demo_partner').to, type: byId.get('rel_demo_partner').type, direction: byId.get('rel_demo_partner').direction, sentiment: byId.get('rel_demo_partner').sentiment, label: byId.get('rel_demo_partner').label },
    { from: 'char_demo_lead', to: 'char_demo_partner', type: 'relationship', direction: 'mutual', sentiment: 'positive', label: '唯一主轴' },
  )
  assert.deepEqual(
    { from: byId.get('rel_demo_rival').from, to: byId.get('rel_demo_rival').to, type: byId.get('rel_demo_rival').type, direction: byId.get('rel_demo_rival').direction, sentiment: byId.get('rel_demo_rival').sentiment },
    { from: 'char_demo_lead', to: 'char_demo_rival', type: 'opposes', direction: 'mutual', sentiment: 'conflict' },
  )
  assert.deepEqual(
    { from: byId.get('rel_demo_parent').from, to: byId.get('rel_demo_parent').to, type: byId.get('rel_demo_parent').type, direction: byId.get('rel_demo_parent').direction, sentiment: byId.get('rel_demo_parent').sentiment },
    { from: 'char_demo_parent', to: 'char_demo_lead', type: 'family', direction: 'source_to_target', sentiment: 'positive' },
  )
  // 沈砚 belongs to 陈家 as well as to 示例父亲's father-son edge. Without this
  // membership edge the 从属关系一览 band could only ever show one person per
  // faction, because `faction.leader_id` names exactly one.
  assert.deepEqual(
    { from: byId.get('rel_demo_family_member').from, to: byId.get('rel_demo_family_member').to, type: byId.get('rel_demo_family_member').type },
    { from: 'char_demo_lead', to: 'faction_demo_family', type: 'member_of' },
    '成员边必须从主角指向陈家，且 type 取封闭词表里的 member_of',
  )

  // The Host's own id rules: `char_`/`item_` prefixes, unique ids, no unknown field.
  const { issues, index } = await indexWork()
  assert.deepEqual(issues, [], '包含命名空间与唯一性检查在内，该作品不应有索引问题')
  assert.equal(new Set(index.entities.map((entity) => entity.id)).size, index.entities.length, '实体 id 必须唯一')
  for (const entity of index.entities) {
    // The closed prefix set is ID_PREFIXES in story-schema.mjs: char / faction / loc /
    // item / art. This assertion previously listed the *type* names (`location`,
    // `technique`) instead of the prefixes, which went unnoticed while the work held
    // only char_ and item_ records and failed the moment a loc_ entity was added.
    assert.match(entity.id, /^(char|faction|loc|item|art)_/, `${entity.id} 必须落在封闭命名空间内`)
  }
})

test('exactly one character carries role protagonist, so resolveProtagonist can still resolve', { skip: SKIP }, () => {
  // `resolveProtagonist` reads the closed `role` marker first and falls back to
  // "the only character". Adding three characters removes that fallback, so the
  // marker is what keeps the quick-summon path working — and if a second character
  // also carried it, the quick-summon would attach the new character to whoever
  // happened to be listed first. The prose that used to live in `role` is now
  // `identity`, which nothing machine-reads.
  const characters = readEntities().filter((entity) => entity.data.type === 'character')
  assert.ok(characters.length >= 2, '本作品必须有多个角色，否则这条断言没有意义')
  const marked = characters.filter((entity) => entity.data.role === 'protagonist')
  assert.equal(marked.length, 1, '有且只有一个角色的 role 是 protagonist，否则主角识别会随机命中')
  assert.equal(marked[0].id, 'char_demo_lead')
  assert.match(String(marked[0].data.identity), /^主角 · /, '主角的身份定位必须带「主角 · 」前缀')
})

test('the cast is eleven characters, each with a faction and a space behind it', { skip: SKIP }, async () => {
  // The work's expansion round: eleven characters, one faction per character, one space
  // per faction. The files are the deliverable, and the three counts are the
  // acceptance. The chain below is what frame 15 actually draws — a character with no
  // faction, or a faction with no resolvable headquarters, still renders, but as a row
  // with a '—' in that column, so the counts alone would not catch it.
  //
  // The eleventh trio (示例对手 / 示例资本 / 顶峰大厦) is the global-capital antagonist
  // line: the protagonist's through-line is climbing toward the man who used him as a
  // scapegoat, so the faction has to exist on the canvas from the start.
  const entities = readEntities()
  const characters = entities.filter((entity) => entity.data.type === 'character')
  const factions = entities.filter((entity) => entity.data.type === 'faction')
  const locations = entities.filter((entity) => entity.data.type === 'location')
  assert.equal(characters.length, 11, '本作品的角色必须正好是 11 个')
  assert.equal(factions.length, 11, '本作品的势力必须正好是 11 个')
  // Every faction owns exactly one space, so the faction-owned count is 11. Spaces that
  // belong to no faction are legitimate — the book opens in a rented internet cafe that
  // no faction controls — and the canvas draws such a place with a '—' in the faction
  // column, so they are counted separately rather than folded into the same number.
  const owned = locations.filter((entity) => entity.data.controlling_faction_id)
  const neutral = locations.filter((entity) => !entity.data.controlling_faction_id)
  assert.equal(owned.length, 11, '每个势力各有一个总部，合计 11 个归属空间')
  for (const location of neutral) {
    assert.equal(location.data.controlling_faction_id, null, `${location.data.id} 不归属势力时必须显式写 null，不能留空键`)
  }

  const { issues, index } = await indexWork()
  assert.deepEqual(issues, [], '11 个角色 / 11 个势力 / 11 个空间落地后，该作品不应有索引问题')

  const byId = new Map(entities.map((entity) => [entity.data.id, entity.data]))
  const leaderIds = new Set()
  for (const faction of factions) {
    const leader = faction.data.leader_id
    const headquarters = faction.data.headquarters_id
    assert.ok(byId.has(leader), `${faction.data.id} 的 leader_id=${leader} 必须指向一个真实角色`)
    assert.equal(byId.get(leader).type, 'character', `${faction.data.id} 的 leader_id 必须指向角色`)
    assert.ok(byId.has(headquarters), `${faction.data.id} 的 headquarters_id=${headquarters} 必须指向一个真实空间`)
    assert.equal(byId.get(headquarters).type, 'location', `${faction.data.id} 的 headquarters_id 必须指向空间`)
    leaderIds.add(leader)
  }
  // Every character must lead a faction and every faction must be led by a character:
  // a one-way gap would draw a nameless card or an orphan character.
  assert.equal(leaderIds.size, 11, '11 个势力必须分别由 11 个不同角色统领')
  for (const character of characters) {
    assert.ok(leaderIds.has(character.data.id), `${character.data.id} 必须是一个势力的 leader`)
  }

  // Every space must be claimed by exactly one faction, and every faction must own one.
  const controlling = new Map()
  for (const location of owned) {
    const owner = location.data.controlling_faction_id
    assert.ok(byId.has(owner), `${location.data.id} 的 controlling_faction_id=${owner} 必须指向一个真实势力`)
    assert.equal(byId.get(owner).type, 'faction', `${location.data.id} 的 controlling_faction_id 必须指向势力`)
    controlling.set(owner, (controlling.get(owner) || 0) + 1)
  }
  for (const faction of factions) {
    assert.equal(controlling.get(faction.data.id), 1, `${faction.data.id} 必须正好控制一个空间`)
  }

  // The belonging chain the canvas draws must be eleven complete rows, not eleven rows
  // with a hole in them. Read through the Host indexer, which is what the canvas consumes.
  const names = new Map(index.entities.map((entity) => [entity.id, entity.name]))
  for (const faction of factions) {
    assert.ok(names.get(faction.data.leader_id), `${faction.data.id} 的统领必须有姓名`)
    assert.ok(names.get(faction.data.headquarters_id), `${faction.data.id} 的总部必须有姓名`)
  }
})
