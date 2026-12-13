import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import {
  AVATAR_FILES,
  avatarFingerprint,
  avatarTone,
  classifyAvatarField,
  defaultProfileStateDbPath,
  imageMagicMatches,
  initialsAvatar,
  isEmojiAvatar,
  mascotCodeOf,
  mimeOfFile,
  orcaAssetDirs,
  readBotAvatar,
  readMascotSvgDataUrl,
  readProfileStateAvatars,
  resolveBotAvatar,
  svgSafe,
  workerAvatar,
  type AvatarCache,
  type AvatarIo,
  type MascotIo,
} from '../src/avatars.ts'

/** A mascot IO that pretends the assets directory holds exactly these files. */
function fakeMascotIo(
  files: Record<string, string>,
  options: { symlink?: ReadonlySet<string> } = {},
): MascotIo & { reads: string[] } {
  const reads: string[] = []
  return {
    reads,
    async list(dir) {
      return Object.keys(files)
        .filter((path) => path.startsWith(`${dir}/`))
        .map((path) => path.slice(dir.length + 1))
    },
    async lstat(path) {
      return { exists: path in files, isSymlink: options.symlink?.has(path) === true }
    },
    async stat(path) {
      return path in files ? { exists: true, size: files[path].length } : { exists: false, size: 0 }
    },
    async read(path) {
      reads.push(path)
      if (!(path in files)) throw new Error(`missing ${path}`)
      return new Uint8Array(new TextEncoder().encode(files[path]))
    },
  }
}
/** Force the mascot resolver to find nothing, so a mascot code falls back to its placeholder. */
const NO_ASSETS = { assetsDir: '', io: fakeMascotIo({}) } as const

function fakeIo(
  files: Record<string, { bytes: number[]; mtimeMs: number; symlink?: boolean }>,
  realpaths: Record<string, string> = {},
): {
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
      async lstat(path) {
        const hit = files[path]
        return { exists: Boolean(hit), isSymlink: hit?.symlink === true }
      },
      async realpath(path) {
        return realpaths[path] ?? path
      },
    },
  }
}

/** Real image headers, so a fixture passes the magic-byte check the reader now enforces. */
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]
const JPG = [0xff, 0xd8, 0xff, 1, 2, 3]
const WEBP = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]

test('a mascot field yields the mascot code, not the raw string', async () => {
  assert.equal(mascotCodeOf('mascot:N1'), 'N1')
  assert.equal(mascotCodeOf(' mascot:Ab12 '), 'Ab12')
  assert.equal(mascotCodeOf('mascot:'), null, 'an empty code is not a mascot')
  assert.equal(mascotCodeOf('mascot:1bad'), null, 'a code must start with a letter')
  assert.equal(mascotCodeOf('upload:abc'), null)
  const avatar = await resolveBotAvatar({ botName: 'Orchestrator', avatar: 'mascot:O1', mascot: NO_ASSETS })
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
    '/home/bots/orch/avatar.png': { bytes: PNG, mtimeMs: 1000 },
  })
  const avatar = await resolveBotAvatar({ botName: 'Orch', avatar: 'upload:abc', homePath: '/home/bots/orch', io })
  assert.equal(avatar.kind, 'dataUrl')
  if (avatar.kind !== 'dataUrl') return
  assert.match(avatar.value, /^data:image\/png;base64,/)
  assert.equal(avatar.value, `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`)
  assert.deepEqual(reads, ['/home/bots/orch/avatar.png'])
})

test('a pfp.jpg is used when avatar.png is absent', async () => {
  const { io } = fakeIo({ '/home/bots/orch/pfp.jpg': { bytes: JPG, mtimeMs: 5 } })
  const avatar = await resolveBotAvatar({ botName: 'Orch', avatar: 'upload:x', homePath: '/home/bots/orch', io })
  assert.equal(avatar.kind, 'dataUrl')
  if (avatar.kind !== 'dataUrl') return
  assert.match(avatar.value, /^data:image\/jpeg;base64,/)
})

