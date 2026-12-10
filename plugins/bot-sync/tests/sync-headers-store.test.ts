import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  MAX_SYNC_HEADERS,
  clearSyncHeadersForFolder,
  readSyncHeadersForFolder,
  readSyncHeadersStore,
  removeSyncHeadersForServer,
  replaceSyncHeadersForFolder,
  validateSyncHeaders,
  writeSyncHeadersForServer,
} from '../src/core/sync-headers-store.ts'

/**
 * The store's maps are prototype-free on purpose, so a folder or header named `__proto__` stays an
 * ordinary key. `deepEqual` compares prototypes, so content is compared through JSON instead.
 */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

function tempFile(): { file: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-headers-'))
  mkdirSync(join(root, 'plugin-data'), { recursive: true })
  return {
    file: join(root, 'plugin-data', 'sync-headers.json'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

test('validateSyncHeaders accepts RFC 7230 tokens and trims surrounding spaces in the name', () => {
  const accepted = validateSyncHeaders({
    Authorization: 'Bearer example',
    ' X-API-Key ': 'example',
    "!weird#$%&'*+.^_`|~-0Az9": 'ok',
    Empty: '',
  })
  assert.equal(accepted.ok, true)
  assert.deepEqual(plain(accepted.ok ? accepted.headers : null), {
    Authorization: 'Bearer example',
    'X-API-Key': 'example',
    "!weird#$%&'*+.^_`|~-0Az9": 'ok',
    Empty: '',
  })

  assert.equal(validateSyncHeaders({}).ok, true, 'an empty map is a valid empty set')
})

test('validateSyncHeaders refuses everything Orca would reject', () => {
  const cases: [string, unknown, RegExp][] = [
    ['not an object', 'Authorization: Bearer x', /键值对象/],
    ['an array', [{ Authorization: 'x' }], /键值对象/],
    ['an empty name', { '   ': 'x' }, /不能为空/],
    ['a name of 257 characters', { ['a'.repeat(257)]: 'x' }, /超过 256/],
    ['a name with a space', { 'X API Key': 'x' }, /非法字符/],
    ['a name with a colon', { 'X-Api:Key': 'x' }, /非法字符/],
    ['a name with a newline', { 'X-Api\nKey': 'x' }, /非法字符/],
    ['a duplicate that differs only in case', { Authorization: 'a', authorization: 'b' }, /重复/],
    ['a non-string value', { Authorization: 1 }, /必须是字符串/],
    ['a null value', { Authorization: null }, /必须是字符串/],
    ['a carriage return', { Authorization: 'Bearer a\rb' }, /换行符或空字节/],
    ['a line feed', { Authorization: 'Bearer a\nb' }, /换行符或空字节/],
    ['a NUL byte', { Authorization: 'Bearer a\0b' }, /换行符或空字节/],
    ['a value of 4097 characters', { Authorization: 'a'.repeat(4097) }, /超过 4096/],
  ]
  for (const [label, input, pattern] of cases) {
    const result = validateSyncHeaders(input)
    assert.equal(result.ok, false, label)
    if (!result.ok) assert.match(result.message, pattern, label)
  }

  const tooMany: Record<string, string> = {}
  for (let index = 0; index < MAX_SYNC_HEADERS + 1; index += 1) tooMany[`X-Row-${index}`] = 'v'
  const rejected = validateSyncHeaders(tooMany)
  assert.equal(rejected.ok, false)
  if (!rejected.ok) assert.match(rejected.message, new RegExp(`最多只能有 ${MAX_SYNC_HEADERS} 条`))

  const atTheLimit: Record<string, string> = {}
  for (let index = 0; index < MAX_SYNC_HEADERS; index += 1) atTheLimit[`X-Row-${index}`] = 'v'
  assert.equal(validateSyncHeaders(atTheLimit).ok, true, '64 rows are still accepted')
  assert.equal(
    validateSyncHeaders({ Authorization: 'a'.repeat(4096) }).ok,
    true,
    '4096 characters are still accepted',
  )
})

test('a missing file reads as an empty store and a save writes a 0600 file', () => {
  const { file, cleanup } = tempFile()
  try {
    assert.equal(existsSync(file), false)
    assert.deepEqual(plain(readSyncHeadersStore(file)), { schemaVersion: 1, bots: {} })
    assert.deepEqual(plain(readSyncHeadersForFolder(file, 'writer')), {})

    writeSyncHeadersForServer(file, 'writer', 'ux-audit', { Authorization: 'Bearer one' })
    assert.equal(statSync(file).mode & 0o777, 0o600, 'plaintext headers are readable by the owner only')
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
      schemaVersion: number
      bots: Record<string, Record<string, Record<string, string>>>
    }
    assert.equal(parsed.schemaVersion, 1)
    assert.deepEqual(plain(parsed.bots), { writer: { 'ux-audit': { Authorization: 'Bearer one' } } })
    assert.deepEqual(plain(readSyncHeadersForFolder(file, 'writer')), {
      'ux-audit': { Authorization: 'Bearer one' },
    })

    writeSyncHeadersForServer(file, 'writer', 'other', { 'X-API-Key': 'two' })
    assert.deepEqual(Object.keys(readSyncHeadersForFolder(file, 'writer')).sort(), ['other', 'ux-audit'])
    assert.deepEqual(plain(readSyncHeadersForFolder(file, 'missing-folder')), {})

    assert.equal(existsSync(`${file}.tmp`), false, 'the temporary file never survives a save')
  } finally {
    cleanup()
  }
})

test('emptying a server drops it, and emptying the last server drops the folder', () => {
  const { file, cleanup } = tempFile()
  try {
    writeSyncHeadersForServer(file, 'writer', 'ux-audit', { Authorization: 'Bearer one' })
    writeSyncHeadersForServer(file, 'writer', 'other', { 'X-API-Key': 'two' })
    writeSyncHeadersForServer(file, 'reader', 'ux-audit', { Authorization: 'Bearer three' })

    removeSyncHeadersForServer(file, 'writer', 'ux-audit')
    assert.deepEqual(Object.keys(readSyncHeadersStore(file).bots.writer), ['other'])

    writeSyncHeadersForServer(file, 'writer', 'other', {})
    assert.equal(Object.hasOwn(readSyncHeadersStore(file).bots, 'writer'), false, 'an empty folder is pruned')

    clearSyncHeadersForFolder(file, 'reader')
    assert.deepEqual(plain(readSyncHeadersStore(file)), { schemaVersion: 1, bots: {} })

    clearSyncHeadersForFolder(file, 'never-existed')
    assert.deepEqual(plain(readSyncHeadersStore(file)), { schemaVersion: 1, bots: {} })
  } finally {
    cleanup()
  }
})

test('replaceSyncHeadersForFolder replaces one folder and keeps the others', () => {
  const { file, cleanup } = tempFile()
  try {
    writeSyncHeadersForServer(file, 'reader', 'ux-audit', { Authorization: 'Bearer keep' })
    writeSyncHeadersForServer(file, 'writer', 'old', { Authorization: 'Bearer drop' })

    replaceSyncHeadersForFolder(file, 'writer', {
      'ux-audit': { Authorization: 'Bearer new' },
      broken: { 'bad name': 'x' },
      empty: {},
    })
    const store = readSyncHeadersStore(file)
    assert.deepEqual(plain(store.bots.writer), { 'ux-audit': { Authorization: 'Bearer new' } })
    assert.deepEqual(plain(store.bots.reader), { 'ux-audit': { Authorization: 'Bearer keep' } })

    replaceSyncHeadersForFolder(file, 'writer', {})
    assert.deepEqual(plain(readSyncHeadersStore(file).bots), {
      reader: { 'ux-audit': { Authorization: 'Bearer keep' } },
    })
  } finally {
    cleanup()
  }
})

test('a corrupt or hand-edited file degrades to what can still be trusted', () => {
  const { file, cleanup } = tempFile()
  try {
    rmSync(file, { force: true })
    writeFileSync(file, '{ not json', 'utf8')
    assert.deepEqual(plain(readSyncHeadersStore(file)), { schemaVersion: 1, bots: {} }, 'corrupt JSON never throws')

    // A save over a corrupt file rewrites it completely instead of failing.
    writeSyncHeadersForServer(file, 'writer', 'ux-audit', { Authorization: 'Bearer one' })
    assert.deepEqual(plain(readSyncHeadersForFolder(file, 'writer')), {
      'ux-audit': { Authorization: 'Bearer one' },
    })

    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        bots: {
          writer: {
            good: { Authorization: 'Bearer keep' },
            empty: {},
            invalid: { 'bad name': 'x' },
            notAnObject: 'nope',
          },
          notAFolder: 'nope',
        },
      }),
      'utf8',
    )
    assert.deepEqual(plain(readSyncHeadersStore(file).bots), { writer: { good: { Authorization: 'Bearer keep' } } })

    writeFileSync(file, JSON.stringify({ schemaVersion: 1, bots: [] }), 'utf8')
    assert.deepEqual(plain(readSyncHeadersStore(file)), { schemaVersion: 1, bots: {} })
  } finally {
    cleanup()
  }
})

