import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  allocateUniqueFolder,
  asciiBaseFromName,
  computeBotIdentity,
  computeIdentityKey,
  deriveRemoteSlug,
  normalizeIdentityName,
  paragraphsOf,
  soulDescription,
  soulSpecialty,
  validatePortableRelPath,
} from '../src/core/identity.ts'
import { identityKeyOf } from '../src/helper/apply-helper.mjs'

test('paragraphsOf folds CRLF, trims the whole text and joins wrapped lines', () => {
  assert.deepEqual(paragraphsOf('# Title\r\n\r\nHello\r\n  world\r\n'), ['# Title', 'Hello world'])
  assert.deepEqual(paragraphsOf('  \n\nA\n\n\n\nB  '), ['A', 'B'])
  assert.deepEqual(paragraphsOf(''), [])
})

test('soulDescription skips headings and the untouched starter line', () => {
  assert.equal(soulDescription('# Title\n\nBody text'), 'Body text')
  assert.equal(
    soulDescription('# Title\nBody text'),
    null,
    'without a blank line the heading and the body are one paragraph, so nothing is a description',
  )
  assert.equal(
    soulDescription(
      '# Title\n\nDescribe Reviewer here: what it is for, how it talks, and what it must never do.',
    ),
    null,
    'the starter line matches by shape, not by the Bot name',
  )
  assert.equal(soulDescription('Just prose'), 'Just prose')
})

test('soulDescription keeps a bare CR because Orca only normalises CRLF', () => {
  assert.equal(soulDescription('# T\r\n\r\nA\rB'), 'A\rB')
  assert.equal(soulSpecialty('# T\r\n\r\nA\rB'), 'A B', 'control characters become spaces')
})

test('soulSpecialty truncates at 120 code points and prefers a space past the midpoint', () => {
  const long = `${'x'.repeat(61)} ${'y'.repeat(68)}`
  assert.equal(soulSpecialty(long), `${'x'.repeat(61)}…`)

  const lateSpace = `${'x'.repeat(60)} ${'y'.repeat(69)}`
  assert.equal(soulSpecialty(lateSpace), `${'x'.repeat(60)} ${'y'.repeat(58)}…`)

  const emoji = '😀'.repeat(121)
  const specialty = soulSpecialty(emoji)
  assert.equal(specialty, `${'😀'.repeat(119)}…`)
  assert.equal(Array.from(specialty ?? '').length, 120, 'never splits a surrogate pair')

  assert.equal(soulSpecialty('short description'), 'short description')
  assert.equal(soulSpecialty(''), null)
})

test('the first paragraph no longer changes identity or slug: same name wins', () => {
  const a = computeBotIdentity('Reviewer', '# Reviewer\n\nReviews pull requests.')
  const b = computeBotIdentity('Reviewer', '# Reviewer\n\nWrites release notes.')
  assert.equal(a.identityKey, b.identityKey)
  assert.equal(a.identityKey, computeIdentityKey('Reviewer'))
  assert.match(a.identityKey, /^[0-9a-f]{64}$/)
  const slugA = deriveRemoteSlug(a.name, a.identityKey)
  const slugB = deriveRemoteSlug(b.name, b.identityKey)
  assert.equal(slugA, slugB)
  assert.match(slugA, /^reviewer-[0-9a-f]{8}$/)
})

test('different names yield different identity keys', () => {
  assert.notEqual(computeIdentityKey('Reviewer'), computeIdentityKey('Writer'))
})

test('identity normalises surrounding whitespace and Unicode NFD/NFC', () => {
  const composed = 'Caf\u00e9'
  const decomposed = 'Cafe\u0301'
  assert.notEqual(composed, decomposed)
  assert.equal(computeIdentityKey(composed), computeIdentityKey(decomposed))
  assert.equal(normalizeIdentityName('  Caf\u00e9  '), 'Caf\u00e9')
  assert.equal(computeIdentityKey('  Caf\u00e9  '), computeIdentityKey('Caf\u00e9'))
  assert.equal(computeIdentityKey(' \u7f51\u6587\u4f5c\u5bb6 '), computeIdentityKey('\u7f51\u6587\u4f5c\u5bb6'))
})

test('identity stays case-sensitive', () => {
  assert.notEqual(computeIdentityKey('Reviewer'), computeIdentityKey('reviewer'))
})

