// Tests for Setting Impact Ripple client fragment.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')

async function loadRippleScope() {
  const code = await readFile(resolve(REPO_ROOT, 'client/story/ripple.js'), 'utf8')
  return new Function(code + '\nreturn { buildRipple, searchEntities }')()
}

const { buildRipple, searchEntities } = await loadRippleScope()

function makeGraphFixture() {
  // Graph topology:
  // A - B, A - C (1-degree of A)
  // B - D, B - E (2-degree of A via B)
  // C - F (2-degree of A via C)
  // G is isolated
  return {
    entities: {
      node_a: { id: 'node_a', name: '角色A', type: 'character', importance: 'core', relatedForeshadowing: ['f1', 'f2'] },
      node_b: { id: 'node_b', name: '角色B', type: 'character', importance: 'supporting' },
      node_c: { id: 'node_c', name: '势力C', type: 'faction', importance: 'supporting' },
      node_d: { id: 'node_d', name: '地点D', type: 'location', importance: 'background' },
      node_e: { id: 'node_e', name: '角色E', type: 'character', importance: 'background' },
      node_f: { id: 'node_f', name: '角色F', type: 'character', importance: 'background' },
      node_g: { id: 'node_g', name: '角色G', type: 'character', importance: 'background' },
    },
    bible: {
      graph: {
        nodes: [],
        edges: [
          { id: 'e_ab', source: 'node_a', target: 'node_b', type: 'ally', label: '盟友' },
          { id: 'e_ac', source: 'node_a', target: 'node_c', type: 'member', label: '所属' },
          { id: 'e_bd', source: 'node_b', target: 'node_d', type: 'located', label: '驻扎' },
          { id: 'e_be', source: 'node_b', target: 'node_e', type: 'friend', label: '挚友' },
          { id: 'e_cf', source: 'node_c', target: 'node_f', type: 'subordinate', label: '下属' },
        ],
      },
      foreshadowing: [
        { id: 'f1', text: '伏笔一', status: 'open', priority: 'high' },
        { id: 'f2', text: '伏笔二', status: 'in_progress', priority: 'medium' },
      ],
    },
    threads: [
      { id: 'f1', text: '伏笔一', status: 'open', priority: 'high' },
      { id: 'f2', text: '伏笔二', status: 'in_progress', priority: 'medium' },
    ],
    chapters: [
      {
        ordinal: 1,
        path: 'works/test/001.md',
        stateDelta: {
          characters_active: ['角色A', '角色B'],
        },
      },
      {
        ordinal: 2,
        path: 'works/test/002.md',
        stateDelta: {
          characters_active: ['角色B'],
          entitySnapshots: {
            node_a: { hp: 100 },
          },
        },
      },
      {
        ordinal: 3,
        path: 'works/test/003.md',
        foreshadowingEvents: [
          { action: 'advance', text: '提及A', related_entity_ids: ['node_a'] },
        ],
      },
      {
        ordinal: 4,
        path: 'works/test/004.md',
        stateDelta: {
          characters_active: ['角色G'],
        },
      },
    ],
  }
}

test('1-degree vs 2-degree neighbour counts differ as expected on a graph', () => {
  const fixture = makeGraphFixture()

  // 1-degree of node_a: node_b, node_c
  const r1 = buildRipple(fixture, 'node_a', { depth: 1 })
  assert.equal(r1.depth, 1)
  assert.equal(r1.neighbors.length, 2)
  assert.equal(r1.summary.neighborCount, 2)
  assert.deepEqual(r1.neighbors.map((n) => n.id).sort(), ['node_b', 'node_c'])
  assert.ok(r1.neighbors.every((n) => n.degree === 1))

  // 2-degree of node_a: node_b, node_c (deg 1) + node_d, node_e, node_f (deg 2)
  const r2 = buildRipple(fixture, 'node_a', { depth: 2 })
  assert.equal(r2.depth, 2)
  assert.equal(r2.neighbors.length, 5)
  assert.equal(r2.summary.neighborCount, 5)

  const deg1 = r2.neighbors.filter((n) => n.degree === 1).map((n) => n.id).sort()
  const deg2 = r2.neighbors.filter((n) => n.degree === 2).map((n) => n.id).sort()
  assert.deepEqual(deg1, ['node_b', 'node_c'])
  assert.deepEqual(deg2, ['node_d', 'node_e', 'node_f'])

  // Depth clamping: depth 3 or 0 clamps to 1
  const rClamp3 = buildRipple(fixture, 'node_a', { depth: 3 })
  assert.equal(rClamp3.depth, 1)
  assert.equal(rClamp3.neighbors.length, 2)

  const rClamp0 = buildRipple(fixture, 'node_a', { depth: 0 })
  assert.equal(rClamp0.depth, 1)
})

test('chapters name-match characters_active, snapshot, and foreshadowing_event', () => {
  const fixture = makeGraphFixture()
  const r = buildRipple(fixture, 'node_a')

  assert.equal(r.chapters.length, 3)
  assert.equal(r.summary.chapterCount, 3)

  // Chapter 1: characters_active lists '角色A' (matched by name)
  assert.equal(r.chapters[0].ordinal, 1)
  assert.equal(r.chapters[0].path, 'works/test/001.md')
  assert.equal(r.chapters[0].reason, 'active')

  // Chapter 2: stateDelta.entitySnapshots has node_a
  assert.equal(r.chapters[1].ordinal, 2)
  assert.equal(r.chapters[1].path, 'works/test/002.md')
  assert.equal(r.chapters[1].reason, 'snapshot')

  // Chapter 3: foreshadowing event references node_a
  assert.equal(r.chapters[2].ordinal, 3)
  assert.equal(r.chapters[2].reason, 'foreshadowing_event')

  // Chapter 4 has only 角色G, so node_a does not appear in chapter 4
  assert.ok(!r.chapters.some((c) => c.ordinal === 4))

  // affectedNodeIds
  assert.deepEqual(r.affectedNodeIds.sort(), [
    'chapter:works/test/001.md',
    'chapter:works/test/002.md',
    'chapter:works/test/003.md',
  ])

  // threads
  assert.equal(r.threads.length, 2)
  assert.deepEqual(r.threads.map((t) => t.threadId).sort(), ['f1', 'f2'])
})

