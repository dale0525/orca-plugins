/**
 * Story Data V2 unified index tests.
 *
 * The fixed-path contract replaces the retired Bible fence probe, and the
 * two-level fingerprint is asserted behaviourally: a warm request must open zero
 * file contents, and an external edit must be picked up by the next request.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { PATHS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import {
  WORK_INDEX_SCHEMA,
  buildBibleSummary,
  buildWorkIndex,
  classifyPath,
  createWorkIndexer,
  listProjectFiles,
  loadWork,
} from '../../../plugins/novel-workbench/runtime/core/src/story-index-v2.mjs'
import { scaffoldWork } from '../../../plugins/novel-workbench/runtime/core/src/story-scaffold.mjs'

/** Write a small V2 work using the real scaffold, then add authored assets. */
async function makeWork(root, slug, { volumes = 0, extra = {} } = {}) {
  scaffoldWork({ workspaceRoot: root, slug, title: '示例作品', volumes })
  const projectPath = `works/${slug}`
  const absolute = join(root, projectPath)
  const { writeFileSync, mkdirSync } = await import('node:fs')

  const write = (relative, content) => {
    mkdirSync(join(absolute, relative.split('/').slice(0, -1).join('/')), { recursive: true })
    writeFileSync(join(absolute, relative), content, 'utf8')
  }

  write(PATHS.world, `schema: novel.world.v2
rules:
  - id: rule_dual_gate
    statement: 双界门仅血脉可感应开启
    category: physics_and_magic
`)
  write(`${PATHS.entitiesDir}/char_lu.yaml`, `schema: novel.entity.character.v2
id: char_lu
type: character
name: 示例甲
aliases: [示例经理, 示例工]
role: protagonist
profile:
  appearance: ""
  personality: []
  capabilities: []
  speech_style: ""
`)
  write(`${PATHS.entitiesDir}/char_jiang.yaml`, `schema: novel.entity.character.v2
id: char_jiang
type: character
name: 示例丁
role: supporting
`)
  write(`${PATHS.entitiesDir}/loc_hq.yaml`, `schema: novel.entity.location.v2
id: loc_hq
type: location
name: 示例科技总部
world_scope: modern
parent_location_id: null
controlling_faction_id: null
description: 现代都市科技园区
environment: 玻璃幕墙
`)
  write(`${PATHS.entitiesDir}/faction_wan.yaml`, `schema: novel.entity.faction.v2
id: faction_wan
type: faction
name: 示例商会
tier: major
description: 自治工商业联盟
goals: [打通双界供应链]
`)
  write(PATHS.relations, `schema: novel.relations.v2
relations:
  - id: rel_lu_wan
    from: char_lu
    to: faction_wan
    type: leads
    strength: 5
    sentiment: positive
    label: 核心骨干
    summary: 彼此信任
    rationale: 全家共同奋斗
    plot_function: 亲情治愈
`)
  write(`${PATHS.foreshadowingDir}/fs_arch_crash.yaml`, `schema: novel.foreshadowing.v2
id: fs_arch_crash
title: 错误配置导致系统崩溃
description: 示例丙强推的配置将引发事故
priority: high
related_entity_ids:
  - char_lu
target:
  expected_before_chapter: 20
declared_not_planted: false
`)
  write(`${PATHS.foreshadowingDir}/fs_seed.yaml`, `schema: novel.foreshadowing.v2
id: fs_seed
title: 尚未植入的世界种子
related_entity_ids:
  - char_lu
declared_not_planted: true
`)
  write(`${PATHS.chaptersDir}/chapter_001_序章.md`, `---
schema: novel.chapter.v2
id: chapter_001
ordinal: 1
volume_id: ${volumes > 0 ? 'vol_part_1' : 'null'}
title: 序章
word_count: 12
summary: 示例甲完成交接后拒绝背锅
summary_status: reviewed
follow_goal: ""
story_events:
  entities_active: [char_lu]
  locations_active: [loc_hq]
  state_changes: []
  character_state_changes:
    char_lu: 决定抽身离职
  relationship_changes: []
  domain_state: {}
  resources_changed: []
  open_threads: []
  continuity_updates: []
  foreshadowing:
    - thread_id: fs_arch_crash
      action: plant
      description: 埋下隐患
  plot_notes: []
  context: 离职交接日
---

# 序章

示例甲走进 office。
`)
  write(`${PATHS.chaptersDir}/chapter_002_高楼新令.md`, `---
schema: novel.chapter.v2
id: chapter_002
ordinal: 2
volume_id: ${volumes > 0 ? 'vol_part_1' : 'null'}
title: 高楼新令
word_count: 7
summary: ""
summary_status: empty
follow_goal: ""
story_events:
  entities_active: [char_lu, char_jiang]
  locations_active: []
  state_changes:
    - id: state_jiang_took_cto
      text: 示例丙被宣布为新任技术总监
  character_state_changes: {}
  relationship_changes:
    # An empty rel_id is the "no registered edge" case: canon draws no edge between
    # these two, and a change between them is still a fact worth recording.
    - rel_id: ""
      from: char_lu
      to: char_jiang
      change: 信任破裂
  domain_state:
    risk: 高
  resources_changed: []
  open_threads: []
  continuity_updates: []
  foreshadowing:
    - thread_id: fs_arch_crash
      action: resolve
      description: 事故爆发
  plot_notes: []
  context: ""
---

# 高楼新令

正文。
`)

  write(`${PATHS.episodesDir}/ep_001/scenes/scene_ep01_001.md`, `---
schema: novel.screenplay-scene.v2
id: scene_ep01_001
episode_id: episode_001
ordinal: 1
title: 工牌落桌
adapted_from:
  - chapter_id: chapter_001
    role: primary
    coverage: partial
    note: 保留交接段落
  - chapter_id: chapter_999
    role: supporting
    coverage: inspired
    note: 悬空引用
---

场次正文。
`)

  for (const [relative, content] of Object.entries(extra)) write(relative, content)
  return { projectPath, absolute }
}

