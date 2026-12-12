import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AVATAR_FILES,
  avatarTone,
  classifyAvatarField,
  initialsAvatar,
  isEmojiAvatar,
  mascotCodeOf,
  mimeOfFile,
  readBotAvatar,
  resolveBotAvatar,
  workerAvatar,
  type AvatarCache,
  type AvatarIo,
} from '../src/avatars.ts'

function fakeIo(files: Record<string, { bytes: number[]; mtimeMs: number }>): {
  io: AvatarIo
  reads: string[]
  stats: string[]
} {
  const reads: string[] = []
  const stats: string[] = []
  return {
    reads,
    stats,
    io: {
      async stat(path) {
        stats.push(path)
        const hit = files[path]
        return hit
          ? { exists: true, size: hit.bytes.length, mtimeMs: hit.mtimeMs }
          : { exists: false, size: 0, mtimeMs: 0 }
      },
      async read(path) {
        reads.push(path)
        return Uint8Array.from(files[path]?.bytes ?? [])
      },
    },
  }
}

test('a mascot field yields the mascot code, not the raw string', async () => {
  assert.equal(mascotCodeOf('mascot:N1'), 'N1')
  assert.equal(mascotCodeOf(' mascot:Ab12 '), 'Ab12')
  assert.equal(mascotCodeOf('mascot:'), null, 'an empty code is not a mascot')
  assert.equal(mascotCodeOf('mascot:1bad'), null, 'a code must start with a letter')
  assert.equal(mascotCodeOf('upload:abc'), null)
  const avatar = await resolveBotAvatar({ botName: '小秘书', avatar: 'mascot:O1' })
  assert.deepEqual(avatar, { kind: 'mascot', value: 'O1' })
})

test('an emoji field yields the emoji', async () => {
  assert.equal(isEmojiAvatar('🐳'), true)
  assert.equal(isEmojiAvatar('🤖'), true)
  assert.equal(isEmojiAvatar('N1'), false, 'a bare code is not an emoji')
  assert.equal(isEmojiAvatar('hello'), false)
  assert.equal(isEmojiAvatar(''), false)
  assert.equal(classifyAvatarField('🦊'), 'emoji')
  const avatar = await resolveBotAvatar({ botName: 'Bot', avatar: '🦊' })
  assert.deepEqual(avatar, { kind: 'emoji', value: '🦊' })
})

test('an uploaded image becomes a base64 data URL with the right mime', async () => {
  const { io, reads } = fakeIo({
    '/home/bots/orch/avatar.png': { bytes: [0x89, 0x50, 0x4e, 0x47, 1, 2, 3], mtimeMs: 1000 },
  })
  const avatar = await resolveBotAvatar({ botName: 'Orch', avatar: 'upload:abc', homePath: '/home/bots/orch', io })
  assert.equal(avatar.kind, 'dataUrl')
  if (avatar.kind !== 'dataUrl') return
  assert.match(avatar.value, /^data:image\/png;base64,/)
  assert.equal(avatar.value, `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64')}`)
  assert.deepEqual(reads, ['/home/bots/orch/avatar.png'])
})

test('a pfp.jpg is used when avatar.png is absent', async () => {
  const { io } = fakeIo({ '/home/bots/orch/pfp.jpg': { bytes: [1, 2, 3], mtimeMs: 5 } })
  const avatar = await resolveBotAvatar({ botName: 'Orch', avatar: 'upload:x', homePath: '/home/bots/orch', io })
  assert.equal(avatar.kind, 'dataUrl')
  if (avatar.kind !== 'dataUrl') return
  assert.match(avatar.value, /^data:image\/jpeg;base64,/)
})

test('an oversize avatar file is skipped, never read, and falls back to initials', async () => {
  const { io, reads } = fakeIo({
    '/home/bots/orch/avatar.png': { bytes: new Array(600 * 1024).fill(0), mtimeMs: 1 },
  })
  const avatar = await resolveBotAvatar({ botName: 'Orch', avatar: 'upload:x', homePath: '/home/bots/orch', io })
  assert.equal(avatar.kind, 'initials')
  assert.deepEqual(reads, [], 'an oversize file is never read')
})