// ------------------------------------------------------- prototype-named keys (P0-2)

test('a folder named `constructor` and a server named `keys` never touch the Object constructor', () => {
  const { file, cleanup } = tempFile()
  try {
    const keysBefore = Object.keys
    writeSyncHeadersForServer(file, 'constructor', 'keys', { Authorization: 'Bearer example' })
    // The original bug deleted `Object.keys` itself, which broke the whole runtime.
    assert.equal(typeof Object.keys, 'function')
    assert.equal(Object.keys, keysBefore)
    assert.equal(Object.prototype.hasOwnProperty.call(Object, 'keys'), true)

    const store = readSyncHeadersStore(file)
    assert.equal(Object.getPrototypeOf(store.bots), null, 'the folder map is prototype-free')
    assert.equal(Object.hasOwn(store.bots, 'constructor'), true, 'the folder is an own key')
    const folder = store.bots.constructor
    assert.equal(typeof folder, 'object')
    assert.equal(Object.getPrototypeOf(folder), null)
    assert.deepEqual(plain(readSyncHeadersForFolder(file, 'constructor')), {
      keys: { Authorization: 'Bearer example' },
    })

    removeSyncHeadersForServer(file, 'constructor', 'keys')
    assert.deepEqual(plain(readSyncHeadersStore(file).bots), {})
    assert.equal(typeof Object.keys, 'function', 'removal leaves the runtime alone too')
  } finally {
    cleanup()
  }
})

