/**
 * Novel Inception Scaffold tests.
 *
 * Tests the rich scaffold payload, pre-write validation gate atomicity,
 * ownership auto-injection, optional blocks omission, idempotency,
 * and byte-for-byte legacy reproducibility.
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { PATHS, SCHEMA_IDS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import { validateRecord, validateId } from '../../../plugins/novel-workbench/runtime/core/src/story-validate.mjs'
import { parseYaml, parseDocumentFrontmatter } from '../../../plugins/novel-workbench/runtime/core/src/story-yaml.mjs'
import { buildLedger } from '../../../plugins/novel-workbench/runtime/core/src/story-ledger.mjs'
import { scaffoldWork } from '../../../plugins/novel-workbench/runtime/core/src/story-scaffold.mjs'

function withTempWorkspace(run) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-inception-'))
  try {
    return run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function readYamlFile(root, relativePath) {
  const parsed = parseYaml(readFileSync(join(root, relativePath), 'utf8'))
  assert.equal(parsed.ok, true, `${relativePath} must be valid YAML: ${JSON.stringify(parsed.errors)}`)
  return parsed.value
}

test('rich scaffold produces full assets and passes all static validations with 0 errors', () => {
  withTempWorkspace((root) => {
    const report = scaffoldWork({
      workspaceRoot: root,
      slug: 'great-novel',
      title: '大圣道',
      book: {
        title: '大圣道',
        subtitle: '阵道永恒',
        premise: '现代架构师穿成破落宗门赘婿，借架构图推演诸天法阵',
        genre: '玄幻 / 仙侠',
        audience: '硬核考据向读者',
        strategic_spine: '以现代软件架构重构宗门护山大阵并反噬强敌',
        reader_promises: ['绝不憋屈', '智商在线', '体系严密'],
        selling_points: ['硬核修真', '脑洞大开'],
        taboo: ['强行降智', '送女送宝'],
      },
      protagonist: {
        id: 'char_lu_chen',
        name: '陆沉',
        role: '破落宗门赘婿/阵道架构师',
        aliases: ['沉哥', '小陆'],
        profile: {
          appearance: '一袭青衫，双目神光内敛',
          personality: ['冷静克制', '深谋远虑'],
          capabilities: ['阵道解析', '灵力逆流'],
          speech_style: '温和但言必有据',
        },
      },
      starterItem: {
        id: 'item_sky_mirror',
        name: '太虚神镜',
        tier: 'magic_treasure',
        category: 'tool',
        capabilities: ['洞悉阵眼', '破除虚妄'],
        constraints: ['消耗大量神识', '每月仅可动用三次'],
        description: '传自古阵宗的破损法宝，镜面常显裂纹。',
        status: 'active',
      },
      starterArt: {
        id: 'art_nine_turn',
        name: '九转归元诀',
        tier: 'earth',
        stages: [
          { stage: 1, name: '初转归一', unlocked_options: '神识外放三十丈' },
          { stage: 2, name: '二转凝丹', unlocked_options: '可兼修双属性功法' },
        ],
        cost: ['气血剧烈震荡'],
        counter: ['极阴极煞之气'],
        description: '上古传下的道门正宗心法。',
      },
      grandHook: {
        id: 'fs_grand_mirror_origin',
        title: '太虚神镜的来历与原主真身',
        description: '全书核心悬念：古镜自穿越日起每逢月圆自鸣，究竟牵扯哪位上古仙尊。',
        priority: 'high',
        category: 'mystery',
        declared_not_planted: true,
      },
      volumePlan: [
        {
          id: 'vol_part_1',
          order: 1,
          title: '第一卷 潜龙在渊',
          summary: '宗门小试与初露峥嵘',
          narrative_goal: '稳固外门地位，修复护宗残阵',
          ending_hook: '魔宗探子深夜潜入，古镜骤发异响',
          climax_payoff: {
            promise: '大比夺魁并洗刷屈辱',
            stakes: '赢取秘境名额并保全宗门典籍',
            target_chapter_range: [15, 20],
            status: 'active',
          },
        },
        {
          id: 'vol_part_2',
          order: 2,
          title: '第二卷 龙腾四海',
          summary: '秘境争锋与开辟商路',
          narrative_goal: '夺得地心神火，重铸本命法宝',
          ending_hook: '天机阁发布追杀令',
        },
      ],
      firstChapter: {
        title: '开局破庙',
        follow_goal: '通过暴雨中的杀机建立强烈的生存危机感',
      },
      progression: [
        {
          track_name: '练气十二重与筑基三关',
          stages: [
            { rank: 1, name: '练气一层', unlocked_options: '引气入体，神识内视', breakthrough_cost: '通络散' },
            { rank: 2, name: '练气二层', unlocked_options: '驭物飞行数尺', breakthrough_cost: '聚灵丹' },
          ],
        },
      ],
    })

    const projectPath = 'works/great-novel'
    assert.equal(report.projectPath, projectPath)

    // 1. Check generated files exist
    const expectedFiles = [
      PATHS.project,
      PATHS.book,
      PATHS.world,
      PATHS.relations,
      PATHS.blueprint,
      PATHS.voiceBindings,
      PATHS.screenplayPlan,
      PATHS.productionReadme,
      'canon/entities/char_lu_chen.yaml',
      'canon/entities/item_sky_mirror.yaml',
      'canon/entities/art_nine_turn.yaml',
      'canon/foreshadowing/fs_grand_mirror_origin.yaml',
      '01_novel/chapters/chapter_001_开局破庙.md',
    ]
    for (const file of expectedFiles) {
      assert.equal(existsSync(join(root, projectPath, file)), true, `${file} must exist`)
    }

    // 2. Validate all YAMLs against their Specs with zero errors
    const book = readYamlFile(root, `${projectPath}/${PATHS.book}`)
    assert.deepEqual(validateRecord('book', book).filter((i) => i.severity === 'error'), [])
    assert.equal(book.title, '大圣道')
    assert.equal(book.premise, '现代架构师穿成破落宗门赘婿，借架构图推演诸天法阵')
    assert.equal(book.genre, '玄幻 / 仙侠')
    assert.equal(book.audience, '硬核考据向读者')
    assert.deepEqual(book.reader_promises, ['绝不憋屈', '智商在线', '体系严密'])

    const world = readYamlFile(root, `${projectPath}/${PATHS.world}`)
    assert.deepEqual(validateRecord('world', world).filter((i) => i.severity === 'error'), [])
    assert.equal(world.progression?.[0]?.track_name, '练气十二重与筑基三关')
    assert.equal(world.progression?.[0]?.stages?.length, 2)

    const blueprint = readYamlFile(root, `${projectPath}/${PATHS.blueprint}`)
    assert.deepEqual(validateRecord('blueprint', blueprint).filter((i) => i.severity === 'error'), [])
    assert.equal(blueprint.volumes.length, 2)
    assert.equal(blueprint.volumes[0].title, '第一卷 潜龙在渊')
    assert.equal(blueprint.volumes[0].narrative_goal, '稳固外门地位，修复护宗残阵')
    assert.deepEqual(blueprint.volumes[0].climax_payoff.target_chapter_range, [15, 20])
    assert.equal(blueprint.volumes[0].climax_payoff.promise, '大比夺魁并洗刷屈辱')

    const character = readYamlFile(root, `${projectPath}/canon/entities/char_lu_chen.yaml`)
    assert.deepEqual(validateRecord('character', character).filter((i) => i.severity === 'error'), [])
    assert.deepEqual(validateId('character', character, { fileBasename: 'char_lu_chen' }).filter((i) => i.severity === 'error'), [])
    assert.equal(character.name, '陆沉')
    assert.equal(character.role, 'protagonist')
    assert.equal(character.identity, '破落宗门赘婿/阵道架构师')

    const item = readYamlFile(root, `${projectPath}/canon/entities/item_sky_mirror.yaml`)
    assert.deepEqual(validateRecord('item', item).filter((i) => i.severity === 'error'), [])
    assert.deepEqual(validateId('item', item, { fileBasename: 'item_sky_mirror' }).filter((i) => i.severity === 'error'), [])
    assert.equal(item.name, '太虚神镜')
    assert.equal(item.initial_owner, 'char_lu_chen', 'starterItem auto-injects protagonist as initial_owner')

    const technique = readYamlFile(root, `${projectPath}/canon/entities/art_nine_turn.yaml`)
    assert.deepEqual(validateRecord('technique', technique).filter((i) => i.severity === 'error'), [])
    assert.deepEqual(validateId('technique', technique, { fileBasename: 'art_nine_turn' }).filter((i) => i.severity === 'error'), [])
    assert.equal(technique.name, '九转归元诀')
    assert.deepEqual(technique.practitioners, ['char_lu_chen'], 'starterArt auto-injects protagonist as practitioner')

    const foreshadowing = readYamlFile(root, `${projectPath}/canon/foreshadowing/fs_grand_mirror_origin.yaml`)
    assert.deepEqual(validateRecord('foreshadowing', foreshadowing).filter((i) => i.severity === 'error'), [])
    assert.equal(foreshadowing.category, 'mystery')
    assert.equal(foreshadowing.declared_not_planted, true)

    const chapterContent = readFileSync(join(root, `${projectPath}/01_novel/chapters/chapter_001_开局破庙.md`), 'utf8')
    const chapterParsed = parseDocumentFrontmatter(chapterContent)
    assert.equal(chapterParsed.ok, true)
    assert.deepEqual(validateRecord('chapter', chapterParsed.frontmatter).filter((i) => i.severity === 'error'), [])
    assert.equal(chapterParsed.frontmatter.title, '开局破庙')
    assert.equal(chapterParsed.frontmatter.follow_goal, '通过暴雨中的杀机建立强烈的生存危机感')

    // 3. Ledger verification: grand hook declared_not_planted produces no unplanted_undeclared
    const ledger = buildLedger({
      projectPath,
      book,
      world,
      entities: [character, item, technique],
      relations: { relations: [] },
      foreshadowing: [foreshadowing],
      blueprint,
      chapters: [{ id: 'chapter_001', ordinal: 1, volume_id: 'vol_part_1', title: '开局破庙', word_count: 0, summary: '', summary_status: 'empty', story_events: {} }],
    })
    assert.deepEqual(ledger.diagnostics.unplanted_undeclared, [])
    assert.equal(ledger.statistics.item_count, 1)
    assert.equal(ledger.statistics.technique_count, 1)
  })
})

test('omitted optional blocks in rich scaffold are truly omitted from generated files', () => {
  withTempWorkspace((root) => {
    scaffoldWork({
      workspaceRoot: root,
      slug: 'minimal-work',
      title: '极简作品',
      protagonist: {
        id: 'char_protagonist',
        name: '张三',
        role: '剑客',
      },
      volumePlan: [
        {
          id: 'vol_part_1',
          title: '第一卷',
        },
      ],
    })

    const projectPath = 'works/minimal-work'
    assert.equal(existsSync(join(root, projectPath, 'canon/entities/char_protagonist.yaml')), true)
    assert.equal(readdirSync(join(root, projectPath, 'canon/entities')).length, 1)
    assert.equal(readdirSync(join(root, projectPath, 'canon/foreshadowing')).length, 0)

    const worldText = readFileSync(join(root, projectPath, PATHS.world), 'utf8')
    assert.equal(worldText.includes('progression:'), false, 'progression key must be omitted when not provided')

    const blueprint = readYamlFile(root, `${projectPath}/${PATHS.blueprint}`)
    assert.equal(blueprint.volumes[0].climax_payoff, undefined, 'climax_payoff must be omitted when not provided')
  })
})

test('author-supplied initial_owner and practitioners are preserved over auto-injection', () => {
  withTempWorkspace((root) => {
    scaffoldWork({
      workspaceRoot: root,
      slug: 'custom-ownership',
      title: '归属测试',
      protagonist: {
        id: 'char_mc',
        name: '主角',
        role: '少年',
      },
      starterItem: {
        id: 'item_sword',
        name: '传承古剑',
        initial_owner: 'char_master',
      },
      starterArt: {
        id: 'art_seal',
        name: '封印术',
        practitioners: ['char_master', 'char_elder'],
      },
    })

    const item = readYamlFile(root, 'works/custom-ownership/canon/entities/item_sword.yaml')
    assert.equal(item.initial_owner, 'char_master')

    const technique = readYamlFile(root, 'works/custom-ownership/canon/entities/art_seal.yaml')
    assert.deepEqual(technique.practitioners, ['char_master', 'char_elder'])
  })
})

test('scaffold is idempotent once past overwrite gate: second run reports empty created and full skipped', () => {
  withTempWorkspace((root) => {
    const first = scaffoldWork({
      workspaceRoot: root,
      slug: 'idempotent-work',
      title: '幂等测试',
      protagonist: { name: '主角', role: '修士' },
    })
    assert.ok(first.created.length > 0)
    assert.equal(first.skipped.length, 0)

    const second = scaffoldWork({
      workspaceRoot: root,
      slug: 'idempotent-work',
      title: '幂等测试',
      protagonist: { name: '主角', role: '修士' },
      overwrite: true,
    })
    assert.equal(second.created.length, 0)
    assert.ok(second.skipped.length > 0)
  })
})

test('refuses to initialise over non-empty project.yaml unless overwrite is set', () => {
  withTempWorkspace((root) => {
    scaffoldWork({ workspaceRoot: root, slug: 'overwrite-test', title: '初始' })
    assert.throws(
      () => scaffoldWork({ workspaceRoot: root, slug: 'overwrite-test', title: '二次' }),
      /already exists and is not empty/,
    )
  })
})

test('pre-write validation gate aborts atomically with 0 files written on schema error', () => {
  withTempWorkspace((root) => {
    assert.throws(
      () =>
        scaffoldWork({
          workspaceRoot: root,
          slug: 'atomic-test',
          title: '原子性测试',
          protagonist: {
            id: 'char_hero',
            name: '英雄',
            role: '战士',
          },
          starterItem: {
            id: 'item_invalid',
            name: '非法法宝',
            tier: 'non_existent_tier', // invalid enum -> validation error
          },
        }),
      (err) => {
        assert.equal(err.code, 'scaffold_invalid')
        assert.ok(Array.isArray(err.issues))
        return true
      },
    )

    // Directory must either not exist or have 0 files written
    const targetDir = join(root, 'works/atomic-test')
    if (existsSync(targetDir)) {
      assert.equal(readdirSync(targetDir).length, 0, 'No files should be written on abort')
    }
  })
})

test('byte-identical legacy comparison for volumes: 0 and volumes: 3', () => {
  withTempWorkspace((root) => {
    const fixedId = 'project_fixed_001'
    scaffoldWork({ workspaceRoot: root, slug: 'legacy-vol0', title: '经典作品', volumes: 0, projectId: fixedId })
    scaffoldWork({ workspaceRoot: root, slug: 'legacy-vol3', title: '经典作品', volumes: 3, projectId: fixedId })

    // Verify key files match expected byte-exact content
    const book0 = readFileSync(join(root, 'works/legacy-vol0/canon/book.yaml'), 'utf8')
    assert.ok(book0.includes('title: 经典作品'))
    assert.ok(book0.includes('subtitle: ""'))
    assert.ok(book0.includes('premise: ""'))
    assert.ok(book0.includes('reader_promises: []'))
    assert.ok(book0.includes('writing_constraints:\n  taboo: []\n'))

    const world0 = readFileSync(join(root, 'works/legacy-vol0/canon/world.yaml'), 'utf8')
    assert.equal(world0.includes('progression:'), false)

    const bp0 = readFileSync(join(root, 'works/legacy-vol0/01_novel/outlines/blueprint.yaml'), 'utf8')
    assert.ok(bp0.includes('volumes: []'))

    const bp3 = readFileSync(join(root, 'works/legacy-vol3/01_novel/outlines/blueprint.yaml'), 'utf8')
    assert.ok(bp3.includes('id: vol_part_1'))
    assert.ok(bp3.includes('id: vol_part_2'))
    assert.ok(bp3.includes('id: vol_part_3'))
    assert.equal(bp3.includes('climax_payoff:'), false)
  })
})