test('identity ignores surrounding whitespace in the name', () => {
  const a = computeBotIdentity('  Reviewer  ', '# R\n\nSame text')
  const b = computeBotIdentity('Reviewer', '# R\n\nSame text')
  assert.equal(a.identityKey, b.identityKey)
  assert.equal(a.name, 'Reviewer')
})

test('asciiBaseFromName lowercases, collapses punctuation and protects Windows device names', () => {
  assert.equal(asciiBaseFromName('Code Reviewer'), 'code-reviewer')
  assert.equal(asciiBaseFromName('  ???  '), 'bot')
  assert.equal(asciiBaseFromName('CON'), 'bot-con')
  assert.equal(asciiBaseFromName('Lpt1'), 'bot-lpt1')
  assert.ok(asciiBaseFromName('网文作家').length <= 32)
})

test('validatePortableRelPath accepts portable relative paths only', () => {
  assert.equal(validatePortableRelPath('skills/review/SKILL.md').ok, true)
  assert.equal(validatePortableRelPath('corpus/第一卷.txt').ok, true)

  const rejected = [
    '',
    '/absolute',
    '\\absolute',
    'a\\..\\b',
    'a/../b',
    './a',
    'con.md',
    'a/COM1',
    'a/nul.txt',
    'a:b',
    'a?b',
    'a/b.',
    'a/b ',
    'a\u0000b',
    'a\u0007b',
    'x'.repeat(256),
    Array.from({ length: 17 }, () => 'a').join('/'),
  ]
  for (const candidate of rejected) {
    assert.equal(validatePortableRelPath(candidate).ok, false, `${JSON.stringify(candidate)} must be refused`)
  }
})

test('allocateUniqueFolder walks base, base-2 … and falls back to a short id', () => {
  assert.equal(allocateUniqueFolder('bot'), 'bot')
  assert.equal(allocateUniqueFolder('bot', { taken: ['bot'] }), 'bot-2')
  assert.equal(allocateUniqueFolder('bot', { taken: ['bot', 'bot-2'] }), 'bot-3')
  assert.equal(allocateUniqueFolder('bot', { existingDirs: ['bot'] }), 'bot-2')
  const taken = ['bot', ...Array.from({ length: 98 }, (_, index) => `bot-${index + 2}`)]
  assert.equal(allocateUniqueFolder('bot', { taken, shortId: () => 'abc12345' }), 'bot-abc12345')
  assert.equal(
    allocateUniqueFolder('bot', { taken: [...taken, 'bot-abc12345'], shortId: () => 'abc12345' }),
    'bot-abc12345-1',
  )
})

test('identity handles empty, whitespace-only, emoji, control and very long names deterministically', () => {
  assert.equal(computeIdentityKey(''), computeIdentityKey('   '), 'empty and whitespace-only names share the empty identity')
  assert.match(computeIdentityKey(''), /^[0-9a-f]{64}$/)
  assert.notEqual(computeIdentityKey('🚀 Bot'), computeIdentityKey('🛰 Bot'))
  const long = 'x'.repeat(5000)
  assert.equal(computeIdentityKey(long), computeIdentityKey(`  ${long}  `))
  assert.equal(computeIdentityKey('a\u0001b'), computeIdentityKey('a\u0001b'))
  assert.match(computeIdentityKey(long), /^[0-9a-f]{64}$/)
})

test('computeIdentityKey (worker) and identityKeyOf (helper) are byte-for-byte identical', () => {
  const samples = [
    'Reviewer',
    '  Writer  ',
    'Café',
    'Cafe\u0301',
    '网文作家',
    '🚀🛰',
    '',
    '   ',
    'x'.repeat(300),
    'a\u0001b',
  ]
  for (const name of samples) {
    assert.equal(computeIdentityKey(name), identityKeyOf(name), `mismatch for ${JSON.stringify(name)}`)
  }
})

test('identityKeyOf tolerates non-string input safely', () => {
  assert.equal(identityKeyOf(undefined), computeIdentityKey(''))
  assert.equal(identityKeyOf(null), computeIdentityKey(''))
  assert.equal(identityKeyOf(123), computeIdentityKey('123'))
  assert.equal(identityKeyOf('  X  '), computeIdentityKey('X'))
})