/**
 * Create a temporary workspace, run an **async** body against it, and only then
 * remove it. The body must be awaited: cleaning up while a build is still in
 * flight would delete the very files under test.
 * @param {(root: string) => Promise<unknown>} run - the body.
 * @returns {Promise<unknown>} the body result.
 */
async function withTempWorkspace(run) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-index-v2-'))
  try {
    return await run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('classifyPath recognises every canonical asset by fixed path', () => {
  assert.deepEqual(classifyPath('project.yaml'), { role: 'project', id: null, spec: 'project' })
  assert.deepEqual(classifyPath('canon/book.yaml'), { role: 'book', id: null, spec: 'book' })
  assert.deepEqual(classifyPath('canon/world.yaml'), { role: 'world', id: null, spec: 'world' })
  assert.deepEqual(classifyPath('canon/relations.yaml'), { role: 'relations', id: null, spec: 'relations' })
  assert.deepEqual(classifyPath('01_novel/outlines/blueprint.yaml'), { role: 'blueprint', id: null, spec: 'blueprint' })
  assert.deepEqual(classifyPath('canon/entities/char_lu.yaml'), { role: 'entity', id: 'char_lu', spec: 'character' })
  assert.deepEqual(classifyPath('canon/entities/loc_hq.yaml'), { role: 'entity', id: 'loc_hq', spec: 'location' })
  assert.deepEqual(classifyPath('canon/entities/faction_wan.yaml'), { role: 'entity', id: 'faction_wan', spec: 'faction' })
  assert.deepEqual(classifyPath('canon/entities/item_mirror.yaml'), { role: 'entity', id: 'item_mirror', spec: 'item' })
  assert.deepEqual(classifyPath('canon/entities/art_sword.yaml'), { role: 'entity', id: 'art_sword', spec: 'technique' })
  assert.deepEqual(classifyPath('canon/foreshadowing/fs_a.yaml'), { role: 'foreshadowing', id: 'fs_a', spec: 'foreshadowing' })
  // The trailing title is not part of the immutable chapter id.
  assert.deepEqual(classifyPath('01_novel/chapters/chapter_001_序章.md'), { role: 'chapter', id: 'chapter_001', spec: 'chapter' })
  assert.deepEqual(classifyPath('02_screenplay/episodes/ep_001/scenes/scene_ep01_001.md'), { role: 'scene', id: 'scene_ep01_001', spec: 'scene' })
  assert.deepEqual(classifyPath('03_production/voices/bindings.yaml'), { role: 'voice_bindings', id: null, spec: null })
  assert.equal(classifyPath('canon/notes.md').role, 'other')
})

test('buildBibleSummary preserves foreshadowing category and counts items and techniques', () => {
  const loaded = {
    snapshot: {
      book: { title: '测试作品', premise: '前提' },
      world: { rules: [] },
      entities: [
        { id: 'char_a', name: '主角', type: 'character', role: '主角' },
        { id: 'item_a', name: '法宝', type: 'item', tier: 'spiritual', initial_owner: 'char_a' },
        { id: 'art_a', name: '功法', type: 'technique', tier: 'earth', practitioners: ['char_a'] },
      ],
      relations: { relations: [] },
      foreshadowing: [
        { id: 'fs_mystery', title: '身世之谜', priority: 'high', category: 'mystery', declared_not_planted: true, related_entity_ids: ['char_a', 'item_a'] },
        { id: 'fs_cost', title: '过热代价', priority: 'medium', category: 'cost', declared_not_planted: true, related_entity_ids: ['char_a'] },
      ],
      chapters: [],
    },
  }

  const summary = buildBibleSummary({ loaded })
  assert.equal(summary.counts.items, 1)
  assert.equal(summary.counts.techniques, 1)
  assert.equal(summary.counts.characters, 1)

  const fsMystery = summary.foreshadowing.find((f) => f.id === 'fs_mystery')
  const fsCost = summary.foreshadowing.find((f) => f.id === 'fs_cost')
  assert.equal(fsMystery?.category, 'mystery')
  assert.equal(fsCost?.category, 'cost')

  const itemEntity = summary.entities.find((e) => e.id === 'item_a')
  const artEntity = summary.entities.find((e) => e.id === 'art_a')
  assert.equal(itemEntity?.type, 'item')
  assert.equal(artEntity?.type, 'technique')

  // 战力与资产 lens and the Drawer's 承诺与因果 column read only the
  // summary, so ownership, cultivation and thread linkage must survive the
  // projection: a field that stops at the Canon file is silently invisible.
  assert.equal(itemEntity?.tier, 'spiritual')
  assert.equal(itemEntity?.initial_owner, 'char_a')
  assert.deepEqual(artEntity?.practitioners, ['char_a'])
  assert.deepEqual(fsMystery?.related_entity_ids, ['char_a', 'item_a'])
})

test('bible-summary ships each entity its own state history', () => {
  // The Canon record holds one current value; the changes that produced it are in
  // the prose, joined only by the ledger. The Client has no YAML parser and cannot
  // walk events, so the join has to reach it through the summary.
  const loaded = {
    snapshot: {
      book: { title: '状态沿革' },
      world: { rules: [] },
      entities: [{ id: 'item_sword', name: '断剑', type: 'item' }],
      relations: { relations: [] },
      foreshadowing: [],
      chapters: [],
    },
  }
  const ledger = {
    entity_states: {
      item_sword: {
        subject: 'item_sword',
        latest: { id: 'state_b', text: '剑身折断', where: '第 2 章', ordinal: 2, path: '', kind: 'chapter' },
        changes: [
          { id: 'state_a', text: '剑冢拾得', where: '第 1 章', ordinal: 1, path: '', kind: 'chapter' },
          { id: 'state_b', text: '剑身折断', where: '第 2 章', ordinal: 2, path: '', kind: 'chapter' },
        ],
      },
    },
  }

  const summary = buildBibleSummary({ loaded, ledger })
  const row = summary.entityStates.find((entry) => entry.subject === 'item_sword')
  assert.ok(row, 'the subject reaches the summary')
  assert.equal(row.latest.text, '剑身折断')
  assert.deepEqual(row.changes.map((change) => change.id), ['state_a', 'state_b'])
  // The summary is an index, not a copy: a capped list reports what it dropped.
  assert.equal(buildBibleSummary({ loaded, ledger, listLimit: 0 }).truncated.entityStates, 1)
  // A work with no state changes at all still answers with an empty list.
  assert.deepEqual(buildBibleSummary({ loaded }).entityStates, [])
})

test('bible-summary projects member_of edges so the belonging band can see every member', () => {
  // The 从属关系一览 band draws a faction's members. `faction.leader_id` names one
  // person per faction, so a family whose son belongs to it too could not be
  // expressed: the band showed the leader and dropped the rest. The edges live in
  // relations.yaml, and the Client has no YAML parser, so the Host projects them.
  const loaded = {
    snapshot: {
      book: { title: '成员投影' },
      world: { rules: [] },
      entities: [
        { id: 'char_demo_parent', name: '示例父亲', type: 'character' },
        { id: 'char_demo_lead', name: '沈砚', type: 'character' },
        { id: 'faction_demo_family', name: '陈家', type: 'faction', leader_id: 'char_demo_parent' },
      ],
      relations: {
        relations: [
          { id: 'rel_member', from: 'char_demo_lead', to: 'faction_demo_family', type: 'member_of' },
          // Every other relation type is a different statement and must not be
          // projected as membership — the band would otherwise draw a rivalry as
          // if it were a roster.
          { id: 'rel_lead', from: 'char_demo_parent', to: 'faction_demo_family', type: 'leads' },
          { id: 'rel_family', from: 'char_demo_parent', to: 'char_demo_lead', type: 'family' },
        ],
      },
      foreshadowing: [],
      chapters: [],
    },
  }

  const summary = buildBibleSummary({ loaded })
  assert.deepEqual(summary.memberships, [{ from: 'char_demo_lead', to: 'faction_demo_family' }])
  // The cap is reported, not silently applied: a consumer must be able to tell a
  // short list from a truncated one.
  assert.equal(summary.truncated.memberships, 0)
  assert.equal(buildBibleSummary({ loaded, listLimit: 0 }).truncated.memberships, 1)
})

test('bible-summary.book projects the four reader-contract fields', () => {
  // Before C1 the contract was writable in the wizard and visible in the entity
  // editor, but no consumer ever read it (F3), so the Agent had no way to know
  // what the author promised the reader. These four fields are that fix.
  const loaded = {
    snapshot: {
      book: {
        title: '契约测试',
        premise: '前提',
        strategic_spine: '靠账本取证逐层反打',
        reader_promises: ['关键线索必然前置', '复仇绝不隔章'],
        selling_points: ['取证爽感', '智商在线'],
        writing_constraints: { taboo: ['原谅仇人', '工具人化'] },
      },
      world: { rules: [] },
      entities: [],
      relations: { relations: [] },
      foreshadowing: [],
      chapters: [],
    },
  }

  const summary = buildBibleSummary({ loaded })
  assert.equal(summary.book.strategic_spine, '靠账本取证逐层反打')
  assert.deepEqual(summary.book.reader_promises, ['关键线索必然前置', '复仇绝不隔章'])
  assert.deepEqual(summary.book.selling_points, ['取证爽感', '智商在线'])
  assert.deepEqual(summary.book.writing_constraints.taboo, ['原谅仇人', '工具人化'])
  // The five original keys must survive the widening untouched.
  assert.equal(summary.book.title, '契约测试')
  assert.equal(summary.book.premise, '前提')
  assert.equal(summary.book.subtitle, null)
  assert.equal(summary.book.genre, null)
  assert.equal(summary.book.audience, null)

  // A book without the contract reports empty containers, never `undefined`, so
  // a consumer can iterate without a guard.
  const blank = buildBibleSummary({ loaded: { snapshot: { book: { title: 'x' }, world: { rules: [] }, entities: [], relations: { relations: [] }, foreshadowing: [], chapters: [] } } })
  assert.equal(blank.book.strategic_spine, null)
  assert.deepEqual(blank.book.reader_promises, [])
  assert.deepEqual(blank.book.selling_points, [])
  assert.deepEqual(blank.book.writing_constraints.taboo, [])
})

test('listProjectFiles recurses to the configured depth and reports kinds', async () => {
  await withTempWorkspace(async (root) => {
    const { absolute } = await makeWork(root, 'demo')
    const files = await listProjectFiles({ absoluteProject: absolute, relativeDir: 'canon', maxDepth: 2 })
    const paths = files.map((file) => file.path)
    // Paths are project-relative, so the scanned directory stays in the prefix.
    assert.ok(paths.includes('canon/book.yaml'), 'a depth-0 file is listed')
    assert.ok(paths.includes('canon/entities/char_lu.yaml'), 'a depth-1 directory is traversed')
    assert.ok(paths.includes('canon/foreshadowing/fs_seed.yaml'), 'the second depth-1 directory is traversed too')
    assert.equal(paths.some((path) => path.endsWith('.yaml.md')), false)
    assert.equal(files.find((file) => file.path.endsWith('.yaml')).kind, 'yaml')

    // Depth 0 sees only the immediate directory: `canon/<file>`, never `canon/<dir>/<file>`.
    const shallow = await listProjectFiles({ absoluteProject: absolute, relativeDir: 'canon', maxDepth: 0 })
    assert.ok(shallow.length > 0)
    assert.equal(shallow.every((file) => file.path.split('/').length === 2), true, 'no nested file is listed')
    assert.equal(shallow.every((file) => file.depth === 0), true)
  })
})

test('the index reads the fixed paths and builds a V2 ledger', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo')
    const { index, issues } = await buildWorkIndex({ absoluteProject: absolute, projectPath })

    assert.equal(index.schema, WORK_INDEX_SCHEMA)
    assert.match(index.source_fingerprint, /^[0-9a-f]{64}$/)

    // No legacy discovery: the assets come from their canonical paths.
    assert.equal(index.book.title, '示例作品')
    assert.equal(index.world.rules.length, 1)
    assert.equal(index.entities.length, 4)
    assert.equal(index.foreshadowing.length, 2)
    assert.equal(index.chapters.length, 2)
    assert.equal(index.scenes.length, 1)

    // Ledger projection.
    assert.equal(index.ledger.statistics.chapter_count, 2)
    assert.equal(index.ledger.statistics.entity_count, 4)
    assert.equal(index.ledger.statistics.foreshadowing_total, 2)
    assert.equal(index.ledger.statistics.foreshadowing_resolved, 1)
    assert.equal(index.ledger.threads.fs_arch_crash.state, 'resolved')
    assert.equal(index.ledger.threads.fs_seed.state, 'unplanted')
    assert.equal(index.ledger.threads.fs_seed.declared_not_planted, true)

    // Chapter order follows `ordinal`, not the file name.
    assert.deepEqual(index.chapters.map((chapter) => chapter.id), ['chapter_001', 'chapter_002'])
    // No error-severity issue: the work is compliant.
    assert.deepEqual(issues.filter((issue) => issue.severity === 'error').map((issue) => `${issue.path}: ${issue.message}`), [])
  })
})