test('a .webp avatar is recognised by its RIFF/WEBP signature', async () => {
  const { io } = fakeIo({ '/home/bots/orch/avatar.webp': { bytes: WEBP, mtimeMs: 5 } })
  const avatar = await resolveBotAvatar({ botName: 'Orch', avatar: 'upload:x', homePath: '/home/bots/orch', io })
  assert.equal(avatar.kind, 'dataUrl')
  if (avatar.kind !== 'dataUrl') return
  assert.match(avatar.value, /^data:image\/webp;base64,/)
})

test('a text file merely named .png is rejected by the magic bytes and falls back to initials', async () => {
  const { io, reads } = fakeIo({
    '/home/bots/orch/avatar.png': { bytes: Array.from(new TextEncoder().encode('totally not an image')), mtimeMs: 1 },
  })
  const avatar = await resolveBotAvatar({ botName: 'Orch', avatar: 'upload:x', homePath: '/home/bots/orch', io })
  assert.equal(avatar.kind, 'initials', 'a forged extension must not become a data URL')
  assert.deepEqual(reads, ['/home/bots/orch/avatar.png'], 'it is read once, then rejected on its bytes')
  assert.equal(imageMagicMatches(Uint8Array.from(PNG), 'image/png'), true)
  assert.equal(imageMagicMatches(Uint8Array.from(PNG), 'image/jpeg'), false, 'the signature is per-mime')
})

test('a symlink avatar is never followed, even to a file inside the home', async () => {
  const { io, reads } = fakeIo({
    '/home/bots/orch/avatar.png': { bytes: PNG, mtimeMs: 1, symlink: true },
  })
  const avatar = await resolveBotAvatar({ botName: 'Orch', avatar: 'upload:x', homePath: '/home/bots/orch', io })
  assert.equal(avatar.kind, 'initials', 'a symlink is skipped, never encoded')
  assert.deepEqual(reads, [], 'a symlinked file is never read')
})

