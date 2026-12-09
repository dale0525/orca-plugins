/**
 * The 角色谱系 listing is ranked by the protagonist.
 *
 * The narrative role decides first — the whole 主角 block, then 重要配角, then 次要角色 —
 * and only within one role do the counts order the rows: relations straight to the
 * protagonist first, then overall degree, then the id. Both counts, because the
 * register's optional `strength` rating (1..5) is left unset on most edges, so a rating
 * cannot order the rows and a count is the only measurable quantity. Where a character
 * stands (盟友 / 对立 / 中立) is derived from the register and never ranks.
 *
 * Role outranks the counts because a count is not comparable across roles: a 次要角色
 * with many ties is still a 次要角色, and letting its degree lift it above a 重要配角
 * inverts the listing. The id is last and decides nothing but two characters of the
 * same role with the same counts, because it is a pinyin identifier rather than an
 * author-visible judgement.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { createMiniReact } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')

function loadCanonScope(mini = createMiniReact()) {
  const React = mini.react
  const h = React.createElement
  const files = [
    'constants.js',
    'runtime.js',
    'styles.js',
    'ui.js',
    'story/canon-topology.js',
    'views/craft-presets.js', 'views/canon-entity.js',
  ]
  const src = files.map((file) => readFileSync(resolve(CLIENT_DIR, file), 'utf8')).join('\n')
  const factory = new Function(
    'React',
    'h',
    src + '\nreturn { CanonDirectoryView }\n'
  )
  return { ...factory(React, h), mini }
}

// Deliberately listed worst-first: the summary's own order must not be able to
// satisfy the ranking on its own, or the test would pass with no ranking at all.
const CHARACTERS = [
  { id: 'char_d', name: '丁', type: 'character', role: 'minor', aliases: [] },
  { id: 'char_c', name: '丙', type: 'character', role: 'supporting', aliases: [] },
  { id: 'char_e', name: '戊', type: 'character', role: 'supporting', aliases: [] },
  { id: 'char_b', name: '乙', type: 'character', role: 'supporting', aliases: [] },
  { id: 'char_a', name: '甲', type: 'character', role: 'supporting', aliases: [] },
  { id: 'char_p', name: '主角', type: 'character', role: 'protagonist', aliases: [] },
]

// char_a: 1 relation to the protagonist, degree 2.
// char_b: 1 relation to the protagonist, degree 2.
// char_e: NO relation to the protagonist, degree 3 — the highest of anyone.
// char_c: no relation to the protagonist, degree 1.
// char_d: no relation to the protagonist, degree 1.
//
// char_e is the crux: it is the best-connected character in the register but
// registers nothing with the protagonist, so a ranking that fell back to raw degree
// would lift it above char_a and char_b. The request ranks the rest by their
// relation TO the protagonist, so char_e belongs below them. char_a and char_b tie
// on both keys, which leaves the id to keep the order stable, and the protagonist
// itself is deliberately the least connected, so hoisting the first row is provably
// the protagonist rule rather than a degree accident.
const RELATIONS = [
  { id: 'rel_1', from: 'char_p', to: 'char_a', type: 'relationship' },
  { id: 'rel_2', from: 'char_p', to: 'char_b', type: 'alliance' },
  { id: 'rel_3', from: 'char_a', to: 'char_c', type: 'alliance' },
  { id: 'rel_4', from: 'char_b', to: 'char_d', type: 'alliance' },
  // char_e's degree comes from ties to a faction, not to any character: the register
  // counts every relation the character is an endpoint of, whatever the other end is.
  { id: 'rel_5', from: 'char_e', to: 'faction_x', type: 'member_of' },
  { id: 'rel_6', from: 'char_e', to: 'faction_y', type: 'member_of' },
  { id: 'rel_7', from: 'char_e', to: 'faction_z', type: 'member_of' },
]

// The two axes are deliberately crossed. 丁 is a 重要配角 who opposes the protagonist
// and is the best-connected character in the register; 乙 is a 重要配角 with no relation
// to them at all; 戊 is a 次要角色 with two relations to the protagonist — more than 甲
// and 乙 — so a listing that let the counts outrank the block would lift it above them.
// None of these characters carries a stance field, because stance is derived: 丁's 对立
// comes from the opposes edge below. The derived stance must not reorder anything —
// reading 对立 as a demotion would sink 丁 — and the ids run backwards against the
// expected order, so nothing passes by spelling.
const BLOCK_CHARACTERS = [
  { id: 'char_b4', name: '戊', type: 'character', role: 'minor', aliases: [] },
  { id: 'char_b3', name: '丁', type: 'character', role: 'supporting', aliases: [] },
  { id: 'char_b2', name: '乙', type: 'character', role: 'supporting', aliases: [] },
  { id: 'char_b1', name: '甲', type: 'character', role: 'supporting', aliases: [] },
  { id: 'char_p', name: '主角', type: 'character', role: 'protagonist', aliases: [] },
]

const BLOCK_RELATIONS = [
  { id: 'blk_1', from: 'char_p', to: 'char_b1', type: 'relationship' },
  { id: 'blk_2', from: 'char_p', to: 'char_b3', type: 'opposes' },
  { id: 'blk_3', from: 'char_p', to: 'char_b3', type: 'controls' },
  { id: 'blk_4', from: 'char_p', to: 'char_b3', type: 'alliance' },
  { id: 'blk_5', from: 'char_p', to: 'char_b4', type: 'family' },
  { id: 'blk_6', from: 'char_p', to: 'char_b4', type: 'leads' },
]

test('角色谱系 ranks the whole role block first, and relation strength only within it', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        data: { schema: 'novel.relations.v2', relations: RELATIONS },
      }),
    })

    const { CanonDirectoryView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonDirectoryView, {
        project: {
          path: 'works/test',
          bible_summary: {
            counts: { characters: CHARACTERS.length, relations: RELATIONS.length },
            entities: CHARACTERS,
          },
        },
        category: 'characters',
      })
    )

    const rows = mini.collect(tree, (node) => Boolean((node.props || {})['data-dn-row-id']))
    assert.deepEqual(
      rows.map((node) => node.props['data-dn-row-id']),
      ['char_p', 'char_a', 'char_b', 'char_e', 'char_c', 'char_d', 'relations'],
      '主角 first; then whoever registers a relation with them, then degree, then id; the relation register stays last'
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('角色谱系 orders by the role block and its counts, never by the derived stance', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        data: { schema: 'novel.relations.v2', relations: BLOCK_RELATIONS },
      }),
    })

    const { CanonDirectoryView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonDirectoryView, {
        project: {
          path: 'works/test',
          bible_summary: {
            counts: { characters: BLOCK_CHARACTERS.length, relations: BLOCK_RELATIONS.length },
            entities: BLOCK_CHARACTERS,
          },
        },
        category: 'characters',
      })
    )

    const rows = mini.collect(tree, (node) => Boolean((node.props || {})['data-dn-row-id']))
    assert.deepEqual(
      rows.map((node) => node.props['data-dn-row-id']),
      ['char_p', 'char_b3', 'char_b1', 'char_b2', 'char_b4', 'relations'],
      '丁 (derived 对立, best connected) leads its block, 乙 (derived 中立, unconnected) trails it, and 戊 (次要角色) stays below both; the register stays last'
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

// A work with several protagonists cannot name its anchor by scanning `role`: every
// one of them is 主角, so the scan returns whichever id sorts first. `book.lead_character`
// is the author's declaration and must win over that scan. The declared character is
// deliberately NOT the one the scan would pick — 乙 sorts before 丙 — so the anchor is
// observable in the ORDER of the two protagonists, which is the only place it shows:
// role outranks the counts, so 甲 (重要配角) stays below both no matter who is anchored.
const MULTI_CHARACTERS = [
  { id: 'char_b', name: '乙', type: 'character', role: 'protagonist', aliases: [] },
  { id: 'char_c', name: '丙', type: 'character', role: 'protagonist', aliases: [] },
  { id: 'char_a', name: '甲', type: 'character', role: 'supporting', aliases: [] },
]

const MULTI_RELATIONS = [
  { id: 'multi_1', from: 'char_c', to: 'char_a', type: 'relationship' },
]

test('角色谱系 anchors to book.lead_character when the work has several protagonists', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        data: { schema: 'novel.relations.v2', relations: MULTI_RELATIONS },
      }),
    })

    const { CanonDirectoryView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonDirectoryView, {
        project: {
          path: 'works/test',
          bible_summary: {
            counts: { characters: MULTI_CHARACTERS.length, relations: MULTI_RELATIONS.length },
            entities: MULTI_CHARACTERS,
            book: { lead_character: 'char_c' },
          },
        },
        category: 'characters',
      })
    )

    const rows = mini.collect(tree, (node) => Boolean((node.props || {})['data-dn-row-id']))
    assert.deepEqual(
      rows.map((node) => node.props['data-dn-row-id']),
      ['char_c', 'char_b', 'char_a', 'relations'],
      'the declared lead 丙 leads, 乙 (first by id, so the scan would have anchored it) follows inside the 主角 block, and 甲 (重要配角) stays below both'
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('角色谱系 falls back to the role scan when lead_character is absent or dangling', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        data: { schema: 'novel.relations.v2', relations: MULTI_RELATIONS },
      }),
    })

    const { CanonDirectoryView } = loadCanonScope(mini)
    for (const declared of [undefined, '', 'char_missing']) {
      const tree = await mini.render(
        mini.react.createElement(CanonDirectoryView, {
          project: {
            path: 'works/test',
            bible_summary: {
              counts: { characters: MULTI_CHARACTERS.length, relations: MULTI_RELATIONS.length },
              entities: MULTI_CHARACTERS,
              book: { lead_character: declared },
            },
          },
          category: 'characters',
        })
      )

      const rows = mini.collect(tree, (node) => Boolean((node.props || {})['data-dn-row-id']))
      assert.deepEqual(
        rows.map((node) => node.props['data-dn-row-id']),
        ['char_b', 'char_c', 'char_a', 'relations'],
        `lead_character=${JSON.stringify(declared)} must fall back to the first role match (乙), which swaps 乙 above 丙`
      )
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})