test('chapter order is by ordinal, so it can differ from both file-name and scan order', async () => {
  await withTempWorkspace(async (root) => {
    // File-name order is 001, 002, 003. Deliberately make reading order
    // 001, 003, 002 so neither the file name nor the scan order can produce the
    // expected result by accident.
    const chapter = (id, ordinal, title) => `---
schema: novel.chapter.v2
id: ${id}
ordinal: ${ordinal}
volume_id: null
title: ${title}
word_count: 1
summary: ""
summary_status: empty
story_events: {}
---

正文。
`
    const { projectPath, absolute } = await makeWork(root, 'demo', {
      extra: {
        [`${PATHS.chaptersDir}/chapter_002_高楼新令.md`]: chapter('chapter_002', 3, '高楼新令'),
        [`${PATHS.chaptersDir}/chapter_003_后记.md`]: chapter('chapter_003', 2, '后记'),
      },
    })
    const { index, issues } = await buildWorkIndex({ absoluteProject: absolute, projectPath })

    assert.deepEqual(index.chapters.map((c) => c.id), ['chapter_001', 'chapter_003', 'chapter_002'])
    assert.deepEqual(index.chapters.map((c) => c.ordinal), [1, 2, 3])
    assert.deepEqual(index.ledger.chapter_projection && Object.keys(index.ledger.chapter_projection), ['chapter_001', 'chapter_002', 'chapter_003'], 'the ledger projection stays key-sorted')
    // Reordering is not an error: the ordinals are contiguous.
    assert.equal(issues.some((issue) => issue.code === 'ordinal_gap' || issue.code === 'ordinal_duplicate'), false)
  })
})