test('unknown entity returns the empty shape without throwing', () => {
  const fixture = makeGraphFixture()
  const r = buildRipple(fixture, 'non_existent_node_id')

  assert.equal(r.entity, null)
  assert.deepEqual(r.neighbors, [])
  assert.deepEqual(r.chapters, [])
  assert.deepEqual(r.threads, [])
  assert.deepEqual(r.affectedNodeIds, [])
  assert.deepEqual(r.summary, { neighborCount: 0, chapterCount: 0, threadCount: 0 })

  // Also handles null / undefined
  const rNull = buildRipple(null, null)
  assert.equal(rNull.entity, null)
  assert.deepEqual(rNull.summary, { neighborCount: 0, chapterCount: 0, threadCount: 0 })
})

test('searchEntities ranks by importance and limits output', () => {
  const fixture = makeGraphFixture()

  // Empty query returns highest importance up to limit
  const top2 = searchEntities(fixture, '', { limit: 2 })
  assert.equal(top2.length, 2)
  assert.equal(top2[0].id, 'node_a') // core importance
  assert.equal(top2[0].importance, 'core')
  assert.equal(top2[0].threadCount, 2)
  assert.ok(top2[1].importance === 'supporting')

  // Case-insensitive substring search by name
  const byName = searchEntities(fixture, '势力c')
  assert.equal(byName.length, 1)
  assert.equal(byName[0].id, 'node_c')
  assert.equal(byName[0].name, '势力C')

  // Case-insensitive substring search by id
  const byId = searchEntities(fixture, 'NODE_F')
  assert.equal(byId.length, 1)
  assert.equal(byId[0].id, 'node_f')
})

test('ripple fixture mirroring Work A distribution: 28 incident edges and 40 related伏笔', () => {
  // Mirroring node_lu_wanwan in Work A
  const edges = []
  for (let i = 1; i <= 28; i += 1) {
    edges.push({
      id: `edge_${i}`,
      source: 'node_lu_wanwan',
      target: `target_node_${i}`,
      type: 'rel',
      label: `关系${i}`,
    })
  }

  const relatedFs = []
  const threads = []
  for (let i = 1; i <= 40; i += 1) {
    const fid = `foreshadowing_${i}`
    relatedFs.push(fid)
    threads.push({
      id: fid,
      text: `伏笔内容 ${i}`,
      status: i <= 25 ? 'resolved' : 'open',
      priority: 'high',
    })
  }

  const entities = {
    node_lu_wanwan: {
      id: 'node_lu_wanwan',
      name: '示例甲',
      type: 'character',
      importance: 'core',
      relatedForeshadowing: relatedFs,
    },
  }
  for (let i = 1; i <= 28; i += 1) {
    entities[`target_node_${i}`] = {
      id: `target_node_${i}`,
      name: `关联人物${i}`,
      type: 'character',
    }
  }

  const index = {
    entities,
    bible: {
      graph: { edges },
      foreshadowing: threads,
    },
    threads,
    chapters: [],
  }

  const r = buildRipple(index, 'node_lu_wanwan', { depth: 1 })
  assert.equal(r.entity.name, '示例甲')
  assert.equal(r.summary.neighborCount, 28)
  assert.equal(r.neighbors.length, 28)
  assert.equal(r.summary.threadCount, 40)
  assert.equal(r.threads.length, 40)
})

test('buildRipple consumes V2 relations, story_events, and thread structure', () => {
  const v2Index = {
    entities: {
      char_demo_lead: {
        id: 'char_demo_lead',
        name: '示例甲',
        type: 'character',
        importance: 'core',
        appears_in: [1],
        related_foreshadowing: ['fs_arch_crash'],
      },
      char_demo_colleague: {
        id: 'char_demo_colleague',
        name: '示例丁',
        type: 'character',
        importance: 'supporting',
      },
    },
    relations: [
      { id: 'rel_1', from: 'char_demo_lead', to: 'char_demo_colleague', type: 'opposes', label: '对立' },
    ],
    threads: [
      { id: 'fs_arch_crash', title: '微服务雪崩', state: 'planted', priority: 'high', related_entity_ids: ['char_demo_lead'] },
    ],
    chapters: [
      {
        id: 'chapter_001',
        ordinal: 1,
        path: 'works/test/01_novel/chapters/chapter_001_test.md',
        story_events: {
          entities_active: ['char_demo_lead'],
          character_state_changes: {
            char_demo_lead: '决定抽身离职',
          },
          foreshadowing: [
            { thread_id: 'fs_arch_crash', action: 'plant' },
          ],
        },
      },
    ],
  }

  const r = buildRipple(v2Index, 'char_demo_lead', { depth: 1 })
  assert.equal(r.entity.name, '示例甲')
  assert.equal(r.neighbors.length, 1)
  assert.equal(r.neighbors[0].id, 'char_demo_colleague')
  assert.equal(r.chapters.length, 1)
  assert.equal(r.chapters[0].reason, 'active')
  assert.equal(r.threads.length, 1)
  assert.equal(r.threads[0].threadId, 'fs_arch_crash')
})