test('a symlink that resolves outside the home is rejected by the canonical path check', async () => {
  const { io } = fakeIo(
    { '/home/bots/orch/avatar.png': { bytes: PNG, mtimeMs: 1 } },
    { '/home/bots/orch/avatar.png': '/etc/passwd', '/home/bots/orch': '/home/bots/orch' },
  )
  const avatar = await resolveBotAvatar({ botName: 'Orch', avatar: 'upload:x', homePath: '/home/bots/orch', io })
  assert.equal(avatar.kind, 'initials', 'a path that escapes the home is never read')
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
  const files = { '/home/bots/orch/avatar.png': { bytes: PNG, mtimeMs: 42 } }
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

test('the avatar cache evicts the oldest entry once it passes its cap', async () => {
  const cache: AvatarCache = new Map()
  for (let index = 0; index < 300; index += 1) {
    const home = `/home/bot-${index}`
    const { io } = fakeIo({ [`${home}/avatar.png`]: { bytes: PNG, mtimeMs: index } })
    await resolveBotAvatar({ botName: 'Orch', avatar: 'upload:x', homePath: home, io, cache })
  }
  assert.equal(cache.size, 256, 'the cache never grows past its cap')
  assert.equal(cache.has('/home/bot-0/avatar.png'), false, 'the oldest entry is evicted first')
  assert.equal(cache.has('/home/bot-299/avatar.png'), true, 'the newest entry survives')
})

test('a paired bot with no home folder falls back to initials', async () => {
  const avatar = await resolveBotAvatar({ botName: '远程 Bot', avatar: 'upload:x', homePath: null })
  assert.equal(avatar.kind, 'initials')
  if (avatar.kind !== 'initials') return
  assert.equal(avatar.value, '远')
  assert.match(avatar.tone, /^tone-[0-7]$/)
})

test('initials are stable and upper-cased for the same name', () => {
  assert.deepEqual(initialsAvatar('PM Bot'), initialsAvatar('PM Bot'))
  assert.equal(avatarTone('PM Bot'), avatarTone('PM Bot'))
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
  assert.deepEqual(await readBotAvatar({ botName: 'Orch', homePath: '/home/bots/orch', io, mascot: NO_ASSETS }), {
    kind: 'mascot',
    value: 'O1',
  })
  // An upload field with an image present becomes a data URL.
  const withImage = fakeIo({
    '/home/bots/orch/bot.json': { bytes: Array.from(new TextEncoder().encode('{"avatar":"upload:x"}')), mtimeMs: 1 },
    '/home/bots/orch/avatar.png': { bytes: PNG, mtimeMs: 2 },
  })
  const uploaded = await readBotAvatar({ botName: 'Orch', homePath: '/home/bots/orch', io: withImage.io })
  assert.equal(uploaded.kind, 'dataUrl')
  // A missing bot.json falls back to initials.
  const missing = fakeIo({})
  assert.equal((await readBotAvatar({ botName: '孤', homePath: '/home/bots/none', io: missing.io })).kind, 'initials')
})

test('a symlinked bot.json is never followed', async () => {  const { io, reads } = fakeIo({
    '/home/bots/orch/bot.json': { bytes: Array.from(new TextEncoder().encode('{"avatar":"mascot:O1"}')), mtimeMs: 1, symlink: true },
  })
  const avatar = await readBotAvatar({ botName: 'Orch', homePath: '/home/bots/orch', io })
  assert.equal(avatar.kind, 'initials', 'a symlinked bot.json is skipped')
  assert.deepEqual(reads, [])
})

test('a mascot code resolves to the real Orca SVG as a base64 data URL', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="#e47d45"/></svg>'
  const io = fakeMascotIo({
    '/fake/assets/O1-BGtgsd1a.svg': svg,
    '/fake/assets/O1-unrelated.txt': 'ignored',
  })
  const avatar = await resolveBotAvatar({
    botName: 'Secretary',
    avatar: 'mascot:O1',
    mascot: { assetsDir: '/fake/assets', io },
  })
  assert.equal(avatar.kind, 'dataUrl')
  if (avatar.kind !== 'dataUrl') return
  assert.match(avatar.value, /^data:image\/svg\+xml;base64,/) 
  assert.equal(avatar.value, `data:image/svg+xml;base64,${Buffer.from(new TextEncoder().encode(svg)).toString('base64')}`)
})

test('a mascot SVG reference is only matched for the exact bot.json code', async () => {
  const io = fakeMascotIo({ '/fake/assets/G1-abcdef1.svg': '<svg/>' })
  // The bot.json says O1, but the only file is G1: never fall back to an unreferenced sibling.
  const none = await readMascotSvgDataUrl('O1', { assetsDir: '/fake/assets', io })
  assert.equal(none, null, 'an unreferenced avatar in the same dir must not be used')
  const hit = await readMascotSvgDataUrl('G1', { assetsDir: '/fake/assets', io })
  assert.match(hit ?? '', /^data:image\/svg\+xml;base64,/) 
})

test('an unsafe mascot SVG is rejected rather than encoded', async () => {
  const cases: Record<string, string> = {
    script: '<svg><script>alert(1)</script></svg>',
    foreignObject: '<svg><foreignObject><div/></foreignObject></svg>',
    handler: '<svg onload="steal()"/>',
    slashHandler: '<svg/onload="steal()"/>',
    tabHandler: '<svg\tonload="steal()"/>',
    atImport: "<svg><style>@import 'x.css';</style></svg>",
    externalHref: '<svg><image href="https://evil.example/x.png"/></svg>',
    externalUrl: '<svg><rect fill="url(http://evil.example/x)"/></svg>',
  }
  for (const [label, svg] of Object.entries(cases)) {
    assert.equal(svgSafe(svg), false, `${label} must be unsafe`)
    const io = fakeMascotIo({ '/fake/assets/O1-abcdef1.svg': svg })
    assert.equal(await readMascotSvgDataUrl('O1', { assetsDir: '/fake/assets', io }), null)
  }
  // A plain SVG with internal refs stays safe.
  assert.equal(svgSafe('<svg><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/></svg>'), true)
  assert.equal(svgSafe('<svg><use xlink:href="#icon"/></svg>'), true)
})

test('a symlinked or oversize mascot SVG is never read', async () => {
  const symlinked = fakeMascotIo(
    { '/fake/assets/O1-abcdef1.svg': '<svg/>' },
    { symlink: new Set(['/fake/assets/O1-abcdef1.svg']) },
  )
  assert.equal(await readMascotSvgDataUrl('O1', { assetsDir: '/fake/assets', io: symlinked }), null)
  assert.deepEqual(symlinked.reads, [], 'a symlinked asset is skipped before its bytes are read')

  const huge = `<svg>${'a'.repeat(512 * 1024)}</svg>`
  const oversize = fakeMascotIo({ '/fake/assets/O1-abcdef1.svg': huge })
  assert.equal(await readMascotSvgDataUrl('O1', { assetsDir: '/fake/assets', io: oversize }), null)
  assert.deepEqual(oversize.reads, [], 'an oversize asset is skipped before its bytes are read')
})

test('the platform install dirs never hard-code a user path', () => {
  assert.deepEqual(orcaAssetDirs('darwin', {}), [
    '/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets',
  ])
  const win = orcaAssetDirs('win32', { LOCALAPPDATA: 'C:/Users/x/AppData/Local' })
  assert.ok(win.length > 0 && win.every((dir) => dir.startsWith('C:/Users/x/AppData/Local')))
  assert.deepEqual(orcaAssetDirs('win32', {}), [])
})

test('the fingerprint changes with the avatar content', () => {
  const a = avatarFingerprint('data:image/png;base64,AAAA')
  const b = avatarFingerprint('data:image/png;base64,BBBB')
  assert.match(a, /^[0-9a-f]{8}$/)
  assert.notEqual(a, b)
  assert.equal(a, avatarFingerprint('data:image/png;base64,AAAA'))
})

/* ------------------------------------------------------------------ the authoritative profile state */

const encoder = new TextEncoder()
const json = (value: unknown): number[] => Array.from(encoder.encode(JSON.stringify(value)))
/** `bot.json` is always read first; only the image reads prove which face was chosen. */
const imageReadsOf = (reads: string[]): string[] => reads.filter((path) => !path.endsWith('bot.json'))

/** A real `profile-state.db` with the one domain Orca treats as the source of truth for Bot faces. */
function profileDb(bots: { id: string; avatar?: string; avatarRevision?: number }[]): {
  dbPath: string
  cleanup: () => void
} {
  const dir = mkdtempSync(join(tmpdir(), 'taskflow-profile-'))
  const dbPath = join(dir, 'profile-state.db')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('CREATE TABLE profile_state_documents (domain TEXT PRIMARY KEY, payload TEXT NOT NULL)')
    db.prepare('INSERT INTO profile_state_documents (domain, payload) VALUES (?, ?)').run(
      'bots',
      JSON.stringify(bots),
    )
  } finally {
    db.close()
  }
  return { dbPath, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('the profile database wins: an uploaded avatar beats a stale bot.json mascot', async () => {
  const db = profileDb([{ id: 'bot-secretary', avatar: 'upload:90feb6d3113acaeb', avatarRevision: 1 }])
  try {
    const files = {
      '/home/bots/secretary/bot.json': { bytes: json({ avatar: 'mascot:O1' }), mtimeMs: 1000 },
      '/home/bots/secretary/avatar.png': { bytes: PNG, mtimeMs: 2000 },
    }
    const { io, reads } = fakeIo(files)
    const avatar = await readBotAvatar({
      botId: 'bot-secretary',
      botName: 'Secretary',
      homePath: '/home/bots/secretary',
      io,
      profileStateDbPath: db.dbPath,
      mascot: NO_ASSETS,
    })
    assert.equal(avatar.kind, 'dataUrl')
    if (avatar.kind !== 'dataUrl') return
    assert.equal(avatar.value, `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`)
    assert.deepEqual(imageReadsOf(reads), ['/home/bots/secretary/avatar.png'])
  } finally {
    db.cleanup()
  }
})

test('a bot switched back to a mascot ignores the avatar.png it left behind', async () => {
  const db = profileDb([{ id: 'bot-secretary', avatar: 'mascot:O1', avatarRevision: 2 }])
  try {
    // The bot.json still carries the old upload field and the old avatar.png is still on disk: Orca
    // never deletes it, so neither may override the mascot the database now holds.
    const files = {
      '/home/bots/secretary/bot.json': { bytes: json({ avatar: 'upload:old', avatarRevision: 1 }), mtimeMs: 1000 },
      '/home/bots/secretary/avatar.png': { bytes: PNG, mtimeMs: 5000 },
    }
    const { io, reads } = fakeIo(files)
    const avatar = await readBotAvatar({
      botId: 'bot-secretary',
      botName: 'Secretary',
      homePath: '/home/bots/secretary',
      io,
      profileStateDbPath: db.dbPath,
      mascot: NO_ASSETS,
    })
    assert.deepEqual(avatar, { kind: 'mascot', value: 'O1' })
    assert.deepEqual(imageReadsOf(reads), [], 'a leftover image is never read for a mascot')
  } finally {
    db.cleanup()
  }
})

test('a database mascot reads the stock Orca SVG, never the leftover avatar.png', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128"/></svg>'
  const db = profileDb([{ id: 'bot-secretary', avatar: 'mascot:O1', avatarRevision: 3 }])
  try {
    const { io, reads } = fakeIo({
      '/home/bots/secretary/bot.json': { bytes: json({ avatar: 'mascot:O1' }), mtimeMs: 1000 },
      '/home/bots/secretary/avatar.png': { bytes: PNG, mtimeMs: 2000 },
    })
    const avatar = await readBotAvatar({
      botId: 'bot-secretary',
      botName: 'Secretary',
      homePath: '/home/bots/secretary',
      io,
      profileStateDbPath: db.dbPath,
      mascot: { assetsDir: '/fake/assets', io: fakeMascotIo({ '/fake/assets/O1-BGtgsd1a.svg': svg }) },
    })
    assert.equal(avatar.kind, 'dataUrl')
    if (avatar.kind !== 'dataUrl') return
    assert.match(avatar.value, /^data:image\/svg\+xml;base64,/)
    assert.deepEqual(imageReadsOf(reads), [], 'the uploaded image is ignored for a mascot')
  } finally {
    db.cleanup()
  }
})

test('an unavailable database falls back to a bot.json drift the mtime proves', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'taskflow-nodb-'))
  try {
    const { io } = fakeIo({
      '/home/bots/secretary/bot.json': { bytes: json({ avatar: 'mascot:O1' }), mtimeMs: 1000 },
      '/home/bots/secretary/avatar.png': { bytes: PNG, mtimeMs: 2000 },
    })
    const avatar = await readBotAvatar({
      botName: 'Secretary',
      homePath: '/home/bots/secretary',
      io,
      profileStateDbPath: join(dir, 'missing.db'),
      mascot: NO_ASSETS,
    })
    assert.equal(avatar.kind, 'dataUrl', 'a newer avatar.png on a revision-less bot.json is the drift state')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a revision-carrying mascot bot.json keeps its mascot over an older avatar.png', async () => {
  const { io, reads } = fakeIo({
    '/home/bots/secretary/bot.json': { bytes: json({ avatar: 'mascot:O1', avatarRevision: 2 }), mtimeMs: 3000 },
    '/home/bots/secretary/avatar.png': { bytes: PNG, mtimeMs: 2000 },
  })
  const avatar = await readBotAvatar({
    botName: 'Secretary',
    homePath: '/home/bots/secretary',
    io,
    profileStateDbPath: null,
    mascot: NO_ASSETS,
  })
  assert.deepEqual(avatar, { kind: 'mascot', value: 'O1' })
  assert.deepEqual(imageReadsOf(reads), [])
})