test('a dangling scene reference is reported as a warning and the value is preserved', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo')
    const { index, issues } = await buildWorkIndex({ absoluteProject: absolute, projectPath })

    const dangling = issues.filter((issue) => issue.code === 'dangling_adaptation_source')
    assert.equal(dangling.length, 1)
    assert.equal(dangling[0].severity, 'warning', 'a dangling source does not block saving')
    assert.match(dangling[0].message, /chapter_999/)

    assert.deepEqual(index.ledger.diagnostics.dangling_adaptation_source, [
      { chapter_id: 'chapter_999', scene_id: 'scene_ep01_001', episode_id: 'episode_001' },
    ])
    // The scene keeps its original reference.
    assert.equal(index.scenes[0].adapted_from[1].chapter_id, 'chapter_999')
  })
})

test('an unknown foreshadowing thread and an illegal action are hard errors', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo', {
      extra: {
        [`${PATHS.chaptersDir}/chapter_003_bad.md`]: `---
schema: novel.chapter.v2
id: chapter_003
ordinal: 3
volume_id: null
title: 坏章
word_count: 1
summary: ""
summary_status: empty
story_events:
  foreshadowing:
    - thread_id: fs_ghost
      action: detonate
---

正文。
`,
      },
    })
    const { issues } = await buildWorkIndex({ absoluteProject: absolute, projectPath })
    const codes = issues.map((issue) => issue.code)
    assert.ok(codes.includes('foreshadowing_thread_unknown'), 'an undeclared thread_id is an error')
    assert.ok(codes.includes('foreshadowing_action_invalid'), 'an out-of-vocabulary action is an error')
    assert.equal(
      issues.filter((issue) => issue.code === 'foreshadowing_thread_unknown').every((issue) => issue.severity === 'error'),
      true,
    )
  })
})

