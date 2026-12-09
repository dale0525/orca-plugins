/**
 * 立场 is derived from the relation register, never stored.
 *
 * A stored stance is a second copy of a fact the relations already hold, and it drifts
 * the moment an author edits a relation: 示例乙 stays "对立" in his own file after the
 * edge that made him an opponent is deleted. The listing therefore computes the stance
 * from `canon/relations.yaml` on every render, so editing a relation changes the label
 * with no second edit.
 *
 * Only the edges BETWEEN the character and the protagonist count. A character who
 * opposes someone else is not thereby the protagonist's opponent, and one who is
 * merely a member of a faction has said nothing about where they stand.
 *
 * The relation TYPE decides, and `sentiment` is deliberately not read. Gating the ally
 * side on the tone was measured against both works' registers and changed no character's
 * outcome, so it would have been a branch no data reaches. The type is also the register's
 * own word for the tie: 陈叙 is 竞争 and reads 对立, 周明远 is 同盟 and reads 盟友, and
 * both of those hold whatever tone the row happens to carry.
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
    src + '\nreturn { deriveStance, STANCE_LABELS, RELATION_STANCE_SIDES, RELATION_TYPE_FAMILIES, MEMBERSHIP_RELATION_TYPES }\n'
  )
  return { ...factory(React, h), mini }
}

const PROTAGONIST = 'char_p'

/** One protagonist-facing edge, so each case reads as a single sentence. */
function facing(id, type, sentiment) {
  return { id: 'rel_' + id, from: PROTAGONIST, to: 'char_x', type, sentiment }
}

test('立场 reads 对立 from a conflict-toned edge, 盟友 from a positive one, 中立 with none', () => {
  const { deriveStance } = loadCanonScope()
  assert.equal(deriveStance('char_x', PROTAGONIST, [facing('a', 'opposes', 'conflict')]), 'opponent')
  assert.equal(deriveStance('char_x', PROTAGONIST, [facing('b', 'alliance', 'positive')]), 'ally')
  assert.equal(deriveStance('char_x', PROTAGONIST, []), 'neutral')
  assert.equal(deriveStance('char_x', PROTAGONIST, [facing('c', 'member_of', 'neutral')]), 'neutral')
})

test('立场 is decided by the relation type, not by the tone beside it', () => {
  const { deriveStance } = loadCanonScope()
  // 陈叙: 竞争 reads 对立, and the same type reads 对立 under any tone — the tone is not
  // read at all, so a re-toned row cannot silently flip a character's side.
  for (const tone of ['mixed', 'unstable', 'positive', 'neutral', 'conflict', '']) {
    assert.equal(
      deriveStance('char_x', PROTAGONIST, [facing('a', 'rivalry', tone)]),
      'opponent',
      `竞争 with tone "${tone}" still reads 对立`
    )
  }
  // 周明远: 同盟 reads 盟友 whatever tone it carries, including a two-sided one.
  for (const tone of ['mixed', 'unstable', 'neutral', 'positive', '']) {
    assert.equal(
      deriveStance('char_x', PROTAGONIST, [facing('b', 'alliance', tone)]),
      'ally',
      `同盟 with tone "${tone}" still reads 盟友`
    )
  }
})

test('立场 is decided by opposition first when a character carries both kinds of edge', () => {
  const { deriveStance } = loadCanonScope()
  // 示例乙 genuinely carries 对立 and 同盟 edges at once; a listing that let the last
  // edge win would flip his label with the register's row order.
  assert.equal(
    deriveStance('char_x', PROTAGONIST, [facing('a', 'alliance', 'positive'), facing('b', 'opposes', 'conflict')]),
    'opponent'
  )
  assert.equal(
    deriveStance('char_x', PROTAGONIST, [facing('b', 'opposes', 'conflict'), facing('a', 'alliance', 'positive')]),
    'opponent'
  )
})

test('立场 ignores every edge that does not touch the protagonist', () => {
  const { deriveStance } = loadCanonScope()
  // 郑守成 is tied to the register only through 林绵绵's 血亲通道 and has no edge to the
  // protagonist at all, so nothing here can call him the protagonist's opponent.
  assert.equal(
    deriveStance('char_x', PROTAGONIST, [
      { id: 'rel_a', from: 'char_x', to: 'char_y', type: 'opposes', sentiment: 'conflict' },
      { id: 'rel_b', from: 'char_z', to: 'char_x', type: 'family', sentiment: 'positive' },
    ]),
    'neutral'
  )
})

test('立场 resolves in either direction, so an inbound edge counts the same as an outbound one', () => {
  const { deriveStance } = loadCanonScope()
  assert.equal(
    deriveStance('char_x', PROTAGONIST, [{ id: 'rel_a', from: 'char_x', to: PROTAGONIST, type: 'opposes', sentiment: 'conflict' }]),
    'opponent'
  )
})

test('every character-to-character relation type is classified, so a new one cannot silently read 中立', () => {
  // Membership types point at a faction rather than at a person, so they can never be a
  // protagonist-facing edge and stating a side for them would be a claim they cannot
  // support. Every OTHER social type must be classified, or a new type would silently
  // read 中立 and no test would notice.
  const { RELATION_STANCE_SIDES, RELATION_TYPE_FAMILIES, MEMBERSHIP_RELATION_TYPES } = loadCanonScope()
  const people = Object.keys(RELATION_TYPE_FAMILIES).filter(
    (type) => RELATION_TYPE_FAMILIES[type] === 'social' && !MEMBERSHIP_RELATION_TYPES.has(type)
  )
  assert.ok(people.length > 0, 'the social family is non-empty')
  for (const type of people) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(RELATION_STANCE_SIDES, type),
      `${type} is a character-to-character relation type with no stance side; classify it rather than letting it default`
    )
  }
})
