/**
 * V2 save preparation tests.
 *
 * These are the invariants the Client cannot be trusted with: it submits JSON and
 * the Host decides what the file becomes.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { SCHEMA_IDS, SPECS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import { scaffoldWork } from '../../../plugins/novel-workbench/runtime/core/src/story-scaffold.mjs'
import {
  SAVE_KIND,
  prepareChapterSave,
  prepareEventSave,
  prepareSaveBatch,
  prepareSceneSave,
  prepareYamlSave,
  yamlSpecForPath,
} from '../../../plugins/novel-workbench/runtime/core/src/story-save.mjs'
import { countTextWords } from '../../../plugins/novel-workbench/runtime/core/src/word-count.mjs'
import { parseDocumentFrontmatter, parseYaml, splitFrontmatter } from '../../../plugins/novel-workbench/runtime/core/src/story-yaml.mjs'

const CHAPTER_META = {
  schema: SCHEMA_IDS.chapter,
  id: 'chapter_001',
  ordinal: 1,
  volume_id: null,
  title: '序章',
  word_count: 0,
  summary: '',
  summary_status: 'empty',
  follow_goal: '',
  story_events: {},
}

const CHAPTER_FILE = [
  '---',
  '# 顶部注释',
  'schema: novel.chapter.v2',
  'id: chapter_001',
  'ordinal: 1',
  'volume_id: null',
  'title: 序章',
  'word_count: 0',
  'summary: ""',
  'summary_status: empty',
  'follow_goal: ""',
  'story_events: {}',
  '---',
  '',
  '# 序章',
  '',
  '旧正文。',
  '',
].join('\n')

test('yamlSpecForPath maps each canon path to its Spec, including per-record files', () => {
  assert.equal(yamlSpecForPath('works/w/canon/book.yaml'), 'book')
  assert.equal(yamlSpecForPath('works/w/canon/world.yaml'), 'world')
  assert.equal(yamlSpecForPath('works/w/canon/relations.yaml'), 'relations')
  assert.equal(yamlSpecForPath('works/w/01_novel/outlines/blueprint.yaml'), 'blueprint')
  assert.equal(yamlSpecForPath('works/w/canon/entities/char_lu.yaml'), 'character')
  assert.equal(yamlSpecForPath('works/w/canon/entities/faction_wan.yaml'), 'faction')
  assert.equal(yamlSpecForPath('works/w/canon/entities/loc_hq.yaml'), 'location')
  assert.equal(yamlSpecForPath('works/w/canon/foreshadowing/fs_a.yaml'), 'foreshadowing')
  // project.yaml is a registered Spec and must be reachable by path, or a
  // save would bypass its closed field set entirely.
  assert.equal(yamlSpecForPath('works/w/project.yaml'), 'project')
  // The match is anchored to the work root (`works/<slug>/project.yaml`), because
  // a bare `endsWith('project.yaml')` would claim unrelated files.
  assert.equal(yamlSpecForPath('works/w/nested/project.yaml'), null, 'only the work root, not a nested file')
  assert.equal(yamlSpecForPath('works/w/my_project.yaml'), null, 'a different file name')
  assert.equal(yamlSpecForPath('works/w/project.yaml.bak'), null, 'a backup is not the Spec')
  // Not a Spec'd file: the save must not invent a Spec to validate against.
  assert.equal(yamlSpecForPath('works/w/03_production/voices/bindings.yaml'), null)
  assert.equal(yamlSpecForPath('works/w/canon/notes.md'), null)
  // `yml` is the same document as `yaml`, and the Host lists both
  // extensions in the catalogue, so it must resolve both to the same Spec. A `.yml`
  // that resolved to null would reach the save with `specName === null` and skip
  // every Spec check.
  assert.equal(yamlSpecForPath('works/w/canon/book.yml'), 'book')
  assert.equal(yamlSpecForPath('works/w/canon/world.yml'), 'world')
  assert.equal(yamlSpecForPath('works/w/canon/relations.yml'), 'relations')
  assert.equal(yamlSpecForPath('works/w/01_novel/outlines/blueprint.yml'), 'blueprint')
  assert.equal(yamlSpecForPath('works/w/canon/entities/char_lu.yml'), 'character')
  assert.equal(yamlSpecForPath('works/w/project.yml'), 'project', 'the work-root anchor covers both extensions')
})

test('the Host recomputes word_count and discards the submitted value', () => {
  const body = '示例甲 走进 office。\n'
  const result = prepareChapterSave({
    path: 'works/w/01_novel/chapters/chapter_001_序章.md',
    // A Client that submits a wrong (or flattering) count must be ignored.
    frontmatterData: { ...CHAPTER_META, word_count: 99999 },
    body,
    baseVersion: null,
    existingContent: CHAPTER_FILE,
    existingVersion: 'v1',
  })

  assert.equal(result.ok, true)
  assert.equal(result.word_count, countTextWords(body))
  assert.notEqual(result.word_count, 99999)
  const written = parseDocumentFrontmatter(result.write.content)
  assert.equal(written.frontmatter.word_count, countTextWords(body))
})

test('a save that would change the chapter id is refused', () => {
  const result = prepareChapterSave({
    path: 'works/w/01_novel/chapters/chapter_001_序章.md',
    frontmatterData: { ...CHAPTER_META, id: 'chapter_002' },
    body: '正文',
    baseVersion: 'v1',
    existingContent: CHAPTER_FILE,
    existingVersion: 'v1',
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'chapter_id_immutable')
  // Nothing is produced for the caller to write.
  assert.equal(result.write, undefined)
})

test('the body survives a chapter save byte for byte, and comments survive too', () => {
  const body = '## 场景\n\n示例甲  走进 **office**。\n\n\n尾注。\n'
  const result = prepareChapterSave({
    path: 'works/w/01_novel/chapters/chapter_001_序章.md',
    frontmatterData: { ...CHAPTER_META, summary: '一句摘要', summary_status: 'generated' },
    body,
    baseVersion: 'v1',
    existingContent: CHAPTER_FILE,
    existingVersion: 'v1',
  })

  assert.equal(result.ok, true)
  const rewritten = splitFrontmatter(result.write.content)
  assert.equal(rewritten.body, body, 'prose must be byte-exact')
  assert.match(result.write.content, /# 顶部注释/, 'the comment survives the save')
  // The frontmatter did change, so this is not a vacuous pass.
  assert.match(result.write.content, /summary_status: generated/)
})

test('a save over unparseable frontmatter is blocked, not applied', () => {
  const broken = ['---', 'id: chapter_001', '  bogus: [', '---', 'body', ''].join('\n')
  const result = prepareChapterSave({
    path: 'works/w/01_novel/chapters/chapter_001_序章.md',
    frontmatterData: CHAPTER_META,
    body: '正文',
    baseVersion: 'v1',
    existingContent: broken,
    existingVersion: 'v1',
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'yaml_parse_error')
  assert.equal(result.write, undefined)
  assert.ok(result.errors.length > 0)
})

test('a chapter save that fails Spec validation is refused with the field named', () => {
  const result = prepareChapterSave({
    path: 'works/w/01_novel/chapters/chapter_001_序章.md',
    frontmatterData: { ...CHAPTER_META, summary_status: 'approved' },
    body: '正文',
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'schema_invalid')
  assert.match(result.message, /summary_status|封闭词表/)
})

test('a legacy state_delta cannot be saved back into a chapter', () => {
  const result = prepareChapterSave({
    path: 'works/w/01_novel/chapters/chapter_001_序章.md',
    frontmatterData: { ...CHAPTER_META, state_delta: { open_threads: ['线索'] } },
    body: '正文',
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'schema_invalid')
})

test('creating a brand-new chapter needs no baseVersion', () => {
  const result = prepareChapterSave({
    path: 'works/w/01_novel/chapters/chapter_002_新章.md',
    frontmatterData: { ...CHAPTER_META, id: 'chapter_002', ordinal: 2, title: '新章' },
    body: '\n# 新章\n\n',
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(result.ok, true)
  assert.equal(result.write.baseVersion, null, 'a create carries no version to compare')
  assert.equal(parseDocumentFrontmatter(result.write.content).frontmatter.id, 'chapter_002')
})

test('a screenplay scene saves through the same Frontmatter-plus-body path', () => {
  // a scene is Frontmatter plus prose, so the Host
  // composes it. Without this kind a scene editor would have to write YAML itself,
  // which the Client may not do.
  const result = prepareSceneSave({
    path: 'works/w/02_screenplay/episodes/ep_001/scenes/scene_ep01_001.md',
    frontmatterData: {
      schema: SCHEMA_IDS.scene,
      id: 'scene_ep01_001',
      episode_id: 'episode_001',
      ordinal: 1,
      title: '工牌落桌',
      adapted_from: [{ chapter_id: 'chapter_001', role: 'primary', coverage: 'partial' }],
    },
    body: '\n场次正文。\n',
    baseVersion: null,
    existingContent: null,
  })

  assert.equal(result.ok, true, JSON.stringify(result.errors ?? result.message))
  const parsed = parseDocumentFrontmatter(result.write.content)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.frontmatter.id, 'scene_ep01_001')
  assert.deepEqual(parsed.frontmatter.adapted_from, [
    { chapter_id: 'chapter_001', role: 'primary', coverage: 'partial' },
  ])
  assert.equal(parsed.body, '\n场次正文。\n', 'the scene body is byte-exact')
  // A scene carries no chapter fields, so none are invented.
  assert.equal('word_count' in parsed.frontmatter, false)
  assert.equal('story_events' in parsed.frontmatter, false)
})

test('a scene save validates against the Scene Spec, not the Chapter Spec', () => {
  // A chapter field on a scene is an unregistered key, which is an error — this is
  // what stops the two Specs from silently accepting each other's fields.
  const withChapterField = prepareSceneSave({
    path: 'works/w/02_screenplay/episodes/ep_001/scenes/scene_ep01_001.md',
    frontmatterData: {
      schema: SCHEMA_IDS.scene,
      id: 'scene_ep01_001',
      episode_id: 'episode_001',
      ordinal: 1,
      title: '工牌落桌',
      story_events: {},
    },
    body: '正文',
    existingContent: null,
  })
  assert.equal(withChapterField.ok, false)
  assert.equal(withChapterField.code, 'schema_invalid')

  // An out-of-vocabulary coverage value is rejected too.
  const badCoverage = prepareSceneSave({
    path: 'works/w/02_screenplay/episodes/ep_001/scenes/scene_ep01_001.md',
    frontmatterData: {
      schema: SCHEMA_IDS.scene,
      id: 'scene_ep01_001',
      episode_id: 'episode_001',
      ordinal: 1,
      title: '工牌落桌',
      adapted_from: [{ chapter_id: 'chapter_001', coverage: 'mostly' }],
    },
    body: '正文',
    existingContent: null,
  })
  assert.equal(badCoverage.ok, false)
})

test('a scene save keeps an immutable id, with a code naming the Spec', () => {
  const existing = [
    '---',
    'schema: novel.screenplay-scene.v2',
    'id: scene_ep01_001',
    'episode_id: episode_001',
    'ordinal: 1',
    'title: 工牌落桌',
    '---',
    '',
    '正文。',
    '',
  ].join('\n')
  const result = prepareSceneSave({
    path: 'works/w/02_screenplay/episodes/ep_001/scenes/scene_ep01_001.md',
    frontmatterData: {
      schema: SCHEMA_IDS.scene,
      id: 'scene_ep01_002',
      episode_id: 'episode_001',
      ordinal: 1,
      title: '工牌落桌',
    },
    body: '正文',
    baseVersion: 'v1',
    existingContent: existing,
    existingVersion: 'v1',
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'scene_id_immutable')
})

test('an event save recomputes word_count and lets the outline snapshot be re-linked', () => {
  const path = 'works/w/01_novel/events/unit_v01_u01/003.md'
  const meta = {
    schema: SCHEMA_IDS.event,
    unit_id: 'unit_v01_u01',
    ordinal: 3,
    outline_text: '他在雨里站了很久。',
    word_count: 0,
  }
  const created = prepareEventSave({ path, frontmatterData: meta, body: '雨没有停。', existingContent: null })
  assert.equal(created.ok, true, JSON.stringify(created))
  // The Host owns the count: the submitted 0 is discarded.
  assert.equal(created.word_count, countTextWords('雨没有停。'))
  assert.match(created.write.content, /outline_text: 他在雨里站了很久。/)
  // A new event file has no base version to compare against.
  assert.equal(created.write.baseVersion, null)

  // Re-linking is the one edit the snapshot exists to allow: the author rewrote the
  // outline sentence, and this is how the file follows it. Refusing it would make
  // 待重新挂接 unfixable.
  const relinked = prepareEventSave({
    path,
    frontmatterData: { ...meta, outline_text: '他在雨里站到天亮。' },
    body: '雨没有停。',
    existingContent: created.write.content,
    existingVersion: 'v1',
  })
  assert.equal(relinked.ok, true, JSON.stringify(relinked))
  assert.match(relinked.write.content, /outline_text: 他在雨里站到天亮。/)
})

test('an event save refuses a path that disagrees with its own unit and ordinal', () => {
  // The directory names the unit and the file name is the ordinal, so a path that
  // contradicts the record would file the prose under the wrong unit — silently,
  // because nothing downstream re-derives one from the other.
  const meta = {
    schema: SCHEMA_IDS.event, unit_id: 'unit_v01_u01', ordinal: 3, outline_text: '事件。', word_count: 0,
  }
  const wrongUnit = prepareEventSave({
    path: 'works/w/01_novel/events/unit_v02_u01/003.md', frontmatterData: meta, body: 'x', existingContent: null,
  })
  assert.equal(wrongUnit.ok, false)
  assert.equal(wrongUnit.code, 'invalid_path')

  const wrongOrdinal = prepareEventSave({
    path: 'works/w/01_novel/events/unit_v01_u01/004.md', frontmatterData: meta, body: 'x', existingContent: null,
  })
  assert.equal(wrongOrdinal.ok, false)
  assert.equal(wrongOrdinal.code, 'invalid_path')

  const notAnEventPath = prepareEventSave({
    path: 'works/w/01_novel/events/003.md', frontmatterData: meta, body: 'x', existingContent: null,
  })
  assert.equal(notAnEventPath.ok, false)
  assert.equal(notAnEventPath.code, 'invalid_path')
})

test('a batch can mix a chapter, a scene and a settings file', () => {
  const result = prepareSaveBatch({
    files: [
      {
        path: 'works/w/01_novel/chapters/chapter_001_序章.md',
        kind: SAVE_KIND.chapter,
        frontmatterData: { ...CHAPTER_META },
        body: '章节正文',
        existingContent: null,
      },
      {
        path: 'works/w/02_screenplay/episodes/ep_001/scenes/scene_ep01_001.md',
        kind: SAVE_KIND.scene,
        frontmatterData: {
          schema: SCHEMA_IDS.scene, id: 'scene_ep01_001', episode_id: 'episode_001', ordinal: 1, title: '场次',
        },
        body: '场次正文',
        existingContent: null,
      },
      {
        path: 'works/w/canon/world.yaml',
        kind: SAVE_KIND.yaml,
        data: { schema: SCHEMA_IDS.world, rules: [] },
        existingContent: null,
      },
    ],
  })
  assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected))
  assert.equal(result.writes.length, 3)
  assert.match(result.writes[0].content, /chapter_001/)
  assert.match(result.writes[1].content, /scene_ep01_001/)
  assert.match(result.writes[2].content, /novel\.world\.v2/)
})

test('an event is routed by kind, not by path', () => {
  // `kind` is what selects the Spec; the path only has to agree with the record.
  // Routing an event as a chapter would validate it against the Chapter Spec and
  // reject `unit_id` / `outline_text` as unknown fields.
  const result = prepareSaveBatch({
    files: [
      {
        path: 'works/w/01_novel/events/unit_v01_u01/001.md',
        kind: SAVE_KIND.event,
        frontmatterData: {
          schema: SCHEMA_IDS.event, unit_id: 'unit_v01_u01', ordinal: 1, outline_text: '开场。', word_count: 0,
        },
        body: '正文。',
        existingContent: null,
      },
      {
        path: 'works/w/01_novel/events/unit_v01_u01/002.md',
        kind: SAVE_KIND.event,
        frontmatterData: {
          schema: SCHEMA_IDS.event, unit_id: 'unit_v01_u01', ordinal: 2, outline_text: '承接。', word_count: 0,
        },
        body: '正文。',
        existingContent: null,
      },
    ],
  })
  assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected))
  assert.equal(result.writes.length, 2)
  assert.match(result.writes[0].content, /unit_id: unit_v01_u01/)
  assert.match(result.writes[1].content, /outline_text: 承接。/)
})

test('a YAML settings save keeps comments and key order', () => {
  const existing = ['# World Spec V2', 'schema: novel.world.v2', 'rules: []', ''].join('\n')
  const result = prepareYamlSave({
    path: 'works/w/canon/world.yaml',
    data: {
      schema: SCHEMA_IDS.world,
      rules: [{ id: 'rule_a', statement: '双界门仅血脉可感应开启', category: 'physics_and_magic' }],
    },
    baseVersion: 'v1',
    existingContent: existing,
    existingVersion: 'v1',
  })

  assert.equal(result.ok, true)
  assert.match(result.write.content, /# World Spec V2/)
  const parsed = parseYaml(result.write.content)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.value.rules.length, 1)
  // Key order is the document's, not the caller's object order.
  const order = result.write.content.split('\n').filter((line) => /^[a-z_]+:/.test(line)).map((line) => line.split(':')[0])
  assert.deepEqual(order, ['schema', 'rules'])
})

test('an entity save rejects a file name that disagrees with its id', () => {
  const data = { schema: SCHEMA_IDS.character, id: 'char_lu', type: 'character', name: '示例甲', aliases: [], role: 'protagonist' }
  const ok = prepareYamlSave({
    path: 'works/w/canon/entities/char_lu.yaml',
    data,
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(ok.ok, true)

  const mismatched = prepareYamlSave({
    path: 'works/w/canon/entities/char_other.yaml',
    data,
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(mismatched.ok, false)
  assert.equal(mismatched.code, 'schema_invalid')
  assert.match(mismatched.message, /文件名/)
})

test('a doubled prefix in an entity file name is refused on save', () => {
  const result = prepareYamlSave({
    path: 'works/w/canon/entities/char_char_lu.yaml',
    data: { schema: SCHEMA_IDS.character, id: 'char_char_lu', type: 'character', name: '甲', aliases: [] },
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(result.ok, false)
})

test('an entity save rejects a forbidden voice_id', () => {
  const result = prepareYamlSave({
    path: 'works/w/canon/entities/char_lu.yaml',
    data: { schema: SCHEMA_IDS.character, id: 'char_lu', type: 'character', name: '甲', voice_id: 'v1' },
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(result.ok, false)
  assert.match(result.message, /voice_id/)
})

test('a YAML settings save over broken YAML is blocked', () => {
  const result = prepareYamlSave({
    path: 'works/w/canon/world.yaml',
    data: { schema: SCHEMA_IDS.world, rules: [] },
    baseVersion: 'v1',
    existingContent: 'schema: novel.world.v2\n  bad: [\n',
    existingVersion: 'v1',
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'yaml_parse_error')
})

test('a path with no registered Spec is still saveable, without invented validation', () => {
  const result = prepareYamlSave({
    path: 'works/w/03_production/voices/bindings.yaml',
    data: { schema: 'novel.voice-bindings.v2', characters: [] },
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.warnings, [])
  assert.deepEqual(parseYaml(result.write.content).value.characters, [])
})

test('prepareSaveBatch separates accepted writes from rejected ones', () => {
  const result = prepareSaveBatch({
    files: [
      {
        path: 'works/w/01_novel/chapters/chapter_001_序章.md',
        kind: SAVE_KIND.chapter,
        frontmatterData: { ...CHAPTER_META },
        body: '正文',
        existingContent: CHAPTER_FILE,
        existingVersion: 'v1',
      },
      {
        path: 'works/w/canon/world.yaml',
        kind: SAVE_KIND.yaml,
        data: { schema: SCHEMA_IDS.world, rules: [] },
        existingContent: 'schema: novel.world.v2\nrules: []\n',
        existingVersion: 'v2',
      },
      {
        path: 'works/w/canon/relations.yaml',
        kind: SAVE_KIND.yaml,
        data: { schema: SCHEMA_IDS.relations, relations: [{ id: 'rel_a', from: 'char_a', to: 'char_b', type: 'siblings' }] },
        existingContent: null,
      },
    ],
  })

  assert.equal(result.writes.length, 2)
  assert.equal(result.rejected.length, 1)
  assert.equal(result.rejected[0].path, 'works/w/canon/relations.yaml')
  assert.equal(result.rejected[0].code, 'schema_invalid')
  // The accepted writes carry the versions the batch writer will CAS against.
  assert.equal(result.writes[0].baseVersion, 'v1')
  assert.equal(result.writes[1].baseVersion, 'v2')
})

test('a batch that is entirely invalid yields no writes at all', () => {
  const result = prepareSaveBatch({
    files: [{ path: 'works/w/canon/relations.yaml', kind: SAVE_KIND.yaml, data: { broken: true }, existingContent: null }],
  })
  assert.deepEqual(result.writes, [], 'an invalid batch must not produce a partial write set')
  assert.equal(result.rejected.length, 1)
})

test('warnings travel with the write instead of blocking it', () => {
  // An ordinal gap is a warning (R12), so a save must still succeed.
  const result = prepareChapterSave({
    path: 'works/w/01_novel/chapters/chapter_005_章.md',
    frontmatterData: { ...CHAPTER_META, id: 'chapter_005', ordinal: 5 },
    body: '正文',
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(result.ok, true)
})

test('every registered Spec is reachable by path from the save router', () => {
  // The guard that would have caught project.yaml going missing: a Spec with a
  // closed field set that no path resolves to is enforced nowhere. Chapter and
  // scene are Frontmatter documents, routed by kind rather than by path.
  const byPrefix = { char: 'char_lu', faction: 'faction_wan', loc: 'loc_hq', item: 'item_mirror', art: 'art_sword', fs: 'fs_arch_crash' }
  const unreachable = []
  for (const [name, spec] of Object.entries(SPECS)) {
    if (spec.path.endsWith('.md')) continue
    let path = spec.path
    if (path.includes('<id>')) {
      const sample = spec.entityPrefix ? byPrefix[spec.entityPrefix] : 'fs_a'
      if (!sample) {
        unreachable.push(`${name}: no sample id for prefix ${spec.entityPrefix}`)
        continue
      }
      path = path.replace('<id>', sample)
    }
    if (yamlSpecForPath(`works/w/${path}`) !== name) unreachable.push(`${name} (${path})`)
  }
  assert.deepEqual(unreachable, [], `these Specs no save can ever validate against: ${unreachable.join(', ')}`)
})

test('the newer entity kinds route and enforce the same id rules', () => {
  // `item_*` and `art_*` are first-class entities, so they must travel the
  // same path→Spec→id-validation chain as character/faction/location. Asserting
  // only path resolution would miss a save that routes but skips id checking.
  const item = { schema: SCHEMA_IDS.item, id: 'item_mirror', type: 'item', name: '古镜' }
  const saved = prepareYamlSave({
    path: 'works/w/canon/entities/item_mirror.yaml',
    data: item,
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(saved.ok, true)

  const mismatched = prepareYamlSave({
    path: 'works/w/canon/entities/item_other.yaml',
    data: item,
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(mismatched.ok, false)
  assert.equal(mismatched.code, 'schema_invalid')

  const art = { schema: SCHEMA_IDS.technique, id: 'art_sword', type: 'technique', name: '星陨诀' }
  const artSaved = prepareYamlSave({
    path: 'works/w/canon/entities/art_sword.yaml',
    data: art,
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(artSaved.ok, true)

  // voice_id is forbidden on every entity kind, not just the original three.
  const withVoice = prepareYamlSave({
    path: 'works/w/canon/entities/art_sword.yaml',
    data: { ...art, voice_id: 'v1' },
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(withVoice.ok, false)
})

// ── Project Spec V2 ──────────────────────────────────────────────────────
// The scaffold used to be the only writer of project.yaml, so a missing Spec
// registration went unnoticed: the file had a closed field set on paper and none
// in practice. These tests pin the enforcement, not just the registration.

const PROJECT_DATA = {
  schema: SCHEMA_IDS.project,
  project_id: 'project-a6e1a0f8',
  current_stage: '01_novel',
  aspect_ratio: '16:9',
  video_orientation: 'landscape',
  default_engine: 'minimax-h3-ref2va',
}

test('a real scaffolded project.yaml is re-saveable unchanged (no false rejection)', () => {
  // The scaffold writes its template with raw fs, bypassing this pipeline; a
  // template that violates its own Spec would only surface on the author's first
  // save. Validating the real generated file ties the two writers together.
  const root = mkdtempSync(join(tmpdir(), 'dsh-save-project-'))
  try {
    scaffoldWork({ workspaceRoot: root, slug: 'w', title: '验证作品' })
    const raw = readFileSync(join(root, 'works/w/project.yaml'), 'utf8')
    const result = prepareYamlSave({
      path: 'works/w/project.yaml',
      data: parseYaml(raw).value,
      baseVersion: 'v1',
      existingContent: raw,
      existingVersion: 'v1',
    })
    assert.equal(result.ok, true, `a scaffolded project.yaml must not be rejected: ${result.message}`)
    assert.deepEqual(result.warnings, [])
    // The template's explanatory comments must survive the round-trip.
    assert.match(result.write.content, /唯一权威源/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('project.yaml rejects an unregistered top-level key', () => {
  const result = prepareYamlSave({
    path: 'works/w/project.yaml',
    data: { ...PROJECT_DATA, private_note: '偷渡字段' },
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'schema_invalid')
  assert.equal(result.errors[0].code, 'schema_unknown_field')
  assert.equal(result.errors[0].path, 'private_note')
})

test('project.yaml rejects a current_stage outside its enum', () => {
  const result = prepareYamlSave({
    path: 'works/w/project.yaml',
    data: { ...PROJECT_DATA, current_stage: 'NOT_A_STAGE' },
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'schema_invalid')
  assert.equal(result.errors[0].code, 'schema_enum_invalid')
  assert.equal(result.errors[0].path, 'current_stage')
})

test('project.yaml rejects a video_orientation outside its enum', () => {
  const result = prepareYamlSave({
    path: 'works/w/project.yaml',
    data: { ...PROJECT_DATA, video_orientation: 'diagonal' },
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'schema_invalid')
  assert.equal(result.errors[0].code, 'schema_enum_invalid')
  assert.equal(result.errors[0].path, 'video_orientation')
})

test('project.yaml rejects the forbidden title field', () => {
  // The book title's sole authority is canon/book.yaml; a title here is the
  // double-source-of-truth red line the contract calls project_title_forbidden.
  // Assert the dedicated code, not just a message mentioning "title": a generic
  // unknown-field rejection would also match that text and hide the rule's loss.
  const result = prepareYamlSave({
    path: 'works/w/project.yaml',
    data: { ...PROJECT_DATA, title: '偷来的书名' },
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'schema_invalid')
  assert.equal(result.errors[0].code, 'project_title_forbidden')
  assert.equal(result.errors[0].path, 'title')
})

test('project_id is immutable once the file exists', () => {
  const existing = [
    'schema: novel.project.v2',
    'project_id: project-a6e1a0f8',
    'current_stage: 01_novel',
    '',
  ].join('\n')
  const renamed = prepareYamlSave({
    path: 'works/w/project.yaml',
    data: { ...PROJECT_DATA, project_id: 'project-someone-else' },
    baseVersion: 'v1',
    existingContent: existing,
    existingVersion: 'v1',
  })
  assert.equal(renamed.ok, false)
  assert.equal(renamed.code, 'project_id_immutable')

  // The same id written back is an ordinary, accepted update.
  const sameId = prepareYamlSave({
    path: 'works/w/project.yaml',
    data: { ...PROJECT_DATA, current_stage: '03_production' },
    baseVersion: 'v1',
    existingContent: existing,
    existingVersion: 'v1',
  })
  assert.equal(sameId.ok, true)
  assert.match(sameId.write.content, /current_stage: 03_production/)
  assert.match(sameId.write.content, /project_id: project-a6e1a0f8/)
})

test('legacy_slug is a warning that still allows the save', () => {
  const result = prepareYamlSave({
    path: 'works/w/project.yaml',
    data: { ...PROJECT_DATA, legacy_slug: 'old-name' },
    baseVersion: null,
    existingContent: null,
  })
  assert.equal(result.ok, true)
  assert.equal(result.warnings.length, 1)
  assert.equal(result.warnings[0].code, 'project_legacy_slug')
})