test('a state change id must be a state_ id and unique within its document', async () => {
  // A state change has no `canon/` file, so the index is the only place its id is
  // ever checked. Two things can go wrong and neither shows up as a schema error:
  // the id can carry another namespace's prefix (a marker would then address the
  // wrong layer), and it can repeat inside one document (a marker would resolve to
  // two different statements).
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo', {
      extra: {
        [`${PATHS.chaptersDir}/chapter_003_bad.md`]: `---
schema: novel.chapter.v2
id: chapter_003
ordinal: 3
volume_id: null
title: 坏章
word_count: 1
summary: ""
summary_status: empty
story_events:
  state_changes:
    - id: char_lu
      text: 借用了人物前缀
    - id: state_twice
      text: 第一次
    - id: state_twice
      text: 第二次
---

正文。
`,
      },
    })
    const { issues } = await buildWorkIndex({ absoluteProject: absolute, projectPath })
    assert.ok(issues.some((issue) => issue.code === 'id_prefix_invalid' && issue.path.includes('chapter_003_bad.md')))
    assert.ok(issues.some((issue) => issue.code === 'state_change_duplicate' && issue.path.includes('chapter_003_bad.md')))
    assert.equal(
      issues.filter((issue) => issue.code === 'state_change_duplicate').every((issue) => issue.severity === 'error'),
      true,
    )
  })
})

test('a file name that disagrees with its id is an error', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo', {
      extra: {
        [`${PATHS.entitiesDir}/char_wrong.yaml`]: `schema: novel.entity.character.v2
id: char_other
type: character
name: 名字不符
`,
      },
    })
    const { issues } = await buildWorkIndex({ absoluteProject: absolute, projectPath })
    assert.ok(issues.some((issue) => issue.code === 'schema_id_mismatch' && issue.path.includes('char_wrong.yaml')))
  })
})