test('a folder or server named `__proto__` / `toString` is stored, read and removed as a plain key', () => {
  const { file, cleanup } = tempFile()
  try {
    writeSyncHeadersForServer(file, '__proto__', 'toString', { Authorization: 'Bearer proto' })
    const store = readSyncHeadersStore(file)
    assert.equal(Object.hasOwn(store.bots, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(store.bots), null, 'no prototype was replaced')
    assert.deepEqual(plain(readSyncHeadersForFolder(file, '__proto__')), {
      toString: { Authorization: 'Bearer proto' },
    })
    // A folder that does not exist reads as empty — never as a prototype member.
    assert.deepEqual(plain(readSyncHeadersForFolder(file, 'toString')), {})
    assert.deepEqual(plain(readSyncHeadersForFolder(file, 'valueOf')), {})

    writeSyncHeadersForServer(file, 'writer', '__proto__', { Authorization: 'Bearer header-proto' })
    const writerFolder = readSyncHeadersForFolder(file, 'writer')
    assert.equal(Object.hasOwn(writerFolder, '__proto__'), true, 'a server named __proto__ is an own key')
    assert.equal(writerFolder['__proto__'].Authorization, 'Bearer header-proto')
    const written = JSON.parse(readFileSync(file, 'utf8')) as {
      bots: Record<string, Record<string, Record<string, string>>>
    }
    assert.equal(written.bots.writer['__proto__'].Authorization, 'Bearer header-proto')

    removeSyncHeadersForServer(file, '__proto__', 'toString')
    assert.equal(Object.hasOwn(readSyncHeadersStore(file).bots, '__proto__'), false)
    assert.deepEqual(plain(readSyncHeadersForFolder(file, '__proto__')), {})
  } finally {
    cleanup()
  }
})

test('a header named `__proto__` or `constructor` survives validation and the file round trip', () => {
  // An object literal with `__proto__:` sets the prototype instead of a key; JSON.parse does not.
  const input = JSON.parse(
    '{"__proto__":"proto-value","constructor":"ctor-value","toString":"s"}',
  ) as Record<string, string>
  const checked = validateSyncHeaders(input)
  assert.equal(checked.ok, true)
  if (!checked.ok) return
  assert.equal(Object.getPrototypeOf(checked.headers), null)
  assert.deepEqual(Object.keys(checked.headers).sort(), ['__proto__', 'constructor', 'toString'])
  assert.equal(checked.headers['__proto__'], 'proto-value')
  assert.equal(checked.headers.constructor, 'ctor-value')

  const { file, cleanup } = tempFile()
  try {
    writeSyncHeadersForServer(file, 'writer', 'ux-audit', checked.headers)
    const back = readSyncHeadersForFolder(file, 'writer')
    const restored = back['ux-audit']
    assert.equal(Object.hasOwn(restored, '__proto__'), true, 'the header is not swallowed by the prototype')
    assert.equal(restored['__proto__'], 'proto-value')
    assert.equal(restored.constructor, 'ctor-value')
    const written = JSON.parse(readFileSync(file, 'utf8')) as {
      bots: Record<string, Record<string, Record<string, string>>>
    }
    assert.equal(written.bots.writer['ux-audit']['__proto__'], 'proto-value', 'it is on disk as a real key')
  } finally {
    cleanup()
  }
})
