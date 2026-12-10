import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CONTEXT_LINES,
  computeLineDiff,
  diffSoul,
  groupIntoHunks,
  hasBareCarriageReturn,
  reconstructTarget,
  splitDocument,
  toPublicHunk,
} from '../src/core/hunk-diff.ts'
import { soulDescription, soulSpecialty } from '../src/core/identity.ts'

const LOCAL_SOUL = [
  '# Reviewer',
  '',
  'Reviews pull requests for correctness.',
  '',
  '## Style',
  '',
  'Be concise.',
  '',
  'Keep comments short.',
  '',
  'Prefer small patches.',
  '',
  '## Tools',
  '',
  '- read',
  '- grep',
  '',
].join('\n')

const REMOTE_SOUL = [
  '# Reviewer',
  '',
  'Reviews pull requests for correctness and maintainability.',
  '',
  '## Style',
  '',
  'Be concise.',
  '',
  'Keep comments short.',
  '',
  'Prefer small patches.',
  '',
  '## Tools',
  '',
  '- read files',
  '- grep',
  '',
].join('\n')

test('splitDocument keeps the end-of-line style and the trailing newline', () => {
  assert.deepEqual(splitDocument('a\r\nb\r\n'), {
    lines: ['a', 'b'],
    eol: '\r\n',
    trailingNewline: true,
  })
  assert.deepEqual(splitDocument('a\nb'), { lines: ['a', 'b'], eol: '\n', trailingNewline: false })
  assert.deepEqual(splitDocument(''), { lines: [], eol: '\n', trailingNewline: false })
  assert.deepEqual(splitDocument('\n'), { lines: [''], eol: '\n', trailingNewline: true })
})

test('a file that differs only in line endings is not a content difference', () => {
  const diff = diffSoul('a\nb\n', 'a\r\nb\r\n')
  assert.equal(diff.identical, false)
  assert.equal(diff.eolOnlyDifference, true)
  assert.deepEqual(diff.hunks, [])
})

test('a lone carriage return is reported so the panel can warn', () => {
  assert.equal(hasBareCarriageReturn('a\rb'), true)
  assert.equal(hasBareCarriageReturn('a\r\nb'), false)
  assert.equal(diffSoul('a\rb\n', 'a\rb\n').hasBareCrWarning, true)
})

test('Myers diff finds the shortest edit script', () => {
  const local = splitDocument('a\nb\nc\n')
  const remote = splitDocument('a\nx\nc\n')
  const edits = computeLineDiff(local, remote)
  assert.deepEqual(
    edits.map((edit) => `${edit.kind}:${edit.text}`),
    ['equal:a', 'remove:b', 'add:x', 'equal:c'],
  )
})

test('changes separated by more than 2x context become separate hunks', () => {
  const local = splitDocument(LOCAL_SOUL)
  const remote = splitDocument(REMOTE_SOUL)
  const hunks = groupIntoHunks(computeLineDiff(local, remote), local, remote)
  assert.equal(hunks.length, 2, 'the two paragraphs are far enough apart to stay separate')
  for (const hunk of hunks) {
    assert.match(hunk.header, /^@@ -\d+,\d+ \+\d+,\d+ @@$/)
    assert.match(hunk.id, /^h\d+:[0-9a-f]{8}$/)
    assert.equal(hunk.oldCount, hunk.oldLines.length)
    assert.equal(hunk.newCount, hunk.newLines.length)
    assert.equal(hunk.oldStart, hunk.oldStartIndex + 1)
  }
})

test('nearby changes merge into one hunk with three lines of context', () => {
  const local = splitDocument('1\n2\n3\n4\n5\n6\n7\n8\n9\n')
  const remote = splitDocument('1\n2\nthree\n4\n5\n6\nseven\n8\n9\n')
  const hunks = groupIntoHunks(computeLineDiff(local, remote), local, remote)
  assert.equal(hunks.length, 1, 'six unchanged lines between edits is still one hunk')
  const contexts = hunks[0].lines.filter((line) => line.kind === 'context')
  assert.ok(contexts.length > 0)
  assert.equal(CONTEXT_LINES, 3)
})