test('a doubled prefix in an entity file name is rejected', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo', {
      extra: {
        [`${PATHS.entitiesDir}/char_char_lu.yaml`]: `schema: novel.entity.character.v2
id: char_char_lu
type: character
name: 双重前缀
`,
      },
    })
    return buildWorkIndex({ absoluteProject: absolute, projectPath }).then(({ issues }) => {
      assert.ok(issues.some((issue) => issue.path.includes('char_char_lu.yaml')), 'the doubled prefix is reported')
    })
  })
})

test('a machine-hashed foreshadowing id is rejected', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo', {
      extra: {
        [`${PATHS.foreshadowingDir}/fs_3661cb0c99ad.yaml`]: `schema: novel.foreshadowing.v2
id: fs_3661cb0c99ad
title: 机器派生
declared_not_planted: true
`,
      },
    })
    return buildWorkIndex({ absoluteProject: absolute, projectPath }).then(({ issues }) => {
      assert.ok(issues.some((issue) => issue.code === 'id_hash_suffix_forbidden'))
    })
  })
})

test('an ordinal gap is a warning, a duplicate is an error (R12)', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo', {
      extra: {
        // ordinal 3 with no 4..: a gap, not a blocker.
        [`${PATHS.chaptersDir}/chapter_009_gap.md`]: `---
schema: novel.chapter.v2
id: chapter_009
ordinal: 9
volume_id: null
title: 空洞
word_count: 1
summary: ""
summary_status: empty
story_events: {}
---

正文。
`,
        // ordinal 1 again: a real ambiguity.
        [`${PATHS.chaptersDir}/chapter_010_dup.md`]: `---
schema: novel.chapter.v2
id: chapter_010
ordinal: 1
volume_id: null
title: 重复
word_count: 1
summary: ""
summary_status: empty
story_events: {}
---

正文。
`,
      },
    })
    return buildWorkIndex({ absoluteProject: absolute, projectPath }).then(({ issues }) => {
      const gap = issues.find((issue) => issue.code === 'ordinal_gap')
      const duplicate = issues.find((issue) => issue.code === 'ordinal_duplicate')
      assert.equal(gap.severity, 'warning', 'a gap must never block a save')
      assert.equal(duplicate.severity, 'error')
    })
  })
})

test('an unknown volume_id is an error in multi-volume mode', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo', { volumes: 2 })
    return buildWorkIndex({ absoluteProject: absolute, projectPath }).then(({ issues, index }) => {
      // The scaffold assigns chapters to vol_part_1, which exists, so it is clean.
      assert.deepEqual(issues.filter((issue) => issue.code === 'chapter_volume_unknown'), [])
      assert.equal(index.ledger.statistics.volume_count, 2)
    })
  })
})

test('a gap-created unknown volume reference is reported', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo', {
      extra: {
        [`${PATHS.chaptersDir}/chapter_004_orphan.md`]: `---
schema: novel.chapter.v2
id: chapter_004
ordinal: 4
volume_id: vol_nonexistent
title: 孤儿
word_count: 1
summary: ""
summary_status: empty
story_events: {}
---

正文。
`,
      },
    })
    return buildWorkIndex({ absoluteProject: absolute, projectPath }).then(({ issues }) => {
      assert.ok(issues.some((issue) => issue.code === 'chapter_volume_unknown'))
    })
  })
})

test('a legacy state_delta chapter is a hard error', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo', {
      extra: {
        [`${PATHS.chaptersDir}/chapter_005_legacy.md`]: `---
schema: novel.chapter.v2
id: chapter_005
ordinal: 5
volume_id: null
title: 旧格式
word_count: 01
summary: ""
summary_status: empty
state_delta: {"open_threads":["线索"]}
story_events: {}
---

正文。
`,
      },
    })
    return buildWorkIndex({ absoluteProject: absolute, projectPath }).then(({ issues }) => {
      assert.ok(issues.some((issue) => issue.code === 'chapter_state_delta_forbidden' && issue.severity === 'error'))
    })
  })
})

test('an alias collision is a warning asking for disambiguation', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo', {
      extra: {
        [`${PATHS.entitiesDir}/char_twin.yaml`]: `schema: novel.entity.character.v2
id: char_twin
type: character
name: 示例甲
aliases: [示例工]
`,
      },
    })
    return buildWorkIndex({ absoluteProject: absolute, projectPath }).then(({ issues }) => {
      const collisions = issues.filter((issue) => issue.code === 'alias_collision')
      assert.ok(collisions.length >= 1)
      assert.equal(collisions.every((issue) => issue.severity === 'warning'), true)
    })
  })
})