test('the drift fallback still never reads a symlinked or oversize image', async () => {
  const linked = fakeIo({
    '/home/bots/secretary/bot.json': { bytes: json({ avatar: 'mascot:O1' }), mtimeMs: 1000 },
    '/home/bots/secretary/avatar.png': { bytes: PNG, mtimeMs: 2000, symlink: true },
  })
  const avatar = await readBotAvatar({
    botName: 'Secretary',
    homePath: '/home/bots/secretary',
    io: linked.io,
    profileStateDbPath: null,
    mascot: NO_ASSETS,
  })
  assert.deepEqual(avatar, { kind: 'mascot', value: 'O1' })
  assert.deepEqual(imageReadsOf(linked.reads), [], 'a symlinked avatar is never encoded')

  const oversize = fakeIo({
    '/home/bots/secretary/bot.json': { bytes: json({ avatar: 'mascot:O1' }), mtimeMs: 1000 },
    '/home/bots/secretary/avatar.png': { bytes: new Array(600 * 1024).fill(0), mtimeMs: 2000 },
  })
  const big = await readBotAvatar({
    botName: 'Secretary',
    homePath: '/home/bots/secretary',
    io: oversize.io,
    profileStateDbPath: null,
    mascot: NO_ASSETS,
  })
  assert.deepEqual(big, { kind: 'mascot', value: 'O1' })
  assert.deepEqual(imageReadsOf(oversize.reads), [], 'an oversize avatar is never read')

  // The drift rule reads `avatar.png` only: a usable older sibling is not a substitute for it.
  const sibling = fakeIo({
    '/home/bots/secretary/bot.json': { bytes: json({ avatar: 'mascot:O1' }), mtimeMs: 1000 },
    '/home/bots/secretary/avatar.png': { bytes: PNG, mtimeMs: 2000, symlink: true },
    '/home/bots/secretary/avatar.jpg': { bytes: JPG, mtimeMs: 3000 },
  })
  const onlyPng = await readBotAvatar({
    botName: 'Secretary',
    homePath: '/home/bots/secretary',
    io: sibling.io,
    profileStateDbPath: null,
    mascot: NO_ASSETS,
  })
  assert.deepEqual(onlyPng, { kind: 'mascot', value: 'O1' })
  assert.deepEqual(imageReadsOf(sibling.reads), [], 'a rejected avatar.png never falls back to avatar.jpg')
})

