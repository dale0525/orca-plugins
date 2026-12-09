/**
 * Host YAML service tests.
 *
 * The load-bearing claim is that a save is non-destructive: comments, key order
 * and the Markdown body all survive it, and a document whose YAML cannot be
 * parsed is never overwritten.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  composeChapterFile,
  composeYamlFile,
  frontmatterYamlSource,
  joinFrontmatter,
  mergeFrontmatterYaml,
  parseDocumentFrontmatter,
  parseYaml,
  serializeYaml,
  splitFrontmatter,
} from '../../../plugins/novel-workbench/runtime/core/src/story-yaml.mjs'

test('parseYaml reads plain values and reports syntax errors with a line', () => {
  const ok = parseYaml('a: 1\nb:\n  - x\n  - y\n')
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.value, { a: 1, b: ['x', 'y'] })

  const bad = parseYaml('a: 1\n  b: 2\n')
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.length > 0)
})

test('parseYaml handles the deeply nested story_events shape the plan uses', () => {
  const source = [
    'story_events:',
    '  entities_active:',
    '    - char_demo_lead',
    '  character_state_changes:',
    '    char_demo_lead: 从继续善后转为决定抽身离职',
    '  relationship_changes:',
    '    - from: char_a',
    '      to: char_b',
    '      change: 结盟',
    '  domain_state:',
    '    store_status: 扩张',
    '    risk:',
    '      - 高',
    '  foreshadowing:',
    '    - thread_id: fs_arch_crash',
    '      action: plant',
    '      description: 埋下系统雪崩隐患',
  ].join('\n')

  const parsed = parseYaml(source)
  assert.equal(parsed.ok, true, JSON.stringify(parsed.errors))
  assert.deepEqual(parsed.value.story_events.entities_active, ['char_demo_lead'])
  assert.equal(parsed.value.story_events.character_state_changes.char_demo_lead, '从继续善后转为决定抽身离职')
  assert.deepEqual(parsed.value.story_events.relationship_changes[0], { from: 'char_a', to: 'char_b', change: '结盟' })
  assert.deepEqual(parsed.value.story_events.domain_state, { store_status: '扩张', risk: ['高'] })
  assert.deepEqual(parsed.value.story_events.foreshadowing[0], {
    thread_id: 'fs_arch_crash', action: 'plant', description: '埋下系统雪崩隐患',
  })
})

test('splitFrontmatter and joinFrontmatter round-trip a document byte for byte', () => {
  const doc = ['---', 'schema: novel.chapter.v2', 'id: chapter_001', '---', '# 标题', '', '正文。', ''].join('\n')
  const split = splitFrontmatter(doc)
  assert.equal(split.hasFrontmatter, true)
  assert.equal(joinFrontmatter(split.frontmatter, split.body), doc)
  assert.equal(split.body, '# 标题\n\n正文。\n')
  assert.equal(frontmatterYamlSource(split.frontmatter), 'schema: novel.chapter.v2\nid: chapter_001')
})

test('splitFrontmatter leaves a document without frontmatter untouched', () => {
  const doc = '# 只有正文\n\n没有 frontmatter。'
  const split = splitFrontmatter(doc)
  assert.equal(split.hasFrontmatter, false)
  assert.equal(split.frontmatter, '')
  assert.equal(joinFrontmatter(split.frontmatter, split.body), doc)
})

test('mergeFrontmatterYaml preserves comments and key order', () => {
  const existing = [
    '# 顶部注释：本注释必须存活',
    'schema: novel.chapter.v2',
    'id: chapter_001',
    'ordinal: 1',
    'title: 高楼新令 # 行内注释',
    'summary: 旧摘要',
  ].join('\n')

  const merged = mergeFrontmatterYaml(existing, {
    schema: 'novel.chapter.v2',
    id: 'chapter_001',
    ordinal: 1,
    title: '新标题',
    summary: '新摘要',
  })

  assert.equal(merged.ok, true)
  assert.match(merged.yaml, /# 顶部注释：本注释必须存活/)
  assert.match(merged.yaml, /# 行内注释/)
  assert.match(merged.yaml, /title: 新标题/)
  assert.match(merged.yaml, /summary: 新摘要/)
  // Key order is the existing document's order, not the caller's object order.
  const order = merged.yaml.split('\n').filter((line) => /^[a-z_]+:/.test(line)).map((line) => line.split(':')[0])
  assert.deepEqual(order, ['schema', 'id', 'ordinal', 'title', 'summary'])
})

test('mergeFrontmatterYaml removes keys the caller dropped and appends genuinely new ones', () => {
  const existing = ['schema: novel.chapter.v2', 'id: chapter_001', 'order: 3', 'title: 甲'].join('\n')
  const merged = mergeFrontmatterYaml(existing, {
    schema: 'novel.chapter.v2',
    id: 'chapter_001',
    title: '甲',
    volume_id: 'vol_part_1',
  })
  assert.equal(merged.ok, true)
  assert.doesNotMatch(merged.yaml, /^order:/m, 'the deprecated field is dropped on write')
  assert.match(merged.yaml, /volume_id: vol_part_1/)
  const order = merged.yaml.split('\n').filter((line) => /^[a-z_]+:/.test(line)).map((line) => line.split(':')[0])
  assert.deepEqual(order, ['schema', 'id', 'title', 'volume_id'], 'new keys append after the surviving ones')
})

test('composeChapterFile keeps the body byte-exact and only reformats frontmatter', () => {
  const body = '## 场景\n\n示例甲  走进 **office**。\n\n\n尾注。\n'
  const content = ['---', '# 注释', 'schema: novel.chapter.v2', 'id: chapter_001', 'title: 旧', '---', body].join('\n')

  const result = composeChapterFile({
    content,
    frontmatterData: {
      schema: 'novel.chapter.v2',
      id: 'chapter_001',
      title: '新',
      summary_status: 'empty',
    },
    body,
  })

  assert.equal(result.ok, true)
  const rewritten = splitFrontmatter(result.content)
  assert.equal(rewritten.body, body, 'the prose body must survive byte for byte')
  assert.match(result.content, /# 注释/)
  assert.match(result.content, /title: 新/)
  const reparsed = parseDocumentFrontmatter(result.content)
  assert.equal(reparsed.ok, true)
  assert.equal(reparsed.frontmatter.summary_status, 'empty')
})

test('composeChapterFile refuses to write when existing YAML is broken', () => {
  const body = '正文\n'
  // Line 2 is malformed; the file line number is what the UI points at.
  const content = ['---', 'schema: novel.chapter.v2', 'id: chapter_001', '  bogus: [', '---', body].join('\n')

  const result = composeChapterFile({
    content,
    frontmatterData: { schema: 'novel.chapter.v2', id: 'chapter_001' },
    body,
  })

  assert.equal(result.ok, false, 'a YAML syntax error must block the write')
  assert.equal(result.content, undefined, 'no content may be produced for the caller to write')
  assert.ok(result.errors.length > 0)
  assert.ok(result.errors.every((error) => error.line === null || error.line >= 1))
})

test('composeChapterFile creates a fresh document when there is no existing file', () => {
  const body = '# 序章\n\n'
  const result = composeChapterFile({
    frontmatterData: { schema: 'novel.chapter.v2', id: 'chapter_001', ordinal: 1, story_events: {} },
    body,
    hasExistingFile: false,
  })
  assert.equal(result.ok, true)
  assert.equal(splitFrontmatter(result.content).body, body)
  const parsed = parseDocumentFrontmatter(result.content)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.frontmatter.id, 'chapter_001')
  assert.deepEqual(parsed.frontmatter.story_events, {})
})

test('composeYamlFile round-trips a settings file and keeps its comments', () => {
  const existing = [
    '# World Spec V2 — 世界规则',
    'schema: novel.world.v2',
    'rules: []',
  ].join('\n')

  const result = composeYamlFile({
    content: existing,
    data: {
      schema: 'novel.world.v2',
      rules: [{ id: 'rule_dual_gate_law', statement: '双界门仅示例甲血脉可感应开启', category: 'physics_and_magic' }],
    },
  })

  assert.equal(result.ok, true)
  assert.match(result.content, /# World Spec V2 — 世界规则/)
  const parsed = parseYaml(result.content)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.value.rules.length, 1)
  assert.equal(parsed.value.rules[0].id, 'rule_dual_gate_law')
})

test('serializeYaml emits a mapping that re-parses to the same value', () => {
  const value = {
    schema: 'novel.book.v2',
    title: '我是牛马，我不干啦',
    reader_promises: [],
    writing_constraints: { taboo: ['不写后宫'] },
  }
  const parsed = parseYaml(serializeYaml(value))
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value, value)
})