test('a declared-but-unplanted thread is legal; an undeclared one blocks', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo', {
      extra: {
        [`${PATHS.foreshadowingDir}/fs_orphan.yaml`]: `schema: novel.foreshadowing.v2
id: fs_orphan
title: 无事件且未声明
`,
      },
    })
    return buildWorkIndex({ absoluteProject: absolute, projectPath }).then(({ issues }) => {
      const blockers = issues.filter((issue) => issue.code === 'foreshadowing_unplanted_undeclared')
      assert.equal(blockers.length, 1)
      assert.equal(blockers[0].severity, 'error')
    })
  })
})

test('an unregistered entity reference is a warning, not a blocker', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo', {
      extra: {
        [`${PATHS.chaptersDir}/chapter_006_ghost.md`]: `---
schema: novel.chapter.v2
id: chapter_006
ordinal: 6
volume_id: null
title: 幽灵引用
word_count: 1
summary: ""
summary_status: empty
story_events:
  entities_active: [char_ghost]
---

正文。
`,
      },
    })
    return buildWorkIndex({ absoluteProject: absolute, projectPath }).then(({ issues }) => {
      const warning = issues.find((issue) => issue.code === 'reference_unregistered')
      assert.ok(warning)
      assert.equal(warning.severity, 'warning')
    })
  })
})

test('a warm fast path opens zero file contents', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo')
    const indexer = createWorkIndexer({ persistLedger: false })

    const cold = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal(cold.reused, false)
    assert.ok(cold.contentReads > 0, 'a cold build necessarily reads content')

    // a request inside the stable window must not open a chapter body.
    const warm = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal(warm.reused, true)
    assert.equal(warm.contentReads, 0, 'the fast path must read no content at all')
    assert.equal(warm.fingerprint, cold.fingerprint)
    assert.equal(warm.index, cold.index)
    assert.equal(indexer.stats.fastHits, 1)
  })
})

test('an event prose file is indexed with its binding sentence, and an edit to it is not cached away', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-index-v2-event-'))
  try {
    const { projectPath, absolute } = await makeWork(root, 'demo')
    const { writeFileSync, mkdirSync } = await import('node:fs')
    const eventDir = join(absolute, '01_novel/events/unit_v01_u01')
    mkdirSync(eventDir, { recursive: true })
    const eventPath = join(eventDir, '001.md')
    writeFileSync(eventPath, `---
schema: novel.outline-event.v2
unit_id: unit_v01_u01
ordinal: 1
outline_text: 他拒绝继续背锅。
word_count: 4
---
雨没有停。
`, 'utf8')

    const indexer = createWorkIndexer({ persistLedger: false })
    const before = await indexer.get({ absoluteProject: absolute, projectPath })
    const event = before.index.events.find((entry) => entry.path === '01_novel/events/unit_v01_u01/001.md')
    assert.ok(event, 'the event prose enters the index')
    assert.equal(event.unit_id, 'unit_v01_u01')
    assert.equal(event.ordinal, 1)
    // The binding sentence must survive the round trip: it is the only thing that
    // links this file to an outline event.
    assert.equal(event.outline_text, '他拒绝继续背锅。')
    assert.equal(event.body, '雨没有停。\n')

    // Rewriting one event's prose must not be served from cache. Without the file
    // in the content fingerprint, the writer's own words would appear to vanish.
    writeFileSync(eventPath, `---
schema: novel.outline-event.v2
unit_id: unit_v01_u01
ordinal: 1
outline_text: 他拒绝继续背锅。
word_count: 6
---
雨终于停了。
`, 'utf8')
    const after = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal(after.reused, false, 'an event edit changes the fingerprint')
    assert.equal(after.index.events[0].body, '雨终于停了。\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an event file whose path disagrees with its own record is reported, not filed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-index-v2-event-mismatch-'))
  try {
    const { projectPath, absolute } = await makeWork(root, 'demo')
    const { writeFileSync, mkdirSync } = await import('node:fs')
    // The directory says unit_v01_u01; the record says unit_v02_u01.
    const eventDir = join(absolute, '01_novel/events/unit_v01_u01')
    mkdirSync(eventDir, { recursive: true })
    writeFileSync(join(eventDir, '001.md'), `---
schema: novel.outline-event.v2
unit_id: unit_v02_u01
ordinal: 1
outline_text: 某件事。
word_count: 0
---
正文。
`, 'utf8')

    const { issues } = await buildWorkIndex({ absoluteProject: absolute, projectPath })
    const mismatch = issues.find((issue) => issue.code === 'schema_id_mismatch' && issue.path.includes('/events/'))
    assert.ok(mismatch, `expected an id mismatch, got ${JSON.stringify(issues.map((issue) => issue.code))}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an event file whose path agrees with its record is not reported as a mismatch', async () => {
  // The path pads the ordinal to three digits while the record stores the number
  // itself, so the two are only equal numerically. Comparing them as strings made
  // every event file at ordinal 1-99 report a mismatch it did not have -- the
  // regression this test exists to catch.
  const root = mkdtempSync(join(tmpdir(), 'dsh-index-v2-event-agree-'))
  try {
    const { projectPath, absolute } = await makeWork(root, 'demo')
    const { writeFileSync, mkdirSync } = await import('node:fs')
    const eventDir = join(absolute, '01_novel/events/unit_v01_u01')
    mkdirSync(eventDir, { recursive: true })
    writeFileSync(join(eventDir, '001.md'), `---
schema: novel.outline-event.v2
unit_id: unit_v01_u01
ordinal: 1
outline_text: 某件事。
word_count: 0
---
正文。
`, 'utf8')

    const { issues } = await buildWorkIndex({ absoluteProject: absolute, projectPath })
    const mismatch = issues.find((issue) => issue.code === 'schema_id_mismatch' && issue.path.includes('/events/'))
    assert.equal(mismatch, undefined, `an agreeing path must not be reported: ${JSON.stringify(mismatch)}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an external edit is picked up by the next request', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-index-v2-edit-'))
  try {
    const { projectPath, absolute } = await makeWork(root, 'demo')
    const indexer = createWorkIndexer({ persistLedger: false })
    const before = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal(before.index.ledger.statistics.chapter_count, 2)

    // An external editor adds a chapter and a definition.
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(absolute, `${PATHS.chaptersDir}/chapter_003_external.md`), `---
schema: novel.chapter.v2
id: chapter_003
ordinal: 3
volume_id: null
title: 外部新增
word_count: 3
summary: 外部编辑
summary_status: generated
story_events: {}
---

正文。
`, 'utf8')

    const after = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal(after.reused, false, 'the fingerprint changed, so the index rebuilds')
    assert.equal(after.index.ledger.statistics.chapter_count, 3)
    assert.notEqual(after.fingerprint, before.fingerprint)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('invalidate forces a rebuild on the next request', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo')
    const indexer = createWorkIndexer({ persistLedger: false })
    await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal((await indexer.get({ absoluteProject: absolute, projectPath })).reused, true)

    indexer.invalidate(projectPath)
    const rebuilt = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal(rebuilt.reused, false)
  })
})