test('the profile database path is derived from the platform user data dir and the active profile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taskflow-userdata-'))
  const fakeHome = join(dir, 'home')
  try {
    writeFileSync(
      join(dir, 'orca-profile-index.json'),
      JSON.stringify({ activeProfileId: 'work', profiles: [{ id: 'default' }, { id: 'work' }] }),
    )
    assert.equal(defaultProfileStateDbPath({ userDataDir: dir }), join(dir, 'profiles', 'work', 'profile-state.db'))
    rmSync(join(dir, 'orca-profile-index.json'))
    assert.equal(
      defaultProfileStateDbPath({ userDataDir: dir }),
      join(dir, 'profiles', 'local-default', 'profile-state.db'),
      'no index falls back to the default profile',
    )
    // A test-owned home: probing `/home` here would stall on macOS autofs for ~100ms.
    assert.equal(
      defaultProfileStateDbPath({ platform: 'win32', homeDir: fakeHome, env: { APPDATA: join(dir, 'appdata') } }),
      join(dir, 'appdata', 'orca', 'profiles', 'local-default', 'profile-state.db'),
    )
    assert.equal(
      defaultProfileStateDbPath({ platform: 'darwin', homeDir: fakeHome, env: {} }),
      join(fakeHome, 'Library', 'Application Support', 'orca', 'profiles', 'local-default', 'profile-state.db'),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the profile database cache follows an uncheckpointed WAL write', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'taskflow-wal-'))
  const dbPath = join(dir, 'profile-state.db')
  const writer = new DatabaseSync(dbPath)
  try {
    writer.exec('PRAGMA journal_mode=WAL')
    writer.exec('CREATE TABLE profile_state_documents (domain TEXT PRIMARY KEY, payload TEXT NOT NULL)')
    writer
      .prepare('INSERT INTO profile_state_documents (domain, payload) VALUES (?, ?)')
      .run('bots', JSON.stringify([{ id: 'bot-wal', avatar: 'upload:aaa' }]))
    // The writer stays open, so the change lives in `-wal`: the main file's mtime never moves.
    const first = await readProfileStateAvatars({ profileStateDbPath: dbPath })
    assert.equal(first?.get('bot-wal')?.avatar, 'upload:aaa')

    await new Promise((resolve) => setTimeout(resolve, 20))
    writer
      .prepare('UPDATE profile_state_documents SET payload = ? WHERE domain = ?')
      .run(JSON.stringify([{ id: 'bot-wal', avatar: 'upload:bbb' }]), 'bots')
    const second = await readProfileStateAvatars({ profileStateDbPath: dbPath })
    assert.equal(
      second?.get('bot-wal')?.avatar,
      'upload:bbb',
      'a WAL-only write invalidates the cached faces immediately',
    )
  } finally {
    writer.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

