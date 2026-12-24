/**
 * Canvas data-chain integration.
 *
 * names the chain the canvas depends on:
 *
 *   Chapter Frontmatter -> Host readProject / Catalog -> Client chapterAssetsFor
 *   -> layoutPipeline -> CanvasNode
 *
 * Every link has unit tests, but nothing walked the whole chain from a real work
 * on disk. That is exactly where the bugs worth catching live: the canvas model
 * and the Host disagreed twice during this work — once over the thread lifecycle
 * field name and once over whether a Canon card owns a file path — and both were
 * invisible to unit tests that fed hand-built records to each side.
 *
 * So this file scaffolds a real work, authors real Canon, reads it through the
 * real catalogue route, and drives the real canvas modules over that record.
 */

import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { CATALOG_PATH, mountCoreRoutes } from './support/core-routes.mjs'
import { scaffoldWork } from '../../../plugins/novel-workbench/runtime/core/src/story-scaffold.mjs'
import { PATHS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import { handleStorySave } from '../../../plugins/novel-workbench/runtime/core/src/story-save-route.mjs'

// ── the client canvas scope, loaded the way build.mjs concatenates it ────────

const REPO_ROOT = resolve(import.meta.dirname, '..')

async function loadCanvasScope() {
  const names = ['constants.js', 'canvas/geometry.js', 'canvas/layout.js', 'canvas/model.js']
  const sources = await Promise.all(
    names.map((name) => readFileSync(resolve(REPO_ROOT, 'client', name), 'utf8')),
  )
  // model.js calls nodeKindLabel from nodes.js, a React fragment this test
  // deliberately does not load.
  const stub = 'function nodeKindLabel(kind) { return String(kind) }\n'
  return new Function(
    stub + sources.join('\n') +
      '\nreturn { chapterAssetsFor, layoutPipeline }\n',
  )()
}

const C = await loadCanvasScope()

// ── test workspace ──────────────────────────────────────────────────────────

function responseCapture() {
  const chunks = []
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) { this.statusCode = status; this.headers = headers },
    write(chunk) { chunks.push(Buffer.from(chunk)) },
    end(chunk) {
      if (chunk) chunks.push(Buffer.from(chunk))
      this.body = Buffer.concat(chunks).toString('utf8')
      this.ended = true
    },
  }
}