test('the ledger persists to the cache path and can be read back', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo')
    const indexer = createWorkIndexer({ persistLedger: true })
    await indexer.get({ absoluteProject: absolute, projectPath })

    const persisted = indexer.readPersisted(absolute)
    assert.ok(persisted, 'the ledger is written under .novel-workbench/cache/')
    assert.equal(persisted.schema_version, 2)
    assert.equal(persisted.builder_version, (await import('../../../plugins/novel-workbench/runtime/core/src/story-ledger.mjs')).LEDGER_BUILDER_VERSION)
    assert.equal(persisted.statistics.chapter_count, 2)
    assert.match(persisted.source_fingerprint, /^[0-9a-f]{64}$/)
  })
})

test('a damaged ledger cache does not break the request', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo')
    const { writeFileSync, mkdirSync } = await import('node:fs')
    mkdirSync(join(absolute, PATHS.ledgerCacheDir), { recursive: true })
    writeFileSync(join(absolute, PATHS.ledgerCacheFile), '{ broken json', 'utf8')

    const indexer = createWorkIndexer({ persistLedger: true })
    const result = await indexer.get({ absoluteProject: absolute, projectPath })
    assert.equal(result.index.ledger.statistics.chapter_count, 2)
    assert.equal(indexer.readPersisted(absolute).statistics.chapter_count, 2, 'the cache is repaired')
  })
})

test('loadWork reports a YAML syntax error with a line instead of dropping the file', async () => {
  await withTempWorkspace(async (root) => {
    const { projectPath, absolute } = await makeWork(root, 'demo', {
      extra: {
        [`${PATHS.entitiesDir}/char_broken.yaml`]: `schema: novel.entity.character.v2
id: char_broken
type: character
name: 甲
  bogus: [
`,
      },
    })
    return loadWork({ absoluteProject: absolute, projectPath }).then((loaded) => {
      const parseError = loaded.issues.find((issue) => issue.code === 'yaml_parse_error')
      assert.ok(parseError, 'a broken YAML file is reported, not silently skipped')
      assert.equal(parseError.severity, 'error')
      assert.ok(Number.isInteger(parseError.line), 'the error carries a line number')
    })
  })
})

test('an empty work directory yields an empty but valid index', async () => {
  await withTempWorkspace(async (root) => {
    const { mkdirSync } = await import('node:fs')
    const absolute = join(root, 'works', 'nothing')
    mkdirSync(absolute, { recursive: true })
    return buildWorkIndex({ absoluteProject: absolute, projectPath: 'works/nothing' }).then(({ index }) => {
      assert.equal(index.chapters.length, 0)
      assert.equal(index.ledger.statistics.chapter_count, 0)
      assert.equal(index.book, null)
      assert.equal(index.blueprint, null)
    })
  })
})