test('a hunk that covers the first paragraph is flagged as an identity change', () => {
  const local = splitDocument(LOCAL_SOUL)
  const remote = splitDocument(REMOTE_SOUL)
  const hunks = groupIntoHunks(computeLineDiff(local, remote), local, remote)
  assert.equal(hunks[0].touchesIdentityParagraph, true)
  assert.equal(hunks[1].touchesIdentityParagraph, false)
})

test('reconstructTarget rewrites one side without touching the other', () => {
  const diff = diffSoul(LOCAL_SOUL, REMOTE_SOUL)
  const firstHunk = diff.hunks[0]
  const choices = { [firstHunk.id]: 'remote-to-local' as const }

  const nextLocal = reconstructTarget(diff.local, diff.remote, diff.hunks, choices, 'local')
  assert.equal(
    nextLocal,
    LOCAL_SOUL.replace(
      'Reviews pull requests for correctness.',
      'Reviews pull requests for correctness and maintainability.',
    ),
  )

  const nextRemote = reconstructTarget(diff.local, diff.remote, diff.hunks, choices, 'remote')
  assert.equal(nextRemote, REMOTE_SOUL, 'a remote-to-local choice never rewrites the repository')
})

test('reconstructTarget pushes local lines into the repository with LF endings', () => {
  const local = '# R\r\n\r\nOld description.\r\n\r\n## Body\r\n\r\nLocal body.\r\n'
  const remote = '# R\n\nOld description.\n\n## Body\n\nRemote body.\n'
  const diff = diffSoul(local, remote)
  const bodyHunk = diff.hunks.find((hunk) => hunk.touchesIdentityParagraph === false)
  assert.ok(bodyHunk)
  const choices = { [bodyHunk.id]: 'local-to-remote' as const }
  const nextRemote = reconstructTarget(diff.local, diff.remote, diff.hunks, choices, 'remote')
  assert.ok(nextRemote.includes('Local body.'))
  assert.ok(!nextRemote.includes('\r'), 'the repository copy is always LF')
})

test('changing only a later hunk keeps soulDescription and soulSpecialty byte-identical', () => {
  const local = splitDocument(LOCAL_SOUL)
  const remote = splitDocument(REMOTE_SOUL)
  const hunks = groupIntoHunks(computeLineDiff(local, remote), local, remote)
  const later = hunks[1]
  const choices = { [later.id]: 'remote-to-local' as const }
  const nextLocal = reconstructTarget(local, remote, hunks, choices, 'local')
  assert.equal(soulDescription(nextLocal), soulDescription(LOCAL_SOUL))
  assert.equal(soulSpecialty(nextLocal), soulSpecialty(LOCAL_SOUL))
  assert.ok(nextLocal.includes('- read files'))
  assert.ok(nextLocal.includes('Be concise.'), 'the untouched hunk keeps the local text')
  assert.ok(nextLocal.endsWith('\n'), 'the trailing newline survives the rewrite')
})

test('skipping every hunk reproduces the target document exactly', () => {
  const diff = diffSoul(LOCAL_SOUL, REMOTE_SOUL)
  assert.equal(reconstructTarget(diff.local, diff.remote, diff.hunks, {}, 'local'), LOCAL_SOUL)
  assert.equal(reconstructTarget(diff.local, diff.remote, diff.hunks, {}, 'remote'), REMOTE_SOUL)
})

test('a total rewrite degrades to one replacement block instead of walking forever', () => {
  const size = 2001
  const localLines = Array.from({ length: size }, (_, index) => `local-${index}`)
  const remoteLines = Array.from({ length: size }, (_, index) => `remote-${index}`)
  const local = splitDocument(`${localLines.join('\n')}\n`)
  const remote = splitDocument(`${remoteLines.join('\n')}\n`)
  const startedAt = Date.now()
  const hunks = groupIntoHunks(computeLineDiff(local, remote), local, remote)
  assert.ok(Date.now() - startedAt < 20_000)
  assert.equal(hunks.length, 1)
  const publicHunk = toPublicHunk(hunks[0])
  assert.equal(publicHunk.oldCount, size)
  assert.equal(publicHunk.newCount, size)
})