/** Author the Canon a scaffolded work does not create on its own. */
function authorCanon(root, projectPath) {
  const abs = join(root, projectPath)
  const write = (relative, content) => {
    const full = join(abs, relative)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }

  write(PATHS.world, `schema: novel.world.v2
rules:
  - id: rule_dual_gate
    statement: 双界门仅示例甲血脉可感应开启
    category: physics_and_magic
    boundary: 双向物流需消耗灵力能量
  - id: rule_merit
    statement: 跨界物流按功德计价
    category: economy_and_rules
    boundary: 无法无限制倾倒重工业物资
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
name: 示例丙
role: supporting
`)
  write(`${PATHS.entitiesDir}/faction_wan.yaml`, `schema: novel.entity.faction.v2
id: faction_wan
type: faction
name: 示例商会
tier: major
description: 自治工商业联盟
goals: [打通双界供应链]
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
  write(`${PATHS.entitiesDir}/loc_valley.yaml`, `schema: novel.entity.location.v2
id: loc_valley
type: location
name: 无忧谷
world_scope: ancient
description: 双界门另一侧的荒原
environment: 长明商市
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
  - id: rel_lu_hq
    from: char_lu
    to: loc_hq
    type: base_at
`)
  write(`${PATHS.foreshadowingDir}/fs_crash.yaml`, `schema: novel.foreshadowing.v2
id: fs_crash
title: 错误配置导致系统崩溃
description: 示例丙强推的配置将引发生产事故
priority: high
related_entity_ids: [char_lu, char_jiang]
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
  return abs
}

/**
 * Author one chapter through the real save route.
 *
 * Going through the save route rather than writing the file directly is the point:
 * the Host composes the document and computes `word_count` itself,
 * so the value the canvas later displays is the one production would produce
 * rather than one this test guessed.
 */
async function authorChapter(root, projectPath, { title, ordinal, volumeId, body, events, summary, status }) {
  const id = `chapter_${String(ordinal).padStart(3, '0')}`
  const relative = `${PATHS.chaptersDir}/${id}_${title}.md`
  const frontmatterData = {
    schema: 'novel.chapter.v2',
    id,
    ordinal,
    volume_id: volumeId,
    title,
    // Deliberately wrong: the Host must overwrite this with the real count.
    word_count: 0,
    summary,
    summary_status: status,
    follow_goal: '',
    story_events: {
      entities_active: events.entities_active || [],
      locations_active: events.locations_active || [],
      state_changes: events.state_changes || [],
      character_state_changes: {},
      relationship_changes: [],
      domain_state: {},
      resources_changed: [],
      open_threads: [],
      continuity_updates: [],
      foreshadowing: events.foreshadowing || [],
      plot_notes: [],
      context: '',
    },
  }
  const files = [{ path: `${projectPath}/${relative}`, kind: 'chapter', frontmatterData, body }]
  const resolveProjectPath = (value) => {
    assert.equal(value, projectPath)
    return { normalized: projectPath, absolute: join(root, projectPath) }
  }

  const preview = await handleStorySave({ input: { project_path: projectPath, files }, workspaceRoot: root, resolveProjectPath })
  assert.equal(preview.status, 200, JSON.stringify(preview.body))
  const applied = await handleStorySave({
    input: { project_path: projectPath, files, confirm_token: preview.body.confirm_token },
    workspaceRoot: root,
    resolveProjectPath,
  })
  assert.equal(applied.body.status, 'written', JSON.stringify(applied.body))
  return { id, relative, path: `${projectPath}/${relative}` }
}

/**
 * Run a body against a fresh workspace with the real routes mounted.
 * @param {(context: object) => Promise<unknown>} run - the body.
 */
async function withWorkspace(run) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-chain-'))
  const previousRoot = process.env.NOVEL_WORKBENCH_ROOT
  const previousHome = process.env.NOVEL_WORKBENCH_HOME
  process.env.NOVEL_WORKBENCH_ROOT = root
  process.env.NOVEL_WORKBENCH_HOME = join(root, 'novel-workbench-home')
  try {
    const routes = mountCoreRoutes()
    const catalog = async () => {
      const res = responseCapture()
      await routes.get(CATALOG_PATH)({ method: 'GET', url: CATALOG_PATH, headers: {} }, res)
      assert.equal(res.statusCode, 200, res.body)
      return JSON.parse(res.body)
    }
    return await run({ root, catalog })
  } finally {
    if (previousRoot === undefined) delete process.env.NOVEL_WORKBENCH_ROOT
    else process.env.NOVEL_WORKBENCH_ROOT = previousRoot
    if (previousHome === undefined) delete process.env.NOVEL_WORKBENCH_HOME
    else process.env.NOVEL_WORKBENCH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
}

/** Scaffold a two-volume work and author both chapters and its Canon. */
async function buildWork(root) {
  const projectPath = 'works/chain'
  scaffoldWork({ workspaceRoot: root, slug: 'chain', title: '链路验证作品', volumes: 2 })

  await authorChapter(root, projectPath, {
    title: '高楼新令',
    ordinal: 1,
    volumeId: 'vol_part_1',
    body: '示例甲走进示例科技总部，把工牌放在桌上。示例丙宣布自己出任技术总监，会议室里没有人反对。',
    summary: '示例甲完成系统交接后拒绝继续背锅，决定从示例科技抽身，并保留全部证据链以备日后维权之用。',
    status: 'reviewed',
    events: {
      entities_active: ['char_lu', 'char_jiang'],
      locations_active: ['loc_hq'],
      state_changes: [
        { id: 'state_jiang_took_cto', text: '示例丙被宣布为新任技术总监' },
        { id: 'state_lu_refused', text: '示例甲拒绝无责任背锅' },
      ],
      foreshadowing: [{ thread_id: 'fs_crash', action: 'plant', description: '示例丙强推错误配置' }],
    },
  })
  await authorChapter(root, projectPath, {
    title: '双界门',
    ordinal: 2,
    volumeId: 'vol_part_2',
    body: '示例甲辞职回乡，在后山发现一道光门，门后是荒原与长明商市。',
    summary: '示例甲辞职回乡后发现双界门，验证跨界规则，并在无忧谷建立临时营地以安置家人。',
    status: 'generated',
    events: {
      entities_active: ['char_lu'],
      locations_active: ['loc_valley'],
      state_changes: [{ id: 'state_lu_found_gate', text: '示例甲发现双界门' }],
      foreshadowing: [
        { thread_id: 'fs_crash', action: 'resolve', description: '生产事故爆发' },
      ],
    },
  })
  authorCanon(root, projectPath)
  return projectPath
}

// ── the chain ───────────────────────────────────────────────────────────────

test('a real work reaches the canvas with its frontmatter values intact', async () => {
  await withWorkspace(async ({ root, catalog }) => {
    const projectPath = await buildWork(root)
    const data = await catalog()
    const record = data.projects.find((entry) => entry.path === projectPath)
    assert.ok(record, 'the catalogue lists the scaffolded work')

    // The chain's second link: the Host record carries what the Frontmatter said.
    assert.equal(record.title, '链路验证作品', 'the title comes from canon/book.yaml')
    assert.deepEqual(record.chapters.map((c) => c.id), ['chapter_001', 'chapter_002'])
    assert.deepEqual(record.chapters.map((c) => c.volume_id), ['vol_part_1', 'vol_part_2'])
    assert.equal(record.chapters[0].summary_status, 'reviewed')
    assert.equal(record.chapters[1].summary_status, 'generated')
    assert.ok(record.chapters[0].word_count > 0, 'the Host computed a real word count')
    assert.equal(record.volumes.length, 2, 'the blueprint volumes travel with the record')

    // The chain's third and fourth links: the model and the layout.
    const layout = C.layoutPipeline({ chapters: C.chapterAssetsFor(record), volumes: record.volumes, blueprint: record.blueprint })
    const chapters = layout.nodes.filter((node) => node.kind === 'chapter' && !node.meta?.isAddSlot)
    assert.equal(chapters.length, 2)

    const first = chapters.find((node) => node.id === 'chapter_001')
    assert.ok(first, 'the chapter node keeps its semantic id')
    assert.equal(first.meta.ordinal, 1)
    assert.equal(first.meta.volume_id, 'vol_part_1')
    assert.equal(first.meta.summary_status, 'reviewed', 'the review state reaches the card')
    assert.match(first.meta.summary, /拒绝继续背锅/, 'the summary reaches the card')
    assert.equal(first.meta.words, record.chapters[0].word_count, 'the card shows the real word count')
    assert.match(first.meta.path, /chapter_001_高楼新令\.md$/)
  })
})

test('the canvas renders the blueprint volumes, not a fixed chapter count', async () => {
  await withWorkspace(async ({ root, catalog }) => {
    const projectPath = await buildWork(root)
    const data = await catalog()
    const record = data.projects.find((entry) => entry.path === projectPath)

    const layout = C.layoutPipeline({ chapters: C.chapterAssetsFor(record), volumes: record.volumes, blueprint: record.blueprint })
    const volumeGroups = layout.groups.filter((group) => group.kind === 'volume')
    assert.equal(volumeGroups.length, 2, 'one column per blueprint volume')
    assert.deepEqual(
      volumeGroups.map((group) => group.volume_id).sort(),
      ['vol_part_1', 'vol_part_2'],
    )
    // Each volume owns exactly the chapter its Frontmatter assigned to it.
    for (const group of volumeGroups) {
      const owned = layout.nodes.filter(
        (node) => node.kind === 'chapter' && !node.meta?.isAddSlot && node.meta.volume_id === group.volume_id,
      )
      assert.equal(owned.length, 1, `${group.volume_id} owns exactly its own chapter`)
    }
  })
})

test('a chapter in a planned volume stays visible', async () => {
  await withWorkspace(async ({ root, catalog }) => {
    // The scaffold marks volume 2 `planned`, and this work puts a real chapter in
    // it. It renders an outline-only volume as a collapsed card with a
    // chapter count of 0 — correct for a volume with no chapters, but applying it
    // unconditionally hid a real chapter from the canvas while the card claimed
    // "0 章". The chapter must be placed, and the card must report what it holds.
    const projectPath = await buildWork(root)
    const data = await catalog()
    const record = data.projects.find((entry) => entry.path === projectPath)
    const planned = record.volumes.find((volume) => volume.status === 'planned')
    assert.ok(planned, 'the fixture must actually contain a planned volume')

    const layout = C.layoutPipeline({ chapters: C.chapterAssetsFor(record), volumes: record.volumes, blueprint: record.blueprint })
    const placed = layout.nodes.filter(
      (node) => node.kind === 'chapter' && !node.meta?.isAddSlot && node.meta.volume_id === planned.id,
    )
    assert.equal(placed.length, 1, 'the chapter assigned to a planned volume is placed on the canvas')

    // The volume declares its planned state without under-reporting its contents.
    const group = layout.groups.find((entry) => entry.volume_id === planned.id)
    assert.ok(group, 'the volume with chapters renders as a column')
    assert.equal(group.chapterCount, 1, 'the column reports its real chapter count')
    assert.equal(group.planned, true, 'and still declares itself pre-planned')
  })
})

test('the catalogue carries ledger-derived lifecycle state', async () => {
  await withWorkspace(async ({ root, catalog }) => {
    // The thread lifecycle state lives only in the Ledger projection. Building the
    // injected summary without one left every thread reading `unplanted` and every
    // closure rate at 0, so a finished book looked untouched.
    const projectPath = await buildWork(root)
    const data = await catalog()
    const record = data.projects.find((entry) => entry.path === projectPath)
    const summary = record.bible_summary

    const byId = new Map(summary.foreshadowing.map((row) => [row.id, row]))
    assert.equal(byId.get('fs_crash').state, 'resolved', 'a resolved thread reports resolved')
    assert.equal(byId.get('fs_crash').introducedChapter, 'chapter_001', 'with its planted chapter')
    assert.equal(byId.get('fs_seed').state, 'unplanted', 'a declared-but-unplanted thread stays unplanted')
    assert.equal(summary.counts.resolved, 1)
    assert.equal(summary.counts.foreshadowing, 2)

    // The canvas draws no settings card any more, so the summary is rendered by the
    // 设定 stage. What the canvas must not do is disagree with it: a canvas built from
    // this record lays out the book's own assets and nothing else.
    const layout = C.layoutPipeline({ chapters: C.chapterAssetsFor(record), volumes: record.volumes, blueprint: record.blueprint })
    assert.deepEqual(
      layout.nodes.filter((node) => node.kind === 'canon'),
      [],
      'no settings card is drawn on the canvas',
    )
    assert.equal(
      layout.nodes.filter((node) => node.kind === 'chapter' && !node.meta?.isAddSlot).length,
      2,
      'and the book\u2019s own chapters are still laid out',
    )
  })
})

test('the settings counts are derived from the real assets', async () => {
  await withWorkspace(async ({ root, catalog }) => {
    const projectPath = await buildWork(root)
    const data = await catalog()
    const record = data.projects.find((entry) => entry.path === projectPath)
    const summary = record.bible_summary

    // 2 world rules, 1 protagonist, 1 supporting, 1 faction, 2 locations,
    // 2 threads with 1 resolved => 50% closure. These are the Host's own tally and
    // what the 设定 stage renders, so a count that drifts here is a count the author
    // reads wrong. This used to be asserted through the five canvas cards; the cards
    // are gone, so the tally itself is the subject.
    assert.equal(summary.counts.worldRules, 2)
    assert.equal(summary.counts.characters, 2)
    assert.equal(summary.counts.factions, 1)
    assert.equal(summary.counts.locations, 2)
    assert.equal(summary.counts.items, 0)
    assert.equal(summary.counts.techniques, 0)
    assert.equal(summary.counts.foreshadowing, 2)
    assert.equal(summary.counts.resolved, 1)

    // The rows behind those counts are the records themselves, not a second scan.
    const roles = summary.entities.filter((e) => e.type === 'character').map((e) => e.role)
    assert.deepEqual(roles.sort(), ['protagonist', 'supporting'])
    const kinds = summary.entities.filter((e) => e.type !== 'character').map((e) => e.type)
    assert.deepEqual(kinds.sort(), ['faction', 'location', 'location'])
  })
})

test('a lone chapter produces no edges and no volume when the work is Flat', async () => {
  await withWorkspace(async ({ root, catalog }) => {
    scaffoldWork({ workspaceRoot: root, slug: 'flat', title: '扁平链路' })
    await authorChapter(root, 'works/flat', {
      title: '序章',
      ordinal: 1,
      volumeId: null,
      body: '示例甲在交接日拒绝继续背锅，带着证据离开。',
      summary: '示例甲在交接日拒绝继续背锅并保留证据。',
      status: 'empty',
      events: {},
    })
    const data = await catalog()
    const record = data.projects.find((entry) => entry.path === 'works/flat')
    assert.ok(record)
    assert.deepEqual(record.volumes, [], 'Flat mode declares no volumes')

    const layout = C.layoutPipeline({ chapters: C.chapterAssetsFor(record), volumes: record.volumes, blueprint: record.blueprint })
    assert.equal(layout.groups.filter((group) => group.kind === 'volume').length, 0, 'no volume container is drawn')
    const chapters = layout.nodes.filter((node) => node.kind === 'chapter' && !node.meta?.isAddSlot)
    assert.equal(chapters.length, 1, 'the one chapter is present')
    assert.equal(chapters[0].meta.volume_id, null)
    assert.equal(chapters[0].meta.summary_status, 'empty', 'the seed chapter is in the empty state')
  })
})

test('09-canvas-flat-and-chapter-ops.html: the layout reports whether the ordinals have a hole', async () => {
  await withWorkspace(async ({ root, catalog }) => {
    // The canvas footer states 章节序号 连续 / 有空洞, which is the condition 修复序号空洞
    // exists to restore. The answer must come from the same ordinals the cards were built
    // from, so the strip can never disagree with what is on screen.
    const projectPath = await buildWork(root)
    const data = await catalog()
    const record = data.projects.find((entry) => entry.path === projectPath)

    const contiguous = C.layoutPipeline({ chapters: C.chapterAssetsFor(record) })
    assert.equal(contiguous.ordinalGap, false, 'ordinals 1..N report no hole')

    // Drop the middle chapter: the remaining ordinals are 1 and 3, so there is a hole.
    const holed = {
      ...record,
      chapters: record.chapters.filter((chapter) => chapter.ordinal !== 1),
    }
    const gapped = C.layoutPipeline({ chapters: C.chapterAssetsFor(holed) })
    assert.equal(gapped.ordinalGap, true, 'a missing ordinal is reported as a hole')
  })
})

test('the staging column separates unassigned chapters from a broken volume id', async () => {
  await withWorkspace(async ({ root, catalog }) => {
    // 06-canvas-volume-states.html draws two different faults apart: a chapter with no
    // volume yet (待整理) and a chapter naming a volume id the blueprint does not declare.
    // Only the second one is something the writer must fix, and the Ledger already counts
    // it separately (story-ledger.mjs unknown_volume_chapters). Collapsing both into one
    // container left the canvas unable to say which of the two it was holding.
    const projectPath = await buildWork(root)
    const data = await catalog()
    const record = data.projects.find((entry) => entry.path === projectPath)

    // No fault yet: the scaffold's chapters both name declared volumes.
    const clean = C.layoutPipeline({ chapters: C.chapterAssetsFor(record), volumes: record.volumes })
    const cleanStaging = clean.groups.find((group) => group.id === 'vol_overflow')
    assert.equal(cleanStaging, undefined, 'a work with no stray chapters draws no staging column')

    // Now point one chapter at a volume the blueprint never declares.
    const broken = {
      ...record,
      chapters: record.chapters.map((chapter, index) =>
        index === 0 ? { ...chapter, volume_id: 'vol_deleted_volume' } : chapter),
    }
    const layout = C.layoutPipeline({ chapters: C.chapterAssetsFor(broken), volumes: broken.volumes })
    const staging = layout.groups.find((group) => group.id === 'vol_overflow')
    assert.ok(staging, 'a chapter the volumes cannot claim opens the staging column')
    assert.equal(staging.chapterCount, 1, 'the staging column holds exactly the stray chapter')
    assert.match(staging.alert, /不存在的卷 id/, 'the broken reference is named as the fault')

    // A chapter with NO volume is the ordinary 待整理 case and must not raise the alarm.
    const unassigned = {
      ...record,
      chapters: record.chapters.map((chapter, index) =>
        index === 0 ? { ...chapter, volume_id: null } : chapter),
    }
    const plain = C.layoutPipeline({ chapters: C.chapterAssetsFor(unassigned), volumes: unassigned.volumes })
    const plainStaging = plain.groups.find((group) => group.id === 'vol_overflow')
    assert.ok(plainStaging, 'an unassigned chapter still gets a staging column')
    assert.equal(plainStaging.alert, null, 'but it raises no alert')
  })
})

test('a warm catalogue request re-reads no chapter', async () => {
  await withWorkspace(async ({ root, catalog }) => {
    const projectPath = await buildWork(root)
    const first = await catalog()
    assert.ok(first.projects.find((entry) => entry.path === projectPath))

    // Make every chapter unreadable. A catalogue cached on the fingerprint must
    // answer identically without opening a file ("Catalog 稳定期内一次请求
    // 不打开任何章节正文文件"). An uncached one would fail to read them and lose the
    // chapters, so the assertion below distinguishes the two directly.
    const dir = join(root, projectPath, PATHS.chaptersDir)
    const names = readdirSync(dir)
    assert.ok(names.length > 0)
    for (const name of names) chmodSync(join(dir, name), 0o000)
    try {
      const second = await catalog()
      const record = second.projects.find((entry) => entry.path === projectPath)
      assert.equal(
        record.chapters.length,
        first.projects.find((entry) => entry.path === projectPath).chapters.length,
        'a warm request must not re-read chapter files',
      )
    } finally {
      for (const name of names) chmodSync(join(dir, name), 0o644)
    }
  })
})

test('a real content edit still invalidates the cached catalogue', async () => {
  await withWorkspace(async ({ root, catalog }) => {
    // The cache must be a performance measure, never a correctness one.
    const projectPath = await buildWork(root)
    const before = await catalog()
    const record = before.projects.find((entry) => entry.path === projectPath)
    const chapterPath = join(root, projectPath, PATHS.chaptersDir, 'chapter_001_高楼新令.md')

    // The save route already wrote a real `word_count`, so the edit is applied to
    // the value actually present rather than to a guessed one.
    const original = readFileSync(chapterPath, 'utf8')
    const editedWordCount = original.replace(/^word_count: \d+$/m, 'word_count: 4242')
    assert.notEqual(editedWordCount, original, 'the fixture must carry a word_count line to edit')
    writeFileSync(
      chapterPath,
      editedWordCount.replace('title: 高楼新令', 'title: 改名后的章节'),
      'utf8',
    )
    const after = await catalog()
    const updated = after.projects.find((entry) => entry.path === projectPath).chapters.find((c) => c.id === 'chapter_001')
    assert.equal(updated.title, '改名后的章节', 'an external edit must reach the catalogue')
    assert.equal(updated.word_count, 4242)
    assert.notEqual(record.chapters.find((c) => c.id === 'chapter_001').title, updated.title)
  })
})

test('a chapter that cannot be read is reported, never silently dropped', async () => {
  await withWorkspace(async ({ root, catalog }) => {
    // Dropping it made the chapter vanish from the catalogue and the canvas with
    // no explanation the author could act on. The reason matters: a file that
    // exists but is unreadable is a different situation from one that is gone.
    const projectPath = await buildWork(root)
    const dir = join(root, projectPath, PATHS.chaptersDir)
    const names = readdirSync(dir)
    for (const name of names) chmodSync(join(dir, name), 0o000)
    try {
      const data = await catalog()
      const record = data.projects.find((entry) => entry.path === projectPath)
      const errors = (record.issues || []).filter((issue) => issue.severity === 'error')
      assert.ok(
        errors.some((issue) => issue.code === 'chapter_unreadable'),
        `an unreadable chapter must be reported, saw: ${JSON.stringify(errors.map((e) => e.code))}`,
      )
      assert.match(
        errors.find((issue) => issue.code === 'chapter_unreadable').message,
        /EACCES|permission|无法读取/,
        'the report names the real reason',
      )
    } finally {
      for (const name of names) chmodSync(join(dir, name), 0o644)
    }
  })
})

test('the canvas model is driven by the project it was handed, not by re-reading files', async () => {
  await withWorkspace(async ({ root, catalog }) => {
    const projectPath = await buildWork(root)
    const data = await catalog()
    const record = data.projects.find((entry) => entry.path === projectPath)
    assert.ok(record.bible_summary, 'the Host injects the summary with the record')

    // The canvas draws the book's own assets, so replacing the injected settings
    // summary must not move a single node: the settings are the 设定 stage's subject.
    const replaced = {
      ...record,
      bible_summary: {
        ...record.bible_summary,
        counts: { ...record.bible_summary.counts, worldRules: 17, characters: 9, factions: 4, locations: 6 },
      },
    }
    const before = C.layoutPipeline({ chapters: C.chapterAssetsFor(record) })
    const after = C.layoutPipeline({ chapters: C.chapterAssetsFor(replaced) })
    assert.deepEqual(
      after.nodes.map((node) => node.id + '@' + node.x + ',' + node.y),
      before.nodes.map((node) => node.id + '@' + node.x + ',' + node.y),
      'the canvas is the same with and without an injected settings summary',
    )

    // And it is driven by the record, not by a second read of the disk: removing the
    // chapters from the record empties the canvas even though they exist on disk.
    const stripped = C.layoutPipeline({ chapters: C.chapterAssetsFor({ ...record, chapters: [], chapter_count: 0 }) })
    assert.equal(
      stripped.nodes.filter((node) => node.kind === 'chapter').length,
      0,
      'the model reads the record it was handed, never the disk',
    )
  })
})