test('the mtime cache avoids re-reading an unchanged avatar file', async () => {
  const cache: AvatarCache = new Map()
  const files = { '/home/bots/orch/avatar.png': { bytes: [1, 2, 3], mtimeMs: 42 } }
  const first = fakeIo(files)
  const a = await resolveBotAvatar({ botName: 'Orch', avatar: 'upload:x', homePath: '/home/bots/orch', io: first.io, cache })
  assert.equal(first.reads.length, 1)
  const second = fakeIo(files)
  const b = await resolveBotAvatar({ botName: 'Orch', avatar: 'upload:x', homePath: '/home/bots/orch', io: second.io, cache })
  assert.deepEqual(a, b)
  assert.deepEqual(second.reads, [], 'an unchanged file is served from the cache')
  // A changed mtime forces a re-read.
  files['/home/bots/orch/avatar.png'].mtimeMs = 43
  const third = fakeIo(files)
  await resolveBotAvatar({ botName: 'Orch', avatar: 'upload:x', homePath: '/home/bots/orch', io: third.io, cache })
  assert.equal(third.reads.length, 1)
})

test('a paired bot with no home folder falls back to initials', async () => {
  const avatar = await resolveBotAvatar({ botName: '远程 Bot', avatar: 'upload:x', homePath: null })
  assert.equal(avatar.kind, 'initials')
  if (avatar.kind !== 'initials') return
  assert.equal(avatar.value, '远')
  assert.match(avatar.tone, /^tone-[0-7]$/)
})

test('initials are stable and upper-cased for the same name', () => {
  assert.deepEqual(initialsAvatar('小秘书'), initialsAvatar('小秘书'))
  assert.equal(avatarTone('小秘书'), avatarTone('小秘书'))
  assert.notEqual(initialsAvatar('alice').value, '')
  assert.equal(initialsAvatar('').value, '?')
})

test('a worker face names its agent', () => {
  assert.deepEqual(workerAvatar('pi'), { kind: 'agent', agent: 'pi' })
  assert.deepEqual(workerAvatar('antigravity'), { kind: 'agent', agent: 'antigravity' })
  assert.deepEqual(workerAvatar(null), { kind: 'agent', agent: 'unknown' })
})

test('avatar file names map to mime types and the candidate list is ordered', () => {
  assert.equal(mimeOfFile('avatar.png'), 'image/png')
  assert.equal(mimeOfFile('pfp.jpg'), 'image/jpeg')
  assert.equal(mimeOfFile('pfp.webp'), 'image/webp')
  assert.equal(mimeOfFile('avatar'), null)
  assert.equal(AVATAR_FILES[0], 'avatar.png', 'avatar.png is preferred')
})

test('bot.json avatar drives the face, and an uploaded image is read from the home', async () => {
  const files = {
    '/home/bots/orch/bot.json': { bytes: Array.from(new TextEncoder().encode('{"avatar":"mascot:O1"}')), mtimeMs: 1 },
  }
  const { io } = fakeIo(files)
  assert.deepEqual(await readBotAvatar({ botName: 'Orch', homePath: '/home/bots/orch', io }), {
    kind: 'mascot',
    value: 'O1',
  })
  // An upload field with an image present becomes a data URL.
  const withImage = fakeIo({
    '/home/bots/orch/bot.json': { bytes: Array.from(new TextEncoder().encode('{"avatar":"upload:x"}')), mtimeMs: 1 },
    '/home/bots/orch/avatar.png': { bytes: [1, 2, 3], mtimeMs: 2 },
  })
  const uploaded = await readBotAvatar({ botName: 'Orch', homePath: '/home/bots/orch', io: withImage.io })
  assert.equal(uploaded.kind, 'dataUrl')
  // A missing bot.json falls back to initials.
  const missing = fakeIo({})
  assert.equal((await readBotAvatar({ botName: '孤', homePath: '/home/bots/none', io: missing.io })).kind, 'initials')
})
